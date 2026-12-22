// 邮箱验证模块的离线测试。所有 deps 都是假实现，不连网。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import {
  VERIFY_STATUSES,
  resolveMx,
  probeSmtp,
  mapOutcomeToStatus,
  detectCatchAll,
  verifyAddress,
} from '../lib/research/mailverify.js'

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (err) {
    results.push(['fail', label, err.message])
  }
}

// 假 socket：EventEmitter 加 write 记录。
// 建立后先送出 script[0]（服务端主动问候），之后每次 write 送出下一个响应。
// script 用完后再 write 不产生响应，用来模拟超时。
function fakeSocket(script) {
  const socket = new EventEmitter()
  const pending = [...script]
  const writes = []
  const emitNext = () => {
    if (pending.length === 0) return
    const next = pending.shift()
    if (next && next.__error) {
      const err = new Error(next.message || 'socket error')
      err.code = next.code
      socket.emit('error', err)
      return
    }
    socket.emit('data', next)
  }
  socket.writes = writes
  socket.write = (text) => {
    writes.push(text)
    setImmediate(emitNext)
    return true
  }
  socket.end = () => {}
  socket.destroy = () => {}
  setImmediate(emitNext)
  return socket
}

// 一次正常会话的完整响应脚本。
const OK_SESSION = [
  '220 mx1.b.com ESMTP\r\n',
  '250-mx1.b.com\r\n250-PIPELINING\r\n250-SIZE 10240000\r\n250 HELP\r\n',
  '250 2.1.0 Ok\r\n',
  '250 2.1.5 Ok\r\n',
  '221 2.0.0 Bye\r\n',
]

// 构造一次 RCPT 回指定报文的会话脚本。
const rcptSession = (code, message) => [
  '220 mx1.b.com ESMTP\r\n',
  '250 mx1.b.com\r\n',
  '250 2.1.0 Ok\r\n',
  `${code} ${message}\r\n`,
  '221 2.0.0 Bye\r\n',
]

function connectReturning(socket) {
  return () => socket
}

async function probeMessage(code, message, extra = {}) {
  return probeSmtp(
    {
      server: 'mx1.b.com',
      address: 'a@b.com',
      fromAddress: 'noreply@example.com',
      timeoutMs: 2000,
      ...extra,
    },
    { connect: connectReturning(fakeSocket(rcptSession(code, message))) },
  )
}

// ===========================================================================
// 一、状态常量
// ===========================================================================

await test('VERIFY_STATUSES 与 model.js 的八个状态一致', () => {
  assert.deepEqual(VERIFY_STATUSES, [
    'unverified',
    'mx_ok',
    'smtp_valid',
    'smtp_invalid',
    'catchall',
    'timeout',
    'hard_bounce',
    'soft_bounce',
  ])
  assert.equal(VERIFY_STATUSES.length, 8)
})

// ===========================================================================
// 二、mapOutcomeToStatus 九条映射
// ===========================================================================

await test('映射：ACCEPT -> smtp_valid', () => {
  assert.equal(mapOutcomeToStatus('ACCEPT'), 'smtp_valid')
})

await test('映射：USER_NOT_FOUND -> smtp_invalid', () => {
  assert.equal(mapOutcomeToStatus('USER_NOT_FOUND'), 'smtp_invalid')
})

await test('映射：REJECT -> smtp_invalid', () => {
  assert.equal(mapOutcomeToStatus('REJECT'), 'smtp_invalid')
})

await test('映射：IP_BLOCKED -> timeout，且不是 smtp_invalid', () => {
  assert.equal(mapOutcomeToStatus('IP_BLOCKED'), 'timeout')
  assert.notEqual(mapOutcomeToStatus('IP_BLOCKED'), 'smtp_invalid')
})

await test('映射：GREYLIST -> timeout', () => {
  assert.equal(mapOutcomeToStatus('GREYLIST'), 'timeout')
})

await test('映射：TIMEOUT -> timeout', () => {
  assert.equal(mapOutcomeToStatus('TIMEOUT'), 'timeout')
})

await test('映射：CLOSED -> timeout', () => {
  assert.equal(mapOutcomeToStatus('CLOSED'), 'timeout')
})

await test('映射：NET_ERROR -> timeout', () => {
  assert.equal(mapOutcomeToStatus('NET_ERROR'), 'timeout')
})

