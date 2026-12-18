// 海关编码专项排查：开面板 → 真鼠标点输入框 → 看下拉 → 输入 → 回车 → 看标签
import {
  resumeSession, syncSession, evaluate, runBsk, sleep, parseJsonReply,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

function asObj(v) {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string') {
    try { return JSON.parse(v) } catch { return { raw: v } }
  }
  return { raw: v }
}

async function ev(session, js) {
  const { value } = await evaluate(session, js, { unverified: true, url })
  return asObj(value)
}

const JS_STATE = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return JSON.stringify({panel: null});
  var r = p.getBoundingClientRect();
  return JSON.stringify({x: Math.round(r.x)});
})()`

/** 开面板：只点一次，长等 40 秒。这是 toggle，连点会关回去。 */
async function openPanel(session) {
  const before = await ev(session, JS_STATE)
  if (before.x === 0) return { ok: true, already: true }
  await ev(session, `(function(){var b=document.querySelector('.showConBtn');if(!b)return 'NO';b.click();return 'ok';})()`)
  for (let i = 1; i <= 40; i += 1) {
    await sleep(1000)
    const s = await ev(session, JS_STATE)
    if (s.x === 0) return { ok: true, waitedSec: i }
  }
  return { ok: false, final: await ev(session, JS_STATE) }
}

const JS_HS_INFO = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var tags = rows[i].querySelectorAll('.el-tag');
    var v = [];
    for (var k = 0; k < tags.length; k++) v.push((tags[k].innerText || '').trim());
    var inp = rows[i].querySelector('.el-select__input');
    var ir = inp ? inp.getBoundingClientRect() : null;
    return JSON.stringify({
      tagCount: tags.length, tags: v,
      inputValue: inp ? inp.value : null,
      focused: inp ? (document.activeElement === inp) : null,
      inputRect: ir ? {x: Math.round(ir.x), y: Math.round(ir.y), w: Math.round(ir.width), h: Math.round(ir.height)} : null
    });
  }
  return JSON.stringify({found: false});
})()`

const JS_DROPDOWN = `(function(){
  var dds = document.querySelectorAll('.el-select-dropdown');
  var out = [];
  for (var i = 0; i < dds.length; i++) {
    var r = dds[i].getBoundingClientRect();
    var disp = getComputedStyle(dds[i]).display;
    if (disp === 'none' || r.width <= 0) continue;
    var items = dds[i].querySelectorAll('.el-select-dropdown__item');
    var t = [];
    for (var k = 0; k < items.length && k < 10; k++) t.push((items[k].innerText || '').trim().slice(0, 40));
    out.push({count: items.length, first10: t});
  }
  return JSON.stringify({visible: out.length, dropdowns: out});
})()`

const session = (await resumeSession('', { url })).session
console.log('session =', session)
await sleep(12000)

const opened = await openPanel(session)
console.log('面板 =', opened)
if (!opened.ok) process.exit(1)

console.log('\n=== 初始 HS 状态 ===')
console.log(await ev(session, JS_HS_INFO))

// 真鼠标点输入框
console.log('\n=== 真鼠标点 HS 输入框 ===')
try {
  const { contextId } = await syncSession(session)
  const res = await runBsk(['click', '--selector', '.conditionPanel .el-select__input',
    '--session', session, '--context', contextId, '--json'])
  console.log('rc =', res.code, (res.stdout || '').replace(/\n/g, ' ').slice(0, 200))
} catch (e) { console.log('err:', e.message) }
await sleep(2000)
console.log('焦点 =', await ev(session, JS_HS_INFO))
console.log('下拉 =', await ev(session, JS_DROPDOWN))

// bsk fill 输数字
console.log('\n=== bsk fill 输入 85235111 ===')
try {
  const { contextId } = await syncSession(session)
  const fill = await runBsk(['fill', '85235111', '--session', session, '--context', contextId,
    '--selector', '.conditionPanel .el-select__input', '--json'])
  console.log('fill rc =', fill.code, (fill.stdout || '').replace(/\n/g, ' ').slice(0, 200))
} catch (e) { console.log('fill err:', e.message) }
await sleep(2500)
console.log('输入后 =', await ev(session, JS_HS_INFO))
console.log('下拉 =', await ev(session, JS_DROPDOWN))

// 回车
console.log('\n=== press Enter ===')
try {
  const { contextId } = await syncSession(session)
  const press = await runBsk(['press', 'Enter', '--session', session, '--context', contextId, '--json'])
  console.log('press rc =', press.code, (press.stdout || '').replace(/\n/g, ' ').slice(0, 200))
} catch (e) { console.log('press err:', e.message) }
await sleep(2500)
console.log('回车后 =', await ev(session, JS_HS_INFO))
console.log('下拉 =', await ev(session, JS_DROPDOWN))
