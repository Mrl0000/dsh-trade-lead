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
      // 惰性初始化：面板用 useState(readStoredBatchId) 从 localStorage 取上次批次，
      // 这里不调用它就会把函数本身当值存进去。
      if (!(i in hooks.states)) hooks.states[i] = typeof initial === 'function' ? initial() : initial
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
// 镜像宽度要读写 localStorage，拖动条要挂 window 上的指针监听，
// 这里给最小可用替身：存储用 Map，监听只记名字，不真的派发。
const store = new Map()
const listeners = []
globalThis.window = {
  __ModuleLoader__: { load: (e) => { captured.entry = e } },
  localStorage: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)) },
    removeItem: (k) => { store.delete(k) },
  },
  addEventListener: (t) => { listeners.push(t) },
  removeEventListener: (t) => { const i = listeners.indexOf(t); if (i >= 0) listeners.splice(i, 1) },
}
globalThis.document = {
  createElement: () => ({ setAttribute() {}, style: {} }),
  head: { appendChild() {}, removeChild() {} },
  body: { style: {} },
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

// ===========================================================================
// 会话镜像
//
// 镜像渲染的是 DSH 自己的会话，插件只负责在面板右侧给它一格确定高度的容器。
// 这里守三件事：入口拿到了才画图标、收起时不挂载、打开时的入参完全对齐
// 原生对话用的那一套（variant/phase/hero 三个值错一个，出来的就不是会话正文）。
// ===========================================================================

// Panel 里 useState 的声明顺序：tab、batchId、overview、error、openAccountId、
// tick、refreshedAt、refreshing、mirrorOpen。mirrorOpen 是第 9 个。
const MIRROR_INDEX = 8

// renderTree 只输出标签与文字，拿不到 aria-label 这类属性，所以这里另建一次
// 元素遍历，专门取按钮属性。
function collect(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (Array.isArray(node)) { for (const n of node) collect(n, out); return out }
  if (typeof node !== 'object' || !node.$$el) return out
  out.push(node)
  if (typeof node.type === 'function') {
    hooks.cursor = 0
    collect(node.type({ ...node.props, children: node.children }), out)
  } else {
    for (const c of node.children) collect(c, out)
  }
  return out
}

function renderWithMirror(mirrorOpen, sink) {
  hooks.states = []
  hooks.cursor = 0
  hooks.effects = []
  hooks.states[MIRROR_INDEX] = mirrorOpen
  // 两遍渲染：一遍出文字，一遍取元素属性。两遍各自带 sink，
  // 否则第二遍会把第一遍的调用计数叠加，次数断言就永远对不上。
  const make = (target) => React.createElement(Panel, {
    renderFactorySlot(name, inputProps, options) {
      target.push({ name, inputProps, options })
      return 'MIRROR-BODY'
    },
  })
  const text = renderTree(make(sink))
  hooks.states = []
  hooks.cursor = 0
  hooks.effects = []
  hooks.states[MIRROR_INDEX] = mirrorOpen
  const attributeCalls = []
  const elements = collect(make(attributeCalls))
  return { text, elements }
}

await test('会话镜像：入口没给 renderFactorySlot 时不出图标，也不报错', () => {
  hooks.states = []; hooks.cursor = 0; hooks.effects = []
  const tree = React.createElement(Panel, {})
  const out = renderTree(tree)
  const labels = collect(tree).map((el) => el.props['aria-label']).filter(Boolean)
  assert.ok(!out.includes('MIRROR-BODY'), '没有入口却渲染了镜像')
  assert.ok(!labels.includes('会话'), '没有入口却画了会话图标')
  // 原有四个页签照常渲染
  for (const label of ['流水线看板', '画像评分卡', '线索池', '操作台']) {
    assert.ok(out.includes(label), `单栏布局被改坏了，缺 ${label}`)
  }
})

await test('会话镜像：收起时不调用 renderFactorySlot，图标还在', () => {
  const calls = []
  const { elements } = renderWithMirror(false, calls)
  const buttons = elements.filter((el) => el.props['aria-label'])
  assert.equal(calls.length, 0, '收起状态不该渲染镜像')
  const toggle = buttons.find((el) => el.props['aria-label'] === '会话')
  assert.ok(toggle, '收起时右上角缺会话图标')
  assert.equal(toggle.props['aria-pressed'], 'false', '收起状态没写进 aria-pressed')
  // className 不在文字输出里，直接看元素
  const hasMirrorBox = elements.some((el) => String(el.props.className || '').includes('tl-mirror'))
  assert.ok(!hasMirrorBox, '收起时不该留下镜像栏空盒子')
})

await test('会话镜像：打开时入参对齐原生对话，局部 slot 也照抄', () => {
  const calls = []
  const { elements, text } = renderWithMirror(true, calls)
  assert.equal(calls.length, 1, `renderFactorySlot 调用次数应为 1，实际 ${calls.length}`)
  const [call] = calls
  assert.equal(call.name, 'conversation.content', '镜像渲染的不是会话工厂')
  // 三个值缺一不可：embedded 决定宽度轴随容器走，hero:false 才不显示首页，
  // phase 固定 active 才能拿到会话正文
  assert.equal(call.inputProps.variant, 'embedded')
  assert.equal(call.inputProps.phase, 'active')
  assert.equal(call.inputProps.hero, false)
  assert.equal(typeof call.inputProps.onWorkspaceSelected, 'function')
  // 原生对话先例都显式给了 views，这里也照抄，免得落到默认值上行为漂移
  assert.equal(typeof call.options.slots.views, 'function')
  // 局部 slot 拿到的是 conversation.session + chat，与右栏原生 pane 一致
  const viewProps = { renderSlot: (key, owner) => `${key}|${owner.view}` }
  assert.equal(call.options.slots.views(viewProps), 'conversation.session|chat')
  // 打开态要有收起按钮，且镜像正文真的进了渲染树
  const labels = elements.map((el) => el.props['aria-label']).filter(Boolean)
  assert.ok(labels.includes('收起会话'), '镜像栏缺收起按钮')
  assert.ok(text.includes('MIRROR-BODY'), '镜像正文没进渲染树')
  const hasBody = elements.some((el) => String(el.props.className || '').includes('tl-mirror-body'))
  assert.ok(hasBody, '镜像缺容器，正文会塌成 0 高')
})

await test('会话镜像：容器样式给足高度，左列不被挤', () => {
  // conversation.content 外层是 display:contents 不产盒子，它自己的 root 是
  // height:100%，所以镜像那一格必须显式带 min-height:0 + flex 链，否则空白。
  assert.match(src, /\.tl-mirror \{[^}]*min-height:0/, '.tl-mirror 缺 min-height:0')
  assert.match(src, /\.tl-mirror-body \{[^}]*display:flex/, '.tl-mirror-body 不是 flex 列，会话正文拿不到高度')
  assert.match(src, /\.tl-mirror-body \{[^}]*flex:1 1 auto/, '.tl-mirror-body 缺 flex')
  assert.match(src, /\.tl-mirror-body \{[^}]*min-height:0/, '.tl-mirror-body 缺 min-height:0')
  assert.match(src, /\.tl-col \{[^}]*flex:1 1 auto/, '.tl-col 不占满剩余宽度')
  // 镜像宽度走 CSS 变量，默认 420：不能回到 clamp 百分比（宽度会随内容高度反复跳），
  // 也不能漏掉上下限（拖到 0 或吃掉整个面板）
  assert.match(src, /\.tl-mirror \{[^}]*width:var\(--tl-mirror-w, 420px\)/, '镜像宽度没走变量或默认值丢了')
  assert.ok(!/\.tl-mirror \{[^}]*width:clamp\(/.test(src), '镜像宽度又回到随内容变化的写法')
  assert.match(src, /\.tl-mirror \{[^}]*max-width:min\(840px/, '镜像缺两倍默认宽度的上限')
  assert.match(src, /\.tl-mirror \{[^}]*calc\(100% - 360px\)/, '镜像没给左列留最小宽度')
  // 拖动条与三段宽度常量
  assert.match(src, /const MIRROR_W_DEFAULT = 420/, '缺默认宽度常量')
  assert.match(src, /const MIRROR_W_MIN = 320/, '缺最小宽度常量')
  assert.match(src, /const MIRROR_W_MAX = 840/, '缺最大宽度常量')
  assert.match(src, /const MIRROR_LEFT_MIN = 360/, '缺左列最小宽度常量')
  assert.match(src, /\.tl-split \{[^}]*cursor:col-resize/, '缺拖动条样式')
  assert.match(src, /\.tl-split \{[^}]*touch-action:none/, '拖动条没禁掉触屏滚动抢占')
})

await test('会话镜像：宽度可拖、有上下限、拖完落盘并能读回', () => {
  // 拖动条必须在打开态渲染，且在镜像栏左边（先于镜像节点）
  const calls = []
  const { elements } = renderWithMirror(true, calls)
  const splitAt = elements.findIndex((el) => el.props['data-mirror-split'] === 'true')
  const mirrorAt = elements.findIndex((el) => el.props['data-mirror'] === 'open')
  assert.ok(splitAt >= 0, '打开态没有拖动条')
  assert.ok(mirrorAt >= 0, '打开态没有镜像栏')
  assert.ok(splitAt < mirrorAt, '拖动条应该在镜像栏左侧')
  const split = elements[splitAt]
  assert.equal(split.props.role, 'separator')
  assert.equal(split.props['aria-orientation'], 'vertical')
  assert.equal(split.props.tabIndex, 0, '拖动条要能用键盘聚焦')
  assert.equal(typeof split.props.onPointerDown, 'function', '拖动条没有按下处理')
  assert.equal(typeof split.props.onDoubleClick, 'function', '拖动条没有双击复位')
  assert.equal(typeof split.props.onKeyDown, 'function', '拖动条没有键盘调整')
  assert.equal(split.props['aria-valuemin'], 320)
  assert.equal(split.props['aria-valuemax'], 840)
  // 收起态不渲染拖动条，免得留一条能拖却没东西可拖的竖线
  const closed = renderWithMirror(false, [])
  assert.ok(!closed.elements.some((el) => el.props['data-mirror-split'] === 'true'), '收起时不该留拖动条')
  // 宽度要在本插件名下的键里，不碰全局布局
  assert.match(src, /const MIRROR_W_KEY = 'dsh-trade-lead:mirrorWidth'/, '宽度键没有插件前缀')
  // 读回时夹紧：越界或非法值退回默认，不能让脏数据把面板撑坏
  assert.match(src, /function readMirrorWidth\(\)/, '缺读回函数')
  assert.match(src, /Math\.min\(MIRROR_W_MAX, Math\.max\(MIRROR_W_MIN/, '读回没有夹紧到上下限')
  assert.match(src, /function writeMirrorWidth\(/, '缺落盘函数')
  // 拖动帧只改变量，不走 state：拖动里若 setState，每帧都会重渲染整张账户表。
  // 松手才回写 state，否则面板下次因别的原因重渲染时会把旧宽度盖回去。
  assert.match(src, /useState\(readMirrorWidth\)/, '宽度初值没有从存储读')
  const moveBody = src.slice(src.indexOf('const move = (e) =>'), src.indexOf('const done = ()'))
  assert.ok(moveBody.includes('applyMirrorW'), '拖动帧没有改宽度')
  assert.ok(!moveBody.includes('setMirrorW'), '拖动帧里 setState，每帧都会重渲染整张表')
  const doneBody = src.slice(src.indexOf('const done = () =>'), src.indexOf('window.addEventListener(\'pointermove\', move)'))
  assert.ok(doneBody.includes('setMirrorW'), '松手没有回写 state，旧宽度会把新宽度盖回去')
  assert.match(src, /style: \{ '--tl-mirror-w': `\$\{mirrorW\}px` \}/, '根节点没把宽度写进变量')
})

await test('会话镜像：入参与局部 slot 是稳定引用，面板重渲染不重建会话树', () => {
  // 每次渲染新建 inputProps / slots 对象，FactoryOutlet 收到的引用每帧都变，
  // 整棵会话树跟着重跑。这里连开两次，比较两次拿到的引用必须是同一个。
  const first = []
  const second = []
  renderWithMirror(true, first)
  renderWithMirror(true, second)
  assert.equal(first.length, 1)
  assert.equal(second.length, 1)
  assert.equal(first[0].inputProps, second[0].inputProps, 'inputProps 每次渲染都是新对象')
  assert.equal(first[0].options, second[0].options, 'slots 每次渲染都是新对象')
  // 镜像元素本身也要被 memo 住，否则面板状态一变就整棵子树重跑
  assert.match(src, /const mirrorColumn = useMemo\(/, '镜像元素没有用 useMemo 固定')
})

await rm(home, { recursive: true, force: true })

const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
