// 新收割进来的邮箱跑一遍 MX + SMTP，把 verifyStatus 落库。
// 5.7.x / Client host / blocked 一律记 timeout，不当成地址无效。
import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const service = new TradeLeadService(resolveConfig({}))
const targets = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const ids = targets.length > 0 ? targets : ['A00019', 'A00033', 'A00036', 'A00039', 'A00047', 'A00054', 'A00055', 'A00061', 'A00063']
const tally = {}
for (const id of ids) {
  const out = await service.verifyAccountEmails(id, { maxEmails: 20, gapMs: 1200, timeoutMs: 15000 })
  for (const row of out.results || []) {
    tally[row.status] = (tally[row.status] || 0) + 1
  }
  console.log(`${id} ${out.name || ''} 探测 ${out.probed ?? '?'} 跳过 ${out.skipped ?? 0} → ${(out.results || []).map((r) => `${r.address}=${r.status}`).join(' ')}`)
}
console.log('\n汇总', JSON.stringify(tally))
