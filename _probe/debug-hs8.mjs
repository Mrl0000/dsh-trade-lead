// 海关编码专项 v8：重点验证「hover 触发 popover」这个猜想
//
// 线索来自之前 dump 的 HS 行 DOM 树：
//   div.el-popover.el-popper.inputselecthoverpop_hidden
//   名字里有 hoverpop + _hidden，强烈暗示下拉是靠 mouseenter 触发的 popover，
//   而不是标准的 el-select-dropdown。
//
// 本脚本把 HS 行整个 innerHTML 抓下来，把所有 popover 相关节点列清楚，
// 然后逐个试 hover / click，看哪个能让内容显示出来。

import {
  resumeSession, evaluate, sleep,
} from '../plugin/lib/bsk.js'
import fs from 'node:fs'

const url = 'https://g6.globalwits.cn/tradesearch/index'
const OUT = 'D:/dsh工作区/外贸客户开发/_probe/hs-diagnose.json'
const lines = []
const say = (...a) => {
  const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')
  console.log(s)
  lines.push(s)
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

const JS_LOGIN = `(function(){
  return JSON.stringify({
    url: location.href,
    isLogin: location.href.indexOf('/login') >= 0,
    hasShowBtn: !!document.querySelector('.showConBtn')
  });
})()`

const JS_KILL = `(function(){
  var id='bsk-no-anim';
  if(document.getElementById(id)) return 'already';
  var st=document.createElement('style');
  st.id=id; st.textContent='*{transition:none !important;animation:none !important;}';
  document.head.appendChild(st); return 'injected';
})()`

const JS_X = `(function(){
  var p=document.querySelector('.conditionPanel');
  if(!p) return 'NO_PANEL';
  return String(Math.round(p.getBoundingClientRect().x));
})()`

// HS 行全部 popover 节点
const JS_HS_POPOVERS = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  var row = null;
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
    if (n.indexOf('海关编码') >= 0) { row = rows[i]; break; }
  }
  if (!row) return JSON.stringify({found:false});

  var out = [];
  var all = row.querySelectorAll('*');
  for (var k = 0; k < all.length; k++) {
    var el = all[k];
    var cls = typeof el.className === 'string' ? el.className : '';
    if (cls.indexOf('popover') < 0 && cls.indexOf('popper') < 0 && cls.indexOf('startip') < 0) continue;
    var r = el.getBoundingClientRect();
    out.push({
      tag: el.tagName.toLowerCase(),
      cls: cls.slice(0, 90),
      vis: r.width > 0 && r.height > 0,
      rect: r.width > 0 ? {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)} : null,
      display: getComputedStyle(el).display,
      visibility: getComputedStyle(el).visibility,
      opacity: getComputedStyle(el).opacity,
      textLen: (el.innerText||'').length,
      textHead: (el.innerText||'').replace(/\\s+/g,' ').slice(0, 80)
    });
  }
  return JSON.stringify({found:true, count: out.length, nodes: out});
})()`

// 全局所有 popover，不限在 HS 行内（因为通常 append-to-body）
const JS_GLOBAL_POPOVERS = `(function(){
  var out = [];
  var all = document.querySelectorAll('.el-popover, .el-popper, [class*="inputselect"]');
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    var r = el.getBoundingClientRect();
    var cls = typeof el.className === 'string' ? el.className : '';
    out.push({
      i: i,
      cls: cls.slice(0, 100),
      vis: r.width > 0 && r.height > 0,
      rect: r.width > 0 ? {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)} : null,
      display: getComputedStyle(el).display,
      textLen: (el.innerText||'').length,
      textHead: (el.innerText||'').replace(/\\s+/g,' ').slice(0, 60)
    });
  }
  return JSON.stringify({count: out.length, nodes: out.slice(0, 25)});
})()`

// 对 HS 的 select 派发 hover 事件
const JS_HOVER = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  var row = null;
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
    if (n.indexOf('海关编码') >= 0) { row = rows[i]; break; }
  }
  if (!row) return JSON.stringify({ok:false, reason:'NO_ROW'});
  var sel = row.querySelector('.el-select.sourceselect');
  if (!sel) return JSON.stringify({ok:false, reason:'NO_SELECT'});
  var inner = sel.querySelector('.el-input__inner') || sel;
  var r = inner.getBoundingClientRect();
  var o = {bubbles:true, cancelable:true, clientX:r.x+r.width/2, clientY:r.y+r.height/2, view:window};
  inner.dispatchEvent(new MouseEvent('mouseenter', o));
  inner.dispatchEvent(new MouseEvent('mouseover', o));
  inner.dispatchEvent(new PointerEvent('pointerover', o));
  inner.dispatchEvent(new MouseEvent('mousemove', o));
  return JSON.stringify({ok:true, at:{x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)}});
})()`

