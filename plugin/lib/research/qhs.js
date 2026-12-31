// 环球搜（HQS）客户端与联系人映射。
//
// 本模块做两件事：
//   1. 把慧思站点的四个 POST 接口包成带鉴权、限速、超时、错误归一化的客户端。
//   2. 把 HQS_CompanyBaseInfo 的 data 映射成 trade_lead_upsert_contact 的入参。
//
// 下面三条实测事实决定了实现方式：
//   1. posts.items[].url 恒为字面量 ***，服务端脱敏。映射时 linkedin 必须置空。
//   2. posts 单次最多 200 行，翻页参数全部无效。行数到 200 时在 warnings 里记一条。
//   3. officialcontacts.persons 多数只有 st_mail，没有姓名。映射时不编造姓名。
//
// 网络访问只经注入的 fetchImpl。模块内不调用全局 fetch 拉数据，测试传假实现即可离线。

import { normalizeDomain } from '../model.js'

export const QHS_BASE_URL = 'https://g6.globalwits.cn/api'
/** token 过期时接口返回的业务码。 */
export const QHS_RELOGIN_CODE = 50018
/**
 * 表示成功的业务码。
 * 2026-12-23 实测：成功回包是 code 20000（msg 为 null），不是 0 也不是 200。
 * 早期按 0/200 判定，真实调用会把每次成功都当成失败，离线测试用假数据所以没暴露。
 * 0 与 200 保留兼容，老接口和测试桩用它们。
 */
export const QHS_SUCCESS_CODES = new Set([20000, 200, 0])
/** posts 单次返回行数上限。到达即视为被截断。 */
export const QHS_POSTS_CAP = 200
/** posts.items[].url 的脱敏占位值。 */
export const QHS_MASKED_URL = '***'
/** 联系人来源渠道的可信度排序，合并时取排名高的那个。 */
const CHANNEL_RANK = { linkedin_person: 3, official_site: 2, google_search: 1 }

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function cleanText(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

function errorMessage(error) {
  if (!error) return '未知错误'
  const text = typeof error.message === 'string' ? error.message : String(error)
  return cleanText(text) || '未知错误'
}

/** 从 "地址^标记" 这类字段里取第一段。ep1 / ep2 都是这个格式。 */
function firstSegment(value) {
  const text = cleanText(value)
  if (!text) return ''
  const index = text.indexOf('^')
  return (index >= 0 ? text.slice(0, index) : text).trim()
}

/**
 * 收集邮箱：含 @ 且不含空白保留，统一小写，按首次出现顺序去重。
 * 不校验域名能不能解析，域名后面还有 service 层的邮箱分类。
 */
function collectEmails(values) {
  const seen = new Set()
  const emails = []
  for (const value of values) {
    const text = cleanText(value).toLowerCase()
    if (!text || !text.includes('@') || /\s/.test(text)) continue
    if (seen.has(text)) continue
    seen.add(text)
    emails.push(text)
  }
  return emails
}

/**
 * 把接口导出的纯文本拆成邮箱列表。
 * 按行拆，逐行 trim 后小写，过滤不含 @ 的行，去重。
 */
export function parseEmailList(text) {
  const seen = new Set()
  const emails = []
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const value = line.trim().toLowerCase()
    if (!value || !value.includes('@') || /\s/.test(value)) continue
    if (seen.has(value)) continue
    seen.add(value)
    emails.push(value)
  }
  return emails
}

/** posts.items[].url 只有真的是链接时才保留。脱敏占位符一律当没有。 */
function linkedinFromUrl(value) {
  const text = cleanText(value)
  if (!text || text.includes(QHS_MASKED_URL)) return ''
  return /^https?:\/\//i.test(text) ? text : ''
}

// ---------------------------------------------------------------------------
// JWT 解析
// ---------------------------------------------------------------------------

/** base64url 片段解码成 UTF-8 文本，失败返回空串。 */
function decodeSegment(segment) {
  const text = cleanText(segment)
  if (!text) return ''
  try {
    const normalized = text.replace(/-/g, '+').replace(/_/g, '/')
    return Buffer.from(normalized, 'base64').toString('utf8')
  } catch {
    return ''
  }
}

