// 域名身份判定：从公司名生成候选域名，并判断候选域名是否属于这家公司。
//
// 用法分两步。先调 generateDomainCandidates 得到候选域名、特征词、地理词。
// 再对每个候选抓页面，把页面文本交给 judgeDomainIdentity 得到四级结论之一。
//
// 四级结论。
//   confirmed       确认是这家公司，域名可写入账户主档。
//   likely          证据不足，只能写入 website 字段备查。
//   related_entity  页面属于关联企业，不是这家公司本体。
//   none            不是这家公司。
//
// 本文件是纯函数模块，不引入任何依赖。

export const DOMAIN_VERDICTS = ['confirmed', 'likely', 'related_entity', 'none']

// 公司名里的行业词与法律形式词。这些词不参与域名拼接，也不参与正文特征匹配。
export const GENERIC_WORDS = new Set([
  'company', 'companies', 'limited', 'liability', 'joint', 'stock', 'corporation', 'corp',
  'co', 'ltd', 'inc', 'incorporated', 'jsc', 'tnhh', 'cp', 'vina', 'group', 'groups',
  'holding', 'holdings', 'enterprise', 'enterprises', 'industries', 'industry',
  'industrial', 'technology', 'technologies', 'tech', 'electronics', 'electric',
  'electrical', 'manufacturing', 'manufacture', 'trading', 'trade', 'service',
  'services', 'solution', 'solutions', 'international', 'global', 'import', 'export',
  'imports', 'exports', 'supply', 'supplies', 'the', 'and', 'of', 'for',
  // 分公司与代表处的写法。这几个词在英文公司名里是结构成分，不是品牌，
  // 而且 in、at、city 在任何页面上都能命中：实测分支机构名
  // BRANCH OF OMRON ... IN HO CHI MINH CITY 靠 in 加 city 两个命中，
  // 把 tradeimex.in 判成了官网。
  'branch', 'branches', 'representative', 'rep', 'office', 'offices', 'city',
  'in', 'at', 'by', 'to', 'on',
  // 以下词在越南公司名里也是行业与业务描述，单独拿出来区分不了公司。
  // 留着会让「PW VIETNAM SOFTWARE」这类名字靠 software 凑够两个命中，
  // 把两三个字符的品牌词撑成确认级。
  'distribution', 'distributor', 'software', 'computer', 'computers', 'digital',
  // 同类业务描述词。它们在越南电子业公司名里高频出现，两个一起命中不构成身份证据：
  // PANASONIC SYSTEM NETWORKS 靠 system 与 networks 就能凑够两个命中。
  'electronic', 'component', 'components', 'network', 'networks', 'system', 'systems',
])

// 地理词单独收集。地理词不进特征词，因为越南公司名里它们遍地都是，区分不了公司。
export const PLACE_WORDS = new Set([
  'viet', 'vietnam', 'hanoi', 'hcmc', 'hochiminh', 'saigon', 'danang', 'bacninh', 'haiphong',
  'cantho', 'binhduong', 'dongnai', 'hue', 'vinh', 'quangninh', 'haiduong', 'namdinh',
  'thanhhoa', 'nghean', 'khanhhoa', 'nhatrang', 'dalat', 'vungtau', 'bariavungtau',
  'longan', 'tayninh', 'angiang', 'binhdinh', 'quynhon', 'buonmathuot', 'daklak',
  'lamdong', 'vinhphuc', 'bacgiang', 'thainguyen', 'quangnam', 'hoian', 'phuquoc',
])

// 其它国家名。只用于 countryMismatch 信号，绝不参与判定。
export const COUNTRY_WORDS = new Set([
  'japan', 'korea', 'korean', 'china', 'chinese', 'taiwan', 'america', 'american',
  'usa', 'germany', 'german', 'poland', 'polish', 'colombia', 'singapore', 'thailand',
  'malaysia', 'indonesia', 'philippines', 'france', 'french', 'italy', 'italian',
  'spain', 'netherlands', 'holland', 'russia', 'australia', 'india', 'brazil',
  'mexico', 'canada', 'turkey', 'sweden', 'switzerland', 'finland', 'denmark',
  'norway', 'belgium', 'austria', 'czech', 'hungary', 'israel', 'egypt', 'europe',
])

