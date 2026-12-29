# dsh-trade-lead

外贸客户开发全流程插件：批次采集 → 账户清洗 → 画像打分 → 关键人深挖 → 邮箱验证 → 入池营销池，并在左侧栏提供一个可看的流水线面板。

## 面板在哪

左侧栏「外贸客户开发」图标。四个页签：

| 页签 | 内容 |
|---|---|
| 流水线看板 | S1–S6 各阶段数量、平均停留天数、停滞数；每条账户的所在阶段、停留天数、画像分、层级、人名/角色邮箱数；指标与目标告警 |
| 画像评分卡 | A/B/C/D 四池分栏，按画像分排序，可点进账户看逐项得分与依据；多条产品线时按线分组统计 |
| 关键人档案 | 按职能标签分区（拍板管钱 / 采购经办 / 技术把关 / 使用部门 / 前台窗口 / 未打标签），另标已确认与待确认的拍板人；每人显示可信度档位与能否发信两个标签、所有已找到的通道（邮箱、电话、WhatsApp、Zalo、Telegram、LINE、KakaoTalk、微信、LinkedIn）；每个邮箱带类型（人名/角色/公司/全收）与验证状态；带证据链与阶段历史 |
| 操作台 | 16 条写操作按 `lib/operations.js` 的清单渲染成表单，分 5 组。导入原始行、从 Excel/CSV 导入、清洗、打分分层、生产属性核验五条走后台任务，卡片上显示任务号与进度 |

顶栏三个下拉：产品线（切换写回 profile 配置，不重打分）、批次筛选（过滤归档批次）、自动刷新间隔（关闭 / 5 / 10 / 30 / 60 秒，操作在跑或确认框开着时挂起）。

## 数据模型

四层：`Batch → Account → Contact → Touch`，外加 `StageLog` 记阶段流水。

- **Account** 主键是**公司域名**（无域名时用归一化名称），不是公司名——公司名重复率高。
- **Contact** 用三根独立的轴描述，不用单个「角色」字段：

| 轴 | 字段 | 取值 |
|---|---|---|
| 职能标签 | `functionTags` | `decision` 拍板管钱 / `purchasing` 采购经办 / `technical` 技术把关 / `user_dept` 使用部门 / `company_window` 前台窗口，可多选 |
| 关系 | `relationship` | `champion` 内线 / `blocker` 阻力 / `neutral` 未表态 / `untouched` 未接触 |
| 决策权 | `isDecisionMaker` | `true` / `false` / `null` |

决策权是三态不是布尔：判错成 `false` 会把真实决策人永久漏掉，判错成 `null` 只是多问一句，代价不对称。

账户级汇总 `hasDecisionMaker`（有人被确认能拍板）与 `decisionMakerPending`（有人可能拍板但没确认）。两者都假才是真缺口。

- **Touch** 只记录，不发送。本版本不含自动发信与送达追踪。

## 联系人可信度

每人给两个独立结论，不是一个数字：

| 结论 | 字段 | 回答 |
|---|---|---|
| 可信度分数 | `quality.score` | 这条数据值不值得跟 |
| 能否发信 | `quality.emailReady` | 今天能不能发开发信 |
| 能否触达 | `quality.reachReady` | 有没有任何一条通道能联系上 |

```
tag = tagVerifiedBy 或 roleVerifiedBy 为 human ? 1 : (tagConfidence ?? 0.3)
      （tag < 0.85 且 isDecisionMaker === true 且 decisionMakerVerifiedBy === 'human' 时托底到 0.85）
单通道强度 = 通道价值 × 渠道可信度 × 验证修正
reach = min(1, 最强 + 次强×0.15 + 第三×0.08)
completeness = 0.5×有名字 + 0.5×有职位
score = round(tag × reach × completeness × 100)
```

通道价值（`REACH_CHANNELS`）：人名邮箱 1.00 / 岗位邮箱 0.85 / 公司邮箱 0.70 / WhatsApp 0.70 / 电话 0.65 / LinkedIn 私信 0.60 / Zalo·LINE·Telegram·KakaoTalk 0.55 / 微信 0.50。

渠道可信度（`CONTACT_CHANNELS`）：工商登记库 0.95 / 官网 0.90 / LinkedIn 个人页 0.90 / 展会名录 0.75 / LinkedIn 公司员工列表 0.75 / 反查接口 0.60 / 谷歌定向检索 0.55 / 格式推测 0.25。

