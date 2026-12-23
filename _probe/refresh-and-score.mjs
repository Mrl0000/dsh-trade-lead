// 重算账户汇总并重新打分，让界面、评分与入池结论一致。
import { join } from 'node:path'
import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const service = new TradeLeadService(resolveConfig({}))

for (const accountId of ['A00019', 'A00063']) {
  await service.store.mutate((state) => service.refreshAccountContacts(state, accountId))
}

const summary = await service.scoreBatch()
console.log('评分', JSON.stringify(summary.tier ? { A: summary.A, B: summary.B, C: summary.C, D: summary.D, scored: summary.scored } : summary))

const state = await service.store.read()
for (const accountId of ['A00019', 'A00063']) {
  const a = state.accounts[accountId]
  console.log(accountId, a.name)
  console.log('  tier', a.tier, 'score', a.fitScore, 'stage', a.stage, 'domain', a.domain || '-')
  console.log('  contactSummary', JSON.stringify(a.contactSummary))
  console.log('  tagCoverage', JSON.stringify(a.tagCoverage), 'hasDM', a.hasDecisionMaker, 'pending', a.decisionMakerPending)
}

// 入池名单：职能含采购或拍板，且不属于被排除的无名邮箱。
const POOL = ['purchasing', 'decision']
const pool = Object.values(state.contacts).filter((c) => ['A00019', 'A00063'].includes(c.accountId)
  && (c.functionTags || []).some((t) => POOL.includes(t)))
const withMail = pool.filter((c) => (c.emails || []).length)
console.log('入池', pool.length, '带邮箱', withMail.length, '带领英', pool.filter((c) => c.linkedin).length)
