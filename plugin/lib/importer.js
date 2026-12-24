// 手工导出的表格 → importRows 能吃的原始行。
//
// 为什么自己写解析：插件不许加依赖，所以 CSV 手写 RFC 4180 状态机，
// xlsx 用 node:zlib 手解 ZIP 再读 SpreadsheetML。
// 为什么空值不落键：service.importRows 用 `row.address || ''` 这类写法取值，
// 空串会被当成"这次确实给了值"写进账户，缺键才是"这次没给"。
import { inflateRawSync } from 'node:zlib'
import { basename, extname } from 'node:path'

// 为什么是 5MB 而不是更大：文件要 base64 后塞进 JSON 请求体，Host 侧 readBody 上限是 8MB，
// base64 放大 4/3，5MB 约 6.7MB，留给 JSON 外壳和其它参数还有余量。
// 定得更大就会先被请求体那一层拒掉，报错和文件解析无关，用户看不出原因。
export const MAX_FILE_BYTES = 5 * 1024 * 1024
export const SUPPORTED_EXTENSIONS = ['.csv', '.tsv', '.txt', '.xlsx']

// 50000 行是手工导出的上限量级；再多该走采集接口，硬导进来只会把内存拖死。
const MAX_ROWS = 50000
// 表头上方常带导出时间、筛选条件之类的前言，只往前找 10 行，找太远会把数据行误当表头。
const HEADER_SCAN_ROWS = 10
// 嗅探只用开头一段：整文件解析四遍不值当。
const SNIFF_CHARS = 64 * 1024
const DAY_MS = 86400000
// Excel 日期序列号的合理区间（约 1954-09 至 2119-01）。区间外的整数多半是数量或金额，
// 当日期换算会得到几千天以外的天数。
const EXCEL_SERIAL_MIN = 20000
const EXCEL_SERIAL_MAX = 80000
const EXCEL_SERIAL_EPOCH = 25569
const DELIMITERS = [',', ';', '\t', '|']

function badRequest(message) {
  const error = new Error(message)
  error.status = 400
  return error
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  if (value == null) return Buffer.alloc(0)
  throw badRequest('文件内容必须是二进制 Buffer')
}

// ---------- 表头别名 ----------

// 先剥括号说明再删符号：`采购商名称(Company Name)` 若保留括号内容，
// 归一化后是 `采购商名称companyname`，谁也认不出。
function normalizeHeader(text) {
  let value = String(text ?? '')
  // 嵌套括号一次删不干净，`（合计(小计)）` 要反复剥。
  for (let i = 0; i < 3; i += 1) {
    const next = value.replace(/\([^()]*\)/g, '').replace(/（[^（）]*）/g, '')
    if (next === value) break
    value = next
  }
  return value.toLowerCase().replace(/[\s\u3000]+/g, '').replace(/[_\-.\u00b7()（）:：*/\\]/g, '')
}

const RAW_ALIASES = {
  name: [
    '采购商名称', '采购商名', '采购商', '公司名称', '企业名称', '公司名', '买方', '买家',
    '进口商', '进口商名称', '客户名称', '收货人',
    'importer', 'importername', 'buyer', 'buyername', 'company', 'companyname', 'name', 'consignee',
  ],
  domain: ['域名', '公司域名', 'domain', 'webdomain'],
  website: ['网址', '官网', '网站', '公司网址', '公司网站', '网站地址', '主页', 'website', 'web', 'url', 'homepage'],
  country: ['国家', '目的国', '进口国', '国家地区', '进口国家', 'country', 'countryname', 'destinationcountry'],
  hsCode: ['hs编码', 'hs', 'hscode', '海关编码', '商品编码', '商品海关编码', '税则号', '税则号列'],
  description: ['商品描述', '产品描述', '品名', '商品名称', '描述', 'description', 'product', 'productdescription', 'goods', 'goodsdescription'],
  address: ['地址', '公司地址', '详细地址', '注册地址', 'address', 'companyaddress', 'addr'],
  shipmentCount: [
    '交易次数', '进口次数', '记录数', '提单数', '货运次数', '交易笔数', '进口记录数',
    'shipmentcount', 'shipments', 'trades', 'tradecount', 'records', 'totalshipments', 'count',
  ],
  daysSinceLastShipment: ['距今天数', '最近交易距今天数', '未交易天数', 'dayssincelastshipment', 'dayssincelastimport', 'daystolastshipment'],
  supplierCount: ['供应商数量', '供应商数', '供应商个数', 'suppliercount', 'suppliers', 'supplierqty'],
  sourceUrl: ['详情链接', '来源', '来源链接', '记录链接', '数据来源', '详情url', 'sourceurl', 'source', 'sourcelink', 'detailurl', 'link'],
  lastShipmentDate: [
    '最后交易日期', '最近交易日期', '最近进口日期', '最后进口日期', '最近一次交易日期',
    'lastshipmentdate', 'lastimportdate', 'lastdate',
  ],
}

