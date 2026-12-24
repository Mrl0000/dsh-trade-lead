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

// ---------- 卡片级定位：按操作标题找到卡片，再在卡片里找控件 ----------
// 操作台的每张卡片是一个 div.tl-ops-card，标题在 span.tl-ops-card-t 里。
// 卡片内部是已经建好的元素树（不再有函数组件穿插在卡片主体里），所以拿到卡片后
// 直接静态遍历 children 就能找控件，不需要再进组件。
const walkWithComponents = (visit) => {
  pendingEffects = []
  const enter = (node) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) { node.forEach(enter); return }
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
      enter(inner)
      return
    }
    visit(node)
    for (const c of node.children || []) enter(c)
  }
  enter(React.createElement(Panel, {}))
  pendingEffects = []
}

const cardTitle = (card) => {
  const head = (card.children || []).find((c) => c && c.props && c.props.className === 'tl-ops-card-h')
  const title = head && (head.children || []).find((c) => c && c.props && c.props.className === 'tl-ops-card-t')
  return title ? title.children.map(String).join('') : ''
}

const currentCards = () => {
  const cards = []
  walkWithComponents((node) => {
    if (node.type === 'div' && node.props && node.props.className === 'tl-ops-card') cards.push(node)
  })
  return cards
}

const findCard = (title) => currentCards().find((card) => cardTitle(card) === title) || null

const findHost = (node, pred) => {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const item of node) {
      const hit = findHost(item, pred)
      if (hit) return hit
    }
    return null
  }
  if (pred(node)) return node
  for (const c of node.children || []) {
    const hit = findHost(c, pred)
    if (hit) return hit
  }
  return null
}

const findCardButton = (title, label) => {
  const card = findCard(title)
  assert.ok(card, `找不到卡片 ${title}（现有卡片：${currentCards().map(cardTitle).join(' / ')}）`)
  const button = findHost(card, (node) => node.type === 'button' && (node.children || []).map(String).join('') === label)
  assert.ok(button, `卡片 ${title} 里找不到按钮 ${label}`)
  return button
}

const findButton = (label) => {
  let hit = null
  walkWithComponents((node) => {
    if (!hit && node.type === 'button' && (node.children || []).map(String).join('') === label) hit = node
  })
  return hit
}

const collectHost = (node, pred, out = []) => {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectHost(item, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  for (const c of node.children || []) collectHost(c, pred, out)
  return out
}

const renderHtmlNow = () => {
  pendingEffects = []
  const out = renderTree(React.createElement(Panel, {}))
  pendingEffects = []
  return out
}

const countCalls = (prefix) => calls.filter((c) => c.url.startsWith(prefix)).length

const bodyOf = (call) => {
  try {
    return JSON.parse(call.init && call.init.body ? call.init.body : '{}')
  } catch {
    return {}
  }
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

await test('必填下拉没写默认值时落到第一个选项，不能空着', () => {
  // 清单里每个字段都带 default:''（空串表示没给默认值）。空串不能顶掉第一条，
  // 否则下拉看着有值、执行却报「该操作需要填写的字段：批次」。
  const card = findCard('清洗')
  assert.ok(card, '找不到清洗卡片')
  const picker = findHost(card, (node) => node.type === 'select')
  assert.ok(picker, '清洗卡片里没有下拉')
  assert.ok(picker.props.value, `清洗的批次下拉是空的（值 ${JSON.stringify(picker.props.value)}）`)
  assert.ok((picker.children || []).length > 0, '清洗的批次下拉没有选项')
  const values = (picker.children || []).map((opt) => opt.props.value)
  assert.ok(values.includes(picker.props.value), `下拉当前值 ${picker.props.value} 不在选项里：${values.join(' / ')}`)
})

await test('清洗点执行弹确认框，里面有服务端预览数字', async () => {
  const before = countCalls('/trade-lead/clean')
  findCardButton('清洗', '执行').props.onClick()
  await settle()
  assert.ok(findButton('确认'), '清洗没弹确认框')
  const text = renderHtmlNow()
  assert.ok(text.includes('确认清洗'), '确认框标题不对')
  assert.ok(text.includes('预览结果'), '确认框没有预览区')
  assert.ok(text.includes('scanned') && text.includes('kept'), '确认框没显示预览数字')
  assert.ok(countCalls('/trade-lead/clean') > before, '预览没有请求后端')
  findButton('取消').props.onClick()
  await settle()
  assert.ok(!renderHtmlNow().includes('确认清洗'), '取消后确认框还在')
})

await test('执行完操作自动重拉清单与总览，下拉和归档区不用刷新页面', async () => {
  const opsBefore = countCalls('/trade-lead/operations')
  const ovBefore = countCalls('/trade-lead/overview')
  findCardButton('打分分层', '执行').props.onClick()
  await new Promise((r) => setTimeout(r, 150))
  assert.ok(countCalls('/trade-lead/operations') > opsBefore, '执行后没有重拉操作清单')
  assert.ok(countCalls('/trade-lead/overview') > ovBefore, '执行后没有重拉总览')
})

html = await clickLabel('已归档批次（1）')

await test('点开归档区列出归档批次并给恢复按钮', () => {
  assert.ok(html.includes(gone.id), '归档区里没有归档批次')
  assert.ok(findButtons(html).includes('恢复批次'), '归档区没有恢复按钮')
})

await test('点恢复会真的调后端，恢复后不再归档', async () => {
  const before = countCalls('/trade-lead/batch-unarchive')
  const target = findButton('恢复批次')
  assert.ok(target, '找不到恢复按钮')
  target.props.onClick()
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(countCalls('/trade-lead/batch-unarchive'), before + 1, '恢复没有发出请求')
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
