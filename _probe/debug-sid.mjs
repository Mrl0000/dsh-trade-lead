// 关键突破口：绕过弹窗，直接按 SID 设置数据源
//
// 从 getUserCountries 源码里读出的关键逻辑：
//   var e = Object(s["q"])(this.$store.getters.countryTree)
//   var t = this.$store.state.user.userSid
//   ... h = t.indexOf(c) ... h<0 || d ? (splice 删掉) : this.sourceList.push(l)
//   this.taglist.items = e
//
// 也就是说：sourceList = 用户有权限的数据源（userSid 里有的 value）。
// 面板组件有 setSID / countrysave 方法，countrysave(e) = setSID(e)
//
// 本脚本：
//   1. 读 userSid 和 tree 叶子的 value，看两边对不对得上
//   2. 在 dic 里找「越南」的 value
//   3. 直接调组件的 setSID，看面板是否出现「越南」标签
//   4. 如果可以，就完全不用碰那个会空的弹窗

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
const GET_PANEL = `
  var p = document.querySelector('.conditionPanel');
  if (!p) return null;
  var el = p, d = 0, vm = null;
  while (el && d < 8) { if (el.__vue__) { vm = el.__vue__; break; } el = el.parentElement; d++; }
`

// 1. userSid vs tree 叶子
const JS_PERM = `(function(){
  ${GET_ROOT}
  var userSid = root.$store.state.user.userSid;
  var tree = root.$store.state.country.tree;
  var leafValues = [];
  function walk(n) {
    var c = n.children || [];
    if (!c.length) { leafValues.push(String(n.value)); return; }
    for (var i = 0; i < c.length; i++) walk(c[i]);
  }
  for (var r = 0; r < tree.length; r++) walk(tree[r]);

  var sidSet = {};
  var sidLen = 0;
  if (Array.isArray(userSid)) {
    sidLen = userSid.length;
    for (var k = 0; k < userSid.length; k++) sidSet[String(userSid[k])] = true;
  }

  var matched = 0, missing = [];
  for (var m = 0; m < leafValues.length; m++) {
    if (sidSet[leafValues[m]]) matched++;
    else if (missing.length < 12) missing.push(leafValues[m]);
  }
  return JSON.stringify({
    userSidIsArray: Array.isArray(userSid),
    userSidLen: sidLen,
    userSidSample: Array.isArray(userSid) ? userSid.slice(0, 12) : String(userSid).slice(0, 100),
    leafCount: leafValues.length,
    matchedInUserSid: matched,
    missingSample: missing
  }, null, 1);
})()`

// 2. dic 里找国家
function jsFindDic(name) {
  return `(function(){
    ${GET_ROOT}
    var dic = root.$store.state.country.dic;
    var keys = Object.keys(dic);
    var hits = [];
    for (var i = 0; i < keys.length; i++) {
      var v = dic[keys[i]];
      if (!v) continue;
      var t = String(v.titleCN || '');
      var te = String(v.titleEN || '');
      if (t.indexOf(${JSON.stringify(name)}) >= 0 || te.toLowerCase().indexOf(${JSON.stringify(name.toLowerCase())}) >= 0) {
        hits.push({key: keys[i], titleCN: t, titleEN: te, type: v.type, value: v.value, bfState: v.bfState, continent: v.continent});
      }
    }
    return JSON.stringify({count: hits.length, hits: hits}, null, 1);
  })()`
}

// 3. 面板组件的当前状态 + setSID 存在性
const JS_PANEL_STATE = `(function(){
  ${GET_PANEL}
  if (!vm) return JSON.stringify({found:false});
  var d = vm.$data || {};
  return JSON.stringify({
    found: true,
    componentName: (vm.$options && (vm.$options.name || vm.$options._componentTag)) || '?',
    SID: d.SID,
    sourceListLen: (d.sourceList || []).length,
    taglistItemsLen: d.taglist && d.taglist.items ? d.taglist.items.length : null,
    hasSetSID: typeof vm.setSID === 'function',
    hasGetUserCountries: typeof vm.getUserCountries === 'function',
    countryLoading: d.countryLoading
  }, null, 1);
})()`