// 标题里出现这些写法，说明页面是集团或母公司层面的站点。
const CORP_TITLE_RE = /corporation|group|holdings|company limited|co\.,? ?ltd/i

const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/
const MIN_BODY_LENGTH = 200

// 域名停放页与待售页的固定措辞。这类页面正文是广告，抓下来也能凑出特征词命中，
// 但域名并没有被这家公司运营，必须直接否掉。
const PARKING_PATTERNS = [
  'domain is for sale', 'domain for sale', 'buy this domain', 'this website is for sale',
  'domain may be for sale', 'inquire about this domain', 'make an offer on this domain',
  'parked domain', 'domain parking', 'parked free', 'hugedomains', 'afternic',
  'sedo.com', 'dan.com', 'spaceship.com', 'domain is parked',
]

// 二级后缀。判断两个 URL 是否同一注册域名时，.com.vn 这类后缀要整体算作后缀。
const TWO_LEVEL_SUFFIXES = new Set([
  'com.vn', 'net.vn', 'org.vn', 'edu.vn', 'gov.vn', 'biz.vn', 'info.vn',
  'com.cn', 'net.cn', 'org.cn', 'com.hk', 'com.tw', 'com.sg', 'com.my',
  'com.ph', 'com.id', 'co.th', 'com.th', 'co.jp', 'co.kr', 'co.uk',
  'com.au', 'com.br', 'com.mx', 'co.in', 'com.tr',
])

// ---------------------------------------------------------------------------
// 文本工具
// ---------------------------------------------------------------------------

function foldText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
}

function normaliseText(value) {
  return foldText(value).replace(/[^a-z0-9]+/g, ' ').trim()
}

function tokenise(value) {
  const text = normaliseText(value)
  return text === '' ? [] : text.split(' ')
}

function compact(value) {
  return foldText(value).replace(/[^a-z0-9]/g, '')
}

function toArray(value) {
  return Array.isArray(value) ? value : []
}

function unique(list) {
  const out = []
  for (const item of list) if (!out.includes(item)) out.push(item)
  return out
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// 按词边界匹配一个特征词。特征词内部若有连字符，允许中间出现少量分隔符。
function hasWord(textLower, word) {
  const parts = foldText(word).split(/[^a-z0-9]+/).filter(Boolean)
  if (parts.length === 0) return false
  const pattern = parts.map(escapeRegExp).join('[^a-z0-9]{0,2}')
  return new RegExp(`(^|[^a-z0-9])${pattern}($|[^a-z0-9])`).test(textLower)
}

function featureHits(textLower, featureWords) {
  const hits = []
  for (const word of featureWords) {
    if (hits.includes(word)) continue
    if (hasWord(textLower, word)) hits.push(word)
  }
  return hits
}

// 把文本切成词后按 1 到 3 个词的拼接去查词表。这样可以同时认 viet nam 与 hai phong。
function ngramHits(text, wordSet) {
  const tokens = tokenise(text)
  const used = new Set()
  const hits = []
  for (let size = 3; size >= 1; size -= 1) {
    for (let i = 0; i + size <= tokens.length; i += 1) {
      let taken = false
      for (let k = i; k < i + size; k += 1) if (used.has(k)) taken = true
      if (taken) continue
      const joined = tokens.slice(i, i + size).join('')
      if (!wordSet.has(joined)) continue
      if (!hits.includes(joined)) hits.push(joined)
      for (let k = i; k < i + size; k += 1) used.add(k)
      i += size - 1
    }
  }
  return hits
}

function placeHitsIn(text, placeWords) {  const set = new Set(placeWords.map(compact).filter(Boolean))
  if (set.size === 0) return []
  return ngramHits(text, set)
}

function countryHitsIn(text) {
  const tokens = tokenise(text)
  const hits = []
  for (const token of tokens) if (COUNTRY_WORDS.has(token) && !hits.includes(token)) hits.push(token)
  return hits
}

// ---------------------------------------------------------------------------
// 域名工具
// ---------------------------------------------------------------------------

function normaliseDomain(value) {
  let text = String(value ?? '').trim().toLowerCase()
  if (text === '') return ''
  text = text.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  text = text.split('@').pop()
  text = text.split('/')[0].split('?')[0].split('#')[0]
  text = text.replace(/:\d+$/, '').replace(/\.+$/, '')
  while (text.startsWith('www.')) text = text.slice(4)
  return DOMAIN_RE.test(text) ? text : ''
}

function domainLabel(domain) {
  const clean = normaliseDomain(domain)
  if (clean === '') return ''
  return clean.split('.')[0]
}

function domainOf(value) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  return value.domain || value.url || value.site || value.website || ''
}

