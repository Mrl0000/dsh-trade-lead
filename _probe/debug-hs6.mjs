// 海关编码专项 v2：逐步诊断，看下拉怎么打开、选项怎么选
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

const JS_KILL_ANIM = `(function(){
  var id='bsk-no-anim';
  if(document.getElementById(id)) return 'already';
  var st=document.createElement('style');
  st.id=id; st.textContent='*{transition:none !important;animation:none !important;}';
  document.head.appendChild(st); return 'injected';
})()`

const JS_PANEL_X = `(function(){
  var p=document.querySelector('.conditionPanel');
  return p?String(Math.round(p.getBoundingClientRect().x)):'NO';
})()`

// HS 行的「选择框」本身（不是 input）：.el-select.sourceselect
const HS_SELECT = '.conditionPanel .el-form-item:nth-of-type(6) .el-select.sourceselect'

const JS_HS_PROBE = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g,'') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var tags = rows[i].querySelectorAll('.el-tag');
    var tv = [];
    for (var k = 0; k < tags.length; k++) tv.push((tags[k].innerText||'').trim());
    var selInput = rows[i].querySelector('.el-select__input');
    var inner = rows[i].querySelector('.el-select .el-input__inner');
    var dds = document.querySelectorAll('.el-select-dropdown');
    var visDd = null;
    for (var d = 0; d < dds.length; d++) {
      var dr = dds[d].getBoundingClientRect();
      if (getComputedStyle(dds[d]).display !== 'none' && dr.width > 0) {
        var items = dds[d].querySelectorAll('.el-select-dropdown__item');
        var it = [];
        for (var m = 0; m < items.length && m < 6; m++) it.push((items[m].innerText||'').trim().slice(0,40));
        visDd = {count: items.length, first6: it, rect: {x:Math.round(dr.x),y:Math.round(dr.y),w:Math.round(dr.width)}};
        break;
      }
    }
    return JSON.stringify({
      tagCount: tags.length, tags: tv,
      selectInputValue: selInput ? selInput.value : null,
      innerValue: inner ? inner.value : null,
      activeIsSelectInput: selInput ? document.activeElement === selInput : null,
      activeTag: document.activeElement ? document.activeElement.tagName : null,
      activeCls: document.activeElement && typeof document.activeElement.className === 'string' ? document.activeElement.className : '',
      visibleDropdown: visDd
    });
  }
  return JSON.stringify({found:false});
})()`

const session = (await resumeSession('', { url })).session
console.log('session =', session)
await sleep(12000)

await ev(session, JS_KILL_ANIM)
await ev(session, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
await sleep(2000)
console.log('panelX =', await ev(session, JS_PANEL_X))

console.log('\n=== 初始 ===')
console.log(JSON.stringify(await ev(session, JS_HS_PROBE)))

// A. JS dispatch mousedown 到 el-select（Element UI 靠 mousedown 触发下拉）
console.log('\n=== A. JS mousedown 到 .el-select.sourceselect ===')
console.log(JSON.stringify(await ev(session, `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g,'') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var sel = rows[i].querySelector('.el-select.sourceselect');
    var inner = sel ? sel.querySelector('.el-input__inner') : null;
    var target = inner || sel;
    if (!target) return 'NO_TARGET';
    var r = target.getBoundingClientRect();
    var o = {bubbles:true, cancelable:true, clientX:r.x+r.width/2, clientY:r.y+r.height/2, view:window, button:0};
    target.dispatchEvent(new MouseEvent('mousedown', o));
    target.dispatchEvent(new MouseEvent('mouseup', o));
    target.dispatchEvent(new MouseEvent('click', o));
    if (inner) inner.focus();
    return 'dispatched on ' + target.tagName;
  }
  return 'NO_ROW';
})()`)))
await sleep(2000)
console.log('A 后 =', JSON.stringify(await ev(session, JS_HS_PROBE)))

// B. 真鼠标点（用更窄的选择器）
console.log('\n=== B. bsk 真鼠标点 el-select ===')
try {
  const { contextId } = await syncSession(session)
  const res = await runBsk(['click', '--selector', HS_SELECT,
    '--session', session, '--context', contextId, '--json'])
  console.log('rc =', res.code, (res.stdout || '').replace(/\n/g,' ').slice(0, 300))
} catch (e) { console.log('err:', e.message) }
await sleep(2500)
console.log('B 后 =', JSON.stringify(await ev(session, JS_HS_PROBE)))
