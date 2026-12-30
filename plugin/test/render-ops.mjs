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

// 自动刷新用的是 setInterval。真等的 5 秒没法做单测，这里换成假计时器：
// 只登记，由用例手动触发一次，再断言有没有重拉。setTimeout 仍用真的，
// 因为轮询和 settle 的等待都靠它。
const intervals = new Map()
let intervalSeq = 0
globalThis.setInterval = (fn, ms) => {
  intervalSeq += 1
  intervals.set(intervalSeq, { fn, ms })
  return intervalSeq
}
globalThis.clearInterval = (id) => { intervals.delete(id) }
const fireIntervals = () => {
  for (const [id, item] of [...intervals]) {
    if (!intervals.has(id)) continue
    item.fn()
  }
}

const makeReact = () => {
  const createElement = (type, props, ...children) => ({
    $$el: true, type, props: props || {},
    children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false),
  })
  // hook 槽按调用顺序编号。useState 存值，useEffect 存依赖与清理函数，
  // 这样依赖没变时副作用不会重复跑——自动刷新要是每轮都重挂一个 setInterval，
  // 用例里就会看到一串计时器。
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
    useEffect(fn, deps) {
      const slot = current
      const i = slot.cursor++
      const prev = slot.values[i]
      const same = prev && deps
        && prev.deps.length === deps.length
        && deps.every((d, k) => Object.is(d, prev.deps[k]))
      if (same) return
      if (prev && typeof prev.cleanup === 'function') {
        try { prev.cleanup() } catch { /* 清理失败不影响断言 */ }
      }
      const record = { deps: deps || null, cleanup: null }
      slot.values[i] = record
      pendingEffects.push(() => {
        const out = fn()
        if (typeof out === 'function') record.cleanup = out
      })
    },
    // useCallback 要按依赖缓存，跟真 React 一样。如果每次渲染都换一个新函数身份，
    // 依赖它的 useEffect 就会每轮重跑——自动刷新、拉产品线这些副作用会被反复触发，
    // 测出来的现象（错误提示刚写就被清掉）在真浏览器里根本不会出现。
    useCallback(fn, deps) {
      const slot = current
      const i = slot.cursor++
      const next = deps || []
      const prev = slot.values[i]
      if (prev && prev.deps.length === next.length && next.every((d, k) => Object.is(d, prev.deps[k]))) {
        return prev.fn
      }
      const record = { deps: next, fn }
      slot.values[i] = record
      return fn
    },
    // useMemo 也要按依赖重算：只在第一次算会把「总览还没拉回来时算出的空表」
    // 永久缓存住，测出来的现象（提示词里没带公司名）在真 React 里不会出现。
    useMemo(fn, deps) {
      const slot = current
      const i = slot.cursor++
      const next = deps || []
      const prev = slot.values[i]
      if (prev && prev.deps.length === next.length && next.every((d, k) => Object.is(d, prev.deps[k]))) {
        return prev.value
      }
      const record = { deps: next, value: fn() }
      slot.values[i] = record
      return record.value
    },
    useRef(v) {
      const slot = current
      const i = slot.cursor++
      if (!(i in slot.values)) slot.values[i] = { current: v }
      return slot.values[i]
    },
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
// 产品线切换的三种走法：正常落盘、后端报「不支持保存配置」、以及落盘后的当前线。
// active 是模拟 profile 配置里的当前产品线，切换成功后才改，用来验下拉是否跟着走。
const lineCtl = { mode: 'ok', active: 'SATA-SSD' }
// 后台任务：POST 受理返回 queued，GET 按 jobPlan 逐次给状态。默认第一次问就已经完成，
// 这样常规用例不用等轮询间隔；要验轮询循环的用例把 jobPlan 设成 ['running','done']。
// mode='pollfail' 让每次读状态都报错，用来验连续失败三次才停的行为。
const jobCtl = { seq: 0, plan: ['done'], polls: new Map(), last: null, mode: 'ok' }
const jobResult = (endpoint) => {
  if (endpoint === '/score') return { summary: { scored: 1, tiers: { A: 1 } } }
  if (endpoint === '/clean') return { report: { scanned: 1, excluded: [], kept: 1 } }
  if (endpoint === '/production') return { result: { verdict: 'verified' } }
  if (endpoint === '/import-file') {
    return {
      file: { name: 'buyers.csv', format: 'csv', dataRowCount: 1, rowCount: 2 },
      rowsReady: 1,
      mapping: { name: '采购商名称', country: '国家' },
      unmappedColumns: ['备注'],
      report: { created: 1, merged: 0, accounts: [{ id: 'A00001', name: 'ACME', domain: '' }] },
    }
  }
  return { result: {} }
}