// 取注册域名，把 www 与二级后缀一起吃掉。用于判断落地的 URL 是否还在候选域名上。
function registeredDomain(value) {
  const host = normaliseDomain(value)
  if (host === '') return ''
  const parts = host.split('.')
  if (parts.length <= 2) return host
  const lastTwo = parts.slice(-2).join('.')
  return TWO_LEVEL_SUFFIXES.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo
}

// 停放页判定。标题或正文前段出现待售措辞即算，正文很长时只在开头 2000 字符里找，
// 停放页的广告文案都在顶部。
function looksParked(titleLower, bodyLower) {
  const head = bodyLower.slice(0, 2000)
  const haystack = `${titleLower}\n${head}`
  return PARKING_PATTERNS.some((pattern) => haystack.includes(pattern))
}

// ---------------------------------------------------------------------------
// 公司名词汇
// ---------------------------------------------------------------------------

// 把公司名切成特征词与地理词。多词地名先按长拼接认出来，再逐个认单词。
function splitCompanyName(companyName) {
  const tokens = tokenise(companyName)
  const used = new Set()
  const placeWords = []
  for (let size = 3; size >= 1; size -= 1) {
    for (let i = 0; i + size <= tokens.length; i += 1) {
      let taken = false
      for (let k = i; k < i + size; k += 1) if (used.has(k)) taken = true
      if (taken) continue
      const joined = tokens.slice(i, i + size).join('')
      if (!PLACE_WORDS.has(joined)) continue
      if (!placeWords.includes(joined)) placeWords.push(joined)
      for (let k = i; k < i + size; k += 1) used.add(k)
      i += size - 1
    }
  }
  const featureWords = []
  for (let i = 0; i < tokens.length; i += 1) {
    if (used.has(i)) continue
    const token = tokens[i]
    if (token.length < 2) continue
    if (GENERIC_WORDS.has(token)) continue
    if (featureWords.includes(token)) continue
    featureWords.push(token)
  }
  return { featureWords, placeWords }
}

// ---------------------------------------------------------------------------
// 候选域名生成
// ---------------------------------------------------------------------------

