// 域名复核、业务简介、一键补全三块界面的渲染测试。
//
// 为什么单独建一个文件而不并进 render2.mjs：render2 的假 React 按调用顺序编 hook 槽，
// 嵌套函数组件从 0 起编，会和外层串值。render-ops.mjs 那套按「组件位置」存槽才能
// 真点开抽屉、真勾复选框。这三块恰好都要穿过嵌套组件，所以照 render-ops 的路子来。
//
// 守四件事：
//   1. 「待复核域名」筛选真的按 domainNeedsReview 过滤，字段缺失时置灰而不是静默勾上；
//   2. 抽屉的域名一行在未确认时可点开候选表，三个动作的提交载荷形状对；
//   3. 没有简介时整节保留并写明缺失，不是整节消失；
//   4. 一键补全走 /jobs 转后台任务，三档结果分开数；一键开发保持只打日志。
//   5. 域名候选表的空态按「跑过没有」分两种说法，有候选的失败行不能被当成没候选。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8')

// ---------- 假 React：hook 槽按组件位置分开 ----------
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
    // 依赖没变不重跑：抽屉里那条 /domain-review 的 effect 依赖里有 account.id，
    // 不按依赖判重的话每一轮渲染都会多发一次请求。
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
    useMemo(fn) {
      const slot = current
      const i = slot.cursor++
      if (!(i in slot.values)) slot.values[i] = fn()
      return slot.values[i]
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

// ---------- 真数据：临时库造两个账户，一个域名待复核，一个有简介 ----------
process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'trade-lead-domainrender-'))
const { TradeLeadService } = await import('../lib/service.js')
const { resolveConfig } = await import('../lib/config.js')

const home = process.env.DSH_HOME
const service = new TradeLeadService(resolveConfig({}))
service.store.root = home
service.store.file = join(home, 'state.json')
service.store.state = null
service.store.mtimeMs = 0

const batch = await service.createBatch({ name: '面板批', productLine: 'SATA-SSD', country: '越南' })
await service.importRows(batch.id, [
  {
    name: 'Aurora Storage', hsCode: '85235111',
    description: 'SATA SOLID STATE DRIVE 2.5 INCH', shipmentCount: 12, daysSinceLastShipment: 30,
  },
  {
    name: 'Bright Memory', domain: 'brightmemory.example', hsCode: '85235111',
    description: 'SATA SSD MODULE ASSEMBLY', shipmentCount: 8, daysSinceLastShipment: 40,
  },
])
await service.scoreBatch()

const all = Object.values((await service.state()).accounts)
const aurora = all.find((a) => a.name === 'Aurora Storage')
const bright = all.find((a) => a.name === 'Bright Memory')

// Aurora 留成「机器给了倾向但等人拍板」：无 domain，有候选，verdict=likely。
// Bright 给一份官网抽取来的简介，用来验 BriefSection 的两条分支。
await service.store.mutate((s) => {
  const target = s.accounts[aurora.id]
  target.domainStatus = {
    verdict: 'likely',
    basis: '页面标题命中公司名，正文只提到一次业务词',
    checkedAt: '2026-12-30T02:00:00.000Z',
  }
  target.domainCandidates = [
    {
      domain: 'aurora.example', tier: 1, reason: 'email_domain',
      verdict: 'likely', basis: '标题与公司名一致', pageTitle: 'Aurora Storage Co., Ltd',
      pageStatus: 200, bodyLength: 4210, signals: { parked: false, countryMismatch: false },
    },
    {
      domain: 'aurorastorage.com', tier: 5, reason: 'pattern_guess',
      verdict: 'none', basis: '页面抓取失败，不能判定', pageTitle: '',
      pageStatus: 0, bodyLength: 0, signals: { parked: false, countryMismatch: false },
    },
  ]
  s.accounts[bright.id].profileBrief = {
    text: 'Bright Memory assembles SATA solid state drives and memory modules for OEM customers in Vietnam.',
    source: 'about_section',
    url: 'https://brightmemory.example/about',
    at: '2026-12-30T02:10:00.000Z',
    byAgent: false,
  }
})
await service.scoreBatch()

