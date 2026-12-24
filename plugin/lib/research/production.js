// 生产属性与主体性质判定：读官网页面文本，判断这家公司自己有没有生产，以及在链条上是什么角色。
//
// 用法分两步。先调 collectSignals 得到三类信号（生产、认证、贸易）的命中情况，
// 再把命中交给 judgeProduction 判生产属性、judgeEntityNature 判主体性质。
//
// 生产属性三态。
//   verified   有生产属性，可写 account.productionVerified = true。
//   rejected   贸易信号为主且无生产证据。只记录，不自动写 false。
//   pending    证据不足。抓不到页面也落在这里，不落 rejected。
//
// 主体性质五态：terminal、channel_a、channel_b、trader、unknown。
//
// 本文件是纯函数模块，不引入任何依赖。

export const PRODUCTION_VERDICTS = ['verified', 'rejected', 'pending']

export const ENTITY_NATURES = ['terminal', 'channel_a', 'channel_b', 'trader', 'unknown']

// 正文短于这个长度视为没抓到有效内容。导航页、验证码页、跳转页都在 200 以下。
const MIN_USABLE_BODY = 200

// 信号词表。每条是 [中文名, 正则源码]。正文与正则都要先折叠越南语声调，
// 所以越南语词写成无声调形式，英文词用词边界避免 plantation 命中 plant 这类误伤。
const PRODUCTION_WORDS = [
  ['factory', '\\bfactor(?:y|ies)\\b'],
  ['plant', '\\bplants?\\b'],
  ['制造业', '\\bmanufactur\\w*'],
  ['产线', '\\bproduction lines?\\b'],
  ['装配线', '\\bassembly lines?\\b'],
  ['车间', '\\bworkshops?\\b'],
  ['生产车间', '\\bclean ?rooms?\\b'],
  ['产能', '\\bproduction capacity\\b'],
  ['产量', '\\b(?:monthly|annual) (?:output|capacity|production)\\b'],
  ['生产基地', '\\bproduction (?:base|site|facility)\\b|\\bmanufacturing (?:base|site|facility|plant)\\b'],
  ['SMT', '\\bsmt\\b'],
  ['PCBA', '\\bpcbas?\\b'],
  ['OEM', '\\boem\\b'],
  ['ODM', '\\bodm\\b'],
  ['注塑', '\\binjection mold\\w*'],
  ['压铸', '\\bdie cast\\w*'],
  ['nhà máy', '\\bnha may\\b'],
  ['sản xuất', '\\bsan xuat\\w*'],
  ['dây chuyền', '\\bday chuyen\\b'],
  ['khu công nghiệp', '\\bkhu cong nghiep\\b'],
  ['khu chế xuất', '\\bkhu che xuat\\b'],
  ['xưởng', '\\bxuong\\b'],
  ['chế tạo', '\\bche tao\\b'],
  ['lắp ráp', '\\blap rap\\b'],
  ['nhà sản xuất', '\\bnha san xuat\\b'],
  ['nhà xưởng', '\\bnha xuong\\b'],
  ['gia công', '\\bgia cong\\b'],
  ['công suất', '\\bcong suat\\b'],
  ['sản lượng', '\\bsan luong\\b'],
  ['工厂(中文)', '工厂'],
  ['产线(中文)', '产线|生产线'],
  ['生产(中文)', '生产'],
  ['车间(中文)', '车间'],
  ['制造(中文)', '制造'],
  ['厂房(中文)', '厂房'],
  ['产能(中文)', '产能'],
  ['工业区(中文)', '工业区|工业园区'],
]

// 管理体系认证。产品合规认证（CE、RoHS、REACH）贸易商也贴，不进这张表。
const CERTIFICATION_WORDS = [
  ['ISO 9001', '\\biso[ -]?9001\\b'],
  ['ISO 14001', '\\biso[ -]?14001\\b'],
  ['ISO 45001', '\\biso[ -]?45001\\b'],
  ['ISO 13485', '\\biso[ -]?13485\\b'],
  ['ISO 50001', '\\biso[ -]?50001\\b'],
  ['IATF 16949', '\\biatf[ -]?16949\\b'],
  ['ISO/TS 16949', '\\biso/?ts[ -]?16949\\b'],
  ['QC 080000', '\\bqc[ -]?080000\\b'],
  // 不收裸 certificat：IBM 首页写「certifications to deepen your skills」，
  // 培训页也写 certificate，与工厂无关。
  // 也不收越南语 chung nhan：分销商常贴「chứng nhận đại lý」（代理证书），
  // 与体系认证不是一回事。ISO 编号本身不分语言，够用。
  ['认证(中文)', '认证|资质证书|质量体系'],
]

