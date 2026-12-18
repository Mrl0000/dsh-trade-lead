// 诊断面板为什么打不开：检查可见性状态、Vue 实例、点击是否真的触发
import {
  resumeSession, syncSession, evaluate, runBsk, sleep,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

function asObj(v) {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch { return { raw: v } } }
  return { raw: v }
}
async function ev(session, js) {
  const { value } = await evaluate(session, js, { unverified: true, url })
  return asObj(value)
}

const session = (await resumeSession('', { url })).session
console.log('session =', session)
await sleep(12000)

// 1. 可见性与焦点状态 —— 后台标签页会被 Chromium 节流，CSS 过渡可能不跑
console.log('\n=== 1. 页面可见性 ===')
console.log(await ev(session, `(function(){
  return JSON.stringify({
    visibilityState: document.visibilityState,
    hidden: document.hidden,
    hasFocus: document.hasFocus(),
    panelX: Math.round(document.querySelector('.conditionPanel').getBoundingClientRect().x)
  });
})()`))

// 2. 用 getComputedStyle 看 transform 到底被什么控制
console.log('\n=== 2. 面板定位机制 ===')
console.log(await ev(session, `(function(){
  var p = document.querySelector('.conditionPanel');
  var cs = getComputedStyle(p);
  return JSON.stringify({
    transform: cs.transform,
    transition: cs.transition,
    left: cs.left,
    position: cs.position,
    willChange: cs.willChange
  });
})()`))

// 3. 直接改 transform 试试能不能移动（绕过动画）
console.log('\n=== 3. 直接设 transform ===')
console.log(await ev(session, `(function(){
  var p = document.querySelector('.conditionPanel');
  var before = Math.round(p.getBoundingClientRect().x);
  p.style.transition = 'none';
  p.style.transform = 'translateX(0px)';
  var after = Math.round(p.getBoundingClientRect().x);
  return JSON.stringify({before: before, after: after, inlineStyle: p.getAttribute('style')});
})()`))
await sleep(1000)
console.log('设完之后 =', await ev(session, `(function(){
  var p = document.querySelector('.conditionPanel');
  return JSON.stringify({x: Math.round(p.getBoundingClientRect().x), style: p.getAttribute('style')});
})()`))

// 4. 找 Vue 实例，看有没有可控的方法/数据
console.log('\n=== 4. Vue 实例 ===')
console.log(await ev(session, `(function(){
  var p = document.querySelector('.conditionPanel');
  var el = p;
  var found = null;
  var depth = 0;
  while (el && depth < 8) {
    if (el.__vue__) { found = el.__vue__; break; }
    el = el.parentElement;
    depth++;
  }
  if (!found) return JSON.stringify({found: false});
  var keys = [];
  try { keys = Object.keys(found.$data || {}).slice(0, 30); } catch(e) {}
  return JSON.stringify({
    found: true,
    depth: depth,
    dataKeys: keys,
    hasShowFlag: found.$data ? ('showConditionPanel' in found.$data) : false,
    showFlagValue: found.$data ? found.$data.showConditionPanel : null
  });
})()`))
