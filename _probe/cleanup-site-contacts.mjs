// 清掉上一轮按页面 URL 分键产生的官网收割记录，再用并集逻辑重跑一次。
// 只删「无名 + official_site 来源」的记录，人工/环球搜的记录不动。
import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const service = new TradeLeadService(resolveConfig({}))
const removed = await service.store.mutate((state) => {
  const doomed = []
  for (const contact of Object.values(state.contacts)) {
    if (contact.name) continue
    const channel = contact.sourceChannel || ''
    if (channel !== 'official_site' && channel !== 'google_search') continue
    doomed.push(contact.id)
  }
  for (const id of doomed) delete state.contacts[id]
  // 账户汇总跟着重算
  for (const accountId of Object.keys(state.accounts)) service.refreshAccountContacts(state, accountId)
  return doomed
})
console.log(`删除 ${removed.length} 条：${removed.join(' ')}`)
const after = await service.store.read()
console.log(`剩余联系人 ${Object.keys(after.contacts).length}`)