// 只发给制造场地的认证。代理商拿不到，分销商也不会自己申请。
// 用于「页面没有生产词、但认证本身就说明是工厂」这条判定路径。
const MANUFACTURING_CERTS = new Set(['IATF 16949', 'ISO/TS 16949', 'QC 080000', 'ISO 13485'])

// 强贸易信号。只收「以买卖为主」的身份词。
// export、supplier、agency 一类不收：制造商官网全都写「我们出口到 30 个国家」，
// 收进来会让「贸易信号为零」这条几乎不可达，verified 永远判不出来。
const TRADE_WORDS = [
  ['trading', '\\btrading\\b'],
  ['trader', '\\btraders?\\b'],
  ['distributor', '\\bdistributors?\\b'],
  ['importer', '\\bimporters?\\b'],
  ['reseller', '\\bresellers?\\b'],
  ['wholesaler', '\\bwholesalers?\\b'],
  ['贸易', '贸易'],
  ['分销', '分销'],
  ['经销', '经销'],
  ['批发', '批发'],
  ['进口商', '进口商'],
  ['thương mại', '\\bthuong mai\\b'],
  ['phân phối', '\\bphan phoi\\b'],
  ['nhập khẩu', '\\bnhap khau\\b'],
  ['bán buôn', '\\bban buon\\b'],
  ['mua bán', '\\bmua ban\\b'],
  ['đại lý', '\\bdai ly\\b'],
]

// 一级代理与授权渠道。
const CHANNEL_A_WORDS = [
  ['authorized distributor', '\\bauthori[sz]ed (?:distributor|dealer|partner|reseller)\\b'],
  ['official distributor', '\\bofficial (?:distributor|dealer|partner)\\b'],
  ['sole distributor', '\\bsole (?:distributor|agent)\\b'],
  ['tier 1', '\\btier[ -]?1 (?:distributor|partner|supplier)\\b'],
  ['总代理', '总代理|总经销|全国代理'],
  ['授权代理', '授权代理|授权经销|授权分销'],
  ['一级代理', '一级代理|一级经销'],
  ['nhà phân phối chính thức', '\\bnha phan phoi chinh thuc\\b'],
  ['đại lý ủy quyền', '\\bdai ly uy quyen\\b'],
]

// 二级及以下渠道、零售。
const CHANNEL_B_WORDS = [
  ['dealer', '\\bdealers?\\b'],
  ['reseller', '\\bresellers?\\b'],
  ['retail', '\\bretail(?:er|ers|ing)?\\b'],
  ['distribution', '\\bdistribut(?:or|ors|ion)\\b'],
  ['代理', '代理|经销|分销'],
  ['零售', '零售|批发'],
  ['大卖场', '大卖场|连锁店|门店'],
  ['đại lý', '\\bdai ly\\b'],
  ['bán lẻ', '\\bban le\\b'],
  ['phân phối', '\\bphan phoi\\b'],
  ['cửa hàng', '\\bcua hang\\b'],
]

// 越南语声调折叠表。判定只看正文字形，不做语言识别。
const ACCENT_MAP = {
  a: 'àáảãạăằắẳẵặâầấẩẫậäå',
  e: 'èéẻẽẹêềếểễệë',
  i: 'ìíỉĩịîï',
  o: 'òóỏõọôồốổỗộơờớởỡợö',
  u: 'ùúủũụưừứửữựûü',
  y: 'ỳýỷỹỵÿ',
  d: 'đ',
  c: '',
}

