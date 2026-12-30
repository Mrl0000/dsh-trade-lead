// 画像评分引擎：**规则是引擎，评分卡是数据。**
//
// 每条产品线在 `config.productLines[line].scorecard` 里声明自己的门槛与维度：
//   gates:      [{ id, label, rule, params?, manual? }]
//   dimensions: [{ key, label, max, rule, params? }]
//
// 换产品线 = 换评分卡，不改这里的代码。G6「非软件载体」之所以只适用于 SSD，
// 是因为它写在 SSD 的评分卡里，不是写死在引擎里。
//
// 置信度单独放在 confidence.js：口径逻辑与评分引擎分开，换置信度算法不动评分规则，
// 反过来改维度权重也不影响置信度。

import { assessConfidence } from './confidence.js'

export const DEFAULT_SCORING = {
  tierThresholds: { A: 75, B: 60, C: 45 },
  confidenceFloor: 40,
}

const norm = (value) => String(value ?? '').toLowerCase()

function hitsAny(text, words) {
  const hay = norm(text)
  if (!hay) return null
  for (const word of words || []) {
    if (!word) continue
    if (hay.includes(norm(word))) return word
  }
  return null
}

function hitsCount(text, words) {
  const hay = norm(text)
  if (!hay) return 0
  let n = 0
  for (const word of words || []) {
    if (word && hay.includes(norm(word))) n += 1
  }
  return n
}

/**
 * 描述文本归一：账户上存的是 descriptions 数组，调用方有时先拼成 description 字符串。
 * 两种形状都要认，否则换个调用方就静默丢品类词，G2 变 unknown、categoryStrength 变 0。
 * 两者都给时以 description 为准（它可能带调用方额外的上下文）。
 *
 * 深挖补来的业务简介（profileBrief.text）也拼进来。G2、G6 与品类强度三个规则
 * 全读这一段文本，而 descriptions 只有导入口一个写入点——不拼的话，深挖做得再好
 * 也改不动分数，账户永远停在当年导入的那句话上。
 *
 * 不直接把简介 push 进 descriptions：那里存的是采集原文，重跑收割会重复追加，
 * 分不清哪条是数据源给的、哪条是自己抽的。分开存才能回答「这句简介从哪来」。
 *
 * 有了这一步，service.js 里那两处 `{ ...account, description: descriptions.join(' | ') }`
 * 中间层就冗余了。留着无害（拼出来的值与原值等价），以后可以删。
 */
function descriptionText(account) {
  const direct = account?.description
  if (typeof direct === 'string' && direct.trim() !== '') return direct
  const list = Array.isArray(account?.descriptions) ? account.descriptions : []
  // 空元素先滤掉：['a', ''] 直接 join 会得到 'a | '，看着像有描述，实际是空的
  const items = list.filter((item) => item !== null && item !== undefined && String(item).trim() !== '')
  const brief = account?.profileBrief?.text
  if (typeof brief === 'string' && brief.trim() !== '') items.push(brief.trim())
  return items.join(' | ')
}

/**
 * 编码白名单校验：精确前缀匹配，不做 4 位粗粒度黑名单。
 * 白名单来自产品编码台账的「当地编码」列，同一批数据不维护第二套规则。
 */
export function checkCodeWhitelist(hsCodes, whitelist) {
  const include = (whitelist?.include || []).map(String)
  const exclude = (whitelist?.exclude || []).map(String)
  const codes = (hsCodes || []).filter(Boolean)
  if (codes.length === 0) {
    // 没有编码是「没法判」，不是「判定不符」。旧字段 pass 保持 false，
    // 单看 pass 的调用方行为不变；verdict 才是新的判定口径。
    return { verdict: 'unknown', pass: false, reason: '无海关编码，无法判定码族', hit: null }
  }
  const excluded = codes.filter((code) => exclude.some((x) => code.startsWith(x)))
  if (excluded.length > 0) {
    return {
      verdict: 'fail', pass: false, reason: `编码命中显式排除表：${excluded.join(', ')}`, hit: excluded[0],
    }
  }
  const matched = codes.filter((code) => include.some((x) => code.startsWith(x)))
  if (matched.length === 0) {
    return {
      verdict: 'fail', pass: false, reason: `编码不在目标码族白名单内（${codes.join(', ')}）`, hit: null,
    }
  }
  return { verdict: 'pass', pass: true, reason: `命中白名单：${matched.join(', ')}`, hit: matched[0] }
}

