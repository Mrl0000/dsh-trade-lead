// 领域操作：批次、账户、联系人、触达、阶段机、看板聚合。
// 同一套实现同时供 UI 路由与 Agent 工具调用，避免两套逻辑分叉。
import { Store } from './store.js'
import {
  STAGE_INFO, STAGES, STAGE_EXCLUDED,
  classifyEmailType, classifyFunctionTags, suggestDecisionMaker, hasTag, contactRank,
  FUNCTION_TAGS, FUNCTION_TAG_INFO,
  RELATIONSHIPS, RELATIONSHIP_INFO,
  EMAIL_TYPES, VERIFY_STATUSES, CHANNELS, DELIVERY_STATUSES,
  DEV_STATUSES, DEV_STATUS_INFO,
  normalizeHsCode, normalizeDomain,
  isoNow, daysBetween, isStale, channelTrust, CONTACT_CHANNELS,
  REACH_CHANNELS, reachValue, STANDARD_SOCIAL_VALUE, NON_STANDARD_SOCIAL_VALUE, standardSocialChannel,
  resolveEvidenceSource, buildProvenanceRef,
  rowFingerprint, rowFingerprintBase,
} from './model.js'
import { scoreAccount, gateSupportsUnknownPolicy, UNKNOWN_POLICIES } from './scoring.js'
import {
  lineDictionaries, resolveLineDictionaries, buildPatchedScorecard,
  buildPatchedDictionaries,
} from './config.js'
import {
  ENGINE_VERSION, snapshotScorecard, makeVersion, nextSeq, publishedOf, latestDraft,
  resolveScorecard, resolveVersionId, makeEvaluatedWith,
  ensureLegacyVersions, publishVersion, retireVersion, isMutable,
} from './profile.js'
import {
  createCrawlPlan, recordProbe, recordPage,
  summarizePlan, nextPendingWindow, crawlInstruction,
  judgeCap, splitMonthWindow, verifyPageTurn, rowsFingerprint,
  CAP_LAST_PAGE, PAGE_SIZE,
} from './crawl.js'
import { RULES, ruleStats, suspectRules, rulesByCategory } from './rules.js'
// S4 采集层。四个模块都是纯函数 + 注入 I/O，这里只做编排与落盘。
import {
  classifyDomainAttempt, generateDomainCandidates, judgeDomainIdentity, summarizeDomainAttempts,
} from './research/domain.js'
import { verifyAddress as verifyAddressNetwork } from './research/mailverify.js'
import { fetchPage as fetchPageNetwork } from './research/http.js'
import { extractContacts, extractSerpEmails, extractorReport, parseSerp, rankContactPages, listSameSiteLinks, extractAboutText, isPersonalEmailDomain } from './research/site.js'
import { judgeProduction, judgeEntityNature, rankProductionPages, ENTITY_NATURES } from './research/production.js'
import { createQhsClient, mapToContactInputs } from './research/qhs.js'
import { parseTabularFile } from './importer.js'
import { resolveMx as dnsResolveMx } from 'node:dns/promises'
import { createConnection } from 'node:net'

// 来源不明的联系方式按最低可信渠道计，不按 0 计。
// 按 0 计会让"只有 WhatsApp、不知道从哪拿到的"人直接归零，等于丢掉一条可用线索。
const UNKNOWN_SOURCE_TRUST = 0.55

// 社交通道字段：各自独立存，不用一个 boolean 表示"有联系方式"。
const SOCIAL_FIELDS = ['zalo', 'telegram', 'line', 'kakao', 'wechat']

// 只有这三档算"可以发开发信"。catch-all 不降权：实测退信 4.0%，低于非 catch-all 的 8.3%。
const EMAIL_READY_STATUSES = ['smtp_valid', 'mx_ok', 'catchall']

// 每个账户保留的行指纹上限。
// 海关数据一个账户几百行算多的，500 够用；不设上限 state.json 会随重导次数无限变长。
// 超限丢最早的：代价是老行下次重导时被当成新行再加一次，这是可接受的降级——
// 它只会让少数账户回退到「重导一次不加倍」，不丢数据、不报错。
const ROW_FINGERPRINT_LIMIT = 500

// 每个账户保留的评估历史条数。
// 历史回答的是「这家怎么变过来的」，给的是最近几次结论，不是完整审计流水；
// 不设上限则每重算一次就多一条，state.json 会随重算次数无限变长。
const EVAL_HISTORY_LIMIT = 5

// 邮箱类型 → 触达通道。判不出类型的按公司邮箱算，不按人名邮箱算。
const EMAIL_TYPE_TO_REACH = {
  personal: 'email_personal',
  role: 'email_role',
  company: 'email_company',
  unknown: 'email_company',
}

// 线索来源的展示文案。短标签用于列表一列里并排多个来源，
// 长文案用于抽屉里的来源明细与工具输出，两者不能混用。
const SOURCE_LABEL = {
  import: '慧思海关',
  official_site: '官网',
  qhs_api: '环球搜',
  registry: '登记库',
  linkedin_person: 'LinkedIn',
  linkedin_company: 'LinkedIn',
  google_search: 'Google',
  pattern_guess: '推测',
  enrichment_api: '富化',
  trade_show: '展会',
}

const METHOD_LABEL = {
  import: '慧思海关导入',
  official_site: '官网核验',
  qhs_api: '环球搜',
  registry: '工商登记库',
  linkedin_person: 'LinkedIn 个人页',
  linkedin_company: 'LinkedIn 公司页',
  google_search: 'Google 搜索',
  pattern_guess: '邮箱规律推测',
  enrichment_api: '富化接口',
  trade_show: '展会',
}

// 联系能力分档：把「这一家现在能不能被触达」压成一列。
// mail 优先于 social，social 优先于 li——开发信是主路径，社交与 LinkedIn 是备用路径。
// 只看非死地址：smtp_invalid 与 hard_bounce 都不算能发信。
const DEAD_EMAIL_STATUSES = ['smtp_invalid', 'hard_bounce']

// 人工复核能下的三种结论。刻意不复用 domain.js 的 DOMAIN_VERDICTS：
// 那一组是身份判定引擎的输出，rejected 不在其中——机器永远不「否定」一个候选，
// 它只会判 none（没找到）。「不是这家」是人才做的判断，属于另一套词汇。
const HUMAN_DOMAIN_VERDICTS = ['confirmed', 'related_entity', 'rejected']

// 请求参数不合法统一按 400 回。Host 路由与 Agent 工具都调同一批方法，
// 状态码只能靠 error.status 让路由层区分「用户填错」和「程序出错」。
function badRequest(message) {
  const error = new Error(message)
  error.status = 400
  return error
}

/**
 * 把账户里存的站点串变成可抓的网址。
 *
 * 账户的 website 有可能是 'synnexfpt.com'、'https://x.com/path'、'vn.sharp' 三种形态，
 * 统一补成 https 网址；补不出主机名的返回空串，由调用方当作"没有官网"。
 */
function toHttpUrl(value) {
  const raw = String(value || '').trim()
  if (raw === '') return ''
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  try {
    const url = new URL(withScheme)
    if (!url.hostname.includes('.')) return ''
    return url.toString()
  } catch {
    return ''
  }
}

/**
 * 从多页抽出结果里挑一条当业务简介。
 *
 * 按来源优先级挑，不按长度挑：关于页的段落说的是「这家公司做什么」，
 * meta 描述说的是「这个网站卖什么」，后者经常只是一句广告词，长也说明不了什么。
 * 同一优先级下取最长的：同一类来源里，句子越短越可能是标题或口号。
 */
function pickBrief(harvested) {
  const RANK = { about_section: 4, og_description: 3, meta_description: 2, longest_block: 1 }
  let best = { text: '', source: '', url: '' }
  let bestRank = 0
  for (const page of harvested || []) {
    const item = page?.brief
    if (!item || !item.text) continue
    const rank = RANK[item.source] || 0
    if (rank > bestRank || (rank === bestRank && item.text.length > best.text.length)) {
      best = { text: item.text, source: item.source, url: page.url || '' }
      bestRank = rank
    }
  }
  return best
}

/**
 * 判断一个账户是否该进「待复核域名」清单，以及进来是因为哪一类原因。
 *
 * 清单与看板的 domainNeedsReview 必须读同一个函数。两处各写一份判据，
 * 迟早会分叉，而测试里那条「清单行数等于看板计数」的断言会在分叉之后
 * 变成假通过。
 *
 * 三类原因：
 *   verify   likely / related_entity，机器有倾向但证据不足，人要定归属。
 *   failure  none 且有候选，全判失败了。放进来是为了让人能推翻机器的 none：
 *            confirmDomain 允许人工把任何域名判成 confirmed，但这些账户以前
 *            进不了清单，界面上没有入口。
 *   ''       不进清单。
 *
 * none 且没有候选的账户不进：那种情况重跑一次域名解析就行，没有可看的页面记录。
 */
function domainReviewKindOf(account) {
  if (!account) return ''
  if (account.domain) return ''
  if (account.stage === STAGE_EXCLUDED) return ''
  const status = account.domainStatus
  if (!status || typeof status !== 'object') return ''
  if (status.byHuman === true) return ''
  const verdict = status.verdict || ''
  if (verdict === 'likely' || verdict === 'related_entity') return 'verify'
  if (verdict === 'none' && Array.isArray(account.domainCandidates) && account.domainCandidates.length > 0) {
    return 'failure'
  }
  return ''
}

/** 电话既可以存字符串，也可以存 { value, channel, verifiedAt }。读取时统一成后一种。 */
export function normalizePhones(phones) {
  return (phones || []).map((phone) => {
    if (typeof phone === 'string') return { value: phone.trim(), channel: 'unknown', verifiedAt: null }
    return {
      value: String(phone?.value ?? '').trim(),
      channel: phone?.channel || 'unknown',
      verifiedAt: phone?.verifiedAt || null,
    }
  }).filter((phone) => phone.value)
}

/** 验证状态修正：硬退与 SMTP 无效直接把通道剔除，软退减半，其余不扣。 */
function statusModifier(status) {
  if (status === 'hard_bounce' || status === 'smtp_invalid') return 0
  if (status === 'soft_bounce') return 0.5
  return 1
}

/**
 * 这个人是从哪个渠道找到的。
 * 邮箱自带 channel，电话可选带 channel，都没有时按来源不明的最低可信渠道计。
 */
function contactSourceTrust(contact) {
  const declared = contact.sourceChannel || ''
  if (declared && declared !== 'unknown') {
    const trust = channelTrust(declared)
    if (trust > 0) return trust
  }
  const trusts = [
    ...(contact.emails || []).map((e) => channelTrust(e.channel)),
    ...normalizePhones(contact.phones).map((p) => channelTrust(p.channel)),
  ].filter((t) => t > 0)
  if (trusts.length > 0) return Math.max(...trusts)
  return UNKNOWN_SOURCE_TRUST
}

function reachLabel(key) {
  return REACH_CHANNELS.find((c) => c.key === key)?.label ?? key
}

/**
 * 一个账户现在的联系能力分档，给关键人档案列表压成一列。
 *
 * mail 优先于 social，social 优先于 li：开发信是主路径，社交与 LinkedIn 是备用路径。
 * 判死地址：smtp_invalid 与 hard_bounce 都不算能发信，但 catchall 与 timeout 算。
 */
function contactCapability(contacts) {
  let hasSocial = false
  let hasLinkedin = false
  for (const contact of contacts) {
    const sendable = (contact.emails || [])
      .some((e) => e && e.address && !DEAD_EMAIL_STATUSES.includes(e.verifyStatus))
    if (sendable) return 'mail'
    if (contact.whatsapp || SOCIAL_FIELDS.some((k) => contact[k])) hasSocial = true
    if (contact.linkedin) hasLinkedin = true
  }
  if (hasSocial) return 'social'
  if (hasLinkedin) return 'li'
  return 'none'
}

/**
 * 一个人作为"关键人"的可信度：0-100，另有能不能发开发信、能不能触达两个独立结论。
 *
 * score = 标签置信度 × 可达度 × 完整度 × 100
 *
 * 可达度按通道算：每个通道 strength = 通道价值 × 来源可信度 × 状态修正，
 * 取最强三项合成 reach = 最强 + 次强 × 0.15 + 第三 × 0.08，封顶 1。
 *
 * 三个和旧公式不同的地方：
 * - 验证状态从乘数改为否决。旧公式里 62% 的样本落在同一档，乘数只带噪声；
 *   真正有区分度的只有"无效"和"有效"两端。
 * - LinkedIn 从完整度移进通道表。旧公式里只有 LinkedIn 人页、没有邮箱的人得 0 分，
 *   但 LinkedIn 私信本身是可用通道。
 * - 没有邮箱也可以高分。能不能发开发信由 emailReady 单独回答，不由分数回答。
 *
 * 第二个参数是可选的国家标准：社交通道的价值随国家变（越南 Zalo、印尼 WhatsApp），
 * 不传就退回通道基准值。之所以做成可选而不是必传，是因为这个函数有二十多处调用，
 * 大多数场景（测试、单条联系人卡片）没有账户上下文，硬要求传国家会让这些地方
 * 只能编一个值传进来，那比不传更糟。
 */
export function assessContactQuality(contact, options) {
  const opts = options !== null && typeof options === 'object' ? options : {}
  const country = String(opts.country || contact.country || '')
  const standards = opts.standards || opts.socialStandards || null
  /**
   * 一条社交通道的价值。
   *
   * 标准通道跟国家走：越南 Zalo、印尼 WhatsApp、泰国 LINE、韩国 KakaoTalk。
   * 但通道表里没有 line / kakao 这两档——本地即时通信全部折在 zalo 一档，
   * 所以「这个人用的是 LINE」要按 line 这个标准名去比，不能拿通道 key 比。
   * 拿 key 比的话，泰国的 LINE 永远不是标准通道，那这张国家表就白建了。
   */
  const socialValue = (standardName, channelType) => {
    if (!standards || !country) return reachValue(channelType)
    if (standardSocialChannel(country, standards) === standardName) return STANDARD_SOCIAL_VALUE
    return Math.min(reachValue(channelType), NON_STANDARD_SOCIAL_VALUE)
  }
  // 标签置信度：人工确认职能拿满权重；人工确认的拍板人给 0.85 下限，
  // 因为职能标签可能还没跟着重判（线上 C00007 就是这样）。
  let tag = contact.tagVerifiedBy === 'human' || contact.roleVerifiedBy === 'human'
    ? 1
    : (contact.tagConfidence ?? contact.roleConfidence ?? 0.3)
  if (tag < 0.85 && contact.isDecisionMaker === true && contact.decisionMakerVerifiedBy === 'human') {
    tag = 0.85
  }

  const sourceTrust = contactSourceTrust(contact)
  const channels = []
  let vetoed = 0

  // 邮箱：通道由邮箱类型决定，来源由这个邮箱自己的 channel 决定
  for (const email of contact.emails || []) {
    const type = EMAIL_TYPE_TO_REACH[email.type] || 'email_company'
    const modifier = statusModifier(email.verifyStatus)
    if (modifier === 0) vetoed += 1
    channels.push({
      type,
      strength: reachValue(type) * (channelTrust(email.channel) || UNKNOWN_SOURCE_TRUST) * modifier,
      verifyStatus: email.verifyStatus || 'unverified',
      vetoed: modifier === 0,
    })
  }

  // 电话：通道价值固定，来源取电话自己的 channel，没有就用这个人的来源
  for (const phone of normalizePhones(contact.phones)) {
    channels.push({
      type: 'phone',
      strength: reachValue('phone') * (channelTrust(phone.channel) || sourceTrust),
      verifyStatus: phone.verifiedAt ? 'mx_ok' : 'unverified',
      vetoed: false,
    })
  }

  // 社交通道：没有独立来源字段，统一用这个人的来源可信度。
  // 价值走 socialValue：越南的 Zalo、印尼的 WhatsApp 是本国的默认出口，按标准通道算。
  // 第一个参数是「这个人实际用哪个软件」，第二个是它落在通道表的哪一档。
  // channelValue 记下这一步用的通道价值：面板上的「通道价值」要显示它，
  // 在顶层重算一遍得重新拼国家与软件名，容易和这里算的不一致。
  const pushSocial = (type, software, value) => {
    channels.push({
      type,
      channelValue: value,
      strength: value * sourceTrust,
      verifyStatus: 'unverified',
      vetoed: false,
    })
    return software
  }
  if (contact.whatsapp) pushSocial('whatsapp', 'whatsapp', socialValue('whatsapp', 'whatsapp'))
  if (contact.zalo) pushSocial('zalo', 'zalo', socialValue('zalo', 'zalo'))
  if (contact.telegram || contact.line || contact.kakao) {
    // 三者共用 zalo 这一档通道，但国家标准各认各的：泰国的 LINE 是标准，telegram 不是。
    const software = contact.line ? 'line' : contact.kakao ? 'kakao' : 'telegram'
    pushSocial('zalo', software, socialValue(software, 'zalo'))
  }
  if (contact.wechat) pushSocial('wechat', 'wechat', socialValue('wechat', 'wechat'))
  // LinkedIn 私信的来源固定是 LinkedIn 个人页
  if (contact.linkedin) channels.push({ type: 'linkedin_dm', strength: reachValue('linkedin_dm') * channelTrust('linkedin_person'), verifyStatus: 'unverified', vetoed: false })

  // 同一类通道只算一次，取最强的那条：两个个人邮箱不比一个人名邮箱更能找到人
  const strongest = new Map()
  for (const channel of channels) {
    if (channel.vetoed) continue
    const current = strongest.get(channel.type)
    if (!current || channel.strength > current.strength) strongest.set(channel.type, channel)
  }
  const ranked = [...strongest.values()].sort((a, b) => b.strength - a.strength)
  const top = ranked.slice(0, 3)
  const reach = Math.min(1, (top[0]?.strength || 0) + (top[1]?.strength || 0) * 0.15 + (top[2]?.strength || 0) * 0.08)

  // 完整度只看姓名和职位：职位决定该不该找他，姓名决定找的是不是他
  const completeness = (contact.name ? 0.5 : 0) + (contact.title ? 0.5 : 0)

  const score = Math.round(tag * reach * completeness * 100)

  const emailChannels = channels.filter((c) => c.type.startsWith('email_') && !c.vetoed)
  const emailReady = emailChannels.some((c) => EMAIL_READY_STATUSES.includes(c.verifyStatus))
  const reachReady = reach > 0

  const reasons = []
  const best = top[0]?.strength || 0
  if (best === 0) {
    reasons.push('没有任何可触达通道，只有姓名与职位不足以联系')
  } else {
    if (best < 0.3) reasons.push(`联系方式来自「低可信渠道」(${Math.round(best * 100)})`)
    if (emailChannels.length === 0) {
      // 没邮箱不等于联系不上：这里说清先走哪条通道，不说"不可达"
      reasons.push(`缺邮箱，可通过 ${reachLabel(top[0].type)} 触达`)
    } else if (!emailReady) {
      const strongestEmail = emailChannels.reduce((a, b) => (b.strength > a.strength ? b : a))
      if (strongestEmail.verifyStatus === 'soft_bounce') {
        reasons.push('邮箱软退，需换地址或改走其他通道')
      } else if (strongestEmail.verifyStatus === 'timeout') {
        reasons.push('邮箱验证超时，结论不明，发开发信前需重验')
      } else {
        reasons.push('邮箱未验证，发开发信前需补验证')
      }
    }
  }
  if (tag < 0.5) reasons.push('职能标签置信度低')
  if (completeness < 1) {
    const missing = [contact.name ? '' : '姓名', contact.title ? '' : '职位'].filter(Boolean)
    reasons.push(`资料不完整（缺${missing.join('/')}）`)
  }

  let label = 'low'
  if (score >= 60) label = 'high'
  else if (score >= 30) label = 'medium'

  const reason = reasons.length > 0
    ? reasons.join('；')
    : (label === 'high' ? '通道、职能、完整度都合格' : '通道偏弱，建议补一个更强通道')

  return {
    score,
    label,
    reason,
    emailReady,
    reachReady,
    topChannels: top.map((c) => ({ type: c.type, label: reachLabel(c.type), strength: Math.round(c.strength * 100) })),
    factors: {
      tagConfidence: Math.round(tag * 100),
      // 最强通道的通道价值，和 factors.reach 一起看才读得懂分数。
      // 直接用通道上记下的 channelValue：社交通道按国家标准取值，
      // 在这层重算会显示 Zalo 55 而 reach 却按 70 算，两个数打架。
      channelTrust: Math.round((top[0] && typeof top[0].channelValue === 'number'
        ? top[0].channelValue
        : reachValue(top[0]?.type || '')) * 100),
      // 被否决的通道数：硬退 / SMTP 无效。原来的"验证强度"改成这个更有区分度。
      verifyStrength: vetoed,
      completeness: Math.round(completeness * 100),
      reach: Math.round(reach * 100),
    },
  }
}

/**
 * 海关数据里的匿名采购商占位串。
 *
 * 这些不是"某家没披露名字的公司"，而是「这家公司有进口记录，但数据源没给名字」。
 * 它们进账户表会污染所有统计：家数、评分分布、A 池规模全部虚高。
 *
 * 实测（2026-12-16 越南 85235111 数据）：300 行里有 **80 行**是这种占位，
 * 更极端的窗口里能占到 30% 以上。必须第一步就剔掉。
 */
const ANONYMOUS_PLACEHOLDERS = [
  'INDIVIDUALS OR ORGANIZATIONS DO NOT HAVE A',
  'INDIVIDUAL OR ORGANIZATION DO NOT HAVE A',
  'NO NAME',
  'NAME UNKNOWN',
  'UNKNOWN CONSIGNEE',
  'NOT AVAILABLE',
  'N/A',
  'NA',
  'UNKNOWN',
]

/**
 * 在公司名/地址里找第一个命中的词典词。
 * 与 scoring.js 的 hitsAny 同义，但那边是模块私有；这里要独立一份，
 * 因为清洗的词典来源（产品线词典）和评分的调用时机不同。
 */
function hitsAnyWord(text, words) {
  const hay = String(text || '').toLowerCase()
  if (!hay) return null
  for (const word of words || []) {
    if (!word) continue
    if (hay.includes(String(word).toLowerCase())) return word
  }
  return null
}

/**
 * 每个账户的"下一步该干什么"。由阶段、打分结果、决策人缺口推导，
 * 不依赖人工填写的字段——素材包定义了这类列但从来没有写入点。
 */
function nextActionFor(account, { personalEmails, roleEmails, hasDecisionMaker, decisionMakerPending }) {
  if (account.stage === STAGE_EXCLUDED) return '已排除，如需重启走退回并写明原因'
  if (account.stage === 'S1') return '清洗去重、剔同行与非生产主体'
  if (account.stage === 'S2') return '运行打分，决定分层'
  if (account.stage === 'S3') {
    // 四层各有对应动作：A 直接深挖，B 补证复核，C 等信号，D 不投入
    if (account.tier === 'D') return 'D 池：不投入深挖；如需清除走 advanceStage 标排除并写原因'
    if (account.tier === 'C') return 'C 池：不主动投入深挖，等新信号再复核'
    if (account.tier === 'B') {
      if (account.fitDetail?.pendingProductionReview) return 'B 池：待核生产属性（G7），核实后可升 A'
      return 'B 池：补证或复核，升 A 后按 A 推进'
    }
    if (account.fitDetail?.pendingProductionReview) return '待核生产属性（G7），确认后才能升 A'
    return 'A 池：直接进深挖，先找拍板管钱的人'
  }
  if (account.stage === 'S4') {
    if (hasDecisionMaker) {
      if (personalEmails === 0) return '已找到拍板人，但需要人名邮箱才能进验证'
      return '拍板人已到手，补齐采购经办与使用部门'
    }
    if (decisionMakerPending) return `有人可能拍板但未确认（现有 ${personalEmails + roleEmails} 个地址），先确认职级`
    return `只挖到经办或窗口岗，继续找拍板人（现有 ${personalEmails + roleEmails} 个地址）`
  }
  if (account.stage === 'S5') {
    if (personalEmails === 0 && roleEmails === 0) return '无可发送地址，退回 S4 深挖'
    return '跑邮箱验证，标注 Catch-all 后入池'
  }
  if (account.stage === 'S6') return '推送营销池，回收触达结果'
  return ''
}

