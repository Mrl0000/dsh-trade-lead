// 官网页与谷歌搜索结果页的解析模块。
// 只用正则与字符串处理，不引入第三方 HTML 解析库，也不发起网络请求。
// 导出函数都是纯函数，同样的输入得到同样的输出。

// ---------------------------------------------------------------------------
// 一、导出常量
// ---------------------------------------------------------------------------

/** 不是业务邮箱的本地段。判定方式：本地段等于该词，或该词之后紧跟数字与 . _ + - 。 */
export const EMAIL_BLOCKLIST = new Set([
  'example',
  'test',
  'demo',
  'sentry',
  'wixpress',
  'noreply',
  'no-reply',
  'donotreply',
  'mailer-daemon',
  'postmaster',
])

/** 个人邮箱域名。主流程据此区分公司邮箱与个人邮箱。 */
export const PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'icloud.com',
  'protonmail.com',
])

/** 联系页正命中词。命中一个加 8 分。越南语词同时列带声调与不带声调两种写法。 */
export const CONTACT_PATH_HINTS = [
  'contact',
  'lien-he',
  'liên hệ',
  'lienhe',
  'about',
  've-chung-toi',
  'giới thiệu',
  'team',
  'nhan-su',
  'our-team',
  'nha-phan-phoi',
]

/** 联系页负命中词。命中一个减 10 分。 */
export const NEGATIVE_PATH_HINTS = [
  'career',
  'tuyen-dung',
  'tuyển dụng',
  'blog',
  'news',
  'tin-tuc',
  'product',
  'san-pham',
  'cart',
  'login',
  'register',
  'policy',
  'chinh-sach',
]

/** 邮箱域名后缀白名单。不在白名单里的地址一律丢弃。 */
export const COUNTRY_TLD = new Set([
  '.com',
  '.net',
  '.org',
  '.vn',
  '.com.vn',
  '.net.vn',
  '.org.vn',
  '.asia',
  '.co',
  '.io',
  '.info',
  '.biz',
  '.jp',
  '.kr',
  '.cn',
  '.tw',
  '.hk',
  '.sg',
  '.th',
  '.my',
  '.id',
  '.ph',
  '.edu',
  '.gov',
  '.co.jp',
  '.co.kr',
])

// ---------------------------------------------------------------------------
// 二、内部常量
// ---------------------------------------------------------------------------

/** 联系页弱正命中词。命中一个加 4 分。 */
const SUPPORT_PATH_HINTS = ['company', 'info', 'support', 'ho-tro', 'help']

/** 邮箱域名里出现这些后缀说明是图片或静态资源文件名，不是域名。 */
const MEDIA_SUFFIXES = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.css', '.js']

/** 占位域名。这些域名下的地址不是真实联系邮箱。 */
const PLACEHOLDER_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.vn',
  'test.com',
  'domain.com',
  'yourdomain.com',
  'yourcompany.com',
  'company.com',
  'email.com',
  'sentry.io',
  'wixpress.com',
  'wix.com',
])

/** 图片扩展名。谷歌结果里指向这些文件的链接属于图片块。 */
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.bmp']

/**
 * 越南电话号码的候选段。
 * 前缀依次尝试：(+84) / (0xx) / +84 / 84 紧跟数字 / 1900 与 1800 / 0。
 * 前缀之后允许数字、空格、括号、点、连字符，最长 20 个字符。
 */
const PHONE_CANDIDATE = /(?:\(\s*(?:\+\s*)?84\s*\)|\(\s*0\d{1,3}\s*\)|\+\s*84|84(?=\d)|1[89]\d\d|0)[\d\s().-]{4,20}/g

/**
 * 块级标签名。用于在去掉标签做二次扫描时保留词边界。
 * 行内标签（span、a、b 等）不在其中，因为 info<span>@</span>fpt.com.vn 必须能拼回连续文本。
 */
const BLOCK_TAG_NAMES =
  'p|div|li|tr|td|th|h[1-6]|section|article|header|footer|table|thead|tbody|ul|ol|dl|dt|dd|blockquote|form|figure|figcaption|nav|aside|main|pre|br|hr|title|meta|link'

/** 正文邮箱候选。域名后缀白名单在 isDeliverableEmail 里判。 */
const EMAIL_CANDIDATE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g

/** 越南语去声调映射，用于让"Liên hệ"与"lien he"这类写法都能命中。 */
const FOLD_TABLE = (() => {
  const groups = {
    a: 'àáạảãâầấậẩẫăằắặẳẵ',
    e: 'èéẹẻẽêềếệểễ',
    i: 'ìíịỉĩ',
    o: 'òóọỏõôồốộổỗơờớợởỡ',
    u: 'ùúụủũưừứựửữ',
    y: 'ỳýỵỷỹ',
    d: 'đ',
  }
  const map = new Map()
  for (const plain of Object.keys(groups)) {
    for (const ch of groups[plain]) map.set(ch, plain)
  }
  return map
})()

// ---------------------------------------------------------------------------
// 三、通用小工具
// ---------------------------------------------------------------------------

function asText(value) {
  return typeof value === 'string' ? value : ''
}

/** 解码常用实体与数字实体。解码在处理完标签之后进行，避免解出来的尖括号被当作标签。 */
function decodeEntities(input) {
  const text = asText(input)
  if (!text) return ''
  return text.replace(/&(#(?:x[0-9a-fA-F]+|\d+)|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body) => {
    if (body.charAt(0) === '#') {
      const isHex = body.charAt(1) === 'x' || body.charAt(1) === 'X'
      const code = parseInt(isHex ? body.slice(2) : body.slice(1), isHex ? 16 : 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole
      try {
        return String.fromCodePoint(code)
      } catch {
        return whole
      }
    }
    switch (body.toLowerCase()) {
      case 'nbsp':
        return ' '
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return "'"
      default:
        return whole
    }
  })
}

function foldVietnamese(input) {
  let out = ''
  for (const ch of String(input == null ? '' : input).toLowerCase()) {
    out += FOLD_TABLE.get(ch) || ch
  }
  return out
}

/** 解析标签属性。返回小写属性名到值的映射。 */
function parseAttributes(attrs) {
  const out = {}
  const re = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  let match
  while ((match = re.exec(asText(attrs)))) {
    const name = match[1].toLowerCase()
    if (name in out) continue
    out[name] = match[2] != null ? match[2] : match[3] != null ? match[3] : match[4] || ''
  }
  return out
}

/** 读取查询串里的一个参数。查询串里的 &amp; 与 & 都当作分隔符。 */
function readQueryParam(query, key) {
  for (const part of asText(query).split(/&amp;|&/)) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() !== key) continue
    const value = part.slice(eq + 1)
    try {
      return decodeURIComponent(value.replace(/\+/g, ' '))
    } catch {
      return value
    }
  }
  return null
}

