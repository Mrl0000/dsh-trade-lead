// 存储健壮性测试：备份生成、主文件损坏回退、双坏抛错、回退后写回、告警上限。
// 全部在 mkdtemp 临时目录里跑，不碰真实 state.json。
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Store } from '../lib/store.js'

const results = []
const test = async (name, fn) => {
  try {
    await fn()
    results.push(['ok', name])
  } catch (error) {
    results.push(['fail', name, error.message])
  }
}

// 回退与备份失败都会往 stderr 打告警。测试里把它收进数组：
// 一是末尾那行「N/N 通过」不能被告警挤掉，二是「不要静默」这条也顺带能断言。
const warnings = []
const realWarn = console.warn
console.warn = (...args) => { warnings.push(args.join(' ')) }

const MAIN = 'state.json'
const PREV = 'state.prev.json'

/** 开一个临时目录跑用例，结束时必须清掉，避免把临时数据当真实数据。 */
const withDir = async (fn) => {
  const dir = await mkdtemp(join(tmpdir(), 'store-recovery-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'))

const exists = async (file) => {
  try {
    await stat(file)
    return true
  } catch {
    return false
  }
}

// ---------- 备份 ----------

await test('备份：第二次写盘前把上一份 state.json 存成 state.prev.json', async () => {
  await withDir(async (dir) => {
    const store = new Store(dir)
    await store.mutate((state) => {
      state.accounts.A00001 = { id: 'A00001', name: '第一版公司' }
    })
    // 空目录首次使用会先落一份空状态，所以这里不断言目录里有什么，
    // 只看第二次写盘是不是把「上一份主文件」原样存进了备份。
    assert.equal((await readJson(join(dir, MAIN))).accounts.A00001.name, '第一版公司')

    await store.mutate((state) => {
      state.accounts.A00001.name = '第二版公司'
    })

    const prev = await readJson(join(dir, PREV))
    const main = await readJson(join(dir, MAIN))
    assert.equal(prev.accounts.A00001.name, '第一版公司', '备份应是上一次的内容')
    assert.equal(main.accounts.A00001.name, '第二版公司', '主文件应是最新内容')
  })
})

await test('备份：只保留一份，多次写盘后仍只有 state.prev.json', async () => {
  await withDir(async (dir) => {
    const store = new Store(dir)
    for (let i = 1; i <= 3; i++) {
      await store.mutate((state) => {
        state.accounts.A00001 = { id: 'A00001', name: `第 ${i} 版` }
      })
    }
    const prev = await readJson(join(dir, PREV))
    const main = await readJson(join(dir, MAIN))
    assert.equal(prev.accounts.A00001.name, '第 2 版', '备份只留紧邻的上一份，不做轮转')
    assert.equal(main.accounts.A00001.name, '第 3 版')
  })
})

await test('备份：复制失败不阻断写主文件', async () => {
  await withDir(async (dir) => {
    const store = new Store(dir)
    await store.mutate((state) => {
      state.accounts.A00001 = { id: 'A00001', name: '第一版' }
    })
    // 把备份位置占成目录，复制必然失败；主文件写入仍要成功
    await rm(join(dir, PREV), { force: true })
    await mkdir(join(dir, PREV))
    await store.mutate((state) => {
      state.accounts.A00001.name = '第二版'
    })
    const main = await readJson(join(dir, MAIN))
    assert.equal(main.accounts.A00001.name, '第二版', '备份失败不该拖垮主文件写入')
  })
})

// ---------- 回退 ----------

await test('回退：主文件是非法 JSON 时改用备份，并记一条告警', async () => {
  await withDir(async (dir) => {
    const first = new Store(dir)
    await first.mutate((state) => {
      state.accounts.A00001 = { id: 'A00001', name: '好数据公司' }
    })
    await first.mutate((state) => {
      state.accounts.A00001.name = '更名后的公司'
    })
    // 主文件写坏，备份里是上一版
    await writeFile(join(dir, MAIN), '{"accounts": {', 'utf8')

    const store = new Store(dir)
    const state = await store.read()
    assert.equal(state.accounts.A00001.name, '好数据公司', '应回到备份里的那一版')
    assert.equal(state.settings.recoveryLog.length, 1, '回退要留痕')
    const entry = state.settings.recoveryLog[0]
    assert.match(entry.at, /^\d{4}-\d{2}-\d{2}T/, 'at 应是 ISO 时间')
    assert.match(entry.reason, /主文件不可用/, 'reason 要写清原因')
    assert.equal(entry.from, PREV)
    // 内存里装的是备份内容，主文件还没修好
    assert.equal(store.restorePending, true)
    assert.equal(await readJson(join(dir, MAIN)).catch(() => null), null, '回退不该自动改主文件')
  })
})

await test('回退：只是被截断（能读但解析失败）也算损坏', async () => {
  await withDir(async (dir) => {
    const first = new Store(dir)
    await first.mutate((state) => {
      state.accounts.A00001 = { id: 'A00001', name: '完整公司' }
    })
    await first.mutate((state) => {
      state.accounts.A00001.name = '第二版'
    })
    const full = await readFile(join(dir, MAIN), 'utf8')
    await writeFile(join(dir, MAIN), full.slice(0, 20), 'utf8')

    const store = new Store(dir)
    const state = await store.read()
    assert.equal(state.accounts.A00001.name, '完整公司')
    assert.equal(state.settings.recoveryLog.length, 1)
  })
})

await test('回退：解析成非对象（null 或数组）也要回退，不当空库', async () => {
  for (const bad of ['null', '[]']) {
    await withDir(async (dir) => {
      const first = new Store(dir)
      await first.mutate((state) => {
        state.accounts.A00001 = { id: 'A00001', name: '完整公司' }
      })
      await first.mutate((state) => {
        state.accounts.A00001.name = '第二版'
      })
      await writeFile(join(dir, MAIN), bad, 'utf8')

      const store = new Store(dir)
      const state = await store.read()
      assert.equal(state.accounts.A00001.name, '完整公司', `${bad} 不该被当成空库`)
    })
  }
})

await test('回退：主文件丢失但备份还在时用备份，不是起空库', async () => {
  await withDir(async (dir) => {
    const first = new Store(dir)
    await first.mutate((state) => {
      state.accounts.A00001 = { id: 'A00001', name: '完整公司' }
    })
    await first.mutate((state) => {
      state.accounts.A00001.name = '第二版'
    })
    await rm(join(dir, MAIN))

    const store = new Store(dir)
    const state = await store.read()
    assert.equal(state.accounts.A00001.name, '完整公司', '丢了主文件不等于库是空的')
    assert.equal(await exists(join(dir, MAIN)), false, '回退后不自动写盘')
    // 备份不能被空库内容覆盖掉
    assert.equal((await readJson(join(dir, PREV))).accounts.A00001.name, '完整公司')
  })
})

await test('回退：只追加 recoveryLog，settings 里其它键不动', async () => {
  await withDir(async (dir) => {
    const prevState = {
      version: 1,
      batches: {}, accounts: {}, contacts: {}, touches: {}, stageLogs: [], cursor: {},
      settings: { someFlag: '保留我', recoveryLog: [{ at: '2026-01-01T00:00:00.000Z', reason: '旧告警', from: PREV }] },
    }
    await writeFile(join(dir, PREV), JSON.stringify(prevState), 'utf8')
    await writeFile(join(dir, MAIN), 'not json at all', 'utf8')

    const store = new Store(dir)
    const state = await store.read()
    assert.equal(state.settings.someFlag, '保留我', '不能覆盖 settings 的其它键')
    assert.equal(state.settings.recoveryLog.length, 2, '应在原有记录后追加')
    assert.equal(state.settings.recoveryLog[0].reason, '旧告警', '旧告警要保留')
  })
})

// ---------- 双坏必须抛错 ----------

await test('双坏：主文件与备份都是非法 JSON 时抛错，错误信息带两边原因', async () => {
  await withDir(async (dir) => {
    await writeFile(join(dir, MAIN), '{"broken": ', 'utf8')
    await writeFile(join(dir, PREV), 'broken too', 'utf8')

    const store = new Store(dir)
    await assert.rejects(() => store.read(), (error) => {
      assert.match(error.message, /备份/, '错误信息要提到备份')
      assert.match(error.message, /主文件/, '也要提主文件')
      assert.match(error.message, /state\.prev\.json/, '要写清备份文件路径')
      return true
    })
    assert.equal(store.state, null, '抛错时不能残留一个假状态')
  })
})

await test('双坏：备份不存在时同样抛错，不返回空状态', async () => {
  await withDir(async (dir) => {
    await writeFile(join(dir, MAIN), '{"broken": ', 'utf8')

    const store = new Store(dir)
    await assert.rejects(() => store.read(), /备份/)
    // 关键：不能把主文件覆盖成空库
    assert.equal(await readFile(join(dir, MAIN), 'utf8'), '{"broken": ')
  })
})

// ---------- 回退后继续工作 ----------

await test('回退后：下一次 mutate 把恢复出来的内容写回主文件', async () => {
  await withDir(async (dir) => {
    const first = new Store(dir)
    await first.mutate((state) => {
      state.accounts.A00001 = { id: 'A00001', name: '完整公司', stage: 'S3' }
    })
    await first.mutate((state) => {
      state.accounts.A00001.name = '第二版'
    })
    await writeFile(join(dir, MAIN), '{"accounts": {', 'utf8')

    const store = new Store(dir)
    const recovered = await store.read()
    assert.equal(recovered.accounts.A00001.name, '完整公司')

    const result = await store.mutate((state) => {
      state.accounts.A00001.stage = 'S4'
      return 'mutate 返回值要原样透传'
    })
    assert.equal(result, 'mutate 返回值要原样透传')

    const main = await readJson(join(dir, MAIN))
    assert.equal(main.accounts.A00001.name, '完整公司', '恢复出来的内容要落回去')
    assert.equal(main.accounts.A00001.stage, 'S4', '本次修改也要写进去')
    assert.equal(main.settings.recoveryLog.length, 1, '告警随状态一起落盘')
    assert.equal(store.restorePending, false, '写回后不再待写')
    // 这一轮不能把坏主文件复制成备份，覆盖掉唯一一份好数据
    assert.equal((await readJson(join(dir, PREV))).accounts.A00001.name, '完整公司')
    assert.equal((await readJson(join(dir, PREV))).settings.recoveryLog, undefined, '备份仍是回退前那一份')
  })
})

await test('回退后：反复 read 不会重复追加告警', async () => {
  await withDir(async (dir) => {
    const first = new Store(dir)
    await first.mutate((state) => {
      state.accounts.A00001 = { id: 'A00001', name: '完整公司' }
    })
    await first.mutate((state) => {
      state.accounts.A00001.name = '第二版'
    })
    await writeFile(join(dir, MAIN), '{"accounts": {', 'utf8')

    const store = new Store(dir)
    await store.read()
    await store.read()
    await store.read()
    const state = await store.read()
    assert.equal(state.settings.recoveryLog.length, 1, '同一次回退只记一条')
  })
})

// ---------- 告警上限 ----------

await test('告警：recoveryLog 超过 20 条只留最近 20 条', async () => {
  await withDir(async (dir) => {
    const old = Array.from({ length: 25 }, (_, i) => ({
      at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
      reason: `旧告警 ${i}`,
      from: PREV,
    }))
    const prevState = {
      version: 1,
      batches: {}, accounts: {}, contacts: {}, touches: {}, stageLogs: [], cursor: {},
      settings: { recoveryLog: old },
    }
    await writeFile(join(dir, PREV), JSON.stringify(prevState), 'utf8')
    await writeFile(join(dir, MAIN), '{"accounts": {', 'utf8')

    const store = new Store(dir)
    const state = await store.read()
    const log = state.settings.recoveryLog
    assert.equal(log.length, 20, `应正好留 20 条，实际 ${log.length}`)
    // 丢最旧的：25 条留末 19 条，再加本次这一条
    assert.equal(log[0].reason, '旧告警 6', '应丢掉最旧的 6 条')
    assert.equal(log[18].reason, '旧告警 24', '最新的旧告警要留着')
    assert.match(log[19].reason, /主文件不可用/, '本次回退排在最末')
  })
})

// ---------- 报告 ----------
// 告警要能立刻看到：回退与备份失败都必须留下 stderr 记录，不能只写进 recoveryLog。
await test('告警：回退与备份失败都会打 stderr，不静默', () => {
  assert.ok(
    warnings.some((line) => line.includes('已从备份恢复')),
    `回退时没有 stderr 告警，实际 ${JSON.stringify(warnings)}`,
  )
  assert.ok(
    warnings.some((line) => line.includes('备份 state.prev.json 失败')),
    '备份复制失败时没有 stderr 告警',
  )
})

console.warn = realWarn
const failed = results.filter(([status]) => status === 'fail')
for (const [status, name, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${name}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