验证是否决位，不是乘数：命中 `hard_bounce` 或 `smtp_invalid` 的通道直接剔除，`soft_bounce` 记 0.5，其余记 1。catch-all 不降权——样本里 catch-all 退信 4.0%，低于非 catch-all 的 8.3%。

`emailReady` 只认 `smtp_valid` / `mx_ok` / `catchall` 三种验证状态。分数高不等于能发：官网直读未验证的人名邮箱 81 分发不了，无姓名只有岗位邮箱 mx_ok 的 23 分反而能发。`quality.reason` 写明卡在哪一步；缺邮箱时说「缺邮箱，可通过 WhatsApp 触达」，不说「不可达」。

账户级 `contactQuality.ready` 要求「有确认拍板人且该人 `emailReady`」。`missingEmail` 单独标「有拍板人但缺邮箱」。汇总里 `emailReadyCount` 与 `reachReadyCount` 分开计。

`phones` 接受两种形状：字符串数组（channel 记为 `unknown`），或 `{value, channel, verifiedAt}` 对象数组。后者让号码按真实来源渠道计权。

完整公式推导与 17 个校准场景见仓库根目录 `25-联系人评分与渠道识别改造.md`。

## 评分

七道硬门槛，任一不过即进 D 池：

`G1 主体可识别` `G2 品类对味` `G3 编码在白名单内` `G4 非同行/原厂` `G5 非投资物流地产档口` `G6 非软件载体` `G7 有生产属性`

其中 G7 是唯一不能自动判定的，用「已核 / 待核」两态；待核的账户最高只能到 B 池。

### 四层判定顺序

| 顺序 | 条件 | 结果 |
|---|---|---|
| 1 | 命中任一硬门槛 | D |
| 2 | 总分 < C 阈值 | D |
| 3 | C ≤ 总分 < B | C 观察 |
| 4 | 总分 ≥ A 且双门槛都过且生产属性已核 | A |
| 5 | 总分 ≥ A 但双门槛任一不过，或生产属性未核 | B |
| 6 | B ≤ 总分 < A | B 复核 |

顺序不能换。命中硬门槛的意思是「这家不是客户」，不是「这家分低」；顺序反了，一个分数 80 但品类不对的公司会进 B 池。

D 池不等于已排除。标 D 只表示不投入深挖，要排除得人工走 `advanceStage` 并写原因。

### 三条产品线的权重

| 产品线 | 维度 | A/B/C 阈值 | 双门槛 |
|---|---|---|---|
| SATA-SSD | 采购对味强度 30 + 规模与活跃度 25 + 主体性质 20 + 产品结构匹配度 15 + 数据可及性 10 | 75 / 60 / 45 | 品类 ≥20 且 角色 ≥16 |
| RDIMM | 层级匹配 25 + 采购对味强度 20 + 规模与活跃度 20 + 主体性质 15 + 供应商结构 10 + 数据可及性 10 | 75 / 60 / 45 | 品类 ≥13 且 角色 ≥12 |
| eMMC | 型号对味强度 40 + 规模与活跃度 20 + 主体性质 15 + 供应商结构 15 + 数据可及性 10 | 70 / 60 / 45 | 品类 ≥27 且 角色 ≥12 |

双门槛防的是加权补偿：总分可以把某一项短板补回来，但品类不对味时规模再大也不该进 A。阈值与权重是拍的，校准记录在 `08-待校准清单.md`。

### 维度三态与覆盖率

每个维度除了 `score` / `max` 还返回两个标记：

- `known`：这条结论是不是测出来的。缺数据时的中性分标 `false`，不参与覆盖率。
- `basisKey`：`measured` / `partial` / `unknown_neutral`。`partial` 表示只靠一半材料（例如规模有进口额但缺供应商数）。

由此得到两个独立指标：

| 指标 | 算法 | 回答什么 |
|---|---|---|
| `coverage` | 已评估维度的权重合计 / 全部维度权重合计 | 这个分有几成靠真材料 |
| `normalizedScore` | 已评估维度的得分 / 已评估维度的满分 × 100 | 只看有材料的那几项，表现如何 |

`coverage` 的分母是**权重**不是维度个数：5 个维度里 3 个有据可查，覆盖率不一定是 60%。`normalizedScore` 的分子只累加已评估维度的分——用总分（含未评估维度的中性分）会算出超过 100。

**分层仍用原始总分，不切到 `normalizedScore`。** 归一化分对缺材料的账户天然偏高，拿它分层等于把「我们没查到」奖励成「这家很匹配」。两个指标都只作展示。

`coverage` 为 `null` 表示这一版之前打的账户还没算过，不等于 0%。

