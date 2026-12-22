// 邮箱送达验证：MX 查询、SMTP RCPT 探测、catch-all 检测，结论映射到插件的验证状态。
// 所有网络 I/O 通过 deps 注入。生产传入 node:dns/promises 的 resolveMx 与 node:net 的 connect，测试传假实现。
// 两条硬规则来自 358 个真实地址的探测分布：
// 1. IP_BLOCKED 映射成 timeout。验证机出口 IP 被灰名单时，地址本身没有问题。
// 2. catch-all 是三态。null 表示当前环境下判不了，不能当成 false。

// 验证状态与 lib/model.js 第 68 行的 VERIFY_STATUSES 保持一致。
// 这里不 import model.js，避免本模块与其他改动互相牵连。改动时要两边同步。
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

// SMTP 探测结果的取值范围。
export const OUTCOMES = [
  'ACCEPT',
  'USER_NOT_FOUND',
  'IP_BLOCKED',
  'GREYLIST',
  'REJECT',
  'TIMEOUT',
  'CLOSED',
  'NET_ERROR',
  'BANNER_MISMATCH',
]

const SMTP_PORT = 25
const DEFAULT_TIMEOUT_MS = 15000
const DEFAULT_FROM_ADDRESS = 'noreply@example.com'
const DEFAULT_HELO_NAME = 'mail.example.com'
const DEFAULT_SAMPLES = 2
const MAX_SAMPLES = 3
const RANDOM_PREFIX = 'zz-nonexistent-'
const RANDOM_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

// 报文特征词。判定顺序固定：先看是不是地址不存在，再看是不是我方 IP 被拦，最后才落普通拒绝。
const USER_NOT_FOUND_PATTERNS = [
  'user not found',
  'no such user',
  'does not exist',
  'unknown',
  'invalid recipient',
  'recipient rejected',
  'no mailbox',
]

const IP_BLOCKED_PATTERNS = [
  '5.7.',
  'client host',
  'blocked',
  'blacklist',
  'block list',
  'spam',
  'reputation',
  'service unavailable',
]

const GREYLIST_PATTERNS = ['greylist', 'grey list', 'try again', '4.7.', 'temporarily']

// RCPT 阶段 250 与 251 都表示收件人可投递。251 是转发到其他地址，仍然算可达。
const ACCEPT_CODES = new Set(['250', '251'])

function toIso(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return new Date().toISOString()
  return date.toISOString()
}

function normalizeExchange(value) {
  return String(value ?? '').trim().replace(/\.$/, '').toLowerCase()
}

function includesAny(text, patterns) {
  return patterns.some((pattern) => text.includes(pattern))
}

/**
 * 查询域名的 MX 记录。
 * 区分 ENODATA（域名存在但不收邮件）与 ENOTFOUND（域名不存在）。
 * 全部 exchange 为空或是根域 "." 时按无 MX 处理。
 */
export async function resolveMx(domain, deps) {
  const name = String(domain ?? '').trim().toLowerCase().replace(/\.$/, '')
  if (!name) return { ok: false, servers: [], error: 'ENODATA' }
  if (typeof deps?.resolveMx !== 'function') throw new Error('缺少注入的 resolveMx')

  let records
  try {
    records = await deps.resolveMx(name)
  } catch (err) {
    // 只有 ENOTFOUND 说明域名不存在，其余（含 ENODATA）都按域名不收邮件处理。
    const code = typeof err?.code === 'string' && err.code ? err.code : 'ENODATA'
    return { ok: false, servers: [], error: code }
  }

  const list = Array.isArray(records) ? records : []
  const servers = list
    .map((record) => ({
      priority: Number.isFinite(Number(record?.priority)) ? Number(record.priority) : 0,
      exchange: normalizeExchange(record?.exchange),
    }))
    .filter((record) => record.exchange && record.exchange !== '.')
    .sort((left, right) => left.priority - right.priority)
    .map((record) => record.exchange)

  if (servers.length === 0) return { ok: false, servers: [], error: 'ENODATA' }
  return { ok: true, servers, error: '' }
}

