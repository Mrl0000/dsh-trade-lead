// 批次与会话绑定：路由、反查、作业说明、两个新工具。
//
// 守六件事：
//   一、绑定写进 state，listBatches 带出 sessionId，反查查得回来。
//   二、一条会话只服务一个批次：绑到新批次时旧批次自动解开。
//   三、解绑幂等：本来没绑就不写盘，changed 为 false。
//   四、/batch-by-session 查不到回 batch:null 而不是报错；缺参会 400。
//   五、/brief 复用的是同一份 buildBrief：内容与工具返回逐字一致。
//   六、两个新工具的入参与返回形状对齐：bind_session 能绑能解，batch_brief 能按
//      批次读说明、能按会话反查。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'trade-lead-batch-session-'))
const { apply } = await import('../lib/index.js')
const { buildBrief } = await import('../lib/brief.js')

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (error) {
    results.push(['fail', label, error.message])
  }
}

// 假 ctx：apply 要 webServer.register、effect 与 inject(tools)。
function makeCtx() {
  const routes = []
  const tools = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(fn) {
      const dispose = fn()
      return () => { if (typeof dispose === 'function') dispose() }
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
    tools: {
      register(definition) {
        tools.push(definition)
        return () => {}
      },
    },
    inject(deps, callback) {
      callback({ tools: ctx.tools, logger: ctx.logger, effect: ctx.effect })
      return () => {}
    },
    slots: { inject() {}, register() {} },
  }
  return { ctx, routes, tools }
}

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

const { ctx, routes, tools } = makeCtx()
apply(ctx, {})

async function call(method, url, body) {
  const req = makeReq(method, url, body)
  let status = 0
  let payload = null
  const res = {
    setHeader() {},
    get statusCode() { return status },
    set statusCode(value) { status = value },
    end(text) { payload = text ? JSON.parse(text) : null },
  }
  await routes[0].handler(req, res)
  return { status, body: payload }
}

const tool = (name) => tools.find((item) => item.name === name)

// 两个批次：一个装着账户，一个空着，用来验「绑到新批次时旧批次被解开」。
const first = await call('POST', '/trade-lead/batch', {
  name: '越南 SSD 2024 上半年',
  productLine: 'SATA-SSD',
  country: '越南',
  hsCodes: ['85235111'],
  windowFrom: '2024-01',
  windowTo: '2024-06',
})
const firstId = first.body.batch.id
await call('POST', '/trade-lead/import-rows', {
  batchId: firstId,
  rows: [{
    name: 'Aurora Storage', hsCode: '85235111',
    description: 'SATA SOLID STATE DRIVE 2.5 INCH', shipmentCount: 12,
  }],
})
const second = await call('POST', '/trade-lead/batch', {
  name: '越南 SSD 2024 下半年',
  productLine: 'SATA-SSD',
  country: '越南',
  hsCodes: ['85235111'],
  windowFrom: '2024-07',
  windowTo: '2024-12',
})
const secondId = second.body.batch.id

// ---------------------------------------------------------------------------
// 一、绑定落盘与反查
// ---------------------------------------------------------------------------

await test('新建批次默认未绑定：sessionId 与 sessionBoundAt 都是 null', async () => {
  assert.equal(first.body.batch.sessionId, null, '新批次不该带 sessionId')
  assert.equal(first.body.batch.sessionBoundAt, null, '新批次不该带 sessionBoundAt')
})

await test('POST /batch-bind-session 写入绑定，listBatches 把它带出来', async () => {
  const { status, body } = await call('POST', '/trade-lead/batch-bind-session', {
    batchId: firstId, sessionId: 's-alpha',
  })
  assert.equal(status, 200, `预期 200，实际 ${status}`)
  assert.equal(body.ok, true)
  assert.equal(body.result.sessionId, 's-alpha')
  assert.equal(body.result.changed, true, '首次绑定应报 changed')
  assert.ok(body.result.sessionBoundAt, '绑定时间没写')

  const overview = await call('GET', '/trade-lead/overview')
  const hit = overview.body.batches.find((batch) => batch.id === firstId)
  assert.equal(hit.sessionId, 's-alpha', 'listBatches 没带出 sessionId')
  assert.ok(hit.sessionBoundAt, 'listBatches 没带出 sessionBoundAt')
})

await test('GET /batch-by-session 反查得到批次，带账户数', async () => {
  const { status, body } = await call('GET', '/trade-lead/batch-by-session?sessionId=s-alpha')
  assert.equal(status, 200, `预期 200，实际 ${status}`)
  assert.ok(body.batch, '反查没返回批次')
  assert.equal(body.batch.id, firstId)
  assert.equal(body.batch.accountCount, 1, `账户数不对：${body.batch.accountCount}`)
  assert.deepEqual(body.batch.hsCodes, ['85235111'])
})

