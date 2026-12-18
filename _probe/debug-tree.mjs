// 查 country.tree 的结构和 consumerManage 模块
//
// 线索：
//   · store.country.tree 有 2 个根（应该就是「进口国」「出口国」），带 children
//   · store.country.dic 有 310 个键
//   · 面板组件叫 ConditionPanelEX，有 dataSourceList / countrysave 等方法
//   · store 有 consumerManage/SetSourceList mutation
//
// 目标：看 tree 展开后叶子有多少、dic 长什么样，以及 consumerManage 里存了什么。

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

const GET_ROOT = `
  var app = document.querySelector('#app');
  if (!app || !app.__vue__) return JSON.stringify({found:false});
  var root = app.__vue__;
  while (root.$parent) root = root.$parent;
`

// tree 结构：递归数节点
const JS_TREE_STATS = `(function(){
  ${GET_ROOT}
  var tree = root.$store.state.country.tree;
  var stats = {roots: tree.length, level1: 0, level2: 0, leaves: 0, depth: 0};
  var samplePaths = [];
  function walk(node, path, depth) {
    if (depth > stats.depth) stats.depth = depth;
    var children = node.children || [];
    if (!children.length) {
      stats.leaves++;
      if (samplePaths.length < 15) samplePaths.push({path: path, titleCN: node.titleCN, type: node.type, value: node.value});
      return;
    }
    if (depth === 1) stats.level1++;
    if (depth === 2) stats.level2++;
    for (var i = 0; i < children.length; i++) {
      walk(children[i], path + ' > ' + (children[i].titleCN || '?'), depth + 1);
    }
  }
  for (var r = 0; r < tree.length; r++) walk(tree[r], tree[r].titleCN || '?', 0);
  return JSON.stringify({stats: stats, sampleLeafPaths: samplePaths}, null, 1);
})()`

// 第一层子节点
const JS_TREE_L1 = `(function(){
  ${GET_ROOT}
  var tree = root.$store.state.country.tree;
  var out = [];
  for (var r = 0; r < tree.length; r++) {
    var node = tree[r];
    var kids = node.children || [];
    var kidInfo = [];
    for (var k = 0; k < kids.length && k < 25; k++) {
      var kk = kids[k];
      kidInfo.push({
        titleCN: kk.titleCN, type: kk.type, value: kk.value,
        childCount: (kk.children || []).length
      });
    }
    out.push({
      root: node.titleCN, value: node.value, type: node.type,
      childCount: kids.length, children: kidInfo
    });
  }
  return JSON.stringify(out, null, 1);
})()`

// dic 样本
const JS_DIC = `(function(){
  ${GET_ROOT}
  var dic = root.$store.state.country.dic;
  var keys = Object.keys(dic);
  var samples = [];
  for (var i = 0; i < keys.length && i < 8; i++) {
    samples.push({k: keys[i], v: dic[keys[i]]});
  }
  return JSON.stringify({keyCount: keys.length, samples: samples}, null, 1);
})()`

// consumerManage 模块
const JS_CONSUMER = `(function(){
  ${GET_ROOT}
  var st = root.$store.state.consumerManage;
  var out = {};
  var keys = Object.keys(st || {});
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i], v = st[k];
    if (Array.isArray(v)) {
      out[k] = {type:'array', len: v.length, sample: (function(){try{return JSON.stringify(v[0]).slice(0,150)}catch(e){return null}})()};
    } else if (v && typeof v === 'object') {
      out[k] = {type:'object', keyCount: Object.keys(v).length};
    } else {
      out[k] = {type: typeof v, value: v};
    }
  }
  return JSON.stringify(out, null, 1);
})()`

// 面板的 dataSourceList 方法源码
const JS_METHOD_SRC = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return JSON.stringify({found:false});
  var el = p, d = 0, vm = null;
  while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
  if (!vm) return JSON.stringify({found:false});
  var methods = vm.$options.methods || {};
  var out = {};
  ['dataSourceList', 'getUserCountries', 'countrysave', 'simpleConditionDialog'].forEach(function(name){
    if (methods[name]) {
      out[name] = methods[name].toString().slice(0, 1200);
    }
  });
  return JSON.stringify(out, null, 1);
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

  say('\n=== 1. country.tree 统计 ===')
  say(JSON.stringify(await ev(s, JS_TREE_STATS), null, 1))

  say('\n=== 2. tree 第一层 ===')
  say(JSON.stringify(await ev(s, JS_TREE_L1), null, 1))

  say('\n=== 3. dic 样本 ===')
  say(JSON.stringify(await ev(s, JS_DIC), null, 1))

  say('\n=== 4. consumerManage state ===')
  say(JSON.stringify(await ev(s, JS_CONSUMER), null, 1))

  say('\n=== 5. 关键方法源码 ===')
  say(JSON.stringify(await ev(s, JS_METHOD_SRC), null, 1))

  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/tree-analyze.log', lines.join('\n'), 'utf8')
  say('\n写入 tree-analyze.log')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); process.exit(3) })
