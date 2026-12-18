// 采集 10 页验证（越南 / 85235111 / 2024-01~2024-06）
//
// 目标：验证「能不能稳定取数」，不是刷量。
//
// 已固化的做法：
//   · 禁动画（SITE-16）
//   · 面板开关键只点一次（SITE-17）
//   · 数据源走组件 setSID（SITE-22/23）—— 弹窗空白太频繁，实测 3 轮里 1 轮必空
//   · 日期写 yyyyMM 到 SearchModelArr（SITE-26）
//   · 海关编码点 li（SITE-21）
//   · 共N条读 .datatotal（SITE-27）
//   · 真分页器 = 可见 + is-background + 有 jump（SITE-28）
//   · 页大小改 30（SITE-29）
//   · 跳页框翻页 + 三判据（SITE-30）
//
// 每一页都过三判据才落盘；任一页不过就停手，不重试、不猜。

import { resumeSession, evaluate, sleep } from '../plugin/lib/bsk.js'
import fs from 'node:fs'
import { createHash } from 'node:crypto'

const url = 'https://g6.globalwits.cn/tradesearch/index'
const PAGES = Number(process.env.PAGES || 10)
const PAGE_SIZE = 30
const OUT_DIR = 'D:/dsh工作区/外贸客户开发/_probe/pages'
const REPORT = 'D:/dsh工作区/外贸客户开发/_probe/crawl-10pages.json'

fs.mkdirSync(OUT_DIR, { recursive: true })

const lines = []
const report = { startedAt: new Date().toISOString(), settings: { PAGES, PAGE_SIZE }, steps: [], pages: [] }
const say = (...a) => {
  const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')
  console.log(s); lines.push(s)
}
function asObj(v) {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch { return { raw: v, scalar: v } } }
  return { raw: v, scalar: v }
}
async function ev(s, js) {
  const { value } = await evaluate(s, js, { unverified: true, url })
  return asObj(value)
}
async function evRaw(s, js) {
  const { value } = await evaluate(s, js, { unverified: true, url })
  return value
}
function fp(rows) {
  return createHash('sha1').update(JSON.stringify(rows)).digest('hex').slice(0, 16)
}
function save() {
  fs.writeFileSync(REPORT, JSON.stringify({ ...report, lines, updatedAt: new Date().toISOString() }, null, 2), 'utf8')
}

// ---------- JS 片段 ----------
const JS_KILL = `(function(){
  var id='bsk-no-anim';
  if(document.getElementById(id)) return 'already';
  var st=document.createElement('style');
  st.id=id; st.textContent='*{transition:none !important;animation:none !important;}';
  document.head.appendChild(st); return 'injected';
})()`

const JS_PANEL_X = `(function(){
  var p=document.querySelector('.conditionPanel');
  if(!p) return 'NO_PANEL';
  return String(Math.round(p.getBoundingClientRect().x));
})()`

const GET_VM = `
  var p = document.querySelector('.conditionPanel');
  var vm = null;
  if (p) {
    var el = p, d = 0;
    while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
  }
`

