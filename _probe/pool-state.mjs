import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { classifyFunctionTags } from '../plugin/lib/model.js'

const home = process.env.DSH_HOME || join(process.env.USERPROFILE, '.dsh')
const st = JSON.parse(readFileSync(join(home, 'trade-lead', 'state.json'), 'utf8'))
const accounts = Object.values(st.accounts).filter((a) => a.stage !== 'excluded')
const contacts = Object.values(st.contacts)
console.log('账户', accounts.length, '联系人', contacts.length)

const poolTag = (c) => (c.functionTags || []).some((t) => t === 'purchasing' || t === 'decision')
const pool = contacts.filter(poolTag)
const poolMail = pool.filter((c) => (c.emails || []).some((e) => e.address))
const emailReady = pool.filter((c) => (c.emails || []).some((e) => ['smtp_valid', 'mx_ok', 'catchall'].includes(e.verifyStatus)))

console.log('入池合格', pool.length, '有邮箱', poolMail.length)
console.log('邮箱可直接发（smtp_valid/mx_ok/catchall）', emailReady.length)

const byChan = {}
for (const c of contacts) {
  const k = c.sourceChannel || c.channel || '(无)'
  byChan[k] = (byChan[k] || 0) + 1
}
console.log('来源渠道', JSON.stringify(byChan))

const byTag = {}
for (const c of contacts) for (const t of c.functionTags || []) byTag[t] = (byTag[t] || 0) + 1
console.log('标签分布', JSON.stringify(byTag))

const dm = { true: 0, false: 0, null: 0, undef: 0 }
for (const c of contacts) {
  if (c.isDecisionMaker === true) dm.true += 1
  else if (c.isDecisionMaker === false) dm.false += 1
  else if (c.isDecisionMaker === null) dm.null += 1
  else dm.undef += 1
}
console.log('拍板三态', JSON.stringify(dm))

console.log('\n每账户 联系人/入池/入池有邮箱')
for (const a of accounts.sort((x, y) => x.id.localeCompare(y.id))) {
  const cs = contacts.filter((c) => c.accountId === a.id)
  const p = cs.filter(poolTag)
  const pm = p.filter((c) => (c.emails || []).some((e) => e.address))
  if (!cs.length) continue
  console.log(`${a.id} ${String(a.name).slice(0, 24).padEnd(26)} ${String(cs.length).padStart(4)} ${String(p.length).padStart(4)} ${String(pm.length).padStart(3)}`)
}

const emailCount = contacts.reduce((s, c) => s + (c.emails || []).length, 0)
const types = {}
for (const c of contacts) for (const e of c.emails || []) types[e.type] = (types[e.type] || 0) + 1
console.log('\n邮箱记录', emailCount, JSON.stringify(types))
const st2 = {}
for (const c of contacts) for (const e of c.emails || []) st2[e.verifyStatus] = (st2[e.verifyStatus] || 0) + 1
console.log('验证状态', JSON.stringify(st2))
