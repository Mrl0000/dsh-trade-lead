# D-面板 UX 评审：dsh-trade-lead「外贸客户开发」

- 评审对象：`D:\dsh工作区\外贸客户开发\plugin\`（重点 `lib/client.js`，参照 `lib/service.js`、`lib/scoring.js`、`lib/config.js`、`lib/model.js`、`README.md`、`lib/tools.js`、`scripts/seed.mjs`）
- 评审方式：**纯代码阅读 + 数据结构推断 + 种子数据实测**（读了 `C:\Users\Administrator\.dsh\trade-lead\state.json` 的 9 条账户/联系人/阶段日志），并用 DSH 安装包内实际存在的主题 token 清单（155 个 `--dsw-alias-*`）逐一核对了 color 引用。
- **本次无法完成的部分**：没有浏览器控制权，Client inspect（`Theme.listTokens` / `Slots.listSubTree`）两次超时，所以**实际渲染效果、深浅色对比度、slot entry 是否真的抛错、与「插件管理」页的实际密度对比，均无法从代码确定**，下文对这类结论都标注了「无法从代码确定」。
- 铁律遵守：除本报告外未修改任何文件。

---

## 0. 结论摘要

### 最严重 3 个问题

| # | 问题 | 位置 |
|---|---|---|
| S1 | **账户详情进得去、立刻被清空**——从看板/评分卡点账户，详情闪一帧就退回列表；请求失败则彻底卡死无法自救 | `client.js:425-444` + `:598-603` |
| S2 | **「刷新」按钮只刷新流水线看板**——停在画像评分卡或关键人档案时点刷新毫无反应；三个页签各拉各的、无加载态、无更新时间 | `client.js:590-596`、`:384-390`、`:430-444`、`:621` |
| S3 | **看板回答不了"谁卡住了/该先打谁"**——行序是录入顺序，无排序无筛选，停滞只靠 8% 透明背景，停滞阈值不可见，A/B/C 没有任何定义 | `client.js:333-358`、`:189`、`:402-420` |

### 值得改但不紧急 5 条
1. 阶段历史/触达时间直接切 ISO 字符串 → 显示 UTC，比本地时间少 8 小时（`client.js:557`、`:568`）。
2. 大量中文硬编码未走 locale：侧栏 label、KPI 告警、阶段堆名、门槛/维度名、`entityNature` 原始 key（`client.js:673`、`service.js:475,478`、`scoring.js` 全文、`client.js:165`）。
3. 「画像评分卡」在"账户未打分"时错误归因为"暂无数据，先去建批次"（`client.js:394` vs `service.js:509`）；关键人档案首次进入先闪一帧"暂无数据"（`client.js:449`）。
4. 无障碍/表格语义缺失：`tr` 带 onClick 但不是可聚焦元素、无 role、无键盘支持；表头无 `scope`（`client.js:345-349`、`:452-465`、`:550-558`）。
5. 死字段与原始 key 上屏：`nextAction`/`failReason` 有列定义和字段但全代码无写入点，永远是空；产品线显示 `SATA-SSD` 而非 label `SATA 固态硬盘`（`client.js:42-43`、`service.js:426-427`、`client.js:612`）。

### 确认没问题的方面
- **只用了 `--dsw-alias-*` token**：CSS 块内无 `#hex`、`rgba()`、`hsl()` 写死颜色；`client.js:543` 的内联色也是 `var(--dsw-alias-brand-primary)`。`icon.svg` 用了写死色，但图标属于 artwork，规范允许。
- **引用的 token 全部真实存在**：`bg-base` `bg-layer-1` `bg-layer-2` `border-l1` `border-l2` `label-primary` `label-secondary` `brand-primary` `state-success-primary` `state-warn-primary` `state-error-primary` `state-idle-primary` 均在安装包 token 清单中命中，不会被静默降级。
- **没有 require 任何 Harness Client 包**（`client.js:1-6` 只 require `react`），不会因 primitives 改版崩溃。
- **样式注入有清理**：`useStyles` 在 `useEffect` 里创建 `<style>` 并在 cleanup 移除（`client.js:239-249`）。
- **无定时器、无全局监听器**：全文件无 `setInterval`/`addEventListener`，不存在监听器/定时器泄漏。
- **Company 主键用域名**、合并逻辑、阶段机"前进一阶/后退/排除需 reason"、白名单精确到 8 位、置信度独立轴——数据层设计与 README 一致，没发现与文档矛盾之处。

---

## 1. 可发现性

### 1.1 首次打开：能看出"这是什么"，看不出"该干什么"（中）

