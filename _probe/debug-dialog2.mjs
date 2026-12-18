// 数据源弹窗深度检查 v2（修掉 NodeList.map 的错）
import { resumeSession, evaluate, sleep } from '../plugin/lib/bsk.js'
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

const JS_DEEP = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  var target = null, tr = null;
  for (var i = 0; i < dlgs.length; i++) {
    var r = dlgs[i].getBoundingClientRect();
    if (r.width > 100) { target = dlgs[i]; tr = r; break; }
  }
  if (!target) return JSON.stringify({found: false, totalDialogNodes: dlgs.length});

  var text = (target.innerText || '').replace(/\\s+/g, ' ');

  var v = {found: true};
  v.rect = {x: Math.round(tr.x), y: Math.round(tr.y), w: Math.round(tr.width), h: Math.round(tr.height)};
  v.textLen = text.length;
  v.textHead = text.slice(0, 400);
  v.loadingMasks = target.querySelectorAll('.el-loading-mask').length;
  v.loadingClass = target.querySelectorAll('.is-loading').length;
  v.anyCheckbox = target.querySelectorAll('label.el-checkbox').length;
  v.countryCheckbox = target.querySelectorAll('label.el-checkbox.country').length;
  v.tabPane = target.querySelectorAll('.el-tab-pane').length;
  v.tabItem = target.querySelectorAll('.el-tabs__item').length;
  var tabs = target.querySelectorAll('.el-tabs__item');
  var tabTexts = [];
  for (var t = 0; t < tabs.length; t++) tabTexts.push((tabs[t].innerText||'').trim());
  v.tabTexts = tabTexts;
  v.htmlLen = target.innerHTML.length;
  v.htmlHead = target.innerHTML.slice(0, 900);
  return JSON.stringify(v);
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
  say('panelX =', await ev(s, JS_X))

  // 装错误收集器
  await ev(s, `(function(){
    if (window.__errs) return 'already';
    window.__errs = [];
    var oe = console.error;
    console.error = function(){ window.__errs.push('E: ' + Array.prototype.join.call(arguments, ' ').slice(0,180)); return oe.apply(console, arguments); };
    window.addEventListener('error', function(e){ window.__errs.push('err: ' + String(e.message||'').slice(0,180)); });
    return 'installed';
  })()`)

  say('\n=== 点选择数据源 ===')
  say(JSON.stringify(await ev(s, `(function(){
    var l = document.querySelector('.conditionPanel .canClickLabel');
    if (!l) return 'NO_LABEL';
    l.click();
    return 'clicked';
  })()`)))
  await sleep(5000)

  say('\n=== 弹窗深度状态 ===')
  say(JSON.stringify(await ev(s, JS_DEEP), null, 1))

  say('\n=== 控制台错误 ===')
  say(JSON.stringify(await ev(s, `(function(){return JSON.stringify(window.__errs || []);})()`), null, 1))

  fs.writeFileSync(OUT, lines.join('\n'), 'utf8')
  say('\n写入', OUT)
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); fs.writeFileSync(OUT, lines.join('\n'),'utf8'); process.exit(3) })