### 置信度

第三根独立轴是**置信度**（0–100），低于阈值标「未核，不得直接联系」。

它按 claim（结论项）算，不按证据条数：海关交易记录 30、官网身份 25、生产属性 20、联系方式 15、人名与社交 10。每条 claim 取它内部最强的一条证据为主线，同 claim 的第二个、第三个**独立来源**各加 0.15 / 0.10，封顶 1。没有证据的 claim 才用账户字段兜底，强度固定 0.5。

旧口径 `strong × 25 + weak × 10` 的问题是把「采到几条」当成「证实了几件事」。同一份官网抓八次能顶到 100，看着证据充分，实际只有一个来源。收得越勤的账户越可信，正好反了。新口径下同一采集会话翻三页，置信度与单页完全相同。

「独立来源」按主机名判定。采集引用形如 `huisi://session/jubf/pages/3/size/30/at/2026-12-16`，按会话截断归桶：页码、页大小、采集日期说的是「第几页、哪天抓的」，不是另一个来源。

置信度口径变更时 `engineVersion` 换号（当前 `scoring-3`）。同一账户在 `scoring-2` 与 `scoring-3` 下的数不可比，`evaluatedWith` 里的口径号就是用来区分这件事的。

### 评估历史

每次打分给账户记一条 `{at, profileVersionId, engineVersion, score, scoreMax, coverage, tier, gates, dims}`，每账户保留最近 **5** 条。

与最后一条除 `at` 外完全相同时只更新时间、不追加：5 个名额被连续原样重算挤满，真正那次变化反而会被挤掉。历史只存结论，不存门槛的 `detail` 与维度的 `basis`——理由文案随规则改动而变，存全量会让同一结论出现两种写法。

## 编码用白名单，不用前缀黑名单

G3 用**精确到 8 位的白名单**匹配，不用 4 位前缀黑名单。原因：`8471` 这个前缀既包含该排除的 `847150`（单板电脑），又包含该保留的 `847170`（SSD 按存储单元申报的合法次码）。4 位粒度注定误杀，所以白名单数据源直接取产品编码台账的「当地编码」列，同时显式维护一张排除表承接噪声码。

## 配置

配置项在 `cordis.patch.yml` 的 `config` 里，分三类：

| 类别 | 例子 | 违反后果 |
|---|---|---|
| 业务规则 | 编码白名单、词典、阶段停滞阈值 | 改变结论或阻断 |
| 评分权重 | 五个维度权重、分层阈值、双门槛 | 改变分层 |
| 管理目标 | 人名邮箱占比 30%、硬退率 1.5% | **只告警，不阻断** |

管理目标不阻断是有意的：数据质量差时若阻断，整条链路会卡死，比没有目标更糟。

## Agent 工具

同一套 service 方法同时供面板和 Agent 调用，共 25 个：

| 分组 | 工具 |
|---|---|
| 批次 | `trade_lead_create_batch` `trade_lead_import_rows` `trade_lead_import_file` `trade_lead_clean` `trade_lead_score` `trade_lead_dashboard` |
| 采集 | `trade_lead_create_crawl_plan` `trade_lead_record_probe` `trade_lead_record_crawl_page` `trade_lead_crawl_status` |
| 评分 | `trade_lead_product_lines` `trade_lead_tune_scorecard` |
| 账户 | `trade_lead_account_detail` `trade_lead_advance_stage` `trade_lead_set_dev_status` |
| 联系人 | `trade_lead_upsert_contact` `trade_lead_contact_quality` `trade_lead_contact_channels` `trade_lead_verify_email` |
| 深挖 | `trade_lead_research_domain` `trade_lead_harvest_site` `trade_lead_harvest_qhs` `trade_lead_verify_account_emails` `trade_lead_verify_production` |
| 规则 | `trade_lead_rulebook` |

## 数据存在哪

`$DSH_HOME/trade-lead/state.json`，原子写（临时文件 + rename），带 mtime 重读判断与串行写队列。

## 本版本不做

- 自动发信（只记录触达）
- 送达 / 打开追踪（发信系统未就绪，只留导入通道）
- 慧思自动登录抓取（S1 已自动化跑通；抓不到时用 Excel/CSV 导入兜底）
- 多源瀑布富化的实际接入（只留 provider 接口）
- `.xls` 旧格式与 UTF-16 编码的表格（另存成 `.xlsx` 或 UTF-8 CSV 即可）
- 自动深挖（只做判定逻辑与渠道清单，抓取未实现）
