// 读领英个人主页。用自建代理标签页：bsk open 直接导航，evaluate 不需要借控制上下文。
// 每条核对 location.href 含目标主页的地址后缀，避免读到上一条残留页面。
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const BSK = process.env.BSK_BIN || 'bsk'
const SESSION = process.env.BSK_SESSION || 'umsz'
const TAB = process.env.BSK_TAB || '2130687990'
const READER = readFileSync(join(here, 'li-card.js'), 'utf8')
const OUT = join(here, 'li-cards2.json')

const TARGETS = [
  ['C00028', '董福生', 'https://www.linkedin.com/in/%E7%A6%8F%E7%94%9F-%E8%91%A3-43a64916b/'],
  ['C00040', '张文川', 'https://www.linkedin.com/in/%E6%96%87%E5%B7%9D-%E5%BC%A0-2aba6a15b/'],
  ['C00041', '刘毅滔', 'https://www.linkedin.com/in/%E6%AF%85%E6%BB%94-%E5%88%98-783a18142/'],
  ['C00034', '王梓鹏', 'https://www.linkedin.com/in/%E6%A2%93%E9%B9%8F-%E7%8E%8B-458b58155/'],
  ['C00042', '邹思琳', 'https://www.linkedin.com/in/%E6%80%9D%E7%90%B3-%E9%82%B9-0873a4185/'],
  ['C00042', '邹思琳', 'https://www.linkedin.com/in/%E6%80%9D%E7%90%B3-%E9%82%B9-62536a249/'],
]

const count = process.argv[2] ? Number(process.argv[2]) : TARGETS.length
const startAt = process.argv[3] ? Number(process.argv[3]) : 0
const end = Math.min(startAt + count, TARGETS.length)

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
const tokenOf = (url) => {
  const m = url.match(/\/in\/([^/?#]+)/)
  return m ? m[1] : ''
}

const results = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : []
for (let k = startAt; k < end; k++) {
  const [id, name, url] = TARGETS[k]
  const token = tokenOf(url)
  let card = null
  for (let attempt = 0; attempt < 3; attempt++) {
    await run(['open', url, '--session', SESSION], 90000)
    await sleep(4500)
    const ev = await run(['evaluate', READER, '--unverified', '--json', '--session', SESSION, '--tab-id', TAB, '--timeout', '90s'], 120000)
    const raw = pickValue(ev.out + ev.err)
    if (!raw) { await sleep(6000); continue }
    let obj = null
    try { obj = JSON.parse(raw) } catch (e) { await sleep(6000); continue }
    if (!(obj.url || '').includes(token)) {
      process.stdout.write(`  第${attempt + 1}次停在 ${String(obj.url).slice(0, 80)}\n`)
      await sleep(8000)
      continue
    }
    card = obj
    break
  }
  results.push({ id, name, url, card })
  console.log(card ? `[${k + 1}/${end}] ${name} ${card.h1 || ''} | ${String(card.ps[0] || '').slice(0, 80)}` : `[${k + 1}/${end}] ${name} 读取失败`)
  writeFileSync(OUT, JSON.stringify(results, null, 1))
  if (k + 1 < end) await sleep(20000 + Math.floor(Math.random() * 10000))
}
