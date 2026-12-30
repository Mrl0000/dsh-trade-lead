// 从插件真实 state.json 生成「批次会话改版」原型。
// 改模板后重跑一次即可：node build-batch-session.mjs
//
// 与 build-prototype.mjs 的区别只有两处：
// 1. 批次记录多带 sessionId，用来演示「已绑定 / 未绑定」两种状态。
// 2. 只取关键人档案需要的那部分账户字段，页面新增的弹窗不依赖其它数据。
import { readFileSync, writeFileSync } from 'node:fs'

const STATE = 'C:/Users/Administrator/.dsh/trade-lead/state.json'
const dir = import.meta.dirname
const TPL = dir + '/批次会话改版-prototype.template.html'
const OUT = dir + '/批次会话改版-prototype.html'

const LINE_LABEL = { 'SATA-SSD': 'SATA 固态硬盘' }
const METHOD_LABEL = {
  import: '慧思海关导入', official_site: '官网核验', qhs_api: '环球搜',
  registry: '工商登记库', linkedin_person: 'LinkedIn 个人页',
  linkedin_company: 'LinkedIn 公司页', google_search: 'Google 搜索',
  pattern_guess: '邮箱规律推测', enrichment_api: '富化接口', trade_show: '展会'
}
const SOURCE_LABEL = {
  import: '慧思海关', official_site: '官网', qhs_api: '环球搜',
  registry: '登记库', linkedin_person: 'LinkedIn', linkedin_company: 'LinkedIn',
  google_search: 'Google', pattern_guess: '推测', enrichment_api: '富化', trade_show: '展会'
}
const ENTITY_LABEL = {
  terminal: '终端用户', channel_a: '渠道（甲）', channel_b: '分销渠道',
  trader: '贸易商', unknown: '未判定'
}
const PROD_LABEL = { verified: '已核', pending: '待核', rejected: '有贸易信号', 'never-checked': '未查' }

// 原型里给最早那条未归档批次补一个假会话 id，好让「已绑定」这种状态一眼能看到。
// 真实实现里 sessionId 由新建批次时写入，存量批次一律为 undefined。
const DEMO_SESSION = 's-3ab8c14f92e7'

function dur(ms) {
  if (ms == null) return '—'
  const d = Math.floor(ms / 86400000)
  const h = Math.floor((ms % 86400000) / 3600000)
  if (d > 0) return d + ' 天' + (h ? ' ' + h + ' 小时' : '')
  if (h > 0) return h + ' 小时'
  return Math.max(1, Math.round(ms / 60000)) + ' 分钟'
}

const s = JSON.parse(readFileSync(STATE, 'utf8'))
const tpl = readFileSync(TPL, 'utf8')

const liveBatches = Object.values(s.batches).filter(b => !b.archivedAt)
const batches = liveBatches.map((b, i) => ({
  id: b.id,
  name: b.name,
  lineKey: b.productLine,
  lineLabel: LINE_LABEL[b.productLine] || b.productLine,
  country: b.country || '',
  hsCodes: b.hsCodes || [],
  windowFrom: b.windowFrom || '',
  windowTo: b.windowTo || '',
  sessionId: i === 0 ? DEMO_SESSION : null
}))

const contactsByAcc = {}
for (const c of Object.values(s.contacts)) (contactsByAcc[c.accountId] ||= []).push(c)
const logsByAcc = {}
for (const l of s.stageLogs || []) (logsByAcc[l.accountId] ||= []).push(l)
const touchesByAcc = {}
for (const t of Object.values(s.touches || {})) (touchesByAcc[t.accountId] ||= []).push(t)

const accounts = Object.values(s.accounts)
  .filter(a => a.stage !== 'excluded')
  .map(a => {
    const ev = a.evidence || []
    const firstSeen = ev.map(e => e.at).filter(Boolean).sort()[0] || a.stageEnteredAt || null
    const methods = [...new Set(ev.map(e => e.method))]
    const evidence = ev.slice()
      .sort((x, y) => String(x.at).localeCompare(String(y.at)))
      .map(e => ({
        method: e.method,
        methodLabel: METHOD_LABEL[e.method] || e.method,
        source: e.source || '',
        at: e.at || null,
        strength: e.strength || 'weak',
        note: e.note || ''
      }))
    const cs = (contactsByAcc[a.id] || []).map(c => ({
      name: c.name || '',
      title: c.title || '',
      dept: c.department || '',
      tags: c.functionTags || [],
      dm: c.isDecisionMaker === undefined ? null : c.isDecisionMaker,
      rel: c.relationship || 'untouched',
      score: (c.quality && c.quality.score) || 0,
      emailReady: !!(c.quality && c.quality.emailReady),
      emails: (c.emails || [])
        .filter(e => e.verifyStatus !== 'smtp_invalid')
        .map(e => [e.address, e.verifyStatus || 'unverified']),
      linkedin: c.linkedin || '', whatsapp: c.whatsapp || '', zalo: c.zalo || '',
      telegram: c.telegram || '', line: c.line || '', kakao: c.kakao || '',
      wechat: c.wechat || ''
    }))
    return {
      id: a.id,
      batchId: a.batchId,
      name: a.name,
      country: a.country || '',
      city: a.city || '',
      domain: a.domain || '',
      website: a.website || '',
      tier: a.tier || 'D',
      stage: a.stage,
      fitScore: a.fitScore == null ? 0 : a.fitScore,
      scoreMax: a.scoreMax || 100,
      tierReason: a.tierReason || '',
      entityNature: ENTITY_LABEL[a.entityNature] || a.entityNature || '未判定',
      productionState: PROD_LABEL[a.productionVerified === true
        ? 'verified'
        : (a.productionCheck && a.productionCheck.verdict) || 'never-checked'],
      shipmentCount: (a.shipment && a.shipment.shipmentCount) || 0,
      supplierCount: (a.shipment && a.shipment.supplierCount) || 0,
      sources: methods.map(m => SOURCE_LABEL[m] || m),
      firstSeen,
      contacts: cs,
      stageLogs: (logsByAcc[a.id] || []).map(l => ({
        from: l.from, to: l.to, at: l.at, duration: dur(l.durationMs)
      })),
      touches: (touchesByAcc[a.id] || []).map(t => ({
        kind: t.kind || '发信', at: t.at, contactName: t.contactName || '', result: t.result || ''
      })),
      evidence
    }
  })

const now = new Date()
const p = n => (n < 10 ? '0' + n : String(n))
const updatedAt = p(now.getHours()) + ':' + p(now.getMinutes()) + ':' + p(now.getSeconds())

const json = JSON.stringify({ batches, accounts, updatedAt, seq: 10 }).replace(/</g, '\\u003c')
writeFileSync(OUT, tpl.replace('/*__DATA__*/', json), 'utf8')

const per = {}
for (const a of accounts) per[a.batchId] = (per[a.batchId] || 0) + 1
console.log('wrote', OUT)
console.log('accounts per batch:', JSON.stringify(per))
console.log('sample prompt target:', accounts[0] ? accounts[0].id + ' ' + accounts[0].name : 'none')