// ---------------------------------------------------------------------------
// 门槛规则（返回三态结论 + 依据）
//
// 为什么不继续用布尔：布尔把「没有资料」和「有证据证明不符合」压成同一个 false，
// 缺字段的真实客户会被当成品类不符直接判 D。verdict 保留 pass 字段是为了让
// 现有调用方（还有测试里的单测）不因为改口径而静默变错。
// ---------------------------------------------------------------------------

/**
 * 门槛 unknown 时的处置策略，缺省 cap_tier。
 *
 * require_evidence：不判 D、不降层，只把账户放进待补证名单。适用于「材料没采回来」
 *   这种一次补录就能消掉的情况——把它当淘汰会永久丢掉客户。
 * cap_tier：最高 B。适用于缺这个字段时即使分数很高也不能直接当 A 的情形。
 */
export const DEFAULT_UNKNOWN_POLICY = 'cap_tier'
export const UNKNOWN_POLICIES = new Set(['require_evidence', 'cap_tier'])

/**
 * 能返回 unknown 的门槛规则。
 *
 * 只有能返回 unknown 的规则，unknownPolicy 才有作用；对它设策略是个空操作。
 * 界面和校验都靠这个集合判断，所以**新增一条会返回 unknown 的规则时必须
 * 同步加进来**，否则那张卡上这条门槛会被显示成「不影响」，而它其实会影响。
 * `test/scorecard.mjs` 里有用例核对这个集合与「空账户跑一遍看谁会 unknown」
 * 的结果一致，漏加会红。
 *
 * 为什么不在每条规则上挂个标记：规则是函数，函数属性在 JSON 往返里存不住，
 * 而评分卡要落盘；集合是纯数据，一眼能看完。
 */
export const UNKNOWN_CAPABLE_RULES = new Set(['categoryMatch', 'codeWhitelist'])

/**
 * 这道门槛配 unknownPolicy 有没有实际作用。
 *
 * 人工门槛（G7 生产属性）虽然也可能 unknown，但它的 unknown 走的是
 * 「待核生产属性」那条独立分支（`unknownBlocking` 会过滤 manual），
 * 不读 unknownPolicy，所以配了也不生效——必须在这里挡掉，
 * 不能让它显示成可配。
 */
export function gateSupportsUnknownPolicy(gate) {
  if (!gate || gate.manual) return false
  if (gate.rule === 'productionVerified') return false
  return UNKNOWN_CAPABLE_RULES.has(gate.rule)
}

function unknownPolicyOf(gate) {
  const value = gate?.unknownPolicy
  return UNKNOWN_POLICIES.has(value) ? value : DEFAULT_UNKNOWN_POLICY
}

function verdictOf(verdict, detail) {
  return { verdict, pass: verdict === 'pass', detail }
}

