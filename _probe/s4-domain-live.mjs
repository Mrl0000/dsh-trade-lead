// S4 实测一：41 个非排除账户的四级域名定位。
// 数据来源：26-实测数据/环球搜-30域名联系人收割.json 里的 site.www（已采集字段）。
// www 先写进 website（不影响评分），researchDomain 把它当 tier 2 候选，再联网确认。
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const LOG = '_probe/s4-domain-live.log'
writeFileSync(LOG, '')

const log = (line) => {
  console.log(line)
  appendFileSync(LOG, `${line}\n`)
}

const snapshot = JSON.parse(readFileSync('26-实测数据/环球搜-30域名联系人收割.json', 'utf8'))
const wwwById = new Map(snapshot.map((row) => [row.id, String(row.www || '').trim()]))

const service = new TradeLeadService(resolveConfig({}))
const before = await service.store.read()
const targets = Object.values(before.accounts)
  .filter((a) => a.stage !== 'excluded')
  .sort((a, b) => a.id.localeCompare(b.id))

log(`账户 ${targets.length} 个，快照 www ${wwwById.size} 个`)

// 先把 www 补成 website，作为 tier 2 候选。website 不参与评分，写错也不会造假分。
const prefilled = await service.store.mutate((state) => {
  let written = 0
  for (const account of Object.values(state.accounts)) {
    const www = wwwById.get(account.id)
    if (!www || account.website) continue
    account.website = `https://${www}`
    account.evidence = Array.isArray(account.evidence) ? account.evidence : []
    if (!account.evidence.some((e) => e && e.method === 'qhs_api' && e.source === `https://${www}`)) {
      account.evidence.push({
        source: `https://${www}`,
        at: new Date().toISOString(),
        method: 'qhs_api',
        strength: 'medium',
        note: '环球搜 companyBaseInfo 的 site.www',
      })
    }
    written += 1
  }
  return written
})
log(`预填 website：${prefilled} 个`)

const tally = {}
for (const target of targets) {
  const started = Date.now()
  let out
  try {
    out = await service.researchDomain(target.id, { maxCandidates: 3, timeoutMs: 20000, force: true })
  } catch (error) {
    out = { verdict: 'error', error: error.message }
  }
  const verdict = out.verdict || 'error'
  tally[verdict] = (tally[verdict] || 0) + 1
  const chosen = out.domain || '(无 domain)'
  const dropped = out.droppedDomain ? `  撤回 ${out.droppedDomain}` : ''
  const kept = out.keptDomain ? `  保留 ${out.keptDomain}` : ''
  const detail = Array.isArray(out.candidates)
    ? out.candidates.map((c) => `${c.domain}:${c.verdict}`).join(' ')
    : (out.error || out.reason || '')
  log(`${target.id} ${String(target.tier || '-').padEnd(1)} ${verdict.padEnd(14)} ${chosen.padEnd(28)} ${((Date.now() - started) / 1000).toFixed(1)}s${dropped}${kept}  ${detail}`)
  await new Promise((resolve) => setTimeout(resolve, 1200))
}

log('')
log(`汇总 ${JSON.stringify(tally)}`)

const after = await service.store.read()
const live = Object.values(after.accounts).filter((a) => a.stage !== 'excluded')
log(`有 domain ${live.filter((a) => a.domain).length} / 有 website ${live.filter((a) => a.website).length}`)
