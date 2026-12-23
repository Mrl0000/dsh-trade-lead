// 环球搜客户端与联系人映射的回归测试。
// 网络访问全部走假 fetchImpl，不连网。
import assert from 'node:assert/strict'

import {
  createQhsClient,
  mapToContactInputs,
  extractToken,
  decodeTokenExpiry,
  parseEmailList,
} from '../lib/research/qhs.js'

// ---------------------------------------------------------------------------
// 计数
// ---------------------------------------------------------------------------
let passed = 0
let failed = 0
const failures = []

const A = {
  equal(actual, expected, message) {
    try {
      assert.equal(actual, expected, message)
      passed += 1
    } catch (error) {
      failed += 1
      throw error
    }
  },
  ok(value, message) {
    try {
      assert.ok(value, message)
      passed += 1
    } catch (error) {
      failed += 1
      throw error
    }
  },
  notEqual(actual, expected, message) {
    try {
      assert.notEqual(actual, expected, message)
      passed += 1
    } catch (error) {
      failed += 1
      throw error
    }
  },
  deepEqual(actual, expected, message) {
    try {
      assert.deepEqual(actual, expected, message)
      passed += 1
    } catch (error) {
      failed += 1
      throw error
    }
  },
}

async function test(label, fn) {
  try {
    await fn()
    console.log(`PASS  ${label}`)
  } catch (error) {
    failures.push([label, error?.message || String(error)])
    console.log(`FAIL  ${label}\n        ${error?.message || error}`)
  }
}

