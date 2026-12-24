// 内存任务表：把耗时操作变成可轮询的后台任务。
//
// 为什么只放内存：任务记录描述的是「这个进程里正在跑的那次执行」。落盘之后进程重启，
// 盘上会留下一批永远 running 的记录，前端轮不到结果，人也判断不出它是死是活，还得再
// 设计一套超时清理。任务是界面上的临时状态，重启就该消失。
//
// 为什么 start 不直接执行 runner：调用方要先把 id 回给前端，再让 runner 跑。同步执行
// 会让长任务把响应堵住，前端拿到 id 时任务已经结束，轮询就没有意义了。

export const JOB_STATUSES = ['queued', 'running', 'done', 'failed']

const DEFAULT_MAX = 50
const DEFAULT_LIMIT = 20

// queued 也算在跑：它已经排进微任务，当前这段同步代码一让出就开始执行。
// 只数 running 会让并发上限判断漏掉刚提交的任务。
const UNFINISHED_STATUSES = new Set(['queued', 'running'])

function positiveInteger(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback
}

function formatId(seq) {
  return `J${String(seq).padStart(5, '0')}`
}

// 快照里的 progress / result 会被前端读到，外部改动必须留在外部。
// 进度里塞了函数、句柄这类不可克隆的东西时退成浅拷贝：读接口不该因为这个抛错，
// 浅拷贝至少隔开了顶层字段。
function copyValue(value) {
  if (value === null || typeof value !== 'object') return value
  try {
    return structuredClone(value)
  } catch {
    return Array.isArray(value) ? value.slice() : { ...value }
  }
}

function snapshot(job) {
  return {
    id: job.id,
    name: job.name,
    status: job.status,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    durationMs: job.durationMs,
    progress: copyValue(job.progress),
    result: copyValue(job.result),
    error: copyValue(job.error),
  }
}

// 最新在前。同一毫秒内创建的任务靠 id 定序：id 单调递增，倒序才是最新的在前。
function compareNewestFirst(a, b) {
  if (a.createdAt !== b.createdAt) return b.createdAt - a.createdAt
  return a.id < b.id ? 1 : -1
}

// 只淘汰已结束的任务。淘汰掉 queued / running 的会让前端下次轮询到 404，
// 看起来像任务凭空消失，比内存多占几 KB 难解释得多。
function evict(registry) {
  if (registry.jobs.size <= registry.max) return
  // Map 的插入顺序就是创建顺序，从最旧的开始找已结束的任务即可。
  for (const [id, job] of registry.jobs) {
    if (registry.jobs.size <= registry.max) return
    if (UNFINISHED_STATUSES.has(job.status)) continue
    registry.jobs.delete(id)
  }
}

async function execute(registry, job, runner) {
  job.status = 'running'
  job.startedAt = registry.now()
  const report = (patch) => {
    // 第一次 report 时 progress 还是 null，先建对象再接 patch。
    job.progress = { ...(job.progress || {}), ...patch }
  }
  try {
    const value = await runner(report)
    job.status = 'done'
    // runner 返回 undefined 统一成 null：成功但没返回值与未结束，对前端是同一件事。
    job.result = value === undefined ? null : value
  } catch (error) {
    job.status = 'failed'
    job.error = {
      message: typeof error?.message === 'string' ? error.message : String(error),
      // 非数字 status 记 null。调用方拿它当状态码展示，字符串混进去会渲染成乱码。
      status: typeof error?.status === 'number' ? error.status : null,
    }
  } finally {
    job.finishedAt = registry.now()
    job.durationMs = job.finishedAt - job.startedAt
  }
}

export class JobRegistry {
  constructor(options = {}) {
    this.max = positiveInteger(options.max, DEFAULT_MAX)
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.jobs = new Map()
    // id 计数器与 Map 分开存：淘汰会删记录，用 Map 大小推下一个 id 会重号。
    this.seq = 0
  }

  start(name, runner) {
    this.seq += 1
    const job = {
      id: formatId(this.seq),
      name,
      status: 'queued',
      createdAt: this.now(),
      startedAt: null,
      finishedAt: null,
      durationMs: null,
      progress: null,
      result: null,
      error: null,
    }
    this.jobs.set(job.id, job)
    evict(this)
    // 下一轮微任务才跑 runner，start 的返回值里状态必须还是 queued。
    // 兜底 catch 防的是注入的 now() 之类外部函数抛错，否则会变成未处理的 rejection。
    Promise.resolve()
      .then(() => execute(this, job, runner))
      .catch(() => {})
    return snapshot(job)
  }

  get(id) {
    const job = this.jobs.get(String(id))
    return job ? snapshot(job) : null
  }

  list(options = {}) {
    const limit = positiveInteger((options || {}).limit, DEFAULT_LIMIT)
    return [...this.jobs.values()]
      .sort(compareNewestFirst)
      .slice(0, limit)
      .map((job) => snapshot(job))
  }

  runningCount() {
    let count = 0
    for (const job of this.jobs.values()) {
      if (UNFINISHED_STATUSES.has(job.status)) count += 1
    }
    return count
  }
}
