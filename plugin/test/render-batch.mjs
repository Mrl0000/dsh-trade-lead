// 批次与会话的界面：新建批次弹窗、工具条上的会话条、作业说明弹窗、写草稿。
//
// 这一层只有渲染测试能守住三件事：
//   一、新建批次的提交链路顺序对：建批次 → 开会话 → 绑定 → 写草稿 → 切过去。
//      顺序错了会看到「批次建好但会话没绑上」这种半截状态，接口层测试发现不了。
//   二、国家没填时拦住，不建空批次。
//   三、会话条按绑定状态换按钮：绑定后是打开/作业说明/解绑，未绑定时是「绑定到当前会话」。
//
// 假宿主按真宿主的形状给：useSessions / useWorkspaces 是可选 hook，ctx.get 按名字
// 取 uiWorkspace / layout / sessions。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8')

// ---------- 仿真 React：hook 槽按组件位置存，能穿嵌套组件 ----------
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
    // 按依赖重算：只算一次会把「总览还没到时空的批次表」永久缓存住。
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
Object.defineProperty(globalThis, 'navigator', {
  value: { language: 'zh-CN', clipboard: { writeText: async () => {} } },
  configurable: true, writable: true,
})

await import(`data:text/javascript;base64,${Buffer.from(src).toString('base64')}`)
const React = makeReact()
const plugin = captured.entry.factory((n) => { if (n === 'react') return React; throw new Error(n) })

// ---------- 假宿主服务 ----------
const host = {
  connected: [],
  opened: [],
  selectedPanels: [],
  drafts: [],
  bound: { 'B00003': 's-bound-0001' },
}

const uiWorkspace = {
  connectWorkspace(workspaceId) {
    host.connected.push(workspaceId)
    return Promise.resolve('s-new-0001')
  },
  openSession(target) {
    host.opened.push(target)
  },
}
const layout = {
  selectPanel(panelId) { host.selectedPanels.push(panelId) },
}
const sessions = {
  retain(sessionId) {
    return {
      ready: Promise.resolve(),
      release() {},
    }
  },
  binding(sessionId) {
    return {
      sessionId,
      ctx: {
        get(name) {
          if (name !== 'conversation') return undefined
          return {
            input: {
              requestDraftInitialization(binding, options) {
                host.drafts.push({ sessionId: binding.sessionId, prompt: options.prompt, when: options.whenDraftExists })
                return 'initialized'
              },
            },
          }
        },
      },
    }
  },
}

const services = { uiWorkspace, layout, sessions }

// ---------- 假后端 ----------
const calls = []
const batches = [
  {
    id: 'B00003', name: '越南 SSD 2024 上半年', productLine: 'SATA-SSD', country: '越南',
    hsCodes: ['85235111'], windowFrom: '2024-01', windowTo: '2024-06',
    archived: false, sessionId: 's-bound-0001', sessionBoundAt: '2026-12-30T01:00:00.000Z',
  },
  {
    id: 'B00006', name: '印度冷轧卷板', productLine: 'SATA-SSD', country: '印度',
    hsCodes: ['72091800'], windowFrom: '2024-01', windowTo: '2024-03',
    archived: false, sessionId: null, sessionBoundAt: null,
  },
]
let seq = 0

