// 排查：海关编码怎么才能变成标签
import {
  resumeSession, syncSession, evaluate, runBsk, sleep, clickSelector,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

const JS_X = `(function(){var p=document.querySelector('.conditionPanel');return p?String(Math.round(p.getBoundingClientRect().x)):'NO';})()`
const JS_OPEN = `(function(){var b=document.querySelector('.showConBtn');if(!b)return 'NO';b.click();return 'ok';})()`

async function ev(session, js) {
  const { value } = await evaluate(session, js, { unverified: true, url })
  return value
}

// 找海关编码行，返回它的 DOM 结构
const JS_HS_STRUCT = `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var inputs = rows[i].querySelectorAll('input');
    var info = [];
    for (var k = 0; k < inputs.length; k++) {
      var inp = inputs[k];
      var r = inp.getBoundingClientRect();
      info.push({
        idx: k,
        cls: typeof inp.className === 'string' ? inp.className : '',
        type: inp.type,
        value: inp.value,
        readOnly: inp.readOnly,
        visible: r.width > 0 && r.height > 0,
        rect: {x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)},
        placeholder: inp.placeholder || ''
      });
    }
    return JSON.stringify({
      rowIndex: i,
      inputCount: inputs.length,
      inputs: info,
      html: rows[i].innerHTML.slice(0, 600)
    });
  }
  return JSON.stringify({found: false});
})()`

// 填值后看下拉里出现了什么
const JS_DROPDOWN = `(function(){
  var dds = document.querySelectorAll('.el-select-dropdown');
  var out = [];
  for (var i = 0; i < dds.length; i++) {
    var vis = getComputedStyle(dds[i]).display !== 'none' && dds[i].getBoundingClientRect().width > 0;
    if (!vis) continue;
    var items = dds[i].querySelectorAll('.el-select-dropdown__item');
    var texts = [];
    for (var k = 0; k < items.length && k < 8; k++) {
      texts.push({t: (items[k].innerText || '').trim().slice(0, 30), vis: items[k].getBoundingClientRect().width > 0});
    }
    out.push({visible: true, itemCount: items.length, first8: texts});
  }
  return JSON.stringify({openDropdowns: out.length, dropdowns: out});
})()`

// 方案 A：原生 setter + input 事件（触发 Vue 的 v-model）
function jsFillHs(code) {
  return `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var inp = rows[i].querySelector('.el-select__input');
    if (!inp) return JSON.stringify({ok:false, reason:'NO_SELECT_INPUT'});
    inp.focus();
    var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, ${JSON.stringify(code)});
    inp.dispatchEvent(new Event('input', {bubbles: true}));
    inp.dispatchEvent(new Event('change', {bubbles: true}));
    return JSON.stringify({ok:true, value: inp.value});
  }
  return JSON.stringify({ok:false, reason:'NO_ROW'});
})()`
}

const r = await resumeSession('', { url })
const session = r.session
console.log('session =', session)
await sleep(9000)

if (String(await ev(session, JS_X)) !== '0') {
  await ev(session, JS_OPEN)
  await sleep(4000)
}
console.log('panelX =', await ev(session, JS_X))

console.log('\n=== 海关编码行结构 ===')
console.log(await ev(session, JS_HS_STRUCT))

console.log('\n=== 填值 ===')
console.log(await ev(session, jsFillHs('85235111')))
await sleep(2000)

console.log('\n=== 下拉状态 ===')
console.log(await ev(session, JS_DROPDOWN))

// 再看标签
console.log('\n=== 当前标签 ===')
console.log(await ev(session, `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var tags = rows[i].querySelectorAll('.el-tag');
    var v = [];
    for (var k = 0; k < tags.length; k++) v.push((tags[k].innerText || '').trim());
    return JSON.stringify({tagCount: tags.length, tags: v});
  }
  return 'NO_ROW';
})()`))
