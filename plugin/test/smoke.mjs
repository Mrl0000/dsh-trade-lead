// 冒烟测试：不依赖 DSH 运行时，直接验证数据模型、去重合并、白名单打分、阶段机、KPI。
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalizeHsCode, normalizeDomain, classifyEmailType, classifyFunctionTags, suggestDecisionMaker, rowFingerprint } from '../lib/model.js'
import { checkCodeWhitelist, scoreAccount } from '../lib/scoring.js'
import { resolveConfig, lineDictionaries, lineScorecard } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'

const results = []
const test = async (name, fn) => {
  try {
    await fn()
    results.push(['ok', name])
  } catch (error) {
    results.push(['fail', name, error.message])
  }
}

// ---------- 纯函数 ----------

await test('HS 归一：小数点不退化', () => {
  assert.equal(normalizeHsCode('7208.1000'), '72081000')
  assert.equal(normalizeHsCode('85235111'), '85235111')
  assert.equal(normalizeHsCode('8471.70.90.00'), '84717090')
  assert.equal(normalizeHsCode(''), '')
})

await test('行指纹：同输入同输出，字段不同则不同，occurrence 参与编号', () => {
  const row = { name: 'Acme', hsCode: '8523.51.11', fileRow: 7, description: '  SATA   SSD  ' }
  const base = rowFingerprint(row, 'acme.com')
  assert.equal(base, rowFingerprint({ ...row }, 'acme.com'), '同输入必须同输出')
  assert.match(base, /^[0-9a-f]{40}$/, '指纹应是 sha1 十六进制')

  // HS 归一之后相同就该同指纹：7208.1000 与 72081000 是同一条编码
  assert.equal(
    rowFingerprint({ ...row, hsCode: '85235111' }, 'acme.com'),
    base,
    'HS 归一后相同，指纹应相同',
  )

  assert.notEqual(rowFingerprint({ ...row, hsCode: '84717090' }, 'acme.com'), base, '不同 HS 应不同')
  assert.notEqual(rowFingerprint({ ...row, fileRow: 8 }, 'acme.com'), base, '不同 fileRow 应不同')
  assert.notEqual(
    rowFingerprint({ ...row, description: 'SSD UNIT' }, 'acme.com'),
    base,
    '不同描述应不同',
  )
  assert.notEqual(rowFingerprint(row, 'beta.com'), base, '不同账户应不同')
  // 同一次导入里重复出现的同形行靠 occurrence 区分，否则几十行会被当成一行
  assert.notEqual(rowFingerprint(row, 'acme.com', 2), base, 'occurrence 不同应不同')

  // 描述的比较口径：只差空白与大小写算同一条记录
  assert.equal(
    rowFingerprint({ ...row, description: 'sata ssd' }, 'acme.com'),
    base,
    '描述去空白转小写后相同就算同一条',
  )
})

await test('行指纹：fileRow 优先，其次 page，都没有则位置为空', () => {
  const bare = { name: 'Acme', hsCode: '85235111', description: 'SSD' }
  const noLocation = rowFingerprint(bare, 'acme.com')
  const withPage = rowFingerprint({ ...bare, page: 3 }, 'acme.com')
  const withFileRow = rowFingerprint({ ...bare, fileRow: 3 }, 'acme.com')

  assert.notEqual(withPage, noLocation, '带页码应产生不同指纹')
  assert.notEqual(withFileRow, noLocation, '带文件行号应产生不同指纹')
  // fileRow 与 page 数值相同也是两种定位：文件行号比页码细一级，混用会撞指纹
  assert.notEqual(withFileRow, withPage, 'fileRow 与 page 不能等同')
  // 空描述不参与摘要，但稳定性不变
  assert.equal(
    rowFingerprint({ name: 'Acme', hsCode: '85235111' }, 'acme.com'),
    rowFingerprint({ name: 'Acme', hsCode: '85235111', description: '   ' }, 'acme.com'),
    '空描述与只有空白的描述应视为同一条',
  )
})

await test('域名归一', () => {
  assert.equal(normalizeDomain('https://www.Example.com/path?a=1'), 'example.com')
  assert.equal(normalizeDomain('example.com:8080'), 'example.com')
  assert.equal(normalizeDomain('  WWW.ACME.CO.UK  '), 'acme.co.uk')
  assert.equal(normalizeDomain('not a domain'), '')
})

