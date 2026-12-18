// 海关编码 v3：真实交互路径 + Vue 数据层双路并进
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

const session = (await resumeSession('', { url })).session
console.log('session =', session)
await sleep(12000)
await ev(session, JS_KILL_ANIM)
await ev(session, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
await sleep(2000)

// 1. 视口与面板几何，确认 HS 行是否在视口内
console.log('\n=== 几何 ===')
console.log(JSON.stringify(await ev(session, `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g,'') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var sel = rows[i].querySelector('.el-select.sourceselect');
    var inner = sel ? sel.querySelector('.el-input__inner') : null;
    var sr = sel ? sel.getBoundingClientRect() : null;
    var ir = inner ? inner.getBoundingClientRect() : null;
    return JSON.stringify({
      viewport: {w: innerWidth, h: innerHeight},
      scrollY: scrollY,
      selectRect: sr ? {x:Math.round(sr.x),y:Math.round(sr.y),w:Math.round(sr.width),h:Math.round(sr.height)} : null,
      innerRect: ir ? {x:Math.round(ir.x),y:Math.round(ir.y),w:Math.round(ir.width),h:Math.round(ir.height)} : null,
      inViewport: ir ? (ir.y >= 0 && ir.y + ir.height <= innerHeight) : null,
      selectCls: sel ? String(sel.className) : null
    });
  }
  return 'NO_ROW';
})()`), null, 1))

// 2. 看 el-select 上的 Vue 组件实例
console.log('\n=== el-select 的 Vue 实例 ===')
console.log(JSON.stringify(await ev(session, `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g,'') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var sel = rows[i].querySelector('.el-select.sourceselect');
    if (!sel) return 'NO_SELECT';
    var vm = sel.__vue__;
    if (!vm) {
      // 往上找
      var el = sel, d = 0;
      while (el && d < 5) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
    }
    if (!vm) return JSON.stringify({found:false});
    var dataKeys = [];
    try { dataKeys = Object.keys(vm.$data || {}); } catch(e) {}
    return JSON.stringify({
      found: true,
      name: vm.$options ? (vm.$options.name || vm.$options.componentName || '') : '',
      dataKeys: dataKeys.slice(0, 25),
      visible: vm.visible,
      value: vm.value,
      multiple: vm.multiple,
      filterable: vm.filterable
    });
  }
  return 'NO_ROW';
})()`), null, 1))

// 3. 点 .el-input__inner（外层，Element UI 的 select 触发点）
console.log('\n=== 点 el-input__inner ===')
console.log(JSON.stringify(await ev(session, `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g,'') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var sel = rows[i].querySelector('.el-select.sourceselect');
    var inner = sel.querySelector('.el-input__inner');
    inner.scrollIntoView({block:'center'});
    var r = inner.getBoundingClientRect();
    var o = {bubbles:true, cancelable:true, clientX:r.x+r.width/2, clientY:r.y+r.height/2, view:window, button:0};
    inner.dispatchEvent(new MouseEvent('mousedown', o));
    inner.dispatchEvent(new MouseEvent('mouseup', o));
    inner.dispatchEvent(new MouseEvent('click', o));
    return JSON.stringify({clickedAt: {x: Math.round(r.x+r.width/2), y: Math.round(r.y+r.height/2)}, selClsAfter: String(sel.className)});
  }
  return 'NO_ROW';
})()`)))
await sleep(2000)

console.log('\n=== 点后状态 ===')
console.log(JSON.stringify(await ev(session, `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g,'') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var sel = rows[i].querySelector('.el-select.sourceselect');
    var dds = document.querySelectorAll('.el-select-dropdown');
    var open = 0, samples = [];
    for (var d = 0; d < dds.length; d++) {
      var dr = dds[d].getBoundingClientRect();
      if (getComputedStyle(dds[d]).display !== 'none' && dr.width > 0) {
        open++;
        var items = dds[d].querySelectorAll('.el-select-dropdown__item');
        for (var m = 0; m < items.length && m < 5; m++) samples.push((items[m].innerText||'').trim().slice(0,40));
      }
    }
    return JSON.stringify({
      selCls: String(sel.className),
      isFocus: String(sel.className).indexOf('is-focus') >= 0,
      openDropdowns: open,
      samples: samples,
      activeCls: document.activeElement && typeof document.activeElement.className === 'string' ? document.activeElement.className : ''
    });
  }
  return 'NO_ROW';
})()`), null, 1))