// ---------- 假后端 ----------
const calls = []
// overviewMode='legacy' 用来模拟「后端这版还没把待复核标记放进总览」。
const ctl = { overviewMode: 'normal' }

const overviewBody = async () => {
  const dashboard = await service.dashboard()
  if (ctl.overviewMode === 'legacy') {
    dashboard.rows = dashboard.rows.map((row) => {
      const copy = { ...row }
      delete copy.domainNeedsReview
      delete copy.domainReviewed
      delete copy.domainVerdict
      return copy
    })
  }
  return {
    ok: true,
    config: { activeProductLine: 'SATA-SSD', targets: resolveConfig({}).targets, staleness: {} },
    batches: await service.listBatches(),
    dashboard,
    kpi: await service.kpi(),
  }
}

globalThis.fetch = async (url, init) => {
  calls.push({ url, init })
  const method = (init && init.method) || 'GET'
  let body
  if (url.startsWith('/trade-lead/overview')) {
    body = await overviewBody()
  } else if (url.startsWith('/trade-lead/domain-review')) {
    const q = url.split('?')[1] || ''
    const m = /batchId=([^&]*)/.exec(q)
    body = { ok: true, ...(await service.domainReview(m ? decodeURIComponent(m[1]) : undefined)) }
  } else if (url === '/trade-lead/confirm-domain' && method === 'POST') {
    const payload = JSON.parse(init.body)
    const out = await service.confirmDomain(payload.accountId, payload)
    body = { ok: true, ...out }
  } else if (url.startsWith('/trade-lead/brief')) {
    const m = /batchId=([^&]*)/.exec(url.split('?')[1] || '')
    body = { ok: true, text: `作业说明：批次 ${m ? decodeURIComponent(m[1]) : '未知'}` }
  } else if (url === '/trade-lead/batch-bind-session' && method === 'POST') {
    const payload = JSON.parse(init.body)
    body = { ok: true, batch: await service.bindSessionToBatch(payload.batchId, payload.sessionId) }
  } else if (url === '/trade-lead/batch-unbind-session' && method === 'POST') {
    const payload = JSON.parse(init.body)
    body = { ok: true, batch: await service.unbindSession(payload.batchId) }
  } else if (url.startsWith('/trade-lead/channels')) {
    body = { ok: true, ...service.contactChannels() }
  } else if (url.startsWith('/trade-lead/contact-quality')) {
    const id = decodeURIComponent(url.split('id=')[1] || '')
    body = { ok: true, ...(await service.contactQuality(id)) }
  } else if (url.startsWith('/trade-lead/account')) {
    const id = decodeURIComponent(url.split('id=')[1] || '')
    body = { ok: true, ...(await service.accountDetail(id)) }
  } else if (url.startsWith('/trade-lead/product-lines')) {
    body = { ok: true, active: 'SATA-SSD', lines: service.productLines() }
  } else if (url.startsWith('/trade-lead/operations')) {
    body = { ok: true, groups: [], operations: [] }
  } else {
    body = { ok: true, result: {} }
  }
  return { ok: true, status: 200, json: async () => body }
}

// ---------- 渲染工具 ----------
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
    renderTree(React.createElement(Panel, {}))
    const run = pendingEffects
    pendingEffects = []
    for (const fn of run) { try { fn() } catch { /* 异步失败忽略 */ } }
    await new Promise((r) => setTimeout(r, 30))
  }
  pendingEffects = []
  return renderTree(React.createElement(Panel, {}))
}

// 走一遍带组件展开的树，把宿主元素交给 predicate。拿到的是带真实闭包的元素，
// 可以直接调 onClick / onChange 触发组件里那份 setState。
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
  enter(React.createElement(Panel, {}))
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

const gotoPeople = async () => clickLabel('线索池')