await test('邮箱类型判定', () => {
  assert.equal(classifyEmailType('info@acme.com', 'acme.com'), 'role')
  assert.equal(classifyEmailType('sales.dept@acme.com', 'acme.com'), 'role')
  assert.equal(classifyEmailType('purchase@acme.com', 'acme.com'), 'role')
  // 有分隔符 → 人名邮箱
  assert.equal(classifyEmailType('john.smith@acme.com', 'acme.com'), 'personal')
  assert.equal(classifyEmailType('j.smith@acme.com', 'acme.com'), 'personal')
  // local 就是域名主体 → 公司名邮箱，不是人名邮箱。
  // 复盘里 52 个"有效个人邮箱"有 30 个是这种，算进人名会让指标虚高。
  assert.equal(classifyEmailType('acme@acme.com', 'acme.com'), 'company')
  assert.equal(classifyEmailType('acmestorage@acme.com', 'acme.com'), 'company')
  // 单段无分隔符又不像域名主体 → 判不了
  assert.equal(classifyEmailType('zhangwei@acme.com', 'acme.com'), 'unknown')
  // 两级后缀要正确取到主体词
  assert.equal(classifyEmailType('info@acme-storage.co.uk', 'acme-storage.co.uk'), 'role')
  assert.equal(classifyEmailType('tang.wei@acmestorage.cn', 'acmestorage.cn'), 'personal')
})

await test('职能标签：一个人可以同时拿多个标签', () => {
  const ceo = classifyFunctionTags('Managing Director')
  assert.deepEqual(ceo.functionTags, ['decision'])
  assert.ok(ceo.basis.some((b) => /Managing Director/i.test(b)), '依据里要写明命中哪个词')
  // 「助理经理」不是窗口：窗口只有「助理 + 对象」结构
  const asstBuyer = classifyFunctionTags('Assistant Purchasing Manager')
  assert.deepEqual(asstBuyer.functionTags, ['purchasing', 'company_window'])
  // 技术岗一律是技术标签，职级只影响置信度
  assert.deepEqual(classifyFunctionTags('Engineering Manager').functionTags, ['technical'])
  const engStaff = classifyFunctionTags('Quality Engineer')
  assert.deepEqual(engStaff.functionTags, ['technical'])
  assert.ok(engStaff.confidence < 0.8, '专员级技术岗应给较低置信度')
  // 「助理 + 对象」是公司窗口，不继承被助理对象的职能
  const gk = classifyFunctionTags('Assistant to the Managing Director')
  assert.deepEqual(gk.functionTags, ['company_window'])
  // 判不了给空标签，不硬塞
  assert.deepEqual(classifyFunctionTags('').functionTags, [])
  assert.deepEqual(classifyFunctionTags('xyz abc').functionTags, [])
})

await test('职能标签：越南/亚洲常见一把手职称必须判成拍板管钱', () => {
  // 「General Director」是越南公司最常用的总经理职称。
  // 曾经漏收，导致所有越南本地公司的老板都被判成 unknown（真跑 2026-12-16 踩到）。
  for (const title of [
    'General Director',
    'Managing Director',
    'General Manager',
    'Tổng Giám Đốc',
    'Giám Đốc',
    'Chairman',
    'President',
  ]) {
    const r = classifyFunctionTags(title)
    assert.ok(r.functionTags.includes('decision'), `${title} 应命中拍板管钱，实际 ${JSON.stringify(r.functionTags)}（${r.basis}）`)
    assert.ok(r.confidence >= 0.8, `${title} 置信度应 ≥ 0.8，实际 ${r.confidence}`)
    assert.equal(suggestDecisionMaker(r.functionTags).isDecisionMaker, true, `${title} 应判为拍板人`)
  }

  // 但「Director」单独出现时职能不明，不能硬判成决策人
  const bareDirector = classifyFunctionTags('Director')
  assert.deepEqual(bareDirector.functionTags, [], 'Director 单独出现职能不明，应留空标签')
  assert.equal(suggestDecisionMaker(bareDirector.functionTags).isDecisionMaker, null, '判不了给 null，不给 false')
})

