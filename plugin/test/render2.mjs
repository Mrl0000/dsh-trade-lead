// 渲染测试 v2：把新增的两块（多产品线评分卡、关键人可信度与渠道面板）也真跑一遍。
// 复用 render.mjs 的仿真 React 思路，但数据换成多产品线 + 带渠道与可信度的人员。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8')

const hooks = { states: [], cursor: 0, effects: [] }
function makeReact() {
  const createElement = (type, props, ...children) => ({
    $$el: true, type, props: props || {},
    children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
  })
  const React = {
    createElement,
    useState(initial) {
      const i = hooks.cursor++
      if (!(i in hooks.states)) hooks.states[i] = initial
      return [hooks.states[i], (next) => {
        hooks.states[i] = typeof next === 'function' ? next(hooks.states[i]) : next
      }]
    },
    useEffect(fn) { hooks.effects.push(fn) },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(v) { return { current: v } },
  }
  React.default = React
  return React
}

const captured = {}
globalThis.window = { __ModuleLoader__: { load: (e) => { captured.entry = e } } }
globalThis.document = {
  createElement: () => ({ setAttribute() {}, style: {} }),
  head: { appendChild() {}, removeChild() {} },
}
Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'zh-CN' }, configurable: true, writable: true,
})

await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`)

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

const React = makeReact()
const plugin = captured.entry.factory((n) => {
  if (n === 'react') return React
  throw new Error(`unexpected require ${n}`)
})

let Panel = null
plugin.apply({
  slots: {
    inject(_k, cb) { cb() },
    register(desc, component) {
      if (desc.name === 'main') Panel = component
      return () => {}
    },
  },
})

// ---------- 准备多产品线数据 ----------
process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'trade-lead-render2-'))
const { TradeLeadService } = await import('../lib/service.js')
const { resolveConfig } = await import('../lib/config.js')

const home = process.env.DSH_HOME
const service = new TradeLeadService(resolveConfig({}))
service.store.root = home
service.store.file = join(home, 'state.json')
service.store.state = null
service.store.mtimeMs = 0

const ssd = await service.createBatch({ name: 'SSD 批', productLine: 'SATA-SSD', country: '马来西亚' })
const dimm = await service.createBatch({ name: 'RDIMM 批', productLine: 'RDIMM', country: '印度' })

await service.importRows(ssd.id, [{
  name: 'Aurora Storage', domain: 'aurora.example', hsCode: '85235111',
  description: 'SATA SOLID STATE DRIVE 2.5 INCH', shipmentCount: 12, daysSinceLastShipment: 30,
  supplierCount: 4, sourceUrl: 'https://example.com/a',
}])
await service.importRows(dimm.id, [{
  name: 'Dimm Buyer Pvt', domain: 'dimmbuyer.example', hsCode: '84733090',
  description: 'RDIMM DDR5 32GB SERVER MEMORY', shipmentCount: 9, daysSinceLastShipment: 25,
  supplierCount: 3,
}])
await service.scoreBatch()

const state = await service.state()
const aurora = Object.values(state.accounts).find((a) => a.name.includes('Aurora'))
await service.store.mutate((s) => {
  s.accounts[aurora.id].productionVerified = true
  s.accounts[aurora.id].entityNature = 'terminal'
})
await service.scoreBatch()

const contact = await service.upsertContact({
  accountId: aurora.id,
  name: 'Lim Wei Ming',
  title: 'Purchasing Manager',
  emails: ['weiming@aurora.example'],
  linkedin: 'https://linkedin.com/in/x',
  channel: 'official_site',
  sourceUrl: 'https://aurora.example/team',
  // 人工确认过这个人拍板：三态里只有 true 才让账户判定就绪
  isDecisionMaker: true,
})
await service.updateEmailVerification(contact.id, 'weiming@aurora.example', 'smtp_valid')

const overview = {
  ok: true,
  config: { activeProductLine: 'SATA-SSD', targets: resolveConfig({}).targets, staleness: {} },
  batches: await service.listBatches(),
  dashboard: await service.dashboard(),
  kpi: await service.kpi(),
}
const scorecard = { ok: true, ...(await service.scorecard()) }
const detail = {
  ok: true,
  ...(await service.accountDetail(aurora.id)),
  quality: await service.contactQuality(aurora.id),
}
const channels = { ok: true, ...service.contactChannels() }

const calls = []
globalThis.fetch = async (url) => {
  calls.push(url)
  let body
  if (url.startsWith('/trade-lead/overview')) body = overview
  else if (url.startsWith('/trade-lead/scorecard')) body = scorecard
  else if (url.startsWith('/trade-lead/account')) body = detail
  else if (url.startsWith('/trade-lead/contact-quality')) body = detail.quality
  else if (url.startsWith('/trade-lead/channels')) body = channels
  else body = { ok: false, error: 'unknown' }
  return { ok: true, status: 200, json: async () => body }
}

function renderTree(node, depth = 0) {
  if (depth > 200) throw new Error('渲染深度超限')
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((n) => renderTree(n, depth + 1)).join('')
  if (!node.$$el) return String(node)
  if (typeof node.type === 'function') {
    hooks.cursor = 0
    return renderTree(node.type({ ...node.props, children: node.children }), depth + 1)
  }
  return `${node.type}>${node.children.map((c) => renderTree(c, depth + 1)).join('')}`
}

await test('多产品线数据本身是对的', () => {
  assert.equal(overview.dashboard.total, 2)
  assert.ok(scorecard.rules['SATA-SSD'], '缺 SSD 规则')
  assert.ok(scorecard.rules.RDIMM, '缺 RDIMM 规则')
  assert.equal(Object.keys(scorecard.byLine).length, 2)
})

await test('四层池：A/B/C/D 四个池都在，且规则文案齐全', () => {
  for (const tier of ['A', 'B', 'C', 'D']) {
    assert.ok(Array.isArray(scorecard.pools[tier]), `缺 ${tier} 池`)
    assert.equal(typeof scorecard.counts[tier], 'number', `缺 ${tier} 池计数`)
    assert.ok(scorecard.rules['SATA-SSD'][tier], `缺 ${tier} 池的规则文案`)
  }
  // D 池是「不投入深挖」，语气上不能写成"已排除"——排除要人工走阶段机
  assert.ok(scorecard.rules['SATA-SSD'].D.includes('硬门槛'), 'D 池规则应写明硬门槛这一来源')
  assert.ok(!scorecard.rules['SATA-SSD'].D.includes('已排除'), 'D 池不等于已排除')
  // 待补证与待核要分开报：前者是材料没采回来，后者是属性要人去核实，动作不同
  assert.equal(typeof scorecard.rules['SATA-SSD'].needsEvidence, 'number', '按线统计缺待补证计数')
  assert.equal(typeof scorecard.byLine['SATA-SSD'].needsEvidence, 'number', 'byLine 缺待补证计数')
  // 规则文案与打分必须出自同一版：界面写着「A ≥ 75」而账户按版本里的 80 分层，
  // 用户会以为分数算错了。没有生效版本时这里是 null，表示配置文件兜底。
  assert.equal(typeof scorecard.rules['SATA-SSD'], 'object')
  assert.ok(
    'profileVersionId' in scorecard.rules['SATA-SSD'],
    '规则文案要标出出自哪一版',
  )
})

await test('四层池：池里账户数与 counts 一致，且每个账户都有落层理由', () => {
  let sum = 0
  for (const tier of ['A', 'B', 'C', 'D']) {
    assert.equal(scorecard.pools[tier].length, scorecard.counts[tier], `${tier} 池数与计数不一致`)
    sum += scorecard.pools[tier].length
    for (const account of scorecard.pools[tier]) {
      assert.equal(account.tier, tier, `${account.name} 放错了池`)
      assert.ok(account.tierReason && account.tierReason.length > 0, `${account.name} 缺落层理由`)
    }
  }
  assert.equal(sum, scorecard.total, '四个池加起来应等于总数，不能有账户落在池外')
})

await test('分层标签：D 层也有自己的配色，不会渲染成空样式', () => {
  // 四层配色写在样式表里，A/B/C/D 各一条；缺一条 D 池的标签就没有颜色
  for (const tier of ['A', 'B', 'C', 'D']) {
    assert.ok(src.includes(`.tl-tag[data-t="${tier}"]`), `样式表缺 ${tier} 层的标签配色`)
    assert.ok(src.includes(`.tl-pool[data-tier="${tier}"]`), `样式表缺 ${tier} 池的边框配色`)
  }
  assert.ok(src.includes('grid-template-columns:repeat(4,1fr)'), '四池布局应是四列')
})

await test('评分卡数据含按产品线分组信息', () => {
  const ssdRule = scorecard.rules['SATA-SSD']
  const dimmRule = scorecard.rules.RDIMM
  assert.ok(ssdRule.A.includes('画像分'))
  assert.ok(dimmRule.A.includes('画像分'))
  // 两条线阈值不同，所以规则文案里数字应该不一样（或至少结构正确）
  assert.ok(typeof ssdRule.label === 'string' && typeof dimmRule.label === 'string')
})

await test('关键人可信度数据完整', () => {
  const q = detail.quality
  assert.equal(q.ready, true, `应就绪，gaps: ${q.gaps.join('/')}`)
  assert.equal(q.missingEmail, false, '这个人的邮箱验证通过，不该标缺邮箱')
  const top = q.rows[0]
  assert.ok(top.quality.score >= 60)
  assert.equal(top.quality.label, 'high')
  assert.equal(top.quality.emailReady, true)
  assert.equal(top.quality.reachReady, true)
  // 触达通道要单独给出，界面才能显示「最强是哪个通道、值多少」
  assert.ok(Array.isArray(top.quality.topChannels) && top.quality.topChannels.length > 0, '缺 topChannels')
  // 最强通道是邮箱本身（`weiming@` 拼法与姓名对不上，按公司邮箱归类，但仍是最强）
  assert.ok(top.quality.topChannels[0].type.startsWith('email_'), '最强通道应是邮箱')
  assert.ok(top.quality.topChannels[0].strength > 0)
  assert.equal(top.emails[0].channelTrust, 0.9)
  for (const k of ['tagConfidence', 'channelTrust', 'verifyStrength', 'completeness', 'reach']) {
    assert.ok(k in top.quality.factors, `缺因子 ${k}`)
  }
  assert.ok(top.quality.reason.length > 0, '缺说明')
})

await test('账户汇总把能发信与能触达分开计数', () => {
  const summary = detail.account.contactSummary
  for (const k of ['whatsappCount', 'phoneCount', 'linkedinCount', 'socialCount', 'emailReadyCount', 'reachReadyCount']) {
    assert.equal(typeof summary[k], 'number', `汇总缺 ${k}`)
  }
  // 这个人只有一个 smtp_valid 的人名邮箱加一个 LinkedIn
  assert.equal(summary.emailReadyCount, 1)
  assert.equal(summary.linkedinCount, 1)
  assert.equal(summary.whatsappCount, 0)
})

await test('渠道清单数据可用于渲染', () => {
  assert.ok(channels.channels.length >= 5)
  const top = channels.channels[0]
  assert.ok(top.label && top.note && top.trust > 0)
  assert.equal(channels.waterfall[0], 'official_site')
})

await test('主面板能加载并渲染出两个批次的账户', async () => {
  hooks.states = []; hooks.cursor = 0; hooks.effects = []
  renderTree(React.createElement(Panel, {}))
  for (const fn of hooks.effects.slice()) { try { fn() } catch { /* 异步 */ } }
  await new Promise((r) => setTimeout(r, 30))
  hooks.cursor = 0; hooks.effects = []
  const out = renderTree(React.createElement(Panel, {}))
  assert.ok(out.includes('Aurora Storage'), '没渲染出 SSD 账户')
  assert.ok(out.includes('Dimm Buyer'), '没渲染出 RDIMM 账户')
})

// ===========================================================================
// 覆盖率与评估历史
//
// 抽屉组件不对外导出，所以这里守两件事：接口给的形状对，以及源码里确实
// 用上了这些字段。只断言数据不断言渲染的话，字段接好了但界面没画也照样通过。
// ===========================================================================

await test('档案接口带上覆盖率、未评估维度与评估历史', () => {
  assert.equal(typeof detail.coverage, 'number', '档案缺覆盖率')
  assert.ok(detail.coverage > 0 && detail.coverage <= 1, `覆盖率应在 0..1，实际 ${detail.coverage}`)
  assert.ok(Array.isArray(detail.unknownDims), '缺未评估维度清单')
  assert.ok(Array.isArray(detail.evalHistory) && detail.evalHistory.length > 0, '缺评估历史')
  const record = detail.evalHistory[detail.evalHistory.length - 1]
  assert.equal(record.tier, detail.account.tier)
  assert.equal(record.score, detail.account.fitScore)
  assert.equal(record.at, detail.account.evaluatedWith.at, '历史末条应与最近一次打分同源')
  assert.equal(record.engineVersion, detail.account.evaluatedWith.engineVersion)
  assert.ok(Array.isArray(record.gates) && record.gates.length === 7)
  assert.ok(Array.isArray(record.dims) && record.dims.length === 5)
})

await test('维度带上三态标记，缺数据的维度能被识别', () => {
  const parts = detail.account.fitDetail.parts
  assert.ok(parts.every((p) => typeof p.known === 'boolean'), '每个维度都要标是否已评估')
  assert.ok(parts.every((p) => typeof p.basisKey === 'string'), '每个维度都要标依据类型')
  // Aurora 补过生产属性与联系人，但城市、规模等仍有缺项，这个账户不该是满覆盖
  const unknown = parts.filter((p) => p.known === false)
  assert.ok(unknown.length > 0, '这个账户应有未评估维度')
  for (const part of unknown) {
    assert.equal(part.neutral, true, '未评估的维度要标中性分')
    assert.equal(part.basisKey, 'unknown_neutral')
  }
  // 归一化分只在有缺项时才有意义，且不能超过百分制
  assert.ok(detail.account.fitDetail.normalizedScore <= 100)
})

await test('面板源码确实用上了覆盖率与评估历史字段', () => {
  // 只查字段名出现，不查排版：排版是样式问题，字段没接上才是功能缺失
  for (const needle of ['coverageHint', 'normalizedScore', 'EvalHistoryPanel', 'dimUnknown']) {
    assert.ok(src.includes(needle), `client.js 缺 ${needle} 的渲染`)
  }
  // 中英两份字典都要有这个键，少一边会让另一种语言显示成键名
  for (const key of ['coverage', 'coverageHint', 'normalizedScore', 'evalHistory', 'avgCoverage']) {
    const hits = src.split(`        ${key}:`).length - 1
    assert.ok(hits >= 2, `文案键 ${key} 中英未齐，只出现 ${hits} 次`)
  }
})

await test('微调面板的门槛分区：策略可改、规则不可改、不可配的行标灰', () => {
  // 这一块只做源码级断言。整块面板要真渲染得先有 fetch 与环境，
  // 而这里要守的恰恰是「有没有把 gates 接上」这件事，源码断言足够。
  for (const needle of ['gatesTitle', 'gatesHint', 'gatePolicy', 'gatePolicyUnset', 'policies']) {
    assert.ok(src.includes(needle), `client.js 缺 ${needle} 的渲染`)
  }
  // 提交载荷必须带 gates，否则改了下拉框也不会上传。
  // 词典与门槛并列在同一份 patch 里：两者都会改分层，分开两处发会出现
  // 「预览按新词表算、保存只存了门槛」这种半生效状态。
  assert.match(
    src,
    /weights,\s*\n\s*tierThresholds: thresholds,\s*\n\s*gates: policies,\s*\n\s*dictionaries: \{/,
    '提交的 patch 里没有 gates 或 dictionaries，界面改了也发不上去',
  )
  // 不可配的门槛要显示一行说明，而不是给个能点但无效的下拉
  assert.ok(src.includes("t('gatePolicyNa')"), '不可配的门槛要有说明文案')
  // 中英两份字典都要有这几个键
  for (const key of ['gatesTitle', 'gatesHint', 'gatePolicy', 'gatePolicyNa', 'gateRulesFixed']) {
    const hits = src.split(`        ${key}:`).length - 1
    assert.ok(hits >= 2, `文案键 ${key} 中英未齐，只出现 ${hits} 次`)
  }
})

await test('微调面板的词典分区：五个词表可改、来源可辨、清空有提示', () => {
  // 六个文本域（品类词、白名单两栏、软件载体词、同行词、非生产主体词）
  for (const needle of ['dictTitle', 'dictHint', 'dictCategory', 'dictCodeInclude',
    'dictCodeExclude', 'dictSoftware', 'dictPeer', 'dictNonBusiness']) {
    assert.ok(src.includes(needle), `client.js 缺 ${needle} 的渲染`)
  }
  // 词表从版本读还是从配置文件读，必须能看出来：两种情况下「改了词表却没生效」
  // 的原因完全不同，界面上分不清就会一直怀疑改动丢了。
  assert.ok(src.includes('dictionariesFromVersion'), '缺「词表来自哪」的标记')
  assert.ok(src.includes("t('dictEmptyForbidden')"), '缺清空词表的提示')
  // 文本域按行切分，空行丢掉
  assert.match(src, /const splitWords = \(text\) => text\.split\('\\n'\)/, '词表没有按行切分')
  for (const key of ['dictTitle', 'dictHint', 'dictEmptyForbidden', 'dictFromVersion', 'dictFromConfig']) {
    const hits = src.split(`        ${key}:`).length - 1
    assert.ok(hits >= 2, `文案键 ${key} 中英未齐，只出现 ${hits} 次`)
  }
})

await test('微调面板的关键人策略分区：五态顺序与排序依据可见', () => {
  for (const needle of ['roleTitle', 'roleHint', 'roleNature', 'rolePriorityOrder', 'NATURE_ORDER']) {
    assert.ok(src.includes(needle), `client.js 缺 ${needle} 的渲染`)
  }
  // 五态固定顺序，不按对象键序：键序是配置文件的书写顺序，改一次配置就换一遍列顺序
  assert.match(src, /const NATURE_ORDER = \['terminal', 'channel_a', 'channel_b', 'trader', 'unknown'\]/,
    '主体性质五态没有固定顺序')
  for (const key of ['roleTitle', 'roleHint', 'rolePriorityOrder']) {
    const hits = src.split(`        ${key}:`).length - 1
    assert.ok(hits >= 2, `文案键 ${key} 中英未齐，只出现 ${hits} 次`)
  }
})

await rm(home, { recursive: true, force: true })

const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