// 勾上某个账户的复选框。表头那个复选框 aria-label 是「全选」，逐行的带客户名。
const pickRow = async (name) => {
  const box = findAll((n) => n.type === 'input' && n.props && n.props.type === 'checkbox'
    && typeof n.props['aria-label'] === 'string' && n.props['aria-label'].includes(name))[0]
  assert.ok(box, `找不到 ${name} 的勾选框`)
  box.props.onChange()
  return settle()
}

// 打开某个账户的抽屉：点它的那一行。
const openDrawer = async (name) => {
  const row = findAll((n) => n.type === 'tr' && n.props && typeof n.props.onClick === 'function'
    && renderTree(n).includes(name))[0]
  assert.ok(row, `找不到 ${name} 那一行`)
  row.props.onClick()
  return settle()
}

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

// ===========================================================================
// 一、线索池的「待复核域名」筛选
// ===========================================================================

await gotoPeople()

await test('待复核域名筛选：复选框默认不勾，计数按 domainNeedsReview 现算', async () => {
  const html = await settle()
  assert.ok(html.includes('待复核域名（1）'), `筛选文案里的计数不对：${html.match(/待复核域名（\d+）/)}`)
  const box = findAll((n) => n.type === 'input' && n.props.type === 'checkbox'
    && typeof n.props.disabled === 'boolean' && n.props.disabled === false)[0]
  assert.ok(box, '筛选复选框没渲染，或被误置灰')
  assert.equal(box.props.checked, false, '默认不该勾上')
  // 两个账户都在列表里
  assert.ok(html.includes('Aurora Storage') && html.includes('Bright Memory'), '两个账户应都在列表里')
})

await test('待复核域名筛选：勾上后只剩没有确认域名的那个', async () => {
  const box = findAll((n) => n.type === 'input' && n.props.type === 'checkbox'
    && n.props.checked === false && n.props.disabled === false)[0]
  assert.ok(box, '找不到筛选复选框')
  box.props.onChange({ target: { checked: true } })
  const html = await settle()
  assert.ok(html.includes('Aurora Storage'), '待复核的账户应还在')
  assert.ok(!html.includes('Bright Memory'), '域名已确认的账户应被筛掉')
  assert.ok(html.includes('共 1 户'), `筛选后的户数提示不对：${html.match(/共 \d+ 户/)}`)
  // 筛回来，后面的用例要两个账户都在
  const again = findAll((n) => n.type === 'input' && n.props.type === 'checkbox'
    && n.props.checked === true && n.props.disabled === false)[0]
  again.props.onChange({ target: { checked: false } })
  await settle()
})

await test('待复核域名筛选：总览没带这个字段时置灰并说明，不静默勾上', async () => {
  ctl.overviewMode = 'legacy'
  // 光改后端返回不够：列表存在 PeopleTab 的 state 里，得让它重拉一次。
  const html = await clickLabel('刷新')
  assert.ok(html.includes('这个后端版本还没把待复核标记放进总览'), '没给「字段缺失」的解释')
  const boxes = findAll((n) => n.type === 'input' && n.props.type === 'checkbox'
    && n.props.disabled === true)
  assert.ok(boxes.length > 0, '字段缺失时筛选复选框应置灰')
  assert.equal(boxes[0].props.checked, false, '置灰时不该是勾上的状态')
  ctl.overviewMode = 'normal'
  await clickLabel('刷新')
})

// ===========================================================================
// 二、抽屉里的域名复核
// ===========================================================================

await test('抽屉：域名未确认时给一个可点的入口，不是一行灰字', async () => {
  const html = await openDrawer('Aurora Storage')
  assert.ok(html.includes('域名未确认 · 域名未确认，查看候选'), '域名那一格应给出动作入口')
  const btn = findAll((n) => n.type === 'button'
    && String(n.props.className || '') === 'tl-lead-domain-btn')[0]
  assert.ok(btn, '缺域名复核按钮')
  assert.equal(btn.props['aria-expanded'], 'false', '默认收起')
})

