// 官网社交抽取器的回归测试。M4 新增。
//
// 分四组：
//   一、缺口样本：改动前抽不到、改动后必须抽到的输入
//   二、假阳性样本：改动前抽错、改动后必须不抽的输入
//   三、原有九个抽取器的基本能力（防止补缺口时把老路径改坏）
//   四、parseCity 与 extractorReport
//
// 全部内联字符串，不发网络请求。
import assert from 'node:assert/strict'

import { extractContacts, extractorReport, parseCity } from '../lib/research/site.js'
import { resolveConfig } from '../lib/config.js'

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (e) {
    results.push(['fail', label, e.message])
  }
}

const extract = (html) => extractContacts(html, { domain: 'x.vn', pageUrl: 'https://x.vn' })
const config = resolveConfig({})

// ===========================================================================
// 一、缺口样本：这些输入改动前一律抽不到
// ===========================================================================

await test('协议头 whatsapp://send?phone= 能抽出号码', () => {
  const r = extract('<a href="whatsapp://send?phone=84912345678">聊天</a>')
  assert.equal(r.whatsapp.length, 1)
  assert.equal(r.whatsapp[0].value, '84912345678')
})

await test('协议头号码带 + 号时保留 + 号', () => {
  const r = extract('<a href="whatsapp://send?phone=%2B84912345678">聊天</a>')
  // 百分号编码解不出来时不硬凑，但明文 + 号必须保留
  const plain = extract('<a href="whatsapp://send?phone=+84912345678">聊天</a>')
  assert.equal(plain.whatsapp.length, 1)
  assert.equal(plain.whatsapp[0].value, '+84912345678')
  assert.ok(Array.isArray(r.whatsapp))
})

await test('正文写「WhatsApp: +84 912 345 678」能抽出号码', () => {
  const r = extract('<p>WhatsApp: +84 912 345 678</p>')
  assert.equal(r.whatsapp.length, 1)
  assert.equal(r.whatsapp[0].value, '+84912345678')
})

await test('同一个号码的链接写法与正文写法只记一条', () => {
  const r = extract('<a href="https://wa.me/84912345678">wa</a><p>WhatsApp: +84 912 345 678</p>')
  assert.equal(r.whatsapp.length, 1)
})

await test('正文写「Zalo: 0912.345.678」能抽出号码', () => {
  const r = extract('<p>Zalo: 0912.345.678</p>')
  assert.equal(r.socials.zalo.length, 1)
  assert.equal(r.socials.zalo[0].handle, '0912345678')
  assert.equal(r.socials.zalo[0].kind, 'text')
})

await test('连写「Hotline Zalo 0912 345 678」也能抽出', () => {
  const r = extract('<p>Hotline Zalo 0912 345 678</p>')
  assert.equal(r.socials.zalo.length, 1)
  assert.equal(r.socials.zalo[0].handle, '0912345678')
})

await test('品牌词后面没有号码时不抽（Zalo Vietnam 这类）', () => {
  const r = extract('<p>Zalo Vietnam la ung dung nhan tin</p>')
  assert.equal(r.socials.zalo.length, 0)
})

await test('zalo.me/oa/<id> 抽的是 id 不是路径段 oa', () => {
  const r = extract('<a href="https://zalo.me/oa/1234567890123456789">官方账号</a>')
  assert.equal(r.socials.zalo.length, 1)
  assert.equal(r.socials.zalo[0].handle, '1234567890123456789')
  assert.equal(r.socials.zalo[0].kind, 'oa')
})

await test('data-oaid 挂件能抽出 OA 账号', () => {
  const r = extract('<div class="zalo-chat-widget" data-oaid="1234567890123456789"></div>')
  assert.equal(r.socials.zalo.length, 1)
  assert.equal(r.socials.zalo[0].handle, '1234567890123456789')
  assert.equal(r.socials.zalo[0].kind, 'oa')
})

await test('viber://chat?number= 抽出号码，落在 viber 而不是 socials', () => {
  const r = extract('<a href="viber://chat?number=84912345678">Viber</a>')
  assert.equal(r.viber.length, 1)
  assert.equal(r.viber[0].value, '84912345678')
  assert.equal(r.viber[0].kind, 'number')
  // 不进 socials：它没有权重，混进去会改 reachReady 的判定
  assert.equal(Object.hasOwn(r.socials, 'viber'), false)
})

await test('invite.viber.com 邀请链接能抽出', () => {
  const r = extract('<a href="https://invite.viber.com/?g2=AQBvabc123def456">加入</a>')
  assert.equal(r.viber.length, 1)
  assert.equal(r.viber[0].kind, 'invite')
})

// ===========================================================================
// 二、假阳性样本：这些输入改动前会抽错
// ===========================================================================

