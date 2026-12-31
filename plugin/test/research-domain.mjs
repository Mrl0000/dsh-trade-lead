// 域名候选与身份判定的回归测试。
// 数据来自实测：SYNNEX FPT、SPRING、LG、MABUCHI 等真实公司名与页面片段。
import assert from 'node:assert/strict'

import {
  COUNTRY_WORDS,
  DOMAIN_VERDICTS,
  DOMAIN_ATTEMPT_KINDS,
  GENERIC_WORDS,
  PLACE_WORDS,
  classifyDomainAttempt,
  generateDomainCandidates,
  judgeDomainIdentity,
  summarizeDomainAttempts,
} from '../lib/research/domain.js'

const results = []
const test = (label, fn) => {
  try { fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

// 填充正文用的中性文字，不含任何特征词，避免干扰命中计数。
const FILL = 'Chúng tôi cung cấp và phân phối thiết bị cho khách hàng trong nước. '
const pad = (text, times = 4) => `${text} ${FILL.repeat(times)}`
const BODY = pad('Đơn vị phân phối chính thức.')

// ===========================================================================
// 一、导出与词表
// ===========================================================================

test('导出的四级结论顺序固定', () => {
  assert.deepEqual(DOMAIN_VERDICTS, ['confirmed', 'likely', 'related_entity', 'none'])
})

test('词表覆盖题目要求的最低集合', () => {
  for (const word of ['company', 'limited', 'liability', 'joint', 'stock', 'corporation', 'co', 'ltd', 'inc', 'jsc', 'tnhh', 'cp', 'vina', 'group', 'holdings', 'technology', 'electronics', 'manufacturing', 'trading', 'service', 'solution']) {
    assert.ok(GENERIC_WORDS.has(word), `通用词缺 ${word}`)
  }
  for (const word of ['vietnam', 'hanoi', 'hcmc', 'saigon', 'danang', 'bacninh', 'haiphong', 'cantho', 'binhduong', 'dongnai']) {
    assert.ok(PLACE_WORDS.has(word), `地理词缺 ${word}`)
  }
  for (const word of ['japan', 'korea', 'china', 'taiwan', 'america', 'usa', 'germany', 'poland', 'colombia', 'singapore', 'thailand', 'malaysia', 'indonesia']) {
    assert.ok(COUNTRY_WORDS.has(word), `国家词缺 ${word}`)
  }
  assert.ok(PLACE_WORDS.has('hochiminh'), '多词地名应折成 hochiminh')
})

// ===========================================================================
// 二、候选域名生成
// ===========================================================================

const SYNEX_INPUT = {
  companyName: 'SYNNEX FPT DISTRIBUTION COMPANY LIMITED',
  huisiSite: 'synnexfpt.com',
  aliases: ['Synnex FPT'],
  emailDomains: ['fpt.com.vn'],
  googleHits: [{ domain: 'synnex.com', url: 'https://synnex.com', title: 'Synnex Corporation' }],
}

test('实测案例：邮箱域名排第一位且为 tier 1', () => {
  const out = generateDomainCandidates(SYNEX_INPUT)
  assert.equal(out.candidates[0].domain, 'fpt.com.vn')
  assert.equal(out.candidates[0].tier, 1)
  assert.equal(out.candidates[0].reason, 'email_domain')
  assert.equal(out.candidates[0].proxyUrl, 'https://fpt.com.vn')
})

test('实测案例：特征词保留品牌词，剔除通用词', () => {
  const out = generateDomainCandidates(SYNEX_INPUT)
  assert.ok(out.featureWords.includes('synnex'), '应含 synnex')
  assert.ok(out.featureWords.includes('fpt'), '应含 fpt')
  assert.ok(!out.featureWords.includes('company'), '不应含 company')
  assert.ok(!out.featureWords.includes('limited'), '不应含 limited')
})

test('候选按 tier 升序，域名不重复', () => {
  const out = generateDomainCandidates(SYNEX_INPUT)
  const tiers = out.candidates.map((item) => item.tier)
  assert.deepEqual(tiers, [...tiers].sort((a, b) => a - b), 'tier 应升序')
  const domains = out.candidates.map((item) => item.domain)
  assert.equal(new Set(domains).size, domains.length, '域名应去重')
  assert.equal(out.candidates.filter((item) => item.domain === 'synnexfpt.com').length, 1)
})

test('SERP 标题含完整公司名记为 tier 3', () => {
  const out = generateDomainCandidates({
    companyName: 'MABUCHI MOTOR DANANG LIMITED',
    googleHits: [
      { domain: 'mabuchi-motor.com', url: 'https://mabuchi-motor.com', title: 'Mabuchi Motor Danang Limited official' },
      { domain: 'mabuchi.co.jp', url: 'https://mabuchi.co.jp', title: 'Mabuchi Motor Corporation' },
    ],
  })
  const exact = out.candidates.find((item) => item.domain === 'mabuchi-motor.com')
  assert.ok(exact, '应保留 serp 命中域名')
  assert.equal(exact.tier, 3)
  assert.equal(exact.reason, 'serp_exact')
  const feature = out.candidates.find((item) => item.domain === 'mabuchi.co.jp')
  assert.equal(feature.tier, 4)
  assert.equal(feature.reason, 'serp_feature')
})

test('无外部线索时按公司名前两词拼接三个后缀', () => {
  const out = generateDomainCandidates({ companyName: 'SPRING PERMANENT COMPUTER JOINT STOCK COMPANY' })
  assert.deepEqual(out.featureWords, ['spring', 'permanent'])
  const guessed = out.candidates.map((item) => item.domain)
  assert.deepEqual(guessed, ['springpermanent.com', 'springpermanent.com.vn', 'springpermanent.vn'])
  for (const item of out.candidates) {
    assert.equal(item.tier, 5)
    assert.equal(item.reason, 'pattern_guess')
  }
})

test('业务描述词不进特征词，否则两个词的命中会被凑成确认级', () => {
  const out = generateDomainCandidates({ companyName: 'PW VIETNAM SOFTWARE & SERVICE COMPANY LIMITED' })
  assert.deepEqual(out.featureWords, ['pw'])
  assert.ok(out.placeWords.includes('vietnam'))

  const synnex = generateDomainCandidates({ companyName: 'SYNNEX FPT DISTRIBUTION COMPANY LIMITED' })
  assert.deepEqual(synnex.featureWords, ['synnex', 'fpt'])
})

test('地理词单独收集，不进特征词', () => {
  const out = generateDomainCandidates({ companyName: 'LG ELECTRONICS VIETNAM HAI PHONG CO.,LTD' })
  assert.ok(out.placeWords.includes('vietnam'), 'vietnam 应进地理词')
  assert.ok(out.placeWords.includes('haiphong'), 'hai phong 应合成 haiphong 进地理词')
  assert.ok(!out.featureWords.includes('vietnam'))
  assert.ok(!out.featureWords.includes('electronics'), 'electronics 是通用词')
})

test('重复传入同一域名只出现一次', () => {
  const out = generateDomainCandidates({
    companyName: 'SYNNEX FPT DISTRIBUTION COMPANY LIMITED',
    huisiSite: 'synnexfpt.com',
    emailDomains: ['fpt.com.vn', 'FPT.com.vn', 'www.fpt.com.vn/contact'],
    googleHits: [{ domain: 'fpt.com.vn', url: 'https://fpt.com.vn', title: 'FPT' }],
  })
  assert.equal(out.candidates.filter((item) => item.domain === 'fpt.com.vn').length, 1)
  assert.equal(out.candidates.filter((item) => item.domain === 'synnexfpt.com').length, 1)
  assert.equal(out.candidates[0].reason, 'email_domain', '同域保留 tier 最小的原因')
})

test('非法 huisiSite 被丢弃，不产生候选', () => {
  const out = generateDomainCandidates({ companyName: 'ABC', huisiSite: 'not a domain' })
  assert.equal(out.candidates.filter((item) => item.reason === 'huisi_site').length, 0)
  assert.ok(out.candidates.every((item) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(item.domain)))
})

test('companyName 非字符串或空时抛错', () => {
  assert.throws(() => generateDomainCandidates({ companyName: '' }), /companyName/)
  assert.throws(() => generateDomainCandidates({ companyName: '   ' }), /companyName/)
  assert.throws(() => generateDomainCandidates({ companyName: 123 }), /companyName/)
  assert.throws(() => generateDomainCandidates({}), /companyName/)
})

// ===========================================================================
// 三、身份判定：否决与边界
// ===========================================================================

test('抓取失败时直接给 none', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'spring.io',
    companyName: 'SPRING PERMANENT COMPUTER JOINT STOCK COMPANY',
    page: { url: 'https://spring.io', title: '', bodyText: '', fetched: false },
  })
  assert.equal(out.verdict, 'none')
  assert.equal(out.basis, '页面抓取失败，不能判定')
})

