// 根因验证：后台标签页被节流，CSS transition 不跑 → 面板永远停在 -600
//
// 已验证的事实：
//   1. document.visibilityState === 'hidden'（Agent Window 默认在后台）
//   2. 面板靠 transform: translateX(-600px) + transition 0.25s 做展开动画
//   3. 直接设 style.transform = 'translateX(0px)' 可以立即生效
//   4. 但 Vue 的 show 状态没变，条件面板里的数据/校验可能没激活
//
// 结论：不能靠"等动画"来展开面板。要给 bsk 的页面加「禁用 CSS 动画」+「强制可见」。
import {
  resumeSession, evaluate, sleep, syncSession, runBsk,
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

console.log('可见性 =', await ev(session, `(function(){
  return JSON.stringify({state: document.visibilityState, hidden: document.hidden});
})()`))

// 方案：禁用所有 transition/animation，再点
console.log('\n=== 注入「禁用动画」样式 ===')
console.log(await ev(session, `(function(){
  var id = 'bsk-no-anim';
  var old = document.getElementById(id);
  if (old) old.remove();
  var st = document.createElement('style');
  st.id = id;
  st.textContent = '*{transition:none !important;animation:none !important;}';
  document.head.appendChild(st);
  return 'injected';
})()`))

// 点一次
console.log('\n=== el.click() ===')
console.log(await ev(session, `(function(){
  var b = document.querySelector('.showConBtn');
  if (!b) return 'NO';
  b.click();
  return 'clicked';
})()`))
await sleep(1500)
console.log('x =', await ev(session, `(function(){
  var p = document.querySelector('.conditionPanel');
  return JSON.stringify({x: Math.round(p.getBoundingClientRect().x), transform: getComputedStyle(p).transform});
})()`))

// 如果还是 -600，直接改 transform（但也要让 Vue 的 show 为 true）
console.log('\n=== 检查 Vue show 状态 ===')
console.log(await ev(session, `(function(){
  var el = document.querySelector('.conditionPanel');
  var d = 0;
  while (el && d < 8) {
    if (el.__vue__) {
      var vm = el.__vue__;
      return JSON.stringify({
        depth: d,
        hasShow: '$data' in vm ? ('show' in vm.$data) : false,
        show: vm.$data ? vm.$data.show : null,
        panelX: Math.round(document.querySelector('.conditionPanel').getBoundingClientRect().x)
      });
    }
    el = el.parentElement; d++;
  }
  return JSON.stringify({found:false});
})()`))
