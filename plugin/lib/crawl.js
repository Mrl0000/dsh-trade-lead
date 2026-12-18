// 采集计划（S1 设条件 / S2 翻页取数）：把"进口国 + 一组编码 + 一个月份区间"翻译成
// 可执行、可断点续跑、能自证"没丢数"的抓取任务。
//
// 为什么这部分必须在插件里做，而不是靠 Agent 临场判断：
//
// 1. **10000 条硬顶是静默的**。慧思单次查询最多出 10000 条，超顶时页面不报错、不提示，
//    只是第 10001 条起消失，"共N条"仍显示真实总数。Agent 看到"有结果"就以为采全了。
// 2. **两个口径会互相矛盾**。"共N条 ≥ 10000" 与 "分页器末页 = 334"（30条/页时）
//    任一命中即触顶；两者不一致本身就是异常信号，必须停手而不是自己选一个。
// 3. **拆窗要递归且只动日期**。整窗超顶 → 月份区间对半拆 → 仍超顶 → 再拆。
//    数据源和编码一律不动（动了就不是同一批数据了）。
// 4. **翻页会假成功**。页面上有 12 个 .el-pagination，只有最后一个是真分页器；
//    点中隐藏禁用的那个，返回 ok 但页面不动，抓回来的是上一页同一批行。
//    所以每页都必须三判据自证：首行序号、行集指纹、UI 页号。
//
// 状态存在批次上，Agent 每次只做一件事：告诉插件"这个窗口探到多少条 / 这页取到几行"。

import { createHash } from 'node:crypto'

export const DEFAULT_HARD_CAP = 10000
export const PAGE_SIZE = 30
/** 30 条/页 时 10000 条对应的末页号：ceil(10000/30) = 334 */
export const CAP_LAST_PAGE = Math.ceil(DEFAULT_HARD_CAP / PAGE_SIZE)

// ---------------------------------------------------------------------------
// 月份区间（慧思的面板是 monthrange，格式 yyyy-MM，不是日期）
// ---------------------------------------------------------------------------

function parseMonth(text) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(text || '').trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  if (month < 1 || month > 12) return null
  return year * 12 + (month - 1)
}

function formatMonth(index) {
  const year = Math.floor(index / 12)
  const month = (index % 12) + 1
  return `${year}-${String(month).padStart(2, '0')}`
}

export function isValidMonth(text) {
  return parseMonth(text) !== null
}

/** 月份区间是否合法（起 ≤ 止）。 */
export function validMonthRange(from, to) {
  const a = parseMonth(from)
  const b = parseMonth(to)
  return a !== null && b !== null && a <= b
}

/**
 * 把月份区间对半拆。返回 [前半, 后半]，或 null（已是最小粒度 / 参数非法）。
 * 切分口径：mid = floor((start + end) / 2)，两段为 [start, mid] 与 [mid+1, end]，闭区间。
 * 这样两段既不重叠也不留缝——这是本插件的设计约定（素材只写"对半拆"，未给切分公式）。
 */
export function splitMonthWindow(from, to) {
  const start = parseMonth(from)
  const end = parseMonth(to)
  if (start === null || end === null || end < start) return null
  if (start === end) return null // 单月已是最小粒度
  const mid = start + Math.floor((end - start) / 2)
  return [
    { from: formatMonth(start), to: formatMonth(mid) },
    { from: formatMonth(mid + 1), to: formatMonth(end) },
  ]
}

// ---------------------------------------------------------------------------
// 触顶判定
// ---------------------------------------------------------------------------

/**
 * 判断一次探测是否触顶。两个口径都给时，必须一致；
 * 不一致不是"选一个信"，而是异常——必须停手。
 *
 * 读总数用 `.pagination-container .datatotal`（站点自己的 div，文本形如「共2664条」）。
 * ⚠️ 不是 Element UI 的 `.el-pagination__total` —— 那个在这个站点上不存在，
 * 2026-12-16 实测：读 `.el-pagination.is-background .el-pagination__total` 恒为 null，
 * 但 DOM 里确实有 `.datatotal`。
 *
 * @param {object} input
 * @param {number} [input.total] 顶部「共N条」的总数（从 .datatotal 解析）
 * @param {number} [input.lastPage] 分页器末页号（必须在 30 条/页 状态下读）
 * @param {number} [input.pageSize] 当前每页条数，默认 30
 * @returns {{ verdict: 'ok'|'capped'|'inconsistent'|'unknown', reason: string, evidence: object }}
 */
