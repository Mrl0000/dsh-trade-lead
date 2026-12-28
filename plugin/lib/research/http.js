// 页面抓取。S4 深挖里官网读数、SERP 结果、域名判定都要抓页面，
// 各自写一份会把超时、UA、编码处理写出三种样子，所以收在一处。
//
// 只用 Node 内置 fetch：插件不引入 HTTP 客户端依赖，profile 里装包会让升级多一层风险。

// 入参 url 来自官网域名判定、SERP 结果和账户 website 字段，都是导入数据或 Agent 工具给的。
// 不校验就等于把本机回环、内网服务和云元数据端点交给这些数据决定，所以下面自己跟重定向、
// 每一跳重新校验地址，而不是用 redirect: 'follow' 让 fetch 一次性跟到底。
import { lookup as defaultLookup } from 'node:dns/promises'

export const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'

export const DEFAULT_TIMEOUT_MS = 20000

// ---------------------------------------------------------------------------
// 一、目标地址校验
//
// 抓页面用的是本机网络：入口 URL 由导入数据或 Agent 工具给出，不校验就等于把它们
// 接到本机回环、内网服务和云元数据端点上（169.254.169.254）。三条硬约束：
//   1. 只允许 http(s) 的 80/443。别的端口不是网页入口，放开就是给内网做端口探测。
//   2. 域名必须解析后按 IP 判。只判字面量主机名挡不住 foo.example.com → 127.0.0.1。
//   3. 重定向逐跳判。redirect: 'follow' 只管第一跳，后面每一跳都是没检查过的地址。
// ---------------------------------------------------------------------------

const ALLOWED_PORTS = new Set([80, 443])

// 真实站点偶尔有 http→https→www 两跳到三跳，5 跳足够，再多基本是跳转环。
const MAX_REDIRECTS = 5

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

// 响应体上限 2 MB。官网首页通常不到 1 MB。超限直接报错，不截断：
// 半页正文拿去判公司名和生产信号，结论是随机的。
const MAX_BODY_BYTES = 2 * 1024 * 1024

// IPv4 禁止段：[网络号, 前缀长度, 中文名]。
// 224.0.0.0/4 是组播，240.0.0.0/4 是保留段（含 255.255.255.255 广播）。
const BLOCKED_V4 = [
  ['0.0.0.0', 8, '本机未指定地址'],
  ['10.0.0.0', 8, '私网地址'],
  ['100.64.0.0', 10, '运营商级 NAT 地址'],
  ['127.0.0.0', 8, '回环地址'],
  ['169.254.0.0', 16, '链路本地地址'],
  ['172.16.0.0', 12, '私网地址'],
  ['192.0.0.0', 24, 'IETF 保留地址'],
  ['192.168.0.0', 16, '私网地址'],
  ['198.18.0.0', 15, '基准测试地址'],
  ['224.0.0.0', 4, '组播地址'],
  ['240.0.0.0', 4, '保留地址'],
]

function parseIPv4(text) {
  const parts = String(text).split('.')
  if (parts.length !== 4) return null
  const octets = []
  for (const part of parts) {
    // 只认十进制点分写法。URL 解析器已把 0x7f000001、2130706433 归一成点分，
    // 这里再放行别的写法只会多出绕过的口子。
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (value > 255) return null
    octets.push(value)
  }
  return octets
}

function parseIPv6(text) {
  let source = String(text).trim().toLowerCase()
  // fe80::1%eth0 这种带 zone id 的写法，去掉 zone 后按地址本身判。
  const zone = source.indexOf('%')
  if (zone >= 0) source = source.slice(0, zone)
  if (!source.includes(':')) return null

  const halves = source.split('::')
  if (halves.length > 2) return null

  const parseGroups = (part) => {
    if (!part) return []
    const pieces = part.split(':')
    const groups = []
    for (let index = 0; index < pieces.length; index += 1) {
      const piece = pieces[index]
      if (piece === '') return null
      if (piece.includes('.')) {
        // 内嵌 IPv4 只能出现在最后一段，占两个 group。
        if (index !== pieces.length - 1) return null
        const v4 = parseIPv4(piece)
        if (!v4) return null
        groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
        continue
      }
      if (!/^[0-9a-f]{1,4}$/.test(piece)) return null
      groups.push(parseInt(piece, 16))
    }
    return groups
  }

  const head = parseGroups(halves[0])
  if (!head) return null
  if (halves.length === 1) return head.length === 8 ? head : null
  const rest = parseGroups(halves[1])
  if (!rest) return null
  const fill = 8 - head.length - rest.length
  if (fill < 1) return null
  return [...head, ...new Array(fill).fill(0), ...rest]
}

