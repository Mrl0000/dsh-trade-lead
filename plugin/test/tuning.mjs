// 评分卡编辑（方案 B）的回归测试：
// 校验、预览不落盘、保存走回调、阈值关系、满分必须 100。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig, lineScorecard, validateScorecardPatch, buildPatchedScorecard } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'
import { ENGINE_VERSION } from '../lib/profile.js'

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

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