export function judgeCap({ total, lastPage, pageSize = PAGE_SIZE, hardCap = DEFAULT_HARD_CAP } = {}) {
  const hasTotal = Number.isFinite(total)
  const hasLast = Number.isFinite(lastPage)
  if (!hasTotal && !hasLast) {
    return {
      verdict: 'unknown',
      reason: '「共N条」和分页器末页都没读到，无法判断是否触顶；不要凭"有结果"就当采全',
      evidence: {},
    }
  }

  const expectedLast = Math.ceil(hardCap / pageSize)
  const cappedByTotal = hasTotal && total >= hardCap
  const atCapPages = hasLast && lastPage >= expectedLast

  // 两个口径都读到时的判定（站点有时仍在，有时 total 读不到）
  if (hasTotal && hasLast) {
    if (cappedByTotal) {
      // 总数说超顶，且末页号也顶到了上限 → 是截断特征，两者"对不上"是正常的
      if (atCapPages) {
        return {
          verdict: 'capped',
          reason: `「共${total}条」≥ 硬顶 ${hardCap}，且末页号已顶到上限 ${expectedLast} 页（${pageSize} 条/页），`
            + `说明站点把结果截断在 ${hardCap} 条，其余会被静默丢弃`,
          evidence: { total, lastPage, pageSize, hardCap, truncationSignature: true },
        }
      }
      // 总数说超顶，但末页号远没到上限 → 两个读数有一个是错的
      return {
        verdict: 'inconsistent',
        reason:
          `「共${total}条」≥ 硬顶 ${hardCap}，但分页器末页只有 ${lastPage} 页`
          + `（${pageSize} 条/页时应为 ${expectedLast} 页）。两个读数必有一个是错的，必须停手核对，不要自己选一个相信`,
        evidence: { total, lastPage, pageSize, expectedLast },
      }
    }

    // 都没超顶：末页 × 每页条数 应与总数吻合（容差一个整页，末页通常不满）
    const impliedTotal = lastPage * pageSize
    // 注意：总数略低于硬顶时，向上取整可能让 impliedTotal 略超硬顶（如 9999 条 → 334 页 → 10020），
    // 这是取整而非截断，不能据此判异常。
    if (impliedTotal > hardCap + pageSize) {
      return {
        verdict: 'inconsistent',
        reason:
          `「共${total}条」说未触顶，但末页 ${lastPage} 页 × ${pageSize} 条/页 ≈ ${impliedTotal} 条，`
          + `超出硬顶 ${hardCap} 一个整页以上。两个读数必有一个是错的，必须停手核对`,
        evidence: { total, lastPage, pageSize, impliedTotal, hardCap },
      }
    }
    if (Math.abs(impliedTotal - total) > pageSize) {
      return {
        verdict: 'inconsistent',
        reason:
          `两个口径对不上：「共${total}条」与「末页 ${lastPage} 页 × ${pageSize} 条/页 ≈ ${impliedTotal} 条」。`
          + `这本身是异常信号，必须停手核对，不要自己选一个相信`,
        evidence: { total, lastPage, pageSize, impliedTotal },
      }
    }

    return {
      verdict: 'ok',
      reason: `未触顶（共 ${total} 条，末页 ${lastPage} 页 × ${pageSize} ≈ ${impliedTotal}）`,
      evidence: { total, lastPage, pageSize, impliedTotal },
    }
  }

  // 只有总数（没有末页号）：直接用总数判
  if (hasTotal) {
    if (cappedByTotal) {
      return {
        verdict: 'capped',
        reason: `「共${total}条」≥ 硬顶 ${hardCap}，只会采到前 ${hardCap} 条，其余静默丢失`,
        evidence: { total, lastPage: null, pageSize, hardCap },
      }
    }
    return {
      verdict: 'ok',
      reason: `未触顶（共 ${total} 条）`,
      evidence: { total, lastPage: null, pageSize },
    }
  }

  // 只有末页号（总数读不到时的备用路径）
  if (atCapPages) {
    const implied = lastPage * pageSize
    return {
      verdict: 'capped',
      reason: `分页器末页 ${lastPage} 页 × ${pageSize} 条/页 ≈ ${implied} 条 ≥ 硬顶 ${hardCap}`
        + `（${pageSize} 条/页时上限 ${expectedLast} 页），后面的会被静默截断`,
      evidence: { total: null, lastPage, pageSize, impliedTotal: implied, hardCap },
    }
  }

  const impliedOk = lastPage * pageSize
  return {
    verdict: 'ok',
    reason: `未触顶（末页 ${lastPage} 页 × ${pageSize} = 约 ${impliedOk} 条，上界）`,
    evidence: { total: null, lastPage, pageSize, impliedTotal: impliedOk },
  }
}

