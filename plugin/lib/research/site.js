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

/**
 * 免费邮箱品牌。与上面那张表的分工：这张表按「域名第一段」比对，
 * 覆盖同一品牌的其他国别后缀与别名，上面那张表按全名精确比对。
 *
 * 为什么需要它：实测 A00034 的候选里有 yahoo.co.in，A00051 的候选里有
 * yahoo.it、yahoo.fr、rocketmail.com、freemail.hu、virgilio.it、bredband.net、
 * bluemail.ch。精确比对只能剔掉 gmail.com 这一类，剩下十几条同一性质的地址
 * 仍然会被当成公司官网去抓。
 *
 * 表里的词都取「整段相等」，不做包含匹配：live.com 命中，livein.vn 不命中。
 * 故意不收 mail、email、web 这类通用词，公司名里太常见。
 */
export const FREE_MAIL_BRANDS = new Set([
  'gmail', 'googlemail', 'yahoo', 'ymail', 'rocketmail',
  'hotmail', 'outlook', 'msn', 'icloud', 'protonmail', 'aol',
  'gmx', 'freemail', 'virgilio', 'bluemail', 'bredband', 'tiscali',
  'libero', 'seznam', 'rediffmail',
])

/**
 * 这个域名是不是一个私人邮箱域名，不能当公司官网候选。
 *
 * 判据是「域名第一段等于免费邮箱品牌」。yahoo.co.in 的第一段是 yahoo，
 * 命中；acme-yahoo.com 的第一段是 acme-yahoo，不命中。
 *
 * @param {string} domain 已归一化的小写域名
 * @returns {boolean}
 */
export function isPersonalEmailDomain(domain) {
  const value = String(domain || '').trim().toLowerCase()
  if (value === '') return false
  if (PERSONAL_EMAIL_DOMAINS.has(value)) return true
  const first = value.split('.')[0]
  return FREE_MAIL_BRANDS.has(first)
}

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

/**
 * 号码归一：只留数字，剥掉国家码与前导零。
 *
 * 同一个号码在页面上有三种写法：wa.me/84912345678、WhatsApp: +84 912 345 678、
 * 本地写法 0912 345 678。只剥非数字会得到 84912345678 与 0912345678 两个不同值，
 * 同一个人会被记两次。这里统一到主干，用于去重。
 * 只认越南与中国两套国家码，其余原样保留：猜错前缀比多记一条更糟。
 */
function phoneKey(digits) {
  let out = String(digits || '').replace(/\D/g, '')
  if (out.startsWith('0084')) out = out.slice(4)
  else if (out.startsWith('84') && out.length > 10) out = out.slice(2)
  else if (out.startsWith('0086')) out = out.slice(4)
  else if (out.startsWith('86') && out.length > 11) out = out.slice(2)
  return out.replace(/^0+/, '')
}