function v4Value(octets) {
  return (((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0)
}

function blockedV4Reason(octets, shown) {
  const value = v4Value(octets)
  for (const [base, prefix, label] of BLOCKED_V4) {
    const mask = (0xffffffff << (32 - prefix)) >>> 0
    if ((value & mask) === (v4Value(parseIPv4(base)) & mask)) {
      return `拒绝访问${label}：${shown}`
    }
  }
  return ''
}

function blockedV6Reason(groups, shown) {
  if (groups.every((group) => group === 0)) return `拒绝访问未指定地址：${shown}`
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) {
    return `拒绝访问回环地址：${shown}`
  }

  // ::ffff:x.x.x.x 是 IPv4 映射段，内核会当成同一条 IPv4 连接，必须按映射后的地址判，
  // 否则 ::ffff:127.0.0.1 能直接到本机。
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return blockedV4Reason([groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff], shown)
  }
  // ::x.x.x.x 是已废弃的 IPv4 兼容写法，仍有解析器接受，同样按映射后的 IPv4 判。
  if (groups.slice(0, 6).every((group) => group === 0)) {
    return blockedV4Reason([groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff], shown)
  }

  if ((groups[0] & 0xfe00) === 0xfc00) return `拒绝访问唯一本地地址：${shown}`
  if ((groups[0] & 0xffc0) === 0xfe80) return `拒绝访问链路本地地址：${shown}`
  if ((groups[0] & 0xff00) === 0xff00) return `拒绝访问组播地址：${shown}`
  return ''
}

/**
 * 判一个 IP 是否不许访问。
 * 允许时返回空串，拒绝时返回中文原因（直接可当 error 用）。写成这个形态是为了
 * 调用方不必再看一个布尔量再拼一遍原因。
 * 认不出的写法按拒绝处理：地址判不出来就不能当公网地址用。
 */
export function isBlockedAddress(ip) {
  if (typeof ip !== 'string' || ip.trim() === '') return '拒绝访问：地址为空'
  const shown = ip.trim().replace(/^\[|\]$/g, '')
  const v4 = parseIPv4(shown)
  if (v4) return blockedV4Reason(v4, shown)
  const v6 = parseIPv6(shown)
  if (v6) return blockedV6Reason(v6, shown)
  return `地址无法解析：${shown}`
}

function parseTargetUrl(url) {
  if (typeof url !== 'string' || url.trim() === '') return { error: 'URL 为空' }
  let parsed
  try {
    parsed = new URL(url.trim())
  } catch {
    return { error: `URL 非法：${url}` }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { error: `URL 协议不是 http(s)：${parsed.protocol.replace(':', '')}` }
  }
  // URL 会带上 IPv6 的方括号，hostname 取出来要摘掉才能当 IP 用。
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host) return { error: `URL 没有主机名：${url}` }
  // URL 解析器会把协议默认端口吃掉，http://x:80/ 的 port 是空串，按 80 算。
  const port = parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port)
  if (!ALLOWED_PORTS.has(port)) {
    return { error: `端口 ${parsed.port} 不在允许范围（80/443）` }
  }
  return { host, port }
}

/**
 * 校验一个待抓 URL：协议、端口、主机地址。
 * 返回 { ok, error, addresses }，不抛异常——调用方按返回值判断，抛出去会带崩整条采集链路。
 * 字面量 IP 直接判；域名交给 dnsLookup 解析后逐个判，任一地址被禁即拒绝（多 A 记录里
 * 只要有一个指向内网就已经够了）。DNS 解析失败按拒绝处理。
 */