/** 读总数、真分页器、当前页、结果行 —— 一次拿全，减少调用次数。 */
const JS_STATE = `(function(){
  // ① 总数：站点自己的 .datatotal
  var totalEl = document.querySelector('.pagination-container .datatotal');
  var totalText = totalEl ? (totalEl.innerText || '').trim() : null;
  var total = null;
  if (totalText) {
    var m = totalText.match(/\\d[\\d,]*/);
    if (m && m[0]) total = parseInt(m[0].replace(/,/g,''), 10);
  }

  // ② 真分页器：可见 + is-background + 有 jump
  var real = null;
  var all = document.querySelectorAll('.el-pagination.is-background');
  for (var i = 0; i < all.length; i++) {
    var r = all[i].getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(all[i]).display !== 'none'
        && all[i].querySelector('.el-pagination__jump')) { real = all[i]; break; }
  }
  if (!real && all.length === 1) real = all[0];

  var lastPage = null, activePage = null, sizeValue = null, jumpValue = null;
  if (real) {
    var nums = real.querySelectorAll('.el-pager li.number');
    if (nums.length) {
      var last = parseInt((nums[nums.length-1].innerText||'').trim(), 10);
      if (Number.isFinite(last)) lastPage = last;
    }
    var act = real.querySelector('.el-pager li.active');
    if (act) {
      var a2 = parseInt((act.innerText||'').trim(), 10);
      if (Number.isFinite(a2)) activePage = a2;
    }
    var jump = real.querySelector('.el-pagination__jump input');
    if (jump) {
      jumpValue = jump.value;
      var j2 = parseInt(String(jump.value||'').trim(), 10);
      if (Number.isFinite(j2)) activePage = j2;
    }
    var sz = real.querySelector('.el-pagination__sizes input');
    if (sz) sizeValue = sz.value;
  }

  // ③ 结果行
  var tab = document.querySelector('#searchTab');
  var rows = [];
  if (tab) {
    var trs = tab.querySelectorAll('tbody tr');
    for (var t = 0; t < trs.length; t++) {
      var tds = trs[t].querySelectorAll('td');
      if (!tds.length) continue;
      var cells = [];
      for (var c = 0; c < tds.length; c++) cells.push((tds[c].innerText||'').replace(/\\s+/g,' ').trim());
      rows.push(cells);
    }
  }

  return JSON.stringify({
    totalText: totalText,
    total: total,
    lastPage: lastPage,
    activePage: activePage,
    sizeValue: sizeValue,
    jumpValue: jumpValue,
    rowCount: rows.length,
    firstSerial: rows.length ? rows[0][0] : null,
    rows: rows
  });
})()`

const JS_ECHO = `(function(){
  var body = document.body.innerText.replace(/\\s+/g, ' ');
  var month = body.match(/\\u6708\\u4efd\\u5728\\s*\\d{6}\\s*\\u5230\\s*\\d{6}\\s*\\u4e4b\\u95f4/);
  var ds = body.match(/\\u6570\\u636e\\u6e90=[^\\s]{1,30}/);
  var hs = body.match(/\\u6d77\\u5173\\u7f16\\u7801\\u4ee5\\d+\\u5f00\\u5934/);
  return JSON.stringify({
    monthEcho: month ? month[0] : null,
    dataSourceEcho: ds ? ds[0] : null,
    hsEcho: hs ? hs[0] : null
  });
})()`

// 跳页
function jsJumpTo(page) {
  return `(function(){
    var real = null;
    var all = document.querySelectorAll('.el-pagination.is-background');
    for (var i = 0; i < all.length; i++) {
      var r = all[i].getBoundingClientRect();
      if (r.width > 0 && all[i].querySelector('.el-pagination__jump')) { real = all[i]; break; }
    }
    if (!real && all.length === 1) real = all[0];
    if (!real) return JSON.stringify({ok:false, reason:'NO_PAGER'});
    var jump = real.querySelector('.el-pagination__jump input');
    if (!jump) return JSON.stringify({ok:false, reason:'NO_JUMP'});
    jump.focus();
    var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
    setter.call(jump, '${page}');
    jump.dispatchEvent(new Event('input', {bubbles:true}));
    jump.dispatchEvent(new Event('change', {bubbles:true}));
    jump.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', code:'Enter', keyCode:13, which:13, bubbles:true, cancelable:true}));
    jump.dispatchEvent(new KeyboardEvent('keyup', {key:'Enter', code:'Enter', keyCode:13, which:13, bubbles:true, cancelable:true}));
    return JSON.stringify({ok:true});
  })()`
}