/**
 * 从「共N条」文本里解析总数。
 *
 * 站点用的是自己的 `.datatotal` div（不是 Element UI 的 `.el-pagination__total`），
 * 文本形如 `共2664条` / `共33299条`，可能带千分位逗号。
 *
 * @param {string} text
 * @returns {number|null}
 */
export function parseTotalText(text) {
  if (!text) return null
  const m = String(text).match(/\d[\d,]*/)
  if (!m) return null
  const n = Number.parseInt(m[0].replace(/,/g, ''), 10)
  return Number.isFinite(n) ? n : null
}

/**
 * 用两个页大小的末页号交叉验证总数上界（总数读不到时的备用手段）。
 *
 * 为什么需要：正常情况下应该直接读「共N条」。但如果某天那个元素又读不到，
 * 就只能靠 末页 × 页大小 反推；单个口径算出来无法自证（可能读错分页器、
 * 可能页码没刷新），两个不同页大小算出同一个数才可信。
 *
 * 实测样例（2026-12-16）：10 条/页末页 267、30 条/页末页 89，都是 2670。
 *
 * @param {object} input
 * @param {number} input.lastPageAtSmall 小页大小下的末页号（如 10 条/页 → 267）
 * @param {number} input.pageSizeSmall
 * @param {number} input.lastPageAtLarge 大页大小下的末页号（如 30 条/页 → 89）
 * @param {number} input.pageSizeLarge
 * @returns {{ consistent: boolean, estimate: number|null, range: [number, number]|null, reason: string }}
 */
export function crossCheckTotal({ lastPageAtSmall, pageSizeSmall, lastPageAtLarge, pageSizeLarge } = {}) {
  const a = Number.isFinite(lastPageAtSmall) && Number.isFinite(pageSizeSmall)
    ? lastPageAtSmall * pageSizeSmall : null
  const b = Number.isFinite(lastPageAtLarge) && Number.isFinite(pageSizeLarge)
    ? lastPageAtLarge * pageSizeLarge : null

  if (a === null || b === null) {
    return { consistent: false, estimate: a ?? b, range: null, reason: '两个口径没有都给，无法交叉验证' }
  }

  // 上界应完全相同；允许一个整页的误差（末页可能不满）
  const diff = Math.abs(a - b)
  const tolerance = Math.max(pageSizeSmall, pageSizeLarge)
  if (diff > tolerance) {
    return {
      consistent: false,
      estimate: null,
      range: null,
      reason: `两个页大小算出的上界差 ${diff}，超过一个整页（容差 ${tolerance}）——说明有一次页码读错了，停手复核`,
    }
  }

  const upper = Math.max(a, b)
  const lower = upper - Math.max(pageSizeSmall, pageSizeLarge) + 1
  return {
    consistent: true,
    estimate: upper,
    range: [lower, upper],
    reason: `${lastPageAtSmall}×${pageSizeSmall} = ${a}，${lastPageAtLarge}×${pageSizeLarge} = ${b}，一致；真实总数在 [${lower}, ${upper}]`,
  }
}

// ---------------------------------------------------------------------------
// 采集计划
// ---------------------------------------------------------------------------

/**
 * 新建采集计划。初始一个窗口（整个月份区间），等 Agent 探测后决定拆还是收。
 * @param {object} input
 * @param {string} input.country 进口国（= 买家国）
 * @param {string[]} input.hsCodes 已归一的 8 位编码
 * @param {string} input.windowFrom yyyy-MM
 * @param {string} input.windowTo yyyy-MM
 */
