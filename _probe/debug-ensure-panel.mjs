// 复现 S1 脚本里 ensurePanelOpen 失败的问题
import {
  resumeSession, syncSession, evaluate, runBsk, sleep,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

const JS_PANEL_X = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return 'NO_PANEL';
  return String(Math.round(p.getBoundingClientRect().x));
})()`

const JS_CLICK_SHOW = `(function(){
  var b = document.querySelector('.showConBtn');
  if (!b) return 'NO_BTN';
  b.click();
  return 'clicked';
})()`

// 关键诊断：点之前和点之后，按钮有几个、是不是同一个、是否可见
const JS_BTN_DIAG = `(function(){
  var all = document.querySelectorAll('.showConBtn');
  var info = [];
  for (var i = 0; i < all.length; i++) {
    var r = all[i].getBoundingClientRect();
    info.push({i: i, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), visible: r.width > 0});
  }
  var p = document.querySelectorAll('.conditionPanel');
  return JSON.stringify({btnCount: all.length, btns: info, panelCount: p.length});
})()`

async function ev(session, js) {
  const { value } = await evaluate(session, js, { unverified: true, url })
  return value
}

const r = await resumeSession('', { url })
const session = r.session
console.log('session =', session)
await sleep(5000)
try {
  const { contextId } = await syncSession(session)
  await runBsk(['reload', '--session', session, '--context', contextId, '--json'], { timeoutMs: 60000 })
} catch (e) { console.log('reload err:', e.message) }
await sleep(12000)

console.log('诊断 =', await ev(session, JS_BTN_DIAG))
console.log('初始 x =', await ev(session, JS_PANEL_X))

// 完全照抄 S1 的 ensurePanelOpen
const CLOSED_X = -600
let x = Number(await ev(session, JS_PANEL_X))
console.log('Number(x) =', x, '是否等于 CLOSED_X:', x === CLOSED_X)

for (let round = 0; round < 4; round += 1) {
  if (x === CLOSED_X) {
    const clicked = await ev(session, JS_CLICK_SHOW)
    console.log(`round ${round}: click -> ${clicked}`)
  }
  for (let i = 0; i < 5; i += 1) {
    await sleep(1000)
    const raw = await ev(session, JS_PANEL_X)
    x = Number(raw)
    console.log(`  round ${round} poll ${i}: raw=${JSON.stringify(raw)} -> x=${x}`)
    if (x === 0) { console.log('SUCCESS'); process.exit(0) }
    if (Number.isFinite(x) && x > CLOSED_X && x < 0) continue
    if (x === CLOSED_X) break
  }
}
console.log('FAILED, final x =', x)