test('正文过短时最高只给 likely', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'vietnam.com',
    companyName: 'VIETNAM COMPUTER COMPANY LIMITED',
    featureWords: ['vietnam', 'computer'],
    placeWords: ['vietnam'],
    page: { url: 'https://vietnam.com', title: 'Vietnam computer', bodyText: 'Welcome', fetched: true },
  })
  assert.equal(out.pageEmpty, true)
  assert.notEqual(out.verdict, 'confirmed')
  assert.equal(out.signals.bodyLength, 7)
})

test('实测反例 SPRING：Java 框架站不能判 confirmed', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'spring.io',
    companyName: 'SPRING PERMANENT COMPUTER JOINT STOCK COMPANY',
    featureWords: ['spring', 'permanent', 'computer'],
    placeWords: [],
    page: {
      url: 'https://spring.io',
      title: 'Spring | Home',
      bodyText: pad('Spring makes programming Java quicker, easier, and safer for everybody. Spring Boot and Spring Framework power millions of applications.'),
      fetched: true,
    },
  })
  assert.notEqual(out.verdict, 'confirmed')
  assert.ok(['none', 'likely'].includes(out.verdict), `实际为 ${out.verdict}`)
  assert.equal(out.signals.bodyHitCount, 1)
})

test('词边界：FTP 不能算命中 FPT', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'fpt.com.vn',
    companyName: 'FPT TELECOM',
    featureWords: ['fpt'],
    placeWords: ['vietnam'],
    page: {
      url: 'https://fpt.com.vn',
      title: 'Tin tức',
      bodyText: pad('FTP server FTP client FTP upload download.'),
      fetched: true,
    },
  })
  assert.equal(out.signals.bodyHitCount, 0)
  assert.notEqual(out.verdict, 'confirmed')
})