await test('职能标签：越南语采购职称能识别', () => {
  // 越南本地公司职位常用越南语。判错会导致真采购负责人被埋掉。
  const truongPhong = classifyFunctionTags('Trưởng Phòng Mua Hàng')
  assert.ok(truongPhong.functionTags.includes('purchasing'), `越南语采购经理应命中采购经办，实际 ${JSON.stringify(truongPhong.functionTags)}`)
  // 采购岗在规模未知时不判死：给 null，等人确认
  assert.equal(suggestDecisionMaker(truongPhong.functionTags).isDecisionMaker, null)

  const nhanVien = classifyFunctionTags('Nhân viên mua hàng')
  assert.ok(nhanVien.functionTags.includes('purchasing'), `越南语采购专员应命中采购经办，实际 ${JSON.stringify(nhanVien.functionTags)}`)
  assert.ok(nhanVien.confidence < 0.8, '专员级采购应给较低置信度')
})

await test('决策人三态：规模决定采购岗是否拍板，技术岗与窗口岗不拍板', () => {
  // 三态必须都覆盖：true 是、false 否、null 不知道
  assert.equal(suggestDecisionMaker(['decision']).isDecisionMaker, true)
  assert.equal(suggestDecisionMaker(['purchasing'], { companySize: 'small' }).isDecisionMaker, null, '小公司采购常拍板但仍要人确认')
  assert.equal(suggestDecisionMaker(['purchasing'], { companySize: 'large' }).isDecisionMaker, false, '大公司采购只经手')
  assert.equal(suggestDecisionMaker(['purchasing']).isDecisionMaker, null, '规模未知不能判死')
  assert.equal(suggestDecisionMaker(['technical']).isDecisionMaker, false)
  assert.equal(suggestDecisionMaker(['user_dept']).isDecisionMaker, false)
  assert.equal(suggestDecisionMaker(['company_window']).isDecisionMaker, false)
  assert.equal(suggestDecisionMaker([]).isDecisionMaker, null)
  // 每条建议都要有依据，不能只给个布尔
  for (const tags of [['decision'], ['purchasing'], ['technical'], ['company_window'], []]) {
    assert.ok(suggestDecisionMaker(tags).basis.length > 0, `${tags} 缺依据`)
  }
})

await test('白名单：847170 作为 SSD 合法次码能通过', () => {
  const whitelist = {
    include: ['85235111', '84717090', '84717020'],
    exclude: ['85235121', '85238020', '9901'],
  }
  const ok = checkCodeWhitelist(['84717090'], whitelist)
  assert.equal(ok.pass, true, '上次码必须命中白名单')

  const okMain = checkCodeWhitelist(['85235111'], whitelist)
  assert.equal(okMain.pass, true)

  // 该剔的仍然要剔
  const bad = checkCodeWhitelist(['85235121'], whitelist)
  assert.equal(bad.pass, false)
  assert.match(bad.reason, /排除表/)

  const notListed = checkCodeWhitelist(['84715000'], whitelist)
  assert.equal(notListed.pass, false, '847150 单板电脑不在白名单，应出池')
})

// ---------- 打分 ----------

// 评分卡是数据：引擎（scoring.js）不动，换产品线 = 换 config 里的 scorecard
const config = resolveConfig({
  activeProductLine: 'SATA-SSD',
  productLines: {
    'SATA-SSD': {
      label: 'SATA 固态硬盘',
      codeWhitelist: {
        include: ['85235111', '85235100', '84717090', '84717020'],
        exclude: ['85235121', '85238020', '9901'],
      },
      categoryWords: ['ssd', 'solid state drive', 'nvme'],
    },
  },
  dictionaries: {
    peerWords: ['micron', 'samsung', 'sk hynix', 'kioxia', 'sandisk'],
  },
})

const dicts = lineDictionaries(config, 'SATA-SSD')
const template = lineScorecard(config, 'SATA-SSD')
const scoringOpts = { template, dictionaries: dicts, scoring: config.scoring }

