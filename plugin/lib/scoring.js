// 画像评分引擎：**规则是引擎，评分卡是数据。**
//
// 每条产品线在 `config.productLines[line].scorecard` 里声明自己的门槛与维度：
//   gates:      [{ id, label, rule, params?, manual? }]
//   dimensions: [{ key, label, max, rule, params? }]
//
// 换产品线 = 换评分卡，不改这里的代码。G6「非软件载体」之所以只适用于 SSD，
// 是因为它写在 SSD 的评分卡里，不是写死在引擎里。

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
 * 编码白名单校验：精确前缀匹配，不做 4 位粗粒度黑名单。
 * 白名单来自产品编码台账的「当地编码」列，同一批数据不维护第二套规则。
 */
export function checkCodeWhitelist(hsCodes, whitelist) {
  const include = (whitelist?.include || []).map(String)
  const exclude = (whitelist?.exclude || []).map(String)
  const codes = (hsCodes || []).filter(Boolean)
  if (codes.length === 0) {
    return { pass: false, reason: '无海关编码，无法判定码族', hit: null }
  }
  const excluded = codes.filter((code) => exclude.some((x) => code.startsWith(x)))
  if (excluded.length > 0) {
    return { pass: false, reason: `编码命中显式排除表：${excluded.join(', ')}`, hit: excluded[0] }
  }
  const matched = codes.filter((code) => include.some((x) => code.startsWith(x)))
  if (matched.length === 0) {
    return { pass: false, reason: `编码不在目标码族白名单内（${codes.join(', ')}）`, hit: null }
  }
  return { pass: true, reason: `命中白名单：${matched.join(', ')}`, hit: matched[0] }
}

// ---------------------------------------------------------------------------
// 门槛规则（返回布尔结论 + 依据）
// ---------------------------------------------------------------------------

export const GATE_RULES = {
  namedEntity(account) {
    const ok = typeof account.name === 'string' && account.name.trim() !== ''
    return { pass: ok, detail: ok ? `名称：${account.name}` : '名称为空' }
  },

  categoryMatch(account, dicts) {
    const hit = hitsAny(account.description, dicts.categoryWords)
    return {
      pass: Boolean(hit),
      detail: hit ? `命中品类词「${hit}」` : '描述未命中品类词',
    }
  },

  codeWhitelist(account, dicts) {
    const result = checkCodeWhitelist(account.hsCodes, dicts.codeWhitelist)
    return { pass: result.pass, detail: result.reason }
  },

  notPeer(account, dicts) {
    const hit = hitsAny(account.name, dicts.peerWords)
    return { pass: !hit, detail: hit ? `名称命中同行/原厂词「${hit}」` : '未命中同行词' }
  },

  notNonBusiness(account, dicts) {
    const byName = hitsAny(account.name, dicts.nonBusinessWords)
    const byAddr = hitsAny(account.address, dicts.nonBusinessWords)
    const hit = byName || byAddr
    return {
      pass: !hit,
      detail: hit
        ? `命中非生产主体词「${hit}」（${byName ? '名称' : '地址'}）`
        : '未命中非生产主体词',
    }
  },

  notSoftwareCarrier(account, dicts) {
    const hit = hitsAny(account.description, dicts.softwareWords)
    return {
      pass: !hit,
      detail: hit ? `描述命中软件载体词「${hit}」` : '未命中软件载体词',
    }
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
    if (!rawHit) return { pass: true, detail: '未命中裸元件词' }
    if (moduleHit) {
      return { pass: true, detail: `同时含元件词「${rawHit}」与成品词「${moduleHit}」` }
    }
    return { pass: false, detail: `只买裸元件「${rawHit}」，不是成品买家` }
  },
}

// ---------------------------------------------------------------------------
// 维度规则（返回 0..max 的得分 + 依据）
// ---------------------------------------------------------------------------