// 别名也归一化后入表：表头归一化会删空格和连字符，别名不跟着删就对不上。
export const HEADER_ALIASES = Object.freeze(Object.fromEntries(
  Object.entries(RAW_ALIASES).map(([field, list]) => [
    field,
    Object.freeze([...new Set(list.map(normalizeHeader).filter(Boolean))]),
  ]),
))
const FIELDS = Object.keys(HEADER_ALIASES)
const TEXT_FIELDS = ['domain', 'website', 'country', 'hsCode', 'description', 'address']

// ---------- 编码 ----------

export function decodeBytes(buffer) {
  const buf = toBuffer(buffer)
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(buf.subarray(3)), encoding: 'utf-8-bom' }
  }
  if (buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff))) {
    throw badRequest('文件是 UTF-16 编码，暂不支持；请用 Excel 或记事本另存为 UTF-8 后重试')
  }
  // 严格解码：一个非法字节就抛，中文 Windows 导出的 GBK 文件才会落到下面的分支。
  // 不用"替换字符很多"这种启发式，短文件里可能一个坏字节都没有。
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' }
  } catch {
    try {
      return { text: new TextDecoder('gb18030').decode(buf), encoding: 'gb18030' }
    } catch {
      throw badRequest('文件编码无法识别；请另存为 UTF-8 编码的 CSV 后重试')
    }
  }
}

// ---------- CSV ----------

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

// 换行同时认 \r\n、\n、\r：三种混用的文件在导出工具里很常见。
// 末尾有无换行都要收尾，否则最后一行会被静默丢掉。
function parseCsvRows(text, delimiter, enforceLimit = true) {
  const src = stripBom(String(text ?? ''))
  const rows = []
  const tooMany = () => badRequest(`文件行数超过上限 ${MAX_ROWS} 行；请按时间或国家拆成多个文件分批导入`)
  let row = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]
    if (inQuotes) {
      if (ch !== '"') field += ch
      else if (src[i + 1] === '"') { field += '"'; i += 1 }
      else inQuotes = false
      continue
    }
    if (ch === '"') inQuotes = true
    else if (ch === delimiter) { row.push(field); field = '' }
    else if (ch === '\r' || ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      if (ch === '\r' && src[i + 1] === '\n') i += 1
      if (enforceLimit && rows.length > MAX_ROWS) throw tooMany()
    } else field += ch
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  if (enforceLimit && rows.length > MAX_ROWS) throw tooMany()
  return rows
}

// 打分：出现最多的字段数 × 该字段数的行占比。
// 为什么乘行占比：`1,234` 这类千分位会让逗号在个别行多切一刀，
// 只看总字段数会把分号文件判成逗号文件；看"大多数行都是几列"才稳。同分按 DELIMITERS 顺序取先者。
export function sniffDelimiter(text) {
  let sample = String(text ?? '')
  if (sample.length > SNIFF_CHARS) {
    sample = sample.slice(0, SNIFF_CHARS)
    // 在最后一个换行处截断，免得把一个带引号的字段切成两半。
    const cut = sample.lastIndexOf('\n')
    if (cut > 0) sample = sample.slice(0, cut)
  }
  sample = stripBom(sample)
  let best = DELIMITERS[0]
  let bestScore = -1
  for (const delimiter of DELIMITERS) {
    const rows = parseCsvRows(sample, delimiter, false)
    if (rows.length === 0) continue
    const counts = new Map()
    for (const row of rows) counts.set(row.length, (counts.get(row.length) || 0) + 1)
    let modeFields = 0
    let modeRows = 0
    for (const [fields, rowCount] of counts) {
      // 行数相同时取列数多的那个：判错的分隔符通常把整行留成 1 列。
      if (rowCount > modeRows || (rowCount === modeRows && fields > modeFields)) {
        modeFields = fields
        modeRows = rowCount
      }
    }
    const score = modeFields * (modeRows / rows.length)
    if (score > bestScore) { bestScore = score; best = delimiter }
  }
  return best
}

