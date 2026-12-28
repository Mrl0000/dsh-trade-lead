// 页面抓取模块的离线测试。DNS 与 fetch 都用注入的假实现，不连网。
import assert from 'node:assert/strict'

import {
  fetchPage,
  fetchPages,
  assertSafeUrl,
  isBlockedAddress,
  DEFAULT_UA,
  DEFAULT_TIMEOUT_MS,
} from '../lib/research/http.js'

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (err) {
    results.push(['fail', label, err.message])
  }
}

// 假 DNS：按表返回解析结果，没登记的名字当成解析失败。
const dnsStub = (table) => async (host, options) => {
  assert.deepEqual(options, { all: true }, 'lookup 必须以 { all: true } 调用')
  const rows = table[host]
  if (!rows) {
    const err = new Error(`getaddrinfo ENOTFOUND ${host}`)
    err.code = 'ENOTFOUND'
    throw err
  }
  return rows.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
}

const PUBLIC_DNS = dnsStub({
  'example.com': ['93.184.216.34'],
  'www.example.com': ['93.184.216.34'],
  'mixed.example': ['93.184.216.34', '127.0.0.1'],
  'internal.example': ['192.168.1.10'],
  'hop1.example': ['93.184.216.34'],
  'hop2.example': ['93.184.216.34'],
})

const html = (title, body) => `<html><head><title>${title}</title></head><body>${body}</body></html>`

// 假 fetch：按调用顺序返回预设响应，并记录请求过的地址。
function fetchScript(steps) {
  const calls = []
  const impl = async (target, init) => {
    calls.push({ target, init })
    const step = steps[Math.min(calls.length - 1, steps.length - 1)]
    if (typeof step === 'function') return step(target)
    if (step instanceof Error) throw step
    return step
  }
  impl.calls = calls
  return impl
}

const page200 = (title, body = 'Acme factory') => new Response(html(title, body), {
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8' },
})

const redirect = (status, location) => new Response(status === 304 ? null : '', {
  status,
  headers: { location },
})

// ===========================================================================
// 一、isBlockedAddress：IPv4 禁止段
// ===========================================================================

await test('IPv4 回环、私网、链路本地、元数据、保留段全部拒绝', () => {
  const blocked = [
    '127.0.0.1', '127.255.255.254', '10.0.0.5', '10.255.255.255',
    '172.16.0.1', '172.31.255.255', '192.168.1.1', '192.168.0.1',
    '169.254.169.254', '169.254.0.1', '0.0.0.0', '0.1.2.3',
    '100.64.0.1', '100.127.255.254', '192.0.0.8', '192.0.0.255',
    '198.18.0.1', '198.19.255.255', '224.0.0.1', '239.255.255.255',
    '240.0.0.1', '255.255.255.255',
  ]
  for (const ip of blocked) {
    assert.notEqual(isBlockedAddress(ip), '', `${ip} 应被拒绝`)
  }
})

await test('IPv4 拒绝原因写明是哪一段', () => {
  assert.match(isBlockedAddress('127.0.0.1'), /回环地址.*127\.0\.0\.1/)
  assert.match(isBlockedAddress('10.0.0.5'), /私网地址/)
  assert.match(isBlockedAddress('169.254.169.254'), /链路本地地址/)
  assert.match(isBlockedAddress('224.0.0.1'), /组播地址/)
  assert.match(isBlockedAddress('240.0.0.1'), /保留地址/)
})

await test('IPv4 段边界外的公网地址放行', () => {
  const allowed = [
    '8.8.8.8', '1.1.1.1', '172.15.255.255', '172.32.0.1',
    '100.63.255.255', '100.128.0.1', '192.0.1.1', '198.17.255.255',
    '198.20.0.1', '223.255.255.255', '93.184.216.34',
  ]
  for (const ip of allowed) {
    assert.equal(isBlockedAddress(ip), '', `${ip} 应放行`)
  }
})

// ===========================================================================
// 二、isBlockedAddress：IPv6 与映射段
// ===========================================================================

await test('IPv6 回环、未指定、唯一本地、链路本地、组播全部拒绝', () => {
  const blocked = [
    '::1', '::', 'fc00::1', 'fd12:3456:789a::1', 'fe80::1', 'febf::1',
    'ff02::1', 'ff00::', '0:0:0:0:0:0:0:1',
  ]
  for (const ip of blocked) {
    assert.notEqual(isBlockedAddress(ip), '', `${ip} 应被拒绝`)
  }
})

