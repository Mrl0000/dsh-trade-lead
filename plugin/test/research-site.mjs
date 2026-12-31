// site.js 的回归测试。
// 全部用内联 HTML 字符串，不读外部文件，不发网络请求。
import assert from 'node:assert/strict'

import {
  EMAIL_BLOCKLIST,
  PERSONAL_EMAIL_DOMAINS,
  FREE_MAIL_BRANDS,
  isPersonalEmailDomain,
  CONTACT_PATH_HINTS,
  NEGATIVE_PATH_HINTS,
  COUNTRY_TLD,
  extractAboutText,
  extractContacts,
  extractSerpEmails,
  parseSerp,
  rankContactPages,
  stripHtml,
} from '../lib/research/site.js'

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (e) {
    results.push(['fail', label, e.message])
  }
}

// ===========================================================================
// 一、导出常量
// ===========================================================================

await test('EMAIL_BLOCKLIST 是 Set，含 noreply 与 mailer-daemon', () => {
  assert.ok(EMAIL_BLOCKLIST instanceof Set)
  assert.ok(EMAIL_BLOCKLIST.has('noreply'))
  assert.ok(EMAIL_BLOCKLIST.has('mailer-daemon'))
  assert.ok(EMAIL_BLOCKLIST.has('postmaster'))
})

await test('PERSONAL_EMAIL_DOMAINS 是 Set，含 gmail.com 与 yahoo.com', () => {
  assert.ok(PERSONAL_EMAIL_DOMAINS instanceof Set)
  assert.ok(PERSONAL_EMAIL_DOMAINS.has('gmail.com'))
  assert.ok(PERSONAL_EMAIL_DOMAINS.has('yahoo.com'))
  assert.equal(PERSONAL_EMAIL_DOMAINS.size, 6)
})

await test('免费邮箱判定覆盖国别后缀与别名，不误伤公司域', () => {
  // 精确表只能剔掉 gmail.com 这一类。实测候选里还有 yahoo.co.in、yahoo.it、
  // yahoo.fr、rocketmail.com、freemail.hu、virgilio.it、bredband.net、bluemail.ch，
  // 都是同一性质，都得剔。
  for (const domain of [
    'gmail.com', 'outlook.com', 'icloud.com', 'protonmail.com',
    'yahoo.co.in', 'yahoo.it', 'yahoo.fr', 'rocketmail.com',
    'freemail.hu', 'virgilio.it', 'bredband.net', 'bluemail.ch',
  ]) {
    assert.equal(isPersonalEmailDomain(domain), true, `${domain} 应判为私人邮箱`)
  }
  // 按整段相等匹配。公司域名里含这些词不算：live.com 是邮箱，livein.vn 不是。
  for (const domain of [
    'panasonic.com', 'tetrapak.com', 'maytinhlanhdung.com',
    'livein.vn', 'acme-yahoo.com', 'gmxsolutions.com', 'yahoo-inc.co.jp',
  ]) {
    assert.equal(isPersonalEmailDomain(domain), false, `${domain} 不应判为私人邮箱`)
  }
})

await test('免费邮箱判定容忍大小写与空白，空值不抛错', () => {
  assert.equal(isPersonalEmailDomain('  Gmail.COM '), true)
  assert.equal(isPersonalEmailDomain(''), false)
  assert.equal(isPersonalEmailDomain(null), false)
  assert.equal(isPersonalEmailDomain(undefined), false)
  assert.ok(FREE_MAIL_BRANDS.has('gmail'))
})

await test('联系页提示词与后缀白名单结构正确', () => {
  assert.ok(Array.isArray(CONTACT_PATH_HINTS))
  assert.ok(Array.isArray(NEGATIVE_PATH_HINTS))
  assert.ok(CONTACT_PATH_HINTS.includes('lien-he'))
  assert.ok(CONTACT_PATH_HINTS.includes('liên hệ'))
  assert.ok(NEGATIVE_PATH_HINTS.includes('tuyen-dung'))
  assert.ok(COUNTRY_TLD instanceof Set)
  assert.ok(COUNTRY_TLD.has('.vn'))
  assert.ok(COUNTRY_TLD.has('.com.vn'))
  assert.ok(COUNTRY_TLD.has('.edu'))
})

// ===========================================================================
// 二、邮箱
// ===========================================================================

await test('mailto 链接抽出，且不带 ?subject= 参数', () => {
  const r = extractContacts('<a href="mailto:info@fpt.com.vn?subject=Hi">写信</a>', {
    domain: 'fpt.com.vn',
  })
  assert.equal(r.emails.length, 1)
  assert.equal(r.emails[0].address, 'info@fpt.com.vn')
  assert.equal(r.emails[0].kind, 'mailto')
})

await test('正文正则兜底抽出邮箱', () => {
  const r = extractContacts('<p>联系我们：sales@fpt.com.vn</p>')
  assert.deepEqual(r.emails.map((e) => e.address), ['sales@fpt.com.vn'])
  assert.equal(r.emails[0].kind, 'text')
})

await test('注释分隔的邮箱能拼回去', () => {
  const r = extractContacts('<span>info<!-- -->@<!-- -->fpt.com.vn</span>')
  assert.deepEqual(r.emails.map((e) => e.address), ['info@fpt.com.vn'])
})

await test('标签隔断的邮箱能拼回去', () => {
  const r = extractContacts('<span>contact</span>@<span>fpt.com.vn</span>')
  assert.deepEqual(r.emails.map((e) => e.address), ['contact@fpt.com.vn'])
})

