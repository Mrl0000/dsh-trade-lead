// dsh-trade-lead Host 半片：数据模型、阶段机、评分、RPC 路由、Agent 工具。
import { resolveConfig } from './config.js'
import { TradeLeadService } from './service.js'
import { buildToolDefinitions } from './tools.js'
import { buildOperations } from './operations.js'
import { JobRegistry } from './jobs.js'
import { DEFAULT_SCORING } from './scoring.js'
import { buildBrief } from './brief.js'

export const name = 'dsh-trade-lead'

const ROUTE_PREFIX = '/trade-lead'

function json(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}

async function readBody(req, limit = 8_000_000) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) {
      const err = new Error('请求体过大')
      err.status = 413
      throw err
    }
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) return {}
  return JSON.parse(text)
}

export const inject = ['webServer']

/**
 * 版本里的词典快照 → 写回 `productLines[line]` 顶层的扁平补丁。
 *
 * 为什么不能整份照抄回去：`softwareWords` 在读取时是「全局词表 + 本线
 * `descriptionExcludeWords`」拼出来的合并结果。整份写回本线，等于把全局词也复制
 * 一份到线上，之后改全局词表对这条线不再生效——同一份词表在库里出现两份副本，
 * 迟早有一份是旧的。
 *
 * 所以只写本线追加的那部分。判定方式是「不在全局词表里的项」，保留原有顺序。
 * 从本线文本域里删掉一个全局词不会生效，这一点无法在配置文件层面表达：那个词
 * 属于全局表，改它要改 `dictionaries.softwareWords`。
 */