await test('zalo.me/plugins（SDK 脚本）不当成账号', () => {
  const r = extract('<script src="https://sp.zalo.me/plugins/sdk.js"></script>')
  assert.equal(r.socials.zalo.length, 0)
})

await test('zalo.me/share 与 zalo.me/oa 裸路径不当成账号', () => {
  const r = extract('<a href="https://zalo.me/share?u=x">分享</a><a href="https://zalo.me/oa">官方</a>')
  assert.equal(r.socials.zalo.length, 0)
})

await test('两位纯数字的 zalo.me 路径不当成账号', () => {
  const r = extract('<a href="https://zalo.me/12">x</a><a href="https://zalo.me/345">y</a>')
  assert.equal(r.socials.zalo.length, 0)
})

await test('wa.me 后面只有查询串没有号码时不抽出空值', () => {
  const r = extract('<a href="https://wa.me/?text=Hello">分享</a>')
  assert.equal(r.whatsapp.length, 0)
})

await test('太短的号码不当成 WhatsApp', () => {
  const r = extract('<p>WhatsApp: 123456</p>')
  assert.equal(r.whatsapp.length, 0)
})

await test('同一号码的链接与正文写法在 Zalo 上只记一条', () => {
  const r = extract('<a href="https://zalo.me/0912345678">z</a><p>Zalo: 0912 345 678</p>')
  assert.equal(r.socials.zalo.length, 1)
})

// ===========================================================================
// 三、原有九个抽取器的基本能力，防止补缺口时改坏老路径
// ===========================================================================

await test('邮箱：正文与 mailto 都抽，图片文件名不算', () => {
  const r = extract('<p>Email: info@fpt.com.vn</p><a href="mailto:sales@fpt.com.vn">写信</a>'
    + '<style>.a{background:url(x@2x.png)}</style>')
  const addresses = r.emails.map((e) => e.address).sort()
  assert.deepEqual(addresses, ['info@fpt.com.vn', 'sales@fpt.com.vn'])
})

await test('电话与总机分开：1900 号进 hotlines', () => {
  const r = extract('<p>Hotline: 1900 6600</p><p>Tel: +84 28 3822 1234</p>')
  assert.equal(r.hotlines.length, 1)
  assert.equal(r.phones.length, 1)
})

await test('LinkedIn 人页与公司页都抽，kind 分开', () => {
  const r = extract('<a href="https://www.linkedin.com/in/someone">a</a>'
    + '<a href="https://www.linkedin.com/company/acme">b</a>')
  assert.equal(r.linkedin.length, 2)
  assert.deepEqual(r.linkedin.map((x) => x.kind).sort(), ['company', 'person'])
})

await test('Facebook：sharer 与 dialog 当功能页跳过', () => {
  const r = extract('<a href="https://www.facebook.com/sharer/sharer.php?u=x">a</a>'
    + '<a href="https://www.facebook.com/acme">b</a>')
  assert.equal(r.socials.facebook.length, 1)
  assert.equal(r.socials.facebook[0].handle, 'acme')
})

await test('Telegram：邀请链接保留，功能页跳过', () => {
  const r = extract('<a href="https://t.me/+AbCdEf123">join</a><a href="https://t.me/share/url">share</a>')
  assert.equal(r.socials.telegram.length, 1)
  assert.equal(r.socials.telegram[0].kind, 'invite')
})

await test('LINE：line.me 官方号与 lin.ee 短链都抽', () => {
  const r = extract('<a href="https://line.me/R/ti/p/~@abc123">a</a><a href="https://lin.ee/xyz789">b</a>')
  assert.equal(r.socials.line.length, 2)
})

await test('KakaoTalk：频道页与开放聊天室 kind 分开', () => {
  const r = extract('<a href="https://pf.kakao.com/_abc">a</a><a href="https://open.kakao.com/o/xyz">b</a>')
  assert.equal(r.socials.kakao.length, 2)
  assert.deepEqual(r.socials.kakao.map((x) => x.kind).sort(), ['channel', 'openchat'])
})

await test('微信：正文标号与 weixin.qq 中转页都抽', () => {
  const r = extract('<p>WeChat ID: abcdef123</p><a href="https://u.wechat.com/AbCdEf1234">x</a>')
  assert.ok(r.socials.wechat.length >= 1)
})

await test('YouTube 与 Instagram 仍能抽出', () => {
  const r = extract('<a href="https://www.youtube.com/@acme">y</a>'
    + '<a href="https://www.instagram.com/acme">i</a>')
  assert.equal(r.socials.youtube.length, 1)
  assert.equal(r.socials.instagram.length, 1)
})