await test('图片文件名不误判成邮箱', () => {
  const html = '<style>.a { background: url(icon@2x.png) } .b { background: url(a@3x.jpg) }</style>'
  const r = extractContacts(html)
  assert.equal(r.emails.length, 0)
})

await test('黑名单本地段被剔除', () => {
  const html = [
    '<a href="mailto:noreply@fpt.com.vn">a</a>',
    '<a href="mailto:no-reply@fpt.com.vn">b</a>',
    '<a href="mailto:mailer-daemon@fpt.com.vn">c</a>',
    '<a href="mailto:postmaster@fpt.com.vn">d</a>',
    '<a href="mailto:test@fpt.com.vn">e</a>',
  ].join('')
  const r = extractContacts(html)
  assert.equal(r.emails.length, 0)
})

await test('后缀白名单：无后缀与非法后缀不抽出，.com.vn 抽出', () => {
  const r = extractContacts('<p>abc@localhost、abc@fpt、contact@abc.com.vn</p>')
  assert.deepEqual(r.emails.map((e) => e.address), ['contact@abc.com.vn'])
})

await test('邮箱去重并统一小写', () => {
  const html = '<p>Info@FPT.com.vn</p><a href="mailto:info@fpt.com.vn">x</a><p>info@FPT.COM.VN</p>'
  const r = extractContacts(html)
  assert.equal(r.emails.length, 1)
  assert.equal(r.emails[0].address, 'info@fpt.com.vn')
})

await test('页脚区域里的邮箱标为页脚来源', () => {
  const html = '<div class="main">a</div><footer><p>hotro@fpt.com.vn</p></footer>'
  const r = extractContacts(html)
  assert.equal(r.emails.length, 1)
  assert.equal(r.emails[0].context, '页脚邮箱')
})

// ===========================================================================
// 三、电话
// ===========================================================================

await test('(024) 3767 5555 抽出，normalized 为纯数字', () => {
  const r = extractContacts('<p>Hà Nội: (024) 3767 5555</p>')
  assert.equal(r.phones.length, 1)
  assert.equal(r.phones[0].value, '(024) 3767 5555')
  assert.equal(r.phones[0].normalized, '02437675555')
  assert.ok(/^\d+$/.test(r.phones[0].normalized))
  assert.equal(r.phones[0].context, '河内电话')
})

await test('024-3767-5555 连字符写法抽出', () => {
  const r = extractContacts('<p>Tel: 024-3767-5555</p>')
  assert.equal(r.phones.length, 1)
  assert.equal(r.phones[0].normalized, '02437675555')
})

await test('+84 24 3767 5555 抽出，前缀规范成 84', () => {
  const r = extractContacts('<p>Head office: +84 24 3767 5555</p>')
  assert.equal(r.phones.length, 1)
  assert.equal(r.phones[0].normalized, '842437675555')
  assert.ok(r.phones[0].normalized.startsWith('84'))
  assert.equal(r.phones[0].context, '总部电话')
})

await test('+84 (0) 24 3767 5555 中间的 0 被去掉', () => {
  const r = extractContacts('<p>Tel +84 (0) 24 3767 5555</p>')
  assert.equal(r.phones.length, 1)
  assert.equal(r.phones[0].normalized, '842437675555')
})

await test('0912345678 手机号抽出', () => {
  const r = extractContacts('<p>Di động: 0912345678</p>')
  assert.equal(r.phones.length, 1)
  assert.equal(r.phones[0].normalized, '0912345678')
  assert.equal(r.phones[0].context, '手机')
})

await test('胡志明区号 028 识别为胡志明电话', () => {
  const r = extractContacts('<p>TP.HCM: 028 3822 1234</p>')
  assert.equal(r.phones.length, 1)
  assert.equal(r.phones[0].context, '胡志明电话')
})

await test('1900 6600 进 hotlines，不进 phones', () => {
  const r = extractContacts('<p>客服热线：1900 6600</p>')
  assert.equal(r.hotlines.length, 1)
  assert.equal(r.hotlines[0].value, '1900 6600')
  assert.equal(r.hotlines[0].context, '客服热线')
  assert.equal(r.phones.length, 0)
})

await test('1800 5858 也进 hotlines', () => {
  const r = extractContacts('<p>1800 5858</p>')
  assert.equal(r.hotlines.length, 1)
  assert.equal(r.phones.length, 0)
})

await test('假号码 0000000000 与 0123456789 不抽出', () => {
  const r = extractContacts('<p>0000000000 / 0123456789</p>')
  assert.equal(r.phones.length, 0)
  assert.equal(r.hotlines.length, 0)
})

await test('长度不足 9 位的数字不抽出', () => {
  const r = extractContacts('<p>Mã số thuế: 0301234</p>')
  assert.equal(r.phones.length, 0)
})

await test('tel: 链接里的号码抽出', () => {
  const r = extractContacts('<a href="tel:+842437675555">call</a>')
  assert.equal(r.phones.length, 1)
  assert.equal(r.phones[0].normalized, '842437675555')
  assert.equal(r.phones[0].context, 'tel 链接')
})

// ===========================================================================
// 四、WhatsApp
// ===========================================================================

await test('wa.me 链接抽出号码', () => {
  const r = extractContacts('<a href="https://wa.me/84912345678">chat</a>')
  assert.equal(r.whatsapp.length, 1)
  assert.equal(r.whatsapp[0].value, '84912345678')
})

await test('api.whatsapp.com/send?phone= 抽出号码', () => {
  const r = extractContacts('<a href="https://api.whatsapp.com/send?phone=84912345679">chat</a>')
  assert.equal(r.whatsapp.length, 1)
  assert.equal(r.whatsapp[0].value, '84912345679')
})