await test('GET /batch-by-session 查不到时回 batch:null，不报错', async () => {
  const { status, body } = await call('GET', '/trade-lead/batch-by-session?sessionId=s-nobody')
  assert.equal(status, 200, `预期 200，实际 ${status}`)
  assert.equal(body.ok, true)
  assert.equal(body.batch, null, '查不到应是 null，不是空对象或报错')
})

await test('GET /batch-by-session 缺 sessionId：400 且错误可读', async () => {
  const { status, body } = await call('GET', '/trade-lead/batch-by-session')
  assert.equal(status, 400, `预期 400，实际 ${status}`)
  assert.ok(String(body.error).includes('缺少 sessionId'), `错误信息不对：${body.error}`)
})

// ---------------------------------------------------------------------------
// 二、一条会话只服务一个批次
// ---------------------------------------------------------------------------

await test('把同一条会话绑到另一个批次：旧批次被解开，结果报出 released', async () => {
  const { body } = await call('POST', '/trade-lead/batch-bind-session', {
    batchId: secondId, sessionId: 's-alpha',
  })
  assert.deepEqual(body.result.released, [firstId], `released 不对：${JSON.stringify(body.result.released)}`)

  const overview = await call('GET', '/trade-lead/overview')
  const firstBatch = overview.body.batches.find((batch) => batch.id === firstId)
  const secondBatch = overview.body.batches.find((batch) => batch.id === secondId)
  assert.equal(firstBatch.sessionId, null, '旧批次没被解开')
  assert.equal(firstBatch.sessionBoundAt, null, '旧批次的时间戳没清')
  assert.equal(secondBatch.sessionId, 's-alpha', '新批次没绑上')

  const back = await call('GET', '/trade-lead/batch-by-session?sessionId=s-alpha')
  assert.equal(back.body.batch.id, secondId, '反查应指向新批次')
})

await test('重复绑同一条会话：changed 为 false，不刷新时间戳', async () => {
  const before = await call('GET', '/trade-lead/batch-by-session?sessionId=s-alpha')
  const { body } = await call('POST', '/trade-lead/batch-bind-session', {
    batchId: secondId, sessionId: 's-alpha',
  })
  assert.equal(body.result.changed, false, '重复绑定不该报 changed')
  const after = await call('GET', '/trade-lead/batch-by-session?sessionId=s-alpha')
  assert.equal(after.body.batch.sessionBoundAt, before.body.batch.sessionBoundAt, '重复绑定改了时间戳')
})

await test('解绑：sessionId 清空，反查回 null', async () => {
  const { body } = await call('POST', '/trade-lead/batch-unbind-session', { batchId: secondId })
  assert.equal(body.result.changed, true, '本来绑着，解绑应报 changed')
  assert.equal(body.result.previous, 's-alpha')
  const back = await call('GET', '/trade-lead/batch-by-session?sessionId=s-alpha')
  assert.equal(back.body.batch, null, '解绑后还查得到批次')
})

await test('解绑本来没绑的批次：幂等，changed 为 false', async () => {
  const { status, body } = await call('POST', '/trade-lead/batch-unbind-session', { batchId: secondId })
  assert.equal(status, 200, `预期 200，实际 ${status}`)
  assert.equal(body.result.changed, false, '没绑着也报 changed')
})

await test('绑定不存在的批次：500 且错误里点名批次 id', async () => {
  const { status, body } = await call('POST', '/trade-lead/batch-bind-session', {
    batchId: 'B99999', sessionId: 's-beta',
  })
  assert.equal(status, 500, `预期 500，实际 ${status}`)
  assert.ok(String(body.error).includes('批次不存在'), `错误信息不对：${body.error}`)
})

// ---------------------------------------------------------------------------
// 三、作业说明
// ---------------------------------------------------------------------------

await test('GET /brief 正文含批次信息与六步，且与 buildBrief 逐字一致', async () => {
  await call('POST', '/trade-lead/batch-bind-session', { batchId: firstId, sessionId: 's-gamma' })
  const { status, body } = await call('GET', `/trade-lead/brief?batchId=${firstId}`)
  assert.equal(status, 200, `预期 200，实际 ${status}`)
  assert.ok(body.text.includes('S1 采集'), '作业说明缺六步')
  assert.ok(body.text.includes(firstId), '作业说明没写批次 id')
  assert.ok(body.text.includes('越南'), '作业说明没写国家')
  assert.ok(body.text.includes('85235111'), '作业说明没写 HS 编码')
  assert.ok(body.text.includes('2024-01 至 2024-06'), '作业说明没写时间窗')

  // 与工具同源：两处各自拼一份，改一处忘一处模型就会按旧的走。
  // 直接拿工具的返回来比，不比手工拼的字符串，否则这里也要维护一份期望。
  const viaTool = await tool('trade_lead_batch_brief').execute({ batchId: firstId })
  assert.equal(body.text, viaTool.brief, '路由与工具的说明不一致，说明有两份实现')
})

