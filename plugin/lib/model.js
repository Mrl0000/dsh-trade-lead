// 领域模型与枚举：Batch / Account / Contact / Touch / StageLog
// 所有实体都是普通 JSON，可直接存盘、直接过 RPC。

import { createHash } from 'node:crypto'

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

/**
 * 发信投递状态 = 某一封信走到了哪一步。属于 Touch，不属于 Account。
 * 与下面的开发状态是两根轴：投递状态描述「这封信」，开发状态描述「这个客户」。
 * 两者都有 replied，语义不同：这里是「这封信被回了」，那里是「这个客户已回复」。
 */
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
 * 客户开发状态：账户级，表示这个客户跟到了哪一步。
 *
 * 与 stage 完全独立。stage 是插件自己的加工流水（采集→清洗→打分→深挖→验证→入池），
 * 讲的是「这条数据加工到哪一步」；devStatus 讲的是「这个人跟到哪一步」。
 * 入池（S6）之后才开始有开发状态可言，但字段一律存在，默认 new。
 *
 * 为什么手工为准、不从触达记录自动推：
 *   本插件不发信，Touch 靠人工或外部系统录入，延迟不可控。自动推会出现
 *   「手改成 working，第二天被一条旧的 sent 记录盖回 awaiting_reply」，
 *   人手改一次就被系统改回去，等于没有这个字段。以后接了真实发信系统再谈推导。
 */
export const DEV_STATUSES = ['new', 'working', 'awaiting_reply', 'replied']

export const DEV_STATUS_INFO = {
  new: { label: '待开发' },
  working: { label: '跟进中' },
  awaiting_reply: { label: '已发信待回复' },
  replied: { label: '已回复' },
}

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
 * 岗位词典与找人优先序列的**内置缺省**。
 *
 * 为什么不从 config.js 读：这个模块按约定不 import 项目内其它模块，纯函数要能被
 * 单独调用、单独测试。所以缺省值留在这里一份，config.js 的 rolePolicy 留一份同样
 * 内容，两边靠测试对账（漏抄一个词不会报错，只会让同一份数据在两条路径上判出
 * 不同标签）。调用方要改口径就通过 context.rolePolicy 传进来，不传时用这份。
 *
 * seniority 只管职级，影响置信度，不产生职能标签；functionWords 管职能，一个人
 * 可以同时命中多类。rolePriority 是「先联系谁」的序列，见 config.js 里的说明。
 */
export const DEFAULT_ROLE_POLICY = {
  seniority: {
    owner: { words: ['owner', 'proprietor', 'president', 'ceo', 'chief executive', 'chairman', 'founder', 'managing director', 'general director', 'general manager', 'tổng giám đốc', 'giám đốc', '总经理', '老板', '董事', '总裁', '法人'], weight: 1 },
    head: { words: ['vice president', 'vp', 'director', 'head of', 'chief', 'md', 'gm', 'deputy general manager', 'phó tổng giám đốc', 'phó giám đốc', '副总', '总监'], weight: 0.85 },
    manager: { words: ['manager', 'supervisor', 'lead', 'trưởng phòng', 'trưởng bộ phận', '经理', '主管', '组长'], weight: 0.6 },
    staff: { words: ['executive', 'officer', 'specialist', 'coordinator', 'assistant', 'engineer', 'buyer', 'nhân viên', 'chuyên viên', '专员', '工程师', '助理'], weight: 0.4 },
  },
  /**
   * 职能词典。一个职位可以同时命中多个，全部保留。
   * 顺序只影响依据文案的排列，不影响标签是否成立。
   */
  functionWords: {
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
  },
  // 与 config.js 的 rolePolicy.rolePriority 同内容；contactRank 不传 options 时用这一条。
  rolePriority: {
    terminal: ['decision', 'purchasing', 'technical', 'user_dept', 'company_window'],
    channel_a: ['purchasing', 'decision', 'technical', 'user_dept', 'company_window'],
    channel_b: ['purchasing', 'user_dept', 'decision', 'technical', 'company_window'],
    trader: ['decision', 'purchasing', 'user_dept', 'technical', 'company_window'],
    unknown: ['decision', 'purchasing', 'technical', 'user_dept', 'company_window'],
  },
}

