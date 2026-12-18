// 复现脚本里"点不开面板"的问题：navigate + reload 后再点
import {
  resumeSession, syncSession, evaluate, runBsk, sleep,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

const JS_X = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return 'NO_PANEL';
  return String(Math.round(p.getBoundingClientRect().x));
})()`

const JS_CLICK = `(function(){
  var b = document.querySelector('.showConBtn');
  if (!b) return 'NO_BTN';
  b.click();
  return 'clicked';
})()`

const JS_PROBE = `(function(){
  var b = document.querySelector('.showConBtn');
  var p = document.querySelector('.conditionPanel');
  return JSON.stringify({
    btnExists: !!b,
    btnRect: b ? Math.round(b.getBoundingClientRect().x) + ',' + Math.round(b.getBoundingClientRect().y) : null,
    panelX: p ? Math.round(p.getBoundingClientRect().x) : null,
    vueApp: !!document.querySelector('#app'),
    readyState: document.readyState
  });
})()`

const r = await resumeSession('', { url })
const session = r.session
console.log('session =', session)

// 模拟脚本的流程：navigate + reload
await runBsk(['navigate', url, '--session', session, '--json'], { timeoutMs: 90000 })
await sleep(5000)
const { contextId } = await syncSession(session)
const rl = await runBsk(['reload', '--session', session, '--context', contextId, '--json'], { timeoutMs: 60000 })
console.log('reload rc =', rl.code)
await sleep(12000)

console.log('\n状态 =', (await evaluate(session, JS_PROBE, { unverified: true })).value)

// 点一次
console.log('\n--- el.click() ---')
console.log('结果 =', (await evaluate(session, JS_CLICK, { unverified: true })).value)
for (let i = 1; i <= 8; i += 1) {
  await sleep(1000)
  const x = (await evaluate(session, JS_X, { unverified: true })).value
  console.log(`  ${i}s panelX = ${x}`)
}

// 若还没开，试 dispatchEvent 完整序列
const x = (await evaluate(session, JS_X, { unverified: true })).value
if (String(x) !== '0') {
  console.log('\n--- 退回 dispatchEvent 完整序列 ---')
  const jsD = `(function(){
    var b = document.querySelector('.showConBtn');
    if (!b) return 'NO_BTN';
    var r = b.getBoundingClientRect();
    var o = {bubbles:true, cancelable:true, clientX:r.x+r.width/2, clientY:r.y+r.height/2, view:window};
    b.dispatchEvent(new MouseEvent('mousedown', o));
    b.dispatchEvent(new MouseEvent('mouseup', o));
    b.dispatchEvent(new MouseEvent('click', o));
    return 'dispatched';
  })()`
  console.log('结果 =', (await evaluate(session, jsD, { unverified: true })).value)
  for (let i = 1; i <= 6; i += 1) {
    await sleep(1000)
    console.log(`  ${i}s panelX = ${(await evaluate(session, JS_X, { unverified: true })).value}`)
  }
}