await test('打分：A 池好客户', () => {
  const account = {
    name: 'Acme Storage Sdn Bhd',
    domain: 'acme-storage.com',
    productLine: 'SATA-SSD',
    description: 'SOLID STATE DRIVE 2.5 INCH SATA SSD',
    hsCodes: ['85235111', '84717090'],
    shipment: { shipmentCount: 18, daysSinceLastShipment: 45, supplierCount: 4 },
    entityNature: 'terminal',
    productionVerified: true,
    evidence: [
      // method 是真实写入路径必带的字段，置信度按它把证据归到 claim。
      // 不带 method 的证据会被归到 other，不计入置信度——那是给外部
      // 手塞进来的脏数据留的兜底，不该是这里的常态。
      { source: 'https://acme-storage.com', strength: 'strong', method: 'official_site' },
      { source: 'https://linkedin.com/company/acme', strength: 'strong', method: 'linkedin_company' },
      { source: '', strength: 'weak', method: 'import' },
    ],
    contactSummary: { personalEmailCount: 2, roleEmailCount: 1 },
  }
  const result = scoreAccount(account, scoringOpts)
  assert.equal(result.hardFail, false)
  assert.equal(result.tier, 'A', `期望 A，实际 ${result.tier}（分 ${result.score}）`)
  // 按 claim 计：trade 只拿到弱证据 0.4（30×0.4=12）、官网 25、社交 10，
  // 生产属性与联系方式只有字段可依（各 0.5），合计 64.5 → 65。
  // 旧口径按条数算得 60，两个数不同不是算错，是口径换了。
  assert.equal(result.confidence, 65)
  assert.equal(result.parts.length, template.dimensions.length)
  assert.equal(result.gates.length, template.gates.length)
})

await test('打分：同行被 G4 拦下，硬门槛落 D 池', () => {
  const account = {
    name: 'Samsung Electronics',
    domain: 'samsung.com',
    productLine: 'SATA-SSD',
    description: 'SSD SOLID STATE DRIVE',
    hsCodes: ['85235111'],
    shipment: {},
    evidence: [],
  }
  const result = scoreAccount(account, scoringOpts)
  assert.equal(result.hardFail, true)
  // 四层改造后，命中硬门槛一律落 D，不再落 C
  assert.equal(result.tier, 'D')
  assert.ok(result.blockedBy.includes('G4'))
  assert.ok(result.tierReason.includes('G4'), 'tierReason 应写明哪个门槛拦下的')
})

await test('打分：软件载体被 G6 拦下', () => {
  const account = {
    name: 'Software Distributor Ltd',
    domain: 'sw.com',
    productLine: 'SATA-SSD',
    description: 'USB DRIVE THAT CONTAINS SOFTWARE',
    hsCodes: ['85235111'],
    shipment: {},
    evidence: [],
  }
  const result = scoreAccount(account, scoringOpts)
  assert.equal(result.hardFail, true)
  assert.ok(result.blockedBy.includes('G6'))
})

await test('打分：G7 待核最高只能到 B', () => {
  const account = {
    name: 'Acme Storage Sdn Bhd',
    domain: 'acme-storage.com',
    productLine: 'SATA-SSD',
    description: 'SOLID STATE DRIVE 2.5 INCH SATA SSD',
    hsCodes: ['85235111', '84717090'],
    shipment: { shipmentCount: 18, daysSinceLastShipment: 45, supplierCount: 4 },
    entityNature: 'terminal',
    productionVerified: undefined,
    evidence: [{ source: 'https://acme-storage.com', strength: 'strong' }],
    contactSummary: { personalEmailCount: 2, roleEmailCount: 1 },
  }
  const result = scoreAccount(account, scoringOpts)
  assert.equal(result.pendingProductionReview, true)
  assert.notEqual(result.tier, 'A')
  assert.equal(result.tier, 'B')
})

await test('打分：规模缺失时不填 0 当作小客户', () => {
  const withMissing = scoreAccount({
    name: 'Acme', domain: 'acme.com', productLine: 'SATA-SSD',
    description: 'SSD', hsCodes: ['85235111'],
    shipment: {}, entityNature: 'terminal', productionVerified: true,
    evidence: [], contactSummary: {},
  }, scoringOpts)
  const scalePart = withMissing.parts.find((p) => p.key === 'scaleActivity')
  assert.match(scalePart.basis, /缺失/)

  // 中性分必须能认出来。分数相同而来源不同，调用方要看的就是这个区别：
  // 12 分是「规模一般」还是「没有规模数据」，只看 score 永远分不出。
  assert.equal(scalePart.known, false, '两项都缺时该维度应标未评估')
  assert.equal(scalePart.neutral, true)
  assert.equal(scalePart.basisKey, 'unknown_neutral')
  // 未评估的维度进 unknownDims，界面按它列出缺什么
  assert.ok(withMissing.unknownDims.some((d) => d.key === 'scaleActivity'))
  assert.ok(withMissing.unknownDims.every((d) => d.label && d.reason), '未评估项要带标签与原因')
})