await test('IPv4 映射与兼容写法按映射后的 IPv4 判', () => {
  assert.match(isBlockedAddress('::ffff:127.0.0.1'), /回环地址/)
  assert.match(isBlockedAddress('::ffff:10.0.0.1'), /私网地址/)
  assert.match(isBlockedAddress('::ffff:169.254.169.254'), /链路本地地址/)
  assert.match(isBlockedAddress('::127.0.0.1'), /回环地址/)
  assert.equal(isBlockedAddress('::ffff:93.184.216.34'), '')
})

await test('IPv6 公网地址放行', () => {
  for (const ip of ['2001:4860:4860::8888', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isBlockedAddress(ip), '', `${ip} 应放行`)
  }
})

await test('带 zone id 的链路本地地址仍按地址本身判', () => {
  assert.match(isBlockedAddress('fe80::1%eth0'), /链路本地地址/)
})

await test('判不出的地址按拒绝处理', () => {
  for (const value of ['', '   ', 'not-an-ip', '1.2.3', '300.1.1.1', '::gggg', null, undefined, 42]) {
    assert.notEqual(isBlockedAddress(value), '', `${String(value)} 应被拒绝`)
  }
})

// ===========================================================================
// 三、assertSafeUrl：端口、协议、字面量地址
// ===========================================================================

const guard = (url, options = { dnsLookup: PUBLIC_DNS }) => assertSafeUrl(url, options)

await test('本机与内网字面量地址全部拒绝，并在原因里点名', async () => {
  const cases = [
    ['http://127.0.0.1/', /回环地址：127\.0\.0\.1/],
    ['http://localhost/', /本机名称：localhost/],
    ['http://LOCALHOST/', /本机名称：localhost/],
    ['http://localhost./', /本机名称：localhost/],
    ['http://api.localhost/', /本机名称：api\.localhost/],
    ['http://169.254.169.254/', /链路本地地址：169\.254\.169\.254/],
    ['http://192.168.1.1/', /私网地址：192\.168\.1\.1/],
    ['http://10.0.0.5/', /私网地址：10\.0\.0\.5/],
    ['http://172.16.0.1/', /私网地址：172\.16\.0\.1/],
    ['http://[::1]/', /回环地址：::1/],
    ['http://[::ffff:127.0.0.1]/', /回环地址/],
    ['http://0.0.0.0/', /本机未指定地址：0\.0\.0\.0/],
  ]
  for (const [url, pattern] of cases) {
    const out = await guard(url)
    assert.equal(out.ok, false, `${url} 应拒绝`)
    assert.match(out.error, pattern, `${url} 的原因不对：${out.error}`)
  }
})

await test('非 80/443 端口拒绝并写明端口', async () => {
  const out = await guard('http://example.com:8080/')
  assert.equal(out.ok, false)
  assert.match(out.error, /端口 8080 不在允许范围/)

  for (const url of ['http://example.com:22/', 'https://example.com:8443/', 'http://example.com:6379/']) {
    assert.equal((await guard(url)).ok, false, `${url} 应拒绝`)
  }
})

await test('数字与十六进制写法的 IPv4 归一后仍按回环拒绝', async () => {
  // URL 解析器会把 127.1、0177.0.0.1、0x7f.0.0.1、2130706433 都归一成 127.0.0.1，
  // 所以只要校验发生在解析之后，这些绕过写法全部落回同一条规则。
  for (const url of ['http://2130706433/', 'http://0x7f.0.0.1/', 'http://127.1/', 'http://0177.0.0.1/']) {
    const out = await guard(url)
    assert.equal(out.ok, false, `${url} 应拒绝`)
    assert.match(out.error, /回环地址：127\.0\.0\.1/, `${url} 的原因不对：${out.error}`)
  }
})

await test('方括号里的十六进制 IPv4 映射段同样被拦住', async () => {
  // ::ffff:7f00:1 是 ::ffff:127.0.0.1 的另一种写法，URL 不会帮我们展开，得自己换算。
  const out = await guard('http://[::ffff:7f00:1]/')
  assert.equal(out.ok, false)
  assert.match(out.error, /回环地址/)
})

await test('默认端口与显式 80/443 都放行', async () => {
  for (const url of ['http://example.com/', 'https://example.com/', 'http://example.com:80/', 'https://example.com:443/']) {
    const out = await guard(url)
    assert.equal(out.ok, true, `${url} 应放行：${out.error}`)
  }
})

