import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const files = readdirSync('test').filter((f) => f.endsWith('.mjs')).sort()
let failed = 0
for (const file of files) {
  const res = spawnSync(process.execPath, [`test/${file}`], { encoding: 'utf8' })
  const out = `${res.stdout || ''}${res.stderr || ''}`
  const tail = out.trim().split('\n').filter((l) => l.trim()).slice(-2).join(' | ')
  const ok = res.status === 0
  if (!ok) failed += 1
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${file.padEnd(26)} ${tail}`)
}
console.log(`\n${files.length - failed}/${files.length} 套件通过`)
process.exit(failed === 0 ? 0 : 1)
