// 任务表契约测试：start 立即返回、快照是拷贝、失败不逃逸、淘汰不误伤在跑的任务。
//
// 目的：前端靠轮询 get() 拿结果，这里的每一条不变量一旦破了，界面上的表现是
// 「任务卡住不动」「任务凭空消失」「点开报错」，且都不会在别处报错。守四件事：
//   一、异步启动：start 返回时还没开始跑，startedAt 为 null。
//   二、状态流转：done 带 result 与 durationMs，failed 带 message 与数字型 status。
//   三、隔离：get / list 返回拷贝，外部改动不影响内部状态。
//   四、容量：只淘汰已结束的任务，queued / running 永不淘汰。
import assert from 'node:assert/strict'

import { JOB_STATUSES, JobRegistry } from '../lib/jobs.js'

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (error) {
    results.push(['fail', label, error.message])
  }
}

// runner 走 Promise.resolve().then，链上有几层 await，让出一轮宏任务最稳。
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

// 可控时钟：断言时间戳时不能依赖真实时间。
function makeRegistry(options = {}) {
  let clock = 1_700_000_000_000
  const registry = new JobRegistry({
    ...options,
    now: () => {
      clock += 1
      return clock
    },
  })
  return registry
}

// ---------------------------------------------------------------------------
// 一、异步启动
// ---------------------------------------------------------------------------

await test('JOB_STATUSES 是 queued/running/done/failed 四个状态', () => {
  assert.deepEqual(JOB_STATUSES, ['queued', 'running', 'done', 'failed'])
})

await test('start 立即返回 queued，且此时 startedAt 还是 null（runner 没同步执行）', async () => {
  const registry = makeRegistry()
  let ran = false
  const job = registry.start('production', async () => {
    ran = true
    return 'ok'
  })

  assert.equal(job.status, 'queued', `start 返回的 status 应为 queued，实际 ${job.status}`)
  assert.equal(job.name, 'production')
  assert.equal(typeof job.createdAt, 'number')
  assert.equal(job.startedAt, null, 'start 返回时 startedAt 已非空，说明 runner 同步执行了')
  assert.equal(ran, false, 'start 返回前 runner 就跑了')

  const read = registry.get(job.id)
  assert.equal(read.status, 'queued', `get 立刻读到的 status 应为 queued，实际 ${read.status}`)
  assert.equal(read.startedAt, null, 'get 立刻读到的 startedAt 已非空')

  await flush()
  assert.equal(ran, true, '让出微任务后 runner 仍没执行')
})

await test('runner 未开始时 progress/result/error/durationMs/finishedAt 都是 null', async () => {
  const registry = makeRegistry()
  const job = registry.start('pending', async () => 'x')
  assert.equal(job.progress, null, 'progress 初始应为 null')
  assert.equal(job.result, null, 'result 初始应为 null')
  assert.equal(job.error, null, 'error 初始应为 null')
  assert.equal(job.durationMs, null, 'durationMs 初始应为 null')
  assert.equal(job.finishedAt, null, 'finishedAt 初始应为 null')
  await flush()
})

// ---------------------------------------------------------------------------
// 二、状态流转
// ---------------------------------------------------------------------------

await test('任务跑完 status 为 done，result 是返回值，error 为 null，durationMs 是数字', async () => {
  const registry = makeRegistry()
  const payload = { accounts: 3, batchId: 'B00001' }
  const job = registry.start('collect', async () => payload)
  await flush()

  const done = registry.get(job.id)
  assert.equal(done.status, 'done', `status 应为 done，实际 ${done.status}`)
  assert.equal(done.error, null, 'done 时 error 应为 null')
  assert.deepEqual(done.result, payload, 'result 不是 runner 的返回值')
  assert.equal(typeof done.startedAt, 'number', 'done 时 startedAt 不是数字')
  assert.equal(typeof done.finishedAt, 'number', 'done 时 finishedAt 不是数字')
  assert.equal(typeof done.durationMs, 'number', `durationMs 不是数字，实际 ${done.durationMs}`)
  assert.equal(done.durationMs, done.finishedAt - done.startedAt, 'durationMs 不等于结束减开始')
  assert.ok(done.durationMs >= 0, `durationMs 为负：${done.durationMs}`)
})

