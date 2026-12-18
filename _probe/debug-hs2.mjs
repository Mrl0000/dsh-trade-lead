// 排查 v2：确保面板打开后，再试海关编码
import {
  resumeSession, syncSession, evaluate, runBsk, sleep, clickSelector,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

async function ev(session, js) {
  const { value } = await evaluate(session, js, { unverified: true, url })
  return value
}

const JS_X = `(function(){var p=document.querySelector('.conditionPanel');return p?String(Math.round(p.getBoundingClientRect().x)):'NO';})()`

async function openPanel(session) {
  for (let round = 0; round < 5; round += 1) {
    const x = String(await ev(session, JS_X))
    if (x === '0') return { ok: true, round }
    // el.click
    await ev(session, `(function(){var b=document.querySelector('.showConBtn');if(!b)return 'NO';b.click();return 'ok';})()`)
    for (let i = 0; i < 6; i += 1) {
      await sleep(1000)
      if (String(await ev(session, JS_X)) === '0') return { ok: true, round, after: 'el.click' }
    }
    // dispatchEvent 兜底
    await ev(session, `(function(){
      var b = document.querySelector('.showConBtn');
      if (!b) return 'NO';
      var r = b.getBoundingClientRect();
      var o = {bubbles:true, cancelable:true, clientX:r.x+r.width/2, clientY:r.y+r.height/2, view:window};
      b.dispatchEvent(new MouseEvent('mousedown', o));
      b.dispatchEvent(new MouseEvent('mouseup', o));
      b.dispatchEvent(new MouseEvent('click', o));
      return 'ok';
    })()`)
    for (let i = 0; i < 6; i += 1) {
      await sleep(1000)
      if (String(await ev(session, JS_X)) === '0') return { ok: true, round, after: 'dispatch' }
    }
  }
  return { ok: false, x: await ev(session, JS_X) }
}

// 聚焦海关编码输入框（用真实的 focus + click）
const JS_FOCUS_HS = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var inp = rows[i].querySelector('.el-select__input');
    if (!inp) return 'NO_INPUT';
    var r = inp.getBoundingClientRect();
    inp.scrollIntoView({block: 'center'});
    inp.focus();
    inp.click();
    return JSON.stringify({focused: document.activeElement === inp, rect: {x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)}});
  }
  return 'NO_ROW';
})()`

const r = await resumeSession('', { url })
const session = r.session
console.log('session =', session)
await sleep(9000)

const opened = await openPanel(session)
console.log('面板 =', opened)
if (!opened.ok) process.exit(1)

console.log('\n=== 聚焦海关编码 ===')
console.log(await ev(session, JS_FOCUS_HS))
await sleep(1500)

console.log('\n=== 聚焦后下拉 ===')
console.log(await ev(session, `(function(){
  var dds = document.querySelectorAll('.el-select-dropdown');
  var out = 0;
  for (var i = 0; i < dds.length; i++) {
    if (getComputedStyle(dds[i]).display !== 'none' && dds[i].getBoundingClientRect().width > 0) out++;
  }
  return 'visibleDropdowns=' + out;
})()`))

console.log('\n=== 用 bsk fill 写值 ===')
try {
  const fill = await runBsk(['fill', '85235111', '--session', session, '--selector', '.conditionPanel .el-form-item:nth-of-type(6) .el-select__input', '--json'])
  console.log('fill rc =', fill.code, (fill.stdout || '').slice(0, 200), (fill.stderr || '').slice(0, 200))
} catch (e) { console.log('fill err:', e.message) }
