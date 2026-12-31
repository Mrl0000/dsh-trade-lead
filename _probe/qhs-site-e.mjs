// 32 号文 E 组的执行脚本：验证 harvestFromQhs 写入 account.website 的真实效果。
//
// 用法（先放 token 到 _probe/qhs-token.txt）：
//   node _probe/qhs-site-e.mjs          只读：E1、E2、E7，不写库
//   node _probe/qhs-site-e.mjs --write  E3 至 E6：对五个账户真实写入并复核不变量
//
// E1 与 E2 的映射层结论已有离线回放用例（research-qhs.mjs 第六节），
// 这里跑的是「真接口 + 真库」那一层。
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const WRITE = process.argv.includes('--write')
const TOKEN_FILE = '_probe/qhs-token.txt'
const REPORT = '_probe/qhs-site-e.json'

const E1_TARGET = 'A00012' // 正向对照：回包里有 www
const E2_TARGET = 'A00021' // 反向对照：回包里 site 是 null
// E3：当前 41 个非排除账户里 website 为空的全部五个。
const E3_TARGETS = ['A00021', 'A00028', 'A00031', 'A00038', 'A00057']

if (!existsSync(TOKEN_FILE)) {
  console.error(`缺 ${TOKEN_FILE}。从浏览器 sessionStorage 的 Admin-Token 取出后写进这个文件，用完删掉。`)
  process.exit(1)
}
const token = readFileSync(TOKEN_FILE, 'utf8').trim()
if (!token) {
  console.error(`${TOKEN_FILE} 是空的`)
  process.exit(1)
}

const home = process.env.DSH_HOME || join(homedir(), '.dsh')
const statePath = join(home, 'trade-lead', 'state.json')
const service = new TradeLeadService(resolveConfig({}))

/** 库快照：只读文件，不走 service，避免把只读检查也排进写队列。 */
const snapshot = () => JSON.parse(readFileSync(statePath, 'utf8'))
const active = (st) => Object.values(st.accounts).filter((a) => a.stage !== 'excluded')
const tierCount = (st) => {
  const out = {}
  for (const a of Object.values(st.accounts)) out[a.tier || '-'] = (out[a.tier || '-'] || 0) + 1
  return out
}
const domainCount = (st) => active(st).filter((a) => a.domain).length
const websiteCount = (st) => active(st).filter((a) => a.website).length
const confidenceOf = (st, id) => st.accounts[id]?.confidence ?? null

const lines = []
const log = (text) => {
  console.log(text)
  lines.push(text)
}

const before = snapshot()
log(`库：${statePath}`)
log(`改动前：非排除 ${active(before).length} 个，website ${websiteCount(before)} 个，domain ${domainCount(before)} 个`)
log(`改动前 tier：${JSON.stringify(tierCount(before))}`)
log('')

const result = { write: WRITE, before: {}, after: {}, cases: [] }

// ---- E1、E2、E7：只读，dryRun ----
for (const [label, id, expect] of [
  ['E1 正向对照', E1_TARGET, 'maytinhlanhdung.com'],
  ['E2 反向对照', E2_TARGET, ''],
]) {
  const out = await service.harvestFromQhs(id, { token, dryRun: true, onlyPool: true, minIntervalMs: 2500 })
  const row = {
    case: label,
    accountId: id,
    name: out.name || '',
    expect,
    got: out.site?.www ?? null,
    warnings: out.warnings || [],
    contacts: Array.isArray(out.contacts) ? out.contacts.length : null,
    error: out.error || '',
    skipped: out.skipped === true,
  }
  result.cases.push(row)
  const pass = !row.error && !row.skipped && row.got === expect
  log(`${pass ? 'PASS' : 'FAIL'}  ${label}  ${id}：site.www=${JSON.stringify(row.got)}，期望 ${JSON.stringify(expect)}`)
  if (row.error) log(`        错误：${row.error}`)
  if (row.skipped) log(`        跳过：缺 token`)
  if (row.warnings.length) log(`        warnings：${row.warnings.join('；')}`)
  if (label.startsWith('E2')) {
    const warned = row.warnings.some((w) => w.includes('官网域名'))
    log(`${warned ? 'PASS' : 'FAIL'}  E2 补充：warnings 里有一条「官网域名」`)
  }
  if (label.startsWith('E2') || label.startsWith('E1')) {
    log(`        E7 参考：contacts 实际写入 ${row.contacts} 条（A00021 预期 0，因为池过滤只留采购与决策）`)
  }
}

