// 慧思 S1（设条件）自动化脚本 —— 跑成后台任务，避免逐步驱动被 idle 回收
//
// 为什么要有这个脚本：
//   我逐步驱动 bsk 时，每步间隔约 10 分钟，而 bsk 会话 5 分钟 idle 就回收。
//   把整段流程压进一个持续运行的脚本，会话就不会死在任何一步之间。
//
// 设计取舍（对照原工作流的 resume_sync）：
//   · 采纳：ui_page_no 补翻页、MAX_SYNC_HOPS 防死循环、长等待分段
//   · 不采纳：tab borrow（会弄丢用户标签页）、用 session list 探活（不重置 idle 计时）
//   · 改法：自己 navigate 开页（同 profile 共享登录态）；用 sync 做心跳（实测有效）
//
// 用法：
//   node scripts/huisi-s1.mjs --country 越南 --from 2024-01 --to 2024-06 --hs 85235111
//   node scripts/huisi-s1.mjs ... --dry-run    只观察不点击
//   node scripts/huisi-s1.mjs ... --stop-after=expand

import {
  runBsk, parseJsonReply, resumeSession, sessionAlive, sleep, SESSION_POLICY,
  syncSession, evaluate, clickSelector,
} from '../lib/bsk.js'

const TRADESEARCH_URL = 'https://g6.globalwits.cn/tradesearch/index'

// ---------- 参数 ----------
function arg(name, fallback = undefined) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  if (hit) return hit.slice(name.length + 3)
  return fallback
}
function flag(name) {
  return process.argv.includes(`--${name}`)
}

const COUNTRY = arg('country', '越南')
const MONTH_FROM = arg('from', '2024-01')
const MONTH_TO = arg('to', '2024-06')
const HS_CODES = (arg('hs', '85235111') || '').split(',').map((s) => s.trim()).filter(Boolean)
const STOP_AFTER = arg('stop-after', '')   // expand | datasource | date | hs | submit | ''
const DRY_RUN = flag('dry-run')