globalThis.fetch = async (url, init) => {
  calls.push({ url, init })
  const method = (init && init.method) || 'GET'
  const body = await (async () => {
    if (url.startsWith('/trade-lead/overview')) {
      return {
        ok: true,
        config: { activeProductLine: 'SATA-SSD', targets: {}, staleness: {} },
        // 绑定状态以 host.bound 为准：绑/解绑之后要重拉总览才看得到变化，
        // 直接回静态数组会让界面永远停在初始状态。
        batches: batches.map((batch) => ({ ...batch, sessionId: host.bound[batch.id] || null })),
        dashboard: { total: 1, stages: [], rows: [{ id: 'A00010', name: 'Aurora Storage', devStatus: 'new' }] },
        // 评分卡页签会读 emails / metrics / touches / targets，缺哪个都会在渲染时炸，
        // 所以按 service.kpi 的真实形状给全。
        kpi: {
          emails: { total: 0, verified: 0, personal: 0, role: 0, company: 0, unknown: 0, catchall: 0 },
          metrics: { personalEmailRatio: 0, hardBounceRate: 0, replyRate: 0 },
          touches: { sent: 0, replied: 0, hardBounce: 0 },
          targets: { personalEmailRatio: 0, hardBounceRate: 0.02 },
          warnings: [],
        },
      }
    }
    if (url.startsWith('/trade-lead/product-lines')) {
      return { ok: true, active: 'SATA-SSD', lines: [{ key: 'SATA-SSD', label: 'SATA 固态硬盘' }] }
    }
    if (url.startsWith('/trade-lead/brief')) {
      const m = /batchId=([^&]*)/.exec(url.split('?')[1] || '')
      return { ok: true, text: `作业说明正文：${m ? decodeURIComponent(m[1]) : ''}` }
    }
    if (url === '/trade-lead/batch' && method === 'POST') {
      seq += 1
      const payload = JSON.parse(init.body)
      const batch = {
        id: `B0001${seq}`, name: payload.name, productLine: payload.productLine,
        country: payload.country, hsCodes: payload.hsCodes,
        windowFrom: payload.windowFrom, windowTo: payload.windowTo,
        archived: false, sessionId: null, sessionBoundAt: null,
      }
      batches.push(batch)
      return { ok: true, batch }
    }
    if (url === '/trade-lead/batch-bind-session' && method === 'POST') {
      const payload = JSON.parse(init.body)
      host.bound[payload.batchId] = payload.sessionId
      return { ok: true, result: { batchId: payload.batchId, sessionId: payload.sessionId, changed: true } }
    }
    if (url === '/trade-lead/batch-unbind-session' && method === 'POST') {
      const payload = JSON.parse(init.body)
      const previous = host.bound[payload.batchId] || null
      delete host.bound[payload.batchId]
      return { ok: true, result: { batchId: payload.batchId, previous, changed: Boolean(previous) } }
    }
    if (url.startsWith('/trade-lead/operations')) return { ok: true, groups: [], operations: [] }
    return { ok: true }
  })()
  return { ok: true, status: 200, json: async () => body }
}

// ---------- 渲染工具 ----------
let Panel = null
const panelProps = {
  useSessions(selector) {
    return selector({ byId: { 's-current': { id: 's-current', retainedBy: { mainView: 1 } } } })
  },
  useWorkspaces(selector) {
    return selector({ items: [{ workspaceId: 'w-1', sessionIds: ['s-current'] }] })
  },
  renderFactorySlot() {
    return React.createElement('div', null, 'MIRROR-BODY')
  },
}
plugin.apply({
  slots: {
    inject(_k, cb) { cb() },
    register(desc, component) { if (desc.name === 'main') Panel = component; return () => {} },
  },
  get(name) { return services[name] },
})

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
  return `<${node.type} ${attrs}>${node.children.map((c) => renderTree(c, depth + 1))}</${node.type}>`
}

const settle = async (rounds = 4) => {
  for (let round = 0; round < rounds; round += 1) {
    pendingEffects = []
    renderTree(React.createElement(Panel, panelProps))
    const run = pendingEffects
    pendingEffects = []
    for (const fn of run) { try { fn() } catch { /* 异步失败忽略 */ } }
    await new Promise((r) => setTimeout(r, 30))
  }
  pendingEffects = []
  return renderTree(React.createElement(Panel, panelProps))
}

// 走一遍带组件展开的树，把宿主元素交给 predicate：拿到的是带真实闭包的元素，
// 可以直接调 onClick / onChange。
const walk = (visit) => {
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
  enter(React.createElement(Panel, panelProps))
  pendingEffects = []
}

const findAll = (pred) => {
  const out = []
  walk((node) => { if (pred(node)) out.push(node) })
  return out
}

const textOf = (node) => (node.children || []).map((c) => (
  typeof c === 'string' || typeof c === 'number' ? String(c) : renderTree(c)
)).join('')

const findButton = (label) => findAll((n) => n.type === 'button' && textOf(n) === label)[0] || null
const clickLabel = async (label) => {
  const button = findButton(label)
  assert.ok(button, `找不到按钮「${label}」（现有：${findAll((n) => n.type === 'button').map(textOf).join(' / ')}）`)
  button.props.onClick()
  return settle()
}

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

// 从「全部批次」切到某个批次：批次下拉的 onChange。
const selectBatch = async (batchId) => {
  const picker = findAll((n) => n.type === 'select' && n.props['aria-label'] === '批次')[0]
  assert.ok(picker, '顶栏没有批次下拉')
  picker.props.onChange({ target: { value: batchId } })
  return settle()
}

// ===========================================================================
// 一、工具条
// ===========================================================================

let html = await settle()