export function createCrawlPlan(input) {
  const from = String(input.windowFrom || '').trim()
  const to = String(input.windowTo || '').trim()
  if (!validMonthRange(from, to)) {
    throw new Error(`时间窗必须是 yyyy-MM 且起始不晚于结束（收到 ${from} ~ ${to}）`)
  }
  const hardCap = Number.isFinite(input.hardCap) ? input.hardCap : DEFAULT_HARD_CAP
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    country: input.country || '',
    hsCodes: (input.hsCodes || []).filter(Boolean),
    hardCap,
    pageSize: PAGE_SIZE,
    windows: [{
      id: 'W1',
      from,
      to,
      depth: 0,
      status: 'pending', // pending | accepted | over-cap | split
      total: null,
      lastPage: null,
      rowsImported: 0,
      pageCursor: 1,
      parentId: null,
    }],
    nextWindowSeq: 2,
    note: input.note || '',
  }
}

/**
 * 记录一次探测，返回下一步该干什么。
 *
 *   ok           → 收下这个窗口
 *   capped 且能拆 → 对半拆，继续探测
 *   capped 且不能拆 → over-cap，必须换维度或明确记录截断
 *   inconsistent → 停手
 *
 * @returns {{ plan, action: 'accept'|'split'|'over-cap'|'stop', window, children?, advice? }}
 */
export function recordProbe(plan, windowId, probe) {
  const next = structuredClone(plan)
  const window = next.windows.find((w) => w.id === windowId)
  if (!window) throw new Error(`窗口不存在：${windowId}`)

  const verdict = judgeCap({
    total: probe?.total,
    lastPage: probe?.lastPage,
    pageSize: probe?.pageSize ?? next.pageSize ?? PAGE_SIZE,
    hardCap: next.hardCap,
  })

  window.total = Number.isFinite(probe?.total) ? probe.total : null
  window.lastPage = Number.isFinite(probe?.lastPage) ? probe.lastPage : null

  if (verdict.verdict === 'unknown') {
    window.status = 'pending'
    return { plan: next, action: 'stop', window, advice: verdict.reason }
  }
  if (verdict.verdict === 'inconsistent') {
    window.status = 'pending'
    return { plan: next, action: 'stop', window, advice: verdict.reason }
  }
  if (verdict.verdict === 'ok') {
    window.status = 'accepted'
    return { plan: next, action: 'accept', window, advice: verdict.reason }
  }

  // 触顶：尝试拆
  const halves = splitMonthWindow(window.from, window.to)
  if (!halves) {
    window.status = 'over-cap'
    return {
      plan: next,
      action: 'over-cap',
      window,
      advice:
        `窗口 ${window.from}~${window.to} 已是单月但仍超硬顶（${window.total ?? '?'} 条 ≥ ${next.hardCap}）。`
        + `月份维度已经拆到底，只剩三条路：`
        + `① 按 HS 编码逐个跑（当前 ${next.hsCodes.length} 个码，把编码维度拆开）；`
        + `② 接受截断并在批次记录里写明"该窗口只取前 ${next.hardCap} 条"；`
        + `③ 放弃这个窗口并记录放弃原因。`
        + `无论选哪条，都不要静默丢数——截断必须被记录，否则后面所有统计都是错的。`,
    }
  }

  window.status = 'split'
  const children = halves.map((half) => ({
    id: `W${next.nextWindowSeq++}`,
    from: half.from,
    to: half.to,
    depth: window.depth + 1,
    status: 'pending',
    total: null,
    lastPage: null,
    rowsImported: 0,
    pageCursor: 1,
    parentId: window.id,
  }))
  next.windows.push(...children)
  return { plan: next, action: 'split', window, children, advice: verdict.reason }
}

/** 下一个待探测窗口：先浅后深（先粗粒度探，超顶再往下拆）。 */
export function nextPendingWindow(plan) {
  const pending = plan.windows.filter((w) => w.status === 'pending')
  if (pending.length === 0) return null
  return pending.slice().sort((a, b) => a.depth - b.depth || (a.from < b.from ? -1 : 1))[0]
}

