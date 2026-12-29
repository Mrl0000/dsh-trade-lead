// 证据来源（provenance）的回归测试。
//
// 背景（2026-12-18 发现）：
//   从慧思采回来的 54 个账户，evidence.source 全是空字符串。
//   根因是 importRows 只认 row.sourceUrl，而海关数据的行没有 URL。
//   结果「证据链」这个设计的地基是空的：溯源全指向空串，等于没溯源。
//
// 修法：来源信息挂在批次上（sessionId/capturedAt/pageSize），
// 行级只补 page，拼成可复现的引用串。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'
import { buildProvenanceRef, resolveEvidenceSource } from '../lib/model.js'
import { assessConfidence } from '../lib/confidence.js'

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

async function withService(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'prov-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0
    return await fn(service)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 一、引用串构造
// ---------------------------------------------------------------------------

await test('引用串：全字段都给出时格式正确', () => {
  const ref = buildProvenanceRef(
    { site: 'huisi', sessionId: 'jubf', capturedAt: '2026-12-16T03:40:32.795Z' },
    { page: 3, pageSize: 30 },
  )
  assert.equal(ref, 'huisi://session/jubf/pages/3/size/30/at/2026-12-16')
})

await test('引用串：缺哪段省哪段', () => {
  // 没 sessionId
  assert.equal(
    buildProvenanceRef({ capturedAt: '2026-12-16T00:00:00Z' }, { page: 2, pageSize: 30 }),
    'huisi://pages/2/size/30/at/2026-12-16',
  )
  // 没页码、没页大小
  assert.equal(
    buildProvenanceRef({ sessionId: 'abc', capturedAt: '2026-12-16T00:00:00Z' }, {}),
    'huisi://session/abc/at/2026-12-16',
  )
  // 什么都没有 → 空串
  assert.equal(buildProvenanceRef({}, {}), '')
})

await test('引用串：多页去重升序', () => {
  const ref = buildProvenanceRef({ sessionId: 'jubf' }, { page: [3, 1, 2, 1], pageSize: 30 })
  assert.equal(ref, 'huisi://session/jubf/pages/1,2,3/size/30')
})

await test('引用串：非法页码被忽略', () => {
  assert.equal(buildProvenanceRef({ sessionId: 'x' }, { page: 0 }), 'huisi://session/x')
  assert.equal(buildProvenanceRef({ sessionId: 'x' }, { page: -5 }), 'huisi://session/x')
  assert.equal(buildProvenanceRef({ sessionId: 'x' }, { page: 'abc' }), 'huisi://session/x')
})

// ---------------------------------------------------------------------------
// 二、强度判定
// ---------------------------------------------------------------------------

await test('强度：行自带 URL 优先，且判 strong', () => {
  const r = resolveEvidenceSource({ sourceUrl: 'https://x/rec/1' }, { sessionId: 'jubf' })
  assert.equal(r.source, 'https://x/rec/1')
  assert.equal(r.strength, 'strong')
  assert.equal(r.basis, 'row-url')
})

await test('强度：无 URL 但能拼出采集引用，判 strong', () => {
  const r = resolveEvidenceSource({ page: 2 }, { sessionId: 'jubf', capturedAt: '2026-12-16T00:00:00Z' })
  assert.ok(r.source.startsWith('huisi://session/jubf/pages/2'))
  assert.equal(r.strength, 'strong')
  assert.equal(r.basis, 'batch-provenance')
})

await test('强度：什么都拼不出，空串 + weak', () => {
  const r = resolveEvidenceSource({}, {})
  assert.equal(r.source, '')
  assert.equal(r.strength, 'weak')
  assert.equal(r.basis, 'none')
})

// ---------------------------------------------------------------------------
// 三、落库行为
// ---------------------------------------------------------------------------

await test('导入：批次带 provenance 时每行都拿到可回溯来源', () =>
  withService(async (service) => {
    const batch = await service.createBatch({
      name: 'prov-test', productLine: 'SATA-SSD', country: '越南',
      hsCodes: ['85235111'], windowFrom: '2024-01', windowTo: '2024-06',
      provenance: { site: 'huisi', sessionId: 'jubf', capturedAt: '2026-12-16T03:40:32.795Z', pageSize: 30 },
    })
    assert.ok(batch.provenance, '批次应存下 provenance')
    assert.equal(batch.provenance.sessionId, 'jubf')

    const report = await service.importRows(batch.id, [
      { name: 'AAA MANUFACTURING CO.,LTD.', country: '越南', hsCode: '85235111', page: 1 },
      { name: 'BBB ELECTRONICS LIMITED', country: '越南', hsCode: '85235111', page: 3 },
    ])
    assert.equal(report.created, 2)
    assert.equal(report.evidenceBasis['batch-provenance'], 2, '两行都应走批次溯源')

    const state = await service.store.read()
    const accounts = Object.values(state.accounts)
    const aaa = accounts.find((a) => a.name === 'AAA MANUFACTURING CO.,LTD.')
    const bbb = accounts.find((a) => a.name === 'BBB ELECTRONICS LIMITED')

    assert.equal(aaa.evidence[0].source, 'huisi://session/jubf/pages/1/size/30/at/2026-12-16')
    assert.equal(aaa.evidence[0].strength, 'strong')
    assert.equal(bbb.evidence[0].source, 'huisi://session/jubf/pages/3/size/30/at/2026-12-16')
  }))

await test('导入：行 sourceUrl 覆盖批次溯源', () =>
  withService(async (service) => {
    const batch = await service.createBatch({
      name: 'prov-url', productLine: 'SATA-SSD', country: '越南', hsCodes: ['85235111'],
      provenance: { sessionId: 'jubf', capturedAt: '2026-12-16T00:00:00Z' },
    })
    await service.importRows(batch.id, [
      { name: 'CCC ELECTRONICS CO', sourceUrl: 'https://huisi.example/rec/99', page: 5 },
    ])
    const state = await service.store.read()
    const acc = Object.values(state.accounts)[0]
    assert.equal(acc.evidence[0].source, 'https://huisi.example/rec/99', '行 URL 优先')
    assert.equal(acc.evidence[0].strength, 'strong')
  }))

await test('导入：批次没 provenance 时退化成空串 + weak', () =>
  withService(async (service) => {
    const batch = await service.createBatch({
      name: 'no-prov', productLine: 'SATA-SSD', country: '越南', hsCodes: ['85235111'],
    })
    assert.equal(batch.provenance, null)

    const report = await service.importRows(batch.id, [
      { name: 'DDD MANUFACTURING CO', country: '越南', hsCode: '85235111' },
    ])
    assert.equal(report.evidenceBasis.none, 1)

    const state = await service.store.read()
    const acc = Object.values(state.accounts)[0]
    assert.equal(acc.evidence[0].source, '')
    assert.equal(acc.evidence[0].strength, 'weak')
  }))

await test('合并：首个来源为空时后续行补上', () =>
  withService(async (service) => {
    const batch = await service.createBatch({
      name: 'merge-prov', productLine: 'SATA-SSD', country: '越南', hsCodes: ['85235111'],
    })
    // 第一行没有来源，第二行有
    await service.importRows(batch.id, [
      { name: 'EEE ELECTRONICS CO', country: '越南' },
    ])
    let state = await service.store.read()
    let acc = Object.values(state.accounts)[0]
    assert.equal(acc.evidence[0].source, '')

    await service.importRows(batch.id, [
      { name: 'EEE ELECTRONICS CO', sourceUrl: 'https://huisi.example/rec/7' },
    ])
    state = await service.store.read()
    acc = Object.values(state.accounts)[0]
    assert.equal(acc.evidence[0].source, 'https://huisi.example/rec/7', '空来源应被补上')
  }))

await test('合并：已有来源不被覆盖', () =>
  withService(async (service) => {
    const batch = await service.createBatch({
      name: 'keep-prov', productLine: 'SATA-SSD', country: '越南', hsCodes: ['85235111'],
    })
    await service.importRows(batch.id, [
      { name: 'FFF ELECTRONICS CO', sourceUrl: 'https://first/1' },
    ])
    await service.importRows(batch.id, [
      { name: 'FFF ELECTRONICS CO', sourceUrl: 'https://second/2' },
    ])
    const state = await service.store.read()
    const acc = Object.values(state.accounts)[0]
    assert.equal(acc.evidence[0].source, 'https://first/1', '首个来源保持')
  }))

// ---------------------------------------------------------------------------
// 四、与置信度的联动
// ---------------------------------------------------------------------------

await test('只有海关记录时置信度仍低于门槛，不会误判成可联系', () =>
  withService(async (service) => {
    const batch = await service.createBatch({
      name: 'conf-test', productLine: 'SATA-SSD', country: '越南', hsCodes: ['85235111'],
      provenance: { sessionId: 'jubf', capturedAt: '2026-12-16T00:00:00Z', pageSize: 30 },
    })
    await service.importRows(batch.id, [
      { name: 'GGG MANUFACTURING CO.,LTD.', country: '越南', hsCode: '85235111',
        description: 'SATA SSD 480GB', shipmentCount: 10, page: 1 },
    ])
    await service.scoreBatch(batch.id)
    const state = await service.store.read()
    const acc = Object.values(state.accounts)[0]

    // 海关记录这一项权重 30，一条 strong 证据拿满，只有它被证实 → 30 点。
    // 仍低于 confidenceFloor 40，也就是说「只有海关记录」不会被判成可联系。
    assert.equal(acc.confidence, 30, `单条进口记录应为 30 点，实际 ${acc.confidence}`)
    assert.equal(acc.fitDetail.confidenceNote, '未核，不得直接联系')
  }))

await test('同一来源反复收割不抬高置信度，换一个来源才抬', () => {
  // 这一条直接测口径本身，不走导入：导入时同一家公司的多条记录会合并成
  // 一个账户，合并分支不追加证据，凑不出「同一来源多条」的形状。
  const base = { shipmentCount: 8 }
  const one = assessConfidence({
    shipment: base,
    evidence: [{ source: 'huisi://session/jubf/pages/1', strength: 'strong', method: 'import' }],
  })
  const four = assessConfidence({
    shipment: base,
    evidence: [
      { source: 'huisi://session/jubf/pages/1', strength: 'strong', method: 'import' },
      { source: 'huisi://session/jubf/pages/2', strength: 'strong', method: 'import' },
      { source: 'huisi://session/jubf/pages/3', strength: 'strong', method: 'import' },
      { source: 'huisi://session/jubf/pages/4', strength: 'strong', method: 'import' },
    ],
  })
  assert.equal(four.value, one.value, `同来源四条不该比一条高：${one.value} → ${four.value}`)

  // 换一个独立来源（官网）才应该抬
  const withSite = assessConfidence({
    shipment: base,
    evidence: [
      { source: 'huisi://session/jubf/pages/1', strength: 'strong', method: 'import' },
      { source: 'https://hhh-industries.com', strength: 'strong', method: 'official_site' },
    ],
  })
  assert.ok(withSite.value > one.value, `换来源后应上升：${one.value} → ${withSite.value}`)
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
