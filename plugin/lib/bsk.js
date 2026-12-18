// bsk 调用层：会话保活 + 断点续跑 + 翻页自证
//
// 设计参考了原工作流的 `resume_sync` 思路（session_alive / resume_session /
// ui_page_no / wait_with_probe / fetch_page 五个函数），但**不照搬实现**：
// 原脚本是 Python + 硬编码选择器，这里改成 Node ESM + 选择器由调用方传入。
//
// 与插件的分工：
//   - 插件（crawl.js）负责业务判断：触顶、拆窗、三判据、覆盖度
//   - 本模块负责 bsk 交互：调命令、保活、重建会话、重试
//   - 两者通过「探测结果 / 每页行数据」交接，判断逻辑只有一份

import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'

/** 会话保活参数（对齐原工作流的量级）。 */
export const SESSION_POLICY = {
  /** 短于这个秒数的等待不必探活 */
  probeMinSec: 300,
  /** 单条命令上限 600s，留 30s 余量 */
  probeMaxSec: 570,
  /** session list 探活超时 */
  probeTimeoutMs: 60_000,
  /** 补翻页最多跳数（防死循环） */
  maxSyncHops: 200,
  /** 单条 bsk 命令默认超时 */
  defaultTimeoutMs: 180_000,
}

export function bskBin(env = process.env) {
  return env.BSK_BIN || 'bsk'
}

/**
 * 调一次 bsk。**一律带 BSK_AUTO_START=0**：只禁客户端隐式起守护，
 * 不影响显式 daemon start，也避免在我们的进程里拉起不该拉的守护。
 */
export function runBsk(args, options = {}) {
  const { timeoutMs = SESSION_POLICY.defaultTimeoutMs, env = process.env } = options
  return new Promise((resolve) => {
    const child = spawn(bskBin(env), args, {
      env: { ...env, BSK_AUTO_START: '0' },
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill() } catch { /* ignore */ }
      resolve({ code: -1, stdout, stderr, timedOut: true })
    }, timeoutMs)

    child.stdout.on('data', (d) => { stdout += d.toString('utf8') })
    child.stderr.on('data', (d) => { stderr += d.toString('utf8') })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: -1, stdout, stderr: stderr + String(error?.message || error), spawnError: true })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code: code ?? -1, stdout, stderr, timedOut: false })
    })
  })
}

/** 从回包里抠 JSON：先整体解析，失败再截首尾花括号。 */
export function parseJsonReply(blob) {
  if (!blob) return null
  const text = String(blob).trim()
  try { return JSON.parse(text) } catch { /* fall through */ }
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a >= 0 && b > a) {
    try { return JSON.parse(text.slice(a, b + 1)) } catch { return null }
  }
  return null
}

/**
 * 会话是否还在。探不通（非 0 / 解析失败）**一律当不在** —— 宁重建不硬顶。
 */
export async function sessionAlive(session, options = {}) {
  const res = await runBsk(['session', 'list', '--json'], {
    timeoutMs: SESSION_POLICY.probeTimeoutMs,
    ...options,
  })
  if (res.code !== 0) return false
  const data = parseJsonReply(res.stdout || res.stderr)
  if (data === null) return false
  const items = Array.isArray(data) ? data : (data.sessions || data.items || data.data || [])
  if (!Array.isArray(items)) return false
  return items.some((item) => {
    const id = typeof item === 'object' && item !== null
      ? (item.session_id || item.session || item.id)
      : item
    return id !== undefined && String(id) === String(session)
  })
}

/**
 * 长停醒来后的会话回收：活着直接用，没了就重建。
 *
 * 注意：这里**自己开标签页**（navigate），不借用户的页。
 * 原工作流用 tab borrow，但那条路在 Agent Window 被关时会把用户的页一起销毁。
 * 同 profile 的 cookie 共享，自己开的页照样是登录态（已实测）。
 */