export async function assertSafeUrl(url, options = {}) {
  const parsed = parseTargetUrl(url)
  if (parsed.error) return { ok: false, error: parsed.error, addresses: [] }
  // 主机名末尾的点表示绝对域名，localhost. 和 localhost 是同一台机器，判之前先去掉。
  const host = parsed.host.replace(/\.+$/, '')

  // localhost 不走 DNS：它在 hosts 文件里，解析结果只会是本机。
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return { ok: false, error: `拒绝访问本机名称：${host}`, addresses: [] }
  }

  if (parseIPv4(host) || parseIPv6(host)) {
    const reason = isBlockedAddress(host)
    return reason
      ? { ok: false, error: reason, addresses: [host] }
      : { ok: true, error: '', addresses: [host] }
  }

  const dnsLookup = typeof options.dnsLookup === 'function' ? options.dnsLookup : defaultLookup
  let found
  try {
    found = await dnsLookup(host, { all: true })
  } catch (error) {
    const code = (error && error.code) || (error && error.message) || '未知错误'
    return { ok: false, error: `域名解析失败：${host}（${code}）`, addresses: [] }
  }
  const addresses = (Array.isArray(found) ? found : [found])
    .map((row) => (typeof row === 'string' ? row : row && row.address))
    .filter((address) => typeof address === 'string' && address !== '')
  if (addresses.length === 0) {
    return { ok: false, error: `域名解析无结果：${host}`, addresses: [] }
  }
  for (const address of addresses) {
    const reason = isBlockedAddress(address)
    if (reason) return { ok: false, error: `${reason}（${host} 解析到该地址）`, addresses }
  }
  return { ok: true, error: '', addresses }
}

// 正文只用来判公司名是否出现，不需要完整 DOM。样式与脚本整块丢掉，
// 否则 <style> 里的字体名、<script> 里的变量名会制造假命中。
const DROP_BLOCKS = /<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi
const BREAK_TAGS = /<\/?(br|p|div|li|tr|h[1-6]|section|article)\b[^>]*>/gi
const ALL_TAGS = /<[^>]+>/g

const ENTITIES = {
  '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"',
  '&#39;': "'", '&apos;': "'", '&mdash;': '-', '&ndash;': '-', '&hellip;': '...',
}

function decodeEntities(text) {
  let out = text
  for (const [entity, char] of Object.entries(ENTITIES)) {
    out = out.split(entity).join(char)
  }
  return out.replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
}

/** HTML 转纯文本。给域名判定与关键词匹配用，不追求排版。 */
export function toPlainText(html) {
  if (typeof html !== 'string' || !html) return ''
  return decodeEntities(
    html.replace(DROP_BLOCKS, ' ').replace(BREAK_TAGS, '\n').replace(ALL_TAGS, ' '),
  ).replace(/[ \t\u00a0]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
}

/** 取 <title>。页面没有就先看 og:title，再退回空串。 */
export function extractTitle(html) {
  if (typeof html !== 'string') return ''
  const title = html.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i)
  if (title) return decodeEntities(title[1]).replace(/\s+/g, ' ').trim()
  const og = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
  return og ? decodeEntities(og[1]).trim() : ''
}

/** 按响应头里的 charset 解码。越南站点偶有非 UTF-8，按 UTF-8 硬读会得到乱码正文。 */
async function readText(response, maxBytes) {
  const contentType = response.headers.get('content-type') || ''
  const declared = /charset=([\w-]+)/i.exec(contentType)?.[1]?.toLowerCase()
  // content-length 已经声明超限的，不必下载。
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return { tooLarge: true, bytes: declaredLength }
  }

  // 边读边计大小：等 arrayBuffer 读完再判，内存已经吃进去了。
  const chunks = []
  let size = 0
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        // 掐掉连接，不让剩下的字节继续进来。
        try {
          await reader.cancel()
        } catch {
          // 响应体已经不可读，忽略
        }
        return { tooLarge: true, bytes: size }
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
    }
  } else {
    const buffer = Buffer.from(await response.arrayBuffer())
    size = buffer.length
    if (size > maxBytes) return { tooLarge: true, bytes: size }
    chunks.push(buffer)
  }

  const buffer = Buffer.concat(chunks, size)
  if (declared && !['utf-8', 'utf8'].includes(declared)) {
    try {
      return { text: new TextDecoder(declared).decode(buffer) }
    } catch {
      // 浏览器不认识的编码名，退回 UTF-8
    }
  }
  return { text: new TextDecoder('utf-8').decode(buffer) }
}

/**
 * 抓一个页面。
 * @returns {Promise<{ok: boolean, fetched: boolean, status: number, url: string,
 *   finalUrl: string, html: string, title: string, bodyText: string,
 *   contentType: string, elapsedMs: number, error: string}>}
 *
 * fetched 是本模块对外的唯一判定字段：false 表示没有拿到 HTML（网络错误、超时、非 2xx）。
 * 域名四级判定看到 fetched === false 直接给 none，不再看 html。
 *
 * 被地址校验拦下时同样返回 fetched === false，error 里写明拦在哪一条规则上。
 * 不抛异常：调用方都是按返回值判的，抛出去会带崩一条采集链路。
 *
 * options：timeoutMs、userAgent、acceptLanguage 与原来一致；
 * maxRedirects（默认 5）、maxBodyBytes（默认 2 MB）可收紧；
 * dnsLookup / fetchImpl 只给测试注入用，生产走 node:dns/promises 与全局 fetch。
 */
