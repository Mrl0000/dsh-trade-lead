// 领域模型与枚举：Batch / Account / Contact / Touch / StageLog
// 所有实体都是普通 JSON，可直接存盘、直接过 RPC。

export const STAGES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6']
export const STAGE_EXCLUDED = 'excluded'

export const STAGE_INFO = {
  S1: { label: '采集', next: 'S2', staleAfterDays: 2 },
  S2: { label: '清洗', next: 'S3', staleAfterDays: 2 },
  S3: { label: '打分', next: 'S4', staleAfterDays: 2 },
  S4: { label: '深挖', next: 'S5', staleAfterDays: 5 },
  S5: { label: '验证', next: 'S6', staleAfterDays: 3 },
  S6: { label: '入池', next: null, staleAfterDays: 3 },
  excluded: { label: '已排除', next: null, staleAfterDays: null },
}

export const TIERS = ['A', 'B', 'C', 'D']

/** 四层的中文叫法与推进含义。界面直接用这张表，不另写一套文案。 */
export const TIER_INFO = {
  A: { label: '优先', action: '直接进深挖' },
  B: { label: '复核', action: '补证或复核，升 A 后按 A 推进' },
  C: { label: '观察', action: '不主动投入深挖工时，等新信号' },
  D: { label: '淘汰', action: '不进深挖；转排除需人工确认' },
}

/**
 * 岗位职能标签，可多选。
 *
 * 为什么不是一个角色：职位和决策权不是一一对应。小企业老板既出钱又拍板；
 * 大企业采购经理可能真有决定权；有人既管技术又管采购。压成单一值必然丢信息。
 *
 * 为什么用白话：`gatekeeper`、`champion` 这类词业务方看不懂，界面上要写成
 * 「前台窗口」「采购经办」。
 */
export const FUNCTION_TAGS = ['decision', 'purchasing', 'technical', 'user_dept', 'company_window']

export const FUNCTION_TAG_INFO = {
  decision: { label: '拍板管钱', talk: 'ROI、交期、账期、合作框架' },
  purchasing: { label: '采购经办', talk: '报价单、条款、合同流程' },
  technical: { label: '技术把关', talk: '参数、认证、样品测试' },
  user_dept: { label: '使用部门', talk: '使用场景、库存周转、售后' },
  company_window: { label: '前台窗口', talk: '转达，先打听职级与分工' },
}

/**
 * 关系标签，与职位职能无关。
 *
 * 原 `champion` 角色就是这里的 `champion`：它是「这个人愿不愿意帮你推进」，
 * 不是「这个人的岗位是什么」。技术经理可以是内线，采购经理也可以是阻力。
 */
export const RELATIONSHIPS = ['champion', 'blocker', 'neutral', 'untouched']

export const RELATIONSHIP_INFO = {
  champion: { label: '内线' },
  blocker: { label: '阻力' },
  neutral: { label: '未表态' },
  untouched: { label: '未接触' },
}

/**
 * 邮箱类型 = 地址"长得像谁"，只看地址本身，不涉及能不能收到。
 * catchall 不在这里：它是"这个域名全收、验不出真假"，属于验证状态，不是地址类型。
 * 两根轴必须分开——混成一根，就会出现"因为验不出，所以连它是人名邮箱都不知道了"。
 */
export const EMAIL_TYPES = ['personal', 'role', 'company', 'unknown']

export const VERIFY_STATUSES = [
  'unverified',
  'mx_ok',
  'smtp_valid',
  'smtp_invalid',
  'catchall',
  'timeout',
  'hard_bounce',
  'soft_bounce',
]

export const CHANNELS = ['email', 'linkedin', 'whatsapp', 'phone', 'other']

export const DELIVERY_STATUSES = [
  'queued',
  'sent',
  'delivered',
  'opened',
  'replied',
  'bounced_hard',
  'bounced_soft',
  'unknown',
]