- 位置：`client.js:605-608`（`tl-head`：标题 + `tl-sub`）。
- 现象：副标题是 `批次 → 账户 → 决策人 → 触达，全链路进度与画像分层`。四个术语（批次/账户/画像分层/触达）对"外贸业务负责人"不是自解释的；页面上再没有一句人话说明 A/B/C 是什么、`S1`–`S6` 分别代表什么。
- 为什么是问题：用户痛点 2 是"想改成精细化筛出少数客户"，而面板从头到尾没有一句话解释"A 池 = 现在就打"，用户必须自己反推出分层语义，甚至可能把 C 池当成"第三优先级的潜在客户"（实际是硬门槛淘汰）。
- 怎么改：在 `tl-sub` 之后加一行策略说明（不是术语翻译），例如"A 池先打（硬门槛全过且分数≥75）/ B 池补料后打 / C 池本轮不碰"；把 `S1..S6` 的六个中文 label（`model.js:7-15` 已有 `采集/清洗/打分/深挖/验证/入池`）显式出现在阶段卡片里，而不是只在看板表格里以文字出现。

### 1.2 三个页签没有顺序引导（轻）
- 位置：`client.js:623-630`。
- 现象：三个页签平铺，默认 `pipeline`（合理），但没有任何"先看看板→再看评分卡→再看档案"的路径暗示，也没有数字 badge（如"停滞 3"）。
- 怎么改：页签文案后接计数（`流水线看板 · 5 停滞`、`画像评分卡 · A 3`），成本极低但能把"该点哪个"变成"看数字"。

### 1.3 空状态引导指向 Agent，但没给可复制的指令（中）
- 位置：`client.js:23-24`（`empty` / `emptyHint`），只在 `:295`、`:394`、`:449` 使用。
- 现象：文案是"先用 Agent 工具建一个批次并导入采集数据，这里就会出现账户。"用户不知道要说什么、说什么话才会触发；而且**批次没建**和**批次建了但没数据**是两种完全不同的空，文案只有一种。
- 怎么改：空状态里直接给一段可复制的示例指令（"帮我建一个马来西亚 SATA SSD 的批次并导入这份表格"），并且区分三种空：无批次 / 有批次无账户 / 有批次有账户。

### 1.4 错误归因的空状态（中，重要）
- 位置：`client.js:394`：`if (data.total === 0) return h(Empty, { t: t('empty'), hint: t('emptyHint') })`。
- 现象：`service.js:509` 的 scorecard 只收 `a.fitDetail` 的账户。真实流程里 S1/S2 阶段账户尚未 `trade_lead_score`，于是"画像评分卡"显示"暂无数据 / 先用 Agent 工具建批次"——**可实际上已经建了批次、已经有 9 个账户，只是还没打分**。
- 为什么是问题：用户在错误的地方做错误的事（重复建批次），并把"没打分"误判成"插件坏了"。
- 怎么改：`ScoreTab` 的空状态按"未打分账户数"分支：若 `dashboard.total > 0` 而 `data.total === 0`，显示"已有 N 个账户尚未打分，让 Agent 执行 trade_lead_score 即可出现分池"。

### 1.5 关键人档案首次进入先闪一帧"暂无数据"（中）
- 位置：`client.js:425-433`（`accounts` 初值 `[]`）+ `:449` `if (accounts.length === 0) return h(Empty, ...)`。
- 现象：`accounts` 初始为空，`/overview` 还没回来时就走"空状态"分支，闪一下"暂无数据"再变成表格；`PeopleTab` 没有 `loading` 态。
- 怎么改：加 `const [accountsLoading, setAccountsLoading] = useState(true)`，未回来时渲染 `Empty(t('loading'))`。

### 1.6 侧栏入口（轻）
- 位置：`client.js:669-674`。label 写死 `DICT.zh.nav`（见 §5.3），`Icon` 走 `currentColor`、尺寸取 `owner?.size ?? 16`，这部分是正确做法。

---

## 2. 主流程完整性

### 2.1 【S1·最严重】点账户 → 详情立刻消失（阻断级）

**位置**：`client.js:425-444`（`PeopleTab` 的 effect）与 `client.js:598-603`（`openAccount`）。

```js
// :438-443
get(`/account?id=${...}`)
  .then((body) => { setDetail(body); onConsumeOpen() })   // onConsumeOpen → setOpenAccountId(null)
  .catch((e) => setError(e.message))
// :430-436
useEffect(() => {
  if (!openAccountId) {
    ...
    setDetail(null)        // ← 关键：清空 openAccountId 后必然执行到这里
    return
  }
  ...
}, [openAccountId, batchId, onConsumeOpen])
```

**现象（按代码推断的时序，确定会发生）**：
1. `openAccount('A00001')` → `setOpenAccountId('A00001')` + `setTab('people')`；
2. `PeopleTab` 拿到 `openAccountId` → 请求 `/account`；
3. **成功**：`setDetail(body)` 与 `onConsumeOpen()`（`setOpenAccountId(null)`）在同一个 promise 回调里，React 18 批处理成一次渲染 → 这一次渲染详情**能显示一帧**；
4. 紧接着 effect 依赖 `openAccountId` 由 `A00001` 变 `null` → effect 重跑 → 走 `!openAccountId` 分支 → **`setDetail(null)`**，并重新拉 `/overview`；
5. 界面退回「关键人档案」的账户列表。

结论：**"从看板点进账户看决策人"这个用户最常做的第 3 件事，在当前实现里做不到**，用户只会看到详情一闪。这也解释了为什么 `onConsumeOpen` 这个"消费一次性意图"的写法本身是错的：它把"意图"和"当前选中项"混成了同一个 state。

