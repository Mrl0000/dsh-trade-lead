// 当前产品线切换的回归测试。
//
// 守四件事：
//   一、缺参与未知产品线明确报 400，不静默降级。
//   二、重复选同一条线不写配置文件（saver 一次都不能调）。
//   三、换线先落盘再改内存，落盘失败时内存保持旧值。
//   四、返回的 lines 里恰好一项 active，且换线不动已有账户的分层。
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveConfig } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'

// DSH_HOME 在 service 构造之前定好。Store 是懒加载，但构造函数里就会拼路径。
const baseHome = await mkdtemp(join(tmpdir(), 'trade-lead-active-line-'))
process.env.DSH_HOME = baseHome

const results = []
const test = async (label, fn) => {
  try {
    await fn()
    results.push(['ok', label])
  } catch (error) {
    results.push(['fail', label, error.message])
  }
}

// 每个用例单独一个状态目录和一个独立配置，互不影响。
let caseSeq = 0
function makeService(options = {}) {
  caseSeq += 1
  const dir = join(baseHome, `case-${caseSeq}`)
  const config = resolveConfig({})
  const service = new TradeLeadService(config, options)
  service.store.root = dir
  service.store.file = join(dir, 'state.json')
  service.store.state = null
  service.store.mtimeMs = 0
  return { service, config }
}

// 记录每次调用的 saver，用例里查次数和参数。
function makeSaver() {
  const calls = []
  const saver = async (patch) => { calls.push(patch) }
  return { saver, calls }
}

// 挑一条与当前不同的产品线，不写死产品线名。
function otherLine(config) {
  const keys = Object.keys(config.productLines || {})
  const found = keys.find((k) => k !== config.activeProductLine)
  assert.ok(found, `配置里只有一条产品线（${keys.join('/')}），无法测换线`)
  return found
}

// ---------------------------------------------------------------------------
// 一、参数校验
// ---------------------------------------------------------------------------

await test('缺参：空字符串报 400，消息含 productLine', async () => {
  const { service, config } = makeService({ saveActiveProductLine: async () => {} })
  const before = config.activeProductLine
  let caught = null
  try {
    await service.setActiveProductLine('')
  } catch (error) {
    caught = error
  }
  assert.ok(caught, '传空字符串应当抛错，实际正常返回')
  assert.equal(caught.status, 400, `应带 400 状态，实际 ${caught.status}`)
  assert.ok(caught.message.includes('productLine'), `消息应含 productLine，实际「${caught.message}」`)
  assert.equal(config.activeProductLine, before, `报错后当前产品线不该变，实际 ${config.activeProductLine}`)
})

await test('缺参：不传参数同样报 400', async () => {
  const { service } = makeService({ saveActiveProductLine: async () => {} })
  let caught = null
  try {
    await service.setActiveProductLine()
  } catch (error) {
    caught = error
  }
  assert.ok(caught, '不传参数应当抛错，实际正常返回')
  assert.equal(caught.status, 400, `应带 400 状态，实际 ${caught.status}`)
  assert.ok(caught.message.includes('productLine'), `消息应含 productLine，实际「${caught.message}」`)
})

await test('未知产品线：报 400，消息含「未知产品线」', async () => {
  const { service, config } = makeService({ saveActiveProductLine: async () => {} })
  const before = config.activeProductLine
  let caught = null
  try {
    await service.setActiveProductLine('NOPE')
  } catch (error) {
    caught = error
  }
  assert.ok(caught, '未知产品线应当抛错，实际正常返回')
  assert.equal(caught.status, 400, `应带 400 状态，实际 ${caught.status}`)
  assert.ok(caught.message.includes('未知产品线'), `消息应含「未知产品线」，实际「${caught.message}」`)
  assert.equal(config.activeProductLine, before, `报错后当前产品线不该变，实际 ${config.activeProductLine}`)
})

// ---------------------------------------------------------------------------
// 二、重复选同一条线：不落盘
// ---------------------------------------------------------------------------

