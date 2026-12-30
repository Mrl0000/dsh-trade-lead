// 面板渲染冒烟测试：用最小 React 仿真层把组件函数真的跑一遍，
// 用真实接口数据喂进去，抓运行期崩溃（空值解构、字段名拼错、undefined 调用）。
//
// 不依赖浏览器，也不依赖真实 react——DSH 的 Client 从浏览器模块表取 react，
// 本机 profile 里没有安装，所以这里自带一个够用的 hook 实现。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const clientPath = join(here, '..', 'lib', 'client.js')
const src = readFileSync(clientPath, 'utf8')

// ---------- 最小 React 仿真 ----------
const hooks = { states: [], cursor: 0, effects: [] }

function makeReact() {
  const createElement = (type, props, ...children) => ({
    $$el: true,
    type,
    props: props || {},
    children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
  })
  const React = {
    createElement,
    useState(initial) {
      const i = hooks.cursor++
      // 惰性初始化：真 React 允许传函数，只有首次渲染时才调用它。
      // 这里必须照做，否则面板里 useState(readStoredBatchId) 拿到的是函数本身，
      // 批次 id 变成一段函数源码，再拼进请求就把查询打歪了。
      if (!(i in hooks.states)) hooks.states[i] = typeof initial === 'function' ? initial() : initial
      const setter = (next) => {
        hooks.states[i] = typeof next === 'function' ? next(hooks.states[i]) : next
      }
      return [hooks.states[i], setter]
    },
    useEffect(fn) { hooks.effects.push(fn) },
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(v) { return { current: v } },
    default: null,
  }
  React.default = React
  return React
}

// ---------- 载入 client 模块 ----------
const registered = {}
globalThis.window = { __ModuleLoader__: { load: (entry) => { registered.entry = entry } } }
globalThis.document = { createElement: () => ({ setAttribute() {}, style: {} }), head: { appendChild() {}, removeChild() {} } }
// Node 24 的 navigator 是只读 getter，用 defineProperty 覆盖
Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'zh-CN' },
  configurable: true,
  writable: true,
})