**失败路径更糟（死锁）**：
- 若 `/account` 失败，`setError` + **`onConsumeOpen()` 不会执行** → `openAccountId` 仍是 `A00001`；
- 渲染走 `:446` 的 `tl-err`，**没有重试按钮**（和看板错误有重试不同，`client.js:633-636`）；
- 用户再点**同一行**：`setOpenAccountId('A00001')` 值未变，React bail out，effect 依赖不变 → **不会重新请求**；
- 用户切页签再切回来：`PeopleTab` 重新挂载，`openAccountId` 仍是 `A00001` → 重新请求，这一次可能恢复；但只要请求持续失败，就只能换一个账户点。这是"看起来没反应"的典型死局。

**怎么改（具体要求到组件）**：
1. 拆开"意图"与"选中"：`PeopleTab` 用本地 `selectedId`，`openAccountId` 只作为一次性 intent。
   ```js
   const [selectedId, setSelectedId] = useState(openAccountId || null)
   useEffect(() => { if (openAccountId) { setSelectedId(openAccountId); onConsumeOpen() } }, [openAccountId])
   useEffect(() => { /* 依赖 selectedId + batchId 拉数据 */ }, [selectedId, batchId])
   ```
   这样 `onConsumeOpen()` 清空 intent 不再影响 `selectedId`，详情能停留。
2. **删掉 `:434` 的无条件 `setDetail(null)`**：只在用户点「返回列表」时清空（`:477` 已经做了）。
3. 详情错误态补重试：错误分支渲染 `tl-btn` 重试（重跑同一个 `selectedId`），与看板错误对齐。
4. 账户间切换加 `AbortController`（见 §6.3），避免快速点两行时旧响应覆盖新响应。

### 2.2 从看板点进"关键人档案"页签——跳转本身合理，但缺少"我换页签了"的解释（中）

- 位置：`client.js:598-601`（强制 `setTab('people')`）。
- 现象与判断：**跳转方向是对的**——你要看的是决策人，决策人只在档案页签里，跳到对应页签比开抽屉/弹窗更符合"信息架构"，这点不用改。真正的问题是：
  1. 页签高亮突然从"流水线看板"跳到"关键人档案"，而正文顶部没有任何"你正在看 X 公司"的上下文承接（`tl-detail-head` 里只有按钮 + 公司名，`:476-482`）；
  2. **「返回列表」语义误导**：`t('back')='返回列表'`，实际回到的是"关键人档案的账户列表"，不是原来的流水线看板（`:477`）。用户点"返回"期望回到看板，结果停在别的页签，会立刻迷路。
- 怎么改：把按钮文案改成明确的去向（`← 关键人列表`），并在 `tl-detail-head` 左侧加一个二级面包屑（`流水线看板 / Aurora Storage Solutions`）；或者保留"返回列表"但同时给一个"回到流水线看板"的次按钮。

### 2.3 三件常做的事分别要几步（计数）

| 用户的真实问题 | 当前路径 | 步数 | 多余的点击/摩擦 |
|---|---|---|---|
| 哪条客户卡住了 | 打开面板（默认看板）→ 目视扫描 9 行找"停滞"标签 | 1 步 + 视觉搜索 | 停滞卡只有计数不可点；表格**无排序无筛选**（`client.js:333-358`，行序 = `Object.values(state.accounts)` 录入顺序）；走几百行时等于逐行找 |
| 哪些客户值得先打 | 切到「画像评分卡」→ 看三池 | 2 步 | 池内不显示停滞天数/阶段中文（显示原始 `S4`，`:417`）；想交叉"高分层 + 已停滞"要来回切页签，没有一个视图能同时回答 |
| 某客户决策人挖到没有 | 看板点行 →（**当前被 S1 阻断**）→ 档案页 | 2 步（设计上） | 跳转后无上下文承接；「返回」去向错；档案页不显示"缺口"以外的下一步动作 |

**结论**：设计意图的三步（看板→评分卡→档案）是通的，但**没有一个"今天该打谁"的入口**。建议在看板顶部 `tl-cards` 区域之后加一行"待办式"入口（可点）：`A 池且已停滞 = 2 家 → 查看`、`A/B 池缺经济决策人 = 3 家 → 查看`，把"筛选"变成一次点击，而不是让用户在表格里自己拼。

### 2.4 没有筛选/排序（中，直接影响痛点 1）
- 位置：`client.js:333-358` 的表格，整个文件无 `<input>`、无 sort state。
- 怎么改：最小代价是给表头 `阶段/画像分/天数` 加点击排序（本地 `useMemo` 排序即可），并给「停滞」卡片加点击 → 只显示 stale 行。这不需要动 Host。

---

## 3. 反馈与状态

