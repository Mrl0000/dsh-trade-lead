// 重新生成「谷歌域内搜索收割产出」表，含 paths 与摘要邮箱两列。
// 摘要邮箱直接现算，不用 serp-harvest.json 的 mails 字段（落库那一轮没有回传）。
import { readFileSync } from 'node:fs'
import { extractSerpEmails, parseSerp } from '../plugin/lib/research/site.js'
import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const service = new TradeLeadService(resolveConfig({}))
const state = await service.state()
const rows = JSON.parse(readFileSync('_probe/serp-harvest.json', 'utf8'))

const ownHost = (account) => {
  const raw = account.domain || String(account.website || '').replace(/^https?:\/\//, '')
  return raw.replace(/^(?:https?:\/\/)?(?:www\.)?/, '').replace(/[/?#].*$/, '').toLowerCase()
}

const lines = ['账户 | 结果数 | 同域 | 目录站 | 同域落点 | 摘要邮箱', ' ---|---|---|---|---|---|---']
let total = 0
for (const r of rows) {
  const account = state.accounts[r.id]
  if (!r.serp || r.serp.used !== true) {
    lines.push(`${r.id} | - | - | - | 无域名，无法构造查询 | -`)
    continue
  }
  const html = readFileSync(`_probe/serp/${r.id}.html`, 'utf8')
  const domain = ownHost(account)
  const mail = extractSerpEmails(html, { domain }).map((m) => m.address)
  total += mail.length
  const pick = r.serp.picked.length > 0 ? r.serp.picked.join(' ') : `根路径(跳过 ${r.serp.rootDuplicate})`
  lines.push(`${r.id} | ${r.serp.results} | ${r.serp.ownDomain} | ${r.serp.skipped} | ${pick} | ${mail.length > 0 ? mail.join(' ') : '-'}`)
}
console.log(lines.join('\n'))
console.log(`\n摘要邮箱合计 ${total}`)