// 4. 直接调 setSID
function jsSetSid(sidValue) {
  return `(function(){
    ${GET_PANEL}
    if (!vm) return JSON.stringify({ok:false, reason:'NO_PANEL_VM'});
    if (typeof vm.setSID !== 'function') return JSON.stringify({ok:false, reason:'NO_SET_SID'});
    try {
      vm.setSID([${JSON.stringify(sidValue)}]);
      return JSON.stringify({ok:true, called: 'setSID(["${sidValue}"])'});
    } catch (e) {
      return JSON.stringify({ok:false, reason:'THREW', message: String(e && e.message || e)});
    }
  })()`
}

// 5. 读面板上的数据源标签
const JS_TAGS = `(function(){
  var panel = document.querySelector('.conditionPanel');
  if (!panel) return JSON.stringify({found:false});
  var rows = panel.querySelectorAll('.el-form-item');
  for (var i = 0; i < rows.length; i++) {
    var lab = rows[i].querySelector('.el-form-item__label');
    var n = lab ? (lab.innerText||'').replace(/\\s+/g,'') : '';
    if (n.indexOf('选择数据源') < 0) continue;
    var tags = rows[i].querySelectorAll('.el-tag');
    var tv = [];
    for (var k = 0; k < tags.length; k++) tv.push((tags[k].innerText||'').trim());
    return JSON.stringify({found:true, tagCount: tags.length, tags: tv});
  }
  return JSON.stringify({found:false, reason:'NO_ROW'});
})()`

// 6. 调 getUserCountries 手动填充
const JS_CALL_GUC = `(function(){
  ${GET_PANEL}
  if (!vm) return JSON.stringify({ok:false, reason:'NO_VM'});
  if (typeof vm.getUserCountries !== 'function') return JSON.stringify({ok:false, reason:'NO_METHOD'});
  try {
    vm.getUserCountries();
    return JSON.stringify({ok:true, sourceListLenAfter: (vm.$data.sourceList||[]).length});
  } catch (e) {
    return JSON.stringify({ok:false, reason:'THREW', message: String(e && e.message || e)});
  }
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

  say('\n=== 1. 权限对账：userSid vs tree 叶子 ===')
  say(JSON.stringify(await ev(s, JS_PERM), null, 1))

  say('\n=== 2. dic 里找「越南」 ===')
  const vn = await ev(s, jsFindDic('越南'))
  say(JSON.stringify(vn, null, 1))

  say('\n=== 3. 面板当前状态 ===')
  say(JSON.stringify(await ev(s, JS_PANEL_STATE), null, 1))

  // 找到越南的 SID
  const hit = (vn.hits || []).find((h) => h.titleCN === '越南') || (vn.hits || [])[0]
  if (!hit) { say('\n❌ dic 里没有越南'); fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/sid-bypass.log', lines.join('\n'), 'utf8'); return }

  say(`\n越南 SID = ${hit.value}（type=${hit.type}）`)

  say('\n=== 4. 手动调 getUserCountries 填 sourceList ===')
  say(JSON.stringify(await ev(s, JS_CALL_GUC)))
  await sleep(2000)
  say('调用后状态 =', JSON.stringify(await ev(s, JS_PANEL_STATE)))

  say('\n=== 5. 直接 setSID 设越南 ===')
  say(JSON.stringify(await ev(s, jsSetSid(hit.value))))
  await sleep(2500)
  say('面板标签 =', JSON.stringify(await ev(s, JS_TAGS)))

  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/sid-bypass.log', lines.join('\n'), 'utf8')
  say('\n写入 sid-bypass.log')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); process.exit(3) })
