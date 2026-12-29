// 评分卡编辑（方案 B）的回归测试：
// 校验、预览不落盘、保存走回调、阈值关系、满分必须 100。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  resolveConfig, lineScorecard, lineDictionaries, resolveLineDictionaries,
  validateScorecardPatch, buildPatchedScorecard,
} from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'
import { ENGINE_VERSION } from '../lib/profile.js'
import {
  scoreAccount, UNKNOWN_POLICIES, UNKNOWN_CAPABLE_RULES, gateSupportsUnknownPolicy,
} from '../lib/scoring.js'

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

const config = resolveConfig({})

// ===========================================================================
// 一、纯校验逻辑
// ===========================================================================

await test('原评分卡本身能通过校验', () => {
  for (const line of ['SATA-SSD', 'RDIMM', 'eMMC']) {
    const tpl = lineScorecard(config, line)
    const { errors } = validateScorecardPatch(tpl, {})
    assert.deepEqual(errors, [], `${line} 原卡校验失败：${errors.join('；')}`)
  }
})

await test('满分合计不等于 100 时拒绝', () => {
  const tpl = lineScorecard(config, 'SATA-SSD')
  const { errors } = validateScorecardPatch(tpl, {
    weights: { categoryStrength: 40 }, // 原 30 → 40，合计变成 100+10=110
  })
  assert.ok(errors.some((e) => e.includes('必须为 100')), `应报满分错误，实际：${errors.join('；')}`)
})

await test('负数和非整数满分被拒绝', () => {
  const tpl = lineScorecard(config, 'SATA-SSD')
  const neg = validateScorecardPatch(tpl, { weights: { categoryStrength: -5 } })
  assert.ok(neg.errors.some((e) => e.includes('非负')), '应报负数错误')

  const frac = validateScorecardPatch(tpl, { weights: { categoryStrength: 30.5 } })
  assert.ok(frac.errors.some((e) => e.includes('整数')), '应报非整数错误')
})

await test('A 阈值必须大于 B 阈值', () => {
  const tpl = lineScorecard(config, 'SATA-SSD')
  const { errors } = validateScorecardPatch(tpl, { tierThresholds: { A: 50, B: 50 } })
  assert.ok(errors.some((e) => e.includes('必须大于')), `应报阈值关系错误，实际：${errors.join('；')}`)
})

await test('合法改动能生成候选评分卡', () => {
  const tpl = lineScorecard(config, 'SATA-SSD')
  // 把对味 30→20，规模 25→35，合计仍 100
  const built = buildPatchedScorecard(tpl, {
    weights: { categoryStrength: 20, scaleActivity: 35 },
    tierThresholds: { A: 80, B: 55 },
  })
  assert.deepEqual(built.errors, [])
  const sum = built.template.dimensions.reduce((s, d) => s + d.max, 0)
  assert.equal(sum, 100)
  assert.equal(built.template.tierThresholds.A, 80)
  assert.equal(built.template.tierThresholds.B, 55)
})

// ===========================================================================
// 一之二、门槛 unknown 策略的编辑
//
// 这一层守的是「界面能碰到、而且碰到的确实是它」：策略可以改，规则与 params
// 不能跟着被界面覆盖，不会返回 unknown 的门槛不许配了白配。
// ===========================================================================

await test('门槛策略：改 unknownPolicy 不动 rule 与 params', () => {
  const tpl = lineScorecard(config, 'eMMC')
  const before = tpl.gates.find((g) => g.id === 'G6')
  assert.ok(before.params, '这条用例要挑带 params 的门槛，取错了就证明不了什么')

  const built = buildPatchedScorecard(tpl, { gates: { G2: 'cap_tier', G3: null } })
  assert.deepEqual(built.errors, [])
  const g2 = built.template.gates.find((g) => g.id === 'G2')
  const g3 = built.template.gates.find((g) => g.id === 'G3')
  assert.equal(g2.unknownPolicy, 'cap_tier', 'G2 的策略应被改成 cap_tier')
  assert.equal(g3.unknownPolicy, undefined, 'null 表示撤掉显式设置，字段要整个去掉')
  assert.equal(g2.rule, 'categoryMatch', '策略改动不能顺手改掉规则名')

  const g6 = built.template.gates.find((g) => g.id === 'G6')
  assert.deepEqual(g6.params, before.params, 'params 不在可编辑范围，必须原样带过去')
  assert.equal(g6.rule, before.rule)
})

await test('门槛策略：不改 gates 时其它字段一个都不变', () => {
  const tpl = lineScorecard(config, 'SATA-SSD')
  const built = buildPatchedScorecard(tpl, { tierThresholds: { A: 80 } })
  assert.deepEqual(built.errors, [])
  // 门槛整块保持原样（引用同一批对象没关系，内容要一致）
  assert.deepEqual(built.template.gates, tpl.gates, '没碰门槛就不该动它')
})

await test('门槛策略：未知取值、未知门槛编号都拒绝', () => {
  const tpl = lineScorecard(config, 'SATA-SSD')
  const bad = validateScorecardPatch(tpl, { gates: { G2: 'whatever' } })
  assert.ok(bad.errors.some((e) => e.includes('只能是')), `应报取值非法，实际：${bad.errors.join('；')}`)

  const unknown = validateScorecardPatch(tpl, { gates: { G99: 'cap_tier' } })
  assert.ok(unknown.errors.some((e) => e.includes('G99')), `应报编号不存在，实际：${unknown.errors.join('；')}`)

  const shape = validateScorecardPatch(tpl, { gates: ['G2'] })
  assert.ok(shape.errors.some((e) => e.includes('映射')), '数组形状要拒绝，按顺序对齐会错配')
})