/**
 * 把单条响应判定成探测结果。
 * 判定顺序：可投递码、地址不存在特征、IP 被拦特征、灰名单、普通 5xx。
 * 顺序不能换。5.7.1 也是 5xx，但它说明我方 IP 被拦，不是地址问题。
 */
function classifyFailure(code, message) {
  const text = String(message ?? '').toLowerCase()
  const numeric = Number(code)

  if (includesAny(text, USER_NOT_FOUND_PATTERNS)) return 'USER_NOT_FOUND'
  // 5.1.1 是 user unknown 的标准增强码，报文里未必写 "user not found"。
  if (['550', '551', '553'].includes(code) && /5\.1\.1/.test(text)) return 'USER_NOT_FOUND'

  if (includesAny(text, IP_BLOCKED_PATTERNS)) return 'IP_BLOCKED'

  if (includesAny(text, GREYLIST_PATTERNS)) return 'GREYLIST'

  if (numeric >= 400 && numeric < 500) {
    // 4xx 全部是临时失败。报文不带特征词的 4xx 也落 GREYLIST，不能落 REJECT，
    // 否则临时失败会被当成地址无效而否决通道。
    return 'GREYLIST'
  }
  return 'REJECT'
}

function classifyRcpt(code, message) {
  if (ACCEPT_CODES.has(code)) return 'ACCEPT'
  return classifyFailure(code, message)
}

/**
 * 一个 SMTP 探测结果到插件验证状态的映射。
 * IP_BLOCKED、GREYLIST 以及连接类失败全部映射成 timeout，不能落成 smtp_invalid。
 * smtp_invalid 在评分逻辑里会否决整条通道，误判的代价高于判不出来。
 */
export function mapOutcomeToStatus(outcome) {
  switch (outcome) {
    case 'ACCEPT':
      return 'smtp_valid'
    case 'USER_NOT_FOUND':
      return 'smtp_invalid'
    case 'REJECT':
      return 'smtp_invalid'
    case 'IP_BLOCKED':
      return 'timeout'
    case 'GREYLIST':
      return 'timeout'
    case 'TIMEOUT':
      return 'timeout'
    case 'CLOSED':
      return 'timeout'
    case 'NET_ERROR':
      return 'timeout'
    case 'BANNER_MISMATCH':
      return 'timeout'
    default:
      // 未知结果不否决通道。
      return 'timeout'
  }
}

/**
 * 建立一次 SMTP 会话的读取通道。
 * 按行解析响应，支持 "250-" 开头的多行响应。响应先到就排队，请求方随后取。
 */
