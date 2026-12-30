// 操作台契约测试：清单、下拉选项、路由实现、归档语义。
//
// 目的：声明与实现漂移时报错。守四件事：
//   一、清单自洽：operations.js 声明的东西形状合法。
//   二、下拉选项：静态枚举不能空，数据驱动的要随数据变化。
//   三、声明与实现一致：每个 endpoint 在 index.js 有分支，每个字段键在实现里真的被读。
//   四、归档语义：只打时间戳，不动账户与统计，重复归档/恢复幂等。
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'
import { buildOperations } from '../lib/operations.js'

// DSH_HOME 在 service 构造之前定好。Store 是懒加载，但别赌默认值。
const baseHome = await mkdtemp(join(tmpdir(), 'trade-lead-ops-'))
process.env.DSH_HOME = baseHome

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (error) {
    results.push(['fail', label, error.message])
  }
}

// 每个用例单独一个状态目录，互不影响。
let caseSeq = 0
function makeService() {
  caseSeq += 1
  const dir = join(baseHome, `case-${caseSeq}`)
  const service = new TradeLeadService(resolveConfig({}))
  service.store.root = dir
  service.store.file = join(dir, 'state.json')
  service.store.state = null
  service.store.mtimeMs = 0
  return service
}

const ALLOWED_FIELD_TYPES = new Set(['text', 'number', 'checkbox', 'select', 'list', 'json', 'file'])
const ALLOWED_RESULT_KINDS = new Set(['object', 'json', 'text'])
// 静态枚举：来源是代码里的常量表，空表就是声明坏了。
const STATIC_SOURCES = [
  'productLines', 'stages', 'verifyStatuses', 'functionTags',
  'relationships', 'deliveryStatuses', 'channels', 'emailTypes',
]

const IMPORT_ROWS = [
  {
    name: 'Acme Storage', domain: 'acme-ops.com', country: 'Malaysia',
    hsCode: '85235111', description: 'SATA SSD', shipmentCount: 5,
  },
  {
    name: 'Beta Tech', domain: 'beta-ops.com', country: 'Malaysia',
    hsCode: '84717090', description: 'SSD UNIT', shipmentCount: 9,
  },
]

// ---------------------------------------------------------------------------
// 一、清单自洽（纯数据，库里空着也能跑）
// ---------------------------------------------------------------------------

const emptyService = makeService()
let emptyContext = {}
let groups = []
let operations = []

// 先守这一步：清单本身构不出来，后面的断言都没有意义。
await test('清单能构建：operationContext 与 buildOperations 都不抛错', async () => {
  emptyContext = await emptyService.operationContext()
  const built = buildOperations(emptyContext)
  assert.ok(Array.isArray(built.groups), 'buildOperations 没返回 groups 数组')
  assert.ok(Array.isArray(built.operations), 'buildOperations 没返回 operations 数组')
  groups = built.groups
  operations = built.operations
})

await test('清单有 18 条操作，5 个分组，分组顺序为 batch/data/account/contact/crawl', () => {
  assert.equal(operations.length, 18, `操作条数不是 18，实际 ${operations.length}`)
  assert.equal(groups.length, 5, `分组数不是 5，实际 ${groups.length}`)
  assert.deepEqual(
    groups.map((group) => group.id),
    ['batch', 'data', 'account', 'contact', 'crawl'],
  )
})

await test('async 标记只出现在六条耗时操作上', () => {
  // 标了 async 的操作，前端提交后拿任务 id 再轮询 /jobs，不再同步等结果。
  // 标错会让快操作多绕一圈轮询，漏标则长操作继续堵住请求。
  for (const op of operations) {
    assert.equal(typeof op.async, 'boolean', `${op.id} 的 async 不是布尔值`)
  }
  const asyncIds = operations.filter((op) => op.async).map((op) => op.id)
  assert.deepEqual(
    asyncIds.sort(),
    ['bulk-enrich', 'clean', 'import-file', 'import-rows', 'production', 'score'],
    `标了 async 的操作不是预期这六条：${asyncIds.join('、')}`,
  )
})