await test('web.whatsapp.com/send?phone= 抽出号码', () => {
  const r = extractContacts('<a href="https://web.whatsapp.com/send?phone=84912345670">chat</a>')
  assert.equal(r.whatsapp.length, 1)
  assert.equal(r.whatsapp[0].value, '84912345670')
})

// ===========================================================================
// 五、领英与社媒
// ===========================================================================

await test('linkedin.com/in 判为个人', () => {
  const r = extractContacts('<a href="https://www.linkedin.com/in/nguyen-van-a">a</a>')
  assert.equal(r.linkedin.length, 1)
  assert.equal(r.linkedin[0].kind, 'person')
  assert.equal(r.linkedin[0].url, 'https://linkedin.com/in/nguyen-van-a')
})

await test('linkedin.com/company 判为公司', () => {
  const r = extractContacts('<a href="http://linkedin.com/company/fpt">a</a>')
  assert.equal(r.linkedin.length, 1)
  assert.equal(r.linkedin[0].kind, 'company')
})

await test('领英 ?trk= 参数切掉，无协议头写法也认', () => {
  const r = extractContacts('<a href="linkedin.com/in/abc?trk=xyz">a</a>')
  assert.equal(r.linkedin.length, 1)
  assert.equal(r.linkedin[0].url, 'https://linkedin.com/in/abc')
  assert.ok(!r.linkedin[0].url.includes('trk'))
})

await test('linkedin.com/feed 与 /school 不抽出', () => {
  const html = '<a href="https://www.linkedin.com/feed/">a</a><a href="https://www.linkedin.com/school/abc">b</a>'
  const r = extractContacts(html)
  assert.equal(r.linkedin.length, 0)
})

await test('facebook 主页抽出，sharer 不抽出', () => {
  const html =
    '<a href="https://www.facebook.com/fpt">a</a>' +
    '<a href="https://www.facebook.com/sharer/sharer.php?u=x">b</a>' +
    '<a href="https://www.facebook.com/dialog/share?x=1">c</a>'
  const r = extractContacts(html)
  assert.equal(r.socials.facebook.length, 1)
  assert.equal(r.socials.facebook[0].handle, 'fpt')
})

await test('zalo.me 抽出号码', () => {
  const r = extractContacts('<a href="https://zalo.me/84912345678">z</a>')
  assert.equal(r.socials.zalo.length, 1)
  assert.equal(r.socials.zalo[0].handle, '84912345678')
})

await test('youtube 频道与 @ 句柄抽出', () => {
  const html = '<a href="https://www.youtube.com/channel/UCabc123">a</a><a href="https://www.youtube.com/@fpt">b</a>'
  const r = extractContacts(html)
  assert.equal(r.socials.youtube.length, 2)
})

await test('twitter 与 x.com 抽出', () => {
  const html = '<a href="https://twitter.com/fpt">a</a><a href="https://x.com/fptvn">b</a>'
  const r = extractContacts(html)
  assert.equal(r.socials.twitter.length, 2)
})

await test('instagram 抽出', () => {
  const r = extractContacts('<a href="https://www.instagram.com/fpt">a</a>')
  assert.equal(r.socials.instagram.length, 1)
})

await test('telegram 账号与邀请链接抽出，share/joinchat 不抽', () => {
  const html =
    '<a href="https://t.me/fptvn">a</a>' +
    '<a href="https://t.me/+AbCdEf123">b</a>' +
    '<a href="https://t.me/share/url?url=x">c</a>' +
    '<a href="https://t.me/joinchat/xxxx">d</a>'
  const r = extractContacts(html)
  assert.equal(r.socials.telegram.length, 2)
  assert.equal(r.socials.telegram[0].handle, 'fptvn')
  assert.equal(r.socials.telegram[0].kind, 'account')
  assert.equal(r.socials.telegram[1].kind, 'invite')
  assert.equal(r.socials.telegram[1].url, 'https://t.me/+AbCdEf123')
})

await test('telegram.me 旧域名归一成 t.me', () => {
  const r = extractContacts('<a href="https://telegram.me/fptvn">a</a>')
  assert.equal(r.socials.telegram.length, 1)
  assert.equal(r.socials.telegram[0].url, 'https://t.me/fptvn')
})

await test('line 官方账号把 R 段与 @ 归一，lin.ee 短链抽出', () => {
  const html =
    '<a href="https://line.me/R/ti/p/~@fpt">a</a>' +
    '<a href="https://line.me/ti/p/@fptvn">b</a>' +
    '<a href="https://lin.ee/abc123">c</a>'
  const r = extractContacts(html)
  assert.equal(r.socials.line.length, 3)
  assert.equal(r.socials.line[0].url, 'https://line.me/R/ti/p/~@fpt')
  assert.equal(r.socials.line[2].url, 'https://lin.ee/abc123')
})

await test('line 的 login 路径不抽', () => {
  const r = extractContacts('<a href="https://line.me/R/ti/p/login">a</a>')
  assert.equal(r.socials.line.length, 0)
})

await test('kakao 频道与开放聊天室用 kind 区分', () => {
  const html =
    '<a href="https://pf.kakao.com/_xabc">a</a>' +
    '<a href="https://open.kakao.com/o/xyz789">b</a>'
  const r = extractContacts(html)
  assert.equal(r.socials.kakao.length, 2)
  assert.equal(r.socials.kakao[0].kind, 'channel')
  assert.equal(r.socials.kakao[1].kind, 'openchat')
  assert.equal(r.socials.kakao[1].url, 'https://open.kakao.com/o/xyz789')
})