/**
 * 邮件地址类型判定：只看地址本身，不需要联网。
 *
 * 四类的业务含义不同，不能混：
 * - role    角色邮箱（info@ / sales@ / 采购@）：整个部门共用，谁在看不知道，回复率最低
 * - personal 人名邮箱（firstname.lastname@）：指向具体一个人，能问责、能跟进
 * - company 公司名邮箱（acme@acme.com / acmestorage@acme.com）：仍是公共信箱，只是长得像名字
 * - unknown  单段无分隔符、又不像域名主体（如 zhangwei@）：分不清是人名还是缩写，判不了
 *
 * 为什么要单独分 company：真实复盘里 52 个"经验证有效的个人邮箱"只有 17 个是真名，
 * 30 个是公司名。把公司名算成人名邮箱，会让"人名邮箱占比"这个指标虚高。
 */
const ROLE_PREFIXES = new Set([
  'info', 'sales', 'purchase', 'purchasing', 'purchaser', 'procurement', 'contact', 'admin',
  'office', 'support', 'service', 'enquiry', 'inquiry', 'enquiries', 'inquiries', 'marketing',
  'export', 'import', 'hr', 'jobs', 'career', 'webmaster', 'postmaster', 'hello', 'mail', 'team',
  'orders', 'order', 'account', 'accounts', 'finance', 'billing', 'general', 'reception',
  'owner', 'boss', 'manager', 'director', 'ceo', 'cfo', 'coo', 'md', 'gm', 'executive',
  '采购', '销售', '信息', '客服', '联系', '市场', '财务', '人事', '总经理', '业务',
])

/** 域名主体后面常跟的通用词，用来识别「域名 + 通用词」式的公司邮箱。 */
const GENERIC_WORDS = new Set([
  'ltd', 'limited', 'inc', 'incorporated', 'co', 'corp', 'corporation', 'company',
  'group', 'holding', 'holdings', 'sdn', 'bhd', 'sdnbhd', 'plc', 'llc', 'gmbh',
  'intl', 'international', 'global', 'asia', 'malaysia', 'my', 'sg', 'singapore',
  'vietnam', 'vn', 'india', 'in', 'thailand', 'th', 'trade', 'trading', 'industry',
  'industries', 'enterprise', 'enterprises', 'tech', 'technology', 'storage',
])

/** 两级公共后缀：遇到这些时域名主体要往前再取一段。 */
const TWO_PART_SUFFIXES = new Set([
  'co.uk', 'com.my', 'com.sg', 'com.vn', 'co.id', 'com.br', 'co.in', 'com.au',
  'co.nz', 'com.tr', 'com.mx', 'com.ar', 'com.cn', 'com.hk', 'com.tw', 'co.th',
  'co.jp', 'com.ph', 'com.pk', 'com.sa', 'com.eg',
])

/** 从域名取出可读的主体词，如 acme-storage.co.uk → acmestorage。 */
export function registrableLabel(domain) {
  if (typeof domain !== 'string') return ''
  const parts = domain.trim().toLowerCase().split('.').filter(Boolean)
  if (parts.length < 2) return ''
  const lastTwo = parts.slice(-2).join('.')
  const label = TWO_PART_SUFFIXES.has(lastTwo) && parts.length >= 3
    ? parts[parts.length - 3]
    : parts[parts.length - 2]
  return (label || '').replace(/[^a-z0-9]/g, '')
}