const FOLD_TABLE = (() => {
  const table = new Map()
  for (const [plain, accented] of Object.entries(ACCENT_MAP)) {
    for (const ch of accented) {
      table.set(ch, plain)
      table.set(ch.toUpperCase(), plain.toUpperCase())
    }
  }
  return table
})()

// 正则编译一次。每条信号一个正则，配套记录是否中文词（中文不折声调也不加词边界）。
const COMPILED = {
  production: compile(PRODUCTION_WORDS),
  certification: compile(CERTIFICATION_WORDS),
  trade: compile(TRADE_WORDS),
  channelA: compile(CHANNEL_A_WORDS),
  channelB: compile(CHANNEL_B_WORDS),
}

function compile(entries) {
  return entries.map(([word, source]) => ({
    word,
    source,
    re: new RegExp(source, 'i'),
  }))
}

function asText(value) {
  return typeof value === 'string' ? value : ''
}

// 折叠越南语声调。已经折叠过的文本再折叠一次结果不变。
export function foldAccents(input) {
  const text = asText(input)
  let out = ''
  for (const ch of text) {
    out += FOLD_TABLE.get(ch) ?? ch
  }
  return out
}

function pageText(page) {
  const title = asText(page?.title)
  const body = asText(page?.bodyText)
  return foldAccents(title ? `${title}\n${body}` : body)
}

// 在一段折叠后的文本里数某个信号出现了几次。上限只为避免长页面把一个词数成几十次。
function countHits(text, entry) {
  const matches = text.match(new RegExp(entry.re.source, 'gi'))
  return matches ? matches.length : 0
}

/**
 * 统计三类信号。返回每个命中的信号词出现在哪些页面。
 *
 * distinct 是不同信号词的数量，pages 是命中页面的下标集合。
 * 判定只用 distinct 和 pages.size，不用出现次数：同一个词在一页里写十遍，
 * 证据强度和写一遍一样。
 */
export function collectSignals(pages) {
  const list = Array.isArray(pages) ? pages : []
  const usable = []
  list.forEach((page, index) => {
    const text = pageText(page)
    if (text.trim().length < MIN_USABLE_BODY) return
    usable.push({ index, url: asText(page?.url), title: asText(page?.title), text })
  })

  const scan = (group) => {
    const hits = []
    for (const entry of group) {
      const pageHits = usable.filter((p) => countHits(p.text, entry) > 0).map((p) => p.index)
      if (pageHits.length === 0) continue
      hits.push({ word: entry.word, pages: pageHits })
    }
    return hits
  }

  return {
    fetchedPages: list.length,
    usablePages: usable.length,
    production: scan(COMPILED.production),
    certification: scan(COMPILED.certification),
    trade: scan(COMPILED.trade),
    channelA: scan(COMPILED.channelA),
    channelB: scan(COMPILED.channelB),
  }
}

function distinctPages(hits) {
  const set = new Set()
  for (const hit of hits) for (const page of hit.pages) set.add(page)
  return set
}

function words(hits) {
  return hits.map((hit) => hit.word)
}

function describe(hits, limit = 4) {
  const list = words(hits)
  if (list.length <= limit) return list.join('、')
  return `${list.slice(0, limit).join('、')} 等 ${list.length} 个`
}

/**
 * 判生产属性。
 *
 * verified 三条路，任一条成立即可：
 *   1. 生产信号 ≥2 个不同词，且分布在 ≥2 个页面（跨页互证）
 *   2. 生产信号 ≥1 且 管理体系认证 ≥1，且无任何强贸易信号
 *   3. 无生产信号，但挂着只发给制造场地的认证（IATF 16949、QC 080000、ISO 13485），
 *      且无任何强贸易信号
 *
 * 单页两个生产词不再单独算数。pwvietnam.com 首页写「服务于 nhà máy 的 sản xuất」，
 * 它卖的是三维测量软件，一次命中三个生产词。单页命中只说明页面提到了工厂，
 * 不说明页面属于工厂，跨页才需要两个页面各自犯同一个错才误判。
 *
 * rejected 只有一条路：贸易信号 ≥2 且生产信号 0 且认证 0。
 * 页面一个都没抓到、或者正文都太短，一律 pending。抓不到不等于没有生产。
 */