function createSession(socket, timeoutMs) {
  const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const queue = []
  const waiters = []
  let buffer = ''
  let pending = null
  let terminal = null
  let disposed = false

  const settle = (event) => {
    if (terminal) return
    terminal = event
    while (waiters.length > 0) waiters.shift()(event)
  }

  const push = (response) => {
    if (waiters.length > 0) waiters.shift()(response)
    else queue.push(response)
  }

  const consumeLine = (line) => {
    const match = /^(\d{3})([- ])\s?(.*)$/.exec(line)
    if (!match) {
      // 不以三位码开头的行属于上一条响应正文的续行。
      if (pending) pending.lines.push(line)
      return
    }
    const [, code, separator, text] = match
    if (separator === '-') {
      if (!pending || pending.code !== code) pending = { code, lines: [] }
      if (text) pending.lines.push(text)
      return
    }
    const carry = pending && pending.code === code ? pending.lines : []
    pending = null
    const lines = text ? carry.concat(text) : carry
    push({ kind: 'response', code, message: lines.join(' ').trim() })
  }

  const onData = (chunk) => {
    buffer += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '')
      buffer = buffer.slice(index + 1)
      if (line.trim()) consumeLine(line)
      index = buffer.indexOf('\n')
    }
  }

  const onError = (err) => settle({ kind: 'error', code: err?.code || 'NET_ERROR', message: err?.message || '' })
  const onClose = () => settle({ kind: 'closed' })

  // 计时器不 unref。等待中的虚拟连接不占句柄，unref 会让进程在等待期间直接退出。
  const timer = setTimeout(() => settle({ kind: 'timeout' }), limit)

  socket.on('data', onData)
  socket.on('error', onError)
  socket.on('close', onClose)
  socket.on('end', onClose)

  const next = () => {
    if (queue.length > 0) return Promise.resolve(queue.shift())
    if (terminal) return Promise.resolve(terminal)
    return new Promise((resolve) => waiters.push(resolve))
  }

  const write = (text) => {
    if (terminal) return
    try {
      socket.write(text)
    } catch (err) {
      settle({ kind: 'error', code: err?.code || 'NET_ERROR', message: err?.message || '' })
    }
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    clearTimeout(timer)
    socket.removeListener?.('data', onData)
    socket.removeListener?.('error', onError)
    socket.removeListener?.('close', onClose)
    socket.removeListener?.('end', onClose)
    try {
      socket.end?.()
    } catch {
      // 结束阶段的异常不影响已有结论。
    }
    try {
      socket.destroy?.()
    } catch {
      // 同上。
    }
  }

  return { next, write, dispose }
}

function eventOutcome(event) {
  if (event?.kind === 'timeout') return { outcome: 'TIMEOUT', code: '', message: '' }
  if (event?.kind === 'closed') return { outcome: 'CLOSED', code: '', message: '' }
  if (event?.kind === 'error') return { outcome: 'NET_ERROR', code: event.code || '', message: event.message || '' }
  return { outcome: 'NET_ERROR', code: '', message: '' }
}

/**
 * 对一个地址做一次 SMTP RCPT 探测。
 * 会话顺序：等服务端 220、EHLO、MAIL FROM、RCPT TO、QUIT。
 * connect 由 deps 注入，测试传假 socket。socket 形状对齐 net.Socket。
 */
export async function probeSmtp(input, deps) {
  const startedAt = Date.now()
  const server = String(input?.server ?? '')
  const address = String(input?.address ?? '')
  const fromAddress = String(input?.fromAddress || DEFAULT_FROM_ADDRESS)
  const heloName = String(input?.heloName || DEFAULT_HELO_NAME)
  const timeoutMs = Number.isFinite(input?.timeoutMs) ? input.timeoutMs : DEFAULT_TIMEOUT_MS

  const result = (outcome, code = '', message = '') => ({
    outcome,
    code,
    message,
    server,
    elapsedMs: Math.max(0, Date.now() - startedAt),
  })

  if (typeof deps?.connect !== 'function') throw new Error('缺少注入的 connect')
  if (!server) return result('NET_ERROR', 'ENOTFOUND', '缺少 MX 主机名')

  let socket
  try {
    socket = deps.connect(server, SMTP_PORT)
  } catch (err) {
    return result('NET_ERROR', err?.code || 'ECONNREFUSED', err?.message || '')
  }
  if (!socket) return result('NET_ERROR', 'ECONNREFUSED', '连接未建立')

  const session = createSession(socket, timeoutMs)
  try {
    const greeting = await session.next()
    if (greeting.kind !== 'response') {
      const event = eventOutcome(greeting)
      return result(event.outcome, event.code, event.message)
    }
    if (greeting.code !== '220') {
      // 首行不是 220 时，被拦的报文仍按 IP_BLOCKED 处理，其余记 BANNER_MISMATCH。
      const early = classifyFailure(greeting.code, greeting.message)
      if (early === 'IP_BLOCKED' || early === 'GREYLIST' || early === 'USER_NOT_FOUND') {
        return result(early, greeting.code, greeting.message)
      }
      return result('BANNER_MISMATCH', greeting.code, greeting.message)
    }

    session.write(`EHLO ${heloName}\r\n`)
    const ehlo = await session.next()
    if (ehlo.kind !== 'response') {
      const event = eventOutcome(ehlo)
      return result(event.outcome, event.code, event.message)
    }
    if (!ehlo.code.startsWith('2')) {
      return result(classifyFailure(ehlo.code, ehlo.message), ehlo.code, ehlo.message)
    }

    session.write(`MAIL FROM:<${fromAddress}>\r\n`)
    const mailFrom = await session.next()
    if (mailFrom.kind !== 'response') {
      const event = eventOutcome(mailFrom)
      return result(event.outcome, event.code, event.message)
    }
    if (!mailFrom.code.startsWith('2')) {
      return result(classifyFailure(mailFrom.code, mailFrom.message), mailFrom.code, mailFrom.message)
    }

    session.write(`RCPT TO:<${address}>\r\n`)
    const rcpt = await session.next()
    if (rcpt.kind !== 'response') {
      const event = eventOutcome(rcpt)
      return result(event.outcome, event.code, event.message)
    }

    const outcome = classifyRcpt(rcpt.code, rcpt.message)
    // RCPT 结论已定，尽早退出会话。QUIT 失败不影响结论。
    session.write('QUIT\r\n')
    return result(outcome, rcpt.code, rcpt.message)
  } finally {
    session.dispose()
  }
}