function collectWhatsApp(html, out) {
  const seen = new Set()
  const patterns = [
    // wa.me 短链，api.whatsapp.com 与 web.whatsapp.com 都走同一个 send 形式
    /(?:^|[^a-z0-9-])(?:[a-z0-9-]+\.)*wa\.me\/(?:\+)?(\d{7,15})/gi,
    /(?:^|[^a-z0-9-])(?:[a-z0-9-]+\.)*whatsapp\.com\/send\/?\?[^"'\s<>]*?phone=(?:\+)?(\d{7,15})/gi,
    // 手机点开直接进 App 的协议形式，不经过网页
    /whatsapp:\/\/send\?[^"'\s<>]*?phone=(\+?\d[\d\s().-]{6,20}\d)/gi,
    // 正文里直接印号码。越南站常见「WhatsApp: +84 912 345 678」这种写法，
    // 没有任何链接可抓，只能按标签加号码的位置关系取。
    // 分隔段排除 + 号：写 [^a-z0-9] 的话，贪婪匹配会把 +84 的 + 一起吃进分隔段，
    // 号码就退化成 84 开头，与另一处 wa.me/84912345678 去重时还被判成不同号码。
    /whatsapp[^a-z0-9+]{0,12}(\+?\d[\d\s().-]{6,20}\d)/gi,
  ]
  for (const pattern of patterns) {
    const re = new RegExp(pattern.source, 'gi')
    let match
    while ((match = re.exec(html))) {
      const raw = String(match[1] || '').trim()
      const digits = raw.replace(/\D/g, '')
      // 太短是门牌号或邮编，太长是账号 ID，两种都不是电话
      if (digits.length < 8 || digits.length > 15) continue
      const key = phoneKey(digits)
      if (!key || seen.has(key)) continue
      seen.add(key)
      out.push({ value: /^\+/.test(raw) ? `+${digits}` : digits, context: 'WhatsApp 链接' })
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

/**
 * Zalo 的保留路径。这些是 Zalo 自己的功能页，不是某个账号。
 *
 * 为什么必须列：zalo.me 后面跟什么都长得像句柄。实测 anphatpc.com.vn 的页面里
 * 有 zalo.me/plugins（SDK 脚本地址），旧实现把它当成句柄存成「这个人的 Zalo」，
 * 比抽不到更糟：抽不到是缺数据，抽错是假数据。
 */
const ZALO_SKIP = new Set([
  'plugins', 'share', 'sharezalo', 'oa', 'sdk', 'login',
  'download', 'app', 'help', 'official', 'zalo',
])

function collectZalo(html, out) {
  const seen = new Set()
  const re = new RegExp(`${domainPattern('zalo.me')}\\/([A-Za-z0-9._-]+)`, 'gi')
  let match
  while ((match = re.exec(html))) {
    const handle = match[1].replace(/[.,;:]-+$/, '')
    if (!handle) continue
    if (ZALO_SKIP.has(handle.toLowerCase())) continue
    // 句柄三态：手机号（9 位以上，可带点分隔）、Zalo 内部 ID（纯数字十几位）、带字母的自定名。
    // 纯几位数字不是账号，是页码或编号，当句柄存下来就是假数据。
    const plain = handle.replace(/\./g, '')
    const digitsOnly = /^\d+$/.test(plain)
    if (digitsOnly && plain.length < 9) continue
    if (!digitsOnly && !/[A-Za-z]/.test(handle)) continue
    const url = `https://zalo.me/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle })
  }

  // OA 是官方账号，网页上常写成 zalo.me/oa/<id>，id 才是账号。
  // 旧实现把路径段 oa 当成句柄，等于把「官方账号」四个字记成了账号名。
  const oa = new RegExp(`${domainPattern('zalo.me')}\\/oa\\/([0-9]{6,25})`, 'gi')
  while ((match = oa.exec(html))) {
    const handle = match[1]
    const url = `https://zalo.me/oa/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle, kind: 'oa' })
  }

  // 挂件：<div class="zalo-chat-widget" data-oaid="1234567890123456789">
  // 这类页面没有任何 zalo.me 链接，只有这个 data 属性。只抓链接会整类漏掉。
  const widget = /data-oaid\s*=\s*["']([0-9]{6,25})["']/gi
  while ((match = widget.exec(html))) {
    const handle = match[1]
    const url = `https://zalo.me/oa/${handle}`
    if (seen.has(url)) continue
    seen.add(url)
    out.push({ url, handle, kind: 'oa' })
  }

  // 正文标号：Zalo: 0912.345.678 / Zalo 0912 345 678 / Zalo: +84 912 345 678
  // 越南站大量用这种写法，一个 zalo.me 链接都没有。只抓链接会漏掉这些。
  // 必须带冒号或空格分隔且后面紧跟号码，否则 "Zalo Vietnam" 之类会把品牌词当号码。
  const text = /zalo\s*[:：]?\s*(\+?\d[\d\s().-]{7,18}\d)/gi
  while ((match = text.exec(html))) {
    const raw = String(match[1] || '').trim()
    const digits = raw.replace(/\D/g, '')
    // 太短是门牌号或邮编，太长是账号 ID，都不是电话
    if (digits.length < 9 || digits.length > 15) continue
    const key = phoneKey(digits)
    if (!key) continue
    // 同一个号码常常既有 zalo.me 链接、又在正文标了一遍。按号码主干去重，
    // 否则同一个人会出现两条 Zalo，界面上看着像两个账号。
    if (out.some((item) => phoneKey(String(item.handle || '').replace(/\./g, '')) === key)) continue
    out.push({ url: '', handle: /^\+/.test(raw) ? `+${digits}` : digits, kind: 'text' })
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
// 九、Viber（记录用，不进评分）
// ---------------------------------------------------------------------------

/**
 * Viber 的两种形式：协议头 viber://chat?number=<号码> / viber://add?number=，
 * 以及邀请页 invite.viber.com/?g2=<不透明串>。
 *
 * 为什么单独一组而不是并进 socials：Viber 不在触达通道表里，没有权重、不进分数。
 * 抽到就记在 contact.viber 上，界面放在「其他通道」里展示。
 * 放进 socials 会被 SOCIAL_FIELDS 扫到，进而改变 reachReady 的判定，那就等于
 * 悄悄改了口径；这笔账要先算清楚才能加，不能顺手带进来。
 */
function collectViber(html, out) {
  const seen = new Set()
  const patterns = [
    /viber:\/\/(?:chat|add)\?(?:[^"'\s<>]*?&)?(?:number|phone)=(\+?\d[\d\s().-]{6,20}\d)/gi,
    /(?:^|[^a-z0-9-])(?:[a-z0-9-]+\.)*invite\.viber\.com\/?\?(?:[^"'\s<>]*?&)?g2=([A-Za-z0-9_=+-]{6,})/gi,
  ]
  for (const pattern of patterns) {
    const re = new RegExp(pattern.source, 'gi')
    let match
    while ((match = re.exec(html))) {
      const raw = String(match[1] || '').trim()
      if (!raw) continue
      const digits = raw.replace(/\D/g, '')
      const isNumber = /^[+\d\s().-]+$/.test(raw)
      if (isNumber && (digits.length < 8 || digits.length > 15)) continue
      const value = isNumber ? (/^\+/.test(raw) ? `+${digits}` : digits) : raw
      if (seen.has(value)) continue
      seen.add(value)
      out.push({ value, kind: isNumber ? 'number' : 'invite' })
    }
  }
}

// ---------------------------------------------------------------------------
// 十、城市
// ---------------------------------------------------------------------------

/**
 * 从网页正文认出所在城市。
 *
 * 只有两种情形给值，其余一律返回空串：
 *
 * 1. 全文只提到一座城。这是最干净的情形，多页投票也靠它。
 * 2. 全文提到多座城，但「地址标签」后面那一小段里只有一座。「Địa chỉ: 123 Nguyễn
 *    Văn Linh, Quận 7, TP. Hồ Chí Minh」这种明确写总部的页面属于这一类。
 *
 * 不给值的情形：分店官网在页脚列了一串门店城市（实测 anphatpc.com.vn 4 座、
 * carlsbergvietnam.vn 5 座），地址段里也是「Văn phòng Huế / Văn phòng Hà Nội /
 * Văn phòng Hồ Chí Minh」并列。这种页面没有「总部在哪」的答案，按最高频猜会把
 * 总部写成最大的门店。写错的城市会一路带进开发信，代价比留空大得多。
 *
 * 地址标签只收「Địa chỉ / Trụ sở / Address / Head office」这类。
 * 不能收「Văn phòng」：越南电商站的导航菜单里「Văn Phòng」是笔记本分类名
 * （Laptop Văn Phòng），实测 5 个站点全部因此命中错误的城市。
 *
 * 匹配做在去声调后的文本上，别名表也全部是小写无调形式；带调写法先归一再比。
 * 整词匹配而不是子串：'hue' 不能命中 'hueston'，'vinh' 不能命中 'vinh phuc'。
 */
const ADDRESS_LABELS = [
  'dia chi', 'tru so', 'tru so chinh',
  'address', 'head office', 'headquarters',
]

/** 整词是否出现在补过边界的串里。token 已经是去调、只留字母数字小写。 */
function containsWord(padded, token) {
  return token !== '' && padded.includes(` ${token} `)
}

/** 归一成「前后各留一个空格、只留字母数字」的串，整词匹配时判边界用。 */
function wordPadded(text) {
  const folded = foldVietnamese(String(text || ''))
  return ` ${folded.replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()} `
}

/** 城市条目里的全部写法，已归一。 */
function cityTokens(entry) {
  const names = [entry.city, ...(Array.isArray(entry.aliases) ? entry.aliases : [])]
  const out = []
  for (const name of names) {
    const token = foldVietnamese(String(name)).replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()
    if (token && !out.includes(token)) out.push(token)
  }
  return out
}

/** 一段文本里出现了哪些城（按城市去重，不按别名）。 */
function citiesIn(padded, table) {
  const hits = []
  for (const entry of table) {
    const city = entry && entry.city ? String(entry.city) : ''
    if (!city) continue
    if (cityTokens(entry).some((token) => containsWord(padded, token))) hits.push(city)
  }
  return hits
}

export function parseCity(html, geo, country) {
  const table = country && geo ? geo[country] : null
  if (!Array.isArray(table) || table.length === 0) return ''
  const text = stripHtml(asText(html))
  if (!text) return ''
  const padded = wordPadded(text)

  const all = citiesIn(padded, table)
  if (all.length === 0) return ''
  // 全文只有一座城：直接给，不需要上下文判断。
  if (all.length === 1) return all[0]

  // 多座城：只看地址标签后面那一小段。取 120 个字符，够容纳一个越南完整地址，
  // 又不会把下一段另一座城的地址也圈进来。
  for (const label of ADDRESS_LABELS) {
    let from = 0
    while (true) {
      const at = padded.indexOf(` ${label} `, from)
      if (at < 0) break
      from = at + 1
      const hits = citiesIn(padded.slice(at, at + 120 + label.length), table)
      if (hits.length === 1) return hits[0]
      // 这一段里有零座城或好几座城，都不算数，继续找下一个标签位置。
    }
  }
  return ''
}

// ---------------------------------------------------------------------------
// 十一、抽不到的原因
// ---------------------------------------------------------------------------

/**
 * 每个通道在页面上的四态。
 *
 * 为什么要这个：旧实现只回一个计数，界面看到「WhatsApp 0 个」时无法区分
 * 「这个页面确实没放 WhatsApp」和「抽取器坏了」。前者是数据事实，后者是 bug，
 * 混在一个 0 里，谁也没法判断该修哪边。
 *
 * - found：抽到了值
 * - missed：页面里有该通道的**链接或协议形式**，但抽取器没匹配出值。这是抽取器
 *   的缺口，要修代码。
 * - mentioned：页面只提到这个名字（统计像素、按钮文案、CSS 类名、正文里的品牌词），
 *   没有任何账号形式。这不是缺口，改抽取器也拿不到东西。
 * - absent：页面里连关键词都没有。
 *
 * 区分 missed 与 mentioned 的判据是「有没有账号形式的痕迹」：zalo.me/ 这类域名，
 * 或者 viber:// 这类协议头。实测 viettelstore.vn 出现 3 次 zalo，全是
 * `-- Zalo pixel --` 注释与 `.icon-zalo` 样式；fct.vn 出现 2 次，全是
 * JSON 里的 `"ctaZalo":"Chat qua Zalo"` 按钮文案。两者都只有名字没有账号，
 * 归 mentioned 才不会被人当成「抽取器又坏了」跑去修一个不存在的 bug。
 */
const CHANNEL_KEYWORDS = {
  whatsapp: /whatsapp|wa\.me/i,
  zalo: /zalo/i,
  telegram: /t\.me|telegram/i,
  line: /line\.me|lin\.ee|\bLINE\b/,
  kakao: /kakao/i,
  wechat: /wechat|weixin|微信/i,
  viber: /viber/i,
}

/** 各通道「账号形式」的痕迹。命中说明页面上真有账号位，抽取器却没拿到。 */
const CHANNEL_ACCOUNT_TRACES = {
  whatsapp: /wa\.me\/|whatsapp\.com\/send|whatsapp:\/\//i,
  zalo: /zalo\.me\/|data-oaid/i,
  telegram: /t\.me\/|telegram\.me\//i,
  line: /line\.me\/|lin\.ee\//i,
  kakao: /(?:pf|open)\.kakao\.com\//i,
  wechat: /weixin\.qq\.com\/|u\.wechat\.com\/|wechat\s*(?:id|号|號|账号|帳號)?\s*[:：]/i,
  viber: /viber:\/\/|invite\.viber\.com/i,
}

export function extractorReport(html, result) {
  const raw = asText(html)
  const data = result || {}
  const socials = data.socials || {}
  const counts = {
    emails: (data.emails || []).length,
    phones: (data.phones || []).length,
    whatsapp: (data.whatsapp || []).length,
    zalo: (socials.zalo || []).length,
    telegram: (socials.telegram || []).length,
    line: (socials.line || []).length,
    kakao: (socials.kakao || []).length,
    wechat: (socials.wechat || []).length,
    viber: (data.viber || []).length,
  }
  const report = {}
  for (const [key, count] of Object.entries(counts)) {
    const keyword = CHANNEL_KEYWORDS[key]
    const trace = CHANNEL_ACCOUNT_TRACES[key]
    let state = 'absent'
    if (count > 0) state = 'found'
    else if (trace && trace.test(raw)) state = 'missed'
    else if (keyword && keyword.test(raw)) state = 'mentioned'
    report[key] = { count, state }
  }
  return report
}

// ---------------------------------------------------------------------------
// 十二、联系页链接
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
// 十三、extractContacts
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
 * options.geo / options.country 都给了才解析城市，否则 city 为空串。
 */
export function extractContacts(html, options) {
  const result = {
    emails: [],
    phones: [],
    whatsapp: [],
    hotlines: [],
    linkedin: [],
    viber: [],
    city: '',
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
  collectViber(prepared, result.viber)
  if (opts.geo && opts.country) result.city = parseCity(prepared, opts.geo, opts.country)
  result.contactPageLinks = collectContactPageLinks(prepared, domain, pageUrl)
  return result
}

// ---------------------------------------------------------------------------
// 十四、parseSerp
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
// 十五、extractSerpEmails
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
// 十六、rankContactPages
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

// ---------------------------------------------------------------------------
// 十七、extractAboutText
// ---------------------------------------------------------------------------

/**
 * 业务简介的长度上限，按 Unicode 码点计。
 * 抽出来的文本进账户的 descriptions，而 descriptions 是评分卡 G2（品类匹配）
 * 与品类强度维度的唯一输入。200 字足够写出主营品类与产能，再长会把地址、
 * 认证罗列、免责声明一起塞进去，品类词被噪音稀释，G2 反而更容易判错。
 */
const ABOUT_MAX_LENGTH = 200

/** 一段文字算「有实质内容」的下限。低于这个长度的多是 Welcome、Trang chủ 这类残留。 */
const ABOUT_MIN_LENGTH = 24

/** 「关于我们」标题向下取多少字符。够覆盖三四段正文，又不至于圈进下一屏的产品文案。 */
const ABOUT_SECTION_SPAN = 2500

/** class/id 命中的块向下取多少字符。这类块没有可靠的闭合标记，取短一些少圈下一节。 */
const ABOUT_BLOCK_SPAN = 1500

/** 一段简介最多拼几个块。拼接是为了凑够信息量，拼太多会把相邻栏目混进来。 */
const ABOUT_MAX_BLOCKS = 3

/** 截断时能接受的最短句末位置。太靠前的句末点不是真分句，见 shortenAboutText。 */
const ABOUT_MIN_SENTENCE = 60

/**
 * 「关于我们」标题词。已归成小写、去声调、单词之间单个空格的形式。
 * 中文与日文标题之间没有空格，foldForMatch 不删非拉丁文字，所以整块比对即可命中。
 */
const ABOUT_HEADING_WORDS = [
  'about',
  'about us',
  'about the company',
  'about our company',
  'company profile',
  'company overview',
  'company introduction',
  'who we are',
  'our story',
  'our company',
  'overview',
  '关于我们',
  '关于本公司',
  '公司简介',
  '公司介绍',
  '企业简介',
  '企业介绍',
  '集团简介',
  '關於我們',
  '公司簡介',
  '会社概要',
  '会社案内',
  '企業情報',
  '企業概要',
  '私たちについて',
  '회사 소개',
  '회사소개',
  've chung toi',
  'gioi thieu',
  'gioi thieu chung toi',
  'gioi thieu ve chung toi',
  'gioi thieu cong ty',
  've cong ty',
  'thong tin cong ty',
  'tong quan',
  'tong quan cong ty',
]

/**
 * 命中即说明抓错了块的词组。全部是小写去声调形式，比对前文本也做同样归并。
 * 不收单个 cookie、privacy、career 这类词：饼干厂的简介里就有 cookie，
 * 只有 cookie policy、隐私政策这种成句形式才是页脚声明。
 */
const ABOUT_JUNK_PHRASES = [
  'all rights reserved',
  'copyright',
  '©',
  'privacy policy',
  'privacy statement',
  'cookie policy',
  'cookie settings',
  'we use cookies',
  'accept cookies',
  'terms of service',
  'terms and conditions',
  'powered by',
  'newsletter',
  'sitemap',
  '版权所有',
  '版权归',
  '隐私政策',
  '隐私条款',
  '免责声明',
  '网站地图',
  '使用条款',
  '服务条款',
  '友情链接',
  '招聘',
  '誠聘',
  'chinh sach bao mat',
  'chinh sach cookie',
  'dieu khoan su dung',
  'dieu khoan va chinh sach',
  'tuyen dung',
  'ban quyen',
]

/**
 * 导航标签词。只收英文：越南语单词太短且互相重叠（he、tin、nam 都是普通词），
 * 收进来会把正常简介判成导航，方向刚好反了。
 */
const NAV_LABEL_WORDS = new Set([
  'home',
  'products',
  'product',
  'services',
  'service',
  'about',
  'contact',
  'news',
  'blog',
  'careers',
  'career',
  'support',
  'login',
  'register',
  'search',
  'menu',
  'sitemap',
])

/**
 * 判导航用的虚词表。它只用来「排除导航」：命中一个虚词就认定这句是正文。
 * 表宁可长一点，漏判只会让一段导航混进候选，多收一个虚词不会把正文误删。
 */
const NAV_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'is', 'are', 'was',
  'we', 'our', 'your', 'it', 'its', 'that', 'this', 'from', 'by', 'as', 'at', 'has', 'have',
  'had', 'be', 'will', 'can', 'all', 'more',
  'la', 'va', 'cua', 'chung', 'toi', 'voi', 'duoc', 'cac', 'trong', 'cho', 'mot', 'nhu',
  'theo', 'khi', 'de', 'nhung', 'tai', 'den', 'tu', 'da', 'se',
])

/** 按码点计长度。中文一个字算一个，代理对不会被算成两个。 */
function textLength(value) {
  let count = 0
  for (const ch of asText(value)) count += 1
  return count
}

/**
 * 归成「前后各留一个空格、标点折成空格」的小写串，用于整词与整块比对。
 * 不能复用 wordPadded：那个把非 a-z0-9 全删掉，中日文标题会被清空，
 * 结果所有中文「关于我们」都匹配不上。
 */
function foldForMatch(value) {
  const folded = foldVietnamese(asText(value))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return folded ? ` ${folded} ` : ''
}

/** 标题文字是否属于「关于我们」这一类。 */
function isAboutHeading(text) {
  const padded = foldForMatch(text)
  if (!padded) return false
  for (const word of ABOUT_HEADING_WORDS) {
    if (padded.includes(` ${word} `)) return true
  }
  return false
}

/** 文本里是否出现页脚、声明类词组。 */
function looksLikeJunk(text) {
  const folded = foldVietnamese(asText(text)).toLowerCase()
  if (!folded) return false
  for (const phrase of ABOUT_JUNK_PHRASES) {
    if (folded.includes(phrase)) return true
  }
  return false
}

/**
 * 文本是否像一串导航标签而不是句子。
 *
 * 判据是「不像句子」：没有句读标点、至少四个词、不含虚词。
 * 只看词数不够，`Industrial SSD manufacturer supplying OEM clients worldwide`
 * 这类没有句点的简介也是六七个词，按词数会误删，所以再要求首字母大写占比高
 * （导航标签基本每个词都大写开头），或命中两个以上导航标签词。
 */
function looksLikeNav(text) {
  const line = asText(text).trim()
  if (!line) return false
  if (/[。！？；，、：!?;]/.test(line)) return false
  if (/\.\s/.test(line) || /\.$/.test(line)) return false
  if (textLength(line) >= 160) return false
  const tokens = line.split(/\s+/).filter(Boolean)
  if (tokens.length < 4) return false

  const words = foldVietnamese(line).split(/[^a-z0-9]+/).filter(Boolean)
  if (words.some((word) => NAV_STOPWORDS.has(word))) return false

  // 中文与日文没有大小写，只剩「多个短标签并排」这一条可判
  if (/[\u4e00-\u9fff\u3040-\u30ff]/.test(line)) return tokens.length >= 4

  const letters = tokens.filter((token) => /[A-Za-z]/.test(token))
  if (letters.length === 0) return false
  const titled = letters.filter((token) => /^[^a-z]*[A-Z]/.test(token))
  if (titled.length / letters.length >= 0.6) return true
  return words.filter((word) => NAV_LABEL_WORDS.has(word)).length >= 2
}

/** 一段文本能不能当简介用：够长、不是声明、不是导航。 */
function isUsableText(text, minLength) {
  const clean = asText(text).trim()
  if (!clean) return false
  if (textLength(clean) < minLength) return false
  if (looksLikeJunk(clean)) return false
  if (looksLikeNav(clean)) return false
  return true
}

/**
 * 把 HTML 转成按块分行的候选文本。
 * stripHtml 先删标签再解实体，`&lt;p&gt;` 这类写法解码后会剩下尖括号，
 * 这里补一刀再归一空白。`<` 后必须紧跟字母才算标签，正文里的「a < b」不受影响。
 */
function aboutPlainText(html) {
  let text = stripHtml(html)
  if (!text) return ''
  text = text.replace(/<\/?[a-zA-Z][^>]{0,80}>/g, ' ')
  return text
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
}

/** 按块挑出可用的正文块。块由 stripHtml 的块级标签换行切出来。 */
function usableBlocks(text, minLength) {
  const out = []
  for (const piece of asText(text).split('\n')) {
    const line = piece.trim()
    if (!isUsableText(line, minLength)) continue
    out.push(line)
  }
  return out
}

/** 把一段 HTML 里可用的块拼成简介候选。拼到够长就停，避免把相邻栏目带进来。 */
function joinUsableBlocks(html, minLength) {
  const blocks = usableBlocks(aboutPlainText(html), minLength)
  if (blocks.length === 0) return ''
  const picked = []
  let total = 0
  for (const block of blocks) {
    if (picked.length >= ABOUT_MAX_BLOCKS) break
    picked.push(block)
    total += textLength(block)
    if (total >= ABOUT_MAX_LENGTH) break
  }
  return picked.join(' ')
}

/** 去掉导航、页脚、侧栏、脚本与注释。这些位置全是链接词和声明，留着只会干扰挑块。 */
function stripPageChrome(html) {
  let out = asText(html)
  if (!out) return ''
  out = out.replace(/<!--[\s\S]*?-->/g, ' ')
  out = out.replace(/<(script|style|noscript|template|svg|iframe)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  out = out.replace(/<nav\b[\s\S]*?<\/nav\s*>/gi, ' ')
  out = out.replace(/<footer\b[\s\S]*?<\/footer\s*>/gi, ' ')
  out = out.replace(/<aside\b[\s\S]*?<\/aside\s*>/gi, ' ')
  return out
}

/** 读 head 里的两个摘要。同名 meta 出现多次时取第一个，与浏览器一致。 */
function readMetaContent(html) {
  const out = { description: '', ogDescription: '' }
  const re = /<meta\b([^>]*)>/gi
  let match
  while ((match = re.exec(asText(html)))) {
    const attrs = parseAttributes(match[1])
    const content = attrs.content
    if (!content) continue
    const name = asText(attrs.name).trim().toLowerCase()
    const property = asText(attrs.property).trim().toLowerCase()
    if (!out.description && name === 'description') out.description = content
    if (!out.ogDescription && property === 'og:description') out.ogDescription = content
  }
  return out
}

/**
 * 标题式「关于我们」段落。
 * 取标题到下一个标题之间的内容：多段简介通常这样排，遇到下一个标题就说明本节结束。
 * 下一个标题在 2500 字符之外的不算边界，否则整页只有一个 h2 时会把全站文本都圈进来。
 */
function headingSectionTexts(html, minLength) {
  const out = []
  const headings = []
  const re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi
  let match
  while ((match = re.exec(html))) {
    const start = match.index
    headings.push({ start, end: start + match[0].length, label: stripHtml(match[2]) })
  }
  for (let i = 0; i < headings.length; i += 1) {
    const heading = headings[i]
    if (!isAboutHeading(heading.label)) continue
    const limit = heading.end + ABOUT_SECTION_SPAN
    const stop = headings[i + 1] ? Math.min(headings[i + 1].start, limit) : limit
    if (stop <= heading.end) continue
    const text = joinUsableBlocks(html.slice(heading.end, stop), minLength)
    if (text) out.push(text)
  }
  return out
}

/**
 * 没有「关于我们」标题、但块本身带 about 类名的站点。
 * 这类块没有可靠的闭合标签可用（div 会嵌套），所以只取 1500 字符以内，
 * 并优先切到最近的 section、article、main 收尾处。
 */
function attributeBlockTexts(html, minLength) {
  const out = []
  const re =
    /<(?:div|section|article|main|aside)\b[^>]*(?:id|class)\s*=\s*["'][^"']*(?:about|company-profile|company-overview|company-info|who-we-are|gioi-thieu|ve-chung-toi)[^"']*["'][^>]*>/gi
  let match
  while ((match = re.exec(html))) {
    const end = match.index + match[0].length
    const slice = html.slice(end, end + ABOUT_BLOCK_SPAN)
    const close = slice.search(/<\/(?:section|article|main)\s*>/i)
    const text = joinUsableBlocks(close >= 0 ? slice.slice(0, close) : slice, minLength)
    if (text) out.push(text)
  }
  return out
}

/** 全部「关于我们」候选段落的文本。调用方按长度取最长的那个。 */
function aboutSectionTexts(html, minLength) {
  return [...headingSectionTexts(html, minLength), ...attributeBlockTexts(html, minLength)]
}

/**
 * 按句末截断到 maxLength 以内。
 *
 * 句子边界取最后一个落在上限内的句末标点：中文句号问号感叹号分号，
 * 以及后面跟空白的西文句点（`Ltd.` 这种缩写点后面不跟空白，不算分句）。
 * 截出来的长度不到 ABOUT_MIN_SENTENCE 就不认这个边界——`Acme Co., Ltd.` 后的
 * 那个点会让人只拿到公司名，信息量还不如硬断。硬断时补省略号，让调用方看得出被截过。
 */
function shortenAboutText(text, maxLength) {
  const chars = Array.from(asText(text))
  const length = chars.length
  if (length <= maxLength) return { text, length, trimmed: false }
  const head = chars.slice(0, maxLength)
  const floor = Math.min(ABOUT_MIN_SENTENCE, Math.max(1, Math.floor(maxLength / 2)))
  let cut = 0
  for (let i = 0; i < head.length; i += 1) {
    const ch = head[i]
    if ('。！？；!?;'.includes(ch)) cut = i + 1
    else if (ch === '.' && (i + 1 >= head.length || /\s/.test(chars[i + 1]))) cut = i + 1
  }
  if (cut >= floor) return { text: head.slice(0, cut).join('').trim(), length, trimmed: true }
  return { text: `${head.join('').trim()}…`, length, trimmed: true }
}

/** 读一个正整数选项，非法或缺失时用默认值。 */
function readPositiveInt(value, fallback) {
  if (value === undefined || value === null) return fallback
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return Math.floor(number)
}

/**
 * 从一张官网页面上抽出这家公司的业务简介。
 *
 * 四个来源按优先级依次试，前一个抽不出可用文本才落到下一个：
 *   1. about_section    「关于我们 / About us / 会社概要 / Về chúng tôi」标题或 about 类名块之后的正文
 *   2. meta_description  `<meta name="description">`
 *   3. og_description    `<meta property="og:description">`
 *   4. longest_block     正文里最长的那个可用段落块
 * 「关于我们」排第一，因为那段文字是作者专门写来介绍业务的；meta 摘要常被 SEO 写成
 * 关键词堆砌，最长段落可能是产品列表，两者都不如它准。
 *
 * options.maxLength 截断上限，默认 200；options.minLength 可用文本下限，默认 24。
 *
 * 抽不到时 text 与 source 都是空串，调用方据此区分「没抽到」与「抽到了空」。
 * 整个函数不抛异常：调用方在批量抓取里逐个调它，一家公司的坏 HTML 不能中断整批。
 */
export function extractAboutText(html, options) {
  // 每次新建空结果：同一个对象反复返回，调用方一改就把后面每次调用的结果一起改了。
  const empty = () => ({ text: '', source: '', length: 0, trimmed: false })
  try {
    const raw = asText(html)
    if (!raw) return empty()
    const opts = options !== null && typeof options === 'object' ? options : {}
    const maxLength = readPositiveInt(opts.maxLength, ABOUT_MAX_LENGTH)
    const minLength = readPositiveInt(opts.minLength, ABOUT_MIN_LENGTH)

    const pick = (text, source) => {
      const clean = asText(text).replace(/\s+/g, ' ').trim()
      if (!isUsableText(clean, minLength)) return null
      const shortened = shortenAboutText(clean, maxLength)
      return { text: shortened.text, source, length: shortened.length, trimmed: shortened.trimmed }
    }

    const body = stripPageChrome(raw)
    let bestAbout = ''
    for (const candidate of aboutSectionTexts(body, minLength)) {
      if (textLength(candidate) > textLength(bestAbout)) bestAbout = candidate
    }
    const fromAbout = pick(bestAbout, 'about_section')
    if (fromAbout) return fromAbout

    const meta = readMetaContent(raw)
    const fromMeta = pick(aboutPlainText(meta.description), 'meta_description')
    if (fromMeta) return fromMeta
    const fromOg = pick(aboutPlainText(meta.ogDescription), 'og_description')
    if (fromOg) return fromOg

    let longest = ''
    for (const block of usableBlocks(aboutPlainText(body), minLength)) {
      if (textLength(block) > textLength(longest)) longest = block
    }
    const fromBlock = pick(longest, 'longest_block')
    if (fromBlock) return fromBlock
    return empty()
  } catch {
    return empty()
  }
}