/** 解 JWT 的第 index 段，必须能解出 JSON 对象。 */
function decodeJsonSegment(token, index) {
  const parts = String(token ?? '').split('.')
  if (parts.length !== 3) return null
  const text = decodeSegment(parts[index])
  if (!text) return null
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/** 去掉引号与 Bearer 前缀。可能叠了多层，循环剥到不再变化为止。 */
function stripWrappers(text) {
  let value = cleanText(text)
  for (let i = 0; i < 4; i += 1) {
    const before = value
    if (value.length >= 2) {
      const first = value[0]
      const last = value[value.length - 1]
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        value = value.slice(1, -1).trim()
      }
    }
    if (/^bearer\s+/i.test(value)) value = value.replace(/^bearer\s+/i, '').trim()
    if (value === before) break
  }
  return value
}

const TOKEN_KEYS = ['Admin-Token', 'admin-token', 'adminToken', 'token', 'Authorization', 'authorization', 'value']

/** 从 JSON 文本或对象里挑出 token 字段。 */
function tokenFromJson(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of TOKEN_KEYS) {
      const found = value[key]
      if (typeof found === 'string' && cleanText(found)) return cleanText(found)
    }
    return ''
  }
  const match = /"(?:Admin-Token|admin-token|adminToken|token|Authorization|authorization)"\s*:\s*"([^"]+)"/.exec(cleanText(value))
  if (match) return cleanText(match[1])
  return ''
}

/**
 * 从各种形式的输入里提取 JWT。
 * 支持纯 token、sessionStorage 导出的 JSON、Bearer 前缀、引号包裹。
 * 只校验结构（三段且首段能解出含 alg 的 JSON），不校验签名。
 */
export function extractToken(raw) {
  let text = ''
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) text = tokenFromJson(raw)
  else text = raw === null || raw === undefined ? '' : String(raw)

  if (cleanText(text).startsWith('{')) {
    let found = ''
    try {
      found = tokenFromJson(JSON.parse(text))
    } catch {
      found = tokenFromJson(text)
    }
    if (!found) return { token: '', ok: false, reason: 'JSON 里没有 token 字段' }
    text = found
  }

  let token = stripWrappers(text)
  if (!token) return { token: '', ok: false, reason: '输入为空' }

  // 多行粘贴时退一步，从文本里抠出形如 JWT 的片段。
  if (token.split('.').length !== 3) {
    const match = /eyJ[\w-]*\.[\w-]+\.[\w-]*/.exec(token)
    if (match) token = match[0]
  }

  const header = decodeJsonSegment(token, 0)
  if (!header) return { token: '', ok: false, reason: '不是三段式 JWT' }
  if (typeof header.alg !== 'string' || !header.alg) return { token: '', ok: false, reason: 'JWT 头部缺少 alg' }
  if (!decodeJsonSegment(token, 1)) return { token: '', ok: false, reason: 'JWT 载荷不是 JSON' }
  return { token, ok: true }
}

/**
 * 解析 JWT 的 exp 与 nbf。
 * hours 由 exp 减 nbf 得到；慧思的 token 是 12 小时。
 * 解析失败返回 exp: 0 且 expired: true，不抛异常。
 */
export function decodeTokenExpiry(token) {
  const value = stripWrappers(token)
  const header = decodeJsonSegment(value, 0)
  if (!header) {
    return { exp: 0, nbf: 0, isoExpiry: '', hours: 0, expired: true, reason: '不是三段式 JWT' }
  }
  const payload = decodeJsonSegment(value, 1)
  if (!payload) {
    return { exp: 0, nbf: 0, isoExpiry: '', hours: 0, expired: true, reason: '载荷不是 JSON' }
  }
  const exp = Number(payload.exp)
  if (!Number.isFinite(exp) || exp <= 0) {
    return { exp: 0, nbf: 0, isoExpiry: '', hours: 0, expired: true, reason: '载荷里没有有效的 exp' }
  }
  const rawNbf = Number(payload.nbf)
  const hasNbf = Number.isFinite(rawNbf) && rawNbf > 0
  const hours = hasNbf ? Math.round(((exp - rawNbf) / 3600) * 10) / 10 : 0
  const isoExpiry = new Date(exp * 1000).toISOString()
  return {
    exp,
    nbf: hasNbf ? rawNbf : 0,
    isoExpiry,
    hours,
    expired: Date.now() >= exp * 1000,
  }
}

// ---------------------------------------------------------------------------
// 客户端
// ---------------------------------------------------------------------------

function positiveNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? number : fallback
}

function nonNegativeNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : fallback
}

/**
 * 创建环球搜客户端。
 * token 必填。fetchImpl 由调用方注入，默认用 globalThis.fetch。
 * 同一客户端内请求串行，相邻两次请求至少间隔 minIntervalMs。
 */
export function createQhsClient(options = {}) {
  const source = options || {}
  const rawToken = source.token
  let token = ''
  if (typeof rawToken === 'string') {
    const extracted = extractToken(rawToken)
    token = extracted.ok ? extracted.token : stripWrappers(rawToken)
  } else if (rawToken && typeof rawToken === 'object') {
    token = extractToken(rawToken).token
  }
  if (!token) throw new Error('createQhsClient 缺少 token')

  const fetchImpl = source.fetchImpl || globalThis.fetch
  if (typeof fetchImpl !== 'function') throw new Error('createQhsClient 缺少可用的 fetchImpl')
  const baseUrl = cleanText(source.baseUrl || QHS_BASE_URL).replace(/\/+$/, '')
  const timeoutMs = positiveNumber(source.timeoutMs, 30000)
  const minIntervalMs = nonNegativeNumber(source.minIntervalMs, 1000)

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  let lastCallAt = 0
  let chain = Promise.resolve()

  /** 串行队列：前一次结束才发下一次，这样限速对并发调用也成立。 */
  function enqueue(task) {
    const run = chain.then(task, task)
    chain = run.then(() => undefined, () => undefined)
    return run
  }

  async function send(pathname, body) {
    const url = `${baseUrl}/${String(pathname).replace(/^\/+/, '')}`
    const init = {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        lang: '0',
      },
      body: JSON.stringify(body || {}),
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    if (controller) init.signal = controller.signal

    let timer = null
    const timeoutGate = new Promise((resolve) => {
      timer = setTimeout(() => {
        if (controller) {
          try { controller.abort() } catch { /* 中止失败时只按超时处理 */ }
        }
        resolve({ type: 'timeout' })
      }, timeoutMs)
    })
    const callGate = Promise.resolve()
      .then(() => fetchImpl(url, init))
      .then(
        (response) => ({ type: 'response', response }),
        (error) => ({ type: 'error', error }),
      )
    const outcome = await Promise.race([callGate, timeoutGate])
    clearTimeout(timer)
    return outcome
  }

  function parseJsonText(text) {
    const trimmed = cleanText(text)
    if (!trimmed) return { ok: false }
    try {
      return { ok: true, value: JSON.parse(trimmed) }
    } catch {
      return { ok: false }
    }
  }

  /** 业务码判定。code 缺省或属于成功码视为成功，其余视为失败。 */
  function businessFailure(payload, raw) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
    if (!Object.hasOwn(payload, 'code')) return null
    const code = Number(payload.code)
    if (!Number.isFinite(code) || QHS_SUCCESS_CODES.has(code)) return null
    const fallbackMsg = code === QHS_RELOGIN_CODE ? '登录状态异常，请重新登录' : `接口返回 code ${code}`
    const msg = cleanText(payload.msg) || cleanText(payload.message) || fallbackMsg
    return { ok: false, code, msg, raw, needsRelogin: code === QHS_RELOGIN_CODE }
  }

  /** export 接口返回纯文本。若回包其实是 JSON 错误，按错误处理。 */
  function textReply(text, failure) {
    if (failure) return { ...failure, emails: [] }
    return { ok: true, emails: parseEmailList(text), raw: text }
  }

  function call(pathname, body, mode) {
    return enqueue(async () => {
      try {
        if (lastCallAt > 0) {
          const wait = minIntervalMs - (Date.now() - lastCallAt)
          if (wait > 0) await sleep(wait)
        }
        lastCallAt = Date.now()

        const outcome = await send(pathname, body)
        if (outcome.type === 'timeout') {
          return { ok: false, code: 0, msg: '请求超时', raw: '', needsRelogin: false }
        }
        if (outcome.type === 'error') {
          return { ok: false, code: 0, msg: `网络错误：${errorMessage(outcome.error)}`, raw: '', needsRelogin: false }
        }

        const response = outcome.response
        const status = Number(response?.status)
        const hasStatus = Number.isFinite(status)
        const httpOk = hasStatus ? status >= 200 && status < 300 : response?.ok !== false
        if (!httpOk) {
          return {
            ok: false,
            code: 0,
            msg: hasStatus && status > 0 ? `HTTP ${status}` : 'HTTP 请求失败',
            raw: '',
            httpStatus: hasStatus ? status : 0,
            needsRelogin: false,
          }
        }

        let text = ''
        try {
          text = typeof response?.text === 'function' ? await response.text() : ''
        } catch {
          text = ''
        }
        text = typeof text === 'string' ? text : String(text ?? '')

        const parsed = parseJsonText(text)
        if (mode === 'text') {
          const failure = parsed.ok ? businessFailure(parsed.value, text) : null
          return textReply(text, failure)
        }
        if (!parsed.ok) {
          return { ok: false, code: 0, msg: '响应不是 JSON', raw: text, needsRelogin: false }
        }
        const failure = businessFailure(parsed.value, text)
        if (failure) return failure
        const value = parsed.value
        const hasData = value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, 'data')
        return { ok: true, data: hasData ? value.data : value, raw: text }
      } catch (error) {
        return { ok: false, code: 0, msg: `请求失败：${errorMessage(error)}`, raw: '', needsRelogin: false }
      }
    })
  }

  return {
    get token() {
      return token
    },

    /** 企业情报主接口。type 默认 all，只有 all 会同时返回三块数据。 */
    companyBaseInfo(query = {}) {
      const input = query || {}
      return call('/HQS/HQS_CompanyBaseInfo', {
        type: cleanText(input.type) || 'all',
        website: cleanText(input.website),
        company: cleanText(input.company),
        country: cleanText(input.country),
        lkcompany: cleanText(input.lkcompany),
        lkcountry: cleanText(input.lkcountry),
        lkpost: cleanText(input.lkpost),
        dept: cleanText(input.dept),
      }, 'json')
    },

    /** 按公司名导出邮箱列表，返回纯文本。 */
    exportEmails(query = {}) {
      const input = query || {}
      return call('/HQS/HQS_CompanyBaseInfo_Export_ByName', {
        expType: positiveNumber(input.expType, 1),
        website: cleanText(input.website),
        company: cleanText(input.company),
        country: cleanText(input.country),
      }, 'text')
    },

    /** 产品维度公司查询。每页固定 10 行，pagenum 上限 50。 */
    productQuery(query = {}) {
      const input = query || {}
      return call('/HQS/HQS_ProductQuery', {
        keyword: cleanText(input.keyword),
        country: cleanText(input.country),
        isimp: Number.isFinite(Number(input.isimp)) ? Number(input.isimp) : 1,
        pagenum: Math.max(1, Math.trunc(positiveNumber(input.pagenum, 1))),
        sort: cleanText(input.sort),
        type: cleanText(input.type) || 'pd',
      }, 'json')
    },

    /** 批量查公司是否有联系方式。 */
    checkHaveContact(companyNames) {
      const list = Array.isArray(companyNames)
        ? companyNames
        : (companyNames === null || companyNames === undefined ? [] : [companyNames])
      return call('/TradeCommon/CheckCompanyHaveContact', {
        companyNames: list.map(cleanText).filter(Boolean),
      }, 'json')
    },
  }
}