/**
 * 一条评估历史的可比对指纹。
 *
 * 字段顺序在这里写死，不依赖对象字面量的书写顺序：JSON.stringify 按属性插入顺序
 * 输出，若 fingerprint 取自随手拼出的对象，两次内容相同、顺序不同的记录会判成
 * 「变了」，去重就失效。gates 与 dims 也在这一层裁剪成固定字段，
 * 于是「理由文案换了写法」不会被当成结论变化。
 */
function evalHistoryFingerprint(record) {
  return JSON.stringify({
    profileVersionId: record.profileVersionId ?? null,
    engineVersion: record.engineVersion ?? null,
    score: record.score ?? null,
    scoreMax: record.scoreMax ?? null,
    coverage: record.coverage ?? null,
    tier: record.tier ?? null,
    gates: (record.gates || []).map((gate) => ({ id: gate.id, verdict: gate.verdict })),
    dims: (record.dims || []).map((dim) => ({
      key: dim.key, score: dim.score, max: dim.max, known: dim.known ?? null,
    })),
  })
}

/**
 * 往账户追加一条评估历史。
 *
 * 与最后一条除 at 外完全相同就只更新时间、不追加：连续重算而不改任何输入时，
 * 5 个名额会在 5 次操作里被挤满，真正的那次变化反而被挤掉。
 * 老账户没有这个字段，按空数组读，不做批量回填。
 */
function appendEvalHistory(account, record) {
  const list = Array.isArray(account.evalHistory) ? account.evalHistory.slice() : []
  const last = list[list.length - 1]
  if (last && evalHistoryFingerprint(last) === evalHistoryFingerprint(record)) {
    // 就地改时间即可：内容没变，写死的时间比多一条重复记录有用。
    last.at = record.at
  } else {
    list.push(record)
  }
  account.evalHistory = list.length > EVAL_HISTORY_LIMIT
    ? list.slice(-EVAL_HISTORY_LIMIT)
    : list
  return account.evalHistory
}

export class TradeLeadService {
  /**
   * @param {object} config 已解析的插件配置
   * @param {object} [options]
   * @param {(patch: {productLine: string, scorecard: object}) => Promise<void>} [options.saveScorecard]
   *   落盘回调。由 Host 侧接到 configEditor 上；测试或只读场景可以不传，
   *   此时保存接口会明确报错而不是假装成功。
   * @param {(patch: {productLine: string}) => Promise<void>} [options.saveActiveProductLine]
   *   当前产品线的落盘回调，同样由 Host 侧接到 configEditor 上。
   *   不传时切换产品线会报错，不会只改内存。
   */
  constructor(config, options = {}) {
    this.config = config
    this.store = new Store()
    // 注意别叫 this.saveScorecard——那会遮蔽同名的原型方法，
    // 之后调用 service.saveScorecard() 拿到的是这个值而不是函数。
    this.scorecardSaver = options.saveScorecard || null
    // 同理，不能叫 this.saveActiveProductLine，否则遮蔽原型上的同名方法。
    this.activeLineSaver = options.saveActiveProductLine || null
  }

  // ---------- 基础 ----------

  async state() {
    return this.store.read()
  }

  dicts(lineKey) {
    return lineDictionaries(this.config, lineKey)
  }

  /** 所有产品线及其评分卡摘要，供界面与 Agent 查询"换产品线会变成什么样"。 */
  productLines() {
    return Object.entries(this.config.productLines || {}).map(([key, line]) => ({
      key,
      label: line.label || key,
      level: line.level || '',
      active: key === this.config.activeProductLine,
      gates: (line.scorecard?.gates || []).map((g) => ({
        id: g.id, label: g.label, rule: g.rule || (g.manual ? 'manual' : ''), manual: Boolean(g.manual),
      })),
      dimensions: (line.scorecard?.dimensions || []).map((d) => ({
        key: d.key, label: d.label, max: d.max, rule: d.rule,
      })),
      tierThresholds: line.scorecard?.tierThresholds || this.config.scoring.tierThresholds,
      codeInclude: (line.codeWhitelist?.include || []).length,
      codeExclude: (line.codeWhitelist?.exclude || []).length,
    }))
  }

  async createBatch(input) {
    return this.store.mutate((state) => {
      const id = this.store.nextId('batch')
      const now = isoNow()
      // 来源信息挂在批次上而不是每行上：一次采集会话产出的所有行共享同一个来源。
      // 逐行重复存一遍会让 state 膨胀，而且容易不一致。
      const prov = input.provenance && typeof input.provenance === 'object' ? input.provenance : null
      const batch = {
        id,
        name: input.name || `${input.productLine || this.config.activeProductLine}-${now.slice(0, 10)}`,
        productLine: input.productLine || this.config.activeProductLine,
        country: input.country || '',
        hsCodes: (input.hsCodes || []).map(normalizeHsCode).filter(Boolean),
        windowFrom: input.windowFrom || '',
        windowTo: input.windowTo || '',
        createdAt: now,
        note: input.note || '',
        // 归档位一开始就写上，读的地方不用再判 undefined。
        // 老批次没有这两个字段，按「未归档」处理（Boolean(undefined) 为 false）。
        archivedAt: null,
        archiveNote: '',
        // 会话绑定：一条会话只服务一个批次，反过来一个批次也只指向一条会话。
        // 建批次时还不知道会话（会话由界面创建后再回来写），所以先写 null 占位，
        // 读侧不用区分「字段不存在」与「未绑定」两种情况。
        sessionId: null,
        sessionBoundAt: null,
        provenance: prov
          ? {
            site: String(prov.site || 'huisi'),
            sessionId: String(prov.sessionId || ''),
            capturedAt: String(prov.capturedAt || ''),
            pageSize: Number.isFinite(Number(prov.pageSize)) ? Number(prov.pageSize) : null,
          }
          : null,
      }
      state.batches[id] = batch
      return batch
    })
  }