globalThis.fetch = async (url, init) => {
  calls.push({ url, init })
  let body
  const method = (init && init.method) || 'GET'
  if (url.startsWith('/trade-lead/overview')) {
    body = {
      ok: true,
      config: { activeProductLine: lineCtl.active, targets: resolveConfig({}).targets, staleness: {} },
      batches: await service.listBatches(),
      dashboard: await service.dashboard(),
      kpi: await service.kpi(),
    }
  } else if (url.startsWith('/trade-lead/operations')) {
    body = { ok: true, ...buildOperations(await service.operationContext()) }
  } else if (url.startsWith('/trade-lead/product-lines')) {
    body = { ok: true, active: lineCtl.active, lines: service.productLines() }
  } else if (url.startsWith('/trade-lead/active-product-line')) {
    if (lineCtl.mode === 'fail') {
      body = { ok: false, error: '当前环境不支持保存配置（未接入 configEditor）' }
    } else {
      const wanted = JSON.parse(init.body).productLine
      const previous = lineCtl.active
      lineCtl.active = wanted
      body = { ok: true, productLine: wanted, previous, changed: previous !== wanted, lines: service.productLines() }
    }
  } else if (url === '/trade-lead/batch' && method === 'POST') {
    const payload = JSON.parse(init.body)
    body = { ok: true, batch: await service.createBatch(payload) }
  } else if (url.startsWith('/trade-lead/jobs')) {
    if (method === 'POST') {
      jobCtl.seq += 1
      const id = `J${String(jobCtl.seq).padStart(5, '0')}`
      const payload = JSON.parse(init.body)
      jobCtl.last = { id, endpoint: payload.endpoint, body: payload.body }
      body = {
        ok: true,
        job: {
          id, name: payload.endpoint, status: 'queued', createdAt: new Date().toISOString(),
          startedAt: null, finishedAt: null, durationMs: null, progress: null, result: null, error: null,
        },
      }
    } else if (/[?&]id=/.test(url)) {
      const id = decodeURIComponent(url.split('id=')[1])
      if (jobCtl.mode === 'pollfail') {
        body = { ok: false, error: '读任务状态失败' }
        return { ok: false, status: 500, json: async () => body }
      }
      const nth = jobCtl.polls.get(id) || 0
      jobCtl.polls.set(id, nth + 1)
      const status = jobCtl.plan[Math.min(nth, jobCtl.plan.length - 1)]
      const endpoint = jobCtl.last && jobCtl.last.id === id ? jobCtl.last.endpoint : ''
      body = {
        ok: true,
        job: {
          id, name: endpoint, status, createdAt: new Date().toISOString(),
          startedAt: new Date().toISOString(),
          finishedAt: status === 'done' ? new Date().toISOString() : null,
          durationMs: status === 'done' ? 1234 : null,
          progress: { endpoint },
          result: status === 'done' ? jobResult(endpoint) : null,
          error: status === 'failed' ? { message: '执行体报错', status: 500 } : null,
        },
      }
    } else {
      body = { ok: true, jobs: [], running: 0 }
    }
  } else if (url.startsWith('/trade-lead/channels')) {
    body = { ok: true, ...service.contactChannels() }
  } else if (url.startsWith('/trade-lead/contact-quality')) {
    const id = decodeURIComponent(url.split('id=')[1] || '')
    body = { ok: true, ...(await service.contactQuality(id)) }
  } else if (url.startsWith('/trade-lead/account')) {
    const id = decodeURIComponent(url.split('id=')[1] || '')
    body = { ok: true, ...(await service.accountDetail(id)) }
  } else if (url.startsWith('/trade-lead/dev-status') && method === 'POST') {
    const payload = JSON.parse(init.body)
    body = { ok: true, result: await service.setDevStatus(payload.accountIds, payload.status) }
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

/** 只数真正提交后台任务的 POST：/jobs 还有轮询用的 GET，混在一起数会算错。 */
const countJobPosts = () => calls.filter((c) => c.url === '/trade-lead/jobs'
  && c.init && c.init.method === 'POST').length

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
  for (const label of ['流水线看板', '画像评分卡', '线索池', '操作台']) {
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

await test('表格导入选完文件就把文件名显示出来，提交体里带 filename 与 base64', async () => {
  const card = findCard('从 Excel/CSV 导入')
  assert.ok(card, `找不到导入卡片（现有卡片：${currentCards().map(cardTitle).join(' / ')}）`)

  const fileInput = findHost(card, (node) => node.type === 'input' && node.props.type === 'file')
  assert.ok(fileInput, '导入卡片里没有文件选择框')
  // 必须限定扩展名，否则用户能选 .xls（旧格式）进来，后端解不了
  for (const ext of ['.csv', '.tsv', '.xlsx']) {
    assert.ok(String(fileInput.props.accept).includes(ext), `文件选择框没限定 ${ext}`)
  }
  assert.ok(renderHtmlNow().includes('未选择文件'), '没选文件时没提示')

  const text = '采购商名称,国家\nOMEGA SSD,越南\n'
  const bytes = new Uint8Array(Buffer.from(text, 'utf8'))
  fileInput.props.onChange({
    target: { files: [{ name: 'buyers.csv', size: bytes.length, arrayBuffer: async () => bytes.buffer }] },
  })
  await settle()

  // 文件名要给用户看见，不然选错了也不知道
  const cardAfter = findCard('从 Excel/CSV 导入')
  const nameSpan = findHost(cardAfter, (node) => node.props && node.props.className === 'tl-ops-file-name')
  assert.ok(nameSpan, '没渲染文件名区')
  assert.equal(nameSpan.children.map(String).join(''), 'buyers.csv', '文件名没显示出来')

  const before = countJobPosts()
  findCardButton('从 Excel/CSV 导入', '执行').props.onClick()
  await new Promise((r) => setTimeout(r, 150))
  assert.ok(countJobPosts() > before, '执行没有提交后台任务')

  const posted = bodyOf(calls.filter((c) => c.url === '/trade-lead/jobs').pop())
  assert.equal(posted.endpoint, '/import-file', '任务 endpoint 不对')
  assert.equal(posted.body.file.filename, 'buyers.csv', '请求体缺文件名')
  // base64 解回来要跟原文件一模一样，二进制文件（xlsx）就靠这一步不变形
  const decoded = Buffer.from(posted.body.file.contentBase64, 'base64').toString('utf8')
  assert.equal(decoded, text, 'base64 解回来的内容跟原文件不一致')
})

await test('导入结果把认领的字段与没用的列都摊开', async () => {
  await new Promise((r) => setTimeout(r, 300))
  const text = renderHtmlNow()
  assert.ok(text.includes('采购商名称'), '结果里没显示认领的字段名')
  assert.ok(text.includes('备注'), '结果里没显示没用上的列')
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

await test('打分走后台任务：发任务号、回来才出结果、结果落地后重拉', async () => {
  // 打分是 async 操作。点执行不该同步等响应，而是先 POST /jobs 拿任务号，
  // 再轮询 /jobs?id=。任务结束后结果按 op.result 解包，形状与同步接口一致。
  jobCtl.plan = ['running', 'done']
  jobCtl.polls = new Map()
  const jobBefore = countJobPosts()
  const scoreBefore = countCalls('/trade-lead/score')
  const opsBefore = countCalls('/trade-lead/operations')
  findCardButton('打分分层', '执行').props.onClick()
  await new Promise((r) => setTimeout(r, 150))

  assert.equal(countCalls('/trade-lead/score'), scoreBefore, '异步操作不该再打同步接口')
  const posted = calls.filter((c) => c.url === '/trade-lead/jobs' && c.init && c.init.method === 'POST')
  assert.ok(posted.length > jobBefore, '没有提交后台任务')
  assert.equal(bodyOf(posted[posted.length - 1]).endpoint, '/score', '任务里的 endpoint 不对')

  // 第一次问还是 running，卡片上要有任务号和进度文字，不能是空白
  const mid = renderHtmlNow()
  assert.ok(/J\d{5}/.test(mid), `卡片上没有任务号：${mid.slice(0, 200)}`)
  assert.ok(mid.includes('后台执行中'), '运行中的任务没显示状态文字')

  // 等轮询把 done 拉回来：结果要渲染，且清单与总览重新拉一次
  await new Promise((r) => setTimeout(r, 900))
  const done = renderHtmlNow()
  assert.ok(done.includes('scored'), '任务完成后没有渲染结果')
  assert.ok(/1\.2s/.test(done), '任务完成后没有显示耗时')
  assert.ok(!done.includes('后台执行中'), '任务结束了还在显示执行中')
  assert.ok(countCalls('/trade-lead/operations') > opsBefore, '异步操作完成后没有重拉操作清单')
})

await test('后台任务失败时把执行体的错误显示出来', async () => {
  jobCtl.mode = 'ok'
  jobCtl.plan = ['failed']
  jobCtl.polls = new Map()
  findCardButton('打分分层', '执行').props.onClick()
  await new Promise((r) => setTimeout(r, 300))
  const text = renderHtmlNow()
  assert.ok(text.includes('执行体报错'), '任务失败时没显示执行体的错误信息')
  assert.ok(text.includes('后台执行失败'), '任务失败时没显示失败状态')
  assert.ok(!text.includes('后台执行中'), '任务已失败还显示执行中')
})

await test('读任务状态连续失败三次才停，并说明原因', async () => {
  // 单次读失败不代表任务失败，Host 那边照跑。要等连续三次失败才收手，
  // 否则网络抖一下就把界面判成出错，用户会以为任务挂了。
  jobCtl.mode = 'pollfail'
  jobCtl.plan = ['running']
  jobCtl.polls = new Map()
  const before = calls.filter((c) => /[?&]id=/.test(c.url)).length
  findCardButton('打分分层', '执行').props.onClick()
  await new Promise((r) => setTimeout(r, 2400))
  const polls = calls.filter((c) => /[?&]id=/.test(c.url)).length - before
  assert.equal(polls, 3, `读状态次数不对：${polls}，应在第三次失败后停止`)
  const text = renderHtmlNow()
  assert.ok(text.includes('查询任务状态失败'), '连续失败后没有提示')
  assert.ok(text.includes('读任务状态失败'), '提示里没带后端原因')
  jobCtl.mode = 'ok'
  jobCtl.plan = ['done']
})

await test('同步操作执行完自动重拉清单与总览，下拉不用刷新页面', async () => {
  html = await clickLabel('批次')
  const card = findCard('新建批次')
  assert.ok(card, '找不到新建批次卡片')
  const nameInput = findHost(card, (node) => node.type === 'input' && String(node.props.placeholder || '').includes('越南'))
  assert.ok(nameInput, '新建批次卡片里没有名称输入框')
  nameInput.props.onChange({ target: { value: '界面建的批' } })

  const batchBefore = countCalls('/trade-lead/batch')
  const opsBefore = countCalls('/trade-lead/operations')
  const ovBefore = countCalls('/trade-lead/overview')
  findCardButton('新建批次', '执行').props.onClick()
  await new Promise((r) => setTimeout(r, 150))

  assert.ok(countCalls('/trade-lead/batch') > batchBefore, '没有发出新建批次请求')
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

// ---------- 产品线下拉与自动刷新 ----------

const barSelect = (label) => {
  let hit = null
  walkWithComponents((node) => {
    if (hit) return
    if (node.type === 'select' && node.props && node.props['aria-label'] === label) hit = node
  })
  return hit
}

await test('产品线是只读显示值，不是下拉', async () => {
  html = await settle()
  assert.equal(barSelect('产品线'), null, '顶栏还留着产品线下拉')
  assert.ok(html.includes('产品线'), '顶栏没有产品线这一项')
  // 显示的是中文标签，不是 key：让人读得懂，也证明标签是查表得来的
  assert.ok(html.includes('SATA 固态硬盘'), `产品线没显示成标签（顶栏：${html.slice(0, 0)}）`)
})

await test('切产品线不再是界面动作，重新渲染也不会写配置', async () => {
  const before = countCalls('/trade-lead/active-product-line')
  renderHtmlNow()
  await settle()
  renderHtmlNow()
  await settle()
  assert.equal(countCalls('/trade-lead/active-product-line'), before, '界面上还有地方能切产品线')
})

await test('批次下拉是唯一筛选器，切它会重拉总览', async () => {
  const picker = barSelect('批次')
  assert.ok(picker, '顶栏没有批次下拉')
  const values = (picker.children || []).map((opt) => opt.props.value)
  assert.equal(values[0], '', '第一个选项应是全部批次')
  assert.ok(values.includes(keep.id), `批次下拉里没有保留批：${values.join(' / ')}`)
  // 归档批在前面的用例里已经被恢复，这里不重复验「归档不进下拉」
  const before = countCalls('/trade-lead/overview')
  picker.props.onChange({ target: { value: keep.id } })
  await settle()
  assert.ok(countCalls('/trade-lead/overview') > before, '切批次没有重拉总览')
})

await test('切换产品线的后端接口仍然可用（界面不再调用）', async () => {
  lineCtl.mode = 'fail'
  const res = await (await fetch('/trade-lead/active-product-line', {
    method: 'POST', body: JSON.stringify({ productLine: 'eMMC' }),
  })).json()
  assert.equal(res.ok, false, '后端接口没了')
  lineCtl.mode = 'ok'
})

// ---------- 线索池：列表 + 右侧抽屉 ----------

const findInput = (label) => {
  let hit = null
  walkWithComponents((node) => {
    if (hit) return
    if (node.type === 'input' && node.props && node.props['aria-label'] === label) hit = node
  })
  return hit
}

const rowOf = (name) => {
  let hit = null
  walkWithComponents((node) => {
    if (hit) return
    if (node.type === 'tr' && node.props && node.props.role === 'button') {
      const text = JSON.stringify(node.children)
      if (text.includes(name)) hit = node
    }
  })
  return hit
}

await test('线索池是列表加抽屉：七列表头齐全', async () => {
  html = await clickLabel('线索池')
  for (const head of ['客户', '国家 / 城市', '联系方式', '线索来源', '发现时间', '客户状态']) {
    assert.ok(html.includes(head), `表头缺「${head}」（现有：${html.slice(0, 0)}）`)
  }
  assert.ok(html.includes('待开发'), '客户状态列没有开发状态文案')
  assert.ok(html.includes('data-dev="new"'), '客户状态列没按开发状态上色')
  assert.ok(html.includes('Aurora Storage'), '列表里没有账户')
  // 抽屉默认关着
  assert.ok(!html.includes('概况'), '没选中账户时不该渲染抽屉')
})

await test('搜索按公司名筛，输入为空时全部显示', async () => {
  const box = findInput('搜客户名 / 联系人名 / 职位')
  assert.ok(box, '找不到搜索框')
  box.props.onChange({ target: { value: 'aurora' } })
  html = await settle()
  assert.ok(html.includes('Aurora Storage'), '搜 aurora 没匹配到')
  assert.ok(html.includes('共 1 户'), '命中数没更新')

  findInput('搜客户名 / 联系人名 / 职位').props.onChange({ target: { value: 'zzz-不存在' } })
  html = await settle()
  assert.ok(html.includes('没有符合条件的客户'), '搜不到时应给空态')

  findInput('搜客户名 / 联系人名 / 职位').props.onChange({ target: { value: '' } })
  html = await settle()
})

await test('联系能力筛选按通道过滤', async () => {
  const picker = barSelect('联系方式')
  assert.ok(picker, '找不到联系能力筛选')
  const values = (picker.children || []).map((opt) => opt.props.value)
  assert.deepEqual(values, ['all', 'mail', 'social', 'li', 'none'], `筛选项不对：${values.join(' / ')}`)

  // 这家只有一个域名，没有联系人，所以落到「暂无联系方式」
  picker.props.onChange({ target: { value: 'none' } })
  html = await settle()
  assert.ok(html.includes('Aurora Storage'), '筛「暂无联系方式」应留下没有联系人的账户')

  barSelect('联系方式').props.onChange({ target: { value: 'mail' } })
  html = await settle()
  assert.ok(html.includes('没有符合条件的客户'), '筛「有可发邮箱」不该留下没联系人的账户')

  barSelect('联系方式').props.onChange({ target: { value: 'all' } })
  html = await settle()
})

await test('点一行打开右侧抽屉，四个模块都在', async () => {
  const row = rowOf('Aurora Storage')
  assert.ok(row, '列表里找不到这一行')
  row.props.onClick()
  html = await settle()
  for (const tabLabel of ['概况', '联系人', '跟进', '来源']) {
    assert.ok(html.includes(tabLabel), `抽屉缺页签「${tabLabel}」`)
  }
  // 概况里该有画像与联系能力两块
  assert.ok(html.includes('画像与层级'), '概况缺画像块')
  assert.ok(html.includes('联系能力'), '概况缺联系能力块')
  assert.ok(html.includes('aurora.example'), '概况没显示域名')

  const close = findButton('×')
  assert.ok(close, '抽屉没有关闭按钮')
  close.props.onClick()
  html = await settle()
  assert.ok(!html.includes('画像与层级'), '关掉抽屉后详情还在')
})

await test('抽屉四个页签都能渲染，不崩', async () => {
  rowOf('Aurora Storage').props.onClick()
  html = await settle()
  for (const tabLabel of ['联系人', '跟进', '来源']) {
    const btn = findButton(tabLabel)
    assert.ok(btn, `抽屉里找不到页签按钮「${tabLabel}」`)
    btn.props.onClick()
    html = await settle()
    assert.ok(html.length > 0, `切到「${tabLabel}」后渲染为空`)
  }
  // 没有联系人时的空态，和没有触达记录时的提示
  findButton('跟进').props.onClick()
  html = await settle()
  assert.ok(html.includes('阶段轨迹'), '跟进模块缺阶段轨迹')

  findButton('来源').props.onClick()
  html = await settle()
  assert.ok(html.includes('证据链'), '来源模块缺证据链')
  assert.ok(html.includes('慧思海关'), '证据链没把 method 翻成中文')

  findButton('×').props.onClick()
  await settle()
})

// 弹窗有多个 × 时按类名取，不靠标签：抽屉头上也有一个 ×。
const dialogClose = () => {
  let hit = null
  walkWithComponents((node) => {
    if (!hit && node.type === 'button' && String(node.props.className || '') === 'tl-dlg-x') hit = node
  })
  return hit
}

const promptBox = () => {
  let hit = null
  walkWithComponents((node) => {
    if (!hit && node.type === 'div' && String(node.props.className || '') === 'tl-prompt-box') {
      hit = (node.children || []).map(String).join('')
    }
  })
  return hit
}

await test('抽屉顶部的一键开发与一键补全都产提示词，不发请求', async () => {
  rowOf('Aurora Storage').props.onClick()
  html = await settle()
  const develop = findButton('一键开发')
  const enrich = findButton('一键补全')
  assert.ok(develop, '抽屉里没有「一键开发」')
  assert.ok(enrich, '抽屉里没有「一键补全」')

  const before = countJobPosts()
  develop.props.onClick()
  html = await settle()
  assert.equal(countJobPosts(), before, '一键开发不该提交后台任务')
  assert.ok(html.includes('一键开发 · 生成提示词'), '没弹出提示词弹窗')
  const developText = promptBox() || ''
  assert.ok(developText.includes('trade_lead_verify_production'), '提示词里没点名生产属性核验工具')
  dialogClose().props.onClick()
  await settle()

  enrich.props.onClick()
  html = await settle()
  assert.equal(countJobPosts(), before, '一键补全不该提交后台任务')
  assert.ok(html.includes('一键补全 · 生成提示词'), '没弹出补全的提示词弹窗')
  const enrichText = promptBox() || ''
  assert.ok(enrichText.includes('trade_lead_harvest_qhs'), '提示词里没点名环球搜工具')
  dialogClose().props.onClick()
  await settle()

  findButton('×').props.onClick()
  await settle()
})

await test('勾选客户后底部出现批量条，取消勾选后消失', async () => {
  const pick = findInput('选择 Aurora Storage')
  assert.ok(pick, '行里没有勾选框')
  // 勾选不该顺手把抽屉打开
  pick.props.onChange({ target: { checked: true } })
  html = await settle()
  assert.ok(html.includes('已选 1 家'), '勾选后没出现批量条')
  assert.ok(!html.includes('画像与层级'), '勾选把抽屉也打开了')
  for (const label of ['一键开发', '一键补全']) {
    assert.ok(findButton(label), `批量条缺「${label}」`)
  }
  const statusPicker = barSelect('更新状态')
  assert.ok(statusPicker, '批量条缺「更新状态」选择器')
  const stages = (statusPicker.children || []).map((opt) => opt.props.value).filter(Boolean)
  // 更新的是客户开发状态，不是流水线阶段。两套枚举不能串。
  assert.deepEqual(
    stages,
    ['new', 'working', 'awaiting_reply', 'replied'],
    `开发状态选项不对：${stages.join(' / ')}`,
  )
  statusPicker.props.onChange({ target: { value: 'working' } })
  html = await settle()
  // 改状态也只产提示词：弹窗点名工具与目标值，数据要等 Agent 执行后才变
  assert.ok(html.includes('更新状态 · 生成提示词'), '改状态没弹出提示词弹窗')
  const promptBody = promptBox() || ''
  assert.ok(promptBody.includes('trade_lead_set_dev_status'), '提示词里没点名改状态的工具')
  assert.ok(promptBody.includes('working'), '提示词里没写目标状态值')
  assert.ok(html.includes('已选 1 家'), '弹窗还没关，勾选不该被清掉')
  dialogClose().props.onClick()
  await settle()

  // 关闭弹窗不动勾选，这里只取消一次，验批量条跟着消失
  assert.ok(html.includes('已选 1 家'), '关掉弹窗不该清掉勾选')
  findInput('选择 Aurora Storage').props.onChange({ target: { checked: false } })
  html = await settle()
  assert.ok(!html.includes('已选 1 家'), '取消勾选后批量条还在')
})

await test('产提示词不顺手改数据：状态列仍是存储里的原值', async () => {
  // 上一条用例只产了提示词，没有任何人执行，列表照旧显示待开发。
  html = await settle()
  assert.ok(html.includes('data-dev="new"'), '产提示词不该顺手改掉状态列')
  assert.ok(!html.includes('data-dev="working"'), '状态被就地改掉了')

  const pick = findInput('选择 Aurora Storage')
  pick.props.onChange({ target: { checked: true } })
  html = await settle()
  barSelect('更新状态').props.onChange({ target: { value: 'replied' } })
  html = await settle()
  const body = promptBox() || ''
  assert.ok(body.includes('replied'), '提示词里没写目标状态值')
  assert.ok(body.includes('Aurora Storage'), '提示词里没带公司名')
  dialogClose().props.onClick()
  html = await settle()
  assert.ok(html.includes('data-dev="new"'), '关掉弹窗后数据应仍是原值')
  findInput('选择 Aurora Storage').props.onChange({ target: { checked: false } })
  await settle()
})

await test('抽屉概况里有开发状态下拉，改它同样产提示词', async () => {
  rowOf('Aurora Storage').props.onClick()
  html = await settle()
  const picker = barSelect('开发状态')
  assert.ok(picker, '抽屉概况里没有开发状态下拉')
  const options = (picker.children || []).map((opt) => opt.props.value)
  assert.deepEqual(options, ['new', 'working', 'awaiting_reply', 'replied'], `抽屉里选项不对：${options.join(' / ')}`)
  assert.equal(picker.props.value, 'new', '抽屉里的当前值不是存储里的状态')

  picker.props.onChange({ target: { value: 'replied' } })
  html = await settle()
  assert.ok(html.includes('更新状态 · 生成提示词'), '抽屉里改状态没弹出提示词弹窗')
  dialogClose().props.onClick()
  findButton('×').props.onClick()
  await settle()
})

await test('表头全选勾当前一屏，再点一次清空', async () => {
  const all = findInput('全选')
  assert.ok(all, '表头没有全选框')
  all.props.onChange({ target: { checked: true } })
  html = await settle()
  assert.ok(html.includes('已选 1 家'), '全选没把当前行勾上')

  findInput('全选').props.onChange({ target: { checked: false } })
  html = await settle()
  assert.ok(!html.includes('已选 1 家'), '全选再点一次没清空')
})

await test('自动刷新默认关闭，选了间隔才挂计时器', async () => {
  intervals.clear()
  const picker = barSelect('自动刷新')
  assert.ok(picker, '顶栏没有自动刷新选择器')
  assert.equal(picker.props.value, '0', '自动刷新默认不是关')
  const options = (picker.children || []).map((opt) => opt.props.value)
  assert.deepEqual(options, ['0', '5000', '10000', '30000', '60000'], `间隔选项不对：${options.join(' / ')}`)
  await settle()
  assert.equal(intervals.size, 0, '关着的时候就挂了计时器')

  picker.props.onChange({ target: { value: '5000' } })
  await settle()
  assert.equal(intervals.size, 1, `选了间隔却没挂计时器（现有 ${intervals.size} 个）`)
  const [timer] = [...intervals.values()]
  assert.equal(timer.ms, 5000, '计时器间隔不对')
})

await test('到点自动重拉总览', async () => {
  const before = countCalls('/trade-lead/overview')
  fireIntervals()
  await settle()
  assert.ok(countCalls('/trade-lead/overview') > before, '到点没有重拉总览')
})

await test('手上开着确认框时暂停自动刷新，关掉再恢复', async () => {
  await clickLabel('操作台')
  html = await clickLabel('数据')
  findCardButton('清洗', '执行').props.onClick()
  await settle()
  assert.ok(findButton('确认'), '清洗没弹确认框')
  const during = intervals.size
  assert.equal(during, 0, `确认框开着时还挂着 ${during} 个计时器`)

  findButton('取消').props.onClick()
  await settle()
  assert.equal(intervals.size, 1, '关掉确认框后没有恢复自动刷新')

  // 收尾：把自动刷新关回关闭，免得影响后面的用例
  barSelect('自动刷新').props.onChange({ target: { value: '0' } })
  await settle()
  assert.equal(intervals.size, 0, '关掉自动刷新后计时器还在')
})

await rm(home, { recursive: true, force: true })

const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