export function parseCsv(text) {
  const delimiter = sniffDelimiter(text)
  return { rows: parseCsvRows(text, delimiter, true), delimiter }
}

// ---------- ZIP（只读，够读 xlsx 就好） ----------

function xlsxBroken(detail) {
  return badRequest(`xlsx 文件结构损坏，无法解析${detail ? `：${detail}` : ''}；请在 Excel 里重新另存为 .xlsx`)
}

function readZip(buffer) {
  try {
    return readZipInner(buffer)
  } catch (error) {
    if (error && error.status === 400) throw error
    throw xlsxBroken()
  }
}

// 条目压缩方式 0 直接切片，8 用 inflateRaw；zip64 与加密都在这里就挡掉，
// 因为后面按 32 位偏移读数据，zip64 会让偏移全是 0xFFFFFFFF。
function readZipInner(buffer) {
  if (buffer.length < 22) throw xlsxBroken('文件太短，不像 ZIP 容器')
  let eocd = -1
  const floor = Math.max(0, buffer.length - 22 - 65535)
  for (let i = buffer.length - 22; i >= floor; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw xlsxBroken('找不到 ZIP 结尾记录')
  const entryCount = buffer.readUInt16LE(eocd + 10)
  const cdOffset = buffer.readUInt32LE(eocd + 16)
  if (entryCount === 0xffff || cdOffset === 0xffffffff) {
    throw badRequest('xlsx 使用了 zip64 格式，暂不支持；请另存为普通 .xlsx')
  }
  if (cdOffset >= buffer.length) throw xlsxBroken('中央目录偏移越界')

  const entries = new Map()
  let p = cdOffset
  for (let n = 0; n < entryCount; n += 1) {
    if (p + 46 > buffer.length) throw xlsxBroken('中央目录条目被截断')
    if (buffer.readUInt32LE(p) !== 0x02014b50) throw xlsxBroken('中央目录签名不对')
    const flags = buffer.readUInt16LE(p + 8)
    const method = buffer.readUInt16LE(p + 10)
    const compSize = buffer.readUInt32LE(p + 20)
    const nameLen = buffer.readUInt16LE(p + 28)
    const extraLen = buffer.readUInt16LE(p + 30)
    const commentLen = buffer.readUInt16LE(p + 32)
    const localOffset = buffer.readUInt32LE(p + 42)
    if (p + 46 + nameLen > buffer.length) throw xlsxBroken('中央目录条目名被截断')
    const name = buffer.toString('utf8', p + 46, p + 46 + nameLen)
    if (flags & 0x1) throw badRequest('xlsx 已加密，暂不支持；请在 Excel 里去掉密码后另存')
    if (compSize === 0xffffffff || localOffset === 0xffffffff) {
      throw badRequest('xlsx 使用了 zip64 格式，暂不支持；请另存为普通 .xlsx')
    }
    if (localOffset + 30 > buffer.length) throw xlsxBroken('本地头偏移越界')
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw xlsxBroken('本地头签名不对')
    // 数据起点必须按本地头重算：extra 长度在中央目录和本地头里可以不一样。
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28)
    if (dataStart + compSize > buffer.length) throw xlsxBroken('条目数据被截断')
    entries.set(name, { method, compSize, dataStart })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function readEntryText(buffer, entries, name) {
  const entry = entries.get(name)
  if (!entry) return null
  const raw = buffer.subarray(entry.dataStart, entry.dataStart + entry.compSize)
  if (entry.method === 0) return raw.toString('utf8')
  if (entry.method === 8) return inflateRawSync(raw).toString('utf8')
  throw badRequest(`xlsx 里的 ZIP 压缩方式 ${entry.method} 暂不支持；请另存为普通 .xlsx`)
}

// ---------- SpreadsheetML ----------

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decodeEntities(text) {
  return String(text ?? '').replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] !== '#') {
      const named = NAMED_ENTITIES[body]
      return named === undefined ? whole : named
    }
    const code = body[1] === 'x' || body[1] === 'X'
      ? Number.parseInt(body.slice(2), 16)
      : Number.parseInt(body.slice(1), 10)
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole
    return String.fromCodePoint(code)
  })
}