await test('wechat 正文标号抽出，无冒号的句子不抽', () => {
  const html = '<p>WeChat: fptvietnam</p><p>微信号：FptVietnam88</p><p>WeChat contact us today</p>'
  const r = extractContacts(html)
  assert.equal(r.socials.wechat.length, 2)
  assert.equal(r.socials.wechat[0].handle, 'fptvietnam')
  assert.equal(r.socials.wechat[0].kind, 'label')
  assert.equal(r.socials.wechat[1].handle, 'FptVietnam88')
})

await test('wechat 二维码中转页抽出 profile', () => {
  const r = extractContacts('<a href="https://u.wechat.com/AbCdEf12345">a</a>')
  assert.equal(r.socials.wechat.length, 1)
  assert.equal(r.socials.wechat[0].url, 'https://u.wechat.com/AbCdEf12345')
  assert.equal(r.socials.wechat[0].kind, 'profile')
})

// ===========================================================================
// 六、联系页链接
// ===========================================================================

await test('联系页 /lien-he 分数不低于 8', () => {
  const r = extractContacts('<a href="/lien-he">Liên hệ</a>', {
    domain: 'fpt.com.vn',
    pageUrl: 'https://fpt.com.vn/',
  })
  assert.equal(r.contactPageLinks.length, 1)
  assert.ok(r.contactPageLinks[0].score >= 8)
  assert.equal(r.contactPageLinks[0].url, 'https://fpt.com.vn/lien-he')
})

await test('招聘页得负分不返回', () => {
  const r = extractContacts('<a href="/tuyen-dung">Tuyển dụng</a>', {
    domain: 'fpt.com.vn',
    pageUrl: 'https://fpt.com.vn/',
  })
  assert.equal(r.contactPageLinks.length, 0)
})

await test('相对路径按 pageUrl 转绝对路径', () => {
  const r = extractContacts('<a href="../lien-he">Liên hệ</a>', {
    domain: 'fpt.com.vn',
    pageUrl: 'https://fpt.com.vn/abc/index.html',
  })
  assert.equal(r.contactPageLinks.length, 1)
  assert.equal(r.contactPageLinks[0].url, 'https://fpt.com.vn/lien-he')
})

await test('异域名链接不返回', () => {
  const html = '<a href="https://other.com/contact">Contact</a>'
  const r = extractContacts(html, { domain: 'fpt.com.vn', pageUrl: 'https://fpt.com.vn/' })
  assert.equal(r.contactPageLinks.length, 0)
})

await test('www 差异算同域', () => {
  const r = extractContacts('<a href="https://www.fpt.com.vn/contact">Contact</a>', {
    domain: 'fpt.com.vn',
    pageUrl: 'https://fpt.com.vn/',
  })
  assert.equal(r.contactPageLinks.length, 1)
})

await test('联系页去重且按分数降序', () => {
  const html = [
    '<a href="/contact">Contact</a>',
    '<a href="/contact">Contact us</a>',
    '<a href="/nha-phan-phoi">Nhà phân phối</a>',
    '<a href="/blog">Blog</a>',
  ].join('')
  const r = extractContacts(html, { domain: 'fpt.com.vn', pageUrl: 'https://fpt.com.vn/' })
  assert.equal(r.contactPageLinks.length, 2)
  assert.ok(r.contactPageLinks[0].score >= r.contactPageLinks[1].score)
})

await test('空锚文本的图标链接不加分也不返回', () => {
  const r = extractContacts('<a href="/x9f2"><i class="ico"></i></a>', {
    domain: 'fpt.com.vn',
    pageUrl: 'https://fpt.com.vn/',
  })
  assert.equal(r.contactPageLinks.length, 0)
})

// ===========================================================================
// 七、rankContactPages
// ===========================================================================

await test('rankContactPages 按分数降序截断到 3', () => {
  const links = [
    { url: 'https://a/1', text: 'a', score: 4 },
    { url: 'https://a/2', text: 'b', score: 16 },
    { url: 'https://a/3', text: 'c', score: 8 },
    { url: 'https://a/4', text: 'd', score: 12 },
  ]
  const out = rankContactPages(links, { maxPages: 3 })
  assert.equal(out.length, 3)
  assert.deepEqual(out.map((x) => x.score), [16, 12, 8])
})

await test('rankContactPages maxPages 为 0 返回空数组', () => {
  const links = [{ url: 'https://a/1', score: 8 }]
  assert.deepEqual(rankContactPages(links, { maxPages: 0 }), [])
  assert.deepEqual(rankContactPages(links, { maxPages: -2 }), [])
})

await test('rankContactPages 默认 3 页，同分保持原顺序', () => {
  const links = [
    { url: 'https://a/1', score: 8 },
    { url: 'https://a/2', score: 8 },
    { url: 'https://a/3', score: 8 },
    { url: 'https://a/4', score: 8 },
  ]
  const out = rankContactPages(links)
  assert.equal(out.length, 3)
  assert.deepEqual(out.map((x) => x.url), ['https://a/1', 'https://a/2', 'https://a/3'])
})

await test('rankContactPages 处理非数组输入', () => {
  assert.deepEqual(rankContactPages(null, {}), [])
  assert.deepEqual(rankContactPages(undefined), [])
})

// ===========================================================================
// 八、parseSerp
// ===========================================================================

