// 批次的作业说明：绑定会话的系统提示里那一段。
//
// 单独成文件而不是写进 tools.js 或 service.js，原因是它的读者是模型，
// 改动节奏跟工具描述、跟业务逻辑都不一样。提示词要调就改这一个文件。
//
// 固定段 + 动态段拼一起。固定段讲插件是什么、六步怎么走、几条硬规矩；
// 动态段讲当前会话绑的是哪个批次。没有绑定时不注入任何内容：
// 把这段文字塞进每一个无关会话，等于给所有对话加噪音。

/**
 * 固定段。新增或改名工具时同步改这里，否则模型会用不存在的工具名。
 * 篇幅控制在一屏以内：太长的提示词会挤掉真正的作业指令。
 */
export const BRIEF_FIXED = [
  '本会话绑定了外贸客户开发的一个批次。这个插件跑的是从海关提单数据找买家到进 CRM 的全流程，六步按顺序走。',
  '',
  'S1 采集：trade_lead_create_batch 建批次，trade_lead_create_crawl_plan 拆时间窗，',
  'trade_lead_crawl_status 看断点，trade_lead_record_probe 报总数与末页，trade_lead_record_crawl_page 报一页。',
  '站点单次查询上限一万行且静默截断，页面不会报错，必须逐窗探测再决定接不接受。',
  '',
  'S2 清洗：trade_lead_clean 剔掉占位公司、同行与原厂、货代与贸易商。',
  '清洗必须在打分之前。不清洗就打分，公司数、分层分布、A 池大小全部虚高。',
  '',
  'S3 打分：trade_lead_score 按产品线自己的评分卡算 tier A/B/C/D，七个门禁加五个加权维度。',
  '门禁 fail 直接落 D；unknown 按该门禁的策略处理，不当成证据不足就放行。',
  '',
  'S4 深挖：trade_lead_research_domain 定域名，trade_lead_harvest_site 收官网，',
  'trade_lead_harvest_qhs 收环球搜，trade_lead_verify_production 判生产属性，',
  'trade_lead_write_profile_brief 写业务简介。',
  '',
  'S5 验证：trade_lead_verify_account_emails 验邮箱，trade_lead_contact_quality 看还缺什么。',
  '',
  'S6 入池：trade_lead_advance_stage 推进阶段，trade_lead_set_dev_status 记客户开发进度。',
  '',
  '硬规矩：',
  '- 域名必须确认才能进打分。trade_lead_research_domain 只有 confirmed 才写 domain，likely 只写 website。',
  '- 层级由评分卡算，不手改。想改分层就改证据，不是改结论。',
  '- 域名归属确认与评分卡发布是人工动作，工具只能读，不能替人决定。',
  '- 数据在 ~/.dsh/trade-lead/state.json，面板读同一份，两边不要各算一套。',
  '',
  '做完一步回报改了什么、还剩哪些缺口。不要罗列工具名。',
].join('\n')

/** 产品线 key → 中文标签。取不到标签时直接用 key，不猜。 */
function lineLabel(config, key) {
  const lines = config?.productLines || {}
  return lines[key]?.label || key
}

/** 时间窗写成「2024-01 至 2024-06」，缺一头就写「2024-01 起」或「至 2024-06」。 */
function windowText(from, to) {
  if (from && to) return `${from} 至 ${to}`
  if (from) return `${from} 起`
  if (to) return `至 ${to}`
  return '未设置'
}

/**
 * 拼完整作业说明。
 *
 * @param batch - batchOfSession 或 listBatches 返回的批次；传 null 表示未绑定的预览。
 * @param options - `{ config, bound }`。config 用来翻产品线中文标签；
 *   bound 为 false 时正文照样成文，末尾注明这段文字当前不会被注入。
 * @returns 纯文本，未绑定时返回空串以外的预览文本。
 */
export function buildBrief(batch, options = {}) {
  const config = options.config
  const bound = options.bound !== false
  if (!batch) {
    return [
      BRIEF_FIXED,
      '',
      '当前批次',
      '- 本会话未绑定批次。绑定之后，上面这段文字才会进入本会话的系统提示。',
    ].join('\n')
  }
  const hs = Array.isArray(batch.hsCodes) && batch.hsCodes.length > 0
    ? batch.hsCodes.join('、')
    : '未设置'
  const count = Number.isFinite(Number(batch.accountCount)) ? Number(batch.accountCount) : 0
  const dynamic = [
    '当前批次',
    `- 批次：${batch.id} ${batch.name || ''}`.trimEnd(),
    `- 产品线：${lineLabel(config, batch.productLine)}`,
    `- 国家：${batch.country || '未设置'}`,
    `- HS 编码：${hs}`,
    `- 时间窗：${windowText(batch.windowFrom, batch.windowTo)}`,
    `- 账户：${count} 户${batch.archived ? '（已归档）' : ''}`,
  ]
  if (!bound) {
    dynamic.push('- 本批次还没有绑定会话。绑定之后，上面这段文字才会进入会话的系统提示。')
  }
  return [BRIEF_FIXED, '', ...dynamic].join('\n')
}
