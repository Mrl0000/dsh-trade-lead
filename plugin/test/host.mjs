// Host 插件加载测试：用假的 ctx 调用 apply，验证路由与工具都注册上了。
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'trade-lead-host-'))
const { apply, inject, name } = await import('../lib/index.js')

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (error) {
    results.push(['fail', label, error.message])
  }
}

function makeCtx() {
  const routes = []
  const tools = []
  const effects = []
  const scopedCallbacks = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    effect(fn, label) {
      effects.push(label)
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    get(service) {
      if (service === 'connection') return undefined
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
      scopedCallbacks.push({ deps, callback })
      // 模拟依赖已就绪，立即执行
      callback({ tools: ctx.tools, logger: ctx.logger, effect: ctx.effect })
      return () => {}
    },
    slots: { inject() {}, register() {} },
  }
  return { ctx, routes, tools, effects }
}

const { ctx, routes, tools } = makeCtx()
apply(ctx, {})

await test('插件声明了 webServer 依赖', () => {
  assert.deepEqual(inject, ['webServer'])
  assert.equal(name, 'dsh-trade-lead')
})

await test('注册了 /trade-lead 前缀路由，且交由宿主做来源校验', () => {
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, '/trade-lead')
  assert.equal(typeof routes[0].handler, 'function')
  // 来源校验收在路由声明上，由宿主 webServer 在进 handler 之前拦。
  // 插件自己查 connection.requestRejection 那套在 0.4.0 已失效（该 API 被移除），
  // 所以这里锁住 auth 声明：它掉了就等于整条路由没有来源校验。
  assert.equal(routes[0].auth, 'required', 'auth 声明丢了，来源校验就整段失效')
})

await test('操作台三条归档路由仍在 /trade-lead 下注册', async () => {
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  for (const path of ['/operations', '/batch-archive', '/batch-unarchive']) {
    assert.ok(source.includes(`'${path}'`), `index.js 里找不到路由 ${path}`)
  }
})

await test('/dev-status 是独立 POST 路由，不混进 /stage', async () => {
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  assert.ok(source.includes("path === '/dev-status'"), 'index.js 里找不到 /dev-status 分支')
  assert.ok(
    source.includes('service.setDevStatus('),
    '/dev-status 没调用 service.setDevStatus，开发状态不会落盘',
  )
  // 阶段机与开发状态混用一条路由会让两套语义互相污染：检查 /stage 分支没被改动
  const stageAt = source.indexOf("path === '/stage'")
  const statusAt = source.indexOf("path === '/dev-status'")
  assert.ok(stageAt > 0 && statusAt > 0 && stageAt !== statusAt, '/stage 与 /dev-status 指向同一分支')
})

await test('画像版本四条路由都在，且都走 service 而不是直写 state', async () => {
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  const routes = [
    ['/profile-versions', 'service.listProfileVersions'],
    ['/profile-version-publish', 'service.publishProfileVersion'],
    ['/profile-version-retire', 'service.retireProfileVersion'],
    ['/profile-version-rollback', 'service.rollbackProfileVersion'],
  ]
  for (const [path, call] of routes) {
    assert.ok(source.includes(`'${path}'`), `index.js 里找不到路由 ${path}`)
    assert.ok(source.includes(call), `${path} 没调用 ${call}`)
  }
  // 保存评分卡在 M2 之后只写草稿，不再直接落配置：路由不能接 configEditor 那条老回调
  assert.ok(source.includes('service.saveScorecard('), '/scorecard-save 未接到 saveScorecard')
})

