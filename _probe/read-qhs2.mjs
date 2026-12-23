// 读环球搜页面里的官方联系方式表与互联网邮件表。
// 借用户标签页必须先用 cooperate sync 取一次性控制上下文。
import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const BSK = process.env.BSK_BIN || 'bsk'
const SESSION = process.env.BSK_SESSION || 'umsz'
const TAB = process.env.BSK_TAB || '2130687979'
const READER = readFileSync(join(here, 'qhs-struct.js'), 'utf8')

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
const pickCtx = (s) => (s.match(/"context_id":\s*"([^"]+)"/) || [])[1]
function pickValue(blob) {
  const i = blob.indexOf('{')
  const j = blob.lastIndexOf('}')
  if (i < 0 || j <= i) return null
  try {
    const d = JSON.parse(blob.slice(i, j + 1))
    return d && d.ok === true && typeof d.value === 'string' ? d.value : null
  } catch (e) { return null }
}

const s = await run(['cooperate', 'sync', '--tab-id', TAB, '--session', SESSION], 90000)
const ctx = pickCtx(s.out + s.err)
if (!ctx) { console.log('sync 失败', (s.out + s.err).slice(0, 300)); process.exit(1) }
await sleep(1200)
const ev = await run(['evaluate', READER, '--unverified', '--json', '--session', SESSION, '--tab-id', TAB, '--context', ctx, '--timeout', '90s'], 120000)
const raw = pickValue(ev.out + ev.err)
if (!raw) { console.log('读取失败', (ev.out + ev.err).slice(0, 400)); process.exit(1) }
const data = JSON.parse(raw)
writeFileSync(join(here, 'qhs-tables.json'), JSON.stringify(data, null, 1))
console.log('href', data.href)
console.log('官方联系方式 表头', JSON.stringify(data.official.ths))
console.log('官方联系方式 行数', data.official.rows.length)
for (const r of data.official.rows) console.log('  O', JSON.stringify(r))
console.log('互联网邮件 表头', JSON.stringify(data.mail.ths))
console.log('互联网邮件 行数', data.mail.rows.length)