function parseAttrs(source) {
  const attrs = {}
  const re = /([\w:.-]+)\s*=\s*"([^"]*)"/g
  let match = re.exec(source)
  while (match) {
    attrs[match[1]] = decodeEntities(match[2])
    match = re.exec(source)
  }
  return attrs
}

function eachTag(xml, tag, visit) {
  const re = new RegExp(`<${tag}\\b([^>]*)>`, 'g')
  let match = re.exec(xml)
  while (match) {
    visit(parseAttrs(match[1]))
    match = re.exec(xml)
  }
}

// 一个 <si> / <is> 里的文本：所有 <t> 拼接，先剥 rPh——注音里也有 <t>，混进去就成了乱码。
function runsText(xml) {
  const clean = String(xml ?? '').replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')
  let out = ''
  const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g
  let match = re.exec(clean)
  while (match) {
    out += match[1]
    match = re.exec(clean)
  }
  return decodeEntities(out)
}

function parseSharedStrings(xml) {
  const list = []
  if (!xml) return list
  const re = /<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g
  let match = re.exec(xml)
  while (match) {
    list.push(match[1] === undefined ? '' : runsText(match[1]))
    match = re.exec(xml)
  }
  return list
}

function columnIndex(letters) {
  let index = 0
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64)
  return index - 1
}

function cellValue(attrs, body, sharedStrings) {
  const type = attrs.t || ''
  if (type === 'inlineStr') return runsText(body)
  const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body)
  const raw = vMatch ? decodeEntities(vMatch[1]) : ''
  if (type === 's') {
    const index = Number(raw)
    return Number.isInteger(index) && sharedStrings[index] !== undefined ? sharedStrings[index] : ''
  }
  if (type === 'b') return raw === '1' ? 'TRUE' : raw === '0' ? 'FALSE' : raw
  // 无 t 是数字；t="str" 是公式结果；t="e" 是错误值。都按文本收，数字换算交给值清洗。
  return raw
}

// 行号跳太远时不再补空行：为对齐行号补一百万行空数组不值当。
const MAX_ROW_GAP = 5000

function parseSheet(xml, sharedStrings) {
  const rows = []
  let rowIndex = -1
  let width = 0
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g
  let rowMatch = rowRe.exec(xml)
  while (rowMatch) {
    const declared = Number(parseAttrs(rowMatch[1]).r)
    rowIndex = Number.isInteger(declared) && declared > 0 ? declared - 1 : rowIndex + 1
    // 行号空缺要补空行，否则 matrix 下标与文件行号错位，skipped 里的行号就不对了。
    if (rowIndex > rows.length && rowIndex - rows.length <= MAX_ROW_GAP) {
      while (rows.length < rowIndex) rows.push([])
    }
    // 行号回退或重复时不覆盖已有行，宁可错位也不能丢数据。
    if (rowIndex < rows.length) rowIndex = rows.length
    const cells = []
    let col = -1
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cellMatch = cellRe.exec(rowMatch[2] || '')
    while (cellMatch) {
      const cellAttrs = parseAttrs(cellMatch[1])
      const ref = /^([A-Z]+)(\d+)?$/.exec(cellAttrs.r || '')
      col = ref ? columnIndex(ref[1]) : col + 1
      // 中间缺的单元格补空串：不补的话 D 列会被当成第 3 列，整行错位。
      while (cells.length < col) cells.push('')
      cells[col] = cellValue(cellAttrs, cellMatch[2] || '', sharedStrings)
      if (cells.length > width) width = cells.length
      cellMatch = cellRe.exec(rowMatch[2] || '')
    }
    rows[rowIndex] = cells
    rowMatch = rowRe.exec(xml)
  }
  // 缺列按整表最大列数补齐；号码跳变留下的空洞按空行处理，否则下游读到 undefined。
  for (let i = 0; i < rows.length; i += 1) {
    if (!Array.isArray(rows[i])) rows[i] = []
    while (rows[i].length < width) rows[i].push('')
  }
  return rows
}