/** 汇总：给界面和 Agent 看这轮采集覆盖了多少、丢了什么。 */
export function summarizePlan(plan) {
  const byStatus = {}
  for (const w of plan.windows) byStatus[w.status] = (byStatus[w.status] || 0) + 1
  const accepted = plan.windows.filter((w) => w.status === 'accepted')
  const overCap = plan.windows.filter((w) => w.status === 'over-cap')

  // 只统计叶子窗口（accepted + over-cap）。被拆掉的父窗口 total 是整窗的量，
  // 再加子窗口会重复计数。
  const leaves = plan.windows.filter((w) => w.status === 'accepted' || w.status === 'over-cap')
  const totalRows = leaves.reduce((s, w) => s + (w.total || 0), 0)
  const importedRows = leaves.reduce((s, w) => s + (w.rowsImported || 0), 0)
  const pending = nextPendingWindow(plan)

  return {
    windows: plan.windows.length,
    byStatus,
    acceptedWindows: accepted.length,
    overCapWindows: overCap.length,
    totalReported: totalRows,
    totalImported: importedRows,
    // 覆盖率 = 已导入 / 叶子窗口报告总数。低于 1 就是没采完，不许当成采完。
    coverage: totalRows > 0 ? Math.min(1, importedRows / totalRows) : 0,
    done: pending === null,
    nextWindow: pending
      ? { id: pending.id, from: pending.from, to: pending.to, depth: pending.depth }
      : null,
    // 明确列出被截断的窗口
    truncated: overCap.map((w) => ({
      id: w.id, from: w.from, to: w.to, total: w.total, kept: plan.hardCap,
    })),
  }
}

// ---------------------------------------------------------------------------
// 翻页自证：三判据
// ---------------------------------------------------------------------------

/** 行集指纹：同一页内容是否与上一页不同。只用关键列，避免整行噪声。 */
export function rowsFingerprint(rows) {
  const normalized = (rows || []).map((row) => {
    if (Array.isArray(row)) return row.join('\u0001')
    if (row && typeof row === 'object') {
      return Object.keys(row).sort().map((k) => `${k}=${row[k]}`).join('\u0001')
    }
    return String(row)
  })
  return createHash('sha1').update(normalized.join('\u0002')).digest('hex').slice(0, 16)
}

/**
 * 校验一次翻页是否真的生效。三判据全过才算成功。
 *
 * 为什么不能只看返回码：点中隐藏且禁用的分页器时，click 返回 ok、但页面不动，
 * 抓回来的是上一页同一批行——数据重复且完全静默。三次独立复现过。
 *
 * @returns {{ ok: boolean, checks: object, reason?: string }}
 */
export function verifyPageTurn({ pageNumber, pageSize = PAGE_SIZE, rows, previousFingerprint, uiPageNumber }) {
  const checks = {}

  // ① 首行序号：30 条/页时第 N 页首行序号 = 30N-29
  const expectedFirstSeq = pageSize * pageNumber - (pageSize - 1)
  const firstCell = rows?.[0]
  const firstValue = Array.isArray(firstCell) ? firstCell[0] : (firstCell?.seq ?? firstCell?.['序号'])
  const actualFirstSeq = Number.parseInt(String(firstValue ?? '').replace(/\D/g, ''), 10)
  checks.firstSequence = {
    expected: expectedFirstSeq,
    actual: Number.isFinite(actualFirstSeq) ? actualFirstSeq : null,
    ok: Number.isFinite(actualFirstSeq) ? actualFirstSeq === expectedFirstSeq : null,
  }

  // ② 行集指纹：必须与上一页不同
  const fingerprint = rowsFingerprint(rows)
  checks.fingerprint = {
    current: fingerprint,
    previous: previousFingerprint || null,
    ok: previousFingerprint ? fingerprint !== previousFingerprint : null,
  }

  // ③ UI 页号：当前页 li 不可读，页号要从跳页框 input 读
  checks.uiPage = {
    expected: pageNumber,
    actual: Number.isFinite(uiPageNumber) ? uiPageNumber : null,
    ok: Number.isFinite(uiPageNumber) ? uiPageNumber === pageNumber : null,
  }

  // 行数为 0 也算失败：不是"这页没数据"，是没翻过去或条件没生效
  checks.rowCount = { actual: (rows || []).length, expected: pageSize }

  const failed = []
  if (checks.firstSequence.ok === false) failed.push(`首行序号 ${checks.firstSequence.actual} ≠ ${expectedFirstSeq}`)
  if (checks.fingerprint.ok === false) failed.push('行集与上一页完全相同（翻页假成功）')
  if (checks.uiPage.ok === false) failed.push(`UI 页号 ${checks.uiPage.actual} ≠ ${pageNumber}`)
  if ((rows || []).length === 0) failed.push('本页 0 行')

  return {
    ok: failed.length === 0,
    checks,
    fingerprint,
    reason: failed.length === 0 ? '三判据通过' : failed.join('；'),
  }
}