### 3.1 加载态：只有一行小字，没有形状（轻）
- 位置：`client.js:292`、`:393`。`h(Empty, { t: t('loading') })` → 复用空状态样式（`.tl-empty`，48px 上下 padding + 12px 灰字），**布局会跳动**：加载时是居中一行字，数据到达后变成顶部 4 张卡片 + 表格。
- 怎么改：区分 `.tl-loading`（左侧对齐、带骨架条）与 `.tl-empty`；或用 `--dsw-alias-bg-skeleton`（token 存在）画 3 条占位。

### 3.2 【S2·最严重】刷新按钮的作用域只覆盖当前页签

**位置**：`client.js:582`（`tick`）、`:590-596`（`load` 依赖 `[batchId, tick]`）、`:621`（刷新按钮 `setTick`）、对比 `:384-390`（`ScoreTab.load` 依赖 `[batchId]`）、`:430-444`（`PeopleTab` effect 依赖 `[openAccountId, batchId, onConsumeOpen]`）。

**现象**：`tick` 只进入父组件 `load()`（`/overview`）的依赖。`ScoreTab` 和 `PeopleTab` **完全不订阅 `tick`**。因此：
- 停在「画像评分卡」点刷新 → `/scorecard` 不重发 → **界面零变化，按钮看起来坏了**；
- 停在「关键人档案」点刷新 → 同上；
- 只有停在「流水线看板」时刷新才生效。

**为什么是问题**：用户的痛点 1 就是"进度看不见"，而唯一能让他确认"值变了没"的按钮，在两个最需要它的页签上无效。这是"信任归零"级别的问题——比缺失功能更糟。

**怎么改（具体）**：
1. 把 `tick` 传给两个子页签：`h(ScoreTab, { t, batchId, tick, onOpenAccount })`、`h(PeopleTab, { ..., tick })`，并把 `tick` 加进它们 effect 的依赖数组；
2. 或者更彻底：把 `/scorecard`、`/account` 也提升到 `Panel` 统一加载（一次 `Promise.all`），子页签只做展示——顺带解决 §3.4 的口径不一致；
3. 刷新时给按钮加 `disabled` + `aria-busy`，并在 `tl-bar` 显示"更新于 HH:mm:ss"。

### 3.3 刷新后看不出数据变了（中）
- 位置：整个 `tl-bar`（`:610-621`）没有任何时间戳、没有 loading、没有禁用态、没有 toast。
- 现象：数据没变时用户无法区分"刷新了但没变化"和"没刷新成功"。
- 怎么改：`setTick` 时置 `loading`，完成后写 `lastUpdated = new Date()`，在 `tl-bar` 渲染 `更新于 {HH:mm:ss}`。

### 3.4 三个页签拉三份数据，口径与时区不一致（中）
- `/overview`（看板）、`/scorecard`（评分卡）、`/account`（档案）各自请求，`batchId` 变化时三条请求并发且互不知情。
- 具体不一致：
  - 看板表格显示中文阶段名 `row.stageLabel`（`:352`），评分卡显示原始 key `account.stage` → **同一条账户在两张表里显示"深挖"和"S4"**（`:417`）；
  - 看板表格的邮箱数是 `contactSummary.personalEmailCount/roleEmailCount`（`:357-358`），档案页的卡片也是同一口径（`:485-486`），但档案页的"缺口"用的是 `grouped` 的角色分组（`:471-473`），与 `contactSummary.total` 不是同一口径——`contactSummary.total` 是**联系人数**（`service.js:304`），而页面上可能被读成"邮箱总数"。
- 怎么改：统一到 `Panel` 一次拉取；`scorecard` 返回 `stageLabel`（在 `service.js:506-518` 里补 `STAGE_INFO[account.stage].label`）。

### 3.5 完全没解释的数字口径（中，逐条）
| 数字 | 位置 | 问题 |
|---|---|---|
| 停滞卡的下方文字 | `client.js:302-305`：`extra: staleTotal > 0 ? t('stale') : ''` | 数字下面又写一遍"停滞"，**等于没有信息**（明显是占位没填完） |
| 「人名邮箱」卡 | `:306-311`：value = 条数，extra = "当前 33.3% / 目标 30%" | 同一张卡里混了"条数"和"占比"两种口径，未标注 |
| 「验证」KPI | `:367-371`：`verified/total`，下方又写"验证" | 分母是什么、`catchall`/`timeout` 算不算"已验证"（`service.js:459` 里算了）都没写 |
| 「触达记录」卡 | `:372-375`：value = sent，下方写"全收：N" | **全收邮箱数和触达记录无关**，放错卡片 |
| 阶段卡「平均停留」 | `:329` | 是按"当前停留天数"求平均，不是该阶段的历史处理时长；停滞阈值来自 `config.staleness`（S1-S3=2 天等），界面完全不可见 |
| A/B/C 池 | `:398-406` | 只有"A 池"两个字，阈值的含义（≥75 且 G7 已核才是 A，`scoring.js:211-215`）不可见 |
| 置信度 | `:491-493` | 直接显示 `account.confidence`（0-100 整数），配 `confidenceNote`（"未核，不得直接联系"），但没有说明它是按证据条数加权算出来的（`scoring.js:208`） |