// rels 里的 Target 可能是 `worksheets/sheet1.xml`、`/xl/worksheets/sheet1.xml` 或带 `../`。
function resolveZipPath(target) {
  const path = String(target || '').replace(/\\/g, '/')
  if (!path) return ''
  const parts = path.startsWith('/') ? path.slice(1).split('/') : `xl/${path}`.split('/')
  const out = []
  for (const part of parts) {
    if (part === '..') out.pop()
    else if (part && part !== '.') out.push(part)
  }
  return out.join('/')
}

function sheetList(sheets) {
  return sheets.map((sheet) => `「${sheet.name}」`).join('、')
}

export function parseXlsx(buffer, options = {}) {
  const buf = toBuffer(buffer)
  if (buf.length === 0) throw badRequest('xlsx 文件为空，没有可解析的内容')
  const entries = readZip(buf)
  const workbookXml = readEntryText(buf, entries, 'xl/workbook.xml')
  if (!workbookXml) throw xlsxBroken('缺少 xl/workbook.xml')
  const sharedStrings = parseSharedStrings(readEntryText(buf, entries, 'xl/sharedStrings.xml'))

  const rels = new Map()
  eachTag(readEntryText(buf, entries, 'xl/_rels/workbook.xml.rels') || '', 'Relationship',
    (attrs) => { if (attrs.Id && attrs.Target) rels.set(attrs.Id, attrs.Target) })
  const defs = []
  eachTag(workbookXml, 'sheet', (attrs) => {
    if (attrs.name) defs.push({ name: attrs.name, state: attrs.state || 'visible', rid: attrs['r:id'] || '' })
  })
  if (defs.length === 0) throw xlsxBroken('workbook.xml 里没有任何工作表')

  const sheets = defs.map((def, i) => {
    // rels 缺失或断了就按 sheetN.xml 的数字序列猜，这是 Excel 写文件的固定顺序。
    const path = def.rid && rels.has(def.rid) ? resolveZipPath(rels.get(def.rid)) : `xl/worksheets/sheet${i + 1}.xml`
    const xml = readEntryText(buf, entries, path)
    return { name: def.name, state: def.state, rows: xml ? parseSheet(xml, sharedStrings) : [] }
  })

  const wanted = options.sheet
  let picked = null
  if (wanted === undefined || wanted === null || wanted === 'first-visible') {
    // 隐藏表常是说明页或透视缓存，默认跳过。
    picked = sheets.find((sheet) => sheet.state !== 'hidden' && sheet.state !== 'veryHidden') || sheets[0]
  } else if (typeof wanted === 'number') {
    if (!Number.isInteger(wanted) || wanted < 0 || wanted >= sheets.length) {
      throw badRequest(`工作表下标 ${wanted} 超出范围；这个文件有 ${sheets.length} 张表：${sheetList(sheets)}`)
    }
    picked = sheets[wanted]
  } else {
    picked = sheets.find((sheet) => sheet.name === String(wanted)) || null
    if (!picked) throw badRequest(`找不到工作表「${wanted}」；这个文件里的表是：${sheetList(sheets)}`)
  }
  if (!picked || picked.rows.length === 0) {
    throw badRequest(`工作表「${picked ? picked.name : ''}」是空的，没有数据行`)
  }
  return { sheets: sheets.map(({ name, rows }) => ({ name, rows })), sheetName: picked.name }
}

// ---------- 值清洗 ----------

// 数字字段去千分位/空格/尾部中文单位后再取整；取不出有限数就当没给。
function toCount(value) {
  let text = String(value ?? '').replace(/[,\uff0c\s\u3000]/g, '').replace(/[次笔天家个条票台]+$/, '')
  if (text === '' || text === '-' || text === '—') return undefined
  const number = Number(text)
  if (!Number.isFinite(number)) return undefined
  // -0 经 JSON 往返会变成 0，deepEqual 判不等，统一折成 0。
  const rounded = Math.round(number)
  return rounded === 0 ? 0 : rounded
}

const DATE_RE = /^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:[ T][\d:.]*)?$/