await test('非 http(s) 协议拒绝', async () => {
  const cases = [
    ['file:///etc/passwd', /协议不是 http\(s\)：file/],
    ['ftp://x/', /协议不是 http\(s\)：ftp/],
    ['gopher://x/', /协议不是 http\(s\)：gopher/],
    ['data:text/html,hi', /协议不是 http\(s\)：data/],
    ['javascript:alert(1)', /协议不是 http\(s\)：javascript/],
  ]
  for (const [url, pattern] of cases) {
    const out = await guard(url)
    assert.equal(out.ok, false, `${url} 应拒绝`)
    assert.match(out.error, pattern)
  }
})

await test('非法 URL 与空 URL 拒绝，原因区分开', async () => {
  for (const url of ['http://', 'not a url', '', null, undefined]) {
    const out = await guard(url)
    assert.equal(out.ok, false, `${String(url)} 应拒绝`)
    assert.match(out.error, /URL (非法|为空)/, `${String(url)} 的原因不对：${out.error}`)
  }
})

await test('公网形态的 URL 通过校验并带出解析结果', async () => {
  const out = await guard('https://example.com/')
  assert.equal(out.ok, true)
  assert.equal(out.error, '')
  assert.deepEqual(out.addresses, ['93.184.216.34'])
})

await test('字面量 IP 不触发 DNS 查询', async () => {
  let calls = 0
  const out = await assertSafeUrl('http://8.8.8.8/', {
    dnsLookup: async () => {
      calls += 1
      return []
    },
  })
  assert.equal(out.ok, true)
  assert.equal(calls, 0)
})

// ===========================================================================
// 四、assertSafeUrl：域名解析后判
// ===========================================================================

await test('域名解析到 127.0.0.1 时拒绝，不能只看主机名', async () => {
  const out = await guard('http://foo.internal.example/', {
    dnsLookup: dnsStub({ 'foo.internal.example': ['127.0.0.1'] }),
  })
  assert.equal(out.ok, false)
  assert.match(out.error, /回环地址：127\.0\.0\.1/)
  assert.match(out.error, /foo\.internal\.example/)
})

await test('多 A 记录里任一地址落在禁止段即拒绝', async () => {
  const out = await guard('http://mixed.example/', { dnsLookup: PUBLIC_DNS })
  assert.equal(out.ok, false)
  assert.match(out.error, /回环地址/)
})

await test('域名解析到链路本地与 IPv6 内网同样拒绝', async () => {
  const local = await guard('http://meta.example/', {
    dnsLookup: dnsStub({ 'meta.example': ['169.254.169.254'] }),
  })
  assert.equal(local.ok, false)
  assert.match(local.error, /链路本地地址/)

  const v6 = await guard('http://v6.example/', {
    dnsLookup: dnsStub({ 'v6.example': ['fd00::1'] }),
  })
  assert.equal(v6.ok, false)
  assert.match(v6.error, /唯一本地地址/)
})

await test('DNS 解析失败按拒绝处理并区分原因', async () => {
  const out = await guard('http://no-such.example/', { dnsLookup: PUBLIC_DNS })
  assert.equal(out.ok, false)
  assert.match(out.error, /域名解析失败：no-such\.example（ENOTFOUND）/)
})

await test('DNS 返回空结果按拒绝处理', async () => {
  const out = await guard('http://empty.example/', { dnsLookup: async () => [] })
  assert.equal(out.ok, false)
  assert.match(out.error, /域名解析无结果：empty\.example/)
})

await test('DNS 抛非 Error 值也不崩', async () => {
  const out = await guard('http://weird.example/', { dnsLookup: async () => { throw 'boom' } })
  assert.equal(out.ok, false)
  assert.match(out.error, /域名解析失败/)
})

// ===========================================================================
// 五、fetchPage：重定向逐跳校验
// ===========================================================================

await test('正常 200 页面返回结构与原来一致', async () => {
  const fetchImpl = fetchScript([page200('Acme Vietnam', 'Our factory makes SSD.')])
  const page = await fetchPage('https://example.com/', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.ok, true)
  assert.equal(page.fetched, true)
  assert.equal(page.status, 200)
  assert.equal(page.url, 'https://example.com/')
  assert.equal(page.finalUrl, 'https://example.com/')
  assert.equal(page.title, 'Acme Vietnam')
  assert.deepEqual(Object.keys(page).sort(), [
    'bodyText', 'contentType', 'elapsedMs', 'error', 'fetched', 'finalUrl',
    'html', 'ok', 'status', 'title', 'url',
  ])
  assert.deepEqual(fetchImpl.calls[0].init.redirect, 'manual')
})

