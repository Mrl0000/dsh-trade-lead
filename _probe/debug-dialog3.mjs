// 数据源弹窗空白：试各种"唤醒"方式
//
// 已知：弹窗壳在（标题 + 新增/筛选/确定），但正文只有 17 个字，
//       tabs=0、countryCheckbox=0、h=262（正常是 615）。
// 头部有个 el-icon-sort 按钮（transform: rotate(90deg)），像是展开/收起开关。
//
// 这个脚本：dump 完整 HTML → 试 6 种唤醒方式 → 每种都验 h 和 country 数

import { resumeSession, evaluate, sleep, syncSession, runBsk } from '../plugin/lib/bsk.js'
import fs from 'node:fs'

const url = 'https://g6.globalwits.cn/tradesearch/index'
const OUT = 'D:/dsh工作区/外贸客户开发/_probe/dialog-wake.json'
const lines = []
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

const JS_KILL = `(function(){
  var id='bsk-no-anim';
  if(document.getElementById(id)) return 'already';
  var st=document.createElement('style');
  st.id=id; st.textContent='*{transition:none !important;animation:none !important;}';
  document.head.appendChild(st); return 'injected';
})()`

const JS_X = `(function(){var p=document.querySelector('.conditionPanel');if(!p)return 'NO';return String(Math.round(p.getBoundingClientRect().x));})()`

const JS_STATE = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  var d = null, r = null;
  for (var i = 0; i < dlgs.length; i++) {
    var rr = dlgs[i].getBoundingClientRect();
    if (rr.width > 100) { d = dlgs[i]; r = rr; break; }
  }
  if (!d) return JSON.stringify({open: false});
  var txt = (d.innerText || '').replace(/\\s+/g, ' ');
  return JSON.stringify({
    open: true,
    h: Math.round(r.height),
    w: Math.round(r.width),
    textLen: txt.length,
    textHead: txt.slice(0, 120),
    country: d.querySelectorAll('label.el-checkbox.country').length,
    anyCb: d.querySelectorAll('label.el-checkbox').length,
    tabs: d.querySelectorAll('.el-tabs__item').length,
    panes: d.querySelectorAll('.el-tab-pane').length
  });
})()`

// dump 整个 dialog HTML
const JS_DUMP = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  for (var i = 0; i < dlgs.length; i++) {
    if (dlgs[i].getBoundingClientRect().width > 100) {
      return JSON.stringify({html: dlgs[i].outerHTML});
    }
  }
  return JSON.stringify({html: null});
})()`

// 方式 1：点头部的 el-icon-sort 按钮
const JS_WAKE_SORT = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  var d = null;
  for (var i = 0; i < dlgs.length; i++) {
    if (dlgs[i].getBoundingClientRect().width > 100) { d = dlgs[i]; break; }
  }
  if (!d) return 'NO_DIALOG';
  var btns = d.querySelectorAll('.el-dialog__header button');
  for (var k = 0; k < btns.length; k++) {
    var ic = btns[k].querySelector('.el-icon-sort');
    if (ic) { btns[k].click(); return 'clicked_sort_btn'; }
  }
  return 'NO_SORT_BTN';
})()`

// 方式 2：找 Vue 实例看内部数据
const JS_VUE_PROBE = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  var d = null;
  for (var i = 0; i < dlgs.length; i++) {
    if (dlgs[i].getBoundingClientRect().width > 100) { d = dlgs[i]; break; }
  }
  if (!d) return JSON.stringify({found: false});
  var el = d, depth = 0, vm = null;
  while (el && depth < 10) {
    if (el.__vue__) { vm = el.__vue__; break; }
    el = el.parentElement; depth++;
  }
  if (!vm) return JSON.stringify({found: false, reason: 'no vue'});
  var keys = [];
  try { keys = Object.keys(vm.$data || {}); } catch (e) {}
  var detail = {};
  for (var k = 0; k < keys.length; k++) {
    var key = keys[k];
    var val = vm.$data[key];
    var t = typeof val;
    if (val === null || t === 'string' || t === 'number' || t === 'boolean') {
      detail[key] = {type: t, value: (typeof val === 'string' && val.length > 40) ? val.slice(0,40)+'…' : val};
    } else if (Array.isArray(val)) {
      detail[key] = {type: 'array', len: val.length};
    } else {
      detail[key] = {type: t};
    }
  }
  return JSON.stringify({found: true, depth: depth, keys: keys, detail: detail});
})()`

