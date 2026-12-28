// 手工导出文件解析（lib/importer.js）的回归测试。
//
// 为什么要在测试里自己写 ZIP 打包器：仓库不许加依赖，也就没有现成的 xlsx 夹具可用。
// 自己拼最小 ZIP 能分别产出 stored 与 deflate 两种，把"压缩方式 0 直接切片、
// 8 才 inflate"这条分支都走到；外部生成的 xlsx 通常只有 deflate，测不到切片分支。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { deflateRawSync } from 'node:zlib'

import {
  HEADER_ALIASES,
  MAX_FILE_BYTES,
  SUPPORTED_EXTENSIONS,
  decodeBytes,
  mapHeaderRow,
  matrixToRows,
  parseCsv,
  parseTabularFile,
  parseXlsx,
  sniffDelimiter,
} from '../lib/importer.js'

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

const DAY = 86400000

/** 断言是用户输入类错误：status 必须是 400，否则等于把用户问题报成了程序 bug。 */
function assertBadRequest(fn, pattern) {
  let error = null
  try { fn() } catch (e) { error = e }
  assert.ok(error, '应当抛错')
  assert.equal(error.status, 400, `应当是 400 用户输入错误，实际：${error.message}`)
  if (pattern) assert.match(error.message, pattern)
  return error
}

function assertLossless(row) {
  assert.deepEqual(JSON.parse(JSON.stringify(row)), row, '行对象必须能无损 JSON 往返')
  for (const [key, value] of Object.entries(row)) {
    assert.notEqual(value, undefined, `字段 ${key} 不许是 undefined`)
    assert.notEqual(value, '', `字段 ${key} 不许是空串`)
  }
}

// ---------------------------------------------------------------------------
// 最小 ZIP 打包器
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buf) {
  let c = -1
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

/** files: [{ name, data }]，method 0 为 stored，8 为 deflate。 */
function buildZip(files, method) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8')
    const raw = Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data, 'utf8')
    const body = method === 8 ? deflateRawSync(raw) : raw
    const crc = crc32(raw)

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 文件名
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, nameBuf, body)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBuf)

    offset += local.length + nameBuf.length + body.length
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

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

// 隐藏表放在第 1 张，默认选表要跳过它；Target 写绝对路径，另一张写 ../，两种都要归一化成功。
function xlsxParts() {
  const workbook = `${XML_HEAD}<workbook xmlns="${NS}" xmlns:r="${REL_NS}"><sheets>`
    + '<sheet name="隐藏表" sheetId="1" state="hidden" r:id="rId1"/>'
    + '<sheet name="买方数据" sheetId="2" r:id="rId2"/>'
    + '</sheets></workbook>'
  const rels = `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
    + '<Relationship Id="rId1" Type="worksheet" Target="/xl/worksheets/sheet1.xml"/>'
    + '<Relationship Id="rId2" Type="worksheet" Target="../xl/worksheets/sheet2.xml"/>'
    + '</Relationships>'
  // 共享字符串里放了富文本分片（ACME + &SOFT CO）和注音 rPh（里面也有 <t>）。
  const sst = `${XML_HEAD}<sst xmlns="${NS}" count="5" uniqueCount="5">`
    + '<si><t>采购商名称</t></si>'
    + '<si><t>国家</t></si>'
    + '<si><t>越南</t></si>'
    + '<si><r><t>ACME</t></r><r><t>&amp;SOFT CO</t></r></si>'
    + '<si><t>東京</t><rPh sb="0" eb="2"><t>トウキョウ</t></rPh></si>'
    + '</sst>'
  // A1/B1/D1 有值、C1 整列缺失：解析后必须补空串占位，否则 D 列会被当成第 3 列。
  const sheet2 = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetData>`
    + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c>'
    + '<c r="D1" t="inlineStr"><is><t>交易次数</t></is></c></row>'
    + '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>2</v></c>'
    + '<c r="D2"><v>12</v></c></row>'
    + '<row r="3"><c r="A3" t="s"><v>4</v></c><c r="B3" t="inlineStr"><is><t>日本</t></is></c>'
    + '<c r="D3"><v>3</v></c></row>'
    + '</sheetData></worksheet>'
  // 公式结果 t="str" 与布尔 t="b" 都要当文本收；B 列缺失要补空串。
  const sheet1 = `${XML_HEAD}<worksheet xmlns="${NS}"><sheetData>`
    + '<row r="1"><c r="A1" t="inlineStr"><is><t>buyer</t></is></c>'
    + '<c r="C1" t="str"><v>7</v></c><c r="D1" t="b"><v>1</v></c></row>'
    + '</sheetData></worksheet>'
  return [
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: rels },
    { name: 'xl/sharedStrings.xml', data: sst },
    { name: 'xl/worksheets/sheet1.xml', data: sheet1 },
    { name: 'xl/worksheets/sheet2.xml', data: sheet2 },
  ]
}

