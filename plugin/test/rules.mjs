// 规则手册的回归测试：验证分类、待淘汰标记、以及"两个确定按钮"的表述。
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { RULES, ruleStats, suspectRules, rulesByCategory } from '../lib/rules.js'
import { resolveConfig } from '../lib/config.js'
import { TradeLeadService } from '../lib/service.js'
import { crawlInstruction, createCrawlPlan } from '../lib/crawl.js'

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

// ===========================================================================
// 一、规则手册本身
// ===========================================================================

await test('每条规则都有 id / title / category / enforcedBy / obsoleteIf', () => {
  const VALID = new Set(['site-behavior', 'business', 'tool-workaround', 'environment'])
  const seen = new Set()
  for (const rule of RULES) {
    assert.ok(rule.id, '缺 id')
    assert.ok(!seen.has(rule.id), `id 重复：${rule.id}`)
    seen.add(rule.id)
    assert.ok(rule.title, `${rule.id} 缺 title`)
    assert.ok(VALID.has(rule.category), `${rule.id} category 非法：${rule.category}`)
    assert.ok(['code', 'instruction'].includes(rule.enforcedBy), `${rule.id} enforcedBy 非法`)
    assert.ok('obsoleteIf' in rule, `${rule.id} 缺 obsoleteIf`)
    // 标了 suspect 的必须给出具体验证办法，否则等于没标
    if (rule.suspect === true) {
      assert.equal(typeof rule.obsoleteIf, 'string', `${rule.id} 标了 suspect 但没写 obsoleteIf`)
      assert.ok(rule.obsoleteIf.length > 10, `${rule.id} 的 obsoleteIf 太笼统`)
      assert.equal(typeof rule.verifyBy, 'string', `${rule.id} 标了 suspect 但没写 verifyBy`)
      assert.ok(rule.verifyBy.length > 20, `${rule.id} 的 verifyBy 太笼统，没法照着做`)
      // 验证办法里应出现可执行的抓手（命令、选择器、或明确的观察对象）
      assert.ok(
        /bsk |selector|选择器|DOM|回包|容器/.test(rule.verifyBy),
        `${rule.id} 的 verifyBy 缺少可执行抓手`,
      )
    }
  }
})

await test('统计数字与规则表一致', () => {
  const stats = ruleStats()
  assert.equal(stats.total, RULES.length)
  const sum = Object.values(stats.byCategory).reduce((a, b) => a + b, 0)
  assert.equal(sum, RULES.length, '分类计数之和应等于总数')
  assert.equal(stats.byEnforcement.code + stats.byEnforcement.instruction, RULES.length)
})

await test('待淘汰清单：工具变通与环境限制两类都算', () => {
  const suspects = suspectRules()
  assert.ok(suspects.length > 0, '应有待验证条目')
  const ALLOWED = new Set(['tool-workaround', 'environment'])
  for (const s of suspects) {
    const full = RULES.find((r) => r.id === s.id)
    assert.ok(
      ALLOWED.has(full.category),
      `${s.id} 是 ${full.category}，不该进待淘汰清单`,
    )
  }
})

await test('站点固有行为类不标 suspect（改版才会变，不是工具问题）', () => {
  for (const rule of RULES) {
    if (rule.category === 'site-behavior') {
      assert.notEqual(rule.suspect, true, `${rule.id} 是站点行为，不该标成工具过期`)
    }
  }
})

await test('分组成立', () => {
  const groups = rulesByCategory()
  assert.ok(groups['site-behavior'].length >= 10)
  assert.ok(groups.business.length >= 5)
})

// ===========================================================================
// 二、两个「确定」按钮的表述
// ===========================================================================

await test('规则里明确记录了两个确定按钮是不同位置', () => {
  const rule = RULES.find((r) => r.id === 'SITE-13')
  assert.ok(rule, '缺 SITE-13')
  assert.ok(rule.detail.includes('右上角'), '应说明第一个在弹窗右上角')
  assert.ok(rule.detail.includes('右下角'), '应说明第二个在面板右下角')
  assert.ok(rule.detail.includes('不是同一个'), '应明确两者不是同一个按钮')
  assert.ok(rule.evidence.some((e) => e.includes('截图')), '应记录用户截图作为证据')
})

