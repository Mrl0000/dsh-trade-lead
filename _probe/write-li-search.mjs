// 用领英站内搜索的结果校正联系人主页地址。
// 只写结果里明写就职于立讯精密的那些；公司不符、或名字同但公司不是立讯的，不写。
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'

const home = process.env.DSH_HOME || join(process.env.USERPROFILE, '.dsh')
const ST = join(home, 'trade-lead', 'state.json')
copyFileSync(ST, join(home, 'trade-lead', 'state.before-li-search.json'))

const rows = JSON.parse(readFileSync('_probe/li-search.json', 'utf8'))
const st = JSON.parse(readFileSync(ST, 'utf8'))

function decodeUrl(u) {
  // 领英返回的是百分号编码，写库统一换成解码后的可读形式没必要，保留原样即可。
  return u
}

// 人工判定表：按领英搜索结果里卡片上明写的公司与职位。
const VERDICT = {
  董福生: { url: 'https://www.linkedin.com/in/%E7%A6%8F%E7%94%9F-%E8%91%A3-43a64916b/', why: '立讯精密工业股份有限公司 -中央采购' },
  张文川: { url: 'https://www.linkedin.com/in/%E6%96%87%E5%B7%9D-%E5%BC%A0-2aba6a15b/', why: '研发及采购经理 - 立讯精密工业股份有限公司，东莞' },
  刘毅滔: { url: 'https://www.linkedin.com/in/%E6%AF%85%E6%BB%94-%E5%88%98-783a18142/', why: '采购专员 - 立讯精密工业股份有限公司，广州' },
  王梓鹏: { url: 'https://www.linkedin.com/in/%E6%A2%93%E9%B9%8F-%E7%8E%8B-458b58155/', why: '采购 - 立讯精密工业股份有限公司，东莞' },
}
// 同名的两个邹思琳卡片信息一致，都指向立讯精密采购，留待读主页确认哪一个是本人
const AMBIGUOUS = {
  邹思琳: [
    'https://www.linkedin.com/in/%E6%80%9D%E7%90%B3-%E9%82%B9-0873a4185/',
    'https://www.linkedin.com/in/%E6%80%9D%E7%90%B3-%E9%82%B9-62536a249/',
  ],
}
const NOT_FOUND = ['王娟', '赵文明']
const REJECTED = { 蔡希歌: '搜索到的主页写的是"立支团精密工业股份有限公司 - 总裁，悉尼地区"，与立讯精密不是同一家' }

const byName = new Map()
for (const c of Object.values(st.contacts)) {
  if (c.accountId !== 'A00019' || !c.name) continue
  byName.set(c.name, c)
}

const now = new Date().toISOString()
const log = []
for (const [name, v] of Object.entries(VERDICT)) {
  const c = byName.get(name)
  if (!c) { log.push({ name, result: '无此联系人' }); continue }
  const before = c.linkedin || ''
  c.linkedin = v.url
  const ev = c.evidence || (c.evidence = [])
  ev.push({
    source: 'https://www.linkedin.com/search/results/people/',
    url: v.url,
    at: now,
    method: 'linkedin_people_search',
    strength: 'strong',
    note: v.why,
  })
  log.push({ name, result: before === v.url ? '地址未变' : '已写入', url: v.url })
}
for (const [name, urls] of Object.entries(AMBIGUOUS)) {
  const c = byName.get(name)
  if (!c) continue
  c.linkedinCandidates = urls
  log.push({ name, result: '待确认，候选 2 个', urls })
}
for (const name of NOT_FOUND) {
  const c = byName.get(name)
  if (!c) continue
  const ev = c.evidence || (c.evidence = [])
  ev.push({
    source: 'https://www.linkedin.com/search/results/people/',
    at: now,
    method: 'linkedin_people_search',
    strength: 'none',
    note: '站内按姓名搜索，结果里没有一个就职于立讯精密',
  })
  log.push({ name, result: '站内搜索无立讯精密同名主页' })
}
for (const [name, why] of Object.entries(REJECTED)) {
  const c = byName.get(name)
  if (!c) continue
  const ev = c.evidence || (c.evidence = [])
  ev.push({
    source: 'https://www.linkedin.com/search/results/people/',
    at: now,
    method: 'linkedin_people_search',
    strength: 'none',
    note: why,
  })
  log.push({ name, result: '排除', why })
}

writeFileSync(ST, `${JSON.stringify(st, null, 2)}\n`)
for (const r of log) console.log(JSON.stringify(r))
console.log(`岗位：A00019 共 ${byName.size} 个具名联系人，主页已确认 ${Object.values(st.contacts).filter((c) => c.accountId === 'A00019' && c.linkedin).length} 人`)
