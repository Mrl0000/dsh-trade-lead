// 表格导入兜底：字节 → 原始行 → 账户，以及 Host 路由与后台任务两条入口。
//
// 守四件事：
//   一、落盘复用 importRows：同一个文件导两次，第二次全是重复行，账户与数字都不变。
//   二、表头认领结果回给前端：认了哪些字段、哪几列没用上，导入完要能当场看出来。
//   三、参数不合法回 400 而不是 500：批次号、文件名、文件内容都要单独报清楚。
//   四、同步路由与后台执行体共用一份实现，结果形状一致。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../lib/config.js'
import { rowFingerprint } from '../lib/model.js'
import { TradeLeadService } from '../lib/service.js'

process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'trade-lead-import-file-'))
const { apply } = await import('../lib/index.js')

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (error) {
    results.push(['fail', label, error.message])
  }
}

let caseSeq = 0
function makeService() {
  caseSeq += 1
  const dir = join(process.env.DSH_HOME, `case-${caseSeq}`)
  const service = new TradeLeadService(resolveConfig({}))
  service.store.root = dir
  service.store.file = join(dir, 'state.json')
  service.store.state = null
  service.store.mtimeMs = 0
  return service
}

const CSV = [
  '采购商名称,国家,网址,交易次数,备注',
  'ACME STORAGE JOINT STOCK,越南,https://acme-storage.vn,7,老客户',
  'BETA TECH CO LTD,越南,https://beta-tech.vn,3,',
  '',
].join('\n')

const encode = (text) => Buffer.from(text, 'utf8').toString('base64')

async function newBatch(service) {
  return service.createBatch({
    name: '表格导入批', productLine: 'SATA-SSD', country: '越南',
    hsCodes: ['85235111'], windowFrom: '2024-01', windowTo: '2024-06',
  })
}

// ---------------------------------------------------------------------------
// 一、解析后落盘
// ---------------------------------------------------------------------------

await test('CSV 导入：两个账户落库，表头认领与未用列都回给前端', async () => {
  const service = makeService()
  const batch = await newBatch(service)
  const result = await service.importFile(batch.id, { filename: 'buyers.csv', contentBase64: encode(CSV) })

  assert.equal(result.file.format, 'csv')
  assert.equal(result.file.name, 'buyers.csv')
  assert.equal(result.file.dataRowCount, 2)
  assert.equal(result.rowsReady, 2)
  // mapping 给的是原始表头文本，不是列下标：用户要对着自己的表改列名
  assert.equal(result.mapping.name, '采购商名称')
  assert.equal(result.mapping.country, '国家')
  assert.equal(result.mapping.website, '网址')
  assert.equal(result.mapping.shipmentCount, '交易次数')
  // 「备注」不在别名表里，必须报出来，否则用户以为这列也导进去了
  assert.deepEqual(result.unmappedColumns, ['备注'])

  assert.equal(result.report.created, 2)
  assert.equal(result.report.merged, 0)
  assert.deepEqual(result.fileSkipped, [])

  const state = await service.store.read()
  const accounts = Object.values(state.accounts).filter((a) => a.batchId === batch.id)
  assert.equal(accounts.length, 2)
  const acme = accounts.find((a) => a.name.startsWith('ACME'))
  assert.equal(acme.domain, 'acme-storage.vn', '网址要归一化成域名')
  assert.equal(acme.country, '越南')
  assert.equal(acme.shipment.shipmentCount, 7)
})

await test('同一个文件导两次：第二次全是重复行，账户与采购量都不翻倍', async () => {
  const service = makeService()
  const batch = await newBatch(service)
  await service.importFile(batch.id, { filename: 'buyers.csv', contentBase64: encode(CSV) })

  const before = Object.values((await service.store.read()).accounts)
    .filter((a) => a.batchId === batch.id)
    .map((a) => ({
      id: a.id, count: a.shipment.shipmentCount, descriptions: a.descriptions.length,
    }))

  const again = await service.importFile(batch.id, { filename: 'buyers.csv', contentBase64: encode(CSV) })

  assert.equal(again.report.created, 0)
  assert.equal(again.report.merged, 0)
  // 同一个文件的每一行指纹都已在库里，整行跳过：账户、采购量、描述条数都不动。
  assert.equal(again.report.duplicate, 2)

  const state = await service.store.read()
  const accounts = Object.values(state.accounts).filter((a) => a.batchId === batch.id)
  assert.equal(accounts.length, 2)
  for (const item of before) {
    const now = accounts.find((a) => a.id === item.id)
    assert.equal(now.shipment.shipmentCount, item.count, '重导不该改采购量')
    assert.equal(now.descriptions.length, item.descriptions, '重导不该加描述')
    assert.equal(now.rawRowCount, 1, '重导不该加行数')
  }
})

