// 操作台清单：把既有路由包装成声明式表单。
//
// 为什么清单放在 Host，不写死在前端：每条操作只是对一条既有路由的包装。新增能力时
// 在这里加一条声明，前端不改代码就能渲染出来。写死在 client.js 的话，每加一条操作
// 都要动前端，两边要同时发版，改错一处整个页签不可用。
//
// 为什么 optionsFrom 由 Host 解析：下拉选项来自 config 与 state，形状只有 Host 知道。
// 前端拿到的就是 [{value,label}]，不用再进 state 里挑数据。让前端自己挑，等于把 Host
// 的存储结构复制一份到前端，改一处两边必然走偏。
//
// 本文件是纯数据 + 纯函数：不读文件、不依赖 service。上下文由调用方传入，
// 所以可以脱离运行时单独测试。

export const OPERATION_GROUPS = [
  { id: 'batch', label: '批次' },
  { id: 'data', label: '数据' },
  { id: 'account', label: '账户' },
  { id: 'contact', label: '联系人' },
  { id: 'crawl', label: '采集' },
]

// 字段统一在这里造，保证每条操作的字段键齐。optionsFrom 只是登记来源，
// 具体数组由 buildOperations 用上下文填。
function makeField(type, key, label, extra = {}) {
  const field = {
    key,
    label,
    type,
    required: extra.required === true,
  }
  if (type === 'select') field.optionsFrom = String(extra.from || '')
  // 契约 2.2：checkbox 的默认值用 boolean，其余一律字符串。
  if (type === 'checkbox') {
    field.default = extra.default === true
  } else {
    field.default = extra.default === undefined || extra.default === null ? '' : String(extra.default)
  }
  field.placeholder = extra.placeholder || ''
  field.hint = extra.hint || ''
  field.min = extra.min ?? null
  field.max = extra.max ?? null
  return field
}

const text = (key, label, extra = {}) => makeField('text', key, label, extra)
const number = (key, label, extra = {}) => makeField('number', key, label, extra)
const checkbox = (key, label, extra = {}) => makeField('checkbox', key, label, extra)
const select = (key, label, extra = {}) => makeField('select', key, label, extra)
const list = (key, label, extra = {}) => makeField('list', key, label, extra)
const json = (key, label, extra = {}) => makeField('json', key, label, extra)
// 文件字段的值是 { filename, contentBase64 }，不是字符串。前端选完文件就地读成 base64，
// 表单状态里存的已经是能直接提交的请求体片段。
const file = (key, label, extra = {}) => makeField('file', key, label, extra)

// 批次下拉在五个操作里都要用，键和必填一致，单独收一个函数。
const batchSelect = () => select('batchId', '批次', { from: 'batches', required: true })

