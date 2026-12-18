import {
  resumeSession, syncSession, evaluate, clickSelector, runBsk, parseJsonReply, sleep,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

const JS_X = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return 'NO_PANEL';
  return String(Math.round(p.getBoundingClientRect().x));
})()`

const JS_BTN = `(function(){
  var b = document.querySelector('.showConBtn');
  if (!b) return JSON.stringify({found:false});
  var r = b.getBoundingClientRect();
  return JSON.stringify({
    found: true,
    x: Math.round(r.x), y: Math.round(r.y),
    w: Math.round(r.width), h: Math.round(r.height),
    visible: r.width > 0 && r.height > 0,
    text: (b.innerText || '').trim(),
    cls: typeof b.className === 'string' ? b.className : ''
  });
})()`

const r = await resumeSession('', { url })
const session = r.session
console.log('session =', session)
await sleep(9000)

let x = await evaluate(session, JS_X, { unverified: true })
console.log('初始 panelX =', x.value)

const btn = await evaluate(session, JS_BTN, { unverified: true })
console.log('showConBtn =', btn.value)

// 手动点，打印完整回包
const { contextId } = await syncSession(session)
console.log('context =', contextId)
const res = await runBsk(['click', '--selector', '.showConBtn', '--session', session, '--context', contextId, '--json'])
console.log('click rc =', res.code)
console.log('click out =', (res.stdout || '').slice(0, 400))
console.log('click err =', (res.stderr || '').slice(0, 400))

await sleep(6000)
const x2 = await evaluate(session, JS_X, { unverified: true })
console.log('点击后 panelX =', x2.value)
