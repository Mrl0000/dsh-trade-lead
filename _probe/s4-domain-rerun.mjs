// 规则收紧后重跑指定账户的域名核验，验证错误域名能被撤回。
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'
import { parseSerp } from '../plugin/lib/research/site.js'

const ids = process.argv.slice(2)
const LOG = '_probe/s4-domain-rerun.log'
writeFileSync(LOG, '')
const log = (line) => {
  console.log(line)
  appendFileSync(LOG, `${line}\n`)
}

const service = new TradeLeadService(resolveConfig({}))
for (const id of ids) {
  const state = await service.store.read()
  const account = state.accounts[id]
  if (!account) {
    log(`${id} 不存在`)
    continue
  }
  const before = { domain: account.domain || '', website: account.website || '' }
  const file = `_probe/serp/${id}.html`
  const googleHits = existsSync(file)
    ? parseSerp(readFileSync(file, 'utf8')).map((h) => ({ url: h.url, title: h.title, snippet: h.snippet || '' }))
    : []
  const out = await service.researchDomain(id, { googleHits, force: true, maxCandidates: 4 })
  log(
    `${id} ${String(out.verdict).padEnd(15)} 域名 ${before.domain || '-'} -> ${out.domain || '-'}`
    + ` 官网 ${before.website || '-'} -> ${out.website || '-'}`
    + ` 撤回=${out.droppedDomain || '-'} 保留=${out.keptDomain || '-'} 搜索=${googleHits.length}`,
  )
  for (const c of out.candidates || []) {
    log(`    ${c.domain.padEnd(26)} T${c.tier} ${String(c.verdict).padEnd(10)} 抓=${c.fetched} 正文=${c.bodyLength} ${String(c.basis).slice(0, 60)}`)
  }
}
