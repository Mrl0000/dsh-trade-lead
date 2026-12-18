// 采集计划（S1 设条件 / S2 翻页取数）的回归测试。
//
// 重点验证三件在真实链路上会静默出错、且素材里反复踩过的事：
//   1. 10000 条硬顶是静默的 —— 不报错、只是少了，必须靠两个口径判定
//   2. 拆窗只能动日期，且必须递归到每窗低于硬顶
//   3. 翻页会假成功 —— 点中隐藏禁用的分页器返回 ok 但页面不动，抓回上一页
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  createCrawlPlan, splitMonthWindow, validMonthRange, isValidMonth,
  judgeCap, recordProbe, nextPendingWindow, summarizePlan,
  verifyPageTurn, rowsFingerprint, recordPage, CAP_LAST_PAGE,
  crossCheckTotal,
} from '../lib/crawl.js'
import { resolveConfig } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

// ===========================================================================
// 一、月份区间与拆窗
// ===========================================================================

await test('月份区间校验：只接受 yyyy-MM，起不晚于止', () => {
  assert.equal(isValidMonth('2025-03'), true)
  assert.equal(isValidMonth('2025-13'), false)
  assert.equal(isValidMonth('2025-3'), false)
  assert.equal(isValidMonth('2025-03-01'), false)
  assert.equal(validMonthRange('2025-03', '2026-02'), true)
  assert.equal(validMonthRange('2026-02', '2025-03'), false)
  assert.equal(validMonthRange('2025-03', '2025-03'), true)
})

await test('对半拆：两段既不重叠也不留缝', () => {
  const halves = splitMonthWindow('2025-03', '2026-02')
  assert.ok(halves, '应该能拆')
  assert.equal(halves.length, 2)
  assert.equal(halves[0].from, '2025-03')
  assert.equal(halves[1].to, '2026-02')
  // 前半止 + 1 月 = 后半起
  const [y, m] = halves[0].to.split('-').map(Number)
  const nextMonth = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
  assert.equal(halves[1].from, nextMonth, '两段之间不能有缝也不能重叠')
})

await test('单月无法再拆', () => {
  assert.equal(splitMonthWindow('2026-01', '2026-01'), null)
})

await test('连续拆到底：每段都是单月，且完整覆盖', () => {
  let windows = [{ from: '2026-01', to: '2026-04' }]
  for (let round = 0; round < 10; round += 1) {
    const next = []
    for (const w of windows) {
      const halves = splitMonthWindow(w.from, w.to)
      if (halves) next.push(...halves)
      else next.push(w)
    }
    windows = next
    if (windows.every((w) => w.from === w.to)) break
  }
  assert.ok(windows.every((w) => w.from === w.to), '应全部拆到单月')
  assert.deepEqual(windows.map((w) => w.from).sort(), ['2026-01', '2026-02', '2026-03', '2026-04'])
})

// ===========================================================================
// 二、触顶判定（这是最容易被静默骗过的地方）
// ===========================================================================

await test('共N条 < 硬顶 且末页也对得上：未触顶', () => {
  const v = judgeCap({ total: 3026, lastPage: 101 })
  assert.equal(v.verdict, 'ok')
})

await test('共N条 ≥ 10000：触顶', () => {
  const v = judgeCap({ total: 12000 })
  assert.equal(v.verdict, 'capped')
  assert.ok(v.reason.includes('静默丢失'))
})

await test('只有末页号 = 334 也能判定触顶', () => {
  const v = judgeCap({ lastPage: CAP_LAST_PAGE })
  assert.equal(v.verdict, 'capped')
  assert.equal(CAP_LAST_PAGE, 334, '30 条/页时 10000 条的末页应为 334')
})

await test('两个口径对不上：不选一个信，而是停手', () => {
  // 共 12000 条（已触顶），但末页只到 100 页（≈3000 条）——矛盾
  const v = judgeCap({ total: 12000, lastPage: 100 })
  assert.equal(v.verdict, 'inconsistent')
  assert.ok(v.reason.includes('停手'), '必须要求停手核对')
})