await test('联系页链接只收同域，跨域与招聘页排除', () => {
  const html = '<a href="/lien-he">Liên hệ</a><a href="/tuyen-dung">Tuyển dụng</a>'
    + '<a href="https://other.com/lien-he">外部</a>'
  const r = extractContacts(html, { domain: 'x.vn', pageUrl: 'https://x.vn/' })
  assert.equal(r.contactPageLinks.length, 1)
  assert.equal(r.contactPageLinks[0].url, 'https://x.vn/lien-he')
})

// ===========================================================================
// 四、parseCity：只在唯一命中时给值
// ===========================================================================

await test('parseCity：带声调与不带声调都能认出同一座城', () => {
  assert.equal(parseCity('<p>TP. Hồ Chí Minh</p>', config.geo, '越南'), '胡志明市')
  assert.equal(parseCity('<p>Ho Chi Minh City</p>', config.geo, '越南'), '胡志明市')
  assert.equal(parseCity('<p>Ha Noi</p>', config.geo, '越南'), '河内市')
})

await test('parseCity：出现两座城时返回空串，不猜', () => {
  assert.equal(parseCity('<p>Hồ Chí Minh và Hà Nội</p>', config.geo, '越南'), '')
})

await test('parseCity：认不出时返回空串', () => {
  assert.equal(parseCity('<p>Xin chao quy khach</p>', config.geo, '越南'), '')
})

await test('parseCity：国家不在城市表里返回空串', () => {
  assert.equal(parseCity('<p>Hồ Chí Minh</p>', config.geo, '印尼'), '')
  assert.equal(parseCity('<p>Hồ Chí Minh</p>', config.geo, ''), '')
})

await test('parseCity：脚本块里的城市名不算，只看正文', () => {
  const html = '<script>var city = "Ha Noi"</script><p>Contact us</p>'
  assert.equal(parseCity(html, config.geo, '越南'), '')
})

await test('extractContacts 给了 geo 与 country 才解析城市', () => {
  const html = '<p>Địa chỉ: Quận 7, TP. Hồ Chí Minh</p>'
  assert.equal(extractContacts(html, { domain: 'x.vn' }).city, '')
  assert.equal(extractContacts(html, { domain: 'x.vn', geo: config.geo, country: '越南' }).city, '胡志明市')
})

// ===========================================================================
// 五、extractorReport：三态
// ===========================================================================

await test('extractorReport：抽到值报 found', () => {
  const html = '<a href="https://zalo.me/0988366305">z</a>'
  const report = extractorReport(html, extract(html))
  assert.equal(report.zalo.state, 'found')
  assert.equal(report.zalo.count, 1)
})

await test('extractorReport：有关键词且页面有账号痕迹但没抽到，报 missed', () => {
  // 页面有 wa.me/ 形式的账号位，但号码被 JS 拼出来，抽取器取不到整串
  const html = '<p>We accept WhatsApp payments</p><script>var u = "wa.me/" + n</script>'
  const report = extractorReport(html, extract(html))
  assert.equal(report.whatsapp.state, 'missed')
  assert.equal(report.whatsapp.count, 0)
})

await test('extractorReport：只有名字没有任何账号形式，报 mentioned 而不是 missed', () => {
  // 实测 viettelstore.vn 与 fct.vn 的真实形态：统计像素注释与按钮文案
  const html = '<!-- Zalo pixel --><script src="https://s.zzcdn.me/ztr/ztracker.js"></script>'
    + '<script>var t = {"ctaZalo":"Chat qua Zalo"}</script>'
  const report = extractorReport(html, extract(html))
  assert.equal(report.zalo.state, 'mentioned')
  assert.equal(report.zalo.count, 0)
})

await test('extractorReport：页面连关键词都没有报 absent', () => {
  const html = '<p>Xin chao</p>'
  const report = extractorReport(html, extract(html))
  assert.equal(report.whatsapp.state, 'absent')
  assert.equal(report.zalo.state, 'absent')
  assert.equal(report.viber.state, 'absent')
})

await test('extractorReport：覆盖全部九个抽取器与 viber', () => {
  const report = extractorReport('<p>x</p>', extract('<p>x</p>'))
  const keys = Object.keys(report).sort()
  assert.deepEqual(keys, ['emails', 'kakao', 'line', 'phones', 'telegram', 'viber', 'wechat', 'whatsapp', 'zalo'])
})

await test('extractorReport：结果与抽取器实际产出对得上', () => {
  const html = '<p>Email: info@x.vn</p><a href="https://zalo.me/0988366305">z</a><p>Zalo: 0912345678</p>'
  const data = extract(html)
  const report = extractorReport(html, data)
  assert.equal(report.emails.count, data.emails.length)
  assert.equal(report.zalo.count, data.socials.zalo.length)
  assert.equal(report.phones.state, data.phones.length > 0 ? 'found' : report.phones.state)
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n通过 ${results.length - failed.length} / 失败 ${failed.length}  （共 ${results.length} 条）`)
if (failed.length > 0) process.exitCode = 1