export function classifyEmailType(address, domain = '') {
  if (typeof address !== 'string' || !address.includes('@')) return 'unknown'
  const parts = address.toLowerCase().split('@')
  const local = parts[0] || ''
  const addressDomain = parts[1] || ''
  if (!local) return 'unknown'

  const firstToken = local.split(/[._-]/)[0]
  const squashed = local.replace(/[._-]/g, '')

  // 1. 角色邮箱：首段是角色词，或整体就是角色词
  if (ROLE_PREFIXES.has(firstToken) || ROLE_PREFIXES.has(squashed)) return 'role'
  // 纯数字（如 12345@）通常是工号或部门信箱
  if (/^\d+$/.test(squashed)) return 'role'

  // 1b. 角色词夹在中间（acme.info@ / acme.sales@）：仍是部门信箱，不是人。
  //     只看首段会把它判成人名邮箱，把角色邮箱算进"人名占比"。
  const tokens = local.split(/[._-]/).filter(Boolean)
  if (tokens.length > 1 && tokens.some((tok) => ROLE_PREFIXES.has(tok))) {
    const label = registrableLabel(domain || addressDomain)
    // 如果另一段正好是域名主体，就是「公司 + 角色」组合，判 company 更准
    if (label && label.length >= 3 && tokens.some((tok) => tok === label)) return 'company'
    return 'role'
  }

  // 2. 公司名邮箱：local 与域名主体重合
  const label = registrableLabel(domain || addressDomain)
  if (label && label.length >= 3 && squashed.includes(label)) {
    if (squashed === label) return 'company'
    const rest = squashed.split(label).join('')
    // 域名主体 + 通用词（acmeltd@、acme-group@）
    if (rest && (/^\d+$/.test(rest) || GENERIC_WORDS.has(rest))) return 'company'
    // 域名主体 + 其它尾巴，且整段没有分隔符（acmestorage@acme.com）
    if (rest.length >= 3 && !/[._-]/.test(local) && squashed.startsWith(label)) return 'company'
  }

  // 3. 有分隔符（firstname.lastname / f.lastname / first_last）→ 人名邮箱
  if (/[._-]/.test(local)) return 'personal'

  // 4. 单段无分隔符（zhangwei@ / siti@）：
  //    可能是名，也可能是缩写或地名，机器判不了。判不了就说判不了，
  //    不要乐观地算进人名邮箱——那会让"人名邮箱占比"这个指标虚高。
  return 'unknown'
}

/**
 * 岗位职能标签判定。可返回多个标签。
 *
 * 与旧「单一角色」的差别：不再要求一个人只能属于一类。
 * `Assistant Purchasing Manager` 同时得到 `purchasing`，不因为含 assistant 就被摘掉采购职能。
 *
 * 三条保留的修正是踩过的坑：
 * 1. 次序：先看有没有实职职能，再看是不是「助理 + 对象」结构。
 * 2. 「助理」要区分对象：`assistant to the managing director` 是前台窗口；
 *    `assistant manager` 是次级管理者。
 * 3. 判不了就给空标签，不硬塞。
 */

const SENIORITY = {
  owner: { words: ['owner', 'proprietor', 'president', 'ceo', 'chief executive', 'chairman', 'founder', 'managing director', 'general director', 'general manager', 'tổng giám đốc', 'giám đốc', '总经理', '老板', '董事', '总裁', '法人'], weight: 1 },
  head: { words: ['vice president', 'vp', 'director', 'head of', 'chief', 'md', 'gm', 'deputy general manager', 'phó tổng giám đốc', 'phó giám đốc', '副总', '总监'], weight: 0.85 },
  manager: { words: ['manager', 'supervisor', 'lead', 'trưởng phòng', 'trưởng bộ phận', '经理', '主管', '组长'], weight: 0.6 },
  staff: { words: ['executive', 'officer', 'specialist', 'coordinator', 'assistant', 'engineer', 'buyer', 'nhân viên', 'chuyên viên', '专员', '工程师', '助理'], weight: 0.4 },
}

/**
 * 职能词典。一个职位可以同时命中多个，全部保留。
 * 顺序只影响依据文案的排列，不影响标签是否成立。
 */
const FUNCTION_WORDS = {
  decision: ['owner', 'proprietor', 'president', 'ceo', 'chief executive', 'chairman', 'founder',
    'managing director', 'general director', 'general manager', 'tổng giám đốc', 'giám đốc',
    '总经理', '老板', '董事', '总裁', '法人'],
  purchasing: ['purchas', 'procure', 'buyer', 'buying', 'sourcing', 'supply chain', 'category manager',
    'import manager', 'mua hàng', 'thu mua', 'cung ứng', '采购', '买手', '供应链', '寻源'],
  technical: ['engineer', 'engineering', 'technical', 'technology', 'quality', 'q&a', 'qc', 'qa',
    'r&d', 'rd ', 'product', 'technologist', 'production', 'plant', 'kỹ thuật', 'chất lượng',
    '工程', '技术', '品质', '研发', '生产', '品控'],
  user_dept: ['sales manager', 'sales director', 'business development', 'project manager',
    'export manager', '业务', '项目', '销售'],
  company_window: ['assistant', 'secretary', 'receptionist', 'admin', 'office manager', 'front desk',
    'clerk', 'thư ký', '助理', '秘书', '前台', '文员'],
}