// 试输入编码后看有没有提示/候选
const JS_TYPE_AND_WAIT = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  var row = null;
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
    if (n.indexOf('海关编码') >= 0) { row = rows[i]; break; }
  }
  if (!row) return JSON.stringify({ok:false, reason:'NO_ROW'});
  var inp = row.querySelector('.el-select__input');
  if (!inp) return JSON.stringify({ok:false, reason:'NO_INPUT'});
  inp.focus();
  var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(inp, '85235111');
  inp.dispatchEvent(new Event('input', {bubbles:true}));
  return JSON.stringify({ok:true, value: inp.value, focused: document.activeElement === inp});
})()`

// HS 行完整 HTML（截断保存，供离线分析）
const JS_HS_HTML = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
    if (n.indexOf('海关编码') >= 0) {
      return JSON.stringify({html: rows[i].innerHTML});
    }
  }
  return JSON.stringify({html: null});
})()`

async function main() {
  const s = (await resumeSession('', { url })).session
  say('session =', s)
  await sleep(13000)

  const login = await ev(s, JS_LOGIN)
  say('登录检查 =', login)
  if (login.isLogin) { say('❌ 已掉登录，停手'); fs.writeFileSync(OUT, lines.join('\n'), 'utf8'); process.exit(1) }

  say('\n=== 禁动画 + 展开面板 ===')
  say(' ', await ev(s, JS_KILL))
  if (String(await ev(s, JS_X)) !== '0') {
    await ev(s, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
    await sleep(2500)
  }
  say(' panelX =', await ev(s, JS_X))

  say('\n=== HS 行内的 popover 节点 ===')
  say(JSON.stringify(await ev(s, JS_HS_POPOVERS), null, 1))

  say('\n=== 全局 popover 概览 ===')
  say(JSON.stringify(await ev(s, JS_GLOBAL_POPOVERS), null, 1))

  say('\n=== 试 hover ===')
  say(' ', await ev(s, JS_HOVER))
  await sleep(1500)

  say('\n=== hover 后的全局 popover ===')
  say(JSON.stringify(await ev(s, JS_GLOBAL_POPOVERS), null, 1))

  say('\n=== 试输入编码 ===')
  say(' ', await ev(s, JS_TYPE_AND_WAIT))
  await sleep(2000)

  say('\n=== 输入后的 HS 行 popover ===')
  say(JSON.stringify(await ev(s, JS_HS_POPOVERS), null, 1))

  say('\n=== 保存 HS 行 HTML ===')
  const html = await ev(s, JS_HS_HTML)
  if (html.html) {
    fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/hs-row.html', html.html, 'utf8')
    say(' 已保存 hs-row.html，长度 =', html.html.length)
  }

  fs.writeFileSync(OUT, lines.join('\n'), 'utf8')
  say('\n完成，日志写入', OUT)
}

main().catch((e) => {
  say('ERROR:', String(e?.message || e))
  fs.writeFileSync(OUT, lines.join('\n'), 'utf8')
  process.exit(3)
})