export const GATE_RULES = {
  namedEntity(account) {
    const ok = typeof account.name === 'string' && account.name.trim() !== ''
    // 没有名称就无法识别主体，这是确凿的 fail，不是资料缺失
    return verdictOf(ok ? 'pass' : 'fail', ok ? `名称：${account.name}` : '名称为空')
  },

  categoryMatch(account, dicts) {
    // hitsAny 对空文本返回 null，直接当 fail 就是把「没描述」判成「描述不对味」
    if (String(account.description ?? '').trim() === '') {
      return verdictOf('unknown', '描述为空，无法判定品类')
    }
    const hit = hitsAny(account.description, dicts.categoryWords)
    return verdictOf(hit ? 'pass' : 'fail', hit ? `命中品类词「${hit}」` : '描述未命中品类词')
  },

  codeWhitelist(account, dicts) {
    const result = checkCodeWhitelist(account.hsCodes, dicts.codeWhitelist)
    return { verdict: result.verdict, pass: result.pass, detail: result.reason }
  },

  notPeer(account, dicts) {
    const hit = hitsAny(account.name, dicts.peerWords)
    return verdictOf(hit ? 'fail' : 'pass', hit ? `名称命中同行/原厂词「${hit}」` : '未命中同行词')
  },

  notNonBusiness(account, dicts) {
    const byName = hitsAny(account.name, dicts.nonBusinessWords)
    const byAddr = hitsAny(account.address, dicts.nonBusinessWords)
    const hit = byName || byAddr
    return verdictOf(hit ? 'fail' : 'pass', hit
      ? `命中非生产主体词「${hit}」（${byName ? '名称' : '地址'}）`
      : '未命中非生产主体词')
  },

  notSoftwareCarrier(account, dicts) {
    const hit = hitsAny(account.description, dicts.softwareWords)
    return verdictOf(hit ? 'fail' : 'pass', hit ? `描述命中软件载体词「${hit}」` : '未命中软件载体词')
  },

  /**
   * 非纯元件级采购：只买裸元件（颗粒/芯片）的买家不是成品买家。
   * RDIMM 用它替代 SSD 的「非软件载体」——同一个位置，不同产品填不同规则。
   */
  notRawComponent(account, dicts, params = {}) {
    const rawWords = params.rawWords || []
    const moduleWords = params.moduleWords || dicts.categoryWords || []
    const rawHit = hitsAny(account.description, rawWords)
    const moduleHit = hitsAny(account.description, moduleWords)
    if (!rawHit) return verdictOf('pass', '未命中裸元件词')
    if (moduleHit) {
      return verdictOf('pass', `同时含元件词「${rawHit}」与成品词「${moduleHit}」`)
    }
    return verdictOf('fail', `只买裸元件「${rawHit}」，不是成品买家`)
  },
}

// ---------------------------------------------------------------------------
// 维度规则（返回 0..max 的得分 + 依据）
//
// 返回值除 score / basis 外还带两个可选字段：
//   known    这条结论是不是「测出来的」。缺省 true。
//   basisKey 'measured' | 'partial' | 'unknown_neutral'，缺省 'measured'。
//
// 为什么不能只看分数：缺数据时给的中性分和真算出来的同分看起来一模一样，
// 调用方分不出「12 分是规模一般」还是「12 分是没数据兜底」。known 为 false
// 的维度不参与覆盖率，判决按已知权重归一，缺数据的账户不至于被中性分拉进
// 或拉出某个层级。
// ---------------------------------------------------------------------------

