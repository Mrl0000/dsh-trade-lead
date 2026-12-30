// 本地 JSON 持久化：$DSH_HOME/trade-lead/state.json
// 原子写（tmp + rename），mtime 判断是否重读，串行队列避免并发写互覆盖。
// 写盘前留一份 state.prev.json，主文件损坏时靠它回退，不做轮转。
import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DEV_STATUSES } from './model.js'

export const STATE_VERSION = 1
// 备份文件名固定、与 state.json 同目录：只有一份，回退时没有“该找哪个备份”的判断。
const PREV_NAME = 'state.prev.json'
// 告警只留最近 20 条。日志本身也存在 state.json 里，不设上限就是给主文件加了个增长源。
const RECOVERY_LOG_LIMIT = 20

/** 回退告警只追加 recoveryLog 一个键，settings 里其它键原样保留。 */
function appendRecoveryLog(state, reason) {
  const log = Array.isArray(state.settings.recoveryLog) ? state.settings.recoveryLog : []
  log.push({ at: new Date().toISOString(), reason, from: PREV_NAME })
  state.settings.recoveryLog = log.slice(-RECOVERY_LOG_LIMIT)
}

/** JSON.parse 通过不代表内容可用：截断成 null 或被写成数组都会解析成功，
 *  而 migrate 把它们当空库，上层接着一写就把真数据覆盖了，所以这里一并判掉。 */
function parseState(text) {
  const parsed = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const kind = parsed === null ? 'null' : Array.isArray(parsed) ? '数组' : typeof parsed
    throw new Error(`内容不是状态对象（实际为 ${kind}）`)
  }
  return parsed
}

export function dshHome(env = process.env) {
  return env.DSH_HOME || join(homedir(), '.dsh')
}

