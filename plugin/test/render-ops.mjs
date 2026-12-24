// 操作台渲染：用假 React 跑真实 client.js，把「操作台」页签渲染出来，验证清单、归档区、下拉与恢复流程。
// 假 React 必须按「组件位置」分别存 hook 槽，否则面板与页签的状态会互相覆盖。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8')

const store = new Map()
const stack = []
let current = null
let pendingEffects = []

const makeReact = () => {
  const createElement = (type, props, ...children) => ({
    $$el: true, type, props: props || {},
    children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
  })
  const React = {
    createElement,
    useState(initial) {
      const slot = current
      const i = slot.cursor++
      if (!(i in slot.values)) slot.values[i] = typeof initial === 'function' ? initial() : initial
      return [slot.values[i], (next) => {
        slot.values[i] = typeof next === 'function' ? next(slot.values[i]) : next
      }]
    },
    useEffect(fn) { pendingEffects.push(fn) },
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
  addEventListener() {}, removeEventListener() {},
}
Object.defineProperty(globalThis, 'navigator', { value: { language: 'zh-CN' }, configurable: true, writable: true })

await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`)
const React = makeReact()
const plugin = captured.entry.factory((n) => { if (n === 'react') return React; throw new Error(n) })
let Panel = null
plugin.apply({ slots: { inject(_k, cb) { cb() }, register(d, c) { if (d.name === 'main') Panel = c; return () => {} } } })

// ---------- 真数据：临时库建两个批次，导行、打分，再归档一个 ----------
process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'trade-lead-opsrender-'))
const { TradeLeadService } = await import('../lib/service.js')
const { resolveConfig } = await import('../lib/config.js')
const { buildOperations } = await import('../lib/operations.js')

const home = process.env.DSH_HOME
const service = new TradeLeadService(resolveConfig({}))
service.store.root = home
service.store.file = join(home, 'state.json')
service.store.state = null
service.store.mtimeMs = 0

const keep = await service.createBatch({ name: '保留批', productLine: 'SATA-SSD', country: '越南' })
const gone = await service.createBatch({ name: '归档批', productLine: 'SATA-SSD', country: '越南' })
await service.importRows(keep.id, [{
  name: 'Aurora Storage', domain: 'aurora.example', hsCode: '85235111',
  description: 'SATA SOLID STATE DRIVE 2.5 INCH', shipmentCount: 12, daysSinceLastShipment: 30,
}])
await service.scoreBatch()
await service.archiveBatch(gone.id, '测试批次')

const calls = []
globalThis.fetch = async (url, init) => {
  calls.push({ url, init })
  let body
  if (url.startsWith('/trade-lead/overview')) {
    body = {
      ok: true,
      config: { activeProductLine: 'SATA-SSD', targets: resolveConfig({}).targets, staleness: {} },
      batches: await service.listBatches(),
      dashboard: await service.dashboard(),
      kpi: await service.kpi(),
    }
  } else if (url.startsWith('/trade-lead/operations')) {
    body = { ok: true, ...buildOperations(await service.operationContext()) }
  } else if (url.startsWith('/trade-lead/clean')) {
    body = { ok: true, report: { scanned: 1, excluded: [], kept: 1 } }
  } else if (url.startsWith('/trade-lead/batch-unarchive')) {
    body = { ok: true, result: await service.unarchiveBatch(JSON.parse(init.body).batchId) }
  } else {
    body = { ok: true, result: {} }
  }
  return { ok: true, status: 200, json: async () => body }
}

const renderTree = (node, depth = 0) => {
  if (depth > 300) throw new Error('渲染深度超限')
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((n) => renderTree(n, depth + 1)).join('')
  if (!node.$$el) return String(node)
  if (typeof node.type === 'function') {
    stack.push(node.type.name || `anon${stack.length}`)
    const key = stack.join('>')
    let slot = store.get(key)
    if (!slot) { slot = { values: [], cursor: 0 }; store.set(key, slot) }
    slot.cursor = 0
    const previous = current
    current = slot
    let rendered
    try {
      rendered = node.type({ ...node.props, children: node.children })
    } finally {
      current = previous
      stack.pop()
    }
    return renderTree(rendered, depth + 1)
  }
  const attrs = Object.entries(node.props || {})
    .filter(([k]) => k !== 'children')
    .map(([k, v]) => `${k}=${typeof v === 'function' ? 'fn' : JSON.stringify(v)}`)
    .join(' ')
  return `<${node.type} ${attrs}>${node.children.map((c) => renderTree(c, depth + 1)).join('')}</${node.type}>`
}

const settle = async () => {
  for (let round = 0; round < 4; round += 1) {
    pendingEffects = []
    renderTree(React.createElement(Panel, {}))
    const batch = pendingEffects
    pendingEffects = []
    for (const fn of batch) { try { fn() } catch { /* 异步失败忽略 */ } }
    await new Promise((r) => setTimeout(r, 30))
  }
  pendingEffects = []
  return renderTree(React.createElement(Panel, {}))
}

const findButtons = (html) => [...html.matchAll(/>([^<>]*)<\/button>/g)].map((m) => m[1])

const clickLabel = async (label) => {
  pendingEffects = []
  const tree = React.createElement(Panel, {})
  let target = null
  const walk = (node) => {
    if (!node || typeof node !== 'object' || target) return
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node.type === 'button' && node.children.map(String).join('') === label) { target = node; return }
    for (const c of node.children || []) walk(c)
  }
  // 先渲染一遍拿到带状态的真实树，再点
  const rendered = (() => {
    const probe = renderTree(tree)
    return probe
  })()
  assert.ok(rendered, '渲染为空')
  const tree2 = React.createElement(Panel, {})
  const findIn = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(findIn); return }
    if (target) return
    if (node.type === 'button' && node.children.map(String).join('') === label) { target = node; return }
    if (typeof node.type === 'function') {
      stack.push(node.type.name || `anon${stack.length}`)
      const key = stack.join('>')
      let slot = store.get(key)
      if (!slot) { slot = { values: [], cursor: 0 }; store.set(key, slot) }
      slot.cursor = 0
      const previous = current
      current = slot
      let inner
      try { inner = node.type({ ...node.props, children: node.children }) } finally { current = previous; stack.pop() }
      findIn(inner)
      return
    }
    for (const c of node.children || []) findIn(c)
  }
  findIn(tree2)
  assert.ok(target, `找不到按钮 ${label}（现有按钮：${findButtons(renderTree(React.createElement(Panel, {}))).join(' / ')}）`)
  target.props.onClick()
  return settle()
}

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

let html = await settle()

await test('四个页签都在', () => {
  for (const label of ['流水线看板', '画像评分卡', '关键人档案', '操作台']) {
    assert.ok(html.includes(label), `缺页签 ${label}`)
  }
})

html = await clickLabel('操作台')

await test('操作台渲染出批次分组的操作', () => {
  for (const title of ['新建批次', '归档批次', '恢复批次']) {
    assert.ok(html.includes(title), `缺操作 ${title}（现有按钮：${findButtons(html).join(' / ')}）`)
  }
})

await test('五个分组按钮都在', () => {
  const buttons = findButtons(html)
  for (const groupLabel of ['批次', '数据', '账户', '联系人', '采集']) {
    assert.ok(buttons.includes(groupLabel), `缺分组 ${groupLabel}（现有：${buttons.join(' / ')}）`)
  }
})

await test('已归档区显示计数', () => {
  assert.ok(html.includes('已归档批次（1）'), '归档计数不对')
})

await test('归档批次不出现在任何常规下拉，只出现在恢复处', () => {
  // 顶部筛选是常规下拉，归档批次要藏；操作台里的「恢复批次」才列归档批次。
  const bar = html.slice(0, html.indexOf('tl-tabs'))
  assert.ok(bar.includes(keep.id), '顶部没渲染出未归档批次')
  assert.ok(!bar.includes(gone.id), '已归档批次不该出现在顶部筛选里')

  const opsHtml = html.slice(html.indexOf('tl-tabs'))
  const at = opsHtml.indexOf('归档批次')
  const next = opsHtml.indexOf('恢复批次', at)
  const picker = opsHtml.slice(at, next > at ? next : at + 2000)
  assert.ok(picker.includes(keep.id), '归档操作的下拉没取到未归档批次')
  assert.ok(!picker.includes(gone.id), '归档操作的下拉不该出现已归档批次')
})

await test('恢复批次的下拉来源是已归档批次', () => {
  const at = html.indexOf('恢复批次')
  const segment = html.slice(at, at + 4000)
  assert.ok(segment.includes(gone.id), '恢复下拉里没有已归档批次')
})

html = await clickLabel('数据')

await test('数据分组有清洗与打分', () => {
  assert.ok(html.includes('清洗'), '缺清洗')
  assert.ok(html.includes('打分分层'), '缺打分')
})

await test('打分下拉有真的批次选项', () => {
  const at = html.indexOf('打分分层')
  const segment = html.slice(at, at + 2500)
  assert.ok(segment.includes(keep.id), '打分下拉没取到批次')
})

await test('清洗的预览开关默认打开', () => {
  const at = html.indexOf('清洗')
  const segment = html.slice(at, at + 2500)
  assert.ok(/type="checkbox" checked=true/.test(segment),
    `清洗预览默认值不对：${(segment.match(/<input[^>]*type="checkbox"[^>]*>/) || ['没找到勾选框'])[0]}`)
})

html = await clickLabel('已归档批次（1）')

await test('点开归档区列出归档批次并给恢复按钮', () => {
  assert.ok(html.includes(gone.id), '归档区里没有归档批次')
  assert.ok(findButtons(html).includes('恢复批次'), '归档区没有恢复按钮')
})

await test('点恢复会真的调后端，恢复后不再归档', async () => {
  const before = calls.filter((c) => c.url.startsWith('/trade-lead/batch-unarchive')).length
  pendingEffects = []
  const tree = React.createElement(Panel, {})
  let target = null
  const findIn = (node) => {
    if (!node || typeof node !== 'object' || target) return
    if (Array.isArray(node)) { node.forEach(findIn); return }
    if (node.type === 'button' && node.children.map(String).join('') === '恢复批次') { target = node; return }
    if (typeof node.type === 'function') {
      stack.push(node.type.name || `anon${stack.length}`)
      const key = stack.join('>')
      let slot = store.get(key)
      if (!slot) { slot = { values: [], cursor: 0 }; store.set(key, slot) }
      slot.cursor = 0
      const previous = current
      current = slot
      let inner
      try { inner = node.type({ ...node.props, children: node.children }) } finally { current = previous; stack.pop() }
      findIn(inner)
      return
    }
    for (const c of node.children || []) findIn(c)
  }
  findIn(tree)
  assert.ok(target, '找不到恢复按钮')
  target.props.onClick()
  await new Promise((r) => setTimeout(r, 80))
  const after = calls.filter((c) => c.url.startsWith('/trade-lead/batch-unarchive')).length
  assert.equal(after, before + 1, '恢复没有发出请求')
  const list = await service.listBatches()
  assert.equal(list.find((b) => b.id === gone.id).archived, false, '恢复后仍然是归档态')
})

await test('归档不改统计：看板总数仍是 1', async () => {
  const board = await service.dashboard()
  assert.equal(board.total, 1)
})

await rm(home, { recursive: true, force: true })

const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
