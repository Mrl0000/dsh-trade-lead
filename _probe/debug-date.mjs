// 日期范围：fill 改了 DOM 但没进 Vue model，必须走组件数据层
//
// 证据（2026-12-16 实测）：
//   · fill 后回读 DOM：ins[0].value = "2024-01"、ins[1].value = "2024-06" ✅
//   · 但提交后结果页顶部回显是：**「月份在 202511 到 202610 之间」** ❌
//   → 说明 fill 只改了输入框显示值，Vue 的搜索模型用的还是默认值
//
// 面板组件（ConditionPanelEX）有这些相关方法：
//   setDate / handleDateChange / handleDateChange_base / handleDateChange_SimpleCondition
// 数据键：
//   dateObj_SimpleCondition / dateObj_SimpleCondition_Dialog / dateObj
//
// 本脚本：找出日期真正存在哪，并试几种写入方式，每次都用「提交后回显」验证。

import { resumeSession, evaluate, sleep, syncSession, runBsk } from '../plugin/lib/bsk.js'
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

const JS_X = `(function(){var p=document.querySelector('.conditionPanel');if(!p)return 'NO';return String(Math.round(p.getBoundingClientRect().x));})()`

const GET_VM = `
  var p = document.querySelector('.conditionPanel');
  if (!p) return null;
  var el = p, d = 0, vm = null;
  while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
`

// 1. 面板里所有跟日期有关的数据，看真实存储位置
const JS_DATE_DATA = `(function(){
  ${GET_VM}
  if (!vm) return JSON.stringify({found:false});
  var d = vm.$data || {};
  var keys = Object.keys(d);
  var out = {};
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (!/date|Date|month|Month|time|Time/i.test(k)) continue;
    var v = d[k];
    var json = null;
    try { json = JSON.stringify(v); } catch(e) { json = String(v); }
    out[k] = json && json.length > 400 ? json.slice(0, 400) + '…' : json;
  }
  return JSON.stringify({found:true, dateRelated: out}, null, 1);
})()`

// 2. SearchModelArr 里日期条件长什么样
const JS_SEARCH_MODEL = `(function(){
  ${GET_VM}
  if (!vm) return JSON.stringify({found:false});
  var arr = vm.$data.SearchModelArr || [];
  var out = [];
  for (var i = 0; i < arr.length; i++) {
    var con = arr[i].SearchCon || [];
    for (var j = 0; j < con.length; j++) {
      var c = con[j];
      var key = JSON.stringify(c.FieldESKey || c.FieldKey || '');
      if (!/month|date|time/i.test(key)) continue;
      out.push({modelIndex: i, conIndex: j, item: c});
    }
  }
  return JSON.stringify({found: out.length > 0, dateConditions: out}, null, 1);
})()`

// 3. 提交后顶部回显
const JS_ECHO = `(function(){
  var body = document.body.innerText.replace(/\\s+/g, ' ');
  var m = body.match(/月份在\\s*\\d{6}\\s*到\\s*\\d{6}\\s*之间/);
  var totalMatch = body.match(/共\\s*([\\d,]+)\\s*条/);
  return JSON.stringify({
    monthEcho: m ? m[0] : null,
    totalEcho: totalMatch ? totalMatch[1] : null,
    hasDataSourceVN: body.indexOf('数据源=越南') >= 0,
    hasHs: body.indexOf('85235111') >= 0
  });
})()`

// 4. 直接写 dateObj_SimpleCondition 的 FieldValue，再调处理函数
function jsSetDateViaData(from, to) {
  return `(function(){
    ${GET_VM}
    if (!vm) return JSON.stringify({ok:false, reason:'NO_VM'});
    var d = vm.$data;
    var obj = d.dateObj_SimpleCondition;
    if (!obj) return JSON.stringify({ok:false, reason:'NO_DATE_OBJ'});

    var before = JSON.stringify(obj.FieldValue);
    obj.FieldValue = [${JSON.stringify(from)}, ${JSON.stringify(to)}];

    // 尝试调组件的日期处理函数，让搜索模型同步
    var called = [];
    var fns = ['handleDateChange_SimpleCondition', 'handleDateChange_base', 'handleDateChange', 'setDate'];
    for (var i = 0; i < fns.length; i++) {
      if (typeof vm[fns[i]] === 'function') {
        try {
          if (fns[i] === 'setDate') { vm.setDate('dateObj_SimpleCondition', false); }
          else if (fns[i] === 'handleDateChange_SimpleCondition') { vm.handleDateChange_SimpleCondition(obj.FieldValue); }
          else if (fns[i] === 'handleDateChange_base') { vm.handleDateChange_base('dateObj_SimpleCondition'); }
          else { vm.handleDateChange(obj.FieldValue); }
          called.push(fns[i]);
        } catch (e) {
          called.push(fns[i] + ':ERR ' + String(e && e.message || e).slice(0, 60));
        }
      }
    }
    return JSON.stringify({ok:true, before: before, after: JSON.stringify(obj.FieldValue), called: called});
  })()`
}

const JS_CLICK_SUBMIT = `(function(){
  var b = document.querySelector('#condition_panel_confirmbut');
  if (!b) return 'NO_BTN';
  b.click();
  return 'clicked';
})()`

async function main() {
  const s = (await resumeSession('', { url })).session
  say('session =', s)
  await sleep(14000)
  await ev(s, JS_KILL)

  if (String(await ev(s, JS_X)) !== '0') {
    await ev(s, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
    await sleep(2500)
  }

  say('\n=== 1. 面板里所有日期相关数据 ===')
  say(JSON.stringify(await ev(s, JS_DATE_DATA), null, 1))

  say('\n=== 2. SearchModelArr 里的日期条件 ===')
  say(JSON.stringify(await ev(s, JS_SEARCH_MODEL), null, 1))

  say('\n=== 3. 写 dateObj_SimpleCondition.FieldValue 并调处理函数 ===')
  say(JSON.stringify(await ev(s, jsSetDateViaData('2024-01', '2024-06'))))
  await sleep(2000)

  say('\n=== 4. 写后日期数据 ===')
  say(JSON.stringify(await ev(s, JS_DATE_DATA), null, 1))

  say('\n=== 5. 写后 SearchModelArr 日期条件 ===')
  say(JSON.stringify(await ev(s, JS_SEARCH_MODEL), null, 1))

  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/date-probe.log', lines.join('\n'), 'utf8')
  say('\n写入 date-probe.log')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); process.exit(3) })