await test('parseSerp 直接 URL 形式抽出自然结果', () => {
  const html =
    '<div class="g"><a href="https://fpt.com.vn/"><h3>FPT Corporation</h3></a>' +
    '<cite>https://fpt.com.vn</cite></div>'
  const out = parseSerp(html)
  assert.equal(out.length, 1)
  assert.equal(out[0].title, 'FPT Corporation')
  assert.equal(out[0].url, 'https://fpt.com.vn/')
  assert.equal(out[0].domain, 'fpt.com.vn')
})

await test('parseSerp /url?q= 包装形式抽出，且 URL 已解码', () => {
  const html =
    '<a href="/url?q=https://fpt.com.vn/lien-he%3Fid%3D2&amp;sa=U&amp;ved=abc"><h3>Liên hệ</h3></a>'
  const out = parseSerp(html)
  assert.equal(out.length, 1)
  assert.equal(out[0].url, 'https://fpt.com.vn/lien-he?id=2')
  assert.ok(!out[0].url.includes('%3F'))
  assert.ok(!out[0].url.includes('&amp;'))
})

await test('parseSerp 跳过 aclk 广告', () => {
  const html =
    '<a href="/aclk?sa=L&amp;ai=x"><h3>Mua ngay</h3></a>' +
    '<a href="https://fpt.com.vn/"><h3>FPT</h3></a>'
  const out = parseSerp(html)
  assert.equal(out.length, 1)
  assert.equal(out[0].domain, 'fpt.com.vn')
})

await test('parseSerp 跳过 google.com 自身链接', () => {
  const html = [
    '<a href="https://www.google.com/search?q=fpt"><h3>fpt - Google Search</h3></a>',
    '<a href="https://google.com.vn/preferences"><h3>Cài đặt</h3></a>',
    '<a href="https://support.google.com/websearch"><h3>Trợ giúp</h3></a>',
    '<a href="https://fpt.com.vn/"><h3>FPT</h3></a>',
  ].join('')
  const out = parseSerp(html)
  assert.equal(out.length, 1)
  assert.equal(out[0].domain, 'fpt.com.vn')
})

await test('parseSerp 去掉 www. 前缀并小写', () => {
  const html = '<a href="https://WWW.FPT.com.vn/"><h3>FPT</h3></a>'
  const out = parseSerp(html)
  assert.equal(out[0].domain, 'fpt.com.vn')
  assert.ok(!out[0].domain.startsWith('www.'))
})

await test('parseSerp 同域名只保留第一条', () => {
  const html =
    '<a href="https://fpt.com.vn/"><h3>FPT</h3></a>' +
    '<a href="https://www.fpt.com.vn/about"><h3>Giới thiệu</h3></a>'
  const out = parseSerp(html)
  assert.equal(out.length, 1)
  assert.equal(out[0].url, 'https://fpt.com.vn/')
})

await test('parseSerp 结果里的 cite 作为 displayUrl', () => {
  const html =
    '<a href="https://fpt.com.vn/"><h3>FPT Corporation</h3><cite>fpt.com.vn</cite></a>'
  const out = parseSerp(html)
  assert.equal(out[0].displayUrl, 'fpt.com.vn')
})

await test('parseSerp 取 VwiC3b 摘要，取不到给空串', () => {
  const html =
    '<a href="https://fpt.com.vn/"><h3>FPT</h3></a>' +
    '<div class="VwiC3b yXK7lf"><span>Tập đoàn công nghệ hàng đầu Việt Nam.</span></div>' +
    '<a href="https://viettel.vn/"><h3>Viettel</h3></a>'
  const out = parseSerp(html)
  assert.equal(out.length, 2)
  assert.ok(out[0].snippet.includes('Tập đoàn công nghệ'))
  assert.equal(out[1].snippet, '')
})

await test('parseSerp 跳过图片结果与空输入', () => {
  const html = '<a href="https://fpt.com.vn/logo.png"><h3><img src="x"></h3></a>'
  assert.deepEqual(parseSerp(html), [])
  assert.deepEqual(parseSerp(''), [])
  assert.deepEqual(parseSerp(null), [])
})

await test('parseSerp 只有 /goto 包装时用 cite 还原域名', () => {
  // 实测谷歌现在的形态：真实地址在不透明 /goto?url= 里，href 解不出，
  // 只能靠 cite 显示的域名。标题在 h3 里，锚点内还带站点图标。
  const html =
    '<a href="/goto?url=CAESVwHEIkXXwov7fNBVlMOjb_t_sZGeT3CYocMD2Pna2fz">' +
    '<h3 class="LC20lb">LITEON Technology | LITEON</h3><br>' +
    '<div><img src="/favicon.ico"><div><span>LITEON Technology</span></div>' +
    '<div><cite>https://www.liteon.com<span> › ...</span></cite></div></div></a>' +
    '<a href="/goto?url=CAESZwHEIkXXlfJD97ywMROJ">' +
    '<h3>光宝科技</h3><cite>https://www.liteon.com<span> › zh-cn</span></cite></a>' +
    '<a href="/goto?url=CAESZwHEIkXXlfJD98">' +
    '<h3>Contact Us</h3><cite>https://us.liteon.com</cite></a>'
  const out = parseSerp(html)
  assert.equal(out.length, 2, '同域名只留第一条')
  assert.equal(out[0].domain, 'liteon.com')
  assert.equal(out[0].url, 'https://www.liteon.com', 'cite 只能还原到 origin')
  assert.equal(out[0].title, 'LITEON Technology | LITEON')
  assert.equal(out[0].originOnly, true, '路径被 /goto 吞掉，要标 originOnly')
  assert.equal(out[1].domain, 'us.liteon.com')
})