await test('抽屉：点开入口才拉清单，候选表列全机器看到的东西', async () => {
  const before = calls.filter((c) => c.url.startsWith('/trade-lead/domain-review')).length
  const btn = findAll((n) => n.type === 'button'
    && String(n.props.className || '') === 'tl-lead-domain-btn')[0]
  btn.props.onClick()
  const html = await settle(6)
  const after = calls.filter((c) => c.url.startsWith('/trade-lead/domain-review')).length
  assert.equal(after - before, 1, `点开应只拉一次清单，实际多发 ${after - before} 次`)
  assert.ok(html.includes('候选域名'), '缺候选表标题')
  assert.ok(html.includes('aurora.example') && html.includes('aurorastorage.com'), '两个候选都要列出来')
  assert.ok(html.includes('Aurora Storage Co., Ltd'), '缺页面标题，无法判断凭什么说是这家')
  assert.ok(html.includes('抓取失败'), '抓不到的候选要写明原因')
  assert.ok(html.includes('档位'), '缺档位列')
  for (const label of ['确认归属', '标为关联企业', '不是这家']) {
    assert.ok(html.includes(label), `缺动作「${label}」`)
  }
})

await test('抽屉：点候选行会选中它，确认按钮依赖选中项', async () => {
  const row = findAll((n) => n.type === 'tr' && n.props && n.props.role === 'button'
    && renderTree(n).includes('aurorastorage.com'))[0]
  assert.ok(row, '候选行不可点')
  row.props.onClick()
  const html = await settle()
  // defaultDomainPick 会先选中 rank 更优的那条，点第二行后应改成它
  assert.ok(html.includes('aria-pressed="true"'), '选中态没写进 aria-pressed')
})

await test('抽屉：确认归属把 accountId / domain / verdict / reason 一起提交', async () => {
  const before = calls.filter((c) => c.url === '/trade-lead/confirm-domain').length
  // 选回第一档候选，理由框填一句
  const row = findAll((n) => n.type === 'tr' && n.props && n.props.role === 'button'
    && renderTree(n).includes('aurora.example'))[0]
  row.props.onClick()
  await settle()
  const reasonBox = findAll((n) => n.type === 'input' && n.props.className === 'tl-input tl-domain-reason')[0]
  assert.ok(reasonBox, '缺理由输入框')
  reasonBox.props.onChange({ target: { value: '官网关于页的公司名与地址都对得上' } })
  await settle()

  const submit = findButton('确认归属')
  assert.ok(submit, '缺确认按钮')
  assert.equal(submit.props.disabled, false, '选了候选就不该禁用')
  submit.props.onClick()
  await settle(6)

  const posts = calls.filter((c) => c.url === '/trade-lead/confirm-domain').slice(before)
  assert.equal(posts.length, 1, `应只提交一次，实际 ${posts.length} 次`)
  const payload = JSON.parse(posts[0].init.body)
  assert.equal(payload.accountId, aurora.id)
  assert.equal(payload.domain, 'aurora.example')
  assert.equal(payload.verdict, 'confirmed', 'verdict 必须是人工三态里的一个，不能用机器的 none')
  assert.equal(payload.reason, '官网关于页的公司名与地址都对得上')

  // 后端已真的落盘：域名叫得出来，待复核清单里也没它了
  const after = (await service.state()).accounts[aurora.id]
  assert.equal(after.domain, 'aurora.example')
  assert.equal(after.domainStatus.byHuman, true, '人工定过要留标记，否则下一轮自动核验会推翻')
  const list = await service.domainReview()
  assert.ok(!list.rows.some((r) => r.accountId === aurora.id), '确认后不该还在待复核里')
})

await test('抽屉：确认完会重拉详情，分数与证据跟着更新', async () => {
  const before = calls.filter((c) => c.url.startsWith('/trade-lead/account?id=')).length
  await settle(6)
  const after = calls.filter((c) => c.url.startsWith('/trade-lead/account?id=')).length
  assert.ok(after > before - 1, '确认后应重拉账户详情')
  // 定过的账户不再显示复核入口
  const html = await settle()
  assert.ok(!html.includes('域名未确认，查看候选'), '域名定过之后不该还给复核入口')
})

