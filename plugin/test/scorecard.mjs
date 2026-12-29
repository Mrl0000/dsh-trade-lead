// 评分卡与关键人可信度的回归测试。
// 重点验证两件用户关心的事：
//   1. 换产品线，评分标准跟着变（同一家公司，换线后门槛和维度都不同）
//   2. 关键人识别不是"命中一个词就定论"，而是带置信度和渠道可信度
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { classifyFunctionTags, suggestDecisionMaker, classifyEmailType, channelTrust, CONTACT_CHANNELS, FUNCTION_TAGS, contactRank } from '../lib/model.js'
import { scoreAccount, checkCodeWhitelist, GATE_RULES, DIMENSION_RULES } from '../lib/scoring.js'
import { resolveConfig, lineDictionaries, lineScorecard } from '../lib/config.js'
import { TradeLeadService, assessContactQuality } from '../lib/service.js'

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (error) {
    results.push(['fail', label, error.message])
  }
}

const config = resolveConfig({})

// ===========================================================================
// 一、换产品线，评分标准跟着变
// ===========================================================================

await test('三条产品线各有独立评分卡，门槛与维度不同', () => {
  const ssd = lineScorecard(config, 'SATA-SSD')
  const dimm = lineScorecard(config, 'RDIMM')
  const emmc = lineScorecard(config, 'eMMC')

  assert.equal(ssd.gates.length, 7)
  assert.equal(dimm.gates.length, 7)
  assert.equal(emmc.gates.length, 7)

  // 关键：G6 同名不同义
  assert.equal(ssd.gates.find((g) => g.id === 'G6').rule, 'notSoftwareCarrier')
  assert.equal(dimm.gates.find((g) => g.id === 'G6').rule, 'notRawComponent')
  assert.equal(emmc.gates.find((g) => g.id === 'G6').rule, 'notRawComponent')

  // 维度构成不同
  assert.deepEqual(ssd.dimensions.map((d) => d.key), [
    'categoryStrength', 'scaleActivity', 'entityNature', 'productMix', 'reachability',
  ])
  assert.ok(dimm.dimensions.some((d) => d.key === 'levelMatch'), 'RDIMM 应有层级匹配维度')
  assert.ok(dimm.dimensions.some((d) => d.key === 'supplierStructure'), 'RDIMM 应有供应商结构维度')
  assert.ok(emmc.dimensions.some((d) => d.key === 'supplierStructure'))

  // 阈值不同
  assert.notEqual(ssd.tierThresholds.A, emmc.tierThresholds.A)
})

await test('同一家公司，换产品线后结论不同', () => {
  // 一家只买 DRAM 颗粒的公司
  const company = {
    name: 'Component Buyer Sdn Bhd',
    domain: 'compbuyer.example',
    description: 'DRAM DDR5 CHIP FOR MODULE ASSEMBLY',
    hsCodes: ['84733090'],
    shipment: { shipmentCount: 15, daysSinceLastShipment: 40, supplierCount: 4 },
    entityNature: 'terminal',
    productionVerified: true,
    evidence: [{ source: 'https://x', strength: 'strong' }],
    contactSummary: { personalEmailCount: 1, roleEmailCount: 0 },
    productLine: 'RDIMM',
  }

  const dimmResult = scoreAccount(company, {
    template: lineScorecard(config, 'RDIMM'),
    dictionaries: lineDictionaries(config, 'RDIMM'),
    scoring: config.scoring,
  })
  assert.equal(dimmResult.hardFail, true, '只买裸颗粒应被 G6 拦下')
  assert.ok(dimmResult.blockedBy.includes('G6'))
  // 四层改造后，命中硬门槛一律落 D
  assert.equal(dimmResult.tier, 'D')

  // 同一家公司放到 SSD 线上：描述完全不对味，G2 拦下
  const ssdResult = scoreAccount({ ...company, productLine: 'SATA-SSD' }, {
    template: lineScorecard(config, 'SATA-SSD'),
    dictionaries: lineDictionaries(config, 'SATA-SSD'),
    scoring: config.scoring,
  })
  assert.equal(ssdResult.hardFail, true)
  assert.ok(ssdResult.blockedBy.includes('G2'), 'SSD 线应因品类不对味被拦')
})

await test('G6「非软件载体」只对 SSD 生效，不会误伤 RDIMM', () => {
  const company = {
    name: 'Dimm Buyer Ltd',
    domain: 'dimmunit.example',
    description: 'RDIMM DDR5 32GB SERVER MEMORY MODULE',
    hsCodes: ['84733090'],
    shipment: { shipmentCount: 10, daysSinceLastShipment: 20, supplierCount: 3 },
    entityNature: 'terminal',
    productionVerified: true,
    evidence: [{ source: 'https://x', strength: 'strong' }],
    contactSummary: { personalEmailCount: 2, roleEmailCount: 0 },
    productLine: 'RDIMM',
  }
  const result = scoreAccount(company, {
    template: lineScorecard(config, 'RDIMM'),
    dictionaries: lineDictionaries(config, 'RDIMM'),
    scoring: config.scoring,
  })
  assert.ok(!result.blockedBy.includes('G6'), 'RDIMM 线上不该有"软件载体"这一关')
})

await test('缺少评分卡时给出明确错误，不静默通过', () => {
  assert.throws(
    () => scoreAccount({ name: 'X', productLine: 'NOT-EXIST' }, {
      template: lineScorecard(config, 'NOT-EXIST'),
      dictionaries: lineDictionaries(config, 'NOT-EXIST'),
      scoring: config.scoring,
    }),
    /缺少评分卡模板/,
  )
})

await test('维度总分等于该产品线模板的满分之和', () => {
  for (const line of ['SATA-SSD', 'RDIMM', 'eMMC']) {
    const template = lineScorecard(config, line)
    const expected = template.dimensions.reduce((s, d) => s + d.max, 0)
    const result = scoreAccount({
      name: 'X', productLine: line, description: '', hsCodes: [], shipment: {}, evidence: [],
    }, {
      template,
      dictionaries: lineDictionaries(config, line),
      scoring: config.scoring,
    })
    assert.equal(result.scoreMax, expected, `${line} 满分应为 ${expected}，实际 ${result.scoreMax}`)
  }
})

await test('三条线的满分都是 100', () => {
  for (const line of ['SATA-SSD', 'RDIMM', 'eMMC']) {
    const template = lineScorecard(config, line)
    const sum = template.dimensions.reduce((s, d) => s + d.max, 0)
    assert.equal(sum, 100, `${line} 的维度总分应为 100，实际 ${sum}`)
  }
})

// ===========================================================================
// 一之二、四层分层的判定路径
//
// 用一个最小评分卡单独验证梯子，不依赖三条产品线各自的具体维度。
// 评分卡里必须有 manual 门槛（生产属性核验），否则 productionState 恒为 null，
// 所有 ≥A 的账户都会被 cap 到 B，A 这条路就走不到。
// ===========================================================================

