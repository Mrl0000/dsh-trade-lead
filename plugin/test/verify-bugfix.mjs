// 验证分支会话报告的两个 bug 是否真的修好了，并核对"40% → 20%"这个数字。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { classifyEmailType, EMAIL_TYPES, VERIFY_STATUSES } from '../lib/model.js'
import { resolveConfig } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

// ===========================================================================
// 断言一：类型轴与验证轴彻底分开
// ===========================================================================

await test('EMAIL_TYPES 里不该有 catchall', () => {
  assert.deepEqual(EMAIL_TYPES, ['personal', 'role', 'company', 'unknown'])
  assert.ok(!EMAIL_TYPES.includes('catchall'), 'catchall 不是地址类型')
})

await test('VERIFY_STATUSES 里必须有 catchall', () => {
  assert.ok(VERIFY_STATUSES.includes('catchall'), 'catchall 是验证结论')
})

await test('人名邮箱 + 全收域名：type 保持 personal，只有 verifyStatus 变', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-catchall-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({ name: 't', productLine: 'SATA-SSD', country: 'MY' })
    await service.importRows(batch.id, [{ name: 'Acme', domain: 'acme.com', hsCode: '85235111', description: 'SSD' }])
    const account = Object.values((await service.state()).accounts)[0]

    const contact = await service.upsertContact({
      accountId: account.id,
      name: 'Tan Ah Kow',
      title: 'Managing Director',
      emails: ['tan.ahkow@acme.com'],
      channel: 'linkedin_person',
    })
    assert.equal(contact.emails[0].type, 'personal', 'tan.ahkow@ 应判为人名邮箱')

    // 关键一步：标记为 catchall
    await service.updateEmailVerification(contact.id, 'tan.ahkow@acme.com', 'catchall')

    const after = (await service.state()).contacts[contact.id]
    assert.equal(after.emails[0].type, 'personal', '❌ catchall 覆盖了 type，这就是那个 bug')
    assert.equal(after.emails[0].verifyStatus, 'catchall')

    const state = await service.state()
    const summary = state.accounts[account.id].contactSummary
    assert.equal(summary.personalEmailCount, 1, '人名邮箱计数不该因为全收而丢失')
    assert.equal(summary.breakdown.catchall, 1, 'catchall 应单独计数')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('角色邮箱 + 全收域名：仍然计为 role，不会因为验证结论改类型', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-catchall2-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({ name: 't', productLine: 'SATA-SSD', country: 'MY' })
    await service.importRows(batch.id, [{ name: 'Acme', domain: 'acme.com', hsCode: '85235111', description: 'SSD' }])
    const account = Object.values((await service.state()).accounts)[0]

    const contact = await service.upsertContact({
      accountId: account.id, title: 'Sales', emails: ['info@acme.com'], channel: 'official_site',
    })
    await service.updateEmailVerification(contact.id, 'info@acme.com', 'catchall')
    const after = (await service.state()).contacts[contact.id]
    assert.equal(after.emails[0].type, 'role')
    assert.equal(after.emails[0].verifyStatus, 'catchall')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 断言二：单段无分隔符的地址不再乐观判成人名邮箱
// ===========================================================================

await test('siti@ 这类单段地址判 unknown，不算人名邮箱', () => {
  assert.equal(classifyEmailType('siti@bintang.example', 'bintang.example'), 'unknown')
  assert.equal(classifyEmailType('zhangwei@acme.example', 'acme.example'), 'unknown')

  // 有分隔符的才是人名邮箱
  assert.equal(classifyEmailType('siti.nurhaliza@bintang.example'), 'personal')
  assert.equal(classifyEmailType('zhang.wei@acme.example'), 'personal')
})

await test('单段地址但等于域名主体的，判 company 不判 unknown', () => {
  assert.equal(classifyEmailType('acme@acme.com', 'acme.com'), 'company')
})

await test('单段地址是角色词的，判 role', () => {
  assert.equal(classifyEmailType('sales@acme.com'), 'role')
  assert.equal(classifyEmailType('owner@acme.com'), 'role')
  assert.equal(classifyEmailType('info@acme.com'), 'role')
})

await test('角色词夹在中间（acme.info@）不算人名邮箱', () => {
  // 只看首段会把它判成 personal，把部门信箱算进"人名占比"
  assert.equal(classifyEmailType('acme.info@acme.com', 'acme.com'), 'company')
  // 缩写粘在一起、又是域名主体开头的，判 company 也合理——关键是别判成 personal
  assert.notEqual(classifyEmailType('acmeinfo@acme.com', 'acme.com'), 'personal')
  // 首段是角色词的照旧
  assert.equal(classifyEmailType('info.acme@acme.com', 'acme.com'), 'role')
  // 真人名不受影响
  assert.equal(classifyEmailType('lim.weiming@acme.com', 'acme.com'), 'personal')
})

// ===========================================================================
// 断言三：KPI 口径
// ===========================================================================

await test('KPI 分母含判不了的地址，分子只算 personal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-kpi-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({ name: 't', productLine: 'SATA-SSD', country: 'MY' })
    await service.importRows(batch.id, [{ name: 'Acme', domain: 'acme.com', hsCode: '85235111', description: 'SSD' }])
    const account = Object.values((await service.state()).accounts)[0]

    // 5 个地址：一个人名、一个全收的人名、一个角色、一个单段无分隔、一个公司名
    await service.upsertContact({
      accountId: account.id, name: 'A B', title: 'Purchasing Manager',
      emails: ['a.b@acme.com'], channel: 'official_site',
    })
    await service.upsertContact({
      accountId: account.id, name: 'C D', title: 'Managing Director',
      emails: ['c.d@acme.com'], channel: 'linkedin_person',
    })
    await service.upsertContact({ accountId: account.id, title: 'Sales', emails: ['sales@acme.com'], channel: 'official_site' })
    await service.upsertContact({ accountId: account.id, name: 'Siti', title: 'Sourcing', emails: ['siti@acme.com'], channel: 'google_search' })
    await service.upsertContact({ accountId: account.id, name: 'Acmeltd', emails: ['acme@acme.com'], channel: 'official_site' })

    const state = await service.state()
    const contacts = Object.values(state.contacts)
    const contactCd = contacts.find((c) => c.emails.some((e) => e.address === 'c.d@acme.com'))
    await service.updateEmailVerification(contactCd.id, 'c.d@acme.com', 'catchall')

    const kpi = await service.kpi(batch.id)
    assert.equal(kpi.emails.total, 5, `分母应为 5，实际 ${kpi.emails.total}`)
    assert.equal(kpi.emails.personal, 2, `分子应为 2（a.b 与 c.d），实际 ${kpi.emails.personal}`)
    assert.equal(kpi.emails.role, 1)
    assert.equal(kpi.emails.company, 1)
    assert.equal(kpi.emails.unknown, 1)
    assert.equal(kpi.emails.catchall, 1, 'catchall 是验证状态，单独计')
    assert.ok(Math.abs(kpi.metrics.personalEmailRatio - 0.4) < 1e-9,
      `占比应为 2/5=40%，实际 ${(kpi.metrics.personalEmailRatio * 100).toFixed(1)}%`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 断言四：种子数据的真实数字
// ===========================================================================

await test('反推：如果 catchall 覆写 type，占比会是多少', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-oldbug-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({ name: 't', productLine: 'SATA-SSD', country: 'MY' })
    await service.importRows(batch.id, [{ name: 'Acme', domain: 'acme.com', hsCode: '85235111', description: 'SSD' }])
    const account = Object.values((await service.state()).accounts)[0]

    // 复刻当前种子数据：1 个 SMTP 通的人名 + 1 个全收的人名 + 1 个角色 + 1 个单段判不了 + 1 个未验证人名
    const a = await service.upsertContact({
      accountId: account.id, name: 'Lim Wei Ming', title: 'Purchasing Manager',
      emails: ['weiming.lim@acme.com'], channel: 'official_site',
    })
    await service.updateEmailVerification(a.id, 'weiming.lim@acme.com', 'smtp_valid')
    const b = await service.upsertContact({
      accountId: account.id, name: 'Tan Ah Kow', title: 'Managing Director',
      emails: ['tan.ahkow@acme.com'], channel: 'linkedin_person',
    })
    await service.updateEmailVerification(b.id, 'tan.ahkow@acme.com', 'catchall')
    await service.upsertContact({ accountId: account.id, title: 'Sales', emails: ['info@acme.com'], channel: 'official_site' })
    await service.upsertContact({ accountId: account.id, name: 'Siti', emails: ['siti@acme.com'], channel: 'google_search' })

    const kpi = await service.kpi(batch.id)
    const fixedRatio = kpi.metrics.personalEmailRatio

    // 正确口径：tan.ahkow 是人名邮箱，只是域名全收 → 计入分子
    assert.equal(kpi.emails.personal, 2, `固定后应为 2 个人名邮箱，实际 ${kpi.emails.personal}`)
    assert.equal(kpi.emails.total, 4)
    assert.ok(Math.abs(fixedRatio - 0.5) < 1e-9, `应为 2/4=50%，实际 ${(fixedRatio * 100).toFixed(1)}%`)

    // 反事实：把 tan.ahkow 的 type 也改成 catchall（旧 bug 的行为），看占比怎么变
    await service.store.mutate((s) => {
      const c = s.contacts[b.id]
      c.emails[0].type = 'catchall'
    })
    const buggy = await service.kpi(batch.id)
    assert.equal(buggy.emails.personal, 1, '旧 bug 下只会剩 1 个人名邮箱')
    assert.ok(buggy.metrics.personalEmailRatio < fixedRatio,
      `旧 bug 占比（${(buggy.metrics.personalEmailRatio * 100).toFixed(0)}%）应低于正确值（${(fixedRatio * 100).toFixed(0)}%）`)

    console.log(`\n        正确口径 ${(fixedRatio * 100).toFixed(0)}% → 如果 type 被 catchall 覆写会变成 ${(buggy.metrics.personalEmailRatio * 100).toFixed(0)}%`)
    console.log('        也就是说：低出来的一半是 bug 造成的，不是"更真实"')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('种子数据的人名邮箱占比（用真实存储，只读）', async () => {
  const service = new TradeLeadService(resolveConfig({}))
  // 不指定目录，读真实 $DSH_HOME/trade-lead/state.json
  let kpi
  try {
    kpi = await service.kpi()
  } catch {
    return // 没有真实数据就跳过
  }
  if (kpi.emails.total === 0) return
  console.log(`\n        真实数据：总 ${kpi.emails.total} 个人名 ${kpi.emails.personal} 角色 ${kpi.emails.role} 公司 ${kpi.emails.company} 判不了 ${kpi.emails.unknown} 全收 ${kpi.emails.catchall}`)
  console.log(`        人名邮箱占比 ${(kpi.metrics.personalEmailRatio * 100).toFixed(1)}%`)
  // 全收地址不该让人名邮箱消失
  assert.ok(kpi.emails.personal >= 1, '至少应有一个人名邮箱')
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