await test('parseSerp 同域名后面带路径的结果收进 paths', () => {
  // 一个域名常常占三到四行（首页、联系我们、某栏目），只有一行能进 out。
  // 其余行的 cite 路径是搜索页唯一能给出的新页面，丢掉就等于白看这一页。
  const html =
    '<a href="/goto?url=CAES1"><h3>Acme</h3><cite>https://acme.com.vn</cite></a>' +
    '<a href="/goto?url=CAES2"><h3>Liên hệ</h3><cite>https://acme.com.vn<span> › lien-he</span></cite></a>' +
    '<a href="/goto?url=CAES3"><h3>Sản phẩm</h3><cite>https://acme.com.vn<span> › san-pham</span></cite></a>'
  const out = parseSerp(html)
  assert.equal(out.length, 1)
  assert.equal(out[0].url, 'https://acme.com.vn')
  assert.equal(out[0].originOnly, true)
  assert.deepEqual(out[0].paths.map((p) => p.url), [
    'https://acme.com.vn/lien-he',
    'https://acme.com.vn/san-pham',
  ])
})

await test('parseSerp 被省略的路径段不猜，只留 origin', () => {
  // 谷歌显示成 `acme.com.vn › ... › lien-he`，中间那段看不到，拼出来的地址是错的。
  const html =
    '<a href="/goto?url=CAES1"><h3>Acme</h3><cite>https://acme.com.vn<span> › ...</span></cite></a>'
  const out = parseSerp(html)
  assert.equal(out.length, 1)
  assert.equal(out[0].url, 'https://acme.com.vn')
  assert.equal(out[0].originOnly, true)
  assert.deepEqual(out[0].paths, [])
})

// ===========================================================================
// 九、extractSerpEmails
// ===========================================================================

await test('extractSerpEmails 从搜索结果页摘要里取自家域名邮箱', () => {
  // 实测谷歌摘要里直接印邮箱：`Email: sales@x.com`、`[title, "Hỗ trợ: a@x.com"]`。
  const html =
    '<div class="zz3gNc">Email: sales@acme.com.vn</div>' +
    '<div class="VwiC3b">Hỗ trợ kỹ thuật: support@acme.com.vn</div>'
  const out = extractSerpEmails(html, { domain: 'acme.com.vn' })
  assert.deepEqual(out.map((m) => m.address).sort(), ['sales@acme.com.vn', 'support@acme.com.vn'])
})

await test('extractSerpEmails 收子域邮箱，去重', () => {
  const html = 'a@mail.acme.com.vn a@mail.acme.com.vn b@acme.com.vn'
  const out = extractSerpEmails(html, { domain: 'acme.com.vn' })
  assert.deepEqual(out.map((m) => m.address), ['a@mail.acme.com.vn', 'b@acme.com.vn'])
})

await test('extractSerpEmails 不收别家域名', () => {
  // 搜索页上印着目录站、招聘站、同名别家公司的地址，收进来就是记到错的名下。
  const html = 'sales@acme.com.vn sales@other.com.vn hr@vietnamworks.com'
  const out = extractSerpEmails(html, { domain: 'acme.com.vn' })
  assert.deepEqual(out.map((m) => m.address), ['sales@acme.com.vn'])
})

await test('extractSerpEmails 挡掉查询词回显', () => {
  // 两个假阳性来源：`/search?q="%22@域名"` 这类链接属性，
  // 和 AF_initDataCallback 里 `u003d%22@域名` 这类转义串。都带百分号。
  const html =
    '<a href="/search?q=%22@acme.com.vn">"@acme.com.vn"</a>' +
    '<script>AF_initDataCallback({data:[null,"u003d%22@acme.com.vn"]})</script>' +
    '<div>Email: sales@acme.com.vn</div>'
  const out = extractSerpEmails(html, { domain: 'acme.com.vn' })
  assert.deepEqual(out.map((m) => m.address), ['sales@acme.com.vn'])
})

await test('extractSerpEmails 挡掉占位与投递不了的地址', () => {
  const html =
    'your@example.com example@acme.com.vn test@acme.com.vn logo@acme.com.vn.png sales@acme.com.vn'
  const out = extractSerpEmails(html, { domain: 'acme.com.vn' })
  assert.deepEqual(out.map((m) => m.address), ['sales@acme.com.vn'])
})

await test('extractSerpEmails 保留 script 块，空输入返回空数组', () => {
  // 真实地址大多落在谷歌的数据块里，剥掉脚本只剩一半。
  const html = '<script>var c = {mail: "info@acme.com.vn"}</script>'
  assert.deepEqual(extractSerpEmails(html, { domain: 'acme.com.vn' }).map((m) => m.address), ['info@acme.com.vn'])
  assert.deepEqual(extractSerpEmails('', { domain: 'acme.com.vn' }), [])
  assert.deepEqual(extractSerpEmails('<div>a@acme.com.vn</div>', {}), [])
  assert.deepEqual(extractSerpEmails(null, null), [])
})

// ===========================================================================
// 九、stripHtml
// ===========================================================================

await test('stripHtml 整块去掉 script 与 style', () => {
  const html = '<div>正文</div><script>var a = "<p>假的</p>"</script><style>.a{color:red}</style>'
  const text = stripHtml(html)
  assert.ok(text.includes('正文'))
  assert.ok(!text.includes('假的'))
  assert.ok(!text.includes('color'))
})

await test('stripHtml 解码常用实体与数字实体', () => {
  const text = stripHtml('<p>A&nbsp;B&amp;C&nbsp;&#39;D&#x2F;E &lt;F&gt; &quot;G&quot;</p>')
  assert.ok(text.includes("A B&C 'D/E"))
  assert.ok(text.includes('<F>'))
  assert.ok(text.includes('"G"'))
})