export function judgeProduction({ companyName, pages } = {}) {
  const name = asText(companyName)
  const signals = collectSignals(pages)
  const productionWords = signals.production.length
  const productionPages = distinctPages(signals.production).size
  const certWords = signals.certification.length
  const tradeWords = signals.trade.length
  const manufacturingCerts = signals.certification.filter((hit) => MANUFACTURING_CERTS.has(hit.word))

  if (signals.usablePages === 0) {
    return {
      verdict: 'pending',
      basis: signals.fetchedPages === 0 ? '未抓到任何页面' : '抓到的页面正文过短，不含可用证据',
      signals,
    }
  }

  if (productionWords >= 2 && productionPages >= 2) {
    return {
      verdict: 'verified',
      basis: `生产信号 ${describe(signals.production)}，分布在 ${productionPages} 个页面`,
      signals,
    }
  }

  if (productionWords >= 1 && certWords >= 1 && tradeWords === 0) {
    return {
      verdict: 'verified',
      basis: `生产信号 ${describe(signals.production)} 加管理体系认证 ${describe(signals.certification)}，无贸易信号`,
      signals,
    }
  }

  // 没有生产词，但挂着只发给制造场地的认证（IATF 16949、QC 080000、ISO 13485），
  // 且没有贸易信号。这类页面常在认证页写满编号而正文不提工厂，
  // 例如 secoautomotive.com 的 award-certification 页。
  if (productionWords === 0 && manufacturingCerts.length > 0 && tradeWords === 0) {
    return {
      verdict: 'verified',
      basis: `制造场地专属认证 ${describe(manufacturingCerts)}，无生产词但无贸易信号`,
      signals,
    }
  }

  if (tradeWords >= 2 && productionWords === 0 && certWords === 0) {
    return {
      verdict: 'rejected',
      basis: `贸易信号 ${describe(signals.trade)}，无生产信号与认证`,
      signals,
    }
  }

  const parts = []
  if (productionWords > 0) parts.push(`生产信号 ${describe(signals.production)}（不足 2 个或未跨页互证）`)
  if (certWords > 0) parts.push(`认证 ${describe(signals.certification)}`)
  if (tradeWords > 0) parts.push(`贸易信号 ${describe(signals.trade)}`)
  return {
    verdict: 'pending',
    basis: parts.length === 0 ? `页面未出现生产、认证或贸易信号${name ? '' : '，且账户无公司名'}` : parts.join('；'),
    signals,
  }
}

/**
 * 从首页链接里挑值得抓的工作区页。
 *
 * 词表分正负两档。找工厂页和找联系页用的是两套词：联系页要 contact、support，
 * 工厂页要 factory、production、certification。用同一套打分，两种页面会互相挤名额。
 *
 * 负向词压掉新闻、产品、招聘、购物车这类页面。它们数量最多，
 * 不压的话首页导航一展开，前三个名额全被产品页占满。
 *
 * 打分公式和 site.js 的 scoreContactLink 保持一致：正向每个 +8，负向每个 -10。
 * 返回按分数降序，分数 ≤0 的丢掉。
 */
export function rankProductionPages(links, options = {}) {
  const list = Array.isArray(links) ? links : []
  const max = Number.isFinite(options.maxPages) ? Math.max(0, Math.floor(options.maxPages)) : 3
  if (max <= 0 || list.length === 0) return []

  const scored = []
  for (const link of list) {
    const url = asText(link?.url)
    if (!url) continue
    const text = asText(link?.text)
    const raw = `${url.toLowerCase()} ${foldAccents(text.toLowerCase())}`
    let score = 0
    for (const hint of POSITIVE_PATH_HINTS) {
      if (raw.includes(hint)) score += 8
    }
    for (const hint of NEGATIVE_PATH_HINTS) {
      if (raw.includes(hint)) score -= 10
    }
    if (score <= 0) continue
    scored.push({ url, text, score })
  }

  // 同一路径被多个链接指过来时留分高的那条，避免三个名额花在同一页。
  const byPath = new Map()
  for (const item of scored) {
    let path = item.url
    try {
      const parsed = new URL(item.url)
      path = `${parsed.hostname}${parsed.pathname}`.replace(/\/$/, '')
    } catch { /* 解析不了的按完整 URL 当键 */ }
    const previous = byPath.get(path)
    if (!previous || item.score > previous.score) byPath.set(path, item)
  }

  const sorted = Array.from(byPath.values())
  sorted.sort((a, b) => b.score - a.score)
  return sorted.slice(0, max)
}

