// 官网收割实跑：对「有官网但零联系人」的账户逐个跑 harvestFromSite。
//
// 用途是补 S4 的联系人空缺。环球搜那条线卡在登录，官网这条不依赖浏览器会话，能先跑。
// 每个账户之间停 3 秒，避免对同一批 CDN 连续请求。
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'

import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const STATE = `${process.env.USERPROFILE}\\.dsh\\trade-lead\\state.json`
const LOG = '_probe/site-harvest.log'
const OUT = '_probe/site-harvest.json'

const only = process.argv.slice(2).filter((a) => !a.startsWith('--'))

const state = JSON.parse(readFileSync(STATE, 'utf8'))
const service = new TradeLeadService(resolveConfig({}))
const byAcc = {}
for (const c of Object.values(state.contacts || {})) {
  byAcc[c.accountId] = (byAcc[c.accountId] || 0) + 1
}

const targets = Object.values(state.accounts)
  .filter((a) => a.stage !== 'excluded')
  .filter((a) => (a.website || a.domain))
  .filter((a) => !byAcc[a.id])
  .filter((a) => (only.length ? only.includes(a.id) : true))

writeFileSync(OUT, '[]\n')
writeFileSync(LOG, '')
console.log(`目标 ${targets.length} 个账户`)

const rows = []
for (const account of targets) {
  const started = Date.now()
  let out
  try {
    out = await service.harvestFromSite(account.id, { maxPages: 3 })
  } catch (err) {
    out = { accountId: account.id, error: String(err && err.message) }
  }
  const elapsed = Date.now() - started
  const row = {
    accountId: account.id,
    name: account.name,
    website: account.website || account.domain,
    elapsedMs: elapsed,
    startUrl: out.startUrl || '',
    fetched: out.fetched ?? null,
    error: out.error || '',
    created: out.created ?? 0,
    updated: out.updated ?? 0,
    contacts: (out.contacts || []).map((c) => ({
      id: c.id,
      name: c.name || '',
      title: c.title || '',
      tags: c.functionTags || [],
      emails: (c.emails || []).map((e) => e.address),
      phones: (c.phones || []).length,
    })),
    pages: (out.pages || []).map((p) => ({ url: p.url, emails: (p.emails || []).length })),
    serp: out.serp || null,
    skipped: out.skipped || [],
  }
  rows.push(row)
  writeFileSync(OUT, `${JSON.stringify(rows, null, 2)}\n`)
  appendFileSync(
    LOG,
    `${account.id} ${String(account.name).slice(0, 34).padEnd(36)}`
    + ` 建 ${String(row.created).padStart(2)} 更 ${String(row.updated).padStart(2)}`
    + ` 页 ${String(row.pages.length)} ${String(elapsed).padStart(6)}ms`
    + `${row.error ? ` 错误=${row.error}` : ''}`
    + ` 抓=${row.startUrl}\n`,
  )
  console.log(`${account.id} 建 ${row.created} 更 ${row.updated} 页 ${row.pages.length} ${elapsed}ms ${row.error ? `错误=${row.error}` : ''}`)
  await new Promise((r) => setTimeout(r, 3000))
}

const total = rows.reduce((sum, r) => sum + r.created + r.updated, 0)
const ok = rows.filter((r) => !r.error).length
console.log(`\n完成 ${rows.length} 个账户，成功 ${ok}，联系人共 ${total} 条`)
for (const r of rows) {
  if (!r.contacts.length) continue
  console.log(`\n${r.accountId} ${r.name.slice(0, 32)} ${r.website}`)
  for (const c of r.contacts) {
    console.log(`   ${c.name || '(无名)'} | ${c.title || '-'} | ${c.tags.join(',')} | ${c.emails.join(' ') || '无邮箱'}`)
  }
}