// 返回 UTC 毫秒；认不出返回 undefined。
function parseDateValue(value) {
  const text = String(value ?? '').trim()
  if (!text) return undefined
  const match = DATE_RE.exec(text)
  if (match) {
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
    if (month < 1 || month > 12 || day < 1 || day > 31) return undefined
    return Date.UTC(year, month - 1, day)
  }
  // Excel 里日期常被存成序列号：只认区间内的整数，避免把数量当日期。
  if (/^\d+$/.test(text)) {
    const serial = Number(text)
    if (serial <= EXCEL_SERIAL_MIN || serial >= EXCEL_SERIAL_MAX) return undefined
    return (serial - EXCEL_SERIAL_EPOCH) * DAY_MS
  }
  return undefined
}

// ---------- 表头 → 行 ----------

export function mapHeaderRow(headerRow) {
  const cells = Array.isArray(headerRow) ? headerRow : []
  const mapping = {}
  const claimed = new Set()
  for (let i = 0; i < cells.length; i += 1) {
    const header = normalizeHeader(cells[i])
    if (!header || claimed.has(i)) continue
    // 字段按别名表声明顺序试、列按从左到右扫：先出现的列先认领，一列只给一个字段。
    for (const field of FIELDS) {
      if (mapping[field] !== undefined) continue
      if (HEADER_ALIASES[field].includes(header)) {
        mapping[field] = i
        claimed.add(i)
        break
      }
    }
  }
  return mapping
}

function previewMatrix(matrix) {
  return matrix.slice(0, 3).map((row, index) => {
    const text = (Array.isArray(row) ? row : [])
      .map((cell) => String(cell ?? '').trim()).filter(Boolean).join(' | ')
    return `第 ${index + 1} 行为「${text}」`
  }).join('；')
}

export function matrixToRows(matrix, options = {}) {
  const grid = Array.isArray(matrix) ? matrix : []
  const now = Number.isFinite(options.now) ? options.now : Date.now()

  // 表头 = 前 10 行里第一行能认出至少一个字段的行。
  let headerIndex = -1
  let headerMapping = null
  for (let i = 0; i < Math.min(grid.length, HEADER_SCAN_ROWS); i += 1) {
    const mapping = mapHeaderRow(grid[i])
    if (Object.keys(mapping).length > 0) { headerIndex = i; headerMapping = mapping; break }
  }
  if (headerIndex < 0) {
    throw badRequest(`认不出表头：${previewMatrix(grid) || '（文件里没有内容）'}。`
      + '请把列名改成「采购商名称」「国家」「HS编码」这类标准名称后重试')
  }
  if (grid.length - headerIndex - 1 > MAX_ROWS) {
    throw badRequest(`数据行超过上限 ${MAX_ROWS} 行；请按时间或国家拆成多个文件分批导入`)
  }

  const headerRow = Array.isArray(grid[headerIndex]) ? grid[headerIndex] : []
  const headers = headerRow.map((cell) => String(cell ?? '').trim())
  const claimedColumns = new Set(Object.values(headerMapping))
  const unmappedColumns = []
  for (let i = 0; i < headers.length; i += 1) {
    if (headers[i] && !claimedColumns.has(i) && !unmappedColumns.includes(headers[i])) {
      unmappedColumns.push(headers[i])
    }
  }
  // 对外的 mapping 用原始表头文本：用户要对着自己那张 Excel 改列名，列下标是内部事。
  const mapping = {}
  for (const [field, index] of Object.entries(headerMapping)) {
    mapping[field] = headers[index] === undefined ? '' : headers[index]
  }

  const rows = []
  const skipped = []
  // 表头之后读到的原始行数，含全空行与缺 name 的行：和 rows.length 的差额就是没写出去的量。
  const dataRowCount = Math.max(0, grid.length - headerIndex - 1)
  for (let r = headerIndex + 1; r < grid.length; r += 1) {
    const source = Array.isArray(grid[r]) ? grid[r] : []
    const cells = {}
    let hasContent = false
    for (const [field, index] of Object.entries(headerMapping)) {
      cells[field] = String(source[index] ?? '').trim()
      if (cells[field] !== '') hasContent = true
    }
    // 全空行是导出工具刷出来的空壳，不是用户录错的行，记进 skipped 只是噪音。
    if (!hasContent) continue

    const out = {}
    if (cells.name) out.name = cells.name
    for (const field of TEXT_FIELDS) if (cells[field]) out[field] = cells[field]
    const shipmentCount = toCount(cells.shipmentCount)
    if (shipmentCount !== undefined) out.shipmentCount = shipmentCount
    // 天数列优先于日期列：两列口径可能不同，混用会让同一账户前后矛盾。
    let days = toCount(cells.daysSinceLastShipment)
    if (days === undefined) {
      const dateMs = parseDateValue(cells.lastShipmentDate)
      if (dateMs !== undefined) days = Math.max(0, Math.round((now - dateMs) / DAY_MS))
    }
    if (days !== undefined) out.daysSinceLastShipment = days
    const supplierCount = toCount(cells.supplierCount)
    if (supplierCount !== undefined) out.supplierCount = supplierCount
    if (cells.sourceUrl) out.sourceUrl = cells.sourceUrl

    if (!out.name) {
      // 行号按文件算：表头第 1 行，第一条数据第 2 行，用户照着 Excel 的行号就能找到。
      skipped.push({ row: r + 1, reason: '采购商名称为空' })
      continue
    }
    // fileRow 与 skipped.row 同一套编号：导入后要能把账户回溯到「哪个文件的第几行」。
    // importRows 只认自己认识的键，多这一个字段不会污染账户。
    out.fileRow = r + 1
    rows.push(out)
  }
  return { headers, mapping, unmappedColumns, rows, skipped, dataRowCount }
}