await test('runner 抛错时 status 为 failed，error.message 保留，数字型 status 被记下', async () => {
  const registry = makeRegistry()
  const job = registry.start('crawl', async () => {
    const error = new Error('窗口超顶')
    error.status = 429
    throw error
  })
  await flush()

  const failed = registry.get(job.id)
  assert.equal(failed.status, 'failed', `status 应为 failed，实际 ${failed.status}`)
  assert.ok(failed.error, 'failed 时 error 为空')
  assert.equal(failed.error.message, '窗口超顶', `error.message 不对：${failed.error.message}`)
  assert.equal(failed.error.status, 429, `error.status 应记 429，实际 ${failed.error.status}`)
  assert.equal(failed.result, null, 'failed 时 result 应为 null')
  assert.equal(typeof failed.durationMs, 'number', 'failed 时 durationMs 不是数字')
})

await test('非数字 status 记为 null，没有 status 也记为 null', async () => {
  const registry = makeRegistry()
  const stringStatus = registry.start('a', async () => {
    const error = new Error('状态码是字符串')
    error.status = '500'
    throw error
  })
  const noStatus = registry.start('b', async () => {
    throw new Error('裸错误')
  })
  await flush()

  const first = registry.get(stringStatus.id)
  assert.equal(first.status, 'failed')
  assert.equal(first.error.status, null, `字符串 status 应记 null，实际 ${first.error.status}`)

  const second = registry.get(noStatus.id)
  assert.equal(second.status, 'failed')
  assert.equal(second.error.message, '裸错误')
  assert.equal(second.error.status, null, `缺 status 应记 null，实际 ${second.error.status}`)
})

await test('失败不会变成未处理的 rejection，进程继续往下跑', async () => {
  const registry = makeRegistry()
  // 定时器里同步抛错不会被上层 catch 到，只能靠 unhandledRejection 观察；
  // 这里在同一个宏任务窗口里挂监听，断言没收到。
  const seen = []
  const onUnhandled = (reason) => seen.push(reason)
  process.on('unhandledRejection', onUnhandled)
  registry.start('boom', async () => {
    throw new Error('不应逃逸')
  })
  await flush()
  await flush()
  process.off('unhandledRejection', onUnhandled)

  assert.deepEqual(
    seen.map((error) => error && error.message),
    [],
    `失败逃逸成了未处理的 rejection：${seen.map((error) => error && error.message).join('、')}`,
  )
})

// ---------------------------------------------------------------------------
// 三、progress 与快照拷贝
// ---------------------------------------------------------------------------

await test('report 写入的 progress 能读到，多次调用是合并不是覆盖', async () => {
  const registry = makeRegistry()
  let release = null
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const job = registry.start('slow', async (report) => {
    report({ step: 'fetch', page: 1 })
    report({ page: 2 })
    report({ total: 30 })
    await gate
    return 'finished'
  })
  await flush()

  const midway = registry.get(job.id)
  assert.equal(midway.status, 'running', `被卡住的任务 status 应为 running，实际 ${midway.status}`)
  assert.deepEqual(
    midway.progress,
    { step: 'fetch', page: 2, total: 30 },
    `progress 不是合并结果：${JSON.stringify(midway.progress)}`,
  )

  release()
  await flush()
  const done = registry.get(job.id)
  assert.equal(done.status, 'done')
  assert.deepEqual(done.progress, { step: 'fetch', page: 2, total: 30 }, '结束后 progress 被清掉了')
})

await test('get 返回拷贝：改 progress 与 result 不影响下一次 get', async () => {
  const registry = makeRegistry()
  const job = registry.start('copy', async (report) => {
    report({ page: 1 })
    return { accounts: 2 }
  })
  await flush()

  const first = registry.get(job.id)
  first.progress.page = 99
  first.result.accounts = 99
  first.status = 'failed'

  const second = registry.get(job.id)
  assert.equal(second.progress.page, 1, '外部改 progress 污染了内部状态')
  assert.equal(second.result.accounts, 2, '外部改 result 污染了内部状态')
  assert.equal(second.status, 'done', '外部改 status 污染了内部状态')
})

