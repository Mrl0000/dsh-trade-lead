// 复查：把 41 个账户这一轮的域名判定依据全部打出来，人工看结论站不站得住。
import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const service = new TradeLeadService(resolveConfig({}))
const state = await service.store.read()
const accounts = Object.values(state.accounts)
  .filter((a) => a.stage !== 'excluded')
  .sort((a, b) => a.id.localeCompare(b.id))

for (const a of accounts) {
  const status = a.domainStatus || {}
  if (status.verdict !== 'confirmed' && status.verdict !== 'related_entity') continue
  console.log('='.repeat(100))
  console.log(`${a.id} ${a.name}`)
  console.log(`  verdict=${status.verdict} domain=${a.domain || '-'} website=${a.website || '-'}`)
  console.log(`  basis=${status.basis}`)
  for (const c of a.domainCandidates || []) {
    if (c.domain !== status.domain && c.domain !== a.domain) continue
    console.log(`  url=${c.url} status=${c.pageStatus} body=${c.bodyLength} err=${c.pageError || '-'}`)
    console.log(`  signals=${JSON.stringify(c.signals)}`)
    console.log(`  matched=${JSON.stringify(c.matchedWords)}`)
  }
}