function matchAny(text, words) {
  for (const w of words) if (text.includes(w)) return w
  return null
}

/**
 * @param {string} title 原始职位文本
 * @param {object} [context]
 * @param {string} [context.department] 已知部门（来自 LinkedIn 分组、官网组织架构）
 * @param {'small'|'medium'|'large'} [context.companySize] 公司规模，影响决策人建议
 */
export function classifyFunctionTags(title, context = {}) {
  const raw = typeof title === 'string' ? title.trim() : ''
  if (!raw) {
    return { functionTags: [], confidence: 0, basis: ['职位为空，无法判定'] }
  }

  const t = raw.toLowerCase().replace(/\s+/g, ' ')
  const text = `${t} ${String(context.department || '').toLowerCase()}`
  const basis = []
  const tags = []

  // ① 「助理 + 对象」结构：只有这一个标签，且不继承对象的职能。
  //    `Assistant to the Managing Director` 是窗口，不是决策人。
  if (/assistant\s+(to|of|for)\s+/.test(t) || /的助理/.test(raw)) {
    return {
      functionTags: ['company_window'],
      confidence: 0.75,
      basis: [`「助理 + 对象」结构（${raw}）→ 前台窗口，不继承被助理对象的职能`],
    }
  }

  // ② 逐个职能检查，命中即加标签。
  for (const [tag, words] of Object.entries(FUNCTION_WORDS)) {
    const hit = matchAny(text, words)
    if (hit) {
      tags.push(tag)
      basis.push(`命中「${hit}」→ ${FUNCTION_TAG_INFO[tag].label}`)
    }
  }

  if (tags.length === 0) {
    return { functionTags: [], confidence: 0.1, basis: [`未命中任何职能词（${raw}）`] }
  }

  // ③ 置信度：看职级是否明确。只有职能没有职级时仍然给标签，只是置信度低。
  const seniorityKey = Object.entries(SENIORITY).find(([, v]) => matchAny(t, v.words))
  const seniorityWeight = seniorityKey ? seniorityKey[1].weight : 0

  let confidence
  if (tags.includes('decision')) confidence = seniorityWeight >= 0.85 ? 0.9 : 0.75
  else if (seniorityWeight >= 0.6) confidence = 0.85
  else if (seniorityWeight > 0) confidence = 0.65
  else confidence = 0.5

  if (!seniorityKey) basis.push('职级不明，置信度按中等偏下')
  else basis.push(`职级「${matchAny(t, seniorityKey[1].words)}」`)

  return { functionTags: tags, confidence, basis }
}

/** 标签里是否含某个。 */
export function hasTag(contact, tag) {
  return Array.isArray(contact?.functionTags) && contact.functionTags.includes(tag)
}

/**
 * 是否拍板管钱。三态：true 是、false 否、null 不知道。
 *
 * 为什么允许 null：判断不了时给 false 会让真决策人永远不被跟进；
 * 给 null 只是多问一句。代价不对称，所以给 null。
 *
 * 公司规模来源：深挖阶段拿到的官网/领英信息。拿不到就按未知处理，全判 null。
 */
export function suggestDecisionMaker(functionTags, context = {}) {
  const tags = Array.isArray(functionTags) ? functionTags : []
  if (tags.includes('decision')) {
    return { isDecisionMaker: true, basis: '职位为拍板层（老板/总经理/董事）' }
  }
  if (tags.includes('purchasing')) {
    const size = context.companySize
    if (size === 'small') {
      return { isDecisionMaker: null, basis: '中小企业采购岗常直接拍板，需人工确认' }
    }
    if (size === 'large') {
      return { isDecisionMaker: false, basis: '大型企业分工细，采购通常只经手' }
    }
    return { isDecisionMaker: null, basis: '公司规模未知，采购岗是否拍板需人工确认' }
  }
  if (tags.includes('technical') || tags.includes('user_dept')) {
    return { isDecisionMaker: false, basis: '技术/使用部门通常是否决权或需求方，不拍板' }
  }
  if (tags.includes('company_window')) {
    return { isDecisionMaker: false, basis: '公司对外窗口，不参与决策' }
  }
  return { isDecisionMaker: null, basis: '无职能标签，无法判断' }
}

