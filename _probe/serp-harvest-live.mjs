// 把 24 个已抓搜索页里带自家邮箱的账户跑一遍 harvestFromSite，走真实网络。
// 先 dryRun 看清楚会写出什么，确认无污染再落库。
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const dryRun = process.argv.includes('--write') ? false : true
const service = new TradeLeadService(resolveConfig({}))
const state = await service.state()

const ownHost = (account) => {
  const raw = account.domain || String(account.website || '').replace(/^https?:\/\//, '')
  return raw.replace(/^(?:https?:\/\/)?(?:www\.)?/, '').replace(/[/?#].*$/, '').toLowerCase()
}

const report = []
for (const file of readdirSync('_probe/serp').filter((f) => f.endsWith('.html')).sort()) {
  const id = file.replace('.html', '')
  const account = state.accounts[id]
  if (!account) continue
  const html = readFileSync(`_probe/serp/${file}`, 'utf8')
  const out = await service.harvestFromSite(id, { serpHtml: html, dryRun })
  const mails = (out.contacts || []).flatMap((c) => c.emails.map((e) => e.address))
  const serpMails = mails.filter((a) => true)
  report.push({
    id,
    name: account.name,
    startUrl: out.startUrl,
    serp: out.serp,
    contacts: (out.contacts || []).length,
    mails: out.contacts ? mails : null,
    written: out.written || null,
    pages: (out.pages || []).map((p) => `${p.channel}:${p.ok ? 'ok' : 'fail'}:${p.url}${p.error ? `(${p.error})` : ''}`),
  })
  const tag = out.serp?.emails ? `serp邮箱 ${out.serp.emails}` : '无'
  console.log(`${id} ${account.name} ［${tag}］ 联系人 ${out.contacts ? out.contacts.length : JSON.stringify(out.written)}`)
}

writeFileSync('_probe/serp-harvest.json', JSON.stringify(report, null, 2), 'utf8')
console.log(`\n${dryRun ? 'dryRun' : '已落库'}，明细写 _probe/serp-harvest.json`)
