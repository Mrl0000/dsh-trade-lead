// S5：对活账户的联系人邮箱做 MX + SMTP 核验，结果写回联系人记录。
// 逐账户串行，账户之间留间隔，避免同一出口 IP 连续触发拒绝。
import { appendFileSync, writeFileSync } from 'node:fs'

import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const LOG = '_probe/s5-verify.log'
writeFileSync(LOG, '')
const log = (line) => {
  console.log(line)
  appendFileSync(LOG, `${line}\n`)
}

const service = new TradeLeadService(resolveConfig({}))
const state = await service.store.read()
const contacts = Object.values(state.contacts)
const byAccount = new Map()
for (const contact of contacts) {
  const emails = (contact.emails || []).filter((e) => e && e.address)
  if (emails.length === 0) continue
  if (!byAccount.has(contact.accountId)) byAccount.set(contact.accountId, 0)
  byAccount.set(contact.accountId, byAccount.get(contact.accountId) + emails.length)
}

const order = [...byAccount].sort((a, b) => a[1] - b[1])
log(`待核验 ${order.reduce((n, x) => n + x[1], 0)} 个邮箱，分布在 ${order.length} 个账户`)

const tally = {}
for (const [accountId, count] of order) {
  const account = state.accounts[accountId]
  const started = Date.now()
  let out
  try {
    out = await service.verifyAccountEmails(accountId, { maxEmails: 60, gapMs: 1500, timeoutMs: 15000 })
  } catch (error) {
    log(`${accountId} ERROR ${error.message}`)
    continue
  }
  const results = out.results || []
  const counts = {}
  for (const row of results) {
    counts[row.status] = (counts[row.status] || 0) + 1
    tally[row.status] = (tally[row.status] || 0) + 1
  }
  log(
    `${accountId} ${String(account && account.name).slice(0, 42).padEnd(44)} `
    + `待验${String(count).padStart(2)} 结果${JSON.stringify(counts)} `
    + `顺延${out.deferred || 0} `
    + `${((Date.now() - started) / 1000).toFixed(0)}s`,
  )
  await new Promise((resolve) => setTimeout(resolve, 2000))
}

log('')
log(`汇总 ${JSON.stringify(tally)}`)
const after = await service.store.read()
const rows = []
for (const contact of Object.values(after.contacts)) {
  for (const email of contact.emails || []) {
    rows.push({
      accountId: contact.accountId,
      contactId: contact.id,
      name: contact.name || '',
      address: email.address,
      type: email.type || '',
      status: email.verifyStatus || 'unverified',
      checkedAt: email.verifiedAt || '',
    })
  }
}
writeFileSync('_probe/s5-verify.json', JSON.stringify(rows, null, 2))
log(`明细写入 _probe/s5-verify.json，共 ${rows.length} 条`)
