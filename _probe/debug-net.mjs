// 抓数据源弹窗背后的 API 请求/响应
//
// 现在弹窗正文是「无数据」——不是渲染问题，是接口没返回数据。
// 本脚本 hook fetch + XMLHttpRequest，记录打开弹窗期间所有请求的 URL / 状态 / 响应片段。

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

// 装网络监听器
const JS_HOOK = `(function(){
  if (window.__net) return 'already';
  window.__net = [];

  var of = window.fetch;
  window.fetch = function() {
    var args = arguments;
    var url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
    var started = Date.now();
    return of.apply(this, args).then(function(res) {
      window.__net.push({kind:'fetch', url: url.slice(0, 200), status: res.status, ms: Date.now()-started});
      return res;
    }).catch(function(e) {
      window.__net.push({kind:'fetch', url: url.slice(0, 200), error: String(e).slice(0,150)});
      throw e;
    });
  };

  var oo = XMLHttpRequest.prototype.open;
  var os = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, u) {
    this.__u = u; this.__m = method;
    return oo.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function() {
    var xhr = this;
    var started = Date.now();
    xhr.addEventListener('loadend', function() {
      var body = '';
      try { body = (xhr.responseText || '').slice(0, 400); } catch(e) {}
      window.__net.push({
        kind: 'xhr', method: xhr.__m, url: String(xhr.__u || '').slice(0, 200),
        status: xhr.status, ms: Date.now()-started, bodyHead: body
      });
    });
    return os.apply(this, arguments);
  };

  return 'hooked';
})()`

const JS_GET_NET = `(function(){
  return JSON.stringify(window.__net || []);
})()`

const JS_DIALOG_STATE = `(function(){
  var dlgs = document.querySelectorAll('.el-dialog');
  var d = null, r = null;
  for (var i = 0; i < dlgs.length; i++) {
    var rr = dlgs[i].getBoundingClientRect();
    if (rr.width > 100) { d = dlgs[i]; r = rr; break; }
  }
  if (!d) return JSON.stringify({open:false});
  return JSON.stringify({
    open: true, h: Math.round(r.height),
    title: (d.querySelector('.custom-title') || {}).innerText || null,
    text: (d.innerText||'').replace(/\\s+/g,' ').slice(0, 150),
    country: d.querySelectorAll('label.el-checkbox.country').length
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

  say('\n=== 装网络监听 ===')
  say(JSON.stringify(await ev(s, JS_HOOK)))

  say('\n=== 清空记录，然后点开弹窗 ===')
  await ev(s, `(function(){ window.__net = []; return 'cleared'; })()`)
  await ev(s, `(function(){var l=document.querySelector('.conditionPanel .canClickLabel');if(l)l.click();return 1;})()`)
  await sleep(6000)

  say('\n=== 弹窗状态 ===')
  say(JSON.stringify(await ev(s, JS_DIALOG_STATE)))

  say('\n=== 抓到的请求 ===')
  const net = await ev(s, JS_GET_NET)
  const list = Array.isArray(net) ? net : []
  say(`共 ${list.length} 条`)
  for (const n of list) {
    say(' ', JSON.stringify(n))
  }

  // 特别看数据源相关的
  say('\n=== 数据源相关请求 ===')
  const related = list.filter((n) => /source|country|datasource|dict|list/i.test(n.url || ''))
  if (related.length === 0) say(' 没有匹配到')
  for (const n of related) say(' ', JSON.stringify(n))

  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/dialog-net.json', JSON.stringify(list, null, 2), 'utf8')
  fs.writeFileSync('D:/dsh工作区/外贸客户开发/_probe/dialog-net.log', lines.join('\n'), 'utf8')
  say('\n写入 dialog-net.json / .log')
}
main().catch((e)=>{ say('ERROR', String(e?.message||e)); process.exit(3) })
