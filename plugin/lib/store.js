// 本地 JSON 持久化：$DSH_HOME/trade-lead/state.json
// 原子写（tmp + rename），mtime 判断是否重读，串行队列避免并发写互覆盖。
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEV_STATUSES } from './model.js'

export const STATE_VERSION = 1

export function dshHome(env = process.env) {
  return env.DSH_HOME || join(homedir(), '.dsh')
}

export function emptyState() {
  return {
    version: STATE_VERSION,
    batches: {},
    accounts: {},
    contacts: {},
    touches: {},
    stageLogs: [],
    settings: {},
    cursor: { batch: 0, account: 0, contact: 0, touch: 0 },
  }
}

function migrate(state) {
  if (!state || typeof state !== 'object') return emptyState()
  const base = emptyState()
  const merged = { ...base, ...state }
  merged.version = STATE_VERSION
  for (const key of ['batches', 'accounts', 'contacts', 'touches']) {
    if (!merged[key] || typeof merged[key] !== 'object') merged[key] = {}
  }
  if (!Array.isArray(merged.stageLogs)) merged.stageLogs = []
  if (!merged.cursor || typeof merged.cursor !== 'object') merged.cursor = base.cursor
  if (!merged.settings || typeof merged.settings !== 'object') merged.settings = {}
  // 开发状态是后加的字段：存量账户补默认值，不能让界面显示 undefined。
  // 先判空再判成员，脏值（改过 state 或换过枚举）一律归 new，不做猜测映射。
  for (const account of Object.values(merged.accounts)) {
    if (!account || typeof account !== 'object') continue
    if (!DEV_STATUSES.includes(account.devStatus)) account.devStatus = 'new'
    if (typeof account.devStatusAt !== 'string') account.devStatusAt = ''
  }
  return merged
}

export class Store {
  constructor(root = join(dshHome(), 'trade-lead')) {
    this.root = root
    this.file = join(root, 'state.json')
    this.state = null
    this.mtimeMs = 0
    this.queue = Promise.resolve()
  }

  async refresh() {
    await mkdir(this.root, { recursive: true })
    let info = null
    try {
      info = await stat(this.file)
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
    if (!info) {
      this.state = emptyState()
      await this.persist()
      return
    }
    if (this.state && info.mtimeMs === this.mtimeMs) return
    this.state = migrate(JSON.parse(await readFile(this.file, 'utf8')))
    this.mtimeMs = info.mtimeMs
  }

  async persist() {
    const tmp = `${this.file}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(this.state))
    await rename(tmp, this.file)
    this.mtimeMs = (await stat(this.file)).mtimeMs
  }

  run(task) {
    const next = this.queue.then(task, task)
    this.queue = next.catch(() => {})
    return next
  }

  read() {
    return this.run(async () => {
      await this.refresh()
      return this.state
    })
  }

  /** 就地修改并持久化；mutate 的返回值原样透传。 */
  mutate(mutate) {
    return this.run(async () => {
      await this.refresh()
      const result = await mutate(this.state)
      await this.persist()
      return result
    })
  }

  nextId(kind) {
    const n = (this.state.cursor[kind] || 0) + 1
    this.state.cursor[kind] = n
    return `${kind.slice(0, 1).toUpperCase()}${String(n).padStart(5, '0')}`
  }
}