// ---------------------------------------------------------------------------
// 兼容层：旧的单一角色接口
//
// 多标签体系（classifyFunctionTags / FUNCTION_TAGS）是新方案的方向，但当前
// service.js 与多个测试套件仍在调用 classifyDmuRole 与 DMU_ROLES。
// 在调用方全部迁移完成前保留这两个导出，避免插件加载失败。
// 迁移完成后整段删除。
// ---------------------------------------------------------------------------

export const DMU_ROLES = ['economic_buyer', 'champion', 'technical_buyer', 'gatekeeper', 'unknown']

const FUNCTIONS = {
  purchasing: { words: ['purchas', 'procure', 'buyer', 'buying', 'sourcing', 'supply chain', 'category manager', 'mua hàng', 'thu mua', 'cung ứng', '采购', '买手', '供应链', '寻源'], weight: 1 },
  technical: { words: ['engineer', 'engineering', 'technical', 'technology', 'quality', 'q&a', 'r&d', 'rd ', 'product', 'technologist', 'kỹ thuật', 'chất lượng', '工程', '技术', '品质', '研发', '产品'], weight: 0.8 },
  ownership: { words: ['owner', 'president', 'ceo', 'chief executive', 'chairman', 'founder', 'managing director', 'general director', 'general manager', 'tổng giám đốc', 'giám đốc', '总经理', '老板', '董事', '总裁', '法人'], weight: 1 },
  admin: { words: ['assistant', 'secretary', 'receptionist', 'admin', 'office manager', 'front desk', 'clerk', 'thư ký', '助理', '秘书', '前台', '文员'], weight: 0.9 },
}

/**
 * 旧的单一角色判定。保留给尚未迁移的调用方。
 * 新代码请用 classifyFunctionTags（支持多标签）。
 */
export function classifyDmuRole(title, context = {}) {
  const raw = typeof title === 'string' ? title.trim() : ''
  if (!raw) return { role: 'unknown', confidence: 0, basis: '职位为空，无法判定' }

  const t = raw.toLowerCase().replace(/\s+/g, ' ')

  if (/assistant\s+(to|of|for)\s+/.test(t) || /的助理/.test(raw)) {
    return {
      role: 'gatekeeper',
      confidence: 0.75,
      basis: `「助理 + 对象」结构（${raw}）→ 守门人而非管理者`,
    }
  }

  const seniorityKey = Object.entries(SENIORITY).find(([, v]) => matchAny(t, v.words))
  const seniority = seniorityKey ? { key: seniorityKey[0], ...seniorityKey[1], hit: matchAny(t, seniorityKey[1].words) } : null
  const fnKey = Object.entries(FUNCTIONS).find(([, v]) => matchAny(t, v.words))
  const fn = fnKey ? { key: fnKey[0], ...fnKey[1], hit: matchAny(t, fnKey[1].words) } : null
  const deptFn = context.department
    ? Object.entries(FUNCTIONS).find(([, v]) => matchAny(String(context.department).toLowerCase(), v.words))
    : null

  const effectiveFn = fn || (deptFn ? { key: deptFn[0], ...deptFn[1], hit: `部门：${context.department}` } : null)

  if (seniority && effectiveFn) {
    if (effectiveFn.key === 'ownership') {
      return {
        role: 'economic_buyer',
        confidence: seniority.weight >= 0.85 ? 0.9 : 0.7,
        basis: `职级「${seniority.hit}」+ 职能「${effectiveFn.hit}」→ 经济决策人（${raw}）`,
      }
    }
    if (effectiveFn.key === 'purchasing') {
      const high = seniority.weight >= 0.6
      return {
        role: 'champion',
        confidence: high ? 0.9 : 0.65,
        basis: `职级「${seniority.hit}」+ 采购职能「${effectiveFn.hit}」→ 内部推动者（${raw}）`,
      }
    }
    if (effectiveFn.key === 'technical') {
      const high = seniority.weight >= 0.6
      return {
        role: high ? 'technical_buyer' : 'unknown',
        confidence: high ? 0.75 : 0.3,
        basis: high
          ? `职级「${seniority.hit}」+ 技术职能「${effectiveFn.hit}」→ 技术把关人（${raw}）`
          : `技术专员级（${raw}），是否有采购否决权不明，标未判定`,
      }
    }
    if (effectiveFn.key === 'admin') {
      return {
        role: 'gatekeeper',
        confidence: 0.8,
        basis: `行政职能「${effectiveFn.hit}」→ 守门人（${raw}）`,
      }
    }
  }

  if (!seniority && effectiveFn?.key === 'purchasing') {
    return {
      role: 'champion',
      confidence: 0.5,
      basis: `仅有采购职能「${effectiveFn.hit}」、职级不明 → 暂按内部推动者（${raw}）`,
    }
  }

  if (seniority && !effectiveFn) {
    if (seniority.key === 'owner' || (seniority.key === 'head' && context.smallCompany)) {
      return {
        role: 'economic_buyer',
        confidence: context.smallCompany ? 0.7 : 0.5,
        basis: `职级「${seniority.hit}」+ 职能不明${context.smallCompany ? '（小公司，通常兼管采购）' : ''}（${raw}）`,
      }
    }
    return {
      role: 'unknown',
      confidence: 0.2,
      basis: `职级「${seniority.hit}」但职能不明（${raw}），无法判断是否管采购`,
    }
  }

  return { role: 'unknown', confidence: 0.1, basis: `未命中任何角色规则（${raw}）` }
}