  async listBatches() {
    const state = await this.store.read()
    return Object.values(state.batches)
      // 展开一层再补 archived：直接返回 state 里的对象会让调用方拿到内部引用，
      // 前端顺手改了这个字段写盘就带上去了。
      // 会话绑定是后加的字段，老批次没有，这里统一补成 null，前端只判一种情况。
      .map((batch) => ({
        ...batch,
        archived: Boolean(batch.archivedAt),
        sessionId: batch.sessionId || null,
        sessionBoundAt: batch.sessionBoundAt || null,
      }))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  // ---------- 导入原始行 → 账户（S1 → S2） ----------

  /**
   * 导入一批原始行，按域名去重合成账户。
   * rows: [{ name, domain?, country?, hsCode?, description?, address?, website?, shipment?,
   *          sourceUrl?, page? }]
   *
   * 来源（evidence.source）的取值顺序：
   *   ① 行自带的 sourceUrl —— 最精确，指向具体记录
   *   ② 批次 provenance + 行 page 拼出的采集引用（如 huisi://session/jubf/pages/1/size/30/at/2026-12-16）
   *   ③ 空串 + weak —— 回不去，只能标记"来源未知"
   *
   * 为什么行级 page 不落库：页码只用来拼一次引用字符串，拼完就不需要了。
   * 存下来会让每行多一个字段，且将来翻页逻辑一变这个字段就成了历史包袱。
   *
   * 幂等：每行算一个指纹记进账户的 rowFingerprints，命中就整行跳过、不累加任何数字。
   * 为什么必须这样：shipmentCount 会进 scaleActivity 计分，同一个文件导两次采购量就翻倍，
   * 「买得多」这个判断直接变成假的。为什么整行跳过而不是只跳数字：描述、编码、来源、
   * rawRowCount 都属于同一条记录，只跳数字等于留下半条记录。
   */
  async importRows(batchId, rows) {
    return this.store.mutate((state) => {
      const batch = state.batches[batchId]
      if (!batch) throw new Error(`批次不存在：${batchId}`)
      const now = isoNow()
      const provenance = batch.provenance || null
      const report = {
        created: 0, merged: 0, duplicate: 0, skipped: [], accounts: [], evidenceBasis: {},
      }

      // 本次导入里每个指纹基础串出现了几次。
      // 海关数据一条记录一行，同一家公司同一编码同一描述可能有几十行（几十次出货），
      // 这些行只靠 fileRow / page 区分；调用方不给这两个字段时（Agent 工具确实不给），
      // 它们会算出同一个基础串。按出现次序编号，几十行才不会被彼此当成重复行吞掉。
      const occurrences = new Map()

      for (const row of rows || []) {
        const name = String(row.name || '').trim()
        if (!name) {
          report.skipped.push({ row, reason: '采购商名称为空' })
          continue
        }
        const domain = normalizeDomain(row.domain || row.website || '')
        const key = domain || `name:${name.toLowerCase().replace(/\s+/g, '')}`
        const hs = normalizeHsCode(row.hsCode)

        // 指纹用查找键而不是 account.key：合并分支会把 account.key 从 name:xxx 改成域名，
        // 拿它当基准会让同一次导入里前几行和后几行不同源，重导时对不上。
        const base = rowFingerprintBase(row, key)
        const occurrence = (occurrences.get(base) || 0) + 1
        occurrences.set(base, occurrence)
        const fingerprint = rowFingerprint(row, key, occurrence)

        // 来源解析：行级 URL 优先，其次批次 provenance + 行页码
        const resolved = resolveEvidenceSource(row, {
          ...(provenance || {}),
          pageSize: row.pageSize ?? provenance?.pageSize ?? null,
        })
        report.evidenceBasis[resolved.basis] = (report.evidenceBasis[resolved.basis] || 0) + 1

        let account = Object.values(state.accounts).find(
          (a) => a.batchId === batchId && a.key === key,
        )

        if (!account) {
          const id = this.store.nextId('account')
          account = {
            id,
            key,
            domain,
            name,
            country: row.country || '',
            batchId,
            productLine: batch.productLine,
            stage: 'S1',
            stageEnteredAt: now,
            // 开发状态与 stage 无关，导入时一律从 new 起；stage 走到 S6 也不改它。
            devStatus: 'new',
            devStatusAt: '',
            hsCodes: hs ? [hs] : [],
            descriptions: row.description ? [row.description] : [],
            address: row.address || '',
            website: row.website || '',
            shipment: {
              shipmentCount: Number.isFinite(row.shipmentCount) ? row.shipmentCount : null,
              daysSinceLastShipment: Number.isFinite(row.daysSinceLastShipment)
                ? row.daysSinceLastShipment : null,
              supplierCount: Number.isFinite(row.supplierCount) ? row.supplierCount : null,
            },
            entityNature: 'unknown',
            // 必须是 null 而不是 undefined：tool 输出要过 lossless JSON 校验，
            // 带 undefined 的属性会被判成 "value is not lossless JSON"，
            // JSON.stringify 会丢掉它 → 不是无损往返。
            productionVerified: null,
            evidence: [{
              source: resolved.source,
              at: now,
              method: 'import',
              strength: resolved.strength,
              // 显式写 claim 是为了让置信度算法不必解析 note 文案；
              // 老证据没有这个字段，读侧会按 method 推断。
              claim: 'trade',
            }],
            contactSummary: { personalEmailCount: 0, roleEmailCount: 0, total: 0 },
            rawRowCount: 1,
            rowFingerprints: [fingerprint],
          }
          state.accounts[id] = account
          report.created += 1
        } else {
          // 老账户（本字段上线前导入的）没有 rowFingerprints，一律按空数组读，不做批量迁移：
          // 老数据首次重导时指纹为空，会和已入库的行重一遍，从下一次起才幂等。
          const fps = Array.isArray(account.rowFingerprints) ? account.rowFingerprints : []
          if (fps.includes(fingerprint)) {
            // 整行跳过，不累加任何数字：这条记录已经在库里，再累加一次就被算了两遍。
            // 唯一例外是补空来源：证据链是溯源功能的地基，第一次导入没带来源、
            // 重导带了来源时若不补，这条记录永远查不回原始出处。
            // 补来源不改任何数字，因此不影响幂等。
            if (resolved.source) {
              const first = (account.evidence || [])[0]
              if (first && !first.source) {
                first.source = resolved.source
                first.strength = resolved.strength
              }
            }
            report.duplicate += 1
            report.accounts.push({ id: account.id, name: account.name, domain: account.domain })
            continue
          }
          // 合并：同一家公司的多条记录
          if (hs && !account.hsCodes.includes(hs)) account.hsCodes.push(hs)
          if (row.description) account.descriptions.push(row.description)
          if (!account.address && row.address) account.address = row.address
          if (!account.website && row.website) account.website = row.website
          if (!account.domain && domain) {
            account.domain = domain
            account.key = domain
          }
          // 合并时补来源：首个来源若是空的，用这次的补上；已有来源不覆盖
          if (resolved.source) {
            const first = (account.evidence || [])[0]
            if (!first) {
              account.evidence = [{
                source: resolved.source,
                at: now,
                method: 'import',
                strength: resolved.strength,
                // 显式写 claim 是为了让置信度算法不必解析 note 文案；
                // 老证据没有这个字段，读侧会按 method 推断。
                claim: 'trade',
              }]
            } else if (!first.source) {
              first.source = resolved.source
              first.strength = resolved.strength
            }
          }
          const s = account.shipment
          const prevCount = s.shipmentCount || 0
          if (Number.isFinite(row.shipmentCount)) s.shipmentCount = prevCount + row.shipmentCount
          if (Number.isFinite(row.daysSinceLastShipment)) {
            s.daysSinceLastShipment = s.daysSinceLastShipment === null
              ? row.daysSinceLastShipment
              : Math.min(s.daysSinceLastShipment, row.daysSinceLastShipment)
          }
          if (Number.isFinite(row.supplierCount)) {
            s.supplierCount = Math.max(s.supplierCount || 0, row.supplierCount)
          }
          account.rawRowCount = (account.rawRowCount || 1) + 1
          // 超上限丢最早的：state.json 不能随重导次数无限变长。
          // 代价是丢掉的老行下次重导会被当成新行再累加一次，属于可接受的降级。
          fps.push(fingerprint)
          account.rowFingerprints = fps.length > ROW_FINGERPRINT_LIMIT
            ? fps.slice(-ROW_FINGERPRINT_LIMIT)
            : fps
          report.merged += 1
        }
        report.accounts.push({ id: account.id, name: account.name, domain: account.domain })
      }

      return report
    })
  }

  /**
   * 手工导出的表格 → 原始行 → 账户。
   *
   * 为什么复用 importRows 而不另开写入通道：表格里的行和采集接口的行是同一种形状，
   * 落盘只要一套实现，去重、合并、证据来源才不会有第二份逻辑。
   * importer.js 只做「字节 → 原始行」的纯解析，不碰存储。
   *
   * 为什么先查批次再解析：批次号填错时没必要解析几千行，而且解析报错会把真因盖住。
   */
  async importFile(batchId, input = {}) {
    const id = String(batchId || '').trim()
    if (!id) throw badRequest('缺少 batchId')
    const filename = String((input && input.filename) || '').trim()
    if (!filename) throw badRequest('缺少文件名；要带扩展名才能判断是 CSV 还是 XLSX')
    // 前端可能递 FileReader 的 data URL，前缀统一剥掉，只留 base64 正文。
    const raw = String((input && input.contentBase64) || '').trim()
    const base64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw
    if (!base64) throw badRequest('缺少文件内容')

    const state = await this.store.read()
    if (!state.batches[id]) throw badRequest(`批次不存在：${id}`)

    const parsed = parseTabularFile({ filename, buffer: Buffer.from(base64, 'base64') })
    const report = await this.importRows(id, parsed.rows)
    return {
      file: parsed.file,
      // 表头认成哪些字段、哪些列没用上，都回给操作台：认错了用户当场就能看出来。
      headers: parsed.headers,
      mapping: parsed.mapping,
      unmappedColumns: parsed.unmappedColumns,
      rowsReady: parsed.rows.length,
      // parsed.skipped 是文件解析阶段丢的行（行号是文件里的行号），
      // report.skipped 是写入阶段丢的行，两者来源不同，分开报。
      fileSkipped: parsed.skipped,
      report,
    }
  }

  // ---------- 阶段机 ----------

  async advanceStage(accountId, toStage, options = {}) {
    return this.store.mutate((state) => {
      const account = state.accounts[accountId]
      if (!account) throw new Error(`账户不存在：${accountId}`)
      const from = account.stage
      const fromInfo = STAGE_INFO[from]
      const target = toStage || fromInfo?.next
      if (!target) throw new Error(`阶段 ${from} 没有下一阶段，或目标阶段无效`)
      if (target !== STAGE_EXCLUDED && !STAGES.includes(target)) {
        throw new Error(`未知阶段：${target}`)
      }

      const forward = STAGES.indexOf(target) === STAGES.indexOf(from) + 1
      const backward = STAGES.indexOf(target) >= 0 && STAGES.indexOf(target) < STAGES.indexOf(from)
      const toExcluded = target === STAGE_EXCLUDED
      const revive = from === STAGE_EXCLUDED && STAGES.includes(target)

      if (!forward && !backward && !toExcluded && !revive && target !== from) {
        throw new Error(`不允许从 ${from} 直接跳到 ${target}（只能前进一阶、后退，或标记排除）`)
      }
      if ((backward || toExcluded) && !options.reason) {
        throw new Error(`退回或排除必须写明 reason`)
      }

      const now = isoNow()
      const durationMs = Math.max(0, Date.parse(now) - Date.parse(account.stageEnteredAt))
      state.stageLogs.push({
        accountId,
        from,
        to: target,
        at: now,
        actor: options.actor || 'system',
        reason: options.reason || '',
        durationMs,
      })
      account.stage = target
      account.stageEnteredAt = now
      return { accountId, from, to: target, at: now }
    })
  }

  // ---------- 客户开发状态 ----------

  /**
   * 批量改客户开发状态。阶段机只管数据加工，这条管跟进进度，两者互不影响。
   *
   * 为什么一批一批改：界面上是勾选多家一起改，逐家调一次等于让前端串行发 N 个请求，
   * 中途失败还会留下改了一半的状态。这里在一个 mutate 里全做完，要么全成要么全不动。
   *
   * 为什么不记变更日志：状态变更是动作不是判断，devStatusAt 够回答「上次什么时候改的」。
   * 建日志表要多一张表、多一套渲染，而它回答不了「为什么改成这个状态」——
   * 要那个信息得记改动人意图，字段比日志表贵。
   *
   * @param {string[]} accountIds
   * @param {string} status DEV_STATUSES 之一
   */
  async setDevStatus(accountIds, status) {
    const ids = (Array.isArray(accountIds) ? accountIds : [accountIds])
      .map((id) => String(id || '').trim())
      .filter(Boolean)
    if (ids.length === 0) throw badRequest('缺少 accountId')
    if (!DEV_STATUSES.includes(status)) {
      throw badRequest(`未知开发状态：${status}；可选 ${DEV_STATUSES.join(' / ')}`)
    }
    return this.store.mutate((state) => {
      // 先整体校验再写：有一个 id 不存在就整批不动，避免半改。
      const missing = ids.filter((id) => !state.accounts[id])
      if (missing.length > 0) throw badRequest(`账户不存在：${missing.join(', ')}`)

      const now = isoNow()
      const changed = []
      const unchanged = []
      for (const id of ids) {
        const account = state.accounts[id]
        const from = account.devStatus || 'new'
        if (from === status) {
          unchanged.push(id)
          continue
        }
        account.devStatus = status
        account.devStatusAt = now
        changed.push({ accountId: id, from, to: status })
      }
      return {
        status,
        label: DEV_STATUS_INFO[status]?.label || status,
        at: now,
        changed,
        unchanged,
        requested: ids.length,
      }
    })
  }

  // ---------- S2 清洗 ----------

  /**
   * 对批次执行清洗：剔除同行/原厂、货代/物流/贸易商、匿名占位。
   *
   * 为什么清洗必须单独一步，而不是在 import 时顺手做：
   *   import 的职责是「把行落成账户」，去重靠域名/公司名；
   *   清洗是「判断这家公司值不值得做」，依赖产品线词典（不同产品线同行词不同）。
   *   两件事的失败条件不同：import 失败是数据丢了，清洗失败是判断错了。
   *
   * 为什么打标记不删数据：
   *   剔除理由要能回溯。将来发现某条规则判错了，能一键捞回来重判。
   *
   * @param {string} batchId
   * @param {object} [options]
   * @param {boolean} [options.dryRun] 只算不改，返回将被剔除的清单
   */
  async cleanBatch(batchId, options = {}) {
    return this.store.mutate((state) => {
      const batch = state.batches[batchId]
      if (!batch) throw new Error(`批次不存在：${batchId}`)

      const lineKey = batch.productLine || this.config.activeProductLine
      // 词典同样走版本：有生效版本就用快照里那份，否则退回配置文件。
      // 清洗与打分必须读同一份词表，否则「按 A 词表清洗、按 B 词表打分」，
      // 同一家公司在两步里得到相反结论。
      const dicts = resolveLineDictionaries(state, this.config, lineKey)
      const report = {
        batchId,
        productLine: lineKey,
        scanned: 0,
        excluded: [],
        kept: 0,
        byReason: {},
      }

      for (const account of Object.values(state.accounts)) {
        if (account.batchId !== batchId) continue
        if (account.stage === STAGE_EXCLUDED) continue
        report.scanned += 1

        const verdict = this.assessCleanliness(account, dicts)
        if (!verdict.exclude) {
          report.kept += 1
          continue
        }

        report.excluded.push({
          accountId: account.id,
          name: account.name,
          reason: verdict.reason,
          rule: verdict.rule,
          matched: verdict.matched,
        })
        const key = verdict.rule
        report.byReason[key] = (report.byReason[key] || 0) + 1

        if (options.dryRun) continue

        const now = isoNow()
        state.stageLogs.push({
          accountId: account.id,
          from: account.stage,
          to: STAGE_EXCLUDED,
          at: now,
          actor: options.actor || 'system',
          reason: verdict.reason,
          durationMs: Math.max(0, Date.parse(now) - Date.parse(account.stageEnteredAt)),
        })
        account.stage = STAGE_EXCLUDED
        account.stageEnteredAt = now
        account.excludedReason = verdict.reason
        account.excludedRule = verdict.rule
      }

      report.dryRun = Boolean(options.dryRun)
      return report
    })
  }

  /**
   * 判断一个账户是否该被清洗掉。返回判定依据，不改数据。
   *
   * 三条规则，按「误杀风险从低到高」排序执行：
   *   ① 匿名占位（海关数据里的固定占位串）—— 零误杀
   *   ② 同行/原厂（词典命中公司名）—— 误杀风险低，但要注意"分公司含母公司名"
   *   ③ 货代/物流/贸易商（词典命中公司名或地址）—— 误杀风险中等
   *
   * 为什么不用描述判断贸易商：描述是「货物是什么」，不是「这家公司干什么」。
   * 一家贸易商进口 SSD，描述里写的就是 SSD，从描述看不出它是贸易商。
   */
  assessCleanliness(account, dicts) {
    const name = String(account.name || '').trim()
    const upper = name.toUpperCase()

    // ① 匿名占位
    if (ANONYMOUS_PLACEHOLDERS.some((p) => upper.startsWith(p))) {
      return {
        exclude: true,
        rule: 'anonymous',
        reason: '匿名占位（海关数据未披露真实采购商）',
        matched: upper.slice(0, 40),
      }
    }

    // ② 同行/原厂
    const peer = hitsAnyWord(name, dicts.peerWords)
    if (peer) {
      return {
        exclude: true,
        rule: 'peer',
        reason: `同行/原厂（命中「${peer}」）`,
        matched: peer,
      }
    }

    // ③ 货代/物流/贸易商
    const nonBizName = hitsAnyWord(name, dicts.nonBusinessWords)
    if (nonBizName) {
      return {
        exclude: true,
        rule: 'non-business',
        reason: `非生产主体（名称命中「${nonBizName}」）`,
        matched: nonBizName,
      }
    }
    const nonBizAddr = hitsAnyWord(account.address, dicts.nonBusinessWords)
    if (nonBizAddr) {
      return {
        exclude: true,
        rule: 'non-business',
        reason: `非生产主体（地址命中「${nonBizAddr}」）`,
        matched: nonBizAddr,
      }
    }

    return { exclude: false }
  }

  // ---------- 打分（S2 → S3） ----------

  /**
   * 按产品线打分。每个账户用**自己所属产品线**的评分卡，不是全局配置。
   * 这样同一次打分里可以有 SSD 批和 RDIMM 批，各自用各自的七道门槛与维度。
   *
   * 评分卡来源是画像版本：有已发布版本就用版本快照，没有才退回配置文件。
   * 每个账户打完分都记下 evaluatedWith，答出「这一分是按哪版权重算的」。
   */
  async scoreBatch(batchId) {
    return this.store.mutate((state) => {
      const globalScoring = {
        tierThresholds: this.config.scoring.tierThresholds,
        confidenceFloor: this.config.scoring.confidenceFloor,
      }
      const summary = { A: 0, B: 0, C: 0, D: 0, scored: 0, skipped: [], byLine: {} }

      // 先补版本记录再打分。顺序反过来会让「首次打分的这一批账户」的
      // evaluatedWith.profileVersionId 是 null：版本是打完才建出来的，
      // 那批分明明就是按它算的，却记成「配置文件兜底」，追溯链从头就断一节。
      // 补出来的 v1 内容来自配置文件，与这次打分原本要用的卡完全一致，不改变任何分数。
      this.applyLegacyVersions(state)

      for (const account of Object.values(state.accounts)) {
        if (batchId && account.batchId !== batchId) continue

        const lineKey = account.productLine || this.config.activeProductLine
        // 每条线每次循环都解析一次，不做缓存：让落盘后的版本状态立刻生效，
        // 缓存会让「发布完再重算」在同一个进程里读到上一次的结果。
        const template = resolveScorecard(state, this.config, lineKey)
        if (!template) {
          summary.skipped.push({ accountId: account.id, name: account.name, reason: `产品线 ${lineKey} 没有评分卡` })
          continue
        }
        const versionId = resolveVersionId(state, this.config, lineKey)

        const dicts = resolveLineDictionaries(state, this.config, lineKey)
        // 直接把账户交给引擎，不在这里拼 description。
        // 拼了反而是错的：descriptionText 见到 description 就原样返回，深挖补来的
        // profileBrief.text 会被挡在外面，简介写得再好也进不了 G2 与品类强度。
        const result = scoreAccount(account, { template, dictionaries: dicts, scoring: globalScoring })

        // 层级变化留痕：旧 tier 存进 tierHistory，便于回溯「改造前是几层」
        if (account.tier && account.tier !== result.tier) {
          if (!Array.isArray(account.tierHistory)) account.tierHistory = []
          // 版本 id 一起记进历史：只存理由文案的话，回看时能读到「总分 79 ≥ 75」，
          // 却不知道当时 75 这个阈值属于哪一版，等于还是查不清。
          account.tierHistory.push({
            from: account.tier,
            to: result.tier,
            at: isoNow(),
            reason: result.tierReason,
            profileVersionId: versionId,
          })
          if (account.tierHistory.length > 20) account.tierHistory = account.tierHistory.slice(-20)
        }

        account.fitScore = result.score
        account.scoreMax = result.scoreMax
        account.tier = result.tier
        account.tierReason = result.tierReason
        account.fitDetail = result
        account.confidence = result.confidence
        // 覆盖率是画像维度的主存字段：看板与档案都读它，不再各自从 fitDetail 里挖。
        // 落 null 而不是留 undefined：tool 输出要过 lossless JSON 校验，
        // 值为 undefined 的属性会被判成不可序列化。null 表示「还没算过」，与 0 不同。
        account.coverage = result.coverage ?? null

        // 时间戳只取一次，evaluatedWith 与评估历史末条共用同一个值。
        // 取两次会让同一次打分留下两个不同时刻的「这次」，事后对齐得多做一次判断。
        const evaluatedWith = makeEvaluatedWith(versionId, isoNow())
        account.evaluatedWith = evaluatedWith

        // 评估历史只存结论本身，不留 gate 的 detail 与 dim 的 basis：
        // 理由文案会随规则改动而变，存全量文案会让「同一结论」在历史里变成两种写法。
        appendEvalHistory(account, {
          at: evaluatedWith.at,
          profileVersionId: evaluatedWith.profileVersionId,
          engineVersion: evaluatedWith.engineVersion,
          score: result.score,
          scoreMax: result.scoreMax,
          coverage: result.coverage ?? null,
          tier: result.tier,
          gates: (result.gates || []).map((gate) => ({ id: gate.id, verdict: gate.verdict })),
          dims: (result.parts || []).map((part) => ({
            key: part.key,
            score: part.score,
            max: part.max,
            known: part.known ?? null,
          })),
        })

        summary[result.tier] += 1
        summary.scored += 1
        const bucket = summary.byLine[lineKey]
          || (summary.byLine[lineKey] = { A: 0, B: 0, C: 0, D: 0, scored: 0 })
        bucket[result.tier] += 1
        bucket.scored += 1
      }
      return summary
    })
  }

  /**
   * 老库补版本记录。首次运行时把 config 里三条线的评分卡各存一份为 v1，
   * 之后的调用是空操作。
   *
   * 只写版本记录，不回填账户的 evaluatedWith：存档的分数是历史事实，
   * 强行给它们挂上「按 legacy-v1 算的」等于编造，因为那些分可能是在
   * 权重被改过好几轮之后算出来的，而库里的 v1 只是迁移这一刻的配置。
   */
  applyLegacyVersions(state) {
    // 词表用 lineDictionaries 而不是 resolveLineDictionaries：这一步造的是
    // 第一条版本记录，此刻还没有生效版本可读，读快照只会拿到自己。
    const { versions, created } = ensureLegacyVersions(
      state, this.config, isoNow(), (lineKey) => lineDictionaries(this.config, lineKey),
    )
    if (created.length === 0) return created
    state.profileVersions = versions
    return created
  }

  // ---------- S4 深挖：域名定位 / 邮箱验证 / 联系人收割 ----------
  //
  // 三个动作的共同节奏是「先读、再联网、最后一次性落盘」。
  // 联网阶段放在 store 队列外面：一次抓四五个页面、跑十几条 SMTP，
  // 如果放在 mutate 里，界面和其他工具的所有读写会一起卡住。
  // 写盘阶段只做内存计算，一个 mutate 写完，一次 persist。

  /**
   * 四级域名定位。
   *
   * 候选顺序由 domain.js 决定（邮箱域名 > 慧思 www > SERP 精确 > SERP 特征 > 拼猜），
   * 这里按顺序抓首页做身份判定，第一次 confirmed 就停，省掉后面的抓取预算。
   *
   * 落盘按判定分级，原因是 domain 会进评分：
   * - confirmed 写 domain + website；
   * - likely 只补 website，不写 domain；
   * - related_entity / none 都不写，只在 domainStatus 留判定给人工复核。
   * account.key 不动：它是合并去重的键，改成域名可能与已有账户撞键。
   */
  async researchDomain(accountId, options = {}) {
    const snapshot = await this.store.read()
    const account = snapshot.accounts[accountId]
    if (!account) throw new Error(`账户不存在：${accountId}`)

    const name = String(account.name || '')
    // 人工结论优先于自动判定，force 也不覆盖。
    // 少了这道判断，人工确认过一次的域名会被下一轮自动核验当成「上一轮我自己写的」撤回
    // （撤回逻辑见下面 previous.verdict === 'confirmed' 那一段），人工的判断等于白做。
    // 要重新让机器判，先在场站上撤掉 byHuman。
    if (account.domainStatus && account.domainStatus.byHuman === true) {
      return {
        accountId,
        name,
        skipped: true,
        reason: '域名已人工确认，自动核验跳过',
        domain: account.domain || '',
        verdict: account.domainStatus.verdict || '',
      }
    }
    if (account.domain && !options.force) {
      return { accountId, name, skipped: true, reason: '已有域名', domain: account.domain }
    }
    if (name.trim() === '') {
      return { accountId, name, skipped: true, reason: '账户没有公司名，无法生成域名候选' }
    }

    // 已知邮箱的域名权重最高：这些地址是从真实通信里拿到的，不会骗人。
    // 但要先剔掉个人邮箱域名。gmail.com、yahoo.com 这类地址是从联系人表里
    // 收上来的，它们属于写这封信的人，不属于这家公司的官网：拿它当候选，
    // 抓到的页面是雅虎和谷歌，判定必然不成立，而 basis 会写成「这家公司的站
    // 抓到了但判定不成立」，读起来像在说这家公司。实测 A00034 松下的四个
    // 候选全是免费邮箱域，剔掉之后才轮到 panasonic.com。
    const emailDomains = [
      ...Object.values(snapshot.contacts)
        .filter((c) => c.accountId === accountId)
        .flatMap((c) => (c.emails || []).map((e) => String(e.address || '').split('@')[1] || '')),
      ...(Array.isArray(options.emailDomains) ? options.emailDomains : []),
    ]
      .filter(Boolean)
      .map((domain) => String(domain).trim().toLowerCase())
      .filter((domain) => domain !== '' && !isPersonalEmailDomain(domain))

    let plan
    try {
      plan = generateDomainCandidates({
        companyName: name,
        huisiSite: account.website || '',
        emailDomains,
        googleHits: Array.isArray(options.googleHits) ? options.googleHits : [],
        aliases: Array.isArray(options.aliases) ? options.aliases : [],
      })
    } catch (error) {
      return { accountId, name, error: `生成域名候选失败：${error.message}` }
    }
    if (plan.candidates.length === 0) {
      return { accountId, name, verdict: 'none', reason: '没有生成任何候选域名', candidates: [] }
    }

    const fetchPage = typeof options.fetchPage === 'function' ? options.fetchPage : fetchPageNetwork
    const maxCandidates = Number.isFinite(options.maxCandidates) ? options.maxCandidates : 4
    const attempts = []
    let confirmed = null
    let likely = null
    let related = null

    for (const candidate of plan.candidates.slice(0, Math.max(1, maxCandidates))) {
      // 裸域抓不到时补一次 www。实测 liteon.com、fct.vn、mabuchi-motor.com 的裸域
      // 分别是连接重置、超时、域名不存在，加 www 全部 200，两个写法的 DNS 记录并不总是同时存在。
      const urls = [candidate.proxyUrl, `https://www.${candidate.domain}`]
      let page
      let usedUrl = urls[0]
      try {
        page = await fetchPage(urls[0], { timeoutMs: options.timeoutMs })
        if (page && page.fetched === false) {
          const retry = await fetchPage(urls[1], { timeoutMs: options.timeoutMs })
          // 采信标准是「补抓是否比第一次更有信息」，不是「补抓是否成功」。
          // fetched 的定义是 ok && html.length > 0，403 也是 false，但服务器给了
          // 响应体，说明域名存在、服务在跑。实测 omron.com 裸域
          // ENOTFOUND、https://www.omron.com 返回 403 加 208 字符正文，只认
          // fetched 会把这条记成「域名解析失败」，把「域名不存在」和「拒绝了这个
          // 请求」混成一件事，而这正是分类要分开的两种。
          const retryInformative = retry
            && (retry.fetched === true || Number(retry.status) >= 400)
          if (retryInformative) {
            page = retry
            usedUrl = urls[1]
          }
        }
      } catch (error) {
        page = { fetched: false, error: error.message }
      }

      let judge
      try {
        judge = judgeDomainIdentity({
          companyName: name,
          featureWords: plan.featureWords,
          placeWords: plan.placeWords,
          aliases: Array.isArray(options.aliases) ? options.aliases : [],
          candidateDomain: candidate.domain,
          page,
        })
      } catch (error) {
        judge = { verdict: 'none', basis: `身份判定失败：${error.message}`, matchedWords: [], signals: {} }
      }

      const attempt = {
        domain: candidate.domain,
        tier: candidate.tier,
        reason: candidate.reason,
        url: usedUrl,
        verdict: judge.verdict,
        basis: judge.basis,
        matchedWords: judge.matchedWords || [],
        fetched: page?.fetched === true,
        pageStatus: Number.isFinite(page?.status) ? page.status : null,
        pageError: page?.error || '',
        bodyLength: page?.bodyText ? page.bodyText.length : 0,
        // 页面标题要留着。判定依据里反复出现「标题指向关联企业」「标题未含完整公司名」，
        // 但标题本身不存的话，人工复核时看不到到底是哪个页面，只能信一个结论。
        pageTitle: page?.title || '',
        signals: judge.signals || {},
      }
      attempts.push(attempt)

      if (judge.verdict === 'confirmed') {
        confirmed = attempt
        break
      }
      if (judge.verdict === 'likely' && !likely) likely = attempt
      if (judge.verdict === 'related_entity' && !related) related = attempt
    }

    const chosen = confirmed || likely || related
    const verdict = confirmed ? 'confirmed' : (likely ? 'likely' : (related ? 'related_entity' : 'none'))
    const now = isoNow()
    // 本轮有没有真的抓到页面。全部候选都抓取失败时不能推翻上一轮的结论：
    // 实测 liteon.com 的裸域是连接重置，www 写法则时通时断，一次网络抖动
    // 就把确认过的域名撤回，等于用噪音覆盖证据。
    //
    // 判据是「抓到了能判的页面」，所以两个条件都要：fetched 为真，
    // 且正文非空。只看正文长度不够，403 的错误页也有正文（实测 omron.com
    // 的 www 是 403 加 208 字符），把它算成抓到了，就会用一页 Access Denied
    // 去撤回一个当时真抓到过正文的域名。
    const pageFetched = attempts.some((a) => a.fetched === true && a.bodyLength > 0)

    return this.store.mutate((state) => {
      const target = state.accounts[accountId]
      if (!target) throw new Error(`账户不存在：${accountId}`)

      // 重跑时若上一轮的 domain 是本模块自己写的，而这一轮不再是 confirmed，
      // 必须把它撤回。否则判定规则收紧后，旧域名会一直留在账户上继续贡献评分。
      // 只撤自己写的（domainStatus.domain 与 account.domain 相同），不碰人工填的。
      // 本轮一个页面都没抓到时保持原样，让上一轮的证据继续有效。
      const previous = target.domainStatus && typeof target.domainStatus === 'object'
        ? target.domainStatus
        : null
      let droppedDomain = ''
      let droppedWebsite = ''
      let keptDomain = ''
      if (!confirmed && previous && previous.verdict === 'confirmed' && previous.domain === target.domain) {
        if (pageFetched) {
          droppedDomain = target.domain
          target.domain = ''
          // website 与 strong 证据由下面的自愈块统一清理，这里只撤 domain。
        } else {
          keptDomain = target.domain
        }
      }

      target.domainCandidates = attempts
      // basis 只在三种「有倾向结论」的判定下取 chosen.basis，那三句说的是
      // 「为什么是这家」或「为什么判给了关联企业」，与抓取方式无关，不需要分类。
      // 判 none 时 chosen 为空，过去的写法是一律写「所有候选都没抓到可用页面」。
      // 那句是错的：全库 143 个候选里只有 70 个真连不上，其余 73 个拿到了响应，
      // 71 个还有正文。把失败原因按候选逐条分类再汇总，才能让复核的人知道
      // 该查 DNS、该换 UA，还是该换候选域名。
      const attemptSummary = summarizeDomainAttempts(attempts)
      target.domainStatus = {
        verdict,
        domain: chosen?.domain || '',
        basis: chosen?.basis || attemptSummary.text,
        // 分类计数恒为对象，有倾向结论时是空对象。界面与 Agent 要按类分组时
        // 不必再解析中文文案，而文案是会改的。
        basisCounts: chosen ? {} : attemptSummary.counts,
        checkedAt: now,
      }
      if (droppedDomain) {
        target.domainStatus.droppedDomain = droppedDomain
        target.domainStatus.droppedReason = `本轮判定 ${verdict}，撤回上一轮写入的 domain`
      }
      if (keptDomain) {
        // 保留上一轮的结论，不让网络抖动把已确认的域名撤掉。
        // 撤回条件必须能复现：本轮抓到过页面且判定不是 confirmed。
        target.domainStatus = {
          verdict: previous.verdict,
          domain: previous.domain,
          basis: previous.basis,
          checkedAt: now,
          keptFrom: previous.checkedAt || '',
          keptReason: `本轮 ${attempts.length} 个候选全部抓取失败，保留上一轮判定`,
        }
      }

      let evidence = null
      if (confirmed) {
        target.domain = confirmed.domain
        if (!target.website) target.website = confirmed.url
        evidence = {
          source: confirmed.url,
          at: now,
          method: 'official_site',
          strength: 'strong',
          note: `域名判定 confirmed（${confirmed.reason}）：${confirmed.basis}`,
          // 显式写 claim 是为了让置信度算法不必解析 note 文案；
          // 老证据没有这个字段，读侧会按 method 推断。
          claim: 'domain',
        }
      } else if (likely) {
        // likely 只补 website：domain 会加到评分里，没确认的不能白送分
        if (!target.website) target.website = likely.url
        evidence = {
          source: likely.url,
          at: now,
          method: 'official_site',
          strength: 'weak',
          note: `域名判定 likely（${likely.reason}），未确认，仅补 website：${likely.basis}`,
          // 显式写 claim 是为了让置信度算法不必解析 note 文案；
          // 老证据没有这个字段，读侧会按 method 推断。
          claim: 'domain',
        }
      }
      if (evidence) {
        target.evidence = Array.isArray(target.evidence) ? target.evidence : []
        const dup = target.evidence.some((e) => e && e.source === evidence.source && e.method === evidence.method)
        if (!dup) target.evidence.push(evidence)
      }

      // 自愈：strong 的 official_site 证据必须对应账户当前的 domain。
      // domain 是评分唯一读的字段，也是本模块判 confirmed 时唯一写的字段。两者不一致，
      // 说明这条证据对应的确认已经不成立（多来自判定规则收紧之前写入的旧记录）。
      // 留着会让证据链声称一个已被撤回的官网，官网收割也会按 website 去抓别人的页面。
      const staleDomains = new Set()
      if (Array.isArray(target.evidence)) {
        target.evidence = target.evidence.filter((item) => {
          if (!item) return false
          const staleStrong = item.method === 'official_site' && item.strength === 'strong'
            && normalizeDomain(item.source) !== (target.domain || '')
          if (staleStrong) staleDomains.add(normalizeDomain(item.source))
          return !staleStrong
        })
      }

      // 官网不可用的两道判据，理由不同，结果一样：website 已经指不到东西了。
      //
      // 一、域名解析失败。ENOTFOUND 是域名注册记录没了，不是网络抖动：本轮 34 号文
      //     已经把 EAI_AGAIN 单列成 dns_retry，进不到这里。照旧留着，官网收割与
      //     生产属性核验每轮都会去抓一个不存在的域名，白跑且看不出来。
      // 二、抓到的页面明说这个域名不归这家公司运营：停放页/待售页，或整站跳到了别的
      //     注册域名。这两类在身份判定里是硬否定，正文是广告或别人的站，不能当官网。
      //
      // 不收 js_shell（抓到 HTML 但正文为空）。那说明页面是 JS 渲染，站点可能真实存在，
      // 开浏览器能读到，按「不可用」撤掉就把一个可能的真官网丢了。
      const unusableDomains = new Map()
      for (const item of attempts) {
        if (!item || item.verdict !== 'none') continue
        let why = ''
        if (classifyDomainAttempt(item) === 'dns_failed') why = '域名不存在'
        else if (item.signals?.parked === true) why = '页面是域名停放页或待售页'
        else if (item.signals?.offDomainRedirect === true) why = '页面跳转到了别的注册域名'
        if (why) unusableDomains.set(normalizeDomain(item.domain), why)
      }

      if (target.website) {
        const websiteDomain = normalizeDomain(target.website)
        // 同一个域名还有别的来源撑腰时保留：环球搜的 site.www 是独立证据。
        // 只认非 official_site 的证据。本模块自己抓这一页留下的 official_site 记录
        // 不算独立来源，否则每条 likely 写入的官网都能给自己作证，永远撤不掉。
        const backed = target.evidence.some((e) => e && e.source && e.method !== 'official_site'
          && normalizeDomain(e.source) === websiteDomain)
        let websiteReason = ''
        if (staleDomains.has(websiteDomain)) {
          websiteReason = '该官网只有一条已撤回的 confirmed 证据支撑，一并清空'
        } else if (unusableDomains.has(websiteDomain)) {
          websiteReason = `官网对应的候选本轮判定不可用（${unusableDomains.get(websiteDomain)}），一并清空`
        }
        // 等于 domain 的不撤：domain 留着就说明这轮确认了归属，website 跟它同域是对的。
        if (websiteReason !== '' && !backed && websiteDomain !== (target.domain || '')) {
          droppedWebsite = target.website
          target.website = ''
          target.domainStatus.droppedWebsite = droppedWebsite
          target.domainStatus.droppedWebsiteReason = websiteReason
          // 指着这个官网的 machine 证据同样不成立。weak 的那条是「判 likely 时顺手补
          // website」，留着等于证据链还在宣称这家的站就是它；生产属性那条更是直接说
          // 「这家没抓到页面」。两条都撤，只留 import。
          if (Array.isArray(target.evidence)) {
            target.evidence = target.evidence.filter((item) => item
              && !(item.method === 'official_site' && normalizeDomain(item.source) === websiteDomain))
          }
        }
      }

      return {
        accountId,
        name,
        verdict: keptDomain ? previous.verdict : verdict,
        domain: target.domain || '',
        website: target.website || '',
        droppedDomain,
        droppedWebsite,
        keptDomain,
        featureWords: plan.featureWords,
        placeWords: plan.placeWords,
        candidates: attempts,
      }
    })
  }

  /**
   * 待人工复核的域名清单。
   *
   * 只列「机器给了倾向性结论、但没有落到 account.domain」的账户：
   * likely 说明证据够不着确认门槛，related_entity 说明抓到的站是关联企业，
   * 这两种都需要人看一眼才能定。confirmed 已经自己写进主档，none 是明确不成立，
   * 两者都不需要复核，放进来只会把清单撑长。
   *
   * 已人工定过的（byHuman）也排除：复核是一次性的，定完就不该反复出现在队列里。
   */
  async domainReview(batchId) {
    const state = await this.store.read()
    const rows = []
    for (const account of Object.values(state.accounts)) {
      if (batchId && account.batchId !== batchId) continue
      // 判据与看板的 domainNeedsReview 共用同一个函数，两处各写一份会分叉。
      const reviewKind = domainReviewKindOf(account)
      if (reviewKind === '') continue
      const status = account.domainStatus
      const verdict = status.verdict || ''
      rows.push({
        accountId: account.id,
        name: account.name || '',
        country: account.country || '',
        website: account.website || '',
        domain: account.domain || '',
        verdict,
        // verify 是「机器有倾向但证据不足，人要定归属」，failure 是「全判失败了，
        // 人要决定换候选还是重跑」。两种行的动作不同，界面按它分组。
        reviewKind,
        basis: status.basis || '',
        // 分类计数的浅拷贝。老数据没有这个字段，读作空对象，界面不必判 undefined。
        basisCounts: status.basisCounts && typeof status.basisCounts === 'object'
          ? { ...status.basisCounts }
          : {},
        checkedAt: status.checkedAt || '',
        candidates: (Array.isArray(account.domainCandidates) ? account.domainCandidates : [])
          .map((candidate) => ({
            domain: candidate.domain || '',
            tier: candidate.tier ?? null,
            reason: candidate.reason || '',
            verdict: candidate.verdict || '',
            basis: candidate.basis || '',
            pageTitle: candidate.pageTitle || '',
            pageStatus: candidate.pageStatus ?? null,
            pageError: candidate.pageError || '',
            bodyLength: candidate.bodyLength || 0,
            parked: candidate.signals?.parked === true,
            countryMismatch: candidate.signals?.countryMismatch === true,
            matchedWords: Array.isArray(candidate.matchedWords) ? candidate.matchedWords : [],
          })),
      })
    }
    rows.sort((a, b) => a.accountId.localeCompare(b.accountId))
    return { rows, total: rows.length }
  }

  /**
   * 人工确认域名归属。这是 Agent 不能走的路径：确认归属是授予权威的动作，
   * 机器判定和人工签字必须能分开，事后才能答出「这个域名是谁定的」。
   *
   * verdict 三态：
   * - confirmed      写 account.domain 与 website，补一条 strong 证据，进评分；
   * - related_entity 不写 domain，只在 domainStatus 留结论；
   * - rejected       不写 domain，同上。
   *
   * 后两种若此前是本模块自动写进 domain 的，一并撤回：人工已经否了，
   * 机器留下的那份不能继续给「可及」维度供分。
   */
  async confirmDomain(accountId, input = {}) {
    return this.store.mutate((state) => {
      const target = state.accounts[accountId]
      if (!target) throw new Error(`账户不存在：${accountId}`)

      const name = target.name || ''
      const verdict = String(input.verdict || 'confirmed').trim()
      if (!HUMAN_DOMAIN_VERDICTS.includes(verdict)) {
        const error = new Error(`未知的域名判定：${verdict}，可选 ${HUMAN_DOMAIN_VERDICTS.join(' / ')}`)
        error.status = 400
        throw error
      }
      const rawDomain = String(input.domain || '').trim()
      const domain = normalizeDomain(rawDomain)
      if (verdict === 'confirmed' && domain === '') {
        const error = new Error('确认为这家公司时必须给出域名')
        error.status = 400
        throw error
      }

      const now = isoNow()
      const reason = String(input.reason || '').trim()
      const previous = target.domainStatus && typeof target.domainStatus === 'object'
        ? target.domainStatus
        : null
      const previousDomain = previous && previous.domain === target.domain ? target.domain : ''

      let droppedDomain = ''
      let written = { domain: false, website: false, verdict: true }

      if (verdict === 'confirmed') {
        if (target.domain !== domain) {
          target.domain = domain
          written.domain = true
        }
        if (!target.website && domain) {
          // 确认了归属却留着一个空的 website，官网收割就没有起点。
          target.website = /^https?:\/\//i.test(rawDomain) ? rawDomain : `https://${domain}`
          written.website = true
        }
      } else if (previousDomain) {
        // 只有机器写的那一份才撤。人工先前定的、而被这次改判为非本体的，
        // previousDomain 同样是 target.domain，正好也在撤回范围内。
        target.domain = ''
        droppedDomain = previousDomain
        written.domain = true
      }

      // 判否时，指着同一个域名的 website 与 official_site 证据要一并撤。
      // 少了这一步，人被界面引导着否掉一个域名之后，官网收割与生产属性核验下一轮
      // 仍然按 website 去抓那个站：A00015 的 wisol.com 是 Afternic 的待售页，
      // 人判完"不是这家"，页面照样留着，每轮白抓一次，看不出为什么。
      // domainStatus.byHuman 只挡住 researchDomain，挡不住这两条按 website 跑的路径。
      let droppedWebsite = ''
      if (verdict === 'rejected' && domain !== '' && normalizeDomain(target.website) === domain) {
        const backed = (target.evidence || []).some((item) => item && item.source
          && item.method !== 'official_site' && normalizeDomain(item.source) === domain)
        if (!backed) {
          droppedWebsite = target.website
          target.website = ''
          written.website = true
        }
      }

      target.domainStatus = {
        verdict,
        // 这里记的是「被判定的那个域名」，不是「已入主档的域名」。两者分开存，
        // 判成 related_entity / rejected 时也能回看出当时人在审哪一个。
        domain,
        basis: reason || `人工确认：${verdict}`,
        checkedAt: now,
        byHuman: true,
      }
      if (droppedDomain) {
        target.domainStatus.droppedDomain = droppedDomain
        target.domainStatus.droppedReason = `人工改判为 ${verdict}，撤回此前写入的 domain`
      }
      if (droppedWebsite) {
        target.domainStatus.droppedWebsite = droppedWebsite
        target.domainStatus.droppedWebsiteReason = `人工改判为 ${verdict}，该官网指向被判否的域名，一并清空`
      }

      // 证据只补 confirmed 的：一个被否掉的候选不该在证据链里留下一条「官网」，
      // 否则置信度会把一次否定算成一次独立来源。
      if (verdict === 'confirmed') {
        const url = target.website || `https://${domain}`
        target.evidence = Array.isArray(target.evidence) ? target.evidence : []
        const dup = target.evidence.some((item) => item
          && item.method === 'official_site'
          && normalizeDomain(item.source) === domain)
        if (!dup) {
          target.evidence.push({
            source: url,
            at: now,
            method: 'official_site',
            strength: 'strong',
            note: reason || '人工确认域名归属',
            claim: 'domain',
          })
        }
      } else if (verdict === 'rejected' && domain !== '' && Array.isArray(target.evidence)) {
        // 判否之后，声称这个域名是官网的机器证据已经不成立。留着会让置信度的
        // domain 一项继续算「已覆盖」，人已经否定的事实在评分里表现为正。
        target.evidence = target.evidence.filter((item) => item
          && !(item.method === 'official_site' && normalizeDomain(item.source) === domain))
      }

      return {
        accountId,
        name,
        domain: target.domain || '',
        website: target.website || '',
        verdict,
        droppedDomain,
        droppedWebsite,
        written,
      }
    })
  }

  /**
   * G7 生产属性核验：读官网页面判这家公司自己有没有生产，同时判主体性质。
   *
   * 落盘分三档，依据是「判错时哪一边的代价大」。
   * - verified 自动写 productionVerified = true。有产线、工厂、认证这类硬证据时
   *   判错只是 A 池多一个错客户，能回滚，不需要人工再拦一道。
   * - rejected 只写 productionCheck，不动 productionVerified。判错会把真客户
   *   永久封在 A 之下，而且没人会回头复查，所以留给人确认。
   * - pending 不写。抓不到页面不等于没有生产。
   *
   * entityNature 同理，只写 terminal / channel_a / channel_b。
   * trader 和 unknown 不写：trader 只有 4/20 分，判错等于把一个制造企业按贸易商算。
   *
   * dryRun 默认 true。只返回判定，不落盘。
   */
  async verifyProduction(accountId, options = {}) {
    const snapshot = await this.store.read()
    const account = snapshot.accounts[accountId]
    if (!account) throw new Error(`账户不存在：${accountId}`)

    const name = String(account.name || '')
    const startUrl = toHttpUrl(options.url || account.website || account.domain || '')
    const dryRun = options.dryRun !== false
    if (startUrl === '') {
      return {
        accountId,
        name,
        skipped: true,
        reason: '账户没有官网也没有域名，无法抓取',
        verdict: 'pending',
        entityNature: 'unknown',
        dryRun,
      }
    }

    const domain = account.domain || normalizeDomain(startUrl)
    const fetchPage = typeof options.fetchPage === 'function' ? options.fetchPage : fetchPageNetwork
    const maxSubPages = Number.isFinite(options.maxPages) ? Math.max(0, options.maxPages) : 3
    const pages = []
    const visited = []

    const visit = async (url) => {
      let page
      let usedUrl = url
      try {
        page = await fetchPage(url, { timeoutMs: options.timeoutMs })
        // 裸域打不开时补一次 www，和 researchDomain、harvestFromSite 同一套处理。
        // 实测 liteon.com、fct.vn、mabuchi-motor.com 的裸域都打不开，加了 www 全部 200。
        if ((!page || page.fetched === false) && /^https?:\/\/[^/]+\/?$/i.test(url)) {
          const withWww = url.replace(/^(https?:\/\/)(?!www\.)/i, '$1www.')
          if (withWww !== url) {
            const retry = await fetchPage(withWww, { timeoutMs: options.timeoutMs })
            if (retry && retry.fetched === true) {
              page = retry
              usedUrl = withWww
            }
          }
        }
      } catch (error) {
        visited.push({ url, ok: false, error: error.message })
        return null
      }
      if (!page || page.fetched === false) {
        visited.push({ url, ok: false, error: page?.error || '页面抓取失败' })
        return null
      }
      const bodyText = typeof page.bodyText === 'string' ? page.bodyText : ''
      const record = {
        url: page.finalUrl || usedUrl,
        title: page.title || '',
        status: page.status ?? null,
        bodyLength: bodyText.length,
      }
      visited.push({ url, ok: true, ...record })
      // 正文太短的页面不进判定，但仍留着 visited 记录，便于看出抓到的不是真页面。
      if (bodyText.length > 0) pages.push({ url: record.url, title: record.title, bodyText })
      return { page, record }
    }

    const first = await visit(startUrl)
    if (first && maxSubPages > 0) {
      // 同域判断用首页实际落在的域名，不用账户上的 domain。
      // 两者常常不是一个：A00019 的 domain 是 luxshareict.com.vn，
      // 首页落在 www.luxshare-ict.com，按账户 domain 判断会得到 0 条同域链接。
      const siteDomain = normalizeDomain(first.page.finalUrl || '') || domain
      const links = listSameSiteLinks(first.page.html, siteDomain, first.page.finalUrl || startUrl)
      for (const link of rankProductionPages(links, { maxPages: maxSubPages })) {
        if (visited.length >= maxSubPages + 1) break
        if (visited.some((v) => v.url === link.url)) continue
        await visit(link.url)
      }
    }

    let production
    try {
      production = judgeProduction({ companyName: name, pages })
    } catch (error) {
      // signals 置空，交给 judgeEntityNature 自己按页面重算，不再依赖生产属性那一步。
      production = { verdict: 'pending', basis: `生产属性判定失败：${error.message}`, signals: null }
    }
    let entity
    try {
      entity = judgeEntityNature({ companyName: name, pages, production })
    } catch (error) {
      entity = { entityNature: 'unknown', basis: `主体性质判定失败：${error.message}`, signals: production.signals }
    }

    const now = isoNow()
    const check = {
      verdict: production.verdict,
      basis: production.basis,
      entityNature: entity.entityNature,
      entityBasis: entity.basis,
      signals: {
        production: (production.signals?.production || []).map((h) => h.word),
        certification: (production.signals?.certification || []).map((h) => h.word),
        trade: (production.signals?.trade || []).map((h) => h.word),
        channelA: (production.signals?.channelA || []).map((h) => h.word),
        channelB: (production.signals?.channelB || []).map((h) => h.word),
      },
      pages: pages.map((p) => ({ url: p.url, title: p.title, bodyLength: p.bodyText.length })),
      fetched: visited,
      checkedAt: now,
    }

    const result = {
      accountId,
      name,
      verdict: check.verdict,
      basis: check.basis,
      entityNature: check.entityNature,
      entityBasis: check.entityBasis,
      signals: check.signals,
      pages: check.pages,
      fetched: visited,
      dryRun,
      written: { productionVerified: null, entityNature: '', evidence: false },
    }

    if (dryRun) return result

    return this.store.mutate((state) => {
      const target = state.accounts[accountId]
      if (!target) throw new Error(`账户不存在：${accountId}`)

      target.productionCheck = check

      // verified 才自动写 true。rejected 和 pending 都保持原值：
      // rejected 已经判出「不像制造商」，写 false 会把 A 级永久封死，留给人确认。
      if (check.verdict === 'verified') {
        target.productionVerified = true
        result.written.productionVerified = true
      }
      // 只写三个能加分的取值。trader 是扣分项，unknown 是中性值，判出来也不写。
      if (['terminal', 'channel_a', 'channel_b'].includes(check.entityNature)) {
        target.entityNature = check.entityNature
        result.written.entityNature = check.entityNature
      }

      const evidence = {
        source: check.pages[0]?.url || startUrl,
        at: now,
        method: 'official_site',
        strength: check.verdict === 'verified' ? 'strong' : 'weak',
        note: `生产属性 ${check.verdict}：${check.basis}；主体性质 ${check.entityNature}：${check.entityBasis}`,
        // 显式写 claim 是为了让置信度算法不必解析 note 文案；
        // 老证据没有这个字段，读侧会按 method 推断。
        claim: 'production',
      }
      target.evidence = Array.isArray(target.evidence) ? target.evidence : []
      const dup = target.evidence.some((e) => e && e.source === evidence.source
        && e.method === evidence.method && e.note === evidence.note)
      if (!dup) {
        target.evidence.push(evidence)
        result.written.evidence = true
      }
      return result
    })
  }

  /**
   * S5 邮箱验证：MX 查询加 SMTP 探测。
   *
   * 结论只落五种状态。SMTP 拒绝分不清「地址不存在」和「本机被对方封了」，
   * 实测 358 条探测里有 147 条是本机 IP 被拒（41%），判成 smtp_invalid
   * 会把整批能用的地址判死。所以 5.7.x / Client host / blocked 一律记 timeout。
   * catch-all 单独记 catchall，既不算有效也不算无效。
   * 判定无效的地址留档标记，不删除。
   */
  async verifyAccountEmails(accountId, options = {}) {
    const snapshot = await this.store.read()
    const account = snapshot.accounts[accountId]
    if (!account) throw new Error(`账户不存在：${accountId}`)

    const force = options.force === true
    const maxEmails = Number.isFinite(options.maxEmails) ? options.maxEmails : 50
    const gapMs = Number.isFinite(options.gapMs) ? options.gapMs : 1200
    const skipStatuses = force ? [] : EMAIL_READY_STATUSES

    const targets = []
    const skipped = []
    for (const contact of Object.values(snapshot.contacts)) {
      if (contact.accountId !== accountId) continue
      for (const email of contact.emails || []) {
        const address = String(email.address || '').trim().toLowerCase()
        if (!address.includes('@')) continue
        if (skipStatuses.includes(email.verifyStatus) && !force) {
          skipped.push({ contactId: contact.id, address, reason: `已是 ${email.verifyStatus}` })
          continue
        }
        if (targets.some((t) => t.address === address)) continue
        targets.push({ contactId: contact.id, address })
      }
    }

    const batch = targets.slice(0, Math.max(0, maxEmails))
    const rest = targets.slice(batch.length)

    const resolveMx = typeof options.resolveMx === 'function' ? options.resolveMx : dnsResolveMx
    // mailverify 按 (host, port) 调 connect，node:net 是 (port, host)，顺序必须换过来
    const connect = typeof options.connect === 'function'
      ? options.connect
      : (host, port) => createConnection(port, host)

    // 同一批次共享 catch-all 缓存：一个域只探测一次，否则「全收」的域每个地址都要白探两条
    const catchAllCache = new Map()
    const results = []
    for (let i = 0; i < batch.length; i += 1) {
      const item = batch[i]
      if (i > 0 && gapMs > 0) await new Promise((resolve) => { setTimeout(resolve, gapMs) })
      let outcome
      try {
        outcome = await verifyAddressNetwork({
          address: item.address,
          fromAddress: options.fromAddress,
          heloName: options.heloName,
          timeoutMs: options.timeoutMs,
          catchAllCache,
        }, { resolveMx, connect })
      } catch (error) {
        outcome = { status: 'timeout', outcome: 'NET_ERROR', note: `探测异常：${error.message}` }
      }
      results.push({
        contactId: item.contactId,
        address: item.address,
        status: outcome.status,
        outcome: outcome.outcome || '',
        code: outcome.code || '',
        message: outcome.message || '',
        note: outcome.note || '',
      })
    }

    const now = isoNow()
    const counts = {}
    for (const item of results) counts[item.status] = (counts[item.status] || 0) + 1

    const written = options.dryRun === true
      ? results
      : await this.store.mutate((state) => {
        const touchedAccounts = new Set()
        const applied = []
        for (const item of results) {
          const contact = state.contacts[item.contactId]
          if (!contact) continue
          const email = (contact.emails || []).find((e) => e.address === item.address)
          if (!email) continue
          email.verifyStatus = item.status
          email.verifiedAt = now
          // 退信/不通的地址留档但标死，不删除
          if (item.status === 'hard_bounce' || item.status === 'smtp_invalid') email.deadAt = now
          contact.quality = this.contactQualityOf(contact, account)
          touchedAccounts.add(contact.accountId)
          applied.push({ contactId: item.contactId, address: item.address, status: item.status })
        }
        for (const id of touchedAccounts) this.refreshAccountContacts(state, id)
        return applied
      })

    return {
      accountId,
      name: account.name,
      checked: results.length,
      counts,
      deferred: rest.length,
      skipped,
      results: written,
    }
  }

  /**
   * 环球搜联系人收割。
   *
   * 接口只按公司名和官网查，不认账户 id，所以查到的东西必须靠 mapToContactInputs
   * 归并同名同部门的人，再交给 upsertContact 的内核落盘。
   * 映射层故意不给 functionTags 和 isDecisionMaker，职能由本文件的既有规则重判，
   * 映射层给值会把人工判断覆盖掉。
   *
   * options.onlyPool 只写采购与决策两类职能，其余留在返回值的 filtered 里备查。
   * 实测一次收割能带回几千条技术、销售岗，全写会把联系人库冲成噪声，
   * 而开发信只发给采购与拍板人，所以按池规则过滤。
   */
  async harvestFromQhs(accountId, options = {}) {
    const snapshot = await this.store.read()
    const account = snapshot.accounts[accountId]
    if (!account) throw new Error(`账户不存在：${accountId}`)

    const token = String(options.token || '').trim()
    if (!options.client && token === '') {
      return {
        accountId,
        name: account.name,
        skipped: true,
        reason: '缺少环球搜 token（浏览器 sessionStorage[Admin-Token]，约 12 小时失效）',
      }
    }

    let client
    try {
      client = options.client || createQhsClient({
        token,
        baseUrl: options.baseUrl,
        timeoutMs: options.timeoutMs,
        minIntervalMs: options.minIntervalMs,
        fetchImpl: options.fetchImpl,
      })
    } catch (error) {
      return { accountId, name: account.name, error: `创建客户端失败：${error.message}` }
    }

    let response
    try {
      response = await client.companyBaseInfo({
        // type 只能是 all：official 这个分支对任何公司都返回 0 行
        type: 'all',
        company: account.name,
        website: account.website || account.domain || '',
        country: options.country || account.country || '',
      })
    } catch (error) {
      return { accountId, name: account.name, error: `接口调用失败：${error.message}` }
    }
    if (!response || response.ok !== true) {
      return {
        accountId,
        name: account.name,
        error: `接口返回失败：${response?.msg || response?.code || '未知原因'}`,
        needsRelogin: response?.needsRelogin === true,
      }
    }

    const mapped = mapToContactInputs(response.data, {
      accountId,
      accountDomain: account.domain || '',
      companyName: account.name,
      now: isoNow(),
      sourceUrl: options.sourceUrl || `qhs://company/${encodeURIComponent(account.name)}`,
    })

    // 池规则：只留采购与决策。这两个标签才对应开发信的对象，
    // 技术、销售、公司窗口留着占位，会让 41 个账户的联系人表变成几千行噪声。
    // 默认就过滤，传 onlyPool: false 才是全写。
    const POOL_TAGS = ['purchasing', 'decision']
    const poolFilterOn = options.onlyPool !== false
    const keep = []
    const filteredTags = {}
    for (const contact of mapped.contacts) {
      const info = Array.isArray(contact.functionTags) && contact.functionTags.length > 0
        ? { functionTags: contact.functionTags }
        : classifyFunctionTags(contact.title, {
          department: contact.department,
          companySize: account.companySize || null,
          // 岗位词表跟着配置走：越南语职称、本地公司对一把手的叫法都在配置里改，
          // 不传的话这里会用 model.js 的内置缺省，两份词表就某天开始不一致。
          rolePolicy: this.config.rolePolicy,
        })
      const hit = info.functionTags.some((tag) => POOL_TAGS.includes(tag))
      if (poolFilterOn && !hit) {
        for (const tag of info.functionTags) filteredTags[tag] = (filteredTags[tag] || 0) + 1
        if (info.functionTags.length === 0) filteredTags['(无标签)'] = (filteredTags['(无标签)'] || 0) + 1
        continue
      }
      keep.push(contact)
    }
    const extraWarnings = poolFilterOn && keep.length < mapped.contacts.length
      ? [`按池规则过滤掉 ${mapped.contacts.length - keep.length} 人，只保留采购与决策`]
      : []

    if (options.dryRun === true) {
      return {
        accountId,
        name: account.name,
        dryRun: true,
        stats: { ...mapped.stats, poolKept: keep.length, poolFiltered: mapped.contacts.length - keep.length },
        site: mapped.site,
        aidata: mapped.aidata,
        website: '',
        warnings: [...mapped.warnings, ...extraWarnings],
        filteredTags,
        contacts: keep,
      }
    }

    // 回包里的官网域名写进 account.website，只在这一格为空时写。
    // 不写 account.domain：scoring.js 只读 domain，写了就可能改分层，
    // 而同一家公司在两次查询里给出过不同 www（26 号文记了 6 例错配），
    // 它不足以当判定结论用。要保持这一步可回滚，就不碰 domain。
    const wwwSite = mapped.site.www ? `https://${mapped.site.www}` : ''
    let websiteWritten = ''

    const write = await this.store.mutate((state) => {
      let created = 0
      let updated = 0
      for (const contact of keep) {
        const before = Object.keys(state.contacts).length
        this.applyContactInput(state, { ...contact, accountId })
        if (Object.keys(state.contacts).length > before) created += 1
        else updated += 1
      }

      // 官网只补空，不覆盖已有值，口径同导入时的 `if (!account.website && row.website)`。
      // 证据一条 qhs_api / medium：它是溯源，不是判定，所以不带 claim。
      // confidence.js 把 qhs_api 归 OTHER，不进任何 claim、不进覆盖率；
      // researchDomain 撤 website 时会找独立来源撑腰，这条算一份。
      const target = state.accounts[accountId]
      if (target && wwwSite && !target.website) {
        target.website = wwwSite
        websiteWritten = wwwSite
        target.evidence = Array.isArray(target.evidence) ? target.evidence : []
        const dup = target.evidence.some((e) => e && e.method === 'qhs_api' && e.source === wwwSite)
        if (!dup) {
          target.evidence.push({
            source: wwwSite,
            at: isoNow(),
            method: 'qhs_api',
            strength: 'medium',
            note: '环球搜 companyBaseInfo 的 www',
          })
        }
      }
      return { created, updated }
    })

    return {
      accountId,
      name: account.name,
      stats: { ...mapped.stats, poolKept: keep.length, poolFiltered: mapped.contacts.length - keep.length },
      written: write,
      site: mapped.site,
      aidata: mapped.aidata,
      website: websiteWritten,
      warnings: [...mapped.warnings, ...extraWarnings],
      filteredTags,
    }
  }

  /**
   * 官网与搜索页收割。
   *
   * 抓首页、提取联系方式、按分数取联系页再抓，最多三页，对应任务包的单公司预算。
   * Google 结果页不能用 Node 直接抓（返回的是 JS 跳转壳），所以 SERP 有两个注入口：
   * options.serpHtml 给定一份页面 HTML，options.serpProvider 给一个取页函数。
   * 两个都没给就跳过搜索阶段，报告里写明，不假装抓过。
   *
   * 一个页面产出一条「页面联系人」：页面上的人名邮箱、总机、WhatsApp 都属于这个页面，
   * 拆成多条会让同一条线索的通道被分散到几个人身上。
   */
  async harvestFromSite(accountId, options = {}) {
    const snapshot = await this.store.read()
    const account = snapshot.accounts[accountId]
    if (!account) throw new Error(`账户不存在：${accountId}`)

    const startUrl = toHttpUrl(options.url || account.website || account.domain || '')
    if (startUrl === '') {
      return { accountId, name: account.name, skipped: true, reason: '账户没有官网也没有域名，无法抓取' }
    }

    const domain = account.domain || normalizeDomain(startUrl)
    const fetchPage = typeof options.fetchPage === 'function' ? options.fetchPage : fetchPageNetwork
    const maxPages = Number.isFinite(options.maxPages) ? options.maxPages : 3
    const pages = []

    const visit = async (url, channel) => {
      let page
      try {
        page = await fetchPage(url, { timeoutMs: options.timeoutMs })
        // 裸域打不开时补一次 www：实测 liteon.com 裸域连接重置、www 正常，
        // 官网页收割如果只试一种写法，一半账户会白白报抓取失败。
        // 只对「主机名就是域名本身」的首页 URL 生效，子域与内页不重试。
        if ((!page || page.fetched === false) && /^https?:\/\/[^/]+\/?$/i.test(url)) {
          const withWww = url.replace(/^(https?:\/\/)(?!www\.)/i, '$1www.')
          if (withWww !== url) {
            const retry = await fetchPage(withWww, { timeoutMs: options.timeoutMs })
            if (retry && retry.fetched === true) page = retry
          }
        }
      } catch (error) {
        pages.push({ url, channel, ok: false, error: error.message })
        return null
      }
      if (!page || page.fetched === false) {
        pages.push({ url, channel, ok: false, error: page?.error || '页面抓取失败' })
        return null
      }
      const data = extractContacts(page.html, {
        domain,
        pageUrl: page.finalUrl || url,
        // 城市解析要国家表：没有这一国的城市表就解析出空串，不猜。
        geo: this.config.geo,
        country: account.country,
      })
      // 业务简介：G2 品类门槛与品类强度维度读的就是这段文本。
      // 放在这里抽而不是另开一次抓取，因为它和联系人来自同一批页面，多抓一遍纯属浪费。
      // 抽不到返回空串，不抛异常，所以不需要 try/catch。
      const brief = extractAboutText(page.html)
      pages.push({
        url,
        channel,
        ok: true,
        status: page.status ?? null,
        title: page.title || '',
        emails: data.emails.length,
        phones: data.phones.length,
        whatsapp: data.whatsapp.length,
        linkedin: data.linkedin.length,
        zalo: data.socials.zalo.length,
        telegram: data.socials.telegram.length,
        line: data.socials.line.length,
        kakao: data.socials.kakao.length,
        wechat: data.socials.wechat.length,
        viber: data.viber.length,
        city: data.city,
        // 逐通道三态：found / missed / absent。
        // 没有这一项时，界面上的「WhatsApp 0 个」分不清是页面没有还是抽取器坏了。
        extractorReport: extractorReport(page.html, data),
        brief: brief.text,
        briefSource: brief.source,
      })
      return { url, channel, data, page, brief }
    }

    const first = await visit(startUrl, 'official_site')
    const harvested = []
    if (first) {
      harvested.push(first)
      for (const link of rankContactPages(first.data.contactPageLinks, { maxPages })) {
        if (harvested.some((h) => h.url === link.url)) continue
        if (pages.length > maxPages) break
        const next = await visit(link.url, 'official_site')
        if (next) harvested.push(next)
      }
    }

    // SERP：只取自然结果，同域名的排在前，最多再抓两页
    let serpInfo = { used: false, results: 0, reason: '未提供搜索页' }
    const serpPages = []
    if (typeof options.serpHtml === 'string' && options.serpHtml) serpPages.push({ html: options.serpHtml, query: '' })
    const serpProvider = typeof options.serpProvider === 'function' ? options.serpProvider : null
    if (serpPages.length === 0 && serpProvider) {
      const queries = Array.isArray(options.serpQueries) && options.serpQueries.length > 0
        ? options.serpQueries
        : (domain ? [`"@${domain}"`] : [])
      for (const query of queries.slice(0, 3)) {
        try {
          const html = await serpProvider({ query, domain })
          if (typeof html === 'string' && html) serpPages.push({ html, query })
        } catch (error) {
          serpInfo.reason = `搜索失败：${error.message}`
        }
      }
    }
    if (serpPages.length > 0) {
      const hits = []
      // 摘要里印出来的自家邮箱。这类地址只在搜索页上有，没有对应页面可抓，
      // 实测 24 个账户的搜索页捞到 11 个，9 个是库里原本没有的。
      const serpEmails = []
      let serpEmailsAt = ''
      for (const item of serpPages) {
        const parsed = parseSerp(item.html)
        hits.push(...parsed)
        for (const mail of extractSerpEmails(item.html, { domain })) {
          if (serpEmails.some((x) => x.address === mail.address)) continue
          serpEmails.push({ address: mail.address, channel: 'google_search' })
          if (!serpEmailsAt) {
            const query = item.query || `"@${domain}"`
            serpEmailsAt = `https://www.google.com/search?q=${encodeURIComponent(query)}`
          }
        }
      }
      // 只抓自家域名。`"@域名"` 搜出来的结果里同名别家公司、目录站、招聘站都有，
      // 抓它们的联系页就是把别人的邮箱记到本账户名下。实测 `"@hopluccorp.vn"`
      // 的 6 条结果里 5 条是同名建筑公司的页面。
      const ownDomain = (hit) => {
        const hitDomain = normalizeDomain(hit.url)
        return hitDomain === domain || hitDomain.endsWith(`.${domain}`)
      }
      const ownHits = hits.filter(ownDomain)
      // 搜索页里的真实地址常常只剩域名（谷歌把 href 换成跳转链接，只有 cite 可读），
      // 这种命中落到站点根路径，和官网收割刚抓过的首页是同一页。
      // 再抓一次只会白花一次请求，还会让 serp.picked 看着像找到了新页面。
      // 但同一个域名后面那几行带路径的结果不是重复页，paths 里存着，照样要抓。
      const isSiteRoot = (hit) => normalizeDomain(hit.url) === domain
      const candidates = []
      let rootDuplicate = 0
      for (const hit of ownHits) {
        if (!hit || !hit.url) continue
        if (hit.originOnly === true && isSiteRoot(hit)) {
          rootDuplicate += 1
        } else {
          candidates.push({ url: hit.url, title: hit.title })
        }
        for (const extra of hit.paths || []) {
          if (extra && extra.url) candidates.push({ url: extra.url, title: extra.title || hit.title })
        }
      }
      const seen = new Set()
      const picked = []
      for (const candidate of candidates) {
        if (seen.has(candidate.url)) continue
        seen.add(candidate.url)
        picked.push(candidate)
        if (picked.length >= 2) break
      }
      serpInfo = {
        used: true,
        results: hits.length,
        ownDomain: ownHits.length,
        skipped: hits.length - ownHits.length,
        rootDuplicate,
        picked: picked.map((h) => h.url),
        emails: serpEmails.length,
      }
      for (const hit of picked) {
        if (harvested.some((h) => h.url === hit.url)) continue
        const next = await visit(hit.url, 'google_search')
        if (next) harvested.push(next)
      }
      if (serpEmails.length > 0) {
        pages.push({
          url: serpEmailsAt,
          channel: 'google_search',
          ok: true,
          status: null,
          title: '搜索结果摘要',
          emails: serpEmails.length,
          phones: 0,
          whatsapp: 0,
          linkedin: 0,
        })
        harvested.push({
          url: serpEmailsAt,
          channel: 'google_search',
          data: { emails: serpEmails, phones: [], hotlines: [], whatsapp: [], socials: {} },
          page: null,
        })
      }
    }

    // 每个抓到的页面合成一条联系人记录。
    // 先按邮箱/电话求并集再落库：同一个 info@ 会同时出现在首页、联系页和
    // 搜索结果页，逐页落库就是三份一样的记录，等于自己造重复。
    const pageInputs = []
    for (const page of harvested) {
      const emails = []
      for (const item of page.data.emails) {
        const address = String(item.address || '').trim().toLowerCase()
        if (address.includes('@') && !emails.some((e) => e.address === address)) {
          emails.push({ address, channel: page.channel })
        }
      }
      const phones = []
      for (const item of [...page.data.phones, ...page.data.hotlines]) {
        const value = String(item.value || item.normalized || '').trim()
        if (value && !phones.some((p) => p.value === value)) phones.push({ value, channel: page.channel })
      }
      const whatsapp = String(page.data.whatsapp[0]?.value || page.data.whatsapp[0] || '').trim()
      // site.js 的 socials 每项存的是 { url, handle, kind }，不是字符串。
      // 微信正文标号只拿到 handle 没有 url，所以两种取值都要走。
      const socials = {}
      for (const key of SOCIAL_FIELDS) {
        const item = ((page.data.socials || {})[key] || [])[0]
        const value = String(
          (item && typeof item === 'object' ? item.url || item.handle : item) || '',
        ).trim()
        if (value) socials[key] = value
      }
      // Viber 只记录，不进 SOCIAL_FIELDS：它没有权重，不该影响 reachReady 的判定。
      const viberItem = (page.data.viber || [])[0]
      const viber = String(
        (viberItem && typeof viberItem === 'object' ? viberItem.value : viberItem) || '',
      ).trim()
      const hasSocial = SOCIAL_FIELDS.some((key) => socials[key])
      if (emails.length === 0 && phones.length === 0 && !whatsapp && !hasSocial && !viber) continue
      pageInputs.push({
        url: page.url,
        emails,
        phones,
        whatsapp,
        viber,
        socials,
        city: page.data.city || '',
        channel: page.channel,
        method: page.channel === 'google_search' ? 'google_serp' : 'official_site',
      })
    }

    // 求并集：共享任一邮箱或电话的页面是同一条线索
    for (let i = 0; i < pageInputs.length; i += 1) {
      for (let j = i + 1; j < pageInputs.length; j += 1) {
        const a = pageInputs[i]
        const b = pageInputs[j]
        if (!a || !b) continue
        const shared = a.emails.some((x) => b.emails.some((y) => y.address === x.address))
          || a.phones.some((x) => b.phones.some((y) => y.value === x.value))
        if (!shared) continue
        for (const email of b.emails) {
          if (!a.emails.some((x) => x.address === email.address)) a.emails.push(email)
        }
        for (const phone of b.phones) {
          if (!a.phones.some((x) => x.value === phone.value)) a.phones.push(phone)
        }
        if (!a.whatsapp) a.whatsapp = b.whatsapp
        if (!a.viber) a.viber = b.viber
        if (!a.city) a.city = b.city
        for (const key of SOCIAL_FIELDS) {
          if (!a.socials[key] && b.socials[key]) a.socials[key] = b.socials[key]
        }
        pageInputs[j] = null
      }
    }

    const inputs = []
    for (const page of pageInputs) {
      if (!page) continue
      // 有邮箱时用邮箱做键，重复收割才能命中同一条记录；
      // 没有邮箱才退回页面 URL，避免不同页面的电话被并成一个人。
      const firstEmail = page.emails[0]?.address || ''
      inputs.push({
        key: firstEmail ? `mail:${firstEmail}` : `site:${page.url}`,
        name: '',
        emails: page.emails,
        phones: page.phones,
        whatsapp: page.whatsapp,
        viber: page.viber,
        zalo: page.socials.zalo || '',
        telegram: page.socials.telegram || '',
        line: page.socials.line || '',
        kakao: page.socials.kakao || '',
        wechat: page.socials.wechat || '',
        channel: page.channel,
        method: page.method,
        sourceUrl: page.url,
      })
    }

    // 城市：从所有抓到页面里取。extractContacts 只在「唯一命中」时给值，
    // 多页各给一个不同城市时同样不写——两个答案就是没有答案。
    const cityVotes = [...new Set(harvested.map((h) => h.data.city).filter(Boolean))]
    const city = cityVotes.length === 1 ? cityVotes[0] : ''

    // 业务简介：按来源优先级挑一条，不按长度挑。
    // 关于页的段落说的是「这家公司做什么」，meta 描述说的是「这个网站卖什么」，
    // 后者经常只是一句广告词，长度更长也说明不了什么。
    const brief = pickBrief(harvested)

    if (options.dryRun === true) {
      return {
        accountId, name: account.name, startUrl, pages, serp: serpInfo, dryRun: true, city, brief, contacts: inputs,
      }
    }

    const write = inputs.length === 0 && !city && !brief.text
      ? { created: 0, updated: 0, city: '', brief: '' }
      : await this.store.mutate((state) => {
        let created = 0
        let updated = 0
        for (const input of inputs) {
          const before = Object.keys(state.contacts).length
          this.applyContactInput(state, { ...input, accountId })
          if (Object.keys(state.contacts).length > before) created += 1
          else updated += 1
        }
        // 城市只在认出来时写，认不出不动原值：留空是「没查到」，
        // 保留原值可能是人工填的，两者都不能被这次抓取覆盖成空串。
        let wrote = ''
        const target = state.accounts[accountId]
        if (city && target && target.city !== city) {
          target.city = city
          wrote = city
        }
        let wroteBrief = ''
        if (target && brief.text) {
          const current = target.profileBrief
          // Agent 补写的简介不覆盖：那条是读完整个官网后写的，比句子抽取准，
          // 属于兜底层。官网重抓一遍就把它冲掉，等于每次收割都在降级。
          const lockedByAgent = current && current.byAgent === true
          if (!lockedByAgent && (!current || current.text !== brief.text)) {
            target.profileBrief = {
              text: brief.text,
              source: brief.source,
              url: brief.url,
              at: isoNow(),
              byAgent: false,
            }
            wroteBrief = brief.text
          }
        }
        return { created, updated, city: wrote, brief: wroteBrief }
      })

    return {
      accountId,
      name: account.name,
      startUrl,
      pages,
      serp: serpInfo,
      city,
      brief,
      written: write,
    }
  }

  /**
   * Agent 写回业务简介。官网抽句子抽不出可用文字时的兜底路径，
   * 也是「让 agent 读完整个官网后写一句结构化描述」那条路线的落盘口。
   *
   * 与 extractAboutText 抽出来的共用 profileBrief 字段，用 byAgent 区分来源：
   * 官网页重抓不会覆盖 byAgent 的版本（见 harvestFromSite），
   * 但 agent 可以随时重写，因为它的输入比一次抓取完整。
   */
  async writeProfileBrief(input = {}) {
    const accountId = String(input.accountId || '').trim()
    if (!accountId) {
      const error = new Error('缺少 accountId')
      error.status = 400
      throw error
    }
    const text = String(input.text || '').trim()
    if (text === '') {
      const error = new Error('简介文本为空')
      error.status = 400
      throw error
    }
    return this.store.mutate((state) => {
      const target = state.accounts[accountId]
      if (!target) throw new Error(`账户不存在：${accountId}`)
      const before = target.profileBrief && target.profileBrief.text !== text
        ? target.profileBrief.text
        : ''
      target.profileBrief = {
        text,
        source: 'agent',
        url: String(input.url || '').trim(),
        at: isoNow(),
        byAgent: true,
      }
      return {
        accountId,
        name: target.name || '',
        text,
        replaced: before,
      }
    })
  }

  /**
   * 批量补全：一次点击把深挖的六个动作串起来跑。
   *
   * 为什么按「一家做完再做下一家」而不是「一个动作扫全批」：
   * 后面的动作依赖前面的结果——没有域名就抓不到官网，抓不到官网就没邮箱可验证。
   * 按动作横扫会让所有账户在第一轮都拿不到官网，整批白跑。
   *
   * 为什么一家失败不中断整批：批量补全是对着一批账户点的，其中一家的官网挂了
   * 不该让剩下二十家都不做。失败原因逐家记下来回传给界面。
   *
   * 不带环球搜 token 时跳过那一步并如实说明，不静默跳过：
   * 少跑一个渠道而界面上看不出来，会让人以为「这家在环球搜上没有任何人」。
   */
  async enrichAccounts(accountIds, options = {}) {
    const ids = (Array.isArray(accountIds) ? accountIds : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean)
    if (ids.length === 0) throw badRequest('没有指定要补全的账户')

    const report = options.report && typeof options.report === 'function' ? options.report : () => {}
    const results = []
    for (let i = 0; i < ids.length; i += 1) {
      const accountId = ids[i]
      const snapshot = await this.store.read()
      const account = snapshot.accounts[accountId]
      if (!account) {
        results.push({ accountId, name: '', ok: false, skipped: false, steps: {}, error: '账户不存在' })
        continue
      }
      const name = account.name || ''
      report({ done: i, total: ids.length, current: name, step: '开始' })

      const steps = {}
      const errors = []
      const runStep = async (key, label, fn) => {
        report({ done: i, total: ids.length, current: name, step: label })
        try {
          steps[key] = await fn()
        } catch (error) {
          steps[key] = { failed: true, reason: error.message }
          errors.push(`${label}：${error.message}`)
        }
      }

      // 1. 域名核验。已有域名、或人工定过的不再跑（方法内部各自会跳过）。
      await runStep('domain', '域名核验', () => this.researchDomain(accountId, {
        googleHits: options.googleHits,
        fetchPage: options.fetchPage,
        timeoutMs: options.timeoutMs,
      }))

      // 重新读一次：域名可能是上一步刚写进去的，官网收割要用最新的 website。
      const afterDomain = await this.store.read()
      const current = afterDomain.accounts[accountId]

      // 2. 官网收割。没有官网也没有域名时直接跳过，不报错——
      // 这是「数据不够」，不是「执行失败」，界面要能分开显示。
      if (!current.website && !current.domain) {
        steps.site = { skipped: true, reason: '账户没有官网也没有域名' }
      } else {
        await runStep('site', '官网收割', () => this.harvestFromSite(accountId, {
          maxPages: options.maxPages,
          fetchPage: options.fetchPage,
          timeoutMs: options.timeoutMs,
          serpHtml: options.serpHtml,
        }))
        // 有官网却一页都没抓到，是失败不是跳过：这种账户需要有人去看是不是官网挂了、
        // 或者域名定错了。记成跳过的话，界面上写着「已补全」而联系人一个没多，
        // 事后没人知道该去修哪一家。
        const site = steps.site
        if (site && !site.failed && !site.skipped) {
          const fetched = Array.isArray(site.pages) && site.pages.some((p) => p.ok === true)
          if (!fetched) {
            const reason = Array.isArray(site.pages) && site.pages.length > 0
              ? (site.pages[0].error || '页面抓取失败')
              : '没有可抓的页面'
            site.failed = true
            site.reason = `所有页面都抓不到：${reason}`
            errors.push(`官网收割：${site.reason}`)
          }
        }
      }

      // 3. 环球搜收割。没有 token 就记一条说明，不算失败。
      if (!options.qhsToken) {
        steps.qhs = { skipped: true, reason: '未提供环球搜 token' }
      } else {
        await runStep('qhs', '环球搜收割', () => this.harvestFromQhs(accountId, {
          token: options.qhsToken,
          onlyPool: true,
          country: options.qhsCountry,
          timeoutMs: options.timeoutMs,
        }))
      }

      // 4. 邮箱验证。探测是逐条 SMTP，一批几十封会很慢，所以限量。
      await runStep('emails', '邮箱验证', () => this.verifyAccountEmails(accountId, {
        maxEmails: Number.isFinite(options.maxEmails) ? options.maxEmails : 20,
        gapMs: Number.isFinite(options.gapMs) ? options.gapMs : 0,
        timeoutMs: options.emailTimeoutMs,
        resolveMx: options.resolveMx,
        connect: options.connect,
      }))

      // 5. 生产属性核验。dryRun 必须显式传 false，这个方法默认只判不写。
      await runStep('production', '生产属性核验', () => this.verifyProduction(accountId, {
        maxPages: options.maxPages,
        fetchPage: options.fetchPage,
        timeoutMs: options.timeoutMs,
        dryRun: false,
      }))

      const brief = steps.site && !steps.site.skipped && !steps.site.failed
        ? steps.site.brief
        : null
      // 三档分开：有错是失败，没错但一步没产出是跳过，其余是成功。
      //
      // 为什么不能只看「有没有抛错」：域名核验判 none、邮箱验证一条没验证到，
      // 都不会抛错，但这家公司确实什么都没补上。把它算成成功，界面上就会写成
      // 「补全 12 家成功」，点开一看全是空的。
      // 「跑过了」不等于「补上了」。这里看的是有没有产出，不是有没有执行：
      // 官网收割跑完但 0 联系人 0 简介、邮箱验证跑了但一条地址都没有，
      // 都算没补上。按执行算会让界面上写成「12 家成功」，点开全是空的。
      const siteWrote = steps.site && !steps.site.skipped && !steps.site.failed
        ? ((Number(steps.site.written?.created) || 0) + (Number(steps.site.written?.updated) || 0) > 0
          || Boolean(steps.site.written?.city)
          || Boolean(steps.site.brief && steps.site.brief.text))
        : false
      const productive = [
        steps.domain && steps.domain.verdict && steps.domain.verdict !== 'none',
        siteWrote,
        steps.qhs && steps.qhs.skipped !== true && steps.qhs.failed !== true
          && ((Number(steps.qhs.written?.created) || 0) + (Number(steps.qhs.written?.updated) || 0) > 0),
        steps.emails && steps.emails.checked > 0,
        steps.production && steps.production.verdict && steps.production.verdict !== 'pending',
      ].some(Boolean)
      const skipReasons = Object.entries(steps)
        .filter(([, step]) => step && step.skipped === true && step.reason)
        .map(([key, step]) => `${key}：${step.reason}`)
      results.push({
        accountId,
        name,
        ok: errors.length === 0 && productive,
        skipped: errors.length === 0 && !productive,
        skipReason: errors.length === 0 && !productive ? skipReasons.join('；') : '',
        steps,
        error: errors.join('；'),
        brief: brief ? brief.text : '',
      })
      report({ done: i + 1, total: ids.length, current: name, step: '完成' })
    }

    // 全部跑完重算一次，而不是每家跑完算一次：逐家重算是整库遍历，
    // 二十家就是二十遍，而中途看到的分层变化反正还会被下一次覆盖。
    const summary = await this.scoreBatch()
    const ok = results.filter((r) => r.ok).length
    const skipped = results.filter((r) => r.skipped).length
    return {
      total: results.length,
      ok,
      skipped,
      failed: results.length - ok - skipped,
      results,
      summary,
    }
  }

  // ---------- 联系人（S4） ----------

  async upsertContact(input) {
    return this.store.mutate((state) => this.applyContactInput(state, input))
  }

  /**
   * upsertContact 的同步内核。
   * 收割类方法一次写几十个联系人，如果每条都独立 mutate，就是几十次整表落盘。
   * 这里拆出来让它们共用同一份状态、只 persist 一次。
   */
  applyContactInput(state, input) {
    const account = state.accounts[input.accountId]
    if (!account) throw new Error(`账户不存在：${input.accountId}`)

    const domain = account.domain
    // key 可以由调用方指定：官网收割没有姓名，按页面分条才不会被并成一个人。
    // 没有姓名时不能退回 name|domain，否则所有无名邮箱会并成同一个人；
    // 这时用第一个邮箱做身份，无名且无邮箱的才落到 anon 兜底。
    const firstEmail = (input.emails || [])
      .map((raw) => String(typeof raw === 'string' ? raw : raw?.address || '').trim().toLowerCase())
      .find((address) => address.includes('@'))
    const fallbackKey = input.name
      ? `${input.name.toLowerCase()}|${domain}`
      : firstEmail ? `mail:${firstEmail}` : `anon|${domain}`
    const key = input.key || input.linkedin || fallbackKey
    let contact = Object.values(state.contacts).find(
      (c) => c.accountId === input.accountId && c.key === key,
    )
    // 无名记录补一次邮箱匹配：先用页面 URL 做键，后来改成用邮箱做键，
    // 同一个 info@ 会因此多出一条。只并「无名且同邮箱」的记录，
    // 有名有姓的人即使共用角色邮箱也不能被并掉。
    if (!contact && !input.name && firstEmail) {
      contact = Object.values(state.contacts).find(
        (c) => c.accountId === input.accountId
          && !c.name
          && (c.emails || []).some((e) => e && e.address === firstEmail),
      )
    }

    // 职能标签：调用方可以直接给 functionTags（多标签），否则按职位判定。
    // 角色不再是单值：同一个人可以既是采购经办又是前台窗口，两个标签都保留。
    const tagInfo = Array.isArray(input.functionTags) && input.functionTags.length > 0
      ? {
        functionTags: input.functionTags.filter((x) => FUNCTION_TAGS.includes(x)),
        basis: input.tagBasis || '人工指定',
        confidence: 1,
      }
      : classifyFunctionTags(input.title, {
        department: input.department,
        companySize: account.companySize || null,
        // 同上：写联系人与池过滤必须用同一份词表，否则「入库时算采购、池过滤时
        // 算公司窗口」，同一个人进不进池取决于哪一步先跑。
        rolePolicy: this.config.rolePolicy,
      })

    // 决策人三态：人工给的值优先，否则系统按标签与公司规模给建议。
    // null 表示「判断不了」，与 false（明确不是）不同——判成 false 会让真决策人永远不被跟进。
    let isDecisionMaker
    let decisionMakerBasis
    if (input.isDecisionMaker === true || input.isDecisionMaker === false || input.isDecisionMaker === null) {
      isDecisionMaker = input.isDecisionMaker
      decisionMakerBasis = input.decisionMakerBasis || '人工指定'
    } else {
      const sug = suggestDecisionMaker(tagInfo.functionTags, { companySize: account.companySize || null })
      isDecisionMaker = sug.isDecisionMaker
      decisionMakerBasis = sug.basis
    }
    // 人工确认过的决策人判断不再被系统改写
    const decisionMakerVerifiedBy = input.decisionMakerVerifiedBy
      || (input.isDecisionMaker !== undefined ? 'human' : '')

    // 关系标签：与职能正交。默认未接触。
    const relationship = RELATIONSHIPS.includes(input.relationship)
      ? input.relationship
      : 'untouched'

    /**
     * 邮箱输入规整。每项带上 given 记录「调用方到底给了哪些字段」。
     *
     * 验证结论不能在这里补默认值。官网收割与环球搜映射都不带 verifyStatus，
     * 若在构造时就填 unverified，合并到已存在的邮箱上会把花 SMTP 探测换来的
     * smtp_valid 抹成未验证——一次重收割就归零。默认值只在新邮箱落库那一刻补。
     */
    const emailInputs = (input.emails || []).map((raw) => {
      const explicit = raw !== null && typeof raw === 'object'
      const address = explicit ? raw.address : raw
      const given = explicit
        ? {
          type: Boolean(raw.type),
          verifyStatus: Boolean(raw.verifyStatus),
          verifiedAt: Boolean(raw.verifiedAt),
          channel: Boolean(raw.channel),
          source: Boolean(raw.source),
        }
        : { type: false, verifyStatus: false, verifiedAt: false, channel: false, source: false }
      return {
        given,
        email: {
          address: String(address || '').trim().toLowerCase(),
          // 类型判定要带域名：否则 acme@acme.com 会被当成人名邮箱
          type: given.type ? raw.type : classifyEmailType(address, domain),
          // 这个地址是从哪个渠道拿到的，决定它可信不可信
          channel: given.channel ? raw.channel : (input.channel || 'google_search'),
          source: given.source ? raw.source : (input.sourceUrl || ''),
          ...(given.verifyStatus ? { verifyStatus: raw.verifyStatus } : {}),
          ...(given.verifiedAt ? { verifiedAt: raw.verifiedAt } : {}),
        },
      }
    }).filter((entry) => entry.email.address.includes('@'))

    if (!contact) {
      const id = this.store.nextId('contact')
      contact = {
        id,
        key,
        accountId: input.accountId,
        name: input.name || '',
        title: input.title || '',
        department: input.department || '',
        // 多标签替代原来的单一 role。保留 role 字段仅作历史兼容，新逻辑不读它。
        functionTags: tagInfo.functionTags,
        tagBasis: tagInfo.basis,
        tagConfidence: tagInfo.confidence ?? 0.5,
        isDecisionMaker,
        decisionMakerBasis,
        decisionMakerVerifiedBy,
        relationship,
        language: input.language || '',
        timezone: input.timezone || '',
        // 新邮箱才补默认验证状态：库里没有这条地址，没有历史结论可保。
        emails: emailInputs.map((entry) => ({
          ...entry.email,
          verifyStatus: entry.email.verifyStatus || 'unverified',
          verifiedAt: entry.email.verifiedAt || null,
        })),
        phones: normalizePhones(input.phones),
        whatsapp: input.whatsapp || '',
        // 社交通道各自独立。存空串表示没找到，不表示没有。
        zalo: input.zalo || '',
        telegram: input.telegram || '',
        line: input.line || '',
        kakao: input.kakao || '',
        wechat: input.wechat || '',
        // Viber 只记录。它不在 SOCIAL_FIELDS 里，因此不进 socialCount、
        // 不改 reachReady、不加分。要计权得先改通道表，那是另一笔账。
        viber: input.viber || '',
        linkedin: input.linkedin || '',
        // 这个人的来源渠道：邮箱、电话各自带 channel 时以各自的为准，
        // 这里记录"这个人整条记录是从哪拿到的"，用作没有单通道来源时的兜底。
        sourceChannel: input.channel || '',
        evidence: [{
          source: input.sourceUrl || input.linkedin || '',
          at: isoNow(),
          method: input.method || 'manual',
          strength: input.sourceUrl || input.linkedin ? 'strong' : 'weak',
          // 显式写 claim 是为了让置信度算法不必解析 note 文案；
          // 老证据没有这个字段，读侧会按 method 推断。
          // 带 LinkedIn 的按社交计：社交页本身是强证据，但证的是「这个人存在」，
          // 不是「他能收信」，两者在置信度里权重不同。
          claim: input.linkedin ? 'social' : 'contact',
        }],
      }
      state.contacts[contact.id] = contact
    } else {
      if (input.name) contact.name = input.name
      if (input.title || Array.isArray(input.functionTags)) {
        if (input.title) contact.title = input.title
        contact.functionTags = tagInfo.functionTags
        contact.tagBasis = tagInfo.basis
        contact.tagConfidence = tagInfo.confidence ?? 0.5
      }
      if (input.department) contact.department = input.department
      // 决策人只在该字段被显式给出时更新，避免改个邮箱把人工判定冲掉
      if (input.isDecisionMaker !== undefined) {
        contact.isDecisionMaker = isDecisionMaker
        contact.decisionMakerBasis = decisionMakerBasis
        contact.decisionMakerVerifiedBy = decisionMakerVerifiedBy
      }
      if (RELATIONSHIPS.includes(input.relationship)) contact.relationship = relationship
      // 合并已有邮箱要逐字段判：验证结论只在调用方显式带来时才覆盖。
      // 官网收割与环球搜映射都不带 verifyStatus，整块 assign 会把花 SMTP
      // 探测换来的 smtp_valid 抹成未验证，一次重收割就归零。
      for (const { given, email } of emailInputs) {
        const existing = contact.emails.find((e) => e.address === email.address)
        if (!existing) {
          contact.emails.push({
            ...email,
            verifyStatus: email.verifyStatus || 'unverified',
            verifiedAt: email.verifiedAt || null,
          })
          continue
        }
        // 类型与来源跟着最新一次采集走：地址长什么样、从哪来，这两件事每次都能重算。
        if (email.type) existing.type = email.type
        if (email.channel) existing.channel = email.channel
        if (email.source) existing.source = email.source
        // 验证结论反过来：它花过探测成本，只有显式给出才更新。
        if (given.verifyStatus) existing.verifyStatus = email.verifyStatus
        if (given.verifiedAt) existing.verifiedAt = email.verifiedAt
        if (given.verifyStatus && DEAD_EMAIL_STATUSES.includes(email.verifyStatus)) {
          existing.deadAt = isoNow()
        }
      }
      if (input.phones?.length) {
        // 电话可以重复采集，按号码去重；后采到的渠道信息覆盖先前的
        const merged = normalizePhones(contact.phones)
        for (const phone of normalizePhones(input.phones)) {
          const existing = merged.find((p) => p.value === phone.value)
          if (existing) Object.assign(existing, phone)
          else merged.push(phone)
        }
        contact.phones = merged
      }
      if (input.whatsapp) contact.whatsapp = input.whatsapp
      for (const key of SOCIAL_FIELDS) {
        if (input[key]) contact[key] = input[key]
      }
      if (input.viber) contact.viber = input.viber
      if (input.channel) contact.sourceChannel = input.channel
      if (input.linkedin) contact.linkedin = input.linkedin
    }

    // 每次改动都重算这个人的可信度，并写回账户汇总。
    // 带上账户国家：社交通道的价值随国家变（越南 Zalo、印尼 WhatsApp）。
    contact.quality = this.contactQualityOf(contact, account)
    this.refreshAccountContacts(state, input.accountId)
    return contact
  }

  /**
   * 按账户国家算一条联系人的质量。
   *
   * 抽成一个方法是因为调用点太多（写联系人、验邮箱、账户详情、可信度汇总），
   * 每处都手写 { country, standards } 迟早漏一处，漏掉的那处就按基准值算，
   * 同一个人在两个页面显示两个分数。
   */
  contactQualityOf(contact, account) {
    return assessContactQuality(contact, {
      country: (account && account.country) || (contact && contact.country) || '',
      standards: this.config.socialStandards,
    })
  }

  /**
   * 这个账户「先联系谁」的岗位序列，按主体性质选。
   *
   * 主体性质没判出来（unknown 或老账户没有这个字段）时按终端客户排：漏掉拍板人
   * 的代价比多问一句大，所以缺省按「直接买家」假设。这条与 role-engine 里
   * DEFAULT_ROLE_POLICY 的 unknown 一档同序，两处改要一起改。
   */
  rolePriorityFor(account) {
    const order = this.config.rolePolicy?.rolePriority || {}
    const nature = account?.entityNature
    if (nature && Array.isArray(order[nature]) && order[nature].length > 0) return order[nature]
    return order.unknown || order.terminal || []
  }

  /**
   * 给一批联系人算排序键。质量分在这里现算，不读存下来的 quality：
   * 公式改过之后旧值会误导排序，而排序是每次打开页面都要重算的事。
   */
  rankContacts(contacts, account) {
    const rolePriority = this.rolePriorityFor(account)
    return contacts.map((contact) => {
      const quality = contact.quality || this.contactQualityOf(contact, account)
      const ranked = contactRank(contact, {
        rolePriority,
        emailReady: quality.emailReady === true,
        reachReady: quality.reachReady === true,
        trustScore: quality.score,
      })
      return { ...contact, quality, rank: ranked.rank, rankBasis: ranked.basis, rankTag: ranked.priorityTag }
    }).sort((a, b) => a.rank - b.rank)
  }

  refreshAccountContacts(state, accountId) {
    const account = state.accounts[accountId]
    if (!account) return
    const contacts = Object.values(state.contacts).filter((c) => c.accountId === accountId)
    const breakdown = { personal: 0, role: 0, company: 0, unknown: 0 }
    let catchall = 0
    for (const contact of contacts) {
      for (const email of contact.emails || []) {
        if (breakdown[email.type] !== undefined) breakdown[email.type] += 1
        else breakdown.unknown += 1
        if (email.verifyStatus === 'catchall') catchall += 1
      }
    }
    const qualities = contacts.map((c) => this.contactQualityOf(c, account))
    account.contactSummary = {
      // 人名邮箱：唯一能问责、能跟进的一类
      personalEmailCount: breakdown.personal,
      // 其余全部归为"不是具体某个人"：角色邮箱、公司名邮箱、判不了的
      roleEmailCount: breakdown.role + breakdown.company + breakdown.unknown,
      total: contacts.length,
      // 通道要分开数。旧版只有一个"有联系方式"的 boolean，
      // 结果只有 WhatsApp 的人在评分卡里得 0 分，明明能触达却被当成没线索。
      whatsappCount: contacts.filter((c) => c.whatsapp).length,
      phoneCount: contacts.filter((c) => normalizePhones(c.phones).length > 0).length,
      linkedinCount: contacts.filter((c) => c.linkedin).length,
      socialCount: contacts.filter((c) => SOCIAL_FIELDS.some((k) => c[k])).length,
      // 两个独立的就绪口径：能发开发信 vs 能触达
      emailReadyCount: qualities.filter((q) => q.emailReady).length,
      reachReadyCount: qualities.filter((q) => q.reachReady).length,
      // 这一份汇总算于何时。导入时建的账户也带一个全零的 contactSummary，
      // 光凭「对象在不在」分不出「还没采联系人」和「采了，确实一个也没有」。
      // 评分里 reachability 靠这个字段判断它手上那份零值是不是真的结论。
      contactsCheckedAt: isoNow(),
      breakdown: { ...breakdown, catchall },
    }
    // 账户级决策人覆盖度：界面和 KPI 都用这个，不再各算各的。
    // 三态语义：hasDecisionMaker 为 true 才算「有拍板人」；
    // decisionMakerPending 为 true 说明有人「可能拍板但没确认」，两者都不是时要继续挖。
    const withTags = contacts.filter((c) => Array.isArray(c.functionTags) && c.functionTags.length > 0)
    account.tagCoverage = {}
    for (const tag of FUNCTION_TAGS) {
      account.tagCoverage[tag] = contacts.filter((c) => hasTag(c, tag)).length
    }
    account.hasDecisionMaker = contacts.some((c) => c.isDecisionMaker === true)
    account.decisionMakerPending = contacts.some((c) => c.isDecisionMaker === null)
    account.tagCount = withTags.length
  }

  /**
   * 重算账户的联系人汇总，修掉「汇总写着有 N 条、实际一条都没有」这类不一致。
   *
   * 为什么需要这个而不是放进 migrate：migrate 每次读盘都跑一遍，全库几百个账户
   * 的联系人要逐个重算质量分，等于每次调用都做一遍全量打分。这是一个一次性的
   * 修复动作，跑一次就够了，放在工具里由人决定什么时候跑。
   *
   * 为什么会不一致：12-23 那次联系人表重建把 ID 重新分配了，两条带 Zalo 的记录
   * 换了主人，10 个账户的汇总还留着重建前的数字。评分里的 reachability 靠这份
   * 汇总判断「采过没有」，不一致会直接影响分层。
   *
   * 只改派生字段（contactSummary / tagCoverage / hasDecisionMaker / tagCount），
   * 不动联系人本身、不动分数、不动分层——分数要变就单独重打分，两件事分开跑。
   */
  async repairContactSummary(accountIds) {
    const ids = Array.isArray(accountIds) ? accountIds.filter((x) => typeof x === 'string' && x) : null
    return this.store.mutate((state) => {
      const targets = ids && ids.length > 0
        ? ids.map((id) => state.accounts[id]).filter(Boolean)
        : Object.values(state.accounts)
      const repaired = []
      for (const account of targets) {
        const before = account.contactSummary || {}
        const actual = Object.values(state.contacts).filter((c) => c.accountId === account.id).length
        this.refreshAccountContacts(state, account.id)
        const after = account.contactSummary || {}
        // 只把真正变了的账户列出来，跑完全库时输出才不会几百行。
        const changed = ['total', 'personalEmailCount', 'roleEmailCount', 'whatsappCount',
          'phoneCount', 'linkedinCount', 'socialCount', 'emailReadyCount', 'reachReadyCount']
          .some((key) => (before[key] || 0) !== (after[key] || 0))
        if (!changed && Object.keys(before).length > 0) continue
        repaired.push({
          accountId: account.id,
          name: account.name,
          before: {
            total: before.total ?? null,
            emailReadyCount: before.emailReadyCount ?? null,
            reachReadyCount: before.reachReadyCount ?? null,
          },
          after: {
            total: after.total ?? null,
            emailReadyCount: after.emailReadyCount ?? null,
            reachReadyCount: after.reachReadyCount ?? null,
          },
          actualContacts: actual,
        })
      }
      return { checked: targets.length, repaired: repaired.length, accounts: repaired }
    })
  }

  /** 记录邮箱验证结果（本地语法/MX 或外部工具回填）。 */
  async updateEmailVerification(contactId, address, status) {
    return this.store.mutate((state) => {
      const contact = state.contacts[contactId]
      if (!contact) throw new Error(`联系人不存在：${contactId}`)
      const email = contact.emails.find((e) => e.address === String(address).toLowerCase())
      if (!email) throw new Error(`邮箱不存在：${address}`)
      email.verifyStatus = status
      email.verifiedAt = isoNow()
      // catchall 是验证结论，不是地址类型。早期实现会把 type 改写成 catchall，
      // 结果 owner@（人名可能是老板本人）被标成"全收"，人名邮箱统计就少算了一个。
      if (status === 'hard_bounce' || status === 'smtp_invalid') {
        // 退信/不通的地址留档但标记，不删除——删了就没人知道当初发过为什么失败
        email.deadAt = isoNow()
      }
      contact.quality = this.contactQualityOf(contact, state.accounts[contact.accountId])
      this.refreshAccountContacts(state, contact.accountId)
      return email
    })
  }

  // ---------- 触达（只记录，不发信、不追踪） ----------

  async recordTouch(input) {
    return this.store.mutate((state) => {
      if (!state.accounts[input.accountId]) throw new Error(`账户不存在：${input.accountId}`)
      const id = this.store.nextId('touch')
      const touch = {
        id,
        accountId: input.accountId,
        contactId: input.contactId || '',
        channel: input.channel || 'email',
        sequenceStep: input.sequenceStep ?? 1,
        sentAt: input.sentAt || isoNow(),
        templateVersion: input.templateVersion || '',
        deliveryStatus: input.deliveryStatus || 'unknown',
        openedAt: input.openedAt || null,
        repliedAt: input.repliedAt || null,
        replyClass: input.replyClass || '',
        source: input.source || 'manual',
      }
      state.touches[id] = touch
      return touch
    })
  }

  /**
   * 发信结果回收通道：本期只接受导入，不主动拉取。
   * mode='csv' 的 rows 由外部系统导出后传入。
   */
  async importSendResults(rows) {
    return this.store.mutate((state) => {
      const report = { matched: 0, unmatched: [], imported: 0 }
      for (const row of rows || []) {
        const account = Object.values(state.accounts).find(
          (a) => (row.domain && a.domain === normalizeDomain(row.domain))
            || (row.accountId && a.id === row.accountId),
        )
        if (!account) {
          report.unmatched.push(row)
          continue
        }
        const contact = row.email
          ? Object.values(state.contacts).find(
            (c) => c.accountId === account.id
              && c.emails.some((e) => e.address === String(row.email).toLowerCase()),
          )
          : null
        const id = this.store.nextId('touch')
        state.touches[id] = {
          id,
          accountId: account.id,
          contactId: contact?.id || '',
          channel: 'email',
          sequenceStep: row.sequenceStep ?? 1,
          sentAt: row.sentAt || isoNow(),
          templateVersion: row.templateVersion || '',
          deliveryStatus: row.deliveryStatus || 'unknown',
          openedAt: row.openedAt || null,
          repliedAt: row.repliedAt || null,
          replyClass: row.replyClass || '',
          source: 'import',
        }
        report.matched += 1
        report.imported += 1
      }
      return report
    })
  }

  // ---------- 看板与指标 ----------

  async dashboard(batchId) {
    const state = await this.store.read()
    const now = isoNow()
    const staleOverrides = this.config.staleness || {}
    const accounts = Object.values(state.accounts)
      .filter((a) => !batchId || a.batchId === batchId)

    // 联系能力要按联系人算，账户上只有一个计数。一次扫一遍建索引，
    // 不要每个账户再过滤一次联系人全表。
    const accountIds = new Set(accounts.map((a) => a.id))
    const contactsByAccount = new Map()
    for (const contact of Object.values(state.contacts)) {
      if (!accountIds.has(contact.accountId)) continue
      if (!contactsByAccount.has(contact.accountId)) contactsByAccount.set(contact.accountId, [])
      contactsByAccount.get(contact.accountId).push(contact)
    }

    const stages = {}
    for (const key of [...STAGES, STAGE_EXCLUDED]) {
      stages[key] = { key, label: STAGE_INFO[key].label, count: 0, staleCount: 0, avgDays: 0, _sum: 0 }
    }

    const rows = []
    for (const account of accounts) {
      const bucket = stages[account.stage] || stages[STAGE_EXCLUDED]
      const days = daysBetween(account.stageEnteredAt, now) ?? 0
      const stale = isStale(account, now, staleOverrides)
      const limit = STAGE_INFO[account.stage]?.staleAfterDays ?? null
      bucket.count += 1
      bucket._sum += days
      if (stale) bucket.staleCount += 1

      const personalEmails = account.contactSummary?.personalEmailCount || 0
      const roleEmails = account.contactSummary?.roleEmailCount || 0
      // 四层改造后，决策人不再是「有没有 economic_buyer 角色」，而是三态字段：
      // hasDecisionMaker=true 才算有拍板人；pending 表示有可能但没确认。
      const hasDecisionMaker = account.hasDecisionMaker === true
      const decisionMakerPending = account.decisionMakerPending === true

      const contacts = contactsByAccount.get(account.id) || []
      // 线索来源与发现时间都从证据链推，不另存字段：
      // 证据链是唯一记录「这条数据从哪来、什么时候来」的地方，另存会两边不一致。
      const evidence = (account.evidence || [])
        .filter((e) => e && e.at)
        .sort((a, b) => String(a.at).localeCompare(String(b.at)))
      const methods = [...new Set(evidence.map((e) => e.method).filter(Boolean))]
      const firstSeen = evidence[0]?.at || account.stageEnteredAt || null

      rows.push({
        id: account.id,
        name: account.name,
        domain: account.domain,
        country: account.country,
        // 城市还没采集：账户只有 country 与 address，address 目前全是空串。
        // 先返回空串让界面显示「城市未采集」，比编一个城市名可靠。
        city: account.city || '',
        stage: account.stage,
        stageLabel: STAGE_INFO[account.stage]?.label || account.stage,
        // 开发状态与 stage 是两根轴：前者是客户跟进进度，后者是数据加工进度。
        // migrate 已经补过默认值，这里再兜一次，防止运行中写入的新账户漏字段。
        devStatus: account.devStatus || 'new',
        devStatusLabel: DEV_STATUS_INFO[account.devStatus]?.label
          || DEV_STATUS_INFO.new.label,
        devStatusAt: account.devStatusAt || '',
        days,
        stale,
        staleLimit: limit,
        fitScore: account.fitScore ?? null,
        tier: account.tier || null,
        tierReason: account.tierReason || '',
        // 这一分按哪版评分卡算的。界面据此区分「按老版权重算的」与「刚重算过」，
        // 为 null 表示打分时还在配置文件兜底，属于兼容期的账。
        evaluatedWith: account.evaluatedWith
          ? {
            profileVersionId: account.evaluatedWith.profileVersionId || null,
            engineVersion: account.evaluatedWith.engineVersion || null,
            at: account.evaluatedWith.at || null,
          }
          : null,
        confidence: account.confidence ?? null,
        // 覆盖率与置信度是两个问题，不能互相替代：
        // 覆盖率说「画像有几个维度有据可查」，置信度说「手上的证据有多可信」。
        // 一家证据来源很硬但只覆盖两个维度的公司，覆盖率低、置信度高，两列一起看才读得出。
        coverage: account.coverage ?? null,
        nextAction: nextActionFor(account, { personalEmails, roleEmails, hasDecisionMaker, decisionMakerPending }),
        failReason: account.fitDetail?.blockedBy?.join(', ') || '',
        // 待补证：编码或描述没采回来，门槛判不了。这类账户的层级是真的，
        // 但材料齐了以后会变，所以要能和「已查清」的账户分开看。
        needsEvidence: account.fitDetail?.needsEvidence === true,
        personalEmails,
        roleEmails,
        hasDecisionMaker,
        decisionMakerPending,
        // 缺口：既没有确认的拍板人、也没有待确认的人，才算真缺口
        gap: !hasDecisionMaker && !decisionMakerPending,
        // 关键人档案列表用：能触达的方式、人头数、来源标签、首次出现时间，
        // 以及搜索要匹配的联系人姓名与职位（前端只做字符串包含，不下钻请求）
        capability: contactCapability(contacts),
        contactCount: contacts.length,
        contactNames: contacts
          .flatMap((c) => [c.name, c.title])
          .filter(Boolean),
        sources: methods.map((m) => SOURCE_LABEL[m] || m),
        firstSeen,
        // 域名复核要用的三个字段。清单页与筛选都读这里，不再为筛选单开一条请求：
        // 一次 /overview 已经把所有账户读出来了，再查一遍只是多一次往返。
        domainVerdict: account.domainStatus?.verdict || '',
        domainReviewed: account.domainStatus?.byHuman === true,
        // 与 domainReview 共用同一个判据，否则清单条数与看板计数会对不上。
        domainNeedsReview: domainReviewKindOf(account) !== '',
      })
    }

    const stageList = Object.values(stages).map((s) => {
      const { _sum, ...rest } = s
      return { ...rest, avgDays: s.count ? Math.round((_sum / s.count) * 10) / 10 : 0 }
    })

    return { stages: stageList, rows, total: accounts.length }
  }

  /** KPI：管理目标只告警，不阻断。 */
  async kpi(batchId) {
    const state = await this.store.read()
    const accounts = Object.values(state.accounts)
      .filter((a) => !batchId || a.batchId === batchId)
    const accountIds = new Set(accounts.map((a) => a.id))
    const contacts = Object.values(state.contacts).filter((c) => accountIds.has(c.accountId))
    const touches = Object.values(state.touches).filter((t) => accountIds.has(t.accountId))

    let personal = 0
    let role = 0
    let company = 0
    let unknown = 0
    let catchall = 0
    let verified = 0
    for (const contact of contacts) {
      for (const email of contact.emails || []) {
        if (email.type === 'personal') personal += 1
        else if (email.type === 'company') company += 1
        else if (email.type === 'unknown') unknown += 1
        else role += 1
        // catchall 是验证状态，单独计数，不占用类型轴
        if (email.verifyStatus === 'catchall') catchall += 1
        if (email.verifyStatus && email.verifyStatus !== 'unverified') verified += 1
      }
    }
    // 人名邮箱占比的分母是"所有邮箱"——包括判不了的，
    // 因为它们确实在名单里，只是不能当成人名邮箱用。
    const totalEmails = personal + role + company + unknown
    const hardBounce = touches.filter((t) => t.deliveryStatus === 'bounced_hard').length
    const sent = touches.filter((t) => t.sentAt).length
    const replied = touches.filter((t) => t.repliedAt).length

    const targets = this.config.targets || {}
    const metrics = {
      personalEmailRatio: totalEmails ? personal / totalEmails : 0,
      hardBounceRate: sent ? hardBounce / sent : 0,
      replyRate: sent ? replied / sent : 0,
    }
    const warnings = []
    if (metrics.personalEmailRatio < (targets.personalEmailRatio ?? 0)) {
      warnings.push(`人名邮箱占比 ${(metrics.personalEmailRatio * 100).toFixed(1)}% 低于目标 ${((targets.personalEmailRatio ?? 0) * 100).toFixed(0)}%`)
    }
    if (sent > 0 && metrics.hardBounceRate > (targets.hardBounceRate ?? 1)) {
      warnings.push(`硬退率 ${(metrics.hardBounceRate * 100).toFixed(2)}% 高于目标 ${((targets.hardBounceRate ?? 0) * 100).toFixed(1)}%`)
    }

    // 决策人覆盖：四层改造后按三态统计，不再按单一角色
    const decisionMakerCount = contacts.filter((c) => c.isDecisionMaker === true).length
    const decisionMakerPendingCount = contacts.filter((c) => c.isDecisionMaker === null).length
    const accountsWithDecisionMaker = accounts.filter((a) => a.hasDecisionMaker === true).length

    return {
      accounts: accounts.length,
      contacts: contacts.length,
      decisionMaker: {
        confirmed: decisionMakerCount,
        pending: decisionMakerPendingCount,
        accountsCovered: accountsWithDecisionMaker,
      },
      emails: { total: totalEmails, personal, role, company, catchall, unknown, verified },
      touches: { sent, replied, hardBounce },
      metrics,
      targets,
      warnings,
    }
  }

  /** Tab3：关键人档案卡 */
  async accountDetail(accountId) {
    const state = await this.store.read()
    const account = state.accounts[accountId]
    if (!account) throw new Error(`账户不存在：${accountId}`)
    const raw = Object.values(state.contacts).filter((c) => c.accountId === accountId)
    const touches = Object.values(state.touches).filter((t) => t.accountId === accountId)
    const logs = state.stageLogs.filter((l) => l.accountId === accountId)

    // 档案页要显示每个人的通道与分数，所以在这里补齐派生字段。
    // 分数每次按当前公式重算，不直接用存下来的 quality：公式改过之后旧值会误导。
    //
    // 顺带按「先联系谁」排好序再分组：档案页最上面的一行要能直接用来决定先打给谁，
    // 分组顺序按标签固定排列时，组内谁在前谁在后是随机的，看的人还得自己比。
    const contacts = this.rankContacts(raw.map((contact) => ({
      ...contact,
      phones: normalizePhones(contact.phones),
      socials: SOCIAL_FIELDS.filter((k) => contact[k]).map((k) => ({ channel: k, value: contact[k] })),
      // Viber 不在 SOCIAL_FIELDS 里，单独给一个字段：界面把它放进「其他通道」，
      // 不能混进 socials，否则会被当成有分量的社交通道展示。
      otherChannels: contact.viber ? [{ channel: 'viber', value: contact.viber }] : [],
      quality: this.contactQualityOf(contact, account),
    })), account)

    // 档案页按职能标签分组，不再按单一角色分组。
    // 一个人有多个标签时，会同时出现在多个分组里——这是刻意的：
    // 「Assistant Purchasing Manager」既该在采购组里，也该在前台窗口组里。
    const grouped = {}
    for (const tag of FUNCTION_TAGS) grouped[tag] = []
    grouped.noTag = []
    for (const contact of contacts) {
      const tags = Array.isArray(contact.functionTags) ? contact.functionTags : []
      if (tags.length === 0) { grouped.noTag.push(contact); continue }
      for (const tag of tags) (grouped[tag] || grouped.noTag).push(contact)
    }

    // 拍板人单独拎出来：档案页最上面就是要回答「有没有找到拍板的人」
    const decisionMakers = contacts.filter((c) => c.isDecisionMaker === true)
    const decisionMakerPendingContacts = contacts.filter((c) => c.isDecisionMaker === null)

    return {
      account,
      // 覆盖率：画像有几个维度有据可查。null 表示还没算过，不表示覆盖 0%。
      coverage: account.coverage ?? null,
      // 评估历史最多 5 条，新的在后。老账户没有这个字段，按空数组读。
      evalHistory: Array.isArray(account.evalHistory) ? account.evalHistory : [],
      // 缺哪个维度、为什么缺。存在 fitDetail 里，档案页直接透传，不另存一份。
      unknownDims: account.fitDetail?.unknownDims || [],
      contacts,
      touches,
      stageLogs: logs,
      grouped,
      decisionMakers,
      decisionMakerPendingContacts,
      // 排序依据：界面要能解释「为什么这个人排在前面」，否则顺序看起来是随机的。
      entityNature: account.entityNature || 'unknown',
      rolePriority: this.rolePriorityFor(account),
    }
  }

  /** Tab2：评分卡视图。不同产品线的账户用各自阈值，所以分层规则按线分别给出。 */
  async scorecard(batchId) {
    const state = await this.store.read()
    const accounts = Object.values(state.accounts)
      .filter((a) => (!batchId || a.batchId === batchId) && a.fitDetail)
      .sort((a, b) => (b.fitScore || 0) - (a.fitScore || 0))
    // 四池。未知 tier 归 D，避免脏数据造成空池。
    const pools = { A: [], B: [], C: [], D: [] }
    for (const account of accounts) (pools[account.tier] || pools.D).push(account)

    // 按产品线分别统计，便于界面上看清「哪些是 SSD 的、哪些是 RDIMM 的」
    const byLine = {}
    // 覆盖率的均值单独累加，不挂在 bucket 上：bucket 整个返回给界面，
    // 混进 _sum/_count 这类中间量，前端就得开始过滤私有字段。
    // 分母只算有 coverage 的账户：本字段上线前打的账户没有这个值，
    // 把它们当 0 计入会把整条线的均值拉低，读起来像「这条线普遍没依据」。
    const coverageAcc = {}
    for (const account of accounts) {
      const key = account.productLine || '(未指定)'
      const bucket = byLine[key] || (byLine[key] = { total: 0, A: 0, B: 0, C: 0, D: 0, pending: 0, needsEvidence: 0 })
      bucket.total += 1
      bucket[account.tier] = (bucket[account.tier] || 0) + 1
      if (account.fitDetail?.pendingProductionReview) bucket.pending += 1
      if (account.fitDetail?.needsEvidence === true) bucket.needsEvidence += 1
      if (typeof account.coverage === 'number') {
        const acc = coverageAcc[key] || (coverageAcc[key] = { sum: 0, count: 0 })
        acc.sum += account.coverage
        acc.count += 1
      }
    }

    // 这条线的账户是不是普遍靠兜底分堆起来的：均值越低，越多的分数来自
    // 缺失维度按中性计的兜底值。没有可算的账户时给 null，不给 0——
    // 0 会被读成「覆盖率 0%」，那是另一个结论。
    for (const [key, bucket] of Object.entries(byLine)) {
      const acc = coverageAcc[key]
      bucket.avgCoverage = acc && acc.count > 0
        ? Math.round((acc.sum / acc.count) * 100) / 100
        : null
    }

    const rules = {}
    for (const [key, bucket] of Object.entries(byLine)) {
      // 规则文案要与实际打分用的卡一致：有发布版本时用版本快照的阈值，
      // 否则界面会显示「A ≥ 75」而账户实际是按版本里的 80 分层的。
      const template = resolveScorecard(state, this.config, key)
      const t = template?.tierThresholds || this.config.scoring.tierThresholds
      const gateText = (template?.doubleGate || [])
        .map((g) => `${g.label} ≥ ${g.min}`)
        .join(' 且 ')
      const published = this.publishedVersionOf(state, key)
      rules[key] = {
        label: this.config.productLines?.[key]?.label || key,
        A: `画像分 ≥ ${t.A}${gateText ? ` 且 ${gateText}` : ''} 且生产属性已核`,
        B: `${t.B}–${t.A - 1}，或 ≥ ${t.A} 但双门槛未过或生产属性待核${bucket.pending > 0 ? `（含 ${bucket.pending} 家待核）` : ''}`,
        C: `${t.C}–${t.B - 1}（观察，等新信号）`,
        D: `画像分 < ${t.C}，或任一硬门槛判定不合格（不投入深挖）`,
        pending: bucket.pending,
        // 待补证与待核是两件事：待核是生产属性要人去核，待补证是编码或描述还没采回来。
        // 分开报，否则「补材料」和「打电话核实」会混成同一个动作。
        needsEvidence: bucket.needsEvidence,
        // 这一版面规则出自哪一版。为空表示还在用配置文件兜底，界面上要提示。
        profileVersionId: published?.id || null,
        total: bucket.total,
        // 同一条线的平均覆盖率，与 byLine[key].avgCoverage 同源同值。
        // 规则版面要能回答「这条线的高分是不是普遍靠兜底分堆起来的」，
        // 只看阈值与总分答不了这个问题。
        avgCoverage: bucket.avgCoverage ?? null,
      }
    }

    return {
      pools,
      counts: {
        A: pools.A.length, B: pools.B.length, C: pools.C.length, D: pools.D.length,
      },
      total: accounts.length,
      byLine,
      rules,
    }
  }

  /**
   * 取某条线当前生效版本，供展示用；读不到或数据非法时返回 null。
   *
   * 和 profile.js 的 publishedOf 的区别是这里不抛：界面上少显示一个版本号，
   * 总好过整张评分卡页签打不开。写路径（发布、打分）仍然走 publishedOf，
   * 那里遇到两条 published 必须停下来。
   */
  publishedVersionOf(state, lineKey) {
    const list = state?.profileVersions?.[lineKey]
    if (!Array.isArray(list)) return null
    try {
      return publishedOf(list)
    } catch {
      return null
    }
  }

  // ---------- S4 深挖：渠道与关键人可信度 ----------

  /**
   * 关键人深挖的渠道清单与各渠道能拿到什么。
   * 这是**策略数据**，不是实现——实际抓取在后续版本接入。
   * 放进插件是为了让界面和 Agent 都能回答"这个人的联系方式还能从哪补"。
   */
  contactChannels() {
    return {
      channels: CONTACT_CHANNELS.map((c) => ({ ...c })),
      // 通道（不是渠道）：找到人之后用什么方式联系他。渠道回答"从哪找到"，
      // 通道回答"怎么联系"，两个清单分开，界面上也是两组。
      reachChannels: REACH_CHANNELS.map((c) => ({ ...c })),
      // 各国标准社交通道。界面据此把「本国主流」标出来，并知道某个
      // 通道在本国该按 0.7 还是按 0.55 算。
      socialStandards: { ...this.config.socialStandards },
      // 不算分的通道：抽到了、能记、能展示，但不计权。
      // 单独列出来是为了让界面能解释「为什么 Viber 有值但分数没变」。
      recordOnlyChannels: [
        { key: 'viber', label: 'Viber', note: '越南与东欧常用，先记录，暂不计权' },
      ],
      // 每个渠道适合补哪类职能的人
      tagFit: {
        decision: ['official_site', 'linkedin_person', 'trade_show'],
        purchasing: ['linkedin_person', 'linkedin_company', 'trade_show', 'enrichment_api'],
        technical: ['linkedin_company', 'linkedin_person', 'official_site'],
        user_dept: ['linkedin_company', 'official_site', 'google_search'],
        company_window: ['official_site', 'google_search'],
      },
      // 顺序 = 瀑布顺序：前一个拿不到才降级到下一个
      waterfall: ['official_site', 'linkedin_person', 'linkedin_company', 'trade_show', 'enrichment_api', 'google_search'],
    }
  }

  /** 一个账户的关键人可信度汇总：每个人一条，外加账户级标签覆盖度。 */
  async contactQuality(accountId) {
    const state = await this.store.read()
    const account = state.accounts[accountId]
    if (!account) throw new Error(`账户不存在：${accountId}`)
    const contacts = Object.values(state.contacts).filter((c) => c.accountId === accountId)

    const rows = contacts.map((c) => ({
      id: c.id,
      name: c.name || '',
      title: c.title || '',
      functionTags: Array.isArray(c.functionTags) ? c.functionTags : [],
      tagBasis: c.tagBasis || '',
      isDecisionMaker: c.isDecisionMaker === undefined ? null : c.isDecisionMaker,
      decisionMakerBasis: c.decisionMakerBasis || '',
      decisionMakerVerifiedBy: c.decisionMakerVerifiedBy || '',
      relationship: c.relationship || 'untouched',
      // 每次按当前公式重算，不用存下来的 quality：公式改过之后旧值会误导
      quality: this.contactQualityOf(c, account),
      whatsapp: c.whatsapp || '',
      linkedin: c.linkedin || '',
      phones: normalizePhones(c.phones),
      socials: SOCIAL_FIELDS.filter((k) => c[k]).map((k) => ({ channel: k, value: c[k] })),
      // 只记录不计权的通道，界面放「其他通道」里
      otherChannels: c.viber ? [{ channel: 'viber', value: c.viber }] : [],
      emails: (c.emails || []).map((e) => ({
        address: e.address,
        type: e.type,
        verifyStatus: e.verifyStatus,
        channel: e.channel,
        channelTrust: channelTrust(e.channel),
      })),
    })).sort((a, b) => b.quality.score - a.quality.score)

    const coverage = account.tagCoverage || {}
    const hasDecisionMaker = account.hasDecisionMaker === true
    const decisionMakerPending = account.decisionMakerPending === true

    // 就绪 = 有确认的拍板人，且这个拍板人可以发开发信。
    // 只看分数不够：分数高但邮箱未验证的人，发开发信当天就退信。
    const confirmed = rows.filter((r) => r.isDecisionMaker === true)
    const ready = confirmed.some((r) => r.quality.emailReady)
    // 缺邮箱单独报：这类账户不用回去重挖人，先走 WhatsApp/电话，同时补邮箱
    const missingEmail = confirmed.some((r) => r.quality.reachReady && !r.quality.emailReady)

    return {
      accountId,
      accountName: account.name,
      rows,
      coverage,
      hasDecisionMaker,
      decisionMakerPending,
      ready,
      missingEmail,
      gaps: [
        !hasDecisionMaker && !decisionMakerPending ? '缺拍板人，当前只有经办或窗口岗' : '',
        !hasDecisionMaker && decisionMakerPending ? '有人可能拍板但未确认，需核实职级' : '',
        !hasDecisionMaker ? '缺拍板人' : '',
        missingEmail ? '已有拍板人但缺邮箱，可先走 WhatsApp/电话触达，同时补邮箱' : '',
        !rows.some((r) => r.quality.reachReady) ? '没有任何可触达通道' : '',
      ].filter(Boolean),
    }
  }

  /**
   * 规则手册：把从素材学到的每条注意事项连同"它属于哪种规则"一起返回。
   *
   * 为什么要这样分类：素材里有些注意事项是慧思站点的固有行为（改版才会失效），
   * 有些是**当时 agent 工具能力不足时的变通约束**（工具升级后可能该删）。
   * 现在没法判断哪条能删，所以全部保留，但每条都标了 category / obsoleteIf / suspect，
   * 跑过几轮真实数据后可以按 suspect 逐条验证并清理。
   */
  async rulebook(options = {}) {
    const categories = options.category
      ? RULES.filter((r) => r.category === options.category)
      : RULES
    return {
      stats: ruleStats(),
      rules: categories,
      suspicious: suspectRules(),
    }
  }

  // ---------- 操作台 ----------
  //
  // 归档只给批次打一个时间戳，不动账户、不动 account.batchId、不动任何统计。
  //
  // 归档不变量：dashboard / kpi / scoreBatch / scorecard / crawlStatus / importRows /
  // cleanBatch / createCrawlPlan 一律不加归档过滤。归档是整理动作，不是权限控制；
  // 账户已有 excluded 状态，再叠一层"看不见"的机制，排查数据时两套隐藏规则会混在一起，
  // 说不清一条账户到底是被排除还是被归档盖住了。已归档批次仍可被 batchId 显式查询，
  // 仍计入全量统计。

  /** 操作台下拉选项：一次读全，值统一是 [{value,label}]。 */
  async operationContext() {
    const state = await this.store.read()
    const batches = Object.values(state.batches || {})
    const lineOptions = Object.entries(this.config.productLines || {})
      .map(([key, line]) => ({ value: key, label: line?.label || key }))

    const toBatchOption = (batch) => ({
      value: batch.id,
      label: `${batch.id} · ${batch.name || ''}`,
    })

    // 已排除的账户也进下拉，并在标签上标出来。
    // 早先这里把 excluded 过滤掉了，可是 advanceStage 允许 excluded → S2 复活，
    // 一过滤就等于界面上把复活这条路堵死，只能靠工具端或手改 state。
    // 排除是打标记不删数据，那就得留一个能把它捞回来的入口。
    const accounts = Object.values(state.accounts || {})
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map((account) => ({
        value: account.id,
        label: account.stage === STAGE_EXCLUDED
          ? `${account.id} · ${account.name || ''}（${STAGE_INFO[STAGE_EXCLUDED]?.label || '已排除'}）`
          : `${account.id} · ${account.name || ''}`,
      }))

    return {
      productLines: lineOptions,
      batches: batches.filter((batch) => !batch.archivedAt).map(toBatchOption),
      archivedBatches: batches.filter((batch) => Boolean(batch.archivedAt)).map(toBatchOption),
      accounts,
      stages: [...STAGES, STAGE_EXCLUDED].map((key) => ({
        value: key,
        label: STAGE_INFO[key]?.label || key,
      })),
      verifyStatuses: VERIFY_STATUSES.map((key) => ({ value: key, label: key })),
      functionTags: FUNCTION_TAGS.map((key) => ({
        value: key,
        label: FUNCTION_TAG_INFO[key]?.label || key,
      })),
      relationships: RELATIONSHIPS.map((key) => ({
        value: key,
        label: RELATIONSHIP_INFO[key]?.label || key,
      })),
      deliveryStatuses: DELIVERY_STATUSES.map((key) => ({ value: key, label: key })),
      // 客户开发状态：给操作台上那条写操作与界面下拉用，标签走中文叫法。
      devStatuses: DEV_STATUSES.map((key) => ({
        value: key,
        label: DEV_STATUS_INFO[key]?.label || key,
      })),
      channels: CHANNELS.map((key) => ({ value: key, label: key })),
      emailTypes: EMAIL_TYPES.map((key) => ({ value: key, label: key })),
    }
  }

  /** 归档批次。已归档的再归档不改时间戳，返回 changed:false。 */
  async archiveBatch(batchId, note) {
    return this.store.mutate((state) => {
      const batch = state.batches[batchId]
      if (!batch) throw new Error(`批次不存在：${batchId}`)
      const accounts = Object.values(state.accounts)
        .filter((account) => account.batchId === batchId).length
      const changed = !batch.archivedAt
      if (changed) {
        batch.archivedAt = isoNow()
        batch.archiveNote = String(note || '')
      }
      return {
        batchId,
        archivedAt: batch.archivedAt,
        note: batch.archiveNote || '',
        accounts,
        changed,
      }
    })
  }

  /** 恢复批次。未归档的再恢复不写盘，返回 changed:false。 */
  async unarchiveBatch(batchId) {
    return this.store.mutate((state) => {
      const batch = state.batches[batchId]
      if (!batch) throw new Error(`批次不存在：${batchId}`)
      const accounts = Object.values(state.accounts)
        .filter((account) => account.batchId === batchId).length
      const changed = Boolean(batch.archivedAt)
      if (changed) {
        batch.archivedAt = null
        batch.archiveNote = ''
      }
      return {
        batchId,
        archivedAt: batch.archivedAt || null,
        note: batch.archiveNote || '',
        accounts,
        changed,
      }
    })
  }

  // ---------- 批次与会话的绑定 ----------

  /**
   * 把一条会话绑到一个批次。
   *
   * 一条会话只服务一个批次：绑到新批次时，先把它从旧批次上摘掉。
   * 否则反查（batchOfSession）会出现两个批次都指向同一条会话，
   * 系统提示不知道该报哪个批次的数字。
   */
  async bindSessionToBatch(batchId, sessionId) {
    const sid = String(sessionId || '').trim()
    if (!sid) throw new Error('缺少 sessionId')
    return this.store.mutate((state) => {
      const batch = state.batches[batchId]
      if (!batch) throw new Error(`批次不存在：${batchId}`)
      const previous = batch.sessionId || null
      const changed = previous !== sid
      // 摘掉别的批次对这条会话的占用。正常只有 0 个或 1 个，循环覆盖全部是为了兜脏数据。
      const released = []
      for (const other of Object.values(state.batches)) {
        if (other.id === batchId) continue
        if (other.sessionId !== sid) continue
        other.sessionId = null
        other.sessionBoundAt = null
        released.push(other.id)
      }
      if (changed) {
        batch.sessionId = sid
        batch.sessionBoundAt = isoNow()
      }
      return {
        batchId,
        sessionId: batch.sessionId,
        sessionBoundAt: batch.sessionBoundAt,
        previous,
        released,
        changed,
      }
    })
  }

  /** 解除批次的会话绑定。本来就没绑定时不写盘，返回 changed:false。 */
  async unbindSession(batchId) {
    return this.store.mutate((state) => {
      const batch = state.batches[batchId]
      if (!batch) throw new Error(`批次不存在：${batchId}`)
      const previous = batch.sessionId || null
      const changed = Boolean(previous)
      if (changed) {
        batch.sessionId = null
        batch.sessionBoundAt = null
      }
      return { batchId, previous, changed }
    })
  }

  /**
   * 按会话反查批次，同步版。系统提示每次模型调用都要算一遍，用异步版本会把
   * 提示组装拖进存储队列；这里直接读内存里那份 state。
   *
   * 返回 null 有两种情况：还没读过盘，或者确实没绑定。对提示来说两者一样，
   * 都是「不注入」。
   */
  batchOfSessionSync(sessionId) {
    const sid = String(sessionId || '').trim()
    if (!sid) return null
    const state = this.store.peek()
    if (!state || !state.batches) return null
    const batch = Object.values(state.batches).find((item) => item.sessionId === sid)
    if (!batch) return null
    let accountCount = 0
    for (const account of Object.values(state.accounts || {})) {
      if (account && account.batchId === batch.id) accountCount += 1
    }
    return {
      id: batch.id,
      name: batch.name,
      productLine: batch.productLine,
      country: batch.country || '',
      hsCodes: Array.isArray(batch.hsCodes) ? batch.hsCodes : [],
      windowFrom: batch.windowFrom || '',
      windowTo: batch.windowTo || '',
      archived: Boolean(batch.archivedAt),
      sessionId: batch.sessionId,
      sessionBoundAt: batch.sessionBoundAt || null,
      accountCount,
    }
  }

  /**
   * 按会话反查批次。系统提示每轮都要问一次，走只读路径，不产生写盘。
   * 返回的批次带账户数与未归档标记，够作业说明直接成文。
   */
  async batchOfSession(sessionId) {
    const sid = String(sessionId || '').trim()
    if (!sid) return null
    const state = await this.store.read()
    const batch = Object.values(state.batches).find((item) => item.sessionId === sid)
    if (!batch) return null
    const accounts = Object.values(state.accounts).filter((account) => account.batchId === batch.id)
    return {
      id: batch.id,
      name: batch.name,
      productLine: batch.productLine,
      country: batch.country || '',
      hsCodes: Array.isArray(batch.hsCodes) ? batch.hsCodes : [],
      windowFrom: batch.windowFrom || '',
      windowTo: batch.windowTo || '',
      archived: Boolean(batch.archivedAt),
      sessionId: batch.sessionId,
      sessionBoundAt: batch.sessionBoundAt || null,
      accountCount: accounts.length,
    }
  }

  /**
   * 按批次 id 取作业说明要用的摘要，未绑定时也能算（面板的「作业说明」预览用）。
   * 与 batchOfSession 返回同一形状，只是查的方向不同。
   */
  async batchSummary(batchId) {
    const state = await this.store.read()
    const batch = state.batches[batchId]
    if (!batch) return null
    const accounts = Object.values(state.accounts).filter((account) => account.batchId === batch.id)
    return {
      id: batch.id,
      name: batch.name,
      productLine: batch.productLine,
      country: batch.country || '',
      hsCodes: Array.isArray(batch.hsCodes) ? batch.hsCodes : [],
      windowFrom: batch.windowFrom || '',
      windowTo: batch.windowTo || '',
      archived: Boolean(batch.archivedAt),
      sessionId: batch.sessionId || null,
      sessionBoundAt: batch.sessionBoundAt || null,
      accountCount: accounts.length,
    }
  }

  /** 产品线清单与评分卡摘要：回答"换产品线评分标准会怎么变"。 */
  async productLineCards() {
    return {
      active: this.config.activeProductLine,
      lines: this.productLines(),
    }
  }

  // ---------- S1 采集：拆窗、探测、断点续跑 ----------

  /**
   * 新建采集计划。默认从批次里的国家/编码/时间窗取，也允许显式覆盖。
   * 计划直接存在批次上（batch.crawl），一个批次一份。
   */
  async createCrawlPlan(batchId, options = {}) {
    return this.store.mutate((state) => {
      const batch = state.batches[batchId]
      if (!batch) throw new Error(`批次不存在：${batchId}`)
      const plan = createCrawlPlan({
        country: options.country || batch.country,
        hsCodes: options.hsCodes && options.hsCodes.length ? options.hsCodes : batch.hsCodes,
        windowFrom: options.windowFrom || batch.windowFrom,
        windowTo: options.windowTo || batch.windowTo,
        hardCap: options.hardCap ?? this.config?.crawl?.hardCap,
        note: options.note,
      })
      if (!plan.windows[0].from || !plan.windows[0].to) {
        throw new Error('采集计划缺少时间窗：请给 windowFrom 与 windowTo')
      }
      batch.crawl = plan
      return { batchId, plan, summary: summarizePlan(plan) }
    })
  }

  /** 上报某个窗口的探测结果；插件判断未触顶、拆窗，还是宣告拆到底。 */
  async recordProbe(batchId, windowId, probe) {
    return this.store.mutate((state) => {
      const batch = state.batches[batchId]
      if (!batch?.crawl) throw new Error(`批次 ${batchId} 还没有采集计划`)
      const outcome = recordProbe(batch.crawl, windowId, probe || {})
      batch.crawl = outcome.plan
      return {
        batchId,
        action: outcome.action,
        window: outcome.window,
        children: outcome.children || null,
        advice: outcome.advice || null,
        summary: summarizePlan(batch.crawl),
      }
    })
  }

  /** 上报翻页进度（断点续跑 + 三判据自证）。 */
  async recordCrawlPage(batchId, windowId, payload) {
    return this.store.mutate((state) => {
      const batch = state.batches[batchId]
      if (!batch?.crawl) throw new Error(`批次 ${batchId} 还没有采集计划`)
      batch.crawl = recordPage(batch.crawl, windowId, payload || {})
      const window = batch.crawl.windows.find((w) => w.id === windowId)
      return {
        batchId,
        pageCheck: window?.lastPageCheck || null,
        pageCursor: window?.pageCursor ?? null,
        rowsImported: window?.rowsImported ?? 0,
        summary: summarizePlan(batch.crawl),
      }
    })
  }

  /** 读采集进度与"下一个该探哪个窗口"。 */
  async crawlStatus(batchId) {
    const state = await this.store.read()
    const batch = state.batches[batchId]
    if (!batch) throw new Error(`批次不存在：${batchId}`)
    if (!batch.crawl) return { batchId, plan: null, summary: null, next: null }
    const summary = summarizePlan(batch.crawl)
    const pending = nextPendingWindow(batch.crawl)
    return {
      batchId,
      plan: batch.crawl,
      summary,
      next: pending ? crawlInstruction(batch.crawl, pending) : null,
    }
  }

  // ---------- 评分卡编辑（方案 B） ----------

  /**
   * 某条产品线当前生效的评分卡，供编辑界面拉初始值。
   *
   * 「生效」指已发布版本，没有版本才退回配置文件。同时回传有没有未发布的
   * 草稿：界面上要能看出「我已经改过但还没生效」，否则改完不发布会以为没保存上。
   */
  async getScorecardDraft(lineKey) {
    const state = await this.store.read()
    const template = resolveScorecard(state, this.config, lineKey)
    if (!template) throw new Error(`产品线 ${lineKey} 没有评分卡`)
    const published = this.publishedVersionOf(state, lineKey)
    const draft = latestDraft(this.versionsOf(state, lineKey))
    return {
      productLine: lineKey,
      label: this.config.productLines?.[lineKey]?.label || lineKey,
      tierThresholds: template.tierThresholds,
      dimensions: template.dimensions.map((d) => ({ key: d.key, label: d.label, max: d.max, rule: d.rule })),
      // unknownPolicy 一起回传：门槛三态之后它是评分卡的一部分，
      // 不给出来界面就无从解释「为什么这家缺编码没落 D」。
      gates: template.gates.map((g) => ({
        id: g.id,
        label: g.label,
        rule: g.rule || (g.manual ? 'manual' : ''),
        manual: Boolean(g.manual),
        unknownPolicy: g.unknownPolicy || null,
        // 这道门槛的 unknownPolicy 配了有没有作用。界面据此把不可配的行标灰，
        // 而不是让用户选完保存时才被校验拒掉。
        policyEditable: gateSupportsUnknownPolicy(g),
      })),
      // 当前生效版本。为 null 时界面要提示「配置文件兜底，这一版没有版本号」。
      profileVersionId: published?.id || null,
      engineVersion: ENGINE_VERSION,
      publishedAt: published?.publishedAt || null,
      // 词表一起回传：它决定 G2 与 G3，界面上必须能改、也必须能看出当前用的是哪份。
      // 存在版本里还是配置文件里，由 dictionariesFromVersion 标出来。
      dictionaries: resolveLineDictionaries(state, this.config, lineKey),
      dictionariesFromVersion: Boolean(published?.dictionaries),
      // 关键人策略随草稿一起给，只读。它解释「档案页的联系人为什么按这个顺序排」，
      // 不给的话用户看到采购排在老板前面，会以为排序是随机的。
      // 不分产品线：rolePolicy 现在只有顶层一份，产品线覆盖这一轮不做。
      rolePolicy: {
        rolePriority: this.config.rolePolicy?.rolePriority || {},
        // 五态从 production.js 取，不在这里另抄一份：两处各写一份枚举，
        // 加一态时漏改一处，界面上的表格就少一行。
        entityNatures: [...ENTITY_NATURES],
      },
      // 未发布的草稿：有就说明上次改完没发布。
      pendingDraft: draft
        ? { id: draft.id, seq: draft.seq, createdAt: draft.createdAt, note: draft.note || '' }
        : null,
      // 可选的策略值，界面不用自己写死一份枚举
      unknownPolicies: [...UNKNOWN_POLICIES],
      editable: {
        // 门槛规则本身不能在界面改（换门槛等于换产品逻辑），
        // 门槛的 unknown 策略可以，它属于口径参数，不动「判什么」。
        dimensions: true,
        tierThresholds: true,
        gateRules: false,
        gatePolicies: true,
      },
    }
  }

  /** 某条线的版本数组。读侧容错：形状不对当没有版本，不让界面打不开。 */
  versionsOf(state, lineKey) {
    const list = state?.profileVersions?.[lineKey]
    return Array.isArray(list) ? list : []
  }

  /**
   * 预览改动后的效果：不落盘，用候选评分卡重算这条线所有已打分的账户，
   * 返回分层变化。让用户先看到"改了会怎样"再决定是否保存。
   *
   * 基准是当前生效版本（或配置文件兜底），结果里带上基准版本 id：
   * 不给的话「这次预览比的是哪一版」说不清，两个版本各预览一次数字无法对照。
   */
  async previewScorecard(lineKey, patch) {
    const state = await this.store.read()
    const current = resolveScorecard(state, this.config, lineKey)
    if (!current) throw new Error(`产品线 ${lineKey} 没有评分卡`)
    const built = buildPatchedScorecard(current, patch)
    if (built.errors.length > 0) return { errors: built.errors }

    const baseVersionId = resolveVersionId(state, this.config, lineKey)
    // 预览用的词表也要是候选值：只算权重不算词表的话，同时改了品类词的预览
    // 会显示「一家都没动」，用户按这个结论存草稿，发布后分层却变了。
    const currentDicts = resolveLineDictionaries(state, this.config, lineKey)
    const builtDicts = buildPatchedDictionaries(currentDicts, patch.dictionaries || {})
    if (builtDicts.errors.length > 0) return { errors: builtDicts.errors }
    const dicts = builtDicts.dictionaries
    const scoring = {
      tierThresholds: built.template.tierThresholds,
      confidenceFloor: this.config.scoring.confidenceFloor,
    }

    const before = { A: 0, B: 0, C: 0, D: 0 }
    const after = { A: 0, B: 0, C: 0, D: 0 }
    const moved = []
    let scored = 0

    for (const account of Object.values(state.accounts)) {
      const key = account.productLine || this.config.activeProductLine
      if (key !== lineKey) continue
      // 同 scoreBatch：把账户原样交给引擎，简介才能参与判定。
      const result = scoreAccount(account, { template: built.template, dictionaries: dicts, scoring })
      after[result.tier] += 1
      if (account.tier) before[account.tier] += 1
      if (account.tier !== result.tier) {
        moved.push({
          accountId: account.id,
          name: account.name,
          from: account.tier,
          to: result.tier,
          fromScore: account.fitScore ?? null,
          toScore: result.score,
        })
      }
      scored += 1
    }

    return {
      errors: [],
      productLine: lineKey,
      // 对比基准：这一轮预览是拿哪一版当参照算出来的变化
      baseVersionId,
      scored,
      candidate: {
        tierThresholds: built.template.tierThresholds,
        dimensions: built.template.dimensions.map((d) => ({ key: d.key, label: d.label, max: d.max })),
        totalMax: built.template.dimensions.reduce((s, d) => s + d.max, 0),
        // 门槛策略也是候选卡的一部分：只回维度的话，改了 unknownPolicy 的预览
        // 看起来和没改一样，用户没法确认自己那一下改到哪去了。
        gates: (built.template.gates || []).map((g) => ({
          id: g.id, label: g.label, unknownPolicy: g.unknownPolicy || null,
        })),
        // 词表也回传：改词表同样会改分层，预览结果必须能对上「按哪份词表算的」。
        dictionaries: dicts,
      },
      dictionaryWarnings: builtDicts.warnings,
      before,
      after,
      moved,
    }
  }

  /**
   * 切换当前产品线。只改 config.activeProductLine 一处，账户已按各自 productLine 记着线，
   * 不回写账户。落盘走 Host 提供的回调，没有回调时报错而不是假装成功。
   *
   * 不重算账户分层：已有账户的 fitScore 是按各自产品线算出来的，换当前产品线
   * 只影响新批次的默认线和几处兜底取值，不该动旧账户的分层。
   * @param {string} lineKey
   * @returns {Promise<{productLine: string, previous: string, changed: boolean, lines: object[]}>}
   */
  async setActiveProductLine(lineKey) {
    const key = String(lineKey || '').trim()
    if (!key) {
      const error = new Error('缺少 productLine')
      error.status = 400
      throw error
    }
    if (!this.config.productLines?.[key]) {
      const error = new Error(`未知产品线：${key}`)
      error.status = 400
      throw error
    }

    const previous = this.config.activeProductLine
    const changed = previous !== key
    // 重复选同一条线不写配置文件，也不碰内存。
    if (!changed) return { productLine: key, previous, changed, lines: this.productLines() }

    if (!this.activeLineSaver) {
      throw new Error('当前环境不支持保存配置（未接入 configEditor）')
    }

    // 顺序不能反：先落盘成功再改内存。落盘失败时内存里不能留一个和文件不一致的值。
    await this.activeLineSaver({ productLine: key })
    this.config.activeProductLine = key

    // active 由 productLines() 按新配置算，所以必须在改完内存之后取。
    return { productLine: key, previous, changed, lines: this.productLines() }
  }

  /**
   * 保存评分卡改动 → 存成草稿，不生效。
   *
   * 为什么不让保存直接生效：改了权重立刻重算全库，改错的代价是整库层级被覆盖
   * 一遍，而 tierHistory 只留理由文案、没留当时的卡，事后想解释为什么掉层都做不到。
   * 存成草稿之后，改权重变成可以反悔的事：先预览看影响，满意再发布。
   *
   * 旧行为（直接落配置并重算）挪到 publishProfileVersion 里。
   */
  async saveScorecard(lineKey, patch) {
    const state = await this.store.read()
    const current = resolveScorecard(state, this.config, lineKey)
    if (!current) throw new Error(`产品线 ${lineKey} 没有评分卡`)
    const built = buildPatchedScorecard(current, patch)
    if (built.errors.length > 0) {
      const error = new Error(built.errors.join('；'))
      error.status = 400
      throw error
    }

    // 词典与权重同一份草稿。patch 没带 dictionaries 时，把当前生效的那份词表
    // 原样存进这一版：留 null 会让这一版退回 config，「只改权重的版本顺手把
    // 词表版本丢了」，之后发布它，词表就悄悄变成配置文件里的现值。
    const currentDicts = resolveLineDictionaries(state, this.config, lineKey)
    const builtDicts = buildPatchedDictionaries(currentDicts, patch.dictionaries || {})
    if (builtDicts.errors.length > 0) {
      const error = new Error(builtDicts.errors.join('；'))
      error.status = 400
      throw error
    }

    const now = isoNow()
    const saved = await this.store.mutate((draftState) => {
      this.applyLegacyVersions(draftState)
      const list = this.versionsOf(draftState, lineKey)
      const version = makeVersion({
        lineKey,
        seq: nextSeq(list),
        scorecard: built.template,
        dictionaries: builtDicts.dictionaries,
        status: 'draft',
        origin: 'created',
        note: patch.dictionaries ? '由评分卡微调保存（含词典）' : '由评分卡微调保存',
        at: now,
      })
      draftState.profileVersions[lineKey] = [...list, version]
      return { id: version.id, seq: version.seq, createdAt: version.createdAt }
    })

    // 明说没生效：界面拿这个字段提示，用户才不会以为分数已经变了。
    return {
      productLine: lineKey,
      draft: saved,
      scorecard: built.template,
      dictionaries: builtDicts.dictionaries,
      dictionaryWarnings: builtDicts.warnings,
      published: false,
      rescored: null,
    }
  }

  /**
   * 发布草稿：写进配置文件，再改版本状态，最后重算。
   *
   * 两处都写是刻意的。state 里的快照是历史存档，配置文件是重启后要恢复的当前值。
   * 只写 state 的话，重启后新版本照样生效（版本优先），但配置文件还是旧卡，
   * 长期不一致，去改配置文件的人会以为改动丢了。
   *
   * 顺序：先落盘配置，再改 state。配置失败时 state 里不能留下一个已发布版本，
   * 否则重启后版本生效而配置文件是旧的，恰恰是最难查的那种不一致。
   */
  async publishProfileVersion(lineKey, versionId) {
    const target = String(versionId || '').trim()
    if (!target) {
      const error = new Error('缺少 versionId')
      error.status = 400
      throw error
    }
    const state = await this.store.read()
    const list = this.versionsOf(state, lineKey)
    if (list.length === 0) {
      const error = new Error(`产品线 ${lineKey} 没有任何画像版本`)
      error.status = 404
      throw error
    }
    const version = list.find((v) => v?.id === target)
    if (!version) {
      const error = new Error(`找不到版本：${target}`)
      error.status = 404
      throw error
    }
    if (!isMutable(version)) {
      const error = new Error(`只有草稿能发布，${target} 当前是 ${version.status}`)
      error.status = 400
      throw error
    }
    if (!this.scorecardSaver) {
      throw new Error('当前环境不支持保存配置（未接入 configEditor）')
    }

    const snapshot = snapshotScorecard(version.scorecard)
    // 词典快照可能为 null（老版本、或配置文件兜底那一版）。此时不写配置文件里的
    // 词表：写 null 会把线级词表清掉，读侧退回全局表，等于发布顺手改了词表。
    const dictSnapshot = version.dictionaries && typeof version.dictionaries === 'object'
      ? JSON.parse(JSON.stringify(version.dictionaries))
      : null
    await this.scorecardSaver({ productLine: lineKey, scorecard: snapshot, dictionaries: dictSnapshot })
    if (this.config.productLines?.[lineKey]) {
      this.config.productLines[lineKey].scorecard = snapshot
      // 内存里的词表也一起换。不换的话，发布之后同一进程里下一次清洗仍按旧词表
      // 跑（清洗读 config），而打分读版本快照，两步用两份词表。
      //
      // softwareWords 要拆成「本线追加的那部分」再写回 descriptionExcludeWords：
      // 快照里存的是全局表与本线的合并结果，整份写进 descriptionExcludeWords，
      // 下次读出来就是「全局 + 全局 + 本线」，越滚越长。
      if (dictSnapshot) {
        const globalWords = new Set(this.config.dictionaries?.softwareWords || [])
        this.config.productLines[lineKey] = {
          ...this.config.productLines[lineKey],
          categoryWords: [...(dictSnapshot.categoryWords || [])],
          codeWhitelist: {
            include: [...(dictSnapshot.codeWhitelist?.include || [])],
            exclude: [...(dictSnapshot.codeWhitelist?.exclude || [])],
          },
          descriptionExcludeWords: (dictSnapshot.softwareWords || []).filter((w) => !globalWords.has(w)),
          peerWords: [...(dictSnapshot.peerWords || [])],
          nonBusinessWords: [...(dictSnapshot.nonBusinessWords || [])],
        }
      }
    }

    const now = isoNow()
    const published = await this.store.mutate((publishedState) => {
      const current = this.versionsOf(publishedState, lineKey)
      publishedState.profileVersions[lineKey] = publishVersion(current, target, now)
      return publishedState.profileVersions[lineKey]
    })

    const rescored = await this.scoreBatch()
    return {
      productLine: lineKey,
      versionId: target,
      versions: published.map((v) => this.versionSummary(v)),
      rescored,
    }
  }

  /**
   * 退休一个版本。退休后这条线若没有生效版本，打分退回配置文件兜底。
   *
   * 不删版本记录：账户上的 evaluatedWith 还指着它，删了那些分就再也查不到
   * 按哪份卡算的。退休只是把它从「生效」变成「历史」。
   *
   * 也不重算：已打的分是历史事实，重算等于把它们抹成「按配置文件算的」，那条账反而失真。
   */
  async retireProfileVersion(lineKey, versionId, reason) {
    const target = String(versionId || '').trim()
    if (!target) {
      const error = new Error('缺少 versionId')
      error.status = 400
      throw error
    }
    const now = isoNow()
    const versions = await this.store.mutate((state) => {
      const current = this.versionsOf(state, lineKey)
      state.profileVersions[lineKey] = retireVersion(current, target, now)
      return state.profileVersions[lineKey]
    })
    const published = this.publishedVersionOf({ profileVersions: { [lineKey]: versions } }, lineKey)
    return {
      productLine: lineKey,
      versionId: target,
      reason: String(reason || '').trim(),
      retiredAt: now,
      // 退休后是否还有生效版本，界面据此提示「已退回配置文件兜底」
      activeVersionId: published?.id || null,
      fallbackToConfig: !published,
      versions: versions.map((v) => this.versionSummary(v)),
    }
  }

  /** 列某条线或全部产品线的版本记录，给界面与 Agent 查历史。 */
  async listProfileVersions(lineKey) {
    const state = await this.store.read()
    const keys = lineKey ? [lineKey] : Object.keys(this.config.productLines || {})
    const lines = {}
    for (const key of keys) {
      const list = this.versionsOf(state, key)
      const published = this.publishedVersionOf(state, key)
      lines[key] = {
        label: this.config.productLines?.[key]?.label || key,
        activeVersionId: published?.id || null,
        // 没有生效版本时明确标出来：此时打分走配置文件兜底，分上没有版本号
        fallbackToConfig: !published,
        versions: list
          .slice()
          .sort((a, b) => (Number(b?.seq) || 0) - (Number(a?.seq) || 0))
          .map((v) => this.versionSummary(v)),
      }
    }
    return { lines, engineVersion: ENGINE_VERSION }
  }

  /**
   * 回滚到某个历史版本：把它的评分卡快照复制成一条新草稿并立即发布。
   *
   * 为什么不直接把旧版本改回 published：published 一旦被账户引用就是历史证据，
   * 把它改回生效状态会让「什么时候退休的、什么时候又回来了」这段历史消失，
   * 同一份记录的 retiredAt 也要被抹掉。复制成新版本（seq 递增，note 记下来源）
   * 之后，v1 仍然是「2026-12-28 退休」，v5 是「2027-01-09 从 v1 回滚」，
   * 两条都在，账能对上。
   *
   * 回滚之后照常重算这条线，账户的 evaluatedWith 指向新版本号。
   */
  async rollbackProfileVersion(lineKey, versionId) {
    const target = String(versionId || '').trim()
    if (!target) {
      const error = new Error('缺少 versionId')
      error.status = 400
      throw error
    }
    const state = await this.store.read()
    const list = this.versionsOf(state, lineKey)
    const source = list.find((v) => v?.id === target)
    if (!source) {
      const error = new Error(`找不到版本：${target}`)
      error.status = 404
      throw error
    }
    if (!source.scorecard) {
      const error = new Error(`版本 ${target} 没有评分卡快照，无法回滚`)
      error.status = 400
      throw error
    }
    // 回滚到当前已生效的那一版是无意义操作，直接挡掉，免得库里多一条
    // 「从 v3 回滚」的新版本把版本号虚增。
    const active = this.publishedVersionOf(state, lineKey)
    if (active && active.id === target) {
      const error = new Error(`${target} 已经是生效版本，不需要回滚`)
      error.status = 400
      throw error
    }

    const now = isoNow()
    const created = await this.store.mutate((rollbackState) => {
      this.applyLegacyVersions(rollbackState)
      const current = this.versionsOf(rollbackState, lineKey)
      const version = makeVersion({
        lineKey,
        seq: nextSeq(current),
        scorecard: source.scorecard,
        // 回滚是「回到那一版」，权重和词表要一起回去。只带 scorecard 的话，
        // 回滚后的这一版词表退回 config，同一份卡配上一份新词表，回滚就不完整了。
        dictionaries: source.dictionaries,
        status: 'draft',
        origin: 'created',
        note: `回滚自 ${target}`,
        at: now,
      })
      rollbackState.profileVersions[lineKey] = [...current, version]
      return version.id
    })
    // 建完草稿立刻走正常发布路径：发布只认 draft，这里造的就是 draft，
    // 复制一份发布逻辑会让「发布时要重算」这件事有两处实现。
    const result = await this.publishProfileVersion(lineKey, created)
    return { ...result, rolledBackFrom: target }
  }

  /** 版本记录 → 界面要的摘要。不带 scorecard 全文，列表页用不着那么多数据。 */
  versionSummary(version) {
    if (!version || typeof version !== 'object') return null
    const dims = version.scorecard?.dimensions
    return {
      id: version.id,
      seq: version.seq,
      status: version.status,
      origin: version.origin || 'created',
      note: version.note || '',
      createdAt: version.createdAt || null,
      publishedAt: version.publishedAt || null,
      retiredAt: version.retiredAt || null,
      supersededBy: version.supersededBy || null,
      tierThresholds: version.scorecard?.tierThresholds || null,
      // 门槛策略也一起给：只回阈值的话，两个版本阈值相同、策略不同时
      // 在界面上看起来一模一样，事后查「这家当时为什么被压在 B」查不出来。
      gates: Array.isArray(version.scorecard?.gates)
        ? version.scorecard.gates.map((g) => ({
          id: g.id, label: g.label, unknownPolicy: g.unknownPolicy || null,
        }))
        : [],
      totalMax: Array.isArray(dims)
        ? dims.reduce((sum, d) => sum + (Number(d?.max) || 0), 0)
        : null,
      // 词表条目数：版本列表里要能看出「这一版除了权重还换了词表」。
      // 不回全文，列表页用不着，四张表加起来可能上千行。
      dictionaryCounts: version.dictionaries && typeof version.dictionaries === 'object'
        ? {
          categoryWords: (version.dictionaries.categoryWords || []).length,
          codeInclude: (version.dictionaries.codeWhitelist?.include || []).length,
          codeExclude: (version.dictionaries.codeWhitelist?.exclude || []).length,
          softwareWords: (version.dictionaries.softwareWords || []).length,
          peerWords: (version.dictionaries.peerWords || []).length,
          nonBusinessWords: (version.dictionaries.nonBusinessWords || []).length,
        }
        : null,
    }
  }
}