const log = (msg) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`)
const report = { steps: [], ok: false }

function record(step, ok, detail) {
  report.steps.push({ step, ok, detail })
  log(`${ok ? '✅' : '❌'} ${step}${detail ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`)
  if (!ok) {
    report.ok = false
    console.log(JSON.stringify(report, null, 2))
    process.exit(2)
  }
}

// ---------- bsk 辅助 ----------
// 都走 lib/bsk.js：它会自动先 sync 取 context（bsk 0.6.0 要求），
// 并默认加 --unverified（页面在动时 strict observation 会拒绝只读探测）。
async function ev(session, js) {
  const { value } = await evaluate(session, js, { unverified: true, url: TRADESEARCH_URL })
  return value
}

async function clickSel(session, selector) {
  return clickSelector(session, selector)
}

/**
 * 用 JS 点一个元素（el.click()）。
 *
 * 为什么要这个：bsk 的真鼠标点击在被遮挡的元素上会失败
 * （实测报 `The pointer target is covered or unavailable`）。
 * 慧思的面板元素经常有透明遮罩覆盖，真鼠标点不进去，
 * 但这些元素绑的都是 Vue 的 click handler，el.click() 能正常触发。
 *
 * 代价：绕过了 bsk 的目标校验。所以本函数自己校验：
 *   · 元素必须存在且可见（宽高 > 0）
 *   · 可选传入 expectText，校验文本一致才点
 */
function jsClickBySelector(selector, expectText = null) {
  const sel = JSON.stringify(selector)
  const expect = expectText === null ? 'null' : JSON.stringify(expectText)
  return `(function(){
  var el = document.querySelector(${sel});
  if (!el) return JSON.stringify({ok: false, reason: 'NOT_FOUND'});
  var r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) {
    return JSON.stringify({ok: false, reason: 'NOT_VISIBLE', rect: {w: r.width, h: r.height}});
  }
  var wantText = ${expect};
  var actualText = (el.innerText || '').trim();
  if (wantText !== null && actualText.indexOf(wantText) < 0) {
    return JSON.stringify({ok: false, reason: 'TEXT_MISMATCH', want: wantText, actual: actualText.slice(0, 40)});
  }
  el.scrollIntoView({block: 'center'});
  el.click();
  return JSON.stringify({ok: true, text: actualText.slice(0, 40)});
})()`
}

/** 可靠的点击：先试 JS，失败再退回 bsk 真鼠标。 */
async function reliableClick(session, selector, expectText = null) {
  const js = jsClickBySelector(selector, expectText)
  try {
    const raw = await ev(session, js)
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (parsed.ok) return { mode: 'js', result: parsed }
  } catch (error) {
    log(`  JS 点击失败，改试真鼠标：${error.message}`)
  }
  const data = await clickSel(session, selector)
  return { mode: 'bsk', result: data }
}

/**
 * 在「当前可见的那个 el-dialog」里按文本点按钮。
 *
 * 为什么需要单独写：`.el-dialog .el-button--primary` 在页面上会匹配到 26 个元素
 * （实测报 `selector matched 26 elements`）——页面里同时存在很多隐藏弹窗的壳，
 * 每个壳里都可能有一个 primary 按钮。必须限定在「可见的那个 dialog」内，再按文本挑。
 */
function jsClickInVisibleDialog(buttonText) {
  return `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  var dlg = null;
  for (var i = 0; i < dlgs.length; i++) {
    var r = dlgs[i].getBoundingClientRect();
    if (r.width > 100 && getComputedStyle(dlgs[i]).display !== 'none') { dlg = dlgs[i]; break; }
  }
  if (!dlg) return JSON.stringify({ok: false, reason: 'NO_VISIBLE_DIALOG'});

  var want = ${JSON.stringify(buttonText)};
  var btns = dlg.querySelectorAll('button');
  var hits = [];
  for (var b = 0; b < btns.length; b++) {
    var t = (btns[b].innerText || '').trim();
    var rr = btns[b].getBoundingClientRect();
    if (rr.width > 0 && t === want) hits.push(btns[b]);
  }
  if (hits.length === 0) return JSON.stringify({ok: false, reason: 'NO_BUTTON_WITH_TEXT', want: want});
  if (hits.length > 1) return JSON.stringify({ok: false, reason: 'AMBIGUOUS', count: hits.length});

  var target = hits[0];
  var cls = typeof target.className === 'string' ? target.className : '';
  target.click();
  return JSON.stringify({ok: true, text: want, cls: cls});
})()`
}


// ---------- JS 片段 ----------
/**
 * 禁用页面所有 CSS 过渡与动画。
 *
 * 为什么必须有这一步（2026-12-15 定位到的根因）：
 *   · Agent Window 的标签页在后台，document.visibilityState === 'hidden'
 *   · 条件面板靠 `transform: translateX(-600px)` + `transition: 0.25s` 做展开动画
 *   · 后台标签页的 CSS transition 被浏览器节流，动画不推进
 *   · 结果：点「设置条件」后面板永远停在 -600，看起来"点不动"
 * 注入 `transition:none !important` 之后，点击立即生效，Vue 的 show 状态也正常翻转。
 */
const JS_KILL_ANIMATIONS = `(function(){
  var id = 'bsk-no-anim';
  if (document.getElementById(id)) return 'already';
  var st = document.createElement('style');
  st.id = id;
  st.textContent = '*{transition:none !important;animation:none !important;}';
  document.head.appendChild(st);
  return 'injected';
})()`

const JS_PANEL_X = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return 'NO_PANEL';
  return String(Math.round(p.getBoundingClientRect().x));
})()`

/**
 * 展开条件面板。
 *
 * 实测（2026-12-15）：
 *   · JS el.click()      → 大多数时候直接生效（-600 → 0 约 1~3 秒）
 *   · bsk click（真鼠标） → 生效但有动画延迟，第二次点会返回 rc=1
 *   · dispatchEvent 序列 → 也生效，但同样受 Vue 事件绑定时机影响
 *
 * 关键两点：
 *   1. 这个按钮是**开关键**，盲点第二次会关回去 → 只在 x === -600 时点
 *   2. 单一点击方式偶发不生效 → 做「三级重试阶梯」，每级点完都轮询验证
 *
 * 为什么要阶梯：空转实测发现 el.click() 在 reload 后有一段时间不生效，
 * 但换成真实鼠标点击就能成功。不写死单一方式，避免再次踩到。
 */
const CLOSED_X = -600

