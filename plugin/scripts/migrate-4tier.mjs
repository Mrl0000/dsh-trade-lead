// 四层分层与多标签角色迁移。
//
// 做三件事：
//   1. 备份 state.json。
//   2. 联系人从单一 role 改为 functionTags + relationship + isDecisionMaker。
//   3. 账户重跑打分，旧 tier 记入 tierHistory。
//
// 用法：
//   node scripts/migrate-4tier.mjs            按映射迁移并重打分
//   node scripts/migrate-4tier.mjs --dry-run  只打印会发生什么，不写盘
//
// 迁移口径来自 18 号文 §2.5，有两处按人工确认调整，写在下面的 OVERRIDES 里。
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { TradeLeadService } from '../lib/service.js'
import { resolveConfig, lineScorecard, lineDictionaries } from '../lib/config.js'
import { scoreAccount } from '../lib/scoring.js'
import { classifyFunctionTags, suggestDecisionMaker } from '../lib/model.js'

const DRY = process.argv.includes('--dry-run')
const config = resolveConfig({})
const service = new TradeLeadService(config)

/**
 * 人工确认过的联系人判定。以联系人或账户为键，迁移时优先于自动映射。
 *
 * C00007 Tran Van Hung：职位是 General Director，旧规则判 unknown（职级有、职能不明）。
 * 人工核对他是总经理，属拍板层，按新体系应打 decision 标签且 isDecisionMaker = true。
 * 这条是用户 2026-12-21 拍板的，不是脚本猜的。
 */
const OVERRIDES = {
  C00007: {
    functionTags: ['decision'],
    isDecisionMaker: true,
    decisionMakerBasis: '人工核对：职位为总经理（General Director），属拍板层',
    decisionMakerVerifiedBy: 'human',
  },
}

/** 旧单一角色 → 新标签。18 号文 §2.5。 */
function roleToTags(role, title) {
  switch (role) {
    case 'economic_buyer': return ['decision']
    case 'champion': return ['purchasing']
    case 'technical_buyer': return ['technical']
    case 'gatekeeper': return ['company_window']
    default: {
      // unknown 不硬塞：老账户的 title 里可能本来就有可判定的词，重新判一次；
      // 仍然判不出来就留空标签，让人看到「未判定」而不是塞一个假标签。
      const guess = classifyFunctionTags(title || '')
      return guess.functionTags
    }
  }
}

const stateFile = service.store.file
if (!existsSync(stateFile)) {
  console.error(`找不到状态文件：${stateFile}`)
  process.exit(1)
}

// ---------- 迁移前统计 ----------
const before = JSON.parse(await readFile(stateFile, 'utf8'))
const beforeTiers = {}
for (const a of Object.values(before.accounts || {})) {
  const key = a.tier || '(未打分)'
  beforeTiers[key] = (beforeTiers[key] || 0) + 1
}

console.log(`状态文件：${stateFile}`)
console.log(`账户 ${Object.keys(before.accounts || {}).length} 个，联系人 ${Object.keys(before.contacts || {}).length} 个`)
console.log('迁移前 tier 分布：', JSON.stringify(beforeTiers))

if (!DRY) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backup = join(service.store.root, `state.backup-${stamp}.json`)
  await copyFile(stateFile, backup)
  console.log(`已备份：${backup}`)
} else {
  console.log('dry-run：跳过备份，不写盘')
}

// ---------- 联系人迁移（dry-run 时只算不写） ----------
const contactReport = []

/** 算出一个联系人迁移后的样子。dry-run 与实跑共用这段，保证两者结论一致。 */
function planContact(contact) {
  const oldRole = contact.role
  const override = OVERRIDES[contact.id]

  let functionTags
  let isDecisionMaker
  let decisionMakerBasis
  let decisionMakerVerifiedBy = ''
  let tagBasis

  if (override) {
    functionTags = override.functionTags
    isDecisionMaker = override.isDecisionMaker
    decisionMakerBasis = override.decisionMakerBasis
    decisionMakerVerifiedBy = override.decisionMakerVerifiedBy
    tagBasis = '人工核对'
  } else {
    functionTags = roleToTags(oldRole, contact.title)
    const sug = suggestDecisionMaker(functionTags, { companySize: contact.companySize || null })
    isDecisionMaker = sug.isDecisionMaker
    decisionMakerBasis = sug.basis
    tagBasis = `由旧角色 ${oldRole || '(空)'} 映射`
  }

  return {
    functionTags,
    // 置信度沿用旧的 roleConfidence，避免迁移后可信度分数整体跳变
    tagConfidence: contact.roleConfidence ?? 0.5,
    tagBasis,
    isDecisionMaker,
    decisionMakerBasis,
    decisionMakerVerifiedBy,
    // 关系标签默认未接触。旧的 champion 是角色，不是关系，所以不继承。
    relationship: contact.relationship || 'untouched',
    migratedFrom: { role: oldRole || '', roleBasis: contact.roleBasis || '', roleConfidence: contact.roleConfidence ?? null },
  }
}