await test('规则里记录了不要靠类名点确定（实测更正版）', () => {
  const rule = RULES.find((r) => r.id === 'SITE-14')
  assert.ok(rule)
  // 实测更正：primary 命中的是弹窗的确定，不是新增
  assert.ok(rule.detail.includes('primary'), '应说明 primary 的实际归属')
  assert.ok(rule.detail.includes('新增'), '应说明新增的真实 class')
  assert.ok(rule.detail.includes('实测'), '应标明结论来自实测')
})

await test('规则里记录了素材两个选择器其实是同一节点', () => {
  const rule = RULES.find((r) => r.id === 'SITE-13b')
  assert.ok(rule, '缺 SITE-13b')
  assert.ok(rule.detail.includes('sameNode') || rule.detail.includes('同一个'), '应说明是同一节点')
})

await test('采集指令：数据源走组件，只点面板那个确定', () => {
  const plan = createCrawlPlan({
    country: '马来西亚', hsCodes: ['85235111'], windowFrom: '2025-03', windowTo: '2026-02',
  })
  const instruction = crawlInstruction(plan, plan.windows[0])
  const text = instruction.steps.join('\n')

  // 2026-12-16 起数据源改走组件（弹窗约一半概率空白），所以不再点弹窗的确定
  assert.ok(text.includes('setSID'), '应写明用组件 setSID 设数据源')
  assert.ok(text.includes('getUserCountries'), '应写明先调 getUserCountries 填充 sourceList')
  assert.ok(text.includes('不要点弹窗'), '应明确不要点弹窗')

  // 提交仍然只点面板右下角那个，且应说明另一个确定为何不用点
  assert.ok(text.includes('右下角'), '步骤里应有"面板右下角的确定"')
  assert.ok(text.includes('condition_panel_confirmbut'), '应给出面板确定的 id')
  assert.ok(text.includes('不是同一个按钮') || text.includes('另一个「确定」'), '应说明还有另一个确定，只是本流程不走')
})

// ===========================================================================
// 三、拆窗按读法 A
// ===========================================================================

await test('规则里记录了提交次数按读法 A', () => {
  const rule = RULES.find((r) => r.id === 'BIZ-03')
  assert.ok(rule, '缺 BIZ-03')
  assert.ok(rule.detail.includes('不同'), '应说明拆窗后是不同条件组合')
  assert.ok(rule.detail.includes('各自'), '应说明各自拥有额度')
  assert.ok(rule.evidence.some((e) => e.includes('读法 A')), '应记录裁定来源')
})

await test('采集指令的警告里写明读法 A', () => {
  const plan = createCrawlPlan({
    country: 'X', hsCodes: ['85235111'], windowFrom: '2025-03', windowTo: '2026-02',
  })
  const warnings = crawlInstruction(plan, plan.windows[0]).warnings.join('\n')
  assert.ok(warnings.includes('读法 A'), '警告里应标明读法 A')
  assert.ok(warnings.includes('各自'), '应说明各自拥有 2 次额度')
})

// ===========================================================================
// 四、服务层
// ===========================================================================

await test('服务层：规则手册可读，可分类过滤', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rules-svc-'))
  try {
    const service = new TradeLeadService(resolveConfig({}))
    service.store.root = dir
    service.store.file = join(dir, 'state.json')
    service.store.state = null
    service.store.mtimeMs = 0

    const all = await service.rulebook()
    assert.equal(all.rules.length, RULES.length)
    assert.ok(all.stats)
    assert.ok(all.suspicious.length > 0)

    const toolRules = await service.rulebook({ category: 'tool-workaround' })
    assert.ok(toolRules.rules.length > 0)
    for (const r of toolRules.rules) assert.equal(r.category, 'tool-workaround')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
