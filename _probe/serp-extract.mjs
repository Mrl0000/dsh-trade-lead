// 用真实模块跑 extractSerpEmails，确认 24 个搜索页去重后正好 11 个地址。
import { readFileSync, readdirSync } from 'node:fs'
import { extractSerpEmails } from '../plugin/lib/research/site.js'

const STATE = `${process.env.USERPROFILE}\\.dsh\\trade-lead\\state.json`
const state = JSON.parse(readFileSync(STATE, 'utf8'))
const ownHost = (account) => {
  const raw = account.domain || String(account.website || '').replace(/^https?:\/\//, '')
  return raw.replace(/^(?:https?:\/\/)?(?:www\.)?/, '').replace(/[/?#].*$/, '').toLowerCase()
}

let total = 0
for (const file of readdirSync('_probe/serp').filter((f) => f.endsWith('.html')).sort()) {
  const id = file.replace('.html', '')
  const account = state.accounts[id]
  if (!account) continue
  const domain = ownHost(account)
  if (!domain) continue
  const html = readFileSync(`_probe/serp/${file}`, 'utf8')
  const mail = extractSerpEmails(html, { domain })
  total += mail.length
  if (mail.length) console.log(`${id} ${domain} → ${mail.map((m) => m.address).join(' ')}`)
}
console.log(`\n合计 ${total} 个`)