await test('词典写回配置：只写本线追加的软件载体词，不复制全局表', async () => {
  const source = await readFile(new URL('../lib/index.js', import.meta.url), 'utf8')
  // 词典在 productLines[line] 顶层，与 scorecard 不同层，写回要点名各键
  for (const key of ['categoryWords', 'codeWhitelist', 'descriptionExcludeWords', 'peerWords', 'nonBusinessWords']) {
    assert.ok(source.includes(key), `index.js 的词典写回缺 ${key}`)
  }
  // softwareWords 读取时是「全局 + 本线」的合并结果，整份写回本线会把全局词复制一份，
  // 之后改全局表对这条线不再生效
  assert.ok(
    source.includes('lineDictionaryPatch'),
    '缺 lineDictionaryPatch，词表整份回写会把全局词复制进线级配置',
  )
})

await test('评分卡工具的 patch 支持词典，与权重同一条链路', () => {
  const tool = tools.find((t) => t.name === 'trade_lead_tune_scorecard')
  assert.ok(tool.parameters.properties.dictionaries, '参数缺 dictionaries')
  const desc = tool.parameters.properties.dictionaries.description
  for (const key of ['categoryWords', 'codeWhitelist', 'softwareWords', 'peerWords', 'nonBusinessWords']) {
    assert.ok(desc.includes(key), `参数说明没提到 ${key}`)
  }
  // 空词表会关掉 G2/G3，工具说明里必须写明，否则 Agent 会以为「清空就是不要这个门槛」
  assert.ok(desc.includes('cannot be emptied'), '参数说明没写清空词表的后果')
})

await test('评分卡工具的动作覆盖草稿、发布、退休、回滚、列表', () => {
  const tool = tools.find((t) => t.name === 'trade_lead_tune_scorecard')
  assert.ok(tool, '缺 trade_lead_tune_scorecard')
  const actions = tool.parameters.properties.action.enum
  for (const action of ['draft', 'preview', 'save', 'publish', 'retire', 'rollback', 'list']) {
    assert.ok(actions.includes(action), `action 缺少 ${action}`)
  }
  // versionId 是发布/退休/回滚的唯一标识，缺它这几个动作都点不动
  assert.ok(tool.parameters.properties.versionId, '参数缺 versionId')
})

await test('注册了 30 个 Agent 工具', () => {
  const names = tools.map((t) => t.name)
  assert.deepEqual(names, [
    'trade_lead_create_batch',
    'trade_lead_bind_session',
    'trade_lead_batch_brief',
    'trade_lead_import_rows',
    'trade_lead_import_file',
    'trade_lead_score',
    'trade_lead_clean',
    'trade_lead_product_lines',
    'trade_lead_create_crawl_plan',
    'trade_lead_record_probe',
    'trade_lead_record_crawl_page',
    'trade_lead_rulebook',
    'trade_lead_crawl_status',
    'trade_lead_tune_scorecard',
    'trade_lead_advance_stage',
    'trade_lead_set_dev_status',
    'trade_lead_upsert_contact',
    'trade_lead_contact_quality',
    'trade_lead_contact_channels',
    'trade_lead_verify_email',
    'trade_lead_dashboard',
    'trade_lead_account_detail',
    'trade_lead_research_domain',
    'trade_lead_verify_account_emails',
    'trade_lead_harvest_qhs',
    'trade_lead_harvest_site',
    'trade_lead_verify_production',
    'trade_lead_repair_contact_summary',
    'trade_lead_write_profile_brief',
    'trade_lead_domain_review',
  ])
})

await test('每个工具都有 schema、output.render、execute', () => {
  const ALLOWED_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string', `${tool.name} 缺 description`)
    assert.equal(tool.parameters.type, 'object', `${tool.name} parameters 不是 object`)
    assert.equal(typeof tool.execute, 'function', `${tool.name} 缺 execute`)
    assert.equal(typeof tool.output.render, 'function', `${tool.name} 缺 output.render`)
    // output.schema 必须是真实 JSON Schema：空对象或带合法 type；
    // `{ type: 'json' }` 会被注册表的 assertSupportedJsonSchema 拒绝
    const schema = tool.output.schema
    assert.equal(typeof schema, 'object', `${tool.name} output.schema 不是对象`)
    if (schema.type !== undefined) {
      assert.ok(
        ALLOWED_TYPES.has(schema.type),
        `${tool.name} output.schema.type 非法：${schema.type}`,
      )
    }
  }
})