test('带连字符的特征词按词边界匹配', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'frontiersys.com',
    companyName: 'FRONTIER SYS VIETNAM',
    featureWords: ['frontier-sys'],
    placeWords: ['vietnam'],
    page: {
      url: 'https://frontiersys.com',
      title: 'Trang chủ',
      bodyText: pad('FRONTIER SYS là nhà phân phối.'),
      fetched: true,
    },
  })
  assert.equal(out.signals.bodyHitCount, 1)
})

test('单个长特征词命中不给 confirmed', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'vietnamese.com',
    companyName: 'VIETNAM COMPUTER COMPANY LIMITED',
    featureWords: ['vietnam'],
    placeWords: [],
    page: {
      url: 'https://vietnamese.com',
      title: 'Trang chủ',
      bodyText: pad('VIETNAM là thị trường chính.'),
      fetched: true,
    },
  })
  assert.equal(out.signals.bodyHitCount, 1)
  assert.notEqual(out.verdict, 'confirmed')
})

test('有序拼接能撑起确认级', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'synnexfpt.com',
    companyName: 'SYNNEX FPT DISTRIBUTION COMPANY LIMITED',
    featureWords: ['synnex', 'fpt'],
    placeWords: ['vietnam'],
    page: {
      url: 'https://synnexfpt.com',
      title: 'Trang chủ',
      bodyText: pad('Chúng tôi là SYNNEX FPT tại Việt Nam, nhà phân phối thiết bị lưu trữ. SYNNEX và FPT cùng cung cấp giải pháp CNTT.'),
      fetched: true,
    },
  })
  assert.equal(out.signals.concatenationMatch, true)
  assert.equal(out.verdict, 'confirmed')
  assert.equal(out.signals.bodyHitCount, 2)
})

