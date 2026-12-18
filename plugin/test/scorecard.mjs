// 评分卡与关键人可信度的回归测试。
// 重点验证两件用户关心的事：
//   1. 换产品线，评分标准跟着变（同一家公司，换线后门槛和维度都不同）
//   2. 关键人识别不是"命中一个词就定论"，而是带置信度和渠道可信度
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { classifyDmuRole, classifyEmailType, channelTrust, CONTACT_CHANNELS } from '../lib/model.js'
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
  assert.equal(dimmResult.tier, 'C')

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
// 二、关键人识别：带置信度，不是命中词就定论
// ===========================================================================

await test('角色判定：助理采购经理 ≠ 守门人', () => {
  const r = classifyDmuRole('Assistant Purchasing Manager')
  assert.equal(r.role, 'champion', '含采购职责，应判内部推动者而不是守门人')
  assert.ok(r.confidence >= 0.6, `置信度应较高，实际 ${r.confidence}`)
})

await test('角色判定：assistant to the MD 才是守门人', () => {
  const r = classifyDmuRole('Assistant to the Managing Director')
  assert.equal(r.role, 'gatekeeper')
  assert.ok(r.confidence >= 0.7)
})

await test('角色判定：老板本人是经济决策人', () => {
  const r = classifyDmuRole('Managing Director')
  assert.equal(r.role, 'economic_buyer')
  assert.ok(r.confidence >= 0.85)
})

await test('角色判定：技术专员标 unknown 而不是硬塞', () => {
  const r = classifyDmuRole('Quality Engineer')
  assert.equal(r.role, 'unknown', '专员级技术岗是否有采购否决权不明，应标未判定')
  assert.ok(r.confidence <= 0.4)
})

await test('角色判定：技术经理才是技术把关人', () => {
  const r = classifyDmuRole('Engineering Manager')
  assert.equal(r.role, 'technical_buyer')
})

await test('角色判定：只有职级没有职能时标 unknown 而不是硬塞', () => {
  // "Director" 只有职级、没有说明管什么，不该假定他管采购
  const r = classifyDmuRole('Director')
  assert.equal(r.role, 'unknown')
  assert.ok(r.confidence <= 0.3, `职能不明时置信度应低，实际 ${r.confidence}`)
})

await test('角色判定：有明确所有权职能的职位给高置信度', () => {
  const r = classifyDmuRole('General Manager')
  assert.equal(r.role, 'economic_buyer')
  assert.ok(r.confidence >= 0.85)
})

await test('角色判定：空职位和乱码都返回 unknown 且置信度为 0', () => {
  assert.equal(classifyDmuRole('').role, 'unknown')
  assert.equal(classifyDmuRole('').confidence, 0)
  const gibberish = classifyDmuRole('xyz abc')
  assert.equal(gibberish.role, 'unknown')
  assert.ok(gibberish.confidence <= 0.2)
})

await test('渠道可信度：官网最高，邮箱格式推测最低', () => {
  assert.ok(channelTrust('official_site') > channelTrust('google_search'))
  assert.ok(channelTrust('linkedin_person') > channelTrust('pattern_guess'))
  assert.ok(channelTrust('pattern_guess') < 0.3)
  assert.equal(CONTACT_CHANNELS[0].trust, Math.max(...CONTACT_CHANNELS.map((c) => c.trust)))
})

await test('关键人可信度：角色准 + 渠道差 = 低分（乘法不是加法）', () => {
  const good = assessContactQuality({
    name: 'John Smith', title: 'Purchasing Manager', linkedin: 'https://linkedin.com/in/x',
    role: 'champion', roleConfidence: 0.9,
    emails: [{ address: 'j@x.com', type: 'personal', verifyStatus: 'smtp_valid', channel: 'official_site' }],
  })
  const guessed = assessContactQuality({
    name: 'John Smith', title: 'Purchasing Manager', linkedin: 'https://linkedin.com/in/x',
    role: 'champion', roleConfidence: 0.9,
    emails: [{ address: 'j@x.com', type: 'personal', verifyStatus: 'unverified', channel: 'pattern_guess' }],
  })
  assert.ok(good.score >= 60, `好渠道应 ≥60，实际 ${good.score}`)
  assert.ok(guessed.score < 30, `猜的邮箱应 <30，实际 ${guessed.score}`)
  assert.equal(good.label, 'high')
  assert.equal(guessed.label, 'low')
  assert.ok(guessed.reason.includes('低可信渠道') || guessed.reason.includes('未经验证'))
})

await test('关键人可信度：退信地址直接不及格', () => {
  const dead = assessContactQuality({
    name: 'A B', title: 'Purchasing Manager', linkedin: 'x',
    role: 'champion', roleConfidence: 0.9,
    emails: [{ address: 'a@x.com', type: 'personal', verifyStatus: 'hard_bounce', channel: 'official_site' }],
  })
  assert.equal(dead.score, 0)
})

await test('关键人可信度：人工确认过的角色拿满分权重', () => {
  const base = {
    name: 'A B', title: 'Unknown Role', linkedin: 'x',
    roleConfidence: 0.1,
    emails: [{ address: 'a@x.com', type: 'personal', verifyStatus: 'smtp_valid', channel: 'official_site' }],
  }
  const auto = assessContactQuality(base)
  const human = assessContactQuality({ ...base, roleVerifiedBy: 'human' })
  assert.ok(human.score > auto.score, '人工确认应该提高分数')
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
    assert.ok(info.roleFit.champion.includes('linkedin_person'))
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
    assert.equal(quality.coverage.champion, 1)
    assert.equal(quality.ready, true, `应判定为可联系，实际 gaps: ${quality.gaps.join('/')}`)
    const top = quality.rows[0]
    assert.ok(top.quality.score >= 60, `采购经理可信度应 ≥60，实际 ${top.quality.score}`)
    assert.equal(top.emails[0].channelTrust, 0.9, '官网渠道可信度应为 0.9')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
