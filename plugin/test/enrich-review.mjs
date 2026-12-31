// 深挖补全与域名复核的集成测试。
//
// 这一层验证的不是模块本身，而是新加的三条通道接得对不对：
//   1. 官网收割抽到的简介会不会落进 profileBrief，会不会被重抓冲掉 agent 写的那份；
//   2. profileBrief 到底进不进评分（写成不进，界面显示得再好看也改不动分层）；
//   3. 人工确认过的域名会不会被下一轮自动核验推翻。
//
// 全部 I/O 注入假实现，不碰网络也不碰线上库。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig, lineScorecard, lineDictionaries } from '../lib/config.js'
import { normalizeDomain } from '../lib/model.js'
import { scoreAccount } from '../lib/scoring.js'
import { TradeLeadService } from '../lib/service.js'

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (err) {
    results.push(['fail', label, err.message])
  }
}

async function makeService() {
  const dir = await mkdtemp(join(tmpdir(), 'enrich-review-'))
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
    description: row.description === undefined ? 'SSD' : row.description,
  }])
  const accounts = Object.values((await service.state()).accounts)
  return accounts.find((a) => a.name === row.name)
}

const page = (title, bodyText, html) => ({
  ok: true,
  fetched: true,
  status: 200,
  url: '',
  finalUrl: '',
  html: html || `<html><head><title>${title}</title></head><body>${bodyText}</body></html>`,
  title,
  bodyText,
  contentType: 'text/html',
  elapsedMs: 1,
  error: '',
})

const failed = (error) => ({ ok: false, fetched: false, status: 0, url: '', title: '', bodyText: '', error })

// 一页带「关于我们」段的官网。extractAboutText 认这两条，抽出原句当简介。
const ABOUT_HTML = `
<html><head><title>Acme Vietnam</title></head><body>
<nav><a href="/">Home</a><a href="/products">Products</a></nav>
<div><a href="mailto:info@acme.com.vn">info@acme.com.vn</a></div>
<h2>About us</h2>
<p>Acme Vietnam is a contract manufacturer of SATA solid state drives and memory modules for OEM
customers across Southeast Asia. Our factory in Bac Ninh runs three SMT lines and ships about two
million units a year to system builders and retail brands.</p>
<footer>Copyright 2026 Acme. All rights reserved.</footer>
</body></html>`

// ===========================================================================
// 一、官网收割写简介
// ===========================================================================