// ---------- 入口 ----------

function buildResult(name, buf, format, encoding, delimiter, sheetName, sheetCount, result) {
  return {
    file: {
      name, format, bytes: buf.length, encoding, delimiter, sheetName, sheetCount,
      rowCount: result.rows.length,
      dataRowCount: result.dataRowCount,
    },
    headers: result.headers,
    mapping: result.mapping,
    unmappedColumns: result.unmappedColumns,
    rows: result.rows,
    skipped: result.skipped,
  }
}

function skipHint(skipped) {
  return skipped.length > 0 ? `（${skipped.length} 行因采购商名称为空被跳过）` : ''
}

export function parseTabularFile(input = {}, options = {}) {
  const name = basename(String((input && input.filename) || ''))
  const buf = toBuffer(input && input.buffer)
  // 体积检查放最前：后面的解码会按数倍体积分配字符串。
  if (buf.length > MAX_FILE_BYTES) {
    throw badRequest(`文件过大：${(buf.length / 1048576).toFixed(1)} MB，上限 ${MAX_FILE_BYTES / 1048576} MB；请拆分后分批导入`)
  }
  if (buf.length === 0) throw badRequest('文件为空，没有可解析的内容')
  const ext = extname(name).toLowerCase()
  if (!SUPPORTED_EXTENSIONS.includes(ext)) {
    throw badRequest(`不支持的文件类型 ${ext || '（无扩展名）'}，只支持 ${SUPPORTED_EXTENSIONS.join(' ')}；请另存为 .xlsx 或 .csv 后重试`)
  }
  const now = Number.isFinite(options.now) ? options.now : Date.now()

  if (ext === '.xlsx') {
    const parsed = parseXlsx(buf, options)
    const sheet = parsed.sheets.find((item) => item.name === parsed.sheetName) || { rows: [] }
    const result = matrixToRows(sheet.rows, { now })
    if (result.rows.length === 0) {
      throw badRequest(`工作表「${parsed.sheetName}」里没有可用的数据行${skipHint(result.skipped)}`)
    }
    return buildResult(name, buf, 'xlsx', 'utf-8', '', parsed.sheetName, parsed.sheets.length, result)
  }

  const { text, encoding } = decodeBytes(buf)
  // .tsv 的扩展名已经声明了制表符，再嗅探会被内容里的逗号带偏。
  const { rows: grid, delimiter } = ext === '.tsv'
    ? { rows: parseCsvRows(text, '\t', true), delimiter: '\t' }
    : parseCsv(text)
  const result = matrixToRows(grid, { now })
  if (result.rows.length === 0) throw badRequest(`文件里没有可用的数据行${skipHint(result.skipped)}`)
  return buildResult(name, buf, 'csv', encoding, delimiter, '', 0, result)
}
