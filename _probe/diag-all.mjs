// 综合诊断：面板展开的多种方案 + 海关编码的多种方案，全部记录到文件
//
// 背景：这两步是当前唯一卡住的地方。
//   · 面板展开：靠 transform 动画，后台标签页被节流导致动画不跑 → 看起来点不动
//   · 海关编码：el-select 是 filterable+multiple，要打开下拉→输入→回车才变标签
//
// 这个脚本把所有已知方案都试一遍，只记录「哪个有效」，不改任何业务逻辑。

import {
  resumeSession, syncSession, evaluate, runBsk, sleep,
} from '../plugin/lib/bsk.js'
import fs from 'node:fs'

const url = 'https://g6.globalwits.cn/tradesearch/index'
const OUT = 'D:/dsh工作区/外贸客户开发/_probe/diag-result.json'
const log = []
function say(...args) {
  const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
  console.log(line)
  log.push(line)
}
function save() {
  fs.writeFileSync(OUT, JSON.stringify({ log, at: new Date().toISOString() }, null, 2), 'utf8')
}

function asObj(v) {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch { return { raw: v } } }
  return { raw: v }
}
async function ev(session, js) {
  const { value } = await evaluate(session, js, { unverified: true, url })
  return asObj(value)
}

// ---------- 通用 JS ----------
const JS_KILL_ANIM = `(function(){
  var id='bsk-no-anim';
  if(document.getElementById(id)) return 'already';
  var st=document.createElement('style');
  st.id=id; st.textContent='*{transition:none !important;animation:none !important;}';
  document.head.appendChild(st); return 'injected';
})()`

const JS_PANEL_INFO = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return JSON.stringify({found:false});
  var r = p.getBoundingClientRect();
  var rows = p.querySelectorAll('.el-form-item');
  return JSON.stringify({
    found: true,
    x: Math.round(r.x),
    h: Math.round(r.height),
    rowCount: rows.length,
    firstLabels: (function(){
      var v = [];
      for (var i = 0; i < Math.min(rows.length, 3); i++) {
        var lab = rows[i].querySelector('.el-form-item__label');
        v.push(lab ? (lab.innerText||'').replace(/\\s+/g,'') : '');
      }
      return v;
    })(),
    vueShow: (function(){
      var el = p, d = 0;
      while (el && d < 8) {
        if (el.__vue__ && el.__vue__.$data && 'show' in el.__vue__.$data) {
          return {depth: d, show: el.__vue__.$data.show};
        }
        el = el.parentElement; d++;
      }
      return null;
    })()
  });
})()`

// ---------- 1. 打开面板的 5 种方案 ----------
const OPEN_METHODS = {
  // A: 禁动画 + el.click
  A: `(function(){
    var p = document.querySelector('.conditionPanel');
    if (p && Math.round(p.getBoundingClientRect().x) === 0) return 'already_open';
    var b = document.querySelector('.showConBtn');
    if (!b) return 'NO_BTN';
    b.click();
    return 'clicked';
  })()`,

  // B: 禁动画 + dispatchEvent 序列
  B: `(function(){
    var p = document.querySelector('.conditionPanel');
    if (p && Math.round(p.getBoundingClientRect().x) === 0) return 'already_open';
    var b = document.querySelector('.showConBtn');
    if (!b) return 'NO_BTN';
    var r = b.getBoundingClientRect();
    var o = {bubbles:true,cancelable:true,clientX:r.x+r.width/2,clientY:r.y+r.height/2,view:window,button:0};
    b.dispatchEvent(new MouseEvent('mousedown', o));
    b.dispatchEvent(new MouseEvent('mouseup', o));
    b.dispatchEvent(new MouseEvent('click', o));
    return 'dispatched';
  })()`,

  // C: 直接改 Vue 的 show 状态
  C: `(function(){
    var p = document.querySelector('.conditionPanel');
    if (!p) return 'NO_PANEL';
    if (Math.round(p.getBoundingClientRect().x) === 0) return 'already_open';
    var el = p, d = 0;
    while (el && d < 8) {
      if (el.__vue__ && el.__vue__.$data && 'show' in el.__vue__.$data) {
        el.__vue__.$data.show = true;
        return 'set_vue_show_true_depth' + d;
      }
      el = el.parentElement; d++;
    }
    return 'NO_VUE_SHOW';
  })()`,

  // D: 直接改内联 transform（绕过 Vue，仅视觉）
  D: `(function(){
    var p = document.querySelector('.conditionPanel');
    if (!p) return 'NO_PANEL';
    p.style.transition = 'none';
    p.style.transform = 'translateX(0px)';
    return 'forced_transform';
  })()`,

  // E: 找 el-drawer / 其他语义容器
  E: `(function(){
    var p = document.querySelector('.conditionPanel');
    if (!p) return 'NO_PANEL';
    var cs = getComputedStyle(p);
    return JSON.stringify({
      transform: cs.transform,
      visibility: cs.visibility,
      opacity: cs.opacity,
      display: cs.display,
      parentCls: p.parentElement ? String(p.parentElement.className) : null
    });
  })()`,
}

async function tryOpen(session, name) {
  let raw
  try { raw = await ev(session, OPEN_METHODS[name]) } catch (e) { raw = { error: e.message } }
  await sleep(1800)
  const info = await ev(session, JS_PANEL_INFO)
  const opened = info.found && info.x === 0 && info.rowCount >= 3
  say(`  [${name}] 动作=${JSON.stringify(raw)} → x=${info.x} rows=${info.rowCount} show=${JSON.stringify(info.vueShow)} ${opened ? '✅打开' : ''}`)
  return opened
}

// ---------- 2. 海关编码的 6 种方案 ----------
const HS_ROW = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g,'') : '';
    if (name.indexOf('海关编码') >= 0) return rows[i];
  }
  return null;
})`