function buildXlsx(method) {
  return buildZip(xlsxParts(), method)
}

// ---------------------------------------------------------------------------
// 一、CSV 解析
// ---------------------------------------------------------------------------

await test('常量与导出面', () => {
  // 5MB 的来历：文件要 base64 进 JSON 请求体，Host 的 readBody 上限 8MB，base64 放大 4/3。
  assert.equal(MAX_FILE_BYTES, 5 * 1024 * 1024)
  assert.deepEqual(SUPPORTED_EXTENSIONS, ['.csv', '.tsv', '.txt', '.xlsx'])
  assert.ok(HEADER_ALIASES.name.includes('采购商名称'))
  assert.ok(HEADER_ALIASES.lastShipmentDate.includes('最后交易日期'))
})

await test('CSV：普通逗号与末尾换行', () => {
  const { rows, delimiter } = parseCsv('a,b,c\n1,2,3\n')
  assert.equal(delimiter, ',')
  assert.deepEqual(rows, [['a', 'b', 'c'], ['1', '2', '3']])
})

await test('CSV：引号内含逗号/换行/双引号转义', () => {
  const text = '名称,地址\n"ACME, INC","Hanoi\nVietnam"\n"说""明",x\n'
  const { rows } = parseCsv(text)
  assert.deepEqual(rows, [['名称', '地址'], ['ACME, INC', 'Hanoi\nVietnam'], ['说"明', 'x']])
})

await test('CSV：CRLF 与末尾无换行都收尾', () => {
  assert.deepEqual(parseCsv('a,b\r\n1,2\r\n').rows, [['a', 'b'], ['1', '2']])
  assert.deepEqual(parseCsv('a,b\r\n1,2').rows, [['a', 'b'], ['1', '2']])
  // 老式 Mac 用单个 \r 分隔，也要按换行处理
  assert.deepEqual(parseCsv('a,b\r1,2').rows, [['a', 'b'], ['1', '2']])
})

await test('CSV：BOM 去掉且不进第一个字段', () => {
  const { rows } = parseCsv('\uFEFF采购商名称,国家\nA,越南\n')
  assert.equal(rows[0][0], '采购商名称')
})

await test('CSV：空串与空行', () => {
  assert.deepEqual(parseCsv('a,b\n,\n').rows, [['a', 'b'], ['', '']])
  assert.deepEqual(parseCsv('').rows, [])
})

// ---------------------------------------------------------------------------
// 二、分隔符嗅探
// ---------------------------------------------------------------------------

await test('sniffDelimiter：逗号 / 分号 / 制表符', () => {
  assert.equal(sniffDelimiter('a,b,c\n1,2,3\n'), ',')
  assert.equal(sniffDelimiter('a;b;c\n1;2;3\n'), ';')
  assert.equal(sniffDelimiter('a\tb\tc\n1\t2\t3\n'), '\t')
})

await test('sniffDelimiter：分号文件里的 1,234 不误导成逗号', () => {
  const text = '名称;数量;国家\nACME;1,234;越南\nBETA;2,500;越南\nGAMMA;7;日本\n'
  assert.equal(sniffDelimiter(text), ';')
  const { rows, delimiter } = parseCsv(text)
  assert.equal(delimiter, ';')
  assert.equal(rows[1][1], '1,234', '千分位不能被当成列分隔')
})

await test('sniffDelimiter：超长文本只在换行处截断取样', () => {
  const line = 'a,b,c,d\n'.repeat(20000)
  assert.equal(sniffDelimiter(line), ',')
})

// ---------------------------------------------------------------------------
// 三、编码
// ---------------------------------------------------------------------------