await test('映射：BANNER_MISMATCH -> timeout', () => {
  assert.equal(mapOutcomeToStatus('BANNER_MISMATCH'), 'timeout')
})

await test('映射结果全部落在 VERIFY_STATUSES 里', () => {
  for (const outcome of ['ACCEPT', 'USER_NOT_FOUND', 'REJECT', 'IP_BLOCKED', 'GREYLIST', 'TIMEOUT', 'CLOSED', 'NET_ERROR', 'BANNER_MISMATCH']) {
    assert.ok(VERIFY_STATUSES.includes(mapOutcomeToStatus(outcome)), `${outcome} 映射出未知状态`)
  }
})

// ===========================================================================
// 三、SMTP 报文判定
// ===========================================================================

await test('真实报文 550 5.7.1 Client host 判 IP_BLOCKED 并映射成 timeout', async () => {
  const hit = await probeMessage('550', '5.7.1 Service unavailable, Client host [222.139.11.174]')
  assert.equal(hit.outcome, 'IP_BLOCKED')
  assert.equal(mapOutcomeToStatus(hit.outcome), 'timeout')
  assert.notEqual(mapOutcomeToStatus(hit.outcome), 'smtp_invalid')
  assert.equal(hit.code, '550')
})

await test('550 5.1.1 User not found 判 USER_NOT_FOUND 并映射成 smtp_invalid', async () => {
  const hit = await probeMessage('550', '5.1.1 User not found')
  assert.equal(hit.outcome, 'USER_NOT_FOUND')
  assert.equal(mapOutcomeToStatus(hit.outcome), 'smtp_invalid')
})

await test('550 5.1.1 Recipient address rejected: User unknown 判 USER_NOT_FOUND', async () => {
  const hit = await probeMessage('550', '5.1.1 <a@b.com>: Recipient address rejected: User unknown')
  assert.equal(hit.outcome, 'USER_NOT_FOUND')
})

await test('550 5.1.1 报文不含特征词时靠增强码判 USER_NOT_FOUND', async () => {
  const hit = await probeMessage('550', '5.1.1 <a@b.com> recipient address invalid')
  assert.equal(hit.outcome, 'USER_NOT_FOUND')
})

await test('451 4.7.1 Greylisting 判 GREYLIST 并映射成 timeout', async () => {
  const hit = await probeMessage('451', '4.7.1 Greylisting in action, please try again later')
  assert.equal(hit.outcome, 'GREYLIST')
  assert.equal(mapOutcomeToStatus(hit.outcome), 'timeout')
})

await test('250 2.1.5 Ok 判 ACCEPT 并映射成 smtp_valid', async () => {
  const hit = await probeMessage('250', '2.1.5 Ok')
  assert.equal(hit.outcome, 'ACCEPT')
  assert.equal(mapOutcomeToStatus(hit.outcome), 'smtp_valid')
  assert.equal(hit.code, '250')
})

await test('250 2.1.1 <a@b.com> OK 判 ACCEPT', async () => {
  const hit = await probeMessage('250', '2.1.1 <a@b.com> OK')
  assert.equal(hit.outcome, 'ACCEPT')
})

await test('251 转发也判 ACCEPT', async () => {
  const hit = await probeMessage('251', '2.1.5 User not local; will forward')
  assert.equal(hit.outcome, 'ACCEPT')
})

await test('其它 5xx 判 REJECT 并映射成 smtp_invalid', async () => {
  const hit = await probeMessage('554', '5.6.0 Message refused by policy')
  assert.equal(hit.outcome, 'REJECT')
  assert.equal(mapOutcomeToStatus(hit.outcome), 'smtp_invalid')
})

await test('IP_BLOCKED 特征优先于普通 5xx 拒绝', async () => {
  const hit = await probeMessage('550', '5.7.1 Our system has detected spam from your IP')
  assert.equal(hit.outcome, 'IP_BLOCKED')
})

await test('USER_NOT_FOUND 特征优先于 IP_BLOCKED 特征', async () => {
  const hit = await probeMessage('550', '5.1.1 User not found, sender blocked')
  assert.equal(hit.outcome, 'USER_NOT_FOUND')
})

// ===========================================================================
// 四、SMTP 会话状态机
// ===========================================================================