if (!WRITE) {
  log('')
  log('只读模式结束。要跑 E3 至 E6 加 --write。')
  result.before = {
    active: active(before).length,
    website: websiteCount(before),
    domain: domainCount(before),
    tier: tierCount(before),
  }
  writeFileSync(REPORT, JSON.stringify(result, null, 2))
  console.log(`报告写到 ${REPORT}`)
  process.exit(0)
}

// ---- E3 至 E6：真实写入 ----
result.before = {
  active: active(before).length,
  website: websiteCount(before),
  domain: domainCount(before),
  tier: tierCount(before),
  confidence: Object.fromEntries(E3_TARGETS.map((id) => [id, confidenceOf(before, id)])),
}

log('')
log(`E3：对 ${E3_TARGETS.join('、')} 五个账户真实写入（onlyPool: true，只补 website 与证据）`)
for (const id of E3_TARGETS) {
  const row = before.accounts[id]
  if (!row) {
    log(`FAIL  ${id} 不在库里`)
    continue
  }
  if (row.website) {
    log(`SKIP  ${id} 已经有 website=${row.website}，这一轮不会写`)
    continue
  }
  const out = await service.harvestFromQhs(id, { token, onlyPool: true, minIntervalMs: 2500 })
  if (out.error || out.skipped) {
    log(`FAIL  ${id}：${out.error || out.reason}`)
    continue
  }
  const wrote = out.website || ''
  log(`${wrote ? 'WRITE' : '空值'}  ${id} ${row.name.slice(0, 40)}：site.www=${JSON.stringify(out.site?.www || '')}，写入 ${JSON.stringify(wrote)}`)
  result.cases.push({ case: 'E3', accountId: id, www: out.site?.www || '', website: wrote })
}

const after = snapshot()
result.after = {
  active: active(after).length,
  website: websiteCount(after),
  domain: domainCount(after),
  tier: tierCount(after),
  confidence: Object.fromEntries(E3_TARGETS.map((id) => [id, confidenceOf(after, id)])),
}

log('')
log(`E3 结果：website ${result.before.website} → ${result.after.website} 个`)
log(`${result.after.website >= result.before.website ? 'PASS' : 'FAIL'}  E3：覆盖率不应下降`)
log(`${result.before.website === result.after.website ? 'PASS' : '注意'}  E3 预期：五个账户按现名查询 www 全为空串，覆盖数不变`)

// E4：domain 覆盖数不变
const e4 = result.before.domain === result.after.domain
log(`${e4 ? 'PASS' : 'FAIL'}  E4：domain 覆盖 ${result.before.domain} → ${result.after.domain}（必须不变）`)

// E5：tier 分布不变
const e5 = JSON.stringify(result.before.tier) === JSON.stringify(result.after.tier)
log(`${e5 ? 'PASS' : 'FAIL'}  E5：tier ${JSON.stringify(result.before.tier)} → ${JSON.stringify(result.after.tier)}`)

// E6：置信度不变
const confBefore = JSON.stringify(result.before.confidence)
const confAfter = JSON.stringify(result.after.confidence)
const e6 = confBefore === confAfter
log(`${e6 ? 'PASS' : 'FAIL'}  E6：置信度 ${confBefore} → ${confAfter}`)

// E3 补充：五个账户的 domainStatus 不该出现新值
const e3b = E3_TARGETS.every((id) => {
  const a = before.accounts[id]
  const b = after.accounts[id]
  if (!a || !b) return true
  return JSON.stringify(a.domainStatus || null) === JSON.stringify(b.domainStatus || null)
})
log(`${e3b ? 'PASS' : 'FAIL'}  E3 补充：五个账户的 domainStatus 未被创建或改写`)

writeFileSync(REPORT, JSON.stringify(result, null, 2))
console.log('')
console.log(`报告写到 ${REPORT}`)
console.log('回滚：删掉本次写入的 website 与 qhs_api 证据。按 evidence.at 时间戳区分本次与 s4-domain-live.mjs 那批（2026-12-22）。')
