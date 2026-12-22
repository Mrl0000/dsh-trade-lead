import { readFileSync } from 'node:fs'

import { generateDomainCandidates } from '../plugin/lib/research/domain.js'

const state = JSON.parse(readFileSync(`${process.env.USERPROFILE}\\.dsh\\trade-lead\\state.json`, 'utf8'))
const accounts = Object.values(state.accounts).filter((a) => a.stage !== 'excluded')
const tally = new Map()
for (const a of accounts.sort((x, y) => x.id.localeCompare(y.id))) {
  const plan = generateDomainCandidates({ companyName: a.name })
  for (const word of plan.featureWords) {
    if (word.length <= 3) tally.set(word, (tally.get(word) || 0) + 1)
  }
  console.log(`${a.id} ${JSON.stringify(plan.featureWords).padEnd(60)} ${JSON.stringify(plan.placeWords)}`)
}
console.log('\n三字符及以下的特征词：')
for (const [word, n] of [...tally].sort((x, y) => y[1] - x[1])) console.log(`  ${word} x${n}`)