function randomSuffix(length = 8) {
  let text = ''
  for (let index = 0; index < length; index += 1) {
    text += RANDOM_ALPHABET[Math.floor(Math.random() * RANDOM_ALPHABET.length)]
  }
  return text
}

function randomAddressFor(domain) {
  return `${RANDOM_PREFIX}${randomSuffix(8)}@${domain}`
}

function dominantOutcome(outcomes) {
  const counts = new Map()
  for (const outcome of outcomes) counts.set(outcome, (counts.get(outcome) ?? 0) + 1)
  let best = ''
  let bestCount = -1
  for (const [outcome, count] of counts) {
    if (count > bestCount) {
      best = outcome
      bestCount = count
    }
  }
  return best
}

/**
 * 用随机生成的不存在地址投递，判断域名是否全收。
 * 返回三态。任意一次 ACCEPT 判为全收，全部明确拒绝判为不全收，其余情况判不了。
 * 判不了时不能当 false，否则会把全收域名下的随机地址结论当有效结论用。
 */
export async function detectCatchAll(input, deps) {
  const domain = String(input?.domain ?? '').trim().toLowerCase()
  const servers = Array.isArray(input?.servers) ? input.servers.filter(Boolean) : []
  const fromAddress = String(input?.fromAddress || DEFAULT_FROM_ADDRESS)
  const timeoutMs = Number.isFinite(input?.timeoutMs) ? input.timeoutMs : DEFAULT_TIMEOUT_MS
  const requested = Number.isFinite(input?.samples) ? Math.floor(input.samples) : DEFAULT_SAMPLES
  const samples = Math.min(MAX_SAMPLES, Math.max(1, requested))

  if (servers.length === 0) {
    return { catchAll: null, probed: 0, accepted: 0, randomAddresses: [], reason: 'NO_MX' }
  }

  const probe = typeof deps?.probeSmtp === 'function' ? deps.probeSmtp : probeSmtp
  const randomAddresses = []
  const outcomes = []
  let accepted = 0

  for (let index = 0; index < samples; index += 1) {
    const address = randomAddressFor(domain)
    randomAddresses.push(address)
    const server = servers[index % servers.length]
    const probed = await probe({ server, address, fromAddress, timeoutMs }, deps)
    outcomes.push(probed?.outcome || 'NET_ERROR')
    if (probed?.outcome === 'ACCEPT') accepted += 1
  }

  if (accepted > 0) {
    return { catchAll: true, probed: samples, accepted, randomAddresses, reason: '' }
  }

  const definitive = outcomes.every((outcome) => outcome === 'USER_NOT_FOUND' || outcome === 'REJECT')
  if (definitive) {
    return { catchAll: false, probed: samples, accepted: 0, randomAddresses, reason: '' }
  }

  return {
    catchAll: null,
    probed: samples,
    accepted,
    randomAddresses,
    reason: dominantOutcome(outcomes),
  }
}