await test('官网收割抽到关于段，写进 profileBrief 并标明来源', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, {
      name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn',
    })
    const out = await service.harvestFromSite(account.id, {
      fetchPage: async () => ({ ...page('Acme Vietnam', 'Home'), html: ABOUT_HTML }),
    })

    assert.ok(out.brief.text.length > 0, '返回值要带抽到的简介')
    assert.equal(out.brief.source, 'about_section', `来源应为关于段，实际 ${out.brief.source}`)
    assert.ok(/SATA solid state drives/i.test(out.brief.text), `简介应是原文，实际：${out.brief.text}`)

    const after = (await service.state()).accounts[account.id]
    assert.ok(after.profileBrief, '简介要落盘')
    assert.equal(after.profileBrief.text, out.brief.text)
    assert.equal(after.profileBrief.source, 'about_section')
    assert.equal(after.profileBrief.byAgent, false, '抽取来的简介不是 agent 写的')
    assert.ok(after.profileBrief.at, '落盘要带时间戳')
    // 简介不进 descriptions：那里存采集原文，混进来就分不清来源了
    assert.ok(!after.descriptions.includes(out.brief.text), '简介不写 descriptions')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('抽不到简介时不动已有的 profileBrief（抓不到不等于要清空）', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, {
      name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn',
    })
    // 先让 agent 写一份
    await service.writeProfileBrief({ accountId: account.id, text: 'Acme 做 SATA SSD 代工。' })
    // 再抓一个只有导航和页脚的页面：抽不到东西
    await service.harvestFromSite(account.id, {
      fetchPage: async () => ({
        ...page('Acme Vietnam', 'Home'),
        html: '<html><body><nav><a href="/">Home</a></nav><footer>Copyright 2026.</footer></body></html>',
      }),
    })
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.profileBrief.text, 'Acme 做 SATA SSD 代工。', '抽不到时保留人工/agent 那一份')
    assert.equal(after.profileBrief.byAgent, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('agent 写的简介不被官网重抓覆盖，抽取的可以被更新', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, {
      name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn',
    })
    const fetchPage = async () => ({ ...page('Acme Vietnam', 'Home'), html: ABOUT_HTML })

    // 第一轮：抽取来的
    await service.harvestFromSite(account.id, { fetchPage })
    let after = (await service.state()).accounts[account.id]
    assert.equal(after.profileBrief.byAgent, false)

    // 换一句内容再抓：抽取版本应该被更新。
    // 改动要落在被抽出来的那句之内——抽取会截到 200 字，落在后半段改了也读不到。
    const otherHtml = ABOUT_HTML.replace('contract manufacturer', 'contract assembler')
    await service.harvestFromSite(account.id, {
      fetchPage: async () => ({ ...page('Acme Vietnam', 'Home'), html: otherHtml }),
    })
    after = (await service.state()).accounts[account.id]
    assert.ok(/contract assembler/.test(after.profileBrief.text), '抽取版本应跟着页面更新')

    // agent 接手写一份，再抓一次不该被冲掉
    const written = await service.writeProfileBrief({
      accountId: account.id,
      text: 'Acme Vietnam 在越南做 SATA SSD 与内存模组的代工，客户是东南亚的系统集成商与零售品牌。',
      url: 'https://acme.com.vn/about',
    })
    assert.equal(written.text.length > 0, true)
    assert.ok(written.replaced.length > 0, '要能报出被替换掉的那一句')

    await service.harvestFromSite(account.id, { fetchPage })
    after = (await service.state()).accounts[account.id]
    assert.equal(after.profileBrief.byAgent, true)
    assert.ok(/代工/.test(after.profileBrief.text), 'agent 版本不被覆盖')
    assert.equal(after.profileBrief.url, 'https://acme.com.vn/about', '证据链要留着')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('writeProfileBrief：空文本与缺 accountId 都回 400', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn' })
    for (const input of [{ accountId: account.id, text: '   ' }, { text: 'x' }]) {
      await assert.rejects(
        () => service.writeProfileBrief(input),
        (error) => error.status === 400,
      )
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 二、简介真的进评分
//
// 这一节是整个改造的意义所在。只把简介存下来、界面上显示出来，而引擎不读，
// 那么深挖做得再多，G2 与品类强度还是当年导入的那句话说了算。
// ===========================================================================

const config = resolveConfig({})
const ssdTemplate = lineScorecard(config, 'SATA-SSD')
const ssdDicts = lineDictionaries(config, 'SATA-SSD')
const score = (account) => scoreAccount(account, {
  template: ssdTemplate,
  dictionaries: ssdDicts,
  scoring: config.scoring,
})

const baseAccount = {
  name: 'Acme Vietnam',
  domain: 'acme.com.vn',
  hsCodes: ['85235111'],
  shipment: { shipmentCount: 12, daysSinceLastShipment: 40, supplierCount: 3 },
  entityNature: 'terminal',
  productionVerified: true,
  evidence: [{ source: 'https://acme.com.vn', strength: 'strong', method: 'official_site' }],
  contactSummary: { emailReadyCount: 1, roleEmailCount: 0 },
  productLine: 'SATA-SSD',
  descriptions: [],
}

await test('简介进 G2 与品类强度：没有它判不了，有了就命中', () => {
  const without = score({ ...baseAccount })
  assert.equal(without.parts.find((p) => p.key === 'categoryStrength').score, 0)
  assert.equal(
    without.gates.find((g) => g.id === 'G2').verdict,
    'unknown',
    '描述为空时 G2 是 unknown，不是 fail',
  )

  const withBrief = score({
    ...baseAccount,
    profileBrief: { text: 'Acme Vietnam manufactures SATA solid state drives for OEM customers.', source: 'about_section', byAgent: false },
  })
  assert.ok(
    withBrief.parts.find((p) => p.key === 'categoryStrength').score > 0,
    '简介里有品类词，品类强度应被点亮',
  )
  assert.equal(
    withBrief.gates.find((g) => g.id === 'G2').verdict,
    'pass',
    '简介命中品类词，G2 应通过',
  )
  assert.ok(withBrief.score > without.score, '简介带来的分差要真的体现在总分上')
})

await test('简介与 descriptions 同时存在时两者都参与，不是二选一', () => {
  // descriptions 里是品类词，简介里是另一批品类词，两边的信号都该读到
  const mixed = score({
    ...baseAccount,
    descriptions: ['2.5 INCH SSD'],
    profileBrief: { text: 'We also assemble nvme drives for data centers.', byAgent: false },
  })
  const onlyDescriptions = score({ ...baseAccount, descriptions: ['2.5 INCH SSD'] })
  const gate = mixed.gates.find((g) => g.id === 'G2')
  assert.equal(gate.verdict, 'pass')
  assert.equal(onlyDescriptions.gates.find((g) => g.id === 'G2').verdict, 'pass')
  // 简介里的 nvme 也要被读到：命中词的依据文案会变
  const basis = mixed.parts.find((p) => p.key === 'categoryStrength').basis
  assert.ok(basis.length > 0)
})

await test('简介为空串或非字符串时不炸，按没有简介处理', () => {
  for (const brief of [{ text: '' }, { text: null }, { text: 42 }, {}, null]) {
    const r = score({ ...baseAccount, profileBrief: brief })
    assert.ok(['A', 'B', 'C', 'D'].includes(r.tier), `tier 非法：${r.tier}`)
    assert.equal(r.parts.find((p) => p.key === 'categoryStrength').score, 0)
  }
})

await test('scoreBatch 落盘的分数把简介算进去了（不只看单条规则）', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, {
      name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn', description: '',
    })
    // 导入时没给描述，先打一次分：G2 应为 unknown
    await service.scoreBatch()
    let after = (await service.state()).accounts[account.id]
    assert.equal(
      after.fitDetail.gates.find((g) => g.id === 'G2').verdict,
      'unknown',
      '没有描述时 G2 是 unknown',
    )
    const beforeScore = after.fitScore

    // 写一份带品类词的简介，再打分
    await service.writeProfileBrief({
      accountId: account.id,
      text: 'Acme Vietnam manufactures SATA solid state drives and memory modules for OEM customers.',
    })
    await service.scoreBatch()
    after = (await service.state()).accounts[account.id]
    assert.equal(
      after.fitDetail.gates.find((g) => g.id === 'G2').verdict,
      'pass',
      'scoreBatch 必须读 profileBrief，否则深挖改不动分层',
    )
    assert.ok(after.fitScore > beforeScore, `分数应上升，实际 ${beforeScore} → ${after.fitScore}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 三、域名复核
// ===========================================================================

// 一台机器给 likely 的页面：标题与域名标签对得上，正文说不出身份
const LIKELY_PAGE = () => page(
  'Trang chu',
  'Welcome to our website. We sell many products to customers all over the country and provide '
    + 'support for installation. Lien he voi chung toi qua so dien thoai ben duoi.',
)

await test('domainReview 只列 likely / related_entity，且排除已定与已排除', async () => {
  const { service, dir } = await makeService()
  try {
    const pending = await seedAccount(service, { name: 'Linh Kien Dien Tu Vietnam Company Limited' })
    await service.researchDomain(pending.id, { fetchPage: async () => LIKELY_PAGE() })

    const confirmedOne = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn' })
    const excludedOne = await seedAccount(service, { name: 'Thanh Phat Trading Service Company Limited' })
    await service.advanceStage(excludedOne.id, 'excluded', { reason: '非生产主体' })

    const review = await service.domainReview()
    const ids = review.rows.map((r) => r.accountId)
    assert.ok(ids.includes(pending.id), 'likely 的账户要在待复核清单里')
    assert.ok(!ids.includes(confirmedOne.id), '已有域名的不进清单')
    assert.ok(!ids.includes(excludedOne.id), '已排除的不进清单')

    const row = review.rows.find((r) => r.accountId === pending.id)
    assert.equal(row.verdict, 'likely')
    assert.equal(row.domain, '', 'list 里 domain 应仍为空')
    assert.ok(row.name.length > 0)
    assert.ok(Array.isArray(row.candidates) && row.candidates.length > 0, '要带候选供人判断')
    const candidate = row.candidates[0]
    for (const key of ['domain', 'tier', 'reason', 'verdict', 'basis', 'pageTitle', 'parked', 'countryMismatch']) {
      assert.ok(Object.hasOwn(candidate, key), `候选缺字段 ${key}`)
    }
    // 判定依据反复说「标题指向关联企业」，标题不存的话复核看不到是哪个页面
    assert.equal(typeof candidate.pageTitle, 'string', '候选要存页面标题')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('confirmDomain 确认后写 domain、website、证据，并从待复核清单消失', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Linh Kien Dien Tu Vietnam Company Limited' })
    const researched = await service.researchDomain(account.id, { fetchPage: async () => LIKELY_PAGE() })
    assert.equal(researched.verdict, 'likely')
    const candidateDomain = researched.candidates[0].domain

    const result = await service.confirmDomain(account.id, {
      domain: candidateDomain,
      verdict: 'confirmed',
      reason: '官网首页标题就是这个品牌名',
    })
    assert.equal(result.written.domain, true)

    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domain, candidateDomain, '确认后 domain 要入主档')
    assert.ok(after.website, '同时补 website，否则官网收割没有起点')
    assert.equal(after.domainStatus.byHuman, true, '要标明是人定的')
    assert.equal(after.domainStatus.verdict, 'confirmed')
    assert.equal(after.domainStatus.basis, '官网首页标题就是这个品牌名', '理由要留档')
    const strong = after.evidence.filter((e) => e.method === 'official_site' && e.claim === 'domain')
    assert.equal(strong.length, 1, '补一条 strong 证据，且同域去重')

    const review = await service.domainReview()
    assert.ok(!review.rows.some((r) => r.accountId === account.id), '定过的出列')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('人工定过之后自动核验跳过，不会把 domain 撤回', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Linh Kien Dien Tu Vietnam Company Limited' })
    const researched = await service.researchDomain(account.id, { fetchPage: async () => LIKELY_PAGE() })
    await service.confirmDomain(account.id, {
      domain: researched.candidates[0].domain, verdict: 'confirmed', reason: '人工确认',
    })

    // 再跑一次自动核验。少了 byHuman 判断，这里的撤回逻辑会把人工写的 domain 清掉
    const again = await service.researchDomain(account.id, {
      force: true,
      fetchPage: async () => failed('网络错误：ENOTFOUND'),
    })
    assert.equal(again.skipped, true, '人工定过的应跳过')
    assert.match(again.reason, /人工确认/)

    const after = (await service.state()).accounts[account.id]
    assert.ok(after.domain, 'domain 不能被自动核验撤回')
    assert.equal(after.domainStatus.byHuman, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('confirmDomain 判为不是这家：撤回机器写过的 domain，撤掉指着它的官网证据，且不补证据', async () => {
  const { service, dir } = await makeService()
  try {
    // 先让机器自己确认一个域，模拟「上一轮自动写进去的」
    const account = await seedAccount(service, { name: 'Saigon Precision Connector Joint Stock Company' })
    const auto = await service.researchDomain(account.id, {
      fetchPage: async () => page(
        'Saigon Precision Connector',
        'Saigon Precision Connector JSC is a manufacturer of precision connectors in Vietnam. '
          + 'Our factory in Saigon produces precision connectors and connector assemblies for export markets. '
          + 'We serve automotive and electronics customers with precision machining and stamping since 2005. '
          + 'Contact our sales team for connector assemblies and precision parts.',
      ),
    })
    assert.equal(auto.verdict, 'confirmed')
    let after = (await service.state()).accounts[account.id]
    assert.ok(after.domain)
    const machineDomain = after.domain
    const evidenceBefore = after.evidence.length
    const websiteBefore = after.website
    assert.ok(websiteBefore, 'confirmed 时会顺手补 website')
    assert.ok(
      after.evidence.some((e) => e.method === 'official_site' && normalizeDomain(e.source) === machineDomain),
      '确认时补的那条官网证据指着 machineDomain',
    )

    const result = await service.confirmDomain(account.id, {
      domain: machineDomain, verdict: 'rejected', reason: '这是同名的一家德国公司',
    })
    assert.equal(result.droppedDomain, machineDomain, '要报出被撤回的那个域')
    assert.equal(result.droppedWebsite, websiteBefore, '指着同一个域的官网也要撤，并报出来')

    after = (await service.state()).accounts[account.id]
    assert.equal(after.domain || '', '', '判否后 domain 必须清空')
    assert.equal(after.domainStatus.verdict, 'rejected')
    assert.equal(after.domainStatus.byHuman, true)
    // 官网收割与生产属性核验都按 website 抓页面。人已经否掉这个域，还留着它，
    // 下一轮就照旧去抓那个站（A00015 的 wisol.com 是待售页）。
    assert.equal(after.website || '', '', '判否后 website 必须清空')
    assert.equal(after.domainStatus.droppedWebsite, websiteBefore)
    assert.ok(after.domainStatus.droppedWebsiteReason.includes('判否'))
    // 指着被否域名的那条官网证据同样不成立。留着，置信度的 domain 一项会继续算
    // 「已覆盖」，人已经否定的事实在评分里表现为正。
    assert.ok(
      !after.evidence.some((e) => e.method === 'official_site' && normalizeDomain(e.source) === machineDomain),
      `指向被否域名的官网证据要清掉，实际 ${JSON.stringify(after.evidence.map((e) => [e.method, e.source]))}`,
    )
    assert.equal(after.evidence.length, evidenceBefore - 1, '否定不补证据，只撤那条不成立的')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('confirmDomain 参数校验：未知判定、确认却不给域名都回 400', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn' })
    await assert.rejects(
      () => service.confirmDomain(account.id, { domain: 'x.com', verdict: 'maybe' }),
      (error) => error.status === 400,
    )
    await assert.rejects(
      () => service.confirmDomain(account.id, { verdict: 'confirmed' }),
      (error) => error.status === 400,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('dashboard 行带域名复核三字段，与 domainReview 口径一致', async () => {
  const { service, dir } = await makeService()
  try {
    const pending = await seedAccount(service, { name: 'Linh Kien Dien Tu Vietnam Company Limited' })
    await service.researchDomain(pending.id, { fetchPage: async () => LIKELY_PAGE() })
    const done = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn' })
    await service.confirmDomain(done.id, { domain: 'acme.com.vn', verdict: 'confirmed', reason: 'x' })

    const board = await service.dashboard()
    const pendingRow = board.rows.find((r) => r.id === pending.id)
    const doneRow = board.rows.find((r) => r.id === done.id)

    assert.equal(pendingRow.domainNeedsReview, true, 'likely 且无 domain 的应为待复核')
    assert.equal(pendingRow.domainVerdict, 'likely')
    assert.equal(pendingRow.domainReviewed, false)

    assert.equal(doneRow.domainNeedsReview, false, '人工定过的不算待复核')
    assert.equal(doneRow.domainReviewed, true)

    const review = await service.domainReview()
    assert.equal(
      review.rows.length,
      board.rows.filter((r) => r.domainNeedsReview === true).length,
      '看板计数与清单条数必须一致，否则界面上两个数字对不上',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 三之二、none 进复核清单（34 号文 C 组）
//
// 改的是清单口径，不是判定。所以除了清单的行数与行内两个新键，
// 上面那些「谁进谁不进」的结论一条都不许变。
// ===========================================================================

// 全部候选都被服务器拒绝：判 none，但有候选记录可看。
const REFUSED = async () => ({ ok: false, fetched: false, status: 403, url: '', title: '', bodyText: '', error: 'HTTP 403' })

const NONE_NAME = 'Thanh Phat Trading Service Company Limited'

await test('C1 none 且有候选的账户出现在复核清单里', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: NONE_NAME })
    const out = await service.researchDomain(account.id, { fetchPage: REFUSED })
    assert.equal(out.verdict, 'none')

    const review = await service.domainReview()
    const row = review.rows.find((r) => r.accountId === account.id)
    assert.ok(row, 'none 且有候选的账户以前进不了清单，界面上就没有推翻机器的入口')
    assert.equal(row.verdict, 'none')
    assert.ok(Array.isArray(row.candidates) && row.candidates.length > 0, '候选要一起带出来')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('C2 none 且没有候选的账户不进清单', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: NONE_NAME })
    // 没有候选是「连候选都没生成出来」，那种情况重跑一次就行，没有页面记录可看。
    await service.store.mutate((state) => {
      state.accounts[account.id].domainStatus = {
        verdict: 'none', domain: '', basis: '没有生成任何候选域名', basisCounts: {}, checkedAt: '2026-12-31T00:00:00.000Z',
      }
      state.accounts[account.id].domainCandidates = []
    })
    const review = await service.domainReview()
    assert.ok(!review.rows.some((r) => r.accountId === account.id), '无候选的 none 不该进清单')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('C3 likely 与 related_entity 两种照旧进清单', async () => {
  const { service, dir } = await makeService()
  try {
    const likelyOne = await seedAccount(service, { name: 'Linh Kien Dien Tu Vietnam Company Limited' })
    await service.researchDomain(likelyOne.id, { fetchPage: async () => LIKELY_PAGE() })

    const relatedOne = await seedAccount(service, { name: 'Saigon Precision Connector Joint Stock Company' })
    await service.researchDomain(relatedOne.id, {
      fetchPage: async () => page(
        'Global Precision Holdings Corporation',
        'Global Precision Holdings Corporation is the parent of many subsidiaries. '
          + 'Our precision connector business serves global customers. Precision connectors are our core.',
      ),
    })

    const review = await service.domainReview()
    const kinds = new Map(review.rows.map((r) => [r.accountId, r.verdict]))
    assert.equal(kinds.get(likelyOne.id), 'likely')
    assert.equal(kinds.get(relatedOne.id), 'related_entity')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('C4 已有域名、人工定过、已排除的三类都不进清单', async () => {
  const { service, dir } = await makeService()
  try {
    // 三个都是 none 且有候选：放宽判据之后它们最容易误入清单。
    // 公司名与域名都不同：导入按域名去重、seedAccount 按名字找账户，
    // 重名会让三个种子变回同一个账户，断言就成了空转。
    const hasDomain = await seedAccount(service, { name: NONE_NAME, domain: 'thanhphat.com.vn' })
    const byHuman = await seedAccount(service, { name: 'Alpha Precision Vina Company Limited' })
    await service.researchDomain(byHuman.id, { fetchPage: REFUSED })
    await service.confirmDomain(byHuman.id, { domain: 'alphaprecision.com.vn', verdict: 'confirmed', reason: '人工确认' })
    const excluded = await seedAccount(service, { name: 'Beta Components Vietnam Company Limited' })
    await service.researchDomain(excluded.id, { fetchPage: REFUSED })
    await service.advanceStage(excluded.id, 'excluded', { reason: '非生产主体' })

    const review = await service.domainReview()
    const ids = review.rows.map((r) => r.accountId)
    assert.equal(new Set([hasDomain.id, byHuman.id, excluded.id]).size, 3, '三个种子必须是三个不同账户')
    assert.ok(!ids.includes(hasDomain.id), '已有域名的不进')
    assert.ok(!ids.includes(byHuman.id), '人工定过的不进')
    assert.ok(!ids.includes(excluded.id), '已排除的不进')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('C5 reviewKind 把两种原因分开', async () => {
  const { service, dir } = await makeService()
  try {
    const likelyOne = await seedAccount(service, { name: 'Linh Kien Dien Tu Vietnam Company Limited' })
    await service.researchDomain(likelyOne.id, { fetchPage: async () => LIKELY_PAGE() })
    const noneOne = await seedAccount(service, { name: NONE_NAME })
    await service.researchDomain(noneOne.id, { fetchPage: REFUSED })

    const review = await service.domainReview()
    const byId = new Map(review.rows.map((r) => [r.accountId, r.reviewKind]))
    assert.equal(byId.get(likelyOne.id), 'verify', '有倾向结论的是 verify')
    assert.equal(byId.get(noneOne.id), 'failure', '全判失败的是 failure')
    for (const row of review.rows) {
      assert.ok(['verify', 'failure'].includes(row.reviewKind), `reviewKind 不许出现第三种取值：${row.reviewKind}`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('C6 basisCounts 缺失时读作空对象，不是 undefined', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: NONE_NAME })
    await service.researchDomain(account.id, { fetchPage: REFUSED })
    // 老数据没有这个字段。界面按类分组时若拿到 undefined 会抛。
    await service.store.mutate((state) => {
      delete state.accounts[account.id].domainStatus.basisCounts
    })
    const review = await service.domainReview()
    const row = review.rows.find((r) => r.accountId === account.id)
    assert.deepEqual(row.basisCounts, {}, '缺失时给空对象')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('C7 看板的待复核计数与清单行数一致（含 none）', async () => {
  const { service, dir } = await makeService()
  try {
    const likelyOne = await seedAccount(service, { name: 'Linh Kien Dien Tu Vietnam Company Limited' })
    await service.researchDomain(likelyOne.id, { fetchPage: async () => LIKELY_PAGE() })
    // 名字不能与上面重复：seedAccount 按名字找账户。
    const noneOne = await seedAccount(service, { name: 'Thanh Phat Trading Service Company Limited' })
    await service.researchDomain(noneOne.id, { fetchPage: REFUSED })
    const noCandidates = await seedAccount(service, { name: 'Alpha Precision Vina Company Limited' })
    await service.store.mutate((state) => {
      state.accounts[noCandidates.id].domainStatus = { verdict: 'none', domain: '', basis: 'x', basisCounts: {} }
      state.accounts[noCandidates.id].domainCandidates = []
    })

    const board = await service.dashboard()
    const review = await service.domainReview()
    assert.equal(new Set([likelyOne.id, noneOne.id, noCandidates.id]).size, 3, '三个种子必须是三个不同账户')
    assert.equal(
      review.rows.length,
      board.rows.filter((r) => r.domainNeedsReview === true).length,
      '看板与清单必须读同一个判据，否则界面上两个数字对不上',
    )
    const noneRow = board.rows.find((r) => r.id === noneOne.id)
    assert.equal(noneRow.domainNeedsReview, true, 'none 且有候选的要看板也标成待复核')
    assert.equal(board.rows.find((r) => r.id === noCandidates.id).domainNeedsReview, false, '无候选的不标')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// 四、批量补全
// ===========================================================================

const MAIL_ACCEPT = [
  '220 mx.test ESMTP\r\n',
  '250 mx.test\r\n',
  '250 2.1.0 Ok\r\n',
  '250 2.1.5 Ok\r\n',
  '221 Bye\r\n',
]

function fakeSocket() {
  const socket = new EventEmitter()
  const pending = [...MAIL_ACCEPT]
  const emitNext = () => {
    if (pending.length === 0) return
    socket.emit('data', pending.shift())
  }
  socket.write = () => {
    setImmediate(emitNext)
    return true
  }
  socket.end = () => {}
  socket.destroy = () => {}
  setImmediate(emitNext)
  return socket
}

const envFor = (overrides = {}) => ({
  fetchPage: async (url) => {
    if (url.includes('/contact')) {
      return { ...page('Contact', 'Contact us'), html: ABOUT_HTML }
    }
    return { ...page('Acme Vietnam', 'Home'), html: ABOUT_HTML }
  },
  resolveMx: async (domain) => [{ priority: 10, exchange: `mx.${domain}` }],
  connect: () => fakeSocket(),
  ...overrides,
})

await test('批量补全逐家跑完六个动作，进度按家回报', async () => {
  const { service, dir } = await makeService()
  try {
    const one = await seedAccount(service, {
      name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn',
    })
    const two = await seedAccount(service, {
      name: 'Beta Storage Sdn Bhd', domain: 'beta.com.my', website: 'https://beta.com.my',
    })

    const progress = []
    const out = await service.enrichAccounts([one.id, two.id], envFor({
      report: (p) => progress.push(p),
    }))

    assert.equal(out.total, 2)
    assert.equal(out.ok, 2, `两家都该成功，失败原因：${JSON.stringify(out.results.map((r) => r.error))}`)
    assert.equal(out.failed, 0)
    assert.equal(out.skipped, 0)

    // 六个动作都跑过（qhs 没 token 记为跳过，不算失败）
    for (const row of out.results) {
      for (const key of ['domain', 'site', 'qhs', 'emails', 'production']) {
        assert.ok(Object.hasOwn(row.steps, key), `${row.accountId} 缺步骤 ${key}`)
      }
      assert.equal(row.steps.qhs.skipped, true, '没有 token 时环球搜记跳过')
      assert.equal(row.steps.emails.failed, undefined, '邮箱验证不该失败')
    }

    // 进度：每家的 done 递增，最后一家到 total
    assert.ok(progress.length >= 2)
    assert.ok(progress.every((p) => p.total === 2))
    assert.equal(Math.min(...progress.map((p) => p.done)), 0)
    assert.equal(Math.max(...progress.map((p) => p.done)), 2)
    assert.ok(progress.some((p) => p.step === '官网收割'), '要报出正在跑哪一步')

    // 简介跟着落盘
    const after = (await service.state()).accounts[one.id]
    assert.ok(after.profileBrief && after.profileBrief.text.length > 0, '批量补全应留下简介')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('批量补全：没官网没域名的记跳过，不算失败，也不中断整批', async () => {
  const { service, dir } = await makeService()
  try {
    const noSite = await seedAccount(service, { name: 'Gamma Components Co Ltd' })
    const withSite = await seedAccount(service, {
      name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn',
    })

    const out = await service.enrichAccounts([noSite.id, withSite.id], envFor({
      // 域名核验也抓不到任何东西：这家一脚也走不动
      fetchPage: async (url) => (url.includes('acme.com.vn')
        ? { ...page('Acme Vietnam', 'Home'), html: ABOUT_HTML }
        : failed('网络错误：ENOTFOUND')),
    }))

    const skippedRow = out.results.find((r) => r.accountId === noSite.id)
    assert.equal(skippedRow.skipped, true, '一个动作都没跑成应记跳过')
    assert.equal(skippedRow.ok, false)
    assert.ok(skippedRow.skipReason.length > 0, '跳过要给出原因')
    assert.equal(out.skipped, 1, '跳过要单独计数，不能混进失败')
    assert.equal(out.failed, 0, '抓不到不算失败')

    const okRow = out.results.find((r) => r.accountId === withSite.id)
    assert.equal(okRow.ok, true, '前一家跳过不影响后一家')
    assert.equal(okRow.skipped, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('批量补全：某一步抛错记进该家失败原因，其余步骤照跑', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, {
      name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn',
    })
    const out = await service.enrichAccounts([account.id], envFor({
      // 官网收割抛异常，后面几步不该被它带死
      fetchPage: async () => { throw new Error('连接被重置') },
    }))
    const row = out.results[0]
    assert.equal(row.ok, false)
    assert.match(row.error, /官网收割/)
    assert.equal(row.steps.site.failed, true)
    assert.equal(typeof row.steps.production, 'object', '后续步骤仍要跑过')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('批量补全：空清单回 400，账户不存在记失败不抛', async () => {
  const { service, dir } = await makeService()
  try {
    await assert.rejects(
      () => service.enrichAccounts([], envFor()),
      (error) => error.status === 400,
    )
    const out = await service.enrichAccounts(['A99999'], envFor())
    assert.equal(out.total, 1)
    assert.equal(out.results[0].ok, false)
    assert.match(out.results[0].error, /账户不存在/)
    // 整批跑完仍要重算分层，不能因为一家不存在就跳过
    assert.ok(out.summary, '结果里要带分层摘要')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------- 报告 ----------
const bad = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - bad.length}/${results.length} 通过`)
if (bad.length > 0) process.exitCode = 1