- 怎么改：所有口径用 `title` 属性 + 一个 `?` 图标给出定义；停滞阈值从 `overview.config.staleness` 显示在阶段卡上（配置已经随 `/overview` 返回，`:71`，直接用就行——现在这份数据发了但没用）。

### 3.6 告警列表（`kpi.warnings`）
- 位置：`client.js:318-320`。渲染 `告警：{w}`，`w` 本身是完整中文句子（`service.js:475,478`），来源是硬编码中文。
- 现象：样式 OK（`.tl-warn`），但**永远不可能出现第二条以外的语言**；且告警不可点、不可忽略、没有"距离目标还差多少"。

---

## 4. 信息层级

### 4.1 【S3】看板表格：列数够，但缺的是"决策依据"（重）

**位置**：`client.js:336-358`（8 列）。

**现状**：公司 / 国家 / 阶段 / 天数 / 画像分 / 层级 / 人名邮箱 / 角色邮箱。

**问题**：
1. **行序 = 录入顺序**（`service.js:406-431` 直接 push，无排序），停滞账户散落其中。用户痛点 1 是"看不见卡在哪"，而这张表**不回答"先看谁"**。
2. **「国家」列在本批次恒定**（9/9 都是马来西亚，`state.json` 实测），纯占位；建议在 `batchId` 已选定国家时隐藏该列。
3. **「停滞」只靠 8% 背景 + 一个 label 重复的 tag**（`:189`、`:347`、`:354`）。而"停了多少天、超过阈值多少天"没有任何表达——`${row.days}天` 是原始天数，用户无从判断 3 天算不算久（S1-S3 阈值 2 天，S4 是 5 天）。
4. **列里没有"缺口"**：用户最关心的"有没有挖到经济决策人"，表格只给了两个人名/角色邮箱计数，需要心算；档案页才有 `gaps`（`:471-473`）。建议加一列"决策人缺口"（缺经济决策人 / 缺推动者 / 已齐），或者直接把人名邮箱为 0 的格子标 `tl-tag[data-t=warn]`。
5. **`nextAction` / `failReason` 是死字段**：`DICT` 有 `下一步`/`失败原因`（`:42-43`），`service.js:426-427` 也返回了，但**账户上这两个字段从未被写入**（全代码搜索无写入点），表里也没有这两列。于是"每条客户下一步该干什么"这个最自然的诉求，在面板上完全缺失。

**怎么改（按性价比排序）**：
- a) 表格排序：默认按 `stale desc, fitScore desc`；表头可点排序。
- b) 天数单元格改成 `${days}天（阈值 ${limit}天）`，超阈值时 `tl-tag[data-t=err]`；停滞行加 `box-shadow: inset 3px 0 0 var(--dsw-alias-state-warn-primary)`（左侧色条，不是靠背景色）。
- c) 加"决策人缺口"列；`personalEmails + roleEmails` 两列可合并为 `1 / 1`。
- d) 国家列在 `batchId` 非空时隐藏。
- e) 给 `nextAction` 一个真实来源：要么从 `fitDetail.blockedBy` 推导（`scoring.js:225` 已经有 `blockedBy`），要么在 `tools.js` 里加一个写入字段——现在这个字段是空壳。

### 4.2 停滞高亮：只靠背景色不够（中）
- 位置：`.tl-table tbody tr[data-stale="true"] { background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent) }`（`:189`）。
- 问题：
  - 8% 混色在**深色主题**下几乎不可见（warn primary 本身在深色是偏亮的黄/橙，8% 与 `--dsw-alias-bg-base` 的差值很小）——**无法从代码确定实际对比度**，但从通用经验看 8% 是偏低的；
  - 只在 `tr` 上，`:hover` 规则（`:188`）会覆盖背景，鼠标移上去反而失去停滞提示；
  - `row.stale` 只对"进入阶段超过阈值"生效，`excluded` 账户永不 stale（`model.js:142`，正确），但界面上没有"已排除"的视觉区分，和 C 池混在一起。
- 怎么改：除背景外叠加强制视觉信号——左侧 3px 色条 + 天数 tag 用 `err` 色 + 行首 `⚠`；hover 规则改为 `tr[data-stale]`:hover 仍保留色条。

### 4.3 A/B/C 三池：能看出"分层"，看不出"先打谁"（中）
- 位置：`client.js:402-420`，CSS `.tl-pools` `repeat(3,1fr)`（`:199`）。
- 好的部分：`service.js:510` 已按 `fitScore` 降序，池内也是降序——排序是对的，👍。
- 问题：
  1. **三列固定 `1fr`，窗口窄时不换行**，每池被压到 ~200px，`tl-pool-meta`（`:417`）里"分数 · 国家 · 阶段"会挤成一团。而上面的 `.tl-cards` 用了 `auto-fill` 自适应（`:179`），两者不一致。改：`grid-template-columns: repeat(auto-fit,minmax(240px,1fr))`。
  2. **池内行不显示关键决策信息**：只有分数/国家/阶段 key，没有停滞、没有"缺口"，也看不出 A 池里哪家已经停滞。
  3. **A 池 tag 用绿色边框当标题**？没有——池头只是文字（`:404-406`），A/B/C 三池视觉上完全同构，只有 `tl-tag`（`:192-194`）在表格里区分。建议给 `.tl-pool-head` 加 A/B/C 的色条或图标。
  4. 池内空态用 `h('div', { className: 'tl-empty' }, t('empty'))`（`:409`），`tl-empty` 是 48px padding 的居中块，在 200px 宽的池子里会很高，三池高度不齐。