const JS_CLICK_EL = `(function(){
  var b = document.querySelector('.showConBtn');
  if (!b) return 'NO_BTN';
  b.click();
  return 'clicked';
})()`

const JS_CLICK_DISPATCH = `(function(){
  var b = document.querySelector('.showConBtn');
  if (!b) return 'NO_BTN';
  var r = b.getBoundingClientRect();
  var o = {bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, view: window};
  b.dispatchEvent(new MouseEvent('mousedown', o));
  b.dispatchEvent(new MouseEvent('mouseup', o));
  b.dispatchEvent(new MouseEvent('click', o));
  return 'dispatched';
})()`

/** 轮询等面板移动，返回最终 x。 */
async function pollPanelX(session, maxTries = 10) {
  let x = Number(await ev(session, JS_PANEL_X))
  for (let i = 0; i < maxTries; i += 1) {
    if (x === 0) return x
    // 动画在跑就继续等，不要重新点
    await sleep(1000)
    x = Number(await ev(session, JS_PANEL_X))
  }
  return x
}

async function ensurePanelOpen(session) {
  // 先禁动画——这是根因修复，不是优化
  await ev(session, JS_KILL_ANIMATIONS)

  let x = Number(await ev(session, JS_PANEL_X))
  if (x === 0) return { alreadyOpen: true, x, mode: 'none' }

  const ladder = [
    { mode: 'el.click', run: () => ev(session, JS_CLICK_EL) },
    { mode: 'dispatchEvent', run: () => ev(session, JS_CLICK_DISPATCH) },
  ]

  const tried = []
  for (const step of ladder) {
    x = Number(await ev(session, JS_PANEL_X))
    if (x === 0) return { alreadyOpen: true, x, mode: step.mode, tried }
    if (x !== CLOSED_X) {
      x = await pollPanelX(session, 3)
      if (x === 0) return { alreadyOpen: false, x, mode: step.mode, tried }
    }

    let result
    try {
      result = await step.run()
    } catch (error) {
      tried.push({ mode: step.mode, error: error.message })
      continue
    }
    tried.push({ mode: step.mode, result })

    x = await pollPanelX(session, 5)
    if (x === 0) return { alreadyOpen: false, x, mode: step.mode, tried }
  }

  return { alreadyOpen: false, x, failed: true, tried }
}

const JS_PAGE_STATE = `(function(){
  var p = document.querySelector('.conditionPanel');
  var r = p ? p.getBoundingClientRect() : null;
  return JSON.stringify({
    url: location.href,
    panelX: r ? Math.round(r.x) : null,
    hasShowBtn: !!document.querySelector('.showConBtn'),
    hasSearchTab: !!document.querySelector('#searchTab')
  });
})()`

const JS_FIELD_ROWS = `(function(){
  var out = [];
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    out.push({i: i, label: lab ? (lab.innerText || '').replace(/\\s+/g, '') : ''});
  }
  return JSON.stringify(out);
})()`