/**
 * 联系方式渠道。用于回答"这个人的联系方式是从哪来的、可信度如何"。
 * 排序 = 可信度从高到低；越靠前的渠道，拿到的信息越接近真实。
 */
export const CONTACT_CHANNELS = [
  { key: 'official_site', label: '官网团队页/联系我们', trust: 0.9, note: '公司自己公布的，人和职位都对得上' },
  { key: 'linkedin_person', label: 'LinkedIn 个人页', trust: 0.85, note: '有职位、任职时间，可交叉验证' },
  { key: 'linkedin_company', label: 'LinkedIn 公司员工列表', trust: 0.7, note: '能看到谁在这家公司，但职位可能过期' },
  { key: 'trade_show', label: '展会/名录/协会', trust: 0.7, note: '参展联系人，通常是真的采购负责人' },
  { key: 'enrichment_api', label: '第三方反查接口', trust: 0.6, note: '机器匹配，需二次确认' },
  { key: 'google_search', label: '谷歌定向检索', trust: 0.5, note: '可能是旧页面或缓存' },
  { key: 'pattern_guess', label: '邮箱格式推测', trust: 0.2, note: '未经证实的组合，退信风险高' },
]

export function channelTrust(key) {
  return CONTACT_CHANNELS.find((c) => c.key === key)?.trust ?? 0
}

/**
 * HS 编码归一：去非数字 → 取前 8 位。
 * 注意不能"取小数点前的部分"：7208.1000 是 7208.10 + 00，按小数点切会退化成 7208。
 * 必须先剥掉所有非数字，再截 8 位。
 */
export function normalizeHsCode(input) {
  if (input === null || input === undefined) return ''
  const digits = String(input).trim().replace(/\D/g, '')
  return digits.slice(0, 8)
}

