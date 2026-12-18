// 定位 sourceList 为什么是空的
//
// 已确认：
//   · Vuex store 有 country.countryCodeTable(348) 和 country.countryTableG5(295) —— 字典在
//   · 但面板组件的 sourceList = []、dataSournce = []、countryLoading = false
//   · 打开弹窗零网络请求 → 说明它用的就是内存里的 sourceList，而这份是空的
//
// 目标：找 store 里填充 sourceList 的 action/mutation，看能否手动触发。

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
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return { raw: v } } }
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

// 1. country 模块的完整 state 键和大小
const JS_COUNTRY_STATE = `(function(){
  var app = document.querySelector('#app');
  if (!app || !app.__vue__) return JSON.stringify({found:false});
  var root = app.__vue__;
  while (root.$parent) root = root.$parent;
  var st = root.$store.state.country;
  var out = {};
  var keys = Object.keys(st || {});
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i], v = st[k];
    if (Array.isArray(v)) {
      out[k] = {type:'array', len: v.length, sample: (function(){try{return JSON.stringify(v[0]).slice(0,120)}catch(e){return null}})()};
    } else if (v && typeof v === 'object') {
      out[k] = {type:'object', keyCount: Object.keys(v).length, keys: Object.keys(v).slice(0,10)};
    } else {
      out[k] = {type: typeof v, value: v};
    }
  }
  return JSON.stringify(out, null, 1);
})()`

// 2. country 模块的 mutations / actions 名字
const JS_COUNTRY_OPS = `(function(){
  var app = document.querySelector('#app');
  if (!app || !app.__vue__) return JSON.stringify({found:false});
  var root = app.__vue__;
  while (root.$parent) root = root.$parent;
  var store = root.$store;
  var muts = [], acts = [];
  try { muts = Object.keys(store._mutations || {}); } catch(e) {}
  try { acts = Object.keys(store._actions || {}); } catch(e) {}
  var countryMuts = muts.filter(function(m){ return /country|source|dict/i.test(m); });
  var countryActs = acts.filter(function(a){ return /country|source|dict/i.test(a); });
  return JSON.stringify({
    totalMutations: muts.length,
    totalActions: acts.length,
    countryMutations: countryMuts,
    countryActions: countryActs
  });
})()`

// 3. trade 模块（面板可能属于 trade）
const JS_TRADE_OPS = `(function(){
  var app = document.querySelector('#app');
  if (!app || !app.__vue__) return JSON.stringify({found:false});
  var root = app.__vue__;
  while (root.$parent) root = root.$parent;
  var store = root.$store;
  var muts = [], acts = [];
  try { muts = Object.keys(store._mutations || {}); } catch(e) {}
  try { acts = Object.keys(store._actions || {}); } catch(e) {}
  return JSON.stringify({
    allMutations: muts,
    sourceRelatedActions: acts.filter(function(a){ return /source|dataSource|country|filter/i.test(a); })
  }, null, 1);
})()`

// 4. 面板组件的 methods
const JS_PANEL_METHODS = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return JSON.stringify({found:false});
  var el = p, d = 0, vm = null;
  while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
  if (!vm) return JSON.stringify({found:false});
  var name = (vm.$options && (vm.$options.name || vm.$options._componentTag)) || '?';
  var methods = Object.keys(vm.$options.methods || {});
  return JSON.stringify({
    found: true,
    componentName: name,
    methodCount: methods.length,
    sourceRelated: methods.filter(function(m){ return /source|data|country|dialog|open|load/i.test(m); }),
    allMethods: methods.slice(0, 60)
  }, null, 1);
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

  say('\n=== 1. country 模块 state ===')
  say(JSON.stringify(await ev(s, JS_COUNTRY_STATE), null, 1))

  say('\n=== 2. country 相关 mutation / action ===')
  say(JSON.stringify(await ev(s, JS_COUNTRY_OPS), null, 1))

  say('\n=== 3. 全部 mutation 与 source 相关 action ===')
  say(JSON.stringify(await ev(s, JS_TRADE_OPS), null, 1))

  say('\n=== 4. 面板组件 methods ===')
  say(JSON.stringify(await ev(s, JS_PANEL_METHODS), null, 1))

  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/sourcelist-locate.log', lines.join('\n'), 'utf8')
  say('\n写入 sourcelist-locate.log')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); process.exit(3) })