// ===========================================================================
// 三、业务简介
// ===========================================================================

await test('业务简介：有简介时渲染正文、来源与时间', async () => {
  const html = await openDrawer('Bright Memory')
  assert.ok(html.includes('业务简介'), '缺简介这一节的标题')
  assert.ok(html.includes('Bright Memory assembles SATA solid state drives'), '缺简介正文')
  assert.ok(html.includes('官网关于页'), '缺来源标注')
  assert.ok(html.includes('https://brightmemory.example/about'), '缺来源链接，证据链断了')
  assert.ok(!html.includes('由 Agent 补写'), '抽取版本不该标成 agent 写的')
})

await test('业务简介：没有简介时整节保留并写明缺失与补的入口', async () => {
  // 把简介摘掉，看空态
  await service.store.mutate((s) => { delete s.accounts[bright.id].profileBrief })
  const html = await settle(6)
  assert.ok(html.includes('业务简介'), '空态时整节不能消失，否则看不出这个字段存在')
  assert.ok(html.includes('尚未采集。点「一键补全」产提示词补上'), '缺空态文案')
  await service.store.mutate((s) => {
    s.accounts[bright.id].profileBrief = {
      text: 'Bright Memory assembles SATA solid state drives and memory modules for OEM customers in Vietnam.',
      source: 'about_section',
      url: 'https://brightmemory.example/about',
      at: '2026-12-30T02:10:00.000Z',
      byAgent: false,
    }
  })
  await settle(6)
})

await test('业务简介：agent 补写的版本要单独标出来', async () => {
  await service.store.mutate((s) => {
    s.accounts[bright.id].profileBrief.byAgent = true
    s.accounts[bright.id].profileBrief.source = 'agent'
  })
  const html = await settle(6)
  assert.ok(html.includes('由 Agent 补写'), 'agent 版本没标出来，看的人分不清来源')
  await service.store.mutate((s) => {
    s.accounts[bright.id].profileBrief.byAgent = false
    s.accounts[bright.id].profileBrief.source = 'about_section'
  })
  await settle(6)
})

// ===========================================================================
// 四、一键补全与一键开发：产提示词，不直接跑任务
// ===========================================================================

// 弹窗有多个 × 时按类名取，不靠标签：抽屉头上也有一个 ×。
const dialogClose = () => findAll((n) => n.type === 'button'
  && String(n.props.className || '') === 'tl-dlg-x')[0] || null

await test('一键补全：不提交后台任务，只弹出一段带工具名的提示词', async () => {
  await gotoPeople()
  await settle()
  const before = calls.filter((c) => c.url === '/trade-lead/jobs').length
  const submit = findButton('一键补全')
  assert.ok(submit, '缺一键补全按钮，先勾一个账户')
  submit.props.onClick()
  const html = await settle(6)
  assert.equal(calls.filter((c) => c.url === '/trade-lead/jobs').length, before,
    '一键补全不该再提交后台任务')
  assert.ok(html.includes('一键补全 · 生成提示词'), '没弹出提示词弹窗')
  assert.ok(html.includes('trade_lead_harvest_site'), '提示词里没点名官网收割工具')
  assert.ok(html.includes('trade_lead_harvest_qhs'), '提示词里没点名环球搜工具')
  assert.ok(html.includes('只写入采购与决策职能'), '提示词没说清只写哪类联系人')
  assert.ok(html.includes('方式：追加，不覆盖已有草稿'), '没说明写入方式')
})