/** 域名归一：去协议、去 www、去端口、转小写。没有域名返回空串。 */
export function normalizeDomain(input) {
  if (typeof input !== 'string') return ''
  let text = input.trim().toLowerCase()
  if (!text) return ''
  text = text.replace(/^https?:\/\//, '').replace(/^www\./, '')
  text = text.split('/')[0].split('?')[0].split('#')[0].split(':')[0]
  text = text.replace(/\.$/, '')
  if (!text.includes('.')) return ''
  if (!/^[a-z0-9.-]+$/.test(text)) return ''
  return text
}

export function isoNow() {
  return new Date().toISOString()
}

/**
 * 数据来源站点标识。用于拼可回溯的证据来源。
 */
export const PROVENANCE_SITES = {
  huisi: { label: '环球慧思 GTIS', urlTemplate: 'https://g6.globalwits.cn/tradesearch/index' },
}

/**
 * 构造可回溯的证据来源标识。
 *
 * 为什么需要：海关数据是批量导入的，每一行没有独立 URL。
 * 但「这一行是从哪次采集、哪一页来的」是可表达的，且能据此复现查询。
 * 存成 URI 形式而不是自由文本，是为了将来能解析、能去重、能批量复核。
 *
 * 格式：`<site>://session/<id>/pages/<n[,m]>/size/<n>/at/<yyyy-mm-dd>`
 * 例：`huisi://session/jubf/pages/1,2,3/size/30/at/2026-12-16`
 *
 * 缺哪段就省哪段；一段都拼不出来时返回空串，由调用方决定降级为 weak。
 *
 * @param {object} provenance 批次级来源信息
 * @param {string} provenance.site 站点 key，默认 huisi
 * @param {string} [provenance.sessionId] 采集会话 id
 * @param {string} [provenance.capturedAt] 采集时间 ISO
 * @param {object} [row] 行级补充
 * @param {number|number[]} [row.page] 该行所在页码；数组表示跨多页
 * @param {number} [row.pageSize] 每页条数
 * @returns {string}
 */
export function buildProvenanceRef(provenance, row = {}) {
  const prov = provenance || {}
  const site = String(prov.site || 'huisi')
  const segs = []

  const sessionId = String(prov.sessionId || '').trim()
  if (sessionId) segs.push(`session/${encodeURIComponent(sessionId)}`)

  const pages = normalizePages(row.page)
  if (pages.length === 1) segs.push(`pages/${pages[0]}`)
  else if (pages.length > 1) segs.push(`pages/${pages.join(',')}`)

  // 页大小优先取行级（同一批里可能换过页大小），否则用批次级
  const pageSize = Number(row.pageSize ?? prov.pageSize)
  if (Number.isFinite(pageSize) && pageSize > 0) segs.push(`size/${pageSize}`)

  const capturedAt = String(prov.capturedAt || '').trim()
  if (capturedAt) {
    const day = capturedAt.slice(0, 10)
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) segs.push(`at/${day}`)
  }

  if (segs.length === 0) return ''
  return `${site}://${segs.join('/')}`
}

/** 页码归一：单个数字、数组、字符串逗号分隔都转成去重升序的整数数组。 */
function normalizePages(input) {
  if (input === null || input === undefined || input === '') return []
  const raw = Array.isArray(input) ? input : String(input).split(',')
  const out = []
  for (const item of raw) {
    const n = Number.parseInt(String(item).trim(), 10)
    if (Number.isFinite(n) && n > 0 && !out.includes(n)) out.push(n)
  }
  return out.sort((a, b) => a - b)
}

/**
 * 解析证据来源，决定它的强度。
 *
 * 强度只表达「这条来源能不能回去核对」，不表达「这条信息可不可靠」。
 *   strong：能定位到具体记录（有 URL，或能拼出采集会话 + 页码）
 *   weak：只知道是导入的，回不去（例如人工粘贴、缺少来源信息）
 *
 * 注意：一条 strong 只给 25 点置信度，仍低于 confidenceFloor（40），
 * 所以「只有海关记录」不会被判成可联系——这是设计意图，不是 bug。
 */
export function resolveEvidenceSource(row, provenance) {
  const explicit = String((row && (row.sourceUrl || row.source)) || '').trim()
  if (explicit) {
    return { source: explicit, strength: 'strong', basis: 'row-url' }
  }
  const ref = buildProvenanceRef(provenance, row || {})
  if (ref) {
    return { source: ref, strength: 'strong', basis: 'batch-provenance' }
  }
  return { source: '', strength: 'weak', basis: 'none' }
}

export function daysBetween(fromIso, toIso = isoNow()) {
  const from = Date.parse(fromIso)
  const to = Date.parse(toIso)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null
  return Math.max(0, Math.floor((to - from) / 86400000))
}

export function isStale(account, toIso = isoNow(), overrides = {}) {
  const info = STAGE_INFO[account.stage]
  if (!info || info.staleAfterDays === null) return false
  const limit = overrides[account.stage] ?? info.staleAfterDays
  const days = daysBetween(account.stageEnteredAt, toIso)
  return days !== null && days > limit
}