await test('打分：覆盖率只按已知维度算，归一化分不外溢', () => {
  const sparse = scoreAccount({
    name: 'Acme', domain: 'acme.com', productLine: 'SATA-SSD',
    description: 'SSD', hsCodes: ['85235111'],
    shipment: {}, entityNature: 'unknown', productionVerified: null,
    evidence: [], contactSummary: {},
  }, scoringOpts)
  const full = scoreAccount({
    name: 'Acme', domain: 'acme.com', productLine: 'SATA-SSD',
    description: 'SSD', hsCodes: ['85235111'],
    shipment: { shipmentCount: 18, daysSinceLastShipment: 45, supplierCount: 4 },
    entityNature: 'terminal', productionVerified: true,
    evidence: [{ source: 'https://acme.com', strength: 'strong', method: 'official_site' }],
    contactSummary: { personalEmailCount: 2, roleEmailCount: 1, total: 3, whatsappCount: 1 },
  }, scoringOpts)

  // coverage = 已知维度满分之和 / 模板满分之和
  const knownMax = sparse.parts.filter((p) => p.known).reduce((s, p) => s + p.max, 0)
  const templateMax = sparse.parts.reduce((s, p) => s + p.max, 0)
  assert.equal(sparse.coverage, Number((knownMax / templateMax).toFixed(2)))
  assert.ok(sparse.coverage < 1, '缺数据的账户覆盖率不该是满的')
  assert.equal(sparse.knownMax, knownMax)

  // 归一化分的分子只能是已知维度的分。用总分（含未评估维度的中性分）
  // 会算出大于 100 的结果，实测出现过 162。
  for (const result of [sparse, full]) {
    assert.ok(result.normalizedScore === null || result.normalizedScore <= 100,
      `归一化分不能超过 100，实际 ${result.normalizedScore}`)
    assert.ok(result.normalizedScore >= 0)
  }

  assert.equal(full.coverage, 1, '五项都有据可查时覆盖率应为满')
  assert.equal(full.unknownDims.length, 0)
  // 覆盖率满时归一化分应与原始分一致：既不放大也不缩小
  assert.equal(full.normalizedScore, full.score)
})

await test('打分：没有评分卡的产品线必须明确报错，不静默给分', () => {
  assert.throws(
    () => scoreAccount({ productLine: 'NOPE', hsCodes: [] }, { template: null, dictionaries: dicts }),
    /缺少评分卡模板/,
  )
})

await test('三条产品线各有自己的评分卡，权重合计正常', () => {
  for (const key of Object.keys(config.productLines)) {
    const tpl = lineScorecard(config, key)
    assert.ok(Array.isArray(tpl?.gates) && tpl.gates.length > 0, `${key} 缺门槛`)
    assert.ok(Array.isArray(tpl?.dimensions) && tpl.dimensions.length > 0, `${key} 缺维度`)
    const sum = tpl.dimensions.reduce((s, d) => s + d.max, 0)
    // A 阈值必须低于或等于满分，否则该线永远进不了 A 池
    assert.ok(tpl.tierThresholds.A <= sum, `${key} 的 A 阈值 ${tpl.tierThresholds.A} 高于满分 ${sum}`)
  }
})

// ---------- 服务层：内存态跑一遍完整链路 ----------

