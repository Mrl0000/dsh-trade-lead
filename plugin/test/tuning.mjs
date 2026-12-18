// 评分卡编辑（方案 B）的回归测试：
// 校验、预览不落盘、保存走回调、阈值关系、满分必须 100。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig, lineScorecard, validateScorecardPatch, buildPatchedScorecard } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'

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

await test('保存：没有接入 configEditor 时明确失败，不假装成功', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-save-'))
  try {
    const service = await makeService(dir) // 不传 saveScorecard
    await assert.rejects(
      () => service.saveScorecard('SATA-SSD', { weights: { categoryStrength: 20, scaleActivity: 35 } }),
      /不支持保存配置/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('保存：非法改动被校验拦下，不调用落盘回调', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-save2-'))
  try {
    let called = 0
    const service = await makeService(dir, { saveScorecard: async () => { called += 1 } })
    await assert.rejects(
      () => service.saveScorecard('SATA-SSD', { tierThresholds: { A: 40, B: 90 } }),
      /必须大于/,
    )
    assert.equal(called, 0, '校验失败不该触发落盘')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('保存：合法改动走回调并重算', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-save3-'))
  try {
    const saved = []
    const service = await makeService(dir, { saveScorecard: async (patch) => { saved.push(patch) } })

    const batch = await service.createBatch({ name: 't', productLine: 'SATA-SSD', country: 'MY' })
    await service.importRows(batch.id, [{
      name: 'Buyer Sdn Bhd', domain: 'buyer.example', hsCode: '85235111',
      description: 'SATA SOLID STATE DRIVE', shipmentCount: 18, daysSinceLastShipment: 20, supplierCount: 4,
    }])
    await service.store.mutate((s) => {
      for (const a of Object.values(s.accounts)) { a.productionVerified = true; a.entityNature = 'terminal' }
    })
    await service.scoreBatch(batch.id)

    const result = await service.saveScorecard('SATA-SSD', {
      weights: { categoryStrength: 20, scaleActivity: 35 },
      tierThresholds: { A: 80, B: 55 },
    })
    assert.equal(saved.length, 1, '应调用一次落盘回调')
    assert.equal(saved[0].productLine, 'SATA-SSD')
    const dims = saved[0].scorecard.dimensions
    assert.equal(dims.reduce((s, d) => s + d.max, 0), 100)
    assert.equal(saved[0].scorecard.tierThresholds.A, 80)
    assert.ok(result.rescored, '保存后应返回重算结果')

    // 内存配置也应同步，否则重算用的还是旧卡
    const tpl = lineScorecard(service.config, 'SATA-SSD')
    assert.equal(tpl.tierThresholds.A, 80)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('保存后其它产品线不受影响', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sc-save4-'))
  try {
    const service = await makeService(dir, { saveScorecard: async () => {} })
    await service.saveScorecard('RDIMM', { tierThresholds: { A: 82, B: 60 } })
    assert.equal(lineScorecard(service.config, 'RDIMM').tierThresholds.A, 82)
    assert.equal(lineScorecard(service.config, 'SATA-SSD').tierThresholds.A, 75, 'SSD 卡不该被改')
    assert.equal(lineScorecard(service.config, 'eMMC').tierThresholds.A, 70, 'eMMC 卡不该被改')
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
