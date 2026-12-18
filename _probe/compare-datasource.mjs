// 数据源两种方式对比：弹窗 vs 组件
//
// 用户要求：优先弹窗，但哪种更稳、更快就用哪种。
// 所以这个脚本对两种方式各跑 3 轮，记录：
//   · 耗时（从开始到面板出现正确标签）
//   · 成功/失败
//   · 失败原因
//
// 方式 A：弹窗 —— 点「选择数据源」→ 找越南 → 点 checkbox → 点弹窗确定
// 方式 B：组件 —— vm.getUserCountries() + vm.setSID(['401'])
//
// 注意：A 需要处理「弹窗正文全空」问题（刷新），B 不需要。

import { resumeSession, evaluate, sleep, syncSession, runBsk } from '../plugin/lib/bsk.js'
import fs from 'node:fs'

const url = 'https://g6.globalwits.cn/tradesearch/index'
const OUT = 'D:/dsh工作区/外贸客户开发/_probe/ds-compare.json'
const lines = []
const say = (...a) => {
  const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')
  console.log(s); lines.push(s)
}
function asObj(v) {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch { return { raw: v } } }
  // 数字/布尔等标量：包一层，避免 String({raw:0}) 变成 "[object Object]"
  return { raw: v, scalar: v }
}
async function ev(s, js) {
  const { value } = await evaluate(s, js, { unverified: true, url })
  return asObj(value)
}
/** 读标量时用它：直接拿原始 value，不做 JSON 解析。 */
async function evRaw(s, js) {
  const { value } = await evaluate(s, js, { unverified: true, url })
  return value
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

const GET_VM = `
  var p = document.querySelector('.conditionPanel');
  var vm = null;
  if (p) {
    var el = p, d = 0;
    while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
  }
`

// 读面板上的数据源标签
const JS_TAGS = `(function(){
  var panel = document.querySelector('.conditionPanel');
  if (!panel) return JSON.stringify({ok:false, reason:'NO_PANEL'});
  var rows = panel.querySelectorAll('.el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var n = lab ? (lab.innerText || '').replace(/\\s+/g, '') : '';
    if (n.indexOf('选择数据源') < 0) continue;
    var tags = rows[i].querySelectorAll('.el-tag');
    var tv = [];
    for (var k = 0; k < tags.length; k++) tv.push((tags[k].innerText || '').trim());
    return JSON.stringify({ok:true, tags: tv});
  }
  return JSON.stringify({ok:false, reason:'NO_ROW'});
})()`

// 清空数据源（setSID 空数组）
const JS_CLEAR = `(function(){
  ${GET_VM}
  if (!vm) return JSON.stringify({ok:false});
  try { vm.setSID([]); return JSON.stringify({ok:true}); } catch(e) { return JSON.stringify({ok:false, err:String(e)}); }
})()`

async function ensurePanel(s) {
  await ev(s, JS_KILL)
  let x = String(await evRaw(s, JS_X))
  if (x !== '0') {
    await ev(s, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
    for (let i = 0; i < 8; i += 1) {
      await sleep(1000)
      x = String(await evRaw(s, JS_X))
      if (x === '0') break
    }
  }
  say(`  面板 x = ${x}`)
  return x === '0'
}

// ---------- 方式 A：弹窗 ----------
async function tryDialog(s) {
  const t0 = Date.now()
  const trace = []

  // ① 点「选择数据源」
  await ev(s, `(function(){
    var l = document.querySelector('.conditionPanel .canClickLabel');
    if (!l) return 'NO_LABEL';
    l.click();
    return 'clicked';
  })()`)
  await sleep(3500)

  // ② 检查弹窗是否渲染
  const dlg = await ev(s, `(function(){
    var dlgs = document.querySelectorAll('.el-dialog');
    for (var i = 0; i < dlgs.length; i++) {
      var r = dlgs[i].getBoundingClientRect();
      if (r.width > 100 && getComputedStyle(dlgs[i]).display !== 'none') {
        var pane = null;
        var panes = dlgs[i].querySelectorAll('.el-tab-pane');
        for (var p = 0; p < panes.length; p++) {
          if (getComputedStyle(panes[p]).display !== 'none') { pane = panes[p]; break; }
        }
        var cnt = pane ? pane.querySelectorAll('label.el-checkbox.country').length : 0;
        return JSON.stringify({found:true, h: Math.round(r.height), tabs: dlgs[i].querySelectorAll('.el-tabs__item').length, countryCount: cnt});
      }
    }
    return JSON.stringify({found:false});
  })()`)
  trace.push({ step: 'openDialog', dlg })
  if (!dlg.found || dlg.countryCount === 0) {
    return { ok: false, ms: Date.now() - t0, reason: '弹窗正文全空（需刷新）', trace }
  }

  // ③ 找越南并点 input
  const idx = await ev(s, `(function(){
    var dlgs = document.querySelectorAll('.el-dialog');
    var dlg = null;
    for (var i = 0; i < dlgs.length; i++) {
      var r = dlgs[i].getBoundingClientRect();
      if (r.width > 100 && getComputedStyle(dlgs[i]).display !== 'none') { dlg = dlgs[i]; break; }
    }
    if (!dlg) return '-1';
    var pane = null;
    var panes = dlg.querySelectorAll('.el-tab-pane');
    for (var p = 0; p < panes.length; p++) {
      if (getComputedStyle(panes[p]).display !== 'none') { pane = panes[p]; break; }
    }
    if (!pane) return '-1';
    var labs = pane.querySelectorAll('label.el-checkbox.country');
    for (var c = 0; c < labs.length; c++) {
      if ((labs[c].innerText || '').trim() === '\\u8d8a\\u5357') return String(c);
    }
    return '-1';
  })()`)
  trace.push({ step: 'findVietnam', idx })
  if (Number(idx) < 0) return { ok: false, ms: Date.now() - t0, reason: '没找到越南', trace }

  await ev(s, `(function(){
    var dlgs = document.querySelectorAll('.el-dialog');
    var dlg = null;
    for (var i = 0; i < dlgs.length; i++) {
      var r = dlgs[i].getBoundingClientRect();
      if (r.width > 100 && getComputedStyle(dlgs[i]).display !== 'none') { dlg = dlgs[i]; break; }
    }
    var pane = null;
    var panes = dlg.querySelectorAll('.el-tab-pane');
    for (var p = 0; p < panes.length; p++) {
      if (getComputedStyle(panes[p]).display !== 'none') { pane = panes[p]; break; }
    }
    var labs = pane.querySelectorAll('label.el-checkbox.country');
    var t = labs[${Number(idx)}];
    t.scrollIntoView({block:'center'});
    t.querySelector('input').click();
    return 'clicked';
  })()`)
  await sleep(1500)

  // ④ 验证勾选
  const checked = await ev(s, `(function(){
    var dlgs = document.querySelectorAll('.el-dialog');
    var dlg = null;
    for (var i = 0; i < dlgs.length; i++) {
      var r = dlgs[i].getBoundingClientRect();
      if (r.width > 100 && getComputedStyle(dlgs[i]).display !== 'none') { dlg = dlgs[i]; break; }
    }
    var pane = null;
    var panes = dlg.querySelectorAll('.el-tab-pane');
    for (var p = 0; p < panes.length; p++) {
      if (getComputedStyle(panes[p]).display !== 'none') { pane = panes[p]; break; }
    }
    var labs = pane.querySelectorAll('label.el-checkbox.country');
    var t = labs[${Number(idx)}];
    return JSON.stringify({checked: (t.className||'').indexOf('is-checked')>=0, text:(t.innerText||'').trim()});
  })()`)
  trace.push({ step: 'check', checked })
  if (!checked.checked) return { ok: false, ms: Date.now() - t0, reason: '勾选没生效', trace }

  // ⑤ 点弹窗的确定（按文本在可见 dialog 内找）
  const okBtn = await ev(s, `(function(){
    var dlgs = document.querySelectorAll('.el-dialog');
    var dlg = null;
    for (var i = 0; i < dlgs.length; i++) {
      var r = dlgs[i].getBoundingClientRect();
      if (r.width > 100 && getComputedStyle(dlgs[i]).display !== 'none') { dlg = dlgs[i]; break; }
    }
    if (!dlg) return JSON.stringify({ok:false, reason:'NO_DIALOG'});
    var btns = dlg.querySelectorAll('button');
    for (var b = 0; b < btns.length; b++) {
      var t = (btns[b].innerText||'').trim();
      var rr = btns[b].getBoundingClientRect();
      if (rr.width > 0 && t === '\\u786e\\u5b9a') {
        btns[b].click();
        return JSON.stringify({ok:true});
      }
    }
    return JSON.stringify({ok:false, reason:'NO_OK_BTN'});
  })()`)
  trace.push({ step: 'dialogOk', okBtn })
  await sleep(2500)

  const tags = await ev(s, JS_TAGS)
  trace.push({ step: 'panelTags', tags })
  const ok = tags.ok && (tags.tags || []).some((t) => t.includes('越南'))
  return { ok, ms: Date.now() - t0, tags: tags.tags, trace }
}

// ---------- 方式 B：组件 ----------
async function tryComponent(s) {
  const t0 = Date.now()
  const trace = []

  const r = await ev(s, `(function(){
    ${GET_VM}
    if (!vm) return JSON.stringify({ok:false, reason:'NO_VM'});
    var t1 = Date.now();
    vm.getUserCountries();
    var t2 = Date.now();
    vm.setSID(['401']);
    var t3 = Date.now();
    return JSON.stringify({ok:true, fillMs: t2-t1, setMs: t3-t2, sourceListLen:(vm.$data.sourceList||[]).length});
  })()`)
  trace.push({ step: 'component', r })
  await sleep(1500)

  const tags = await ev(s, JS_TAGS)
  trace.push({ step: 'panelTags', tags })
  const ok = r.ok && tags.ok && (tags.tags || []).some((t) => t.includes('越南'))
  return { ok, ms: Date.now() - t0, tags: tags.tags, trace }
}

async function main() {
  const s = (await resumeSession('', { url })).session
  say('session =', s)
  await sleep(14000)

  const login = await ev(s, `(function(){return JSON.stringify({url:location.href, isLogin:location.href.indexOf('/login')>=0});})()`)
  say('登录 =', JSON.stringify(login))
  if (login.isLogin) { say('❌ 掉登录'); fs.writeFileSync(OUT, lines.join('\n'), 'utf8'); process.exit(1) }

  if (!(await ensurePanel(s))) { say('❌ 面板打不开'); fs.writeFileSync(OUT, lines.join('\n'), 'utf8'); process.exit(1) }
  say('面板已展开')

  const results = { dialog: [], component: [] }

  // 各跑 3 轮，交替进行避免顺序偏差
  for (let round = 1; round <= 3; round += 1) {
    say(`\n========== 第 ${round} 轮 ==========`)

    // 清空
    await ev(s, JS_CLEAR)
    await sleep(1000)
    const t0 = Date.now()
    const a = await tryDialog(s)
    say(`  弹窗方式: ${a.ok ? '✅' : '❌'} ${a.ms}ms ${a.ok ? JSON.stringify(a.tags) : a.reason}`)
    results.dialog.push({ round, ...a, trace: undefined })

    await ev(s, JS_CLEAR)
    await sleep(1000)
    const b = await tryComponent(s)
    say(`  组件方式: ${b.ok ? '✅' : '❌'} ${b.ms}ms ${b.ok ? JSON.stringify(b.tags) : b.reason || ''}`)
    results.component.push({ round, ...b, trace: undefined })
  }

  // 汇总
  const sum = (arr) => {
    const okArr = arr.filter((x) => x.ok)
    const msArr = okArr.map((x) => x.ms)
    return {
      attempts: arr.length,
      ok: okArr.length,
      failReasons: arr.filter((x) => !x.ok).map((x) => x.reason),
      avgMs: msArr.length ? Math.round(msArr.reduce((a, b) => a + b, 0) / msArr.length) : null,
      minMs: msArr.length ? Math.min(...msArr) : null,
      maxMs: msArr.length ? Math.max(...msArr) : null,
    }
  }

  const summary = { dialog: sum(results.dialog), component: sum(results.component) }
  say('\n========== 汇总 ==========')
  say('弹窗:', JSON.stringify(summary.dialog, null, 1))
  say('组件:', JSON.stringify(summary.component, null, 1))

  say('\n========== 结论 ==========')
  const d = summary.dialog, c = summary.component
  if (c.ok === c.attempts && d.ok < d.attempts) {
    say(`组件方式 3/3 成功，弹窗方式 ${d.ok}/${d.attempts} 成功（失败原因：${d.failReasons.join('；')}）`)
    say('→ 组件方式更稳')
  } else if (c.ok === c.attempts && d.ok === d.attempts) {
    say(`两种都 ${c.ok}/${c.attempts} 成功`)
    say(`→ 弹窗平均 ${d.avgMs}ms，组件平均 ${c.avgMs}ms，${c.avgMs < d.avgMs ? '组件' : '弹窗'}更快`)
  } else {
    say(`弹窗 ${d.ok}/${d.attempts}，组件 ${c.ok}/${c.attempts}`)
  }

  fs.writeFileSync(OUT, JSON.stringify({ summary, results, lines }, null, 2), 'utf8')
  say('\n写入 ' + OUT)
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); fs.writeFileSync(OUT, lines.join('\n'),'utf8'); process.exit(3) })