### 4.4 「关键人档案」详情页的信息密度（轻-中）
- 位置：`client.js:475-570`。
- 好的部分：`tl-cards`（人名/角色/缺口/置信度）→ 门槛 → 维度进度条 → DMU 分组 → 阶段历史 → 触达，顺序符合"从结论到证据"，`tl-bar-track` 进度条（`:512-516`）也是合适的可视化。
- 问题：
  1. **门槛 tag 只有 `G1 主体可识别` 这种短标签**（`:499-502`），未通过的原因挤在下面一行用 `；` 拼起来（`:503-504`），长文本不可扫读；且判断 `gate.detail.includes('待核')`（`:501`）是**中文子串匹配**，文案一改就失效（见 §5.3）。
  2. **维度权重没有任何解释**——`30/30`、`19/20` 旁边没有说明这些权重来自 `config.scoring.weights`，用户会以为满分是随手定的。
  3. **邮箱只有类型和验证态两个 tag**（`:534-537`），`verifyStatus` 直接显示原始枚举（`smtp_valid` / `mx_ok` / `hard_bounce`），没有本地化，也没有颜色语义说明（`VERIFY_TONE` `:257-260` 有映射，但对"全收"用 `warn`、"timeout"用 `idle`，用户看不懂）。
  4. **没有"复制邮箱"**：外贸业务负责人接下来一定要把邮箱贴到邮件客户端。现在只能手动选中文本。这是低成本高价值的补充。
  5. **「返回列表」文案错**（见 §2.2）。

---

## 5. 视觉一致性

### 5.1 主题 token：合规（确认没问题）
- `client.js:165-237` 的 CSS 全部使用 `--dsw-alias-*`；正文里唯一的内联颜色 `:543` 也是 `var(--dsw-alias-brand-primary)`。
- 我扫描了安装包 `app.asar` 得到 155 个 `--dsw-alias-*` token 名单，逐一核对本插件用到的 12 个，**全部存在**。因此不会出现"token 名写错导致颜色全黑/全透明"的降级。
- `icon.svg` 里 `#0F2E4A` / `#7FC4F5` / `#F5B443` 是写死色，但图标属于 artwork，规范明确允许。

### 5.2 深浅色主题（无法从代码确定，但有两处已知风险）
1. `color-mix(in srgb, ...)`（`:189`）：Chromium 111+ 支持，DSH Web 是 Electron/新版 Chromium，**大概率可用**，但若宿主 Chromium 较旧，整条声明失效 → 停滞行完全没有背景提示（且不会报错）。建议加网格降级：先写 `background: var(--dsw-alias-bg-layer-2)`，再写 `@supports (background: color-mix(in srgb, red 10%, transparent)) { ... }`。
2. `.tl-card[data-alert="true"]` 只改 `border-color`（`:181`）：浅色主题下 1px 描边差异很弱；`.tl-kpi-row`、`.tl-pool`、`.tl-dmu` 都是 1px `border-l1`，层级区分全靠背景色 `bg-layer-1`。**这些在深浅两套主题下的实际对比度无法从代码确定**，需要在页面上看一眼。

### 5.3 硬编码中文未走 locale（中，多个点）
- `client.js:13-162` 的 `DICT` 直接内联在 client.js 里，**`locale/zh.json` 和 `locale/en.json` 只有一段 `meta`**，完全没有被 UI 使用。
- 具体漏点：
  - **侧栏 label 写死中文**：`client.js:673` `label: () => DICT.zh.nav` → 英文环境下侧栏仍显示"外贸客户开发"。
  - `t()` 用 `navigator.language` 判断（`:585`），不是 `ctx.locale`；且 `useCallback([])` 闭包，语言切换不会重渲染。
  - **Host 侧中文进入 UI**：`service.js:475,478` 的 KPI warnings；`model.js:7-15` 的 `STAGE_INFO.label`；`scoring.js:28-34` 的 `GATE_RULES.label`、`scoring.js:132-198` 的 `parts[].label`、`scoring.js:85-119` 的 gate `detail`。这些经 `/overview`、`/scorecard`、`/account` 直接上屏，en 环境下全是中文。
  - **中文子串当业务判断**：`client.js:501` `gate.detail.includes('待核')`——用展示文案反推状态，文案一改 G7 的"待核"就被当成"未通过"（红色）。应改成结构化字段（`scoring.js` 已经返回了 `pendingProductionReview`，直接用 `gate.id === 'G7' && account.fitDetail.pendingProductionReview`）。
  - 中文标点硬编码：`：`（`:319`、`:392`、`:446`、`:503`、`:538`）、`；`（`:504`）、`·`（`:329`、`:417`）。
  - 原始枚举上屏：`email.verifyStatus`（`:537`）、`account.entityNature`（经 `scoring.js:165` 的 basis 变成"主体性质：terminal"）。
  - 产品线显示原始 key：`client.js:612` `${overview.config.activeProductLine}` → "SATA-SSD"，而 `config.js:16` 明明有 `label: 'SATA 固态硬盘'`。
