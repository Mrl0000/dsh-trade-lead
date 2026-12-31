// S4 集成层的离线测试：service.js 的四个深挖方法，全部 I/O 注入假实现。
// 验证的重点不是模块本身（各自有单测），而是落盘策略：
// domain 只在 confirmed 时写、无效邮箱留档不删除、收割不重复建人。
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../lib/config.js'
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
  const dir = await mkdtemp(join(tmpdir(), 'research-svc-'))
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

// 假页面：只要给标题与正文即可，judgeDomainIdentity 只读 fetched/title/bodyText
const page = (title, bodyText) => ({
  ok: true,
  fetched: true,
  status: 200,
  url: '',
  finalUrl: '',
  html: `<html><title>${title}</title><body>${bodyText}</body></html>`,
  title,
  bodyText,
  contentType: 'text/html',
  elapsedMs: 1,
  error: '',
})

const failed = (error) => ({ ok: false, fetched: false, status: 0, url: '', title: '', bodyText: '', error })

// ---------------------------------------------------------------------------
// 一、域名定位
// ---------------------------------------------------------------------------

await test('confirmed 才写 domain，同时补 website 与证据', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Saigon Precision Connector Joint Stock Company' })
    const out = await service.researchDomain(account.id, {
      fetchPage: async () => page(
        'Saigon Precision Connector',
        'Saigon Precision Connector JSC is a manufacturer of precision connectors in Vietnam. '
          + 'Our factory in Saigon produces precision connectors and connector assemblies for export markets. '
          + 'We serve automotive and electronics customers with precision machining and stamping since 2005. '
          + 'Contact our sales team for connector assemblies and precision parts.',
      ),
    })
    assert.equal(out.verdict, 'confirmed')
    const after = (await service.state()).accounts[account.id]
    assert.ok(after.domain, 'confirmed 必须写 domain')
    assert.ok(after.website, 'confirmed 必须补 website')
    assert.equal(after.domainStatus.verdict, 'confirmed')
    assert.ok(Array.isArray(after.domainCandidates) && after.domainCandidates.length > 0)
    assert.ok(after.evidence.some((e) => e.method === 'official_site' && e.strength === 'strong'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('likely 只补 website，domain 保持空（不白送评分分）', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Linh Kien Dien Tu Vietnam Company Limited' })
    // 正文不含任何特征词，只有域名标签命中 → likely
    const out = await service.researchDomain(account.id, {
      fetchPage: async () => page(
        'Trang chu',
        'Welcome to our website. We sell many products to customers all over the country and provide '
          + 'support for installation. Lien he voi chung toi qua so dien thoai ben duoi.',
      ),
    })
    assert.equal(out.verdict, 'likely')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domain || '', '', 'likely 不能写 domain')
    assert.ok(after.website, 'likely 应补 website 备查')
    assert.ok(after.evidence.some((e) => e.strength === 'weak'), 'likely 的证据是 weak')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('全部候选抓取失败判 none，不写 domain 也不写 website', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Thanh Phat Trading Service Company Limited' })
    const out = await service.researchDomain(account.id, {
      fetchPage: async () => failed('网络错误：ENOTFOUND'),
    })
    assert.equal(out.verdict, 'none')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domain || '', '')
    assert.equal(after.website || '', '')
    assert.equal(after.domainStatus.verdict, 'none')
    assert.ok(after.domainCandidates.every((c) => c.verdict === 'none'))
    assert.equal(after.evidence.filter((e) => e.method === 'official_site').length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('母公司页面判 related_entity，不写 domain', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Saigon Precision Connector Joint Stock Company' })
    const out = await service.researchDomain(account.id, {
      fetchPage: async () => page(
        'Global Precision Holdings Corporation',
        'Global Precision Holdings Corporation is the parent of many subsidiaries. '
          + 'Our precision connector business serves global customers. Precision connectors are our core.',
      ),
    })
    assert.equal(out.verdict, 'related_entity')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domain || '', '')
    assert.equal(after.domainStatus.verdict, 'related_entity')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('已有域名时跳过，除非 force', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Components Co Ltd', domain: 'acme.com.vn' })
    const skipped = await service.researchDomain(account.id, { fetchPage: async () => failed('x') })
    assert.equal(skipped.skipped, true)
    assert.equal(skipped.domain, 'acme.com.vn')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('停放页判 none，不写 domain', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Luxshare Ict Vietnam Company Limited' })
    const out = await service.researchDomain(account.id, {
      fetchPage: async () => page(
        'luxshareict.com for sale | Spaceship.com',
        'This premium domain is available. Buy this domain today and our broker will reply within one business day. '
          + 'The domain may be for sale at a fair price. Transfer is handled by Spaceship.com escrow service.',
      ),
    })
    assert.equal(out.verdict, 'none')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domain || '', '')
    assert.equal(after.domainStatus.verdict, 'none')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('re-run 收紧判定后撤回上一轮写入的 domain', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Luxshare Ict Vietnam Company Limited' })
    const body = 'Luxshare Ict Vietnam Company Limited is a manufacturer of connectors and cables in Vietnam. '
      + 'Our factory produces connectors for export. Luxshare Ict employs thousands of workers in Bac Giang. '
      + 'The company supplies connectors and cable assemblies to electronics customers across Asia and Europe.'
    const first = await service.researchDomain(account.id, {
      fetchPage: async () => page('Luxshare Ict Vietnam', body),
    })
    assert.equal(first.verdict, 'confirmed')
    const saved = (await service.state()).accounts[account.id]
    assert.ok(saved.domain, '第一轮应写入 domain')
    const written = saved.domain

    // 第二轮把同一个域名判成 likely（页面变成停放页），domain 必须撤回
    const second = await service.researchDomain(account.id, {
      force: true,
      fetchPage: async () => page(
        `${written} is for sale`,
        'This domain is for sale. Buy this domain and start your project today. Domain parking provided by the registrar.',
      ),
    })
    assert.equal(second.verdict, 'none')
    assert.equal(second.droppedDomain, written)
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domain || '', '', '判定收紧后不能再留着旧域名')
    assert.equal(after.domainStatus.droppedDomain, written)
    assert.ok(after.domainStatus.droppedReason.includes('撤回'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('撤回 domain 时一并清掉 website 与那条 strong 证据', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Luxshare Ict Vietnam Company Limited' })
    const body = 'Luxshare Ict Vietnam Company Limited is a manufacturer of connectors and cables in Vietnam. '
      + 'Our factory produces connectors for export. Luxshare Ict employs thousands of workers in Bac Giang. '
      + 'The company supplies connectors and cable assemblies to electronics customers across Asia and Europe.'
    const first = await service.researchDomain(account.id, {
      fetchPage: async () => page('Luxshare Ict Vietnam', body),
    })
    assert.equal(first.verdict, 'confirmed')
    const saved = (await service.state()).accounts[account.id]
    const written = saved.domain
    // state() 返回的是存储里的同一个对象，判断期间会被就地改写，先取字符串快照。
    const savedWebsite = saved.website
    assert.ok(savedWebsite, 'confirmed 会顺手补 website')

    // 判定收紧后重跑，同一个域名改成停放页，判 none。
    const second = await service.researchDomain(account.id, {
      force: true,
      fetchPage: async () => page(
        `${written} is for sale`,
        'This domain is for sale. Buy this domain and start your project today. Domain parking provided by the registrar.',
      ),
    })
    assert.equal(second.verdict, 'none')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domain || '', '')
    // website 不进评分，但官网收割按它抓页面：留着就等于继续把别人的页面当自家官网。
    assert.equal(after.website || '', '', '撤域名时官网也要撤')
    assert.equal(after.domainStatus.droppedWebsite, savedWebsite)
    assert.ok(
      !after.evidence.some((e) => e.method === 'official_site' && e.strength === 'strong'),
      `不该留下声称旧官网的 strong 证据，实际 ${JSON.stringify(after.evidence.map((e) => [e.method, e.strength, e.source]))}`,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('旧记录里对不上的 strong 证据在重跑时自愈清掉', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Luxshare Ict Vietnam Company Limited' })
    // 造一条判定规则收紧前留下的记录：domain 已被撤回，但 strong 证据还指着旧官网。
    await service.store.mutate((state) => {
      const target = state.accounts[account.id]
      target.domain = ''
      target.website = 'https://tradeimex.in'
      target.domainStatus = { verdict: 'none', domain: '', basis: '撤回后', checkedAt: '2026-01-01T00:00:00.000Z' }
      target.evidence = [
        { source: 'huisi://session/x/pages/1/size/30', at: '2026-01-01T00:00:00.000Z', method: 'huisi', strength: 'strong' },
        {
          source: 'https://tradeimex.in',
          at: '2026-01-01T00:00:00.000Z',
          method: 'official_site',
          strength: 'strong',
          note: '旧记录',
        },
      ]
    })
    await service.researchDomain(account.id, {
      force: true,
      fetchPage: async () => failed('网络错误：ENOTFOUND'),
    })
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.website || '', '', '没有任何来源撑腰的旧官网要清空')
    assert.ok(
      !after.evidence.some((e) => e.method === 'official_site'),
      '对不上的 strong 证据要删掉',
    )
    assert.ok(after.evidence.some((e) => e.method === 'huisi'), '进口证据不受影响')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('官网另有来源撑腰时，撤域名不清官网', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Viet Son Informatic Joint Stock Company' })
    // 实测 VIET SON 的 vietson.com.vn 是环球搜给的独立证据，
    // 域名判定收紧后不该把这条真证据一起清掉。
    await service.store.mutate((state) => {
      const target = state.accounts[account.id]
      target.website = 'https://vietson.com.vn'
      target.domainStatus = {
        verdict: 'confirmed',
        domain: 'vietson.com.vn',
        basis: '旧判定',
        checkedAt: '2026-01-01T00:00:00.000Z',
      }
      target.domain = 'vietson.com.vn'
      target.evidence = [
        { source: 'https://vietson.com.vn', at: '2026-01-01T00:00:00.000Z', method: 'qhs_api', strength: 'medium', note: '环球搜 site.www' },
        {
          source: 'https://vietson.com.vn',
          at: '2026-01-01T00:00:00.000Z',
          method: 'official_site',
          strength: 'strong',
          note: '旧判定',
        },
      ]
    })
    const out = await service.researchDomain(account.id, {
      force: true,
      fetchPage: async () => page(
        'vietson.com is for sale',
        'This domain is for sale. Buy this domain today. Domain parking provided by the registrar.',
      ),
    })
    assert.equal(out.verdict, 'none')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domain || '', '')
    assert.equal(after.website, 'https://vietson.com.vn', '环球搜给的官网要留下')
    assert.equal(after.domainStatus.droppedWebsite, undefined, '有来源撑腰就不记清空')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('website 的域名本轮解析失败时撤回官网，不留给下一轮白抓', async () => {
  const { service, dir } = await makeService()
  try {
    // 真实场景 A00010：website 是上一轮判 likely 时从候选里补进来的，
    // 之后域名整体注销（A、MX、NS 全 ENOTFOUND），判定改成 none，website 没人管。
    const account = await seedAccount(service, { name: 'Spring Permanent Computer Joint Stock Company' })
    // 导入会从 website 反推 domain，这里照真实记录手工摆：domain 空、website 留着、
    // 上一轮判定是 none。A00010 库里就是这个形状。
    await service.store.mutate((state) => {
      const target = state.accounts[account.id]
      target.domain = ''
      target.key = ''
      target.website = 'https://springpermanent.com.vn'
      target.domainStatus = { verdict: 'none', domain: '', basis: '上一轮', checkedAt: '2026-01-01T00:00:00.000Z' }
    })

    const out = await service.researchDomain(account.id, {
      force: true,
      fetchPage: async (url) => failed(
        `域名解析失败：${String(url).replace(/^https?:\/\/(www\.)?/i, '').split('/')[0]}（ENOTFOUND）`,
      ),
    })
    assert.equal(out.verdict, 'none')
    assert.equal(out.droppedWebsite, 'https://springpermanent.com.vn', '要报出被撤回的官网')

    const after = (await service.state()).accounts[account.id]
    assert.equal(after.website || '', '', '域名不存在的官网要清空')
    assert.equal(after.domainStatus.droppedWebsite, 'https://springpermanent.com.vn')
    assert.ok(after.domainStatus.droppedWebsiteReason.includes('域名不存在'), '清空理由要点名是哪一条判据')
    assert.equal(after.domain || '', '')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('website 只返回空壳页时不撤官网：站点可能存在，只是正文由 JS 渲染', async () => {
  const { service, dir } = await makeService()
  try {
    // 真实场景 A00015：wisol.com 返回 200 加 114 字节跳转脚本，正文 0。
    // 这类页面开浏览器能读到内容，按「不可用」撤掉会把一个可能的真官网丢掉。
    const account = await seedAccount(service, { name: 'Wisol Hanoi Limited Liability Company' })
    await service.store.mutate((state) => {
      const target = state.accounts[account.id]
      target.domain = ''
      target.key = ''
      target.website = 'https://wisol.com'
      target.domainStatus = { verdict: 'none', domain: '', basis: '上一轮', checkedAt: '2026-01-01T00:00:00.000Z' }
    })
    const out = await service.researchDomain(account.id, {
      force: true,
      fetchPage: async () => ({
        ok: true,
        fetched: true,
        status: 200,
        url: '',
        finalUrl: '',
        html: '<html><head><script>window.location.href="/lander"</script></head></html>',
        title: '',
        bodyText: '',
        contentType: 'text/html',
        elapsedMs: 1,
        error: '',
      }),
    })
    assert.equal(out.verdict, 'none')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.website, 'https://wisol.com', '空壳页不构成撤官网的理由')
    assert.equal(after.domainStatus.droppedWebsite, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('重跑时全部候选抓取失败，保留上一轮确认的 domain', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Luxshare Ict Vietnam Company Limited' })
    const body = 'Luxshare Ict Vietnam Company Limited is a manufacturer of connectors and cables in Vietnam. '
      + 'Our factory produces connectors for export. Luxshare Ict employs thousands of workers in Bac Giang. '
      + 'The company supplies connectors and cable assemblies to electronics customers across Asia and Europe.'
    const first = await service.researchDomain(account.id, {
      fetchPage: async () => page('Luxshare Ict Vietnam', body),
    })
    assert.equal(first.verdict, 'confirmed')
    const written = (await service.state()).accounts[account.id].domain
    assert.ok(written)

    // 第二轮网络全崩：不能把上一轮抓到的证据当成假的
    const second = await service.researchDomain(account.id, {
      force: true,
      fetchPage: async () => failed('网络错误：fetch failed'),
    })
    assert.equal(second.verdict, 'confirmed')
    assert.equal(second.droppedDomain, '')
    assert.equal(second.keptDomain, written)
    assert.equal(second.domain, written)
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domain, written, '网络抖动不能撤回已确认的域名')
    assert.equal(after.domainStatus.verdict, 'confirmed')
    assert.ok(after.domainStatus.keptReason.includes('抓取失败'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('裸域抓不到时自动补 www 再抓一次', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Liteon Optronics Vietnam Company Limited' })
    const calls = []
    const out = await service.researchDomain(account.id, {
      maxCandidates: 2,
      fetchPage: async (url) => {
        calls.push(url)
        if (url.startsWith('https://www.')) {
          return page(
            'LITEON Optronics Vietnam',
            'LITEON Optronics Vietnam is a manufacturer of power supplies and optoelectronics. '
              + 'LITEON Optronics serves customers worldwide from factories in Vietnam. '
              + 'Our power supplies and LED products are made in Vietnam by LITEON Optronics teams.',
          )
        }
        return failed('网络错误：ECONNRESET')
      },
    })
    assert.ok(calls.some((url) => url.startsWith('https://www.')), '应重试 www 写法')
    assert.equal(out.verdict, 'confirmed')
    const after = (await service.state()).accounts[account.id]
    assert.ok(after.domain, 'www 抓到页面后应写 domain')
    assert.equal(after.website.startsWith('https://www.'), true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ===========================================================================
// B 组：none 的 basis 改成分类汇总（34 号文 3.2）
//
// 改的是记录，不是判定。所以除 basis / basisCounts 之外的字段，
// 改动前后必须逐字相同，B6 专门盯这一点。
// ===========================================================================

const OLD_BASIS = '所有候选都没抓到可用页面'

await test('B1 none 时 basis 是分类汇总，不再是那句写死文案', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Thanh Phat Trading Service Company Limited' })
    await service.researchDomain(account.id, {
      fetchPage: async () => ({ ok: false, fetched: false, status: 403, url: '', title: '', bodyText: '', error: 'HTTP 403' }),
    })
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domainStatus.verdict, 'none')
    assert.equal(after.domainStatus.basis.includes(OLD_BASIS), false, '旧文案不能再出现')
    assert.ok(after.domainStatus.basis.includes('服务器拒绝'), `basis 应说明是 403：${after.domainStatus.basis}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B2 basisCounts 与 basis 里的数字一致', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Thanh Phat Trading Service Company Limited' })
    await service.researchDomain(account.id, {
      fetchPage: async () => ({ ok: false, fetched: false, status: 403, url: '', title: '', bodyText: '', error: 'HTTP 403' }),
    })
    const after = (await service.state()).accounts[account.id]
    const blocked = after.domainStatus.basisCounts.blocked
    assert.equal(blocked, after.domainCandidates.length, '计数要覆盖全部候选')
    assert.ok(blocked > 0)
    assert.ok(after.domainStatus.basis.includes(`${blocked} 个服务器拒绝`), `文案与计数要一致：${after.domainStatus.basis}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B3 confirmed 时 basis 仍是 chosen.basis，basisCounts 是空对象', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Saigon Precision Connector Joint Stock Company' })
    await service.researchDomain(account.id, {
      fetchPage: async () => page(
        'Saigon Precision Connector',
        'Saigon Precision Connector JSC is a manufacturer of precision connectors in Vietnam. '
          + 'Our factory in Saigon produces precision connectors and connector assemblies for export markets. '
          + 'We serve automotive and electronics customers with precision machining and stamping since 2005. '
          + 'Contact our sales team for connector assemblies and precision parts.',
      ),
    })
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domainStatus.verdict, 'confirmed')
    assert.deepEqual(after.domainStatus.basisCounts, {}, 'confirmed 不需要分类')
    assert.equal(after.domainStatus.basis.includes('个候选：'), false, 'confirmed 的 basis 不掺分类文案')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B4 likely 与 related_entity 同样保持 chosen.basis', async () => {
  const { service, dir } = await makeService()
  try {
    const likelyOne = await seedAccount(service, { name: 'Linh Kien Dien Tu Vietnam Company Limited' })
    await service.researchDomain(likelyOne.id, {
      fetchPage: async () => page(
        'Trang chu',
        'Welcome to our website. We sell many products to customers all over the country and provide '
          + 'support for installation. Lien he voi chung toi qua so dien thoai ben duoi.',
      ),
    })
    const likelyAfter = (await service.state()).accounts[likelyOne.id]
    assert.equal(likelyAfter.domainStatus.verdict, 'likely')
    assert.equal(likelyAfter.domainStatus.basis.includes('个候选：'), false)
    assert.deepEqual(likelyAfter.domainStatus.basisCounts, {})

    const relatedOne = await seedAccount(service, { name: 'Saigon Precision Connector Joint Stock Company' })
    await service.researchDomain(relatedOne.id, {
      fetchPage: async () => page(
        'Global Precision Holdings Corporation',
        'Global Precision Holdings Corporation is the parent of many subsidiaries. '
          + 'Our precision connector business serves global customers. Precision connectors are our core.',
      ),
    })
    const relatedAfter = (await service.state()).accounts[relatedOne.id]
    assert.equal(relatedAfter.domainStatus.verdict, 'related_entity')
    assert.equal(relatedAfter.domainStatus.basis.includes('个候选：'), false)
    assert.deepEqual(relatedAfter.domainStatus.basisCounts, {})
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B5 四类混合时四类都出现在文案里', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Thanh Phat Trading Service Company Limited' })
    // 用四个邮箱域名造出四个 tier 1 候选，按主机名分配四种抓取结果：
    // 403 拒绝、连接失败、200 空正文、200 有正文但判不成这家。
    // 按主机名分配而不是按调用次序，因为抓取层会在 fetched 为 false 时补一次 www 重试。
    const shell = {
      ok: true, fetched: true, status: 200, url: '', finalUrl: '', html: '<html><script>x</script></html>',
      title: '', bodyText: '', contentType: 'text/html', elapsedMs: 1, error: '',
    }
    const respond = (url) => {
      const host = new URL(url).hostname
      if (host.includes('alpha')) {
        return { ok: false, fetched: false, status: 403, url: '', title: '', bodyText: '', error: 'HTTP 403' }
      }
      if (host.includes('beta')) return failed('网络错误：fetch failed')
      if (host.includes('gamma')) return shell
      return page(
        'Trang chu',
        'Welcome to our website. We sell many products to customers all over the country and provide support.',
      )
    }
    await service.researchDomain(account.id, {
      maxCandidates: 4,
      emailDomains: ['alpha.example', 'beta.example', 'gamma.example', 'delta.example'],
      fetchPage: async (url) => respond(url),
    })
    const after = (await service.state()).accounts[account.id]
    const basis = after.domainStatus.basis
    for (const word of ['服务器拒绝', '连接失败', '空壳页', '抓到正文']) {
      assert.ok(basis.includes(word), `四类混合时 ${word} 应在文案里：${basis}`)
    }
    assert.equal(after.domainStatus.verdict, 'none', '四条都判不成这家，账户级结论仍是 none')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B6 域名、分层、置信度三项不变', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Saigon Precision Connector Joint Stock Company' })
    const failing = async () => ({
      ok: false, fetched: false, status: 403, url: '', title: '', bodyText: '', error: 'HTTP 403',
    })
    await service.researchDomain(account.id, { fetchPage: failing })
    await service.scoreBatch()
    const after = (await service.state()).accounts[account.id]
    // 分类只改记录：domain 仍为空，判定没被影响。
    assert.equal(after.domain || '', '', '分类不能让判定变成 confirmed')
    assert.ok(after.tier, 'tier 要照常算出来')
    assert.equal(typeof after.confidence, 'number')
    const before = { tier: after.tier, confidence: after.confidence }
    // basis 不进评分：把 basis 改回旧文案，重算后 tier 与 confidence 应原封不动。
    await service.store.mutate((state) => {
      state.accounts[account.id].domainStatus.basis = OLD_BASIS
      state.accounts[account.id].domainStatus.basisCounts = {}
    })
    await service.scoreBatch()
    const rescored = (await service.state()).accounts[account.id]
    assert.equal(rescored.tier, before.tier)
    assert.equal(rescored.confidence, before.confidence)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B7 keptDomain 分支的 basis 不受影响', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Luxshare Ict Vietnam Company Limited' })
    const body = 'Luxshare Ict Vietnam Company Limited is a manufacturer of connectors and cables in Vietnam. '
      + 'Our factory produces connectors for export. Luxshare Ict employs thousands of workers in Bac Giang. '
      + 'The company supplies connectors and cable assemblies to electronics customers across Asia and Europe.'
    await service.researchDomain(account.id, { fetchPage: async () => page('Luxshare Ict Vietnam', body) })
    const first = (await service.state()).accounts[account.id]
    const firstBasis = first.domainStatus.basis
    assert.equal(first.domainStatus.verdict, 'confirmed')

    // 本轮全部抓取失败：保留上一轮结论，basis 与 keptReason 都该是上一轮的样子。
    await service.researchDomain(account.id, {
      force: true,
      fetchPage: async () => failed('网络错误：fetch failed'),
    })
    const kept = (await service.state()).accounts[account.id]
    assert.equal(kept.domainStatus.basis, firstBasis, 'keptDomain 分支保留上一轮 basis')
    assert.equal(kept.domainStatus.basis.includes('个候选：'), false, '不许把本轮分类写进保留分支')
    assert.ok(kept.domainStatus.keptReason.includes('抓取失败'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// B 组之二：www 补抓要保留 403（34 号文第八节的真跑补修）
//
// 采信标准是「补抓是否比第一次更有信息」，不是「补抓是否成功」。
// 裸域 DNS 不存在但 www 有响应，是「域名存在、只是裸域没记录」，与
// 「域名不存在」是两件事，分类里必须分得开。
// ---------------------------------------------------------------------------

await test('B8 裸域解析失败、www 返回 403 时采用 www 的结果', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Omron Vietnam Company Limited' })
    const calls = []
    const out = await service.researchDomain(account.id, {
      maxCandidates: 1,
      fetchPage: async (url) => {
        calls.push(url)
        if (url.startsWith('https://www.')) {
          // 实测 https://www.omron.com 返回 403、正文 208 字符。
          return {
            ok: false, fetched: false, status: 403, url,
            html: '<html><body>Access Denied</body></html>',
            title: 'Access Denied', bodyText: 'Access Denied', error: 'HTTP 403',
          }
        }
        return failed('域名解析失败：omron.com（ENOTFOUND）')
      },
    })
    assert.ok(calls.some((url) => url.startsWith('https://www.')), '应重试 www 写法')
    assert.equal(out.verdict, 'none')
    const after = (await service.state()).accounts[account.id]
    const first = after.domainCandidates[0]
    assert.equal(first.pageStatus, 403, `要记 www 的状态码，实际 ${first.pageStatus}`)
    assert.equal(first.fetched, false)
    assert.equal(first.pageError, 'HTTP 403', '不能记成域名解析失败')
    // 这一类里「域名存在但拒绝」必须单独可读，否则复核的人会去查 DNS。
    assert.equal(after.domainStatus.basisCounts.dns_failed || 0, 0, '不能归成域名解析失败')
    assert.ok(after.domainStatus.basisCounts.blocked >= 1, `应归 blocked：${after.domainStatus.basis}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B9 www 也只是解析失败时不采用，仍记裸域的错误', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Iscvina Manufacturing Company Limited' })
    const out = await service.researchDomain(account.id, {
      maxCandidates: 1,
      fetchPage: async (url) => {
        if (url.startsWith('https://www.')) {
          return failed('域名解析失败：www.iscvina.com（ENOTFOUND）')
        }
        return failed('域名解析失败：iscvina.com（ENOTFOUND）')
      },
    })
    assert.equal(out.verdict, 'none')
    const after = (await service.state()).accounts[account.id]
    const first = after.domainCandidates[0]
    assert.equal(first.domain, 'iscvina.com', '两个写法都失败时记录仍挂在候选域名上')
    assert.equal(first.pageStatus, 0)
    assert.equal(after.domainStatus.basisCounts.dns_failed, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B10 EAI_AGAIN 走 dns_retry，与 ENOTFOUND 分开计数', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Wistron Infocomm Vietnam Company Limited' })
    const out = await service.researchDomain(account.id, {
      maxCandidates: 1,
      fetchPage: async () => failed('域名解析失败：wistroninfocomm.com（EAI_AGAIN）'),
    })
    assert.equal(out.verdict, 'none')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domainStatus.basisCounts.dns_retry, 1)
    assert.equal(after.domainStatus.basisCounts.dns_failed, undefined)
    assert.ok(after.domainStatus.basis.includes('临时失败'), `文案要说清是临时的：${after.domainStatus.basis}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// B 组之三：候选域名不取个人邮箱域
//
// 联系人表里的 gmail.com、yahoo.co.in 属于写信的人，不属于这家公司。
// 拿它当候选抓到的页面是雅虎和谷歌，判定必然不成立，而 basis 会读成
// 「这家公司的站抓到了但判定不成立」。
// ---------------------------------------------------------------------------

await test('B11 联系人邮箱是免费邮箱时不当候选，公司域照常进', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Panasonic System Networks Vietnam Company Limited' })
    // A00034 的真实形状：四个联系人邮箱域名全是免费邮箱，另有两个公司域。
    for (const [name, address] of [
      ['A', 'a@yahoo.com'],
      ['B', 'b@yale.edu'],
      ['C', 'c@gmail.com'],
      ['D', 'd@yahoo.co.in'],
      ['E', 'e@us.panasonic.com'],
      ['F', 'f@my.panasonic.com'],
    ]) {
      await service.upsertContact({
        accountId: account.id, name, title: 'Purchasing', emails: [address], channel: 'official_site',
      })
    }
    const out = await service.researchDomain(account.id, {
      maxCandidates: 4,
      fetchPage: async () => failed('网络错误：fetch failed'),
    })
    const after = (await service.state()).accounts[account.id]
    const domains = after.domainCandidates.map((c) => c.domain)
    for (const bad of ['gmail.com', 'yahoo.com', 'yahoo.co.in']) {
      assert.equal(domains.includes(bad), false, `${bad} 是私人邮箱，不该当候选：${domains.join(',')}`)
    }
    assert.ok(domains.includes('us.panasonic.com'), `公司域要留着：${domains.join(',')}`)
    // yale.edu 不是免费邮箱，规则不该顺手把它也剔掉。
    assert.ok(domains.includes('yale.edu'), `只剔免费邮箱：${domains.join(',')}`)
    assert.equal(out.verdict, 'none')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B12 全部邮箱都是免费邮箱时不剩候选，直接报没有候选', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Lanh Dung Electronics Company Limited' })
    await service.upsertContact({
      accountId: account.id, name: 'A', title: 'Purchasing', emails: ['a@gmail.com'], channel: 'official_site',
    })
    // 只剩按公司名拼的 tier 5 候选，域名是 lanhdung.com 那三个，不含邮箱域。
    await service.researchDomain(account.id, {
      maxCandidates: 4,
      fetchPage: async () => failed('网络错误：fetch failed'),
    })
    const after = (await service.state()).accounts[account.id]
    const domains = after.domainCandidates.map((c) => c.domain)
    assert.equal(domains.includes('gmail.com'), false)
    assert.ok(domains.length > 0, '拼出来的候选要还在')
    assert.ok(domains.every((d) => !d.includes('gmail')), domains.join(','))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B13 options.emailDomains 里的免费邮箱同样被剔掉', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam Company Limited' })
    const out = await service.researchDomain(account.id, {
      maxCandidates: 4,
      emailDomains: ['hotmail.com', 'acme.com.vn'],
      fetchPage: async () => failed('网络错误：fetch failed'),
    })
    const after = (await service.state()).accounts[account.id]
    const domains = after.domainCandidates.map((c) => c.domain)
    assert.equal(domains.includes('hotmail.com'), false, `外部传入的也要剔：${domains.join(',')}`)
    assert.equal(domains[0], 'acme.com.vn', '公司域仍排第一')
    assert.equal(out.verdict, 'none')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 二、邮箱验证
// ---------------------------------------------------------------------------

function fakeSocket(script) {
  const socket = new EventEmitter()
  const pending = [...script]
  const emitNext = () => {
    if (pending.length === 0) return
    socket.emit('data', pending.shift())
  }
  socket.writes = []
  socket.write = (text) => {
    socket.writes.push(text)
    setImmediate(emitNext)
    return true
  }
  socket.end = () => {}
  socket.destroy = () => {}
  setImmediate(emitNext)
  return socket
}

const BLOCKED = [
  '220 mx.test ESMTP\r\n',
  '250 mx.test\r\n',
  '250 2.1.0 Ok\r\n',
  '550 5.7.1 Service unavailable, Client host [222.139.11.174] blocked\r\n',
  '221 Bye\r\n',
]
const NOUSER = [
  '220 mx.test ESMTP\r\n',
  '250 mx.test\r\n',
  '250 2.1.0 Ok\r\n',
  '550 5.1.1 User not found\r\n',
  '221 Bye\r\n',
]
const ACCEPT = [
  '220 mx.test ESMTP\r\n',
  '250 mx.test\r\n',
  '250 2.1.0 Ok\r\n',
  '250 2.1.5 Ok\r\n',
  '221 Bye\r\n',
]

const SCRIPT_BY_HOST = {
  'mx.blocked.com.vn': BLOCKED,
  'mx.nouser.com.vn': NOUSER,
  'mx.catchall.com.vn': ACCEPT,
}

const resolveMx = async (domain) => {
  if (domain === 'nomx.com.vn') {
    const err = new Error('queryMx ENOTFOUND nomx.com.vn')
    err.code = 'ENOTFOUND'
    throw err
  }
  return [{ priority: 10, exchange: `mx.${domain}` }]
}

const connect = (host) => fakeSocket(SCRIPT_BY_HOST[host] || BLOCKED)

await test('IP 被拦记 timeout，不记 smtp_invalid', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme', domain: 'blocked.com.vn' })
    const contact = await service.upsertContact({
      accountId: account.id, name: 'Nguyen Van A', title: 'Purchasing Manager',
      emails: ['a.nguyen@blocked.com.vn'], channel: 'official_site',
    })
    const out = await service.verifyAccountEmails(account.id, { resolveMx, connect })
    assert.equal(out.checked, 1)
    assert.equal(out.counts.timeout, 1)
    const after = (await service.state()).contacts[contact.id]
    assert.equal(after.emails[0].verifyStatus, 'timeout')
    assert.equal(after.emails[0].deadAt, undefined, 'IP 被拦不能标死')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('地址不存在记 smtp_invalid 并标死，但不删除', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme', domain: 'nouser.com.vn' })
    const contact = await service.upsertContact({
      accountId: account.id, name: 'Le Thi B', title: 'Sales',
      emails: ['b.le@nouser.com.vn'], channel: 'linkedin_person',
    })
    const out = await service.verifyAccountEmails(account.id, { resolveMx, connect })
    assert.equal(out.counts.smtp_invalid, 1)
    const after = (await service.state()).contacts[contact.id]
    assert.equal(after.emails.length, 1, '无效地址必须留档')
    assert.equal(after.emails[0].verifyStatus, 'smtp_invalid')
    assert.ok(after.emails[0].deadAt, '无效地址要标死')
    assert.equal(after.emails[0].type, 'personal', '验证不改 type')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('全收域名记 catchall，且不再探测单地址', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme', domain: 'catchall.com.vn' })
    const first = await service.upsertContact({
      accountId: account.id, name: 'Tran Van C', title: 'Director',
      emails: ['c.tran@catchall.com.vn'], channel: 'official_site',
    })
    const second = await service.upsertContact({
      accountId: account.id, name: 'Pham Van D', title: 'Manager',
      emails: ['d.pham@catchall.com.vn'], channel: 'official_site',
    })
    const out = await service.verifyAccountEmails(account.id, { resolveMx, connect })
    assert.equal(out.counts.catchall, 2)
    const state = await service.state()
    assert.equal(state.contacts[first.id].emails[0].verifyStatus, 'catchall')
    assert.equal(state.contacts[second.id].emails[0].verifyStatus, 'catchall')
    assert.equal(state.contacts[first.id].emails[0].deadAt, undefined, 'catchall 不算死')
    assert.equal(state.accounts[account.id].contactSummary.breakdown.catchall, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('没有 MX 记 timeout 且不标死', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme', domain: 'nomx.com.vn' })
    const contact = await service.upsertContact({
      accountId: account.id, name: 'Vo E', title: 'Purchasing',
      emails: ['e.vo@nomx.com.vn'], channel: 'official_site',
    })
    const out = await service.verifyAccountEmails(account.id, { resolveMx, connect })
    assert.equal(out.counts.timeout, 1)
    const after = (await service.state()).contacts[contact.id]
    assert.equal(after.emails[0].verifyStatus, 'timeout')
    assert.equal(after.emails[0].deadAt, undefined)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('已验证可用的地址默认跳过', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme', domain: 'blocked.com.vn' })
    const contact = await service.upsertContact({
      accountId: account.id, name: 'Hoang F', title: 'IT',
      emails: ['f.hoang@blocked.com.vn'], channel: 'official_site',
    })
    await service.updateEmailVerification(contact.id, 'f.hoang@blocked.com.vn', 'smtp_valid')
    const out = await service.verifyAccountEmails(account.id, { resolveMx, connect })
    assert.equal(out.checked, 0)
    assert.equal(out.skipped.length, 1)
    const after = (await service.state()).contacts[contact.id]
    assert.equal(after.emails[0].verifyStatus, 'smtp_valid', '跳过的不该被改写')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 三、环球搜收割
// ---------------------------------------------------------------------------

const QHS_DATA = {
  posts: {
    total: 3,
    items: [
      { pn: 'Nguyen Van Minh', title: 'Purchasing Manager', dept: '采购部', mail: 'minh.nguyen@acme.com.vn', ep1: '', ep2: '', url: '***', locality: 'Ho Chi Minh' },
      { pn: 'Nguyen Van Minh', title: 'Sales Manager', dept: '销售部', mail: '', ep1: '', ep2: '', url: '***', locality: 'Ho Chi Minh' },
      { pn: '', title: '', dept: '', mail: 'info@acme.com.vn', ep1: '', ep2: '', url: '***', locality: '' },
    ],
  },
  officialcontacts: {
    persons: [
      { st_name: 'Tran Thi Hoa', st_title: 'General Director', st_mail: 'hoa.tran@acme.com.vn' },
      { st_name: '', st_title: '', st_mail: 'office@acme.com.vn' },
    ],
  },
  mail: { items: [{ mail: 'sales@acme.com.vn' }] },
  site: { www: 'acme.com.vn', areaName: 'Vietnam' },
}

await test('环球搜收割：同名不同部门不合并，无名邮箱各成一条', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: QHS_DATA }) }
    const out = await service.harvestFromQhs(account.id, { client, onlyPool: false })
    assert.equal(out.written.created, out.stats.totalContacts)
    const state = await service.state()
    const contacts = Object.values(state.contacts).filter((c) => c.accountId === account.id)
    assert.equal(contacts.length, out.stats.totalContacts)

    const minh = contacts.filter((c) => c.name === 'Nguyen Van Minh')
    assert.equal(minh.length, 2, '同一个名字在两个部门应保留两条')
    const purchasing = minh.find((c) => c.department === '采购部')
    assert.ok(purchasing.functionTags.includes('purchasing'), '采购部经理应命中 purchasing')
    assert.equal(purchasing.emails[0].channel, 'linkedin_person')

    const ceo = contacts.find((c) => c.name === 'Tran Thi Hoa')
    assert.ok(ceo.functionTags.includes('decision'))
    assert.equal(ceo.emails[0].channel, 'official_site')

    const nameless = contacts.filter((c) => c.name === '')
    assert.equal(nameless.length, 3, '无名邮箱各成一条，不编造姓名')
    assert.ok(nameless.every((c) => c.emails.length > 0))
    assert.ok(contacts.some((c) => c.linkedin === ''), 'url 为 *** 时 linkedin 保持空')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('环球搜收割可重复执行，不重复建人', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: QHS_DATA }) }
    const first = await service.harvestFromQhs(account.id, { client, onlyPool: false })
    const second = await service.harvestFromQhs(account.id, { client, onlyPool: false })
    const state = await service.state()
    const contacts = Object.values(state.contacts).filter((c) => c.accountId === account.id)
    assert.equal(contacts.length, first.written.created)
    assert.equal(second.written.created, 0, '第二次不该新建')
    assert.equal(second.written.updated, first.written.created)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('环球搜收割默认只写采购与决策，其余留在 filteredTags 里备查', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: QHS_DATA }) }
    const out = await service.harvestFromQhs(account.id, { client })
    assert.equal(out.stats.poolKept, out.written.created, '写进去的就是入池的那批')
    assert.ok(out.stats.poolFiltered > 0, '销售岗应被过滤掉')
    assert.equal(out.stats.poolKept + out.stats.poolFiltered, out.stats.totalContacts)
    assert.ok(out.filteredTags.user_dept >= 1, '被过滤掉的销售岗要计数，便于复核')
    assert.ok(out.warnings.some((w) => w.includes('池规则')), '过滤要留一条可见提示')

    const state = await service.state()
    const contacts = Object.values(state.contacts).filter((c) => c.accountId === account.id)
    for (const contact of contacts) {
      const hit = contact.functionTags.some((t) => t === 'purchasing' || t === 'decision')
      assert.ok(hit, `${contact.name || contact.emails[0]?.address} 不该入池`)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('缺 token 时报告跳过，不抛错', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn' })
    const out = await service.harvestFromQhs(account.id, {})
    assert.equal(out.skipped, true)
    assert.ok(out.reason.includes('token'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('接口失败时把原因带回来，不写联系人', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn' })
    const client = { companyBaseInfo: async () => ({ ok: false, code: 50018, msg: '登录状态异常，请重新登录', needsRelogin: true }) }
    const out = await service.harvestFromQhs(account.id, { client })
    assert.equal(out.needsRelogin, true)
    const state = await service.state()
    assert.equal(Object.keys(state.contacts).length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 三之二、环球搜带出的官网域名（32 号文 B 组）
// 假数据另写，不动上面的 QHS_DATA：改它会影响 5 条既有用例。
// ---------------------------------------------------------------------------

const QHS_SITE_DATA = {
  www: 'acme.com.vn',
  site: { www: 'acme.com.vn', title: 'Home - Acme', areaName: 'Vietnam', isImporter: '', isLogistic: '' },
  aidata: { st_name: 'CONG TY ACME', st_industry: 'Electronics', st_address: 'HCMC', st_companySize: '' },
  posts: { total: 0, items: [] },
}

await test('B1 website 为空时写入 https://<www>', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: QHS_SITE_DATA }) }
    const out = await service.harvestFromQhs(account.id, { client })
    assert.equal(out.website, 'https://acme.com.vn', '返回值应报本轮写入的 website')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.website, 'https://acme.com.vn')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B2 website 已有值时不覆盖', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', website: 'https://keep.example' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: QHS_SITE_DATA }) }
    const out = await service.harvestFromQhs(account.id, { client })
    assert.equal(out.website, '', '没写入就该报空串')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.website, 'https://keep.example', '已有官网不能被覆盖')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B3 绝不写 domain', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: QHS_SITE_DATA }) }
    await service.harvestFromQhs(account.id, { client })
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.domain, '', 'domain 必须仍为空')
    assert.equal(after.domainStatus, undefined, '不该创建 domainStatus')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B4 证据一条 qhs_api / medium，source 是 https://<www>', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: QHS_SITE_DATA }) }
    await service.harvestFromQhs(account.id, { client })
    const after = (await service.state()).accounts[account.id]
    const rows = after.evidence.filter((e) => e.method === 'qhs_api')
    assert.equal(rows.length, 1, '应有一条 qhs_api 证据')
    assert.equal(rows[0].strength, 'medium')
    assert.equal(rows[0].source, 'https://acme.com.vn')
    assert.ok(rows[0].note.includes('环球搜'), 'note 要能认出是环球搜写的')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B5 重复跑不重复加证据', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: QHS_SITE_DATA }) }
    await service.harvestFromQhs(account.id, { client })
    await service.harvestFromQhs(account.id, { client })
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.evidence.filter((e) => e.method === 'qhs_api').length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B6 dryRun 不写任何账户字段，但返回值带 site', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: QHS_SITE_DATA }) }
    const out = await service.harvestFromQhs(account.id, { client, dryRun: true })
    assert.equal(out.site.www, 'acme.com.vn', 'dryRun 也要把 www 带回来')
    assert.equal(out.aidata.stName, 'CONG TY ACME', 'dryRun 也带 aidata')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.website, '')
    assert.ok(!(after.evidence || []).some((e) => e.method === 'qhs_api'), 'dryRun 不写证据')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B7 回包没有 www 时不报错、不写', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam' })
    const client = {
      companyBaseInfo: async () => ({ ok: true, data: { posts: { items: [] } } }),
    }
    const out = await service.harvestFromQhs(account.id, { client })
    assert.equal(out.error, undefined, '不该报错')
    assert.equal(out.website, '')
    const after = (await service.state()).accounts[account.id]
    assert.equal(after.website || '', '')
    assert.ok(out.warnings.some((w) => w.includes('官网域名')), '要能看出回包没给域名')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B8 返回值只多不少：追加 site、aidata、website', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: QHS_SITE_DATA }) }
    const out = await service.harvestFromQhs(account.id, { client })
    for (const key of ['accountId', 'name', 'stats', 'written', 'warnings', 'filteredTags']) {
      assert.ok(Object.prototype.hasOwnProperty.call(out, key), `原有键 ${key} 不能少`)
    }
    for (const key of ['site', 'aidata', 'website']) {
      assert.ok(Object.prototype.hasOwnProperty.call(out, key), `新键 ${key} 应在`)
    }
    assert.deepEqual(Object.keys(out.stats).sort(), [
      'droppedNoIdentifier', 'linkedinRows', 'linkedinWithEmail', 'mailRows',
      'mergedEmails', 'officialNamed', 'officialRows', 'poolFiltered', 'poolKept', 'totalContacts',
    ], 'stats 键集合不应变化')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('B9 返回值仍是无损 JSON：不带 undefined', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam' })
    const client = { companyBaseInfo: async () => ({ ok: true, data: { posts: { items: [] } } }) }
    const out = await service.harvestFromQhs(account.id, { client })
    const roundTrip = JSON.parse(JSON.stringify(out))
    assert.deepEqual(roundTrip, out, '序列化往返应一致')
    // 逐层找 undefined：JSON.stringify 会丢键，往返后键少了就说明有 undefined。
    const walk = (value, path) => {
      if (value === null || typeof value !== 'object') return
      for (const [key, inner] of Object.entries(value)) {
        assert.notEqual(inner, undefined, `${path}.${key} 是 undefined`)
        walk(inner, `${path}.${key}`)
      }
    }
    walk(out, 'out')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// 四、官网收割
// ---------------------------------------------------------------------------

const SITE_HTML = `
<html><head><title>Acme Vietnam</title></head><body>
<div>Lien he: <a href="mailto:info@acme.com.vn">info@acme.com.vn</a></div>
<div>Hotline: 1900 1234</div>
<div>Tel: +84 28 3822 1234</div>
<div><a href="https://zalo.me/acmevietnam">Zalo</a></div>
<div><a href="https://wa.me/84912345678">WhatsApp</a></div>
<div><a href="/contact">Contact</a></div>
<div><a href="/about">About</a></div>
</body></html>`

const CONTACT_HTML = `
<html><head><title>Contact us</title></head><body>
<div>Sales: <a href="mailto:sales@acme.com.vn">sales@acme.com.vn</a></div>
<div>Tel: +84 28 3822 9999</div>
</body></html>`

await test('官网收割：同一条线索只落一条，联系页跟抓，社交通道落库', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn' })
    const out = await service.harvestFromSite(account.id, {
      fetchPage: async (url) => {
        if (url.includes('/contact')) {
          return { ...page('Contact us', 'Contact us page'), html: CONTACT_HTML }
        }
        return { ...page('Acme Vietnam', 'Home page'), html: SITE_HTML }
      },
    })
    assert.ok(out.pages.length >= 2, '首页加联系页都要抓')

    const state = await service.state()
    const contacts = Object.values(state.contacts).filter((c) => c.accountId === account.id)
    // 首页与 /about 内容相同（同一批邮箱），只能落一条；联系页邮箱不同，另落一条
    assert.equal(contacts.length, 2, `重复内容页要合并，实际 ${contacts.length} 条`)
    assert.equal(out.written.created, 2)
    assert.ok(contacts.every((c) => c.name === ''), '页面级记录不编造姓名')
    assert.ok(contacts.every((c) => c.key.startsWith('mail:')), '有邮箱时按邮箱分键，重复收割才命中同一条')
    const all = contacts.flatMap((c) => c.emails.map((e) => e.address))
    assert.ok(all.includes('info@acme.com.vn'), `首页邮箱应落库，实际 ${all.join(',')}`)
    assert.ok(all.includes('sales@acme.com.vn'), '联系页邮箱应落库')
    const withZalo = contacts.find((c) => c.zalo)
    assert.ok(withZalo, 'Zalo 要落库')
    assert.equal(withZalo.zalo, 'https://zalo.me/acmevietnam', 'Zalo 取 url 而不是对象字符串')
    assert.ok(withZalo.whatsapp, 'WhatsApp 要落库')
    assert.ok(contacts.some((c) => c.phones.length > 0), '电话要落库')
    assert.ok(contacts.every((c) => c.sourceChannel === 'official_site'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('官网收割：Telegram / LINE / Kakao / 微信 四个通道也落库', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, {
      name: 'Acme Vietnam',
      domain: 'acme.com.vn',
      website: 'https://acme.com.vn',
    })
    const html = `
<html><head><title>Acme Vietnam</title></head><body>
<div><a href="mailto:info@acme.com.vn">info@acme.com.vn</a></div>
<div><a href="https://t.me/acmevietnam">Telegram</a></div>
<div><a href="https://line.me/R/ti/p/~@acmevn">LINE</a></div>
<div><a href="https://pf.kakao.com/_xacmekr">Kakao</a></div>
<div>WeChat: acmevietnam</div>
</body></html>`
    const out = await service.harvestFromSite(account.id, {
      fetchPage: async () => ({ ...page('Acme Vietnam', 'Home page'), html }),
    })
    assert.equal(out.pages[0].telegram, 1)
    assert.equal(out.pages[0].line, 1)
    assert.equal(out.pages[0].kakao, 1)
    assert.equal(out.pages[0].wechat, 1)

    const state = await service.state()
    const contacts = Object.values(state.contacts).filter((c) => c.accountId === account.id)
    assert.equal(contacts.length, 1)
    const contact = contacts[0]
    assert.equal(contact.telegram, 'https://t.me/acmevietnam')
    assert.equal(contact.line, 'https://line.me/R/ti/p/~@acmevn')
    assert.equal(contact.kakao, 'https://pf.kakao.com/_xacmekr')
    // 微信正文标号只有 ID 没有网址，落库要落 handle
    assert.equal(contact.wechat, 'acmevietnam')
    assert.ok(contact.quality.reachReady, '只有社交通道也算能触达')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('官网收割可重复执行，同一页只更新不新建', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn' })
    const fetchPage = async (url) => (
      url.includes('/contact')
        ? { ...page('Contact us', 'x'), html: CONTACT_HTML }
        : { ...page('Acme Vietnam', 'x'), html: SITE_HTML }
    )
    const first = await service.harvestFromSite(account.id, { fetchPage })
    const second = await service.harvestFromSite(account.id, { fetchPage })
    assert.ok(first.written.created > 0)
    assert.equal(second.written.created, 0, '第二次不该新建')
    assert.equal(second.written.updated, first.written.created)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('官网打不开时报告失败，不写任何记录', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn' })
    const out = await service.harvestFromSite(account.id, {
      fetchPage: async () => failed('HTTP 403'),
    })
    assert.equal(out.written.created, 0)
    assert.equal(out.pages[0].ok, false)
    const state = await service.state()
    assert.equal(Object.keys(state.contacts).length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('没有官网也没有域名时跳过', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'No Website Co Ltd' })
    const out = await service.harvestFromSite(account.id, {})
    assert.equal(out.skipped, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('SERP 注入口：只取自然结果，抓到的页面用 google_search 渠道', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn' })
    const serpHtml = `
      <html><body>
      <a href="/aclk?sa=l&amp;adurl=https://ad.vnsearch.com"><h3>Ad result</h3></a>
      <a href="/goto?url=CAESAAA"><h3>Acme Vietnam buyer contacts</h3><cite>https://buyers.acme.com.vn</cite></a>
      <a href="/goto?url=CAESBBB"><h3>Acme on directory</h3><cite>https://directory.vnsearch.com</cite></a>
      </body></html>`
    const out = await service.harvestFromSite(account.id, {
      fetchPage: async (url) => {
        if (url.includes('buyers.acme.com.vn')) {
          return {
            ...page('Acme buyer contacts', 'x'),
            html: '<html><body><a href="mailto:buyer@acme.com.vn">buyer@acme.com.vn</a></body></html>',
          }
        }
        return { ...page('Acme Vietnam', 'x'), html: SITE_HTML }
      },
      serpHtml,
    })
    assert.equal(out.serp.used, true)
    assert.equal(out.serp.skipped, 1, '目录站结果要计进跳过数')
    const state = await service.state()
    const contacts = Object.values(state.contacts).filter((c) => c.accountId === account.id)
    const fromSerp = contacts.find((c) => c.sourceChannel === 'google_search')
    assert.ok(fromSerp, '从搜索页抓到的页面应以 google_search 记录')
    assert.ok(fromSerp.emails.some((e) => e.address === 'buyer@acme.com.vn'))
    assert.ok(!contacts.some((c) => c.key.includes('directory.vnsearch.com')), '目录站结果不抓')
    assert.ok(!contacts.some((c) => c.key.includes('ad.vnsearch.com')), '广告结果要被跳过')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('SERP 结果只抓自家域名，别家公司的页面不抓', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn' })
    // 实测 `"@hopluccorp.vn"` 搜出来大部分是同名别家公司与目录站，
    // 不排序就会把 fcivietnam.com 之类别人的联系页当成自家页面抓。
    const serpHtml = `
      <html><body>
      <a href="/goto?url=CAESAAA"><h3>Cong ty CP Xay dung Hop Luc</h3><cite>https://fcivietnam.com</cite></a>
      <a href="/goto?url=CAESBBB"><h3>Acme Vietnam official</h3><cite>https://www.acme.com.vn</cite></a>
      <a href="/goto?url=CAESCCC"><h3>Acme contact</h3><cite>https://acme.com.vn</cite></a>
      </body></html>`
    const visited = []
    await service.harvestFromSite(account.id, {
      fetchPage: async (url) => {
        visited.push(url)
        return { ...page('Acme Vietnam', 'x'), html: SITE_HTML }
      },
      serpHtml,
      maxPages: 1,
    })
    assert.ok(!visited.some((u) => u.includes('fcivietnam.com')), `不该先抓别家公司，实际访问 ${visited.join(',')}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('搜索页只给出站点根域名时不重复抓已抓过的首页', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn', website: 'https://acme.com.vn' })
    // 谷歌把结果的 href 换成 /goto 跳转，只能从 cite 还原地址。cite 只有域名说明
    // 命中落在站点根路径，与官网收割刚抓的首页是同一页，重复抓不会带来新联系人。
    // 同一个域名后面带路径的那几行不是重复页，是搜索页唯一能给出的新页面。
    const serpHtml = `
      <html><body>
      <a href="/goto?url=CAESAAA"><h3>Acme Vietnam</h3><cite>https://acme.com.vn</cite></a>
      <a href="/goto?url=CAESBBB"><h3>Acme Vietnam</h3><cite>https://acme.com.vn<span> &#8250; lien-he</span></cite></a>
      <a href="/goto?url=CAESCCC"><h3>Contact Acme</h3><cite>https://buyers.acme.com.vn <span>&#8250; contact</span></cite></a>
      </body></html>`
    const visited = []
    const out = await service.harvestFromSite(account.id, {
      fetchPage: async (url) => {
        visited.push(url)
        return { ...page('Acme Vietnam', 'x'), html: SITE_HTML }
      },
      serpHtml,
      maxPages: 1,
    })
    assert.equal(out.serp.ownDomain, 2, '同域名只留一条命中')
    assert.equal(out.serp.rootDuplicate, 1, '根域名命中只有一个页面，要计进 rootDuplicate')
    assert.deepEqual(
      out.serp.picked,
      ['https://acme.com.vn/lien-he', 'https://buyers.acme.com.vn/contact'],
      '带路径的命中要抓，根域名命中不抓',
    )
    assert.ok(!visited.some((u) => u.includes('&#8250;')), `cite 的路径片段不该拼进 URL，实际访问 ${visited.join(',')}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('搜索页摘要里的自家邮箱直接入池，不用抓页面', async () => {
  const { service, dir } = await makeService()
  try {
    const account = await seedAccount(service, { name: 'Acme Vietnam', domain: 'acme.com.vn' })
    // 实测谷歌摘要里会直接印出邮箱（`Email: sales@x.com`），这类地址没有对应页面
    // 可抓。页面上还印着别家公司地址与查询词回显，两者都不能入库。
    const serpHtml = `
      <html><body>
      <div class="zz3gNc">Email: sales@acme.com.vn ; Website: acme.com.vn</div>
      <div class="VwiC3b">Lien he: support@acme.com.vn hoac hotro@other.com.vn</div>
      <a href="/search?q=%22@acme.com.vn">"@acme.com.vn"</a>
      <script>AF_initDataCallback({key:'ds:1',data:[null,"u003d%22@acme.com.vn"]})</script>
      </body></html>`
    const out = await service.harvestFromSite(account.id, {
      fetchPage: async () => ({ fetched: false, error: '不抓页面' }),
      serpHtml,
    })
    assert.equal(out.serp.used, true)
    const state = await service.state()
    const contacts = Object.values(state.contacts).filter((c) => c.accountId === account.id)
    const addresses = contacts.flatMap((c) => c.emails.map((e) => e.address)).sort()
    assert.deepEqual(addresses, ['sales@acme.com.vn', 'support@acme.com.vn'], '只收自家域名，且不收查询词回显')
    const fromSerp = contacts.find((c) => c.sourceChannel === 'google_search')
    assert.ok(fromSerp, '摘要里捞到的邮箱应以 google_search 记录')
    assert.ok(fromSerp.emails.every((e) => e.channel === 'google_search'))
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