await test('stripHtml 把 br 与块级标签转换行', () => {
  const text = stripHtml('第一行<br>第二行<br/>第三行<p>第四段</p>')
  assert.equal(text.split('\n')[0], '第一行')
  assert.ok(text.split('\n').includes('第二行'))
  assert.ok(text.split('\n').includes('第三行'))
  assert.ok(text.split('\n').includes('第四段'))
})

await test('stripHtml 去掉标签并合并连续空白', () => {
  const text = stripHtml('<div>  <span>hello</span>    <b>world</b>  </div>')
  assert.equal(text, 'hello world')
})

await test('stripHtml 处理空输入与注释', () => {
  assert.equal(stripHtml(''), '')
  assert.equal(stripHtml(null), '')
  assert.equal(stripHtml('<!-- 注释 --><p>正文</p>'), '正文')
})

// ===========================================================================
// 十、健壮性
// ===========================================================================

await test('extractContacts 传空 HTML 不抛，各数组为空', () => {
  for (const input of ['', '   ', undefined]) {
    const r = extractContacts(input, { domain: 'fpt.com.vn', pageUrl: 'https://fpt.com.vn/' })
    assert.equal(r.emails.length, 0)
    assert.equal(r.phones.length, 0)
    assert.equal(r.whatsapp.length, 0)
    assert.equal(r.hotlines.length, 0)
    assert.equal(r.linkedin.length, 0)
    assert.equal(r.contactPageLinks.length, 0)
    assert.deepEqual(
      Object.keys(r.socials).sort(),
      ['facebook', 'instagram', 'kakao', 'line', 'telegram', 'twitter', 'wechat', 'youtube', 'zalo'],
    )
  }
})

await test('extractContacts 传 null 不抛，各数组为空', () => {
  const r = extractContacts(null)
  assert.deepEqual(r.emails, [])
  assert.deepEqual(r.phones, [])
  assert.deepEqual(r.whatsapp, [])
  assert.deepEqual(r.hotlines, [])
  assert.deepEqual(r.linkedin, [])
  assert.deepEqual(r.contactPageLinks, [])
  for (const key of Object.keys(r.socials)) assert.deepEqual(r.socials[key], [])
})

await test('extractContacts 缺 options 时不抛', () => {
  const r = extractContacts('<p>a@fpt.com.vn</p>')
  assert.equal(r.emails.length, 1)
  assert.deepEqual(r.contactPageLinks, [])
})

await test('一张完整官网页面上各类联系方式同时抽出', () => {
  const html = `<!DOCTYPE html><html lang="vi"><head><style>.a{background:url(x@2x.png)}</style></head>
  <body>
    <header><a href="/lien-he">Liên hệ</a><a href="/tuyen-dung">Tuyển dụng</a></header>
    <main><p>Hotline: 1900 6600</p><p>Tel: +84 28 3822 1234</p></main>
    <footer>
      <p>Email: info@fpt.com.vn</p>
      <a href="https://wa.me/84912345678">WhatsApp</a>
      <a href="https://www.facebook.com/fpt">Facebook</a>
      <a href="https://zalo.me/84912345678">Zalo</a>
    </footer>
    <script>var t = "noreply@fpt.com.vn"</script>
  </body></html>`
  const r = extractContacts(html, { domain: 'fpt.com.vn', pageUrl: 'https://fpt.com.vn/' })
  assert.equal(r.emails.length, 1)
  assert.equal(r.emails[0].address, 'info@fpt.com.vn')
  assert.equal(r.emails[0].context, '页脚邮箱')
  assert.equal(r.phones.length, 1)
  assert.equal(r.phones[0].context, '胡志明电话')
  assert.equal(r.hotlines.length, 1)
  assert.equal(r.whatsapp.length, 1)
  assert.equal(r.socials.facebook.length, 1)
  assert.equal(r.socials.zalo.length, 1)
  assert.equal(r.contactPageLinks.length, 1)
  assert.equal(r.contactPageLinks[0].url, 'https://fpt.com.vn/lien-he')
})

// ===========================================================================
// 十一、extractAboutText
// ===========================================================================

await test('extractAboutText 从「关于我们」标题后的正文抽出', () => {
  const html =
    '<header><nav>Home About Products Contact</nav></header>' +
    '<h2>About us</h2>' +
    '<p>Acme Technology is a manufacturer of industrial SATA solid state drives for OEM clients in Southeast Asia.</p>' +
    '<p>Our factory in Bac Ninh produces 200000 units per month.</p>' +
    '<footer>Copyright 2024 Acme. All rights reserved.</footer>'
  const r = extractAboutText(html)
  assert.equal(r.source, 'about_section')
  assert.ok(r.text.startsWith('Acme Technology is a manufacturer'))
  assert.ok(r.text.includes('Our factory in Bac Ninh'))
  // 页脚与导航都不能混进来
  assert.ok(!r.text.includes('All rights reserved'))
  assert.ok(!r.text.includes('Contact'))
  assert.equal(r.trimmed, false)
  assert.equal(r.length, Array.from(r.text).length)
})

await test('extractAboutText 没有关于段落时落回 meta description', () => {
  const html =
    '<html><head><meta name="description" content="Acme is a leading supplier of industrial memory modules and SSDs for OEM and enterprise clients."></head>' +
    '<body><nav>Home Contact</nav></body></html>'
  const r = extractAboutText(html)
  assert.equal(r.source, 'meta_description')
  assert.ok(r.text.includes('industrial memory modules'))
})