export function generateDomainCandidates(input) {
  const source = input ?? {}
  if (typeof source.companyName !== 'string' || source.companyName.trim() === '') {
    throw new Error('companyName 必须是非空字符串')
  }
  const { featureWords, placeWords } = splitCompanyName(source.companyName)
  const entries = []
  const push = (value, tier, reason) => {
    const domain = normaliseDomain(value)
    if (domain === '') return
    entries.push({ domain, tier, reason, order: entries.length })
  }

  for (const item of toArray(source.emailDomains)) push(domainOf(item), 1, 'email_domain')
  push(domainOf(source.huisiSite), 2, 'huisi_site')

  const companyKey = compact(source.companyName)
  const featureKeys = featureWords.map(compact).filter((key) => key.length >= 2)
  for (const hit of toArray(source.googleHits)) {
    if (!hit || typeof hit !== 'object') continue
    const domain = normaliseDomain(domainOf(hit))
    if (domain === '') continue
    const titleKey = compact(hit.title)
    const labelKey = compact(domainLabel(domain))
    if (companyKey.length >= 6 && titleKey.includes(companyKey)) {
      push(domain, 3, 'serp_exact')
      continue
    }
    if (featureKeys.some((key) => labelKey.includes(key))) push(domain, 4, 'serp_feature')
  }

  const seed = featureKeys.slice(0, 2).join('')
  if (seed !== '') {
    for (const suffix of ['com', 'com.vn', 'vn']) push(`${seed}.${suffix}`, 5, 'pattern_guess')
  }

  const best = new Map()
  for (const entry of entries) {
    const previous = best.get(entry.domain)
    if (!previous || entry.tier < previous.tier) best.set(entry.domain, entry)
  }
  const candidates = [...best.values()]
    .sort((a, b) => a.tier - b.tier || a.order - b.order)
    .map((entry) => ({
      domain: entry.domain,
      tier: entry.tier,
      reason: entry.reason,
      proxyUrl: `https://${entry.domain}`,
    }))
  return { candidates, featureWords, placeWords }
}

// ---------------------------------------------------------------------------
// 域名身份判定
// ---------------------------------------------------------------------------

