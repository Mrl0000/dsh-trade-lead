// 置信度口径：按 claim 衡量「这个账户有几件事被独立来源证实过」，不按证据条数。
//
// 为什么不能按条数：同一条结论被不同渠道重复验证才算更可信，同一份官网反复收割
// 十遍，说的还是同一件事。旧口径 strong * 25 + weak * 10 随收割次数线性上涨，
// 官网抓八次就顶到 100，看着证据充分，实际全账户只有一个来源。
//
// 这里只做纯计算：不读文件、不发请求、不 import 任何模块，输入是账户对象，
// 输出是可落盘的普通对象。

export const CONFIDENCE_CLAIMS = [
  { key: 'trade', label: '海关交易记录', weight: 30 },
  { key: 'domain', label: '官网身份', weight: 25 },
  { key: 'production', label: '生产属性', weight: 20 },
  { key: 'contact', label: '联系方式', weight: 15 },
  { key: 'social', label: '人名与社交', weight: 10 },
]

// 合计权重由表算出，别处不再写一遍 100：表改了而分母没改，claimCoverage 就会越界。
export const CLAIM_WEIGHT_TOTAL = CONFIDENCE_CLAIMS.reduce((sum, claim) => sum + claim.weight, 0)

const CLAIM_KEYS = new Set(CONFIDENCE_CLAIMS.map((claim) => claim.key))

// other 不是一个 claim，它只承接归不了类的证据：既不进 value 也不进覆盖率，
// 但来源要在结果里看得见，否则排查「这条证据算到哪去了」得回去翻账户原数据。
const OTHER = 'other'

/**
 * 证据来源的主机名。同一个站点下的多个页面算一个来源，这是「独立来源」的定义；
 * 取不到主机名时退回 trim + 小写后的原串，至少还能把两串不同的引用分开。
 * 空来源返回空串，由调用方归成一个桶。
 */
function sourceHost(value) {
  const raw = String(value ?? '').trim()
  if (raw === '') return ''
  try {
    const parsed = new URL(raw)
    // 只对 http(s) 取主机名。huisi://session/jubf/pages/3 这类采集引用里
    // 「session」是路径段不是主机，取 hostname 会把所有批次、所有采集会话
    // 的证据并成同一个来源，独立来源就永远只有一个。
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.hostname ? parsed.hostname.toLowerCase() : raw.toLowerCase()
    }
  } catch {
    return raw.toLowerCase()
  }
  // 非 http 的采集引用按会话归桶：页码、页大小、采集日期说的是「这份数据的
  // 第几页、哪天抓的」，不是另一个来源。只认到会话为止，否则同一批采集翻两页
  // 就算两个独立来源，正好是这次要修的「同一来源重复计数」。
  const cut = raw.search(/\/(pages|size|at)\//i)
  return (cut > 0 ? raw.slice(0, cut) : raw).toLowerCase()
}

/**
 * 一条证据归到哪个 claim。显式写了 claim 就用它（新写入的证据会自己标），
 * 否则按 method 推断。
 *
 * 认不出的 method 一律归 other，不抛错：证据是外部写进来的数据，一条怪数据
 * 不该让整次打分崩掉。
 */
export function claimOfEvidence(item) {
  const evidence = item !== null && typeof item === 'object' ? item : {}
  if (CLAIM_KEYS.has(evidence.claim)) return evidence.claim
  const method = String(evidence.method ?? '').trim()
  switch (method) {
    case 'import':
    case 'trade_show':
      return 'trade'
    case 'linkedin_person':
    case 'linkedin_company':
      return 'social'
    case 'official_site':
      // 官网既能证身份也能证产线，写入方把生产属性那次的结论写在 note 里
      return String(evidence.note ?? '').includes('生产属性') ? 'production' : 'domain'
    default:
      // registry / enrichment_api / google_search / pattern_guess 以及未知 method
      return OTHER
  }
}

// 证据强度只分两档：能回去核对具体记录，和只能算是知道了。
function strengthOf(item) {
  const evidence = item !== null && typeof item === 'object' ? item : {}
  return evidence.strength === 'strong' ? 1 : 0.4
}

function countsAny(summary, keys) {
  // 这些字段可能不存在，全部按 0：不要把 undefined 当成「有值」也不要当成负数
  return keys.some((key) => (summary[key] || 0) > 0)
}