await test('操作 id 不重复', () => {
  const ids = operations.map((op) => op.id)
  const dup = ids.filter((id, i) => ids.indexOf(id) !== i)
  assert.deepEqual(dup, [], `重复的操作 id：${dup.join('、')}`)
})

await test('每条操作的 group 都在分组表里，且每个分组至少有一条操作', () => {
  const groupIds = new Set(groups.map((group) => group.id))
  for (const op of operations) {
    assert.ok(groupIds.has(op.group), `${op.id} 的 group「${op.group}」不在分组表里`)
  }
  for (const group of groups) {
    const count = operations.filter((op) => op.group === group.id).length
    assert.ok(count > 0, `分组「${group.id}」下一条操作都没有`)
  }
})

await test('每条操作字段齐全，method 一律 POST', () => {
  const required = ['id', 'title', 'group', 'method', 'endpoint', 'submit', 'fields', 'confirm', 'result']
  for (const op of operations) {
    for (const key of required) {
      assert.ok(Object.hasOwn(op, key), `${op.id} 缺字段 ${key}`)
    }
    assert.equal(typeof op.title, 'string', `${op.id} 的 title 不是字符串`)
    assert.ok(op.title.length > 0, `${op.id} 的 title 是空的`)
    assert.equal(typeof op.note, 'string', `${op.id} 的 note 不是字符串`)
    assert.ok(Array.isArray(op.fields), `${op.id} 的 fields 不是数组`)
    assert.equal(op.method, 'POST', `${op.id} 的 method 不是 POST，实际 ${op.method}`)
  }
})

await test('submit 只有 fields 与 raw 两种，raw 恰好是 contact-upsert 与 send-results', () => {
  for (const op of operations) {
    assert.ok(
      op.submit === 'fields' || op.submit === 'raw',
      `${op.id} 的 submit 非法：${op.submit}`,
    )
  }
  const raw = operations.filter((op) => op.submit === 'raw')
  assert.deepEqual(raw.map((op) => op.id).sort(), ['contact-upsert', 'send-results'])
  for (const op of raw) {
    assert.equal(op.fields.length, 1, `${op.id} 是 raw 提交，字段应只有一个，实际 ${op.fields.length}`)
    assert.equal(op.fields[0].key, 'body', `${op.id} 是 raw 提交，字段键应为 body，实际 ${op.fields[0].key}`)
  }
})

await test('字段上没有残留 optionsFrom', () => {
  for (const op of operations) {
    for (const field of op.fields) {
      assert.ok(
        !Object.hasOwn(field, 'optionsFrom'),
        `${op.id}.${field.key} 还留着 optionsFrom，说明没走 buildOperations 解析`,
      )
    }
  }
})

await test('字段 type 只允许 text/number/checkbox/select/list/json/file', () => {
  for (const op of operations) {
    for (const field of op.fields) {
      assert.ok(
        ALLOWED_FIELD_TYPES.has(field.type),
        `${op.id}.${field.key} 的 type 非法：${field.type}`,
      )
    }
  }
})

await test('checkbox 默认值是 boolean，其余字段默认值是字符串', () => {
  for (const op of operations) {
    for (const field of op.fields) {
      if (field.type === 'checkbox') {
        assert.equal(
          typeof field.default, 'boolean',
          `${op.id}.${field.key} 是 checkbox，默认值应为 boolean，实际 ${typeof field.default}`,
        )
      } else {
        assert.equal(
          typeof field.default, 'string',
          `${op.id}.${field.key} 默认值应为字符串，实际 ${typeof field.default}`,
        )
      }
    }
  }
})

await test('result.kind 只允许 object/json/text，非 json 时必须给 key', () => {
  for (const op of operations) {
    assert.ok(op.result && typeof op.result === 'object', `${op.id} 缺 result`)
    assert.ok(
      ALLOWED_RESULT_KINDS.has(op.result.kind),
      `${op.id} 的 result.kind 非法：${op.result.kind}`,
    )
    if (op.result.kind !== 'json') {
      assert.equal(
        typeof op.result.key, 'string',
        `${op.id} 的 result.kind 是 ${op.result.kind}，必须指定取值键 key`,
      )
      assert.ok(op.result.key.length > 0, `${op.id} 的 result.key 是空串`)
    }
  }
})