- 怎么改：把 `DICT` 移到 `locale/zh.json`、`locale/en.json`（用 `ctx.locale`，manifest 已声明 `./locale/*.json`）；Host 侧只返回 code（stage key、gate id、枚举），文案映射放 Client；`includes('待核')` 换成 `pendingProductionReview`。

### 5.4 密度/字号与「插件管理」页对比（无法从代码确定）
- 本插件：正文 `13px`、表格 `12px`、表头 `11px`、卡片标题 `19px`、行 padding `7px 10px`、页面 padding `16px 20px`。
- 这套数值内部是自洽的（12/11/13 三档），**与 DSH 宿主页面是否接近，我无法从代码确定**（没有浏览器，且 asar 内的宿主 CSS 我无法按路径读取）。若需要严格对齐，建议对照「插件管理」页的行高与字号复制。

### 5.5 内部不一致（可确定）
- `.tl-sub` 被两处复用：页面副标题（`:608`）和工具栏产品线文字（`:611`，还内联覆盖 `margin:0`）——同一个 class 承担两种语义。
- `.tl-empty` 被三种语义复用：加载中（`:292`、`:393`）、空数据（`:295`、`:394`、`:449`）、池内空（`:409`）。
- 卡片体系有两套：`.tl-card`（统计卡）与 `.tl-kpi-row`（KPI），外观接近但 padding/字号不同（`10px 12px` vs `9px 12px`，`19px` vs `15px`），同屏出现会显得"像是两个页面拼的"。
- `.tl-pools` 固定 3 列 vs `.tl-cards`/`.tl-kpi`/`.tl-dmu-grid` 自适应，响应式策略不统一。

---

## 6. 风险点

### 6.1 会让 slot entry 崩掉的写法（有，2 处高概率 + 3 处中概率）
1. **【高】`client.js:557` `log.at.slice(0, 16)`**：`stageLogs` 来自 `state.json`，`store.js:26-38` 的 `migrate` 只保证 `state.stageLogs` 是数组，**不保证每个元素有 `at`**（历史数据、手工编辑、或未来新增的日志类型都会命中）。`log.at` 为 `undefined` → `TypeError` → 整个 slot entry 抛错。对比 `:568` 的 `(touch.sentAt || '')` 有保护，说明作者知道这个坑但只补了一处。**改**：`String(log.at || '').slice(0,16)`。
2. **【高】`client.js:557` 同行的 `.replace('T', ' ')`**：即使有值，也是直接切 ISO 字符串（见 §6.2 时区问题）。
3. **【中】`client.js:496-517`**：`account.fitDetail ? ... gates.map / parts.map`。`fitDetail` 由 `scoreBatch`（`service.js:206-211`）写入，结构完整；但**旧版本打分结果或外部导入的 `fitDetail` 若缺 `gates`/`parts`**，会在 `:499` / `:508` 崩。**改**：`(account.fitDetail.gates || []).map(...)`、`(account.fitDetail.parts || [])`。
4. **【中】`client.js:305`、`:309-310`**：`kpi.emails.personal`、`kpi.metrics.personalEmailRatio` 直接解引用，依赖 `/overview` 响应完整；`service.js:481-489` 保证了，但 `PipelineTab` 只判了 `dashboard`，没判 `kpi`（`:293-296`）。**改**：`if (!dashboard || !kpi) return 加载态`。
5. **【中】`client.js:501` `gate.detail.includes('待核')`**：`detail` 理论上总是字符串，但 `add()` 的 `detail` 参数在 `scoring.js` 里全部传了值，风险低；真正的问题是**语义耦合**（§5.3）。

**没有发现**：`Object.keys` 空值解构、`JSON.parse` 未捕获、`row.name` 空串渲染（`:350` 直接渲染 `row.name`，若为空会显示空白行——`service.js:67-71` 已过滤空名称，OK）。

### 6.2 时区错误（确定，会被用户当成"数据错了"）
- 位置：`client.js:557`（阶段历史 `log.at`）、`:568`（触达 `touch.sentAt`）。
- 现象：`log.at` 是 `isoNow()` 的 UTC ISO（`model.js:129-131`），`slice(0,16).replace('T',' ')` → 显示 **UTC 时间**。种子数据实测：`stageEnteredAt = 2026-12-14T01:17:27.582Z`，界面显示 `01:17`，而本地（Asia/Shanghai）实际是 `09:17`——**差 8 小时**。
- 怎么改：`new Date(iso).toLocaleString(locale, { dateStyle:'medium', timeStyle:'short' })`，或统一走一个 `formatTime()` 工具函数。