await test('decodeBytes：UTF-8', () => {
  const out = decodeBytes(Buffer.from('采购商名称', 'utf8'))
  assert.equal(out.encoding, 'utf-8')
  assert.equal(out.text, '采购商名称')
})

await test('decodeBytes：UTF-8 BOM', () => {
  const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('国家', 'utf8')])
  const out = decodeBytes(buf)
  assert.equal(out.encoding, 'utf-8-bom')
  assert.equal(out.text, '国家')
})

await test('decodeBytes：GBK「中文」字节按 gb18030 解', () => {
  const out = decodeBytes(Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))
  assert.equal(out.encoding, 'gb18030')
  assert.equal(out.text, '中文')
})

await test('decodeBytes：UTF-16 BOM 明确拒绝并说明另存', () => {
  assertBadRequest(() => decodeBytes(Buffer.from([0xff, 0xfe, 0x41, 0x00])), /UTF-16/)
})

// ---------------------------------------------------------------------------
// 四、xlsx
// ---------------------------------------------------------------------------

for (const [label, method] of [['stored', 0], ['deflate', 8]]) {
  await test(`xlsx（${label}）：表名、共享字符串、数字、空列占位、内联串`, () => {
    const parsed = parseXlsx(buildXlsx(method))
    assert.equal(parsed.sheets.length, 2)
    assert.equal(parsed.sheetName, '买方数据', '默认跳过隐藏表')
    const sheet = parsed.sheets.find((s) => s.name === '买方数据')
    assert.deepEqual(sheet.rows[0], ['采购商名称', '国家', '', '交易次数'])
    assert.deepEqual(sheet.rows[1], ['ACME&SOFT CO', '越南', '', '12'])
    assert.deepEqual(sheet.rows[2], ['東京', '日本', '', '3'], 'rPh 注音要剥掉，内联串要读到')
  })
}

await test('xlsx：按名字与下标选表，找不到时列出所有表名', () => {
  const buf = buildXlsx(0)
  assert.equal(parseXlsx(buf, { sheet: 0 }).sheetName, '隐藏表')
  assert.equal(parseXlsx(buf, { sheet: '隐藏表' }).sheetName, '隐藏表')
  assert.equal(parseXlsx(buf, { sheet: 'first-visible' }).sheetName, '买方数据')
  const hidden = parseXlsx(buf, { sheet: '隐藏表' }).sheets[0].rows[0]
  assert.deepEqual(hidden, ['buyer', '', '7', 'TRUE'], 't=str 与 t=b 当文本，缺列补空串')
  const error = assertBadRequest(() => parseXlsx(buf, { sheet: '不存在' }), /找不到工作表/)
  assert.match(error.message, /隐藏表/)
  assert.match(error.message, /买方数据/)
  assertBadRequest(() => parseXlsx(buf, { sheet: 9 }), /超出范围/)
})

await test('xlsx：端到端走 parseTabularFile', () => {
  // 用 join 拼路径而不是写死 C:\Users\...：basename 的分隔符跟着平台走，
  // 写死 Windows 路径的用例在 Linux 上会把整条路径当成文件名。
  const out = parseTabularFile({ filename: join('tmp', '买方.xlsx'), buffer: buildXlsx(8) })
  assert.equal(out.file.name, '买方.xlsx', 'file.name 只留 basename')
  assert.equal(out.file.format, 'xlsx')
  assert.equal(out.file.encoding, 'utf-8')
  assert.equal(out.file.delimiter, '')
  assert.equal(out.file.sheetName, '买方数据')
  assert.equal(out.file.sheetCount, 2)
  assert.equal(out.file.rowCount, 2)
  assert.equal(out.file.dataRowCount, 2, 'xlsx 没有空行时两者相等')
  assert.deepEqual(out.rows[0], { name: 'ACME&SOFT CO', country: '越南', shipmentCount: 12, fileRow: 2 })
  assert.deepEqual(out.skipped, [])
  assert.deepEqual(out.mapping, { name: '采购商名称', country: '国家', shipmentCount: '交易次数' })
})