export async function resumeSession(session, options = {}) {
  const { url, agentName = '外贸客户开发', project = '慧思采集', ...rest } = options
  if (session && await sessionAlive(session, rest)) {
    return { session, rebuilt: false }
  }

  const started = await runBsk([
    'session', 'start',
    '--agent-name', agentName,
    '--project', project,
    '--json',
  ], { timeoutMs: 120_000, ...rest })
  if (started.code !== 0) {
    throw new Error(`重建会话失败 code=${started.code}：${(started.stdout + started.stderr).slice(0, 300)}`)
  }
  const data = parseJsonReply(started.stdout + started.stderr)
  const newSession = data?.session_id || data?.session || data?.id
  if (!newSession) {
    throw new Error(`重建会话回包里没抠到 session：${(started.stdout + started.stderr).slice(0, 300)}`)
  }

  if (url) {
    const nav = await runBsk(['navigate', url, '--session', newSession, '--json'], rest)
    if (nav.code !== 0) {
      throw new Error(`重建后导航失败：${(nav.stdout + nav.stderr).slice(0, 300)}`)
    }
  }
  return { session: newSession, rebuilt: true }
}

/**
 * 长停：切成不超过 probeMaxSec 的小段 sleep，逐段探活，会话没了就地重建。
 * **不缩短总等待**——节奏该多久还是多久，只是把"一整段死等"拆成可探活的段。
 *
 * @returns 可能已重建的 session
 */