await test('门槛策略：不会返回 unknown 的门槛不许配', () => {
  const tpl = lineScorecard(config, 'SATA-SSD')
  // G1 主体可识别、G4 非同行、G5 非生产主体，都只出 pass/fail
  for (const id of ['G1', 'G4', 'G5', 'G6']) {
    const r = validateScorecardPatch(tpl, { gates: { [id]: 'require_evidence' } })
    assert.ok(
      r.errors.some((e) => e.includes('unknown')),
      `${id} 不该接受策略，实际错误：${r.errors.join('；') || '（无）'}`,
    )
  }
  // G7 是人工门槛，它的 unknown 走「待核生产属性」独立分支，同样不吃策略
  const g7 = validateScorecardPatch(tpl, { gates: { G7: 'cap_tier' } })
  assert.ok(g7.errors.length > 0, 'G7 是人工门槛，配策略没有作用，应拒绝')
})

await test('门槛策略：重复提交同一个值不算改动，也不报错', () => {
  const tpl = lineScorecard(config, 'SATA-SSD')
  // G2 现值就是 require_evidence，界面整表回传时这一行不该被判成错误
  const same = validateScorecardPatch(tpl, { gates: { G2: 'require_evidence', G3: 'require_evidence' } })
  assert.deepEqual(same.errors, [], '整表回传不该把没变的行报成错误')
  assert.deepEqual(same.nextGates, {}, '没变就什么都不用写')
})

await test('门槛策略：能力判定与引擎实际行为一致', () => {
  // UNKNOWN_CAPABLE_RULES 是一份手写清单，漏写一条就会让界面把一条
  // 真的会 unknown 的门槛显示成「配了没用」。这里拿空账户跑一遍，
  // 看哪些门槛实际会返回 unknown，与清单对账。
  const blank = { name: 'X Sdn Bhd', hsCodes: [], descriptions: [], shipmentCount: null }
  const seen = new Set()
  for (const line of ['SATA-SSD', 'RDIMM', 'eMMC']) {
    const tpl = lineScorecard(config, line)
    const r = scoreAccount(blank, {
      template: tpl, dictionaries: lineDictionaries(config, line), scoring: config.scoring,
    })
    for (const g of r.gates) {
      if (g.verdict === 'unknown' && !g.manual) seen.add(tpl.gates.find((x) => x.id === g.id).rule)
    }
  }
  assert.deepEqual(
    [...seen].sort(),
    [...UNKNOWN_CAPABLE_RULES].sort(),
    '清单与实际会 unknown 的规则不一致：新增规则时要同步加上',
  )

  // 反过来说，清单里的每条规则都必须能配策略
  for (const rule of UNKNOWN_CAPABLE_RULES) {
    assert.equal(gateSupportsUnknownPolicy({ id: 'Gx', label: 'x', rule }), true, `${rule} 应可配`)
  }
  assert.equal(gateSupportsUnknownPolicy({ id: 'G7', label: 'x', manual: true }), false, '人工门槛不可配')
  assert.equal(gateSupportsUnknownPolicy(null), false, '空值不能炸')
  assert.deepEqual([...UNKNOWN_POLICIES].sort(), ['cap_tier', 'require_evidence'])
})

// ===========================================================================
// 二、服务层：草稿 / 预览 / 保存
// ===========================================================================

const makeService = async (dir, options) => {
  const service = new TradeLeadService(resolveConfig({}), options)
  service.store.root = dir
  service.store.file = join(dir, 'state.json')
  service.store.state = null
  service.store.mtimeMs = 0
  return service
}