await test('请求头沿用原来的 UA 与 accept', async () => {
  const fetchImpl = fetchScript([page200('T')])
  await fetchPage('https://example.com/', {
    dnsLookup: PUBLIC_DNS,
    fetchImpl,
    userAgent: 'custom-ua',
    acceptLanguage: 'zh-CN',
  })
  const headers = fetchImpl.calls[0].init.headers
  assert.equal(headers['user-agent'], 'custom-ua')
  assert.equal(headers['accept-language'], 'zh-CN')
  assert.match(headers.accept, /text\/html/)
  assert.ok(DEFAULT_UA.includes('Chrome'))
  assert.equal(typeof DEFAULT_TIMEOUT_MS, 'number')
})

await test('302 指向私网地址时拒绝，且不再发第二次请求', async () => {
  const fetchImpl = fetchScript([
    redirect(302, 'http://127.0.0.1/admin'),
    page200('never'),
  ])
  const page = await fetchPage('https://example.com/', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.fetched, false)
  assert.match(page.error, /回环地址：127\.0\.0\.1/)
  assert.equal(fetchImpl.calls.length, 1, '第二跳应在发出前被拦')
})

await test('302 指向元数据地址时拒绝', async () => {
  const fetchImpl = fetchScript([redirect(302, 'http://169.254.169.254/latest/meta-data/')])
  const page = await fetchPage('https://example.com/', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.fetched, false)
  assert.match(page.error, /链路本地地址：169\.254\.169\.254/)
})

await test('302 指向 8080 端口时拒绝', async () => {
  const fetchImpl = fetchScript([redirect(302, 'https://example.com:8080/x')])
  const page = await fetchPage('https://example.com/', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.fetched, false)
  assert.match(page.error, /端口 8080 不在允许范围/)
})

await test('重定向到 https 后仍继续校验并跟随成功', async () => {
  const fetchImpl = fetchScript([
    redirect(301, 'https://www.example.com/'),
    page200('Moved'),
  ])
  const page = await fetchPage('https://example.com/', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.fetched, true)
  assert.equal(page.finalUrl, 'https://www.example.com/')
  assert.equal(fetchImpl.calls.length, 2)
})

await test('相对 Location 按当前地址解析', async () => {
  const fetchImpl = fetchScript([
    redirect(302, '/home'),
    page200('Home'),
  ])
  const page = await fetchPage('https://example.com/a/b', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.finalUrl, 'https://example.com/home')
  assert.equal(fetchImpl.calls[1].target, 'https://example.com/home')
})

await test('重定向超过 5 跳拒绝', async () => {
  const fetchImpl = fetchScript([() => redirect(302, 'https://hop1.example/')])
  const page = await fetchPage('https://example.com/', {
    dnsLookup: dnsStub({
      'example.com': ['93.184.216.34'],
      'hop1.example': ['93.184.216.34'],
    }),
    fetchImpl,
  })
  assert.equal(page.fetched, false)
  assert.match(page.error, /重定向超过 5 跳/)
  assert.equal(fetchImpl.calls.length, 6, '第一跳加 5 次重定向，第六次越限')
})

await test('maxRedirects 可收紧', async () => {
  const fetchImpl = fetchScript([() => redirect(302, 'https://hop1.example/')])
  const page = await fetchPage('https://example.com/', {
    dnsLookup: dnsStub({ 'example.com': ['93.184.216.34'], 'hop1.example': ['93.184.216.34'] }),
    fetchImpl,
    maxRedirects: 1,
  })
  assert.match(page.error, /重定向超过 1 跳/)
  assert.equal(fetchImpl.calls.length, 2)
})

await test('重定向地址非法时拒绝', async () => {
  const fetchImpl = fetchScript([redirect(302, 'http://')])
  const page = await fetchPage('https://example.com/', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.fetched, false)
  assert.match(page.error, /重定向地址非法/)
})

await test('非 http(s) 入口在发请求前就拒绝', async () => {
  const fetchImpl = fetchScript([page200('never')])
  const page = await fetchPage('file:///etc/passwd', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.fetched, false)
  assert.match(page.error, /协议不是 http\(s\)：file/)
  assert.equal(fetchImpl.calls.length, 0)
})

// ===========================================================================
// 六、fetchPage：响应体上限与错误分支
// ===========================================================================