test('拼接命中但正文零命中只能给 likely', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'luxshareict.com',
    companyName: 'LUXSHARE ICT VIETNAM COMPANY LIMITED',
    featureWords: ['luxshare', 'ict'],
    placeWords: ['vietnam'],
    page: {
      url: 'https://luxshareict.com',
      title: 'luxshareict.com for sale | Spaceship.com',
      bodyText: pad('This premium domain is available. Make an offer today and our broker will reply within one business day.'),
      fetched: true,
    },
  })
  assert.equal(out.signals.concatenationMatch, true)
  assert.equal(out.signals.parked, true)
  assert.equal(out.verdict, 'none')
})

test('拼接命中但正文只命中一个词，只能给 likely', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'powerlogics.com',
    companyName: 'POWER LOGICS VINA CO.,LTD.',
    featureWords: ['power', 'logics'],
    placeWords: [],
    page: {
      url: 'https://www.powerlogics.com/',
      finalUrl: 'https://www.powerlogics.com/',
      title: 'PowerLogics, Inc. | Ensure Power Reliability Today',
      bodyText: pad('PowerLogics, Inc. provides UPS systems, batteries and surge protection in the United States. '
        + 'Our team supports data centres across the country with reliable power equipment and service contracts.'),
      fetched: true,
    },
  })
  assert.equal(out.signals.concatenationMatch, true)
  assert.equal(out.verdict, 'likely')
  assert.ok(out.basis.includes('另一家法人'), out.basis)
})

test('正文为空不给任何结论', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'futureinnovation.com',
    companyName: 'FUTURE INNOVATION VIETNAM COMPANY LIMITED',
    featureWords: ['future', 'innovation'],
    placeWords: ['vietnam'],
    page: { url: 'https://futureinnovation.com', title: 'FUTUREINNOVATION', bodyText: '', fetched: true },
  })
  assert.equal(out.verdict, 'none')
  assert.equal(out.signals.concatenationMatch, true)
})

test('落地域名不同判 none，防止转址页冒充官网', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'kienan.com',
    companyName: 'KIEN AN COMPUTER COMPANY LIMITED',
    featureWords: ['kien', 'an'],
    placeWords: [],
    page: {
      url: 'https://kienan.com',
      finalUrl: 'https://www.linkedin.com/in/contentstrategist',
      title: 'Content Strategist - LinkedIn',
      bodyText: pad('KIEN AN là nhà cung cấp máy tính. KIEN AN phục vụ khách hàng toàn quốc.'),
      fetched: true,
    },
  })
  assert.equal(out.signals.offDomainRedirect, true)
  assert.equal(out.verdict, 'none')
})

test('www 与二级后缀不算落地域名不同', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'synnexfpt.com',
    companyName: 'SYNNEX FPT DISTRIBUTION COMPANY LIMITED',
    featureWords: ['synnex', 'fpt'],
    placeWords: ['vietnam'],
    page: {
      url: 'https://synnexfpt.com',
      finalUrl: 'https://www.synnexfpt.com/vi/trang-chu',
      title: 'SYNNEX FPT',
      bodyText: pad('SYNNEX FPT là nhà phân phối CNTT hàng đầu Việt Nam, cung cấp SYNNEX và FPT.'),
      fetched: true,
    },
  })
  assert.equal(out.signals.offDomainRedirect, false)
  assert.equal(out.verdict, 'confirmed')
})

