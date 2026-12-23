// S5：对入池联系人的未验证邮箱跑 MX + SMTP 探测。
// 逐账户调用 verifyAccountEmails，每批 60 个地址，跑完写回。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const home = process.env.DSH_HOME || join(process.env.USERPROFILE, '.dsh')
const st = JSON.parse(readFileSync(join(home, 'trade-lead', 'state.json'), 'utf8'))
const service = new TradeLeadService(resolveConfig({}))

const POOL = ['purchasing', 'decision']
const byAccount = new Map()
for (const c of Object.values(st.contacts)) {
  const inPool = (c.functionTags || []).some((t) => POOL.includes(t))
  if (!inPool) continue
  for (const e of c.emails || []) {
    const s = String(e.verifyStatus || 'unverified')
    if (s !== 'unverified') continue
    if (!String(e.address || '').includes('@')) continue
    byAccount.set(c.accountId, (byAccount.get(c.accountId) || 0) + 1)
  }
}
const total = [...byAccount.values()].reduce((a, b) => a + b, 0)
console.log(`待验证 ${total} 个地址，分布在 ${byAccount.size} 个账户`)

const counts = {}
let checked = 0
for (const [accountId, n] of [...byAccount.entries()].sort()) {
  const out = await service.verifyAccountEmails(accountId, {
    maxEmails: 400,
    gapMs: 300,
    timeoutMs: 6000,
  })
  checked += out.checked
  for (const [k, v] of Object.entries(out.counts || {})) counts[k] = (counts[k] || 0) + v
  console.log(`${accountId} 待 ${String(n).padStart(3)} 查 ${String(out.checked).padStart(3)} ${JSON.stringify(out.counts)}`)
}
console.log(`\n合计探测 ${checked}，结果 ${JSON.stringify(counts)}`)
