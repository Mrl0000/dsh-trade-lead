// 弹窗两种模式对比：进出口模式 vs 国家模式
//
// 刚发现：点头部的 el-icon-sort 按钮会在两个模式间切换
//   · 「数据源(进出口)」→ tabs=0、正文空、h=262
//   · 「数据源(国家)」  → tabs=1、有 pane、h=239
//
// 本脚本把两种模式的 HTML 都 dump 下来，看国家模式里到底有什么。

import { resumeSession, evaluate, sleep } from '../plugin/lib/bsk.js'
import fs from 'node:fs'

const url = 'https://g6.globalwits.cn/tradesearch/index'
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

const JS_INFO = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  var d = null, r = null;
  for (var i = 0; i < dlgs.length; i++) {
    var rr = dlgs[i].getBoundingClientRect();
    if (rr.width > 100) { d = dlgs[i]; r = rr; break; }
  }
  if (!d) return JSON.stringify({open:false});
  var txt = (d.innerText || '').replace(/\\s+/g, ' ');
  var tabs = d.querySelectorAll('.el-tabs__item');
  var tabTexts = [];
  for (var t = 0; t < tabs.length; t++) tabTexts.push({txt:(tabs[t].innerText||'').trim(), active:(tabs[t].className||'').indexOf('is-active')>=0});
  // 所有叶子级文本节点
  var leaves = [];
  var walk = function(el) {
    if (el.children.length === 0) {
      var t = (el.innerText||'').trim();
      if (t) leaves.push(t.slice(0,30));
      return;
    }
    for (var c = 0; c < el.children.length; c++) walk(el.children[c]);
  };
  var body = d.querySelector('.el-dialog__body');
  if (body) walk(body);
  return JSON.stringify({
    open: true,
    h: Math.round(r.height),
    title: (d.querySelector('.el-dialog__title') || d.querySelector('.custom-title') || {}).innerText || null,
    textHead: txt.slice(0, 150),
    tabTexts: tabTexts,
    country: d.querySelectorAll('label.el-checkbox.country').length,
    anyCb: d.querySelectorAll('label.el-checkbox').length,
    bodyLeafTexts: leaves.slice(0, 40)
  });
})()`

const JS_DUMP = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  for (var i = 0; i < dlgs.length; i++) {
    if (dlgs[i].getBoundingClientRect().width > 100) {
      return JSON.stringify({html: dlgs[i].outerHTML});
    }
  }
  return JSON.stringify({html: null});
})()`

const JS_TOGGLE = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  var d = null;
  for (var i = 0; i < dlgs.length; i++) {
    if (dlgs[i].getBoundingClientRect().width > 100) { d = dlgs[i]; break; }
  }
  if (!d) return 'NO_DIALOG';
  var btns = d.querySelectorAll('.el-dialog__header button');
  for (var k = 0; k < btns.length; k++) {
    if (btns[k].querySelector('.el-icon-sort')) { btns[k].click(); return 'toggled'; }
  }
  return 'NO_SORT_BTN';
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

  await ev(s, `(function(){var l=document.querySelector('.conditionPanel .canClickLabel');if(l)l.click();return 1;})()`)
  await sleep(4500)

  say('\n=== A. 进出口模式 ===')
  say(JSON.stringify(await ev(s, JS_INFO), null, 1))
  const a = await ev(s, JS_DUMP)
  if (a.html) { fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/dialog-mode-import.html', a.html, 'utf8'); say(' 保存 dialog-mode-import.html', a.html.length) }

  say('\n=== B. 切到国家模式 ===')
  say(JSON.stringify(await ev(s, JS_TOGGLE)))
  await sleep(4000)
  say(JSON.stringify(await ev(s, JS_INFO), null, 1))
  const b = await ev(s, JS_DUMP)
  if (b.html) { fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/dialog-mode-country.html', b.html, 'utf8'); say(' 保存 dialog-mode-country.html', b.html.length) }

  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/dialog-modes.log', lines.join('\n'), 'utf8')
  say('\n完成')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); process.exit(3) })