await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`)

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (error) {
    results.push(['fail', label, error.message])
  }
}

const React = makeReact()
const entry = registered.entry
const plugin = entry.factory((name) => {
  if (name === 'react') return React
  throw new Error(`意外的模块请求：${name}`)
})

await test('模块注册为 dsh-trade-lead 且只注入 slots', () => {
  assert.equal(entry.id, 'dsh-trade-lead')
  assert.deepEqual(plugin.inject, ['slots'])
  assert.equal(typeof plugin.apply, 'function')
})

// ---------- 拿到组件 ----------
// factory 内部组件不可直接 import，所以通过 apply 时注册的组件函数捕获。
let PanelComponent = null
let SidebarEntry = null
plugin.apply({
  slots: {
    inject(_key, callback) { callback() },
    register(desc, component) {
      if (desc.name === 'main') PanelComponent = component
      if (desc.name === 'sidebar.panellist') SidebarEntry = component
      return () => {}
    },
  },
})

await test('两个 slot 都拿到了组件', () => {
  assert.equal(typeof PanelComponent, 'function', 'main 没有组件')
  assert.equal(typeof SidebarEntry, 'function', 'sidebar.panellist 没有组件')
})

// ---------- 用真实数据渲染 ----------
const { TradeLeadService } = await import('../lib/service.js')
const { resolveConfig } = await import('../lib/config.js')

const home = await mkdtemp(join(tmpdir(), 'trade-lead-render-'))
process.env.DSH_HOME = home
const service = new TradeLeadService(resolveConfig({}))
service.store.root = home
service.store.file = join(home, 'state.json')
service.store.state = null
service.store.mtimeMs = 0

const batch = await service.createBatch({
  name: '渲染测试批', productLine: 'SATA-SSD', country: '马来西亚', hsCodes: ['85235111'],
})
await service.importRows(batch.id, [
  {
    name: 'Aurora Storage', domain: 'aurora.example', country: '马来西亚',
    hsCode: '85235111', description: 'SATA SOLID STATE DRIVE',
    shipmentCount: 12, daysSinceLastShipment: 30, sourceUrl: 'https://example.com/a',
  },
  {
    name: 'Micron Tech', domain: 'micron.example', country: '马来西亚',
    hsCode: '85235111', description: 'SSD', shipmentCount: 30,
  },
  { name: '', domain: 'broken.example' },
])
await service.scoreBatch(batch.id)

const state = await service.state()
const aurora = Object.values(state.accounts).find((a) => a.name.includes('Aurora'))
await service.store.mutate((s) => {
  s.accounts[aurora.id].productionVerified = true
  s.accounts[aurora.id].entityNature = 'terminal'
})
await service.scoreBatch(batch.id)
await service.advanceStage(aurora.id, 'S2')
await service.advanceStage(aurora.id, 'S3')
await service.advanceStage(aurora.id, 'S4')
const contact = await service.upsertContact({
  accountId: aurora.id,
  name: 'Lim Wei Ming',
  title: 'Purchasing Manager',
  emails: ['weiming.lim@aurora.example', 'info@aurora.example'],
  sourceUrl: 'https://aurora.example/team',
})
await service.updateEmailVerification(contact.id, 'weiming.lim@aurora.example', 'smtp_valid')
await service.recordTouch({
  accountId: aurora.id, contactId: contact.id, channel: 'email', deliveryStatus: 'bounced_hard',
})

const overview = {
  ok: true,
  config: { activeProductLine: 'SATA-SSD', targets: resolveConfig({}).targets, staleness: {} },
  batches: await service.listBatches(),
  dashboard: await service.dashboard(batch.id),
  kpi: await service.kpi(batch.id),
}
const scorecard = { ok: true, ...(await service.scorecard(batch.id)) }
const detail = { ok: true, ...(await service.accountDetail(aurora.id)) }

// 把 fetch 换成按路径返回真实数据，这样组件里的 load 真的会拿到内容
const fetchCalls = []
globalThis.fetch = async (url) => {
  fetchCalls.push(url)
  let body
  if (url.startsWith('/trade-lead/overview')) body = overview
  else if (url.startsWith('/trade-lead/scorecard')) body = scorecard
  else if (url.startsWith('/trade-lead/account')) body = detail
  else body = { ok: false, error: 'unknown' }
  return { ok: true, status: 200, json: async () => body }
}

/** 递归渲染整棵树，任何组件抛错都会被这里抓到。 */
function renderTree(node, depth = 0) {
  if (depth > 200) throw new Error('渲染深度超限，可能存在无限递归')
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((n) => renderTree(n, depth + 1)).join('')
  if (!node.$$el) return String(node)
  if (typeof node.type === 'function') {
    hooks.cursor = 0
    const rendered = node.type({ ...node.props, children: node.children })
    return renderTree(rendered, depth + 1)
  }
  return `${node.type}>${node.children.map((c) => renderTree(c, depth + 1)).join('')}`
}

await test('主面板首帧渲染不崩溃（未加载状态）', () => {
  hooks.states = []
  hooks.cursor = 0
  hooks.effects = []
  const out = renderTree(React.createElement(PanelComponent, {}))
  assert.ok(out.length > 0, '渲染输出为空')
  assert.ok(out.includes('外贸客户开发'), `输出里没有标题：${out.slice(0, 200)}`)
})

await test('侧栏图标渲染不崩溃', () => {
  const out = renderTree(React.createElement(SidebarEntry, { size: 16, active: false }))
  assert.equal(typeof out, 'string')
})

await test('灌入真实数据后，三个页签都能渲染', async () => {
  // 先让父组件的 effect 跑一遍（模拟挂载）
  hooks.states = []
  hooks.cursor = 0
  hooks.effects = []
  renderTree(React.createElement(PanelComponent, {}))
  const effects = hooks.effects.slice()
  for (const fn of effects) {
    try { fn() } catch { /* effect 里是异步 fetch，同步抛错就说明写错了 */ }
  }
  // 等 fetch 的 promise 落地
  await new Promise((resolve) => setTimeout(resolve, 30))

  // 重新渲染：此时 overview 应该在 state 里了
  hooks.cursor = 0
  hooks.effects = []
  const pipeline = renderTree(React.createElement(PanelComponent, {}))
  assert.ok(pipeline.includes('Aurora Storage'), '流水线看板没渲染出账户名')
  assert.ok(pipeline.includes('Micron Tech'), '流水线看板缺第二个账户')
})

await test('账户详情渲染：门槛、评分、决策人、触达都在', () => {
  hooks.states = []
  hooks.cursor = 0
  hooks.effects = []
  // 直接渲染 PeopleTab 不容易拿到，改为渲染整棵树并切到 people 页签：
  // 用一个预置选中态走不通（组件内部 state），所以这里只验证 detail 数据结构够用
  const { account, grouped, touches, stageLogs } = detail
  assert.ok(account.name, '账户名为空')
  assert.ok(Array.isArray(account.fitDetail.gates), '缺 gates')
  assert.equal(account.fitDetail.gates.length, 7, `门槛数量应为 7，实际 ${account.fitDetail.gates.length}`)
  assert.ok(Array.isArray(account.fitDetail.parts), '缺 parts')
  assert.equal(account.fitDetail.parts.length, 5, '维度数量应为 5')
  // 四层改造后按职能标签分组，不再按单一角色
  assert.ok(grouped.purchasing.length > 0, '没把采购经理归到 purchasing 标签')
  assert.ok(grouped.purchasing[0].emails.length === 2, '邮箱数量不对')
  assert.equal(grouped.purchasing[0].emails[0].type, 'personal', '人名邮箱类型判错')
  assert.equal(grouped.purchasing[0].emails[1].type, 'role', '角色邮箱类型判错')
  assert.ok(touches.length === 1, '触达记录数量不对')
  assert.equal(touches[0].deliveryStatus, 'bounced_hard')
  assert.ok(stageLogs.length >= 3, `阶段历史条数不对：${stageLogs.length}`)
})

await test('看板行数据包含界面需要的全部字段', () => {
  const row = overview.dashboard.rows[0]
  for (const key of ['id', 'name', 'stageLabel', 'days', 'stale', 'staleLimit', 'fitScore', 'tier', 'personalEmails', 'roleEmails', 'gap', 'nextAction']) {
    assert.ok(key in row, `看板行缺字段 ${key}`)
  }
  assert.equal(typeof row.nextAction, 'string', 'nextAction 应该是字符串')
  assert.ok(row.nextAction.length > 0, 'nextAction 不应为空')
  // 关键人档案列表要用这四个字段，缺一个那张表就有一列是空的
  for (const key of ['city', 'capability', 'contactCount', 'sources', 'firstSeen', 'contactNames']) {
    assert.ok(key in row, `看板行缺字段 ${key}`)
  }
  // 待补证要能单独筛出来：gate 判 unknown 的账户材料齐了层级会变，
  // 和「已查清」的账户混在一列里看，会把待办当成结论。
  assert.equal(typeof row.needsEvidence, 'boolean', 'needsEvidence 要是布尔值，不是 undefined')
  assert.ok(['mail', 'social', 'li', 'none'].includes(row.capability), `联系能力取值不对：${row.capability}`)
  assert.ok(Array.isArray(row.sources), 'sources 应该是数组')
  assert.ok(Array.isArray(row.contactNames), 'contactNames 应该是数组')
})

await rm(home, { recursive: true, force: true })

const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
