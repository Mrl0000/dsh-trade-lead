// Agent 工具定义：与面板走同一套 service 方法。
//
// 两个坑记在这里：
// 1. `output.schema` 必须是真实 JSON Schema。`{ type: 'json' }` 只是 `defineTool` 的作者侧
//    简写，直接交给 `ctx.tools.register` 会被 assertSupportedJsonSchema 拒绝，且注册失败
//    若被 try/catch 吞掉，工具就静默消失。
// 2. `@deepseek-ai/dsh-tools` 随 DSH 安装分发，从插件目录 `import('@deepseek-ai/dsh-tools')`
//    在 profile 里解析不到；这里不 import 它，自己构造 ToolDefinition（defineTool 只做参数
//    校验和 schema 改写，两者都可在此等价表达）。
import { buildBrief } from './brief.js'

const emailStatusEnum = [
  'unverified', 'mx_ok', 'smtp_valid', 'smtp_invalid',
  'catchall', 'timeout', 'hard_bounce', 'soft_bounce',
]
const textOutput = () => ({
  schema: {},
  render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
})

/**
 * @param {import('./service.js').TradeLeadService} service
 * @returns {Array<object>} 可直接传给 ctx.tools.register 的定义
 */
export function buildToolDefinitions(service) {
  return [
    {
      name: 'trade_lead_create_batch',
      description:
        'Create a lead-generation batch for one product line, country and HS code set. '
        + 'A batch is the unit every other trade lead tool works on. Returns the batch id. '
        + 'PROVENANCE: pass provenance once here (collection site, session id, capture time, page size) '
        + 'so every imported row can carry a replayable evidence source instead of an empty string. '
        + 'Without it, imported accounts are marked weak-evidence and their confidence stays low.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Batch display name.' },
          productLine: { type: 'string', description: 'Product line key, for example SATA-SSD.' },
          country: { type: 'string', description: 'Destination (buyer) country.' },
          hsCodes: {
            type: 'array',
            items: { type: 'string' },
            description: 'HS codes to collect, 8 digits each.',
          },
          windowFrom: { type: 'string', description: 'Collection window start date.' },
          windowTo: { type: 'string', description: 'Collection window end date.' },
          provenance: {
            type: 'object',
            description:
              'Where this batch\'s rows came from. site defaults to huisi. '
              + 'sessionId is the browser automation session id, capturedAt the ISO capture time, '
              + 'pageSize the page size in effect. Used to build each row\'s evidence source.',
            properties: {
              site: { type: 'string', description: 'Collection site key. Defaults to huisi.' },
              sessionId: { type: 'string', description: 'Automation session id.' },
              capturedAt: { type: 'string', description: 'ISO timestamp of the collection run.' },
              pageSize: { type: 'number', description: 'Page size in effect during collection.' },
            },
            additionalProperties: true,
          },
        },
      },
      output: textOutput(),
      execute: async (args) => service.createBatch(args || {}),
    },

    {
      name: 'trade_lead_bind_session',
      description:
        'Bind one batch to the Session it should be worked in, or unbind it. A bound Session receives the batch '
        + 'brief in its system prompt on every turn (batch id, product line, country, HS codes, window, account count, '
        + 'and the six-step order); an unbound one receives nothing. One Session serves exactly one batch: binding a '
        + 'Session that already belongs to another batch releases it from that one first, and the result reports which '
        + 'batch was released. Pass sessionId to bind; omit it or pass an empty string to unbind. If you do not know '
        + 'the Session id, ask the user to use the panel button, which binds the Session they are actually looking at.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Batch id.' },
          sessionId: {
            type: 'string',
            description: 'Session id to bind. Omit or pass an empty string to unbind the batch.',
          },
        },
        required: ['batchId'],
      },
      output: textOutput(),
      execute: async (args) => {
        const batchId = args?.batchId
        const sessionId = String(args?.sessionId || '').trim()
        if (!sessionId) {
          const result = await service.unbindSession(batchId)
          return { ...result, bound: false }
        }
        const result = await service.bindSessionToBatch(batchId, sessionId)
        return { ...result, bound: true }
      },
    },

    {
      name: 'trade_lead_batch_brief',
      description:
        'Read the brief a Session receives for one batch, or find out which batch a Session is bound to. '
        + 'Pass batchId for the full brief text; pass sessionId to resolve the binding. This is the same text the '
        + 'system prompt carries, so use it to answer "which batch am I in" and "what does this batch cover" without '
        + 'guessing. Read only.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Batch id to render the brief for.' },
          sessionId: { type: 'string', description: 'Session id to resolve the bound batch.' },
        },
      },
      output: textOutput(),
      execute: async (args) => {
        if (args?.sessionId) {
          const bound = await service.batchOfSession(args.sessionId)
          if (args?.batchId) return { bound, brief: null }
          return { sessionId: args.sessionId, bound }
        }
        const summary = await service.batchSummary(args?.batchId)
        if (!summary) throw new Error(`批次不存在：${args?.batchId}`)
        return { batch: summary, brief: buildBrief(summary, { config: service.config }) }
      },
    },

    {
      name: 'trade_lead_import_rows',
      description:
        'Import raw collected buyer rows into a batch. Rows merge into ONE account per company domain '
        + '(falling back to the normalized name), so repeated customs records become one company with '
        + 'aggregated shipment counts and both HS codes kept. Returns created/merged/duplicate counts and '
        + 'skipped rows. IDEMPOTENT: every row is fingerprinted (domain + HS code + fileRow/page + description '
        + 'digest), so importing the same rows twice does not double the shipment count; a row whose '
        + 'fingerprint is already stored is counted as duplicate and skipped whole. Pass fileRow (line number '
        + 'in the source table) when you have it, otherwise page: it is what lets several identical records '
        + 'of the same company stay several records instead of collapsing into one. '
        + 'PROVENANCE: each row\'s evidence.source is set from, in order, (1) the row\'s own sourceUrl, '
        + '(2) the batch provenance plus the row\'s page number, producing a replayable reference such as '
        + 'huisi://session/jubf/pages/3/size/30/at/2026-12-16, or (3) empty string marked weak. '
        + 'Set the batch provenance once via trade_lead_create_batch instead of repeating it per row, '
        + 'and pass page per row so the reference can point at the page the row came from.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Target batch id.' },
          rows: {
            type: 'array',
            description:
              'Raw rows. Fields: name (required), domain, website, country, hsCode, description, '
              + 'address, shipmentCount, daysSinceLastShipment, supplierCount, sourceUrl, '
              + 'page (page number this row came from, used to build the provenance reference), '
              + 'fileRow (line number of this row in the source table; preferred over page for the '
              + 'fingerprint because it distinguishes rows on the same page).',
            items: { type: 'object', additionalProperties: true },
          },
        },
        required: ['batchId', 'rows'],
      },
      output: textOutput(),
      execute: async (args) => service.importRows(args.batchId, args.rows || []),
    },

    {
      name: 'trade_lead_import_file',
      description:
        'Import buyer rows from a hand-exported spreadsheet (.csv, .tsv or .xlsx) into a batch. '
        + 'This is the fallback when scraping fails: read the file, base64-encode the bytes and pass '
        + 'them here; headers are matched against a built-in alias table (采购商名称, 采购商, Company Name, '
        + 'Buyer and similar), so a Chinese export works as-is. Rows merge into accounts by domain exactly '
        + 'like trade_lead_import_rows, fingerprint included: re-importing the same file does not double '
        + 'the shipment count. Returns the file summary, which columns were recognised, which were '
        + 'ignored, and the created/merged/duplicate counts. Size limit 5MB, which is about 50000 rows of CSV.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Target batch id.' },
          filename: {
            type: 'string',
            description: 'Original file name with its extension; the extension decides the parser.',
          },
          contentBase64: {
            type: 'string',
            description: 'Base64 of the raw file bytes. Do not decode to text yourself: xlsx is binary.',
          },
        },
        required: ['batchId', 'filename', 'contentBase64'],
      },
      output: textOutput(),
      execute: async (args) => service.importFile(args.batchId, {
        filename: args.filename,
        contentBase64: args.contentBase64,
      }),
    },

    {
      name: 'trade_lead_score',
      description:
        'Run fit scoring over a batch. Each account is scored with the scorecard of ITS OWN product line, so a '
        + 'batch of SSD accounts and a batch of RDIMM accounts get different gates and weights. Every product line '
        + 'has seven gates plus five weighted dimensions summing to 100; what the gates check differs by '
        + 'line (for example the sixth gate tests "not a software carrier" on SSD and "not a raw-component-only '
        + 'buyer" on memory modules). Each gate answers pass, fail or unknown: fail means the evidence proves the '
        + 'account does not qualify and lands it in tier D, while unknown means the material is missing (no HS '
        + 'code, no description) and is handled by the gate\'s unknownPolicy instead of being treated as '
        + 'disqualification. Sets tier A/B/C/D and records the basis of every gate and dimension. '
        + 'Returns tier counts overall and per product line, plus any accounts skipped for a missing scorecard.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Batch id; omit to score every account.' },
        },
      },
      output: textOutput(),
      execute: async (args) => service.scoreBatch(args?.batchId),
    },

    {
      name: 'trade_lead_clean',
      description:
        'Clean a batch (stage S2): mark accounts as excluded when they are anonymous placeholders, peers or '
        + 'original manufacturers, or freight forwarders / logistics / traders. Judgement uses the product line\'s '
        + 'own dictionaries, so the same company name can be kept on one line and excluded on another. '
        + 'Nothing is deleted: every exclusion writes excludedReason, excludedRule and a stage log, so it can be '
        + 'reviewed and reverted. Pass dryRun to preview the list without changing anything. '
        + 'Run this BEFORE scoring: an uncleaned batch inflates every count (company number, tier distribution, '
        + 'A-pool size) because placeholder rows look like real buyers.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Batch id.' },
          dryRun: { type: 'boolean', description: 'Preview the exclusions without writing them. Defaults to false.' },
        },
        required: ['batchId'],
      },
      output: textOutput(),
      execute: async (args) => service.cleanBatch(args.batchId, { dryRun: Boolean(args?.dryRun) }),
    },

    {
      name: 'trade_lead_product_lines',
      description:
        'List every configured product line with its scorecard: the gate ids, labels and rules, the weighted '
        + 'dimensions and their maxima, and the A/B tier thresholds. Use it to answer what changes when the same '
        + 'buyer is evaluated against a different product line, or to see which product lines still need a scorecard.',
      parameters: { type: 'object', properties: {} },
      output: textOutput(),
      execute: async () => service.productLineCards(),
    },

    {
      name: 'trade_lead_create_crawl_plan',
      description:
        'Create a collection plan for a batch: country (the importing country, which is the buyer country), HS codes and '
        + 'a MONTH range (yyyy-MM, not dates). The plan starts with one window covering the whole range. Use '
        + 'trade_lead_record_probe after reading the result page\'s total and last page to let the plugin decide whether '
        + 'to accept the window or split it. Huisi caps a single query at 10000 rows and truncates SILENTLY - the page '
        + 'shows no error, the 10001st row simply never appears, and the displayed total still shows the real number. '
        + 'Never treat "there are results" as "collected everything"; that decision belongs to this tool.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Batch id.' },
          country: { type: 'string', description: 'Importing country; defaults to the batch country.' },
          hsCodes: {
            type: 'array',
            items: { type: 'string' },
            description: 'HS codes; defaults to the batch codes.',
          },
          windowFrom: { type: 'string', description: 'Start month, yyyy-MM. Defaults to the batch windowFrom.' },
          windowTo: { type: 'string', description: 'End month, yyyy-MM. Defaults to the batch windowTo.' },
        },
        required: ['batchId'],
      },
      output: textOutput(),
      execute: async (args) => service.createCrawlPlan(args.batchId, args),
    },

    {
      name: 'trade_lead_record_probe',
      description:
        'Report what one window\'s result page showed, so the plugin can decide the next step. Give BOTH the displayed '
        + 'total ("共N条") and the pagination last page number whenever possible: the plugin cross-checks them and returns '
        + '"inconsistent" (stop and re-check) when they contradict, because choosing one to believe is how data gets lost. '
        + 'Returns action "accept" (window is under the cap), "split" (interval halved; probe the returned child windows '
        + 'next), "over-cap" (already a single month and still capped - you must split by HS code or record the truncation '
        + 'explicitly), or "stop" (readings are missing or contradictory - do not guess).',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Batch id.' },
          windowId: { type: 'string', description: 'Window id from the plan, for example W1.' },
          total: { type: 'number', description: 'Displayed total, the "共N条" number. The real digit count, no commas.' },
          lastPage: {
            type: 'number',
            description: 'Pagination last page number, read while the page size is 30 (must be 334 when capped).',
          },
          pageSize: { type: 'number', description: 'Current page size if it is not 30.' },
        },
        required: ['batchId', 'windowId'],
      },
      output: textOutput(),
      execute: async (args) => service.recordProbe(args.batchId, args.windowId, args),
    },

    {
      name: 'trade_lead_record_crawl_page',
      description:
        'Report one page of collected rows so the plugin can verify the page turn really happened and advance the resume '
        + 'cursor. Paging on this site fails SILENTLY: the page has several pagination widgets and only the last is real, so '
        + 'clicking a naive next button hits a hidden disabled one, returns success, and leaves the page unchanged - you then '
        + 're-collect the same rows. Pass the page rows and the UI page number; the plugin checks three criteria (first row '
        + 'serial number must equal pageSize x page - (pageSize-1), row fingerprint must differ from the previous page, UI page '
        + 'number must equal the requested page) and refuses to advance when any fails.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Batch id.' },
          windowId: { type: 'string', description: 'Window id.' },
          page: { type: 'number', description: 'Page number just collected.' },
          rows: {
            type: 'array',
            description: 'The rows collected on this page, used for the fingerprint and first-serial check.',
            items: { type: 'array' },
          },
          rowsImported: { type: 'number', description: 'Rows written to storage; defaults to rows.length.' },
          uiPageNumber: { type: 'number', description: 'Page number read back from the jump box input.' },
          pageSize: { type: 'number', description: 'Page size in effect; defaults to 30.' },
        },
        required: ['batchId', 'windowId', 'page'],
      },
      output: textOutput(),
      execute: async (args) => service.recordCrawlPage(args.batchId, args.windowId, args),
    },

    {
      name: 'trade_lead_rulebook',
      description:
        'Read the operating rules learned from previous collection rounds, each tagged with WHY it exists. '
        + 'Categories: site-behavior (Huisi itself behaves this way and will only change if the site is redesigned), '
        + 'business (our own definition), tool-workaround (a constraint that existed because the agent tooling of the time '
        + 'was weaker - these may be obsolete now), environment (login, session, version limits). '
        + 'Each rule carries obsoleteIf, a concrete test that would prove it can be dropped, and a suspect flag. '
        + 'Use this before a collection round, and use the suspect list to retire stale rules after a few rounds - '
        + 'never delete a rule just because it feels like ceremony; retire it only when its obsoleteIf test passes.',
      parameters: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: ['site-behavior', 'business', 'tool-workaround', 'environment'],
            description: 'Optional filter; omit to get every rule.',
          },
        },
      },
      output: textOutput(),
      execute: async (args) => service.rulebook(args || {}),
    },

    {
      name: 'trade_lead_crawl_status',      description:
        'Read the collection plan: window states, total reported vs imported, coverage, which windows were truncated, and '
        + 'the exact next window to probe with step-by-step operating instructions. Use it at the start of every collection '
        + 'round and after a session loss to find out where to resume. Coverage below 1 means the batch is not fully '
        + 'collected, regardless of how complete the table looks.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Batch id.' },
        },
        required: ['batchId'],
      },
      output: textOutput(),
      execute: async (args) => service.crawlStatus(args.batchId),
    },

    {
      name: 'trade_lead_tune_scorecard',
      description:
        'Versioned scorecard tuning for one product line. A scorecard change is not live when saved: "save" '
        + 'writes it as a draft version, so existing scores and tiers stay exactly as they are. "publish" makes a '
        + 'draft the active version, mirrors it into the profile config and rescores that line, stamping every '
        + 'account with evaluatedWith={profileVersionId, engineVersion, at} so a score can always be traced back '
        + 'to the weights that produced it. The previously active version is retired in the same step and records '
        + 'supersededBy. "retire" takes a version out of service without rescoring: already-scored accounts keep '
        + 'pointing at it, and the line falls back to the scorecard in the profile config (no version id). '
        + '"list" shows all versions per line with status, thresholds and whether the line is on config fallback. '
        + '"rollback" republishes a past version by copying its snapshot into a fresh version, so the old record '
        + 'keeps its retirement date instead of coming back to life. '
        + '"preview" recomputes every scored account against a candidate WITHOUT saving and reports tier changes '
        + 'plus the base version it compared against. "draft" reads the active scorecard. Dimension maxima must '
        + 'sum to 100 and the A threshold must exceed B. Gate rules are not editable: changing what a gate checks '
        + 'is a product-logic change, not a tuning change. A gate\u2019s unknown policy IS tunable via gatePolicies, '
        + 'because it decides what happens when the evidence is missing rather than what the gate tests. '
        + 'The word lists behind the gates are tunable too, via dictionaries, and are snapshotted into the '
        + 'version with the weights for the same reason: categoryWords drives G2 and the code whitelist drives '
        + 'G3, so a change there changes tiers just as a weight change does.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['draft', 'preview', 'save', 'publish', 'retire', 'rollback', 'list'],
            description: 'draft reads active values, preview computes impact, save writes a draft version, '
              + 'publish activates a draft and rescores, retire deactivates a version, '
              + 'rollback re-publishes a past version as a new one, list shows versions.',
          },
          productLine: { type: 'string', description: 'Product line key, for example SATA-SSD.' },
          weights: {
            type: 'object',
            additionalProperties: true,
            description: 'Map of dimension key to new maximum, for example {"categoryStrength": 35, "scaleActivity": 20}.',
          },
          tierThresholds: {
            type: 'object',
            additionalProperties: true,
            description: 'Candidate thresholds, for example {"A": 75, "B": 50}.',
          },
          versionId: {
            type: 'string',
            description: 'Target version for publish, retire or rollback, for example SATA-SSD-v2. '
              + 'Only draft versions can be published; rollback accepts any version except the active one.',
          },
          reason: { type: 'string', description: 'Why the version is being retired.' },
          gatePolicies: {
            type: 'object',
            additionalProperties: true,
            description: 'Map of gate id to its unknown policy, for example {"G3": "require_evidence"}. '
              + 'Allowed values are require_evidence (an unknown verdict keeps the tier and only queues the '
              + 'account for evidence) and cap_tier (an unknown verdict caps the tier at B). Pass null to remove '
              + 'an explicit policy and fall back to the default, which is cap_tier. Only gates that can actually '
              + 'return unknown accept a policy, and the gate rule itself is never editable.',
          },
          dictionaries: {
            type: 'object',
            additionalProperties: true,
            description: 'Word lists for this product line. Editable keys: categoryWords, codeWhitelist '
              + '({include, exclude}), softwareWords, peerWords, nonBusinessWords. Word lists are string '
              + 'arrays; duplicates, blanks and surrounding spaces are cleaned up. categoryWords and '
              + 'codeWhitelist.include cannot be emptied, because that switches gates G2 and G3 off for the '
              + 'whole line and every account would read as evidence-missing. Codes that are not 8 digits '
              + 'produce a warning, not an error. Dictionaries are snapshotted into the version alongside the '
              + 'weights, since they decide G2 and G3 and therefore the tier: publishing a version with '
              + 'dictionaries pins that word list for the record.',
          },
        },
        required: ['action', 'productLine'],
      },
      output: textOutput(),
      execute: async (args) => {
        const patch = {
          ...(args.weights ? { weights: args.weights } : {}),
          ...(args.tierThresholds ? { tierThresholds: args.tierThresholds } : {}),
          ...(args.gatePolicies ? { gates: args.gatePolicies } : {}),
          ...(args.dictionaries ? { dictionaries: args.dictionaries } : {}),
        }
        if (args.action === 'draft') return service.getScorecardDraft(args.productLine)
        if (args.action === 'preview') return service.previewScorecard(args.productLine, patch)
        if (args.action === 'save') return service.saveScorecard(args.productLine, patch)
        if (args.action === 'publish') return service.publishProfileVersion(args.productLine, args.versionId)
        if (args.action === 'retire') {
          return service.retireProfileVersion(args.productLine, args.versionId, args.reason)
        }
        if (args.action === 'rollback') return service.rollbackProfileVersion(args.productLine, args.versionId)
        if (args.action === 'list') return service.listProfileVersions(args.productLine)
        throw new Error(`未知 action：${args.action}`)
      },
    },

    {
      name: 'trade_lead_advance_stage',
      description:
        'Move one account through the pipeline: S1 collect, S2 clean, S3 score, S4 deep research, S5 verify, '
        + 'S6 push to CRM. An account may advance one stage at a time, move backward, or be marked excluded; '
        + 'backward moves and exclusions must carry a reason. Every move is logged with its duration so the '
        + 'board can show time in stage and stale accounts.',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Account id.' },
          to: { type: 'string', description: 'Target stage S1..S6, or excluded. Omit to advance one stage.' },
          reason: { type: 'string', description: 'Required when moving backward or excluding.' },
        },
        required: ['accountId'],
      },
      output: textOutput(),
      execute: async (args) => service.advanceStage(args.accountId, args.to, args || {}),
    },

    {
      name: 'trade_lead_set_dev_status',
      description:
        'Set the customer development status on one or more accounts. This is the sales progress '
        + 'of the customer, independent of the pipeline stage: new (not started), working (in '
        + 'progress), awaiting_reply (mail sent, waiting), replied (customer replied). The pipeline '
        + 'stage says how far the DATA has been processed; this says how far the DEAL has been '
        + 'followed up. S6 in-pool is where development normally starts. Kept manual on purpose: '
        + 'the plugin does not send mail, so touch records are too late and too sparse to drive '
        + 'this field, and an automatic derivation would overwrite a human correction the next day. '
        + 'Pass several ids to change them in one write; the call is all-or-nothing, so one unknown '
        + 'id aborts the whole batch instead of leaving it half changed. Repeating the current status '
        + 'is reported as unchanged and does not bump the timestamp.',
      parameters: {
        type: 'object',
        properties: {
          accountIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Accounts to update. One entry is fine.',
          },
          status: {
            type: 'string',
            enum: ['new', 'working', 'awaiting_reply', 'replied'],
            description: 'Target development status.',
          },
        },
        required: ['accountIds', 'status'],
      },
      output: textOutput(),
      execute: async (args) => service.setDevStatus(args.accountIds, args.status),
    },

    {
      name: 'trade_lead_upsert_contact',
      description:
        'Add or update one decision maker for an account. A person carries multiple function tags at once '
        + '(decision, purchasing, technical, user_dept, company_window) derived from the job title by a '
        + 'function rule that also returns a confidence and the derivation basis; pass functionTags to '
        + 'override. "Assistant purchasing manager" gets purchasing, not company_window; "assistant to the '
        + 'managing director" gets company_window; a staff-level technical title gets technical. Being the '
        + 'decision maker is a separate three-state field: true means confirmed to decide, false means '
        + 'confirmed not to decide, null means undecidable, which keeps the account on the research list '
        + 'instead of silently closing it. When the title is a purchasing role and the company size is '
        + 'unknown the field stays null, so pass isDecisionMaker explicitly once a human has confirmed it. '
        + 'relationship (champion, blocker, neutral, untouched) is independent of function. Every email '
        + 'records its type (personal, role, company, unknown) classified from the local part, its '
        + 'verification status, and the channel it came from. A person keeps two separate conclusions: '
        + 'a trust score (0-100) computed as tag confidence times reach times completeness, and emailReady, '
        + 'whether the mail can be sent at all. Pass every contact route you found, not just email: '
        + 'phones, whatsapp, zalo, telegram, line, kakao, wechat, linkedin. Each route counts as a separate '
        + 'reach channel, so a person found only on WhatsApp is not treated as unreachable. A hard-bounced '
        + 'or SMTP-invalid email is dropped from the channel set instead of being scored. sourceUrl becomes '
        + 'part of the evidence chain.',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Owning account id.' },
          name: { type: 'string', description: 'Person name; omit when only a role mailbox is known.' },
          title: { type: 'string', description: 'Raw job title text.' },
          department: { type: 'string', description: 'Known department, used when the title alone is ambiguous.' },
          functionTags: {
            type: 'array',
            items: {
              type: 'string',
              enum: ['decision', 'purchasing', 'technical', 'user_dept', 'company_window'],
            },
            description:
              'Override the function tags derived from the title. A person can hold several at once, '
              + 'for example an assistant purchasing manager is both purchasing and a company window.',
          },
          tagBasis: {
            type: 'string',
            description: 'Why these tags were assigned, when overriding functionTags by hand.',
          },
          tagVerifiedBy: {
            type: 'string',
            enum: ['human'],
            description: 'Set when a human confirmed the function tags; raises tag confidence to full weight.',
          },
          isDecisionMaker: {
            type: 'boolean',
            description:
              'Three-state decision-maker flag. true = confirmed to decide, false = confirmed not to '
              + 'decide, omit = derive from tags and company size (which may leave it undecided).',
          },
          decisionMakerBasis: {
            type: 'string',
            description: 'Why this decision-maker judgement was made, when set by hand.',
          },
          relationship: {
            type: 'string',
            enum: ['champion', 'blocker', 'neutral', 'untouched'],
            description: 'Relationship status, independent of the function tags. Defaults to untouched.',
          },
          emails: {
            type: 'array',
            items: { type: 'string' },
            description: 'Email addresses; type is classified from each local part.',
          },
          channel: {
            type: 'string',
            description:
              'Where this contact came from: registry, official_site, linkedin_person, linkedin_company, '
              + 'trade_show, enrichment_api, google_search, pattern_guess. Drives the source-trust factor. '
              + 'registry is the company registration database: it yields names and titles reliably but '
              + 'almost never email.',
          },
          phones: {
            type: 'array',
            items: {},
            description:
              'Phone numbers. A bare string is accepted, with the source channel recorded as unknown. When '
              + 'you know where the number came from, pass { value, channel } instead so the number is '
              + 'weighed by its real source trust.',
          },
          whatsapp: { type: 'string', description: 'WhatsApp number or handle.' },
          zalo: { type: 'string', description: 'Zalo id, phone number or profile URL.' },
          telegram: { type: 'string', description: 'Telegram handle or phone number.' },
          line: { type: 'string', description: 'LINE id.' },
          kakao: { type: 'string', description: 'KakaoTalk id.' },
          wechat: { type: 'string', description: 'WeChat id. Last-resort route for overseas buyers.' },
          linkedin: { type: 'string', description: 'LinkedIn profile URL; also makes LinkedIn direct message a reach channel.' },
          sourceUrl: { type: 'string', description: 'Where this person was found.' },
        },
        required: ['accountId'],
      },
      output: textOutput(),
      execute: async (args) => service.upsertContact(args || {}),
    },

    {
      name: 'trade_lead_contact_quality',
      description:
        'Read how trustworthy each contact of an account is. Returns one row per contact with its function '
        + 'tags, tag basis, decision-maker state and basis, relationship, the trust score and the factors '
        + 'behind it (tag confidence, strongest channel value, vetoed channel count, completeness, reach), '
        + 'each contact route actually found (email, phones, WhatsApp, Zalo, Telegram, LINE, KakaoTalk, '
        + 'WeChat, LinkedIn), each email with its type, verification state and source channel, the per-tag '
        + 'coverage counts, and whether the decision maker is confirmed or still pending. Two independent '
        + 'answers are given per contact: emailReady means the mail can be sent today, reachReady means the '
        + 'person can be contacted through some route at all. The account is ready only when a confirmed '
        + 'decision maker has emailReady true; missingEmail marks the case where a confirmed decision maker '
        + 'is reachable but has no sendable email. Remaining gaps are listed.',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Account id.' },
        },
        required: ['accountId'],
      },
      output: textOutput(),
      execute: async (args) => service.contactQuality(args.accountId),
    },

    {
      name: 'trade_lead_contact_channels',
      description:
        'List the contact-discovery channels with what each can yield, its trust level and its caveat, plus '
        + 'which channel is best for each function tag and the waterfall order to try them in. Use it to '
        + 'decide where to look next for one account instead of guessing.',
      parameters: { type: 'object', properties: {} },
      output: textOutput(),
      execute: async () => service.contactChannels(),
    },

    {
      name: 'trade_lead_verify_email',
      description:
        'Record a verification result for one email. Catch-all means the domain accepts everything and the '
        + 'address cannot be proven either way; it is NOT invalid and must not be deleted on that basis. '
        + 'timeout is not a failure either.',
      parameters: {
        type: 'object',
        properties: {
          contactId: { type: 'string', description: 'Contact id.' },
          address: { type: 'string', description: 'Email address.' },
          status: { type: 'string', enum: emailStatusEnum, description: 'Verification outcome.' },
        },
        required: ['contactId', 'address', 'status'],
      },
      output: textOutput(),
      execute: async (args) => service.updateEmailVerification(args.contactId, args.address, args.status),
    },

    {
      name: 'trade_lead_dashboard',
      description:
        'Read the pipeline board: per-stage counts, average days in stage, stale counts, and one row per account '
        + 'with tier, fit score and personal/role email counts. Also returns KPI metrics against management targets. '
        + 'Targets only warn; they never block. This plugin does not send mail, so touches arrive only through import.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Batch id; omit for every batch.' },
        },
      },
      output: textOutput(),
      execute: async (args) => {
        const [dashboard, kpi] = await Promise.all([
          service.dashboard(args?.batchId),
          service.kpi(args?.batchId),
        ])
        return { dashboard, kpi }
      },
    },

    {
      name: 'trade_lead_account_detail',
      description:
        'Read one account: the record, its contacts grouped by function tag plus the confirmed and pending '
        + 'decision makers, recorded touches, and the stage '
        + 'history used to compute time in stage. Also returns coverage (how many scoring dimensions have '
        + 'evidence; null means never scored, not 0%) and evalHistory (at most 5 entries, oldest first, '
        + 'one per distinct scoring outcome with gates and dimensions but no reason text).',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Account id.' },
        },
        required: ['accountId'],
      },
      output: textOutput(),
      execute: async (args) => service.accountDetail(args.accountId),
    },

    {
      name: 'trade_lead_research_domain',
      description:
        'Resolve an account\'s real domain in four tiers: generate candidates (known email domains, the Huisi site, exact '
        + 'and feature-word Google hits, pattern guesses), fetch each candidate home page and judge identity. '
        + 'Only a confirmed verdict writes domain (which raises the fit score); likely writes website only; '
        + 'related_entity and none write nothing and stay in domainStatus for human review. '
        + 'Pass googleHits to supply search results yourself, since the plugin cannot read a Google SERP page.',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Account id.' },
          googleHits: {
            type: 'array',
            description: 'Search hits you collected: url is required, title and snippet help the identity check.',
            items: {
              type: 'object',
              properties: {
                url: { type: 'string', description: 'Result URL.' },
                title: { type: 'string', description: 'Result title.' },
                snippet: { type: 'string', description: 'Result snippet.' },
              },
              required: ['url'],
            },
          },
          emails: {
            type: 'array',
            items: { type: 'string' },
            description: 'Extra email addresses; their domains rank first as candidates.',
          },
          aliases: {
            type: 'array',
            items: { type: 'string' },
            description: 'Other names the company is known by, used to confirm a long single feature word.',
          },
          maxCandidates: { type: 'number', description: 'How many candidates to fetch; default 4.' },
          force: { type: 'boolean', description: 'Re-run even when the account already has a domain.' },
        },
        required: ['accountId'],
      },
      output: textOutput(),
      execute: async (args) => service.researchDomain(args.accountId, {
        googleHits: args.googleHits,
        emailDomains: args.emails,
        aliases: args.aliases,
        maxCandidates: args.maxCandidates,
        force: args.force === true,
      }),
    },

    {
      name: 'trade_lead_verify_account_emails',
      description:
        'Verify every email of one account by MX lookup and SMTP probe, and write the verdict back. '
        + 'A 5.7.x / Client host / blocked rejection means the sender is blocked, not that the address is bad, '
        + 'so it is recorded timeout. A domain that accepts a random nonexistent address is recorded catchall. '
        + 'Invalid addresses are marked smtp_invalid with deadAt and never deleted. Already-sendable addresses are '
        + 'skipped unless force is set. One SMTP port 25 connection per address; keep maxEmails modest.',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Account id.' },
          maxEmails: { type: 'number', description: 'How many addresses to probe this run; default 50.' },
          gapMs: { type: 'number', description: 'Pause between probes in ms; default 1200.' },
          fromAddress: { type: 'string', description: 'MAIL FROM address to use.' },
          heloName: { type: 'string', description: 'EHLO name to present.' },
          timeoutMs: { type: 'number', description: 'Per-probe timeout in ms; default 15000.' },
          force: { type: 'boolean', description: 'Re-probe addresses that already have a usable verdict.' },
          dryRun: { type: 'boolean', description: 'Probe but do not write the results.' },
        },
        required: ['accountId'],
      },
      output: textOutput(),
      execute: async (args) => service.verifyAccountEmails(args.accountId, {
        maxEmails: args.maxEmails,
        gapMs: args.gapMs,
        fromAddress: args.fromAddress,
        heloName: args.heloName,
        timeoutMs: args.timeoutMs,
        force: args.force === true,
        dryRun: args.dryRun === true,
      }),
    },

    {
      name: 'trade_lead_harvest_qhs',
      description:
        'Harvest contacts for one account from 环球搜 (HQS) and merge them into the contact table: LinkedIn people, '
        + 'official contact persons and internet emails. People are merged by name plus department, so the same name '
        + 'in two departments stays two people; a nameless mailbox is kept as a mailbox. Department is passed through, '
        + 'which is what drives the function tags. It also reads the company profile out of the same response: the '
        + 'official website (data.www, falling back to site.www) is written to account.website when that field is '
        + 'still empty, and never overwrites an existing value; it is written as website, not as domain, because one '
        + 'query is not enough evidence to confirm a domain. The site and aidata blocks come back in the result as '
        + 'read-only context. Needs the browser session token '
        + '(sessionStorage Admin-Token, valid about 12 hours); without it the call reports skipped instead of failing. '
        + 'Only people carrying the purchasing or decision tag are written by default: a single account can return '
        + 'hundreds of technical and sales rows, and the pool only mails purchasing and decision makers.',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Account id.' },
          token: { type: 'string', description: 'HQS bearer token from the logged-in browser session.' },
          country: { type: 'string', description: 'Country name as 环球搜 spells it; defaults to the account country.' },
          dryRun: { type: 'boolean', description: 'Return what would be written without writing it.' },
          onlyPool: {
            type: 'boolean',
            description: 'Write only people tagged purchasing or decision; defaults to true. Pass false to write everyone.',
          },
        },
        required: ['accountId', 'token'],
      },
      output: textOutput(),
      execute: async (args) => service.harvestFromQhs(args.accountId, {
        token: args.token,
        country: args.country,
        dryRun: args.dryRun === true,
        onlyPool: args.onlyPool !== false,
      }),
    },

    {
      name: 'trade_lead_harvest_site',
      description:
        'Harvest contacts from the account\'s own website: fetch the home page, extract emails, phones, WhatsApp and '
        + 'social accounts, then follow the highest scoring contact pages (at most three, matching the per-company '
        + 'budget). Google result pages cannot be fetched from here, so pass serpHtml (a SERP page you captured in a '
        + 'browser) to also harvest what it contains: mailboxes printed in the snippets, and the own-domain pages it '
        + 'points at (at most two). Only results on the account\'s own domain are used, because "\\"@domain\\"" also '
        + 'returns same-named companies and directories. Pages sharing a mailbox or phone collapse into one contact '
        + 'record, keyed by that mailbox, so a repeat run updates instead of duplicating. The returned serp object '
        + 'reports emails (mailboxes taken from the snippets), picked (pages followed), and rootDuplicate (own-domain '
        + 'hits that only give the site root and are already covered by the home page fetch). Each page entry carries '
        + 'extractorReport: per channel (emails, phones, whatsapp, zalo, telegram, line, kakao, wechat, viber) a count '
        + 'and one of four states, found / missed (the page carries that channel\'s account form, such as a wa.me or '
        + 'zalo.me link, but nothing was extracted, which is an extractor gap) / mentioned (the page only names the '
        + 'service, as a tracker pixel, a CSS class or a button caption, with no account form, so there is nothing to '
        + 'extract) / absent (the page never mentions it). Use it to tell "this site has no WhatsApp" from "the '
        + 'extractor failed". The city field is set only when the page text names exactly one city for the '
        + 'account country; two cities or none leaves it empty and the account city is not touched. Viber is recorded '
        + 'on the contact but carries no weight in scoring.',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Account id.' },
          url: { type: 'string', description: 'Start URL; defaults to the account website or domain.' },
          serpHtml: { type: 'string', description: 'HTML of a Google result page to harvest snippet mailboxes and extra pages from.' },
          maxPages: { type: 'number', description: 'Contact pages to follow; default 3.' },
          dryRun: { type: 'boolean', description: 'Return what would be written without writing it.' },
        },
        required: ['accountId'],
      },
      output: textOutput(),
      execute: async (args) => service.harvestFromSite(args.accountId, {
        url: args.url,
        serpHtml: args.serpHtml,
        maxPages: args.maxPages,
        dryRun: args.dryRun === true,
      }),
    },

    {
      name: 'trade_lead_verify_production',
      description:
        'Judge the G7 production gate and the entity-nature dimension from the account\'s own website text. '
        + 'Fetches the home page, then at most three same-site pages picked by factory, production, capacity, '
        + 'certification and about path words, and counts three kinds of signals: production (factory, plant, '
        + 'manufacturing, production line, nha may, san xuat, 工厂, 产线), certification (ISO 9001, IATF 16949) and '
        + 'trade (trading, distributor, importer, thuong mai, phan phoi). A verdict of verified needs two different '
        + 'production words across two pages, or hard production evidence with no trade signal; rejected needs two '
        + 'trade words with no production and no certification; everything else, including a fetch failure, stays '
        + 'pending. Only verified writes productionVerified true. Rejected is recorded in productionCheck but never '
        + 'writes false, so a wrong call cannot permanently cap a real buyer below A. Entity nature terminal / '
        + 'channel_a / channel_b is written when judged; trader and unknown are recorded but not written. '
        + 'dryRun defaults to true: pass dryRun false to persist.',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Account id.' },
          url: { type: 'string', description: 'Start URL; defaults to the account website or domain.' },
          maxPages: { type: 'number', description: 'Same-site pages to follow after the home page; default 3.' },
          timeoutMs: { type: 'number', description: 'Per-page fetch timeout in ms.' },
          dryRun: { type: 'boolean', description: 'Judge but do not write; defaults to true.' },
        },
        required: ['accountId'],
      },
      output: textOutput(),
      execute: async (args) => service.verifyProduction(args.accountId, {
        url: args.url,
        maxPages: args.maxPages,
        timeoutMs: args.timeoutMs,
        dryRun: args.dryRun !== false,
      }),
    },

    {
      name: 'trade_lead_repair_contact_summary',
      description:
        'Recompute each account\'s contactSummary from the contacts actually stored, and report which accounts '
        + 'disagreed. The summary carries total, per-channel counts, emailReadyCount and reachReadyCount; scoring '
        + 'reads emailReadyCount / reachReadyCount to decide whether an account can be reached, so a summary that '
        + 'points at contacts which no longer exist silently distorts the tier. This repair touches derived fields '
        + 'only (contactSummary, tagCoverage, hasDecisionMaker, decisionMakerPending, tagCount): it does not change '
        + 'contacts, does not rescore, and does not move any tier. Run it once after a contact table rebuild; to '
        + 'reflect the corrected counts in scores, run trade_lead_score afterwards as a separate step. Pass '
        + 'accountIds to limit the repair, or omit it to check every account.',
      parameters: {
        type: 'object',
        properties: {
          accountIds: {
            type: 'array',
            items: { type: 'string' },
            description: 'Accounts to repair; omit to check every account.',
          },
        },
      },
      output: textOutput(),
      execute: async (args) => service.repairContactSummary(args.accountIds),
    },

    {
      name: 'trade_lead_write_profile_brief',
      description:
        'Write the business summary (what this company actually does) onto one account. This is the fallback '
        + 'path: harvest_site already stores a sentence lifted from the site itself (about section, meta '
        + 'description), and that version is not overwritten by a re-harvest. Use this tool when the extracted '
        + 'sentence is empty or unreadable and you have read enough pages to state the business in your own '
        + 'words. Keep it factual and short (about 200 characters): what the company sells or makes, which '
        + 'customers or channel it serves, anything that decides whether an SSD / memory module supplier fits. '
        + 'No marketing tone, no adjectives without evidence, no speculation about products the site does not '
        + 'mention. The text feeds the G2 category gate and the category-strength dimension, so a wrong '
        + 'summary moves the tier; write only what the pages support. Calling it again replaces the previous '
        + 'summary and returns the text it replaced.',
      parameters: {
        type: 'object',
        properties: {
          accountId: { type: 'string', description: 'Account id.' },
          text: { type: 'string', description: 'The business summary, about 200 characters.' },
          url: { type: 'string', description: 'Page the summary was read from, for the evidence chain.' },
        },
        required: ['accountId', 'text'],
      },
      output: textOutput(),
      execute: async (args) => service.writeProfileBrief({
        accountId: args.accountId,
        text: args.text,
        url: args.url,
      }),
    },

    {
      name: 'trade_lead_domain_review',
      description:
        'List the accounts whose domain could not be decided automatically and need a human to look. The list '
        + 'holds two kinds of rows, separated by the reviewKind field. reviewKind "verify": the machine found a '
        + 'candidate site but the evidence fell short of confirming it (verdict likely), or the site it found '
        + 'belongs to a related company rather than this buyer (related_entity). reviewKind "failure": no '
        + 'candidate was judged to be this company at all (verdict none). The two kinds call for different '
        + 'actions: on a verify row you confirm or reject a specific candidate, on a failure row you read what '
        + 'went wrong with each candidate and decide whether to try other candidates or run resolution again. '
        + 'Accounts already decided by hand (byHuman) and accounts with a confirmed domain are excluded. A '
        + 'human decision is still what closes a row: a failure row stays in the list exactly so a human can '
        + 'overrule the machine verdict of none. Each row carries the account name and country, the verdict and '
        + 'its basis, and every candidate that was fetched: domain, tier (1 is the most trustworthy), why it '
        + 'was proposed, its own verdict and basis, the page title, HTTP status, body length, and two flags - '
        + 'parked (a domain-for-sale page) and countryMismatch (the page points at a different country). On a '
        + 'failure row basis is no longer one blanket sentence but a summary built by classifying every '
        + 'candidate first and then counting: "3 candidates: 2 connection failures, 1 server rejection (HTTP '
        + '403)". basisCounts gives those counts per class, with keys dns_failed (the domain does not exist), '
        + 'dns_retry (name resolution failed temporarily, worth running again), network_failed, blocked, '
        + 'js_shell, content and other; it is an empty object when the data predates this field. Read only: '
        + 'this tool cannot confirm a domain. Confirming is what grants a domain the authority to enter '
        + 'scoring, so it stays a human action in the panel.',
      parameters: {
        type: 'object',
        properties: {
          batchId: { type: 'string', description: 'Limit to one batch; omit for every batch.' },
        },
      },
      output: textOutput(),
      execute: async (args) => service.domainReview(args.batchId),
    },
  ]
}
