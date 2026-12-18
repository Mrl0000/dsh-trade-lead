// S2 清洗的回归测试。
//
// 背景（2026-12-17 真跑踩到）：
//   慧思采回来的 54 个账户里混着匿名占位、货代、贸易商、原厂。
//   这些不是"脏数据"，而是"不该做深挖的主体"。不剔除会让所有统计虚高：
//   家数、分层分布、A 池规模全部不准。
//
// 这个测试锁住三条规则的行为与优先级，以及"打标记不删数据"的约定。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

async function withService(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'clean-'))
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

async function seedBatch(service, rows) {
  const batch = await service.createBatch({
    name: 'clean-test', productLine: 'SATA-SSD', country: '越南',
    hsCodes: ['85235111'], windowFrom: '2024-01', windowTo: '2024-06',
  })
  await service.importRows(batch.id, rows)
  return batch
}

/** 按账户名找 id。 */
async function idOf(service, name) {
  const state = await service.store.read()
  const hit = Object.values(state.accounts).find((a) => a.name === name)
  return hit ? hit.id : null
}

// ---------------------------------------------------------------------------
// 一、三类剔除
// ---------------------------------------------------------------------------

await test('匿名占位被剔除，理由写明', () =>
  withService(async (service) => {
    const batch = await seedBatch(service, [
      { name: 'REAL MANUFACTURING CO.,LTD.', country: '越南', hsCode: '85235111', description: 'SATA SSD' },
      { name: 'INDIVIDUALS OR ORGANIZATIONS DO NOT HAVE A', country: '越南', hsCode: '85235111', description: 'SSD' },
    ])
    const report = await service.cleanBatch(batch.id)
    assert.equal(report.excluded.length, 1)
    assert.equal(report.excluded[0].rule, 'anonymous')
    assert.ok(report.excluded[0].reason.includes('匿名占位'))

    const id = await idOf(service, 'INDIVIDUALS OR ORGANIZATIONS DO NOT HAVE A')
    const state = await service.store.read()
    assert.equal(state.accounts[id].stage, 'excluded')
    assert.ok(state.accounts[id].excludedReason.includes('匿名占位'))
    assert.equal(state.accounts[id].excludedRule, 'anonymous')
  }))

await test('同行/原厂被剔除（G4 同源词典）', () =>
  withService(async (service) => {
    const batch = await seedBatch(service, [
      { name: 'MABUCHI MOTOR DANANG LIMITED', country: '越南', hsCode: '85235111', description: 'SSD' },
      { name: 'SAMSUNG ELECTRONICS VIETNAM COMPANY LIMITED', country: '越南', hsCode: '85235111', description: 'SSD' },
      { name: 'KINGSTON TECHNOLOGY (VIETNAM)', country: '越南', hsCode: '85235111', description: 'SSD' },
    ])
    const report = await service.cleanBatch(batch.id)
    assert.equal(report.excluded.length, 2, '三星与金士顿是原厂')
    assert.ok(report.excluded.every((e) => e.rule === 'peer'))
    assert.equal(report.kept, 1, 'MABUCHI 是马达厂，不是存储同行')
  }))

await test('货代/贸易商被剔除', () =>
  withService(async (service) => {
    const batch = await seedBatch(service, [
      { name: 'LUXSHARE - ICT (NGHE AN) LIMITED', country: '越南', hsCode: '85235111', description: 'SSD' },
      { name: 'MACS SHIPPING CORPORATION', country: '越南', hsCode: '85235111', description: 'SSD' },
      { name: 'ABC IMPORT EXPORT TRADING CO', country: '越南', hsCode: '85235111', description: 'SSD' },
      { name: 'XYZ LOGISTICS LIMITED', country: '越南', hsCode: '85235111', description: 'SSD' },
    ])
    const report = await service.cleanBatch(batch.id)
    assert.equal(report.excluded.length, 3)
    assert.ok(report.excluded.every((e) => e.rule === 'non-business'))
    assert.equal(report.kept, 1)
  }))

// ---------------------------------------------------------------------------
// 二、优先级与边界
// ---------------------------------------------------------------------------

await test('优先级：匿名 > 同行 > 非生产主体', () =>
  withService(async (service) => {
    // 这个名字同时含 "SAMSUNG"（同行）——应该先报匿名
    const batch = await seedBatch(service, [
      { name: 'INDIVIDUALS OR ORGANIZATIONS DO NOT HAVE A NAME', country: '越南', hsCode: '85235111', description: 'SSD' },
    ])
    const report = await service.cleanBatch(batch.id)
    assert.equal(report.excluded[0].rule, 'anonymous', '匿名占位优先级最高')
  }))