await test('confirm 非空时有 title；preview 非空时有 endpoint/showPath/非空 show/对象 body', () => {
  for (const op of operations) {
    if (op.confirm === null) continue
    assert.equal(typeof op.confirm, 'object', `${op.id} 的 confirm 既不是 null 也不是对象`)
    assert.equal(typeof op.confirm.title, 'string', `${op.id} 的 confirm.title 不是字符串`)
    assert.ok(op.confirm.title.length > 0, `${op.id} 的 confirm.title 是空串`)
    assert.equal(typeof op.confirm.hint, 'string', `${op.id} 的 confirm.hint 不是字符串`)
    assert.equal(typeof op.confirm.requireReason, 'boolean', `${op.id} 的 confirm.requireReason 不是 boolean`)

    const preview = op.confirm.preview
    if (preview === null) continue
    assert.equal(typeof preview.endpoint, 'string', `${op.id} 的 preview.endpoint 不是字符串`)
    assert.ok(preview.endpoint.startsWith('/'), `${op.id} 的 preview.endpoint 不是路由：${preview.endpoint}`)
    assert.equal(typeof preview.showPath, 'string', `${op.id} 的 preview.showPath 不是字符串`)
    assert.ok(preview.showPath.length > 0, `${op.id} 的 preview.showPath 是空串`)
    assert.ok(Array.isArray(preview.show), `${op.id} 的 preview.show 不是数组`)
    assert.ok(preview.show.length > 0, `${op.id} 的 preview.show 是空数组`)
    assert.equal(Array.isArray(preview.body), false, `${op.id} 的 preview.body 是数组，应为对象`)
    assert.equal(typeof preview.body, 'object', `${op.id} 的 preview.body 不是对象`)
  }
})

// ---------------------------------------------------------------------------
// 二、下拉选项
// ---------------------------------------------------------------------------

await test('静态枚举来源都非空', () => {
  for (const key of STATIC_SOURCES) {
    assert.ok(Array.isArray(emptyContext[key]), `operationContext().${key} 不是数组`)
    assert.ok(emptyContext[key].length > 0, `operationContext().${key} 是空数组，常量表缺项`)
  }
})

await test('白名单型下拉必须有选项（产品线/阶段/验证结论/通道/投递状态）', () => {
  const cases = [
    ['batch-create', 'productLine'],
    ['stage-advance', 'to'],
    ['contact-verify', 'status'],
    ['touch-record', 'channel'],
    ['touch-record', 'deliveryStatus'],
  ]
  for (const [opId, key] of cases) {
    const op = operations.find((item) => item.id === opId)
    assert.ok(op, `找不到操作 ${opId}`)
    const field = op.fields.find((item) => item.key === key)
    assert.ok(field, `${opId} 没有字段 ${key}`)
    assert.ok(field.options.length > 0, `${opId}.${key} 的选项是空的`)
  }
})

await test('除 batchId/accountId 外，select 的选项不能为空', () => {
  // 这两个字段的选项来自库里的批次与账户，空库时为空是正常的。
  const dataDriven = new Set(['batchId', 'accountId'])
  for (const op of operations) {
    for (const field of op.fields) {
      if (field.type !== 'select') continue
      if (dataDriven.has(field.key)) continue
      assert.ok(
        field.options.length > 0,
        `${op.id}.${field.key} 的选项是空的，且不属于数据驱动字段`,
      )
    }
  }
})

await test('select 的每个选项都是 {value,label}', () => {
  for (const op of operations) {
    for (const field of op.fields) {
      if (field.type !== 'select') continue
      for (const option of field.options) {
        assert.equal(typeof option.value, 'string', `${op.id}.${field.key} 有选项的 value 不是字符串`)
        assert.ok(option.value.length > 0, `${op.id}.${field.key} 有选项的 value 是空串`)
        assert.equal(typeof option.label, 'string', `${op.id}.${field.key} 有选项的 label 不是字符串`)
        assert.ok(option.label.length > 0, `${op.id}.${field.key} 有选项的 label 是空串`)
      }
    }
  }
})