await test('extractAboutText 只有 og:description 时用它', () => {
  const html =
    '<html><head><meta property="og:description" content="Acme manufactures DRAM modules and flash storage products for global system builders." /></head>' +
    '<body></body></html>'
  const r = extractAboutText(html)
  assert.equal(r.source, 'og_description')
  assert.ok(r.text.includes('DRAM modules'))
})

await test('extractAboutText 无标题无摘要时取最长正文块', () => {
  const html =
    '<body><div>Home Products Contact</div>' +
    '<p>Acme builds DRAM modules.</p>' +
    '<p>Acme Technology Co Ltd designs and manufactures DDR4 and DDR5 memory modules for enterprise servers and industrial computers worldwide.</p>' +
    '</body>'
  const r = extractAboutText(html)
  assert.equal(r.source, 'longest_block')
  assert.ok(r.text.includes('DDR4 and DDR5'))
})

await test('extractAboutText 空页面与各类垃圾输入返回空串，不抛', () => {
  for (const input of ['', '   ', null, undefined, 123, {}, [], '<html><body></body></html>']) {
    const r = extractAboutText(input)
    assert.equal(typeof r.text, 'string')
    assert.equal(r.text, '')
    assert.equal(r.source, '')
    assert.equal(r.length, 0)
    assert.equal(r.trimmed, false)
  }
})

await test('extractAboutText 只有导航与页脚声明时返回空串', () => {
  // 导航标签与免责声明都不是业务简介，抽出来会把品类词稀释掉。
  const html =
    '<body>' +
    '<nav>Home Products Services About Contact Careers Login</nav>' +
    '<footer>Copyright 2024. All rights reserved. Privacy Policy. Cookie Settings. Sitemap.</footer>' +
    '</body>'
  const r = extractAboutText(html)
  assert.equal(r.text, '')
  assert.equal(r.source, '')
})

await test('extractAboutText 截到 200 字以内且停在句子边界', () => {
  const html = '<h2>About us</h2><p>' + 'Acme makes industrial SSDs. '.repeat(30) + '</p>'
  const r = extractAboutText(html)
  assert.equal(r.trimmed, true)
  assert.ok(Array.from(r.text).length <= 200)
  assert.ok(r.text.endsWith('.'))
  assert.ok(r.length > 200)
})

await test('extractAboutText 第一句就超长时硬断并加省略号', () => {
  const html = '<h2>About us</h2><p>' + '固态硬盘专业制造商'.repeat(40) + '</p>'
  const r = extractAboutText(html)
  assert.equal(r.trimmed, true)
  assert.ok(Array.from(r.text).length <= 201)
  assert.ok(r.text.endsWith('…'))
})

await test('extractAboutText 归一实体、&nbsp; 与多余空白', () => {
  const html =
    '<h2>About us</h2>' +
    '<p>Acme&nbsp;Technology &amp; Co.,&nbsp;&nbsp;Ltd.&nbsp;manufactures   industrial   SSDs&nbsp;for OEM clients worldwide.</p>'
  const r = extractAboutText(html)
  assert.equal(r.text, 'Acme Technology & Co., Ltd. manufactures industrial SSDs for OEM clients worldwide.')
  assert.ok(!r.text.includes('&nbsp;'))
  assert.ok(!/  /.test(r.text))
})

await test('extractAboutText 不破坏越南语声调', () => {
  const html =
    '<h2>Giới thiệu</h2>' +
    '<p>Chúng tôi là nhà sản xuất ổ cứng SSD công nghiệp, cung cấp cho khách hàng OEM tại Việt Nam và Đông Nam Á với công suất 200.000 sản phẩm mỗi tháng.</p>'
  const r = extractAboutText(html)
  assert.equal(r.source, 'about_section')
  assert.ok(r.text.startsWith('Chúng tôi là nhà sản xuất ổ cứng SSD công nghiệp'))
  assert.ok(r.text.includes('Việt Nam và Đông Nam Á'))
  assert.ok(!r.text.includes('\uFFFD'))
})

await test('extractAboutText 中文标题命中，日文标题也命中', () => {
  const cn = extractAboutText(
    '<h2>公司简介</h2><p>本公司成立于二零零三年，专业生产工业级固态硬盘与内存条，产品远销东南亚与欧洲市场。</p>',
  )
  assert.equal(cn.source, 'about_section')
  assert.ok(cn.text.startsWith('本公司成立于'))

  const jp = extractAboutText(
    '<h2>会社概要</h2><p>当社は産業用SSDの製造販売を行っており、国内外のOEM顧客に製品を供給しています。年間生産能力は50万台です。</p>',
  )
  assert.equal(jp.source, 'about_section')
  assert.ok(jp.text.includes('産業用SSD'))
})

await test('extractAboutText 省略 options 也能工作，options 可调长度', () => {
  const html = '<h2>About us</h2><p>Acme manufactures industrial SSDs for OEM clients worldwide every year.</p>'
  const plain = extractAboutText(html)
  assert.equal(plain.source, 'about_section')
  const short = extractAboutText(html, { maxLength: 30 })
  assert.equal(short.trimmed, true)
  // 30 字内没有句末，只能硬断，省略号补在 30 字之后，所以是 31 个字符
  assert.ok(Array.from(short.text).length <= 31)
  assert.ok(short.text.endsWith('…'))
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n通过 ${results.length - failed.length} / 失败 ${failed.length}  （共 ${results.length} 条）`)
if (failed.length > 0) process.exitCode = 1
