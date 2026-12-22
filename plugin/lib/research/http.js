// 页面抓取。S4 深挖里官网读数、SERP 结果、域名判定都要抓页面，
// 各自写一份会把超时、UA、编码处理写出三种样子，所以收在一处。
//
// 只用 Node 内置 fetch：插件不引入 HTTP 客户端依赖，profile 里装包会让升级多一层风险。

export const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'

export const DEFAULT_TIMEOUT_MS = 20000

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
async function readText(response) {
  const contentType = response.headers.get('content-type') || ''
  const declared = /charset=([\w-]+)/i.exec(contentType)?.[1]?.toLowerCase()
  const buffer = await response.arrayBuffer()
  if (declared && !['utf-8', 'utf8'].includes(declared)) {
    try {
      return new TextDecoder(declared).decode(buffer)
    } catch {
      // 浏览器不认识的编码名，退回 UTF-8
    }
  }
  return new TextDecoder('utf-8').decode(buffer)
}

/**
 * 抓一个页面。
 * @returns {Promise<{ok: boolean, fetched: boolean, status: number, url: string,
 *   finalUrl: string, html: string, title: string, bodyText: string,
 *   contentType: string, elapsedMs: number, error: string}>}
 *
 * fetched 是本模块对外的唯一判定字段：false 表示没有拿到 HTML（网络错误、超时、非 2xx）。
 * 域名四级判定看到 fetched === false 直接给 none，不再看 html。
 */
export async function fetchPage(url, options = {}) {
  const startedAt = Date.now()
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS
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

  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) {
    return { ...base, error: 'URL 不是 http(s)' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': options.userAgent || DEFAULT_UA,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': options.acceptLanguage || 'en-US,en;q=0.9,vi;q=0.8',
      },
    })
    const contentType = response.headers.get('content-type') || ''
    // 只处理 HTML。PDF、图片、压缩包没有正文可判，抓下来也解析不了。
    if (!/html|xml|text\/plain/i.test(contentType) && contentType) {
      return {
        ...base,
        status: response.status,
        finalUrl: response.url || url,
        contentType,
        elapsedMs: Date.now() - startedAt,
        error: `内容类型不是 HTML：${contentType.split(';')[0]}`,
      }
    }
    const html = await readText(response)
    const ok = response.ok
    return {
      ok,
      fetched: ok && html.length > 0,
      status: response.status,
      url,
      finalUrl: response.url || url,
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