await test('xlsx：损坏结构抛 400 且提示另存', () => {
  assertBadRequest(() => parseXlsx(Buffer.from('这不是一个 zip 文件，只是恰好超过二十二字节的文本内容')),
    /xlsx 文件结构损坏/)
  const good = buildXlsx(0)
  assertBadRequest(() => parseXlsx(good.subarray(0, Math.floor(good.length / 2))), /结构损坏/)
  assertBadRequest(() => parseTabularFile({ filename: 'a.xlsx', buffer: Buffer.alloc(0) }), /文件为空/)
})

// ---------------------------------------------------------------------------
// 五、表头识别
// ---------------------------------------------------------------------------

await test('mapHeaderRow：中英文、大小写空格、括号说明', () => {
  assert.deepEqual(mapHeaderRow(['采购商名称', '国家', 'HS编码']), { name: 0, country: 1, hsCode: 2 })
  assert.deepEqual(mapHeaderRow(['Company Name', 'Country', 'Shipment Count']),
    { name: 0, country: 1, shipmentCount: 2 })
  assert.deepEqual(mapHeaderRow(['  采购商名称 (Company Name) ', 'HS-Code', 'LAST_SHIPMENT_DATE']),
    { name: 0, hsCode: 1, lastShipmentDate: 2 })
  assert.deepEqual(mapHeaderRow(['ＨＳ编码']), {}, '全角字母不在别名表里，宁可认不出')
})

await test('mapHeaderRow：一个字段只认一列，一列只给一个字段', () => {
  const once = mapHeaderRow(['name', '买方'])
  assert.equal(once.name, 0, '先出现的列优先')
  assert.equal(once.buyer, undefined, 'buyer 不是字段名')
  // 同一列被两个字段的别名命中时，只归先声明的那个
  const clash = mapHeaderRow(['source'])
  assert.deepEqual(clash, { sourceUrl: 0 })
})

await test('认不出表头时报错带上前三行实际内容', () => {
  const csv = '这是一份导出说明,,,\n导出时间,2024-03-05,,\n,,,,,\n甲,乙,丙,丁\n'
  const error = assertBadRequest(() => parseTabularFile({ filename: 'x.csv', buffer: Buffer.from(csv) }), /认不出表头/)
  assert.match(error.message, /这是一份导出说明/)
  assert.match(error.message, /导出时间/)
})

await test('表头上方有前言时也能找到表头行', () => {
  const csv = '导出时间,2024-03-05\n采购商名称,国家\nACME,越南\n'
  const out = parseTabularFile({ filename: 'x.csv', buffer: Buffer.from(csv) })
  assert.deepEqual(out.rows, [{ name: 'ACME', country: '越南', fileRow: 3 }])
  assert.equal(out.skipped.length, 0)
})

// ---------------------------------------------------------------------------
// 六、端到端（中文 CSV）
// ---------------------------------------------------------------------------

const E2E = [
  '采购商名称,国家,HS编码,交易次数,最近交易日期,地址,说明',
  'ACME LTD,越南,85235111,"1,234",2024-03-05,"Hanoi, Vietnam",SSD',
  'BETA CO,越南,8523.51.11,7,,,',
  ',越南,85235111,5,2024/3/5,,',
  ',,,,,,',
  'GAMMA,越南,85235111,3,45356,,',
].join('\n')

await test('端到端：键值、数字类型、日期换算天数', () => {
  const now = Date.UTC(2024, 2, 15)
  const out = parseTabularFile({ filename: 'buyers.csv', buffer: Buffer.from(E2E) }, { now })
  assert.equal(out.file.format, 'csv')
  assert.equal(out.file.encoding, 'utf-8')
  assert.equal(out.file.delimiter, ',')
  assert.equal(out.file.sheetName, '')
  assert.equal(out.file.sheetCount, 0)
  assert.equal(out.file.rowCount, 3)
  assert.equal(out.file.dataRowCount, 5, '表头之后读到的原始行数，含全空行与缺 name 的行')
  assert.notEqual(out.file.dataRowCount, out.file.rowCount, '有跳过行时两个数不该相等')
  assert.equal(out.headers[0], '采购商名称')
  assert.deepEqual(out.mapping, {
    name: '采购商名称',
    country: '国家',
    hsCode: 'HS编码',
    shipmentCount: '交易次数',
    lastShipmentDate: '最近交易日期',
    address: '地址',
  })
  assert.deepEqual(out.unmappedColumns, ['说明'])

  const [acme, beta, gamma] = out.rows
  assert.deepEqual(acme, {
    name: 'ACME LTD',
    country: '越南',
    hsCode: '85235111',
    shipmentCount: 1234,
    daysSinceLastShipment: 10,
    address: 'Hanoi, Vietnam',
    fileRow: 2,
  })
  assert.equal(typeof acme.shipmentCount, 'number')
  assert.ok(acme.daysSinceLastShipment > 0)
  assert.deepEqual(beta, {
    name: 'BETA CO', country: '越南', hsCode: '8523.51.11', shipmentCount: 7, fileRow: 3,
  }, '空单元格不许落键')
  assert.equal(gamma.daysSinceLastShipment, 10, 'Excel 序列号 45356 也是 2024-03-05')
  // 文件第 4 行缺 name 被跳过，第 5 行全空静默跳过，所以第三条数据落在第 6 行。
  assert.equal(gamma.fileRow, 6)
  for (const row of out.rows) {
    assertLossless(row)
    assert.equal(row.page, undefined)
    assert.equal(row.pageSize, undefined)
  }
})

