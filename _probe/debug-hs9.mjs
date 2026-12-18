// 海关编码 v9：下拉是内联的，输入后选项已生成，直接点 li
//
// 关键发现（来自 hs-row.html）：
//   <div class="el-select-dropdown el-popper is-multiple selectpop" style="display:none">
//     <ul class="el-select-dropdown__list">
//       <li class="el-select-dropdown__item"><span>85235111</span></li>
//   → 下拉不是 append-to-body，就在 .el-select 里
//   → 输入编码后选项已经渲染出来了，只是 dropdown 的 display:none
//   → Vue 的 click handler 绑在 li 上，display:none 不影响 el.click()
//
// 所以正确路径是：输入 → 拿 li → li.click() → 验证 .el-tag 出现

import {
  resumeSession, evaluate, sleep,
} from '../plugin/lib/bsk.js'
import fs from 'node:fs'

const url = 'https://g6.globalwits.cn/tradesearch/index'
const OUT = 'D:/dsh工作区/外贸客户开发/_probe/hs-solve.json'
const lines = []
const say = (...a) => {
  const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')
  console.log(s)
  lines.push(s)
}
function asObj(v) {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch { return { raw: v } } }
  return { raw: v }
}
async function ev(s, js) {
  const { value } = await evaluate(s, js, { unverified: true, url })
  return asObj(value)
}

const JS_KILL = `(function(){
  var id='bsk-no-anim';
  if(document.getElementById(id)) return 'already';
  var st=document.createElement('style');
  st.id=id; st.textContent='*{transition:none !important;animation:none !important;}';
  document.head.appendChild(st); return 'injected';
})()`

const JS_X = `(function(){
  var p=document.querySelector('.conditionPanel');
  if(!p) return 'NO_PANEL';
  return String(Math.round(p.getBoundingClientRect().x));
})()`

/** 找到 HS 行（按 label 文本），返回 row 元素。 */
const FIND_HS_ROW = `
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  var row = null;
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
    if (n.indexOf('海关编码') >= 0) { row = rows[i]; break; }
  }
`

const JS_HS_STATE = `(function(){
  ${FIND_HS_ROW}
  if (!row) return JSON.stringify({found:false});
  var tags = row.querySelectorAll('.el-tag');
  var tv = [];
  for (var k = 0; k < tags.length; k++) tv.push((tags[k].innerText||'').trim());
  var dd = row.querySelector('.el-select-dropdown');
  var items = dd ? dd.querySelectorAll('.el-select-dropdown__item') : [];
  var it = [];
  for (var m = 0; m < items.length; m++) it.push((items[m].innerText||'').trim().slice(0,30));
  return JSON.stringify({
    found: true,
    tagCount: tags.length, tags: tv,
    dropdownDisplay: dd ? getComputedStyle(dd).display : null,
    optionCount: items.length,
    options: it
  });
})()`

// 输入编码（触发过滤/v-model）
function jsTypeCode(code) {
  return `(function(){
    ${FIND_HS_ROW}
    if (!row) return JSON.stringify({ok:false, reason:'NO_ROW'});
    var inp = row.querySelector('.el-select__input');
    if (!inp) return JSON.stringify({ok:false, reason:'NO_INPUT'});
    inp.focus();
    var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, ${JSON.stringify(code)});
    inp.dispatchEvent(new Event('input', {bubbles:true}));
    return JSON.stringify({ok:true, value: inp.value});
  })()`
}