function lineDictionaryPatch(config, dictionaries) {
  if (!dictionaries || typeof dictionaries !== 'object' || Array.isArray(dictionaries)) return {}
  const patch = {}
  if (Array.isArray(dictionaries.categoryWords)) {
    patch.categoryWords = [...dictionaries.categoryWords]
  }
  if (dictionaries.codeWhitelist && typeof dictionaries.codeWhitelist === 'object') {
    patch.codeWhitelist = {
      include: [...(dictionaries.codeWhitelist.include || [])],
      exclude: [...(dictionaries.codeWhitelist.exclude || [])],
    }
  }
  if (Array.isArray(dictionaries.softwareWords)) {
    const globalWords = config.dictionaries?.softwareWords || []
    const seen = new Set(globalWords)
    patch.descriptionExcludeWords = dictionaries.softwareWords.filter((word) => !seen.has(word))
  }
  // peerWords / nonBusinessWords 在读取时是「本线有就用本线的，否则用全局的」。
  // 显式写回本线之后，这条线就不再跟随全局表——这正是发布一版所表达的意思：
  // 词表在这一刻定住了，要改就再发一版。
  if (Array.isArray(dictionaries.peerWords)) patch.peerWords = [...dictionaries.peerWords]
  if (Array.isArray(dictionaries.nonBusinessWords)) patch.nonBusinessWords = [...dictionaries.nonBusinessWords]
  return patch
}

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)

  // 评分卡保存：接到 configEditor 上，由它校验、持久化并让 Loader 重新应用。
  // 不自己写 cordis.patch.yml——那是用户的文件，还存着别人的行和注释。
  //
  // 词典与评分卡分两处写：评分卡在 `productLines[line].scorecard` 里，词典在
  // `productLines[line]` 顶层（`categoryWords`、`codeWhitelist` 等）。两者不在同一层
  // 是因为词典不属于打分引擎的输入契约，它管的是采集与匹配口径。
  const saveScorecard = async ({ productLine, scorecard, dictionaries }) => {
    const editor = ctx.get?.('configEditor')
    const entry = ctx.fiber?.entry
    if (!editor || typeof editor.edit !== 'function' || !entry) {
      throw new Error('当前 profile 不支持保存配置（缺少 configEditor 或 entry）')
    }
    const dictPatch = lineDictionaryPatch(config, dictionaries)
    await editor.edit(entry, (current) => {
      const next = { ...(current || {}) }
      const lines = { ...(next.productLines || {}) }
      lines[productLine] = { ...(lines[productLine] || {}), scorecard, ...dictPatch }
      next.productLines = lines
      return next
    })
  }

  // 产品线切换要写回配置文件，理由同评分卡：不自己改 cordis.patch.yml。
  const saveActiveProductLine = async ({ productLine }) => {
    const editor = ctx.get?.('configEditor')
    const entry = ctx.fiber?.entry
    if (!editor || typeof editor.edit !== 'function' || !entry) {
      throw new Error('当前 profile 不支持保存配置（缺少 configEditor 或 entry）')
    }
    await editor.edit(entry, (current) => ({ ...(current || {}), activeProductLine: productLine }))
  }

  const service = new TradeLeadService(config, { saveScorecard, saveActiveProductLine })

  // 任务记录只活在这个进程里，重启即消失。落盘的话会留下一批永远 running 的记录，
  // 前端轮不到结果，还得再设计一套超时清理。任务是界面上的临时状态。
  const jobs = new JobRegistry()

  // 哪些操作走后台：以 lib/operations.js 的声明为准，不在 Host 里再抄一遍。
  const asyncOperations = new Map(
    buildOperations({}).operations
      .filter((operation) => operation.async === true)
      .map((operation) => [operation.endpoint, operation.title]),
  )
  // 批量补全不走操作台：它是线索池上对着勾选的账户点的动作，不是一条通用表单。
  // 但执行体在 heavyRunners 里，这里补一条声明，否则 /jobs 会以「不支持」拒掉它。
  asyncOperations.set('/bulk-enrich', '批量补全客户信息')

  // 耗时操作的执行体。同步路由与后台任务共用这一份，避免两处逻辑走散。
  // 键是操作台里的 endpoint，值接收请求体、返回要回给前端的字段（不含 ok:true）。
  const heavyRunners = {
    '/clean': async (body) => ({
      report: await service.cleanBatch(body.batchId, { dryRun: Boolean(body.dryRun) }),
    }),
    '/score': async (body) => ({ summary: await service.scoreBatch(body.batchId) }),
    '/import-rows': async (body) => ({
      report: await service.importRows(body.batchId, body.rows || []),
    }),
    // 文件解析放在 service 里而不是这里：解析和落盘要能被 Agent 工具复用同一份。
    '/import-file': async (body) => {
      const file = body.file || {}
      return await service.importFile(body.batchId, {
        filename: file.filename,
        contentBase64: file.contentBase64,
      })
    },
    '/production': async (body) => {
      if (!body.accountId) {
        const error = new Error('缺少 accountId')
        error.status = 400
        throw error
      }
      const result = await service.verifyProduction(body.accountId, {
        url: body.url,
        maxPages: body.maxPages,
        timeoutMs: body.timeoutMs,
        dryRun: body.dryRun !== false,
      })
      // 核验会改 productionVerified 与 entityNature，两个字段都进评分。
      // 面板上手动核验完期待立刻看到分层变化，所以写盘后重算一次。
      if (result.dryRun !== true && result.written && (result.written.productionVerified === true
        || result.written.entityNature)) {
        result.summary = await service.scoreBatch()
      }
      return { result }
    },
    // 批量补全：一家做完再做下一家，六个动作串行。前端按 progress 显示到第几家、
    // 正在跑哪一步。某个动作失败不中断这一批，失败原因逐家记在 results 里。
    '/bulk-enrich': async (body, report) => {
      const ids = Array.isArray(body.accountIds) ? body.accountIds : []
      if (ids.length === 0) {
        const error = new Error('缺少 accountIds')
        error.status = 400
        throw error
      }
      return await service.enrichAccounts(ids, {
        report,
        qhsToken: body.qhsToken,
        qhsCountry: body.qhsCountry,
        maxPages: body.maxPages,
        timeoutMs: body.timeoutMs,
        maxEmails: body.maxEmails,
        gapMs: body.gapMs,
        emailTimeoutMs: body.emailTimeoutMs,
        serpHtml: body.serpHtml,
      })
    },
  }

  ctx.logger?.info?.(`trade-lead: 已加载，产品线 ${config.activeProductLine}`)

  // 作业说明注入：每轮组装系统提示时按当前会话反查绑定的批次，拼成一段上下文。
  //
  // 用注入而不是硬依赖：systemPrompt 是宿主服务，缺失时（比如跑测试的纯 Node 环境）
  // 插件其余功能要照常可用，只是没有这段提示。
  //
  // 顺序 130 排在子代理委派（120）之后、harness 源码（200）之前：作业说明属于
  // 本次会话的工作上下文，要贴着工作目录、沙箱这些会话级事实，又不该插到仓库说明中间。
  // 没绑定批次时返回空串，空文本在宿主那边会被直接跳过，不会给无关会话加噪音。
  //
  // 提示组装是同步的，而 store 的读取是异步的，所以反查走内存副本（batchOfSessionSync）。
  // 这里先把库读进内存，否则第一条消息来的时候 peek() 还是空的，会误判成未绑定。
  void service.state().catch((error) => {
    ctx.logger?.warn?.(`trade-lead: 预读 state 失败，作业说明暂不可用：${error.message}`)
  })
  ctx.inject(['systemPrompt'], (sub) => {
    // 注入回调拿到的子 context 一定带 systemPrompt；这里仍然取一次再判空，
    // 是为了让「宿主没给这个服务」的情形退化成不注入，而不是在 apply 里抛掉整个插件。
    const prompt = typeof sub.get === 'function' ? sub.get('systemPrompt') : sub.systemPrompt
    if (!prompt || typeof prompt.context !== 'function') {
      ctx.logger?.warn?.('trade-lead: 宿主没有 systemPrompt 服务，作业说明不再注入')
      return
    }
    sub.effect(() => prompt.context({
      name: 'trade-lead:brief',
      order: 130,
      // 文本里没有 {{变量}}：批次名和产品线名都可能带花括号，插值会把它们吃掉。
      interpolate: false,
      text: ({ session, agent }) => {
        const sessionId = agent?.session?.id ?? session?.id
        if (!sessionId) return ''
        const batch = service.batchOfSessionSync(sessionId)
        if (!batch) return ''
        return buildBrief(batch, { config })
      },
    }), 'trade-lead: 批次作业说明')
  })

  const handle = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname.slice(ROUTE_PREFIX.length) || '/'
    const method = req.method || 'GET'

    // 来源校验不在这里做。路由注册时声明了 auth: 'required'，宿主 webServer
    // 在进 handler 之前就完成 Host/Origin 栅栏与凭证校验，拒掉时连本函数都不会被调用。
    // 原来那半段自己查 connection.requestRejection 的代码是失效的：0.4.0 已移除该 API，
    // 判断永远不成立，等于没校验；补 fail-closed 又会让面板的写操作全部 401。
    // 交给宿主既严于自己写的那段，也没有时序依赖。

    try {
      if (method === 'GET' && path === '/overview') {
        const batchId = url.searchParams.get('batchId') || undefined
        const [batches, dashboard, kpi] = await Promise.all([
          service.listBatches(),
          service.dashboard(batchId),
          service.kpi(batchId),
        ])
        json(res, 200, {
          ok: true,
          config: {
            activeProductLine: config.activeProductLine,
            targets: config.targets,
            staleness: config.staleness,
          },
          batches,
          dashboard,
          kpi,
        })
        return
      }

      if (method === 'GET' && path === '/product-lines') {
        json(res, 200, { ok: true, ...(await service.productLineCards()) })
        return
      }

      if (method === 'GET' && path === '/contact-quality') {
        const id = url.searchParams.get('id')
        if (!id) {
          json(res, 400, { ok: false, error: '缺少 id' })
          return
        }
        json(res, 200, { ok: true, ...(await service.contactQuality(id)) })
        return
      }

      if (method === 'GET' && path === '/channels') {
        json(res, 200, { ok: true, ...service.contactChannels() })
        return
      }

      if (method === 'GET' && path === '/scorecard-draft') {
        const line = url.searchParams.get('line')
        if (!line) {
          json(res, 400, { ok: false, error: '缺少 line' })
          return
        }
        json(res, 200, { ok: true, draft: await service.getScorecardDraft(line) })
        return
      }

      if (method === 'POST' && path === '/scorecard-preview') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await service.previewScorecard(body.productLine, body.patch || {})) })
        return
      }

      if (method === 'POST' && path === '/scorecard-save') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await service.saveScorecard(body.productLine, body.patch || {})) })
        return
      }

      if (method === 'GET' && path === '/profile-versions') {
        const line = url.searchParams.get('line') || undefined
        json(res, 200, { ok: true, ...(await service.listProfileVersions(line)) })
        return
      }

      if (method === 'POST' && path === '/profile-version-publish') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await service.publishProfileVersion(body.productLine, body.versionId)) })
        return
      }

      if (method === 'POST' && path === '/profile-version-retire') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await service.retireProfileVersion(body.productLine, body.versionId, body.reason)) })
        return
      }

      if (method === 'POST' && path === '/profile-version-rollback') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await service.rollbackProfileVersion(body.productLine, body.versionId)) })
        return
      }

      if (method === 'GET' && path === '/rules') {
        const category = url.searchParams.get('category') || undefined
        json(res, 200, { ok: true, ...(await service.rulebook({ category })) })
        return
      }

      if (method === 'GET' && path === '/crawl') {
        const id = url.searchParams.get('batchId')
        if (!id) {
          json(res, 400, { ok: false, error: '缺少 batchId' })
          return
        }
        json(res, 200, { ok: true, ...(await service.crawlStatus(id)) })
        return
      }

      if (method === 'POST' && path === '/crawl-plan') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await service.createCrawlPlan(body.batchId, body)) })
        return
      }

      if (method === 'POST' && path === '/crawl-probe') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await service.recordProbe(body.batchId, body.windowId, body)) })
        return
      }

      if (method === 'POST' && path === '/crawl-page') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await service.recordCrawlPage(body.batchId, body.windowId, body)) })
        return
      }

      if (method === 'GET' && path === '/domain-review') {
        const batchId = url.searchParams.get('batchId') || undefined
        json(res, 200, { ok: true, ...(await service.domainReview(batchId)) })
        return
      }

      if (method === 'POST' && path === '/confirm-domain') {
        const body = await readBody(req)
        if (!body.accountId) {
          json(res, 400, { ok: false, error: '缺少 accountId' })
          return
        }
        const result = await service.confirmDomain(body.accountId, {
          domain: body.domain,
          verdict: body.verdict,
          reason: body.reason,
        })
        // 域名会进评分（可及维度的那半分 + 置信度覆盖项），确认完要立刻重算。
        // 只算受影响的那一家时顺带跑全库：scoreBatch 本来就是整库遍历，
        // 按批算只会多写一遍，分层统计还得另取。
        if (result.written && result.written.domain) {
          result.summary = await service.scoreBatch()
        }
        json(res, 200, { ok: true, result })
        return
      }

      if (method === 'GET' && path === '/scorecard') {
        const batchId = url.searchParams.get('batchId') || undefined
        json(res, 200, { ok: true, ...(await service.scorecard(batchId)) })
        return
      }

      if (method === 'GET' && path === '/account') {
        const id = url.searchParams.get('id')
        if (!id) {
          json(res, 400, { ok: false, error: '缺少 id' })
          return
        }
        json(res, 200, { ok: true, ...(await service.accountDetail(id)) })
        return
      }

      if (method === 'POST' && path === '/batch') {
        const body = await readBody(req)
        json(res, 200, { ok: true, batch: await service.createBatch(body) })
        return
      }

      if (method === 'POST' && path === '/import-rows') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await heavyRunners['/import-rows'](body)) })
        return
      }

      if (method === 'POST' && path === '/import-file') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await heavyRunners['/import-file'](body)) })
        return
      }

      if (method === 'POST' && path === '/score') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await heavyRunners['/score'](body)) })
        return
      }

      if (method === 'POST' && path === '/clean') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await heavyRunners['/clean'](body)) })
        return
      }

      if (method === 'POST' && path === '/stage') {
        const body = await readBody(req)
        const result = await service.advanceStage(body.accountId, body.to, body)
        json(res, 200, { ok: true, result })
        return
      }

      // 客户开发状态：与 /stage 分开两条路由。阶段机有前进/后退/排除的规则要守，
      // 开发状态只是给客户打个跟进标记，混进 stage 会让两套语义互相污染。
      // 只读 accountIds：清单里声明的就是这一个字段，允许传单个字符串当「一家」。
      if (method === 'POST' && path === '/dev-status') {
        const body = await readBody(req)
        const ids = Array.isArray(body.accountIds) ? body.accountIds : [body.accountIds]
        json(res, 200, { ok: true, result: await service.setDevStatus(ids, body.status) })
        return
      }

      if (method === 'POST' && path === '/contact') {
        const body = await readBody(req)
        json(res, 200, { ok: true, contact: await service.upsertContact(body) })
        return
      }

      if (method === 'POST' && path === '/verify') {
        const body = await readBody(req)
        json(res, 200, {
          ok: true,
          email: await service.updateEmailVerification(body.contactId, body.address, body.status),
        })
        return
      }

      if (method === 'POST' && path === '/touch') {
        const body = await readBody(req)
        json(res, 200, { ok: true, touch: await service.recordTouch(body) })
        return
      }

      if (method === 'POST' && path === '/send-results') {
        const body = await readBody(req)
        json(res, 200, { ok: true, report: await service.importSendResults(body.rows || []) })
        return
      }

      if (method === 'POST' && path === '/production') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await heavyRunners['/production'](body)) })
        return
      }

      if (method === 'POST' && path === '/bulk-enrich') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await heavyRunners['/bulk-enrich'](body)) })
        return
      }

      if (method === 'GET' && path === '/operations') {
        const context = await service.operationContext()
        json(res, 200, { ok: true, ...buildOperations(context) })
        return
      }

      if (method === 'POST' && path === '/active-product-line') {
        const body = await readBody(req)
        json(res, 200, { ok: true, ...(await service.setActiveProductLine(body.productLine)) })
        return
      }

      // 启动后台任务：立刻返回任务快照，执行体在下一轮微任务才开始跑。
      // body.body 才是要交给操作执行体的请求体，外层 body 只用来指定 endpoint。
      if (method === 'POST' && path === '/jobs') {
        const body = await readBody(req)
        const endpoint = body.endpoint
        if (typeof endpoint !== 'string' || !asyncOperations.has(endpoint)) {
          const shown = typeof endpoint === 'string' && endpoint.trim() ? endpoint : '空'
          json(res, 400, { ok: false, error: `不支持后台执行的操作：${shown}` })
          return
        }
        // 声明里有、执行体里没有：两处走散了，报错而不是静默失败。
        if (typeof heavyRunners[endpoint] !== 'function') {
          json(res, 500, {
            ok: false,
            error: `操作 ${endpoint} 声明为后台执行，但 Host 缺少对应的执行体`,
          })
          return
        }
        const job = jobs.start(asyncOperations.get(endpoint), async (report) => {
          report({ endpoint })
          // report 要往下传：批量补全会按「第几家、哪一步」回报进度，
          // 只给前端一个 endpoint 名，进度条就永远停在 0。
          return heavyRunners[endpoint](body.body || {}, report)
        })
        json(res, 200, { ok: true, job })
        return
      }

      // 查任务：带 id 查单个，不带 id 列最新的一批并给出未结束数量。
      if (method === 'GET' && path === '/jobs') {
        const id = url.searchParams.get('id')
        if (id) {
          const job = jobs.get(id)
          if (!job) {
            json(res, 404, { ok: false, error: `任务不存在：${id}` })
            return
          }
          json(res, 200, { ok: true, job })
          return
        }
        const limitRaw = Number(url.searchParams.get('limit'))
        json(res, 200, {
          ok: true,
          jobs: jobs.list({ limit: Number.isInteger(limitRaw) && limitRaw > 0 ? limitRaw : undefined }),
          running: jobs.runningCount(),
        })
        return
      }

      if (method === 'POST' && path === '/batch-archive') {
        const body = await readBody(req)
        if (!body.batchId) {
          json(res, 400, { ok: false, error: '缺少 batchId' })
          return
        }
        json(res, 200, { ok: true, result: await service.archiveBatch(body.batchId, body.note) })
        return
      }

      if (method === 'POST' && path === '/batch-unarchive') {
        const body = await readBody(req)
        if (!body.batchId) {
          json(res, 400, { ok: false, error: '缺少 batchId' })
          return
        }
        json(res, 200, { ok: true, result: await service.unarchiveBatch(body.batchId) })
        return
      }

      // 会话绑定：面板点「绑定到当前会话」时写，Agent 侧也走同一份 service。
      if (method === 'POST' && path === '/batch-bind-session') {
        const body = await readBody(req)
        if (!body.batchId) {
          json(res, 400, { ok: false, error: '缺少 batchId' })
          return
        }
        if (!body.sessionId) {
          json(res, 400, { ok: false, error: '缺少 sessionId' })
          return
        }
        json(res, 200, {
          ok: true,
          result: await service.bindSessionToBatch(body.batchId, body.sessionId),
        })
        return
      }

      if (method === 'POST' && path === '/batch-unbind-session') {
        const body = await readBody(req)
        if (!body.batchId) {
          json(res, 400, { ok: false, error: '缺少 batchId' })
          return
        }
        json(res, 200, { ok: true, result: await service.unbindSession(body.batchId) })
        return
      }

      // 反查：面板要显示「这条会话属于哪个批次」，Agent 也要用它回答「当前在哪个批次」。
      // 查不到不是错误，回 batch:null，前端据此显示未绑定。
      if (method === 'GET' && path === '/batch-by-session') {
        const sessionId = url.searchParams.get('sessionId')
        if (!sessionId) {
          json(res, 400, { ok: false, error: '缺少 sessionId' })
          return
        }
        json(res, 200, { ok: true, batch: await service.batchOfSession(sessionId) })
        return
      }

      // 作业说明全文：面板的「作业说明」按钮要原样展示模型每轮看到的那段文字，
      // 所以这里必须复用同一份 buildBrief，不能在客户端另写一遍。
      if (method === 'GET' && path === '/brief') {
        const batchId = url.searchParams.get('batchId')
        if (!batchId) {
          json(res, 400, { ok: false, error: '缺少 batchId' })
          return
        }
        const batch = await service.batchSummary(batchId)
        if (!batch) {
          json(res, 404, { ok: false, error: `批次不存在：${batchId}` })
          return
        }
        json(res, 200, { ok: true, text: buildBrief(batch, { config }) })
        return
      }

      json(res, 404, { ok: false, error: `未知接口：${method} ${path}` })
    } catch (error) {
      json(res, error.status || 500, { ok: false, error: error.message })
    }
  }

  // auth: 'required' 是宿主 webServer 的默认值，写明是为了让「校验在哪」一眼可见：
  // 请求进 handle 之前已由宿主完成 Host/Origin 栅栏与凭证校验，未通过的回 401 纯文本，
  // 不会走到这里的 JSON 错误分支。
  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: handle, auth: 'required' }),
    'trade-lead: /trade-lead 路由',
  )

  // Agent 工具：与面板走同一套 service 方法
  ctx.inject(['tools'], (sub) => {
    sub.effect(() => {
      const disposers = buildToolDefinitions(service)
        .map((definition) => {
          try {
            return sub.tools.register(definition)
          } catch (error) {
            sub.logger?.warn?.(`trade-lead: 注册工具 ${definition.name} 失败：${error.message}`)
            return null
          }
        })
        .filter(Boolean)

      return () => {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            // 卸载期忽略
          }
        }
      }
    }, 'trade-lead: Agent 工具')
  })
}

export { DEFAULT_SCORING }