await test('list 返回的也是拷贝', async () => {
  const registry = makeRegistry()
  registry.start('one', async () => ({ accounts: 1 }))
  await flush()

  const rows = registry.list()
  assert.equal(rows.length, 1)
  rows[0].result.accounts = 99
  rows[0].name = '被外部改过'

  const again = registry.list()
  assert.equal(again[0].result.accounts, 1, '外部改 list 的 result 污染了内部状态')
  assert.equal(again[0].name, 'one', '外部改 list 的 name 污染了内部状态')
})

// ---------------------------------------------------------------------------
// 四、list 排序与 limit
// ---------------------------------------------------------------------------

await test('list 最新在前，limit 生效，非法 limit 退回默认 20', async () => {
  const registry = makeRegistry()
  for (let i = 1; i <= 25; i += 1) {
    registry.start(`task-${i}`, async () => i)
  }
  await flush()

  const all = registry.list({ limit: 25 })
  assert.equal(all.length, 25, `limit 给了 25，实际返回 ${all.length} 条`)
  assert.equal(all[0].name, 'task-25', `最新一条应是 task-25，实际 ${all[0].name}`)
  assert.equal(all[24].name, 'task-1', `最旧一条应是 task-1，实际 ${all[24].name}`)
  for (let i = 1; i < all.length; i += 1) {
    assert.ok(
      all[i - 1].createdAt >= all[i].createdAt,
      `第 ${i} 条的 createdAt 比前一条更新，排序反了`,
    )
  }

  assert.equal(registry.list().length, 20, '不给 limit 时应返回 20 条')
  assert.equal(registry.list({ limit: 3 }).length, 3, 'limit:3 没生效')
  assert.equal(registry.list({ limit: 0 }).length, 20, 'limit:0 没有退回 20')
  assert.equal(registry.list({ limit: -5 }).length, 20, 'limit:-5 没有退回 20')
  assert.equal(registry.list({ limit: 1.5 }).length, 20, 'limit:1.5 没有退回 20')
  assert.equal(registry.list({ limit: '8' }).length, 20, 'limit:"8" 没有退回 20')
})

await test('同一毫秒创建的任务，list 里新的在前', async () => {
  // now 固定不前进，逼所有任务共享同一个 createdAt。
  const registry = new JobRegistry({ now: () => 1_700_000_000_000 })
  registry.start('same-a', async () => 'a')
  registry.start('same-b', async () => 'b')
  registry.start('same-c', async () => 'c')
  await flush()

  const rows = registry.list()
  assert.deepEqual(
    rows.map((row) => row.name),
    ['same-c', 'same-b', 'same-a'],
    '同一毫秒创建的没按 id 倒序',
  )
})

// ---------------------------------------------------------------------------
// 五、容量与淘汰
// ---------------------------------------------------------------------------

await test('超过 max 时淘汰最旧的已结束任务，正在跑的任务保留', async () => {
  const registry = makeRegistry({ max: 2 })
  let release = null
  const gate = new Promise((resolve) => {
    release = resolve
  })

  const stuck = registry.start('stuck', async () => {
    await gate
    return 'stuck-done'
  })
  await flush()
  assert.equal(registry.get(stuck.id).status, 'running', '前置任务没进入 running')

  // 每次 start 都会淘汰一轮，三个短任务里最旧的两个会被删掉。
  const doneIds = []
  for (const name of ['quick-b', 'quick-c', 'quick-d']) {
    const job = registry.start(name, async () => name)
    doneIds.push(job.id)
    await flush()
  }

  assert.ok(registry.get(stuck.id), '正在运行的任务被淘汰了，前端会轮询到 null')
  assert.equal(registry.get(stuck.id).status, 'running', '正在运行的任务状态被改了')
  assert.equal(registry.get(doneIds[0]), null, `最旧的已结束任务没被淘汰：${doneIds[0]}`)
  assert.equal(registry.get(doneIds[1]), null, `第二旧的已结束任务没被淘汰：${doneIds[1]}`)
  assert.ok(registry.get(doneIds[2]), '最新的已结束任务被误删了')
  assert.equal(registry.list({ limit: 10 }).length, 2, `任务总数应回落到 max=2，实际 ${registry.list({ limit: 10 }).length}`)

  // 放行之后被卡住的任务能正常结束，且不会再触发淘汰以外的副作用。
  release()
  await flush()
  const finished = registry.get(stuck.id)
  assert.equal(finished.status, 'done', `放行后 status 应为 done，实际 ${finished.status}`)
  assert.equal(finished.result, 'stuck-done')
})