await test('工具条有「新建批次」按钮，说明告诉它会连会话一起开', async () => {
  const button = findButton('新建批次')
  assert.ok(button, '顶栏没有「新建批次」按钮')
  assert.ok(String(button.props.title).includes('会话'), '按钮说明没提会话')
  assert.ok(html.includes('越南 SSD 2024 上半年'), '批次下拉没渲染出批次')
})

await test('批次下拉标出绑定关系：绑了的显示会话短号，没绑的写未绑定', async () => {
  const picker = findAll((n) => n.type === 'select' && n.props['aria-label'] === '批次')[0]
  const labels = (picker.children || []).map((opt) => textOf(opt))
  const bound = labels.find((label) => label.includes('B00003'))
  const unbound = labels.find((label) => label.includes('B00006'))
  assert.ok(bound.includes('会话'), `绑定的批次没标会话：${bound}`)
  assert.ok(bound.includes('bound-00'), `没显示会话短号：${bound}`)
  assert.ok(unbound.includes('未绑定会话'), `未绑定的批次没写未绑定：${unbound}`)
})

await test('没选具体批次时不显示会话条', () => {
  assert.ok(!html.includes('tl-sess'), '全部批次下不该出现会话条')
})

await test('切到已绑定的批次：跟到那条会话，再切回本面板', async () => {
  host.opened.length = 0
  host.selectedPanels.length = 0
  await selectBatch('B00003')
  assert.deepEqual(host.opened, ['s-bound-0001'], `没切到绑定会话：${JSON.stringify(host.opened)}`)
  assert.deepEqual(host.selectedPanels, ['trade-lead'], '切完会话没切回面板')
})

await test('会话条：绑定后给打开 / 作业说明 / 解绑三个动作', () => {
  assert.ok(html.includes('bound-00'), '会话条没显示会话短号')
  for (const label of ['打开', '作业说明', '解绑']) {
    assert.ok(findButton(label), `会话条缺「${label}」`)
  }
  assert.ok(!findButton('绑定到当前会话'), '已绑定时不该还显示绑定按钮')
})

await test('切到未绑定的批次：会话条换成「绑定到当前会话」', async () => {
  await selectBatch('B00006')
  assert.ok(html.includes('未绑定会话'), '未绑定的批次没写未绑定')
  assert.ok(findButton('绑定到当前会话'), '未绑定时缺绑定入口')
  assert.ok(!findButton('解绑'), '未绑定时不该有解绑')
})

// ===========================================================================
// 二、绑定当前会话
// ===========================================================================

await test('绑定当前会话：把当前会话写给这条批次，并重拉总览', async () => {
  host.connected.length = 0
  const before = calls.filter((c) => c.url === '/trade-lead/batch-bind-session').length
  html = await clickLabel('绑定到当前会话')
  await settle(6)
  const posts = calls.filter((c) => c.url === '/trade-lead/batch-bind-session').slice(before)
  assert.equal(posts.length, 1, `应只提交一次，实际 ${posts.length} 次`)
  const payload = JSON.parse(posts[0].init.body)
  assert.equal(payload.batchId, 'B00006')
  assert.equal(payload.sessionId, 's-current', '没把当前会话写进去')
  assert.ok(html.includes('已把当前会话绑到本批次'), '没给成功的提示')
})

await test('解绑：清掉绑定并提示以后不再跳会话', async () => {
  await selectBatch('B00006')
  const before = calls.filter((c) => c.url === '/trade-lead/batch-unbind-session').length
  html = await clickLabel('解绑')
  const posts = calls.filter((c) => c.url === '/trade-lead/batch-unbind-session').slice(before)
  assert.equal(posts.length, 1, `应只提交一次，实际 ${posts.length} 次`)
  assert.equal(JSON.parse(posts[0].init.body).batchId, 'B00006')
  assert.ok(html.includes('已解绑'), '没给解绑提示')
})

// ===========================================================================
// 三、作业说明弹窗
// ===========================================================================

await selectBatch('B00003')

await test('作业说明：点开才拉正文，正文来自 /brief', async () => {
  const before = calls.filter((c) => c.url.startsWith('/trade-lead/brief')).length
  html = await clickLabel('作业说明')
  const after = calls.filter((c) => c.url.startsWith('/trade-lead/brief')).length
  assert.equal(after - before, 1, `应只拉一次，实际 ${after - before} 次`)
  assert.ok(html.includes('新会话开局看到的作业说明'), '缺弹窗标题')
  assert.ok(html.includes('作业说明正文：B00003'), '正文没渲染出来')
  assert.ok(html.includes('系统提示里'), '没说明这是系统提示而不是一次性消息')
})