await test('共N条和末页都没读到：unknown，不许当采全', () => {
  const v = judgeCap({})
  assert.equal(v.verdict, 'unknown')
  assert.ok(v.reason.includes('不要凭'))
})

await test('10 条/页时末页 1000 也算触顶（页大小会影响末页号）', () => {
  const v = judgeCap({ lastPage: 1000, pageSize: 10 })
  assert.equal(v.verdict, 'capped')
})

// ===========================================================================
// 三、探测状态机
// ===========================================================================

const newPlan = () => createCrawlPlan({
  country: '马来西亚', hsCodes: ['85235111'], windowFrom: '2025-03', windowTo: '2026-02',
})

await test('未触顶：接受该窗口', () => {
  const out = recordProbe(newPlan(), 'W1', { total: 3026, lastPage: 101 })
  assert.equal(out.action, 'accept')
  assert.equal(out.window.status, 'accepted')
  assert.equal(out.plan.windows.length, 1)
})

await test('触顶：拆成两个子窗口，父窗口保留追溯', () => {
  const out = recordProbe(newPlan(), 'W1', { total: 26000, lastPage: 334 })
  assert.equal(out.action, 'split')
  assert.equal(out.plan.windows.length, 3)
  assert.equal(out.children.length, 2)
  assert.equal(out.children[0].depth, 1)
  assert.equal(out.window.status, 'split')
  assert.equal(out.window.total, 26000, '父窗口保留总量，便于追溯')
})

await test('单月仍触顶：宣告拆到底，并给出换维度建议', () => {
  const plan = createCrawlPlan({
    country: '印度', hsCodes: ['85235100'], windowFrom: '2026-01', windowTo: '2026-01',
  })
  const out = recordProbe(plan, 'W1', { total: 15000 })
  assert.equal(out.action, 'over-cap')
  assert.equal(out.window.status, 'over-cap')
  assert.ok(out.advice.includes('编码维度') || out.advice.includes('按 HS 编码'))
  assert.ok(out.advice.includes('不要静默丢数'))
})

await test('口径矛盾时停下，不拆也不接受', () => {
  const out = recordProbe(newPlan(), 'W1', { total: 12000, lastPage: 100 })
  assert.equal(out.action, 'stop')
  assert.equal(out.window.status, 'pending', '窗口应留在待处理状态')
  assert.ok(out.advice.includes('停手'))
})

await test('递归拆窗到全部低于硬顶，且总量不重复计', () => {
  let plan = createCrawlPlan({
    country: '印度', hsCodes: ['85235100'], windowFrom: '2025-01', windowTo: '2025-12',
  })
  // 每月都超顶的前提不存在；这里模拟"每两个月 12000 条"
  let guard = 0
  while (guard < 100) {
    guard += 1
    const pending = nextPendingWindow(plan)
    if (!pending) break
    const months = (() => {
      const [ay, am] = pending.from.split('-').map(Number)
      const [by, bm] = pending.to.split('-').map(Number)
      return (by * 12 + bm) - (ay * 12 + am) + 1
    })()
    const total = months === 12 ? 72000 : months >= 6 ? 36000 : months >= 3 ? 18000 : months === 2 ? 12000 : 5000
    plan = recordProbe(plan, pending.id, { total }).plan
  }
  const s = summarizePlan(plan)
  assert.equal(s.done, true, '应全部处理完')
  assert.equal(s.overCapWindows, 0, '拆到最后每段都该低于硬顶')
  // 每个叶子窗口都是 1 个月 5000 条 → 12 个窗口 60000 条
  assert.equal(s.totalReported, 60000, `叶子窗口总量应为 60000，实际 ${s.totalReported}`)
  assert.equal(s.acceptedWindows, 12)
})

await test('先探浅层窗口（先粗后细）', () => {
  let plan = newPlan()
  plan = recordProbe(plan, 'W1', { total: 26000 }).plan // 拆成两个 depth 1
  const next = nextPendingWindow(plan)
  assert.equal(next.depth, 1)
})