export const DIMENSION_RULES = {
  categoryStrength(account, dicts, params, max) {
    if (String(account.description ?? '').trim() === '') {
      return { score: 0, known: false, basisKey: 'unknown_neutral', basis: '描述为空，无法判定品类' }
    }
    const hit = hitsAny(account.description, dicts.categoryWords)
    // 描述读了但没命中，是测出来的 0，不是缺数据
    return { score: hit ? max : 0, basis: hit ? `命中「${hit}」` : '未命中品类词' }
  },

  /** 规模与活跃度：按"家"聚合；缺失不填 0（填 0 会把缺失误判成小客户）。 */
  scaleActivity(account, dicts, params, max) {
    const s = account.shipment || {}
    let ratio = 0
    let weight = 0
    const basis = []
    if (Number.isFinite(s.shipmentCount)) {
      ratio += Math.min(1, s.shipmentCount / 20) * 0.5
      weight += 0.5
      basis.push(`频次 ${s.shipmentCount}`)
    } else {
      basis.push('频次缺失')
    }
    if (Number.isFinite(s.daysSinceLastShipment)) {
      const freshness = s.daysSinceLastShipment <= 90 ? 1 : s.daysSinceLastShipment <= 365 ? 0.6 : 0.2
      ratio += freshness * 0.5
      weight += 0.5
      basis.push(`距最近进口 ${s.daysSinceLastShipment} 天`)
    } else {
      basis.push('最近进口缺失')
    }
    // 两项都缺失时给中性分，而不是 0
    const score = weight === 0 ? Math.round(max * 0.5) : Math.round((ratio / weight) * max)
    if (weight === 0) {
      basis.push('两项都缺失，按中性计分')
      return { score, known: false, basisKey: 'unknown_neutral', basis: basis.join('；') }
    }
    // 只有一项缺失时分数按现有权重折算，仍然承认这是测出来的结论，
    // 但标 partial 让调用方知道它只靠一半材料
    return {
      score,
      basisKey: weight < 1 ? 'partial' : 'measured',
      basis: basis.join('；'),
    }
  },

  entityNature(account, dicts, params, max) {
    const map = { terminal: 1, channel_a: 0.9, channel_b: 0.7, trader: 0.2, unknown: 0.5 }
    const key = account.entityNature || 'unknown'
    // 表外取值按中性算，不按第一条兜底。手填 'Terminal'、'terminal ' 这类写法
    // 会静默落到中性 10 分，看不出是写错了，所以 basis 里点名。
    const known = Object.hasOwn(map, key) && key !== 'unknown'
    const ratio = known ? map[key] : map.unknown
    return {
      score: Math.round(max * ratio),
      known,
      basisKey: known ? 'measured' : 'unknown_neutral',
      basis: key === 'unknown'
        ? '主体性质未判定，按中性计分'
        : known
          ? `主体性质：${key}`
          : `主体性质取值无效（${key}），按中性计分`,
    }
  },

  productMix(account, dicts, params, max) {
    const include = (dicts.codeWhitelist?.include || []).map(String)
    const codes = (account.hsCodes || []).filter(Boolean)
    // 缺编码不给分：这里保守比中性分更安全，白送分会让未采集的账户虚高
    if (codes.length === 0) {
      return { score: 0, known: false, basisKey: 'unknown_neutral', basis: '无编码' }
    }
    const matched = codes.filter((code) => include.some((x) => code.startsWith(x)))
    return {
      score: Math.round(max * (matched.length / codes.length)),
      basis: `${matched.length}/${codes.length} 个编码命中码族`,
    }
  },

  /**
   * 数据可及性：能不能联系上这个买家。
   *
   * 分成两个口径：能发开发信（emailReadyCount）和只能触达（reachReadyCount）。
   * 只有 WhatsApp、没有邮箱的账户给一半分而不是 0——人能联系上，
   * 只是走不了邮件，把它算成"没有联系方式"会让这类线索永远进不了 A/B 池。
   */
  reachability(account, dicts, params, max) {
    const summary = account.contactSummary
    // 联系人是另一条流水线采回来的。导入时会给账户填一份全零的 contactSummary，
    // 只看对象在不在，会把「还没采联系人」当成「采了，确实一个也没有」，
    // 于是 reachability 以 0 分进分母，把归一化分压低，还把覆盖率算成满的。
    //
    //
    // 判「采过没有」不能看计数是否大于 0：采过了、确实一个也没找到，计数也是 0，
    // 那是一个结论，不该跟「还没采」混为一谈。看得出区别的是这份汇总的形状：
    // 导入时填的是一份只有 personalEmailCount / roleEmailCount / total 三项的模板，
    // 而真正重算出来的汇总一定带 whatsappCount、breakdown 这些额外的键。
    // 只要出现任何一个模板以外的键，就是这条流水线跑过了。
    const shapeOk = summary !== null && typeof summary === 'object' && !Array.isArray(summary)
    const HARVESTED_MARKS = ['whatsappCount', 'phoneCount', 'linkedinCount', 'socialCount',
      'emailReadyCount', 'reachReadyCount', 'breakdown', 'contactsCheckedAt']
    const checked = shapeOk && HARVESTED_MARKS.some((key) => Object.hasOwn(summary, key))
    if (!checked) {
      return {
        score: Math.round(max * 0.5),
        known: false,
        basisKey: 'unknown_neutral',
        basis: '联系人未采集，按中性计分',
      }
    }
    let ratio = 0
    const basis = []
    if (account.domain) { ratio += 0.5; basis.push('有域名') } else { basis.push('无域名') }
    const c = summary
    if ((c.emailReadyCount || 0) > 0) {
      ratio += 0.5
      basis.push(`可发开发信的联系人 ${c.emailReadyCount} 个`)
    } else if ((c.reachReadyCount || 0) > 0) {
      ratio += 0.25
      const parts = []
      if ((c.whatsappCount || 0) > 0) parts.push(`WhatsApp ${c.whatsappCount}`)
      if ((c.phoneCount || 0) > 0) parts.push(`电话 ${c.phoneCount}`)
      if ((c.linkedinCount || 0) > 0) parts.push(`LinkedIn ${c.linkedinCount}`)
      if ((c.socialCount || 0) > 0) parts.push(`其他社交 ${c.socialCount}`)
      basis.push(`无邮箱，可触达 ${c.reachReadyCount} 人（${parts.join('、') || '通道不明'}）`)
    } else if ((c.personalEmailCount || 0) > 0) {
      // 有人名邮箱但一封都发不出去：地址被退信或验证不通过
      ratio += 0.1
      basis.push(`人名邮箱 ${c.personalEmailCount} 个但都不可发`)
    } else if ((c.roleEmailCount || 0) > 0) {
      ratio += 0.1
      basis.push(`仅角色邮箱 ${c.roleEmailCount} 个`)
    } else {
      basis.push('无可触达通道')
    }
    return { score: Math.round(max * ratio), basis: basis.join('；') }
  },

  /** 产品层级匹配：模组级买家 vs 元件级买家，是内存模组生意的分水岭。 */
  levelMatch(account, dicts, params = {}, max) {
    const moduleWords = params.moduleWords || []
    const componentWords = params.componentWords || []
    // 描述为空时看不出层级，这是缺数据；描述非空但读不出信号是另一回事，
    // 那种情况给了 0.4 的中性分，因为没说层级不等于只买颗粒
    if (String(account.description ?? '').trim() === '') {
      return {
        score: Math.round(max * 0.4),
        known: false,
        basisKey: 'unknown_neutral',
        basis: '描述为空，无法判定层级',
      }
    }
    const moduleHits = hitsCount(account.description, moduleWords)
    const componentHits = hitsCount(account.description, componentWords)
    if (moduleHits > 0 && moduleHits >= componentHits) {
      return { score: max, basis: `模组级信号 ${moduleHits} 个` }
    }
    if (componentHits > 0 && moduleHits === 0) {
      return { score: Math.round(max * 0.1), basis: `只有元件级信号 ${componentHits} 个` }
    }
    if (moduleHits > 0 && componentHits > 0) {
      return { score: Math.round(max * 0.6), basis: '模组级与元件级信号混杂' }
    }
    return { score: Math.round(max * 0.4), basis: '描述无法判定层级' }
  },

  /**
   * 供应商结构：已有多家中国供应商，通常说明这家愿意换供应商、比价意识强。
   * 口径来自素材观察，**未用真实成交数据校准**，改动前请看 README 的待校准清单。
   */
  supplierStructure(account, dicts, params, max) {
    const n = account.shipment?.supplierCount
    if (!Number.isFinite(n)) {
      return {
        score: Math.round(max * 0.5),
        known: false,
        basisKey: 'unknown_neutral',
        basis: '供应商数量缺失，按中性计分',
      }
    }
    if (n >= 3) return { score: max, basis: `现有 ${n} 家供应商，切换意愿较高` }
    if (n === 2) return { score: Math.round(max * 0.7), basis: `现有 ${n} 家供应商` }
    if (n === 1) return { score: Math.round(max * 0.4), basis: `仅 ${n} 家供应商，关系可能已锁定` }
    return { score: Math.round(max * 0.3), basis: '供应商数为 0' }
  },
}