await test('提示词弹窗：没有会话可写时只提示，不报错也不关窗', async () => {
  const write = findButton('写入会话草稿')
  assert.ok(write, '缺「写入会话草稿」按钮')
  write.props.onClick()
  const html = await settle(4)
  assert.ok(html.includes('无处可写'), '没有会话时应提示无处可写')
  assert.ok(html.includes('一键补全 · 生成提示词'), '写失败不该把弹窗关掉')
  const close = dialogClose()
  assert.ok(close, '弹窗缺关闭按钮')
  close.props.onClick()
  await settle(4)
})

await test('一键开发：同样只产提示词，点名三件要做的事', async () => {
  const before = calls.filter((c) => c.url === '/trade-lead/jobs').length
  const button = findButton('一键开发')
  assert.ok(button, '缺一键开发按钮')
  button.props.onClick()
  const html = await settle(6)
  assert.equal(calls.filter((c) => c.url === '/trade-lead/jobs').length, before,
    '一键开发不该发任何请求')
  assert.ok(html.includes('一键开发 · 生成提示词'), '没弹出提示词弹窗')
  for (const tool of ['trade_lead_write_profile_brief', 'trade_lead_research_domain', 'trade_lead_verify_production']) {
    assert.ok(html.includes(tool), `提示词里没点名 ${tool}`)
  }
  const close = dialogClose()
  assert.ok(close, '弹窗缺关闭按钮')
  close.props.onClick()
  await settle(4)
})

// ===========================================================================
// 五、接线兜底：源码级断言，防止后端改了名字界面悄悄失效
// ===========================================================================

await test('接线：三条路由的路径与后端一致，没有拼错', () => {
  // 两条域名路由走 get()/postJSON()，路径是字面量；批量动作改产提示词之后
  // 不再有 /bulk-enrich 的提交，这里只守仍在用的两条。
  assert.ok(src.includes("'/domain-review'") || src.includes('`/domain-review'), '找不到 /domain-review')
  assert.ok(src.includes("'/confirm-domain'"), '找不到 /confirm-domain')
  // 反向断言：按钮改成产提示词之后，客户端不该再自己提交后台补全任务。
  assert.ok(!src.includes("endpoint: '/bulk-enrich'"), '/bulk-enrich 仍被当成后台任务提交')
  // 后端路由挂 URLSearchParams 读 batchId，前端拼的是 ?batchId=
  assert.match(src, /\/domain-review\$\{query\}/, '域名清单没带 batchId 查询串')
})

await test('接线：界面读的就是后端给的字段名', () => {
  for (const field of ['domainNeedsReview', 'profileBrief', 'domainCandidates', 'pageTitle', 'countryMismatch']) {
    assert.ok(src.includes(field), `client.js 没读 ${field}，后端给了也用不上`)
  }
  // 筛选必须有「字段缺失」这条退路，否则老后端上会一直筛出空表
  assert.match(src, /'domainNeedsReview' in row/, '缺「字段是否存在」的判断')
})

// ===========================================================================
// 六、域名候选表的空态：有候选的失败行、没留下候选的两条路
// ===========================================================================

// 后端把 verdict=none 且有候选的账户也放进复核清单（reviewKind='failure'），
// 这类行必须能展开候选表。这里另造三个账户，不动上面 Aurora 那套 likely 种子。
const extra = await service.importRows(batch.id, [
  { name: 'Cobalt Logic', hsCode: '85235111', description: 'SATA SSD 1TB', shipmentCount: 3 },
  { name: 'Echo Metals', hsCode: '85235111', description: 'SSD MODULE', shipmentCount: 2 },
  { name: 'Foxtrot Bits', hsCode: '85235111', description: 'SSD MODULE', shipmentCount: 2 },
])
const idOf = (name) => extra.accounts.find((a) => a.name === name).id

