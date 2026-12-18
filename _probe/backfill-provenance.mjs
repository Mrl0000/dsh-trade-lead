// 一次性补齐历史账户的证据来源。
//
// 背景：B00003 那 54 个账户是在 provenance 机制上线前导入的，
// evidence.source 全是空串。但采集中间产物还在（_probe/crawl-10pages.json），
// 里面有会话 id 和每页的行，可以反查出每个采购商首次出现在第几页。
//
// 做法：按采购商名反查首次出现的页码，用与 importRows 相同的构造函数
// （model.buildProvenanceRef）拼引用串，写回 evidence[0]。
//
// 为什么不用手写字符串：必须和线上路径共用同一个构造函数，
// 否则以后改了格式就会出现两套来源写法。

import fs from 'node:fs'
import { buildProvenanceRef } from '../plugin/lib/model.js'

const STATE = 'C:/Users/Administrator/.dsh/trade-lead/state.json'
const CRAWL = 'D:/dsh工作区/外贸客户开发/_probe/crawl-10pages.json'

const state = JSON.parse(fs.readFileSync(STATE, 'utf8'))
const crawl = JSON.parse(fs.readFileSync(CRAWL, 'utf8'))

// 批次 provenance
const provenance = {
  site: 'huisi',
  sessionId: crawl.session,
  capturedAt: crawl.startedAt,
  pageSize: crawl.settings?.PAGE_SIZE ?? 30,
}

// 采购商名 → 首次出现页码
const firstPage = new Map()
for (const page of crawl.pages) {
  for (const row of page.rows) {
    const name = String(row[5] || '').trim()
    if (!name) continue
    if (!firstPage.has(name)) firstPage.set(name, page.page)
  }
}

const batch = state.batches.B00003
if (!batch) throw new Error('B00003 不存在')

// 批次上挂 provenance
batch.provenance = provenance

const report = { filled: 0, skipped: [], byBasis: {} }

for (const account of Object.values(state.accounts)) {
  if (account.batchId !== 'B00003') continue

  const page = firstPage.get(account.name.trim())
  const ref = buildProvenanceRef(provenance, { page })

  if (!ref) {
    report.skipped.push({ id: account.id, name: account.name, reason: '找不到页码' })
    continue
  }

  if (!account.evidence || account.evidence.length === 0) {
    account.evidence = [{ source: ref, at: provenance.capturedAt, method: 'import', strength: 'strong' }]
  } else {
    const first = account.evidence[0]
    first.source = ref
    first.strength = 'strong'
    first.method = 'import'
    // 抓取时间用采集时间而不是导入时间——这才是这条数据真正被抓到的时刻
    first.at = provenance.capturedAt
  }
  report.filled += 1
  const key = page ? 'batch-provenance' : 'none'
  report.byBasis[key] = (report.byBasis[key] || 0) + 1
}

fs.writeFileSync(STATE + '.tmp', JSON.stringify(state, null, 2), 'utf8')
fs.renameSync(STATE + '.tmp', STATE)

console.log('=== 回填结果 ===')
console.log('来源:', JSON.stringify(provenance))
console.log('补齐:', report.filled, '个账户')
console.log('跳过:', report.skipped.length, '个')
if (report.skipped.length) {
  for (const s of report.skipped) console.log(`  ${s.id} ${s.name} — ${s.reason}`)
}
console.log('\n=== 抽样 ===')
const sample = Object.values(state.accounts).filter((a) => a.batchId === 'B00003').slice(0, 5)
for (const a of sample) {
  console.log(`  ${a.id} ${a.name.slice(0, 42).padEnd(44)} ${a.evidence[0].source}`)
}