await test('同线：返回 changed false，saver 一次都不调，配置不变', async () => {
  const { saver, calls } = makeSaver()
  const { service, config } = makeService({ saveActiveProductLine: saver })
  const current = config.activeProductLine
  const result = await service.setActiveProductLine(current)

  assert.equal(result.changed, false, `重复选同一条线应 changed:false，实际 ${result.changed}`)
  assert.equal(calls.length, 0, `重复选同一条线不该落盘，实际调了 ${calls.length} 次`)
  assert.equal(config.activeProductLine, current, `配置不该变，实际 ${config.activeProductLine}`)
  assert.equal(result.previous, current, `previous 应为 ${current}，实际 ${result.previous}`)
  assert.equal(result.productLine, current, `productLine 应为 ${current}，实际 ${result.productLine}`)
})

// ---------------------------------------------------------------------------
// 三、换线：先落盘再改内存
// ---------------------------------------------------------------------------

await test('换线：返回 changed true，saver 收到一次新线，配置与 lines 同步', async () => {
  const { saver, calls } = makeSaver()
  const { service, config } = makeService({ saveActiveProductLine: saver })
  const previous = config.activeProductLine
  const target = otherLine(config)

  const result = await service.setActiveProductLine(`  ${target}  `)

  // 前后空格要被 trim 掉，不能原样当成另一条线
  assert.equal(result.changed, true, `换到不同产品线应 changed:true，实际 ${result.changed}`)
  assert.equal(result.previous, previous, `previous 应为 ${previous}，实际 ${result.previous}`)
  assert.equal(result.productLine, target, `productLine 应为 ${target}，实际 ${result.productLine}`)
  assert.equal(calls.length, 1, `saver 应被调 1 次，实际 ${calls.length} 次`)
  assert.deepEqual(calls[0], { productLine: target }, `saver 参数应是 {productLine: ${target}}，实际 ${JSON.stringify(calls[0])}`)
  assert.equal(config.activeProductLine, target, `内存配置应已改为 ${target}，实际 ${config.activeProductLine}`)

  const activeLines = result.lines.filter((l) => l.active === true)
  assert.equal(activeLines.length, 1, `lines 里应恰好一项 active，实际 ${activeLines.length} 项`)
  assert.equal(activeLines[0].key, target, `active 的那条应是 ${target}，实际 ${activeLines[0].key}`)
})

await test('换线：落盘失败时内存保持旧值', async () => {
  const failure = new Error('磁盘写入失败')
  const saver = async () => { throw failure }
  const { service, config } = makeService({ saveActiveProductLine: saver })
  const previous = config.activeProductLine
  const target = otherLine(config)

  let caught = null
  try {
    await service.setActiveProductLine(target)
  } catch (error) {
    caught = error
  }
  assert.equal(caught, failure, `应把落盘错误原样抛出，实际 ${caught && caught.message}`)
  assert.equal(
    config.activeProductLine, previous,
    `落盘失败后内存必须保持 ${previous}，实际 ${config.activeProductLine}`,
  )
})

// ---------------------------------------------------------------------------
// 四、没有落盘回调：报错而不是假装成功
// ---------------------------------------------------------------------------

await test('没有 saver：抛错含「未接入 configEditor」，配置保持旧值', async () => {
  // 只传空 options，模拟只读环境
  const { service, config } = makeService({})
  const previous = config.activeProductLine
  const target = otherLine(config)

  let caught = null
  try {
    await service.setActiveProductLine(target)
  } catch (error) {
    caught = error
  }
  assert.ok(caught, '没有落盘回调时应抛错，实际正常返回')
  assert.ok(
    caught.message.includes('未接入 configEditor'),
    `消息应含「未接入 configEditor」，实际「${caught.message}」`,
  )
  assert.equal(
    config.activeProductLine, previous,
    `没有落盘回调时内存必须保持 ${previous}，实际 ${config.activeProductLine}`,
  )
})