if (DRY) {
  // dry-run 只在内存里推演，不落盘：分数用 scoreAccount 现算，不进 store。
  const state = await service.store.read()
  const plan = new Map()
  for (const contact of Object.values(state.contacts)) {
    const p = planContact(contact)
    plan.set(contact.id, p)
    contactReport.push({
      id: contact.id,
      name: contact.name,
      oldRole: contact.role,
      functionTags: p.functionTags,
      isDecisionMaker: p.isDecisionMaker,
      override: Boolean(OVERRIDES[contact.id]),
    })
  }

  const globalScoring = {
    tierThresholds: config.scoring.tierThresholds,
    confidenceFloor: config.scoring.confidenceFloor,
  }
  const tiers = { A: 0, B: 0, C: 0, D: 0 }
  const activeTiers = { A: 0, B: 0, C: 0, D: 0 }
  for (const account of Object.values(state.accounts)) {
    const lineKey = account.productLine || config.activeProductLine
    const template = lineScorecard(config, lineKey)
    if (!template) continue
    const input = { ...account, description: (account.descriptions || []).join(' | ') }
    const result = scoreAccount(input, {
      template, dictionaries: lineDictionaries(config, lineKey), scoring: globalScoring,
    })
    tiers[result.tier] += 1
    if (account.stage !== 'excluded') activeTiers[result.tier] += 1
  }

  for (const r of contactReport) {
    console.log(`联系人 ${r.id} ${r.name}：${r.oldRole || '(空)'} → ${JSON.stringify(r.functionTags)}，拍板=${r.isDecisionMaker}${r.override ? '（人工确认）' : ''}`)
  }
  console.log('\n预估四层分布（全部账户）：', JSON.stringify(tiers))
  console.log('预估四层分布（未排除账户）：', JSON.stringify(activeTiers))
  console.log('dry-run 结束，未写盘。去掉 --dry-run 才执行迁移。')
  process.exit(0)
}

await service.store.mutate((state) => {
  for (const contact of Object.values(state.contacts)) {
    const p = planContact(contact)
    Object.assign(contact, p)
    contactReport.push({
      id: contact.id,
      name: contact.name,
      oldRole: contact.migratedFrom.role,
      functionTags: contact.functionTags,
      isDecisionMaker: contact.isDecisionMaker,
      override: Boolean(OVERRIDES[contact.id]),
    })
  }

  // 联系人改完，账户级汇总要重算（tagCoverage / hasDecisionMaker / decisionMakerPending）
  const accountIds = new Set(Object.values(state.contacts).map((c) => c.accountId))
  for (const accountId of accountIds) {
    // mutate 里不能 await 另一个 mutate，直接调内部同步方法
    service.refreshAccountContacts(state, accountId)
  }
})

for (const r of contactReport) {
  console.log(`联系人 ${r.id} ${r.name}：${r.oldRole || '(空)'} → ${JSON.stringify(r.functionTags)}，拍板=${r.isDecisionMaker}${r.override ? '（人工确认）' : ''}`)
}

// ---------- 重打分 ----------
const summary = await service.scoreBatch()
console.log(`\n重打分：${summary.scored} 个账户，跳过 ${summary.skipped.length} 个`)
console.log('四层分布：', JSON.stringify({ A: summary.A, B: summary.B, C: summary.C, D: summary.D }))

// ---------- 迁移后核对 ----------
const after = await service.store.read()
const afterTiers = {}
let withHistory = 0
for (const a of Object.values(after.accounts)) {
  const key = a.tier || '(未打分)'
  afterTiers[key] = (afterTiers[key] || 0) + 1
  if (Array.isArray(a.tierHistory) && a.tierHistory.length > 0) withHistory += 1
}
console.log('迁移后 tier 分布：', JSON.stringify(afterTiers))
console.log(`带 tierHistory 的账户：${withHistory} 个`)

const covered = Object.values(after.accounts).filter((a) => a.hasDecisionMaker === true).length
const pending = Object.values(after.accounts).filter((a) => a.decisionMakerPending === true).length
console.log(`有确认拍板人的账户：${covered} 个；有待确认拍板人的账户：${pending} 个`)

// ---------- 迁移报告落盘 ----------
if (!DRY) {
  const report = {
    migratedAt: new Date().toISOString(),
    beforeTiers,
    afterTiers,
    contacts: contactReport,
    scoring: { A: summary.A, B: summary.B, C: summary.C, D: summary.D, scored: summary.scored },
    accountsWithDecisionMaker: covered,
    accountsWithPendingDecisionMaker: pending,
  }
  const reportFile = join(service.store.root, 'migrate-4tier-report.json')
  await writeFile(reportFile, JSON.stringify(report, null, 2))
  console.log(`迁移报告：${reportFile}`)
}
