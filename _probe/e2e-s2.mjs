// S2 验证：设页大小 → 翻页 → 三判据自证
//
// 上一轮结果（2026-12-16）：
//   · 提交成功，10 行，lastPage=267，activePage=1
//   · **hasTotalEl: false** ← 「共N条」元素已不存在！
//   · fullText = "12345678910267 前往页"（11 个页码 + 前往页，没有总数）
//
// 这意味着素材里那套「读共N条判断触顶」的做法**已经失效**。
// 本轮要验证替代方案：用 lastPage × pageSize 反推总数。
//
// 验证点：
//   ① 页大小改成 30 → lastPage 是否变成 ceil(总数/30)
//   ② 改完「共N条」位置是否冒出总数
//   ③ 跳页框翻到第 2 页 → 首行序号是否 = 31
//   ④ 行集指纹是否变化

import { resumeSession, evaluate, sleep } from '../plugin/lib/bsk.js'
import fs from 'node:fs'
import { createHash } from 'node:crypto'

const url = 'https://g6.globalwits.cn/tradesearch/index'
const OUT = 'D:/dsh工作区/外贸客户开发/_probe/s2-result.json'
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
}
function fp(rows) {
  return createHash('sha1').update(JSON.stringify(rows)).digest('hex').slice(0, 16)
}

const GET_VM = `
  var p = document.querySelector('.conditionPanel');
  var vm = null;
  if (p) {
    var el = p, d = 0;
    while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
  }
`

const JS_PAGER = `(function(){
  var all = document.querySelectorAll('.el-pagination.is-background');
  var real = null;
  for (var i = 0; i < all.length; i++) {
    var r = all[i].getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(all[i]).display !== 'none' && all[i].querySelector('.el-pagination__jump')) {
      real = all[i]; break;
    }
  }
  if (!real) return JSON.stringify({found:false});
  var nums = real.querySelectorAll('.el-pager li.number');
  var last = nums.length ? (nums[nums.length-1].innerText||'').trim() : null;
  var active = real.querySelector('.el-pager li.active');
  var total = real.querySelector('.el-pagination__total');
  var jump = real.querySelector('.el-pagination__jump input');
  var sizeIn = real.querySelector('.el-pagination__sizes input');
  var next = real.querySelector('button.btn-next');
  var prev = real.querySelector('button.btn-prev');
  // 也算一下：末页号 × 页大小
  var sizeNum = null;
  if (sizeIn && sizeIn.value) {
    var m = String(sizeIn.value).match(/(\\d+)/);
    if (m) sizeNum = parseInt(m[1], 10);
  }
  var lastNum = last ? parseInt(last, 10) : null;
  return JSON.stringify({
    found: true,
    numberCount: nums.length,
    lastPage: lastNum,
    activePage: active ? parseInt((active.innerText||'').trim(), 10) : null,
    hasTotalEl: !!total,
    totalText: total ? (total.innerText||'').trim() : null,
    jumpValue: jump ? jump.value : null,
    sizeValue: sizeIn ? sizeIn.value : null,
    sizeNum: sizeNum,
    nextDisabled: next ? !!next.disabled : null,
    prevDisabled: prev ? !!prev.disabled : null,
    estimatedTotal: (lastNum && sizeNum) ? lastNum * sizeNum : null,
    fullText: (real.innerText||'').replace(/\\s+/g,' ')
  });
})()`

const JS_ROWS = `(function(){
  var tab = document.querySelector('#searchTab');
  if (!tab) return JSON.stringify({found:false});
  var trs = tab.querySelectorAll('tbody tr');
  var rows = [];
  for (var i = 0; i < trs.length; i++) {
    var tds = trs[i].querySelectorAll('td');
    if (!tds.length) continue;
    var cells = [];
    for (var j = 0; j < tds.length; j++) cells.push((tds[j].innerText||'').replace(/\\s+/g,' ').trim());
    rows.push(cells);
  }
  return JSON.stringify({found:true, rowCount: rows.length, firstSerial: rows.length ? rows[0][0] : null, rows: rows});
})()`