/**
 * 勾选弹窗里第 idx 个国家（0 基）。
 *
 * 实测（2026-12-15）三种点法的差别：
 *   · input.click()              → 勾上（推荐）
 *   · label.click()              → **是 toggle**，再点一次会取消
 *   · .el-checkbox__inner.click() → 也能勾上
 *
 * ⚠️ 关键坑：Element UI 的 is-checked class 是 Vue 异步更新的，
 * **在同一个 JS 执行块里点完立刻读 class 会读到旧值**。
 * 所以这个函数只负责点击，勾选结果由调用方 sleep 后另行读取。


const JS_PANEL_TAGS = `(function(){
  var panel = document.querySelector('.conditionPanel');
  if (!panel) return JSON.stringify({ok:false, reason:'NO_PANEL'});
  var rows = panel.querySelectorAll('.el-form-item');
  var out = {};
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('选择数据源') >= 0) {
      var tags = rows[i].querySelectorAll('.el-tag');
      var v = [];
      for (var k = 0; k < tags.length; k++) v.push((tags[k].innerText || '').trim());
      out.dataSourceTags = v;
      var inp = rows[i].querySelector('input');
      out.dataSourceInput = inp ? inp.value : null;
    }
    if (name.indexOf('海关编码') >= 0) {
      var tags2 = rows[i].querySelectorAll('.el-tag');
      var v2 = [];
      for (var m = 0; m < tags2.length; m++) v2.push((tags2[m].innerText || '').trim());
      out.hsTags = v2;
    }
    if (name.indexOf('日期范围') >= 0) {
      var ins = rows[i].querySelectorAll('.el-range-editor input');
      var dv = [];
      for (var d = 0; d < ins.length; d++) dv.push(ins[d].value || '');
      out.dateValues = dv;
    }
  }
  return JSON.stringify(out);
})()`

const JS_TOP_ECHO = `(function(){
  var body = document.body.innerText.replace(/\\s+/g, ' ');
  var idx = body.indexOf('月份在');
  return JSON.stringify({
    echo: idx >= 0 ? body.slice(idx, idx + 160) : null,
    hasSearchTab: !!document.querySelector('#searchTab'),
    rowCount: document.querySelectorAll('#searchTab tbody tr').length,
    bodyHead: body.slice(0, 200)
  });
})()`

// ---------- 主流程 ----------
async function main() {
  log(`目标：国家=${COUNTRY} 月份=${MONTH_FROM}~${MONTH_TO} 编码=${HS_CODES.join(',')}`)
  if (DRY_RUN) log('DRY RUN：只观察，不点击')

  // ① 会话
  let session = arg('session', '')
  if (session && await sessionAlive(session)) {
    log(`复用会话 ${session}`)
  } else {
    const r = await resumeSession('', { url: TRADESEARCH_URL })
    session = r.session
    log(`新会话 ${session}`)
  }
  report.session = session

  // ② 导航 + 刷新（SITE-15：数据源弹窗首次必空，必须刷新）
  await runBsk(['navigate', TRADESEARCH_URL, '--session', session, '--json'], { timeoutMs: 90_000 })
  await sleep(5000)
  // reload 需要 context，失败不致命——导航本身已经让页面重载一次
  try {
    const { contextId } = await syncSession(session)
    await runBsk(['reload', '--session', session, '--context', contextId, '--json'], { timeoutMs: 60_000 })
    log('已刷新页面（SITE-15）')
  } catch (error) {
    log(`⚠️ reload 跳过：${error.message}`)
  }
  await sleep(12_000)

  // ③ 页面就绪
  let state = await ev(session, JS_PAGE_STATE)
  record('页面加载', state.url.includes('tradesearch') && state.hasShowBtn, state)

  if (STOP_AFTER === 'load') return finish()

  // ④ 展开面板（x 从 -600 到 0）
  const expand = await ensurePanelOpen(session)
  record('面板展开到 x=0', expand.x === 0, expand)
  if (STOP_AFTER === 'expand') return finish()

  // ⑤ 字段行（按 label 定位，同时记录当前行号以备排查）
  const rows = await ev(session, JS_FIELD_ROWS)
  record('读到字段行', Array.isArray(rows) && rows.length >= 3, { count: rows.length, rows })
  if (DRY_RUN) return finish()

  // ⑥ 数据源：**不走弹窗**，直接调组件方法按 SID 设置（SITE-22 / SITE-23）
  const dsResult = await setDataSourceBySid(session, COUNTRY)
  record('数据源设置', dsResult.ok, dsResult)
  if (STOP_AFTER === 'datasource') return finish()

  // ⑧ 日期范围：先试 fill，写不进去再退回点日历
  const dateResult = await setDateRange(session)
  record('日期范围设置', dateResult.ok, dateResult)
  if (STOP_AFTER === 'date') return finish()

  // ⑨ 海关编码
  const hsResult = await setHsCodes(session)
  record('海关编码设置', hsResult.ok, hsResult)
  if (STOP_AFTER === 'hs') return finish()

  // ⑦ 提交（面板右下角，有 id 的那个）
  const beforeSubmit = await ev(session, JS_PANEL_TAGS)
  report.beforeSubmit = beforeSubmit
  await reliableClick(session, '#condition_panel_confirmbut', '确定')
  await sleep(7000)

  const echo = await ev(session, JS_TOP_ECHO)
  record('提交后结果页出现', echo.hasSearchTab && echo.rowCount > 0, echo)

  // ⑪ 读总数与末页
  const pageInfo = await ev(session, JS_PAGE_INFO)
  report.pageInfo = pageInfo
  log(`结果页：${JSON.stringify(pageInfo)}`)

  return finish()
}

const JS_PAGE_INFO = `(function(){
  var pager = document.querySelector('div.el-pagination.is-background');
  var out = {page: null, total: null, lastPage: null, sizeText: null, nextDisabled: null};
  if (!pager) return JSON.stringify(out);
  var totalEl = pager.querySelector('.el-pagination__total');
  if (totalEl) {
    var m = (totalEl.innerText || '').match(/(\\d[\\d,]*)/);
    if (m) out.total = parseInt(m[1].replace(/,/g, ''), 10);
  }
  var sizeEl = pager.querySelector('.el-pagination__sizes .el-input__inner');
  if (sizeEl) out.sizeText = (sizeEl.value || sizeEl.innerText || '').replace(/\\s+/g, '');
  var nums = pager.querySelectorAll('.el-pager li.number');
  if (nums.length) {
    out.lastPage = parseInt((nums[nums.length - 1].innerText || '').trim(), 10);
  }
  var nx = pager.querySelector('button.btn-next');
  out.nextDisabled = nx ? !!nx.disabled : null;
  var jump = pager.querySelector('.el-pagination__jump input');
  if (jump) out.jumpValue = jump.value;
  return JSON.stringify(out);
})()`

/**
 * 打开数据源弹窗，直到它真的渲染出国家列表。
 *
 * 为什么需要重试（SITE-15）：
 *   弹窗空白不是"偶尔"，而是**经常**发生（实测连续两次都空）。
 *   空白时弹窗壳在、按钮在，但页签和 166 个国家一个都没有。
 *   处置只有一条：刷新页面，重新展开面板，再点一次。
 *
 * 注意每次刷新都必须重新展开面板（刷新会把面板打回收起态）。

/**
 * 按 SID 设置数据源 —— 完全绕开「数据源(进出口)」弹窗。
 *
 * 为什么不用弹窗（SITE-22，2026-12-16 打通）：
 *   那个弹窗经常一打开就空白（显示「无数据」），刷新也救不回。
 *   查到底发现数据在 Vuex store 的 country.tree / country.dic 里，
 *   但面板组件的 sourceList 是空数组——需要 getUserCountries() 按用户权限过滤后填充。
 *
 * 正确路径：
 *   ① vm.getUserCountries()  让 sourceList 从 0 → 305
 *   ② vm.setSID([sid])       面板立刻出现数据源标签
 *
 * 附带好处：SID 是数据主键（越南进口 = 401），比在 166 个 checkbox 里按文本找国家稳得多，
 * 而且不需要刷新页面（刷新会清空已设条件）。
 */