// ---------------------------------------------------------------------------
// 测试替身
// ---------------------------------------------------------------------------
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.c2ln'
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const fakeJwt = (payload) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.c2ln`

/** 记录每次调用的 url / 头 / 体，按预设回包作答。 */
function makeFetch(handler) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null })
    return handler(url, init)
  }
  return { fetchImpl, calls }
}

const reply = (text, status = 200) => () => ({
  status,
  ok: status >= 200 && status < 300,
  async text() { return text },
})

const jsonReply = (payload, status = 200) => reply(
  typeof payload === 'string' ? payload : JSON.stringify(payload),
  status,
)

// ===========================================================================
// 一、客户端
// ===========================================================================

await test('createQhsClient 缺 token 抛错', async () => {
  let thrown = null
  try {
    createQhsClient({ fetchImpl: jsonReply({ data: {} }) })
  } catch (error) {
    thrown = error
  }
  A.ok(thrown instanceof Error, '应抛 Error')
  A.ok(/token/.test(thrown?.message || ''), '错误信息应提到 token')

  let blank = null
  try {
    createQhsClient({ token: '   ', fetchImpl: jsonReply({ data: {} }) })
  } catch (error) {
    blank = error
  }
  A.ok(blank instanceof Error, '纯空白 token 也应抛错')
})

await test('companyBaseInfo 正常响应 → ok: true', async () => {
  const { fetchImpl, calls } = makeFetch(jsonReply({
    code: 200,
    data: { posts: { total: 1, items: [{ pn: 'A B', title: 'Buyer', mail: 'a@x.com' }] } },
  }))
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })
  const result = await client.companyBaseInfo({ company: 'SYNNEX FPT' })

  A.equal(result.ok, true, 'ok 应为 true')
  A.equal(result.data.posts.items.length, 1, '应带回 posts.items')
  A.equal(result.data.posts.items[0].pn, 'A B', '字段应原样透传')
  A.ok(typeof result.raw === 'string' && result.raw.includes('posts'), 'raw 应是原始响应文本')
  A.ok(calls[0].url.endsWith('/HQS/HQS_CompanyBaseInfo'), '应打到公司情报接口')
  A.equal(calls[0].body.type, 'all', 'type 缺省应是 all')
  A.equal(calls[0].body.company, 'SYNNEX FPT', 'company 应透传')
})

await test('真实成功回包 code 20000 也判成功', async () => {
  const { fetchImpl } = makeFetch(jsonReply({ code: 20000, msg: null, data: { posts: { items: [] } } }))
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })
  const result = await client.companyBaseInfo({ company: 'X' })
  A.equal(result.ok, true, '2026-12-23 实测成功码是 20000，不能当失败')
  A.ok(result.data && typeof result.data === 'object', 'data 应解出')
})

await test('请求头固定三件：Authorization / lang / Content-Type', async () => {
  const { fetchImpl, calls } = makeFetch(jsonReply({ data: {} }))
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })
  await client.companyBaseInfo({ company: 'X' })
  const headers = calls[0].init.headers
  A.equal(headers.Authorization, `Bearer ${TOKEN}`, 'Authorization 应是 Bearer 加 token')
  A.equal(headers.lang, '0', 'lang 应是 0')
  A.equal(headers['Content-Type'], 'application/json', 'Content-Type 应是 application/json')
  A.equal(calls[0].init.method, 'POST', '方法应是 POST')
})

await test('code 50018 → needsRelogin 为 true', async () => {
  const { fetchImpl } = makeFetch(jsonReply({ code: 50018, msg: '登录状态异常，请重新登录' }))
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })
  const result = await client.companyBaseInfo({ company: 'X' })

  A.equal(result.ok, false, 'ok 应为 false')
  A.equal(result.code, 50018, 'code 应是 50018')
  A.equal(result.needsRelogin, true, 'needsRelogin 应为 true')
  A.equal(result.msg, '登录状态异常，请重新登录', '应带回服务端 msg')
  A.ok(typeof result.raw === 'string' && result.raw.includes('50018'), 'raw 应保留响应文本')
})

await test('HTTP 401 → httpStatus 401 且 needsRelogin 为 false', async () => {
  const { fetchImpl } = makeFetch(reply('Unauthorized', 401))
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })
  const result = await client.companyBaseInfo({ company: 'X' })

  A.equal(result.ok, false, 'ok 应为 false')
  A.equal(result.code, 0, 'code 应是 0')
  A.equal(result.httpStatus, 401, 'httpStatus 应是 401')
  A.equal(result.msg, 'HTTP 401', 'msg 应是 HTTP 401')
  A.equal(result.needsRelogin, false, 'HTTP 错误不是登录态问题')
  A.equal(result.raw, '', 'HTTP 错误不带 raw')
})

await test('网络异常 → ok: false，不抛', async () => {
  const fetchImpl = async () => { throw new Error('connect ECONNREFUSED') }
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })
  const result = await client.companyBaseInfo({ company: 'X' })

  A.equal(result.ok, false, 'ok 应为 false')
  A.ok(result.msg.includes('网络错误'), `msg 应以网络错误开头，实际：${result.msg}`)
  A.ok(result.msg.includes('ECONNREFUSED'), 'msg 应带上原始错误')
  A.equal(result.needsRelogin, false, '网络错误不是登录态问题')
})

await test('超时 → msg 为请求超时', async () => {
  const fetchImpl = () => new Promise(() => {})
  const client = createQhsClient({ token: TOKEN, fetchImpl, timeoutMs: 40, minIntervalMs: 0 })
  const result = await client.companyBaseInfo({ company: 'X' })

  A.equal(result.ok, false, 'ok 应为 false')
  A.equal(result.msg, '请求超时', 'msg 应是请求超时')
  A.equal(result.raw, '', '超时不带 raw')
})

await test('响应不是 JSON 时 companyBaseInfo 失败、exportEmails 正常', async () => {
  const { fetchImpl } = makeFetch(reply('not json at all'))
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })

  const jsonResult = await client.companyBaseInfo({ company: 'X' })
  A.equal(jsonResult.ok, false, 'JSON 接口解析失败应 ok: false')
  A.equal(jsonResult.msg, '响应不是 JSON', 'msg 应是响应不是 JSON')

  const clients = createQhsClient({
    token: TOKEN,
    fetchImpl: async () => reply('a@x.com\nb@y.com\n')(),
    minIntervalMs: 0,
  })
  const textResult = await clients.exportEmails({ company: 'X' })
  A.equal(textResult.ok, true, 'exportEmails 应正常返回')
  A.deepEqual(textResult.emails, ['a@x.com', 'b@y.com'], 'exportEmails 应拆出行')
})

await test('exportEmails 文本清洗：去重、小写、过滤非法行', async () => {
  const { fetchImpl, calls } = makeFetch(reply('a@x.com\nb@x.com\n\nnot-an-email\nA@X.COM\n'))
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })
  const result = await client.exportEmails({ company: 'X', expType: 2 })

  A.equal(result.ok, true, 'ok 应为 true')
  A.deepEqual(result.emails, ['a@x.com', 'b@x.com'], '应去重、小写、过滤非法行')
  A.ok(result.raw.includes('not-an-email'), 'raw 应保留原始文本')
  A.equal(calls[0].body.expType, 2, 'expType 应透传')
  A.ok(calls[0].url.endsWith('/HQS/HQS_CompanyBaseInfo_Export_ByName'), '应打到导出接口')
})

await test('exportEmails 遇到 JSON 错误回包按失败处理', async () => {
  const { fetchImpl } = makeFetch(jsonReply({ code: 50018, msg: '登录状态异常，请重新登录' }))
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })
  const result = await client.exportEmails({ company: 'X' })

  A.equal(result.ok, false, 'ok 应为 false')
  A.equal(result.needsRelogin, true, 'needsRelogin 应为 true')
  A.deepEqual(result.emails, [], '失败时 emails 为空数组')
})

await test('productQuery 与 checkHaveContact 的请求体', async () => {
  const { fetchImpl, calls } = makeFetch(jsonReply({ data: { corplist: [] } }))
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })

  await client.productQuery({ keyword: 'SSD', country: 'Vietnam' })
  A.equal(calls[0].body.keyword, 'SSD', 'keyword 应透传')
  A.equal(calls[0].body.isimp, 1, 'isimp 缺省应为 1')
  A.equal(calls[0].body.pagenum, 1, 'pagenum 缺省应为 1')
  A.equal(calls[0].body.type, 'pd', 'type 缺省应为 pd')

  await client.checkHaveContact(['A公司', 'B公司', ''])
  A.deepEqual(calls[1].body.companyNames, ['A公司', 'B公司'], '空名应被去掉')
})

await test('限速：连续两次请求间隔不小于 minIntervalMs', async () => {
  const stamps = []
  const fetchImpl = async () => {
    stamps.push(Date.now())
    return { status: 200, ok: true, async text() { return '{"data":{}}' } }
  }
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 50 })
  await client.companyBaseInfo({ company: 'A' })
  await client.companyBaseInfo({ company: 'B' })

  A.equal(stamps.length, 2, '两次请求都应发出')
  A.ok(stamps[1] - stamps[0] >= 50, `间隔应不小于 50ms，实际 ${stamps[1] - stamps[0]}ms`)
  A.ok(stamps[1] - stamps[0] < 1000, '不应多等')
})

await test('并发调用也串行，不会并发打出请求', async () => {
  let inside = 0
  let maxInside = 0
  const fetchImpl = async () => {
    inside += 1
    maxInside = Math.max(maxInside, inside)
    await new Promise((resolve) => setTimeout(resolve, 5))
    inside -= 1
    return { status: 200, ok: true, async text() { return '{"data":{}}' } }
  }
  const client = createQhsClient({ token: TOKEN, fetchImpl, minIntervalMs: 0 })
  await Promise.all([
    client.companyBaseInfo({ company: 'A' }),
    client.companyBaseInfo({ company: 'B' }),
    client.companyBaseInfo({ company: 'C' }),
  ])
  A.equal(maxInside, 1, '同一客户端同时最多一个请求在飞')
})

// ===========================================================================
// 二、邮箱拆分工具
// ===========================================================================

await test('parseEmailList 处理空输入与单行', async () => {
  A.deepEqual(parseEmailList(''), [], '空串得到空数组')
  A.deepEqual(parseEmailList(null), [], 'null 得到空数组')
  A.deepEqual(parseEmailList('  One@X.com  \r\n'), ['one@x.com'], '单行去空白并小写')
})

// ===========================================================================
// 三、token 提取与过期解析
// ===========================================================================

await test('extractToken 四种形式都能提取', async () => {
  const plain = extractToken(TOKEN)
  A.equal(plain.ok, true, '纯 token 应成功')
  A.equal(plain.token, TOKEN, '纯 token 应原样返回')

  const json = extractToken(`{"Admin-Token":"${TOKEN}"}`)
  A.equal(json.ok, true, 'JSON 包裹应成功')
  A.equal(json.token, TOKEN, '应取冒号后的值')

  const bearer = extractToken(`Bearer ${TOKEN}`)
  A.equal(bearer.ok, true, 'Bearer 前缀应成功')
  A.equal(bearer.token, TOKEN, '应去掉前缀')

  const quoted = extractToken(`"${TOKEN}"`)
  A.equal(quoted.ok, true, '引号包裹应成功')
  A.equal(quoted.token, TOKEN, '应去掉引号')

  const sessionStorage = extractToken({ 'Admin-Token': TOKEN })
  A.equal(sessionStorage.token, TOKEN, '对象形式也应识别')
})

await test('extractToken 空输入与非法输入返回 ok: false', async () => {
  const empty = extractToken('')
  A.equal(empty.ok, false, '空串应失败')
  A.equal(empty.token, '', '失败时 token 为空串')
  A.ok(empty.reason.length > 0, '应给出原因')

  const blank = extractToken('   ')
  A.equal(blank.ok, false, '空白应失败')

  const garbage = extractToken('abc.def')
  A.equal(garbage.ok, false, '非三段应失败')

  const noAlg = extractToken(`${b64({ typ: 'JWT' })}.${b64({ sub: 'x' })}.sig`)
  A.equal(noAlg.ok, false, '首段缺 alg 应失败')
})

await test('decodeTokenExpiry 未来与过去的 exp', async () => {
  const nowSec = Math.floor(Date.now() / 1000)
  const future = fakeJwt({ exp: nowSec + 43200, nbf: nowSec })
  const futureResult = decodeTokenExpiry(future)
  A.equal(futureResult.expired, false, '未来 exp 不应过期')
  A.equal(futureResult.exp, nowSec + 43200, 'exp 应解析出来')
  A.equal(futureResult.nbf, nowSec, 'nbf 应解析出来')
  A.equal(futureResult.hours, 12, 'exp 减 nbf 应是 12 小时')
  A.ok(typeof futureResult.isoExpiry === 'string' && futureResult.isoExpiry.endsWith('Z'), 'isoExpiry 应是 ISO 串')

  const past = fakeJwt({ exp: nowSec - 60, nbf: nowSec - 43260 })
  const pastResult = decodeTokenExpiry(past)
  A.equal(pastResult.expired, true, '过去 exp 应判过期')
})

await test('decodeTokenExpiry 非法输入不抛，判为过期', async () => {
  const broken = decodeTokenExpiry('not-a-jwt')
  A.equal(broken.exp, 0, '非法输入 exp 为 0')
  A.equal(broken.expired, true, '非法输入判为过期')
  A.ok(broken.reason.length > 0, '应给出原因')

  const empty = decodeTokenExpiry('')
  A.equal(empty.expired, true, '空串判为过期')

  const noExp = decodeTokenExpiry(fakeJwt({ sub: 'x' }))
  A.equal(noExp.expired, true, '缺 exp 判为过期')
})

// ===========================================================================
// 四、联系人映射
// ===========================================================================

const MAP_OPTIONS = {
  accountId: 'A00013',
  accountDomain: 'synnexfpt.com',
  companyName: 'SYNNEX FPT DISTRIBUTION COMPANY LIMITED',
  now: '2026-12-22T10:00:00.000Z',
  sourceUrl: 'https://g6.globalwits.cn/globalsearch?x=1',
}

await test('url 恒为 *** 时 linkedin 必须是空串，不是 ***', async () => {
  const result = mapToContactInputs({
    posts: {
      total: 1,
      items: [{
        pn: 'Khánh Linh TN',
        title: 'Purchase Specialist',
        dept: '采购部',
        mail: 'khanhlinh@example.com',
        ep1: '',
        ep2: '',
        url: '***',
      }],
    },
  }, MAP_OPTIONS)

  A.equal(result.contacts.length, 1, '应产出一个联系人')
  A.equal(result.contacts[0].linkedin, '', '脱敏 url 时 linkedin 必须为空串')
  A.notEqual(result.contacts[0].linkedin, '***', '绝不能写入 ***')
})

await test('st_name 为空时 name 为空串，不编造姓名', async () => {
  const result = mapToContactInputs({
    officialcontacts: {
      persons: [
        { st_name: '', st_title: '', st_mail: 'info@example.com' },
        { st_name: 'BARRETT MILLS', st_title: 'Senior Vice President', st_mail: 'bmills@example.com' },
      ],
    },
  }, MAP_OPTIONS)

  A.equal(result.contacts.length, 2, '应产出两个联系人')
  const anonymous = result.contacts.find((c) => c.emails.includes('info@example.com'))
  A.equal(anonymous.name, '', '无姓名应给空串')
  A.equal(anonymous.title, '', '无职称应给空串')
  A.equal(anonymous.channel, 'official_site', '官方联系方式渠道应是 official_site')
  A.equal(result.stats.officialNamed, 1, '有姓名的官方联系人是 1 条')
  A.equal(result.stats.officialRows, 2, '官方联系方式行数是 2')
})

await test('ep1 的 ^EMX 后缀要切掉', async () => {
  const result = mapToContactInputs({
    posts: {
      items: [{
        pn: 'Nguyen Van A',
        title: 'Buyer',
        dept: '采购部',
        mail: '',
        ep1: 'other@x.com^EMX',
        ep2: 'third@x.com^EMX',
        url: '***',
      }],
    },
  }, MAP_OPTIONS)

  const emails = result.contacts[0].emails
  A.ok(emails.includes('other@x.com'), '应含 other@x.com')
  A.ok(emails.includes('third@x.com'), '应含 third@x.com')
  A.ok(!emails.some((e) => e.includes('^')), '不应残留 ^')
  A.ok(!emails.some((e) => e.includes('EMX')), '不应残留 EMX')
  A.equal(result.stats.linkedinWithEmail, 1, '带邮箱的领英行数是 1')
})

await test('同名同部门合并成一个联系人，邮箱取并集', async () => {
  const result = mapToContactInputs({
    posts: {
      items: [
        { pn: 'Tuan Tran', title: 'Sales Manager', dept: '销售部', mail: 'tuantran@example.com', url: '***' },
        { pn: 'Tuan Tran', title: 'Export Manager', dept: '销售部', mail: 'tuan@example.com', url: '***' },
      ],
    },
  }, MAP_OPTIONS)

  A.equal(result.contacts.length, 1, '同名同部门应合并为一人')
  A.deepEqual(
    result.contacts[0].emails.slice().sort(),
    ['tuan@example.com', 'tuantran@example.com'],
    '邮箱应取并集',
  )
  A.equal(result.stats.linkedinRows, 2, '行数仍是 2')
  A.equal(result.stats.totalContacts, 1, '合并后是一个联系人')
})

await test('同名不同部门不合并，输出两个联系人', async () => {
  const result = mapToContactInputs({
    posts: {
      items: [
        { pn: '张伟', title: '采购经理', dept: '采购部', mail: 'zhangwei@example.com', url: '***' },
        { pn: '张伟', title: '销售经理', dept: '销售部', mail: 'zhangwei2@example.com', url: '***' },
      ],
    },
  }, MAP_OPTIONS)

  A.equal(result.contacts.length, 2, '同名不同部门应是两个人')
  A.equal(result.contacts[0].department, '采购部', '第一人部门是采购部')
  A.equal(result.contacts[1].department, '销售部', '第二人部门是销售部')
})

await test('同一个人两个姓名写法但共享邮箱时合并', async () => {
  const result = mapToContactInputs({
    posts: {
      items: [
        { pn: 'Tuan Tran Duc', title: 'Director', dept: '董事会', mail: 'tuantran@tecotec.com.vn', url: '***' },
        { pn: 'Tuan Tran', title: 'Export Manager', dept: '董事会', mail: 'tuantran@tecotec.com.vn', url: '***' },
      ],
    },
  }, MAP_OPTIONS)

  A.equal(result.contacts.length, 1, '共享邮箱且姓名互为子集应合并为一人')
  A.deepEqual(result.contacts[0].emails, ['tuantran@tecotec.com.vn'], '邮箱不重复')
})

await test('posts 返回 200 行时给出接口上限警告', async () => {
  const items = Array.from({ length: 200 }, (_, i) => ({
    pn: `Person ${i}`,
    title: 'Buyer',
    dept: '采购部',
    mail: `p${i}@example.com`,
    url: '***',
  }))
  const result = mapToContactInputs({ posts: { total: 2180, items } }, MAP_OPTIONS)

  A.equal(result.stats.linkedinRows, 200, '行数应是 200')
  A.ok(result.warnings.some((w) => w.includes('命中接口上限')), '应警告命中接口上限')
  A.ok(result.warnings.some((w) => w.includes('实际人数更多')), '应说明实际人数更多')
  A.equal(result.contacts.length, 200, '200 条都应保留')

  const small = mapToContactInputs({
    posts: { items: items.slice(0, 199) },
  }, MAP_OPTIONS)
  A.equal(small.warnings.length, 0, '未到 200 行不给警告')
})

await test('输出不含 functionTags 与 isDecisionMaker', async () => {
  const result = mapToContactInputs({
    posts: {
      items: [{ pn: '张伟', title: '采购经理', dept: '采购部', mail: 'zw@example.com', url: '***' }],
    },
    officialcontacts: { persons: [{ st_name: 'BARRETT MILLS', st_title: 'SVP', st_mail: 'bm@example.com' }] },
    mail: { items: [{ mail: 'info@example.com', title: 'x', desc: 'y' }] },
  }, MAP_OPTIONS)

  A.equal(result.contacts.length, 3, '三块各出一人')
  for (const contact of result.contacts) {
    A.equal(Object.hasOwn(contact, 'functionTags'), false, '不得输出 functionTags')
    A.equal(Object.hasOwn(contact, 'isDecisionMaker'), false, '不得输出 isDecisionMaker')
  }
})

await test('无姓名且无邮箱的记录计入 droppedNoIdentifier', async () => {
  const result = mapToContactInputs({
    posts: {
      items: [
        { pn: '', title: 'Buyer', dept: '采购部', mail: '', ep1: '', ep2: '', url: '***' },
        { pn: 'Valid Person', title: 'Buyer', dept: '采购部', mail: 'v@example.com', url: '***' },
      ],
    },
    officialcontacts: { persons: [{ st_name: '', st_title: '', st_mail: '' }] },
  }, MAP_OPTIONS)

  A.equal(result.stats.droppedNoIdentifier, 2, '两条空身份记录应被丢弃')
  A.equal(result.contacts.length, 1, '只留下有身份的那条')
  A.equal(result.contacts[0].name, 'Valid Person', '留下的是有姓名的那条')
})

await test('三块数据的渠道、方法、来源与账号字段', async () => {
  const result = mapToContactInputs({
    posts: { items: [{ pn: 'P One', title: 'Buyer', dept: '采购部', mail: 'p1@example.com', url: '***' }] },
    officialcontacts: { persons: [{ st_name: 'O One', st_title: 'CEO', st_mail: 'o1@example.com' }] },
    mail: { items: [{ mail: 'info@example.com' }] },
  }, MAP_OPTIONS)

  const byName = (name) => result.contacts.find((c) => c.name === name)
  const fromPosts = byName('P One')
  const fromOfficial = byName('O One')
  const fromMail = result.contacts.find((c) => c.emails.includes('info@example.com'))

  A.equal(fromPosts.channel, 'linkedin_person', 'posts 渠道应是 linkedin_person')
  A.equal(fromPosts.department, '采购部', 'posts 的中文部门名应保留')
  A.equal(fromOfficial.channel, 'official_site', '官方联系方式渠道应是 official_site')
  A.equal(fromMail.channel, 'google_search', '互联网邮件渠道应是 google_search')
  A.equal(fromMail.name, '', '互联网邮件没有姓名')
  A.equal(fromMail.title, '', '互联网邮件没有职称')

  for (const contact of result.contacts) {
    A.equal(contact.accountId, 'A00013', '应带上 accountId')
    A.equal(contact.method, 'qhs_api', '方法应是 qhs_api')
    A.equal(contact.sourceUrl, MAP_OPTIONS.sourceUrl, '应带上 sourceUrl')
  }
})

await test('同邮箱的官方联系人与互联网邮件合并，渠道取更可信的', async () => {
  const result = mapToContactInputs({
    officialcontacts: { persons: [{ st_name: '', st_title: '', st_mail: 'info@example.com' }] },
    mail: { items: [{ mail: 'INFO@example.com' }] },
  }, MAP_OPTIONS)

  A.equal(result.contacts.length, 1, '同一邮箱应合并为一条')
  A.equal(result.contacts[0].channel, 'official_site', '渠道取更可信的 official_site')
  A.equal(result.stats.mergedEmails, 1, '合并后邮箱数是 1')
})

await test('stats 各计数字段齐备且自洽', async () => {
  const result = mapToContactInputs({
    posts: {
      total: 2,
      items: [
        { pn: 'A One', title: 'Buyer', dept: '采购部', mail: 'a@example.com', url: '***' },
        { pn: 'A Two', title: 'Buyer', dept: '采购部', mail: '', ep1: 'b@example.com^EMX', url: '***' },
      ],
    },
    officialcontacts: { persons: [{ st_name: 'O One', st_title: 'CEO', st_mail: 'o@example.com' }] },
    mail: { items: [{ mail: 'm@example.com' }] },
  }, MAP_OPTIONS)

  A.equal(result.stats.linkedinRows, 2, 'linkedinRows')
  A.equal(result.stats.linkedinWithEmail, 2, 'linkedinWithEmail')
  A.equal(result.stats.officialRows, 1, 'officialRows')
  A.equal(result.stats.officialNamed, 1, 'officialNamed')
  A.equal(result.stats.mailRows, 1, 'mailRows')
  A.equal(result.stats.totalContacts, 4, 'totalContacts')
  A.equal(result.stats.mergedEmails, 4, 'mergedEmails')
  A.equal(result.stats.droppedNoIdentifier, 0, 'droppedNoIdentifier')
  A.deepEqual(result.warnings, [], '未触顶时无警告')
})

await test('传整包回包也能映射（自动解出 data）', async () => {
  const result = mapToContactInputs({
    data: {
      posts: { items: [{ pn: 'Wrap Person', title: 'Buyer', dept: '采购部', mail: 'w@example.com', url: '***' }] },
    },
  }, MAP_OPTIONS)

  A.equal(result.contacts.length, 1, '应从 data 里取出 posts')
  A.equal(result.contacts[0].name, 'Wrap Person', '姓名应正确')
})

await test('空数据不抛，返回空联系人列表', async () => {
  const result = mapToContactInputs({}, MAP_OPTIONS)
  A.deepEqual(result.contacts, [], '空数据得到空列表')
  A.equal(result.stats.totalContacts, 0, 'totalContacts 为 0')
  A.deepEqual(result.warnings, [], '空数据无警告')

  const broken = mapToContactInputs(null)
  A.deepEqual(broken.contacts, [], 'null 也不抛')
})

await test('映射是纯函数：不改动入参', async () => {
  const raw = {
    posts: { items: [{ pn: 'Pure Person', title: 'Buyer', dept: '采购部', mail: 'pure@example.com', url: '***' }] },
  }
  const snapshot = JSON.stringify(raw)
  mapToContactInputs(raw, MAP_OPTIONS)
  A.equal(JSON.stringify(raw), snapshot, '入参不应被改写')
})

await test('映射结果可直接喂给 upsert_contact：字段类型正确', async () => {
  const result = mapToContactInputs({
    posts: { items: [{ pn: 'Type Person', title: 'Buyer', dept: '采购部', mail: 't@example.com', url: '***' }] },
  }, MAP_OPTIONS)

  const contact = result.contacts[0]
  A.equal(typeof contact.accountId, 'string', 'accountId 应是字符串')
  A.ok(Array.isArray(contact.emails), 'emails 应是数组')
  A.ok(contact.emails.every((e) => typeof e === 'string' && e.includes('@')), 'emails 每项都应是地址')
  for (const key of ['name', 'title', 'department', 'channel', 'method', 'sourceUrl', 'linkedin']) {
    A.equal(typeof contact[key], 'string', `${key} 应是字符串`)
  }
})

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------
if (failures.length > 0) {
  console.log('')
  for (const [label, message] of failures) console.log(`失败用例：${label}\n  ${message}`)
}
console.log(`\n通过 ${passed} / 失败 ${failed}`)
if (failed > 0) process.exitCode = 1