// 设页大小 30
const JS_SET_SIZE_30 = `(function(){
  var real = null;
  var all = document.querySelectorAll('.el-pagination.is-background');
  for (var i = 0; i < all.length; i++) {
    var r = all[i].getBoundingClientRect();
    if (r.width > 0 && all[i].querySelector('.el-pagination__jump')) { real = all[i]; break; }
  }
  if (!real && all.length === 1) real = all[0];
  if (!real) return JSON.stringify({ok:false, reason:'NO_PAGER'});
  var sizes = real.querySelector('.el-pagination__sizes');
  if (!sizes) return JSON.stringify({ok:false, reason:'NO_SIZES'});

  // 已开就直接选项，没开先点一下
  var dds = document.querySelectorAll('.el-select-dropdown');
  var found = false;
  for (var d = 0; d < dds.length; d++) {
    var items = dds[d].querySelectorAll('.el-select-dropdown__item');
    for (var k = 0; k < items.length; k++) {
      var t = (items[k].innerText||'').trim();
      if (t.indexOf('30') >= 0 && t.indexOf('\\u9875') >= 0) {
        items[k].click();
        found = true;
        break;
      }
    }
    if (found) break;
  }
  if (found) return JSON.stringify({ok:true, mode:'direct'});

  var inp = sizes.querySelector('.el-input__inner') || sizes.querySelector('input');
  if (!inp) return JSON.stringify({ok:false, reason:'NO_SIZES_INPUT'});
  var r2 = inp.getBoundingClientRect();
  var o = {bubbles:true, cancelable:true, clientX:r2.x+r2.width/2, clientY:r2.y+r2.height/2, view:window, button:0};
  inp.dispatchEvent(new MouseEvent('mousedown', o));
  inp.dispatchEvent(new MouseEvent('mouseup', o));
  inp.click();
  return JSON.stringify({ok:true, mode:'opened'});
})()`

/** 打开下拉后，点 30 条/页。 */
const JS_PICK_30 = `(function(){
  var dds = document.querySelectorAll('.el-select-dropdown');
  for (var d = 0; d < dds.length; d++) {
    var items = dds[d].querySelectorAll('.el-select-dropdown__item');
    for (var k = 0; k < items.length; k++) {
      var t = (items[k].innerText||'').trim();
      if (t.indexOf('30') >= 0 && t.indexOf('\\u9875') >= 0) {
        items[k].click();
        return JSON.stringify({ok:true, clicked:t});
      }
    }
  }
  return JSON.stringify({ok:false, reason:'NO_30'});
})()`

async function waitFor(fn, { tries = 15, gapMs = 1500, label = '' } = {}) {
  for (let i = 1; i <= tries; i += 1) {
    const v = await fn()
    if (v) return { ok: true, value: v, tries: i }
    await sleep(gapMs)
  }
  return { ok: false, tries }
}