/**
 * 字段层面的覆盖：没有证据时，账户上已有的字段也算这件事被确认过。
 * 字段覆盖只给 0.5，因为字段没有可回溯的来源。
 */
function fieldCoverage(account) {
  const covered = new Set()
  if (Number.isFinite(account.shipment?.shipmentCount)) covered.add('trade')
  if (typeof account.domain === 'string' && account.domain.trim() !== '') covered.add('domain')
  // false 也是结论：确认过没有生产属性，也算这件事查清了
  if (account.productionVerified === true || account.productionVerified === false) covered.add('production')
  const summary = account.contactSummary
  const c = summary !== null && typeof summary === 'object' && !Array.isArray(summary) ? summary : {}
  if (countsAny(c, ['emailReadyCount', 'reachReadyCount', 'total', 'personalEmailCount', 'roleEmailCount'])) {
    covered.add('contact')
  }
  if (countsAny(c, ['linkedinCount', 'whatsappCount', 'socialCount', 'phoneCount'])) covered.add('social')
  return covered
}

/**
 * 算一个账户的置信度。
 *
 * @param {object} account 账户（建议传评分引擎里描述归一后的视图）
 * @returns {{ value: number, claims: object[], claimCoverage: number, sources: string[] }}
 */
export function assessConfidence(account) {
  const subject = account !== null && typeof account === 'object' ? account : {}
  const evidence = Array.isArray(subject.evidence) ? subject.evidence : []

  // claim -> (主机名 -> 该来源最强的一条强度)
  const byClaim = new Map()
  for (const item of evidence) {
    const claim = claimOfEvidence(item)
    if (!byClaim.has(claim)) byClaim.set(claim, new Map())
    const bucket = byClaim.get(claim)
    const host = sourceHost(item?.source)
    const value = strengthOf(item)
    const current = bucket.get(host)
    if (current === undefined || value > current) bucket.set(host, value)
  }

  const rankedOf = (claim) => {
    const bucket = byClaim.get(claim)
    if (!bucket) return []
    // 只在同强度时依赖插入顺序，Map 保序，结果稳定
    return [...bucket.entries()].sort((a, b) => b[1] - a[1])
  }

  const fields = fieldCoverage(subject)
  const claims = []
  for (const spec of CONFIDENCE_CLAIMS) {
    const ranked = rankedOf(spec.key)
    const claim = {
      key: spec.key,
      label: spec.label,
      weight: spec.weight,
      covered: ranked.length > 0,
      strength: 0,
      from: '',
      sources: [],
    }
    if (ranked.length > 0) {
      // 第二条、第三条不同来源只加一点：多一个渠道背书有价值，但替代不了
      // 第一条能回溯的证据，所以加到 1 就封顶
      const second = ranked.length > 1 ? 0.15 : 0
      const third = ranked.length > 2 ? 0.1 : 0
      claim.strength = Math.min(1, Number((ranked[0][1] + second + third).toFixed(2)))
      claim.from = 'evidence'
      // 空串是那个「无来源」桶：算强度时占位，但作为标识列出来没有意义
      claim.sources = ranked.map(([host]) => host).filter((host) => host !== '').slice(0, 3)
    } else if (fields.has(spec.key)) {
      // 字段兜底只在完全没有证据时用。有证据时再叠一个 0.5 等于把
      // 「有官网」这一件事算两遍
      claim.covered = true
      claim.strength = 0.5
      claim.from = 'field'
    }
    claims.push(claim)
  }

  const value = Math.round(claims.reduce((sum, claim) => sum + claim.weight * claim.strength, 0))
  const coveredWeight = claims
    .filter((claim) => claim.covered)
    .reduce((sum, claim) => sum + claim.weight, 0)
  const claimCoverage = Number((coveredWeight / CLAIM_WEIGHT_TOTAL).toFixed(2))

  const sources = []
  const pushSource = (host) => {
    if (host === '' || sources.length >= 5 || sources.includes(host)) return
    sources.push(host)
  }
  for (const spec of CONFIDENCE_CLAIMS) {
    for (const [host] of rankedOf(spec.key)) pushSource(host)
  }
  for (const [host] of rankedOf(OTHER)) pushSource(host)

  return { value, claims, claimCoverage, sources }
}
