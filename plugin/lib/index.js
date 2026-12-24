// dsh-trade-lead Host 半片：数据模型、阶段机、评分、RPC 路由、Agent 工具。
import { resolveConfig } from './config.js'
import { TradeLeadService } from './service.js'
import { buildToolDefinitions } from './tools.js'
import { buildOperations } from './operations.js'
import { DEFAULT_SCORING } from './scoring.js'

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

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)

  // 评分卡保存：接到 configEditor 上，由它校验、持久化并让 Loader 重新应用。
  // 不自己写 cordis.patch.yml——那是用户的文件，还存着别人的行和注释。
  const saveScorecard = async ({ productLine, scorecard }) => {
    const editor = ctx.get?.('configEditor')
    const entry = ctx.fiber?.entry
    if (!editor || typeof editor.edit !== 'function' || !entry) {
      throw new Error('当前 profile 不支持保存配置（缺少 configEditor 或 entry）')
    }
    await editor.edit(entry, (current) => {
      const next = { ...(current || {}) }
      const lines = { ...(next.productLines || {}) }
      lines[productLine] = { ...(lines[productLine] || {}), scorecard }
      next.productLines = lines
      return next
    })
  }

  const service = new TradeLeadService(config, { saveScorecard })
  ctx.logger?.info?.(`trade-lead: 已加载，产品线 ${config.activeProductLine}`)

  const handle = async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname.slice(ROUTE_PREFIX.length) || '/'
    const method = req.method || 'GET'

    // 来源校验：只接受本机同源页面调用
    const connection = ctx.get?.('connection')
    if (connection && typeof connection.requestRejection === 'function') {
      const rejection = connection.requestRejection({ headers: req.headers })
      if (rejection) {
        json(res, rejection, { ok: false, error: '未授权的来源' })
        return
      }
    }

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
        const report = await service.importRows(body.batchId, body.rows || [])
        json(res, 200, { ok: true, report })
        return
      }

      if (method === 'POST' && path === '/score') {
        const body = await readBody(req)
        const summary = await service.scoreBatch(body.batchId)
        json(res, 200, { ok: true, summary })
        return
      }

      if (method === 'POST' && path === '/clean') {
        const body = await readBody(req)
        const report = await service.cleanBatch(body.batchId, { dryRun: Boolean(body.dryRun) })
        json(res, 200, { ok: true, report })
        return
      }

      if (method === 'POST' && path === '/stage') {
        const body = await readBody(req)
        const result = await service.advanceStage(body.accountId, body.to, body)
        json(res, 200, { ok: true, result })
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
        if (!body.accountId) {
          json(res, 400, { ok: false, error: '缺少 accountId' })
          return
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
        json(res, 200, { ok: true, result })
        return
      }

      if (method === 'GET' && path === '/operations') {
        const context = await service.operationContext()
        json(res, 200, { ok: true, ...buildOperations(context) })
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

      json(res, 404, { ok: false, error: `未知接口：${method} ${path}` })
    } catch (error) {
      json(res, error.status || 500, { ok: false, error: error.message })
    }
  }

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: handle }),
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