async function main() {
  const s = (await resumeSession('', { url })).session
  say('session =', s)
  report.session = s
  await sleep(14000)

  // ---------- 1. 登录 ----------
  const login = await ev(s, `(function(){return JSON.stringify({url:location.href, isLogin:location.href.indexOf('/login')>=0});})()`)
  say('登录 =', JSON.stringify(login))
  report.steps.push({ step: '登录检查', ok: !login.isLogin })
  if (login.isLogin) { save(); process.exit(1) }

  // ---------- 2. 禁动画 + 展开面板 ----------
  await ev(s, JS_KILL)
  let x = String(await evRaw(s, JS_PANEL_X))
  if (x !== '0') {
    await ev(s, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
    const w = await waitFor(async () => String(await evRaw(s, JS_PANEL_X)) === '0', { tries: 10, label: 'panelX' })
    x = w.ok ? '0' : x
  }
  say('面板 x =', x)
  report.steps.push({ step: '面板展开', ok: x === '0' })
  save()
  if (x !== '0') { say('❌ 面板打不开'); save(); process.exit(1) }

  // ---------- 3. 数据源（组件方式，SITE-22） ----------
  const ds = await ev(s, `(function(){
    ${GET_VM}
    if (!vm) return JSON.stringify({ok:false, reason:'NO_VM'});
    vm.getUserCountries();
    vm.setSID(['401']);
    return JSON.stringify({ok:true, sourceListLen:(vm.$data.sourceList||[]).length});
  })()`)
  await sleep(1500)
  const dsTags = await ev(s, `(function(){
    var rows = document.querySelectorAll('.conditionPanel .el-form-item');
    for (var i = 0; i < rows.length; i++) {
      var lab = rows[i].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
      if (n.indexOf('\\u9009\\u62e9\\u6570\\u636e\\u6e90') < 0) continue;
      var t = rows[i].querySelectorAll('.el-tag');
      var v = []; for (var k=0;k<t.length;k++) v.push((t[k].innerText||'').trim());
      return JSON.stringify({tags:v});
    }
    return JSON.stringify({tags:[]});
  })()`)
  say('数据源 =', JSON.stringify(dsTags))
  report.steps.push({ step: '数据源 SID 401 = 越南', ok: (dsTags.tags || []).includes('越南'), detail: { ds, dsTags } })
  save()
  if (!(dsTags.tags || []).includes('越南')) { say('❌ 数据源设置失败'); save(); process.exit(1) }

  // ---------- 4. 日期（yyyyMM） ----------
  const dateRpt = await ev(s, `(function(){
    ${GET_VM}
    if (!vm) return JSON.stringify({ok:false});
    var d = vm.$data, want = ['202401','202406'];
    if (d.dateObj_SimpleCondition) d.dateObj_SimpleCondition.FieldValue = want.slice();
    if (d.dateObj_SimpleCondition_Dialog) d.dateObj_SimpleCondition_Dialog.FieldValue = want.slice();
    var arr = d.SearchModelArr || [], touched = 0;
    for (var i=0;i<arr.length;i++){
      var con = arr[i].SearchCon || [];
      for (var j=0;j<con.length;j++){
        var ks = con[j].FieldESKey || [];
        for (var k=0;k<ks.length;k++){
          if (String(ks[k]).toLowerCase().indexOf('month')>=0) { con[j].FieldValue = want.slice(); touched++; break; }
        }
      }
    }
    return JSON.stringify({ok:true, searchModelTouched: touched});
  })()`)
  say('日期 =', JSON.stringify(dateRpt))
  report.steps.push({ step: '日期 202401~202406', ok: dateRpt.ok && dateRpt.searchModelTouched > 0, detail: dateRpt })
  save()

  // ---------- 5. 海关编码 ----------
  await ev(s, `(function(){
    var rows=document.querySelectorAll('.conditionPanel .el-form-item');
    for(var i=0;i<rows.length;i++){
      var lab=rows[i].querySelector('.el-form-item__label');
      var n=lab?(lab.innerText||'').replace(/\\s+/g,''):'';
      if(n.indexOf('\\u6d77\\u5173\\u7f16\\u7801')<0)continue;
      var inp=rows[i].querySelector('.el-select__input');
      if(!inp)continue;
      inp.focus();
      var setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      setter.call(inp,'85235111');
      inp.dispatchEvent(new Event('input',{bubbles:true}));
      break;
    }
    return 'ok';
  })()`)
  await sleep(2200)

  const hsClick = await ev(s, `(function(){
    var rows=document.querySelectorAll('.conditionPanel .el-form-item');
    for(var i=0;i<rows.length;i++){
      var lab=rows[i].querySelector('.el-form-item__label');
      var n=lab?(lab.innerText||'').replace(/\\s+/g,''):'';
      if(n.indexOf('\\u6d77\\u5173\\u7f16\\u7801')<0)continue;
      var dd=rows[i].querySelector('.el-select-dropdown');
      var items=dd?dd.querySelectorAll('.el-select-dropdown__item'):[];
      if(!items.length) return JSON.stringify({ok:false, reason:'NO_OPTIONS'});
      items[0].click();
      return JSON.stringify({ok:true, clicked:(items[0].innerText||'').trim()});
    }
    return JSON.stringify({ok:false, reason:'NO_ROW'});
  })()`)
  await sleep(1500)

  const hsTags = await ev(s, `(function(){
    var rows=document.querySelectorAll('.conditionPanel .el-form-item');
    for(var i=0;i<rows.length;i++){
      var lab=rows[i].querySelector('.el-form-item__label');
      var n=lab?(lab.innerText||'').replace(/\\s+/g,''):'';
      if(n.indexOf('\\u6d77\\u5173\\u7f16\\u7801')<0)continue;
      var t=rows[i].querySelectorAll('.el-tag');
      var v=[]; for(var k=0;k<t.length;k++) v.push((t[k].innerText||'').trim());
      return JSON.stringify({tags:v});
    }
    return JSON.stringify({tags:[]});
  })()`)
  say('海关编码 =', JSON.stringify(hsTags))
  report.steps.push({ step: '海关编码 85235111', ok: (hsTags.tags||[]).some(v=>v.includes('85235111')), detail: { hsClick, hsTags } })
  save()
  if (!(hsTags.tags||[]).some(v=>v.includes('85235111'))) { say('❌ 海关编码失败'); save(); process.exit(1) }

  // ---------- 6. 提交 ----------
  say('\n=== 提交 ===')
  await ev(s, `(function(){var b=document.querySelector('#condition_panel_confirmbut');if(b)b.click();return 1;})()`)

  const gotRows = await waitFor(async () => {
    const st = await ev(s, JS_STATE)
    return st.rowCount > 0 ? st : null
  }, { tries: 15, gapMs: 2000 })
  if (!gotRows.ok) { say('❌ 提交后无结果'); report.steps.push({ step: '提交', ok: false }); save(); process.exit(1) }

  let st = gotRows.value
  const echo = await ev(s, JS_ECHO)
  say('顶部回显 =', JSON.stringify(echo))
  say(`共N条 = ${st.totalText} → ${st.total}；末页 = ${st.lastPage}；页大小 = ${st.sizeValue}`)

  const echoOk = echo.monthEcho && echo.monthEcho.includes('202401') && echo.monthEcho.includes('202406')
    && echo.dataSourceEcho && echo.dataSourceEcho.includes('越南')
    && echo.hsEcho && echo.hsEcho.includes('85235111')
  report.steps.push({ step: '提交并核对回显', ok: echoOk, detail: { echo, total: st.total, lastPage: st.lastPage } })
  report.total = st.total
  report.totalText = st.totalText
  save()
  if (!echoOk) { say('❌ 回显与目标不一致，停手'); save(); process.exit(1) }

  // ---------- 7. 触顶判定 ----------
  const capped = st.total !== null && st.total >= 10000
  say(`触顶判定：${st.total} vs 10000 → ${capped ? '⚠️ 触顶' : '✅ 未触顶'}`)
  report.capped = capped
  report.steps.push({ step: '触顶判定', ok: true, detail: { total: st.total, hardCap: 10000, capped } })
  save()

  // ---------- 8. 设页大小 30 ----------
  say('\n=== 设页大小 30 ===')
  const setSize = await ev(s, JS_SET_SIZE_30)
  say('  设页大小 =', JSON.stringify(setSize))
  if (setSize.mode === 'opened') {
    await sleep(1500)
    const pick = await ev(s, JS_PICK_30)
    say('  点 30 =', JSON.stringify(pick))
  }
  const sized = await waitFor(async () => {
    const x2 = await ev(s, JS_STATE)
    return (x2.sizeValue || '').includes('30') && x2.rowCount >= 30 ? x2 : null
  }, { tries: 12, gapMs: 2000 })
  if (!sized.ok) { say('❌ 页大小没改成 30'); report.steps.push({ step: '设页大小', ok: false, detail: setSize }); save(); process.exit(1) }
  st = sized.value
  say(`✅ 页大小 = ${st.sizeValue}，行数 = ${st.rowCount}，末页 = ${st.lastPage}`)
  report.steps.push({ step: '设页大小 30', ok: true, detail: { sizeValue: st.sizeValue, rowCount: st.rowCount, lastPage: st.lastPage } })
  report.lastPageAt30 = st.lastPage
  save()

  // ---------- 9. 逐页取数 ----------
  say(`\n=== 开始取 ${PAGES} 页 ===`)
  let prevFp = null
  let prevFirstSerial = null

  for (let page = 1; page <= PAGES; page += 1) {
    // 翻页（第 1 页不用翻）
    if (page > 1) {
      await ev(s, jsJumpTo(page))
      const moved = await waitFor(async () => {
        const x2 = await ev(s, JS_STATE)
        return x2.activePage === page && x2.rowCount > 0 ? x2 : null
      }, { tries: 15, gapMs: 1500 })
      if (!moved.ok) {
        say(`❌ 第 ${page} 页翻页失败`)
        report.steps.push({ step: `翻到第 ${page} 页`, ok: false })
        save(); process.exit(1)
      }
      st = moved.value
    }

    const expectedSerial = String(PAGE_SIZE * page - (PAGE_SIZE - 1))
    const fingerprint = fp(st.rows)
    const checks = {
      serialOk: st.firstSerial === expectedSerial,
      fingerprintChanged: prevFp === null ? null : fingerprint !== prevFp,
      uiPageOk: st.activePage === page,
      rowCountOk: st.rowCount === PAGE_SIZE || page === Math.ceil((st.total || 0) / PAGE_SIZE),
    }
    const pass = checks.serialOk && checks.uiPageOk && checks.rowCountOk
      && (checks.fingerprintChanged === null || checks.fingerprintChanged)

    say(`  第 ${page} 页：行 ${st.rowCount} 首序号 ${st.firstSerial}(期望 ${expectedSerial}) 指纹 ${fingerprint} ${pass ? '✅' : '❌'}`)
    if (!pass) say(`    判据：${JSON.stringify(checks)}`)

    const record = {
      page,
      rowCount: st.rowCount,
      firstSerial: st.firstSerial,
      expectedSerial,
      fingerprint,
      previousFingerprint: prevFp,
      activePage: st.activePage,
      checks,
      ok: pass,
      rows: st.rows,
    }
    report.pages.push(record)

    // 落盘这一页
    fs.writeFileSync(`${OUT_DIR}/page-${String(page).padStart(3, '0')}.json`, JSON.stringify(record, null, 2), 'utf8')

    if (!pass) { say('❌ 三判据未通过，停手'); save(); process.exit(1) }

    prevFp = fingerprint
    prevFirstSerial = st.firstSerial
    save()
  }

  // ---------- 10. 汇总 ----------
  const totalRows = report.pages.reduce((a, p) => a + p.rowCount, 0)
  say(`\n=== 汇总 ===`)
  say(`取了 ${report.pages.length} 页，共 ${totalRows} 行`)
  say(`站点报总数 ${report.total}（${report.totalText}），本批覆盖 ${report.pages.length * PAGE_SIZE} 条以内`)
  say(`判据：全部 ${report.pages.every(p => p.ok) ? '✅ 通过' : '❌ 有失败'}`)

  report.summary = {
    pagesFetched: report.pages.length,
    rowsFetched: totalRows,
    siteTotal: report.total,
    allChecksPassed: report.pages.every(p => p.ok),
    fingerprints: report.pages.map(p => p.fingerprint),
    serials: report.pages.map(p => p.firstSerial),
  }
  report.finishedAt = new Date().toISOString()
  save()
  say('\n写入 ' + REPORT)
  say('每页明细在 ' + OUT_DIR)
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); save(); process.exit(3) })