// ---------------------------------------------------------------------------
// 五、换线不动已有账户的分层
// ---------------------------------------------------------------------------

await test('换线不重算账户：已有 fitScore 与 tier 原样保留', async () => {
  const { saver } = makeSaver()
  const { service, config } = makeService({ saveActiveProductLine: saver })
  const target = otherLine(config)

  const batch = await service.createBatch({ name: '换线测试', productLine: config.activeProductLine, country: '马来西亚' })
  await service.importRows(batch.id, [{
    name: 'Aurora Storage', domain: 'aurora-line.example', hsCode: '85235111',
    description: 'SATA SOLID STATE DRIVE 2.5 INCH', shipmentCount: 12,
  }])
  await service.scoreBatch()

  const before = Object.values((await service.state()).accounts)
  assert.ok(before.length > 0, '测试账户没建出来，后面的断言没有意义')
  const snapshot = before.map((a) => ({ id: a.id, productLine: a.productLine, fitScore: a.fitScore, tier: a.tier }))

  await service.setActiveProductLine(target)

  const after = Object.values((await service.state()).accounts)
  const afterMap = new Map(after.map((a) => [a.id, a]))
  for (const item of snapshot) {
    const now = afterMap.get(item.id)
    assert.ok(now, `换线后账户 ${item.id} 不见了`)
    assert.equal(now.fitScore, item.fitScore, `换线不该改 fitScore：${item.id} 从 ${item.fitScore} 变成 ${now.fitScore}`)
    assert.equal(now.tier, item.tier, `换线不该改分层：${item.id} 从 ${item.tier} 变成 ${now.tier}`)
    assert.equal(now.productLine, item.productLine, `换线不该回写账户的 productLine：${item.id}`)
  }
})

// ---------------------------------------------------------------------------
// 六、源码自检：方法体里不许出现 scoreBatch
//
// 换线后重算会把「按各自产品线算分的旧账户」重新按兜底线洗一遍，
// 所以这条用读源码的方式钉住，防止以后有人顺手加一行。
// ---------------------------------------------------------------------------

// 从 start 处的开符号起配平，返回收尾下标。跳过字符串与行注释。
function balancedEnd(source, start, openChar, closeChar) {
  let depth = 0
  let quote = ''
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]
    if (quote) {
      if (ch === '\\') { i += 1; continue }
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '\'' || ch === '"' || ch === '`') { quote = ch; continue }
    if (ch === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i)
      i = end < 0 ? source.length : end
      continue
    }
    if (ch === openChar) depth += 1
    else if (ch === closeChar) {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

// 切出 `async setActiveProductLine(...) { ... }` 的方法体。
function methodBody(source, name) {
  const at = source.indexOf(`async ${name}(`)
  if (at < 0) return null
  const parenOpen = source.indexOf('(', at)
  if (parenOpen < 0) return null
  const parenClose = balancedEnd(source, parenOpen, '(', ')')
  if (parenClose < 0) return null
  const open = source.indexOf('{', parenClose)
  if (open < 0) return null
  const close = balancedEnd(source, open, '{', '}')
  if (close < 0) return null
  return source.slice(open, close + 1)
}

await test('源码自检：setActiveProductLine 方法体里不出现 scoreBatch', async () => {
  const source = await readFile(new URL('../lib/service.js', import.meta.url), 'utf8')
  const body = methodBody(source, 'setActiveProductLine')
  assert.ok(body, 'service.js 里切不出 setActiveProductLine 的方法体，源码结构可能变了')
  assert.ok(
    !/scoreBatch/.test(body),
    'setActiveProductLine 方法体里出现了 scoreBatch：换当前产品线不该重算已有账户的分层',
  )
  // 正向断言，避免方法体切错位置导致上面那条永远通过
  assert.ok(body.includes('activeProductLine'), '切出来的方法体里没有 activeProductLine，说明切的不是这个方法')
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1

// 结束清掉临时目录，别在系统临时目录里留垃圾。
await rm(baseHome, { recursive: true, force: true })