/**
 * 取本次判定要用的岗位口径。
 *
 * 传进来的 rolePolicy 按「整体替换」合入：seniority、functionWords、rolePriority
 * 三项各自整块换掉，不做逐词合并。逐词合并看起来更省事，但那样「删掉一个词」
 * 就没法表达——配置里删了词，合并后内置缺省的那个词又回来了，行为不变。
 */
function pickRolePolicy(context) {
  const given = context && typeof context === 'object' ? context.rolePolicy : null
  if (!given || typeof given !== 'object') return DEFAULT_ROLE_POLICY
  const pick = (key) => {
    const value = given[key]
    const usable = value !== null && typeof value === 'object' && !Array.isArray(value)
    return usable ? value : DEFAULT_ROLE_POLICY[key]
  }
  return { seniority: pick('seniority'), functionWords: pick('functionWords'), rolePriority: pick('rolePriority') }
}

function matchAny(text, words) {
  for (const w of words) if (text.includes(w)) return w
  return null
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
 *
 * @param {string} title 原始职位文本
 * @param {object} [context]
 * @param {string} [context.department] 已知部门（来自 LinkedIn 分组、官网组织架构）
 * @param {'small'|'medium'|'large'} [context.companySize] 公司规模，影响决策人建议
 * @param {object} [context.rolePolicy] 岗位口径（seniority / functionWords / rolePriority），
 *   不传用 DEFAULT_ROLE_POLICY；传了按整块替换合入。这条参数是给配置驱动的调用方用的，
 *   历史调用点一律不传，行为与改动前逐字一致。
 */
export function classifyFunctionTags(title, context = {}) {
  const raw = typeof title === 'string' ? title.trim() : ''
  if (!raw) {
    return { functionTags: [], confidence: 0, basis: ['职位为空，无法判定'] }
  }

  const policy = pickRolePolicy(context)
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
  for (const [tag, words] of Object.entries(policy.functionWords)) {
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
  const seniorityKey = Object.entries(policy.seniority).find(([, v]) => matchAny(t, v.words))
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

/**
 * 联系人排序键：把「先联系谁」压成一个数字，越小越靠前。
 *
 * 为什么压成一个数字而不是返回比较器：调用方要把一张联系人表排好、
 * 要挑出第一个人写开发信、要缓存排序结果。单一数值最省事（a.rank - b.rank），
 * 也不必把整份口径带着走。
 *
 * 只读字段，不读任何展示文案：标签、三态、关系、邮箱数量、编号都是结构化字段；
 * 能不能发信、信任分由调用方从 contactQualityOf 的结果传进来，这个模块不 import
 * service，自己算不了。
 *
 * 权重从高到低：否决者垫底 → 岗位优先序列 → 是否拍板 → 能否发信 → 能否触达 →
 * 信任分 → 有没有邮箱 → 编号兜底。顺序按下单效率排的：先排除不该先打扰的人，
 * 再按该找谁排，然后才看联系得通不通。
 *
 * rank 用「定长进制定点」拼接：每一档占固定位宽，依次乘进位基数再加下一档，
 * 全程整数运算。不把各档权重折算成小数相加——0.7 + 0.2 这类累加会在末位漂移，
 * 两组依据不同的联系人会算出同一个数。整数拼接没有这个问题：编号之前那一截
 * 最坏取到 29087，乘上后缀 64^6 约 2.0e15，在 2^53 之内，不丢精度。
 *
 * @param {object} contact 联系人
 * @param {object} [options]
 * @param {string[]} [options.rolePriority] 优先岗位序列，不传用终端客户那条
 * @param {boolean} [options.emailReady] 能否发信，取自 contactQualityOf
 * @param {boolean} [options.reachReady] 能否触达，取自 contactQualityOf
 * @param {number} [options.trustScore] 信任分 0–100，取自 contactQualityOf
 * @returns {{ rank: number, basis: string[], priorityTag: string|null }}
 */
export function contactRank(contact, options = {}) {
  const person = contact && typeof contact === 'object' ? contact : {}
  const opts = options && typeof options === 'object' ? options : {}
  const order = Array.isArray(opts.rolePriority) && opts.rolePriority.length > 0
    ? opts.rolePriority
    : DEFAULT_ROLE_POLICY.rolePriority.terminal
  const tags = Array.isArray(person.functionTags) ? person.functionTags : []
  const basis = []

  // ① 否决者排最后：他不推进，先联系他等于先把阻力请进来。
  const blocker = person.relationship === 'blocker' ? 1 : 0
  basis.push(blocker ? '否决者，排最后' : '非否决者')

  // ② 优先岗位：命中序列里最靠前的那个标签，位次越小越靠前。一个都没命中垫底。
  let priorityTag = null
  let priorityIndex = order.length
  for (let i = 0; i < order.length; i += 1) {
    if (tags.includes(order[i])) {
      priorityTag = order[i]
      priorityIndex = i
      break
    }
  }
  basis.push(priorityTag
    ? `命中优先岗位「${FUNCTION_TAG_INFO[priorityTag] ? FUNCTION_TAG_INFO[priorityTag].label : priorityTag}」`
    : '未命中优先岗位')

  // ③ 三态：true 优先于 null（判不了，还要人确认）优先于 false（确认不拍板）。
  const dm = person.isDecisionMaker
  const dmCode = dm === true ? 0 : dm === false ? 2 : 1
  basis.push(dm === true ? '已确认拍板' : dm === false ? '已确认不拍板' : '是否拍板未确认')

  // ④ 能否发信，再退一步能否触达。
  const emailReady = opts.emailReady === true
  const reachReady = opts.reachReady === true
  basis.push(emailReady ? '可发信' : reachReady ? '仅可触达不可发信' : '无可用触达通道')

  // ⑤ 信任分降序。没给就按 0 算，不按 50 算：编一个中间值会让缺结论的人
  //    排在有结论的人前面，而这里本来就该「不知道的往后排」。
  const rawScore = Number(opts.trustScore)
  const scoreKnown = opts.trustScore !== undefined && opts.trustScore !== null && Number.isFinite(rawScore)
  const trustScore = scoreKnown ? Math.min(100, Math.max(0, Math.round(rawScore))) : 0
  basis.push(scoreKnown ? `信任分 ${trustScore}` : '未给信任分')

  // ⑥ 有没有邮箱：发不了信的人至少还能走别的通道，一个地址都没有的排在后面。
  const emailCount = Array.isArray(person.emails) ? person.emails.length : 0
  basis.push(emailCount > 0 ? `有 ${emailCount} 个邮箱地址` : '无邮箱地址')

  // ⑦ 编号兜底，保证同分时顺序确定。
  const id = String(person.id === null || person.id === undefined ? '' : person.id)
  basis.push(`编号 ${id || '为空'}`)

  let rank = blocker
  rank = rank * (order.length + 1) + priorityIndex
  rank = rank * 3 + dmCode
  rank = rank * 2 + (emailReady ? 0 : 1)
  rank = rank * 2 + (reachReady ? 0 : 1)
  rank = rank * 101 + (100 - trustScore)
  rank = rank * 2 + (emailCount > 0 ? 0 : 1)
  rank = rank * RANK_ID_RADIX ** RANK_ID_DIGITS + rankIdCode(id)

  return { rank, basis, priorityTag }
}

/** 编号在 rank 低位占 6 个 64 进制位：现有编号是「一个字母 + 5 位数字」，正好放得下。 */
const RANK_ID_DIGITS = 6
const RANK_ID_RADIX = 64

/**
 * 编号 → 整数键。按 0-9、A-Z、a-z 依次编码，与 JS 字符串比较的先后一致；
 * 不足 6 位补 0，补位值小于任何真实字符，所以 `C1` 排在 `C10` 前面。
 * 超过 6 位只取前 6 位：编号位数是固定的，真出现更长的号码，同前缀的两行
 * 会算出同一个 rank，由排序的稳定性保持原序，不会乱。
 */
function rankIdCode(id) {
  let code = 0
  for (let i = 0; i < RANK_ID_DIGITS; i += 1) {
    const ch = i < id.length ? id.charCodeAt(i) : 0
    let digit = 0
    if (i < id.length) {
      if (ch >= 48 && ch <= 57) digit = ch - 48 + 1
      else if (ch >= 65 && ch <= 90) digit = ch - 65 + 11
      else if (ch >= 97 && ch <= 122) digit = ch - 97 + 37
      else digit = 63
    }
    code = code * RANK_ID_RADIX + digit
  }
  return code
}

/**
 * 联系方式渠道。用于回答"这个人的联系方式是从哪来的、可信度如何"。
 * 排序 = 可信度从高到低；越靠前的渠道，拿到的信息越接近真实。
 */
export const CONTACT_CHANNELS = [
  { key: 'registry', label: '工商登记库', trust: 0.95, note: '法定登记信息，人名与职务直接可查，但通常没有邮箱' },
  { key: 'official_site', label: '官网团队页/联系我们', trust: 0.9, note: '公司自己公布的，人和职位都对得上' },
  { key: 'linkedin_person', label: 'LinkedIn 个人页', trust: 0.9, note: '有职位、任职时间，可交叉验证' },
  { key: 'linkedin_company', label: 'LinkedIn 公司员工列表', trust: 0.75, note: '能看到谁在这家公司，但职位可能过期' },
  { key: 'trade_show', label: '展会/名录/协会', trust: 0.75, note: '参展联系人，通常是真的采购负责人' },
  { key: 'enrichment_api', label: '第三方反查接口', trust: 0.6, note: '机器匹配，需二次确认' },
  { key: 'google_search', label: '谷歌定向检索', trust: 0.55, note: '可能是旧页面或缓存' },
  { key: 'pattern_guess', label: '邮箱格式推测', trust: 0.25, note: '未经证实的组合，退信风险高' },
]

export function channelTrust(key) {
  return CONTACT_CHANNELS.find((c) => c.key === key)?.trust ?? 0
}

/**
 * 触达通道价值。用于回答"通过这个通道能不能直接找到这个人"。
 * 和 CONTACT_CHANNELS 分开：渠道说的是"信息从哪来"，通道说的是"用什么联系上"。
 * 同一个联系方式既有来源渠道，也有触达通道，两者相乘才是它的强度。
 * 排序 = 通道价值从高到低。
 */
export const REACH_CHANNELS = [
  { key: 'email_personal', label: '人名邮箱', value: 1.0, note: '直达个人，且能判断是不是本人' },
  { key: 'email_role', label: '岗位邮箱', value: 0.85, note: '能发到公司，但可能多人共用，也可能被前台过滤' },
  { key: 'email_company', label: '公司邮箱', value: 0.7, note: '能到公司，不一定是这个人看' },
  { key: 'whatsapp', label: 'WhatsApp', value: 0.7, note: '印尼、中东、南亚的主流；越南站基本不放' },
  { key: 'phone', label: '电话', value: 0.65, note: '能直接对话，但需要时区与语言配合' },
  { key: 'linkedin_dm', label: 'LinkedIn 私信', value: 0.6, note: '能定位到人，非付费账号回复受限' },
  { key: 'zalo', label: 'Zalo/LINE/Telegram/KakaoTalk', value: 0.55, note: '越南、日韩、泰国的本地即时通信，需先加到联系人' },
  { key: 'wechat', label: '微信', value: 0.5, note: '国内与部分东南亚华人圈可用，加好友有门槛' },
]

export function reachValue(key) {
  return REACH_CHANNELS.find((c) => c.key === key)?.value ?? 0
}

/**
 * 主流社交通道拿到的权重。
 *
 * 为什么不是另加一档：通道表是八档固定值，加一档就要重新排全部八档的位置，
 * 而这个值只表达「这是当地主流」，不表达「它比电话强」。取 0.7 与 WhatsApp
 * 基准值持平：WhatsApp 在它的主场（印尼、中东）是主流，Zalo 在越南是主流，
 * 两者在各自国家应当等价，而不是一个天生比另一个高。
 */
export const STANDARD_SOCIAL_VALUE = 0.7

/**
 * 非标准社交通道的封顶值。
 *
 * 为什么要有这一条：通道表里 WhatsApp 是 0.7，那是「WhatsApp 是全世界默认出口」
 * 时代的定值。标准通道改成跟着国家走之后，这个 0.7 就变成了双重身份——在印尼它
 * 是标准通道该拿 0.7，在越南它只是「一个别的社交软件」，不该还和当地的 Zalo 平起平坐。
 * 所以非标准通道一律封顶在 0.55，与通道表里本地即时通信的基准值同档。
 *
 * 效果：越南账户 Zalo 按 0.70、WhatsApp 按 0.55；印尼反过来。国家不在表里时
 * 没有标准通道，所有社交通道都按 0.55 封顶，即「这一国没声明主用哪个，一律算次要」。
 */
export const NON_STANDARD_SOCIAL_VALUE = 0.55

/**
 * 某国的标准社交通道。国家不在表里返回空串，表示「这一国不设标准」，
 * 所有通道按各自基准值算，不做猜测。
 */
export function standardSocialChannel(country, standards) {
  if (!country || !standards || typeof standards !== 'object') return ''
  return typeof standards[country] === 'string' ? standards[country] : ''
}

/**
 * 计算一条社交通道的价值。
 *
 * channel 是**软件名**（zalo / whatsapp / line / kakao / wechat），不是通道表里的档位名。
 * 这两者不完全对应：通道表只有 zalo 一档承载 Zalo、LINE、Telegram、KakaoTalk，
 * 而国家标准分得比这细（泰国是 line、韩国是 kakao）。传入档位名的话，泰国的
 * LINE 永远比不上标准通道，国家表就失效了。
 *
 * 是本国标准软件就取 STANDARD_SOCIAL_VALUE，否则按 NON_STANDARD_SOCIAL_VALUE 封顶。
 *
 * 为什么不把「国家标准」塞进 REACH_CHANNELS：那张表是「通道本身值多少」的固定答案，
 * 会被序列化给界面、被测试按八档断言。国家标准是「在这一国值多少」，随账户变化，
 * 两者不能混在一个常量里。
 */
export function socialReachValue(channel, country, standards) {
  const standard = standardSocialChannel(country, standards)
  if (standard && standard === channel) return STANDARD_SOCIAL_VALUE
  return Math.min(reachValue(channel), NON_STANDARD_SOCIAL_VALUE)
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

/**
 * 行指纹的基础串：账户键 | 归一 HS | 行定位 | 描述摘要。
 *
 * 为什么带行定位（fileRow / page）：慧思一条海关记录就是一行，同一家公司同一个编码
 * 同一个描述在数据里可能出现几十行（几十次出货），不加行定位这几行算出来一模一样。
 * fileRow 优先，因为它比页码细一级：同一页内的多行也能分开。
 *
 * 为什么描述存摘要而不是原文：一个账户最多留 500 条指纹，原文能让 state.json 涨一个
 * 数量级；而「去首尾空白、压连续空白、转小写」之后文本相同就该算同一行，摘要正好表达这点。
 *
 * 导出这个基础串是为了让调用方能按基础串记「第几次出现」，再交给 rowFingerprint 编序号。
 */
export function rowFingerprintBase(row, accountKey) {
  const source = row || {}
  const hs = normalizeHsCode(source.hsCode)

  let location = ''
  if (source.fileRow !== undefined && source.fileRow !== null && source.fileRow !== '') {
    location = `f:${source.fileRow}`
  } else if (source.page !== undefined && source.page !== null && source.page !== '') {
    location = `p:${source.page}`
  }

  const description = typeof source.description === 'string'
    ? source.description.trim().replace(/\s+/g, ' ').toLowerCase()
    : ''
  const descriptionDigest = description
    ? createHash('sha1').update(description).digest('hex')
    : ''

  return [String(accountKey || ''), hs, location, descriptionDigest].join('|')
}

/**
 * 行指纹：同一个账户下内容相同的行应当算出同一个指纹，重复导入时据此整行跳过。
 *
 * 为什么需要 occurrence：调用方常常不给 fileRow 和 page（Agent 工具
 * trade_lead_import_rows 就是这样），一次导入里几十行完全相同的记录会得出同一个基础串。
 * 若不编号，第二次遇到时会被判成重复行整行丢掉，shipmentCount 只加 1 而不是几十，
 * 采购量被压小。编上序号后，同一次导入的第 n 行得到第 n 个指纹；第二次导入同样的
 * 数据会按同样顺序算出同样的序号，于是全部命中、全部跳过——这正是幂等要的效果。
 *
 * @param {object} row 原始行
 * @param {string} accountKey 账户键（域名，或 name:xxx）
 * @param {number} [occurrence] 本次导入中该基础串第几次出现，从 1 起
 */
export function rowFingerprint(row, accountKey, occurrence = 1) {
  const n = Number.isFinite(Number(occurrence)) && Number(occurrence) >= 1
    ? Math.floor(Number(occurrence))
    : 1
  const seed = `${rowFingerprintBase(row, accountKey)}|#${n}`
  return createHash('sha1').update(seed).digest('hex')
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