// 工厂、产能、认证、公司介绍页的路径词。已折叠越南语声调，越南语写无声调形式。
//
// 这里刻意不收三类看起来该收的词：
// - 单独的 line：会命中 online、headline、guideline、deadline，把无关页顶到前面。
// - 单独的 iso：会命中 comparison、advisor、version。只收 ISO 9001 / 14001 / IATF 全写。
// - 投资者关系：luxshare-ict.com 的 ir 子域有大量公告页，得分与公司简介持平，
//   但公告里不讲生产，抓了等于浪费名额。
const POSITIVE_PATH_HINTS = [
  'factory', 'factories', 'plant', 'nha-may', 'nhamay',
  'production', 'san-xuat', 'sanxuat', 'manufactur', 'che-tao',
  'assembly', 'day-chuyen',
  'capacity', 'cong-suat', 'congsuat',
  'workshop', 'nha-xuong', 'xuong',
  'facilit', 'co-so', 'campus',
  'about', 'gioi-thieu', 'gioithieu', 'profile', 'company', 've-chung-toi', 'company-profile',
  'certificat', 'chung-nhan', 'chungnhan', 'quality',
  'iso-9001', 'iso9001', 'iso-14001', 'iso14001', 'iso-45001', 'iso45001', 'iatf',
  'equipment', 'thiet-bi', 'may-moc',
  'activit',
]

// 产品、新闻、招聘、购物车这类页面。它们数量最多，不压会把名额全占掉。
const NEGATIVE_PATH_HINTS = [
  'product', 'san-pham', 'sanpham', 'catalog', 'category', 'shop', 'cart', 'price',
  'news', 'blog', 'tin-tuc', 'tintuc', 'event', 'press', 'media',
  'career', 'tuyen-dung', 'tuyendung', 'job', 'recruit',
  'login', 'register', 'signin', 'signup', 'account', 'password',
  'privacy', 'policy', 'term', 'cookie', 'sitemap',
  'download', 'contact', 'lien-he', 'lienhe', 'support', 'faq',
  'search', 'tag', 'page/',
  'investor', 'nha-dau-tu', 'announcement', 'financial-report', 'governance',
  'sustainab', 'esg', 'legal', 'supplier', 'solution',
]

/**
 * 判主体性质。判定顺序固定，先命中的说了算。
 *
 * 一家公司同时做生产和分销时，对我们是终端，因为它自己会用 SSD，不是替别人转手。
 * 其余按 授权渠道 → 分销零售 → 贸易商 → 判不出 逐级下落。
 */
export function judgeEntityNature({ companyName, pages, production } = {}) {
  const signals = production && production.signals ? production.signals : collectSignals(pages)
  const verdict = production && typeof production.verdict === 'string' ? production.verdict : null

  if (verdict === 'verified') {
    return {
      entityNature: 'terminal',
      basis: '判定为终端：有自有生产证据',
      signals,
    }
  }
  if (signals.channelA.length > 0) {
    return {
      entityNature: 'channel_a',
      basis: `判定为一级渠道：命中 ${describe(signals.channelA)}`,
      signals,
    }
  }
  if (signals.channelB.length > 0) {
    return {
      entityNature: 'channel_b',
      basis: `判定为分销渠道：命中 ${describe(signals.channelB)}`,
      signals,
    }
  }
  if (signals.trade.length >= 2) {
    return {
      entityNature: 'trader',
      basis: `判定为贸易商：命中 ${describe(signals.trade)}`,
      signals,
    }
  }
  const name = asText(companyName)
  return {
    entityNature: 'unknown',
    basis: signals.usablePages === 0
      ? '页面不可用，主体性质未判定'
      : `页面无角色证据${name ? '' : '，且账户无公司名'}，主体性质未判定`,
    signals,
  }
}