await test('草稿：返回维度、阈值与可编辑范围', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-draft-'))
  try {
    const service = await makeService(dir)
    const draft = await service.getScorecardDraft('SATA-SSD')
    assert.equal(draft.productLine, 'SATA-SSD')
    assert.equal(draft.dimensions.length, 5)
    assert.equal(draft.gates.length, 7)
    assert.equal(draft.editable.dimensions, true)
    assert.equal(draft.editable.tierThresholds, true)
    // 门槛规则不允许在界面改
    assert.equal(draft.editable.gateRules, false)
    for (const d of draft.dimensions) {
      assert.ok(d.key && d.label && Number.isFinite(d.max), `维度不完整：${JSON.stringify(d)}`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('草稿：不存在的产品线明确报错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-draft2-'))
  try {
    const service = await makeService(dir)
    await assert.rejects(() => service.getScorecardDraft('NOPE'), /没有评分卡/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('预览：不落盘，且给出分层变化', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-preview-'))
  try {
    const service = await makeService(dir)
    const batch = await service.createBatch({ name: 't', productLine: 'SATA-SSD', country: 'MY' })
    await service.importRows(batch.id, [
      {
        name: 'Strong Buyer Sdn Bhd', domain: 'strong.example', hsCode: '85235111',
        description: 'SATA SOLID STATE DRIVE 2.5 INCH',
        shipmentCount: 20, daysSinceLastShipment: 20, supplierCount: 5,
      },
      {
        name: 'Weak Buyer Sdn Bhd', domain: 'weak.example', hsCode: '85235111',
        description: 'SSD UNIT', shipmentCount: 1, daysSinceLastShipment: 400, supplierCount: 1,
      },
    ])
    // 先确认产线，让两家都能进 A/B
    await service.store.mutate((s) => {
      for (const a of Object.values(s.accounts)) {
        a.productionVerified = true
        a.entityNature = 'terminal'
      }
    })
    await service.scoreBatch(batch.id)
    const beforeState = await service.state()
    const beforeTiers = Object.values(beforeState.accounts).map((a) => a.tier).sort()

    // 把对味降低、把规模抬高 → 有规模的那家更占优
    const preview = await service.previewScorecard('SATA-SSD', {
      weights: { categoryStrength: 10, scaleActivity: 45 },
    })
    assert.deepEqual(preview.errors, [])
    assert.equal(preview.scored, 2)
    assert.equal(preview.candidate.totalMax, 100)
    assert.ok(preview.before && preview.after, '缺前后分层对比')
    assert.ok(Array.isArray(preview.moved), '缺变化清单')

    // 关键：预览不能改动存储
    const afterState = await service.state()
    const afterTiers = Object.values(afterState.accounts).map((a) => a.tier).sort()
    assert.deepEqual(afterTiers, beforeTiers, '预览不该修改已存的 tier')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('预览：非法改动返回 errors 而不是抛异常', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-preview2-'))
  try {
    const service = await makeService(dir)
    const preview = await service.previewScorecard('SATA-SSD', { weights: { categoryStrength: 999 } })
    assert.ok(preview.errors.length > 0)
    assert.ok(preview.errors.some((e) => e.includes('100')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// 造一组「已经打过分、已经写好 legacy v1」的账户，后面几条用例共用这个起点。
const seedScored = async (service, patch = {}) => {
  const batch = await service.createBatch({ name: 't', productLine: 'SATA-SSD', country: 'MY', ...patch })
  await service.importRows(batch.id, [{
    name: 'Buyer Sdn Bhd', domain: 'buyer.example', hsCode: '85235111',
    description: 'SATA SOLID STATE DRIVE', shipmentCount: 18, daysSinceLastShipment: 20, supplierCount: 4,
  }])
  await service.store.mutate((s) => {
    for (const a of Object.values(s.accounts)) { a.productionVerified = true; a.entityNature = 'terminal' }
  })
  await service.scoreBatch(batch.id)
  return batch
}

await test('保存：存成草稿，不生效、不重算，也不需要 configEditor', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-save-'))
  try {
    // 不传 saveScorecard：草稿不进配置文件，所以这一步不该依赖它
    const service = await makeService(dir)
    const batch = await seedScored(service)
    const before = await service.state()
    const beforeTier = Object.values(before.accounts).find((a) => a.batchId === batch.id).tier

    const result = await service.saveScorecard('SATA-SSD', {
      weights: { categoryStrength: 20, scaleActivity: 35 },
      tierThresholds: { A: 80, B: 55 },
    })
    assert.equal(result.published, false, '保存不该直接生效')
    assert.equal(result.rescored, null, '草稿不该触发重算')
    assert.ok(result.draft && result.draft.id, '应返回草稿版本 id')

    // 关键：分层与配置文件都还是原样
    const after = await service.state()
    const afterTier = Object.values(after.accounts).find((a) => a.batchId === batch.id).tier
    assert.equal(afterTier, beforeTier, '草稿不该改变账户分层')
    assert.equal(lineScorecard(service.config, 'SATA-SSD').tierThresholds.A, 75, '草稿不该写进配置文件')

    // 草稿本身要读得到，否则发布了也没法引用
    const draft = await service.getScorecardDraft('SATA-SSD')
    assert.equal(draft.pendingDraft.id, result.draft.id, '草稿未出现在待发布提示里')
    assert.equal(draft.profileVersionId, 'SATA-SSD-v1', '生效版本应仍是迁移来的 v1')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('保存：非法改动被校验拦下，不留草稿', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-save2-'))
  try {
    let called = 0
    const service = await makeService(dir, { saveScorecard: async () => { called += 1 } })
    await assert.rejects(
      () => service.saveScorecard('SATA-SSD', { tierThresholds: { A: 40, B: 90 } }),
      /必须大于/,
    )
    assert.equal(called, 0, '校验失败不该触发落盘')
    const list = await service.listProfileVersions('SATA-SSD')
    assert.equal(list.lines['SATA-SSD'].versions.length, 0, '校验失败不该留下草稿')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('发布：写进配置文件、重算、账户记下新版本', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-pub-'))
  try {
    const saved = []
    const service = await makeService(dir, { saveScorecard: async (patch) => { saved.push(patch) } })
    const batch = await seedScored(service)

    const draft = await service.saveScorecard('SATA-SSD', { tierThresholds: { A: 80, B: 55 } })
    assert.equal(saved.length, 0, '存草稿不该写配置文件')

    const result = await service.publishProfileVersion('SATA-SSD', draft.draft.id)
    assert.equal(saved.length, 1, '发布应写一次配置文件')
    assert.equal(saved[0].productLine, 'SATA-SSD')
    assert.equal(saved[0].scorecard.tierThresholds.A, 80)
    assert.ok(result.rescored, '发布后应返回重算结果')
    assert.equal(lineScorecard(service.config, 'SATA-SSD').tierThresholds.A, 80, '内存配置应同步到新卡')

    // 账户上要能答出「这一分按哪版算的」
    const after = await service.state()
    const account = Object.values(after.accounts).find((a) => a.batchId === batch.id)
    assert.equal(account.evaluatedWith.profileVersionId, draft.draft.id, '账户未记下打分用的版本')
    assert.ok(account.evaluatedWith.at, 'evaluatedWith 缺时间')

    // 旧版被顶掉，并且记下被谁顶掉
    const old = result.versions.find((v) => v.id === 'SATA-SSD-v1')
    assert.equal(old.status, 'retired')
    assert.equal(old.supersededBy, draft.draft.id, '旧版没记下替换者')
    const now = result.versions.find((v) => v.id === draft.draft.id)
    assert.equal(now.status, 'published')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('发布：只有草稿能发，重复发布与未知版本都报错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-pub2-'))
  try {
    const service = await makeService(dir, { saveScorecard: async () => {} })
    await seedScored(service)
    const draft = await service.saveScorecard('SATA-SSD', { tierThresholds: { A: 80, B: 55 } })
    await service.publishProfileVersion('SATA-SSD', draft.draft.id)

    // 已发布的版本不能再发一次：再发等于绕过「改内容必须新建草稿」这条约束
    await assert.rejects(
      () => service.publishProfileVersion('SATA-SSD', draft.draft.id),
      /只有草稿能发布/,
    )
    // 迁移来的 v1 现在是 retired，同样发不了
    await assert.rejects(
      () => service.publishProfileVersion('SATA-SSD', 'SATA-SSD-v1'),
      /只有草稿能发布/,
    )
    await assert.rejects(
      () => service.publishProfileVersion('SATA-SSD', 'SATA-SSD-v99'),
      /找不到版本/,
    )
    await assert.rejects(
      () => service.publishProfileVersion('SATA-SSD', ''),
      /缺少 versionId/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('发布：没有 configEditor 时明确失败，版本状态不变', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-pub3-'))
  try {
    const service = await makeService(dir) // 不传 saveScorecard
    await seedScored(service)
    const draft = await service.saveScorecard('SATA-SSD', { tierThresholds: { A: 80, B: 55 } })
    await assert.rejects(
      () => service.publishProfileVersion('SATA-SSD', draft.draft.id),
      /不支持保存配置/,
    )
    // 落盘失败时不能留下一个已发布版本：那会让重启后版本生效而配置文件是旧的
    const list = await service.listProfileVersions('SATA-SSD')
    assert.equal(list.lines['SATA-SSD'].activeVersionId, 'SATA-SSD-v1', '落盘失败却改了版本状态')
    assert.equal(
      list.lines['SATA-SSD'].versions.find((v) => v.id === draft.draft.id).status,
      'draft',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('退休：退回配置文件兜底，已打的分仍记着原版本', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-retire-'))
  try {
    const service = await makeService(dir, { saveScorecard: async () => {} })
    const batch = await seedScored(service)
    const draft = await service.saveScorecard('SATA-SSD', { tierThresholds: { A: 80, B: 55 } })
    await service.publishProfileVersion('SATA-SSD', draft.draft.id)

    const result = await service.retireProfileVersion('SATA-SSD', draft.draft.id, '试一版不合适')
    assert.equal(result.activeVersionId, null, '退休后不该还有生效版本')
    assert.equal(result.fallbackToConfig, true)
    assert.equal(result.reason, '试一版不合适')

    // 退休不删记录、也不重算：账户上那一分仍然是按已退休的那版算的
    const after = await service.state()
    const account = Object.values(after.accounts).find((a) => a.batchId === batch.id)
    assert.equal(account.evaluatedWith.profileVersionId, draft.draft.id, '退休不该改写历史版本引用')
    assert.ok(
      result.versions.some((v) => v.id === draft.draft.id && v.status === 'retired'),
      '退休后版本记录不该被删',
    )

    // 兜底路径要能查得到，且不编版本号
    const list = await service.listProfileVersions('SATA-SSD')
    assert.equal(list.lines['SATA-SSD'].fallbackToConfig, true)
    assert.equal(list.lines['SATA-SSD'].activeVersionId, null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('草稿只影响自己那条线，其它线不动', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-save4-'))
  try {
    const service = await makeService(dir, { saveScorecard: async () => {} })
    await service.saveScorecard('RDIMM', { tierThresholds: { A: 82, B: 60 } })
    assert.equal(lineScorecard(service.config, 'RDIMM').tierThresholds.A, 75, '草稿阶段配置文件不该变')
    assert.equal(lineScorecard(service.config, 'SATA-SSD').tierThresholds.A, 75, 'SSD 卡不该被改')
    assert.equal(lineScorecard(service.config, 'eMMC').tierThresholds.A, 70, 'eMMC 卡不该被改')

    const list = await service.listProfileVersions()
    // 存草稿会先补迁移来的 v1，所以 RDIMM 是「v1 已发布 + v2 草稿」两条
    const rdimm = list.lines.RDIMM.versions
    assert.equal(rdimm.length, 2, `RDIMM 该有 v1 与草稿两条，实际 ${rdimm.length} 条`)
    assert.equal(rdimm.filter((v) => v.status === 'draft').length, 1, 'RDIMM 该恰好一条草稿')
    // 迁移是整库一次性的：给 RDIMM 存草稿会顺带把三条线的 v1 一起补上，
    // 所以 SSD 有一条已发布的 v1 才算对，多出草稿才是串线。
    const ssd = list.lines['SATA-SSD'].versions
    assert.equal(ssd.length, 1, `SSD 该只有迁移来的 v1，实际 ${ssd.length} 条`)
    assert.equal(ssd[0].status, 'published')
    assert.equal(ssd[0].origin, 'legacy')
    // 口径号从常量取，不写字面量：升口径不该顺带改测试
    assert.equal(list.engineVersion, ENGINE_VERSION)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('首次打分：老库补出的 v1 要盖在账户上，不能记成兜底', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-legacy-'))
  try {
    const service = await makeService(dir)
    const batch = await seedScored(service)
    const state = await service.state()
    // 版本记录先建、再打分：顺序反过来，这一批账户会被记成「配置文件兜底」，
    // 而它们的分明明就是按 v1 算的，追溯链从第一条记录起就断了。
    assert.deepEqual(
      Object.keys(state.profileVersions).sort(),
      ['RDIMM', 'SATA-SSD', 'eMMC'],
      '首次打分应顺带补齐三条线的 v1',
    )
    const account = Object.values(state.accounts).find((a) => a.batchId === batch.id)
    assert.equal(account.evaluatedWith.profileVersionId, 'SATA-SSD-v1', '老库首次打分应盖上 v1 版本号')
    assert.equal(account.evaluatedWith.engineVersion, ENGINE_VERSION)

    // 每个打过分的账户都要有版本号，漏一个就有一笔账查不清
    const missing = Object.values(state.accounts)
      .filter((a) => a.fitDetail && !a.evaluatedWith?.profileVersionId)
    assert.equal(missing.length, 0, `${missing.length} 个已打分账户没记下版本`)

    // 再打一次分不该多出版本
    await service.scoreBatch()
    const again = await service.state()
    assert.deepEqual(
      Object.entries(again.profileVersions).map(([k, v]) => `${k}:${v.length}`).sort(),
      ['RDIMM:1', 'SATA-SSD:1', 'eMMC:1'],
      '重复打分不该重复补版本',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('回滚：旧版记录保持退休，回滚造出新版本并重算', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-rollback-'))
  try {
    const service = await makeService(dir, { saveScorecard: async () => {} })
    const batch = await seedScored(service)
    // v1（A≥75）→ v2（A≥80）→ 回滚到 v1
    const draft = await service.saveScorecard('SATA-SSD', { tierThresholds: { A: 80, B: 55 } })
    await service.publishProfileVersion('SATA-SSD', draft.draft.id)
    assert.equal(service.config.productLines['SATA-SSD'].scorecard.tierThresholds.A, 80)

    const back = await service.rollbackProfileVersion('SATA-SSD', 'SATA-SSD-v1')
    assert.equal(back.rolledBackFrom, 'SATA-SSD-v1')
    // 回滚出的是新版本号，不是把 v1 改回 published
    assert.notEqual(back.versionId, 'SATA-SSD-v1')
    assert.equal(service.config.productLines['SATA-SSD'].scorecard.tierThresholds.A, 75, '回滚后配置应回到 v1 的阈值')

    const list = await service.listProfileVersions('SATA-SSD')
    const v1 = list.lines['SATA-SSD'].versions.find((v) => v.id === 'SATA-SSD-v1')
    assert.equal(v1.status, 'retired', 'v1 不该被复活成 published')
    assert.ok(v1.retiredAt, 'v1 的退休时间不该被抹掉')
    assert.equal(list.lines['SATA-SSD'].activeVersionId, back.versionId)
    const rolled = list.lines['SATA-SSD'].versions.find((v) => v.id === back.versionId)
    assert.ok(rolled.note.includes('SATA-SSD-v1'), '回滚出的版本要记下来源')

    // 回滚也走发布路径，所以账户要记上新版本号
    const after = await service.state()
    const account = Object.values(after.accounts).find((a) => a.batchId === batch.id)
    assert.equal(account.evaluatedWith.profileVersionId, back.versionId)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('回滚：回到当前生效版、未知版本、缺版本号都报错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-rollback2-'))
  try {
    const service = await makeService(dir, { saveScorecard: async () => {} })
    await seedScored(service)
    await assert.rejects(
      () => service.rollbackProfileVersion('SATA-SSD', 'SATA-SSD-v1'),
      /已经是生效版本/,
    )
    await assert.rejects(
      () => service.rollbackProfileVersion('SATA-SSD', 'SATA-SSD-v98'),
      /找不到版本/,
    )
    await assert.rejects(
      () => service.rollbackProfileVersion('SATA-SSD', ''),
      /缺少 versionId/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 五、评估历史
//
// 守的是「这次打分和上次比变了什么」能被回答。历史里只留结论，
// 不留理由文案：文案随规则改动而变，存全量会让同一结论在历史里出现两种写法。
// ===========================================================================

await test('评估历史：首次打分留一条，时间与 evaluatedWith 同源', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-eval-'))
  try {
    const service = await makeService(dir)
    const batch = await seedScored(service)
    const state = await service.state()
    const account = Object.values(state.accounts).find((a) => a.batchId === batch.id)

    assert.ok(Array.isArray(account.evalHistory), '首次打分就该有历史数组')
    assert.equal(account.evalHistory.length, 1)
    const record = account.evalHistory[0]
    assert.equal(record.at, account.evaluatedWith.at, '同一次打分只能有一个时刻')
    assert.equal(record.profileVersionId, account.evaluatedWith.profileVersionId)
    assert.equal(record.engineVersion, ENGINE_VERSION)
    assert.equal(record.score, account.fitScore)
    assert.equal(record.scoreMax, account.scoreMax)
    assert.equal(record.coverage, account.coverage)
    assert.equal(record.tier, account.tier)
    assert.equal(record.gates.length, 7)
    assert.equal(record.dims.length, 5)
    // 只存结论，不存理由文案
    assert.equal(record.gates[0].detail, undefined, '历史不存门槛理由文案')
    assert.equal(record.dims[0].basis, undefined, '历史不存维度依据文案')
    assert.ok(record.dims.every((d) => typeof d.known === 'boolean'), '每个维度要带是否已评估')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('评估历史：原样重算只更新时间，不占第二条名额', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-eval2-'))
  try {
    const service = await makeService(dir)
    const batch = await seedScored(service)
    const first = await service.state()
    const before = Object.values(first.accounts).find((a) => a.batchId === batch.id)
    const firstAt = before.evalHistory[0].at

    await new Promise((resolve) => setTimeout(resolve, 5))
    await service.scoreBatch(batch.id)
    const second = await service.state()
    const after = Object.values(second.accounts).find((a) => a.batchId === batch.id)

    // 输入没变、卡没变，结论就是同一条。5 个名额要是被这种重复挤满，
    // 真正那次变化反而被挤掉，历史就白留了。
    assert.equal(after.evalHistory.length, 1, '原样重算不该追加')
    assert.ok(after.evalHistory[0].at > firstAt, '时间要更新成最近一次')
    assert.equal(after.evalHistory[0].at, after.evaluatedWith.at)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('评估历史：结论变了才追加，老的留在前面', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-eval3-'))
  try {
    const service = await makeService(dir, { saveScorecard: async () => {} })
    const batch = await seedScored(service)
    // state() 回的是活的 state 对象，之后每次打分原地改它。不做深拷贝的话，
    // 下面读到的「老记录」其实已经是重算后的值，这条断言会永远成立。
    const first = JSON.parse(JSON.stringify(await service.state()))
    const before = Object.values(first.accounts).find((a) => a.batchId === batch.id)

    // 换一版权重并发布：分数会变，于是历史该长一条
    const draft = await service.saveScorecard('SATA-SSD', {
      weights: { categoryStrength: 15, scaleActivity: 40 },
    })
    await service.publishProfileVersion('SATA-SSD', draft.draft.id)

    const second = await service.state()
    const after = Object.values(second.accounts).find((a) => a.batchId === batch.id)
    assert.equal(after.evalHistory.length, 2, '结论变了要追加一条')
    assert.equal(after.evalHistory[0].tier, before.tier, '老记录保持原结论')
    assert.equal(after.evalHistory[1].profileVersionId, draft.draft.id, '新记录用新版本号')
    assert.notEqual(after.evalHistory[0].score, after.evalHistory[1].score, '两版权重下分数应不同')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('评估历史：超过 5 条时丢最老的，保留最近 5 条', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-eval4-'))
  try {
    const service = await makeService(dir)
    const batch = await seedScored(service)
    // 直接塞满 5 条历史，模拟这家已经被反复重算过
    await service.store.mutate((s) => {
      for (const account of Object.values(s.accounts)) {
        const template = account.evalHistory[0]
        account.evalHistory = Array.from({ length: 5 }, (_, i) => ({
          ...JSON.parse(JSON.stringify(template)),
          at: `2026-12-0${i + 1}T00:00:00.000Z`,
          score: 10 + i,
        }))
      }
    })
    const before = await service.state()
    const seedFirst = Object.values(before.accounts).find((a) => a.batchId === batch.id)
    assert.equal(seedFirst.evalHistory.length, 5)
    assert.equal(seedFirst.evalHistory[0].score, 10)

    // 触发一次结论不同的重算
    await service.store.mutate((s) => {
      for (const account of Object.values(s.accounts)) account.productionVerified = false
    })
    await service.scoreBatch(batch.id)

    const after = await service.state()
    const account = Object.values(after.accounts).find((a) => a.batchId === batch.id)
    assert.equal(account.evalHistory.length, 5, '上限是 5 条')
    assert.equal(account.evalHistory[0].score, 11, '最老的那条被挤掉')
    assert.equal(account.evalHistory[4].at, account.evaluatedWith.at, '最新的在最后')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 六、门槛策略走完整链路：草稿 → 预览 → 发布
//
// 守的是「改了策略确实落进版本快照并生效」。只测纯函数不够：
// 界面发的是 patch.gates，中间还有 resolveScorecard、snapshotScorecard、
// 发布重算三道，任何一道吞掉这个字段，用户看到的都是「改了没反应」。
// ===========================================================================

await test('门槛策略：草稿带出可编辑标记与可选值', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-gate-draft-'))
  try {
    const service = await makeService(dir)
    const draft = await service.getScorecardDraft('SATA-SSD')
    assert.deepEqual([...draft.unknownPolicies].sort(), ['cap_tier', 'require_evidence'])
    assert.equal(draft.editable.gatePolicies, true)
    assert.equal(draft.editable.gateRules, false, '规则仍然不可改')

    const byId = Object.fromEntries(draft.gates.map((g) => [g.id, g]))
    assert.equal(byId.G2.policyEditable, true, 'G2 会 unknown，应可配')
    assert.equal(byId.G3.policyEditable, true, 'G3 会 unknown，应可配')
    assert.equal(byId.G1.policyEditable, false, 'G1 只出 pass/fail')
    assert.equal(byId.G7.policyEditable, false, 'G7 是人工门槛')
    assert.equal(byId.G2.unknownPolicy, 'require_evidence')
    assert.equal(byId.G1.unknownPolicy, null, '没配过就是 null，不是空串')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('门槛策略：只改策略时预览回传候选策略，且分数与分层不漂移', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-gate-preview-'))
  try {
    const service = await makeService(dir)
    await seedScored(service)
    // 这条账户编码齐全，G3 不会 unknown 也不缺描述，G2 必过。
    // 把 G2 从 require_evidence 改成 cap_tier：策略只在 unknown 时起作用，
    // 而这家两条门槛都不是 unknown，所以分数与分层必须一模一样。
    const preview = await service.previewScorecard('SATA-SSD', { gates: { G2: 'cap_tier' } })
    assert.deepEqual(preview.errors, [])
    assert.equal(preview.scored, 1)
    assert.equal(preview.moved.length, 0, `不该有账户动层，实际：${JSON.stringify(preview.moved)}`)
    assert.deepEqual(preview.before, preview.after, '分数结构不该变')

    const g2 = preview.candidate.gates.find((g) => g.id === 'G2')
    assert.equal(g2.unknownPolicy, 'cap_tier', '预览要回传候选策略，否则看不出改没改到')
    // 没配过策略的门槛保持 null，不能被顺手补成缺省值：那会把
    // 「配置文件里没写」变成「版本里写死了 cap_tier」，两回事
    assert.equal(preview.candidate.gates.find((g) => g.id === 'G1').unknownPolicy, null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('门槛策略：存草稿后发布，版本快照带着新策略，缺编码的账户被压到 B', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-gate-publish-'))
  try {
    const saved = []
    const service = await makeService(dir, { saveScorecard: async (p) => { saved.push(p) } })
    const batch = await seedScored(service)
    const beforeState = JSON.parse(JSON.stringify(await service.state()))
    const beforeAccount = Object.values(beforeState.accounts).find((a) => a.batchId === batch.id)
    // 起点：G3 是 require_evidence，缺编码只进待补证，不压层
    assert.equal(beforeAccount.tier, 'A', `起点应是 A，实际 ${beforeAccount.tier}`)

    const draft = await service.saveScorecard('SATA-SSD', { gates: { G3: 'cap_tier' } })
    assert.equal(saved.length, 0, '存草稿不该写配置文件')

    // 草稿阶段的配置文件仍是旧策略
    const cfgG3 = () => lineScorecard(service.config, 'SATA-SSD').gates.find((g) => g.id === 'G3')
    assert.equal(cfgG3().unknownPolicy, 'require_evidence', '草稿不该改配置')

    await service.publishProfileVersion('SATA-SSD', draft.draft.id)
    assert.equal(saved.length, 1, '发布要写配置文件')
    assert.equal(cfgG3().unknownPolicy, 'cap_tier', '发布后配置应带上新策略')

    // 版本快照里存的是新策略，这是「事后能查当时用的什么策略」的唯一依据
    const list = await service.listProfileVersions('SATA-SSD')
    const version = list.lines['SATA-SSD'].versions.find((v) => v.id === draft.draft.id)
    assert.equal(version.status, 'published')
    assert.equal(version.gates.find((g) => g.id === 'G3').unknownPolicy, 'cap_tier')
    assert.equal(
      version.gates.find((g) => g.id === 'G2').unknownPolicy,
      'require_evidence',
      '没动过的门槛策略要保持原样',
    )

    // 磁盘上的快照才是权威记录，界面摘要可能裁字段，快照不能
    const raw = await service.state()
    const rawVersion = raw.profileVersions['SATA-SSD'].find((v) => v.id === draft.draft.id)
    const snapG3 = rawVersion.scorecard.gates.find((g) => g.id === 'G3')
    assert.equal(snapG3.unknownPolicy, 'cap_tier')
    assert.equal(snapG3.rule, 'codeWhitelist', '快照里的规则名不该被改')

    // 把编码清空再造一次 unknown，看新策略是否真的生效
    await service.store.mutate((s) => {
      for (const a of Object.values(s.accounts)) { a.hsCodes = [] }
    })
    await service.scoreBatch(batch.id)
    const afterState = await service.state()
    const afterAccount = Object.values(afterState.accounts).find((a) => a.batchId === batch.id)
    assert.equal(afterAccount.tier, 'B', `cap_tier 应压到 B，实际 ${afterAccount.tier}`)
    assert.match(afterAccount.tierReason, /最高 B/)
    assert.equal(afterAccount.fitDetail.needsEvidence, false, 'cap_tier 不进待补证名单')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 七、词典走完整链路：草稿 → 预览 → 发布
//
// 守的是「改了词表确实落进版本快照并改变分层」。词典不进 scorecard，走的是
// 版本记录的兄弟字段与 resolveLineDictionaries，中间任何一处吞掉它，
// 界面上看到的都是「词表改了、分层没动」。
// ===========================================================================

await test('词典：草稿不接受清空品类词，返回 400', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-dict-reject-'))
  try {
    const service = await makeService(dir)
    await assert.rejects(
      () => service.saveScorecard('SATA-SSD', { dictionaries: { categoryWords: [] } }),
      (e) => e.status === 400 && e.message.includes('不能清空'),
    )
    await assert.rejects(
      () => service.saveScorecard('SATA-SSD', { dictionaries: { codeWhitelist: { include: [] } } }),
      (e) => e.status === 400 && e.message.includes('不能清空'),
    )
    // 不认的键要报错，不静默忽略：拼错的键保存成功而实际什么都没改，最难查
    await assert.rejects(
      () => service.saveScorecard('SATA-SSD', { dictionaries: { categoryWord: ['ssd'] } }),
      (e) => e.status === 400 && e.message.includes('不能通过这里改'),
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('词典：只改权重时不传 dictionaries，草稿仍带上当前词表', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-dict-keep-'))
  try {
    const service = await makeService(dir)
    const current = lineDictionaries(service.config, 'SATA-SSD')
    const result = await service.saveScorecard('SATA-SSD', {
      weights: { categoryStrength: 20, scaleActivity: 35 },
    })
    // 关键：留 null 会让这一版退回 config，「只改权重的版本顺手把词表版本丢了」
    assert.ok(result.dictionaries, '只改权重时草稿也要带词表')
    assert.deepEqual(result.dictionaries.categoryWords, current.categoryWords)
    const state = await service.state()
    const version = state.profileVersions['SATA-SSD'].find((v) => v.id === result.draft.id)
    assert.ok(version.dictionaries, '磁盘上的版本记录要带 dictionaries 字段')
    assert.deepEqual(version.dictionaries.codeWhitelist.include, current.codeWhitelist.include)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('词典：预览用候选词表算，发布后分层确实变', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-dict-chain-'))
  try {
    const saved = []
    const service = await makeService(dir, { saveScorecard: async (p) => { saved.push(p) } })
    const batch = await seedScored(service)
    const beforeState = JSON.parse(JSON.stringify(await service.state()))
    const beforeAccount = Object.values(beforeState.accounts).find((a) => a.batchId === batch.id)

    // 把品类词换成一个描述里根本没有的词：G2 会从 pass 变 fail，账户落 D
    const draft = await service.saveScorecard('SATA-SSD', {
      dictionaries: { categoryWords: ['不存在的品类词'] },
    })
    assert.equal(saved.length, 0, '存草稿不该写配置文件')
    assert.deepEqual(
      lineDictionaries(service.config, 'SATA-SSD').categoryWords,
      lineDictionaries(resolveConfig({}), 'SATA-SSD').categoryWords,
      '草稿不该改配置里的词表',
    )

    // 预览要按候选词表算：只算权重的话这里会显示「一家都没动」
    const preview = await service.previewScorecard('SATA-SSD', {
      dictionaries: { categoryWords: ['不存在的品类词'] },
    })
    assert.deepEqual(preview.errors, [])
    assert.equal(preview.candidate.dictionaries.categoryWords[0], '不存在的品类词')
    assert.ok(
      preview.moved.some((m) => m.accountId === beforeAccount.id && m.to === 'D'),
      `候选词表应让账户落 D，实际移动 ${JSON.stringify(preview.moved)}`,
    )

    await service.publishProfileVersion('SATA-SSD', draft.draft.id)
    assert.equal(saved.length, 1, '发布要写配置文件')
    assert.deepEqual(saved[0].dictionaries.categoryWords, ['不存在的品类词'], '发布要把词表交给配置写入')

    const afterState = await service.state()
    const afterAccount = Object.values(afterState.accounts).find((a) => a.batchId === batch.id)
    assert.equal(afterAccount.tier, 'D', `G2 不过应落 D，实际 ${afterAccount.tier}`)

    // 版本快照里存的是新词表，这是「事后能查当时用的哪份词表」的唯一依据
    const raw = await service.state()
    const rawVersion = raw.profileVersions['SATA-SSD'].find((v) => v.id === draft.draft.id)
    assert.deepEqual(rawVersion.dictionaries.categoryWords, ['不存在的品类词'])
    assert.deepEqual(
      rawVersion.dictionaries.peerWords,
      lineDictionaries(resolveConfig({}), 'SATA-SSD').peerWords,
      '没动过的词表要保持原样',
    )

    // 打分确实按版本快照读，不再看 config
    const resolved = resolveLineDictionaries(afterState, service.config, 'SATA-SSD')
    assert.deepEqual(resolved.categoryWords, ['不存在的品类词'], '打分应读生效版本的词表')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('词典：回滚把词表一起带回去', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-dict-rollback-'))
  try {
    const service = await makeService(dir, { saveScorecard: async () => {} })
    await seedScored(service)
    const original = lineDictionaries(resolveConfig({}), 'SATA-SSD').categoryWords

    // v2：换掉品类词并发布
    const v2 = await service.saveScorecard('SATA-SSD', {
      dictionaries: { categoryWords: ['另一套品类词'] },
    })
    await service.publishProfileVersion('SATA-SSD', v2.draft.id)
    assert.deepEqual(
      resolveLineDictionaries(await service.state(), service.config, 'SATA-SSD').categoryWords,
      ['另一套品类词'],
    )

    // 回滚到 v1：词表要跟着回去，只回权重等于回滚了一半
    const v1 = (await service.listProfileVersions('SATA-SSD')).lines['SATA-SSD']
      .versions.find((v) => v.origin === 'legacy')
    const rolled = await service.rollbackProfileVersion('SATA-SSD', v1.id)
    assert.equal(rolled.rolledBackFrom, v1.id)
    const afterState = await service.state()
    assert.deepEqual(
      resolveLineDictionaries(afterState, service.config, 'SATA-SSD').categoryWords,
      original,
      '回滚后词表要回到 v1 那一份',
    )
    const rawVersion = afterState.profileVersions['SATA-SSD'].find((v) => v.id === rolled.versionId)
    assert.deepEqual(rawVersion.dictionaries.categoryWords, original, '回滚造的版本快照要带词表')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('词典：版本摘要给出条目数，能看出这一版换没换词表', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-dict-summary-'))
  try {
    const service = await makeService(dir, { saveScorecard: async () => {} })
    await seedScored(service)
    const draft = await service.saveScorecard('SATA-SSD', {
      dictionaries: { categoryWords: ['a', 'b', 'c'] },
    })
    const list = await service.listProfileVersions('SATA-SSD')
    const row = list.lines['SATA-SSD'].versions.find((v) => v.id === draft.draft.id)
    assert.equal(row.dictionaryCounts.categoryWords, 3)
    assert.ok(row.dictionaryCounts.codeInclude > 0, '白名单条数也要给出来')
    // 老版本没有词典快照时是 null，不是 0：0 会被读成「词表是空的」
    const legacy = list.lines['SATA-SSD'].versions.find((v) => v.origin === 'legacy')
    assert.equal(typeof legacy.dictionaryCounts, 'object')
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
