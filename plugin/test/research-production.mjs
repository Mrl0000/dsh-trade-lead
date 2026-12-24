// 生产属性与主体性质判定的回归测试。
//
// 分两段。第一段测纯函数（production.js），用合成页面覆盖三态与五态的边界。
// 第二段测落盘策略（service.verifyProduction）：verified 才自动写 true、
// rejected 不写 false、抓取失败不判 rejected、dryRun 不落盘。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'
import {
  ENTITY_NATURES,
  PRODUCTION_VERDICTS,
  collectSignals,
  foldAccents,
  judgeEntityNature,
  judgeProduction,
  rankProductionPages,
} from '../lib/research/production.js'

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (err) {
    results.push(['fail', label, err.message])
  }
}

// 填充文字。不含任何信号词，只为把正文撑过 200 字的可用下限。
const FILL = 'Chung toi cung cap thiet bi cho khach hang trong nuoc va quoc te. '
const pad = (text) => `${text} ${FILL.repeat(4)}`
const page = (url, title, bodyText) => ({ url, title, bodyText: pad(bodyText) })

// ---------------------------------------------------------------------------
// 一、词表与折叠
// ---------------------------------------------------------------------------

await test('导出的三态与五态顺序固定', () => {
  assert.deepEqual(PRODUCTION_VERDICTS, ['verified', 'rejected', 'pending'])
  assert.deepEqual(ENTITY_NATURES, ['terminal', 'channel_a', 'channel_b', 'trader', 'unknown'])
})

await test('越南语声调折成无声调，大小写跟着原字符', () => {
  assert.equal(foldAccents('Nhà máy sản xuất'), 'Nha may san xuat')
  assert.equal(foldAccents('ĐẠI LÝ'), 'DAI LY')
  assert.equal(foldAccents('khu công nghiệp'), 'khu cong nghiep')
  // 已经折叠过的文本再折一次结果不变，判定可以重复调用。
  assert.equal(foldAccents(foldAccents('Nhà máy')), 'Nha may')
})

await test('英文信号走词边界，不在长词里误命中', () => {
  const signals = collectSignals([page('a', '', 'We have a plantation and a planetarium. Nothing else here.')])
  assert.equal(signals.production.length, 0, 'plantation 与 planetarium 不应命中 plant')
})

await test('正文过短的页面不进判定，但仍计入已抓页数', () => {
  const signals = collectSignals([{ url: 'a', title: '工厂', bodyText: '工厂' }])
  assert.equal(signals.fetchedPages, 1)
  assert.equal(signals.usablePages, 0)
  assert.equal(signals.production.length, 0)
})

// ---------------------------------------------------------------------------
// 二、生产属性三态
// ---------------------------------------------------------------------------

await test('生产信号跨两页互证判 verified', () => {
  const out = judgeProduction({
    companyName: 'Acme',
    pages: [
      page('a', 'About', 'We operate a manufacturing plant in Bac Ninh.'),
      page('b', 'Factory', 'Our factory runs eight assembly lines.'),
    ],
  })
  assert.equal(out.verdict, 'verified')
  assert.ok(out.signals.production.length >= 2)
  assert.ok(out.basis.includes('分布在'), `依据应写明跨页，实际：${out.basis}`)
})

await test('单页命中多个生产词不判 verified', () => {
  // pwvietnam.com 首页写「服务于 nhà máy 的 sản xuất」，它卖三维测量软件，一次命中三个生产词。
  // 单页命中只说明页面提到了工厂，不说明页面属于工厂。
  const out = judgeProduction({
    companyName: 'Acme',
    pages: [page('a', 'Home', 'Our factory and manufacturing plant are in Vietnam.')],
  })
  assert.equal(out.verdict, 'pending')
  assert.ok(out.signals.production.length >= 2)
})

await test('单页写生产词又写认证仍判 verified', () => {
  // 单页要靠认证补强。认证是公司自己申请的，比正文提到工厂难伪造。
  const out = judgeProduction({
    companyName: 'Acme',
    pages: [page('a', 'Home', 'Our factory is ISO 9001 certified.')],
  })
  assert.equal(out.verdict, 'verified')
})

await test('一个生产词加一个管理体系认证，且无贸易信号，判 verified', () => {
  const out = judgeProduction({
    companyName: 'Acme',
    pages: [page('a', 'Certification', 'Our factory is ISO 9001 certified.')],
  })
  assert.equal(out.verdict, 'verified')
})