test('长词加简称同时出现才给 confirmed', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'konicaminolta.com.vn',
    companyName: 'KONICA MINOLTA VIETNAM COMPANY LIMITED',
    featureWords: ['konicaminolta'],
    aliases: ['KONICA MINOLTA'],
    placeWords: ['vietnam'],
    page: {
      url: 'https://konicaminolta.com.vn',
      title: 'Trang chủ',
      bodyText: pad('KONICAMINOLTA là thương hiệu toàn cầu.'),
      fetched: true,
    },
  })
  assert.equal(out.verdict, 'confirmed')
  assert.ok(out.basis.includes('简称'), 'basis 应说明简称参与判定')
})

// ===========================================================================
// 四、身份判定：实测正例与关联企业
// ===========================================================================

test('实测正例 LG：全球站带越南地理词，短品牌词仍只给 likely', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'lg.com',
    companyName: 'LG ELECTRONICS VIETNAM HAI PHONG CO.,LTD',
    featureWords: ['lg'],
    placeWords: ['vietnam', 'haiphong'],
    page: {
      url: 'https://www.lg.com/vn',
      title: 'LG Electronics',
      bodyText: pad('LG Electronics Vietnam Hai Phong LG Electronics cung cấp thiết bị điện tử. LG Electronics Japan và LG Electronics USA cũng có mặt.'),
      fetched: true,
    },
  })
  assert.equal(out.signals.labelHasFeature, true)
  assert.equal(out.verdict, 'likely', '两个字符的品牌词不能单凭自身命中确认归属')
  assert.ok(out.basis.includes('字符'), out.basis)
})

test('实测反例 LG：lg.com.vn 是插座店，短品牌词不判 confirmed', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'lg.com.vn',
    companyName: 'LG ELECTRONICS VIETNAM HAI PHONG CO.,LTD',
    featureWords: ['lg'],
    placeWords: ['vietnam', 'haiphong'],
    page: {
      url: 'https://lg.com.vn',
      finalUrl: 'https://lg.com.vn/',
      title: 'LG Technology: ổ cắm, công tắc điện, ổ cắm thanh ray',
      bodyText: pad('LG Technology chuyên ổ cắm, công tắc điện tại Việt Nam. Sản phẩm LG Technology chính hãng, giao hàng toàn quốc.'),
      fetched: true,
    },
  })
  assert.equal(out.verdict, 'likely')
})

test('四个字符以上的短品牌词加地理词才给 confirmed', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'sony.com.vn',
    companyName: 'SONY ELECTRONICS VIETNAM COMPANY LIMITED',
    featureWords: ['sony'],
    placeWords: ['vietnam'],
    page: {
      url: 'https://sony.com.vn',
      title: 'Sony Việt Nam',
      bodyText: pad('Sony Electronics Việt Nam cung cấp TV, tai nghe và máy ảnh Sony chính hãng.'),
      fetched: true,
    },
  })
  assert.equal(out.verdict, 'confirmed')
  assert.equal(out.signals.labelHasFeature, true)
})

test('countryMismatch 只写进 signals，不参与判定', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'daiwa.com',
    companyName: 'DAIWA VIETNAM LIMITED',
    featureWords: ['daiwa'],
    placeWords: ['vietnam'],
    page: {
      url: 'https://daiwa.com',
      title: 'Daiwa global',
      bodyText: pad('DAIWA is a manufacturer in JAPAN with offices in GERMANY and USA.'),
      fetched: true,
    },
  })
  assert.equal(out.signals.countryMismatch, true)
  assert.equal(out.verdict, 'likely', '国家不同不应把结论改成 none')
})

