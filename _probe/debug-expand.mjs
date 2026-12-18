// 排查：为什么 bsk click 点「设置条件」不展开面板
import {
  resumeSession, syncSession, evaluate, runBsk, sleep,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

const JS_X = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return 'NO_PANEL';
  var r = p.getBoundingClientRect();
  return JSON.stringify({x: Math.round(r.x), cls: p.className, style: p.getAttribute('style') || ''});
})()`

const r = await resumeSession('', { url })
const session = r.session
console.log('session =', session)
await sleep(10000)

console.log('初始 =', (await evaluate(session, JS_X, { unverified: true })).value)

// 方案 A：JS 直接调用 .click()
console.log('\n--- A: JS el.click() ---')
const jsClick = `(function(){
  var b = document.querySelector('.showConBtn');
  if (!b) return 'NO_BTN';
  b.click();
  return 'clicked';
})()`
console.log('结果 =', (await evaluate(session, jsClick, { unverified: true })).value)
await sleep(4000)
console.log('A 后 =', (await evaluate(session, JS_X, { unverified: true })).value)

// 方案 B：派发完整鼠标事件序列
console.log('\n--- B: dispatchEvent 鼠标序列 ---')
const jsDispatch = `(function(){
  var b = document.querySelector('.showConBtn');
  if (!b) return 'NO_BTN';
  var r = b.getBoundingClientRect();
  var opts = {bubbles: true, cancelable: true, clientX: r.x + r.width/2, clientY: r.y + r.height/2, view: window};
  b.dispatchEvent(new MouseEvent('mousedown', opts));
  b.dispatchEvent(new MouseEvent('mouseup', opts));
  b.dispatchEvent(new MouseEvent('click', opts));
  return 'dispatched';
})()`
console.log('结果 =', (await evaluate(session, jsDispatch, { unverified: true })).value)
await sleep(4000)
console.log('B 后 =', (await evaluate(session, JS_X, { unverified: true })).value)

// 方案 C：bsk click 连点两次
console.log('\n--- C: bsk click 两次 ---')
for (let i = 1; i <= 2; i += 1) {
  const { contextId } = await syncSession(session)
  const res = await runBsk(['click', '--selector', '.showConBtn', '--session', session, '--context', contextId, '--json'])
  console.log(`  第${i}次 rc=${res.code}`)
  await sleep(3500)
  console.log(`  第${i}次后 =`, (await evaluate(session, JS_X, { unverified: true })).value)
}

// 方案 D：看面板有没有 showConditionPanel class（素材提到过）
console.log('\n--- D: 面板状态细节 ---')
const jsDetail = `(function(){
  var p = document.querySelector('.conditionPanel');
  return JSON.stringify({
    cls: p ? p.className : null,
    style: p ? (p.getAttribute('style') || '') : null,
    computedLeft: p ? getComputedStyle(p).left : null,
    computedTransform: p ? getComputedStyle(p).transform : null
  });
})()`
console.log((await evaluate(session, jsDetail, { unverified: true })).value)