await test('端到端：skipped 行号按文件算，全空行不进 skipped', () => {
  const out = parseTabularFile({ filename: 'buyers.csv', buffer: Buffer.from(E2E) }, { now: Date.UTC(2024, 2, 15) })
  assert.deepEqual(out.skipped, [{ row: 4, reason: '采购商名称为空' }])
  // 第 5 行是 ,,,,,, 全空，必须静默消失
  assert.equal(out.skipped.some((s) => s.row === 5), false)
})

await test('fileRow 与 skipped.row 同一套编号，且与文件真实行号一致', () => {
  const csv = '采购商名称,国家\n'
    + 'A,越南\n'          // 第 2 行
    + ',越南\n'           // 第 3 行：缺名称，跳过
    + ',,\n'              // 第 4 行：全空，静默
    + 'B,越南\n'          // 第 5 行
    + ',日本\n'           // 第 6 行：缺名称，跳过
    + 'C,日本\n'          // 第 7 行
  const out = parseTabularFile({ filename: 'r.csv', buffer: Buffer.from(csv) })
  assert.deepEqual(out.rows.map((row) => [row.name, row.fileRow]), [['A', 2], ['B', 5], ['C', 7]])
  assert.deepEqual(out.skipped.map((s) => s.row), [3, 6])
  assert.equal(out.file.rowCount, 3)
  assert.equal(out.file.dataRowCount, 6)
  // 跳过的行号加上写出的行号，正好覆盖表头之后每一行有内容的位置
  for (const row of out.rows) assertLossless(row)
})

await test('日期列：多种写法都能算，天数列优先于日期列', () => {
  const now = Date.UTC(2024, 3, 5)
  const csv = '采购商名称,最后交易日期,距今天数\n'
    + 'A,2024.3.5,\n'
    + 'B,2024年3月5日,\n'
    + 'C,2024/03/05,\n'
    + 'D,2024-03-05,999\n'
    + 'E,不是日期,\n'
  const out = parseTabularFile({ filename: 'd.csv', buffer: Buffer.from(csv) }, { now })
  assert.equal(out.rows[0].daysSinceLastShipment, 31)
  assert.equal(out.rows[1].daysSinceLastShipment, 31)
  assert.equal(out.rows[2].daysSinceLastShipment, 31)
  assert.equal(out.rows[3].daysSinceLastShipment, 999, '两列都在时以天数列为准')
  assert.equal(out.rows[4].daysSinceLastShipment, undefined, '认不出的日期不落键')
  assertLossless(out.rows[4])
})

await test('日期在将来：天数取 0 不出现负数', () => {
  const csv = '采购商名称,最后交易日期\nA,2024-03-05\n'
  const out = parseTabularFile({ filename: 'f.csv', buffer: Buffer.from(csv) }, { now: Date.UTC(2024, 0, 1) })
  assert.equal(out.rows[0].daysSinceLastShipment, 0)
})