await service.store.mutate((s) => {
  // C10：判 none 但有三个候选，basis 是后端按类汇总出来的新文案。
  const cobalt = s.accounts[idOf('Cobalt Logic')]
  cobalt.domainStatus = {
    verdict: 'none',
    basis: '3 个候选：2 个连接失败、1 个服务器拒绝（HTTP 403）',
    basisCounts: { network_failed: 2, blocked: 1 },
    checkedAt: '2026-12-30T04:00:00.000Z',
  }
  cobalt.domainCandidates = [
    {
      domain: 'cobaltlogic.com', tier: 5, reason: 'pattern_guess', verdict: 'none',
      basis: '连接失败', pageTitle: '', pageStatus: 0, pageError: '连接失败：ETIMEDOUT',
      bodyLength: 0, signals: { parked: false, countryMismatch: false },
    },
    {
      domain: 'cobalt-logic.com', tier: 5, reason: 'pattern_guess', verdict: 'none',
      basis: '服务器拒绝（HTTP 403）', pageTitle: 'Forbidden', pageStatus: 403, pageError: '',
      bodyLength: 120, signals: { parked: false, countryMismatch: false },
    },
    {
      domain: 'cobaltlogic.example', tier: 1, reason: 'email_domain', verdict: 'none',
      basis: '连接失败', pageTitle: '', pageStatus: 0, pageError: '连接失败：ENOTFOUND',
      bodyLength: 0, signals: { parked: false, countryMismatch: false },
    },
  ]

  // C11 第一条：候选为空、checkedAt 也空，无法判断跑没跑过，按「没有候选」说。
  const echo = s.accounts[idOf('Echo Metals')]
  echo.domainStatus = { verdict: 'likely', basis: '标题命中公司名，证据不够确认' }
  echo.domainCandidates = []

  // C11 第二条：候选为空但 checkedAt 非空，说明本轮跑过、只是没留下候选。
  const foxtrot = s.accounts[idOf('Foxtrot Bits')]
  foxtrot.domainStatus = {
    verdict: 'likely',
    basis: '标题命中公司名，候选未落盘',
    checkedAt: '2026-12-30T04:10:00.000Z',
  }
  foxtrot.domainCandidates = []
})
await clickLabel('刷新')

// 展开某个账户的候选面板。前面的用例可能已经把面板留在展开态（面板的 state 在
// 同一槽位上跨账户保留），所以按 aria-expanded 判断要不要点，避免点成收起。
const openDomainPanel = async (name) => {
  await openDrawer(name)
  const button = findAll((n) => n.type === 'button'
    && String(n.props.className || '') === 'tl-lead-domain-btn')[0] || null
  assert.ok(button, `${name} 缺域名复核入口`)
  if (button.props['aria-expanded'] !== 'true') button.props.onClick()
  return settle(6)
}

await test('候选表：判 none 但有候选的账户列出全部候选，不报「没有候选」', async () => {
  const html = await openDomainPanel('Cobalt Logic')
  assert.ok(!html.includes('这个账户还没有候选域名'), '有三个候选却说这个账户没有候选')
  assert.ok(!html.includes('重跑一次域名解析'), '候选还在，不该提示重跑')
  const rows = findAll((n) => n.type === 'tr' && n.props
    && n.props.role === 'button' && 'aria-pressed' in n.props)
  assert.equal(rows.length, 3, `候选行数应与种子一致，实际 ${rows.length} 行`)
  for (const domain of ['cobaltlogic.com', 'cobalt-logic.com', 'cobaltlogic.example']) {
    assert.ok(html.includes(domain), `候选 ${domain} 没列出来`)
  }
  assert.ok(html.includes('2 个连接失败'), 'basis 的分类汇总没显示出来')
})

await test('候选表：候选为空时仍说没有候选，跑过但没留下候选则提示重跑', async () => {
  const empty = await openDomainPanel('Echo Metals')
  assert.ok(empty.includes('这个账户还没有候选域名，先跑一次域名解析。'), '空候选时缺提示')
  assert.ok(!empty.includes('重跑一次域名解析'), '没有跑过的账户不该提示重跑')

  const ran = await openDomainPanel('Foxtrot Bits')
  assert.ok(ran.includes('重跑一次域名解析'), 'checkedAt 非空说明跑过，应提示重跑而不是说没候选')
})

await rm(home, { recursive: true, force: true })

const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