await test('建了批次之后，归档操作的批次下拉能拿到它', async () => {
  const service = makeService()
  const batch = await service.createBatch({ name: '下拉测试批', productLine: 'SATA-SSD', country: 'Vietnam' })
  const context = await service.operationContext()
  const { operations: list } = buildOperations(context)
  const archiveOp = list.find((op) => op.id === 'batch-archive')
  const field = archiveOp.fields.find((item) => item.key === 'batchId')
  assert.equal(field.options.length, 1, `批次下拉应有 1 项，实际 ${field.options.length}`)
  assert.equal(field.options[0].value, batch.id)
})

await test('归档之后，恢复操作的批次下拉能拿到它，归档下拉不再列它', async () => {
  // 两个下拉的来源不一样：归档读 batches，恢复读 archivedBatches。写串了要报错。
  const service = makeService()
  const batch = await service.createBatch({ name: '归档下拉批', productLine: 'SATA-SSD', country: 'Vietnam' })
  await service.archiveBatch(batch.id)

  const context = await service.operationContext()
  const { operations: list } = buildOperations(context)
  const pick = (opId) => list.find((op) => op.id === opId).fields.find((item) => item.key === 'batchId')

  const unarchiveField = pick('batch-unarchive')
  assert.equal(
    unarchiveField.options.length, 1,
    `恢复下拉应有 1 项，实际 ${unarchiveField.options.length}，来源可能没接 archivedBatches`,
  )
  assert.equal(unarchiveField.options[0].value, batch.id, '恢复下拉没指向已归档批次')
  assert.equal(
    pick('batch-archive').options.length, 0,
    '已归档批次还留在归档下拉里',
  )
})

await test('导了账户并推进到 S2 之后，账户下拉能拿到它', async () => {
  const service = makeService()
  const batch = await service.createBatch({ name: '账户下拉批', productLine: 'SATA-SSD', country: 'Vietnam' })
  const report = await service.importRows(batch.id, IMPORT_ROWS)
  assert.equal(report.created, 2)
  await service.advanceStage(report.accounts[0].id, 'S2')

  const context = await service.operationContext()
  assert.equal(context.accounts.length, 2, `账户下拉应有 2 项，实际 ${context.accounts.length}`)
  assert.ok(
    context.accounts.some((item) => item.value === report.accounts[0].id),
    '推进过阶段的账户没进下拉',
  )
})

await test('被排除的账户仍留在账户下拉里，标签带「已排除」', async () => {
  const service = makeService()
  const batch = await service.createBatch({ name: '排除下拉批', productLine: 'SATA-SSD', country: 'Vietnam' })
  const report = await service.importRows(batch.id, IMPORT_ROWS)
  const target = report.accounts[0].id
  await service.advanceStage(target, 'excluded', { reason: '同行' })

  const context = await service.operationContext()
  const row = context.accounts.find((item) => item.value === target)
  // advanceStage 允许 excluded → S2 复活，下拉一过滤就等于把这条路堵死。
  assert.ok(row, '已排除的账户从下拉里消失了，界面上没法再把它捞回来')
  assert.ok(
    row.label.includes('已排除'),
    `已排除账户的标签没标出来，实际「${row.label}」`,
  )
  assert.equal(context.accounts.length, 2, `账户下拉应仍是 2 项，实际 ${context.accounts.length}`)
})

// ---------------------------------------------------------------------------
// 三、声明与实现一致（读源码，比对路由与字段）
// ---------------------------------------------------------------------------

const libUrl = new URL('../lib/', import.meta.url)
const indexSource = await readFile(new URL('index.js', libUrl), 'utf8')
const serviceSource = await readFile(new URL('service.js', libUrl), 'utf8')
const crawlSource = await readFile(new URL('crawl.js', libUrl), 'utf8')

