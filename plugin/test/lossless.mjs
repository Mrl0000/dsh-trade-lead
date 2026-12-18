// 回归测试：tool 返回值必须能过「无损 JSON」校验
//
// 背景（2026-12-16 真跑踩到）：
//   `trade_lead_account_detail` 报 `value is not lossless JSON`。
//   查到最后是 `productionVerified: undefined` —— DSH 的 snapshotJsonValue 会把
//   带 undefined 的对象判成不可无损序列化（JSON.stringify 会丢掉这个键）。
//   新建账户时写的就是 `undefined`，所以所有新导入的账户全都读不出来。
//
// 这个测试直接调 service 方法，用 DSH 自己的 isJsonValue 判定，
// 确保以后任何返回值里都不会再混进 undefined / 非有限数 / -0 / 非普通原型对象。

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

import { resolveConfig } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

// DSH 自己用的无损 JSON 判定。找不到就退化成自写实现（保证测试在别的机器也能跑）。
let isJsonValue
try {
  const require_ = createRequire(import.meta.url)
  const dshVals = require_('@deepseek-ai/dsh-util-values')
  isJsonValue = dshVals.isJsonValue
} catch {
  isJsonValue = function fallbackIsJsonValue(value) {
    const seen = new Set()
    function walk(v) {
      if (v === null) return true
      const t = typeof v
      if (t === 'string' || t === 'boolean') return true
      if (t === 'number') return Number.isFinite(v) && !Object.is(v, -0)
      if (t !== 'object') return false
      if (seen.has(v)) return false
      seen.add(v)
      if (Array.isArray(v)) {
        if (Object.getPrototypeOf(v) !== Array.prototype) return false
        if (Reflect.ownKeys(v).length !== v.length + 1) return false
        for (let i = 0; i < v.length; i += 1) if (!walk(v[i])) return false
      } else {
        const proto = Object.getPrototypeOf(v)
        if (proto !== null && proto !== Object.prototype) return false
        for (const key of Reflect.ownKeys(v)) {
          const desc = Object.getOwnPropertyDescriptor(v, key)
          if (typeof key !== 'string' || !desc.enumerable) return false
          if (!walk(v[key])) return false
        }
      }
      seen.delete(v)
      return true
    }
    return walk(value)
  }
}

async function withService(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'lossless-'))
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

await test('真跑那个场景：新导入账户的 accountDetail 必须无损', () =>
  withService(async (service) => {
    const batch = await service.createBatch({
      name: '无损 JSON 回归', productLine: 'SATA-SSD', country: '越南',
      hsCodes: ['85235111'], windowFrom: '2024-01', windowTo: '2024-06',
    })
    await service.importRows(batch.id, [{
      name: 'SPRING PERMANENT COMPUTER JOINT STOCK COMPANY',
      country: '越南', hsCode: '85235111',
      description: 'SANDISK FLASH CARD', shipmentCount: 74, supplierCount: 4,
    }])
    const state = await service.store.read()
    const id = Object.keys(state.accounts)[0]

    const detail = await service.accountDetail(id)
    assert.ok(isJsonValue(detail), 'accountDetail 返回值必须是无损 JSON')
    assert.notEqual(detail.account.productionVerified, undefined, 'productionVerified 不能是 undefined')
  }))

await test('人工核产线后（true/false）仍然无损', () =>
  withService(async (service) => {
    const batch = await service.createBatch({
      name: 't', productLine: 'SATA-SSD', country: '越南',
      hsCodes: ['85235111'], windowFrom: '2024-01', windowTo: '2024-06',
    })
    await service.importRows(batch.id, [{
      name: 'ACME MANUFACTURING LIMITED', country: '越南', hsCode: '85235111',
      description: 'SSD', shipmentCount: 3, supplierCount: 1,
    }])
    const state = await service.store.read()
    const id = Object.keys(state.accounts)[0]

    // 直接写 state（没有专门的 markProduction 方法，产线核验走 advanceStage 的 options）
    await service.store.mutate((s) => {
      s.accounts[id].productionVerified = true
    })
    const detail = await service.accountDetail(id)
    assert.ok(isJsonValue(detail), 'productionVerified=true 时也必须无损')
    assert.equal(detail.account.productionVerified, true)
  }))

await test('全部工具方法返回值都无损', () =>
  withService(async (service) => {
    const batch = await service.createBatch({
      name: 't', productLine: 'SATA-SSD', country: '越南',
      hsCodes: ['85235111'], windowFrom: '2024-01', windowTo: '2024-06',
    })
    await service.importRows(batch.id, [
      { name: 'AAA MANUFACTURING CO.,LTD.', country: '越南', hsCode: '85235111', description: 'SATA SSD 480GB', shipmentCount: 10, supplierCount: 2 },
      { name: 'BBB ELECTRONICS LIMITED', country: '越南', hsCode: '85235111', description: 'SSD UNIT', shipmentCount: 4, supplierCount: 1 },
    ])
    const state = await service.store.read()
    const id = Object.keys(state.accounts)[0]

    const calls = {
      state: () => service.state(),
      listBatches: () => service.listBatches(),
      dashboard: () => service.dashboard(batch.id),
      kpi: () => service.kpi(batch.id),
      rulebook: () => service.rulebook(),
      productLineCards: () => service.productLineCards(),
      scorecard: () => service.scorecard(batch.id),
      crawlStatus: () => service.crawlStatus(batch.id),
      contactQuality: () => service.contactQuality(id),
      accountDetail: () => service.accountDetail(id),
    }
    for (const [name, run] of Object.entries(calls)) {
      const value = await run()
      assert.ok(isJsonValue(value), `${name} 返回值不是无损 JSON`)
    }
  }))

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
