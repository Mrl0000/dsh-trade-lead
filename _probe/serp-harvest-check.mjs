// 收割后核对：新增联系人的来源、渠道、可用性，确认没有把别家公司的人记进来。
import { resolveConfig } from '../plugin/lib/config.js'
import { TradeLeadService } from '../plugin/lib/service.js'

const service = new TradeLeadService(resolveConfig({}))
const state = await service.state()
const targets = ['A00019', 'A00033', 'A00036', 'A00039', 'A00047', 'A00054', 'A00055', 'A00061', 'A00063']
for (const id of targets) {
  const account = state.accounts[id]
  const contacts = Object.values(state.contacts).filter((c) => c.accountId === id)
  console.log(`\n${id} ${account.name} domain=${account.domain || '-'}`)
  for (const c of contacts) {
    const mails = c.emails.map((e) => `${e.address}[${e.channel}/${e.verifyStatus || '-'}]`).join(' ')
    console.log(`  ${c.id} ch=${c.sourceChannel || '-'} m=${c.method || c.sourceMethod || '-'} ${mails}`)
  }
}
const counts = {
  accounts: Object.keys(state.accounts).length,
  contacts: Object.keys(state.contacts).length,
  emails: Object.values(state.contacts).reduce((n, c) => n + c.emails.length, 0),
}
console.log('\n', JSON.stringify(counts))