### 6.3 大列表性能（几百个账户会卡，确定的结构性风险）
- 位置：`client.js:345-358`（`dashboard.rows.map`）、`:410-420`（池内 `.map`）、`:458-465`（档案列表）。
- 现象：**无虚拟化、无分页、无 `useMemo`**。每次父组件重渲染（切换页签、改批次、`tick`）都会重建全部 `<tr>`；9 条无感，500 条时是 500 行 × 8 单元格 + 若干 `Tag`，加上 `.tl-table` 的表格布局计算，会明显掉帧。`ScoreTab` 三池同样全量渲染，且 `.tl-pool-body { max-height:52vh; overflow:auto }`（`:202`）是"假滚动"——DOM 仍然全量。
- 怎么改：先做最小成本的三件事——(a) `rows` 排序/筛选用 `useMemo`；(b) 表格加"每页 50 条"分页（本地 slice 即可）；(c) 池内 `.tl-pool-body` 也分页或 `content-visibility: auto`。

### 6.4 DOM 泄漏：**没有**（确认没问题）
- `useStyles`（`:239-249`）创建 `<style>` 并在 cleanup 移除。
- 无 `setInterval`/`setTimeout`/`addEventListener`/`window.*` 订阅。
- **但有请求竞态**（不是泄漏，是正确性问题）：所有 `fetch` 都没有 `AbortController`（`:263`），快速点两个账户时旧响应可能后到并覆盖新数据（`setDetail`）；组件卸载后 `setState` 会打 React 警告。**改**：在 effect 里 `const ac = new AbortController()`，cleanup 时 `ac.abort()`，`get()` 接收 `signal`。

### 6.5 切换批次时 `openAccountId` 不清空（中）
- 位置：`client.js:615-620`（`setBatchId` 只改批次）。
- 现象：若当前停在档案页且 `openAccountId` 指向旧批次的账户，切批次后 `PeopleTab` 的 effect 依赖 `batchId` 变化 → 会用旧 id 请求 `/account`，显示一个**不属于当前批次**的账户详情（`accountDetail` 不带 batch 校验，`service.js:493-503`）。
- 怎么改：`onChange` 里同时 `setOpenAccountId(null)`。

---

## 7. 修复优先级建议（可直接排期）

| 优先级 | 问题 | 改哪里 | 预估 |
|---|---|---|---|
| P0 | 详情页被清空 + 失败死锁 | `client.js:425-444` 拆 intent/selected；删 `:434`；错误态加重试 | 小 |
| P0 | 刷新按钮在另外两个页签无效 | `client.js:621` 传 `tick` → `:384-390`、`:430-444` 依赖 | 小 |
| P0 | `log.at.slice` 空值崩溃 | `client.js:557` 加 `String(...||'')` | 极小 |
| P1 | 时区错 8 小时 | `client.js:557`、`:568` 换成 `toLocaleString` | 极小 |
| P1 | 看板无法排序/筛选、停滞不可见 | `client.js:333-358` + `.tl-table` CSS | 中 |
| P1 | 评分卡空态归因错误 | `client.js:394` 分三种空态 | 小 |
| P1 | 档案页无 loading、首次闪"暂无数据" | `client.js:425-449` | 小 |
| P2 | A/B/C 无定义、口径无解释 | `client.js:398-420`、`kpi` 区 + 加 `title` | 中 |
| P2 | 硬编码中文 / locale 未接 | `client.js:673`、`DICT`→`locale/*.json`、Host 侧 code 化 | 大 |
| P2 | `includes('待核')` 改结构化 | `client.js:501` → `pendingProductionReview` | 极小 |
| P2 | 无障碍：可点击行键盘不可达 | 三个列表加 `role="button"`/`tabIndex`/`onKeyDown`，表头 `scope="col"` | 小 |
| P3 | 大列表分页/虚拟化 | 三个列表 | 中 |

---

## 8. 无法从代码确定的事项（诚实清单）

1. 页面实际渲染观感、留白、对齐——无浏览器，**未验证**。
2. 深浅色两套主题下的实际对比度，尤其 `:189` 的 8% `color-mix` 停滞底色和 `:181` 的 `border-color` 告警——**未验证**。
3. 与「插件管理」页的密度/字号是否接近——**未验证**（asar 内宿主 CSS 无法按路径读取，也没有页面可看）。
4. slot entry 是否真的在控制台报 `slot entry crashed`——代码里 `:557` 的 `slice` 是确定的崩溃路径，但**只有出现缺 `at` 的历史数据时才会触发**；当前 9 条种子数据的 `stageLogs` 都有 `at`，所以**现在多半不崩**。
5. `sidebar.panellist` 的 `order: 6` 与 `main` slot 的 `key: PANEL_ID` 是否与宿主契约完全一致——注册已成功（用户已确认生效），但 `main` slot 的 props 契约（Panel 是否收到任何 props）我无法从 Client inspect 获得（两次超时），代码里 `Panel` 是零 props 组件，若宿主未来传入必填 props 也不受影响，故风险低。
6. 真实数据量下的性能——9 条无法测，只能按结构推断（§6.3）。

---

*本报告仅基于代码与本地状态文件；未修改插件任何文件。*