await test('同一个文件连导三次：采购量、描述、行数三次完全一致，每次都是重复行', async () => {
  const service = makeService()
  const batch = await newBatch(service)
  const snapshots = []
  const duplicates = []
  for (let round = 0; round < 3; round += 1) {
    const result = await service.importFile(batch.id, {
      filename: 'buyers.csv', contentBase64: encode(CSV),
    })
    duplicates.push(result.report.duplicate)
    const accounts = Object.values((await service.store.read()).accounts)
      .filter((a) => a.batchId === batch.id)
      .map((a) => ({
        id: a.id,
        count: a.shipment.shipmentCount,
        descriptions: a.descriptions.length,
        rows: a.rawRowCount,
      }))
      .sort((a, b) => (a.id < b.id ? -1 : 1))
    snapshots.push(accounts)
  }

  // 第一次还没有任何指纹，重复数必为 0；之后两次每一行都命中，重复数都是 2。
  assert.deepEqual(duplicates, [0, 2, 2])
  assert.deepEqual(snapshots[1], snapshots[0], '第二次导入后数字不该变')
  assert.deepEqual(snapshots[2], snapshots[0], '第三次导入后数字不该变')
})

await test('同一账户 10 行完全相同的记录（不带 fileRow/page）：累加到 10，重导不再加', async () => {
  const service = makeService()
  const batch = await newBatch(service)
  // 慧思一条海关记录一行，同一家公司同编码同描述可能出现几十行；
  // Agent 工具不给 fileRow/page，所以这 10 行算出的基础串完全相同。
  const rows = Array.from({ length: 10 }, () => ({
    name: 'Repeat Co',
    domain: 'repeat-example.com',
    hsCode: '85235111',
    description: 'SATA SSD 480GB',
    shipmentCount: 1,
  }))

  const first = await service.importRows(batch.id, rows)
  assert.equal(first.created, 1)
  assert.equal(first.merged, 9)
  assert.equal(first.duplicate, 0, '同一次导入里的相同行不该互相吞掉')

  let account = Object.values((await service.store.read()).accounts)
    .find((a) => a.batchId === batch.id)
  assert.equal(account.shipment.shipmentCount, 10, '10 行都要算进去，不能只加 1')

  const again = await service.importRows(batch.id, rows)
  assert.equal(again.merged, 0)
  assert.equal(again.duplicate, 10, '重导 10 行应全部命中指纹')

  account = Object.values((await service.store.read()).accounts)
    .find((a) => a.batchId === batch.id)
  assert.equal(account.shipment.shipmentCount, 10, '重导不该再把采购量加一遍')
  assert.equal(account.descriptions.length, 10)
  assert.equal(account.rawRowCount, 10)
})

await test('老账户没有 rowFingerprints 字段：能正常导入，不抛错', async () => {
  const service = makeService()
  const batch = await newBatch(service)
  const row = {
    name: 'Legacy Co', domain: 'legacy-example.com', hsCode: '85235111',
    description: 'SATA SSD', shipmentCount: 3,
  }
  await service.importRows(batch.id, [row])

  // 模拟本字段上线前入库的老账户：直接把这个键删掉。
  await service.store.mutate((state) => {
    const account = Object.values(state.accounts).find((a) => a.batchId === batch.id)
    delete account.rowFingerprints
  })

  const again = await service.importRows(batch.id, [row])
  assert.equal(again.duplicate, 0, '老账户没有指纹，这一行只能算新行')
  assert.equal(again.merged, 1)

  // 老账户首次重导会重一遍（可接受的降级），从这一次起指纹补齐，再导就是重复行。
  const third = await service.importRows(batch.id, [row])
  assert.equal(third.duplicate, 1)
  assert.equal(third.merged, 0)
  const account = Object.values((await service.store.read()).accounts)
    .find((a) => a.batchId === batch.id)
  assert.ok(Array.isArray(account.rowFingerprints))
  assert.equal(account.rowFingerprints.length, 1)
})