// 改页大小：点开 sizes 下拉，选 30 条/页
const JS_OPEN_SIZES = `(function(){
  var all = document.querySelectorAll('.el-pagination.is-background');
  var real = null;
  for (var i = 0; i < all.length; i++) {
    var r = all[i].getBoundingClientRect();
    if (r.width > 0 && all[i].querySelector('.el-pagination__jump')) { real = all[i]; break; }
  }
  if (!real) return JSON.stringify({ok:false, reason:'NO_PAGER'});
  var sizes = real.querySelector('.el-pagination__sizes');
  if (!sizes) return JSON.stringify({ok:false, reason:'NO_SIZES'});
  var inp = sizes.querySelector('.el-input__inner') || sizes.querySelector('input');
  if (!inp) return JSON.stringify({ok:false, reason:'NO_SIZES_INPUT'});
  inp.click();
  var r2 = inp.getBoundingClientRect();
  var o = {bubbles:true, cancelable:true, clientX:r2.x+r2.width/2, clientY:r2.y+r2.height/2, view:window, button:0};
  inp.dispatchEvent(new MouseEvent('mousedown', o));
  inp.dispatchEvent(new MouseEvent('mouseup', o));
  return JSON.stringify({ok:true});
})()`

// 找下拉里 30 条/页 的选项并点
const JS_PICK_30 = `(function(){
  var dds = document.querySelectorAll('.el-select-dropdown');
  var candidates = [];
  for (var i = 0; i < dds.length; i++) {
    var r = dds[i].getBoundingClientRect();
    var vis = getComputedStyle(dds[i]).display !== 'none' && r.width > 0;
    var items = dds[i].querySelectorAll('.el-select-dropdown__item');
    for (var j = 0; j < items.length; j++) {
      var t = (items[j].innerText||'').trim();
      if (t.indexOf('30') >= 0 && t.indexOf('页') >= 0) {
        candidates.push({dd:i, item:j, text:t, visible:vis});
        if (vis) {
          items[j].click();
          return JSON.stringify({ok:true, clicked:t, wasVisible:true});
        }
      }
    }
  }
  // 没有可见的，就点第一个匹配的（display:none 不影响 el.click）
  if (candidates.length) {
    var c = candidates[0];
    var items2 = dds[c.dd].querySelectorAll('.el-select-dropdown__item');
    items2[c.item].click();
    return JSON.stringify({ok:true, clicked:c.text, wasVisible:false, forced:true});
  }
  return JSON.stringify({ok:false, reason:'NO_30_OPTION', ddCount: dds.length});
})()`

// 跳页：往 jump 输入框写页号 + 回车
function jsJumpTo(page) {
  return `(function(){
    var all = document.querySelectorAll('.el-pagination.is-background');
    var real = null;
    for (var i = 0; i < all.length; i++) {
      var r = all[i].getBoundingClientRect();
      if (r.width > 0 && all[i].querySelector('.el-pagination__jump')) { real = all[i]; break; }
    }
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
    return JSON.stringify({ok:true, wrote:'${page}'});
  })()`
}