// ===========================================================================
// 四、翻页三判据（假成功检测）
// ===========================================================================

const makeRows = (page, pageSize = 30) => {
  const start = pageSize * page - (pageSize - 1)
  return Array.from({ length: pageSize }, (_, i) => [`${start + i}`, `Company ${start + i}`, '85235111'])
}

await test('正常翻页：三判据全过', () => {
  const page1 = makeRows(1)
  const page2 = makeRows(2)
  const r = verifyPageTurn({
    pageNumber: 2, rows: page2,
    previousFingerprint: rowsFingerprint(page1),
    uiPageNumber: 2,
  })
  assert.equal(r.ok, true, r.reason)
})

await test('翻页假成功：抓到上一页同一批行，指纹判据抓住', () => {
  const page1 = makeRows(1)
  const r = verifyPageTurn({
    pageNumber: 2,
    rows: page1, // 页面没动，还是第 1 页
    previousFingerprint: rowsFingerprint(page1),
    uiPageNumber: 1,
  })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('翻页假成功'), r.reason)
})

await test('首行序号对不上：抓出来', () => {
  const rows = makeRows(2).map((row) => [String(Number(row[0]) + 5), ...row.slice(1)])
  const r = verifyPageTurn({ pageNumber: 2, rows, previousFingerprint: 'x', uiPageNumber: 2 })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('首行序号'), r.reason)
})

await test('每页条数被弹回 10 时，首行序号判据会失效并暴露出来', () => {
  // 实际按 10 条/页抓，但按 30 的假设算：第 2 页首行应是 31，实际是 11
  const rowsTenPerPage = Array.from({ length: 10 }, (_, i) => [`${11 + i}`, 'X'])
  const r = verifyPageTurn({ pageNumber: 2, pageSize: 30, rows: rowsTenPerPage, previousFingerprint: 'x', uiPageNumber: 2 })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('首行序号'))
})

await test('零行也算失败（不是"这页没数据"）', () => {
  const r = verifyPageTurn({ pageNumber: 2, rows: [], previousFingerprint: 'x', uiPageNumber: 2 })
  assert.equal(r.ok, false)
  assert.ok(r.reason.includes('0 行'))
})

// ===========================================================================
// 五、覆盖度与断点续跑
// ===========================================================================

await test('覆盖度：导入少于报告总数时暴露出来', () => {
  let plan = newPlan()
  plan = recordProbe(plan, 'W1', { total: 800, lastPage: 27 }).plan
  plan = recordPage(plan, 'W1', { page: 1, rows: makeRows(1), uiPageNumber: 1 })
  const s = summarizePlan(plan)
  assert.equal(s.totalReported, 800)
  assert.equal(s.totalImported, 30)
  assert.ok(s.coverage < 1)
  assert.ok(Math.abs(s.coverage - 0.0375) < 1e-6)
})

await test('假成功的翻页不推进游标、不计入导入', () => {
  let plan = newPlan()
  plan = recordProbe(plan, 'W1', { total: 800 }).plan
  const page1 = makeRows(1)
  plan = recordPage(plan, 'W1', { page: 1, rows: page1, uiPageNumber: 1 })
  const afterFirst = plan.windows[0].pageCursor
  // 第 2 页抓回第 1 页内容
  plan = recordPage(plan, 'W1', { page: 2, rows: page1, uiPageNumber: 1 })
  assert.equal(plan.windows[0].pageCursor, afterFirst, '假成功的页不该推进游标')
  assert.equal(plan.windows[0].rowsImported, 30, '假成功的页不该计入导入')
  assert.equal(plan.windows[0].lastPageCheck.ok, false, '应记录失败')
})