// ---------------------------------------------------------------------------
// 联系人映射
// ---------------------------------------------------------------------------

/** 兼容传 data 本体和传整个回包两种写法。 */
function unwrapResearchData(rawData) {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) return {}
  if (rawData.posts || rawData.officialcontacts || rawData.mail || rawData.site) return rawData
  if (rawData.data && typeof rawData.data === 'object' && !Array.isArray(rawData.data)) return rawData.data
  return rawData
}

/**
 * 合并标识：
 *   有姓名的用 姓名小写 + 部门，没有姓名的用第一个邮箱。
 *   两者都没有返回空串，调用方据此丢弃。
 */
function identityKeyOf(record) {
  const name = cleanText(record.name)
  if (name) return `name:${name.toLowerCase()}|${cleanText(record.department)}`
  const email = record.emails[0]
  if (email) return `mail:${email}`
  return ''
}

function channelRank(channel) {
  return CHANNEL_RANK[channel] || 0
}

/** 把 extra 并进 base：邮箱取并集，姓名、职称、部门、链接只补空，渠道取更可信的。 */
function mergeRecord(base, extra) {
  for (const email of extra.emails) {
    if (!base.emails.includes(email)) base.emails.push(email)
  }
  if (!base.name && extra.name) base.name = extra.name
  if (!base.title && extra.title) base.title = extra.title
  if (!base.department && extra.department) base.department = extra.department
  if (!base.linkedin && extra.linkedin) base.linkedin = extra.linkedin
  if (channelRank(extra.channel) > channelRank(base.channel)) base.channel = extra.channel
}