async function setDataSourceBySid(session, countryName) {
  const GET_VM = `
    var p = document.querySelector('.conditionPanel');
    if (!p) return null;
    var el = p, d = 0, vm = null;
    while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
  `

  // ① 查 SID：type=1 是进口源（我们要的就是进口）
  const findSidJs = `(function(){
    var app = document.querySelector('#app');
    if (!app || !app.__vue__) return JSON.stringify({ok:false, reason:'NO_ROOT_VM'});
    var root = app.__vue__;
    while (root.$parent) root = root.$parent;

    var dic = root.$store.state.country.dic;
    var userSid = root.$store.state.user.userSid;
    var allowed = {};
    if (Array.isArray(userSid)) {
      for (var u = 0; u < userSid.length; u++) allowed[String(userSid[u])] = true;
    }

    var keys = Object.keys(dic);
    var hits = [];
    for (var i = 0; i < keys.length; i++) {
      var v = dic[keys[i]];
      if (!v) continue;
      if (String(v.titleCN || '') !== ${JSON.stringify(countryName)}) continue;
      hits.push({
        sid: String(v.value),
        titleCN: v.titleCN,
        type: v.type,
        authorized: !!allowed[String(v.value)],
        continent: v.continent
      });
    }
    var importHits = [];
    for (var k = 0; k < hits.length; k++) {
      if (hits[k].type === 1 && hits[k].authorized) importHits.push(hits[k]);
    }
    return JSON.stringify({
      ok: hits.length > 0,
      allHits: hits,
      pick: importHits[0] || null,
      reason: hits.length === 0 ? 'NOT_FOUND' : (importHits.length === 0 ? 'NO_AUTHORIZED_IMPORT_SID' : '')
    });
  })()`

  const found = await ev(session, findSidJs)
  if (!found.ok || !found.pick) {
    return { ok: false, step: 'findSid', found }
  }
  const sid = found.pick.sid

  // ② 调 getUserCountries 填充 sourceList
  const fillJs = `(function(){
    ${GET_VM}
    if (!vm) return JSON.stringify({ok:false, reason:'NO_PANEL_VM'});
    if (typeof vm.getUserCountries !== 'function') return JSON.stringify({ok:false, reason:'NO_GET_USER_COUNTRIES'});
    try {
      vm.getUserCountries();
      return JSON.stringify({ok:true, sourceListLen: (vm.$data.sourceList || []).length});
    } catch (e) {
      return JSON.stringify({ok:false, reason:'THREW', message: String(e && e.message || e)});
    }
  })()`
  const filled = await ev(session, fillJs)
  if (!filled.ok) return { ok: false, step: 'getUserCountries', sid, filled, found }
  await sleep(1200)

  // ③ setSID 应用
  const applyJs = `(function(){
    ${GET_VM}
    if (!vm) return JSON.stringify({ok:false, reason:'NO_PANEL_VM'});
    if (typeof vm.setSID !== 'function') return JSON.stringify({ok:false, reason:'NO_SET_SID'});
    try {
      vm.setSID([${JSON.stringify(sid)}]);
      return JSON.stringify({ok:true});
    } catch (e) {
      return JSON.stringify({ok:false, reason:'THREW', message: String(e && e.message || e)});
    }
  })()`
  const applied = await ev(session, applyJs)
  await sleep(2000)

  // ④ 验证面板出现标签
  const verifyJs = `(function(){
    var panel = document.querySelector('.conditionPanel');
    if (!panel) return JSON.stringify({ok:false, reason:'NO_PANEL'});
    var rows = panel.querySelectorAll('.el-form-item');
    for (var i = 0; i < rows.length; i++) {
      var lab = rows[i].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
      if (n.indexOf('选择数据源') < 0) continue;
      var tags = rows[i].querySelectorAll('.el-tag');
      var tv = [];
      for (var k = 0; k < tags.length; k++) tv.push((tags[k].innerText || '').trim());
      return JSON.stringify({ok: tv.length > 0, tagCount: tv.length, tags: tv});
    }
    return JSON.stringify({ok:false, reason:'NO_DATASOURCE_ROW'});
  })()`
  const verified = await ev(session, verifyJs)
  const ok = applied.ok && verified.ok && verified.tags.some((t) => t.includes(countryName))

  return { ok, sid, found: found.allHits, filled, applied, verified }
}