/**
 * 记录翻页进度（断点续跑 + 假成功检测）。
 * @param {object} plan
 * @param {string} windowId
 * @param {object} payload
 * @param {number} payload.page 本次取的是第几页
 * @param {number} payload.rowsImported 本次导入行数
 * @param {string[]|object[]} [payload.rows] 本次的行（用于算指纹与首行序号）
 * @param {number} [payload.uiPageNumber] 读到的 UI 页号
 */
export function recordPage(plan, windowId, payload = {}) {
  const next = structuredClone(plan)
  const window = next.windows.find((w) => w.id === windowId)
  if (!window) throw new Error(`窗口不存在：${windowId}`)

  const page = Number.isFinite(payload.page) ? payload.page : window.pageCursor
  const check = verifyPageTurn({
    pageNumber: page,
    pageSize: payload.pageSize ?? next.pageSize ?? PAGE_SIZE,
    rows: payload.rows,
    previousFingerprint: window.lastFingerprint,
    uiPageNumber: payload.uiPageNumber,
  })

  window.lastPageCheck = { page, ok: check.ok, reason: check.reason, checks: check.checks }
  if (check.ok) {
    window.pageCursor = page
    if (Number.isFinite(payload.rowsImported)) window.rowsImported += payload.rowsImported
    else if (Array.isArray(payload.rows)) window.rowsImported += payload.rows.length
    window.lastFingerprint = check.fingerprint
    window.lastPageAt = new Date().toISOString()
  }
  return next
}

// ---------------------------------------------------------------------------
// 给 Agent 的采集指令
// ---------------------------------------------------------------------------

/**
 * 生成给 Agent 执行的操作指令。
 *
 * 三条关键澄清（2026-12-14 用户截图为证）：
 * - 「确定」有**两个**，是两处不同按钮（对应 rules.js 的 SITE-13）：
 *     ① 数据源选择弹窗右上角，把勾好的源写回条件面板（与【新增】【筛选】并排）
 *     ② 条件设置面板右下角，全部条件填好后提交查询（与【重置】并排）
 *   两步都要点，但不是同一个按钮。
 * - 不要用 .el-button--primary 定位任何一个（SITE-14）：它在数据源弹窗里会命中【新增】。
 * - 提交次数按**读法 A**：每个条件组合各自 2 次额度（BIZ-03）。
 */
