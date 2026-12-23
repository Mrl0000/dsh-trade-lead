// 把阶段对齐到实际进度：清洗、打分、深挖都已跑过，账户却还停在 S1。
// 规则：所有在库账户推进到 S4（深挖完成）；有入池邮箱且全部有验证结论的推进到 S5。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const POOL = ['purchasing', 'decision']
const WRITE = process.argv.includes('--write')

const home = process.env.DSH_HOME || join(process.env.USERPROFILE, '.dsh')
const snapshot = JSON.parse(readFileSync(join(home, 'trade-lead', 'state.json'), 'utf8'))
const service = new TradeLeadService(resolveConfig({}))
await new Promise((r) => setTimeout(r, 400))

// 每个账户的入池联系人与邮箱验证完成度
const perAccount = new Map()
for (const c of Object.values(snapshot.contacts)) {
  if (!(c.functionTags || []).some((t) => POOL.includes(t))) continue
  const s = perAccount.get(c.accountId) || { mails: 0, unverified: 0 }
  for (const e of c.emails || []) {
    if (!e.address) continue
    s.mails += 1
    if (e.verifyStatus === 'unverified') s.unverified += 1
  }
  perAccount.set(c.accountId, s)
}

const accounts = Object.values(snapshot.accounts)
  .filter((a) => a.stage !== 'excluded' && a.batchId === 'B00003')
  .sort((x, y) => x.id.localeCompare(y.id))

const plan = []
for (const a of accounts) {
  const s = perAccount.get(a.id)
  const target = s && s.mails > 0 && s.unverified === 0 ? 'S5' : 'S4'
  if (a.stage === target) continue
  plan.push({ id: a.id, name: a.name, from: a.stage, to: target })
}

console.log(`待推进 ${plan.length} 个，写入 ${WRITE ? '是' : '否（演练）'}`)
for (const p of plan) console.log(`${p.id} ${p.from} -> ${p.to}  ${p.name.slice(0, 38)}`)
if (!WRITE) process.exit(0)

// 一阶一阶走，阶段机只允许前进一阶
const STAGES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']
let hops = 0
for (const p of plan) {
  let from = p.from
  while (STAGES.indexOf(from) < STAGES.indexOf(p.to)) {
    const out = await service.advanceStage(p.id, null, { actor: 'stage-sync' })
    hops += 1
    from = out.to
  }
}
console.log(`\n共推进 ${hops} 步，覆盖 ${plan.length} 个账户`)