async function setDateRange(session) {
  const findJs = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('日期范围') >= 0) {
      var ins = rows[i].querySelectorAll('.el-range-editor input');
      var v = [];
      for (var k = 0; k < ins.length; k++) v.push({v: ins[k].value || '', ro: ins[k].readOnly});
      return JSON.stringify({count: ins.length, values: v});
    }
  }
  return JSON.stringify({count: 0, values: []});
})()`

  const before = await ev(session, findJs)
  log(`  日期控件当前：${JSON.stringify(before)}`)

  // 尝试用原生 setter + input 事件写入（绕开 readonly 且能触发 Vue 绑定）
  const fillJs = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('日期范围') < 0) continue;
    var ins = rows[i].querySelectorAll('.el-range-editor input');
    if (ins.length < 2) return JSON.stringify({ok:false, reason:'INPUT_COUNT'});
    var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    var want = ${JSON.stringify([MONTH_FROM, MONTH_TO])};
    for (var k = 0; k < 2; k++) {
      setter.call(ins[k], want[k]);
      ins[k].dispatchEvent(new Event('input', {bubbles: true}));
      ins[k].dispatchEvent(new Event('change', {bubbles: true}));
    }
    var got = [];
    for (var m = 0; m < 2; m++) got.push(ins[m].value || '');
    return JSON.stringify({ok:true, got: got});
  }
  return JSON.stringify({ok:false, reason:'NO_DATE_ROW'});
})()`

  const filled = await ev(session, fillJs)
  log(`  fill 后：${JSON.stringify(filled)}`)
  await sleep(1500)

  const after = await ev(session, findJs)
  const got = (after.values || []).map((x) => x.v)
  const ok = got[0] === MONTH_FROM && got[1] === MONTH_TO
  return { ok, before, filled, after, method: ok ? 'fill' : 'failed' }
}

