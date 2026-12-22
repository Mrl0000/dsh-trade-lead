// 修复历史残留：判定收紧前写入的 confirmed 已被撤回，但 website 与 strong 证据还在。
//
// 判据只有一条：strong 的 official_site 证据里的域名必须等于账户当前的 domain。
// domain 是评分唯一读的字段，也是本模块 confirmed 时唯一写入的字段；不相等就说明
// 这条证据对应的确认已经撤回。
//
// website 另算：只有该域名没有任何其它来源的证据才清空。环球搜的 site.www 是独立
// 证据，实测 VIET SON 的 vietson.com.vn 就是环球搜给的，清掉等于丢一条真证据。
import { readFileSync, writeFileSync } from 'node:fs'

import { normalizeDomain } from '../plugin/lib/model.js'

const STATE = `${process.env.USERPROFILE}\\.dsh\\trade-lead\\state.json`

const plan = (state) => {
  const changes = []
  for (const account of Object.values(state.accounts)) {
    const evidence = Array.isArray(account.evidence) ? account.evidence : []
    const stale = evidence.filter((e) => e && e.method === 'official_site' && e.strength === 'strong'
      && normalizeDomain(e.source) !== (account.domain || ''))
    const staleDomains = new Set(stale.map((e) => normalizeDomain(e.source)))
    const websiteDomain = account.website ? normalizeDomain(account.website) : ''
    // 同一个域名还有非本模块来源的证据时，website 保留。
    const stillBacked = websiteDomain !== '' && evidence.some((e) => {
      if (!e || !e.source) return false
      if (e.method === 'official_site' && e.strength === 'strong') return false
      return normalizeDomain(e.source) === websiteDomain
    })
    const websiteDropped = websiteDomain !== ''
      && staleDomains.has(websiteDomain)
      && websiteDomain !== (account.domain || '')
      && !stillBacked
    if (stale.length === 0 && !websiteDropped) continue
    changes.push({ account, stale, websiteDropped })
  }
  return changes
}

const report = plan(JSON.parse(readFileSync(STATE, 'utf8')))
if (process.argv.includes('--apply')) {
  const state = JSON.parse(readFileSync(STATE, 'utf8'))
  for (const { account, stale, websiteDropped } of plan(state)) {
    if (stale.length > 0) {
      account.evidence = (account.evidence || []).filter((e) => !stale.includes(e))
    }
    if (websiteDropped) {
      account.domainStatus = {
        ...(account.domainStatus && typeof account.domainStatus === 'object' ? account.domainStatus : {}),
        ...(account.domainStatus && account.domainStatus.droppedDomain === normalizeDomain(account.website)
          ? {}
          : { droppedWebsite: account.website }),
      }
      account.website = ''
    }
  }
  writeFileSync(STATE, `${JSON.stringify(state, null, 2)}\n`)
  console.log(`修复 ${report.length} 个账户`)
}
for (const { account, stale, websiteDropped } of report) {
  console.log(
    `${account.id} ${account.name.slice(0, 36).padEnd(38)} domain=${(account.domain || '-').padEnd(24)}`
    + ` website=${(account.website || '-').padEnd(28)}`
    + ` 删证据=${stale.map((e) => e.source).join(',') || '-'}`
    + `${websiteDropped ? ' 清空website' : ''}`,
  )
}