await test('作业说明：知道了就关窗', async () => {
  html = await clickLabel('关闭')
  assert.ok(!html.includes('作业说明正文'), '关掉后正文还在')
})

// ===========================================================================
// 四、新建批次
// ===========================================================================

await test('新建批次弹窗：字段齐、名称自动拼、产品线只读', async () => {
  html = await clickLabel('新建批次')
  assert.ok(html.includes('一个批次一条会话'), '缺副题说明')
  for (const label of ['批次名称', '产品线', '国家', 'HS 编码', '时间窗']) {
    assert.ok(html.includes(label), `弹窗缺「${label}」`)
  }
  assert.ok(html.includes('SATA 固态硬盘（当前产品线，不可在此处切换）'), '产品线不是只读显示')
  assert.ok(html.includes('至'), '时间窗没显示区间')
  // 国家还没填，自动名里给的是占位而不是空串
  assert.ok(html.includes('未填国家'), `自动名没兜住空国家：${html.slice(0, 0)}`)
  assert.ok(html.includes('自动由下方国家'), '缺自动命名的说明')
})

await test('月份选择器：六个快捷区间、两年二十四个月、翻年按钮各一个', () => {
  for (const label of ['本月', '今年至今', '最近六个月', '最近1年', '最近2年', '最近3年']) {
    assert.ok(findButton(label), `缺快捷区间「${label}」`)
  }
  const months = findAll((n) => n.type === 'button' && /^[一二三四五六七八九十]+月$/.test(textOf(n)))
  assert.equal(months.length, 24, `月份格数不对：${months.length}`)
  const prev = findAll((n) => n.type === 'button' && textOf(n) === '‹')
  const next = findAll((n) => n.type === 'button' && textOf(n) === '›')
  assert.equal(prev.length, 1, `翻上一年按钮应只有一个，实际 ${prev.length}`)
  assert.equal(next.length, 1, `翻下一年按钮应只有一个，实际 ${next.length}`)
})

await test('点快捷区间：起点终点一起写进去，年份跟着翻到起点那年', async () => {
  html = await clickLabel('最近1年')
  assert.ok(html.includes('自动由下方国家'), '仍是自动命名模式')
  const boxes = findAll((n) => n.type === 'div' && String(n.props.className || '') === 'tl-range-box')
  assert.equal(boxes.length, 2, '时间窗应有两个框')
  const [from, to] = boxes.map(textOf)
  // 翻到起点那年之后，左列年份应等于起点年份
  const years = findAll((n) => n.type === 'span' && /^\d{4}$/.test(textOf(n))).map(textOf)
  assert.equal(years.length, 2, `年份列数不对：${years.join(' / ')}`)
  assert.equal(years[0], from.slice(0, 4), `左列年份没跟着起点走：${years.join(' / ')}`)
  assert.ok(to >= from, `区间反了：${from} 至 ${to}`)
})

await test('点月份定区间：第一次定起点，第二次定终点，中间格标 mid', async () => {
  const monthButton = (label) => findAll((n) => n.type === 'button' && textOf(n) === label)[0]
  // 上面选了最近1年，先点一个起点，再点一个更晚的终点
  const leftYear = findAll((n) => n.type === 'span' && /^\d{4}$/.test(textOf(n))).map(textOf)[0]
  monthButton('一月').props.onClick()
  html = await settle()
  assert.ok(html.includes('已选起点'), `点一下没进入等终点状态：${html.slice(0, 0)}`)
  monthButton('六月').props.onClick()
  html = await settle()
  assert.ok(!html.includes('已选起点'), '点了终点还在等终点')
  const selected = findAll((n) => n.type === 'button' && n.props['data-sel'] === 'true').map(textOf)
  assert.deepEqual(selected, ['一月', '六月'], `起终点标记不对：${selected.join(' / ')}`)
  const mids = findAll((n) => n.type === 'button' && n.props['data-mid'] === 'true').map(textOf)
  assert.deepEqual(mids, ['二月', '三月', '四月', '五月'], `区间中段标记不对：${mids.join(' / ')}`)
  assert.ok(leftYear, '左列年份为空')
})

