// 找「共N条」和分页器真实结构
//
// 已有信息：
//   · 提交后 rowCount=10（默认每页 10 条）
//   · 之前读到 lastPage=548，sizeText="10条/页"
//   · 但 JS_ECHO 里的 /共\s*([\d,]+)\s*条/ 匹配不到 → 说明文案不是「共N条」
//
// 本脚本把分页区域和结果区顶部的文本全 dump 出来。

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

// 所有 el-pagination 的详细状态
const JS_PAGERS = `(function(){
  var pagers = document.querySelectorAll('.el-pagination');
  var out = [];
  for (var i = 0; i < pagers.length; i++) {
    var p = pagers[i];
    var r = p.getBoundingClientRect();
    var cs = getComputedStyle(p);
    var total = p.querySelector('.el-pagination__total');
    var sizes = p.querySelector('.el-pagination__sizes');
    var jump = p.querySelector('.el-pagination__jump');
    var nums = p.querySelectorAll('.el-pager li.number');
    var last = nums.length ? (nums[nums.length - 1].innerText || '').trim() : null;
    var jumpInput = jump ? jump.querySelector('input') : null;
    var sizeInput = sizes ? sizes.querySelector('input') : null;
    var nextBtn = p.querySelector('button.btn-next');
    var active = p.querySelector('.el-pager li.active');
    out.push({
      i: i,
      visible: r.width > 0 && r.height > 0 && cs.display !== 'none',
      rect: r.width > 0 ? {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)} : null,
      cls: String(p.className),
      parentCls: p.parentElement ? String(p.parentElement.className).slice(0,60) : null,
      totalText: total ? (total.innerText||'').trim() : null,
      numberCount: nums.length,
      lastPageNumber: last,
      activePage: active ? (active.innerText||'').trim() : null,
      jumpValue: jumpInput ? jumpInput.value : null,
      sizeValue: sizeInput ? sizeInput.value : null,
      nextDisabled: nextBtn ? !!nextBtn.disabled : null,
      fullText: (p.innerText || '').replace(/\\s+/g, ' ').slice(0, 100)
    });
  }
  return JSON.stringify({count: pagers.length, pagers: out}, null, 1);
})()`

// 结果区全部文本（找"共"字样）
const JS_RESULT_TEXT = `(function(){
  var tab = document.querySelector('#searchTab');
  if (!tab) return JSON.stringify({found:false});
  var container = tab.parentElement;
  var texts = [];
  // 往上找 3 层，收集每层的 innerText 片段
  var el = tab, lvl = 0;
  while (el && lvl < 4) {
    texts.push({level: lvl, cls: String(el.className).slice(0,60), text: (el.innerText||'').replace(/\\s+/g,' ').slice(0, 400)});
    el = el.parentElement; lvl++;
  }
  // 全页里搜"共"
  var body = document.body.innerText;
  var idx = body.indexOf('共');
  var around = idx >= 0 ? body.slice(Math.max(0,idx-40), idx+60).replace(/\\s+/g,' ') : null;
  return JSON.stringify({found:true, levels: texts, gongAround: around}, null, 1);
})()`

const JS_HEADERS = `(function(){
  var tab = document.querySelector('#searchTab');
  if (!tab) return 'NO_TAB';
  var ths = tab.querySelectorAll('thead th');
  var out = [];
  for (var i = 0; i < ths.length; i++) out.push((ths[i].innerText||'').trim());
  var firstRow = tab.querySelector('tbody tr');
  var cells = [];
  if (firstRow) {
    var tds = firstRow.querySelectorAll('td');
    for (var j = 0; j < tds.length; j++) cells.push((tds[j].innerText||'').replace(/\\s+/g,' ').trim().slice(0,40));
  }
  return JSON.stringify({headers: out, firstRowCells: cells}, null, 1);
})()`

async function main() {
  const s = (await resumeSession('', { url })).session
  say('session =', s)
  await sleep(14000)

  say('\n=== 1. 分页器详情 ===')
  say(JSON.stringify(await ev(s, JS_PAGERS), null, 1))

  say('\n=== 2. 结果区文本 ===')
  say(JSON.stringify(await ev(s, JS_RESULT_TEXT), null, 1))

  say('\n=== 3. 表头与首行 ===')
  say(JSON.stringify(await ev(s, JS_HEADERS), null, 1))

  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/pager-probe.log', lines.join('\n'), 'utf8')
  say('\n写入 pager-probe.log')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); process.exit(3) })