await test('只有生产词没有认证也没有第二个词，判 pending', () => {
  const out = judgeProduction({
    companyName: 'Acme',
    pages: [page('a', 'Home', 'We have a factory.')],
  })
  assert.equal(out.verdict, 'pending')
  assert.ok(out.basis.includes('不足 2 个'), `依据应写明数量不足，实际：${out.basis}`)
})

await test('无生产词但挂只发给制造场地的认证，判 verified', () => {
  // 认证页常写满编号而正文不提工厂，例如 secoautomotive.com 的 award-certification 页。
  const out = judgeProduction({
    companyName: 'Acme',
    pages: [page('a', 'Certification', 'IATF 16949 ISO 9001 ISO 14001 ISO/TS 16949')],
  })
  assert.equal(out.verdict, 'verified')
  assert.ok(out.basis.includes('制造场地专属认证'), `依据应写明是哪条路径，实际：${out.basis}`)
})

await test('代理商常见的 ISO 9001 单独出现不判 verified', () => {
  // ISO 9001 贸易商也能拿，只它一个不能当生产证据。
  const out = judgeProduction({
    companyName: 'Acme',
    pages: [page('a', 'About', 'Our company holds ISO 9001.')],
  })
  assert.equal(out.verdict, 'pending')
})

await test('制造场地认证与贸易信号同时出现时判 pending', () => {
  const out = judgeProduction({
    companyName: 'Acme',
    pages: [page('a', 'About', 'IATF 16949 certified. We are a distributor and trading company.')],
  })
  assert.equal(out.verdict, 'pending')
})

await test('生产词与贸易词混在一起不判 verified', () => {
  // 制造商官网常写「工厂 + 我们也做分销」。判 verified 会让 A 池收进渠道商，
  // 这类页面交给人工看，落 pending。
  const out = judgeProduction({
    companyName: 'Acme',
    pages: [page('a', 'Home', 'Our factory makes PCB. We are also a distributor and a trading company.')],
  })
  assert.equal(out.verdict, 'pending')
  assert.ok(out.signals.trade.length >= 2)
  assert.ok(out.signals.production.length >= 1)
})

await test('纯贸易页面判 rejected，依据写出贸易信号', () => {
  const out = judgeProduction({
    companyName: 'Acme',
    pages: [page('a', 'Home', 'We are a trading company, a distributor, an importer and a wholesaler of components.')],
  })
  assert.equal(out.verdict, 'rejected')
  assert.ok(out.signals.production.length === 0)
  assert.ok(out.basis.includes('贸易信号'), `依据应写明贸易信号，实际：${out.basis}`)
})

await test('一个页面都没抓到判 pending，不判 rejected', () => {
  const out = judgeProduction({ companyName: 'Acme', pages: [] })
  assert.equal(out.verdict, 'pending')
  assert.equal(out.basis, '未抓到任何页面')
})

await test('抓到的页面全部过短也判 pending', () => {
  const out = judgeProduction({ companyName: 'Acme', pages: [{ url: 'a', title: '', bodyText: '工厂' }] })
  assert.equal(out.verdict, 'pending')
  assert.ok(out.basis.includes('正文过短'), `依据应写明正文过短，实际：${out.basis}`)
})

await test('越南语页面同样能判 verified', () => {
  const out = judgeProduction({
    companyName: 'Cong ty TNHH Acme',
    pages: [
      page('a', 'Trang chu', 'Chung toi co nha may tai Khu cong nghiep Bac Ninh.'),
      page('b', 'Ve chung toi', 'Day chuyen san xuat hien dai, cong suat lon.'),
    ],
  })
  assert.equal(out.verdict, 'verified')
  assert.ok(out.signals.production.some((h) => h.word.includes('nhà máy')))
})

await test('中文页面同样能判 verified', () => {
  const out = judgeProduction({
    companyName: '某某电子',
    pages: [
      page('a', '公司简介', '本公司自有工厂与生产线，位于工业园区。'),
      page('b', '生产基地', '厂区面积两万平方米，年产能充足。'),
    ],
  })
  assert.equal(out.verdict, 'verified')
})

// ---------------------------------------------------------------------------
// 三、主体性质五态
// ---------------------------------------------------------------------------

