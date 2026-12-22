// S4 实测二：对现有联系人的全部未验证邮箱做 MX + SMTP 探测。
// 判定口径按任务包：5.7.x / Client host / blocked 一律记 timeout，不能记 smtp_invalid。
import { appendFileSync, writeFileSync } from 'node:fs'

import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const LOG = '_probe/s4-mail-live.log'
writeFileSync(LOG, '')
const log = (line) => {
  console.log(line)
  appendFileSync(LOG, `${line}\n`)
}

const service = new TradeLeadService(resolveConfig({}))
const state = await service.store.read()
const byAccount = new Map()
for (const contact of Object.values(state.contacts)) {
  const list = byAccount.get(contact.accountId) || []
  list.push(contact)
  byAccount.set(contact.accountId, list)
}

log(`联系人 ${Object.keys(state.contacts).length} 个，分布在 ${byAccount.size} 个账户`)

const total = { checked: 0, skipped: 0 }
for (const [accountId, contacts] of byAccount) {
  const addresses = contacts
    .flatMap((c) => (c.emails || []).map((e) => `${e.address}[${e.verifyStatus || 'unverified'}]`))
  const started = Date.now()
  let out
  try {
    out = await service.verifyAccountEmails(accountId, { gapMs: 2000, timeoutMs: 20000 })
  } catch (error) {
    out = { error: error.message, checked: 0, skipped: [] }
  }
  total.checked += out.checked || 0
  total.skipped += (out.skipped || []).length
  const secs = ((Date.now() - started) / 1000).toFixed(1)
  log(`${accountId} ${(out.error || '').toString().padEnd(20)} checked=${out.checked} ${secs}s`)
  log(`  入参 ${addresses.join(' ')}`)
  for (const row of out.results || []) {
    log(`  结果 ${row.address} → ${row.status}${row.outcome ? ` (${row.outcome})` : ''} ${row.note || ''}`)
  }
  if ((out.skipped || []).length > 0) log(`  跳过 ${out.skipped.join(' ')}`)
}

log('')
log(`合计 checked=${total.checked} skipped=${total.skipped}`)
const after = await service.store.read()
for (const contact of Object.values(after.contacts)) {
  for (const email of contact.emails || []) {
    log(`终态 ${contact.id} ${email.address} ${email.verifyStatus}${email.deadAt ? ' dead' : ''}`)
  }
}