export function judgeDomainIdentity(input) {
  const source = input ?? {}
  const companyName = typeof source.companyName === 'string' ? source.companyName : ''
  const derived = splitCompanyName(companyName)
  const featureWords = normaliseWordList(source.featureWords, derived.featureWords)
  const placeWords = normaliseWordList(source.placeWords, derived.placeWords)
  const aliases = normaliseWordList(source.aliases, [])

  const page = source.page && typeof source.page === 'object' ? source.page : null
  const title = typeof page?.title === 'string' ? page.title : ''
  const body = typeof page?.bodyText === 'string' ? page.bodyText : ''
  const titleLower = foldText(title)
  const bodyLower = foldText(body)
  const combinedLower = `${titleLower}\n${bodyLower}`
  const bodyLength = body.length

  const candidateDomain = normaliseDomain(source.candidateDomain)
  const labelKey = compact(domainLabel(candidateDomain))

  const labelHits = labelKey === ''
    ? []
    : featureWords.filter((word) => compact(word).length >= 2 && labelKey.includes(compact(word)))
  const bodyHits = featureHits(bodyLower, featureWords)
  const titleHits = featureHits(titleLower, featureWords)
  const concat = labelKey === '' ? null : concatenationHit(labelKey, featureWords)
  const companyKey = compact(companyName)
  const titleHasCompany = companyKey.length >= 6 && compact(title).includes(companyKey)
  const placeHits = placeHitsIn(combinedLower, placeWords)
  const titlePlaceHits = placeHitsIn(titleLower, placeWords)
  const bodyKey = compact(body)
  const pageEmpty = bodyLength < MIN_BODY_LENGTH

  // 跳转校验：抓取成功但落地到别的注册域名，说明候选域名只是转址。
  // 实测 kienan.com 会跳到领英个人页，没有这一步会被判成 confirmed。
  const finalUrl = typeof page?.finalUrl === 'string' ? page.finalUrl : ''
  const landedDomain = registeredDomain(finalUrl || candidateDomain)
  const candidateRegistered = registeredDomain(candidateDomain)
  const offDomainRedirect = finalUrl !== ''
    && landedDomain !== ''
    && candidateRegistered !== ''
    && landedDomain !== candidateRegistered
  const parked = looksParked(titleLower, bodyLower)

  const signals = {
    labelHasFeature: labelHits.length > 0,
    bodyHitCount: bodyHits.length,
    titleHasCompany,
    concatenationMatch: concat !== null,
    countryMismatch: countryHitsIn(combinedLower).length > 0 && placeHits.length === 0,
    bodyLength,
    offDomainRedirect,
    parked,
  }

  const result = (verdict, basis, matchedWords) => ({
    verdict,
    matchedWords: unique(matchedWords),
    basis,
    pageEmpty,
    signals,
  })

  // 正文过短时，任何确认级证据只能降到 likely。
  const decide = (verdict, basis, matchedWords) => {
    if (verdict === 'confirmed' && pageEmpty) {
      return result('likely', `${basis}。正文长度 ${bodyLength} 字符，不足 ${MIN_BODY_LENGTH}，只能给 likely`, matchedWords)
    }
    return result(verdict, basis, matchedWords)
  }

  // 规则 1：抓取失败直接结束。
  if (page === null || page.fetched === false) {
    return result('none', '页面抓取失败，不能判定', [])
  }
  if (candidateDomain === '') return result('none', '候选域名为空，不能判定', [])

  // 规则 2：抓到页面但正文为空。抓取层给了 fetched 也不代表有可判文本，
  // 不看这一步会让空页面凭域名标签直接拿到 confirmed。
  if (bodyLength === 0) {
    return result('none', '页面正文为空，没有可判定的内容', [])
  }

  // 规则 2b：域名停放页或待售页。正文是广告，特征词命中不可信。
  if (parked) {
    return result('none', '页面是域名停放页或待售页，域名未被这家公司运营', [])
  }

  // 规则 2c：落地到别的注册域名。候选域名只是转址，不能算这家公司的站点。
  if (offDomainRedirect) {
    return result(
      'none',
      `页面跳转到 ${landedDomain}，不在候选域名 ${candidateRegistered} 上，不能判定`,
      [],
    )
  }

  // 关联企业判定放在正文命中判定之前。
  // 母公司全球站的标题天然带本品牌词，所以标题条件只看是否含完整公司名。
  if (
    !titleHasCompany
    && bodyHits.length >= 2
    && titleHits.length >= 1
    && CORP_TITLE_RE.test(title)
    && titlePlaceHits.length === 0
  ) {
    return result(
      'related_entity',
      `页面标题指向关联企业，标题未含完整公司名，标题出现特征词 ${titleHits.join('、')}`,
      bodyHits,
    )
  }

  const labelBasis = labelHits.join('、')

  // 规则 3：域名标签含特征词，正文命中 2 个及以上。
  if (labelHits.length >= 1 && bodyHits.length >= 2) {
    return decide(
      'confirmed',
      `域名标签含特征词 ${labelBasis}，页面正文命中 ${bodyHits.length} 个特征词`,
      [...labelHits, ...bodyHits],
    )
  }

  // 规则 4：正文命中 2 个及以上特征词。
  if (bodyHits.length >= 2) {
    return decide(
      'confirmed',
      `页面正文命中 ${bodyHits.length} 个特征词 ${bodyHits.join('、')}`,
      bodyHits,
    )
  }

  // 规则 5：域名标签含多个特征词的有序拼接。
  // 拼接只说明域名长得像公司名。要确认，正文必须把拼接里的两个词分别命中一次；
  // 只命中一个词时，页面可能属于同名的另一家法人。实测 powerlogics.com 是美国的
  // UPS 供应商，POWER LOGICS VINA 是另一家公司，靠拼接加一个 power 命中会被判成官网。
  if (concat) {
    if (bodyHits.length >= 2) {
      return decide(
        'confirmed',
        `域名标签含特征词拼接 ${concat.joined}，页面正文分别命中 ${bodyHits.join('、')}`,
        [...concat.words, ...bodyHits],
      )
    }
    if (bodyHits.length === 1) {
      return result(
        'likely',
        `域名标签含特征词拼接 ${concat.joined}，但正文只命中 ${bodyHits[0]} 一个词，`
          + '页面可能属于同名的另一家法人，不能确认',
        [...concat.words, ...bodyHits],
      )
    }
    return result(
      'likely',
      `域名标签含特征词拼接 ${concat.joined}，但正文没有任何特征词命中，不能确认`,
      concat.words,
    )
  }

  // 规则 6：单个长词命中，且正文同时出现简称。
  if (bodyHits.length === 1) {
    const word = bodyHits[0]
    const alias = aliases.find((item) => hasWord(bodyLower, item) || bodyKey.includes(compact(item)))
    if (word.length >= 6 && alias) {
      return decide(
        'confirmed',
        `页面正文命中特征词 ${word}，词长达到 6，正文同时出现简称 ${alias}`,
        [word, alias],
      )
    }
  }

  // 规则 6b：域名标签含特征词，正文命中 1 个短特征词，页面同时出现买家国地理词。
  // 只对四个字符及以上的词成立。两个三个字符的品牌词谁都能注册，
  // 实测 lg.com.vn 是插座店，与 LG 电子无关，靠这一条会被误判成官网。
  if (
    labelHits.length >= 1
    && bodyHits.length === 1
    && bodyHits[0].length >= 4
    && bodyHits[0].length < 6
    && placeHits.length >= 1
  ) {
    return decide(
      'confirmed',
      `域名标签含特征词 ${labelBasis}，正文命中短特征词 ${bodyHits[0]}，页面同时出现买家国地理词 ${placeHits.join('、')}`,
      [...labelHits, ...bodyHits, ...placeHits],
    )
  }

  // 规则 6c：两三个字符的品牌词单凭自身命中不能确认归属，最多给 likely。
  if (
    labelHits.length >= 1
    && bodyHits.length === 1
    && bodyHits[0].length < 4
  ) {
    return result(
      'likely',
      `域名标签含特征词 ${labelBasis}，但特征词 ${bodyHits[0]} 只有 ${bodyHits[0].length} 个字符，`
        + '同名词域可以随意注册，不能确认归属',
      [...labelHits, ...bodyHits],
    )
  }

  // 规则 8：域名标签含特征词，正文命中 0 或 1 个。
  if (labelHits.length >= 1) {
    return result(
      'likely',
      `域名标签含特征词 ${labelBasis}，正文只命中 ${bodyHits.length} 个特征词`,
      [...labelHits, ...bodyHits],
    )
  }

  // 规则 9：正文只命中 1 个特征词。短词给 likely，长词无佐证不给确认。
  if (bodyHits.length === 1) {
    const word = bodyHits[0]
    if (word.length < 6) {
      return result(
        'likely',
        `正文只命中特征词 ${word}，词长 ${word.length} 不足 6，且无其它佐证`,
        bodyHits,
      )
    }
    return result(
      'none',
      `正文只命中特征词 ${word}，词长达到 6 但没有简称或域名标签佐证，不能确认`,
      bodyHits,
    )
  }

  // 规则 10：其余情况。
  return result('none', '未找到可用于判定的证据', [])
}