await test('有生产证据判 terminal', () => {
  const production = judgeProduction({
    companyName: 'Acme',
    pages: [
      page('a', 'Home', 'Our factory and manufacturing plant.'),
      page('b', 'About', 'We run two plants and an assembly line.'),
    ],
  })
  const out = judgeEntityNature({ companyName: 'Acme', production })
  assert.equal(out.entityNature, 'terminal')
})

await test('授权代理判 channel_a', () => {
  const out = judgeEntityNature({
    companyName: 'Acme',
    pages: [page('a', 'Home', 'We are the authorized distributor of Samsung SSDs in Vietnam.')],
  })
  assert.equal(out.entityNature, 'channel_a')
})

await test('普通分销判 channel_b', () => {
  const out = judgeEntityNature({
    companyName: 'Acme',
    pages: [page('a', 'Home', 'We are a dealer and run a retail chain of computer shops.')],
  })
  assert.equal(out.entityNature, 'channel_b')
})

await test('纯贸易词判 trader', () => {
  const out = judgeEntityNature({
    companyName: 'Acme',
    pages: [page('a', 'Home', 'We are a trading company and importer of electronic components.')],
  })
  assert.equal(out.entityNature, 'trader')
})

await test('页面无角色证据判 unknown，不硬猜', () => {
  const out = judgeEntityNature({
    companyName: 'Acme',
    pages: [page('a', 'Home', 'Welcome to our website. We sell many products to customers.')],
  })
  assert.equal(out.entityNature, 'unknown')
  assert.ok(out.basis.includes('未判定'))
})

await test('一个页面都没抓到时主体性质也是 unknown', () => {
  const out = judgeEntityNature({ companyName: 'Acme', pages: [] })
  assert.equal(out.entityNature, 'unknown')
  assert.equal(out.basis, '页面不可用，主体性质未判定')
})

await test('生产证据优先于渠道证据：同时写生产和分销判 terminal', () => {
  // 自己生产又同时做分销的公司，对我们是终端：它自己会用 SSD，不是替别人转手。
  const pages = [
    page('a', 'Home', 'Our factory and manufacturing plant. We are also a distributor.'),
    page('b', 'Factory', 'Our plant runs eight assembly lines.'),
  ]
  const production = judgeProduction({ companyName: 'Acme', pages })
  assert.equal(production.verdict, 'verified')
  const out = judgeEntityNature({ companyName: 'Acme', pages, production })
  assert.equal(out.entityNature, 'terminal')
})

// ---------------------------------------------------------------------------
// 四、工作区页挑选
// ---------------------------------------------------------------------------

await test('工作区页优先于产品页与招聘页', () => {
  const picked = rankProductionPages([
    { url: 'https://x.com/product/ssd', text: 'SSD' },
    { url: 'https://x.com/tuyen-dung', text: 'Tuyen dung' },
    { url: 'https://x.com/nha-may', text: 'Nha may' },
    { url: 'https://x.com/certifications', text: 'Chung nhan' },
    { url: 'https://x.com/ve-chung-toi', text: 'Gioi thieu' },
  ], { maxPages: 3 })
  const urls = picked.map((x) => x.url)
  assert.equal(urls.length, 3)
  assert.ok(urls.includes('https://x.com/nha-may'), `工厂页应入选，实际 ${urls.join(' ')}`)
  assert.ok(urls.includes('https://x.com/certifications'), `认证页应入选，实际 ${urls.join(' ')}`)
  assert.ok(!urls.some((u) => u.includes('product')), '产品页不应入选')
  assert.ok(!urls.some((u) => u.includes('tuyen-dung')), '招聘页不应入选')
})

await test('同一路径不重复占名额', () => {
  const picked = rankProductionPages([
    { url: 'https://x.com/nha-may', text: 'Nha may' },
    { url: 'https://x.com/nha-may/', text: 'Nha may 2' },
    { url: 'https://x.com/about', text: 'About' },
  ], { maxPages: 3 })
  assert.equal(picked.length, 2)
})

await test('没有工厂页时返回空数组，不硬凑', () => {
  const picked = rankProductionPages([{ url: 'https://x.com/product/a', text: 'A' }], { maxPages: 3 })
  assert.equal(picked.length, 0)
})