async function main() {
  // 复用上一轮已经提交好条件的会话，避免重设
  const sessions = JSON.parse(
    fs.existsSync('D:/dsh工作区/外贸客户开发/_probe/e2e-result.json')
      ? fs.readFileSync('D:/dsh工作区/外贸客户开发/_probe/e2e-result.json', 'utf8')
      : '{}',
  )
  const prevSession = sessions.session
  say('上一轮 session =', prevSession || '(无)')

  let s
  if (prevSession) {
    const alive = await ev(prevSession, `(function(){return 'alive';})()`).catch(() => null)
    if (alive === 'alive') { s = prevSession; say('复用会话') }
  }
  if (!s) {
    s = (await resumeSession('', { url })).session
    say('新会话 =', s)
    await sleep(14000)
    // 重新设条件
    await ev(s, `(function(){
      var id='bsk-no-anim';
      if(!document.getElementById(id)){var st=document.createElement('style');st.id=id;st.textContent='*{transition:none !important;animation:none !important;}';document.head.appendChild(st);}
      return 1;
    })()`)
    if (String(await ev(s, `(function(){var p=document.querySelector('.conditionPanel');return p?String(Math.round(p.getBoundingClientRect().x)):'NO';})()`)) !== '0') {
      await ev(s, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
      await sleep(2500)
    }
    await ev(s, `(function(){
      ${GET_VM}
      if (!vm) return 'NO_VM';
      vm.getUserCountries(); vm.setSID(['401']); return 'ok';
    })()`)
    await sleep(1200)
    await ev(s, `(function(){
      ${GET_VM}
      var d = vm.$data, want = ['202401','202406'];
      if (d.dateObj_SimpleCondition) d.dateObj_SimpleCondition.FieldValue = want.slice();
      var arr = d.SearchModelArr || [];
      for (var i=0;i<arr.length;i++){var con=arr[i].SearchCon||[];for(var j=0;j<con.length;j++){var ks=con[j].FieldESKey||[];for(var k=0;k<ks.length;k++){if(String(ks[k]).toLowerCase().indexOf('month')>=0){con[j].FieldValue=want.slice();break;}}}}
      return 'ok';
    })()`)
    await sleep(1200)
    await ev(s, `(function(){
      var rows=document.querySelectorAll('.conditionPanel .el-form-item');
      for(var i=0;i<rows.length;i++){
        var lab=rows[i].querySelector('.el-form-item__label');
        var n=lab?(lab.innerText||'').replace(/\\s+/g,''):'';
        if(n.indexOf('海关编码')<0)continue;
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
    await sleep(2000)
    await ev(s, `(function(){
      var rows=document.querySelectorAll('.conditionPanel .el-form-item');
      for(var i=0;i<rows.length;i++){
        var lab=rows[i].querySelector('.el-form-item__label');
        var n=lab?(lab.innerText||'').replace(/\\s+/g,''):'';
        if(n.indexOf('海关编码')<0)continue;
        var dd=rows[i].querySelector('.el-select-dropdown');
        var items=dd?dd.querySelectorAll('.el-select-dropdown__item'):[];
        if(items.length){items[0].click();return 'clicked';}
        return 'no_options';
      }
      return 'no_row';
    })()`)
    await sleep(1500)
    await ev(s, `(function(){var b=document.querySelector('#condition_panel_confirmbut');if(b)b.click();return 1;})()`)
    let st = null
    for (let i=1;i<=15;i++){ await sleep(2000); st = await ev(s, JS_ROWS); if (st.found && st.rowCount>0) break }
    say('提交后行数 =', st.rowCount)
  }

  // 等结果稳定
  let rows = null
  for (let i = 1; i <= 10; i += 1) {
    await sleep(1500)
    rows = await ev(s, JS_ROWS)
    if (rows.found && rows.rowCount > 0) break
  }
  if (!rows || !rows.found || rows.rowCount === 0) {
    say('❌ 没有结果行，无法继续')
    result.steps.push({ step: '获取结果行', ok: false, detail: rows })
    save(); process.exit(1)
  }

  const pager10 = await ev(s, JS_PAGER)
  say('\n=== 页大小 10 时的分页器 ===')
  say(JSON.stringify(pager10, null, 1))
  const fpPage1At10 = fp(rows.rows)
  say('第 1 页（10/页）行数 =', rows.rowCount, '首行序号 =', rows.firstSerial, '指纹 =', fpPage1At10)
  result.data.pager10 = pager10
  result.data.page1At10 = { rowCount: rows.rowCount, firstSerial: rows.firstSerial, fingerprint: fpPage1At10 }
  save()

  // ---- 改页大小为 30 ----
  say('\n=== 改页大小为 30 ===')
  say(JSON.stringify(await ev(s, JS_OPEN_SIZES)))
  await sleep(1500)
  const pick = await ev(s, JS_PICK_30)
  say('点 30 条/页 =', JSON.stringify(pick))
  await sleep(4000)

  // 等行数变成 30
  let rows30 = null
  for (let i = 1; i <= 12; i += 1) {
    await sleep(2000)
    rows30 = await ev(s, JS_ROWS)
    if (rows30.found && rows30.rowCount >= 30) break
  }
  const pager30 = await ev(s, JS_PAGER)
  say('\n=== 页大小 30 后的分页器 ===')
  say(JSON.stringify(pager30, null, 1))
  const fpPage1At30 = rows30.found ? fp(rows30.rows) : null
  say('第 1 页（30/页）行数 =', rows30.rowCount, '首行序号 =', rows30.firstSerial, '指纹 =', fpPage1At30)

  result.data.pager30 = pager30
  result.data.page1At30 = { rowCount: rows30.rowCount, firstSerial: rows30.firstSerial, fingerprint: fpPage1At30 }
  result.steps.push({
    step: '页大小改 30',
    ok: rows30.found && rows30.rowCount >= 30,
    detail: { rowCount: rows30.rowCount, pick, pager: pager30 },
  })
  save()

  // ---- 翻到第 2 页 ----
  say('\n=== 跳页到第 2 页 ===')
  say(JSON.stringify(await ev(s, jsJumpTo(2))))
  await sleep(5000)

  let rows2 = null
  for (let i = 1; i <= 12; i += 1) {
    await sleep(2000)
    rows2 = await ev(s, JS_ROWS)
    const p2 = await ev(s, JS_PAGER)
    if (p2.activePage === 2) break
  }
  const pagerP2 = await ev(s, JS_PAGER)
  const fpPage2 = rows2.found ? fp(rows2.rows) : null
  say('第 2 页 =', JSON.stringify({
    rowCount: rows2.rowCount,
    firstSerial: rows2.firstSerial,
    fingerprint: fpPage2,
    activePage: pagerP2.activePage,
  }, null, 1))

  // ---- 三判据自证 ----
  const isLastPageP2 = pagerP2.lastPage && pagerP2.lastPage < 2
  const criteria = {
    // 判据 1：首行序号 = pageSize × page - (pageSize - 1) = 30×2-29 = 31
    serialOk: rows2.firstSerial === '31',
    // 判据 2：行集指纹与第 1 页不同
    fingerprintChanged: fpPage2 !== fpPage1At30,
    // 判据 3：UI 页号 = 2
    uiPageOk: pagerP2.activePage === 2,
  }
  say('\n=== 三判据 ===')
  say(JSON.stringify(criteria, null, 1))

  result.data.page2 = {
    rowCount: rows2.rowCount,
    firstSerial: rows2.firstSerial,
    fingerprint: fpPage2,
    activePage: pagerP2.activePage,
    sampleRows: rows2.rows.slice(0, 3),
  }
  result.data.criteria = criteria
  result.steps.push({
    step: '翻页三判据',
    ok: criteria.serialOk && criteria.fingerprintChanged && criteria.uiPageOk,
    detail: criteria,
  })

  // ---- 总数推算 ----
  say('\n=== 总数推算 ===')
  const est10 = pager10.lastPage && pager10.sizeNum ? pager10.lastPage * pager10.sizeNum : null
  const est30 = pager30.lastPage && pager30.sizeNum ? pager30.lastPage * pager30.sizeNum : null
  say(`页大小10: 末页 ${pager10.lastPage} × ${pager10.sizeNum} = ${est10}（上界）`)
  say(`页大小30: 末页 ${pager30.lastPage} × ${pager30.sizeNum} = ${est30}（上界）`)
  say('两者应落在同一区间（真实总数在 [est-size+1, est] 内）')
  result.data.totalEstimate = { at10: est10, at30: est30, pager10Last: pager10.lastPage, pager30Last: pager30.lastPage }

  save()
  say('\n=== 完成，写入 ' + OUT + ' ===')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); save(); process.exit(3) })
