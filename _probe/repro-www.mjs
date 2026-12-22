// 复现：直接调 service.researchDomain，看 www 重试是否真的发生。
import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'
import { fetchPage } from '../plugin/lib/research/http.js'

const service = new TradeLeadService(resolveConfig({}))
const calls = []
const spy = async (url, options) => {
  const page = await fetchPage(url, options)
  calls.push(`${url} -> fetched=${page.fetched} status=${page.status} ${page.error || ''}`)
  return page
}

const out = await service.researchDomain('A00035', { maxCandidates: 1, timeoutMs: 12000, force: true, fetchPage: spy })
console.log('verdict:', out.verdict, 'domain:', out.domain || '(空)')
for (const line of calls) console.log('  call', line)
for (const c of out.candidates) console.log('  cand', c.domain, c.verdict, 'url=' + c.url, 'body=' + c.bodyLength, c.basis)