// ---------------------------------------------------------------------------
// 五、落盘策略（service.verifyProduction）
// ---------------------------------------------------------------------------

async function makeService() {
  const dir = await mkdtemp(join(tmpdir(), 'production-svc-'))
  const service = new TradeLeadService(resolveConfig({}))
  service.store.root = dir
  service.store.file = join(dir, 'state.json')
  service.store.state = null
  service.store.mtimeMs = 0
  return { service, dir }
}

async function seedAccount(service, row) {
  const batch = await service.createBatch({ name: 't', productLine: 'SATA-SSD', country: '越南' })
  await service.importRows(batch.id, [{
    name: row.name,
    domain: row.domain || '',
    website: row.website || '',
    hsCode: '85235111',
    description: 'SSD',
  }])
  const accounts = Object.values((await service.state()).accounts)
  return accounts.find((a) => a.name === row.name)
}

// 假页面。html 里带同域链接，用来验证工作区页会被跟着抓。
const fakePage = (finalUrl, title, bodyText, html = '') => ({
  ok: true,
  fetched: true,
  status: 200,
  url: finalUrl,
  finalUrl,
  html: `<html><title>${title}</title><body>${bodyText}${html}</body></html>`,
  title,
  bodyText,
  contentType: 'text/html',
  elapsedMs: 1,
  error: '',
})

const fakeFail = (error) => ({ ok: false, fetched: false, status: 0, url: '', title: '', bodyText: '', error })