/** 部门相同或一方为空才算同一个人的不同写法。 */
function sameDepartment(a, b) {
  const left = cleanText(a.department)
  const right = cleanText(b.department)
  return !left || !right || left === right
}

/** 姓名分词，用于判断两个写法是否可能同一个人。 */
function nameTokens(name) {
  return new Set(cleanText(name).toLowerCase().split(/\s+/).filter(Boolean))
}

/**
 * 两个姓名是否互为子集（Tuan Tran Duc 与 Tuan Tran）。
 * 只有这种情况才用共享邮箱把两个不同的姓名合并成一个人。
 * 共享角色邮箱的两个不同姓名不满足子集关系，不会被并掉。
 */
function nameCompatible(a, b) {
  const left = nameTokens(a)
  const right = nameTokens(b)
  if (left.size === 0 || right.size === 0) return false
  let leftInRight = true
  for (const token of left) if (!right.has(token)) { leftInRight = false; break }
  if (leftInRight) return true
  for (const token of right) if (!left.has(token)) return false
  return true
}

/**
 * 官网域名归一：去协议、去首尾空白、去尾部斜杠、转小写。
 * 不裁剪子域，也不补后缀：实测有 en.luxshare-ict.com、bivn.brother.com.vn 两个子域，
 * 还有 vn.sharp 这种少于一段后缀的值，三种都要原样过。
 */
function normalizeSiteDomain(value) {
  return normalizeDomain(cleanText(value))
}

/** 站点段：只取六项，其余（wwwInvalid、logoimg、sns 等）这一步不读。 */
function mapSite(data) {
  const site = data?.site && typeof data.site === 'object' ? data.site : {}
  // data.www 优先，取不到退到 site.www。
  const www = normalizeSiteDomain(data?.www) || normalizeSiteDomain(site.www)
  return {
    www,
    title: cleanText(site.title),
    desc: cleanText(site.desc),
    areaName: cleanText(site.areaName),
    isImporter: cleanText(site.isImporter),
    isLogistic: cleanText(site.isLogistic),
  }
}

/** 企业信息段。原始键名是 st_name / st_industry / st_address / st_companySize。 */
function mapAidata(data) {
  const aidata = data?.aidata && typeof data.aidata === 'object' ? data.aidata : {}
  return {
    stName: cleanText(aidata.st_name),
    stIndustry: cleanText(aidata.st_industry),
    stAddress: cleanText(aidata.st_address),
    stCompanySize: cleanText(aidata.st_companySize),
  }
}

/**
 * 把 HQS_CompanyBaseInfo 的 data 映射成 upsert_contact 入参数组。
 * 纯函数，无 I/O。
 *
 * 三块数据来源渠道不同：
 *   posts.items 走 linkedin_person，officialcontacts.persons 走 official_site，
 *   mail.items 走 google_search。
 *
 * 输出不写 functionTags 和 isDecisionMaker。
 * 这两项由 service.js 用既有规则判定，映射层给值会覆盖人工判断。
 *
 * 除联系人外还带出两段账户画像：
 *   site   官网域名与站点元信息，www 是唯一按硬标准验收的一项；
 *   aidata 企业信息摘要，原样带出，落库要等取值样本。
 * 两段恒为对象、字段恒为字符串。工具返回值要过无损 JSON 校验，带 undefined 的键
 * 序列化后会被丢掉，往返就不是无损的。
 *
 * 实测形态（26-实测数据/环球搜-原始回包.json，2026-12-31）：
 *   site、aidata、posts、officialcontacts、otherworkmail、lkOther 都可以是 null，
 *   取值一律走可选链；data.name 是 { original, items } 对象，不是公司名，不读。
 */