const ladderTemplate = {
  tierThresholds: { A: 75, B: 60, C: 45 },
  doubleGate: [{ key: 'entityNature', label: '角色可信度', min: 16 }],
  gates: [
    { id: 'G1', label: '主体可识别', rule: 'namedEntity', blocking: true },
    { id: 'G7', label: '有生产属性', rule: 'productionVerified', manual: true },
  ],
  dimensions: [
    { key: 'scaleActivity', label: '规模与活跃度', max: 80, rule: 'scaleActivity' },
    { key: 'entityNature', label: '主体性质', max: 20, rule: 'entityNature' },
  ],
}
const ladderOpts = {
  template: ladderTemplate,
  dictionaries: {},
  scoring: { tierThresholds: { A: 75, B: 60, C: 45 }, confidenceFloor: 40 },
}
const ladderBase = {
  name: 'Acme', domain: 'acme.example', hsCodes: ['85235111'], evidence: [],
  productionVerified: true,
  shipment: { shipmentCount: 20, daysSinceLastShipment: 30 },
  entityNature: 'terminal',
}
const ladder = (patch) => scoreAccount({ ...ladderBase, ...patch }, ladderOpts)

await test('分层：硬门槛优先于分数，满分也落 D', () => {
  // 分数 100 但名称为空。两件事判定顺序反了，这家公司会进 A 池。
  const r = ladder({ name: '' })
  assert.equal(r.hardFail, true)
  assert.equal(r.tier, 'D', `命中硬门槛应落 D，实际 ${r.tier}`)
  assert.ok(r.tierReason.includes('G1'), `tierReason 应写明门槛，实际：${r.tierReason}`)
})

await test('分层：总分低于 C 阈值落 D', () => {
  const r = ladder({ shipment: { shipmentCount: 1 } })
  assert.equal(r.score, 24)
  assert.equal(r.tier, 'D')
  assert.ok(r.tierReason.includes('< 45'), `应写明分数低于阈值，实际：${r.tierReason}`)
})

await test('分层：45–59 落 C，是观察不是淘汰', () => {
  // 规模两项都缺失时按中性计 40 分；主体渠道商（channel_b 计 0.7）再加 14 分，合计 54，落在 C 段。
  const r = ladder({ shipment: {}, entityNature: 'channel_b' })
  assert.ok(r.score >= 45 && r.score < 60, `分数应落在 45–59，实际 ${r.score}`)
  assert.equal(r.tier, 'C')
  assert.ok(r.tierReason.includes('观察'))
})

await test('分层：60–74 落 B', () => {
  const r = ladder({ shipment: {} })
  assert.equal(r.score, 60)
  assert.equal(r.tier, 'B')
  assert.ok(r.tierReason.includes('复核'))
})

await test('分层：分数够 A 但双门槛任一条不过，降 B 并写明哪条', () => {
  const r = ladder({ entityNature: 'unknown' })
  assert.ok(r.score >= 75, `分数应 ≥ 75，实际 ${r.score}`)
  assert.equal(r.tier, 'B', `双门槛未过应降 B，实际 ${r.tier}`)
  assert.ok(r.tierReason.includes('双门槛未过'), `应写明双门槛，实际：${r.tierReason}`)
  assert.ok(r.tierReason.includes('角色可信度'), '应写明是哪条门槛没过')
})

await test('分层：分数够 A 且双门槛都过，但生产属性待核，仍只能到 B', () => {
  const r = ladder({ productionVerified: null })
  assert.equal(r.pendingProductionReview, true)
  assert.equal(r.tier, 'B', `待核最高 B，实际 ${r.tier}`)
  assert.ok(r.tierReason.includes('待核'))
})

await test('分层：每条路径都有 tierReason，没有账户落在四层之外', () => {
  const cases = [
    ladder({ name: '' }), ladder({ shipment: { shipmentCount: 1 } }),
    ladder({ shipment: {}, entityNature: 'channel_b' }), ladder({ shipment: {} }),
    ladder({ entityNature: 'unknown' }), ladder({ productionVerified: null }),
    ladder({}),
  ]
  for (const r of cases) {
    assert.ok(['A', 'B', 'C', 'D'].includes(r.tier), `出现了非法层 ${r.tier}`)
    assert.ok(typeof r.tierReason === 'string' && r.tierReason.length > 0, '每层都必须给出理由')
  }
})

await test('分层：三条线的阈值单调递增 A > B > C', () => {
  for (const line of ['SATA-SSD', 'RDIMM', 'eMMC']) {
    const item = lineScorecard(config, line).tierThresholds
    assert.ok(item.C < item.B, `${line} 的 C(${item.C}) 应小于 B(${item.B})`)
    assert.ok(item.B < item.A, `${line} 的 B(${item.B}) 应小于 A(${item.A})`)
  }
})

// ===========================================================================
// 一之三、描述文本归一：descriptions 数组与 description 字符串必须等价
//
// 账户上存的是 descriptions 数组，service 层打分前临时拼成 description 字符串。
// 只认一种形状的引擎会在换调用方时静默丢品类词：G2 变 fail、categoryStrength 变 0，
// 分数和层级都变，但不报错。这一组用例钉住两种形状结果完全一致。
// ===========================================================================

const ssdTemplate = lineScorecard(config, 'SATA-SSD')
const ssdDicts = lineDictionaries(config, 'SATA-SSD')
const descAccount = {
  name: 'Aurora Storage Sdn Bhd',
  domain: 'aurora.example',
  hsCodes: ['85235111'],
  shipment: { shipmentCount: 12, daysSinceLastShipment: 40, supplierCount: 3 },
  entityNature: 'terminal',
  productionVerified: true,
  evidence: [{ source: 'https://x', strength: 'strong' }],
  contactSummary: { emailReadyCount: 1, roleEmailCount: 0 },
  productLine: 'SATA-SSD',
}
const scoreSsd = (patch) => scoreAccount({ ...descAccount, ...patch }, {
  template: ssdTemplate,
  dictionaries: ssdDicts,
  scoring: config.scoring,
})

await test('描述归一：descriptions 数组与拼好的 description 结果完全一致', () => {
  const byArray = scoreSsd({ descriptions: ['SATA SOLID STATE DRIVE', '2.5 INCH SSD'] })
  const byString = scoreSsd({ description: 'SATA SOLID STATE DRIVE | 2.5 INCH SSD' })

  assert.equal(byArray.score, byString.score, '分数应一致')
  assert.equal(byArray.tier, byString.tier, '层级应一致')
  const byKey = Object.fromEntries(byString.parts.map((p) => [p.key, p.score]))
  for (const part of byArray.parts) {
    assert.equal(part.score, byKey[part.key], `维度 ${part.key} 的分数应一致`)
  }
  // 别只在"都是 0"上相等：品类词真的被读到了才算归一成功
  assert.ok(byArray.parts.find((p) => p.key === 'categoryStrength').score > 0, '品类词应被读到')
})

await test('描述归一：空数组 / 字段缺失 / null 都按空描述处理，不抛错', () => {
  for (const patch of [{ descriptions: [] }, {}, { descriptions: null }, { descriptions: ['', '  '] }]) {
    const r = scoreSsd(patch)
    assert.ok(['A', 'B', 'C', 'D'].includes(r.tier), `tier 非法：${r.tier}`)
    assert.equal(r.parts.find((p) => p.key === 'categoryStrength').score, 0, '空描述时品类强度应为 0')
  }
})