// 从上一个 `if (method === ...)` 切到下一个分支，得到这个 handler 的实现片段。
// 必须从 if 开始切：方法名在 path 之前，从 path 开始就看不到请求方法。
function handlerSegment(source, endpoint) {
  const marker = `path === '${endpoint}'`
  const at = source.indexOf(marker)
  if (at < 0) return null
  const ifAt = source.lastIndexOf('if (method ===', at)
  const from = ifAt < 0 ? at : ifAt
  const next = source.indexOf('if (method ===', at + marker.length)
  return source.slice(from, next < 0 ? source.length : next)
}

// 从 start 处的开符号起配平，返回收尾下标。跳过字符串与行注释。
function balancedEnd(source, start, openChar, closeChar) {
  let depth = 0
  let quote = ''
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') { i += 1; continue }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i)
      i = end < 0 ? source.length : end
      continue
    }
    if (ch === openChar) depth += 1
    else if (ch === closeChar) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

// 切出一个函数的完整函数体。先跳过形参表（默认值里可能有 `{}`），再配平函数体的花括号。
// 不能直接找第一个 `{`：`options = {}` 里的花括号会把它骗过去。
function methodRegion(source, name, keyword = 'async') {
  const at = source.indexOf(`${keyword} ${name}(`)
  if (at < 0) return null
  const parenOpen = source.indexOf('(', at)
  if (parenOpen < 0) return null
  const parenClose = balancedEnd(source, parenOpen, '(', ')')
  if (parenClose < 0) return null
  const open = source.indexOf('{', parenClose)
  if (open < 0) return null
  const close = balancedEnd(source, open, '{', '}')
  if (close < 0) return null
  return source.slice(open, close + 1)
}

