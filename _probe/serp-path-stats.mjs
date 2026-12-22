// 用真实 parseSerp 算：实际能进 paths 的自家域名路径有多少条。
// 文档里的数字以这个为准，不按 cite 字符串粗暴计数。
import { readFileSync, readdirSync } from 'node:fs'
import { parseSerp } from '../plugin/lib/research/site.js'

const STATE = `${process.env.USERPROFILE}\\.dsh\\trade-lead\\state.json`
const state = JSON.parse(readFileSync(STATE, 'utf8'))
const ownHost = (account) => {
  const raw = account.domain || String(account.website || '').replace(/^https?:\/\//, '')
  return raw.replace(/^(?:https?:\/\/)?(?:www\.)?/, '').replace(/[/?#].*$/, '').toLowerCase()
}

let records = 0
let ownRecords = 0
let ownPaths = 0
const detail = []
for (const file of readdirSync('_probe/serp').filter((f) => f.endsWith('.html')).sort()) {
  const id = file.replace('.html', '')
  const account = state.accounts[id]
  if (!account) continue
  const domain = ownHost(account)
  if (!domain) continue
  const out = parseSerp(readFileSync(`_probe/serp/${file}`, 'utf8'))
  records += out.length
  const own = out.filter((h) => h.domain === domain || h.domain.endsWith(`.${domain}`))
  ownRecords += own.length
  const paths = own.flatMap((h) => h.paths || [])
  ownPaths += paths.length
  if (paths.length) detail.push(`${id} ${domain}: ${paths.map((p) => p.url).join(' ')}`)
}
console.log(`结果记录 ${records}，自家域名 ${ownRecords}，进 paths 的路径 ${ownPaths}`)
console.log(detail.join('\n'))