await test('描述归一：description 是空串时不算有效值，改用 descriptions', () => {
  const emptyString = scoreSsd({
    description: '',
    descriptions: ['SATA SSD 2.5 INCH'],
  })
  const onlyArray = scoreSsd({ descriptions: ['SATA SSD 2.5 INCH'] })
  assert.ok(emptyString.parts.find((p) => p.key === 'categoryStrength').score > 0, '空串不该盖掉数组')
  assert.equal(emptyString.score, onlyArray.score, '空串与缺省等价')
  assert.equal(emptyString.tier, onlyArray.tier)
})

await test('描述归一：两者都给时以 description 为准', () => {
  // descriptions 故意不命中任何品类词，只有 description 命中
  const both = scoreSsd({
    description: 'SATA SSD 2.5 INCH',
    descriptions: ['LOGISTICS COURIER SERVICE'],
  })
  const onlyString = scoreSsd({ description: 'SATA SSD 2.5 INCH' })
  const onlyArray = scoreSsd({ descriptions: ['LOGISTICS COURIER SERVICE'] })

  assert.equal(both.tier, onlyString.tier, '以 description 为准，层级应与只传 description 一致')
  assert.equal(both.score, onlyString.score)
  assert.notEqual(onlyString.tier, onlyArray.tier, '对照组要真的不同，否则这条用例什么都没证明')
})

// ===========================================================================
// 一之四、门槛三态：资料缺失（unknown）不等于不合格（fail）
//
// 旧口径把两者压成 pass=false，缺 hsCodes 或 description 的真实客户直接判 D。
// 三态要回答的是「这家不合格吗」，而不是「资料齐了吗」。
// ===========================================================================

const ssdWithPolicy = (policyById) => ({
  ...ssdTemplate,
  gates: ssdTemplate.gates.map((g) => (
    policyById[g.id] ? { ...g, unknownPolicy: policyById[g.id] } : g
  )),
})
const scoreSsdWith = (patch, policyById) => scoreAccount({ ...descAccount, ...patch }, {
  template: ssdWithPolicy(policyById),
  dictionaries: ssdDicts,
  scoring: config.scoring,
})

await test('三态：checkCodeWhitelist 空数组是 unknown，不是 fail', () => {
  const whitelist = { include: ['85235111'], exclude: ['9901'] }
  const empty = checkCodeWhitelist([], whitelist)
  assert.equal(empty.verdict, 'unknown')
  assert.equal(empty.pass, false, 'pass 字段保留旧口径，不能因为改三态就变 true')
  assert.equal(empty.hit, null)
  assert.match(empty.reason, /无海关编码/)

  const hit = checkCodeWhitelist(['85235111'], whitelist)
  assert.equal(hit.verdict, 'pass')
  assert.equal(hit.pass, true)

  const excluded = checkCodeWhitelist(['9901'], whitelist)
  assert.equal(excluded.verdict, 'fail')
  assert.equal(excluded.pass, false)

  const notListed = checkCodeWhitelist(['84715000'], whitelist)
  assert.equal(notListed.verdict, 'fail', '有编码但不在白名单，是确凿 fail')
  assert.equal(notListed.pass, false)
})

await test('三态：编码缺失 + require_evidence，不判 D 也不压层级，进待补证', () => {
  const r = scoreSsdWith({ hsCodes: [], descriptions: ['SATA SSD 2.5 INCH'] }, { G3: 'require_evidence' })
  assert.equal(r.gates.find((g) => g.id === 'G3').verdict, 'unknown')
  assert.equal(r.hardFail, false, '资料缺失不是硬失败')
  assert.ok(!r.blockedBy.includes('G3'))
  assert.equal(r.needsEvidence, true)
  assert.match(r.tierReason, /待补证/)
  // 分数该到几层就到几层：缺编码只扣 productMix，不该把整家打成 D
  assert.equal(r.tier, 'A', `不该判 D，实际 ${r.tier}（分 ${r.score}）`)
  assert.equal(r.unknownGates.length, 1)
  assert.equal(r.unknownGates[0].id, 'G3')
  assert.equal(r.unknownGates[0].policy, 'require_evidence')
})

await test('三态：编码缺失 + cap_tier，不判 D 但最高 B', () => {
  const r = scoreSsdWith({ hsCodes: [], descriptions: ['SATA SSD 2.5 INCH'] }, { G3: 'cap_tier' })
  assert.equal(r.hardFail, false)
  assert.ok(!r.blockedBy.includes('G3'))
  assert.equal(r.tier, 'B', `应压到 B，实际 ${r.tier}`)
  assert.match(r.tierReason, /G3/)
  assert.match(r.tierReason, /最高 B/)
  assert.equal(r.needsEvidence, false, 'cap_tier 不进待补证名单')
})

await test('三态：描述为空 + require_evidence，不判 D', () => {
  const r = scoreSsd({ descriptions: [] })
  assert.equal(r.gates.find((g) => g.id === 'G2').verdict, 'unknown')
  assert.equal(r.hardFail, false)
  assert.ok(!r.blockedBy.includes('G2'))
  assert.equal(r.needsEvidence, true)
  assert.notEqual(r.tier, 'D', `描述缺失不该判 D，实际 ${r.tier}（分 ${r.score}）`)
  assert.match(r.tierReason, /待补证/)
})

await test('三态：缺省策略是 cap_tier，未配 unknownPolicy 时最高 B', () => {
  // 三条产品线的 G2/G3 已显式配 require_evidence，缺省值要靠剥掉配置才验得到
  const bare = { ...ssdTemplate, gates: ssdTemplate.gates.map(({ unknownPolicy, ...gate }) => gate) }
  const r = scoreAccount({ ...descAccount, hsCodes: [], descriptions: ['SATA SSD 2.5 INCH'] }, {
    template: bare,
    dictionaries: ssdDicts,
    scoring: config.scoring,
  })
  assert.equal(r.gates.find((g) => g.id === 'G3').unknownPolicy, 'cap_tier')
  assert.equal(r.needsEvidence, false)
  assert.equal(r.tier, 'B', `缺省 cap_tier 应压到 B，实际 ${r.tier}`)
})

await test('三态：确有编码但不在白名单，仍然是 fail 仍然 D', () => {
  // 三态最怕的就是把真失败一起放过，这条是防线
  const r = scoreSsdWith({ hsCodes: ['84715000'], descriptions: ['SATA SSD 2.5 INCH'] }, { G3: 'require_evidence' })
  const g3 = r.gates.find((g) => g.id === 'G3')
  assert.equal(g3.verdict, 'fail')
  assert.equal(r.hardFail, true)
  assert.ok(r.blockedBy.includes('G3'))
  assert.equal(r.tier, 'D', `真失败必须落 D，实际 ${r.tier}`)
  assert.equal(r.needsEvidence, false, '确凿 fail 不该被说成待补证')
})