await test('会话按 EHLO / MAIL FROM / RCPT TO / QUIT 顺序发包', async () => {
  const socket = fakeSocket(OK_SESSION)
  const hit = await probeSmtp(
    { server: 'mx1.b.com', address: 'a@b.com', fromAddress: 'noreply@example.com', timeoutMs: 2000 },
    { connect: connectReturning(socket) },
  )
  assert.equal(hit.outcome, 'ACCEPT')
  assert.deepEqual(socket.writes, [
    'EHLO mail.example.com\r\n',
    'MAIL FROM:<noreply@example.com>\r\n',
    'RCPT TO:<a@b.com>\r\n',
    'QUIT\r\n',
  ])
})

await test('多行 250 响应能拼成完整问候', async () => {
  const captured = []
  const socket = fakeSocket([
    '220 mx1.b.com ESMTP\r\n',
    '250-mx1.b.com\r\n250-PIPELINING\r\n250 AUTH PLAIN\r\n',
    '250 2.1.0 Ok\r\n',
    '250 2.1.5 Ok\r\n',
    '221 Bye\r\n',
  ])
  const hit = await probeSmtp(
    { server: 'mx1.b.com', address: 'a@b.com', timeoutMs: 2000 },
    { connect: connectReturning(socket) },
  )
  captured.push(hit)
  assert.equal(hit.outcome, 'ACCEPT')
  assert.equal(captured.length, 1)
})

await test('数据被拆成多个 chunk 仍能按行解析', async () => {
  const socket = new EventEmitter()
  socket.write = () => true
  socket.end = () => {}
  socket.destroy = () => {}
  const script = [
    '220 mx1.b.com ESMTP\r\n',
    '250 mx1.b.com\r\n',
    '250 2.1.0 Ok\r\n',
    '250 2.1.5 Ok\r\n',
    '221 Bye\r\n',
  ]
  let index = 0
  const emitNext = () => {
    const next = script[index]
    index += 1
    if (!next) return
    // 在行中间切开，验证缓冲区拼接。
    const cut = Math.max(1, Math.floor(next.length / 2))
    setImmediate(() => {
      socket.emit('data', next.slice(0, cut))
      setTimeout(() => socket.emit('data', next.slice(cut)), 1)
    })
  }
  socket.on('data', () => {})
  setImmediate(emitNext)
  socket.write = () => {
    setImmediate(emitNext)
    return true
  }
  const hit = await probeSmtp({ server: 'mx1.b.com', address: 'a@b.com', timeoutMs: 2000 }, { connect: () => socket })
  assert.equal(hit.outcome, 'ACCEPT')
})

await test('connect 抛错时判 NET_ERROR 并带上错误码', async () => {
  const hit = await probeSmtp(
    { server: 'mx1.b.com', address: 'a@b.com', timeoutMs: 2000 },
    {
      connect: () => {
        const err = new Error('connection refused')
        err.code = 'ECONNREFUSED'
        throw err
      },
    },
  )
  assert.equal(hit.outcome, 'NET_ERROR')
  assert.equal(hit.code, 'ECONNREFUSED')
  assert.equal(mapOutcomeToStatus(hit.outcome), 'timeout')
})