// 方式 3：关掉弹窗再重新打开
const JS_CLOSE = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  for (var i = 0; i < dlgs.length; i++) {
    if (dlgs[i].getBoundingClientRect().width > 100) {
      var b = dlgs[i].querySelector('.el-dialog__headerbtn');
      if (b) { b.click(); return 'closed'; }
      return 'NO_CLOSE_BTN';
    }
  }
  return 'NO_DIALOG';
})()`

// 方式 4：检查 localStorage 里有没有"弹窗状态"缓存
const JS_STORAGE = `(function(){
  var out = {local: {}, session: {}};
  try {
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && (k.indexOf('dialog') >= 0 || k.indexOf('source') >= 0 || k.indexOf('popup') >= 0)) {
        out.local[k] = (localStorage.getItem(k) || '').slice(0, 120);
      }
    }
    for (var j = 0; j < sessionStorage.length; j++) {
      var k2 = sessionStorage.key(j);
      if (k2 && (k2.indexOf('dialog') >= 0 || k2.indexOf('source') >= 0 || k2.indexOf('popup') >= 0)) {
        out.session[k2] = (sessionStorage.getItem(k2) || '').slice(0, 120);
      }
    }
    out.localCount = localStorage.length;
    out.sessionCount = sessionStorage.length;
  } catch (e) { out.error = String(e.message); }
  return JSON.stringify(out);
})()`

async function main() {
  const s = (await resumeSession('', { url })).session
  say('session =', s)
  await sleep(14000)

  await ev(s, JS_KILL)
  if (String(await ev(s, JS_X)) !== '0') {
    await ev(s, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
    await sleep(2500)
  }

  // 打开弹窗
  await ev(s, `(function(){var l=document.querySelector('.conditionPanel .canClickLabel');if(l)l.click();return 1;})()`)
  await sleep(4500)

  say('\n=== 1. 打开后状态 ===')
  say(JSON.stringify(await ev(s, JS_STATE)))

  say('\n=== 2. dump 完整 HTML ===')
  const dump = await ev(s, JS_DUMP)
  if (dump.html) {
    fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/dialog-blank.html', dump.html, 'utf8')
    say(' 已保存 dialog-blank.html，长度 =', dump.html.length)
  } else {
    say(' dump 失败')
  }

  say('\n=== 3. Vue 实例 ===')
  say(JSON.stringify(await ev(s, JS_VUE_PROBE), null, 1))

  say('\n=== 4. storage ===')
  say(JSON.stringify(await ev(s, JS_STORAGE), null, 1))

  say('\n=== 5. 试点头部 sort 按钮 ===')
  say(JSON.stringify(await ev(s, JS_WAKE_SORT)))
  await sleep(3000)
  say(' 状态 =', JSON.stringify(await ev(s, JS_STATE)))

  // 如果还是空，关掉重开
  let st = await ev(s, JS_STATE)
  if (st.country === 0) {
    say('\n=== 6. 关闭弹窗再重开 ===')
    say(JSON.stringify(await ev(s, JS_CLOSE)))
    await sleep(2500)
    await ev(s, JS_KILL)
    await sleep(500)
    say(JSON.stringify(await ev(s, `(function(){var l=document.querySelector('.conditionPanel .canClickLabel');if(l)l.click();return 1;})()`)))
    await sleep(5000)
    say(' 重开后 =', JSON.stringify(await ev(s, JS_STATE)))

    // 再点一次 sort
    st = await ev(s, JS_STATE)
    if (st.country === 0) {
      say('\n=== 7. 重开后再点 sort ===')
      say(JSON.stringify(await ev(s, JS_WAKE_SORT)))
      await sleep(3000)
      say(' 状态 =', JSON.stringify(await ev(s, JS_STATE)))
    }
  }

  fs.writeFileSync(OUT, lines.join('\n'), 'utf8')
  say('\n写入', OUT)
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); fs.writeFileSync(OUT, lines.join('\n'),'utf8'); process.exit(3) })
