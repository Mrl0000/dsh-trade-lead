// 置信度口径的回归测试。
//
// 守的是一条不变式：置信度衡量「这个账户有几件事被独立来源证实过」，
// 不是「采到多少条证据」。同一份官网或同一批采集反复收割，结论还是那一件，
// 不该往上加分。这条一旦破了，收得越勤的账户看起来越可信，正好相反。
import assert from 'node:assert/strict'

import {
  CONFIDENCE_CLAIMS,
  CLAIM_WEIGHT_TOTAL,
  claimOfEvidence,
  assessConfidence,
} from '../lib/confidence.js'

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (e) {
    results.push(['fail', label, e.message])
  }
}

// ===========================================================================
// 一、claim 表本身
// ===========================================================================

await test('五条 claim 的权重合计为 100，且 key 不重复', () => {
  assert.equal(CONFIDENCE_CLAIMS.length, 5)
  assert.equal(CLAIM_WEIGHT_TOTAL, 100)
  const keys = CONFIDENCE_CLAIMS.map((c) => c.key)
  assert.equal(new Set(keys).size, keys.length, 'claim key 不能重复')
  for (const claim of CONFIDENCE_CLAIMS) {
    assert.ok(claim.weight > 0, `${claim.key} 权重必须为正`)
    assert.ok(claim.label, `${claim.key} 缺中文标签`)
  }
})

await test('证据按 method 归到对应 claim，认不出的一律归 other', () => {
  const table = {
    import: 'trade',
    trade_show: 'trade',
    official_site: 'domain',
    linkedin_person: 'social',
    linkedin_company: 'social',
    // 这几个方法确实拿不到可回溯的企业结论，归 other 而不是硬塞进某一条
    registry: 'other',
    enrichment_api: 'other',
    google_search: 'other',
    pattern_guess: 'other',
    qhs_api: 'other',
  }
  for (const [method, expected] of Object.entries(table)) {
    assert.equal(claimOfEvidence({ method }), expected, `method=${method} 应归 ${expected}`)
  }
})

await test('显式 claim 优先于 method 推断，非法 claim 回落推断', () => {
  assert.equal(claimOfEvidence({ method: 'import', claim: 'social' }), 'social')
  // 写错的 claim 不能让整条证据凭空消失，按 method 兜底
  assert.equal(claimOfEvidence({ method: 'import', claim: 'nonsense' }), 'trade')
})

await test('官网证据按 note 区分身份与生产属性', () => {
  assert.equal(claimOfEvidence({ method: 'official_site', note: '域名判定 confirmed' }), 'domain')
  assert.equal(claimOfEvidence({ method: 'official_site', note: '生产属性 verified：有产线' }), 'production')
})

await test('脏证据不抛错：null / 非对象 / 空 method', () => {
  for (const bad of [null, undefined, 'string', 42, {}, { method: null }]) {
    assert.equal(claimOfEvidence(bad), 'other')
  }
})

// ===========================================================================
// 二、四个手算案例
//
// 算法：每条 claim 取该 claim 内最强的一条证据为主线；同 claim 的第二个、
// 第三个不同来源分别加 0.15 / 0.10，封顶 1。value = Σ 权重 × 强度，四舍五入。
// 没有证据的 claim 才用字段兜底，强度固定 0.5。
// ===========================================================================

const SESSION_A = 'huisi://session/jubf/pages/1/size/30/at/2026-12-16'
const SESSION_B = 'huisi://session/other/pages/1/size/30/at/2026-12-16'

await test('案例一：只有一条海关记录 = 30 分，仍低于门槛', () => {
  const r = assessConfidence({
    evidence: [{ source: SESSION_A, strength: 'strong', method: 'import' }],
  })
  // trade 30 × 1 = 30，其余四件都没被证实
  assert.equal(r.value, 30)
  assert.equal(r.claimCoverage, 0.3)
  assert.equal(r.claims.find((c) => c.key === 'trade').strength, 1)
  assert.equal(r.claims.filter((c) => c.covered).length, 1)
})

await test('案例二：海关 + 官网确认 = 55 分', () => {
  const r = assessConfidence({
    evidence: [
      { source: SESSION_A, strength: 'strong', method: 'import' },
      { source: 'https://abc.com', strength: 'strong', method: 'official_site' },
    ],
  })
  // trade 30 + domain 25 = 55
  assert.equal(r.value, 55)
  assert.equal(r.claimCoverage, 0.55)
  assert.deepEqual(r.sources, ['huisi://session/jubf', 'abc.com'])
})

await test('案例三：再加生产已核 = 75 分', () => {
  const r = assessConfidence({
    evidence: [
      { source: SESSION_A, strength: 'strong', method: 'import' },
      { source: 'https://abc.com', strength: 'strong', method: 'official_site' },
      { source: 'https://abc.com/about', strength: 'strong', method: 'official_site', note: '生产属性 verified' },
    ],
  })
  // trade 30 + domain 25 + production 20 = 75
  assert.equal(r.value, 75)
  assert.equal(r.claimCoverage, 0.75)
  // 两条官网证据同属 abc.com：金额上加成，来源列表里仍只算一个
  assert.deepEqual(r.sources, ['huisi://session/jubf', 'abc.com'])
})