// 本地部分与域名都非空，域名含点号，且不出现空白与连续点号。
function parseAddress(address) {
  const text = String(address ?? '').trim()
  if (!text || /\s/.test(text)) return null
  const at = text.lastIndexOf('@')
  if (at <= 0 || at !== text.indexOf('@')) return null
  const local = text.slice(0, at)
  const domain = text.slice(at + 1).toLowerCase()
  if (!local || !domain) return null
  if (!domain.includes('.')) return null
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return null
  if (!/^[a-z0-9.-]+$/.test(domain)) return null
  return { local, domain }
}

/**
 * 完整验证流程：语法、MX、catch-all、单地址探测。
 * catchAllCache 是域名级结论的复用表，键为域名，值为 true / false / null。
 * deps.detectCatchAll 与 deps.probeSmtp 是可选的替换点，测试用来统计调用次数，生产不传。
 */
export async function verifyAddress(input, deps) {
  const startedAt = Date.now()
  const clock = typeof deps?.now === 'function' ? deps.now : () => new Date()
  const address = String(input?.address ?? '').trim()
  const fromAddress = String(input?.fromAddress || DEFAULT_FROM_ADDRESS)
  const timeoutMs = Number.isFinite(input?.timeoutMs) ? input.timeoutMs : DEFAULT_TIMEOUT_MS
  const probedAt = toIso(clock())

  const base = {
    address,
    domain: '',
    status: 'unverified',
    outcome: '',
    code: '',
    message: '',
    mx: [],
    catchAll: null,
    probedAt,
    note: '',
    elapsedMs: 0,
  }
  const done = (patch) => ({
    ...base,
    ...patch,
    elapsedMs: Math.max(0, Date.now() - startedAt),
  })

  const parsed = parseAddress(address)
  if (!parsed) return done({ note: 'syntax_invalid' })
  base.domain = parsed.domain

  const mx = await resolveMx(parsed.domain, deps)
  if (!mx.ok || mx.servers.length === 0) {
    return done({ status: 'timeout', note: 'no_mx', mx: [], catchAll: null })
  }
  const servers = mx.servers
  base.mx = servers

  const detect = typeof deps?.detectCatchAll === 'function' ? deps.detectCatchAll : detectCatchAll
  const probe = typeof deps?.probeSmtp === 'function' ? deps.probeSmtp : probeSmtp
  const cache = input?.catchAllCache instanceof Map ? input.catchAllCache : null

  let catchAll = null
  if (cache && cache.has(parsed.domain)) {
    catchAll = cache.get(parsed.domain) ?? null
  } else {
    const detected = await detect({ domain: parsed.domain, servers, fromAddress, timeoutMs }, deps)
    catchAll = detected?.catchAll ?? null
    if (cache) cache.set(parsed.domain, catchAll)
  }

  if (catchAll === true) {
    // 全收域名下任何单地址结论都不可信，直接给 catchall，省掉一次连接。
    return done({ status: 'catchall', catchAll: true, note: 'catchall' })
  }

  const probed = await probe({
    server: servers[0],
    address,
    fromAddress,
    timeoutMs,
    heloName: input?.heloName,
  }, deps)

  const outcome = probed?.outcome || 'NET_ERROR'
  return done({
    status: mapOutcomeToStatus(outcome),
    outcome,
    code: probed?.code || '',
    message: probed?.message || '',
    catchAll,
    note: '',
  })
}
