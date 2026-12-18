// S1+S2 端到端验证：设条件 → 提交 → 读分页 → 设页大小 → 取一页 → 翻页自证
//
// 目的：证明「慧思采集在 DSH 上能实现」，不是刷数据量。
//
// 已验证可用的技术点（都写进 lib/rules.js 了）：
//   · 禁动画（SITE-16）
//   · 面板开关键只点一次（SITE-17）
//   · 数据源走 setSID 不走弹窗（SITE-22/23）
//   · 日期写 yyyyMM 进 SearchModelArr（SITE-26，本轮新增）
//   · 海关编码点 li（SITE-21）
//
// 本轮要验的：
//   · 提交后结果是否真的按目标条件返回
//   · 「共N条」到底存不存在（实测 totalText=null，怀疑改版了）
//   · 分页器 11 个里哪个是真的、能否设 30 条/页
//   · 翻页三判据是否可用

import { resumeSession, evaluate, sleep } from '../plugin/lib/bsk.js'
import fs from 'node:fs'

const url = 'https://g6.globalwits.cn/tradesearch/index'
const OUT = 'D:/dsh工作区/外贸客户开发/_probe/e2e-result.json'
const lines = []
const result = { steps: [], data: {} }

const say = (...a) => {
  const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')
  console.log(s); lines.push(s)
}
function asObj(v) {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch { return { raw: v } } }
  return { raw: v }
}
async function ev(s, js) {
  const { value } = await evaluate(s, js, { unverified: true, url })
  return asObj(value)
}
function save() {
  fs.writeFileSync(OUT, JSON.stringify({ ...result, lines }, null, 2), 'utf8')
  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/e2e-result.log', lines.join('\n'), 'utf8')
}

const JS_KILL = `(function(){
  var id='bsk-no-anim';
  if(document.getElementById(id)) return 'already';
  var st=document.createElement('style');
  st.id=id; st.textContent='*{transition:none !important;animation:none !important;}';
  document.head.appendChild(st); return 'injected';
})()`

const JS_X = `(function(){var p=document.querySelector('.conditionPanel');if(!p)return 'NO';return String(Math.round(p.getBoundingClientRect().x));})()`

const GET_VM = `
  var p = document.querySelector('.conditionPanel');
  var vm = null;
  if (p) {
    var el = p, d = 0;
    while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
  }
`

// 真分页器：可见 + is-background + 有 jump 输入框
const JS_REAL_PAGER = `(function(){
  var all = document.querySelectorAll('.el-pagination.is-background');
  var real = null;
  for (var i = 0; i < all.length; i++) {
    var r = all[i].getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(all[i]).display !== 'none') {
      if (all[i].querySelector('.el-pagination__jump')) { real = all[i]; break; }
    }
  }
  if (!real) return JSON.stringify({found:false, bgCount: all.length});
  var nums = real.querySelectorAll('.el-pager li.number');
  var last = nums.length ? (nums[nums.length-1].innerText||'').trim() : null;
  var active = real.querySelector('.el-pager li.active');
  var total = real.querySelector('.el-pagination__total');
  var jump = real.querySelector('.el-pagination__jump input');
  var sizeIn = real.querySelector('.el-pagination__sizes input');
  var next = real.querySelector('button.btn-next');
  return JSON.stringify({
    found: true,
    numberCount: nums.length,
    lastPage: last,
    activePage: active ? (active.innerText||'').trim() : null,
    totalText: total ? (total.innerText||'').trim() : null,
    hasTotalEl: !!total,
    jumpValue: jump ? jump.value : null,
    sizeValue: sizeIn ? sizeIn.value : null,
    nextDisabled: next ? !!next.disabled : null,
    fullText: (real.innerText||'').replace(/\\s+/g,' '),
    parentCls: real.parentElement ? String(real.parentElement.className) : null
  });
})()`