test('实测关联企业 MABUCHI：母公司全球站判 related_entity', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'mabuchi-motor.com',
    companyName: 'MABUCHI MOTOR DANANG LIMITED',
    featureWords: ['mabuchi', 'motor'],
    placeWords: ['danang'],
    page: {
      url: 'https://www.mabuchi-motor.com',
      title: 'Mabuchi Motor Co., Ltd. - Global',
      bodyText: pad('MABUCHI MOTOR is a global manufacturer of small motors. MABUCHI MOTOR DANANG is one of our production bases.'),
      fetched: true,
    },
  })
  assert.equal(out.verdict, 'related_entity')
  assert.ok(out.signals.bodyHitCount >= 2)
  assert.equal(out.signals.titleHasCompany, false)
})

test('正文命中两个特征词判 confirmed', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'fpt.com.vn',
    companyName: 'SYNNEX FPT DISTRIBUTION COMPANY LIMITED',
    featureWords: ['synnex', 'fpt', 'distribution'],
    placeWords: ['vietnam'],
    page: {
      url: 'https://fpt.com.vn',
      title: 'FPT',
      bodyText: pad('SYNNEX FPT là nhà phân phối của SYNNEX. FPT Distribution Vietnam.'),
      fetched: true,
    },
  })
  assert.equal(out.verdict, 'confirmed')
  assert.ok(out.signals.bodyHitCount >= 2)
  assert.equal(out.pageEmpty, false)
})

test('页面无有效证据判 none', () => {
  const out = judgeDomainIdentity({
    candidateDomain: 'qmhcharity.org.hk',
    companyName: 'SPRING PERMANENT COMPUTER JOINT STOCK COMPANY',
    featureWords: ['spring', 'permanent', 'computer'],
    placeWords: [],
    page: {
      url: 'https://qmhcharity.org.hk',
      title: 'Charity home',
      bodyText: pad('Chúng tôi là tổ chức từ thiện.'),
      fetched: true,
    },
  })
  assert.equal(out.verdict, 'none')
  assert.equal(out.signals.bodyHitCount, 0)
})

// ===========================================================================
// 五、结构词与业务词不能凑成确认级
// ===========================================================================

test('实测反例 OMRON：分公司名的 in、city 不进特征词', () => {
  const out = generateDomainCandidates({
    companyName: 'BRANCH OF OMRON VIETNAM COMPANY LIMITED IN HO CHI MINH CITY',
  })
  assert.deepEqual(out.featureWords, ['omron'])
  assert.ok(out.placeWords.includes('hochiminh'))
  assert.ok(out.placeWords.includes('vietnam'))
})

test('实测反例 OMRON：贸易数据站命中 in 与 city 不判 confirmed', () => {
  // tradeimex.in 是印度贸易数据商，页面上 branch、in、city 到处都是。
  const out = judgeDomainIdentity({
    candidateDomain: 'tradeimex.in',
    companyName: 'BRANCH OF OMRON VIETNAM COMPANY LIMITED IN HO CHI MINH CITY',
    page: {
      url: 'https://www.tradeimex.in/',
      finalUrl: 'https://www.tradeimex.in/',
      title: 'Global Import Export Trade Data Provider of 100+ Countries',
      bodyText: pad(
        'Import export data of 100+ countries. Find buyers and suppliers in every city. '
        + 'Our branch level records cover Vietnam and other markets, in English.',
      ),
      fetched: true,
    },
  })
  assert.equal(out.signals.bodyHitCount, 0, '结构词不该算命中')
  assert.equal(out.verdict, 'none')
})