/**
 * 设置海关编码。
 *
 * 实测打通的路径（2026-12-16）：
 *   ① 往 .el-select__input 写编码（原生 setter + input 事件，触发 Vue 过滤）
 *   ② 等 2 秒。**不要管 dropdown 的 display:none** —— 选项已经渲染进 DOM 了
 *   ③ 直接对 .el-select-dropdown__item 调 click()，编码变成 .el-tag
 *
 * 之前卡了很久的原因：一直以为必须先「打开下拉」。
 * 实际上 Vue 的 click handler 绑在 li 上，display:none 完全不影响 el.click()；
 * 而真鼠标点击因为元素不可见必然失败（报被遮挡）。
 */
async function setHsCodes(session) {
  const results = []

  const findRow = `
    var rows = document.querySelectorAll('.conditionPanel .el-form-item');
    var row = null;
    for (var i = 0; i < rows.length; i++) {
      var lab = rows[i].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
      if (n.indexOf('海关编码') >= 0) { row = rows[i]; break; }
    }
  `

  const jsHsState = `(function(){
    ${findRow}
    if (!row) return JSON.stringify({found:false});
    var tags = row.querySelectorAll('.el-tag');
    var tv = [];
    for (var k = 0; k < tags.length; k++) tv.push((tags[k].innerText||'').trim());
    var dd = row.querySelector('.el-select-dropdown');
    var items = dd ? dd.querySelectorAll('.el-select-dropdown__item') : [];
    return JSON.stringify({found:true, tagCount: tags.length, tags: tv, optionCount: items.length});
  })()`

  for (const code of HS_CODES) {
    // ① 写值
    const fillJs = `(function(){
      ${findRow}
      if (!row) return JSON.stringify({ok:false, reason:'NO_ROW'});
      var inp = row.querySelector('.el-select__input');
      if (!inp) return JSON.stringify({ok:false, reason:'NO_INPUT'});
      inp.focus();
      var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inp, ${JSON.stringify(code)});
      inp.dispatchEvent(new Event('input', {bubbles:true}));
      return JSON.stringify({ok:true, value: inp.value});
    })()`
    const filled = await ev(session, fillJs)
    await sleep(2000)

    // ② 点选项（不看 display，直接点 li）
    const clickJs = `(function(){
      ${findRow}
      if (!row) return JSON.stringify({ok:false, reason:'NO_ROW'});
      var dd = row.querySelector('.el-select-dropdown');
      if (!dd) return JSON.stringify({ok:false, reason:'NO_DROPDOWN'});
      var items = dd.querySelectorAll('.el-select-dropdown__item');
      if (!items.length) return JSON.stringify({ok:false, reason:'NO_OPTIONS'});

      var target = null;
      for (var i = 0; i < items.length; i++) {
        if (((items[i].innerText||'').trim()).indexOf(${JSON.stringify(code)}) >= 0) { target = items[i]; break; }
      }
      if (!target) target = items[0];
      target.click();
      return JSON.stringify({ok:true, clicked: (target.innerText||'').trim()});
    })()`
    const clicked = await ev(session, clickJs)
    await sleep(1800)

    const state = await ev(session, jsHsState)
    results.push({ code, filled, clicked, state })
    log(`  编码 ${code} → ${JSON.stringify(state.tags)}`)
  }

  const finalState = await ev(session, jsHsState)
  const allTags = finalState.tags || []
  const ok = HS_CODES.every((c) => allTags.some((t) => t.includes(c)))
  return { ok, results, finalTags: allTags }
}

function finish() {
  report.ok = report.steps.every((s) => s.ok)
  console.log(JSON.stringify(report, null, 2))
  process.exit(report.ok ? 0 : 1)
}

main().catch((error) => {
  report.error = String(error?.message || error)
  console.log(JSON.stringify(report, null, 2))
  process.exit(3)
})