// 结果行
const JS_ROWS = `(function(){
  var tab = document.querySelector('#searchTab');
  if (!tab) return JSON.stringify({found:false, reason:'NO_TAB'});
  var trs = tab.querySelectorAll('tbody tr');
  var rows = [];
  for (var i = 0; i < trs.length; i++) {
    var tds = trs[i].querySelectorAll('td');
    if (!tds.length) continue;
    var cells = [];
    for (var j = 0; j < tds.length; j++) cells.push((tds[j].innerText||'').replace(/\\s+/g,' ').trim());
    rows.push(cells);
  }
  // 分页器页码
  var all = document.querySelectorAll('.el-pagination.is-background');
  var page = null, lastPage = null;
  for (var k = 0; k < all.length; k++) {
    var r = all[k].getBoundingClientRect();
    if (r.width > 0 && all[k].querySelector('.el-pagination__jump')) {
      var nums = all[k].querySelectorAll('.el-pager li.number');
      page = nums.length ? (nums[nums.length-1].innerText||'').trim() : null;
      var jump = all[k].querySelector('.el-pagination__jump input');
      if (jump) page = jump.value || page;
      break;
    }
  }
  return JSON.stringify({found:true, rowCount: rows.length, rows: rows, currentPage: page});
})()`

// 顶部条件回显
const JS_ECHO = `(function(){
  var body = document.body.innerText.replace(/\\s+/g, ' ');
  var month = body.match(/月份在\\s*\\d{6}\\s*到\\s*\\d{6}\\s*之间/);
  var ds = body.match(/数据源=[^\\s]{1,30}/);
  var hs = body.match(/海关编码以\\d+开头/);
  return JSON.stringify({
    monthEcho: month ? month[0] : null,
    dataSourceEcho: ds ? ds[0] : null,
    hsEcho: hs ? hs[0] : null
  });
})()`

