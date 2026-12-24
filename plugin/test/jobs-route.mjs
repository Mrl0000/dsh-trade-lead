// 后台任务路由测试：POST /jobs 立刻返回任务 id，GET /jobs?id= 轮询拿结果。
//
// 守四件事：
//   一、空表与列表：没有任务时 jobs 是空数组、running 为 0。
//   二、参数校验：不存在的 endpoint 与空 endpoint 都回 400，空值写成可读的话。
//   三、异步启动：POST /jobs 返回时任务状态必须是 queued，说明请求里没同步跑完。
//   四、声明对齐：operations.js 里 async:true 的 endpoint 与 Host 的执行体一一对应。
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'trade-lead-jobs-route-'))
const { apply } = await import('../lib/index.js')
const { buildOperations } = await import('../lib/operations.js')

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (error) {
    results.push(['fail', label, error.message])
  }
}

// 假 ctx：apply 只依赖 webServer.register 与 effect，其余给空实现。
function makeCtx() {
  const routes = []
  const effects = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(fn, label) {
      effects.push(label)
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    get() {
      return undefined
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    inject(deps, callback) {
      // 依赖已就绪，立即回调；这里只关心路由，工具注册可以照常跑。
      callback({ tools: { register: () => () => {} }, logger: ctx.logger, effect: ctx.effect })
      return () => {}
    },
    slots: { inject() {}, register() {} },
  }
  return { ctx, routes, effects }
}

// handler 里 readBody 用 for await 读请求体，所以 req 要异步可迭代。
function makeReq(method, url, body) {
  const text = body === undefined ? '' : JSON.stringify(body)
  const chunks = text ? [Buffer.from(text, 'utf8')] : []
  return {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

const { ctx, routes } = makeCtx()
apply(ctx, {})

// json() 只做赋值 statusCode、setHeader、end，桩实现这三个就够。
async function call(method, url, body) {
  const route = routes[0]
  const req = makeReq(method, url, body)
  let status = 0
  let payload = null
  const res = {
    setHeader() {},
    get statusCode() {
      return status
    },
    set statusCode(value) {
      status = value
    },
    end(text) {
      payload = text ? JSON.parse(text) : null
    },
  }
  await route.handler(req, res)
  return { status, body: payload }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 轮询到指定状态，最多等 3 秒。超时返回最后一次读到的快照，由调用方断言失败。
async function waitJob(id, status, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  for (;;) {
    const response = await call('GET', `/trade-lead/jobs?id=${id}`)
    last = response.body?.job || null
    if (last && last.status === status) return last
    if (Date.now() > deadline) return last
    await sleep(20)
  }
}

// ---------------------------------------------------------------------------
// 一、空表
// ---------------------------------------------------------------------------

await test('GET /jobs 空表：200，jobs 为空数组，running 为 0', async () => {
  const { status, body } = await call('GET', '/trade-lead/jobs')
  assert.equal(status, 200, `预期 200，实际 ${status}`)
  assert.equal(body.ok, true, `预期 ok 为 true，实际 ${JSON.stringify(body.ok)}`)
  assert.ok(Array.isArray(body.jobs), `预期 jobs 是数组，实际 ${typeof body.jobs}`)
  assert.equal(body.jobs.length, 0, `预期任务表为空，实际 ${body.jobs.length} 条`)
  assert.equal(body.running, 0, `预期 running 为 0，实际 ${body.running}`)
})

// ---------------------------------------------------------------------------
// 二、参数校验
// ---------------------------------------------------------------------------

await test('POST /jobs 传不存在的 endpoint：400，错误信息含「不支持后台执行」', async () => {
  const { status, body } = await call('POST', '/trade-lead/jobs', { endpoint: '/nope' })
  assert.equal(status, 400, `预期 400，实际 ${status}`)
  assert.equal(body.ok, false, `预期 ok 为 false，实际 ${JSON.stringify(body.ok)}`)
  assert.ok(
    typeof body.error === 'string' && body.error.includes('不支持后台执行'),
    `预期错误信息含「不支持后台执行」，实际 ${JSON.stringify(body.error)}`,
  )
})

await test('POST /jobs 缺 endpoint：400，错误信息不含 undefined', async () => {
  const { status, body } = await call('POST', '/trade-lead/jobs', {})
  assert.equal(status, 400, `预期 400，实际 ${status}`)
  assert.equal(body.ok, false, `预期 ok 为 false，实际 ${JSON.stringify(body.ok)}`)
  assert.ok(
    !String(body.error).includes('undefined'),
    `空 endpoint 不该渲染成 undefined，实际 ${JSON.stringify(body.error)}`,
  )
  assert.ok(
    String(body.error).includes('空'),
    `空 endpoint 应写成可读的话，实际 ${JSON.stringify(body.error)}`,
  )
})

// ---------------------------------------------------------------------------
// 三、异步启动与轮询
// ---------------------------------------------------------------------------

const scoreTitle = buildOperations({}).operations.find((operation) => operation.endpoint === '/score').title
let startedId = ''

await test(`POST /jobs 启动 /score：200，立刻返回 queued 的任务（name 为「${scoreTitle}」）`, async () => {
  const { status, body } = await call('POST', '/trade-lead/jobs', { endpoint: '/score', body: {} })
  assert.equal(status, 200, `预期 200，实际 ${status}`)
  assert.equal(body.ok, true, `预期 ok 为 true，实际 ${JSON.stringify(body.ok)}`)
  assert.ok(body.job && typeof body.job === 'object', `预期返回 job 对象，实际 ${typeof body.job}`)
  assert.equal(
    body.job.status,
    'queued',
    `提交后应立刻返回 queued（说明没在请求里同步跑完），实际 ${body.job.status}`,
  )
  assert.match(body.job.id, /^J\d{5}$/, `任务 id 应形如 J00001，实际 ${body.job.id}`)
  assert.equal(body.job.name, scoreTitle, `任务名应为操作 title「${scoreTitle}」，实际 ${body.job.name}`)
  startedId = body.job.id
})

await test('轮询 GET /jobs?id= 拿到 done，result 含 summary，progress.endpoint 为 /score', async () => {
  assert.ok(startedId, '前置用例没拿到任务 id')
  const job = await waitJob(startedId, 'done')
  assert.ok(job, `按 id 查不到任务 ${startedId}`)
  assert.equal(job.status, 'done', `预期 status 为 done，实际 ${job.status}（error：${JSON.stringify(job.error)}）`)
  assert.ok(job.result && typeof job.result === 'object', `预期 result 是对象，实际 ${JSON.stringify(job.result)}`)
  assert.ok('summary' in job.result, `预期 result 含 summary，实际键 ${Object.keys(job.result).join('、')}`)
  assert.equal(job.progress?.endpoint, '/score', `预期 progress.endpoint 为 /score，实际 ${JSON.stringify(job.progress)}`)
  assert.equal(typeof job.durationMs, 'number', `预期 durationMs 是数字，实际 ${typeof job.durationMs}`)
})

await test('GET /jobs?id=J99999：404，错误信息含「任务不存在」', async () => {
  const { status, body } = await call('GET', '/trade-lead/jobs?id=J99999')
  assert.equal(status, 404, `预期 404，实际 ${status}`)
  assert.equal(body.ok, false, `预期 ok 为 false，实际 ${JSON.stringify(body.ok)}`)
  assert.ok(
    String(body.error).includes('任务不存在'),
    `预期错误信息含「任务不存在」，实际 ${JSON.stringify(body.error)}`,
  )
})

await test('GET /jobs 列表含刚跑完的任务，running 回到 0', async () => {
  const { status, body } = await call('GET', '/trade-lead/jobs')
  assert.equal(status, 200, `预期 200，实际 ${status}`)
  assert.ok(Array.isArray(body.jobs) && body.jobs.length > 0, `预期列表非空，实际 ${body.jobs?.length} 条`)
  assert.ok(
    body.jobs.some((job) => job.id === startedId),
    `列表里找不到刚提交的任务 ${startedId}，实际 ${body.jobs.map((job) => job.id).join('、')}`,
  )
  assert.equal(body.running, 0, `任务已结束，running 应为 0，实际 ${body.running}`)
})

// ---------------------------------------------------------------------------
// 五、同步路由与后台执行体共用一份实现
// ---------------------------------------------------------------------------

await test('POST /production 缺 accountId：仍回 400 与「缺少 accountId」（抽出执行体后行为不变）', async () => {
  const { status, body } = await call('POST', '/trade-lead/production', {})
  assert.equal(status, 400, `预期 400，实际 ${status}`)
  assert.equal(body.ok, false, `预期 ok 为 false，实际 ${JSON.stringify(body.ok)}`)
  assert.ok(
    String(body.error).includes('缺少 accountId'),
    `预期错误信息含「缺少 accountId」，实际 ${JSON.stringify(body.error)}`,
  )
})

// ---------------------------------------------------------------------------
// 六、声明与实现对齐（读源码，不靠运行）
// ---------------------------------------------------------------------------

await test('heavyRunners 的键与 operations.js 里 async:true 的 endpoint 完全一致', async () => {
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  const marker = 'heavyRunners = {'
  const start = source.indexOf(marker)
  assert.ok(start >= 0, `index.js 里找不到 ${marker}`)

  // 从 heavyRunners 的 { 起按花括号配平切出整段：执行体里嵌了对象与方法体，
  // 只按缩进找结尾会把后面的路由一起算进来。
  let depth = 0
  let end = -1
  for (let index = start + marker.length - 1; index < source.length; index += 1) {
    const char = source[index]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        end = index
        break
      }
    }
  }
  assert.ok(end > start, 'heavyRunners 的对象字面量没有闭合')

  const block = source.slice(start, end + 1)
  const keys = new Set([...block.matchAll(/'(\/[^']*)':/g)].map((match) => match[1]))
  const declared = new Set(
    buildOperations({}).operations
      .filter((operation) => operation.async === true)
      .map((operation) => operation.endpoint),
  )

  assert.deepEqual(
    [...keys].sort(),
    [...declared].sort(),
    `heavyRunners 的键与 async 声明不一致：执行体 [${[...keys].join('、')}]，声明 [${[...declared].join('、')}]`,
  )
})

await test('源码里有 /active-product-line 路由与 saveActiveProductLine 落盘回调', async () => {
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.ok(source.includes("'/active-product-line'"), 'index.js 里找不到 /active-product-line 路由')
  assert.ok(source.includes('saveActiveProductLine'), 'index.js 里找不到 saveActiveProductLine 落盘回调')

  const routeStart = source.indexOf("'/active-product-line'")
  const routeBlock = source.slice(routeStart - 40, routeStart + 260)
  assert.ok(
    routeBlock.includes('service.setActiveProductLine'),
    `该路由没调用 service.setActiveProductLine，实际片段：${routeBlock.replace(/\s+/g, ' ')}`,
  )
})

// ---------------------------------------------------------------------------

await rm(process.env.DSH_HOME, { recursive: true, force: true })

const failed = results.filter(([status]) => status === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