const JS_HS_STATE = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g,'') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var tags = rows[i].querySelectorAll('.el-tag');
    var tv = [];
    for (var k = 0; k < tags.length; k++) tv.push((tags[k].innerText||'').trim());
    var sel = rows[i].querySelector('.el-select.sourceselect');
    var selInput = rows[i].querySelector('.el-select__input');
    var dds = document.querySelectorAll('.el-select-dropdown');
    var openDd = null;
    for (var d = 0; d < dds.length; d++) {
      var dr = dds[d].getBoundingClientRect();
      if (getComputedStyle(dds[d]).display !== 'none' && dr.width > 0) {
        var items = dds[d].querySelectorAll('.el-select-dropdown__item');
        var it = [];
        for (var m = 0; m < items.length && m < 5; m++) it.push((items[m].innerText||'').trim().slice(0,30));
        openDd = {n: items.length, first5: it};
        break;
      }
    }
    return JSON.stringify({
      tagCount: tags.length, tags: tv,
      selCls: sel ? String(sel.className) : null,
      selInputValue: selInput ? selInput.value : null,
      focused: selInput ? document.activeElement === selInput : null,
      activeCls: document.activeElement && typeof document.activeElement.className === 'string' ? document.activeElement.className : '',
      openDropdown: openDd
    });
  }
  return JSON.stringify({found:false});
})()`

const CODE = '85235111'

const HS_METHODS = {
  // 1: 原生 setter + input 事件（只触发 filter，不选）
  '1-setter': `(function(){
    var rows = document.querySelectorAll('.conditionPanel .el-form-item');
    for (var i = 0; i < rows.length; i++) {
      var lab = rows[i].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
      if (n.indexOf('海关编码') < 0) continue;
      var inp = rows[i].querySelector('.el-select__input');
      if (!inp) return 'NO_INPUT';
      inp.focus();
      var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      setter.call(inp, ${JSON.stringify(CODE)});
      inp.dispatchEvent(new Event('input', {bubbles:true}));
      return 'set:' + inp.value;
    }
    return 'NO_ROW';
  })()`,

  // 2: 完整键盘事件
  '2-keyboard': `(function(){
    var rows = document.querySelectorAll('.conditionPanel .el-form-item');
    for (var i = 0; i < rows.length; i++) {
      var lab = rows[i].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
      if (n.indexOf('海关编码') < 0) continue;
      var inp = rows[i].querySelector('.el-select__input');
      if (!inp) return 'NO_INPUT';
      inp.focus();
      var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      setter.call(inp, ${JSON.stringify(CODE)});
      inp.dispatchEvent(new Event('input', {bubbles:true}));
      var keys = ['keydown','keypress','keyup'];
      for (var k = 0; k < keys.length; k++) {
        inp.dispatchEvent(new KeyboardEvent(keys[k], {key:'Enter', code:'Enter', keyCode:13, which:13, bubbles:true, cancelable:true}));
      }
      return 'typed_enter';
    }
    return 'NO_ROW';
  })()`,

  // 3: 先打开下拉（点 inner），再输入
  '3-open-then-type': `(function(){
    var rows = document.querySelectorAll('.conditionPanel .el-form-item');
    for (var i = 0; i < rows.length; i++) {
      var lab = rows[i].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
      if (n.indexOf('海关编码') < 0) continue;
      var sel = rows[i].querySelector('.el-select.sourceselect');
      var inner = sel ? sel.querySelector('.el-input__inner') : null;
      if (!inner) return 'NO_INNER';
      inner.scrollIntoView({block:'center'});
      var r = inner.getBoundingClientRect();
      var o = {bubbles:true,cancelable:true,clientX:r.x+r.width/2,clientY:r.y+r.height/2,view:window,button:0};
      inner.dispatchEvent(new MouseEvent('mousedown', o));
      inner.dispatchEvent(new MouseEvent('mouseup', o));
      inner.dispatchEvent(new MouseEvent('click', o));
      return 'opened';
    }
    return 'NO_ROW';
  })()`,

  // 4: 找下拉项并点它
  '4-click-option': `(function(){
    var dds = document.querySelectorAll('.el-select-dropdown');
    for (var d = 0; d < dds.length; d++) {
      var dr = dds[d].getBoundingClientRect();
      if (getComputedStyle(dds[d]).display === 'none' || dr.width <= 0) continue;
      var items = dds[d].querySelectorAll('.el-select-dropdown__item');
      for (var m = 0; m < items.length; m++) {
        var t = (items[m].innerText||'').trim();
        if (t.indexOf(${JSON.stringify(CODE)}) >= 0) {
          items[m].dispatchEvent(new MouseEvent('mousedown', {bubbles:true,cancelable:true,view:window}));
          items[m].click();
          return 'clicked_option:' + t.slice(0,40);
        }
      }
      return 'no_matching_option:' + items.length;
    }
    return 'NO_OPEN_DROPDOWN';
  })()`,
}

// ---------- 主流程 ----------
const session = (await resumeSession('', { url })).session
say('session =', session)
await sleep(13000)

say('\n=== 0. 注入禁动画 ===')
say(' ', await ev(session, JS_KILL_ANIM))
say(' 面板初始 =', await ev(session, JS_PANEL_INFO))

say('\n=== 1. 尝试打开面板 ===')
let opened = false
for (const name of Object.keys(OPEN_METHODS)) {
  opened = await tryOpen(session, name)
  if (opened) { say(`  ✅ 方案 ${name} 成功`); break }
}
save()
if (!opened) { say('❌ 全部方案都打不开面板，停止'); process.exit(1) }

say('\n=== 2. 海关编码地点：清场一下（先看初始状态） ===')
say(' 初始 =', await ev(session, JS_HS_STATE))

for (const name of ['1-setter', '2-keyboard', '3-open-then-type', '4-click-option']) {
  say(`\n--- 方案 ${name} ---`)
  try {
    const raw = await ev(session, HS_METHODS[name])
    say(`  动作 = ${JSON.stringify(raw)}`)
  } catch (e) { say(`  动作异常 = ${e.message}`) }
  await sleep(2000)

  let st = await ev(session, JS_HS_STATE)
  say(`  状态 = ${JSON.stringify(st)}`)

  // 方案 3 打开下拉后，接着输值再回车
  if (name === '3-open-then-type' && st.openDropdown) {
    say('  下拉已开，开始输值+回车')
    await ev(session, HS_METHODS['1-setter'])
    await sleep(1200)
    say(`  输值后 = ${JSON.stringify(await ev(session, JS_HS_STATE))}`)
    await ev(session, HS_METHODS['2-keyboard'])
    await sleep(1800)
    st = await ev(session, JS_HS_STATE)
    say(`  回车后 = ${JSON.stringify(st)}`)
  }
  save()
  if (st.tagCount > 0) { say(`  ✅ 方案 ${name} 成功产出标签`); break }
}

say('\n=== 3. 最终状态 ===')
say(' ', await ev(session, JS_HS_STATE))
save()
say('\n完整日志已写入 ' + OUT)