await test('三态：描述非空但没命中品类词，仍然是 fail 仍然 D', () => {
  const r = scoreSsdWith({ descriptions: ['LOGISTICS COURIER SERVICE'] }, { G2: 'require_evidence' })
  assert.equal(r.gates.find((g) => g.id === 'G2').verdict, 'fail')
  assert.equal(r.hardFail, true)
  assert.equal(r.tier, 'D')
})

await test('三态：名称为空是确凿 fail，namedEntity 不产生 unknown', () => {
  const r = scoreSsd({ name: '', descriptions: ['SATA SSD 2.5 INCH'] })
  const g1 = r.gates.find((g) => g.id === 'G1')
  assert.equal(g1.verdict, 'fail')
  assert.equal(r.hardFail, true)
  assert.equal(r.tier, 'D')
  assert.equal(r.needsEvidence, false)
})

await test('三态：两种策略同时命中时 cap_tier 优先', () => {
  // 带 G7 人工门槛，才能让分数真的走到 A，再由 cap_tier 压到 B；
  // 否则 tier 本来就被「生产属性待核」压着，这条用例证明不了 cap_tier 生效。
  const template = {
    tierThresholds: { A: 75, B: 60, C: 45 },
    doubleGate: [{ key: 'scaleActivity', label: '规模', min: 1 }],
    gates: [
      { id: 'G1', label: '主体可识别', rule: 'namedEntity' },
      { id: 'G7', label: '有生产属性', rule: 'productionVerified', manual: true },
      { id: 'G2', label: '品类对味', rule: 'categoryMatch', unknownPolicy: 'require_evidence' },
      { id: 'G3', label: '编码在目标码族白名单内', rule: 'codeWhitelist', unknownPolicy: 'cap_tier' },
    ],
    dimensions: [{ key: 'scaleActivity', label: '规模与活跃度', max: 100, rule: 'scaleActivity' }],
  }
  const r = scoreAccount({
    name: 'Acme', domain: 'acme.example', descriptions: [], hsCodes: [],
    productionVerified: true,
    shipment: { shipmentCount: 20, daysSinceLastShipment: 30 },
  }, {
    template,
    dictionaries: { categoryWords: ['ssd'], codeWhitelist: { include: ['85235111'], exclude: [] } },
    scoring: config.scoring,
  })
  assert.equal(r.unknownGates.length, 2)
  assert.equal(r.hardFail, false)
  assert.equal(r.tier, 'B', `cap_tier 优先，应压到 B，实际 ${r.tier}（分 ${r.score}）`)
  assert.match(r.tierReason, /最高 B/)
  assert.match(r.tierReason, /待补证/, '两条理由都要写出来，不能只说压层级')
  assert.equal(r.needsEvidence, true)
})

await test('三态：没有 unknown 门槛时结果与改造前一致', () => {
  // 54 个真实账户走的就是这条路：hsCodes 与 descriptions 都齐，不许受策略影响
  const r = scoreSsd({ descriptions: ['SATA SSD 2.5 INCH'] })
  assert.equal(r.unknownGates.length, 0)
  assert.equal(r.needsEvidence, false)
  assert.equal(r.hardFail, false)
  assert.equal(r.tier, 'A')
  assert.ok(!r.tierReason.includes('补证') && !r.tierReason.includes('最高 B'), `不该混入 unknown 措辞：${r.tierReason}`)
})

// ===========================================================================
// 二、关键人识别：多标签 + 决策人三态，不是命中词就定论
// ===========================================================================

await test('职能标签：助理采购经理同时是采购经办和公司窗口', () => {
  const r = classifyFunctionTags('Assistant Purchasing Manager')
  assert.ok(r.functionTags.includes('purchasing'), '含采购职责，应有采购经办标签')
  assert.ok(r.functionTags.includes('company_window'), '助理身份也是对外窗口，两个标签都保留')
  assert.ok(r.confidence >= 0.6, `置信度应较高，实际 ${r.confidence}`)
})

await test('职能标签：assistant to the MD 只是窗口', () => {
  const r = classifyFunctionTags('Assistant to the Managing Director')
  assert.deepEqual(r.functionTags, ['company_window'], '「助理 + 对象」结构不继承对象职能')
  assert.ok(r.confidence >= 0.7)
})

await test('职能标签：老板本人是拍板管钱', () => {
  const r = classifyFunctionTags('Managing Director')
  assert.ok(r.functionTags.includes('decision'))
  assert.ok(r.confidence >= 0.85)
  assert.equal(suggestDecisionMaker(r.functionTags).isDecisionMaker, true)
})

await test('职能标签：技术专员也打技术标签，只是置信度低', () => {
  // 多标签体系不再因为职级低就丢掉职能：标签说"他管技术"，三态字段说"他不拍板"
  const r = classifyFunctionTags('Quality Engineer')
  assert.ok(r.functionTags.includes('technical'), '技术职能要保留')
  assert.ok(r.confidence <= 0.7, `专员级置信度应偏低，实际 ${r.confidence}`)
  assert.equal(suggestDecisionMaker(r.functionTags).isDecisionMaker, false, '但不拍板')
})

await test('职能标签：只有职级没有职能时留空标签', () => {
  // "Director" 只有职级、没有说明管什么，不该假定他管采购
  const r = classifyFunctionTags('Director')
  assert.deepEqual(r.functionTags, [])
  assert.ok(r.confidence <= 0.3, `职能不明时置信度应低，实际 ${r.confidence}`)
})

await test('职能标签：空职位和乱码都返回空标签且置信度低', () => {
  assert.deepEqual(classifyFunctionTags('').functionTags, [])
  assert.equal(classifyFunctionTags('').confidence, 0)
  const gibberish = classifyFunctionTags('xyz abc')
  assert.deepEqual(gibberish.functionTags, [])
  assert.ok(gibberish.confidence <= 0.2)
})

await test('决策人三态：true / false / null 三种都有明确来源', () => {
  assert.equal(suggestDecisionMaker(['decision']).isDecisionMaker, true, '一把手拍板')
  assert.equal(suggestDecisionMaker(['purchasing'], { companySize: 'large' }).isDecisionMaker, false, '大企业采购只经手')
  assert.equal(suggestDecisionMaker(['purchasing'], { companySize: 'small' }).isDecisionMaker, null, '中小企业采购常拍板，但要人确认')
  assert.equal(suggestDecisionMaker(['purchasing']).isDecisionMaker, null, '规模未知不判死')
  assert.equal(suggestDecisionMaker(['technical']).isDecisionMaker, false)
  assert.equal(suggestDecisionMaker([]).isDecisionMaker, null)
})

await test('渠道可信度：官网最高，邮箱格式推测最低', () => {
  assert.ok(channelTrust('official_site') > channelTrust('google_search'))
  assert.ok(channelTrust('linkedin_person') > channelTrust('pattern_guess'))
  assert.ok(channelTrust('pattern_guess') < 0.3)
  assert.equal(CONTACT_CHANNELS[0].trust, Math.max(...CONTACT_CHANNELS.map((c) => c.trust)))
})

