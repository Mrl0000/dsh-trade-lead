// 一次性数据整理：清演示批次、合并重复批次、迁移进度
//
// 为什么需要：
//   B00001 是 9 条虚构的演示数据（域名是 .example）
//   B00003 是真实采集（300 行全量 → 54 个账户）
//   B00004 是 B00003 的子集（只留描述含 SSD 的 28 行 → 13 个账户）
//   B00003 与 B00004 有 13 家同名公司，各自建了账户，导致同一家在表里出现两次
//
// 处理策略：
//   · 删 B00001（演示数据，无保留价值）
//   · 保留 B00003（真实全量数据，shipmentCount 是完整聚合值）
//   · 把 B00004 里已产生的进度（阶段、联系人、阶段日志）迁到 B00003 的对应账户
//   · 删 B00004
//
// 为什么保留 B00003 而不是 B00004：
//   B00003 的 shipmentCount 是 300 行全量聚合（如 SPRING PERMANENT = 74 条记录），
//   B00004 只有 SSD 那 3 条。规模维度用的是 shipmentCount，B00003 更准。

import fs from 'node:fs'

const STATE = 'C:/Users/Administrator/.dsh/trade-lead/state.json'
const state = JSON.parse(fs.readFileSync(STATE, 'utf8'))

const summary = {
  removedBatch: [],
  removedAccounts: 0,
  mergedDuplicates: [],
  migratedContacts: 0,
  migratedStageLogs: 0,
}

// ---------- 1. 删演示批次 B00001 ----------
const demoAccountIds = new Set(
  Object.values(state.accounts).filter((a) => a.batchId === 'B00001').map((a) => a.id),
)
for (const id of demoAccountIds) {
  delete state.accounts[id]
  summary.removedAccounts += 1
}
// 连带删掉它的联系人、触达、阶段日志
for (const [id, c] of Object.entries(state.contacts)) {
  if (demoAccountIds.has(c.accountId)) delete state.contacts[id]
}
for (const [id, t] of Object.entries(state.touches)) {
  if (demoAccountIds.has(t.accountId)) delete state.touches[id]
}
state.stageLogs = state.stageLogs.filter((l) => !demoAccountIds.has(l.accountId))
delete state.batches.B00001
summary.removedBatch.push('B00001（示例数据 9 条）')

// ---------- 2. 合并 B00004 → B00003 ----------
const b3 = Object.values(state.accounts).filter((a) => a.batchId === 'B00003')
const b4 = Object.values(state.accounts).filter((a) => a.batchId === 'B00004')
const b3ByName = new Map(b3.map((a) => [a.name.trim(), a]))

for (const src of b4) {
  const dst = b3ByName.get(src.name.trim())
  if (!dst) {
    // B00004 有但 B00003 没有的：直接改批次归属，不删
    src.batchId = 'B00003'
    summary.mergedDuplicates.push({ name: src.name, action: 'moved', from: src.id, to: '(新并入)' })
    continue
  }

  // 迁移阶段：如果 B00004 那边推进更深，采用它
  const order = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']
  const srcIdx = src.stage === 'excluded' ? 99 : order.indexOf(src.stage)
  const dstIdx = dst.stage === 'excluded' ? 99 : order.indexOf(dst.stage)
  if (srcIdx > dstIdx && src.stage !== 'excluded') {
    summary.mergedDuplicates.push({
      name: src.name,
      action: 'stage-forward',
      from: `${dst.id}:${dst.stage}`,
      to: `${dst.id}:${src.stage}`,
    })
    dst.stage = src.stage
    dst.stageEnteredAt = src.stageEnteredAt
  }

  // 迁移联系人
  for (const c of Object.values(state.contacts)) {
    if (c.accountId !== src.id) continue
    c.accountId = dst.id
    summary.migratedContacts += 1
  }

  // 迁移触达
  for (const t of Object.values(state.touches)) {
    if (t.accountId !== src.id) continue
    t.accountId = dst.id
  }

  // 迁移阶段日志（保留历史，但 accountId 指向新账户）
  let logs = 0
  for (const l of state.stageLogs) {
    if (l.accountId !== src.id) continue
    l.accountId = dst.id
    logs += 1
  }
  summary.migratedStageLogs += logs

  // 描述取并集（B00004 的描述是裁剪过的，B00003 是全量，都留）
  const seen = new Set(dst.descriptions || [])
  for (const d of src.descriptions || []) if (!seen.has(d)) dst.descriptions.push(d)

  // 删掉 B00004 的重复账户
  delete state.accounts[src.id]
  summary.removedAccounts += 1
  summary.mergedDuplicates.push({ name: src.name, action: 'deleted', from: src.id, to: dst.id })
}

delete state.batches.B00004
summary.removedBatch.push('B00004（B00003 的子集 13 条，已合并）')

// ---------- 3. 重算账户的 contactSummary ----------
for (const a of Object.values(state.accounts)) {
  const cs = Object.values(state.contacts).filter((c) => c.accountId === a.id)
  let personal = 0
  let role = 0
  for (const c of cs) {
    for (const e of c.emails || []) {
      if (e.type === 'personal') personal += 1
      else if (e.type === 'role') role += 1
    }
  }
  a.contactSummary = { personalEmailCount: personal, roleEmailCount: role, total: personal + role }
  a.contactRoles = [...new Set(cs.map((c) => c.role).filter(Boolean))]
}

// ---------- 4. 写回 ----------
fs.writeFileSync(STATE + '.tmp', JSON.stringify(state, null, 2), 'utf8')
fs.renameSync(STATE + '.tmp', STATE)

console.log('=== 整理结果 ===')
console.log('删除批次:', summary.removedBatch.join('；'))
console.log('删除账户:', summary.removedAccounts, '个')
console.log('迁移联系人:', summary.migratedContacts, '个')
console.log('迁移阶段日志:', summary.migratedStageLogs, '条')
console.log('\n=== 重复处理明细 ===')
for (const m of summary.mergedDuplicates) {
  const tag = { deleted: '删除', moved: '并入', 'stage-forward': '沿用进度' }[m.action] || m.action
  console.log(`  [${tag}] ${m.name.slice(0, 55)}  ${m.from} → ${m.to}`)
}
console.log('\n=== 剩余 ===')
console.log('批次数:', Object.keys(state.batches).length)
console.log('账户数:', Object.keys(state.accounts).length)
console.log('联系人数:', Object.keys(state.contacts).length)
const stages = {}
for (const a of Object.values(state.accounts)) stages[a.stage] = (stages[a.stage] || 0) + 1
console.log('阶段分布:', JSON.stringify(stages))
