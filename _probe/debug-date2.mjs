// 日期范围 v2：真实存储格式是 "202401" 而不是 "2024-01"
//
// 关键发现（2026-12-16）：
//   · dateObj_SimpleCondition.FieldValue = ["202601","202612"]   ← yyyyMM 字符串，不是 yyyy-MM
//   · SearchModelArr[1].SearchCon[0].FieldValue = ["202601","202612"]  ← 这才是提交时真正用的
//   · 面板上显示的 "2025-11" 只是格式化后的展示
//
// 之前 fill 写 "2024-01" 进去，DOM 显示对了但模型没变，所以提交还是 202511~202610。
//
// 本脚本：按 yyyyMM 写入两处，然后提交验回显。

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

const JS_X = `(function(){var p=document.querySelector('.conditionPanel');if(!p)return 'NO';return String(Math.round(p.getBoundingClientRect().x));})()`

const GET_VM = `
  var p = document.querySelector('.conditionPanel');
  if (!p) return null;
  var el = p, d = 0, vm = null;
  while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
`

// 按 yyyyMM 写入：dateObj_SimpleCondition + SearchModelArr + 显示框
function jsSetDateYm(fromYm, toYm) {
  const displayFrom = `${fromYm.slice(0, 4)}-${fromYm.slice(4, 6)}`
  const displayTo = `${toYm.slice(0, 4)}-${toYm.slice(4, 6)}`
  return `(function(){
    ${GET_VM}
    if (!vm) return JSON.stringify({ok:false, reason:'NO_VM'});
    var d = vm.$data;
    var want = [${JSON.stringify(fromYm)}, ${JSON.stringify(toYm)}];
    var report = {};

    // ① dateObj_SimpleCondition
    if (d.dateObj_SimpleCondition) {
      d.dateObj_SimpleCondition.FieldValue = want.slice();
      report.dateObj_SimpleCondition = JSON.stringify(d.dateObj_SimpleCondition.FieldValue);
    }
    // ② dateObj_SimpleCondition_Dialog
    if (d.dateObj_SimpleCondition_Dialog) {
      d.dateObj_SimpleCondition_Dialog.FieldValue = want.slice();
      report.dateObj_SimpleCondition_Dialog = JSON.stringify(d.dateObj_SimpleCondition_Dialog.FieldValue);
    }
    // ③ SearchModelArr 里的 Months 条件（提交真正用的）
    var arr = d.SearchModelArr || [];
    var touched = 0;
    for (var i = 0; i < arr.length; i++) {
      var con = arr[i].SearchCon || [];
      for (var j = 0; j < con.length; j++) {
        var keys = con[j].FieldESKey || [];
        var isMonth = false;
        for (var k = 0; k < keys.length; k++) {
          if (String(keys[k]).toLowerCase().indexOf('month') >= 0) { isMonth = true; break; }
        }
        if (isMonth) {
          con[j].FieldValue = want.slice();
          touched++;
        }
      }
    }
    report.searchModelTouched = touched;

    // ④ 同步显示框（让界面看起来一致）
    var rows = document.querySelectorAll('.conditionPanel .el-form-item');
    for (var r = 0; r < rows.length; r++) {
      var lab = rows[r].querySelector('.el-form-item__label');
      var n = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
      if (n.indexOf('日期范围') < 0) continue;
      var ins = rows[r].querySelectorAll('.el-range-editor input');
      if (ins.length >= 2) {
        var setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(ins[0], ${JSON.stringify(displayFrom)});
        ins[0].dispatchEvent(new Event('input', {bubbles:true}));
        setter.call(ins[1], ${JSON.stringify(displayTo)});
        ins[1].dispatchEvent(new Event('input', {bubbles:true}));
        report.displayBoxes = [ins[0].value, ins[1].value];
      }
      break;
    }

    return JSON.stringify({ok:true, report: report});
  })()`
}

const JS_VERIFY_MODEL = `(function(){
  ${GET_VM}
  if (!vm) return JSON.stringify({found:false});
  var d = vm.$data;
  var arr = d.SearchModelArr || [];
  var months = [];
  for (var i = 0; i < arr.length; i++) {
    var con = arr[i].SearchCon || [];
    for (var j = 0; j < con.length; j++) {
      var keys = con[j].FieldESKey || [];
      for (var k = 0; k < keys.length; k++) {
        if (String(keys[k]).toLowerCase().indexOf('month') >= 0) {
          months.push(JSON.stringify(con[j].FieldValue));
          break;
        }
      }
    }
  }
  var rows = document.querySelectorAll('.conditionPanel .el-form-item');
  var boxes = null;
  for (var r = 0; r < rows.length; r++) {
    var lab = rows[r].querySelector('.el-form-item__label');
    var n = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (n.indexOf('日期范围') < 0) continue;
    var ins = rows[r].querySelectorAll('.el-range-editor input');
    var v = [];
    for (var m = 0; m < ins.length; m++) v.push(ins[m].value);
    boxes = v;
    break;
  }
  return JSON.stringify({
    modelMonths: months,
    dateObj: d.dateObj_SimpleCondition ? JSON.stringify(d.dateObj_SimpleCondition.FieldValue) : null,
    displayBoxes: boxes
  });
})()`

const JS_SUBMIT = `(function(){
  var b = document.querySelector('#condition_panel_confirmbut');
  if (!b) return 'NO_BTN';
  b.click();
  return 'clicked';
})()`

const JS_ECHO = `(function(){
  var body = document.body.innerText.replace(/\\s+/g, ' ');
  var m = body.match(/月份在\\s*\\d{6}\\s*到\\s*\\d{6}\\s*之间/);
  var total = body.match(/共\\s*([\\d,]+)\\s*条/);
  return JSON.stringify({
    monthEcho: m ? m[0] : null,
    totalEcho: total ? total[1] : null,
    dataSourceEcho: (body.match(/数据源=[^\\s]+/) || [null])[0],
    rowCount: document.querySelectorAll('#searchTab tbody tr').length
  });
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

  // 设数据源（SID 401 = 越南进口）
  await ev(s, `(function(){
    ${GET_VM}
    if (!vm) return 'NO_VM';
    vm.getUserCountries();
    vm.setSID(['401']);
    return 'set';
  })()`)
  await sleep(1500)

  say('\n=== 1. 写入 yyyyMM 日期 ===')
  say(JSON.stringify(await ev(s, jsSetDateYm('202401', '202406')), null, 1))
  await sleep(2000)

  say('\n=== 2. 验证模型 ===')
  say(JSON.stringify(await ev(s, JS_VERIFY_MODEL), null, 1))

  say('\n=== 3. 提交 ===')
  say(JSON.stringify(await ev(s, JS_SUBMIT)))
  await sleep(8000)

  say('\n=== 4. 提交后回显 ===')
  say(JSON.stringify(await ev(s, JS_ECHO), null, 1))

  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/date-ym.log', lines.join('\n'), 'utf8')
  say('\n写入 date-ym.log')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); process.exit(3) })