// async: true 的操作走后台任务：前端 POST /jobs 拿任务 id，再轮询 /jobs?id= 取结果。
// 为什么只给这几条：它们的耗时随数据量或网络增长（导入几百行、整批清洗、全部账户重算、
// 抓官网最多四页），同步请求会卡住界面且中途失败看不出做到哪一步。其余操作毫秒级返回，
// 包成任务只是多一次轮询往返。
const OPERATIONS = [
  // ---------- 批次 ----------
  {
    id: 'batch-create',
    title: '新建批次',
    group: 'batch',
    note: '只写批次记录，不导入行',
    method: 'POST',
    endpoint: '/batch',
    submit: 'fields',
    fields: [
      text('name', '批次名', { required: true, placeholder: '如 越南 SATA-SSD 买家 2024H1' }),
      select('productLine', '产品线', { from: 'productLines', required: true }),
      text('country', '国家', { placeholder: '目的国，如 Vietnam' }),
      list('hsCodes', 'HS 编码', { hint: '逗号或换行分隔，8 位' }),
      text('windowFrom', '采集窗口起', { placeholder: '如 2024-01' }),
      text('windowTo', '采集窗口止', { placeholder: '如 2024-06' }),
    ],
    confirm: null,
    result: { kind: 'object', key: 'batch' },
  },
  {
    id: 'batch-archive',
    title: '归档批次',
    group: 'batch',
    note: '只打归档时间戳，不动账户与统计',
    method: 'POST',
    endpoint: '/batch-archive',
    submit: 'fields',
    fields: [
      batchSelect(),
      text('note', '归档说明', { placeholder: '可选，写为什么归档' }),
    ],
    confirm: {
      title: '确认归档',
      hint: '归档后可随时恢复，账户与统计不受影响',
      requireReason: false,
      preview: null,
    },
    result: { kind: 'object', key: 'result' },
  },
  {
    id: 'batch-unarchive',
    title: '恢复批次',
    group: 'batch',
    note: '清掉归档时间戳，批次回到常规列表',
    method: 'POST',
    endpoint: '/batch-unarchive',
    submit: 'fields',
    fields: [
      select('batchId', '批次', { from: 'archivedBatches', required: true }),
    ],
    confirm: null,
    result: { kind: 'object', key: 'result' },
  },

  // ---------- 数据 ----------
  {
    id: 'import-rows',
    title: '导入原始行',
    group: 'data',
    note: '按域名去重合成账户，不改已有账户',
    method: 'POST',
    endpoint: '/import-rows',
    submit: 'fields',
    async: true,
    fields: [
      batchSelect(),
      json('rows', '原始行', { required: true, hint: 'JSON 数组，每行至少要有 name' }),
    ],
    confirm: null,
    result: { kind: 'json' },
  },
  {
    id: 'import-file',
    title: '从 Excel/CSV 导入',
    group: 'data',
    note: '手工导出的表格，表头自动认字段，同样按域名去重合成账户',
    method: 'POST',
    endpoint: '/import-file',
    submit: 'fields',
    async: true,
    fields: [
      batchSelect(),
      file('file', '表格文件', { required: true, hint: 'CSV / TSV / XLSX，最大 5MB；表头要有采购商名称' }),
    ],
    confirm: null,
    result: { kind: 'json' },
  },
  {
    id: 'clean',
    title: '清洗',
    group: 'data',
    note: '剔除同行、货代、匿名占位，打标记不删数据',
    method: 'POST',
    endpoint: '/clean',
    submit: 'fields',
    async: true,
    fields: [
      batchSelect(),
      checkbox('dryRun', '只预览不写入', { default: true }),
    ],
    confirm: {
      title: '确认清洗',
      hint: '清洗会给账户打排除标记，不删数据',
      requireReason: false,
      preview: {
        endpoint: '/clean',
        body: { batchId: '$batchId', dryRun: true },
        show: ['scanned', 'excluded', 'kept'],
        showPath: 'report',
      },
    },
    result: { kind: 'json' },
  },
  {
    id: 'score',
    title: '打分分层',
    group: 'data',
    note: '按账户所属产品线的评分卡算分',
    method: 'POST',
    endpoint: '/score',
    submit: 'fields',
    async: true,
    fields: [
      select('batchId', '批次', { from: 'batches', hint: '不选则对全部账户打分' }),
    ],
    confirm: null,
    result: { kind: 'json' },
  },

  // ---------- 账户 ----------
  {
    id: 'stage-advance',
    title: '推进阶段',
    group: 'account',
    note: '一次只走一阶，退回或排除必须写原因',
    method: 'POST',
    endpoint: '/stage',
    submit: 'fields',
    fields: [
      select('accountId', '账户', { from: 'accounts', required: true }),
      select('to', '目标阶段', { from: 'stages', hint: '不选则按默认下一阶段' }),
      text('reason', '原因', { placeholder: '退回或排除时填写' }),
    ],
    confirm: {
      title: '确认移动阶段',
      hint: '退回或排除必须写明原因',
      requireReason: true,
      preview: null,
    },
    result: { kind: 'json' },
  },
  {
    id: 'dev-status',
    title: '更新客户开发状态',
    group: 'account',
    note: '跟进进度，与流水线阶段无关',
    method: 'POST',
    endpoint: '/dev-status',
    submit: 'fields',
    fields: [
      list('accountIds', '账户 id', { required: true, hint: '逗号或换行分隔，可一次改多家' }),
      select('status', '开发状态', { from: 'devStatuses', required: true }),
    ],
    confirm: null,
    result: { kind: 'json' },
  },
  {
    id: 'production',
    title: '生产属性核验',
    group: 'account',
    note: '抓官网判 G7 与主体性质，默认只预览',
    method: 'POST',
    endpoint: '/production',
    submit: 'fields',
    async: true,
    fields: [
      select('accountId', '账户', { from: 'accounts', required: true }),
      text('url', '起始网址', { placeholder: '留空则用账户官网' }),
      number('maxPages', '跟进页数', { default: 3, min: 1, max: 6 }),
      number('timeoutMs', '单页超时（毫秒）', { placeholder: '留空用默认值', min: 1000 }),
      checkbox('dryRun', '只预览不写入', { default: true }),
    ],
    confirm: {
      title: '确认写入核验结果',
      hint: '非预览模式会写 productionVerified 与 entityNature，并重算全部分层',
      requireReason: false,
      preview: null,
    },
    result: { kind: 'json' },
  },

  {
    id: 'bulk-enrich',
    title: '批量补全客户信息',
    group: 'account',
    note: '逐家跑域名核验、官网收割、环球搜收割、邮箱验证、生产属性，最后统一重算分层',
    method: 'POST',
    endpoint: '/bulk-enrich',
    submit: 'fields',
    // 走后台任务的理由和别的操作不同：它不是「一次请求处理很多行」，而是
    // 「一家接一家跑六个动作」，二十家就是上百次网络请求，同步请求必然超时。
    async: true,
    fields: [
      list('accountIds', '账户 id', { required: true, hint: '逗号或换行分隔，按顺序逐家处理' }),
      text('qhsToken', '环球搜 token', { placeholder: '留空则跳过环球搜收割', hint: '浏览器 sessionStorage 里的 Admin-Token，约 12 小时失效' }),
      number('maxPages', '官网跟进页数', { default: 3, min: 1, max: 6 }),
      number('maxEmails', '每家验证邮箱数', { default: 20, min: 1, max: 200, hint: 'SMTP 探测逐条进行，数量越大越慢' }),
    ],
    confirm: {
      title: '确认批量补全',
      hint: '会写域名、联系人、简介、生产属性，并重算全部分层',
      requireReason: false,
      preview: null,
    },
    result: { kind: 'json' },
  },

  // ---------- 联系人 ----------
  {
    id: 'contact-upsert',
    title: '新增或更新联系人',
    group: 'contact',
    note: '直接提交完整联系人对象',
    method: 'POST',
    endpoint: '/contact',
    submit: 'raw',
    fields: [
      json('body', '请求体', { required: true, hint: 'accountId 必填，其余按联系人字段填' }),
    ],
    confirm: null,
    result: { kind: 'object', key: 'contact' },
  },
  {
    id: 'contact-verify',
    title: '记录邮箱验证结论',
    group: 'contact',
    note: '回填一条地址的验证状态，不改地址类型',
    method: 'POST',
    endpoint: '/verify',
    submit: 'fields',
    fields: [
      text('contactId', '联系人 id', { required: true }),
      text('address', '邮箱地址', { required: true }),
      select('status', '验证结论', { from: 'verifyStatuses', required: true }),
    ],
    confirm: null,
    result: { kind: 'object', key: 'email' },
  },
  {
    id: 'touch-record',
    title: '记录触达',
    group: 'contact',
    note: '只记一条触达，不发信',
    method: 'POST',
    endpoint: '/touch',
    submit: 'fields',
    fields: [
      select('accountId', '账户', { from: 'accounts', required: true }),
      text('contactId', '联系人 id', { placeholder: '可选' }),
      select('channel', '通道', { from: 'channels' }),
      number('sequenceStep', '序列步数', { default: 1, min: 1 }),
      select('deliveryStatus', '投递状态', { from: 'deliveryStatuses' }),
    ],
    confirm: null,
    result: { kind: 'object', key: 'touch' },
  },
  {
    id: 'send-results',
    title: '导入发信结果',
    group: 'contact',
    note: '外部系统导出的结果按行导入',
    method: 'POST',
    endpoint: '/send-results',
    submit: 'raw',
    fields: [
      json('body', '请求体', { required: true, hint: '形如 {"rows":[...]}' }),
    ],
    confirm: null,
    result: { kind: 'json' },
  },

  // ---------- 采集 ----------
  {
    id: 'crawl-plan',
    title: '建采集计划',
    group: 'crawl',
    note: '按月份区间建窗，留空则取批次上的值',
    method: 'POST',
    endpoint: '/crawl-plan',
    submit: 'fields',
    fields: [
      batchSelect(),
      text('country', '国家', { placeholder: '留空则用批次国家' }),
      list('hsCodes', 'HS 编码', { hint: '留空则用批次编码' }),
      text('windowFrom', '窗口起', { placeholder: 'yyyy-MM' }),
      text('windowTo', '窗口止', { placeholder: 'yyyy-MM' }),
    ],
    confirm: null,
    result: { kind: 'json' },
  },
  {
    id: 'crawl-probe',
    title: '记录窗口探测',
    group: 'crawl',
    note: '报总数与末页，由插件判断是否拆窗',
    method: 'POST',
    endpoint: '/crawl-probe',
    submit: 'fields',
    fields: [
      batchSelect(),
      text('windowId', '窗口 id', { required: true, placeholder: '如 W1' }),
      number('total', '显示总数', { required: true, min: 0, hint: '页面上的「共N条」' }),
      number('lastPage', '末页页码', { min: 0, hint: '每页 30 条时的末页' }),
    ],
    confirm: null,
    result: { kind: 'json' },
  },
  {
    id: 'crawl-page',
    title: '记录翻页',
    group: 'crawl',
    note: '三判据自证翻页，校验不过不推进游标',
    method: 'POST',
    endpoint: '/crawl-page',
    submit: 'fields',
    fields: [
      batchSelect(),
      text('windowId', '窗口 id', { required: true, placeholder: '如 W1' }),
      number('page', '页码', { required: true, min: 1 }),
      number('pageSize', '每页条数', { default: 30, min: 1 }),
      number('uiPageNumber', '界面页码', { min: 1, hint: '从跳页框读回' }),
      number('rowsImported', '已写入条数', { min: 0 }),
      json('rows', '本页行', { hint: 'JSON 数组，用于指纹与首行序号校验' }),
    ],
    confirm: null,
    result: { kind: 'json' },
  },
]

