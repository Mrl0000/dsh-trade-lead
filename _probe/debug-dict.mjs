// 找国家字典存在哪：全局变量 / Vuex / 组件数据
//
// 已知：弹窗显示「无数据」，且打开弹窗期间 **零网络请求**。
// 说明数据是页面加载时就取好的，存在内存里；现在这份内存数据是空的。
// 目标：找到它存在哪个变量，看能否直接读/重建。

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

// 1. 扫 window 上的全局对象
const JS_SCAN_GLOBALS = `(function(){
  var out = [];
  var keys = Object.keys(window);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (!/store|vue|app|data|dict|config|__|global/i.test(k)) continue;
    var v;
    try { v = window[k]; } catch (e) { continue; }
    if (!v) continue;
    var t = typeof v;
    var info = {key: k, type: t};
    if (t === 'object') {
      try {
        var ks = Object.keys(v);
        info.objKeys = ks.slice(0, 30);
        info.objKeyCount = ks.length;
      } catch (e) {}
    }
    out.push(info);
  }
  return JSON.stringify(out);
})()`

// 2. 找 Vuex store（Vue 2: app.$store）
const JS_FIND_STORE = `(function(){
  var appEl = document.querySelector('#app');
  if (!appEl) return JSON.stringify({found:false, reason:'no #app'});
  // Vue 2 把根实例挂在 #app 的 __vue__ 上
  var vm = appEl.__vue__;
  if (!vm) {
    // 尝试从子节点找
    var all = appEl.querySelectorAll('*');
    for (var i = 0; i < all.length && i < 50; i++) {
      if (all[i].__vue__) { vm = all[i].__vue__; break; }
    }
  }
  if (!vm) return JSON.stringify({found:false, reason:'no __vue__'});

  // 往上找根实例
  var root = vm;
  while (root.$parent) root = root.$parent;

  var hasStore = !!root.$store;
  var stateKeys = [];
  var modules = [];
  if (hasStore) {
    try { stateKeys = Object.keys(root.$store.state || {}); } catch(e) {}
    try { modules = Object.keys(root.$store._modules ? root.$store._modules.root._children || {} : {}); } catch(e) {}
  }
  return JSON.stringify({
    found: true,
    rootName: root.$options ? (root.$options.name || '') : '',
    hasStore: hasStore,
    stateKeys: stateKeys,
    modules: modules,
    vueVersion: (root.$options && root.$options._base && root.$options._base.version) || null
  });
})()`

// 3. 在 store state 里找国家相关数组
const JS_STORE_COUNTRY = `(function(){
  var appEl = document.querySelector('#app');
  if (!appEl || !appEl.__vue__) return JSON.stringify({found:false});
  var root = appEl.__vue__;
  while (root.$parent) root = root.$parent;
  if (!root.$store) return JSON.stringify({found:false, reason:'no store'});

  var state = root.$store.state;
  var out = [];

  function scan(obj, path, depth) {
    if (depth > 3 || !obj) return;
    var keys;
    try { keys = Object.keys(obj); } catch(e) { return; }
    for (var i = 0; i < keys.length && i < 60; i++) {
      var k = keys[i];
      var v;
      try { v = obj[k]; } catch(e) { continue; }
      var p = path ? path + '.' + k : k;
      if (Array.isArray(v)) {
        if (v.length >= 50) {
          var sample = null;
          try { sample = JSON.stringify(v[0]).slice(0, 150); } catch(e) {}
          out.push({path: p, len: v.length, sample: sample});
        }
      } else if (v && typeof v === 'object') {
        scan(v, p, depth + 1);
      }
    }
  }
  scan(state, '', 0);
  return JSON.stringify({found:true, bigArrays: out});
})()`

// 4. 搜整个页面所有 Vue 实例里的国家数组
const JS_FIND_COUNTRY_ARR = `(function(){
  var found = [];
  var seen = 0;
  var all = document.querySelectorAll('*');
  for (var i = 0; i < all.length && seen < 200; i++) {
    var vm = all[i].__vue__;
    if (!vm) continue;
    seen++;
    try {
      var data = vm.$data || {};
      var keys = Object.keys(data);
      for (var k = 0; k < keys.length; k++) {
        var v = data[keys[k]];
        if (Array.isArray(v) && v.length >= 50) {
          var sample = null;
          try { sample = JSON.stringify(v[0]).slice(0, 120); } catch(e) {}
          found.push({
            comp: (vm.$options && (vm.$options.name || vm.$options.componentName)) || '?',
            key: keys[k], len: v.length, sample: sample
          });
        }
      }
    } catch (e) {}
  }
  return JSON.stringify({scanned: seen, arrays: found});
})()`

// 5. 看 sourceList / conditionItems（面板组件的 data）里有没有国家字典
const JS_PANEL_DATA = `(function(){
  var p = document.querySelector('.conditionPanel');
  if (!p) return JSON.stringify({found:false});
  var el = p, d = 0, vm = null;
  while (el && d < 8) {
    if (el.__vue__) { vm = el.__vue__; break; }
    el = el.parentElement; d++;
  }
  if (!vm) return JSON.stringify({found:false, reason:'no vue'});
  var data = vm.$data || {};
  var out = {};
  var keys = Object.keys(data);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i], v = data[k];
    if (Array.isArray(v)) {
      out[k] = {type:'array', len: v.length, sample: (function(){
        try { return JSON.stringify(v[0]).slice(0,150); } catch(e) { return null; }
      })()};
    } else if (v && typeof v === 'object') {
      out[k] = {type:'object', keys: (function(){ try { return Object.keys(v).slice(0,15); } catch(e) { return []; } })()};
    } else {
      out[k] = {type: typeof v, value: (typeof v === 'string' && v.length > 40) ? v.slice(0,40)+'…' : v};
    }
  }
  return JSON.stringify({found:true, depth:d, data: out}, null, 1);
})()`

async function main() {
  const s = (await resumeSession('', { url })).session
  say('session =', s)
  await sleep(14000)

  await ev(s, JS_KILL)

  say('\n=== 1. 全局对象扫描 ===')
  say(JSON.stringify(await ev(s, JS_SCAN_GLOBALS), null, 1))

  say('\n=== 2. Vuex store ===')
  say(JSON.stringify(await ev(s, JS_FIND_STORE), null, 1))

  say('\n=== 3. store 里的大数组 ===')
  say(JSON.stringify(await ev(s, JS_STORE_COUNTRY), null, 1))

  say('\n=== 4. 组件里的大数组 ===')
  say(JSON.stringify(await ev(s, JS_FIND_COUNTRY_ARR), null, 1))

  // 展开面板后看它的 data
  if (String(await ev(s, JS_X)) !== '0') {
    await ev(s, `(function(){var b=document.querySelector('.showConBtn');if(b)b.click();return 1;})()`)
    await sleep(2500)
  }

  say('\n=== 5. 面板组件的 data ===')
  say(JSON.stringify(await ev(s, JS_PANEL_DATA), null, 1))

  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/dict-locate.log', lines.join('\n'), 'utf8')
  say('\n写入 dict-locate.log')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); process.exit(3) })
