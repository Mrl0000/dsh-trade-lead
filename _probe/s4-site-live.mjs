// S4 实测四（官网半边）：对有 website 的非排除账户做官网页收割。
// Google 当前不可达，SERP 那半边留 serpProvider 之后补。
import { appendFileSync, writeFileSync } from 'node:fs'

import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const LOG = '_probe/s4-site-live.log'
writeFileSync(LOG, '')
const log = (line) => {
  console.log(line)
  appendFileSync(LOG, `${line}\n`)
}

const service = new TradeLeadService(resolveConfig({}))
const before = await service.store.read()
const targets = Object.values(before.accounts)
  .filter((a) => a.stage !== 'excluded')
  .filter((a) => String(a.website || a.domain || '').trim() !== '')
  .sort((a, b) => a.id.localeCompare(b.id))

log(`有 website 的账户 ${targets.length} 个`)

const tally = { ok: 0, empty: 0, skipped: 0, error: 0 }
const perAccount = []
for (const target of targets) {
  const started = Date.now()
  let out
  try {
    out = await service.harvestFromSite(target.id, { maxPages: 2, timeoutMs: 20000 })
  } catch (error) {
    out = { error: error.message }
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1)
  if (out.error) {
    tally.error += 1
    log(`${target.id} ERROR ${out.error}  ${secs}s`)
  } else if (out.skipped) {
    tally.skipped += 1
    log(`${target.id} SKIP  ${out.reason}  ${secs}s`)
  } else {
    const created = out.written?.created || 0
    const updated = out.written?.updated || 0
    if (created + updated === 0) tally.empty += 1
    else tally.ok += 1
    perAccount.push({ id: target.id, created, updated })
    const pages = (out.pages || []).map((p) => `${p.ok === false ? 'X' : 'o'}:${p.emails}/${p.phones}`).join(' ')
    log(`${target.id} ${String(target.website || target.domain).padEnd(32)} 新建${created} 更新${updated} 页[${pages}]  ${secs}s`)
  }
  await new Promise((resolve) => setTimeout(resolve, 3000))
}

log('')
log(`汇总 ${JSON.stringify(tally)}`)
const after = await service.store.read()
log(`联系人总数 ${Object.keys(after.contacts).length}，账户数 ${Object.keys(after.accounts).length}`)