// 点下拉选项（核心方案）
function jsClickOption(code) {
  return `(function(){
    ${FIND_HS_ROW}
    if (!row) return JSON.stringify({ok:false, reason:'NO_ROW'});
    var dd = row.querySelector('.el-select-dropdown');
    if (!dd) return JSON.stringify({ok:false, reason:'NO_DROPDOWN'});
    var items = dd.querySelectorAll('.el-select-dropdown__item');
    if (!items.length) return JSON.stringify({ok:false, reason:'NO_OPTIONS'});

    // 优先找文本匹配的，没有就取第一个
    var target = null;
    for (var i = 0; i < items.length; i++) {
      var t = (items[i].innerText||'').trim();
      if (t === ${JSON.stringify(code)} || t.indexOf(${JSON.stringify(code)}) >= 0) { target = items[i]; break; }
    }
    if (!target) target = items[0];

    var text = (target.innerText||'').trim();
    var cls = typeof target.className === 'string' ? target.className : '';

    // 先派发 mousedown/up（Element UI 的选项主要靠 click）
    var r = target.getBoundingClientRect();
    var o = {bubbles:true, cancelable:true, view:window, clientX: r.x + (r.width||1)/2, clientY: r.y + (r.height||1)/2};
    target.dispatchEvent(new MouseEvent('mousedown', o));
    target.dispatchEvent(new MouseEvent('mouseup', o));
    target.click();

    return JSON.stringify({ok:true, clicked: text, cls: cls, rect: r.width>0 ? {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)} : null});
  })()`
}

// 备选：先把 dropdown 显示出来再点
function jsShowThenClick(code) {
  return `(function(){
    ${FIND_HS_ROW}
    if (!row) return JSON.stringify({ok:false, reason:'NO_ROW'});
    var dd = row.querySelector('.el-select-dropdown');
    if (!dd) return JSON.stringify({ok:false, reason:'NO_DROPDOWN'});
    dd.style.display = 'block';
    var items = dd.querySelectorAll('.el-select-dropdown__item');
    if (!items.length) return JSON.stringify({ok:false, reason:'NO_OPTIONS'});
    var target = items[0];
    for (var i = 0; i < items.length; i++) {
      if (((items[i].innerText||'').trim()).indexOf(${JSON.stringify(code)}) >= 0) { target = items[i]; break; }
    }
    target.click();
    return JSON.stringify({ok:true, clicked: (target.innerText||'').trim(), shown: true});
  })()`
}

async function main() {
  const s = (await resumeSession('', { url })).session
  say('session =', s)
  await sleep(13000)

  const login = await ev(s, `(function(){return JSON.stringify({url:location.href, isLogin:location.href.indexOf('/login')>=0});})()`)
  say('登录 =', login)
  if (login.isLogin) { say('❌ 掉登录'); fs.writeFileSync(OUT, lines.join('\n'), 'utf8'); process.exit(1) }

  await ev(s, JS_KILL)
  if (String(await ev(s, JS_X)) !== '0') {
    await ev(s, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
    await sleep(2500)
  }
  say('panelX =', await ev(s, JS_X))

  say('\n=== 初始 ===')
  say(JSON.stringify(await ev(s, JS_HS_STATE)))

  say('\n=== 1. 输入编码 ===')
  say(JSON.stringify(await ev(s, jsTypeCode('85235111'))))
  await sleep(2000)
  say('输入后 =', JSON.stringify(await ev(s, JS_HS_STATE)))

  say('\n=== 2. 直接点下拉选项 ===')
  const clicked = await ev(s, jsClickOption('85235111'))
  say('点击 =', JSON.stringify(clicked))
  await sleep(2500)
  let state = await ev(s, JS_HS_STATE)
  say('点后 =', JSON.stringify(state))
  fs.writeFileSync(OUT, lines.join('\n'), 'utf8')

  if (state.tagCount > 0) {
    say('\n✅ 成功！海关编码已变成标签')
    return
  }

  say('\n=== 3. 备选：显示 dropdown 再点 ===')
  say(JSON.stringify(await ev(s, jsShowThenClick('85235111'))))
  await sleep(2500)
  state = await ev(s, JS_HS_STATE)
  say('结果 =', JSON.stringify(state))
  fs.writeFileSync(OUT, lines.join('\n'), 'utf8')

  if (state.tagCount > 0) say('\n✅ 备选方案成功')
  else say('\n❌ 两个方案都失败')
}

main().catch((e) => {
  say('ERROR:', String(e?.message || e))
  fs.writeFileSync(OUT, lines.join('\n'), 'utf8')
  process.exit(3)
})