await test('服务层：导入合并 + 打分 + 阶段机 + KPI', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-test-'))
  try {
    const service = new TradeLeadService(config)
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({
      name: '马来西亚 SSD 测试批',
      country: '马来西亚',
      hsCodes: ['85235111'],
    })
    assert.ok(batch.id)

    // 同一家公司两条记录 → 合并成一个账户
    const report = await service.importRows(batch.id, [
      {
        name: 'Acme Storage Sdn Bhd', domain: 'https://www.acme-storage.com/about',
        country: '马来西亚', hsCode: '85235111', description: 'SATA SSD 2.5 inch',
        shipmentCount: 10, daysSinceLastShipment: 60, sourceUrl: 'https://huisi.example/1',
      },
      {
        name: 'ACME STORAGE SDN BHD', domain: 'acme-storage.com',
        country: '马来西亚', hsCode: '8471.70.90', description: 'SSD UNIT',
        shipmentCount: 6, daysSinceLastShipment: 30, sourceUrl: 'https://huisi.example/2',
      },
      { name: '', domain: 'empty.com' },
    ])
    assert.equal(report.created, 1)
    assert.equal(report.merged, 1)
    // 两行内容不同（编码不同、描述不同），所以没有重复行。
    assert.equal(report.duplicate, 0)
    assert.equal(report.skipped.length, 1)
    // 每一行都必须落到 created / merged / duplicate / skipped 其中之一，不能漏也不能重。
    assert.equal(
      report.created + report.merged + report.duplicate + report.skipped.length, 3,
      '四类行数之和应等于输入行数',
    )

    const state = await service.state()
    const account = Object.values(state.accounts)[0]
    assert.equal(account.hsCodes.length, 2, '两个编码都要保留')
    assert.equal(account.shipment.shipmentCount, 16, '按家聚合频次')
    assert.equal(account.shipment.daysSinceLastShipment, 30, '取最近一次')

    // 打分
    const summary = await service.scoreBatch(batch.id)
    assert.equal(summary.scored, 1)

    // 阶段机：前进
    await service.advanceStage(account.id, 'S2')
    let after = await service.state()
    assert.equal(after.accounts[account.id].stage, 'S2')

    // 跳过一阶应报错
    await assert.rejects(() => service.advanceStage(account.id, 'S4'), /只能前进一阶/)

    // 前进到 S3、S4
    await service.advanceStage(account.id, 'S3')
    await service.advanceStage(account.id, 'S4')

    // 退回必须带 reason
    await assert.rejects(() => service.advanceStage(account.id, 'S3'), /必须写明 reason/)
    await service.advanceStage(account.id, 'S3', { reason: '深挖证据不足' })

    after = await service.state()
    assert.equal(after.stageLogs.at(-1).reason, '深挖证据不足')

    // 联系人 + 邮箱类型自动判定
    const contact = await service.upsertContact({
      accountId: account.id,
      name: 'John Smith',
      title: 'Purchasing Manager',
      emails: ['john.smith@acme-storage.com', 'info@acme-storage.com'],
      sourceUrl: 'https://acme-storage.com/team',
    })
    assert.deepEqual(contact.functionTags, ['purchasing'], '采购经理应打上采购经办标签')
    assert.equal(contact.isDecisionMaker, null, '公司规模未知时采购经理应标为待确认')
    assert.equal(contact.relationship, 'untouched', '新联系人默认未接触')
    assert.equal(contact.emails[0].type, 'personal')
    assert.equal(contact.emails[1].type, 'role')

    // 验证回填
    await service.updateEmailVerification(contact.id, 'john.smith@acme-storage.com', 'smtp_valid')

    // 联系人汇总回写账户
    const stateAfter = await service.state()
    assert.equal(stateAfter.accounts[account.id].contactSummary.personalEmailCount, 1)
    assert.equal(stateAfter.accounts[account.id].contactSummary.roleEmailCount, 1)

    // 触达 + 发信结果导入（不实现发信，只有导入）
    await service.recordTouch({
      accountId: account.id, contactId: contact.id,
      channel: 'email', deliveryStatus: 'bounced_hard', source: 'manual',
    })
    const sendReport = await service.importSendResults([
      { domain: 'acme-storage.com', email: 'info@acme-storage.com', deliveryStatus: 'sent' },
      { domain: 'unknown-company.com', deliveryStatus: 'sent' },
    ])
    assert.equal(sendReport.matched, 1)
    assert.equal(sendReport.unmatched.length, 1)

    // 看板
    const dashboard = await service.dashboard(batch.id)
    assert.equal(dashboard.total, 1)
    assert.ok(dashboard.stages.some((s) => s.key === 'S3' && s.count === 1))

    // KPI：目标是告警不是阻断
    const kpi = await service.kpi(batch.id)
    assert.ok(kpi.metrics.personalEmailRatio > 0)
    assert.ok(Array.isArray(kpi.warnings))
    assert.equal(kpi.emails.personal, 1)
    assert.equal(kpi.emails.role, 1)

    // 账户详情
    const detail = await service.accountDetail(account.id)
    assert.equal(detail.grouped.purchasing.length, 1, '采购经理应出现在 purchasing 分组')
    assert.equal(detail.decisionMakers.length, 0, '未确认拍板人时不该算进拍板人名单')
    assert.equal(detail.decisionMakerPendingContacts.length, 1, '采购经理应为待确认拍板人')
    assert.ok(detail.stageLogs.length >= 4)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------- 客户开发状态：与阶段机是两根轴 ----------

await test('开发状态：导入默认待开发，与 stage 互不影响', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-devstatus-'))
  try {
    const service = new TradeLeadService(config)
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({
      name: '开发状态测试批', country: '越南', hsCodes: ['85235111'],
    })
    await service.importRows(batch.id, [{ name: 'Acme', domain: 'acme-dev.example' }])
    const account = Object.values((await service.state()).accounts)[0]

    assert.equal(account.devStatus, 'new', '导入后开发状态应为待开发')
    assert.equal(account.devStatusAt, '', '从没改过就不该有变更时间')

    // 改状态不动 stage
    const before = account.stage
    const report = await service.setDevStatus([account.id], 'working')
    assert.equal(report.changed.length, 1)
    assert.equal(report.changed[0].from, 'new')
    assert.equal(report.changed[0].to, 'working')
    let after = await service.state()
    assert.equal(after.accounts[account.id].devStatus, 'working')
    assert.equal(after.accounts[account.id].stage, before, '改开发状态不该动阶段')
    assert.ok(after.accounts[account.id].devStatusAt, '改过就要记时间')
    assert.equal(after.stageLogs.length, 0, '开发状态不该写阶段流水')

    // 重复改成同一个值：算未变更，不刷新时间戳
    const stamp = after.accounts[account.id].devStatusAt
    const again = await service.setDevStatus([account.id], 'working')
    assert.equal(again.changed.length, 0)
    assert.equal(again.unchanged.length, 1)
    after = await service.state()
    assert.equal(after.accounts[account.id].devStatusAt, stamp, '重设同值不该刷新时间')

    // 反过来：推进阶段不动开发状态
    await service.advanceStage(account.id, 'S2')
    after = await service.state()
    assert.equal(after.accounts[account.id].devStatus, 'working', '推进阶段不该动开发状态')

    // 非法值报错，且一个都不改
    await assert.rejects(() => service.setDevStatus([account.id], 'won'), /未知开发状态/)
    after = await service.state()
    assert.equal(after.accounts[account.id].devStatus, 'working', '非法值不该落盘')

    // 一批里有一个不存在就整批不动
    await assert.rejects(
      () => service.setDevStatus([account.id, 'A99999'], 'replied'),
      /账户不存在/,
    )
    after = await service.state()
    assert.equal(after.accounts[account.id].devStatus, 'working', '整批失败时不该半改')

    // 汇总行带上开发状态与中文标签
    const dashboard = await service.dashboard(batch.id)
    const row = dashboard.rows.find((r) => r.id === account.id)
    assert.equal(row.devStatus, 'working')
    assert.equal(row.devStatusLabel, '跟进中')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('开发状态：存量数据缺字段时迁移补 new，脏值也归 new', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-migrate-'))
  try {
    // 手写一份老版本 state：账户上没有 devStatus 字段
    const legacy = {
      version: 1,
      batches: { B00001: { id: 'B00001', name: '老批次', productLine: 'SATA-SSD', createdAt: '2026-01-01T00:00:00.000Z' } },
      accounts: {
        A00001: { id: 'A00001', name: '无字段公司', batchId: 'B00001', stage: 'S3' },
        A00002: { id: 'A00002', name: '脏值公司', batchId: 'B00001', stage: 'S3', devStatus: 'won' },
        A00003: { id: 'A00003', name: '合法值公司', batchId: 'B00001', stage: 'S3', devStatus: 'replied', devStatusAt: '2026-02-01T00:00:00.000Z' },
      },
      contacts: {}, touches: {}, stageLogs: [], settings: {},
      cursor: { batch: 1, account: 3, contact: 0, touch: 0 },
    }
    await writeFile(join(dir, 'state.json'), JSON.stringify(legacy), 'utf8')

    const service = new TradeLeadService(config)
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const state = await service.state()
    assert.equal(state.accounts.A00001.devStatus, 'new', '缺字段应补成待开发')
    assert.equal(state.accounts.A00001.devStatusAt, '', '补默认值时不该编一个时间')
    assert.equal(state.accounts.A00002.devStatus, 'new', '不在枚举里的值应归到待开发')
    assert.equal(state.accounts.A00003.devStatus, 'replied', '合法值不该被改掉')
    assert.equal(state.accounts.A00003.devStatusAt, '2026-02-01T00:00:00.000Z')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------- 重复收割不许抹掉验证结论 ----------

await test('邮箱状态：重复收割只带地址时，历史验证结论不被抹掉', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-emailmerge-'))
  try {
    const service = new TradeLeadService(config)
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({
      name: '邮箱合并测试批', country: '越南', hsCodes: ['85235111'],
    })
    await service.importRows(batch.id, [{ name: 'Merge Co', domain: 'merge-example.com' }])
    const account = Object.values((await service.state()).accounts)[0]

    // 第一次：SMTP 探测拿到结论
    const first = await service.upsertContact({
      accountId: account.id,
      name: 'Ann Lee',
      title: 'Purchasing Manager',
      emails: [{
        address: 'ann.lee@merge-example.com',
        verifyStatus: 'smtp_valid',
        verifiedAt: '2026-12-20T00:00:00.000Z',
      }],
      sourceUrl: 'https://merge-example.com/team',
    })
    assert.equal(first.emails[0].verifyStatus, 'smtp_valid')
    assert.equal(first.emails[0].verifiedAt, '2026-12-20T00:00:00.000Z')

    // 第二次：换一条采集路径重收割，只给地址，不带任何验证字段
    const second = await service.upsertContact({
      accountId: account.id,
      name: 'Ann Lee',
      title: 'Purchasing Manager',
      emails: ['ann.lee@merge-example.com'],
      sourceUrl: 'https://merge-example.com/contact',
    })
    assert.equal(second.emails.length, 1, '同一个地址不该被并成两条')
    assert.equal(second.emails[0].verifyStatus, 'smtp_valid', '没带验证结论就不该改它')
    assert.equal(second.emails[0].verifiedAt, '2026-12-20T00:00:00.000Z', '验证时间同样要留住')

    // 第三次：显式给出新结论，应当覆盖
    const third = await service.upsertContact({
      accountId: account.id,
      name: 'Ann Lee',
      title: 'Purchasing Manager',
      emails: [{ address: 'ann.lee@merge-example.com', verifyStatus: 'hard_bounce' }],
      sourceUrl: 'https://merge-example.com/contact',
    })
    assert.equal(third.emails[0].verifyStatus, 'hard_bounce', '显式结论要能覆盖')
    assert.ok(third.emails[0].deadAt, '判死的地址要记退信时间')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('邮箱状态：新邮箱才补默认值，别让空状态混进质量评估', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trade-lead-emaildefault-'))
  try {
    const service = new TradeLeadService(config)
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const batch = await service.createBatch({
      name: '邮箱默认值测试批', country: '越南', hsCodes: ['85235111'],
    })
    await service.importRows(batch.id, [{ name: 'Default Co', domain: 'default-example.com' }])
    const account = Object.values((await service.state()).accounts)[0]

    const contact = await service.upsertContact({
      accountId: account.id,
      name: 'Bob Chan',
      title: 'Purchasing Manager',
      emails: ['bob.chan@default-example.com'],
      sourceUrl: 'https://default-example.com/team',
    })
    assert.equal(contact.emails[0].verifyStatus, 'unverified', '新邮箱要显式标未验证')
    assert.equal(contact.emails[0].verifiedAt, null, '新邮箱没有验证时间')
    assert.equal(contact.emails[0].type, 'personal', '类型判定要用带域名的地址')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------- 报告 ----------
const failed = results.filter(([status]) => status === 'fail')
for (const [status, name, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${name}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