await test('工具参数 schema 里的 type 都是合法 JSON Schema 类型', () => {
  const ALLOWED_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
  const walk = (node, path) => {
    if (!node || typeof node !== 'object') return
    if (node.type !== undefined) assert.ok(ALLOWED_TYPES.has(node.type), `${path}.type 非法：${node.type}`)
    for (const [key, value] of Object.entries(node.properties || {})) walk(value, `${path}.${key}`)
    if (node.items) walk(node.items, `${path}[]`)
  }
  for (const tool of tools) walk(tool.parameters, tool.name)
})

await test('工具描述不含占位符残留', () => {
  for (const tool of tools) {
    assert.ok(!tool.description.includes('TODO'), `${tool.name} 描述有 TODO`)
    assert.ok(tool.description.length > 40, `${tool.name} 描述太短`)
  }
})

// 32 号文 C 组：环球搜工具不只做联系人，还顺带补账户官网。
await test('C1-C3 环球搜工具描述写明写 website，参数不变', () => {
  const tool = tools.find((t) => t.name === 'trade_lead_harvest_qhs')
  assert.ok(tool, '缺环球搜工具')
  // C1：出现 website，且说清「不覆盖已有值」
  assert.ok(tool.description.includes('website'), '描述里没提 website')
  assert.ok(tool.description.includes('never overwrites'), '描述里没说不覆盖已有值')
  assert.ok(tool.description.includes('not as domain'), '描述里没说写的是 website 不是 domain')
  // C2：不能再让人以为它只做联系人
  assert.ok(tool.description.includes('company profile'), '描述里没提它同时读公司画像')
  // C3：参数五项不变，前两项必填
  assert.deepEqual(Object.keys(tool.parameters.properties).sort(),
    ['accountId', 'country', 'dryRun', 'onlyPool', 'token'], '参数集合不该变')
  assert.deepEqual(tool.parameters.required, ['accountId', 'token'], '必填项不该变')
})

// 真跑一条：建批次 → 导入 → 打分 → 看板
await test('工具端到端：批次→导入→打分→看板', async () => {
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  const batch = await byName.trade_lead_create_batch.execute({
    name: '测试批', productLine: 'SATA-SSD', country: '马来西亚', hsCodes: ['85235111'],
  }, {})
  assert.ok(batch.id)

  const report = await byName.trade_lead_import_rows.execute({
    batchId: batch.id,
    rows: [
      { name: 'Acme Storage', domain: 'acme.com', hsCode: '85235111', description: 'SATA SSD', shipmentCount: 5 },
      { name: 'Beta Tech', domain: 'beta.com', hsCode: '84717090', description: 'SSD UNIT', shipmentCount: 9 },
    ],
  }, {})
  assert.equal(report.created, 2)

  const summary = await byName.trade_lead_score.execute({ batchId: batch.id }, {})
  assert.equal(summary.scored, 2)

  const board = await byName.trade_lead_dashboard.execute({ batchId: batch.id }, {})
  assert.equal(board.dashboard.total, 2)
  assert.ok(board.kpi)

  // 默认配置里 SATA-SSD 白名单已填（含 85235111 与 84717090），两家都应被打分
  assert.equal(summary.scored, 2)
  assert.equal(summary.A + summary.B + summary.C, 2)
  // 这两家未确认生产属性（G7 待核），所以不可能是 A 池
  assert.equal(summary.A, 0, 'G7 未核的账户不应进 A 池')
})