export function crawlInstruction(plan, window) {
  return {
    target: {
      country: plan.country,
      hsCodes: plan.hsCodes,
      monthFrom: window.from,
      monthTo: window.to,
    },
    steps: [
      '【-1 验登录】先确认登录态：URL 含 /login 或页面出现「手机扫码」就停手，请用户扫码。agent 不得代登录。',
      '【-0.5 禁动画】注入 `*{transition:none !important;animation:none !important;}`。'
      + '后台标签页的 CSS 动画被 Chromium 节流，不禁掉的话条件面板永远停在 x=-600（SITE-16）。'
      + '这是根因修复，不是优化——不做这步后面全部卡住。',
      '【0 归位】读 .conditionPanel 的横坐标，**只在 x === -600 时点一次**「设置条件」，然后轮询到 x === 0。'
      + '这是**开关键**，盲点第二次会关回去（SITE-17）。字段一律按 label 文字定位，不要背行号。',
      `【1 数据源】**不要点弹窗**。用 .conditionPanel 的 el.__vue__ 拿组件实例（组件名 ConditionPanelEX），`
      + `依次调 vm.getUserCountries()（sourceList 从 0 填成约 305）和 vm.setSID([sid])。`
      + `目标：${plan.country}，优先 type=1（进口源）且 authorized=true 的那个 SID。`
      + 'SID 从 store.country.dic 里按 titleCN 精确匹配取 value。越南进口 = 401。'
      + '（弹窗约一半概率打开就空白，刷新也救不回，因为 sourceList 本来就是空数组 —— 见 SITE-22/23）',
      `【2 日期范围】写 **yyyyMM 六位字符串**到两处：`
      + `vm.$data.dateObj_SimpleCondition.FieldValue 和 vm.$data.SearchModelArr 里 FieldESKey 含 Months 的那条。`
      + `目标：${window.from.replace('-', '')} ~ ${window.to.replace('-', '')}。`
      + '显示框同步成 yyyy-MM 让界面一致。'
      + '⚠️ 只往 .el-range-editor input 写 "yyyy-MM" 只改显示不改模型，提交还是旧值（SITE-26）。',
      `【3 海关编码】往该行的 .el-select__input 写编码（原生 setter + input 事件）→ 等 2 秒 → `
      + `直接对 .el-select-dropdown__item 调 click()。目标编码：${plan.hsCodes.join('、')}。`
      + '⚠️ 不要管下拉的 display:none —— 选项已经渲染进 DOM 了，Vue 的 handler 绑在 li 上，'
      + 'display:none 不影响 el.click()；真鼠标点击才会因为元素不可见而失败（SITE-21）。',
      '【4 其余字段】「算法」「SITC」「产品描述」「采购商」「原产国」「高级搜索」一律不动。',
      '【5 提交】点条件面板右下角的【确定】：id = #condition_panel_confirmbut，父容器 .conditionPanel-footer。'
      + '另一个「确定」在数据源弹窗里（本次流程不走弹窗，所以只点这一个）。'
      + '两个按钮文本完全一样，必须靠作用域区分（SITE-13）。',
      '【6 回读】提交后面板会自动收起。读整页文本核对顶部条件回显：国家、月份区间（yyyyMM 形式）、每个编码都要在，逐字一致。不一致就停手。',
      '【7 读总数】总数在 **.pagination-container .datatotal** 里，文本形如「共2664条」，取第一段数字去逗号转 int。'
      + '⚠️ 不是 .el-pagination__total —— 那个在本站点不存在，读它恒为 null（SITE-27）。'
      + '把总数和分页器末页号一起报给 trade_lead_record_probe。',
      `【8 设页大小】提交会把每页条数弹回 10，必须重设回 ${plan.pageSize}：`
      + '点 .el-pagination__sizes 的 input 打开下拉 → 点「30条/页」的 li（不可见也能点）。'
      + '改完回读三样：下拉文本含 30、单页实际行数 = 30、总数不变。',
      '【9 翻页】真分页器 = 「可见 + is-background + 有 .el-pagination__jump」的那个，'
      + '**不要用"最后一个"**（顺序不保证，实测 11 个分页器里前 10 个是弹窗壳 —— SITE-28）。'
      + '禁用裸点「下一页」：会点中隐藏禁用的那个，返回成功但页面不动。'
      + '用跳页框 input 写页号 + 派发 Enter 键事件。',
      `【10 自证】每翻一页用三判据自证后再报 trade_lead_record_crawl_page：`
      + `首行序号 === ${plan.pageSize}N-${plan.pageSize - 1}、行集指纹与上页不同、UI 页号 = 目标页（SITE-30）。`,
    ],
    warnings: [
      '取数不要让整页数据经过对话：工具回包有硬上限，超限会留头留尾、中间挖空，而且不报错。让脚本自己解析、自己写盘，对话里只回摘要。',
      '「共N条」是符合条件总数，不是可采条数；可采上限就是硬顶 10000。'
      + '实测案例：共33299条 / 末页334页（30条/页）→ 只能采到前 10020 条，其余 23279 条静默丢失。',
      '提交次数：每个条件组合最多 2 次（初提 1 + 零结果复投 1），被互斥拒绝不计次。'
      + '拆窗后每段是不同的条件组合，各自拥有 2 次额度（读法 A）。到上限仍失败就停手。',
      '回读结果与目标不一致就停手，不要猜、不要改条件重试。',
      '取页方式：**自己开 Agent Window 标签页（bsk navigate），不要借用户的标签页** —— '
      + '同一 Chrome profile 的 cookie 共享，登录态照样在，而且不会在会话结束时弄丢用户的页。',
      'bsk 会话 5 分钟 idle 就被回收，客户端 BSK_SESSION_IDLE 改不了。把整段操作放进一个脚本里连续跑，或每 60 秒 sync 一次心跳。',
      '用 bsk evaluate 做只读探测时要加 --unverified，否则页面一动就被 strict observation 拒绝。',
      'bsk evaluate 的 JS 必须包成 IIFE（不能有裸 return），且从文件传入而不是拼在命令行里（含中文时会被编码打坏）。',
      '五条红线：提交后不重置、不导出、不重登、不重启扩展、不刷新页面。'
      + '例外：① 设条件前若数据源弹窗空白可刷新一次（但我们已改用组件方式，正常用不到）② 提交后把每页条数设成 30。',
    ],
  }
}