// 有序拼接：按特征词顺序取连续若干词拼接，检查是否出现在域名标签里。
function concatenationHit(labelKey, featureWords) {
  const keys = featureWords
    .map((word) => ({ word, key: compact(word) }))
    .filter((item) => item.key.length >= 2)
  for (let size = keys.length; size >= 2; size -= 1) {
    for (let i = 0; i + size <= keys.length; i += 1) {
      const slice = keys.slice(i, i + size)
      const joined = slice.map((item) => item.key).join('')
      if (joined.length < 4) continue
      if (labelKey.includes(joined)) return { joined, words: slice.map((item) => item.word) }
    }
  }
  return null
}

function normaliseWordList(value, fallback) {
  const list = toArray(value)
    .filter((item) => typeof item === 'string' && item.trim() !== '')
    .map((item) => item.trim().toLowerCase())
  const cleaned = unique(list)
  return cleaned.length > 0 ? cleaned : fallback
}

// ---------------------------------------------------------------------------
// 抓取结果分类
// ---------------------------------------------------------------------------
//
// 这一段回答「判定为 none 之后，到底是哪种失败」，给 domainStatus.basis 用。
// 它只描述抓取发生了什么，不参与 verdict：同一个页面判成 none 还是 likely，
// 分类前后必须逐字相同。
//
// 为什么不能只看 http.js 的 fetched：它的定义是 ok && html.length > 0，
// 403 也是 fetched: false，但响应体里有站点自己返回的错误页，正文非空。
// 「域名不存在」和「域名存在但拒绝了这个请求」在诊断上是两件事。