export async function waitWithProbe(session, totalSec, options = {}) {
  const total = Number(totalSec)
  if (!Number.isFinite(total) || total <= 0) return { session, rebuilt: false }

  if (total < SESSION_POLICY.probeMinSec) {
    await sleep(total * 1000)
    return { session, rebuilt: false }
  }

  let current = session
  let rebuiltAny = false
  let remaining = total
  while (remaining > 0) {
    const chunk = Math.min(remaining, SESSION_POLICY.probeMaxSec)
    await sleep(chunk * 1000)
    remaining -= chunk
    if (remaining <= 0) break
    const r = await resumeSession(current, options)
    if (r.rebuilt) rebuiltAny = true
    current = r.session
  }
  return { session: current, rebuilt: rebuiltAny }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 心跳：在长任务里每 intervalMs 同步一次，让 bsk 会话不被 idle 回收。
 *
 * 这是本轮实测出来的做法：客户端设 BSK_SESSION_IDLE 无效，
 * 但每 60 秒 sync 一次能让会话越过 5 分钟 idle（实测 8 分钟仍存活）。
 */
export function createHeartbeat(session, options = {}) {
  const {
    intervalMs = 60_000,
    timeoutMs = 30_000,
    onError = null,
  } = options
  let timer = null
  let stopped = false

  const beat = async () => {
    if (stopped) return
    try {
      const res = await runBsk(['sync', '--session', session, '--json'], { timeoutMs })
      if (res.code !== 0 && onError) {
        onError(new Error((res.stdout + res.stderr).slice(0, 200)))
      }
    } catch (error) {
      if (onError) onError(error)
    }
  }

  timer = setInterval(beat, intervalMs)
  if (timer.unref) timer.unref()

  return {
    stop() {
      stopped = true
      if (timer) clearInterval(timer)
      timer = null
    },
    beat,
  }
}

/** 当前 UI 页号 → int；读不到返回 null。 */
export function uiPageNo(payload) {
  const raw = payload?.page
  if (raw === undefined || raw === null || raw === '') return null
  const n = Number.parseInt(String(raw).trim(), 10)
  return Number.isFinite(n) ? n : null
}

/**
 * 同步一次，返回 context_id / observation_id。
 *
 * bsk 0.6.0 的规则：任何动作与 evaluate 都要带「最近一次 cooperate sync 返回的 context」。
 * 所以每次动作前都得 sync 取新 context，不能复用太旧的。
 */
export async function syncSession(session, options = {}) {
  const res = await runBsk(['sync', '--session', session, '--json'], {
    timeoutMs: 60_000,
    ...options,
  })
  const data = parseJsonReply(res.stdout + res.stderr)
  if (!data || !data.context_id) {
    const raw = (res.stdout + res.stderr).slice(0, 300)
    const gone = /session not registered|session_idle_timeout/.test(raw)
    const error = new Error(gone ? 'SESSION_GONE' : `sync 失败：${raw}`)
    error.sessionGone = gone
    throw error
  }
  return { contextId: data.context_id, observationId: data.observation_id }
}

/**
 * 调 evaluate 做只读探测。
 *
 * 两个必知点（2026-12-15 实测）：
 *   1. 必须带 --context（来自最新 sync），否则 cooperation_sync_required
 *   2. 页面在动时要加 --unverified，否则 strict observation 会因页面变化被拒
 */
export async function evaluate(session, js, options = {}) {
  const { unverified = true, retryOnGone = true } = options
  const attempt = async () => {
    const { contextId, observationId } = await syncSession(session)
    const args = ['evaluate', js, '--session', session, '--context', contextId, '--json']
    if (unverified) args.push('--unverified')
    else args.push('--observation', observationId)
    const res = await runBsk(args, { timeoutMs: 120_000 })
    const data = parseJsonReply(res.stdout + res.stderr)
    if (!data || data.ok === false) {
      const raw = (res.stdout + res.stderr).slice(0, 400)
      const error = new Error(`evaluate 失败：${raw}`)
      error.sessionGone = /session not registered|session_idle_timeout/.test(raw)
      throw error
    }
    const value = typeof data.value === 'string' ? tryParse(data.value) : data.value
    return { value, verified: data.verified, contextId }
  }

  try {
    return await attempt()
  } catch (error) {
    if (retryOnGone && error.sessionGone) {
      const resumed = await resumeSession(session, { url: options.url })
      if (resumed.rebuilt) {
        const second = await attempt()
        return { ...second, session: resumed.session }
      }
    }
    throw error
  }
}

function tryParse(text) {
  try { return JSON.parse(text) } catch { return text }
}

/**
 * 点一个选择器。自动先 sync 取 context。
 */
export async function clickSelector(session, selector, options = {}) {
  const { contextId } = await syncSession(session)
  const args = ['click', '--selector', selector, '--session', session, '--context', contextId, '--json']
  if (options.expect) args.push('--expect', JSON.stringify(options.expect))
  const res = await runBsk(args, { timeoutMs: options.timeoutMs ?? 60_000 })
  const data = parseJsonReply(res.stdout + res.stderr)
  if (!data || (data.message && !data.x && !data.used_ref)) {
    const raw = (res.stdout + res.stderr).slice(0, 300)
    const error = new Error(`click 失败：${raw}`)
    error.sessionGone = /session not registered|session_idle_timeout/.test(raw)
    throw error
  }
  return data
}

/**
 * 取某一页：① 会话重探/重建 ② 读当前页 ③ 页号不符先补翻。
 *
 * @param {object} options
 * @param {string} options.session
 * @param {number} options.target 目标页号
 * @param {string} options.rowsJs 取数用的 JS（返回 {page, rows, next_disabled}）
 * @param {string} [options.nextSelector] 「下一页」按钮的选择器（必须限域）
 * @param {(ms:number)=>Promise<void>} [options.pace] 每次翻页前的等待
 * @param {(payload:object)=>boolean} [options.pageOk] 自定义页号判定
 */
export async function fetchPage(options) {
  const {
    session: initialSession,
    target,
    rowsJs,
    nextSelector,
    pace,
    url,
    maxHops = SESSION_POLICY.maxSyncHops,
  } = options

  let session = initialSession
  const resumed = await resumeSession(session, { url })
  session = resumed.session

  const readOnce = async () => {
    const { value } = await evaluate(session, rowsJs, { unverified: true, url })
    if (!value) throw new Error('取数回包为空')
    if (value.err) throw new Error(`页面报错：${value.err}`)
    return value
  }

  let payload = await readOnce()
  let current = uiPageNo(payload)

  if (current === null) {
    // 读不到页号就不补翻，交给调用方用行集指纹判据兜底
    return { session, payload, current: null, hopped: 0 }
  }
  if (current === target) {
    return { session, payload, current, hopped: 0 }
  }
  if (current > target) {
    throw new Error(`UI 已在第 ${current} 页（> 目标 ${target}），无法回退，停手`)
  }

  let hopped = 0
  while (current < target) {
    if (hopped >= maxHops) {
      throw new Error(`补翻页超过 ${maxHops} 跳仍未到第 ${target} 页，停手`)
    }
    if (pace) await pace()
    if (!nextSelector) throw new Error('需要补翻页但没给 nextSelector')

    await clickSelector(session, nextSelector)
    hopped += 1
    payload = await readOnce()
    const next = uiPageNo(payload)
    if (next === null) throw new Error('补翻页后读不到 UI 页号，停手')
    if (next === current) throw new Error(`补翻页无动作（页码仍为 ${current}），停手`)
    current = next
  }

  return { session, payload, current, hopped }
}

/** 行集指纹：判断"这一页和上一页是不是同一批数据"。 */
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
