// 排查：怎么可靠地勾选数据源弹窗里的国家
import {
  resumeSession, syncSession, evaluate, runBsk, sleep, clickSelector,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

const JS_X = `(function(){var p=document.querySelector('.conditionPanel');return p?String(Math.round(p.getBoundingClientRect().x)):'NO';})()`
const JS_OPEN = `(function(){var b=document.querySelector('.showConBtn');if(!b)return 'NO';b.click();return 'ok';})()`
const JS_CLICK_LABEL = `(function(){var l=document.querySelector('.conditionPanel .canClickLabel');if(!l)return 'NO';l.click();return 'ok';})()`

// 找越南并返回它的完整信息
const JS_VN_INFO = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  var dlg = null;
  for (var i = 0; i < dlgs.length; i++) {
    var r = dlgs[i].getBoundingClientRect();
    if (r.width > 100 && getComputedStyle(dlgs[i]).display !== 'none') { dlg = dlgs[i]; break; }
  }
  if (!dlg) return JSON.stringify({ok:false, reason:'NO_DIALOG'});
  var panes = dlg.querySelectorAll('.el-tab-pane');
  var pane = null;
  for (var p = 0; p < panes.length; p++) {
    if (getComputedStyle(panes[p]).display !== 'none') { pane = panes[p]; break; }
  }
  if (!pane) return JSON.stringify({ok:false, reason:'NO_PANE'});
  var labs = pane.querySelectorAll('label.el-checkbox.country');
  var target = null;
  for (var c = 0; c < labs.length; c++) {
    if ((labs[c].innerText || '').trim() === '\u8d8a\u5357') { target = labs[c]; break; }
  }
  if (!target) return JSON.stringify({ok:false, reason:'NO_VN'});
  var inp = target.querySelector('input');
  return JSON.stringify({
    ok: true,
    labelCls: String(target.className),
    inputExists: !!inp,
    inputType: inp ? inp.type : null,
    inputChecked: inp ? inp.checked : null,
    innerCheckboxCls: target.querySelector('.el-checkbox__inner') ? String(target.querySelector('.el-checkbox__inner').className) : null
  });
})()`

// 方案 A：点 input
const JS_CLICK_INPUT = `(function(){
  var labs = document.querySelectorAll('label.el-checkbox.country');
  for (var c = 0; c < labs.length; c++) {
    if ((labs[c].innerText || '').trim() !== '\u8d8a\u5357') continue;
    var inp = labs[c].querySelector('input');
    if (!inp) return 'NO_INPUT';
    inp.click();
    return 'clicked_input';
  }
  return 'NO_VN';
})()`

// 方案 B：点 label 本身
const JS_CLICK_LABEL_VN = `(function(){
  var labs = document.querySelectorAll('label.el-checkbox.country');
  for (var c = 0; c < labs.length; c++) {
    if ((labs[c].innerText || '').trim() !== '\u8d8a\u5357') continue;
    labs[c].click();
    return 'clicked_label';
  }
  return 'NO_VN';
})()`

// 方案 C：点 .el-checkbox__inner（视觉上的方块）
const JS_CLICK_INNER = `(function(){
  var labs = document.querySelectorAll('label.el-checkbox.country');
  for (var c = 0; c < labs.length; c++) {
    if ((labs[c].innerText || '').trim() !== '\u8d8a\u5357') continue;
    var inner = labs[c].querySelector('.el-checkbox__inner');
    if (!inner) return 'NO_INNER';
    inner.click();
    return 'clicked_inner';
  }
  return 'NO_VN';
})()`

async function ev(session, js) {
  const { value } = await evaluate(session, js, { unverified: true, url })
  return value
}

const r = await resumeSession('', { url })
const session = r.session
console.log('session =', session)
await sleep(9000)

// 展开并开弹窗
if (String(await ev(session, JS_X)) !== '0') {
  await ev(session, JS_OPEN)
  await sleep(4000)
}
console.log('panelX =', await ev(session, JS_X))
await ev(session, JS_CLICK_LABEL)
await sleep(4000)

console.log('弹窗 =', await ev(session, `(function(){
  var d=document.querySelectorAll('.el-dialog');
  for(var i=0;i<d.length;i++){var r=d[i].getBoundingClientRect();if(r.width>100&&getComputedStyle(d[i]).display!=='none'){
    return JSON.stringify({w:Math.round(r.width),h:Math.round(r.height),countries:d[i].querySelectorAll('label.el-checkbox.country').length});
  }}
  return 'NO_DIALOG';
})()`))

console.log('\n越南初始状态 =', await ev(session, JS_VN_INFO))

// 方案 A
console.log('\n--- A: input.click() ---')
console.log('动作 =', await ev(session, JS_CLICK_INPUT))
await sleep(1500)
console.log('状态 =', await ev(session, JS_VN_INFO))

console.log('\n--- B: label.click() ---')
console.log('动作 =', await ev(session, JS_CLICK_LABEL_VN))
await sleep(1500)
console.log('状态 =', await ev(session, JS_VN_INFO))

console.log('\n--- C: .el-checkbox__inner.click() ---')
console.log('动作 =', await ev(session, JS_CLICK_INNER))
await sleep(1500)
console.log('状态 =', await ev(session, JS_VN_INFO))