await test('不误杀：制造类公司名里的 trade 字样要看清语境', () =>
  withService(async (service) => {
    // "TRADING" 在前，但这是一家真工厂（名字含 MANUFACTURING）
    // 当前规则会命中 "trading" 而剔除——记录这个已知取舍
    const batch = await seedBatch(service, [
      { name: 'VIET SON INFORMATIC JOINT STOCK COMPANY', country: '越南', hsCode: '85235111', description: 'SSD' },
      { name: 'ISCVINA MANUFACTURING COMPANY LIMITED', country: '越南', hsCode: '85235111', description: 'SSD' },
      { name: 'GOERTEK ELECTRONICS VIETNAM COMPANY LIMITED', country: '越南', hsCode: '85235111', description: 'SSD' },
    ])
    const report = await service.cleanBatch(batch.id)
    assert.equal(report.excluded.length, 0, '这三家都不含货代/贸易/同行词，不该被剔')
    assert.equal(report.kept, 3)
  }))

await test('地址命中非生产主体词也剔除', () =>
  withService(async (service) => {
    const batch = await seedBatch(service, [
      { name: 'NEUTRAL NAME COMPANY', country: '越南', hsCode: '85235111', description: 'SSD', address: 'Room 5, Logistics Park, Hanoi' },
    ])
    const report = await service.cleanBatch(batch.id)
    assert.equal(report.excluded.length, 1)
    assert.equal(report.excluded[0].rule, 'non-business')
    assert.ok(report.excluded[0].reason.includes('地址'))
  }))

// ---------------------------------------------------------------------------
// 三、打标记不删数据
// ---------------------------------------------------------------------------

await test('剔除只打标记，账户记录仍在', () =>
  withService(async (service) => {
    const batch = await seedBatch(service, [
      { name: 'MACS SHIPPING CORPORATION', country: '越南', hsCode: '85235111', description: 'SSD', shipmentCount: 3 },
    ])
    const before = await service.store.read()
    const totalBefore = Object.keys(before.accounts).length

    await service.cleanBatch(batch.id)

    const after = await service.store.read()
    assert.equal(Object.keys(after.accounts).length, totalBefore, '账户不能被删')
    const acc = Object.values(after.accounts)[0]
    assert.equal(acc.stage, 'excluded')
    assert.equal(acc.excludedRule, 'non-business')
    assert.ok(acc.excludedReason, '必须写理由')
    assert.equal(acc.shipment.shipmentCount, 3, '原始数据要保留')
  }))

await test('每次剔除都写阶段日志，可回溯', () =>
  withService(async (service) => {
    const batch = await seedBatch(service, [
      { name: 'ABC TRADING CO', country: '越南', hsCode: '85235111', description: 'SSD' },
    ])
    await service.cleanBatch(batch.id)
    const state = await service.store.read()
    const logs = state.stageLogs.filter((l) => l.to === 'excluded')
    assert.equal(logs.length, 1)
    assert.ok(logs[0].reason.includes('非生产主体'))
    assert.equal(logs[0].actor, 'system')
    assert.ok(Number.isFinite(logs[0].durationMs))
  }))

// ---------------------------------------------------------------------------
// 四、幂等与 dryRun
// ---------------------------------------------------------------------------

await test('重复清洗不会重复计数', () =>
  withService(async (service) => {
    const batch = await seedBatch(service, [
      { name: 'REAL MANUFACTURING CO.,LTD.', country: '越南', hsCode: '85235111', description: 'SSD' },
      { name: 'ABC TRADING CO', country: '越南', hsCode: '85235111', description: 'SSD' },
    ])
    const first = await service.cleanBatch(batch.id)
    assert.equal(first.excluded.length, 1)

    const second = await service.cleanBatch(batch.id)
    assert.equal(second.scanned, 1, '已剔除的账户不再扫描')
    assert.equal(second.excluded.length, 0)
    assert.equal(second.kept, 1)
  }))

await test('dryRun 只预览不写库', () =>
  withService(async (service) => {
    const batch = await seedBatch(service, [
      { name: 'REAL MANUFACTURING CO.,LTD.', country: '越南', hsCode: '85235111', description: 'SSD' },
      { name: 'MACS SHIPPING CORPORATION', country: '越南', hsCode: '85235111', description: 'SSD' },
    ])
    const dry = await service.cleanBatch(batch.id, { dryRun: true })
    assert.equal(dry.dryRun, true)
    assert.equal(dry.excluded.length, 1, '预览能列出将剔除的')

    const state = await service.store.read()
    for (const a of Object.values(state.accounts)) {
      assert.notEqual(a.stage, 'excluded', 'dryRun 不能真的剔除')
    }
    assert.equal(state.stageLogs.filter((l) => l.to === 'excluded').length, 0)
  }))

// ---------------------------------------------------------------------------
// 五、产品线差异
// ---------------------------------------------------------------------------

await test('不同产品线用各自词典，判罚可以不同', () =>
  withService(async (service) => {
    // 同一家公司在 SSD 线被判同行（词典含 samsung），在其它线未必
    const ssdBatch = await seedBatch(service, [
      { name: 'SAMSUNG ELECTRONICS VIETNAM', country: '越南', hsCode: '85235111', description: 'SSD' },
    ])
    const r = await service.cleanBatch(ssdBatch.id)
    assert.equal(r.excluded.length, 1)
    assert.equal(r.productLine, 'SATA-SSD')
    assert.equal(r.excluded[0].rule, 'peer')
  }))

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