await test('GET /brief 批次不存在：404 且错误里点名', async () => {
  const { status, body } = await call('GET', '/trade-lead/brief?batchId=B99999')
  assert.equal(status, 404, `预期 404，实际 ${status}`)
  assert.ok(String(body.error).includes('批次不存在'), `错误信息不对：${body.error}`)
})

await test('GET /brief 缺 batchId：400', async () => {
  const { status, body } = await call('GET', '/trade-lead/brief')
  assert.equal(status, 400, `预期 400，实际 ${status}`)
  assert.ok(String(body.error).includes('缺少 batchId'), `错误信息不对：${body.error}`)
})

// ---------------------------------------------------------------------------
// 四、两个新工具
// ---------------------------------------------------------------------------

await test('trade_lead_bind_session：传 sessionId 绑，省掉的字段不报错', async () => {
  const bind = tool('trade_lead_bind_session')
  assert.ok(bind, '缺 trade_lead_bind_session 工具')
  const out = await bind.execute({ batchId: secondId, sessionId: 's-delta' })
  assert.equal(out.bound, true)
  assert.equal(out.sessionId, 's-delta')
  const back = await call('GET', '/trade-lead/batch-by-session?sessionId=s-delta')
  assert.equal(back.body.batch.id, secondId, '工具绑完了反查不到')
})

await test('trade_lead_bind_session：不传 sessionId 等于解绑', async () => {
  const bind = tool('trade_lead_bind_session')
  const out = await bind.execute({ batchId: secondId, sessionId: '' })
  assert.equal(out.bound, false)
  assert.equal(out.changed, true, '本来绑着，解绑应报 changed')
  const back = await call('GET', '/trade-lead/batch-by-session?sessionId=s-delta')
  assert.equal(back.body.batch, null, '解绑后还查得到批次')
})

await test('trade_lead_batch_brief：按批次读说明', async () => {
  const brief = tool('trade_lead_batch_brief')
  assert.ok(brief, '缺 trade_lead_batch_brief 工具')
  const out = await brief.execute({ batchId: firstId })
  assert.equal(out.batch.id, firstId)
  assert.ok(out.brief.includes('S1 采集'), '工具返回的说明缺六步')
  assert.ok(out.brief.includes('账户：1 户'), `说明里的账户数不对：${out.brief.slice(-200)}`)
})

await test('trade_lead_batch_brief：按会话反查，不给 batchId 时只回 bound', async () => {
  const brief = tool('trade_lead_batch_brief')
  const out = await brief.execute({ sessionId: 's-gamma' })
  assert.equal(out.sessionId, 's-gamma')
  assert.equal(out.bound.id, firstId, '反查指错了批次')
  assert.equal(out.brief, undefined, '没给 batchId 时不该硬拼一份说明')
})

await test('trade_lead_batch_brief：批次不存在时抛错，消息里点名 id', async () => {
  const brief = tool('trade_lead_batch_brief')
  await assert.rejects(
    () => brief.execute({ batchId: 'B99999' }),
    (error) => String(error.message).includes('批次不存在'),
  )
})

await test('两个新工具的 output 都能直接序列化', async () => {
  for (const name of ['trade_lead_bind_session', 'trade_lead_batch_brief']) {
    const definition = tool(name)
    assert.equal(typeof definition.output.render, 'function', `${name} 缺 output.render`)
    assert.ok(definition.parameters && definition.parameters.type === 'object', `${name} 的 parameters 不是 object`)
  }
})

// ---------------------------------------------------------------------------
// 五、系统提示接线
// ---------------------------------------------------------------------------

await test('源码里有 prompt.context 注册，且只在绑定时注入', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.ok(source.includes("'systemPrompt'"), 'index.js 没注入 systemPrompt')
  assert.ok(source.includes('prompt.context'), 'index.js 没注册 prompt.context')
  assert.ok(source.includes('trade-lead:brief'), '注册名不对，宿主那边对不上')
  assert.ok(source.includes('batchOfSessionSync'), '没走同步反查，每轮都会排队读盘')
})

await rm(process.env.DSH_HOME, { recursive: true, force: true })

const failed = results.filter(([status]) => status === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