await test('socket 触发 error 事件时判 NET_ERROR', async () => {
  const socket = fakeSocket([{ __error: true, code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND' }])
  const hit = await probeSmtp({ server: 'mx1.b.com', address: 'a@b.com', timeoutMs: 2000 }, { connect: () => socket })
  assert.equal(hit.outcome, 'NET_ERROR')
  assert.equal(hit.code, 'ENOTFOUND')
})

await test('连接在 RCPT 之前关闭判 CLOSED', async () => {
  const socket = fakeSocket(['220 mx1.b.com ESMTP\r\n'])
  socket.on('data', () => setImmediate(() => socket.emit('close')))
  const hit = await probeSmtp({ server: 'mx1.b.com', address: 'a@b.com', timeoutMs: 2000 }, { connect: () => socket })
  assert.equal(hit.outcome, 'CLOSED')
  assert.equal(mapOutcomeToStatus(hit.outcome), 'timeout')
})

await test('首行不是 220 判 BANNER_MISMATCH', async () => {
  const socket = fakeSocket(['554 mx1.b.com ESMTP not accepting connections\r\n'])
  const hit = await probeSmtp({ server: 'mx1.b.com', address: 'a@b.com', timeoutMs: 2000 }, { connect: () => socket })
  assert.equal(hit.outcome, 'BANNER_MISMATCH')
  assert.equal(mapOutcomeToStatus(hit.outcome), 'timeout')
})

await test('服务端始终不响应判 TIMEOUT', async () => {
  const socket = fakeSocket([])
  const hit = await probeSmtp({ server: 'mx1.b.com', address: 'a@b.com', timeoutMs: 40 }, { connect: () => socket })
  assert.equal(hit.outcome, 'TIMEOUT')
  assert.equal(mapOutcomeToStatus(hit.outcome), 'timeout')
})

// ===========================================================================
// 五、resolveMx
// ===========================================================================

await test('MX 按 priority 升序返回，去点去重', async () => {
  const out = await resolveMx('B.com', {
    resolveMx: async () => [
      { priority: 20, exchange: 'mx2.b.com.' },
      { priority: 10, exchange: 'mx1.b.com.' },
    ],
  })
  assert.deepEqual(out, { ok: true, servers: ['mx1.b.com', 'mx2.b.com'], error: '' })
})

await test('ENODATA 不抛异常，返回 ok:false', async () => {
  const out = await resolveMx('nomail.example', {
    resolveMx: async () => {
      const err = new Error('queryMx ENODATA')
      err.code = 'ENODATA'
      throw err
    },
  })
  assert.equal(out.ok, false)
  assert.deepEqual(out.servers, [])
  assert.equal(out.error, 'ENODATA')
})

await test('ENOTFOUND 与 ENODATA 区分开', async () => {
  const out = await resolveMx('no-such-domain.example', {
    resolveMx: async () => {
      const err = new Error('queryMx ENOTFOUND')
      err.code = 'ENOTFOUND'
      throw err
    },
  })
  assert.equal(out.ok, false)
  assert.equal(out.error, 'ENOTFOUND')
})

await test('全部 exchange 为空或点号时按无 MX 处理', async () => {
  const out = await resolveMx('nullmx.example', {
    resolveMx: async () => [
      { priority: 0, exchange: '.' },
      { priority: 10, exchange: '' },
    ],
  })
  assert.equal(out.ok, false)
  assert.equal(out.error, 'ENODATA')
})

// ===========================================================================
// 六、detectCatchAll 三态
// ===========================================================================

const catchAllDeps = (outcomes) => {
  let calls = 0
  const addresses = []
  return {
    deps: {
      probeSmtp: async (input) => {
        calls += 1
        addresses.push(input.address)
        return { outcome: outcomes[Math.min(calls - 1, outcomes.length - 1)], code: '', message: '' }
      },
    },
    calls: () => calls,
    addresses: () => addresses,
  }
}

await test('catch-all：三次 ACCEPT 判 true', async () => {
  const fake = catchAllDeps(['ACCEPT', 'ACCEPT', 'ACCEPT'])
  const out = await detectCatchAll(
    { domain: 'ibm.com', servers: ['mx1.ibm.com'], samples: 3, fromAddress: 'noreply@example.com', timeoutMs: 1000 },
    fake.deps,
  )
  assert.equal(out.catchAll, true)
  assert.equal(out.accepted, 3)
  assert.equal(out.probed, 3)
  assert.equal(out.randomAddresses.length, 3)
})

await test('catch-all：随机地址格式为 zz-nonexistent- 加八位小写字母数字', async () => {
  const fake = catchAllDeps(['USER_NOT_FOUND'])
  const out = await detectCatchAll({ domain: 'b.com', servers: ['mx1.b.com'], samples: 2 }, fake.deps)
  assert.equal(out.randomAddresses.length, 2)
  for (const address of out.randomAddresses) {
    assert.match(address, /^zz-nonexistent-[a-z0-9]{8}@b\.com$/)
  }
  assert.notEqual(out.randomAddresses[0], out.randomAddresses[1])
})

await test('catch-all：三次 USER_NOT_FOUND 判 false', async () => {
  const fake = catchAllDeps(['USER_NOT_FOUND', 'USER_NOT_FOUND', 'USER_NOT_FOUND'])
  const out = await detectCatchAll(
    { domain: 'goertek.com', servers: ['mx1.goertek.com'], samples: 3, timeoutMs: 1000 },
    fake.deps,
  )
  assert.equal(out.catchAll, false)
  assert.equal(out.accepted, 0)
  assert.equal(out.reason, '')
})

await test('catch-all：USER_NOT_FOUND 与 REJECT 混合仍判 false', async () => {
  const fake = catchAllDeps(['USER_NOT_FOUND', 'REJECT'])
  const out = await detectCatchAll({ domain: 'maihoang.vn', servers: ['mx1.maihoang.vn'], samples: 2 }, fake.deps)
  assert.equal(out.catchAll, false)
})

await test('catch-all：两次 IP_BLOCKED 判 null 且 reason 为 IP_BLOCKED', async () => {
  const fake = catchAllDeps(['IP_BLOCKED', 'IP_BLOCKED'])
  const out = await detectCatchAll(
    { domain: 'us.ibm.com', servers: ['mx1.us.ibm.com'], samples: 2, timeoutMs: 1000 },
    fake.deps,
  )
  assert.equal(out.catchAll, null)
  assert.notEqual(out.catchAll, false)
  assert.equal(out.reason, 'IP_BLOCKED')
  assert.equal(out.accepted, 0)
  assert.equal(out.probed, 2)
})

await test('catch-all：TIMEOUT 与 IP_BLOCKED 混合判 null', async () => {
  const fake = catchAllDeps(['TIMEOUT', 'IP_BLOCKED'])
  const out = await detectCatchAll({ domain: 'sei.co.jp', servers: ['mx.sei.co.jp'], samples: 2 }, fake.deps)
  assert.equal(out.catchAll, null)
  assert.ok(['TIMEOUT', 'IP_BLOCKED'].includes(out.reason))
})

await test('catch-all：servers 为空判 null 且 reason 为 NO_MX', async () => {
  const fake = catchAllDeps(['ACCEPT'])
  const out = await detectCatchAll({ domain: 'b.com', servers: [], samples: 2 }, fake.deps)
  assert.equal(out.catchAll, null)
  assert.equal(out.reason, 'NO_MX')
  assert.equal(fake.calls(), 0)
})

await test('catch-all：samples 默认 2，超过 3 截到 3', async () => {
  const two = catchAllDeps(['USER_NOT_FOUND'])
  const outTwo = await detectCatchAll({ domain: 'b.com', servers: ['mx1.b.com'] }, two.deps)
  assert.equal(outTwo.probed, 2)

  const many = catchAllDeps(['USER_NOT_FOUND'])
  const outMany = await detectCatchAll({ domain: 'b.com', servers: ['mx1.b.com'], samples: 9 }, many.deps)
  assert.equal(outMany.probed, 3)
  assert.equal(many.calls(), 3)
})

// ===========================================================================
// 七、verifyAddress 完整流程
// ===========================================================================

const mxOk = (servers = ['mx1.b.com']) => ({ resolveMx: async () => servers.map((exchange, index) => ({ priority: index * 10, exchange })) })

await test('verifyAddress：catch-all 为 true 时给 catchall 状态且不做单地址探测', async () => {
  let probeCalls = 0
  let detectCalls = 0
  const out = await verifyAddress(
    { address: 'a@ibm.com', fromAddress: 'noreply@example.com', timeoutMs: 1000 },
    {
      ...mxOk(['mx1.ibm.com']),
      detectCatchAll: async () => {
        detectCalls += 1
        return { catchAll: true, probed: 2, accepted: 2, randomAddresses: [] }
      },
      probeSmtp: async () => {
        probeCalls += 1
        return { outcome: 'ACCEPT', code: '250', message: 'Ok' }
      },
      now: () => new Date('2026-12-22T07:18:06.000Z'),
    },
  )
  assert.equal(detectCalls, 1)
  assert.equal(probeCalls, 0)
  assert.equal(out.status, 'catchall')
  assert.equal(out.catchAll, true)
  assert.deepEqual(out.mx, ['mx1.ibm.com'])
  assert.equal(out.probedAt, '2026-12-22T07:18:06.000Z')
})

await test('verifyAddress：无 MX 返回 timeout 加 note no_mx', async () => {
  const out = await verifyAddress(
    { address: 'a@nomail.example' },
    {
      resolveMx: async () => {
        const err = new Error('queryMx ENODATA')
        err.code = 'ENODATA'
        throw err
      },
    },
  )
  assert.equal(out.status, 'timeout')
  assert.equal(out.note, 'no_mx')
  assert.deepEqual(out.mx, [])
})

await test('verifyAddress：语法错四种输入都返回 unverified', async () => {
  const deps = mxOk()
  for (const address of ['not-an-email', 'a@', '@b.com', 'a@b']) {
    const out = await verifyAddress({ address }, deps)
    assert.equal(out.status, 'unverified', `${address} 应判语法错`)
    assert.equal(out.note, 'syntax_invalid', `${address} note 不对`)
  }
})

await test('verifyAddress：正常流程串起 MX、catch-all 与 RCPT 探测', async () => {
  const socket = fakeSocket(OK_SESSION)
  const out = await verifyAddress(
    { address: 'a@b.com', fromAddress: 'noreply@example.com', timeoutMs: 2000 },
    {
      ...mxOk(['mx1.b.com', 'mx2.b.com']),
      detectCatchAll: async () => ({ catchAll: false, probed: 2, accepted: 0, randomAddresses: [] }),
      connect: connectReturning(socket),
      now: () => new Date('2026-12-22T07:00:00.000Z'),
    },
  )
  assert.equal(out.address, 'a@b.com')
  assert.equal(out.domain, 'b.com')
  assert.equal(out.status, 'smtp_valid')
  assert.equal(out.outcome, 'ACCEPT')
  assert.equal(out.code, '250')
  assert.equal(out.catchAll, false)
  assert.deepEqual(out.mx, ['mx1.b.com', 'mx2.b.com'])
  assert.ok(out.elapsedMs >= 0)
})

await test('verifyAddress：IP 被拦时状态是 timeout 不是 smtp_invalid', async () => {
  const socket = fakeSocket(rcptSession('550', '5.7.1 Service unavailable, Client host [222.139.11.174]'))
  const out = await verifyAddress(
    { address: 'buyer@goertek.com', timeoutMs: 2000 },
    {
      ...mxOk(['mx1.goertek.com']),
      detectCatchAll: async () => ({ catchAll: false, probed: 2, accepted: 0, randomAddresses: [] }),
      connect: connectReturning(socket),
    },
  )
  assert.equal(out.outcome, 'IP_BLOCKED')
  assert.equal(out.status, 'timeout')
  assert.notEqual(out.status, 'smtp_invalid')
})

await test('verifyAddress：缓存命中后第二次不再调用 detectCatchAll', async () => {
  let detectCalls = 0
  const cache = new Map()
  const deps = {
    ...mxOk(['mx1.b.com']),
    detectCatchAll: async () => {
      detectCalls += 1
      return { catchAll: false, probed: 2, accepted: 0, randomAddresses: [] }
    },
    probeSmtp: async () => ({ outcome: 'ACCEPT', code: '250', message: 'Ok' }),
  }

  const first = await verifyAddress({ address: 'a@b.com', catchAllCache: cache, timeoutMs: 1000 }, deps)
  assert.equal(detectCalls, 1)
  assert.equal(first.status, 'smtp_valid')
  assert.equal(cache.get('b.com'), false)

  const second = await verifyAddress({ address: 'c@b.com', catchAllCache: cache, timeoutMs: 1000 }, deps)
  assert.equal(detectCalls, 1, '第二次应命中缓存')
  assert.equal(second.status, 'smtp_valid')
  assert.equal(second.catchAll, false)
})

await test('verifyAddress：缓存里的 null 复用时仍按判不了处理，不当事先全收', async () => {
  let detectCalls = 0
  const cache = new Map([['seiko.example', null]])
  const out = await verifyAddress(
    { address: 'a@seiko.example', catchAllCache: cache, timeoutMs: 1000 },
    {
      ...mxOk(['mx.seiko.example']),
      detectCatchAll: async () => {
        detectCalls += 1
        return { catchAll: true, probed: 2, accepted: 2, randomAddresses: [] }
      },
      probeSmtp: async () => ({ outcome: 'USER_NOT_FOUND', code: '550', message: '5.1.1 User not found' }),
    },
  )
  assert.equal(detectCalls, 0)
  assert.equal(out.catchAll, null)
  assert.equal(out.status, 'smtp_invalid')
})

// ---------- 报告 ----------
const failed = results.filter(([status]) => status === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n通过 ${results.length - failed.length} / 失败 ${failed.length}`)
if (failed.length > 0) process.exitCode = 1
