// 验证 A00019 的邮箱。luxshare-ict.com 是 catch-all 域，任何地址都会被接收，
// 所以验证结论只能到 catchall 一级，不会出现 smtp_valid。
import { resolveMx } from 'node:dns/promises'
import { createConnection } from 'node:net'
import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'
import { verifyAddress } from '../plugin/lib/research/mailverify.js'

const service = new TradeLeadService(resolveConfig({}))
const accountId = process.argv[2] || 'A00019'
const state = await service.store.read()
const contacts = Object.values(state.contacts)
  .filter((c) => c.accountId === accountId)
  .sort((a, b) => (a.id < b.id ? -1 : 1))

// mailverify 按 (host, port) 调 connect，node:net 是 (port, host)，顺序必须换过来。
const deps = {
  resolveMx: (domain) => resolveMx(domain),
  connect: (host, port) => createConnection(port, host),
}
// 同一域名只探一次全收，省掉重复连接。
const catchAllCache = new Map()

const rows = []
for (const contact of contacts) {
  for (const email of contact.emails || []) {
    const out = await verifyAddress({
      address: email.address,
      fromAddress: 'check@trade-lead.local',
      catchAllCache,
      timeoutMs: 8000,
    }, deps)
    await service.updateEmailVerification(contact.id, email.address, out.status)
    rows.push({ id: contact.id, name: contact.name || '(无名)', address: email.address, status: out.status, note: out.note })
    console.log(`${contact.id} ${contact.name || '(无名)'} ${email.address} -> ${out.status} ${out.note || ''}`)
    await new Promise((r) => setTimeout(r, 1000))
  }
}

const counts = rows.reduce((m, r) => { m[r.status] = (m[r.status] || 0) + 1; return m }, {})
console.log(JSON.stringify({ probed: rows.length, byStatus: counts }))

const summary = await service.scoreBatch()
console.log('评分', JSON.stringify({ A: summary.A, B: summary.B, C: summary.C, D: summary.D }))
const after = await service.store.read()
const a = after.accounts[accountId]
console.log(accountId, 'contactSummary', JSON.stringify(a.contactSummary))
const pool = Object.values(after.contacts).filter((c) => c.accountId === accountId && (c.functionTags || []).some((t) => t === 'purchasing' || t === 'decision'))
console.log(`入池 ${pool.length} 人，其中带可发邮箱 ${pool.filter((c) => (c.emails || []).some((e) => ['smtp_valid', 'mx_ok', 'catchall'].includes(e.verifyStatus))).length}，带领英 ${pool.filter((c) => c.linkedin).length}`)