await test('国家没填时拦住：不建批次，只在提示里说要先填国家', async () => {
  const before = calls.filter((c) => c.url === '/trade-lead/batch').length
  html = await clickLabel('创建并新开会话')
  assert.equal(calls.filter((c) => c.url === '/trade-lead/batch').length, before, '空国家也建了批次')
  assert.ok(html.includes('国家没填'), '没提示先填国家')
  assert.ok(html.includes('一个批次一条会话'), '拦住时不该关窗')
})

// ===========================================================================
// 五、填完提交：建 → 开会话 → 绑定 → 写草稿 → 切过去
// ===========================================================================

await test('填完提交：五个动作按顺序做完，提示去会话点发送', async () => {
  // 弹窗里第三个输入框是国家（名称、国家、HS 的顺序：名称在最前，国家第二，HS 第三）
  const inputs = findAll((n) => n.type === 'input' && n.props.value !== undefined
    && typeof n.props.onChange === 'function')
  assert.ok(inputs.length >= 3, `弹窗输入框不足：${inputs.length}`)
  const country = inputs[1]
  country.props.onChange({ target: { value: '越南' } })
  html = await settle()
  assert.ok(html.includes('越南'), '国家没写进去')
  const hs = inputs[2]
  hs.props.onChange({ target: { value: '85235111, 85235119' } })
  await settle()

  host.connected.length = 0
  host.opened.length = 0
  host.selectedPanels.length = 0
  host.drafts.length = 0
  const mark = calls.length

  html = await clickLabel('创建并新开会话')
  await settle(6)

  const created = calls.slice(mark)
  const batchPost = created.find((c) => c.url === '/trade-lead/batch')
  assert.ok(batchPost, '没提交建批次')
  const payload = JSON.parse(batchPost.init.body)
  assert.equal(payload.country, '越南')
  assert.deepEqual(payload.hsCodes, ['85235111', '85235119'], `HS 没按逗号拆开：${JSON.stringify(payload.hsCodes)}`)
  assert.equal(payload.productLine, 'SATA-SSD', '没带当前产品线')
  assert.ok(payload.name.includes('越南'), `名称没自动拼：${payload.name}`)
  assert.ok(payload.windowFrom && payload.windowTo, '时间窗没带上')

  assert.deepEqual(host.connected, ['w-1'], `没在当在的工作区开会话：${JSON.stringify(host.connected)}`)
  const bind = created.find((c) => c.url === '/trade-lead/batch-bind-session')
  assert.ok(bind, '开了会话但没绑定')
  assert.equal(JSON.parse(bind.init.body).sessionId, 's-new-0001')

  assert.equal(host.drafts.length, 1, `草稿没写进去：${host.drafts.length} 次`)
  assert.equal(host.drafts[0].sessionId, 's-new-0001')
  assert.equal(host.drafts[0].when, 'append', '写入方式应是追加')
  assert.ok(host.drafts[0].prompt.includes('trade_lead_create_crawl_plan'), '提示词没点名第一步的工具')

  assert.deepEqual(host.opened, ['s-new-0001'], `没切到新会话：${JSON.stringify(host.opened)}`)
  assert.deepEqual(host.selectedPanels, ['trade-lead'], '切完会话没切回面板')
  assert.ok(html.includes('去会话里点发送'), '没提示去会话发送')
  assert.ok(!html.includes('一个批次一条会话'), '提交成功后弹窗没关')
})

// ===========================================================================
// 六、提示词弹窗的写入目标
// ===========================================================================

await test('批量动作产提示词：绑了会话就写那条，提示里带会话短号', async () => {
  await selectBatch('B00003')
  // 线索池里勾一个账户，再点一键补全
  await clickLabel('线索池')
  const box = findAll((n) => n.type === 'input' && n.props.type === 'checkbox'
    && String(n.props['aria-label'] || '').includes('Aurora Storage'))[0]
  assert.ok(box, '找不到勾选框')
  box.props.onChange({ target: { checked: true } })
  html = await settle()
  html = await clickLabel('一键补全')
  assert.ok(html.includes('写入会话'), '没说明写到哪条会话')
  assert.ok(html.includes('bound-00'), '提示里没带会话短号')

  host.drafts.length = 0
  html = await clickLabel('写入会话草稿')
  await settle(4)
  assert.equal(host.drafts.length, 1, `没写草稿：${host.drafts.length} 次`)
  assert.equal(host.drafts[0].sessionId, 's-bound-0001', '写错了会话')
  assert.ok(html.includes('去会话里点发送'), '写完没提示去发送')
  assert.ok(!html.includes('一键补全 · 生成提示词'), '写成功后弹窗没关')
})

const failed = results.filter(([status]) => status === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