// 耗时操作的执行体不在路由分支里，抽到了 index.js 的 heavyRunners 表。
// 路由分支只剩一行委托，读 body 字段、调 service 的代码都在表里那一项。
// 只看分支会误判成「没读字段」「没调 service」，所以把表里对应的一项拼回来看。
function heavyRunnerRegion(source, endpoint) {
  const tableAt = source.indexOf('const heavyRunners = {')
  if (tableAt < 0) return ''
  const open = source.indexOf('{', tableAt)
  const close = balancedEnd(source, open, '{', '}')
  if (close < 0) return ''
  const table = source.slice(open, close + 1)
  const marker = `'${endpoint}':`
  const keyAt = table.indexOf(marker)
  if (keyAt < 0) return ''
  // 每一项的键顶格 4 个空格，下一项开始处就是本项结束处；最后一项到表的右花括号为止。
  const after = keyAt + marker.length
  const nextMatch = table.slice(after).match(/\n {4}'[/]/)
  const end = nextMatch ? after + nextMatch.index : table.length
  return table.slice(keyAt, end)
}

// 一个 endpoint 在 Host 里的完整实现：路由分支 + 可能被委托到的执行体。
function implementationSegment(source, endpoint) {
  const segment = handlerSegment(source, endpoint)
  if (!segment) return null
  return `${segment}\n${heavyRunnerRegion(source, endpoint)}`
}

// 键名匹配要带词边界，否则 to 会命中 toStage，page 会命中 pageSize。
function tokenPattern(key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^\\w$])${escaped}(?![\\w$])`)
}

// 属性读取匹配：`xxx.<key>` 或 `xxx?.<key>`。
function propPattern(key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`\\??\\.\\s*${escaped}(?![\\w$])`)
}

// handler 里把整个 body 交给 service 的调用（如 service.createBatch(body)）。
// 这类操作字段键不会出现在 handler 里，读在 service 方法体里。
function wholeBodyCalls(segment) {
  const names = []
  for (const match of segment.matchAll(/service\.(\w+)\(([^)]*)\)/g)) {
    if (/(^|[^\w.])body(?![\w.])/.test(match[2])) names.push(match[1])
  }
  return names
}

// 把「handler 转交 service → service 方法体」这条链上的所有方法体取出来。
// 采集类操作在 service 里只是转手，真正的读取在 lib/crawl.js，所以往下跟一层。
function readRegions(segment) {
  const regions = []
  for (const name of wholeBodyCalls(segment)) {
    const region = methodRegion(serviceSource, name)
    if (!region) continue
    regions.push({ where: name, code: region })
    const forwarded = region.match(/\b(\w+)\(batch\.crawl/)
    if (forwarded) {
      const crawlRegion = methodRegion(crawlSource, forwarded[1], 'export function')
      if (crawlRegion) regions.push({ where: `crawl.${forwarded[1]}`, code: crawlRegion })
    }
  }
  return regions
}

// 实现里多读、但清单没有暴露的字段。数量必须是零增长：这里多一项，就是清单漏声明。
const KNOWN_EXTRA_READS = {
  'send-results': ['rows'],
  // 批量补全的这几个是程序化调用的旋钮，不上表单：超时、间隔、搜索页 HTML
  // 都不是让人在操作台上填的东西，面板与 Agent 走请求体传。表单只给
  // 账户清单和三个真正需要人决定的量。
  'bulk-enrich': ['qhsCountry', 'timeoutMs', 'gapMs', 'emailTimeoutMs', 'serpHtml'],
}

await test('每条操作的 endpoint 在 index.js 里都有对应分支', () => {
  const missing = []
  for (const op of operations) {
    if (!indexSource.includes(`path === '${op.endpoint}'`)) {
      missing.push(`${op.id} → ${op.endpoint}`)
    }
  }
  assert.deepEqual(missing, [], `index.js 里找不到这些路由分支：${missing.join('、')}`)
})

await test('每条操作分支的请求方法与声明一致', () => {
  for (const op of operations) {
    const segment = handlerSegment(indexSource, op.endpoint)
    assert.ok(segment, `${op.id} 的 endpoint ${op.endpoint} 找不到分支`)
    assert.ok(
      segment.includes(`method === '${op.method}'`),
      `${op.id} 声明 ${op.method} ${op.endpoint}，分支里写法不一致`,
    )
  }
})

await test('每条操作的分支都调用了真实存在的 service 方法', () => {
  for (const op of operations) {
    const segment = implementationSegment(indexSource, op.endpoint)
    assert.ok(segment, `${op.id} 的 endpoint ${op.endpoint} 找不到分支`)
    const call = segment.match(/service\.(\w+)\(/)
    assert.ok(call, `${op.id} 的分支没有调用 service 方法`)
    const methodName = call[1]
    assert.ok(
      serviceSource.includes(`async ${methodName}(`),
      `${op.id} 的分支调用 service.${methodName}()，service.js 里没有这个方法`,
    )
  }
})

await test('每个字段键在 handler 或它转交的 service 方法体里被读过', () => {
  const bad = []
  for (const op of operations) {
    const segment = implementationSegment(indexSource, op.endpoint)
    if (!segment) {
      bad.push(`${op.id}（找不到 ${op.endpoint} 分支）`)
      continue
    }
    const regions = readRegions(segment)
    for (const field of op.fields) {
      if (tokenPattern(field.key).test(segment)) continue
      if (regions.some((region) => propPattern(field.key).test(region.code))) continue
      bad.push(`${op.id}.${field.key}（${op.endpoint}）`)
    }
  }
  assert.deepEqual(bad, [], `字段键在实现里找不到读取：${bad.join('、')}`)
})

// 反向守一次：handler 读的字段名必须都在清单里，否则就是偷偷改名。
await test('handler 读的 body 字段名都在清单里（没有改名）', () => {
  const bad = []
  for (const op of operations) {
    const segment = implementationSegment(indexSource, op.endpoint)
    if (!segment) continue
    const declared = new Set(op.fields.map((field) => field.key))
    const allowedExtra = new Set(KNOWN_EXTRA_READS[op.id] || [])
    for (const match of segment.matchAll(/\bbody\.(\w+)/g)) {
      const key = match[1]
      if (declared.has(key) || allowedExtra.has(key)) continue
      bad.push(`${op.id} 读了未声明的 body.${key}`)
    }
  }
  assert.deepEqual(bad, [], `handler 与清单不一致：${bad.join('、')}`)
})

await test('/operations 路由存在，GET，且调用 operationContext + buildOperations', () => {
  const segment = handlerSegment(indexSource, '/operations')
  assert.ok(segment, 'index.js 里没有 /operations 分支')
  assert.ok(segment.includes("method === 'GET'"), '/operations 不是 GET')
  assert.ok(
    segment.includes('service.operationContext()'),
    '/operations 没调用 service.operationContext()，下拉选项会全空',
  )
  assert.ok(
    segment.includes('buildOperations('),
    '/operations 没调用 buildOperations()，返回的就不是前端认识的形状',
  )
})

await test('endpoint 不带 /trade-lead 前缀，且不重复', () => {
  const seen = new Set()
  for (const op of operations) {
    assert.ok(op.endpoint.startsWith('/'), `${op.id} 的 endpoint 不以 / 开头：${op.endpoint}`)
    assert.ok(
      !op.endpoint.startsWith('/trade-lead'),
      `${op.id} 的 endpoint 带了路由前缀，前端会拼成两遍：${op.endpoint}`,
    )
    assert.ok(!seen.has(op.endpoint), `endpoint 重复声明：${op.endpoint}`)
    seen.add(op.endpoint)
  }
})

// ---------------------------------------------------------------------------
// 四、归档语义（真跑，独立状态目录）
// ---------------------------------------------------------------------------

const svc4 = makeService()
let batch4 = null
const need = (value, hint) => {
  assert.ok(value, `前置步骤未完成：${hint}`)
  return value
}

await test('准备：建批次、导两行、打分，看板与 KPI 都记 2', async () => {
  batch4 = await svc4.createBatch({ name: '归档测试批', productLine: 'SATA-SSD', country: 'Malaysia' })
  const report = await svc4.importRows(batch4.id, IMPORT_ROWS)
  assert.equal(report.created, 2, `导入应新建 2 个账户，实际 ${report.created}`)
  const summary = await svc4.scoreBatch(batch4.id)
  assert.equal(summary.scored, 2, `应打 2 个账户，实际 ${summary.scored}`)

  const board = await svc4.dashboard()
  assert.equal(board.total, 2, `看板总数应为 2，实际 ${board.total}`)
  const kpi = await svc4.kpi()
  assert.equal(kpi.accounts, 2, `KPI 账户数应为 2，实际 ${kpi.accounts}`)
})

await test('归档返回 changed:true、ISO 时间戳、账户数 2', async () => {
  const batch = need(batch4, '归档测试批')
  const result = await svc4.archiveBatch(batch.id, '这轮采完了')
  assert.equal(result.changed, true, '首次归档应 changed:true')
  assert.equal(typeof result.archivedAt, 'string', 'archivedAt 不是字符串')
  const parsed = Date.parse(result.archivedAt)
  assert.ok(Number.isFinite(parsed), `archivedAt 不是合法时间：${result.archivedAt}`)
  assert.equal(result.archivedAt, new Date(parsed).toISOString(), 'archivedAt 不是 ISO 格式')
  assert.equal(result.accounts, 2, `归档返回的账户数应为 2，实际 ${result.accounts}`)
})

await test('归档后 listBatches 里 archived:true', async () => {
  const batch = need(batch4, '归档测试批')
  const list = await svc4.listBatches()
  const row = list.find((item) => item.id === batch.id)
  assert.ok(row, '批次不在 listBatches 里')
  assert.equal(row.archived, true, 'listBatches 没标 archived:true')
})

await test('归档后 operationContext 把它从 batches 挪到 archivedBatches', async () => {
  const batch = need(batch4, '归档测试批')
  const context = await svc4.operationContext()
  assert.ok(
    !context.batches.some((item) => item.value === batch.id),
    '已归档批次还留在常规批次下拉里',
  )
  assert.ok(
    context.archivedBatches.some((item) => item.value === batch.id),
    '已归档批次没进归档批次下拉',
  )
})

// 核心不变量：归档只打时间戳，账户与统计一动不动。
await test('归档不改统计：看板总数、按批看板、KPI 账户数都还是 2', async () => {
  const batch = need(batch4, '归档测试批')
  const board = await svc4.dashboard()
  assert.equal(board.total, 2, `归档后看板总数变了：${board.total}`)
  const boardOfBatch = await svc4.dashboard(batch.id)
  assert.equal(boardOfBatch.total, 2, `归档后按批看板总数变了：${boardOfBatch.total}`)
  const kpi = await svc4.kpi()
  assert.equal(kpi.accounts, 2, `归档后 KPI 账户数变了：${kpi.accounts}`)
})

await test('重复归档 changed:false，时间戳不变', async () => {
  const batch = need(batch4, '归档测试批')
  const first = await svc4.listBatches()
  const firstAt = first.find((item) => item.id === batch.id).archivedAt
  const again = await svc4.archiveBatch(batch.id, '再归档一次')
  assert.equal(again.changed, false, '重复归档应 changed:false')
  assert.equal(again.archivedAt, firstAt, '重复归档把时间戳改了')
})

await test('恢复返回 changed:true、archivedAt:null、note 清空', async () => {
  const batch = need(batch4, '归档测试批')
  const result = await svc4.unarchiveBatch(batch.id)
  assert.equal(result.changed, true, '首次恢复应 changed:true')
  assert.equal(result.archivedAt, null, `恢复后 archivedAt 应为 null，实际 ${result.archivedAt}`)
  assert.equal(result.note, '', `恢复后 note 应清空，实际「${result.note}」`)
  assert.equal(result.accounts, 2, `恢复返回的账户数应为 2，实际 ${result.accounts}`)
})

await test('恢复后 listBatches 标 archived:false，批次回到常规下拉', async () => {
  const batch = need(batch4, '归档测试批')
  const list = await svc4.listBatches()
  assert.equal(list.find((item) => item.id === batch.id).archived, false, '恢复后 archived 应 false')
  const context = await svc4.operationContext()
  assert.ok(
    context.batches.some((item) => item.value === batch.id),
    '恢复后批次没回到常规下拉',
  )
  assert.ok(
    !context.archivedBatches.some((item) => item.value === batch.id),
    '恢复后批次还留在归档下拉里',
  )
})

await test('重复恢复 changed:false', async () => {
  const batch = need(batch4, '归档测试批')
  const again = await svc4.unarchiveBatch(batch.id)
  assert.equal(again.changed, false, '重复恢复应 changed:false')
  assert.equal(again.archivedAt, null, '重复恢复后 archivedAt 应为 null')
})

await test('归档不存在的批次抛「批次不存在」', async () => {
  await assert.rejects(() => svc4.archiveBatch('B99999'), /批次不存在/, '没有抛出批次不存在')
})

await test('恢复不存在的批次抛「批次不存在」', async () => {
  await assert.rejects(() => svc4.unarchiveBatch('B99999'), /批次不存在/, '没有抛出批次不存在')
})

// listBatches 若直接返回 state 里的对象，调用方改一下就写盘，等于把内部状态漏出去。
await test('改动 listBatches 的返回值不污染 state', async () => {
  const batch = need(batch4, '归档测试批')
  const list = await svc4.listBatches()
  const row = list.find((item) => item.id === batch.id)
  const originName = row.name
  row.name = '被外部改过的名字'
  const again = await svc4.listBatches()
  assert.equal(
    again.find((item) => item.id === batch.id).name, originName,
    'listBatches 返回的是内部引用，外部改字段污染了 state',
  )
})

await test('归档后仍能打分，统计不变', async () => {
  const batch = need(batch4, '归档测试批')
  await svc4.archiveBatch(batch.id)
  const summary = await svc4.scoreBatch(batch.id)
  assert.equal(summary.scored, 2, `归档后打分应仍是 2 个，实际 ${summary.scored}`)
  const board = await svc4.dashboard()
  assert.equal(board.total, 2, `归档后打分把看板总数改了：${board.total}`)
})

// ---------------------------------------------------------------------------

await rm(baseHome, { recursive: true, force: true })

const failed = results.filter(([status]) => status === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
