// 检查页面到底加载成什么样了
import {
  resumeSession, evaluate, sleep,
} from '../plugin/lib/bsk.js'

const url = 'https://g6.globalwits.cn/tradesearch/index'

function asObj(v) {
  if (v && typeof v === 'object') return v
  if (typeof v === 'string') { try { return JSON.parse(v) } catch { return { raw: v } } }
  return { raw: v }
}
async function ev(session, js) {
  const { value } = await evaluate(session, js, { unverified: true, url })
  return asObj(value)
}

const session = (await resumeSession('', { url })).session
console.log('session =', session)
await sleep(6000)

console.log('\n=== 页面全貌 ===')
console.log(JSON.stringify(await ev(session, `(function(){
  return JSON.stringify({
    url: location.href,
    title: document.title,
    readyState: document.readyState,
    visibility: document.visibilityState,
    bodyLen: document.body ? document.body.innerText.length : 0,
    bodyHead: document.body ? document.body.innerText.replace(/\\s+/g,' ').slice(0, 300) : null,
    counts: {
      conditionPanel: document.querySelectorAll('.conditionPanel').length,
      showConBtn: document.querySelectorAll('.showConBtn').length,
      searchTab: document.querySelectorAll('#searchTab').length,
      formItem: document.querySelectorAll('.el-form-item').length,
      elDialog: document.querySelectorAll('.el-dialog').length,
      app: document.querySelectorAll('#app').length
    }
  }, null, 1);
})()`), null, 1))

console.log('\n=== 等 20 秒再看 ===')
await sleep(20000)
console.log(JSON.stringify(await ev(session, `(function(){
  return JSON.stringify({
    url: location.href,
    readyState: document.readyState,
    bodyLen: document.body ? document.body.innerText.length : 0,
    bodyHead: document.body ? document.body.innerText.replace(/\\s+/g,' ').slice(0, 300) : null,
    counts: {
      conditionPanel: document.querySelectorAll('.conditionPanel').length,
      showConBtn: document.querySelectorAll('.showConBtn').length,
      searchTab: document.querySelectorAll('#searchTab').length,
      formItem: document.querySelectorAll('.el-form-item').length
    }
  }, null, 1);
})()`), null, 1))