/** 去掉首尾引号与空白。谷歌结果里的 URL 有时被引号包住。 */
function stripWrappingQuotes(value) {
  return asText(value).trim().replace(/^["']+/, '').replace(/["']+$/, '').trim()
}

// ---------------------------------------------------------------------------
// 四、stripHtml
// ---------------------------------------------------------------------------

/**
 * 把 HTML 转成纯文本。
 * 整块去掉 script、style、noscript、svg、template 与注释。
 * br、p、div、li、tr、标题等块级标签转成换行，其余标签去掉。
 * 之后解码实体，压缩连续空白。
 */
export function stripHtml(html) {
  let text = asText(html)
  if (!text) return ''
  text = text.replace(/<script\b[\s\S]*?<\/script\s*>/gi, ' ')
  text = text.replace(/<style\b[\s\S]*?<\/style\s*>/gi, ' ')
  text = text.replace(/<noscript\b[\s\S]*?<\/noscript\s*>/gi, ' ')
  text = text.replace(/<svg\b[\s\S]*?<\/svg\s*>/gi, ' ')
  text = text.replace(/<template\b[\s\S]*?<\/template\s*>/gi, ' ')
  text = text.replace(/<!--[\s\S]*?-->/g, ' ')
  text = text.replace(/<\s*(?:br|hr)\b[^>]*>/gi, '\n')
  text = text.replace(
    /<\/?\s*(?:p|div|li|tr|td|th|h[1-6]|section|article|header|footer|table|thead|tbody|ul|ol|dl|dt|dd|blockquote|form|figure|figcaption|nav|aside|main|pre)\b[^>]*>/gi,
    '\n',
  )
  text = text.replace(/<[^>]*>/g, ' ')
  text = decodeEntities(text)
  text = text.replace(/\r\n?/g, '\n')
  text = text.replace(/[^\S\n]+/g, ' ')
  text = text.replace(/ *\n */g, '\n')
  text = text.replace(/\n{2,}/g, '\n')
  return text.trim()
}

// ---------------------------------------------------------------------------
// 五、邮箱
// ---------------------------------------------------------------------------

function hasAllowedTld(domain) {
  for (const tld of COUNTRY_TLD) {
    if (domain.length > tld.length && domain.endsWith(tld)) return true
  }
  return false
}

/** 判断邮箱是否可投递。address 已小写。 */
function isDeliverableEmail(address) {
  const at = address.lastIndexOf('@')
  if (at <= 0 || at === address.length - 1) return false
  const local = address.slice(0, at)
  const domain = address.slice(at + 1)
  if (!local || local.length > 64) return false
  if (/^\./.test(local) || /\.$/.test(local) || local.includes('..')) return false
  if (!domain.includes('.')) return false
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return false
  // 图片与版本号误判：域名里出现 .png .jpg 这类后缀，或域名没有真实后缀
  for (const suffix of MEDIA_SUFFIXES) {
    if (domain.includes(suffix)) return false
  }
  if (PLACEHOLDER_DOMAINS.has(domain)) return false
  if (!hasAllowedTld(domain)) return false
  for (const word of EMAIL_BLOCKLIST) {
    if (local === word) return false
    if (local.startsWith(word) && /^[0-9._+-]/.test(local.slice(word.length))) return false
  }
  return true
}

/** 去掉 mailto 里的查询串与收件人分隔，返回单个地址。 */
function stripMailQuery(value) {
  let text = asText(value)
  try {
    text = decodeURIComponent(text)
  } catch {
    // 百分号编码不合法时保留原文
  }
  const cut = text.search(/[?#]/)
  if (cut >= 0) text = text.slice(0, cut)
  return text.trim()
}

/** 收集页脚区域。优先认 footer 标签，其次认带 footer 类名或 id 的块。 */
function collectFooterRanges(html) {
  const ranges = []
  const tagRe = /<footer\b[\s\S]*?<\/footer\s*>/gi
  let match
  while ((match = tagRe.exec(html))) ranges.push([match.index, match.index + match[0].length])
  const hintRe = /<(?:div|section|td|table)\b[^>]*(?:id|class)\s*=\s*"[^"]*\bfooter\b[^"]*"[^>]*>/gi
  while ((match = hintRe.exec(html))) {
    ranges.push([match.index, Math.min(html.length, match.index + 3000)])
  }
  return ranges
}

function isInsideRanges(index, ranges) {
  if (index < 0) return false
  for (const [start, end] of ranges) {
    if (index >= start && index < end) return true
  }
  return false
}

function collectEmails(html, footerRanges, out) {
  const seen = new Set()
  const accepts = (address, kind, index) => {
    const lower = address.trim().toLowerCase()
    if (!lower || seen.has(lower)) return
    if (!isDeliverableEmail(lower)) return
    seen.add(lower)
    const inFooter = isInsideRanges(index, footerRanges)
    let context
    if (kind === 'mailto') context = inFooter ? '页脚 mailto' : 'mailto 链接'
    else context = inFooter ? '页脚邮箱' : '正文邮箱'
    out.push({ address: lower, context, kind })
  }

  // 一、mailto: 链接。href 里带 ?subject= 的参数在 stripMailQuery 里切掉。
  const mailtoRe = /mailto:([^"'\s<>)]+)/gi
  let match
  while ((match = mailtoRe.exec(html))) {
    for (const piece of stripMailQuery(match[1]).split(/[,;]/)) accepts(piece, 'mailto', match.index)
  }

  // 二、正文正则兜底。html 里的注释已在 prepareHtml 阶段删掉，中间插注释的邮箱到这里是连续的。
  const textRe = new RegExp(EMAIL_CANDIDATE.source, 'g')
  while ((match = textRe.exec(html))) accepts(match[0], 'text', match.index)

  // 三、标签隔断兜底。去掉标签后再扫一次，专门对付 info</span>@<span>fpt.com.vn 这类写法。
  // 块级标签换成空格，行内标签换成空串。否则相邻文本会粘成一串，拼出 ahotro@fpt.com.vn 这种假地址。
  const joined = html
    .replace(new RegExp(`</?(?:${BLOCK_TAG_NAMES})\\b[^>]*>`, 'gi'), ' ')
    .replace(/<[^>]*>/g, '')
  const joinedRe = new RegExp(EMAIL_CANDIDATE.source, 'g')
  while ((match = joinedRe.exec(joined))) accepts(match[0], 'text', -1)
}

// ---------------------------------------------------------------------------
// 六、电话
// ---------------------------------------------------------------------------

/** 全相同数字，或整体升序、降序的数字串，视为假号码。 */
function looksFake(digits) {
  if (/^(\d)\1+$/.test(digits)) return true
  if (digits.length < 4) return false
  let ascending = true
  let descending = true
  for (let i = 1; i < digits.length; i += 1) {
    const diff = Number(digits.charAt(i)) - Number(digits.charAt(i - 1))
    if (diff !== 1) ascending = false
    if (diff !== -1) descending = false
  }
  return ascending || descending
}

/**
 * 判定候选号码。
 * 返回 { kind: 'phone' | 'hotline', normalized } 或 null。
 * normalized 为纯数字：+84 换成 84，+84 (0) 24 ... 中间的 0 去掉。
 */
function classifyPhone(raw) {
  let digits = asText(raw).replace(/\D/g, '')
  if (!digits) return null
  if (looksFake(digits)) return null
  if (digits.startsWith('840')) digits = `84${digits.slice(3)}`
  if (/^(?:1900|1800)/.test(digits)) {
    if (digits.length < 8 || digits.length > 11) return null
    return { kind: 'hotline', normalized: digits }
  }
  if (digits.startsWith('84')) {
    const rest = digits.slice(2)
    if (rest.startsWith('0')) return null
    if (rest.length < 9 || rest.length > 10) return null
    if (!/^[235789]/.test(rest)) return null
    return { kind: 'phone', normalized: `84${rest}` }
  }
  if (digits.startsWith('0')) {
    if (digits.length < 10 || digits.length > 11) return null
    const rest = digits.slice(1)
    if (!/^[235789]/.test(rest)) return null
    return { kind: 'phone', normalized: digits }
  }
  return null
}

/** 电话来源串：块级标签换行，行内标签换空格，再抹掉邮箱与网址，避免把网址里的数字当电话。 */
function buildPhoneSource(html) {
  return html
    .replace(new RegExp(`</?(?:${BLOCK_TAG_NAMES})\\b[^>]*>`, 'gi'), '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' ')
    .replace(/https?:\/\/[^\s"'<>]+/gi, ' ')
    .replace(/www\.[^\s"'<>]+/gi, ' ')
}

/**
 * 由号码附近的文字与区号推断用途。
 * 只看同一行内的文字：换行是块级边界，跨块的标注不属于这个号码。
 * fromText 为 true 表示用途来自页面上的文字标注，可信度高于按区号推断。
 */
function describePhoneContext(source, index, value, info) {
  const lineStart = source.lastIndexOf('\n', Math.max(0, index - 1)) + 1
  const head = source.slice(Math.max(lineStart, index - 80), index).toLowerCase()
  const limit = index + value.length
  const lineEndRaw = source.indexOf('\n', limit)
  const tail = source.slice(limit, lineEndRaw < 0 ? limit + 40 : Math.min(lineEndRaw, limit + 40)).toLowerCase()
  const window = foldVietnamese(`${head} ${tail}`)
  if (/fax/.test(window)) return { context: '传真', fromText: true }
  if (/hotline|tong dai|duong day nong/.test(window)) return { context: '热线', fromText: true }
  if (/tru so|head office|headquarter|van phong chinh|office/.test(window)) {
    return { context: '总部电话', fromText: true }
  }
  if (/di dong|mobile|cell/.test(window)) return { context: '手机', fromText: true }
  if (info.kind === 'hotline') return { context: '客服热线', fromText: true }
  const local = info.normalized.startsWith('84') ? info.normalized.slice(2) : info.normalized.replace(/^0/, '')
  if (local.startsWith('2')) {
    if (local.startsWith('24')) return { context: '河内电话', fromText: false }
    if (local.startsWith('28')) return { context: '胡志明电话', fromText: false }
    return { context: '省市电话', fromText: false }
  }
  return { context: '手机', fromText: false }
}

function collectPhones(html, outPhones, outHotlines) {
  const seen = new Set()
  const handle = (rawValue, source, index, forcedContext) => {
    const value = asText(rawValue).replace(/^[\s.,;:-]+/, '').replace(/[\s.,;:-]+$/, '')
    if (!value) return
    const info = classifyPhone(value)
    if (!info) return
    if (seen.has(info.normalized)) return
    seen.add(info.normalized)
    const described = describePhoneContext(source, index, value, info)
    // 页面文字标注优先，其次才是发现渠道，最后按区号推断
    const context = described.fromText ? described.context : forcedContext || described.context
    const item = { value, context, normalized: info.normalized }
    if (info.kind === 'hotline') {
      item.context = described.fromText ? described.context : '客服热线'
      outHotlines.push(item)
      return
    }
    outPhones.push(item)
  }

  // 一、tel: 链接。只认 href 里的 tel: 协议，不认正文里写的 "Tel:" 字样。
  // buildPhoneSource 会把标签整段去掉，所以这条必须在原始 HTML 上扫。
  const telRe = /href\s*=\s*["']?\s*tel:([^"'>]+)/gi
  let match
  while ((match = telRe.exec(html))) handle(match[1], html, match.index, 'tel 链接')

  // 二、正文。前后紧邻数字说明是更长数字串的一部分，跳过。
  const source = buildPhoneSource(html)
  const re = new RegExp(PHONE_CANDIDATE.source, 'g')
  while ((match = re.exec(source))) {
    const start = match.index
    const end = start + match[0].length
    const before = start > 0 ? source.charAt(start - 1) : ''
    const after = source.charAt(end)
    if (/\d/.test(before)) continue
    if (/\d/.test(after)) continue
    handle(match[0], source, start, '')
  }
}

// ---------------------------------------------------------------------------
// 七、WhatsApp
// ---------------------------------------------------------------------------

function collectWhatsApp(html, out) {
  const seen = new Set()
  const patterns = [
    // wa.me 短链，api.whatsapp.com 与 web.whatsapp.com 都走同一个 send 形式
    /(?:^|[^a-z0-9-])(?:[a-z0-9-]+\.)*wa\.me\/(?:\+)?(\d{7,15})/gi,
    /(?:^|[^a-z0-9-])(?:[a-z0-9-]+\.)*whatsapp\.com\/send\/?\?[^"'\s<>]*?phone=(?:\+)?(\d{7,15})/gi,
  ]
  for (const pattern of patterns) {
    const re = new RegExp(pattern.source, 'gi')
    let match
    while ((match = re.exec(html))) {
      const value = match[1]
      if (seen.has(value)) continue
      seen.add(value)
      out.push({ value, context: 'WhatsApp 链接' })
    }
  }
}

// ---------------------------------------------------------------------------
// 八、领英与社媒
// ---------------------------------------------------------------------------

/**
 * 生成域名匹配片段：允许任意子域，但不允许出现在别的域名里。
 * www.facebook.com 命中，notfacebook.com 不命中。
 */
function domainPattern(host) {
  return `(?:^|[^a-z0-9-])(?:[a-z0-9-]+\\.)*${host.replace(/\./g, '\\.')}`
}

function collectLinkedIn(html, out) {
  const seen = new Set()
  const re = new RegExp(`${domainPattern('linkedin.com')}\\/(in|company)\\/([A-Za-z0-9._%~+-]+)`, 'gi')
  let match
  while ((match = re.exec(html))) {
    const segment = match[1].toLowerCase()
    const slug = match[2].replace(/[.,;:)]+$/, '')
    if (!slug) continue
    const url = `https://linkedin.com/${segment}/${slug}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, kind: segment === 'in' ? 'person' : 'company' })
  }
}

const FACEBOOK_SKIP = new Set([
  'sharer',
  'share.php',
  'share',
  'dialog',
  'tr',
  'plugins',
  'login',
  'help',
  'policies',
  'privacy',
  'terms',
  'business',
  'ads',
  'legal',
  'watch',
  'recover',
  'settings',
  'messages',
  'notifications',
  'home.php',
  'pages',
  'profile.php',
  'events',
  'groups',
  'hashtag',
  'photo.php',
  'story.php',
  'permalink.php',
])

function collectFacebook(html, out) {
  const seen = new Set()
  const re = new RegExp(`${domainPattern('facebook.com')}\\/([A-Za-z0-9._%-]+)`, 'gi')
  let match
  while ((match = re.exec(html))) {
    const slug = match[1].replace(/[.,;:]-+$/, '')
    const lower = slug.toLowerCase()
    if (!lower) continue
    if (FACEBOOK_SKIP.has(lower)) continue
    if (lower.startsWith('sharer') || lower.startsWith('dialog') || lower.startsWith('share')) continue
    if (lower.includes('.php') || lower.includes('.aspx')) continue
    const url = `https://www.facebook.com/${slug}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle: slug })
  }
}

function collectZalo(html, out) {
  const seen = new Set()
  const re = new RegExp(`${domainPattern('zalo.me')}\\/([A-Za-z0-9._-]+)`, 'gi')
  let match
  while ((match = re.exec(html))) {
    const handle = match[1].replace(/[.,;:]-+$/, '')
    if (!handle) continue
    const url = `https://zalo.me/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle })
  }
}

function collectYouTube(html, out) {
  const seen = new Set()
  const re = new RegExp(`${domainPattern('youtube.com')}\\/(channel|@|c|user)\\/?([A-Za-z0-9._-]+)`, 'gi')
  let match
  while ((match = re.exec(html))) {
    const kind = match[1].toLowerCase()
    const handle = match[2].replace(/[.,;:]-+$/, '')
    if (!handle) continue
    const url = kind === '@' ? `https://www.youtube.com/@${handle}` : `https://www.youtube.com/${kind}/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle, kind })
  }
}

const TWITTER_SKIP = new Set([
  'intent',
  'share',
  'home',
  'i',
  'search',
  'hashtag',
  'login',
  'signup',
  'widgets',
  'privacy',
  'tos',
  'settings',
  'explore',
])

function collectTwitter(html, out) {
  const seen = new Set()
  const re = /(?:^|[^a-z0-9-])(?:[a-z0-9-]+\.)*(?:twitter|x)\.com\/([A-Za-z0-9_]+)/gi
  let match
  while ((match = re.exec(html))) {
    const handle = match[1]
    if (!handle) continue
    if (TWITTER_SKIP.has(handle.toLowerCase())) continue
    const url = `https://twitter.com/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle })
  }
}

const INSTAGRAM_SKIP = new Set([
  'p',
  'reel',
  'reels',
  'explore',
  'accounts',
  'stories',
  'tv',
  'share',
  'developer',
  'about',
  'legal',
  'privacy',
  'directory',
  'web',
  'session',
])

function collectInstagram(html, out) {
  const seen = new Set()
  const re = new RegExp(`${domainPattern('instagram.com')}\\/([A-Za-z0-9._]+)`, 'gi')
  let match
  while ((match = re.exec(html))) {
    const handle = match[1].replace(/[.,;:]+$/, '')
    if (!handle) continue
    if (INSTAGRAM_SKIP.has(handle.toLowerCase())) continue
    const url = `https://www.instagram.com/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle })
  }
}

/**
 * Telegram 的保留路径。t.me 后面这些都指向功能页，不是某个账号或群。
 * 邀请链接 t.me/+<hash> 保留，它本身就是可加入的入口。
 */
const TELEGRAM_SKIP = new Set([
  'joinchat',
  'share',
  's',
  'addstickers',
  'addemoji',
  'addtheme',
  'setlanguage',
  'proxy',
  'socks',
  'iv',
  'login',
  'contact',
  'faq',
  'apps',
])

function collectTelegram(html, out) {
  const seen = new Set()
  const re = new RegExp(`${domainPattern('t.me')}[/]([A-Za-z0-9_+][A-Za-z0-9_-]{2,63})`, 'gi')
  let match
  while ((match = re.exec(html))) {
    const handle = match[1].replace(/[-.,;:]+$/, '')
    if (!handle) continue
    // 邀请链接以 + 开头，读不出用户名，但链接本身能点开
    const isInvite = handle.charAt(0) === '+'
    if (!isInvite && TELEGRAM_SKIP.has(handle.toLowerCase())) continue
    const url = `https://t.me/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle, kind: isInvite ? 'invite' : 'account' })
  }
  // telegram.me 是旧域名，仍有站点在用
  const legacy = new RegExp(`${domainPattern('telegram.me')}[/]([A-Za-z0-9_]{3,32})`, 'gi')
  while ((match = legacy.exec(html))) {
    const handle = match[1]
    if (!handle || TELEGRAM_SKIP.has(handle.toLowerCase())) continue
    const url = `https://t.me/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle, kind: 'account' })
  }
}

/**
 * LINE 的两种落地形式：
 * 官方账号是 line.me/ti/p/~<id>（新写法在 ti 前多一段 R），短链是 lin.ee/<code>。
 * @ 开头是认证账号，~ 开头是普通账号，两种都原样保留。
 */
const LINE_SKIP = new Set(['login', 'help', 'download', 'apps', 'terms', 'privacy'])

function collectLine(html, out) {
  const seen = new Set()
  const re = new RegExp(
    `${domainPattern('line.me')}[/](?:R[/])?ti[/]p[/](~?[@~]?[A-Za-z0-9._-]+)`,
    'gi',
  )
  let match
  while ((match = re.exec(html))) {
    const handle = match[1].replace(/[.,;:]+$/, '')
    if (!handle || !/[A-Za-z0-9]/.test(handle)) continue
    if (LINE_SKIP.has(handle.replace(/^[@~]+/, '').toLowerCase())) continue
    const url = `https://line.me/R/ti/p/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle })
  }
  const short = new RegExp(`${domainPattern('lin.ee')}[/]([A-Za-z0-9._-]+)`, 'gi')
  while ((match = short.exec(html))) {
    const handle = match[1].replace(/[.,;:]+$/, '')
    if (!handle) continue
    const url = `https://lin.ee/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle })
  }
}

/**
 * 频道页是 pf.kakao.com/_<id>，开放聊天室是 open.kakao.com/o/<code>。
 * 两者是不同入口：前者能留言，后者只能进群，所以用 kind 分开。
 */
function collectKakao(html, out) {
  const seen = new Set()
  const patterns = [
    { re: `${domainPattern('pf.kakao.com')}[/](_[A-Za-z0-9]+)`, kind: 'channel' },
    { re: `${domainPattern('open.kakao.com')}[/](?:o[/])?([A-Za-z0-9]+)`, kind: 'openchat' },
  ]
  for (const item of patterns) {
    const re = new RegExp(item.re, 'gi')
    let match
    while ((match = re.exec(html))) {
      const handle = match[1].replace(/[.,;:]+$/, '')
      if (!handle) continue
      const url = item.kind === 'channel'
        ? `https://pf.kakao.com/${handle}`
        : `https://open.kakao.com/o/${handle}`
      if (seen.has(url)) continue
      seen.add(url)
      out.push({ url, handle, kind: item.kind })
    }
  }
}

/**
 * 微信没有公开的名片网址，官网上出现的方式有两种：
 * 一是 weixin.qq.com/r/<code> 这类二维码中转页，二是正文里写明「WeChat: <id>」。
 * 后者要求带冒号，不带冒号时 WeChat Vietnam 会被截成假 ID。
 */
const WECHAT_WORD_SKIP = new Set([
  'contact',
  'contacts',
  'official',
  'account',
  'business',
  'service',
  'services',
  'customer',
  'support',
  'please',
  'follow',
  'public',
  'number',
  'address',
  'website',
])

function collectWeChat(html, out) {
  const seen = new Set()
  const push = (handle, url, kind) => {
    const key = handle.toLowerCase()
    if (!handle || seen.has(key)) return
    seen.add(key)
    out.push({ url, handle, kind })
  }

  const re = new RegExp(`${domainPattern('(?:weixin.qq|u.wechat).com')}[/](?:r[/])?([A-Za-z0-9_-]{4,32})`, 'gi')
  let match
  while ((match = re.exec(html))) {
    const handle = match[1].replace(/[.,;:]+$/, '')
    if (!handle || WECHAT_WORD_SKIP.has(handle.toLowerCase())) continue
    push(handle, `https://u.wechat.com/${handle}`, 'profile')
  }

  // 正文标号：WeChat ID: xxx / 微信号：xxx / Weixin: xxx
  const label = /(?:wechat|weixin|微信)\s*(?:id|号|號|账号|帳號)?\s*[:：]\s*([A-Za-z][-_A-Za-z0-9]{5,19})/gi
  while ((match = label.exec(html))) {
    const handle = match[1].replace(/[-_]+$/, '')
    if (!handle) continue
    if (WECHAT_WORD_SKIP.has(handle.toLowerCase())) continue
    push(handle, '', 'label')
  }
}

// ---------------------------------------------------------------------------
// 九、联系页链接
// ---------------------------------------------------------------------------

function absoluteUrl(href, base) {
  const raw = asText(href).trim()
  if (!raw) return null
  if (/^(?:mailto:|tel:|sms:|javascript:|data:|#)/i.test(raw)) return null
  let url
  try {
    url = base ? new URL(raw, base) : new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  url.hash = ''
  let text = url.href
  if (text.endsWith('/')) text = text.slice(0, -1)
  return text
}

function sameSite(url, target) {
  let host
  try {
    host = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  const site = asText(target).trim().toLowerCase().replace(/^www\./, '')
  if (!site) return false
  const short = host.replace(/^www\./, '')
  return short === site || short.endsWith(`.${site}`)
}

/** 只取路径与查询串打分。域名本身不参与，避免域名里恰好带 info、team 这类词时抬分。 */
function urlPathText(url) {
  try {
    const parsed = new URL(url)
    return `${parsed.pathname}${parsed.search}`
  } catch {
    return asText(url)
  }
}

function scoreContactLink(url, text) {
  const hasText = /[0-9A-Za-z\u00C0-\u1EF9]/.test(text)
  const raw = `${urlPathText(url)} ${hasText ? text : ''}`.toLowerCase()
  const folded = foldVietnamese(raw)
  const hit = (hint) => {
    const lower = hint.toLowerCase()
    return raw.includes(lower) || folded.includes(foldVietnamese(lower))
  }
  let score = 0
  for (const hint of CONTACT_PATH_HINTS) {
    if (hit(hint)) score += 8
  }
  for (const hint of SUPPORT_PATH_HINTS) {
    if (hit(hint)) score += 4
  }
  for (const hint of NEGATIVE_PATH_HINTS) {
    if (hit(hint)) score -= 10
  }
  return score
}

function collectContactPageLinks(html, domain, pageUrl) {
  const target = asText(domain).trim().toLowerCase().replace(/^www\./, '')
  if (!target) return []
  const byUrl = new Map()
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi
  let match
  while ((match = re.exec(html))) {
    const attrs = parseAttributes(match[1])
    const href = attrs.href || ''
    if (!href) continue
    const url = absoluteUrl(href, pageUrl)
    if (!url) continue
    if (!sameSite(url, target)) continue
    const text = stripHtml(match[2]).trim()
    const score = scoreContactLink(url, text)
    if (score <= 0) continue
    const previous = byUrl.get(url)
    if (previous) {
      if (score > previous.score) previous.score = score
      if (!previous.text && text) previous.text = text
      continue
    }
    byUrl.set(url, { url, text, score })
  }
  const list = Array.from(byUrl.values())
  list.sort((a, b) => b.score - a.score)
  return list
}

/**
 * 列出页面上的同域链接，按原文顺序去重。
 *
 * 只做解析，不打分。找联系页（collectContactPageLinks）和找工作区页用的词表完全不同，
 * 用一套打分混着挑会让两种页面互相挤掉名额，所以打分交给调用方。
 * max 是上限，只截不排序；默认 400 足够覆盖导航栏加页脚。
 */
export function listSameSiteLinks(html, domain, pageUrl, options) {
  const target = asText(domain).trim().toLowerCase().replace(/^www\./, '')
  if (!target) return []
  const opts = options !== null && typeof options === 'object' ? options : {}
  const max = Number.isFinite(opts.max) ? opts.max : 400
  const seen = new Set()
  const list = []
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi
  let match
  while ((match = re.exec(html))) {
    const attrs = parseAttributes(match[1])
    const href = attrs.href || ''
    if (!href) continue
    // 锚点、javascript:、mailto: 都不是可抓页面。
    if (/^(#|javascript:|mailto:|tel:)/i.test(href.trim())) continue
    const url = absoluteUrl(href, pageUrl)
    if (!url) continue
    if (!sameSite(url, target)) continue
    if (seen.has(url)) continue
    seen.add(url)
    list.push({ url, text: stripHtml(match[2]).trim() })
    if (list.length >= max) break
  }
  return list
}

// ---------------------------------------------------------------------------
// 十、extractContacts
// ---------------------------------------------------------------------------

/** 去掉注释、脚本块，并解码实体。注释删成空串，中间插注释的邮箱因此变连续。 */
function prepareHtml(html) {
  let out = asText(html)
  out = out.replace(/<!--[\s\S]*?-->/g, '')
  out = out.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  out = decodeEntities(out)
  return out
}

/**
 * 从一张官网页面上抽取联系方式。
 * options.domain 决定联系页链接的同域过滤，不给时 contactPageLinks 为空数组。
 * options.pageUrl 作为相对链接的基准地址。
 * options.companyName 仅随参数传入，不参与过滤。
 */
export function extractContacts(html, options) {
  const result = {
    emails: [],
    phones: [],
    whatsapp: [],
    hotlines: [],
    linkedin: [],
    socials: {
      facebook: [],
      zalo: [],
      youtube: [],
      twitter: [],
      instagram: [],
      telegram: [],
      line: [],
      kakao: [],
      wechat: [],
    },
    contactPageLinks: [],
  }
  const raw = asText(html)
  if (!raw) return result
  const opts = options !== null && typeof options === 'object' ? options : {}
  const domain = typeof opts.domain === 'string' ? opts.domain : ''
  const pageUrl = typeof opts.pageUrl === 'string' ? opts.pageUrl : ''
  const prepared = prepareHtml(raw)
  const footerRanges = collectFooterRanges(prepared)
  collectEmails(prepared, footerRanges, result.emails)
  collectPhones(prepared, result.phones, result.hotlines)
  collectWhatsApp(prepared, result.whatsapp)
  collectLinkedIn(prepared, result.linkedin)
  collectFacebook(prepared, result.socials.facebook)
  collectZalo(prepared, result.socials.zalo)
  collectYouTube(prepared, result.socials.youtube)
  collectTwitter(prepared, result.socials.twitter)
  collectInstagram(prepared, result.socials.instagram)
  collectTelegram(prepared, result.socials.telegram)
  collectLine(prepared, result.socials.line)
  collectKakao(prepared, result.socials.kakao)
  collectWeChat(prepared, result.socials.wechat)
  result.contactPageLinks = collectContactPageLinks(prepared, domain, pageUrl)
  return result
}

// ---------------------------------------------------------------------------
// 十一、parseSerp
// ---------------------------------------------------------------------------

function isGoogleHost(host) {
  const name = asText(host).toLowerCase()
  if (!name) return true
  if (name === 'google' || name.startsWith('google.')) return true
  if (/(?:^|\.)google\.[a-z]{2,3}(?:\.[a-z]{2,3})?$/.test(name)) return true
  if (/(?:^|\.)googleusercontent\.com$/.test(name)) return true
  if (/(?:^|\.)gstatic\.com$/.test(name)) return true
  if (/(?:^|\.)googleapis\.com$/.test(name)) return true
  if (/(?:^|\.)googlesyndication\.com$/.test(name)) return true
  if (/(?:^|\.)googleadservices\.com$/.test(name)) return true
  if (/(?:^|\.)youtube\.com$/.test(name) || name === 'youtu.be') return true
  return false
}

/** 把结果链接还原成目标网址。广告、谷歌自身、站内相对链接一律返回 null。 */
function unwrapSerpHref(href) {
  const raw = asText(href).trim()
  if (!raw) return null
  if (/^(?:javascript:|data:|#)/i.test(raw)) return null
  if (/aclk|\/pagead\/|googlesyndication|googleadservices/i.test(raw)) return null
  const decoded = decodeEntities(raw)
  const marker = decoded.indexOf('/url?')
  if (marker >= 0) {
    const target = readQueryParam(decoded.slice(marker + '/url?'.length), 'q')
    if (!target) return null
    return stripWrappingQuotes(target)
  }
  if (decoded.startsWith('/')) return null
  const withScheme = decoded.startsWith('//') ? `https:${decoded}` : decoded
  if (!/^https?:\/\//i.test(withScheme)) return null
  return stripWrappingQuotes(withScheme)
}

/**
 * 从结果的显示网址（cite）还原目标网址。
 * 谷歌现在把真实地址藏在 `/goto?url=<不透明串>` 里，href 里解不出来，
 * 能用的只剩 cite。实测 `"@liteon.com"` 的 11 条结果全是 /goto 包装。
 *
 * cite 形如 `https://www.qisda.com › contact`，箭头后面是路径段。
 * 实测 24 个账户的搜索页共 352 条 cite，其中 306 条带路径，136 条含省略号。
 * 路径是 SERP 跟抓唯一能拿到的新页面，丢掉路径等于把这条通道退化成重抓首页。
 * 省略号表示谷歌截断了路径，这时只能给到 origin。
 */
function citeToUrl(cite) {
  const text = asText(cite).replace(/\s+/g, ' ').trim()
  if (!text) return { url: '', originOnly: true }
  const parts = text.split('›')
  const head = parts[0].trim()
  if (!head) return { url: '', originOnly: true }
  const withScheme = /^https?:\/\//i.test(head) ? head : `https://${head}`
  let parsed
  try {
    parsed = new URL(withScheme)
  } catch {
    return { url: '', originOnly: true }
  }
  if (!parsed.hostname.includes('.') || isGoogleHost(parsed.hostname)) return { url: '', originOnly: true }
  const origin = `${parsed.protocol}//${parsed.host}`
  const segments = []
  for (const raw of parts.slice(1)) {
    const segment = raw.trim()
    // 省略号、空段、带空格的段都不是可用路径。
    // 截断可能出现在段内，如 `index.php › c...`，拼出来的地址是错的，只能退到 origin。
    if (!segment) continue
    if (segment.includes('...') || segment.includes('…')) return { url: origin, originOnly: true }
    if (!/^[A-Za-z0-9._~!$&'()*+,;=:@%/-]+$/.test(segment)) return { url: origin, originOnly: true }
    segments.push(segment.replace(/^\/+|\/+$/g, ''))
  }
  const path = segments.filter(Boolean).join('/')
  if (!path) return { url: origin, originOnly: true }
  return { url: `${origin}/${path}`, originOnly: false }
}

function extractTitle(inner) {
  const h3 = /<h3\b[^>]*>([\s\S]*?)<\/h3\s*>/i.exec(inner)
  return stripHtml(h3 ? h3[1] : inner).trim()
}

function extractCite(inner) {
  const cite = /<cite\b[^>]*>([\s\S]*?)<\/cite\s*>/i.exec(inner)
  if (!cite) return ''
  return stripHtml(cite[1]).trim()
}

/**
 * 找摘要块。class 里带 VwiC3b、IsZvec、st 三种之一的 span 或 div。
 * 用开标签匹配而不是成对标签匹配，避免外层 div 把内层摘要块一并吞掉。
 */
function findSnippetText(html) {
  const openRe = /<(span|div)\b([^>]*)>/gi
  let match
  let fallback = ''
  while ((match = openRe.exec(html))) {
    const attrs = parseAttributes(match[2])
    const tokens = (attrs.class || '').split(/\s+/).filter(Boolean)
    if (!tokens.some((token) => token === 'VwiC3b' || token === 'IsZvec' || token === 'st')) continue
    const rest = html.slice(match.index + match[0].length)
    const stop = rest.search(/<\/(?:span|div)\s*>/i)
    const inner = stop >= 0 ? rest.slice(0, stop) : rest.slice(0, 600)
    const text = stripHtml(inner).trim()
    if (!text) continue
    if (text.length >= 15) return text
    if (!fallback) fallback = text
  }
  return fallback
}

/**
 * 解析谷歌搜索结果页，只取自然结果。
 * 三条路：href 里能读出网址、只有 /url?q= 包装、只剩 cite 显示的域名。
 * 第三条是现在谷歌实际给出的形态：真实地址在 `/goto?url=<不透明串>` 里，
 * 解不出来，只能用 cite 的域名。同域名只留第一条。
 *
 * 同域名后面的结果不丢路径：一个域名常常出现三到四行（首页、联系我们、某栏目），
 * 只有一行能进 out，但其余行的 cite 路径是搜索页唯一能给出的新页面。
 * 实测 24 个账户的搜索页解析出 94 条结果、21 条自家域名命中，其中只有 5 条自带路径，
 * 另外 7 条路径全部来自被去重丢掉的那几行。路径挂进 paths，由调用方决定抓哪几个。
 */
export function parseSerp(html) {
  const out = []
  const source = asText(html)
  if (!source) return out
  const cleaned = source
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')

  const anchors = []
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi
  let match
  while ((match = anchorRe.exec(cleaned))) {
    anchors.push({
      start: match.index,
      end: match.index + match[0].length,
      attrs: parseAttributes(match[1]),
      inner: match[2],
    })
  }

  // 自然结果的标题在 h3 里。没有 h3 时退到带 cite 的锚点，再退到全部锚点。
  // 不能因为锚点里有 img 就丢：真实结果锚点里带着站点图标，图片结果靠空标题与图片后缀排除。
  let pool = anchors.filter((a) => /<h3\b/i.test(a.inner))
  if (pool.length === 0) pool = anchors.filter((a) => /<cite\b/i.test(a.inner))
  if (pool.length === 0) pool = anchors

  const seenDomains = new Map()
  for (const anchor of pool) {
    const cite = extractCite(anchor.inner)
    const hrefUrl = unwrapSerpHref(anchor.attrs.href || '')
    const fromCite = hrefUrl ? { url: '', originOnly: true } : citeToUrl(cite)
    const url = hrefUrl || fromCite.url
    if (!url) continue
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      continue
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue
    const host = parsed.hostname.toLowerCase()
    if (isGoogleHost(host)) continue
    const path = parsed.pathname.toLowerCase()
    if (IMAGE_EXTENSIONS.some((ext) => path.endsWith(ext))) continue
    const domain = host.replace(/^www\./, '')
    if (!domain) continue
    const title = extractTitle(anchor.inner)
    if (!title) continue
    const originOnly = Boolean(hrefUrl) ? !hrefUrl : fromCite.originOnly
    const kept = seenDomains.get(domain)
    if (kept) {
      if (!originOnly && url !== kept.url && !kept.paths.some((item) => item.url === url)) {
        kept.paths.push({ url, title })
      }
      continue
    }
    const near = cleaned.slice(anchor.end, anchor.end + 4000)
    const snippet = findSnippetText(anchor.inner) || findSnippetText(near)
    const record = {
      title,
      url,
      displayUrl: cite || url,
      snippet,
      domain,
      // 只有 origin：真实路径被 /goto 包装吞掉、cite 里也没有可用路径。
      originOnly,
      // 同一域名下被去重掉的带路径结果。
      paths: [],
    }
    seenDomains.set(domain, record)
    out.push(record)
  }
  if (out.length > 0) return out

  // 兜底：整页只按 cite 抽域名，标题取 cite 前最近的 h3。
  const citeRe = /<cite\b[^>]*>([\s\S]*?)<\/cite\s*>/gi
  while ((match = citeRe.exec(cleaned))) {
    const fromCite = citeToUrl(match[1])
    const url = fromCite.url
    if (!url) continue
    let parsed
    try {
      parsed = new URL(url)
    } catch {
      continue
    }
    if (isGoogleHost(parsed.hostname)) continue
    const domain = parsed.hostname.toLowerCase().replace(/^www\./, '')
    if (!domain) continue
    const kept = seenDomains.get(domain)
    if (kept) {
      if (!fromCite.originOnly && url !== kept.url && !kept.paths.some((item) => item.url === url)) {
        kept.paths.push({ url, title: '' })
      }
      continue
    }
    const before = cleaned.slice(Math.max(0, match.index - 4000), match.index)
    const titles = before.match(/<h3\b[^>]*>[\s\S]*?<\/h3\s*>/gi) || []
    const title = titles.length > 0 ? extractTitle(titles[titles.length - 1]) : domain
    if (!title) continue
    const record = {
      title,
      url,
      displayUrl: stripHtml(match[1]).trim() || url,
      snippet: findSnippetText(cleaned.slice(match.index, match.index + 2000)),
      domain,
      originOnly: fromCite.originOnly,
      paths: [],
    }
    seenDomains.set(domain, record)
    out.push(record)
  }
  return out
}

// ---------------------------------------------------------------------------
// 十二、extractSerpEmails
// ---------------------------------------------------------------------------

/**
 * 从搜索结果页里取自家域名邮箱。
 *
 * 谷歌摘要里常直接写着邮箱（`Email: sales@x.com`、`[title, "Hỗ trợ kỹ thuật: a@x.com"]`），
 * 这些地址只在搜索页上出现，落在正文里而没有对应的可抓页面。
 * 实测 24 个账户的搜索页共捞到 11 个自家域名地址，其中 9 个库里原本没有。
 *
 * 两个假阳性来源必须挡掉，都是查询词回显：
 * 一是 `/search?q="%22@域名"` 这类链接属性，二是 `AF_initDataCallback` 里
 * `u003d%22@域名` 这类转义串。两者都带百分号，按百分号一刀切即可。
 *
 * 只留自家域名（含子域），因为搜索页上还印着别家公司与目录站的地址。
 * html 里保留 script 块：真实地址大多在谷歌的数据块里，剥掉脚本只剩一半。
 */
export function extractSerpEmails(html, options) {
  const out = []
  const raw = asText(html)
  if (!raw) return out
  const opts = options !== null && typeof options === 'object' ? options : {}
  const domain = asText(opts.domain).trim().toLowerCase().replace(/^www\./, '')
  if (!domain) return out

  // 先删链接属性再扫正文：属性值是查询词回显的入口，删掉它不影响正文里的地址。
  const cleaned = decodeEntities(raw)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\b(?:href|src|action|content|data-url|data-href|data-ved|ping)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ' ')
    .replace(/https?:\/\/[^\s"'<>\\]+/g, ' ')

  const seen = new Set()
  const re = new RegExp(EMAIL_CANDIDATE.source, 'g')
  let match
  while ((match = re.exec(cleaned))) {
    const address = match[0].trim().toLowerCase()
    if (!address || seen.has(address)) continue
    // 百分号只会出现在被转义或编码过的查询词里，不是地址本身
    if (address.includes('%')) continue
    if (!isDeliverableEmail(address)) continue
    const at = address.lastIndexOf('@')
    const mailDomain = address.slice(at + 1)
    if (mailDomain !== domain && !mailDomain.endsWith(`.${domain}`)) continue
    seen.add(address)
    out.push({ address, context: '搜索结果摘要' })
  }
  return out
}

// ---------------------------------------------------------------------------
// 十三、rankContactPages
// ---------------------------------------------------------------------------

/**
 * 按分数从高到低取前 maxPages 个联系页。
 * 同分数保持传入顺序。maxPages 默认 3，为 0 或负数时返回空数组。
 */
export function rankContactPages(links, options) {
  const list = Array.isArray(links) ? links.filter((item) => item && typeof item === 'object') : []
  const opts = options !== null && typeof options === 'object' ? options : {}
  const raw = opts.maxPages
  let maxPages
  if (raw === undefined || raw === null) maxPages = 3
  else {
    const number = Number(raw)
    maxPages = Number.isFinite(number) ? Math.floor(number) : 3
  }
  if (maxPages <= 0 || list.length === 0) return []
  const sorted = list.slice()
  sorted.sort((a, b) => Number(b.score || 0) - Number(a.score || 0))
  return sorted.slice(0, maxPages)
}