await test('关键人可信度：职能准 + 渠道差 = 低分（乘法不是加法）', () => {
  const good = assessContactQuality({
    name: 'John Smith', title: 'Purchasing Manager', linkedin: 'https://linkedin.com/in/x',
    functionTags: ['purchasing'], tagConfidence: 0.9,
    emails: [{ address: 'j@x.com', type: 'personal', verifyStatus: 'smtp_valid', channel: 'official_site' }],
  })
  // 同样是这个人，邮箱是猜出来的、还没验证
  const guessed = assessContactQuality({
    name: 'John Smith', title: 'Purchasing Manager', linkedin: 'https://linkedin.com/in/x',
    functionTags: ['purchasing'], tagConfidence: 0.9,
    emails: [{ address: 'j@x.com', type: 'personal', verifyStatus: 'unverified', channel: 'pattern_guess' }],
  })
  // 只有猜的邮箱、没有其他通道：先看这个纯场景
  const guessedOnly = assessContactQuality({
    name: 'John Smith', title: 'Purchasing Manager',
    functionTags: ['purchasing'], tagConfidence: 0.9,
    emails: [{ address: 'j@x.com', type: 'personal', verifyStatus: 'unverified', channel: 'pattern_guess' }],
  })
  assert.ok(good.score >= 60, `好渠道应 ≥60，实际 ${good.score}`)
  assert.equal(good.label, 'high')
  // 猜出来的邮箱不能单独把人推到高分
  assert.ok(guessedOnly.score <= 25, `只有猜的邮箱应 ≤25，实际 ${guessedOnly.score}`)
  assert.equal(guessedOnly.label, 'low')
  assert.equal(guessedOnly.emailReady, false, '未验证的推测邮箱不能算可发开发信')
  assert.ok(guessedOnly.reason.includes('低可信渠道') || guessedOnly.reason.includes('未经验证'))
  // 但有 LinkedIn 私信兜底时，这个人仍然可以触达——分数降下来不等于没线索
  assert.ok(guessed.score < good.score, '渠道变差分数必须下降')
  assert.equal(guessed.reachReady, true, 'LinkedIn 是可触达通道')
})

await test('关键人可信度：退信地址从通道里剔除', () => {
  // 只有这一个邮箱，退了就真的没有通道了
  const dead = assessContactQuality({
    name: 'A B', title: 'Purchasing Manager',
    functionTags: ['purchasing'], tagConfidence: 0.9,
    emails: [{ address: 'a@x.com', type: 'personal', verifyStatus: 'hard_bounce', channel: 'official_site' }],
  })
  assert.equal(dead.score, 0)
  assert.equal(dead.emailReady, false)
  assert.equal(dead.reachReady, false)
  assert.equal(dead.topChannels.length, 0, '硬退地址不该出现在通道清单里')

  // 退信不等于这个人不可达：还有 LinkedIn 时照常算可达
  const withOther = assessContactQuality({
    name: 'A B', title: 'Purchasing Manager', linkedin: 'x',
    functionTags: ['purchasing'], tagConfidence: 0.9,
    emails: [{ address: 'a@x.com', type: 'personal', verifyStatus: 'hard_bounce', channel: 'official_site' }],
  })
  assert.ok(withOther.score > 0)
  assert.equal(withOther.emailReady, false, '退信地址不能算可发开发信')
  assert.ok(withOther.topChannels.every((c) => !c.type.startsWith('email_')))
})

await test('关键人可信度：人工确认过职能或决策人判断都拿满分权重', () => {
  const base = {
    name: 'A B', title: 'Unknown Role', linkedin: 'x',
    tagConfidence: 0.1,
    // 0.85 下限只对"人工确认这是拍板人"生效，所以这个字段要是 true
    isDecisionMaker: true,
    emails: [{ address: 'a@x.com', type: 'personal', verifyStatus: 'smtp_valid', channel: 'official_site' }],
  }
  const auto = assessContactQuality(base)
  const byTag = assessContactQuality({ ...base, tagVerifiedBy: 'human' })
  const byDecision = assessContactQuality({ ...base, decisionMakerVerifiedBy: 'human' })
  assert.ok(byTag.score > auto.score, '人工确认职能应该提高分数')
  assert.ok(byDecision.score > auto.score, '人工确认拍板人也应该提高分数')
  // 职能标签人工确认拿满权重 1.0，拍板人确认只给 0.85 下限，
  // 因为拍板人身份不改变"这个岗位管不管采购"这件事
  assert.ok(byTag.score >= byDecision.score)
  assert.equal(byDecision.factors.tagConfidence, 85)

  // 人工确认"不是拍板人"时不给下限：那样会把经办岗抬成决策人
  const notDm = assessContactQuality({ ...base, isDecisionMaker: false, decisionMakerVerifiedBy: 'human' })
  assert.equal(notDm.factors.tagConfidence, 10)
})

// ===========================================================================
// 二之二、25 号文 4.5 节校准表：17 个场景逐个断言（允许 ±2 分）
// 这张表是把"新公式到底给多少分"钉死的唯一依据，以后改通道价值或来源
// 可信度，这里会先红。
// ===========================================================================

await test('校准表：17 个场景的分数与可发信判定', () => {
  // 标准人物：General Director，职能置信度 0.9，有姓名有职位
  const person = { name: 'Tran Van Hung', title: 'General Director', tagConfidence: 0.9 }
  const email = (type, verifyStatus, channel) => ({
    ...person, emails: [{ address: type === 'role' ? 'info@x.com' : 'a@x.com', type, verifyStatus, channel }],
  })

  const cases = [
    // [场景, 联系人, 期望分, 期望等级, 期望 emailReady]
    ['仅官网 WhatsApp', { ...person, whatsapp: '8490', sourceChannel: 'official_site' }, 57, 'medium', false],
    ['仅官网电话', { ...person, phones: [{ value: '8490', channel: 'official_site' }] }, 53, 'medium', false],
    ['仅 LinkedIn 个人页', { ...person, linkedin: 'https://linkedin.com/in/x' }, 49, 'medium', false],
    ['仅 Zalo', { ...person, zalo: '8490', sourceChannel: 'official_site' }, 45, 'medium', false],
    ['WhatsApp + 电话', {
      ...person, whatsapp: '8490', phones: [{ value: '8490', channel: 'official_site' }], sourceChannel: 'official_site',
    }, 65, 'high', false],
    ['人名邮箱 catch-all', email('personal', 'catchall', 'official_site'), 81, 'high', true],
    ['人名邮箱 mx_ok', email('personal', 'mx_ok', 'official_site'), 81, 'high', true],
    ['人名邮箱 smtp_valid', email('personal', 'smtp_valid', 'official_site'), 81, 'high', true],
    ['岗位邮箱 mx_ok', email('role', 'mx_ok', 'official_site'), 69, 'high', true],
    ['岗位邮箱 硬退', email('role', 'hard_bounce', 'official_site'), 0, 'low', false],
    ['人名邮箱 软退', email('personal', 'soft_bounce', 'official_site'), 41, 'medium', false],
    ['格式推测 + 未验证', email('personal', 'unverified', 'pattern_guess'), 23, 'low', false],
    ['官网直读 + 未验证', email('personal', 'unverified', 'official_site'), 81, 'high', false],
    ['人名邮箱 + WhatsApp', {
      ...email('personal', 'mx_ok', 'official_site'), whatsapp: '8490', sourceChannel: 'official_site',
    }, 90, 'high', true],
    ['人名邮箱 + WhatsApp + 电话', {
      ...email('personal', 'smtp_valid', 'official_site'),
      whatsapp: '8490', phones: [{ value: '8490', channel: 'official_site' }], sourceChannel: 'official_site',
    }, 90, 'high', true],
    ['登记库只给姓名职位', { ...person, sourceChannel: 'registry' }, 0, 'low', false],
    // 最后一行与前 16 行不同：姓名未知、职能置信度 0.6、完整度 0.5
    ['无姓名，仅岗位邮箱', {
      title: 'Sales mailbox', tagConfidence: 0.6,
      emails: [{ address: 'sales@x.com', type: 'role', verifyStatus: 'mx_ok', channel: 'official_site' }],
    }, 23, 'low', true],
  ]

  for (const [label, contact, expected, tier, canMail] of cases) {
    const q = assessContactQuality(contact)
    assert.ok(Math.abs(q.score - expected) <= 2, `${label}：期望 ${expected}±2，实际 ${q.score}`)
    assert.equal(q.label, tier, `${label}：等级应为 ${tier}，实际 ${q.label}`)
    assert.equal(q.emailReady, canMail, `${label}：emailReady 应为 ${canMail}`)
  }
})

