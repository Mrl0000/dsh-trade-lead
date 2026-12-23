// 导出入池清单到 26-实测数据：CSV 便于人工核对与发信排期。
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const home = process.env.DSH_HOME || join(process.env.USERPROFILE, '.dsh')
const st = JSON.parse(readFileSync(join(home, 'trade-lead', 'state.json'), 'utf8'))
const POOL = ['purchasing', 'decision']
const READY = ['smtp_valid', 'mx_ok', 'catchall']

const rows = []
for (const c of Object.values(st.contacts)) {
  if (!(c.functionTags || []).some((t) => POOL.includes(t))) continue
  const a = st.accounts[c.accountId]
  if (!a || a.stage === 'excluded') continue
  const emails = (c.emails || []).filter((e) => e.address)
  const sendable = emails.filter((e) => READY.includes(e.verifyStatus))
  rows.push({
    acc: c.accountId,
    company: a.name,
    tier: a.tier || '',
    score: a.fitScore ?? '',
    person: c.name || '',
    title: c.title || '',
    dept: c.department || '',
    tags: (c.functionTags || []).join('+'),
    dm: c.isDecisionMaker === true ? '是' : c.isDecisionMaker === false ? '否' : '待定',
    emails: emails.map((e) => `${e.address}[${e.verifyStatus}/${e.type}]`).join(' | '),
    sendable: sendable.length,
    // 入池依据：背景确认了用户的两种情况之一，还是退回默认的职能标签规则。
    basis: (c.background && c.background.poolCase) ? '背景确认' : '职能标签',
    linkedin: c.linkedin || '',
    phones: (c.phones || []).map((p) => p.value || p).join(' | '),
  })
}
rows.sort((x, y) => x.acc.localeCompare(y.acc) || y.sendable - x.sendable || x.person.localeCompare(y.person))

const esc = (v) => {
  const s = String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}
const head = ['账户', '公司', '分层', '分数', '姓名', '职称', '部门', '职能标签', '拍板人', '邮箱[验证状态/类型]', '可发数', '入池依据', '领英', '电话']
const lines = [head.join(',')]
for (const r of rows) {
  lines.push([r.acc, r.company, r.tier, r.score, r.person, r.title, r.dept, r.tags, r.dm, r.emails, r.sendable, r.basis, r.linkedin, r.phones].map(esc).join(','))
}
const bom = '\ufeff'
writeFileSync('26-实测数据/环球搜-41账号入池清单.csv', bom + lines.join('\r\n') + '\r\n')

const summary = {
  generatedAt: new Date().toISOString(),
  accountsWithPool: new Set(rows.map((r) => r.acc)).size,
  poolPeople: rows.length,
  withEmail: rows.filter((r) => r.emails).length,
  sendablePeople: rows.filter((r) => r.sendable > 0).length,
  perAccount: {},
}
for (const r of rows) {
  const s = summary.perAccount[r.acc] || { pool: 0, withEmail: 0, sendable: 0 }
  s.pool += 1
  if (r.emails) s.withEmail += 1
  if (r.sendable) s.sendable += 1
  summary.perAccount[r.acc] = s
}
writeFileSync('26-实测数据/环球搜-41账号入池汇总.json', `${JSON.stringify(summary, null, 2)}\n`)
console.log(`CSV ${rows.length} 行，账户 ${summary.accountsWithPool} 个，可发 ${summary.sendablePeople} 人`)
