// 海关编码专项：面板打开（已修好）后，看输入框真实交互路径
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

const session = (await resumeSession('', { url })).session
console.log('session =', session)
await sleep(12000)

await ev(session, JS_KILL_ANIM)
await ev(session, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
await sleep(2000)
console.log('panelX =', await ev(session, JS_PANEL_X))

// HS 行的完整结构，包括外层容器的 class 链
console.log('\n=== HS 行结构 ===')
console.log(JSON.stringify(await ev(session, `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\s+/g,'') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var content = rows[i].querySelector('.el-form-item__content');
    // 列出 content 下所有元素（2 层）
    var tree = [];
    var walk = function(el, depth, path) {
      if (depth > 3) return;
      var r = el.getBoundingClientRect();
      tree.push({
        d: depth,
        tag: el.tagName.toLowerCase(),
        cls: (typeof el.className === 'string' ? el.className : '').slice(0, 70),
        vis: r.width > 0 && r.height > 0,
        rect: r.width > 0 ? {x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)} : null,
        val: el.tagName === 'INPUT' ? el.value : null,
        ph: el.tagName === 'INPUT' ? el.placeholder : null,
        ro: el.tagName === 'INPUT' ? el.readOnly : null
      });
      for (var c = 0; c < el.children.length && c < 6; c++) walk(el.children[c], depth+1, path + '>' + c);
    };
    if (content) walk(content, 0, 'content');
    return JSON.stringify({rowIndex: i, tree: tree}, null, 1);
  }
  return JSON.stringify({found:false});
})()`), null, 1))

// 尝试：真实鼠标点那个 inputarea 容器
console.log('\n=== 真鼠标点 .inputarea ===')
try {
  const { contextId } = await syncSession(session)
  const res = await runBsk(['click', '--selector', '.conditionPanel .inputarea',
    '--session', session, '--context', contextId, '--json'])
  console.log('rc =', res.code, (res.stdout || '').replace(/\n/g,' ').slice(0, 300))
} catch (e) { console.log('err:', e.message) }
await sleep(2000)

console.log('\n=== 点后下拉/焦点 ===')
console.log(JSON.stringify(await ev(session, `(function(){
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var name = lab ? (lab.innerText || '').replace(/\s+/g,'') : '';
    if (name.indexOf('海关编码') < 0) continue;
    var inp = rows[i].querySelector('.el-select__input');
    var dds = document.querySelectorAll('.el-select-dropdown');
    var vis = 0;
    for (var k = 0; k < dds.length; k++) {
      if (getComputedStyle(dds[k]).display !== 'none' && dds[k].getBoundingClientRect().width > 0) vis++;
    }
    return JSON.stringify({
      focused: inp ? document.activeElement === inp : null,
      activeCls: document.activeElement ? (typeof document.activeElement.className === 'string' ? document.activeElement.className : '') : null,
      visibleDropdowns: vis
    });
  }
  return 'NO_ROW';
})()`), null, 1))