await test('queued 的任务不被淘汰（已排进微任务，还没轮到执行）', async () => {
  const registry = makeRegistry({ max: 1 })
  const first = registry.start('first', async () => 'a')
  // 不 await：first 仍是 queued。
  const second = registry.start('second', async () => 'b')
  assert.equal(registry.get(first.id).status, 'queued', '前置任务的 status 不是 queued')
  assert.ok(registry.get(second.id), '后提交的任务被淘汰了')

  await flush()
  // max=1，但两个都还没结束时谁都不该被删。
  assert.ok(registry.get(first.id), 'queued 的任务被淘汰了')
  assert.ok(registry.get(second.id), 'queued 的任务被淘汰了')
  // 都结束后再提交一个，才会开始清理。
  registry.start('third', async () => 'c')
  await flush()
  const rows = registry.list({ limit: 10 })
  assert.equal(rows.length, 1, `清理后应只剩 1 条，实际 ${rows.length}`)
  assert.equal(rows[0].name, 'third')
})

// ---------------------------------------------------------------------------
// 六、id 与未命中
// ---------------------------------------------------------------------------

await test('get 不存在的 id 返回 null，不抛错', () => {
  const registry = makeRegistry()
  assert.equal(registry.get('J99999'), null, `get 不存在的 id 应返回 null，实际 ${typeof registry.get('J99999')}`)
  assert.equal(registry.get(''), null, 'get 空串应返回 null')
  assert.equal(registry.get(undefined), null, 'get undefined 应返回 null')
})

await test('id 从 J00001 起递增且不重复，被淘汰的 id 不会被重用', async () => {
  const registry = makeRegistry({ max: 2 })
  const ids = []
  for (let i = 0; i < 5; i += 1) {
    ids.push(registry.start(`t-${i}`, async () => i).id)
    await flush()
  }
  assert.equal(ids[0], 'J00001', `首个 id 应为 J00001，实际 ${ids[0]}`)
  assert.deepEqual(ids, ['J00001', 'J00002', 'J00003', 'J00004', 'J00005'], `id 序列不对：${ids.join('、')}`)
  assert.equal(new Set(ids).size, ids.length, 'id 有重复')

  // 淘汰之后再分配，仍要接着往下排：重号会让前端拿旧 id 读到别的任务。
  const next = registry.start('t-next', async () => 'n').id
  assert.equal(next, 'J00006', `淘汰后新 id 应为 J00006，实际 ${next}`)
})

await test('runningCount 只数未结束的任务', async () => {
  const registry = makeRegistry()
  let release = null
  const gate = new Promise((resolve) => {
    release = resolve
  })
  assert.equal(registry.runningCount(), 0, '空表 runningCount 应为 0')

  registry.start('done-fast', async () => 'x')
  registry.start('stuck', async () => {
    await gate
    return 'y'
  })
  // 还没让出微任务：两个都是 queued，也算未结束。
  assert.equal(registry.runningCount(), 2, `提交后 runningCount 应为 2，实际 ${registry.runningCount()}`)

  await flush()
  assert.equal(registry.runningCount(), 1, `一个结束后 runningCount 应为 1，实际 ${registry.runningCount()}`)

  release()
  await flush()
  assert.equal(registry.runningCount(), 0, `全结束后 runningCount 应为 0，实际 ${registry.runningCount()}`)
})

// ---------------------------------------------------------------------------

const failed = results.filter(([status]) => status === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
