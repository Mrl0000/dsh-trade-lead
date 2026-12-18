// 找「共N条」的真实 DOM 位置
//
// 背景：我之前读 .el-pagination.is-background 里的 .el-pagination__total 得到 null，
// 但用户截图里明明有「共33299条」。说明总数不在那个容器里。
//
// 本脚本：在整页范围内搜「共」字，把包含它的所有元素链 dump 出来。

import { resumeSession, evaluate, sleep } from '../plugin/lib/bsk.js'
import fs from 'node:fs'

const url = 'https://g6.globalwits.cn/tradesearch/index'
const lines = []
const say = (...a) => {
  const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')
  console.log(s); lines.push(s)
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

const GET_VM = `
  var p = document.querySelector('.conditionPanel');
  var vm = null;
  if (p) {
    var el = p, d = 0;
    while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
  }
`

// 全页搜含「共」的元素，列出它们的标签/class/文本/位置
const JS_FIND_GONG = `(function(){
  var out = [];
  var all = document.querySelectorAll('*');
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    // 只看直接文本里含「共」的
    var direct = '';
    for (var k = 0; k < el.childNodes.length; k++) {
      if (el.childNodes[k].nodeType === 3) direct += el.childNodes[k].nodeValue;
    }
    if (direct.indexOf('\\u5171') < 0) continue;
    var r = el.getBoundingClientRect();
    out.push({
      tag: el.tagName.toLowerCase(),
      cls: (typeof el.className === 'string' ? el.className : '').slice(0, 80),
      id: el.id || '',
      text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 60),
      directText: direct.replace(/\\s+/g, ' ').trim().slice(0, 60),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      parentCls: el.parentElement ? String(el.parentElement.className).slice(0, 60) : null,
      grandCls: el.parentElement && el.parentElement.parentElement ? String(el.parentElement.parentElement.className).slice(0, 60) : null
    });
  }
  return JSON.stringify({ count: out.length, hits: out }, null, 1);
})()`

// 分页容器整体结构
const JS_PAGER_AREA = `(function(){
  var pc = document.querySelectorAll('.pagination-container');
  var out = [];
  for (var i = 0; i < pc.length; i++) {
    var r = pc[i].getBoundingClientRect();
    out.push({
      i: i,
      visible: r.width > 0 && r.height > 0,
      cls: String(pc[i].className),
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      text: (pc[i].innerText || '').replace(/\\s+/g, ' ').slice(0, 150),
      childClasses: (function(){
        var v = [];
        for (var c = 0; c < pc[i].children.length && c < 10; c++) {
          v.push(pc[i].children[c].tagName.toLowerCase() + '.' + String(pc[i].children[c].className).slice(0, 50));
        }
        return v;
      })()
    });
  }
  return JSON.stringify({ count: pc.length, containers: out }, null, 1);
})()`

async function main() {
  const s = (await resumeSession('', { url })).session
  say('session =', s)
  await sleep(14000)

  // 登录检查
  const login = await ev(s, `(function(){return JSON.stringify({url:location.href, isLogin:location.href.indexOf('/login')>=0});})()`)
  say('登录 =', JSON.stringify(login))
  if (login.isLogin) { say('❌ 掉登录'); process.exit(1) }

  await ev(s, JS_KILL)

  // 展开面板
  if (String(await ev(s, `(function(){var p=document.querySelector('.conditionPanel');return p?String(Math.round(p.getBoundingClientRect().x)):'NO';})()`)) !== '0') {
    await ev(s, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
    await sleep(2500)
  }

  // 设条件：越南 + 2024-01~2024-06 + 85235111
  await ev(s, `(function(){
    ${GET_VM}
    if (!vm) return 'NO_VM';
    vm.getUserCountries();
    vm.setSID(['401']);
    return 'ok';
  })()`)
  await sleep(1200)

  await ev(s, `(function(){
    ${GET_VM}
    var d = vm.$data, want = ['202401','202406'];
    if (d.dateObj_SimpleCondition) d.dateObj_SimpleCondition.FieldValue = want.slice();
    if (d.dateObj_SimpleCondition_Dialog) d.dateObj_SimpleCondition_Dialog.FieldValue = want.slice();
    var arr = d.SearchModelArr || [];
    for (var i=0;i<arr.length;i++){var con=arr[i].SearchCon||[];for(var j=0;j<con.length;j++){var ks=con[j].FieldESKey||[];for(var k=0;k<ks.length;k++){if(String(ks[k]).toLowerCase().indexOf('month')>=0){con[j].FieldValue=want.slice();break;}}}}
    return 'ok';
  })()`)
  await sleep(1200)

  await ev(s, `(function(){
    var rows=document.querySelectorAll('.conditionPanel .el-form-item');
    for(var i=0;i<rows.length;i++){
      var lab=rows[i].querySelector('.el-form-item__label');
      var n=lab?(lab.innerText||'').replace(/\\s+/g,''):'';
      if(n.indexOf('海关编码')<0)continue;
      var inp=rows[i].querySelector('.el-select__input');
      if(!inp)continue;
      inp.focus();
      var setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
      setter.call(inp,'85235111');
      inp.dispatchEvent(new Event('input',{bubbles:true}));
      break;
    }
    return 'ok';
  })()`)
  await sleep(2000)

  await ev(s, `(function(){
    var rows=document.querySelectorAll('.conditionPanel .el-form-item');
    for(var i=0;i<rows.length;i++){
      var lab=rows[i].querySelector('.el-form-item__label');
      var n=lab?(lab.innerText||'').replace(/\\s+/g,''):'';
      if(n.indexOf('海关编码')<0)continue;
      var dd=rows[i].querySelector('.el-select-dropdown');
      var items=dd?dd.querySelectorAll('.el-select-dropdown__item'):[];
      if(items.length){items[0].click();return 'clicked';}
      return 'no_options';
    }
    return 'no_row';
  })()`)
  await sleep(1500)

  // 提交
  await ev(s, `(function(){var b=document.querySelector('#condition_panel_confirmbut');if(b)b.click();return 1;})()`)

  // 等结果
  let rows = null
  for (let i = 1; i <= 15; i += 1) {
    await sleep(2000)
    rows = await ev(s, `(function(){
      var tab=document.querySelector('#searchTab');
      if(!tab)return JSON.stringify({found:false});
      return JSON.stringify({found:true, rowCount: tab.querySelectorAll('tbody tr').length});
    })()`)
    if (rows.found && rows.rowCount > 0) break
  }
  say('结果行数 =', rows.rowCount)

  say('\n=== 1. 全页搜「共」字 ===')
  say(JSON.stringify(await ev(s, JS_FIND_GONG), null, 1))

  say('\n=== 2. 分页容器结构 ===')
  say(JSON.stringify(await ev(s, JS_PAGER_AREA), null, 1))

  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/total-locate.log', lines.join('\n'), 'utf8')
  say('\n写入 total-locate.log')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); process.exit(3) })