await test('案例四：五维全缺只剩两个维度有数据，置信度不被凑满', () => {
  // 这条守的是「缺数据不给分」：没证据、没字段的 claim 强度为 0，
  // 不是按中性 0.5 算。若按中性算，空账户会凭空拿到 50 分。
  const r = assessConfidence({
    evidence: [
      { source: 'https://x.com', strength: 'strong', method: 'official_site' },
      { source: 'https://www.linkedin.com/in/someone', strength: 'weak', method: 'linkedin_person' },
    ],
  })
  // domain 25 × 1 = 25，social 10 × 0.4 = 4，合计 29
  assert.equal(r.value, 29)
  assert.equal(r.claimCoverage, 0.35)
  const trade = r.claims.find((c) => c.key === 'trade')
  assert.equal(trade.strength, 0)
  assert.equal(trade.covered, false)
})

// ===========================================================================
// 三、同源去重：这是换算法的全部理由
// ===========================================================================

await test('同一采集会话翻三页，置信度与单页完全相同', () => {
  const one = assessConfidence({
    evidence: [{ source: SESSION_A, strength: 'strong', method: 'import' }],
  })
  const three = assessConfidence({
    evidence: [
      { source: 'huisi://session/jubf/pages/1/size/30/at/2026-12-16', strength: 'strong', method: 'import' },
      { source: 'huisi://session/jubf/pages/2/size/30/at/2026-12-16', strength: 'strong', method: 'import' },
      { source: 'huisi://session/jubf/pages/3/size/30/at/2026-12-16', strength: 'strong', method: 'import' },
    ],
  })
  assert.equal(three.value, one.value, '同会话多页不该抬高置信度')
  assert.deepEqual(three.sources, one.sources)
})

await test('同一官网的多个页面算一个来源', () => {
  const r = assessConfidence({
    evidence: [
      { source: 'https://abc.com', strength: 'strong', method: 'official_site' },
      { source: 'https://abc.com/about', strength: 'strong', method: 'official_site' },
      { source: 'https://abc.com/contact', strength: 'strong', method: 'official_site' },
    ],
  })
  // 单条 claim 拿满即 25，多页不加成
  assert.equal(r.value, 25)
  assert.deepEqual(r.sources, ['abc.com'])
})

await test('换一个独立来源才加分，第三个别再加满', () => {
  const base = { source: SESSION_A, strength: 'strong', method: 'import' }
  const two = assessConfidence({
    evidence: [base, { source: SESSION_B, strength: 'strong', method: 'import' }],
  })
  // trade 已经是 1.0（一条 strong 即满），第二个来源加 0.15 但封顶 1，
  // 所以这种情况金额不变——强度满格时再加来源是冗余信息，不该溢出
  assert.equal(two.value, 30)

  // 换成主线只有弱证据时，第二个来源才真的把强度抬上去
  const weakOnly = assessConfidence({
    evidence: [{ source: SESSION_A, strength: 'weak', method: 'import' }],
  })
  const weakPlusOne = assessConfidence({
    evidence: [
      { source: SESSION_A, strength: 'weak', method: 'import' },
      { source: SESSION_B, strength: 'weak', method: 'import' },
    ],
  })
  // 0.4 → 0.4 + 0.15 = 0.55，30 × 0.55 = 16.5 → 17
  assert.equal(weakOnly.value, 12)
  assert.equal(weakPlusOne.value, 17)
})

await test('来源列表去重且最多五个', () => {
  const evidence = []
  for (const host of ['a.com', 'b.com', 'c.com', 'd.com', 'e.com', 'f.com', 'g.com']) {
    evidence.push({ source: `https://${host}`, strength: 'strong', method: 'official_site' })
  }
  const r = assessConfidence({ evidence })
  assert.equal(r.sources.length, 5)
  assert.equal(new Set(r.sources).size, 5)
})

await test('空来源不作为一个来源列出来，但仍占强度位置', () => {
  const r = assessConfidence({
    evidence: [{ source: '', strength: 'weak', method: 'import' }],
  })
  assert.deepEqual(r.sources, [])
  assert.equal(r.claims.find((c) => c.key === 'trade').strength, 0.4)
})

// ===========================================================================
// 四、字段兜底
// ===========================================================================

await test('完全没有证据时按字段兜底，强度固定 0.5', () => {
  const r = assessConfidence({
    domain: 'abc.com',
    productionVerified: true,
    shipment: { shipmentCount: 3 },
    contactSummary: { total: 2 },
  })
  // trade 30×0.5 + domain 25×0.5 + production 20×0.5 + contact 15×0.5 = 45
  assert.equal(r.value, 45)
  assert.equal(r.claims.filter((c) => c.from === 'field').length, 4)
  assert.equal(r.claims.find((c) => c.key === 'trade').strength, 0.5)
})

await test('有证据的 claim 不再叠字段兜底，避免同一件事算两遍', () => {
  const r = assessConfidence({
    domain: 'abc.com',
    evidence: [{ source: 'https://abc.com', strength: 'strong', method: 'official_site' }],
  })
  const domain = r.claims.find((c) => c.key === 'domain')
  assert.equal(domain.from, 'evidence')
  assert.equal(domain.strength, 1)
  assert.equal(r.value, 25)
})

await test('生产属性确认为 false 也算查清了', () => {
  const r = assessConfidence({ productionVerified: false })
  assert.equal(r.claims.find((c) => c.key === 'production').from, 'field')
})

await test('null 与非对象输入返回零分而不是抛错', () => {
  for (const bad of [null, undefined, 'x', 7]) {
    const r = assessConfidence(bad)
    assert.equal(r.value, 0)
    assert.equal(r.claimCoverage, 0)
    assert.deepEqual(r.sources, [])
  }
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