await test('校准表：两条要单独说明的场景', () => {
  const person = { name: 'Tran Van Hung', title: 'General Director', tagConfidence: 0.9 }
  // 官网直读但未验证：分数高、发不了。分数与能否发信是两条输出。
  const official = assessContactQuality({
    ...person, emails: [{ address: 'a@x.com', type: 'personal', verifyStatus: 'unverified', channel: 'official_site' }],
  })
  assert.ok(official.score > 70)
  assert.equal(official.emailReady, false)

  // 无姓名但岗位邮箱：分数低、可以发
  const noName = assessContactQuality({
    title: 'Sales mailbox', tagConfidence: 0.6,
    emails: [{ address: 'sales@x.com', type: 'role', verifyStatus: 'mx_ok', channel: 'official_site' }],
  })
  assert.ok(noName.score < 30)
  assert.equal(noName.emailReady, true)
})

await test('校准表：catch-all 不降权，与同源 mx_ok 同分', () => {
  const mk = (verifyStatus) => assessContactQuality({
    name: 'Tran Van Hung', title: 'General Director', tagConfidence: 0.9,
    emails: [{ address: 'a@x.com', type: 'personal', verifyStatus, channel: 'official_site' }],
  })
  const catchall = mk('catchall')
  const mxOk = mk('mx_ok')
  assert.ok(Math.abs(catchall.score - mxOk.score) <= 2, `catch-all 不应低于 mx_ok：${catchall.score} vs ${mxOk.score}`)
  assert.equal(catchall.emailReady, true, 'catch-all 算可发，只是无法证明')
})

await test('校准表：多通道只叠加一层次强，reach 封顶 1', () => {
  const person = { name: 'Tran Van Hung', title: 'General Director', tagConfidence: 0.9 }
  const three = assessContactQuality({
    ...person,
    emails: [{ address: 'a@x.com', type: 'personal', verifyStatus: 'smtp_valid', channel: 'official_site' }],
    whatsapp: '8490',
    phones: [{ value: '8490', channel: 'official_site' }],
    sourceChannel: 'official_site',
  })
  assert.ok(three.factors.reach <= 100, `reach 不应超过 100，实际 ${three.factors.reach}`)
  assert.equal(three.score, 90, '三通道分数封顶在 90，不是 100')
  // 堆通道能把分数推高，但推不过 tag 与完整度的乘积
  assert.ok(three.topChannels.length <= 3)
})

// ===========================================================================
// 三、服务层：多产品线混合打分
// ===========================================================================