await test('rowFingerprints 超过 500 条被截断，导入不报错', async () => {
  const service = makeService()
  const batch = await newBatch(service)

  // 描述不同 → 指纹不同，一次导入就能把 500 个槽位填满。
  const rows = Array.from({ length: 500 }, (_, i) => ({
    name: 'Cap Co', domain: 'cap-example.com', description: `desc-${i}`, shipmentCount: 1,
  }))
  const report = await service.importRows(batch.id, rows)
  assert.equal(report.created, 1)
  assert.equal(report.duplicate, 0)

  let account = Object.values((await service.store.read()).accounts)
    .find((a) => a.batchId === batch.id)
  assert.equal(account.rowFingerprints.length, 500)

  // 再来一条新记录：写进去之后仍只留 500 条，最早那条被挤掉。
  const extra = await service.importRows(batch.id, [
    { name: 'Cap Co', domain: 'cap-example.com', description: 'desc-500', shipmentCount: 1 },
  ])
  assert.equal(extra.merged, 1)

  account = Object.values((await service.store.read()).accounts)
    .find((a) => a.batchId === batch.id)
  assert.equal(account.rowFingerprints.length, 500, '超上限要截断')
  const oldest = rowFingerprint(
    { description: 'desc-0' }, 'cap-example.com', 1,
  )
  const newest = rowFingerprint({ description: 'desc-500' }, 'cap-example.com', 1)
  assert.ok(!account.rowFingerprints.includes(oldest), '最早的那条应被丢掉')
  assert.ok(account.rowFingerprints.includes(newest), '最新的一条要留下')

  // 被挤掉的老行重导会被当成新行再累加一次：这是设计允许的降级，不是崩。
  const recycled = await service.importRows(batch.id, [
    { name: 'Cap Co', domain: 'cap-example.com', description: 'desc-0', shipmentCount: 1 },
  ])
  assert.equal(recycled.merged, 1)
})

await test('TSV 与 data URL 前缀都能收', async () => {
  const service = makeService()
  const batch = await newBatch(service)
  const tsv = '采购商名称\t国家\nGAMMA ELECTRONICS\t越南\n'
  const result = await service.importFile(batch.id, {
    filename: 'buyers.tsv',
    contentBase64: `data:text/tab-separated-values;base64,${encode(tsv)}`,
  })
  assert.equal(result.file.delimiter, '\t')
  assert.equal(result.report.created, 1)
  assert.equal(result.report.accounts[0].name, 'GAMMA ELECTRONICS')
})

await test('采购商名称为空的行被跳过并报出行号，其余照常导入', async () => {
  const service = makeService()
  const batch = await newBatch(service)
  const csv = '采购商名称,国家\n,越南\nDELTA SSD LTD,越南\n'
  const result = await service.importFile(batch.id, { filename: 'buyers.csv', contentBase64: encode(csv) })

  assert.equal(result.report.created, 1)
  assert.equal(result.fileSkipped.length, 1)
  assert.equal(result.fileSkipped[0].row, 2)
  assert.ok(String(result.fileSkipped[0].reason).includes('采购商名称'))
})

// ---------------------------------------------------------------------------
// 二、xlsx 走一次 base64：二进制在请求体里不能变形
// ---------------------------------------------------------------------------

// 最小 xlsx：stored（不压缩）的 ZIP，两张表都可能被 Excel 打开。真 Excel 用 deflate，
// 压缩分支 importer.mjs 已经单独测过，这里只验 base64 往返不破坏二进制。
function crc32(buf) {
  let c = -1
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ -1) >>> 0
}