await test('响应体超过 2 MB 上限时报错，不静默截断', async () => {
  const big = 'x'.repeat(3 * 1024 * 1024)
  const fetchImpl = fetchScript([page200('Big', big)])
  const page = await fetchPage('https://example.com/', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.fetched, false)
  assert.equal(page.html, '')
  assert.match(page.error, /响应体超过 2\.0 MB 上限/)
})

await test('content-length 已声明超限时直接拒绝', async () => {
  const fake = {
    status: 200,
    ok: true,
    headers: new Headers({ 'content-type': 'text/html', 'content-length': '99999999' }),
    body: null,
  }
  const fetchImpl = fetchScript([fake])
  const page = await fetchPage('https://example.com/', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.fetched, false)
  assert.match(page.error, /2\.0 MB 上限/)
})

await test('maxBodyBytes 可收紧', async () => {
  const fetchImpl = fetchScript([page200('Small', 'y'.repeat(2048))])
  const page = await fetchPage('https://example.com/', {
    dnsLookup: PUBLIC_DNS,
    fetchImpl,
    maxBodyBytes: 1024,
  })
  assert.equal(page.fetched, false)
  assert.match(page.error, /响应体超过/)
})

await test('未声明 content-length 的流式响应边读边计大小', async () => {
  const chunk = new Uint8Array(1024).fill(120)
  const stream = new ReadableStream({
    start(controller) {
      for (let index = 0; index < 8; index += 1) controller.enqueue(chunk)
      controller.close()
    },
  })
  const fake = {
    status: 200,
    ok: true,
    headers: new Headers({ 'content-type': 'text/html' }),
    body: stream,
  }
  const fetchImpl = fetchScript([fake])
  const page = await fetchPage('https://example.com/', {
    dnsLookup: PUBLIC_DNS,
    fetchImpl,
    maxBodyBytes: 2048,
  })
  assert.equal(page.fetched, false)
  assert.match(page.error, /响应体超过/)
})

await test('内容类型不是 HTML 时返回原有错误信息', async () => {
  const fetchImpl = fetchScript([new Response('%PDF-1.7', {
    status: 200,
    headers: { 'content-type': 'application/pdf' },
  })])
  const page = await fetchPage('https://example.com/a.pdf', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.fetched, false)
  assert.match(page.error, /内容类型不是 HTML：application\/pdf/)
})

await test('超时按 AbortError 归到超时文案', async () => {
  const abort = new Error('aborted')
  abort.name = 'AbortError'
  const fetchImpl = fetchScript([abort])
  const page = await fetchPage('https://example.com/', {
    dnsLookup: PUBLIC_DNS,
    fetchImpl,
    timeoutMs: 1234,
  })
  assert.equal(page.fetched, false)
  assert.equal(page.error, '超时 1234ms')
})

await test('网络错误不改返回结构，也不抛异常', async () => {
  const fetchImpl = fetchScript([new Error('fetch failed')])
  const page = await fetchPage('https://example.com/', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.ok, false)
  assert.equal(page.fetched, false)
  assert.equal(page.status, 0)
  assert.match(page.error, /网络错误：fetch failed/)
})

await test('非 2xx 的 HTML 响应 fetched 为 false 并带状态码', async () => {
  const fetchImpl = fetchScript([new Response(html('404', 'not found'), {
    status: 404,
    headers: { 'content-type': 'text/html' },
  })])
  const page = await fetchPage('https://example.com/', { dnsLookup: PUBLIC_DNS, fetchImpl })
  assert.equal(page.ok, false)
  assert.equal(page.fetched, false)
  assert.equal(page.status, 404)
  assert.equal(page.error, 'HTTP 404')
})

// ===========================================================================
// 七、fetchPages 串行
// ===========================================================================

await test('fetchPages 遇拒绝不中断，逐个返回结果', async () => {
  const fetchImpl = fetchScript([
    page200('One'),
    new Response('', { status: 302, headers: { location: 'http://10.0.0.5/x' } }),
    page200('Three'),
  ])
  const pages = await fetchPages(
    ['https://example.com/1', 'https://example.com/2', 'https://example.com/3'],
    { dnsLookup: PUBLIC_DNS, fetchImpl },
  )
  assert.equal(pages.length, 3)
  assert.equal(pages[0].fetched, true)
  assert.equal(pages[1].fetched, false)
  assert.match(pages[1].error, /私网地址：10\.0\.0\.5/)
  assert.equal(pages[2].fetched, true)
})

// ---------- 报告 ----------
const failed = results.filter(([status]) => status === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n通过 ${results.length - failed.length} / 失败 ${failed.length}`)
if (failed.length > 0) process.exitCode = 1