// ---------------------------------------------------------------------------
// 评分主函数
// ---------------------------------------------------------------------------

/**
 * @param {object} account
 * @param {object} options
 * @param {object} options.template 该产品线的评分卡（gates + dimensions）
 * @param {object} options.dictionaries 词典与编码白名单
 * @param {object} [options.scoring] 全局阈值
 */
export function scoreAccount(account, { template, dictionaries = {}, scoring = DEFAULT_SCORING }) {
  if (!template || !Array.isArray(template.gates) || !Array.isArray(template.dimensions)) {
    throw new Error(`产品线缺少评分卡模板：${account.productLine || '(未指定)'}`)
  }

  // 描述归一算一次，下面门槛和维度共用同一份视图：每个规则各拼一遍就会
  // 出现「门槛看到描述、维度看不到」这类只在一部分规则里复现的分歧。
  const description = descriptionText(account)
  const view = { ...account, description }

  // ---------- 第 1 层：硬门槛 ----------
  const gates = []
  let productionState = null // 'verified' | 'rejected' | 'pending'
  let hasManualPending = false

  for (const gate of template.gates) {
    if (gate.manual || gate.rule === 'productionVerified') {
      const v = account.productionVerified
      if (v === true) {
        productionState = 'verified'
        gates.push({
          id: gate.id, label: gate.label, verdict: 'pass', pass: true, manual: true,
          unknownPolicy: unknownPolicyOf(gate), detail: '已人工确认有产线/生产属性',
        })
      } else if (v === false) {
        productionState = 'rejected'
        gates.push({
          id: gate.id, label: gate.label, verdict: 'fail', pass: false, manual: true,
          unknownPolicy: unknownPolicyOf(gate), detail: '已确认无生产属性（纯贸易/服务）',
        })
      } else {
        productionState = 'pending'
        hasManualPending = true
        gates.push({
          id: gate.id, label: gate.label, verdict: 'unknown', pass: false, manual: true,
          unknownPolicy: unknownPolicyOf(gate), detail: '待核：尚未确认是否具备生产属性',
        })
      }
      continue
    }
    const rule = GATE_RULES[gate.rule]
    if (!rule) {
      // 规则名写错是配置错误，属确凿的 fail：当成 unknown 会让一张坏评分卡静默放行
      gates.push({
        id: gate.id, label: gate.label, verdict: 'fail', pass: false,
        unknownPolicy: unknownPolicyOf(gate), detail: `未知规则：${gate.rule}`,
      })
      continue
    }
    const outcome = rule(view, dictionaries, gate.params)
    // 只带 pass 的旧签名规则（外部塞进 GATE_RULES 的）按 pass 反推，
    // 默认成 pass 会把一条不通过的规则悄悄放行。
    const verdict = outcome.verdict === 'unknown' || outcome.verdict === 'fail'
      ? outcome.verdict
      : (outcome.pass === true ? 'pass' : 'fail')
    gates.push({
      id: gate.id,
      label: gate.label,
      verdict,
      pass: verdict === 'pass',
      unknownPolicy: unknownPolicyOf(gate),
      detail: outcome.detail,
      blocking: gate.blocking !== false,
    })
  }

  // 只把确凿的 fail 当硬门槛。unknown 另走一列，否则「没资料」等于「不合格」。
  const failedBlocking = gates.filter((g) => g.verdict === 'fail' && g.blocking !== false && !g.manual)
  const unknownBlocking = gates.filter((g) => g.verdict === 'unknown' && !g.manual)

  // ---------- 第 2 层：加权维度 ----------
  const parts = []
  for (const dim of template.dimensions) {
    const rule = DIMENSION_RULES[dim.rule]
    if (!rule) {
      // 规则名写错属于配置错误，不该被当成有据可查，也不该拿中性分占权重
      parts.push({
        key: dim.key,
        label: dim.label,
        score: 0,
        max: dim.max,
        basis: `未知维度规则：${dim.rule}`,
        known: false,
        neutral: true,
        basisKey: 'unknown_neutral',
      })
      continue
    }
    const outcome = rule(view, dictionaries, dim.params, dim.max)
    const clamped = Math.max(0, Math.min(dim.max, Math.round(outcome.score)))
    const known = outcome.known !== false
    parts.push({
      key: dim.key,
      label: dim.label,
      score: clamped,
      max: dim.max,
      basis: outcome.basis,
      known,
      neutral: !known,
      basisKey: outcome.basisKey || (known ? 'measured' : 'unknown_neutral'),
    })
  }

  const total = parts.reduce((sum, p) => sum + p.score, 0)
  const templateMax = parts.reduce((sum, p) => sum + p.max, 0)

  // 覆盖率与归一化分：缺数据的维度不进分母。原始分留着，它还是层级判定的依据；
  // normalizedScore 是「只看有材料的那几项，这个账户的表现折成百分制」，
  // 用来区分「分低因为规模小」和「分低因为没采到数据」。
  const knownParts = parts.filter((p) => p.known)
  const knownMax = knownParts.reduce((s, p) => s + p.max, 0)
  const knownScore = knownParts.reduce((s, p) => s + p.score, 0)
  const coverage = templateMax > 0 ? Number((knownMax / templateMax).toFixed(2)) : 0
  // 分子必须只取已知维度的分。用 total 会算进未知维度的中性分，
  // 而分母已经把它们的满分扣掉了，两边口径不一致时结果能超过 100
  // （实测缺三维的账户算出 162 分），一个百分制分数不能大于 100。
  const normalizedScore = knownMax > 0 ? Math.round((knownScore / knownMax) * 100) : null
  const unknownDims = parts
    .filter((p) => !p.known)
    .map((p) => ({ key: p.key, label: p.label, reason: p.basis }))

  // ---------- 第 3 层：置信度（独立轴） ----------
  // 传归一后的视图：下面还要读 contactSummary 等字段，视图与原件同源，
  // 但描述已经按引擎口径统一过，避免两处各拼一遍出现分歧。
  const trust = assessConfidence(view)

  // ---------- 分层（四层） ----------
  //
  // 判定顺序不能换。命中硬门槛的账户直接 D，不看分数——
  // 因为「品类不对味」这类硬门槛是「这家不是客户」，不是「这家分低」。
  // 顺序反了（先看分数再看门槛），一个分数 80 但品类不对的公司会进 B。
  const thresholds = template.tierThresholds || scoring.tierThresholds
  const tierB = thresholds.B ?? 60
  const tierC = thresholds.C ?? 45
  const doubleGate = template.doubleGate || []

  let tier
  let tierReason

  if (failedBlocking.length > 0) {
    tier = 'D'
    tierReason = `命中硬门槛 ${failedBlocking.map((g) => g.id).join('/')}：`
      + failedBlocking.map((g) => g.detail).join('；')
  } else if (total < tierC) {
    tier = 'D'
    tierReason = `总分 ${total} < ${tierC}`
  } else if (total < tierB) {
    tier = 'C'
    tierReason = `总分 ${total}，落在 ${tierC}–${tierB - 1}（观察）`
  } else if (total >= (thresholds.A ?? 75)) {
    // 总分达标还要过双门槛与产线核验，任一不过就降 B。
    // 产线核验（G7）是人工项，不参与 failedBlocking，所以必须在这里单独判：
    // 待核账户最高只能到 B，这是原有约定，四层改造没有取消它。
    const partByKey = Object.fromEntries(parts.map((p) => [p.key, p.score]))
    const missed = doubleGate.filter((gate) => {
      const score = partByKey[gate.key]
      return Number.isFinite(score) && Number.isFinite(gate.min) && score < gate.min
    })
    const missingDim = doubleGate.filter((gate) => !Number.isFinite(partByKey[gate.key]))
    if (productionState !== 'verified') {
      tier = 'B'
      tierReason = `总分 ${total} ≥ ${thresholds.A ?? 75}，但生产属性`
        + `${productionState === 'rejected' ? '已确认不具备' : '待核'}，A 级要求已核`
    } else if (missingDim.length > 0) {
      tier = 'B'
      tierReason = `总分 ${total} ≥ ${thresholds.A ?? 75}，但评分卡缺维度 ${missingDim.map((g) => g.key).join('/')}，无法验证双门槛`
    } else if (missed.length > 0) {
      tier = 'B'
      tierReason = `总分 ${total} ≥ ${thresholds.A ?? 75}，但双门槛未过：`
        + missed.map((g) => `${g.label} ${partByKey[g.key]}/${g.min}`).join('，')
    } else {
      tier = 'A'
      tierReason = `总分 ${total} ≥ ${thresholds.A ?? 75}，双门槛均通过，生产属性已核`
    }
  } else {
    tier = 'B'
    tierReason = `总分 ${total}，落在 ${tierB}–${(thresholds.A ?? 75) - 1}（复核）`
  }

  // ---------- 门槛三态：unknown 的处置 ----------
  //
  // 确凿 fail 上面已经判 D。unknown 不是不合格，不能当淘汰；也不能无声放过。
  // 每道门槛按自己的 unknownPolicy 决定：cap_tier 只压在 A/B 这段（更高层的
  // 判定才需要它兜底），require_evidence 不动层级，只进待补证名单。
  const capGates = unknownBlocking.filter((g) => g.unknownPolicy === 'cap_tier')
  const evidenceGates = unknownBlocking.filter((g) => g.unknownPolicy === 'require_evidence')
  const needsEvidence = evidenceGates.length > 0
  // 理由直接接规则给的依据（「无海关编码，无法判定码族」），不再自己拼一句
  // 「资料缺失」——两句话叠在一起读着像重复，也丢掉了规则知道的具体原因。
  const describeUnknown = (g) => `${g.id} ${g.detail}`

  // 已因确凿 fail 落 D 的账户不再追加 unknown 措辞：D 的理由只有那条 fail，
  // 混进「待补证」会让人以为补材料就能回来。分数不足落 D 的仍标出待补证，
  // 那种 D 是真的缺材料，补上以后层级会变。
  if (unknownBlocking.length > 0 && failedBlocking.length === 0) {
    // 两种策略同时命中时取更保守的一档：cap_tier 优先
    if (capGates.length > 0 && (tier === 'A' || tier === 'B')) {
      const capText = `${capGates.map(describeUnknown).join('、')}，最高 B`
      if (tier === 'A') {
        tier = 'B'
        tierReason = `总分 ${total} ≥ ${thresholds.A ?? 75}，但 ${capText}`
      } else {
        tierReason = `${tierReason}；${capText}`
      }
    }
    if (needsEvidence) {
      tierReason = `${tierReason}；${evidenceGates.map(describeUnknown).join('、')}，待补证`
    }
  }

  return {
    productLine: account.productLine || null,
    score: total,
    scoreMax: templateMax,
    tier,
    tierReason,
    gates,
    unknownGates: unknownBlocking.map((g) => ({
      id: g.id, label: g.label, policy: g.unknownPolicy, detail: g.detail,
    })),
    needsEvidence,
    parts,
    coverage,
    knownMax,
    normalizedScore,
    unknownDims,
    confidence: trust.value,
    confidenceDetail: trust,
    confidenceNote: trust.value < (scoring.confidenceFloor ?? 40) ? '未核，不得直接联系' : '可进入下一步',
    hardFail: failedBlocking.length > 0,
    blockedBy: failedBlocking.map((g) => g.id),
    pendingProductionReview: productionState === 'pending',
  }
}