await test('工具端到端：表格文件导入走同一套落盘与去重', async () => {
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  const batch = await byName.trade_lead_create_batch.execute({
    name: '表格导入批', productLine: 'SATA-SSD', country: '马来西亚', hsCodes: ['85235111'],
  }, {})

  const csv = '采购商名称,国家,网址,交易次数\n'
    + 'Acme Storage,马来西亚,https://acme.com,5\n'
    + 'Gamma SSD Sdn Bhd,马来西亚,https://gamma.my,2\n'
  const result = await byName.trade_lead_import_file.execute({
    batchId: batch.id,
    filename: 'buyers.csv',
    contentBase64: Buffer.from(csv, 'utf8').toString('base64'),
  }, {})

  assert.equal(result.file.format, 'csv')
  assert.equal(result.file.name, 'buyers.csv')
  assert.equal(result.rowsReady, 2)
  assert.equal(result.report.created, 2)
  assert.equal(result.mapping.name, '采购商名称')

  // 同一份表格再导一次：每一行的指纹都已在库里，整行跳过，不新建也不累加
  const again = await byName.trade_lead_import_file.execute({
    batchId: batch.id,
    filename: 'buyers.csv',
    contentBase64: Buffer.from(csv, 'utf8').toString('base64'),
  }, {})
  assert.equal(again.report.created, 0)
  assert.equal(again.report.merged, 0)
  assert.equal(again.report.duplicate, 2)

  const board = await byName.trade_lead_dashboard.execute({ batchId: batch.id }, {})
  assert.equal(board.dashboard.total, 2)
})

await test('表格导入参数不全时回 400，不是崩', async () => {
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  const batch = await byName.trade_lead_create_batch.execute({
    name: '缺参批', productLine: 'SATA-SSD', country: '马来西亚', hsCodes: ['85235111'],
  }, {})
  let caught = null
  try {
    await byName.trade_lead_import_file.execute({
      batchId: batch.id, filename: 'buyers.csv', contentBase64: '',
    }, {})
  } catch (error) {
    caught = error
  }
  assert.ok(caught, '缺文件内容时应抛错')
  assert.equal(caught.status, 400, `预期 400，实际 ${caught.status}`)
  assert.ok(String(caught.message).includes('文件内容'), `预期信息含「文件内容」，实际「${caught.message}」`)
})

await test('工具端到端：批量改开发状态，整批失败时不半改', async () => {
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]))
  const batch = await byName.trade_lead_create_batch.execute({
    name: '开发状态批', productLine: 'SATA-SSD', country: '马来西亚', hsCodes: ['85235111'],
  }, {})
  const report = await byName.trade_lead_import_rows.execute({
    batchId: batch.id,
    rows: [
      { name: 'Delta Storage', domain: 'delta-dev.com', hsCode: '85235111' },
      { name: 'Epsilon Tech', domain: 'epsilon-dev.com', hsCode: '85235111' },
    ],
  }, {})
  assert.equal(report.created, 2)
  const ids = report.accounts.map((a) => a.id)
  assert.equal(ids.length, 2)

  // 两家一起改
  const changed = await byName.trade_lead_set_dev_status.execute({
    accountIds: ids, status: 'working',
  }, {})
  assert.equal(changed.changed.length, 2, '两家都应被改')

  // 一个不存在的 id 让整批回滚
  let caught = null
  try {
    await byName.trade_lead_set_dev_status.execute({
      accountIds: [ids[0], 'A99999'], status: 'replied',
    }, {})
  } catch (error) {
    caught = error
  }
  assert.ok(caught, '含未知 id 时应抛错')
  assert.equal(caught.status, 400, `预期 400，实际 ${caught.status}`)

  const board = await byName.trade_lead_dashboard.execute({ batchId: batch.id }, {})
  const statuses = board.dashboard.rows.map((row) => row.devStatus)
  assert.deepEqual(statuses.sort(), ['working', 'working'], '整批失败时不该半改')

  // 非法状态值直接拒
  await assert.rejects(
    () => byName.trade_lead_set_dev_status.execute({ accountIds: ids, status: 'won' }, {}),
    /未知开发状态/,
  )
})

await rm(process.env.DSH_HOME, { recursive: true, force: true })

const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