await test('截断窗口被明确列出', () => {
  const plan = createCrawlPlan({
    country: '印度', hsCodes: ['85235100'], windowFrom: '2026-01', windowTo: '2026-01',
  })
  const out = recordProbe(plan, 'W1', { total: 15000 })
  const s = summarizePlan(out.plan)
  assert.equal(s.truncated.length, 1)
  assert.equal(s.truncated[0].total, 15000)
  assert.equal(s.truncated[0].kept, 10000)
})

// ===========================================================================
// 六、服务层
// ===========================================================================

const makeService = async (dir) => {
  const service = new TradeLeadService(resolveConfig({}))
  service.store.root = dir
  service.store.file = join(dir, 'state.json')
  service.store.state = null
  service.store.mtimeMs = 0
  return service
}

await test('服务层：建计划 → 探测 → 拆窗 → 状态查询', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crawl-svc-'))
  try {
    const service = await makeService(dir)
    const batch = await service.createBatch({
      name: '马来西亚 SSD', productLine: 'SATA-SSD', country: '马来西亚',
      hsCodes: ['85235111'], windowFrom: '2025-03', windowTo: '2026-02',
    })

    const created = await service.createCrawlPlan(batch.id)
    assert.equal(created.plan.windows.length, 1)
    assert.equal(created.summary.done, false)

    const probe1 = await service.recordProbe(batch.id, 'W1', { total: 26000, lastPage: 334 })
    assert.equal(probe1.action, 'split')
    assert.equal(probe1.summary.windows, 3)

    const children = probe1.children.map((c) => c.id)
    const probe2 = await service.recordProbe(batch.id, children[0], { total: 7000, lastPage: 234 })
    assert.equal(probe2.action, 'accept')
    const probe3 = await service.recordProbe(batch.id, children[1], { total: 5000, lastPage: 167 })
    assert.equal(probe3.action, 'accept')
    assert.equal(probe3.summary.done, true)
    assert.equal(probe3.summary.totalReported, 12000, '只统计叶子窗口，父窗口不重复计')

    const status = await service.crawlStatus(batch.id)
    assert.equal(status.summary.done, true)
    assert.equal(status.next, null)

    const state = await service.state()
    assert.ok(state.batches[batch.id].crawl, '计划应持久化在批次上')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('服务层：翻页上报会回传自证结果', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crawl-svc2-'))
  try {
    const service = await makeService(dir)
    const batch = await service.createBatch({
      name: 'x', productLine: 'SATA-SSD', country: '马来西亚',
      hsCodes: ['85235111'], windowFrom: '2025-03', windowTo: '2026-02',
    })
    await service.createCrawlPlan(batch.id)
    await service.recordProbe(batch.id, 'W1', { total: 800 })

    const ok = await service.recordCrawlPage(batch.id, 'W1', { page: 1, rows: makeRows(1), uiPageNumber: 1 })
    assert.equal(ok.pageCheck.ok, true)
    assert.equal(ok.pageCursor, 1)
    assert.equal(ok.rowsImported, 30)

    const bad = await service.recordCrawlPage(batch.id, 'W1', { page: 2, rows: makeRows(1), uiPageNumber: 1 })
    assert.equal(bad.pageCheck.ok, false)
    assert.equal(bad.pageCursor, 1, '失败不推进')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('服务层：没建计划时状态查询返回空而不是报错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crawl-svc3-'))
  try {
    const service = await makeService(dir)
    const batch = await service.createBatch({ name: 'x', productLine: 'SATA-SSD', country: 'MY' })
    const status = await service.crawlStatus(batch.id)
    assert.equal(status.plan, null)
    assert.equal(status.next, null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('服务层：缺时间窗时明确报错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crawl-svc4-'))
  try {
    const service = await makeService(dir)
    const batch = await service.createBatch({ name: 'x', productLine: 'SATA-SSD', country: 'MY' })
    await assert.rejects(() => service.createCrawlPlan(batch.id), /时间窗/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('服务层：采集指令覆盖关键卡点', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'crawl-svc5-'))
  try {
    const service = await makeService(dir)
    const batch = await service.createBatch({
      name: 'x', productLine: 'SATA-SSD', country: '马来西亚',
      hsCodes: ['85235111'], windowFrom: '2025-03', windowTo: '2026-02',
    })
    await service.createCrawlPlan(batch.id)
    const status = await service.crawlStatus(batch.id)
    assert.ok(status.next)
    const text = JSON.stringify(status.next)
    // 必须提到这些踩过的坑（2026-12-16 真跑后更新：数据源改组件，不再勾弹窗叶子）
    assert.ok(text.includes('setSID'), '应提醒用组件 setSID 设数据源')
    assert.ok(text.includes('不要点弹窗'), '应明确不要点数据源弹窗')
    assert.ok(text.includes('30'), '应提醒每页条数 30')
    assert.ok(text.includes('datatotal'), '应提醒总数在 .datatotal 里')
    assert.ok(text.includes('跳页框'), '应提醒用跳页框翻页')
    assert.ok(text.includes('弹回'), '应提醒提交会把每页条数弹回 10')
    assert.ok(text.includes('禁动画') || text.includes('transition'), '应提醒先禁动画')
    assert.ok(text.includes('开关键'), '应提醒设置条件按钮是 toggle')
    assert.ok(text.includes('yyyyMM') || text.includes('202503'), '应提醒日期写成 yyyyMM')
    assert.ok(status.next.warnings.some((w) => w.includes('截断') || w.includes('挖空')), '应提醒回包截断')
    assert.ok(status.next.warnings.some((w) => w.includes('最多 2 次')), '应提醒提交次数上限')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 六、站点改版后的触顶判定（2026-12-16 实测：共N条已消失）
// ===========================================================================

await test('共N条读到就用它；读不到则靠末页×页大小反推', () => {
  // 老站点：有共N条
  const withTotal = judgeCap({ total: 9999, lastPage: 334, pageSize: 30 })
  assert.equal(withTotal.verdict, 'ok', '9999 < 10000，未触顶')

  const cappedTotal = judgeCap({ total: 12000, lastPage: 400, pageSize: 30 })
  assert.equal(cappedTotal.verdict, 'capped')

  // 新站点：共N条为 null，只有末页号
  const noTotal = judgeCap({ total: null, lastPage: 89, pageSize: 30 })
  assert.equal(noTotal.verdict, 'ok', '89×30=2670，未触顶')
  assert.equal(noTotal.evidence.impliedTotal, 2670)

  const noTotalCapped = judgeCap({ total: null, lastPage: 334, pageSize: 30 })
  assert.equal(noTotalCapped.verdict, 'capped', '334×30=10020 ≥ 10000')
  assert.equal(noTotalCapped.evidence.impliedTotal, 10020)
})

await test('两个口径都没有就判 unknown，不许当采全', () => {
  const r = judgeCap({ total: null, lastPage: null })
  assert.equal(r.verdict, 'unknown')
  assert.ok(r.reason.includes('无法判断'))
})

await test('换页大小交叉验证：一致才算数', () => {
  // 实测数据：10条/页末页267，30条/页末页89，都是 2670
  const ok = crossCheckTotal({
    lastPageAtSmall: 267, pageSizeSmall: 10,
    lastPageAtLarge: 89, pageSizeLarge: 30,
  })
  assert.equal(ok.consistent, true)
  assert.equal(ok.estimate, 2670)
  assert.equal(ok.range[1], 2670)
  assert.ok(ok.range[0] < ok.range[1], '应给出区间而不是单个数字')

  // 读错一个：267 vs 100
  const bad = crossCheckTotal({
    lastPageAtSmall: 267, pageSizeSmall: 10,
    lastPageAtLarge: 100, pageSizeLarge: 30,
  })
  assert.equal(bad.consistent, false)
  assert.equal(bad.estimate, null, '不一致时不许给估算值')
  assert.ok(bad.reason.includes('读错'))

  // 少给一个口径
  const partial = crossCheckTotal({ lastPageAtSmall: 267, pageSizeSmall: 10 })
  assert.equal(partial.consistent, false)
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