await test('同一批次里不同产品线各用各的评分卡', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-line-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const ssdBatch = await service.createBatch({ name: 'SSD 批', productLine: 'SATA-SSD', country: '马来西亚' })
    const dimmBatch = await service.createBatch({ name: 'RDIMM 批', productLine: 'RDIMM', country: '印度' })

    await service.importRows(ssdBatch.id, [{
      name: 'SSD Buyer Sdn Bhd', domain: 'ssdbuyer.example', hsCode: '85235111',
      description: 'SATA SOLID STATE DRIVE 2.5 INCH',
      shipmentCount: 12, daysSinceLastShipment: 30, supplierCount: 4,
    }])
    await service.importRows(dimmBatch.id, [{
      name: 'Dimm Buyer Pvt Ltd', domain: 'dimmbuyer.example', hsCode: '84733090',
      description: 'RDIMM DDR5 32GB SERVER MEMORY',
      shipmentCount: 9, daysSinceLastShipment: 25, supplierCount: 3,
    }])

    const summary = await service.scoreBatch()
    assert.equal(summary.scored, 2)
    assert.ok(summary.byLine['SATA-SSD'], '应按产品线分组统计')
    assert.ok(summary.byLine.RDIMM)

    const state = await service.state()
    const ssdAccount = Object.values(state.accounts).find((a) => a.productLine === 'SATA-SSD')
    const dimmAccount = Object.values(state.accounts).find((a) => a.productLine === 'RDIMM')

    // 两条线的门槛 label 不同（G6 一个是"非软件载体"，一个是"非纯裸元件采购"）
    const ssdG6 = ssdAccount.fitDetail.gates.find((g) => g.id === 'G6')
    const dimmG6 = dimmAccount.fitDetail.gates.find((g) => g.id === 'G6')
    assert.notEqual(ssdG6.label, dimmG6.label, '两条线的 G6 应该不是同一个意思')

    // 维度也不同
    assert.ok(ssdAccount.fitDetail.parts.some((p) => p.key === 'productMix'))
    assert.ok(dimmAccount.fitDetail.parts.some((p) => p.key === 'levelMatch'))

    // 评分卡视图按线给规则
    const card = await service.scorecard()
    assert.ok(card.rules['SATA-SSD'], '缺 SSD 分层规则')
    assert.ok(card.rules.RDIMM, '缺 RDIMM 分层规则')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('产品线清单能回答"换线会变成什么样"', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-lines-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const cards = await service.productLineCards()
    assert.equal(cards.lines.length, 3)
    const keys = cards.lines.map((l) => l.key).sort()
    assert.deepEqual(keys, ['RDIMM', 'SATA-SSD', 'eMMC'])

    const ssd = cards.lines.find((l) => l.key === 'SATA-SSD')
    assert.equal(ssd.gates.length, 7)
    assert.equal(ssd.dimensions.length, 5)
    assert.ok(ssd.gates.some((g) => g.id === 'G6' && g.label === '非软件载体'))

    const dimm = cards.lines.find((l) => l.key === 'RDIMM')
    assert.ok(dimm.gates.some((g) => g.id === 'G6' && g.label === '非纯裸元件采购'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('关键人渠道清单与瀑布顺序齐备', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-channels-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const info = service.contactChannels()
    assert.ok(info.channels.length >= 5)
    assert.equal(info.waterfall[0], 'official_site', '瀑布第一档应是官网')
    // 四层改造后，渠道按职能标签匹配，不再按单一角色
    assert.ok(info.tagFit.purchasing.includes('linkedin_person'))
    // 每个渠道都要有说明，不能只给个名字
    for (const c of info.channels) {
      assert.ok(c.key && c.label && c.note, `渠道 ${c.key} 信息不全`)
      assert.ok(typeof c.trust === 'number' && c.trust > 0 && c.trust <= 1)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('账户级决策人覆盖度与深挖就绪判定', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-quality-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({ name: '测试', productLine: 'SATA-SSD', country: '马来西亚' })
    await service.importRows(batch.id, [{
      name: 'Aurora Storage', domain: 'aurora.example', hsCode: '85235111',
      description: 'SATA SSD', shipmentCount: 10,
    }])
    const state = await service.state()
    const account = Object.values(state.accounts)[0]

    // 只有一个角色邮箱：未就绪
    await service.upsertContact({
      accountId: account.id,
      title: 'Sales mailbox',
      emails: ['sales@aurora.example'],
      channel: 'official_site',
    })
    let quality = await service.contactQuality(account.id)
    assert.equal(quality.ready, false)
    assert.ok(quality.gaps.length > 0)

    // 补一个采购经理，官网渠道 + SMTP 验证
    const contact = await service.upsertContact({
      accountId: account.id,
      name: 'Lim Wei Ming',
      title: 'Purchasing Manager',
      emails: ['weiming@aurora.example'],
      linkedin: 'https://linkedin.com/in/x',
      channel: 'official_site',
      sourceUrl: 'https://aurora.example/team',
    })
    await service.updateEmailVerification(contact.id, 'weiming@aurora.example', 'smtp_valid')

    quality = await service.contactQuality(account.id)
    // 采购经理在中小企业常直接拍板，但公司规模未知 → 三态为 null（可能拍板，需确认）
    assert.equal(quality.coverage.purchasing, 1, '应统计到 1 个采购经办')
    assert.equal(quality.decisionMakerPending, true, '采购经理在规模未知时应标为待确认拍板人')
    assert.equal(quality.hasDecisionMaker, false, '待确认不算已确认拍板人')
    assert.equal(quality.ready, false, `未确认拍板人前不应判定就绪，实际 gaps: ${quality.gaps.join('/')}`)
    const top = quality.rows[0]
    assert.ok(top.quality.score >= 60, `采购经理可信度应 ≥60，实际 ${top.quality.score}`)
    assert.equal(top.emails[0].channelTrust, 0.9, '官网渠道可信度应为 0.9')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('档案分组：一个人命中多个标签时同时出现在多个分组里', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-multitag-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({ name: '测试', productLine: 'SATA-SSD', country: '马来西亚' })
    await service.importRows(batch.id, [{
      name: 'Aurora Storage', domain: 'aurora.example', hsCode: '85235111',
      description: 'SATA SSD', shipmentCount: 10,
    }])
    const state = await service.state()
    const account = Object.values(state.accounts)[0]

    // 「助理采购经理」既是采购经办，也是公司对外窗口——两个标签都要保留
    const contact = await service.upsertContact({
      accountId: account.id,
      name: 'Lim Wei Ming',
      title: 'Assistant Purchasing Manager',
      emails: ['weiming@aurora.example'],
      channel: 'official_site',
    })
    assert.deepEqual(
      [...contact.functionTags].sort(),
      ['company_window', 'purchasing'],
      `应同时拿到两个标签，实际 ${JSON.stringify(contact.functionTags)}`,
    )

    const detail = await service.accountDetail(account.id)
    assert.equal(detail.grouped.purchasing.length, 1, '采购分组应有这个人')
    assert.equal(detail.grouped.company_window.length, 1, '窗口分组也应有这个人')
    // 同一个人被两组各算一次，是刻意的：分组回答"谁负责这块"，不是"一共几个人"
    assert.equal(detail.grouped.purchasing[0].id, detail.grouped.company_window[0].id)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('决策人三态：人工写 true / false 后不会再被自动判断覆盖', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-dm-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({ name: '测试', productLine: 'SATA-SSD', country: '马来西亚' })
    await service.importRows(batch.id, [{
      name: 'Aurora Storage', domain: 'aurora.example', hsCode: '85235111',
      description: 'SATA SSD', shipmentCount: 10,
    }])
    const state = await service.state()
    const account = Object.values(state.accounts)[0]

    // 采购岗 + 规模未知 → 自动判 null
    const auto = await service.upsertContact({
      accountId: account.id, name: 'A One', title: 'Purchasing Manager',
      emails: ['a1@aurora.example'], channel: 'official_site',
    })
    assert.equal(auto.isDecisionMaker, null, '规模未知时采购岗应判 null，不判死')
    assert.equal(auto.decisionMakerVerifiedBy, '', '自动判断不算人工确认')

    // 人工确认他能拍板 → true，并记录是谁确认的
    const confirmed = await service.upsertContact({
      accountId: account.id, name: 'A One', title: 'Purchasing Manager',
      emails: ['a1@aurora.example'], channel: 'official_site',
      isDecisionMaker: true, decisionMakerBasis: '老板确认过由他签字',
    })
    assert.equal(confirmed.isDecisionMaker, true)
    assert.equal(confirmed.decisionMakerVerifiedBy, 'human')

    // 再写一次但没带 isDecisionMaker：人工结论必须保留，不能被自动判断拉回 null
    const again = await service.upsertContact({
      accountId: account.id, name: 'A One', title: 'Purchasing Manager',
      emails: ['a1@aurora.example'], channel: 'official_site',
    })
    assert.equal(again.isDecisionMaker, true, '不带 isDecisionMaker 时不该改写已有的人工结论')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('决策人三态：明确判 false 与「还没判断」是两回事', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-dmfalse-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({ name: '测试', productLine: 'SATA-SSD', country: '马来西亚' })
    await service.importRows(batch.id, [{
      name: 'Aurora Storage', domain: 'aurora.example', hsCode: '85235111',
      description: 'SATA SSD', shipmentCount: 10,
    }])
    const state = await service.state()
    const account = Object.values(state.accounts)[0]

    // 技术岗：明确不拍板（false），不是"没判断"
    const tech = await service.upsertContact({
      accountId: account.id, name: 'T One', title: 'Quality Engineer',
      emails: ['t1@aurora.example'], channel: 'official_site',
    })
    assert.deepEqual(tech.functionTags, ['technical'])
    assert.equal(tech.isDecisionMaker, false, '技术岗应判 false')

    const quality = await service.contactQuality(account.id)
    assert.equal(quality.hasDecisionMaker, false)
    assert.equal(
      quality.decisionMakerPending, false,
      '明确 false 的人不算「待确认拍板人」，否则账户永远带着一个假缺口',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('账户就绪：只有 WhatsApp 的拍板人也算缺邮箱，不算不可达', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-missing-email-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({ name: '测试', productLine: 'SATA-SSD', country: '马来西亚' })
    await service.importRows(batch.id, [{
      name: 'Aurora Storage', domain: 'aurora.example', hsCode: '85235111',
      description: 'SATA SSD', shipmentCount: 10,
    }])
    const state = await service.state()
    const account = Object.values(state.accounts)[0]

    // 拍板人只有 WhatsApp，一个邮箱都没有
    await service.upsertContact({
      accountId: account.id,
      name: 'Tran Van Hung',
      title: 'General Director',
      whatsapp: '84900000000',
      isDecisionMaker: true,
      decisionMakerBasis: '人工核对：总经理能拍板',
      channel: 'official_site',
    })

    const quality = await service.contactQuality(account.id)
    assert.equal(quality.hasDecisionMaker, true)
    assert.equal(quality.ready, false, '没有可用邮箱，不能算就绪')
    assert.equal(quality.missingEmail, true, '缺邮箱要单独标出来')
    assert.ok(
      quality.gaps.every((g) => !g.includes('不可达')),
      `能通过 WhatsApp 联系上，gaps 里不该出现「不可达」：${quality.gaps.join('/')}`,
    )
    assert.ok(
      quality.gaps.some((g) => g.includes('缺邮箱')),
      `gaps 应说明缺邮箱：${quality.gaps.join('/')}`,
    )
    // 账户汇总也要分开数：能触达 1 人，能发信 0 人
    const after = await service.state()
    const summary = Object.values(after.accounts)[0].contactSummary
    assert.equal(summary.whatsappCount, 1)
    assert.equal(summary.emailReadyCount, 0)
    assert.equal(summary.reachReadyCount, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 关键人排序：按主体性质决定先联系谁
//
// 守的是「档案页的联系人顺序确实按 rolePriority 排」，而不是碰巧按建档顺序排。
// 排序依据只用结构化字段（标签、三态、可发信、可信度），不用展示文案。
// ===========================================================================

await test('关键人排序：贸易商先找老板，终端客户也先找老板，但渠道商先找采购', () => {
  // 同一个人的数据，只换主体性质，顺序应当不同。若换性质后顺序不变，
  // 说明 rolePriority 根本没接上，排序只是在按别的字段碰巧排。
  const config = resolveConfig({})
  const boss = { id: 'C1', functionTags: ['decision'], isDecisionMaker: true, emails: [{ type: 'personal' }] }
  const buyer = { id: 'C2', functionTags: ['purchasing'], isDecisionMaker: true, emails: [{ type: 'role' }] }

  const order = (nature) => {
    const priority = config.rolePolicy.rolePriority[nature]
    const ranked = [boss, buyer].map((c) => ({
      id: c.id,
      rank: contactRank(c, {
        rolePriority: priority,
        emailReady: true,
        reachReady: true,
        trustScore: 70,
      }).rank,
    })).sort((a, b) => a.rank - b.rank)
    return ranked.map((r) => r.id).join(',')
  }

  // 终端与贸易商：拍板的人排第一
  assert.equal(order('terminal'), 'C1,C2', '终端客户应先找老板')
  assert.equal(order('trader'), 'C1,C2', '贸易商应先找老板')
  // 一级渠道：采购经办既选型又议价，排在老板前面
  assert.equal(order('channel_a'), 'C2,C1', '一级渠道应先找采购经办')
  // 五条序列都在，且含全部五个标签
  for (const nature of ['terminal', 'channel_a', 'channel_b', 'trader', 'unknown']) {
    const seq = config.rolePolicy.rolePriority[nature]
    assert.ok(Array.isArray(seq) && seq.length === 5, `${nature} 的优先序列不完整`)
    assert.deepEqual([...seq].sort(), [...FUNCTION_TAGS].sort(), `${nature} 的序列没覆盖全部职能标签`)
  }
})

await test('关键人排序：accountDetail 按主体性质排好序，并给出依据', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-rank-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({ name: '测试', productLine: 'SATA-SSD', country: '越南' })
    await service.importRows(batch.id, [{
      name: 'Aurora Tech', domain: 'aurora.example', hsCode: '85235111',
      description: 'SATA SSD', shipmentCount: 10,
    }])
    let state = await service.state()
    const account = Object.values(state.accounts)[0]

    // 一个人只有邮箱、没有通道；另一个没有任何联系方式。先建的排前面时，
    // 排序是否生效就看不出来了，所以故意把「该排后面的」先建。
    await service.upsertContact({
      accountId: account.id, name: 'Tran Van A', title: 'Sales Manager',
      emails: ['a@aurora.example'], channel: 'official_site',
    })
    await service.upsertContact({
      accountId: account.id, name: 'Nguyen Van B', title: 'Purchasing Manager',
      emails: ['b@aurora.example'], channel: 'official_site',
    })

    // 主体性质换成一类渠道：采购经办应排第一
    await service.store.mutate((s) => { s.accounts[account.id].entityNature = 'channel_a' })
    const detail = await service.accountDetail(account.id)
    assert.equal(detail.entityNature, 'channel_a')
    assert.deepEqual(detail.rolePriority, resolveConfig({}).rolePolicy.rolePriority.channel_a)
    assert.equal(detail.contacts[0].functionTags[0], 'purchasing',
      `一级渠道应把采购排第一，实际顺序 ${detail.contacts.map((c) => c.functionTags.join('/')).join(' > ')}`)
    // 每个人都要带排序依据，否则界面上顺序看起来是随机的
    for (const contact of detail.contacts) {
      assert.equal(typeof contact.rank, 'number', '联系人缺排序键')
      assert.ok(Array.isArray(contact.rankBasis) && contact.rankBasis.length > 0, '联系人缺排序依据')
    }

    // 换成贸易商：老板先排第一
    await service.upsertContact({
      accountId: account.id, name: 'Le Van C', title: 'General Director',
      emails: ['c@aurora.example'], channel: 'official_site',
    })
    await service.store.mutate((s) => { s.accounts[account.id].entityNature = 'trader' })
    const trading = await service.accountDetail(account.id)
    assert.equal(trading.contacts[0].functionTags[0], 'decision', '贸易商应把老板排第一')

    // 主体性质判不出来时按终端客户排，不能排成空序列
    await service.store.mutate((s) => { s.accounts[account.id].entityNature = 'unknown' })
    const unknown = await service.accountDetail(account.id)
    assert.deepEqual(unknown.rolePriority, resolveConfig({}).rolePolicy.rolePriority.unknown)
    assert.ok(unknown.contacts.length === 3)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('关键人排序：不传 rolePolicy 时职能标签判定与原来逐字一致', () => {
  // 历史 24 处调用点都不传第二参，配置没接上也不该让老账户的标签漂移
  const titles = [
    'Managing Director', 'Assistant Purchasing Manager', 'Engineering Manager',
    'Assistant to the Managing Director', 'Trưởng Phòng Mua Hàng', 'Nhân viên mua hàng',
    'Quality Engineer', '', 'xyz abc',
  ]
  const config = resolveConfig({})
  for (const title of titles) {
    const bare = classifyFunctionTags(title)
    const withPolicy = classifyFunctionTags(title, { rolePolicy: config.rolePolicy })
    assert.deepEqual(withPolicy.functionTags, bare.functionTags, `「${title}」的标签随配置变了`)
    assert.equal(withPolicy.confidence, bare.confidence, `「${title}」的置信度随配置变了`)
  }
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