async function main() {
  const s = (await resumeSession('', { url })).session
  say('session =', s)
  result.session = s
  await sleep(14000)

  // ---- 登录检查 ----
  const login = await ev(s, `(function(){return JSON.stringify({url:location.href, isLogin:location.href.indexOf('/login')>=0});})()`)
  say('登录 =', JSON.stringify(login))
  result.steps.push({ step: '登录检查', ok: !login.isLogin })
  if (login.isLogin) { save(); process.exit(1) }

  await ev(s, JS_KILL)

  if (String(await ev(s, JS_X)) !== '0') {
    await ev(s, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
    await sleep(2500)
  }
  const px = await ev(s, JS_X)
  say('面板 x =', JSON.stringify(px))
  result.steps.push({ step: '面板展开', ok: String(px) === '0' })
  save()

  // ---- 数据源：SID 401 = 越南进口 ----
  const ds = await ev(s, `(function(){
    ${GET_VM}
    if (!vm) return JSON.stringify({ok:false, reason:'NO_VM'});
    vm.getUserCountries();
    vm.setSID(['401']);
    return JSON.stringify({ok:true});
  })()`)
  await sleep(1500)
  const dsTags = await ev(s, `(function(){
    var rows = document.querySelectorAll('.conditionPanel .el-form-item');
    for (var i = 0; i < rows.length; i++) {
      var lab = rows[i].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
      if (n.indexOf('选择数据源') < 0) continue;
      var t = rows[i].querySelectorAll('.el-tag');
      var v = []; for (var k=0;k<t.length;k++) v.push((t[k].innerText||'').trim());
      return JSON.stringify({tags:v});
    }
    return JSON.stringify({tags:[]});
  })()`)
  say('数据源 =', JSON.stringify(dsTags))
  result.steps.push({ step: '数据源 SID 401', ok: (dsTags.tags||[]).includes('越南'), detail: dsTags })
  save()

  // ---- 日期：写 yyyyMM ----
  const dateRpt = await ev(s, `(function(){
    ${GET_VM}
    if (!vm) return JSON.stringify({ok:false});
    var d = vm.$data, want = ['202401','202406'];
    var r = {};
    if (d.dateObj_SimpleCondition) { d.dateObj_SimpleCondition.FieldValue = want.slice(); r.a = want.slice(); }
    if (d.dateObj_SimpleCondition_Dialog) { d.dateObj_SimpleCondition_Dialog.FieldValue = want.slice(); }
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
    r.searchModelTouched = touched;
    return JSON.stringify({ok:true, r:r});
  })()`)
  await sleep(1500)
  say('日期 =', JSON.stringify(dateRpt))
  result.steps.push({ step: '日期 yyyyMM', ok: dateRpt.ok && dateRpt.r.searchModelTouched > 0, detail: dateRpt })
  save()

  // ---- 海关编码 ----
  const hs = await ev(s, `(function(){
    var rows = document.querySelectorAll('.conditionPanel .el-form-item');
    var row = null;
    for (var i=0;i<rows.length;i++){
      var lab = rows[i].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
      if (n.indexOf('海关编码')>=0) { row = rows[i]; break; }
    }
    if (!row) return JSON.stringify({ok:false, reason:'NO_ROW'});
    var inp = row.querySelector('.el-select__input');
    if (!inp) return JSON.stringify({ok:false, reason:'NO_INPUT'});
    inp.focus();
    var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
    setter.call(inp, '85235111');
    inp.dispatchEvent(new Event('input', {bubbles:true}));
    return JSON.stringify({ok:true});
  })()`)
  await sleep(2000)
  const hsClick = await ev(s, `(function(){
    var rows = document.querySelectorAll('.conditionPanel .el-form-item');
    var row = null;
    for (var i=0;i<rows.length;i++){
      var lab = rows[i].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
      if (n.indexOf('海关编码')>=0) { row = rows[i]; break; }
    }
    if (!row) return JSON.stringify({ok:false});
    var dd = row.querySelector('.el-select-dropdown');
    var items = dd ? dd.querySelectorAll('.el-select-dropdown__item') : [];
    if (!items.length) return JSON.stringify({ok:false, reason:'NO_OPTIONS'});
    items[0].click();
    return JSON.stringify({ok:true, clicked:(items[0].innerText||'').trim()});
  })()`)
  await sleep(1500)
  const hsTags = await ev(s, `(function(){
    var rows = document.querySelectorAll('.conditionPanel .el-form-item');
    for (var i=0;i<rows.length;i++){
      var lab = rows[i].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
      if (n.indexOf('海关编码')<0) continue;
      var t = rows[i].querySelectorAll('.el-tag');
      var v = []; for (var k=0;k<t.length;k++) v.push((t[k].innerText||'').trim());
      return JSON.stringify({tags:v});
    }
    return JSON.stringify({tags:[]});
  })()`)
  say('海关编码 =', JSON.stringify(hsTags))
  result.steps.push({ step: '海关编码', ok: (hsTags.tags||[]).some(x=>x.includes('85235111')), detail: {hs, hsClick, hsTags} })
  save()

  // ---- 提交 ----
  say('\n=== 提交 ===')
  await ev(s, `(function(){var b=document.querySelector('#condition_panel_confirmbut');if(b)b.click();return 1;})()`)

  // 等结果：轮询行数变化
  let rowsState = null
  for (let i = 1; i <= 15; i += 1) {
    await sleep(2000)
    rowsState = await ev(s, JS_ROWS)
    if (rowsState.found && rowsState.rowCount > 0) break
  }
  say('结果行数 =', rowsState.rowCount, '当前页 =', rowsState.currentPage)

  const echo = await ev(s, JS_ECHO)
  say('顶部回显 =', JSON.stringify(echo))

  const pager = await ev(s, JS_REAL_PAGER)
  say('分页器 =', JSON.stringify(pager, null, 1))

  result.steps.push({
    step: '提交并出结果',
    ok: rowsState.found && rowsState.rowCount > 0,
    detail: { rowCount: rowsState.rowCount, echo },
  })
  result.data.echo = echo
  result.data.pager = pager
  result.data.page1 = { rowCount: rowsState.rowCount, rows: rowsState.rows.slice(0, 3), currentPage: rowsState.currentPage }
  save()

  say('\n=== 完成，写入 ' + OUT + ' ===')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); save(); process.exit(3) })