export function emptyState() {
  return {
    version: STATE_VERSION,
    batches: {},
    accounts: {},
    contacts: {},
    // 画像版本：每条产品线一个数组，存评分卡的历史快照。
    // 放 state 不放配置文件，理由见 profile.js：改权重不该触发插件重启，
    // 而且账户上只存版本 id，版本必须和账户活在同一份数据里才能一起备份、一起回退。
    profileVersions: {},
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
  // 画像版本是后加的键。老库没有这一项，写空对象而不是留 undefined：
  // 上层的 resolveScorecard 会把「没有版本」当兼容期兜底，但那是它的判断，
  // 存储层只保证形状对。脏值（数组、字符串）同样归空对象，不去猜原意。
  if (!merged.profileVersions || typeof merged.profileVersions !== 'object'
    || Array.isArray(merged.profileVersions)) {
    merged.profileVersions = {}
  }
  // 开发状态是后加的字段：存量账户补默认值，不能让界面显示 undefined。
  // 先判空再判成员，脏值（改过 state 或换过枚举）一律归 new，不做猜测映射。
  for (const account of Object.values(merged.accounts)) {
    if (!account || typeof account !== 'object') continue
    if (!DEV_STATUSES.includes(account.devStatus)) account.devStatus = 'new'
    if (typeof account.devStatusAt !== 'string') account.devStatusAt = ''
    // 评估历史是后加的字段：不是数组就归空数组，与打分侧的读取形状保持一致。
    // 这里不给 coverage 补默认值：null 本身就是「还没算过」的合法值，
    // 填 0 会被读成「覆盖率 0%」，那是一个不同的结论。
    if (!Array.isArray(account.evalHistory)) account.evalHistory = []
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
    // 内存里装的是备份内容、主文件还没修好：下一次 persist() 要把它写回去。
    this.restorePending = false
  }

  /** 备份与主文件必须同目录。由 this.file 现推，不在构造函数里缓存：
   *  测试会直接改 store.file，缓存过的路径就会指到真实数据目录去。 */
  get prevFile() {
    return join(dirname(this.file), PREV_NAME)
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
      // 已经回退过、还没写回主文件时又来一次 refresh：内存里就是当前可用内容，
      // 不再重复回退，否则每读一次就往 recoveryLog 里追加一条同样的告警。
      if (this.state && this.restorePending) return
      let prevExists = false
      try {
        await stat(this.prevFile)
        prevExists = true
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
      if (!prevExists) {
        // 两个文件都没有才是真正的首次使用。
        this.state = emptyState()
        await this.persist()
        return
      }
      // 主文件不见了但备份还在：这是数据文件丢失，不是首次使用。
      // 按首次使用起一个空库的话，下一次 persist() 会把空 state.json 复制成备份，
      // 唯一一份好数据就跟着没了。
      await this.recover(new Error('state.json 不存在'), 0)
      return
    }
    if (this.state && info.mtimeMs === this.mtimeMs) return
    let parsed = null
    let mainError = null
    try {
      parsed = parseState(await readFile(this.file, 'utf8'))
    } catch (err) {
      mainError = err
    }
    if (mainError) {
      await this.recover(mainError, info.mtimeMs)
      return
    }
    this.state = migrate(parsed)
    this.mtimeMs = info.mtimeMs
    this.restorePending = false
  }

  /** 主文件读不出来时改用 state.prev.json；备份也不可用就抛错，绝不返回空状态。 */
  async recover(mainError, mtimeMs) {
    const prevFile = this.prevFile
    let parsed = null
    try {
      parsed = parseState(await readFile(prevFile, 'utf8'))
    } catch (prevError) {
      // 空状态会让上层以为库是空的，照常写入就把仅剩的好数据也覆盖了，
      // 所以这里必须抛，且把两条路各自的原因都带上，否则没法定位是哪边坏的。
      throw new Error(
        `state.json 主文件与备份都不可用：主文件 ${this.file}（${mainError.message}）；`
        + `备份 ${prevFile}（${prevError.message}）`,
        { cause: prevError },
      )
    }
    this.state = migrate(parsed)
    // 主文件还是坏的那一份，mtime 先记成它的：内存里已经是备份内容，
    // 在写回去之前不该因为 mtime 没变再读一遍主文件。
    this.mtimeMs = mtimeMs
    // 只标记待写盘，不在这里 persist：写盘时机归上层，一次 refresh 顺手落盘
    // 会把上层还没处理的内容提前写死。
    this.restorePending = true
    const reason = `主文件不可用，已从备份恢复：${mainError.message}`
    appendRecoveryLog(this.state, reason)
    // 光写进 recoveryLog 要等到下一次写盘才落盘，进程中途退出就查不到了，
    // 所以同时打一条 stderr，让运行日志里立刻能看到这次回退。
    console.warn(`[trade-lead] ${reason}`)
  }

  async persist() {
    await this.backupPrevious()
    const tmp = `${this.file}.${process.pid}.tmp`
    await writeFile(tmp, JSON.stringify(this.state))
    await rename(tmp, this.file)
    this.mtimeMs = (await stat(this.file)).mtimeMs
    this.restorePending = false
  }

  async backupPrevious() {
    // 回退之后内存里是备份内容，而此刻的 state.json 是坏的。
    // 照常复制会把唯一一份好备份换成坏数据，下次再坏就无从回退，所以跳过这一轮。
    if (this.restorePending) return
    try {
      await copyFile(this.file, this.prevFile)
    } catch (err) {
      // 首次写入时还没有上一份，属于正常情况。
      if (err.code === 'ENOENT') return
      // 备份只是兜底手段，主文件才是真数据。磁盘满、权限拒绝、目标被占成目录
      // 这些情况下让整次写入失败，等于兜底机制反噬，数据反而更写不进去。
      // 所以只告警继续写主文件；这条告警不改内存，也就不会跟着 state 落盘。
      console.warn(`[trade-lead] 备份 state.prev.json 失败，继续写主文件：${err.message}`)
    }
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

  /**
   * 同步取内存里那份 state，不刷新磁盘。
   *
   * 只给「每次模型调用都要同步算一次」的读路径用（作业说明就是这种）。
   * 返回 null 表示还没读过盘，调用方应当当成「没有数据」而不是空库。
   * 别的进程改了文件这里看不到，要等下一次 read()/mutate() 才对齐。
   */
  peek() {
    return this.state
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