function resolveFields(fields, context) {
  return (fields || []).map((field) => {
    const from = field.optionsFrom
    const options = from && Array.isArray(context[from])
      ? context[from].map((item) => ({ value: item.value, label: item.label }))
      : []
    // 键序按契约 2.2，别随意调：前端按类型取值，不依赖顺序，但日志对比时稳定更好读。
    return {
      key: field.key,
      label: field.label,
      type: field.type,
      required: field.required === true,
      options,
      default: field.default,
      placeholder: field.placeholder || '',
      hint: field.hint || '',
      min: field.min ?? null,
      max: field.max ?? null,
    }
  })
}

function resolveConfirm(confirm) {
  if (!confirm) return null
  const preview = confirm.preview
  return {
    title: confirm.title || '',
    hint: confirm.hint || '',
    requireReason: confirm.requireReason === true,
    preview: preview
      ? {
        endpoint: preview.endpoint || '',
        // $batchId 这类占位原样留着，由前端用当前表单值替换。
        body: { ...(preview.body || {}) },
        show: [...(preview.show || [])],
        showPath: preview.showPath || '',
      }
      : null,
  }
}

/**
 * 把声明展开成前端可直接渲染的对象。
 *
 * @param {object} context operationContext() 的返回值，键为 optionsFrom 的取值
 * @returns {{groups: Array<{id: string, label: string}>, operations: object[]}}
 */
export function buildOperations(context = {}) {
  const groups = OPERATION_GROUPS.map((group) => ({ ...group }))
  const operations = OPERATIONS.map((operation) => ({
    id: operation.id,
    title: operation.title,
    group: operation.group,
    note: operation.note || '',
    method: operation.method,
    endpoint: operation.endpoint,
    submit: operation.submit,
    // 前端据此决定走「同步等结果」还是「提交后轮询 /jobs」。
    async: operation.async === true,
    fields: resolveFields(operation.fields, context || {}),
    confirm: resolveConfirm(operation.confirm),
    result: { ...operation.result },
  }))
  return { groups, operations }
}