export async function fetchPage(url, options = {}) {
  const startedAt = Date.now()
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  const maxRedirects = Number.isFinite(options.maxRedirects)
    ? Math.max(0, Math.floor(options.maxRedirects))
    : MAX_REDIRECTS
  const maxBodyBytes = Number.isFinite(options.maxBodyBytes)
    ? Math.max(0, Math.floor(options.maxBodyBytes))
    : MAX_BODY_BYTES
  const base = {
    ok: false,
    fetched: false,
    status: 0,
    url,
    finalUrl: url,
    html: '',
    title: '',
    bodyText: '',
    contentType: '',
    elapsedMs: 0,
    error: '',
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  // fetch 实现可注入，离线测试靠它模拟重定向与超大响应；生产用全局 fetch。
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch
  // 当前请求地址。每一跳都要重新校验地址，最后写进 finalUrl。
  let target = url
  try {
    let response = null
    let redirects = 0
    while (true) {
      // 每一跳都走完整校验：协议、端口、解析后的 IP。重定向目标同样来自对方服务器，
      // 只信第一跳不够。
      const guard = await assertSafeUrl(target, { dnsLookup: options.dnsLookup })
      if (!guard.ok) {
        return { ...base, finalUrl: target, elapsedMs: Date.now() - startedAt, error: guard.error }
      }
      response = await fetchImpl(target, {
        // 不让 fetch 自己跟：它跟到底中间那几跳没有人校验过地址。
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': options.userAgent || DEFAULT_UA,
          accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-language': options.acceptLanguage || 'en-US,en;q=0.9,vi;q=0.8',
        },
      })

      const location = response.headers.get('location')
      if (!REDIRECT_STATUSES.has(response.status) || !location) break
      // 不跟的那一跳要显式丢掉响应体，否则连接不会释放。
      if (response.body && typeof response.body.cancel === 'function') {
        try {
          await response.body.cancel()
        } catch {
          // 响应体已经不可读，忽略
        }
      }
      redirects += 1
      if (redirects > maxRedirects) {
        return {
          ...base,
          status: response.status,
          finalUrl: target,
          elapsedMs: Date.now() - startedAt,
          error: `重定向超过 ${maxRedirects} 跳`,
        }
      }
      try {
        target = new URL(location, target).toString()
      } catch {
        return {
          ...base,
          status: response.status,
          finalUrl: target,
          elapsedMs: Date.now() - startedAt,
          error: `重定向地址非法：${location}`,
        }
      }
    }

    const contentType = response.headers.get('content-type') || ''
    // 只处理 HTML。PDF、图片、压缩包没有正文可判，抓下来也解析不了。
    if (!/html|xml|text\/plain/i.test(contentType) && contentType) {
      return {
        ...base,
        status: response.status,
        finalUrl: target,
        contentType,
        elapsedMs: Date.now() - startedAt,
        error: `内容类型不是 HTML：${contentType.split(';')[0]}`,
      }
    }
    const body = await readText(response, maxBodyBytes)
    if (body.tooLarge) {
      const mib = (maxBodyBytes / 1024 / 1024).toFixed(1)
      return {
        ...base,
        status: response.status,
        finalUrl: target,
        contentType,
        elapsedMs: Date.now() - startedAt,
        error: `响应体超过 ${mib} MB 上限：${body.bytes} 字节`,
      }
    }
    const html = body.text
    const ok = response.ok
    return {
      ok,
      fetched: ok && html.length > 0,
      status: response.status,
      url,
      finalUrl: target,
      html,
      title: extractTitle(html),
      bodyText: toPlainText(html),
      contentType,
      elapsedMs: Date.now() - startedAt,
      error: ok ? '' : `HTTP ${response.status}`,
    }
  } catch (error) {
    const aborted = error.name === 'AbortError'
    return {
      ...base,
      finalUrl: target,
      elapsedMs: Date.now() - startedAt,
      error: aborted ? `超时 ${timeoutMs}ms` : `网络错误：${error.message}`,
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 串行抓多个页面，失败的不中断。用于一次深挖里抓多页。 */
export async function fetchPages(urls, options = {}) {
  const results = []
  for (const url of urls || []) {
    results.push(await fetchPage(url, options))
    if (options.gapMs) await new Promise((resolve) => setTimeout(resolve, options.gapMs))
  }
  return results
}
