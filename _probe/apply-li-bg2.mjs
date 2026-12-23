// 把第二批读到的领英主页事实写进联系人，并按用户定的入池规则出判定。
// 事实来源：_probe/li-cards2.json（领英主页正文）。
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'

const home = process.env.DSH_HOME || join(process.env.USERPROFILE, '.dsh')
const ST = join(home, 'trade-lead', 'state.json')
copyFileSync(ST, join(home, 'trade-lead', 'state.before-li-bg2.json'))

const cards = JSON.parse(readFileSync('_probe/li-cards2.json', 'utf8'))
const st = JSON.parse(readFileSync(ST, 'utf8'))
const now = new Date().toISOString()

// 主页首行是「公司 - 职位」或「职位 - 公司」，顺序不固定。
// 公司名只能靠词形判断：取第一个含 有限公司/股份/集团 的片段，不能按破折号取边。
function parseCard(card) {
  const ps = card.ps || []
  const headline = (ps[0] || '').trim()
  const segs = headline.split(/\s*[-—]\s*/).map((s) => s.trim()).filter(Boolean)
  let company = segs.find((s) => /有限公司|股份|集团|Inc|Ltd|Corp/.test(s)) || ''
  if (!company) {
    const line = ps.find((t) => /有限公司|股份|集团/.test(t)) || ''
    company = line.split(' · ')[0].trim()
  }
  const region = (ps.find((t) => /^(中国|China|澳大利亚|Australia|日本|Japan)/.test(t)) || '').replace(/^·\s*/, '')
  return { headline, company, region }
}

const log = []
for (const row of cards) {
  const { headline, company, region } = parseCard(row.card || {})
  const contact = st.contacts[row.id]
  if (!contact) { log.push({ id: row.id, name: row.name, result: '联系人不存在' }); continue }

  // 同名多人时只认主页上公司名与本账户主体一致的那一个。邹思琳第二条是广州市圣礼博贸易有限公司，排除。
  if (!company.includes('立讯精密')) {
    log.push({ id: row.id, name: row.name, result: '排除该主页', why: `${company || '无公司'} 与立讯精密不是同一家` })
    const ev = contact.evidence || (contact.evidence = [])
    ev.push({ source: row.url, at: now, method: 'linkedin_people_search', strength: 'none', note: `同名主页公司为${company || '空'}，不是立讯精密` })
    continue
  }

  contact.linkedin = row.url
  contact.background = {
    source: 'linkedin_profile',
    url: row.url,
    company,
    headline,
    region,
    friends: (row.card.ps || []).find((t) => /^\d+$/.test(t)) || '',
    followers: (row.card.ps || []).find((t) => /位关注者/.test(t)) || '',
    checkedAt: now,
    note: '',
  }
  const ev = contact.evidence || (contact.evidence = [])
  ev.push({ source: row.url, at: now, method: 'linkedin_profile_card', strength: 'strong', note: [company, headline, region].filter(Boolean).join(' | ') })
  log.push({ id: row.id, name: row.name, result: '已写入', company, headline, region })
}

// 入池判定。有两种事实都要写：判据是什么、结论是什么。
const POOL_TAGS = ['purchasing', 'decision']
const verdicts = []
for (const c of Object.values(st.contacts)) {
  if (c.accountId !== 'A00019' && c.accountId !== 'A00063') continue
  const tags = c.functionTags || []
  const byTag = tags.some((t) => POOL_TAGS.includes(t))
  const bg = c.background || {}
  let poolCase = ''
  let basis = ''
  if (bg.company && bg.company.includes('立讯精密')) {
    if (byTag) {
      poolCase = 'a'
      basis = `领英主页确认就职于${bg.company}，职位「${bg.headline}」，常驻${bg.region || '中国'}；中国人，在客户体系内负责采购，属情况一`
    } else {
      basis = `领英主页确认就职于${bg.company}，但职能不是采购或拍板`
    }
  } else if (c.accountId === 'A00063') {
    basis = c.name
      ? '日本籍高管，领英站内搜索无同名主页，不属情况一或情况二；按默认规则凭 decision 标签入池'
      : '无名角色邮箱，不属情况一或情况二；按默认规则凭职能标签入池'
  } else if (c.name) {
    basis = '领英站内搜索未找到其就职于立讯精密的主页，背景未确认；按默认规则凭职能标签入池'
  } else {
    basis = '无名角色邮箱，无背景可查；按默认规则凭职能标签入池'
  }
  if (!c.background) c.background = { source: 'none', url: c.linkedin || '', company: '', headline: '', region: '', friends: '', followers: '', checkedAt: '', note: '' }
  c.background.poolCase = poolCase
  c.background.poolBasis = basis
  c.background.inPool = poolCase === 'a' || (poolCase === '' && byTag)
  verdicts.push({ id: c.id, name: c.name || '(无名)', title: c.title || '-', tags: tags.join('+') || '-', li: Boolean(c.linkedin), poolCase: poolCase || '-', inPool: c.background.inPool })
}

writeFileSync(ST, `${JSON.stringify(st, null, 2)}\n`)

for (const r of log) console.log(JSON.stringify(r))
console.log('---')
verdicts.sort((a, b) => (a.id < b.id ? -1 : 1))
for (const v of verdicts) console.log([v.id, v.name, v.title, v.tags, v.li ? 'LI' : '--', v.poolCase, v.inPool ? 'IN' : 'out'].join(' | '))
console.log(JSON.stringify({ total: verdicts.length, caseA: verdicts.filter((v) => v.poolCase === 'a').length, inPool: verdicts.filter((v) => v.inPool).length }, null, 1))
