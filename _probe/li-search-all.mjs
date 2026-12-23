// 用领英自身的人员搜索定位主页，绕开谷歌的人机验证。
// 已登录会话是李洋本人，搜索页里的 a[href*="/in/"] 就是真实主页地址。
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const BSK = process.env.BSK_BIN || 'bsk'
const SESSION = process.env.BSK_SESSION || 'umsz'
const TAB = process.env.BSK_TAB || '2130687990'
const READER = readFileSync(join(here, 'li-search-read.js'), 'utf8')
const OUT = join(here, 'li-search.json')

const ALL = [
  ['董福生', '立讯精密', 'A00019'],
  ['王娟', '立讯精密', 'A00019'],
  ['张文川', '立讯精密', 'A00019'],
  ['刘毅滔', '立讯精密', 'A00019'],
  ['邹思琳', '立讯精密', 'A00019'],
  ['赵文明', '立讯精密', 'A00019'],
  ['王梓鹏', '立讯精密', 'A00019'],
  ['蔡希歌', '立讯精密', 'A00019'],
]

const count = process.argv[2] ? Number(process.argv[2]) : ALL.length
const startAt = process.argv[3] ? Number(process.argv[3]) : 0
const end = Math.min(startAt + count, ALL.length)

function run(args, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const p = spawn(BSK, args, { env: { ...process.env, BSK_AUTO_START: '0' }, windowsHide: true })
    let out = ''
    let err = ''
    let done = false
    const t = setTimeout(() => { if (!done) { try { p.kill() } catch (e) {} } }, timeoutMs)
    p.stdout.on('data', (d) => { out += d })
    p.stderr.on('data', (d) => { err += d })
    p.on('close', () => { done = true; clearTimeout(t); resolve({ out, err }) })
    p.on('error', (e) => { done = true; clearTimeout(t); resolve({ out, err: String(e) }) })
  })
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function pickValue(blob) {
  const i = blob.indexOf('{')
  const j = blob.lastIndexOf('}')
  if (i < 0 || j <= i) return null
  try {
    const d = JSON.parse(blob.slice(i, j + 1))
    return d && d.ok === true && typeof d.value === 'string' ? d.value : null
  } catch (e) { return null }
}

const results = []
for (let k = startAt; k < end; k++) {
  const [name, company, acct] = ALL[k]
  const url = `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${name}`)}&origin=GLOBAL_SEARCH_HEADER`
  let parsed = null
  for (let attempt = 0; attempt < 3; attempt++) {
    await run(['open', url, '--session', SESSION], 90000)
    await sleep(5000)
    const ev = await run(['evaluate', READER, '--unverified', '--json', '--session', SESSION, '--tab-id', TAB, '--timeout', '90s'], 120000)
    const raw = pickValue(ev.out + ev.err)
    if (!raw) { await sleep(6000); continue }
    let obj = null
    try { obj = JSON.parse(raw) } catch (e) { await sleep(6000); continue }
    if (!/linkedin\.com\/search/.test(obj.href || '')) { await sleep(6000); continue }
    parsed = obj
    break
  }
  if (!parsed) {
    results.push({ name, acct, ok: false, stage: 'navigate' })
    process.stdout.write(`[${k + 1}/${end}] ${name} -> 导航失败\n`)
  } else {
    results.push({ name, acct, ok: true, href: parsed.href, people: parsed.people, head: String(parsed.head || '').slice(0, 200) })
    process.stdout.write(`[${k + 1}/${end}] ${name} -> ${parsed.people.length} 人\n`)
    for (const p of parsed.people.slice(0, 4)) process.stdout.write(`    ${p.name} | ${p.headline} | ${p.url.slice(0, 100)}\n`)
  }
  writeFileSync(OUT, JSON.stringify(results, null, 1))
  if (k + 1 < end) await sleep(25000 + Math.floor(Math.random() * 15000))
}

