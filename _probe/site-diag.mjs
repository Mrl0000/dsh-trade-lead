// 单个页面诊断：把官网首页/联系页抓下来，打印状态、标题、抽到的联系方式。
// 用来分辨「页面抓不到」和「页面抓到了但确实没写邮箱」。
import { fetchPage } from '../plugin/lib/research/http.js'
import { extractContacts } from '../plugin/lib/research/site.js'

const urls = process.argv.slice(2)
for (const url of urls) {
  const page = await fetchPage(url, { timeoutMs: 20000 })
  console.log(`\n== ${url}`)
  console.log(`   fetched=${page.fetched} status=${page.status} title=${JSON.stringify((page.title || '').slice(0, 60))}`)
  console.log(`   body=${(page.bodyText || '').length} html=${(page.html || '').length} err=${page.error || '-'}`)
  if (!page.fetched) continue
  const data = extractContacts(page.html, { domain: '', pageUrl: page.finalUrl || url })
  console.log(`   emails=${data.emails.length} ${data.emails.map((e) => e.address).join(' ')}`)
  console.log(`   phones=${data.phones.length} whatsapp=${data.whatsapp.length} linkedin=${data.linkedin.length}`)
  console.log(`   contactPageLinks=${data.contactPageLinks.length} ${data.contactPageLinks.slice(0, 5).map((l) => l.url).join(' ')}`)
  const hit = (page.bodyText || '').match(/[\w.+-]+@[\w-]+\.[\w.]+/g) || []
  console.log(`   正文邮箱正则命中=${hit.length} ${[...new Set(hit)].slice(0, 8).join(' ')}`)
}
