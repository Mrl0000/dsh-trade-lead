// 校验画像版本管理（M2）。在真实 state.json 的**临时副本**上跑，不碰现网数据。
//
// 做四件事：
//   1. 副本上跑一次全库打分，触发老库补版本。
//   2. 比对打分前后的分层分布，确认 0 漂移。
//   3. 检查三条线各补出一条 legacy 的 v1，账户全部盖上版本号。
//   4. 再打一次分，确认不重复补版本。
//
// 用法：
//   node scripts/verify-profile-versions.mjs
//   node scripts/verify-profile-versions.mjs --state <另一个 state.json 路径>
//
// 退出码非 0 表示有不成立的检查项。
import { copyFile, mkdtemp, rm, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'

const argOf = (name) => {
  const at = process.argv.indexOf(name)
  return at > 0 ? process.argv[at + 1] : null
}
const source = argOf('--state')
  || join(homedir(), '.dsh', 'trade-lead', 'state.json')

const failures = []
const check = (ok, label, detail) => {
  if (ok) {
    console.log(`PASS  ${label}${detail ? `  ${detail}` : ''}`)
  } else {
    console.log(`FAIL  ${label}${detail ? `  ${detail}` : ''}`)
    failures.push(label)
  }
}

const distribution = (map) => {
  const out = {}
  for (const value of Object.values(map)) out[value] = (out[value] || 0) + 1
  return out
}
const show = (dist) => Object.entries(dist).sort().map(([k, v]) => `${k}=${v}`).join(' ')

const sourceStat = await stat(source)
console.log(`副本来源 : ${source}`)
console.log(`           ${sourceStat.size} 字节，mtime ${sourceStat.mtime.toISOString()}`)
console.log('')

const dir = await mkdtemp(join(tmpdir(), 'tl-verify-'))
// 不给 saveScorecard：本次只验证迁移与打分，不涉及发布。发布要落配置文件，
// 那一步在测试里用假回调覆盖，不该在这里碰用户的 profile。
const service = new TradeLeadService(resolveConfig({ activeProductLine: 'SATA-SSD' }))
service.store.root = dir
service.store.file = join(dir, 'state.json')
service.store.state = null
service.store.mtimeMs = 0
await copyFile(source, service.store.file)

try {
  const before = await service.state()
  const beforeTier = {}
  for (const account of Object.values(before.accounts)) beforeTier[account.id] = account.tier
  const beforeVersionLines = Object.keys(before.profileVersions || {}).length
  const beforeStamped = Object.values(before.accounts).filter((a) => a.evaluatedWith).length

  console.log('— 迁移前 —')
  console.log(`画像版本线数   : ${beforeVersionLines}`)
  console.log(`有版本号账户   : ${beforeStamped}`)
  console.log(`分层分布       : ${show(distribution(beforeTier))}`)
  console.log('')

  const summary = await service.scoreBatch()
  const after = await service.state()
  const afterTier = {}
  for (const account of Object.values(after.accounts)) afterTier[account.id] = account.tier

  console.log('— 迁移后 —')
  console.log(`分层分布       : ${show(distribution(afterTier))}`)
  console.log(`打分账户       : ${summary.scored}，跳过 ${summary.skipped.length}`)
  for (const [line, list] of Object.entries(after.profileVersions)) {
    console.log(`  ${line.padEnd(10)} ${list.map((v) => `${v.id}/${v.status}/${v.origin}`).join('  ')}`)
  }
  console.log('')

  const stamped = Object.values(after.accounts).filter((a) => a.evaluatedWith?.profileVersionId)
  const scored = Object.values(after.accounts).filter((a) => a.fitDetail)
  const versionIds = new Set(stamped.map((a) => a.evaluatedWith.profileVersionId))

  console.log('— 检查项 —')
  check(summary.skipped.length === 0, '没有账户因缺评分卡被跳过', `scored ${summary.scored}`)
  check(
    JSON.stringify(distribution(beforeTier)) === JSON.stringify(distribution(afterTier)),
    '分层分布一字不差',
    `${show(distribution(beforeTier))} → ${show(distribution(afterTier))}`,
  )
  const drift = Object.keys(beforeTier).filter((id) => beforeTier[id] !== afterTier[id])
  check(drift.length === 0, '逐个账户比对无漂移', drift.length === 0 ? '' : `变动 ${drift.join(',')}`)
  check(
    Object.keys(after.profileVersions).length >= 1,
    '补出了版本记录',
    Object.keys(after.profileVersions).join(', '),
  )
  let allLegacyV1 = true
  for (const list of Object.values(after.profileVersions)) {
    const v = list[0]
    if (!v || v.seq !== 1 || v.status !== 'published' || v.origin !== 'legacy') allLegacyV1 = false
  }
  check(allLegacyV1, '每条线第一版都是 legacy 的 v1，状态 published')
  check(
    stamped.length === scored.length,
    '每个已打分账户都有版本号',
    `${stamped.length}/${scored.length}`,
  )
  check(
    [...versionIds].every((id) => /-v\d+$/.test(id || '')),
    '版本号形状是 <线>-v<序号>',
    [...versionIds].join(', '),
  )
  const engines = new Set(stamped.map((a) => a.evaluatedWith.engineVersion))
  check(!engines.has(undefined) && engines.size === 1, '引擎口径齐全且唯一', [...engines].join(','))
  check(
    stamped.every((a) => a.evaluatedWith.at),
    'evaluatedWith 都带时间',
  )

  // 二次打分：版本记录不该变长
  const beforeCounts = Object.entries(after.profileVersions).map(([k, v]) => `${k}:${v.length}`).sort().join(' ')
  await service.scoreBatch()
  const third = await service.state()
  const afterCounts = Object.entries(third.profileVersions).map(([k, v]) => `${k}:${v.length}`).sort().join(' ')
  check(beforeCounts === afterCounts, '二次打分不重复补版本', afterCounts)

  // 现网文件没被碰
  const again = await stat(source)
  check(again.size === sourceStat.size && again.mtimeMs === sourceStat.mtimeMs, '源文件未被修改', `${again.size} 字节`)
} finally {
  await rm(dir, { recursive: true, force: true })
}

console.log('')
if (failures.length > 0) {
  console.log(`${failures.length} 项不成立：${failures.join('；')}`)
  process.exitCode = 1
} else {
  console.log('全部通过')
}