function buildZip(files) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8')
    const raw = Buffer.from(file.data, 'utf8')
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt32LE(0, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(raw.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    locals.push(local, nameBuf, raw)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt32LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(raw.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)
    offset += local.length + nameBuf.length + raw.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'

function buildXlsx() {
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
  const workbook = `${head}<workbook xmlns="${NS}"><sheets>`
    + '<sheet name="买方" sheetId="1" r:id="rId1" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/>'
    + '</sheets></workbook>'
  const rels = `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>'
  // A1 采购商名称 / B1 国家 / A2 ZETA XLSX LTD / B2 越南
  const sheet = `${head}<worksheet xmlns="${NS}"><sheetData>`
    + '<row r="1"><c r="A1" t="inlineStr"><is><t>采购商名称</t></is></c>'
    + '<c r="B1" t="inlineStr"><is><t>国家</t></is></c></row>'
    + '<row r="2"><c r="A2" t="inlineStr"><is><t>ZETA XLSX LTD</t></is></c>'
    + '<c r="B2" t="inlineStr"><is><t>越南</t></is></c></row>'
    + '</sheetData></worksheet>'
  return buildZip([
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: rels },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ])
}

await test('xlsx 走 base64：工作表名与数据都完整，账户落库', async () => {
  const service = makeService()
  const batch = await newBatch(service)
  const result = await service.importFile(batch.id, {
    filename: 'buyers.xlsx',
    contentBase64: buildXlsx().toString('base64'),
  })
  assert.equal(result.file.format, 'xlsx')
  assert.equal(result.file.sheetName, '买方')
  assert.equal(result.file.encoding, 'utf-8')
  assert.equal(result.report.created, 1)
  assert.equal(result.report.accounts[0].name, 'ZETA XLSX LTD')
  assert.equal(result.report.accounts[0].domain, '')
})

// ---------------------------------------------------------------------------
// 三、参数校验回 400
// ---------------------------------------------------------------------------

async function assertBadRequest(fn, expected) {
  let caught = null
  try {
    await fn()
  } catch (error) {
    caught = error
  }
  assert.ok(caught, '预期抛错，实际没有抛')
  assert.equal(caught.status, 400, `预期 status 为 400，实际 ${caught.status}（信息：${caught.message}）`)
  assert.ok(String(caught.message).includes(expected), `预期信息含「${expected}」，实际「${caught.message}」`)
}

await test('缺 batchId、缺文件名、缺内容、批次不存在、扩展名不支持：全部 400', async () => {
  const service = makeService()
  const batch = await newBatch(service)

  await assertBadRequest(() => service.importFile('', { filename: 'a.csv', contentBase64: encode(CSV) }), 'batchId')
  await assertBadRequest(() => service.importFile(batch.id, { contentBase64: encode(CSV) }), '文件名')
  await assertBadRequest(() => service.importFile(batch.id, { filename: 'a.csv' }), '文件内容')
  // 批次号写错不该解析完几千行才报错
  await assertBadRequest(() => service.importFile('B99999', { filename: 'a.csv', contentBase64: encode(CSV) }), '批次不存在')
  await assertBadRequest(() => service.importFile(batch.id, {
    filename: 'buyers.xls', contentBase64: encode(CSV),
  }), '不支持的文件类型')
})

// ---------------------------------------------------------------------------
// 三、路由与后台任务
// ---------------------------------------------------------------------------

function makeCtx() {
  const routes = []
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
    inject(deps, callback) {
      callback({ tools: { register: () => () => {} }, logger: ctx.logger, effect: ctx.effect })
      return () => {}
    },
    slots: { inject() {}, register() {} },
  }
  return { ctx, routes }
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

const { ctx, routes } = makeCtx()
apply(ctx, {})

async function call(method, url, body) {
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
  await routes[0].handler(req, res)
  return { status, body: payload }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitJob(id, status, timeoutMs = 5000) {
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

// 路由测试走的是 apply 里那一份 service，批次要用它来建，否则查不到。
const routeService = new TradeLeadService(resolveConfig({}))
await test('POST /import-file：200，返回 file 与 report，账户真的落库', async () => {
  const batch = await routeService.createBatch({
    name: '路由批', productLine: 'SATA-SSD', country: '越南', hsCodes: ['85235111'],
  })
  const { status, body } = await call('POST', '/trade-lead/import-file', {
    batchId: batch.id,
    file: { filename: 'buyers.csv', contentBase64: encode(CSV) },
  })
  assert.equal(status, 200, `预期 200，实际 ${status}（${JSON.stringify(body)}）`)
  assert.equal(body.ok, true)
  assert.equal(body.file.format, 'csv')
  assert.equal(body.report.created, 2)

  const state = await routeService.store.read()
  assert.equal(Object.values(state.accounts).filter((a) => a.batchId === batch.id).length, 2)
})

await test('POST /import-file 批次不存在：400，错误信息含「批次不存在」', async () => {
  const { status, body } = await call('POST', '/trade-lead/import-file', {
    batchId: 'B99999',
    file: { filename: 'buyers.csv', contentBase64: encode(CSV) },
  })
  assert.equal(status, 400, `预期 400，实际 ${status}`)
  assert.equal(body.ok, false)
  assert.ok(String(body.error).includes('批次不存在'), `预期含「批次不存在」，实际「${body.error}」`)
})

await test('后台任务：POST /jobs 提交 /import-file，轮询到 done 且结果形状一致', async () => {
  const batch = await routeService.createBatch({
    name: '任务批', productLine: 'SATA-SSD', country: '越南', hsCodes: ['85235111'],
  })
  const started = await call('POST', '/trade-lead/jobs', {
    endpoint: '/import-file',
    body: { batchId: batch.id, file: { filename: 'buyers.csv', contentBase64: encode(CSV) } },
  })
  assert.equal(started.status, 200, `预期 200，实际 ${started.status}（${JSON.stringify(started.body)}）`)
  assert.equal(started.body.job.status, 'queued')

  const job = await waitJob(started.body.job.id, 'done')
  assert.equal(job.status, 'done', `预期 done，实际 ${job.status}（${JSON.stringify(job.error)}）`)
  assert.equal(job.progress?.endpoint, '/import-file')
  assert.equal(job.result.report.created, 2)
  assert.equal(job.result.file.format, 'csv')
  // 无损 JSON：整份结果过一遍字符串往返必须完全相等
  assert.deepEqual(JSON.parse(JSON.stringify(job.result)), job.result)
})

await test('导入结果里没有 undefined，能直接塞进 Tool 返回值', async () => {
  const service = makeService()
  const batch = await newBatch(service)
  const result = await service.importFile(batch.id, {
    filename: 'buyers.csv', contentBase64: encode('采购商名称,国家\nOMEGA SSD,越南\n'),
  })
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
})

await rm(process.env.DSH_HOME, { recursive: true, force: true })

const failed = results.filter(([status]) => status === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