export function mapToContactInputs(rawData, options = {}) {
  const data = unwrapResearchData(rawData)
  const accountId = cleanText(options.accountId)
  const sourceUrl = cleanText(options.sourceUrl)

  const site = mapSite(data)
  const aidata = mapAidata(data)

  const posts = Array.isArray(data.posts?.items) ? data.posts.items : []
  const persons = Array.isArray(data.officialcontacts?.persons) ? data.officialcontacts.persons : []
  const mails = Array.isArray(data.mail?.items) ? data.mail.items : []

  const records = []
  let linkedinWithEmail = 0
  let officialNamed = 0

  for (const item of posts) {
    const emails = collectEmails([item?.mail, firstSegment(item?.ep1), firstSegment(item?.ep2)])
    if (emails.length > 0) linkedinWithEmail += 1
    records.push({
      name: cleanText(item?.pn),
      title: cleanText(item?.title),
      department: cleanText(item?.dept),
      emails,
      channel: 'linkedin_person',
      linkedin: linkedinFromUrl(item?.url),
    })
  }

  for (const person of persons) {
    const name = cleanText(person?.st_name)
    if (name) officialNamed += 1
    records.push({
      name,
      title: cleanText(person?.st_title),
      department: '',
      emails: collectEmails([person?.st_mail]),
      channel: 'official_site',
      linkedin: '',
    })
  }

  for (const item of mails) {
    records.push({
      name: '',
      title: '',
      department: '',
      emails: collectEmails([item?.mail]),
      channel: 'google_search',
      linkedin: '',
    })
  }

  let droppedNoIdentifier = 0
  const buckets = new Map()
  const bucketOrder = []

  for (const record of records) {
    const key = identityKeyOf(record)
    if (!key) {
      droppedNoIdentifier += 1
      continue
    }
    const existing = buckets.get(key)
    if (existing) {
      mergeRecord(existing, record)
      continue
    }
    const bucket = { ...record, emails: record.emails.slice() }
    buckets.set(key, bucket)
    bucketOrder.push(bucket)
  }

  // 同一个人可能在不同来源里姓名写法不同（Tuan Tran Duc / Tuan Tran），
  // 这种靠共享邮箱识别。合并需要同时满足两点：部门不冲突，姓名互为子集。
  // 部门冲突说明是两个同名的人；姓名不是子集说明是两个不同的人分享了同一个
  // 角色邮箱，把他们的邮箱并到一起会造出一个不存在的联系人。
  const emailIndex = new Map()
  const clusters = []
  for (const bucket of bucketOrder) {
    let target = null
    if (bucket.name) {
      for (const email of bucket.emails) {
        const hit = emailIndex.get(email)
        if (hit && hit.name && sameDepartment(hit, bucket) && nameCompatible(hit.name, bucket.name)) {
          target = hit
          break
        }
      }
    }
    if (target) {
      mergeRecord(target, bucket)
      for (const email of bucket.emails) {
        if (!emailIndex.has(email)) emailIndex.set(email, target)
      }
      continue
    }
    clusters.push(bucket)
    for (const email of bucket.emails) {
      if (!emailIndex.has(email)) emailIndex.set(email, bucket)
    }
  }

  const contacts = clusters.map((bucket) => ({
    accountId,
    // 联系人键跟着合并结果一起给出。
    // 同名不同部门是两个不同的人，由调用方按姓名加域名的规则会把他们并成一个。
    key: identityKeyOf(bucket),
    name: bucket.name,
    title: bucket.title,
    department: bucket.department,
    emails: bucket.emails.slice(),
    channel: bucket.channel,
    method: 'qhs_api',
    sourceUrl,
    linkedin: bucket.linkedin || '',
  }))

  const mergedEmails = new Set()
  for (const contact of contacts) {
    for (const email of contact.emails) mergedEmails.add(email)
  }

  const warnings = []
  if (posts.length >= QHS_POSTS_CAP) {
    warnings.push(`posts 返回 ${posts.length} 行，命中接口上限，实际人数更多`)
  }
  // 分清两件事：这家真的没有官网，与映射读错了键名。
  // 按 32 号文 A9：data.www 与 site.www 都为空就记一条，不管键在不在。
  if (!site.www) {
    warnings.push('回包没有官网域名：data.www 与 site.www 都为空')
  }

  return {
    contacts,
    stats: {
      linkedinRows: posts.length,
      linkedinWithEmail,
      officialRows: persons.length,
      officialNamed,
      mailRows: mails.length,
      mergedEmails: mergedEmails.size,
      totalContacts: contacts.length,
      droppedNoIdentifier,
    },
    site,
    aidata,
    warnings,
  }
}