test('业务词两两命中不给 confirmed', () => {
  // PANASONIC SYSTEM NETWORKS 若把 system 与 networks 当特征词，
  // 任何电子业页面都能凑够两个命中。
  const plan = generateDomainCandidates({ companyName: 'PANASONIC SYSTEM NETWORKS VIETNAM CO.,LTD.' })
  assert.deepEqual(plan.featureWords, ['panasonic'])
  const out = judgeDomainIdentity({
    candidateDomain: 'panasonic.com',
    companyName: 'PANASONIC SYSTEM NETWORKS VIETNAM CO.,LTD.',
    featureWords: ['panasonic'],
    placeWords: ['vietnam'],
    page: {
      url: 'https://panasonic.com',
      title: 'Panasonic global',
      bodyText: pad('Panasonic sells electronic components and network systems worldwide.'),
      fetched: true,
    },
  })
  assert.equal(out.verdict, 'likely', '单个长词无简称佐证不能确认')
})

// ===========================================================================
// 五、抓取结果分类（34 号文 A 组）
//
// 这一段只测记录层：抓取发生了什么，不参与 verdict。分类改了不影响任何判定。
// 断言里的数字全来自 2026-12-31 实测的全库 143 个候选。
// ===========================================================================

test('A1 两个函数都是具名导出', () => {
  assert.equal(typeof classifyDomainAttempt, 'function')
  assert.equal(typeof summarizeDomainAttempts, 'function')
  assert.deepEqual(
    DOMAIN_ATTEMPT_KINDS,
    ['dns_failed', 'dns_retry', 'network_failed', 'blocked', 'js_shell', 'content', 'other'],
    '类名顺序固定，汇总文案按它拼',
  )
})

test('A2 200 且有正文判 content', () => {
  assert.equal(classifyDomainAttempt({ fetched: true, pageStatus: 200, bodyLength: 112 }), 'content')
})

test('A3 200 且正文 0 判 js_shell', () => {
  // fetched 判的是 html.length > 0，不是 bodyText.length > 0。
  // JS 跳转壳的 HTML 有内容，所以 fetched 是 true，而正文是 0。
  assert.equal(classifyDomainAttempt({ fetched: true, pageStatus: 200, bodyLength: 0 }), 'js_shell')
})

test('A4 403 且有正文判 blocked 而不是 content', () => {
  // 顺序判据。全库 12 个 403 候选正文长度 16 到 778，全部非空；
  // 先判「正文非空」就会把它们归成 content，正好吃掉最需要区分的一类。
  assert.equal(classifyDomainAttempt({ fetched: false, pageStatus: 403, bodyLength: 212 }), 'blocked')
})

test('A5 状态 0 且错误原文是 DNS 失败判 dns_failed', () => {
  assert.equal(
    classifyDomainAttempt({ fetched: false, pageStatus: 0, pageError: '域名解析失败：acme.vn（ENOTFOUND）' }),
    'dns_failed',
  )
})

test('A15 EAI_AGAIN 单列 dns_retry，不与 ENOTFOUND 混为一类', () => {
  // 两者下一步动作相反：ENOTFOUND 是域名真不存在，该换候选；
  // EAI_AGAIN 是解析服务器临时答不上来，该重跑一次。
  // 实测全库 30 个解析失败的候选里 28 个 ENOTFOUND、2 个 EAI_AGAIN
  // （A00021 的 wistroninfocomm.com、A00057 的 omron.vn）。
  assert.equal(
    classifyDomainAttempt({ fetched: false, pageStatus: 0, pageError: '域名解析失败：wistroninfocomm.com（EAI_AGAIN）' }),
    'dns_retry',
  )
  assert.equal(
    classifyDomainAttempt({ fetched: false, pageStatus: 0, pageError: '域名解析失败：acme.vn（ENOTFOUND）' }),
    'dns_failed',
    'ENOTFOUND 仍归 dns_failed',
  )
})

test('A16 dns_retry 在汇总里排 dns_failed 之后、连接失败之前', () => {
  const out = summarizeDomainAttempts([
    { fetched: false, pageStatus: 0, bodyLength: 0, pageError: '网络错误：fetch failed' },
    { fetched: false, pageStatus: 0, bodyLength: 0, pageError: '域名解析失败：a.vn（EAI_AGAIN）' },
    { fetched: false, pageStatus: 0, bodyLength: 0, pageError: '域名解析失败：b.vn（ENOTFOUND）' },
  ])
  assert.deepEqual(out.counts, { dns_failed: 1, dns_retry: 1, network_failed: 1 })
  assert.equal(out.text, '3 个候选：1 个域名解析失败、1 个域名解析临时失败、1 个连接失败')
})