/** 类名顺序固定。汇总文案按这个顺序拼，与数量大小无关：顺序固定才能写断言。 */
export const DOMAIN_ATTEMPT_KINDS = [
  'dns_failed', 'dns_retry', 'network_failed', 'blocked', 'js_shell', 'content', 'other',
]

const ATTEMPT_KIND_LABELS = {
  dns_failed: '域名解析失败',
  dns_retry: '域名解析临时失败',
  network_failed: '连接失败',
  blocked: '服务器拒绝（HTTP 403）',
  js_shell: '返回空壳页（JS 跳转）',
  content: '抓到正文但判定不成立',
  other: '抓到响应但不可用',
}

/**
 * 把一条候选域名抓取记录分到七类之一。
 *
 * 判据顺序不能改。全库 12 个 403 候选的正文长度从 16 到 778，全部非空，
 * 若先判「正文非空」，这 12 个会被归成 content，正好把最需要区分的一类吃掉。
 * 所以先看 fetched，再看 pageStatus。
 *
 * @param {object} attempt service.js 组装的候选记录，读 fetched / pageStatus /
 *   bodyLength / pageError 四个字段。缺字段不抛错。
 * @returns {'dns_failed'|'dns_retry'|'network_failed'|'blocked'|'js_shell'|'content'|'other'}
 */
export function classifyDomainAttempt(attempt) {
  const item = attempt !== null && typeof attempt === 'object' ? attempt : {}
  const fetched = item.fetched === true
  const bodyLength = Number.isFinite(item.bodyLength) ? Number(item.bodyLength) : 0
  const status = Number.isFinite(item.pageStatus) ? Number(item.pageStatus) : null

  // 抓到 HTML 但正文为 0：页面是一句跳转脚本，正文由 JavaScript 渲染。
  if (fetched && bodyLength === 0) return 'js_shell'
  if (fetched) return 'content'
  // 非 2xx 但服务器给了响应体。403 是最常见的一种，500 同样算这一类。
  if (status !== null && status >= 400) return 'blocked'

  const error = String(item.pageError || '')
  // 解析失败再分一层。ENOTFOUND 是域名真不存在，EAI_AGAIN 是解析服务器临时
  // 答不上来（限流、上游超时），隔一会儿重试就可能通。两者的下一步动作相反：
  // 前者该换候选域名，后者该重跑一次，所以不能合成一类。
  // 实测全库 30 个解析失败的候选里 28 个 ENOTFOUND、2 个 EAI_AGAIN。
  if (error.startsWith('域名解析失败') && error.includes('EAI_AGAIN')) return 'dns_retry'
  if (error.startsWith('域名解析失败')) return 'dns_failed'
  // 状态为 0、null 或整个字段缺失都算这一档：没有任何抓取信息的合理默认是没抓到，
  // 不是「抓到了但不可用」。
  if (status === null || status === 0) return 'network_failed'
  return 'other'
}

/**
 * 按类汇总一个账户的全部候选。
 *
 * 必须逐条分类再汇总计数，不能取「占比最大的一类」：账户级别几乎都是混合的，
 * 只报一类会漏掉真正的动作。实测 A00049 的四个候选分属三类。
 *
 * @param {Array<object>} attempts
 * @returns {{counts: object, text: string}} counts 只放非零的键，按类名固定顺序插入
 */
export function summarizeDomainAttempts(attempts) {
  const list = Array.isArray(attempts) ? attempts : []
  const tally = {}
  for (const item of list) {
    const kind = classifyDomainAttempt(item)
    tally[kind] = (tally[kind] || 0) + 1
  }

  const counts = {}
  const parts = []
  for (const kind of DOMAIN_ATTEMPT_KINDS) {
    if (!tally[kind]) continue
    counts[kind] = tally[kind]
    parts.push(`${tally[kind]} 个${ATTEMPT_KIND_LABELS[kind]}`)
  }
  return { counts, text: `${list.length} 个候选：${parts.join('、')}` }
}
