// 把环球搜官方联系方式里 9 个具名人员写进 A00019。
// 这些人的职位是中国华北业务部一类，属业务口，不是采购，职能标签会落 user_dept，
// 因此不会进池；写进来只为拿到可触达的邮箱，作为转介绍路径。
import { readFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const home = process.env.DSH_HOME || join(process.env.USERPROFILE, '.dsh')
copyFileSync(join(home, 'trade-lead', 'state.json'), join(home, 'trade-lead', 'state.before-official19.json'))
const dump = JSON.parse(readFileSync('_probe/qhs-tables.json', 'utf8'))
const service = new TradeLeadService(resolveConfig({}))
const accountId = 'A00019'
const url = 'https://g6.globalwits.cn/globalsearch?gsearch=%2Fg6sub%2Fgsearch%2FlinkPeople%2FLUXSHARE%20-%20ICT%20%28NGHE%20AN%29%20LIMITED'

const rows = dump.official.rows
const named = rows
  .map(([no, seq, dept, person, mail, phone]) => ({ seq, dept: (dept || '').trim(), person: (person || '').trim(), mail: (mail || '').trim(), phone: (phone || '').trim() }))
  .filter((r) => r.person && r.mail.includes('@'))

console.log(`官方联系方式 ${rows.length} 行，具名且有邮箱 ${named.length} 人`)

const written = []
for (const r of named) {
  const input = {
    accountId,
    name: r.person,
    title: r.dept,
    department: r.dept,
    emails: r.mail.split('|').map((s) => s.trim()).filter(Boolean),
    channel: 'official_site',
    sourceUrl: url,
    relationship: 'untouched',
  }
  if (r.phone) input.phones = [{ value: r.phone, channel: 'official_site' }]
  const out = await service.upsertContact(input)
  written.push({ person: r.person, dept: r.dept, mail: input.emails, id: out.id, tags: out.functionTags })
  console.log(JSON.stringify(written[written.length - 1]))
}

await service.store.mutate((state) => service.refreshAccountContacts(state, accountId))
const summary = await service.scoreBatch()
console.log('评分', JSON.stringify({ A: summary.A, B: summary.B, C: summary.C, D: summary.D, scored: summary.scored }))

const state = await service.store.read()
const a = state.accounts[accountId]
console.log(accountId, a.name, 'tier', a.tier, 'score', a.fitScore)
console.log('  contactSummary', JSON.stringify(a.contactSummary))
console.log('  tagCoverage', JSON.stringify(a.tagCoverage))
const pool = Object.values(state.contacts).filter((c) => c.accountId === accountId && (c.functionTags || []).some((t) => t === 'purchasing' || t === 'decision'))
console.log(`  入池 ${pool.length} 人，带邮箱 ${pool.filter((c) => (c.emails || []).length).length}，带领英 ${pool.filter((c) => c.linkedin).length}`)
