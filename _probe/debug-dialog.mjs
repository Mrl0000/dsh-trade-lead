// 数据源弹窗一直空白，查它内部到底什么状态
import { resumeSession, evaluate, syncSession, runBsk, sleep } from '../plugin/lib/bsk.js'
import fs from 'node:fs'

const url = 'https://g6.globalwits.cn/tradesearch/index'
const OUT = 'D:/dsh工作区/外贸客户开发/_probe/dialog-debug.json'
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

const JS_DIALOG_DEEP = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  var visible = [];
  for (var i = 0; i < dlgs.length; i++) {
    var r = dlgs[i].getBoundingClientRect();
    if (r.width > 100) visible.push({i:i, dlg:dlgs[i], r:r});
  }
  if (!visible.length) return JSON.stringify({found:false, totalDialogs: dlgs.length});
  var d = visible[0].dlg;
  var r = visible[0].r;
  // 找 loading / empty 提示
  var loading = d.querySelectorAll('.el-loading-mask, .is-loading');
  var empty = d.querySelectorAll('.el-select-dropdown__empty, .el-empty, .empty');
  var emptyTexts = [];
  for (var k = 0; k < empty.length && k < 5; k++) emptyTexts.push((empty[k].innerText||'').trim().slice(0,50));
  // 所有 checkbox（任意 class）
  var anyCheckbox = d.querySelectorAll('label.el-checkbox');
  var countryCheckbox = d.querySelectorAll('label.el-checkbox.country');
  // tabs
  var tabPanes = d.querySelectorAll('.el-tab-pane');
  var tabs = d.querySelectorAll('.el-tabs__item');
  return JSON.stringify({
    found: true,
    rect: {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)},
    innerTextLen: (d.innerText||'').length,
    innerTextHead: (d.innerText||'').replace(/\\s+/g,' ').slice(0, 300),
    loadingMasks: loading.length,
    emptyNodes: empty.map(function(e){return (e.innerText||'').trim().slice(0,40);}),
    anyCheckboxCount: anyCheckbox.length,
    countryCheckboxCount: countryCheckbox.length,
    tabPaneCount: tabPanes.length,
    tabCount: tabs.length,
    tabTexts: (function(){var v=[];for(var t=0;t<tabs.length;t++)v.push((tabs[t].innerText||'').trim());return v;})(),
    childCount: d.children.length,
    htmlLen: d.innerHTML.length,
    htmlHead: d.innerHTML.slice(0, 500)
  });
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

  // 抓控制台错误：hook console.error 之前先看现有的
  say('\n=== 点之前 ===')
  say(JSON.stringify(await ev(s, `(function(){
    return JSON.stringify({
      url: location.href,
      panelX: Math.round(document.querySelector('.conditionPanel').getBoundingClientRect().x),
      canClickLabel: !!document.querySelector('.conditionPanel .canClickLabel'),
      labelText: document.querySelector('.conditionPanel .canClickLabel') ? document.querySelector('.conditionPanel .canClickLabel').innerText.trim() : null
    });
  })()`)))

  // 装一个 console/error 收集器
  await ev(s, `(function(){
    if (window.__errs) return 'already';
    window.__errs = [];
    var oe = console.error;
    console.error = function(){ window.__errs.push('console.error: ' + Array.prototype.join.call(arguments, ' ').slice(0,200)); return oe.apply(console, arguments); };
    window.addEventListener('error', function(e){ window.__errs.push('error: ' + (e.message||'').slice(0,200)); });
    window.addEventListener('unhandledrejection', function(e){ window.__errs.push('rejection: ' + String(e.reason).slice(0,200)); });
    return 'installed';
  })()`)

  say('\n=== 点「选择数据源」 ===')
  say(JSON.stringify(await ev(s, `(function(){
    var l = document.querySelector('.conditionPanel .canClickLabel');
    if (!l) return 'NO_LABEL';
    l.click();
    return 'clicked';
  })()`)))
  await sleep(5000)

  say('\n=== 弹窗深度状态 ===')
  say(JSON.stringify(await ev(s, JS_DIALOG_DEEP), null, 1))

  say('\n=== 收集到的错误 ===')
  say(JSON.stringify(await ev(s, `(function(){ return JSON.stringify(window.__errs || []); })()`), null, 1))

  fs.writeFileSync(OUT, lines.join('\n'), 'utf8')
  say('\n日志写入', OUT)
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); fs.writeFileSync(OUT, lines.join('\n'),'utf8'); process.exit(3) })