test('A6 状态 0 且错误原文是网络错误判 network_failed', () => {
  assert.equal(
    classifyDomainAttempt({ fetched: false, pageStatus: 0, pageError: '网络错误：fetch failed' }),
    'network_failed',
  )
})

test('A7 状态 0 且无错误原文判 network_failed，不抛错', () => {
  assert.equal(classifyDomainAttempt({ fetched: false, pageStatus: 0 }), 'network_failed')
})

test('A8 pageStatus 为 null 时按状态 0 处理', () => {
  assert.equal(
    classifyDomainAttempt({ fetched: false, pageStatus: null, pageError: '超时 15000ms' }),
    'network_failed',
  )
})

test('A9 入参为空对象或 undefined 时不抛错', () => {
  // 「没有任何抓取信息」的合理默认是没抓到，不是「抓到了但不可用」。
  assert.equal(classifyDomainAttempt({}), 'network_failed')
  assert.equal(classifyDomainAttempt(undefined), 'network_failed')
})

test('A10 状态码 500 也算 blocked，不只认 403', () => {
  assert.equal(classifyDomainAttempt({ fetched: false, pageStatus: 500, bodyLength: 20 }), 'blocked')
})

test('A11 汇总文案的类名顺序固定，与数量无关', () => {
  const out = summarizeDomainAttempts([
    { fetched: true, pageStatus: 200, bodyLength: 40 },
    { fetched: true, pageStatus: 200, bodyLength: 40 },
    { fetched: false, pageStatus: 403, bodyLength: 20 },
  ])
  assert.equal(out.text, '3 个候选：1 个服务器拒绝（HTTP 403）、2 个抓到正文但判定不成立')
  // blocked 排在 content 之前，尽管它的数量更少。
  assert.ok(out.text.indexOf('服务器拒绝') < out.text.indexOf('抓到正文'))
})

test('A12 counts 只放非零的键', () => {
  const out = summarizeDomainAttempts([
    { fetched: true, pageStatus: 200, bodyLength: 40 },
    { fetched: true, pageStatus: 200, bodyLength: 40 },
    { fetched: true, pageStatus: 200, bodyLength: 40 },
  ])
  assert.deepEqual(out.counts, { content: 3 })
  assert.equal('blocked' in out.counts, false, '零值键不该写进去')
})

test('A13 空数组返回 0 个候选，不抛错', () => {
  // 这个形状不会写进库（attempts 必非空），但要能安全调用。
  const out = summarizeDomainAttempts([])
  assert.deepEqual(out.counts, {})
  assert.equal(out.text, '0 个候选：')
})

test('A14 A00049 的真实四候选能复现出三类', () => {
  // 四个候选的 fetched / pageStatus / bodyLength 用的是库里原值。
  const out = summarizeDomainAttempts([
    { fetched: false, pageStatus: 403, bodyLength: 34 },
    { fetched: true, pageStatus: 200, bodyLength: 19408 },
    { fetched: false, pageStatus: 0, bodyLength: 0 },
    { fetched: false, pageStatus: 0, bodyLength: 0 },
  ])
  assert.deepEqual(out.counts, { network_failed: 2, blocked: 1, content: 1 })
  assert.ok(out.text.includes('连接失败'))
  assert.ok(out.text.includes('服务器拒绝'))
  assert.ok(out.text.includes('抓到正文'))
})

// ---------- 报告 ----------
const failed = results.filter(([status]) => status === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
const passed = results.length - failed.length
console.log(`\n通过 ${passed} / 失败 ${failed.length}`)
if (failed.length > 0) process.exitCode = 1