await test('verified 自动写 productionVerified true 与 entityNature terminal', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Manufacturing', domain: 'acme.example' })
    const out = await service.verifyProduction(account.id, {
      dryRun: false,
      fetchPage: async (url) => fakePage(url, 'Home',
        pad('We operate a factory and a manufacturing plant in Vietnam. ISO 9001 certified.')),
    })
    assert.equal(out.verdict, 'verified')
    assert.equal(out.written.productionVerified, true)
    assert.equal(out.written.entityNature, 'terminal')

    const after = (await service.state()).accounts[account.id]
    assert.equal(after.productionVerified, true)
    assert.equal(after.entityNature, 'terminal')
    assert.equal(after.productionCheck.verdict, 'verified')
    assert.ok(after.productionCheck.basis.length > 0)
    assert.ok(after.productionCheck.pages.length > 0)
    assert.ok(after.evidence.some((e) => String(e.note || '').includes('生产属性 verified')))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('rejected 只写 productionCheck，不动 productionVerified', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Trading', domain: 'acme.example' })
    const out = await service.verifyProduction(account.id, {
      dryRun: false,
      fetchPage: async (url) => fakePage(url, 'Home',
        pad('We are a trading company and a distributor and an importer of components.')),
    })
    assert.equal(out.verdict, 'rejected')
    assert.equal(out.written.productionVerified, null, 'rejected 不自动写 false')

    const after = (await service.state()).accounts[account.id]
    assert.equal(after.productionVerified, null, 'productionVerified 应保持待核')
    assert.equal(after.productionCheck.verdict, 'rejected')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('页面抓取全部失败判 pending，不写任何字段', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Offline', domain: 'acme.example' })
    const out = await service.verifyProduction(account.id, {
      dryRun: false,
      fetchPage: async () => fakeFail('ENOTFOUND'),
    })
    assert.equal(out.verdict, 'pending')
    assert.equal(out.written.productionVerified, null)
    assert.equal(out.written.entityNature, '')

    const after = (await service.state()).accounts[account.id]
    assert.equal(after.productionVerified, null)
    assert.equal(after.entityNature, 'unknown')
    assert.equal(after.productionCheck.verdict, 'pending')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('trader 与 unknown 不写入 entityNature', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Trade Only', domain: 'acme.example' })
    const out = await service.verifyProduction(account.id, {
      dryRun: false,
      fetchPage: async (url) => fakePage(url, 'Home',
        pad('We are a trading company and an importer of electronic components.')),
    })
    assert.equal(out.entityNature, 'trader')
    assert.equal(out.written.entityNature, '')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.entityNature, 'unknown', 'trader 是扣分项，判出来也不自动写')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('dryRun 默认开启，判定结果返回但不落盘', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Dry', domain: 'acme.example' })
    const out = await service.verifyProduction(account.id, {
      fetchPage: async (url) => fakePage(url, 'Home', pad('Our factory is ISO 9001 certified.')),
    })
    assert.equal(out.dryRun, true)
    assert.equal(out.verdict, 'verified')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.productionVerified, null, 'dryRun 不写盘')
    assert.equal(after.productionCheck, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('跟着首页链接抓工作区页，不抓产品页', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Links', domain: 'acme.example' })
    const visited = []
    await service.verifyProduction(account.id, {
      dryRun: true,
      fetchPage: async (url) => {
        visited.push(url)
        const links = '<a href="/product/a">SSD</a><a href="/nha-may">Nha may</a><a href="/tuyen-dung">Jobs</a>'
        return fakePage(url, 'Home', pad('Welcome.'), url.endsWith('/') || !url.includes('/', 8) ? links : '')
      },
    })
    assert.ok(visited.length > 1, '应跟着首页链接再抓')
    assert.ok(visited.some((u) => u.includes('nha-may')), `应抓工厂页，实际 ${visited.join(' ')}`)
    assert.ok(!visited.some((u) => u.includes('product')), '不应抓产品页')
    assert.ok(!visited.some((u) => u.includes('tuyen-dung')), '不应抓招聘页')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('裸域抓不到补一次 www', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Www', website: 'https://acme.example/' })
    const visited = []
    await service.verifyProduction(account.id, {
      dryRun: true,
      fetchPage: async (url) => {
        visited.push(url)
        if (!url.includes('www.')) return fakeFail('ECONNRESET')
        return fakePage(url, 'Home', pad('Our factory and manufacturing plant.'))
      },
    })
    assert.ok(visited.some((u) => u.includes('www.')), `应重试 www，实际 ${visited.join(' ')}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('账户没有官网也没有域名时跳过，不报错', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme No Site' })
    const out = await service.verifyProduction(account.id, { dryRun: false })
    assert.equal(out.skipped, true)
    assert.equal(out.verdict, 'pending')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('账户不存在时报错', async () => {
  const { service, dir } = await makeService()
  try {
    await assert.rejects(() => service.verifyProduction('A99999', {}), /账户不存在/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('重跑不重复写同一条证据', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Repeat', domain: 'acme.example' })
    const opts = {
      dryRun: false,
      fetchPage: async (url) => fakePage(url, 'Home', pad('Our factory is ISO 9001 certified.')),
    }
    await service.verifyProduction(account.id, opts)
    await service.verifyProduction(account.id, opts)
    const after = (await service.state()).accounts[account.id]
    const notes = after.evidence.filter((e) => String(e.note || '').includes('生产属性'))
    assert.equal(notes.length, 1, `同一条证据不应重复，实际 ${notes.length} 条`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 六、判定写进评分后的分层变化
// ---------------------------------------------------------------------------

await test('核成 verified 后重算，生产属性待核的封顶解除', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Score', domain: 'acme.example' })
    const before = await service.scoreBatch()
    assert.equal(before.A, 0)

    await service.verifyProduction(account.id, {
      dryRun: false,
      fetchPage: async (url) => fakePage(url, 'Home',
        pad('We operate a factory and a manufacturing plant in Vietnam. ISO 9001 certified.')),
    })
    await service.scoreBatch()

    const after = (await service.state()).accounts[account.id]
    assert.equal(after.productionVerified, true)
    assert.equal(after.fitDetail.pendingProductionReview, false, '核过之后不应再标待核')
    const gate = after.fitDetail.gates.find((g) => g.id === 'G7')
    assert.ok(gate && gate.pass === true, 'G7 应通过')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('主体性质取值无效时按中性计分，basis 点名', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Bad Nature', domain: 'acme.example' })
    await service.store.mutate((state) => {
      state.accounts[account.id].entityNature = 'Terminal '
    })
    await service.scoreBatch()
    const after = (await service.state()).accounts[account.id]
    const part = after.fitDetail.parts.find((p) => p.key === 'entityNature')
    assert.equal(part.score, 10, '表外取值按中性 10/20 计')
    assert.ok(part.basis.includes('取值无效'), `应点名取值无效，实际：${part.basis}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------- 报告 ----------
const failed = results.filter(([status]) => status === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
const passed = results.length - failed.length
console.log(`\n通过 ${passed} / 失败 ${failed.length}`)
if (failed.length > 0) process.exitCode = 1
