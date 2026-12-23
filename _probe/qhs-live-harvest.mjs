// 环球搜真实收割：对全部在库账户跑 harvestFromQhs。
// 默认只看不写；加 --write 才落盘。
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'
import { classifyFunctionTags } from '../plugin/lib/model.js'

const WRITE = process.argv.includes('--write')
const POOL_ONLY = process.argv.includes('--pool-only')
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'))

const home = process.env.DSH_HOME || join(process.env.USERPROFILE, '.dsh')
const st = JSON.parse(readFileSync(join(home, 'trade-lead', 'state.json'), 'utf8'))
const token = readFileSync('_probe/qhs-token.txt', 'utf8').trim()
const service = new TradeLeadService(resolveConfig({}))

const accounts = Object.values(st.accounts)
  .filter((a) => a.stage !== 'excluded')
  .filter((a) => (only.length ? only.includes(a.id) : true))
  .sort((a, b) => a.id.localeCompare(b.id))

console.log(`目标 ${accounts.length} 个账户，写盘=${WRITE}，只写采购/决策=${POOL_ONLY}`)

const rows = []
let totPeople = 0
let totPool = 0
let totPoolMail = 0
let totWritten = 0

for (const account of accounts) {
  const before = Object.values(st.contacts).filter((c) => c.accountId === account.id).length
  let out
  try {
    out = await service.harvestFromQhs(account.id, { token, minIntervalMs: 2500, onlyPool: POOL_ONLY, dryRun: !WRITE })
  } catch (err) {
    out = { error: String(err && err.message) }
  }
  if (out.error || out.skipped) {
    console.log(`${account.id} 失败 ${out.error || out.reason}`)
    rows.push({ id: account.id, name: account.name, error: out.error || out.reason })
    if (String(out.error || '').includes('登录')) break
    continue
  }
  const contacts = out.contacts || []
  const pool = contacts.filter((c) => {
    const t = classifyFunctionTags(String(c.title || ''), { department: String(c.department || '') })
    return t.functionTags.includes('purchasing') || t.functionTags.includes('decision')
  })
  const poolMail = pool.filter((c) => (c.emails || []).length > 0)
  totPeople += contacts.length
  totPool += pool.length
  totPoolMail += poolMail.length
  if (out.written) totWritten += out.written.created + out.written.updated

  rows.push({
    id: account.id,
    name: account.name,
    stats: out.stats,
    people: contacts.length,
    pool: pool.length,
    poolMail: poolMail.length,
    written: out.written || null,
    warnings: out.warnings || [],
  })
  console.log(
    `${account.id} ${String(account.name).slice(0, 26).padEnd(28)} 人 ${String(contacts.length).padStart(3)}`
    + ` 入池 ${String(pool.length).padStart(3)} 带邮箱 ${String(poolMail.length).padStart(3)}`
    + ` 写 ${out.written ? `${out.written.created}/${out.written.updated}` : '-'} 原 ${before}`,
  )
  await new Promise((r) => setTimeout(r, 400))
}

writeFileSync('_probe/qhs-live-harvest.json', `${JSON.stringify(rows, null, 2)}\n`)
console.log(`\n合计 人 ${totPeople}，入池 ${totPool}，入池带邮箱 ${totPoolMail}，写入 ${totWritten}`)