export const DIMENSION_RULES = {
  categoryStrength(account, dicts, params, max) {
    const hit = hitsAny(account.description, dicts.categoryWords)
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
    if (weight === 0) basis.push('两项都缺失，按中性计分')
    return { score, basis: basis.join('；') }
  },

  entityNature(account, dicts, params, max) {
    const map = { terminal: 1, channel_a: 0.9, channel_b: 0.7, trader: 0.2, unknown: 0.5 }
    const key = account.entityNature || 'unknown'
    // 表外取值按中性算，不按第一条兜底。手填 'Terminal'、'terminal ' 这类写法
    // 会静默落到中性 10 分，看不出是写错了，所以 basis 里点名。
    const known = Object.hasOwn(map, key)
    const ratio = known ? map[key] : map.unknown
    return {
      score: Math.round(max * ratio),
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
    if (codes.length === 0) return { score: 0, basis: '无编码' }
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
    let ratio = 0
    const basis = []
    if (account.domain) { ratio += 0.5; basis.push('有域名') } else { basis.push('无域名') }
    const c = account.contactSummary || {}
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
    if (!Number.isFinite(n)) return { score: Math.round(max * 0.5), basis: '供应商数量缺失，按中性计分' }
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

  // ---------- 第 1 层：硬门槛 ----------
  const gates = []
  let productionState = null // 'verified' | 'rejected' | 'pending'
  let hasManualPending = false

  for (const gate of template.gates) {
    if (gate.manual || gate.rule === 'productionVerified') {
      const v = account.productionVerified
      if (v === true) {
        productionState = 'verified'
        gates.push({ id: gate.id, label: gate.label, pass: true, manual: true, detail: '已人工确认有产线/生产属性' })
      } else if (v === false) {
        productionState = 'rejected'
        gates.push({ id: gate.id, label: gate.label, pass: false, manual: true, detail: '已确认无生产属性（纯贸易/服务）' })
      } else {
        productionState = 'pending'
        hasManualPending = true
        gates.push({ id: gate.id, label: gate.label, pass: false, manual: true, detail: '待核：尚未确认是否具备生产属性' })
      }
      continue
    }
    const rule = GATE_RULES[gate.rule]
    if (!rule) {
      gates.push({ id: gate.id, label: gate.label, pass: false, detail: `未知规则：${gate.rule}` })
      continue
    }
    const outcome = rule(account, dictionaries, gate.params)
    gates.push({
      id: gate.id,
      label: gate.label,
      pass: outcome.pass === true,
      detail: outcome.detail,
      blocking: gate.blocking !== false,
    })
  }

  const failedBlocking = gates.filter((g) => !g.pass && g.blocking !== false && !g.manual)

  // ---------- 第 2 层：加权维度 ----------
  const parts = []
  for (const dim of template.dimensions) {
    const rule = DIMENSION_RULES[dim.rule]
    if (!rule) {
      parts.push({ key: dim.key, label: dim.label, score: 0, max: dim.max, basis: `未知维度规则：${dim.rule}` })
      continue
    }
    const outcome = rule(account, dictionaries, dim.params, dim.max)
    const clamped = Math.max(0, Math.min(dim.max, Math.round(outcome.score)))
    parts.push({ key: dim.key, label: dim.label, score: clamped, max: dim.max, basis: outcome.basis })
  }

  const total = parts.reduce((sum, p) => sum + p.score, 0)
  const templateMax = parts.reduce((sum, p) => sum + p.max, 0)

  // ---------- 第 3 层：置信度（独立轴） ----------
  const evidence = account.evidence || []
  const strong = evidence.filter((e) => e.strength === 'strong').length
  const weak = evidence.filter((e) => e.strength !== 'strong').length
  const confidence = Math.min(100, strong * 25 + weak * 10)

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

  return {
    productLine: account.productLine || null,
    score: total,
    scoreMax: templateMax,
    tier,
    tierReason,
    gates,
    parts,
    confidence,
    confidenceNote: confidence < (scoring.confidenceFloor ?? 40) ? '未核，不得直接联系' : '可进入下一步',
    hardFail: failedBlocking.length > 0,
    blockedBy: failedBlocking.map((g) => g.id),
    pendingProductionReview: productionState === 'pending',
  }
}
