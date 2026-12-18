// 一次性排查：面板展开 + 海关编码，两种都试多种方案
import {
  resumeSession, syncSession, evaluate, runBsk, sleep, clickSelector, parseJsonReply,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

async function ev(session, js) {
  const { value } = await evaluate(session, js, { unverified: true, url })
  return value
}

const JS_STATE = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return JSON.stringify({panel: null});
  var r = p.getBoundingClientRect();
  return JSON.stringify({
    x: Math.round(r.x),
    cls: p.className,
    hasShowCls: (p.className || '').indexOf('showConditionPanel') >= 0
  });
})()`

const JS_CLICK = `(function(){
  var b = document.querySelector('.showConBtn');
  if (!b) return 'NO_BTN';
  b.click();
  return 'clicked';
})()`

/**
 * 开面板：**每次只点一次**，然后长等。
 * 之前失败的原因：这是个 toggle，我在一个循环里 el.click + dispatch 连点两次，
 * 等于开了又关，所以永远停在 -600。
 */
async function openPanelOnce(session, label) {
  const before = JSON.parse(await ev(session, JS_STATE))
  if (before.x === 0) return { ok: true, before, note: 'already open' }

  await ev(session, JS_CLICK)
  // 长等：实测动画最长见过 35 秒
  for (let i = 1; i <= 35; i += 1) {
    await sleep(1000)
    const s = JSON.parse(await ev(session, JS_STATE))
    if (s.x === 0) return { ok: true, before, waitedSec: i, note: label, after: s }
  }
  const after = JSON.parse(await ev(session, JS_STATE))
  return { ok: false, before, after, note: label }
}

const r = await resumeSession('', { url })
const session = r.session
console.log('session =', session)
await sleep(12000)   // 页面完全加载

console.log('初始 =', await ev(session, JS_STATE))

// 开面板（只点一次，长等）
const o1 = await openPanelOnce(session, 'el.click 第一次')
console.log('展开 =', o1)
if (!o1.ok) {
  // 只再试一次：换 dispatchEvent
  const before = JSON.parse(await ev(session, JS_STATE))
  if (before.x !== 0) {
    await ev(session, `(function(){
      var b=document.querySelector('.showConBtn');if(!b)return 'NO';
      var r=b.getBoundingClientRect();
      var o={bubbles:true,cancelable:true,clientX:r.x+r.width/2,clientY:r.y+r.height/2,view:window};
      b.dispatchEvent(new MouseEvent('mousedown',o));
      b.dispatchEvent(new MouseEvent('mouseup',o));
      b.dispatchEvent(new MouseEvent('click',o));
      return 'ok';
    })()`)
    for (let i = 1; i <= 35; i += 1) {
      await sleep(1000)
      const s = JSON.parse(await ev(session, JS_STATE))
      if (s.x === 0) { console.log(`dispatch 后 ${i}s 打开成功`); break }
      if (i === 35) console.log('dispatch 也失败', s)
    }
  }
}

const st = JSON.parse(await ev(session, JS_STATE))
console.log('最终面板 =', st)
if (st.x !== 0) { console.log('面板打不开，停止'); process.exit(1) }

// ---------- 海关编码：四种方案 ----------
const HS_STATE = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var tags = rows[i].querySelectorAll('.el-tag');
    var v = [];
    for (var k = 0; k < tags.length; k++) v.push((tags[k].innerText || '').trim());
    var inp = rows[i].querySelector('.el-select__input');
    return JSON.stringify({
      tagCount: tags.length, tags: v,
      inputValue: inp ? inp.value : null,
      isFocused: inp ? (document.activeElement === inp) : null
    });
  }
  return JSON.stringify({found: false});
})()`

const JS_FOCUS = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var inp = rows[i].querySelector('.el-select__input');
    if (!inp) return 'NO_INPUT';
    inp.scrollIntoView({block:'center'});
    inp.focus();
    return 'focused';
  }
  return 'NO_ROW';
})()`

console.log('\n起始 =', await ev(session, HS_STATE))

// 方案 1：JS setter + input 事件 + 回车（keydown/keyup 都发）
console.log('\n--- 1: JS setter + 模拟回车 ---')
console.log(await ev(session, `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var inp = rows[i].querySelector('.el-select__input');
    inp.scrollIntoView({block:'center'});
    inp.focus();
    var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, '85235111');
    inp.dispatchEvent(new Event('input', {bubbles:true}));
    inp.dispatchEvent(new KeyboardEvent('keydown', {key:'Enter', code:'Enter', keyCode:13, which:13, bubbles:true, cancelable:true}));
    inp.dispatchEvent(new KeyboardEvent('keypress', {key:'Enter', code:'Enter', keyCode:13, which:13, bubbles:true, cancelable:true}));
    inp.dispatchEvent(new KeyboardEvent('keyup', {key:'Enter', code:'Enter', keyCode:13, which:13, bubbles:true, cancelable:true}));
    return 'done';
  }
  return 'NO_ROW';
})()`))
await sleep(2500)
console.log('结果 =', await ev(session, HS_STATE))

// 方案 2：bsk fill（真实输入）+ bsk press Enter
console.log('\n--- 2: bsk fill + press Enter ---')
if (JSON.parse(await ev(session, HS_STATE)).tagCount === 0) {
  await ev(session, JS_FOCUS)
  await sleep(500)
  const { contextId } = await syncSession(session)
  const fill = await runBsk(['fill', '85235111', '--session', session, '--context', contextId,
    '--selector', '.conditionPanel .el-select__input', '--json'])
  console.log('fill rc =', fill.code, (fill.stdout || '').slice(0, 150).replace(/\n/g, ' '))
  await sleep(1000)
  const { contextId: c2 } = await syncSession(session)
  const press = await runBsk(['press', 'Enter', '--session', session, '--context', c2, '--json'])
  console.log('press rc =', press.code, (press.stdout || '').slice(0, 150).replace(/\n/g, ' '))
  await sleep(2500)
  console.log('结果 =', await ev(session, HS_STATE))
}