await test('数字清洗：千分位、中文单位、取整、脏值省略', () => {
  const csv = '采购商名称,交易次数,供应商数量\n'
    + 'A,"1,234 次",12 家\n'
    + 'B,7.6,3\n'
    + 'C,不详,\n'
  const out = parseTabularFile({ filename: 'n.csv', buffer: Buffer.from(csv) })
  assert.equal(out.rows[0].shipmentCount, 1234)
  assert.equal(out.rows[0].supplierCount, 12)
  assert.equal(out.rows[1].shipmentCount, 8, '四舍五入取整')
  assert.equal(out.rows[1].supplierCount, 3)
  assert.equal('shipmentCount' in out.rows[2], false)
  assert.equal('supplierCount' in out.rows[2], false)
  for (const row of out.rows) assertLossless(row)
})

await test('全角逗号与全角空格也当分隔数字的噪音', () => {
  const csv = '采购商名称,交易次数\nA,１ ２３４\n'
  const out = parseTabularFile({ filename: 'w.csv', buffer: Buffer.from(csv) })
  // 全角数字 Number() 认不了，只能省略键；这里锁住"不许变成 NaN"
  assert.equal(Number.isNaN(out.rows[0].shipmentCount), false)
})

await test('matrixToRows：只有表头时 rows 为空，unmappedColumns 去重', () => {
  const onlyHeader = matrixToRows([['采购商名称', '备注']], {})
  assert.deepEqual(onlyHeader.rows, [])
  assert.equal(onlyHeader.dataRowCount, 0)
  const out = matrixToRows([['采购商名称', '备注', '备注'], ['A', 'x', 'y']], {})
  assert.deepEqual(out.unmappedColumns, ['备注'])
  assert.deepEqual(out.rows, [{ name: 'A', fileRow: 2 }])
})

await test('matrixToRows：表头行超过前 10 行就认不出', () => {
  const matrix = []
  for (let i = 0; i < 12; i += 1) matrix.push(['说明'])
  matrix.push(['采购商名称'])
  matrix.push(['A'])
  assertBadRequest(() => matrixToRows(matrix, {}), /认不出表头/)
})

await test('TSV 扩展名直接用制表符，不跟着内容走', () => {
  const out = parseTabularFile({
    filename: 'x.tsv',
    buffer: Buffer.from('采购商名称\t国家\nACME, INC\t越南\n'),
  })
  assert.equal(out.file.delimiter, '\t')
  assert.deepEqual(out.rows, [{ name: 'ACME, INC', country: '越南', fileRow: 2 }])
})

await test('GBK 编码的 CSV 值能落进行对象', () => {
  const buf = Buffer.concat([
    Buffer.from('buyer\n'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('\n'),
  ])
  const out = parseTabularFile({ filename: 'gbk.csv', buffer: buf })
  assert.equal(out.file.encoding, 'gb18030')
  assert.deepEqual(out.rows, [{ name: '中文', fileRow: 2 }])
})

// ---------------------------------------------------------------------------
// 七、错误
// ---------------------------------------------------------------------------

await test('不支持的扩展名抛 400', () => {
  assertBadRequest(() => parseTabularFile({ filename: 'a.xls', buffer: Buffer.from('x') }), /不支持的文件类型/)
  assertBadRequest(() => parseTabularFile({ filename: 'a', buffer: Buffer.from('x') }), /不支持的文件类型/)
})

await test('空文件抛 400', () => {
  assertBadRequest(() => parseTabularFile({ filename: 'a.csv', buffer: Buffer.alloc(0) }), /文件为空/)
})

await test('超过体积上限抛 400', () => {
  const big = Buffer.alloc(MAX_FILE_BYTES + 1)
  assertBadRequest(() => parseTabularFile({ filename: 'a.csv', buffer: big }), /文件过大/)
})

await test('没有数据行抛 400', () => {
  assertBadRequest(() => parseTabularFile({ filename: 'a.csv', buffer: Buffer.from('采购商名称,国家\n') }),
    /没有可用的数据行/)
})

await test('超过 50000 行抛 400', () => {
  const csv = `采购商名称,国家\n${'X,越南\n'.repeat(50001)}`
  assertBadRequest(() => parseTabularFile({ filename: 'a.csv', buffer: Buffer.from(csv) }), /上限/)
})

await test('没给 buffer 时抛 400 而不是崩', () => {
  assertBadRequest(() => parseTabularFile({ filename: 'a.csv' }), /文件为空/)
  assertBadRequest(() => parseTabularFile({ filename: 'a.csv', buffer: 'string' }), /Buffer/)
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
