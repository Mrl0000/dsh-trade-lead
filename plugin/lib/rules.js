// 规则手册：把从素材里学到的每一条注意事项登记下来，并标注"它是哪种规则"。
//
// 为什么要有这个文件：
//
// 素材里那 24 条注意事项来源混杂——有些是慧思站点本身的硬行为（永久有效），
// 有些是**当时 agent 工具能力不足时的变通约束**（工具修好后就该删）。
// 现在没法判断哪条能删，所以全部保留，但**必须能事后区分**，否则会一直背着
// 一堆过期的仪式。每条都标了：
//
//   category       规则的性质
//     site-behavior   慧思站点的固有行为（改版才会失效）
//     business        业务口径（我们自己的定义）
//     tool-workaround 为绕开当时工具缺陷而定的（工具升级后可能不需要）
//     environment     运行环境约束（登录态、版本、会话）
//
//   obsoleteIf     什么情况下这条可以删（null = 短期不会过期）
//   enforcedBy     'code' = 插件强制；'instruction' = 只写在给 Agent 的指令里
//   suspect       是否需要"跑一轮验证它还在不在"
//
// 用法：跑过几轮真实采集后，把 suspect 为 true 且**从未触发过**的条目删掉或降级。

/** 慧思采集链路全部已知规则。 */
export const RULES = [
  // ============ 站点固有行为 ============
  {
    id: 'SITE-01',
    title: '单次查询 10000 条硬顶，超顶静默截断',
    category: 'site-behavior',
    detail:
      '单次查询最多出 10000 条（30条/页时末页 = 334）。超顶时页面不报错、无提示，'
      + '第 10001 条起消失；顶部「共N条」仍显示真实总数（实测 26278 / 73934）。',
    why: '站点硬上限，无法规避，只能拆窗',
    enforcedBy: 'code',
    obsoleteIf: null,
    evidence: ['README-本阶段.md §2-8', '实测常量 SITE_ROW_CAP=10000 / SITE_PAGE_CAP=334'],
  },
  {
    id: 'SITE-02',
    title: '两个触顶口径必须一致，不一致要停手',
    category: 'site-behavior',
    detail: '「共N条 ≥ 10000」与「末页 = 334」任一命中即触顶；两者矛盾说明页面状态异常，不能自己选一个信。',
    why: '矛盾本身是异常信号',
    enforcedBy: 'code',
    obsoleteIf: null,
  },
  {
    id: 'SITE-03',
    title: '提交后每页条数被重置回 10',
    category: 'site-behavior',
    detail: '点「确定」提交那一刻，站点把结果页每页条数重置回 10；重进页面/刷新亦然。后果是翻页次数 ×3 且首行序号判据全部失效。',
    why: '站点行为',
    enforcedBy: 'code',
    obsoleteIf: null,
    evidence: ['_排错.md §5'],
  },
  {
    id: 'SITE-04',
    title: '页面有 12 个分页器，只有最后一个是真的',
    category: 'site-behavior',
    detail:
      '前 11 个属于隐藏页签（盒子 0×0、next 按钮 disabled）。裸写 button.btn-next 会命中第一个隐藏禁用的，'
      + '对它 .click() 本就无动作却仍返回 ok —— 表现为"点了说成功、页面不动、抓回上一页"。',
    why: '站点结构问题，三次独立复现',
    enforcedBy: 'code',
    obsoleteIf: null,
    evidence: ['B4 §2', 'B5 §4', '三次复现：10-16段1 / 09-17 / 10-27'],
  },
  {
    id: 'SITE-05',
    title: '数据源要勾叶子节点，不能点父节点',
    category: 'site-behavior',
    detail:
      '点父节点/模块级会一次勾上大量源。必须逐个叶子勾选，「全选」只能当预勾手段且必须逐项复核。'
      + '2026-12-15 实测：进口国页签内共 166 个可选源，越南在索引 79（0 基）。'
      + '素材记的「297 项 = 前 162 进口 + 后 135 出口」与实测对不上，可能是两页签合计口径或站点改版。'
      + '**所以必须按文本查找，不能按索引**。',
    why: '站点勾选粒度语义',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-15 实测：进口国 tab pane 内 label.el-checkbox.country 共 166 个，越南 index=79'],
  },
  {
    id: 'SITE-06',
    title: '只勾进口国页签，出口国一律不勾',
    category: 'business',
    detail: '找采购商 = 找进口国。弹窗有「进口国/出口国」两个页签，只用进口国。',
    why: '业务定义：进口国 = 买家所在国',
    enforcedBy: 'instruction',
    obsoleteIf: null,
  },
  {
    id: 'SITE-07',
    title: '数据源互斥只在提交时校验',
    category: 'site-behavior',
    detail: '某些源与其它源互斥（如「印度尼西亚新版」），勾选阶段毫无提示，点「确定」时才拒绝。被拒时窗口不关、无一键回滚。处置：取消该源再重提。',
    why: '站点行为',
    enforcedBy: 'instruction',
    obsoleteIf: null,
  },
  {
    id: 'SITE-08',
    title: '日期范围是月区间控件，操作用点日历而非 fill',
    category: 'site-behavior',
    detail:
      'class = "el-date-editor el-range-editor el-input__inner sourceselect el-date-editor--monthrange el-range-editor--medium"，'
      + '两个 input，值是 yyyy-MM（实测默认 2026-01 ~ 2026-12）。'
      + '2026-12-15 实测 input **不是 readonly**，与素材「禁 fill」的说法不一致。'
      + '但 Element UI 日期控件常见坑是：fill 写进去的值不被 Vue 双向绑定接住（显示变了但模型没变），'
      + '提交时用的还是旧值。所以**仍以点日历为主路径**，fill 仅作备选且必须回读确认值被接住。',
    why: '站点用了 Element UI 月范围选择器',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-15 实测：inputReadonly=false，inputValues=["2026-01","2026-12"]'],
  },
  {
    id: 'SITE-09',
    title: '海关编码显示框是 readonly',
    category: 'site-behavior',
    detail: '标签式 el-select，显示框 input.el-input__inner 是 readonly，要填的是下拉内的 .el-select__input；填完按回车变标签。点下拉中心会顶掉上一个已加的标签。',
    why: '站点控件结构',
    enforcedBy: 'instruction',
    obsoleteIf: null,
  },
  {
    id: 'SITE-10',
    title: '条件面板默认收起，过渡要等',
    category: 'site-behavior',
    detail: '.conditionPanel 初始被平移到 x≈-700，里面元素点不到。点 .showConBtn 后要循环复测直到 x===0 才动手；Escape 会收起面板；有 showConditionPanel class 不代表动画结束。',
    why: '站点动画行为',
    enforcedBy: 'instruction',
    obsoleteIf: null,
  },
  {
    id: 'SITE-11',
    title: '字段行号会随「高级搜索」展开而位移',
    category: 'site-behavior',
    detail: '不要背行号，按 label 文字定位。默认 0=选择数据源 / 1=日期范围 / 2=海关编码，但展开高级搜索后会变。',
    why: '站点布局',
    enforcedBy: 'instruction',
    obsoleteIf: null,
  },
  {
    id: 'SITE-12',
    title: '「共N条」是符合条件总数，不是可采条数',
    category: 'business',
    detail: '规划页数上限时不能用它；可采上限 = min(内存派生上限, 334)。它只用于触顶判定。',
    why: '口径定义',
    enforcedBy: 'code',
    obsoleteIf: null,
  },
  {
    id: 'SITE-13',
    title: '两个「确定」是两处不同按钮，必须靠作用域区分',
    category: 'site-behavior',
    detail:
      '① 数据源选择弹窗右上角的【确定】（与【新增】【筛选】并排）：把勾好的源写回条件面板。'
      + '它没有 id，class = "el-button button-container el-button--primary el-button--mini is-plain"。'
      + '② 设置条件面板右下角的【确定】（与【重置】并排）：全部条件填好后提交查询。'
      + '它有 id = condition_panel_confirmbut，class = "el-button filter-item el-button--success el-button--small"，'
      + '父容器是 .conditionPanel-footer。'
      + '两步都要点，但不是同一个按钮、不在同一时机，而且**文本都是「确定」，光看文本区分不了**，'
      + '必须靠作用域（.el-dialog 内 vs .conditionPanel 内）。',
    why: '2026-12-15 实测确认：两处文本相同、class 不同，靠文本无法区分',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: [
      '用户 2026-12-14 截图澄清（图1 数据源弹窗 / 图2 条件面板）',
      '2026-12-15 bsk 0.6.0 实测：两按钮 id/class/父容器逐项读出',
    ],
  },
  {
    id: 'SITE-14',
    title: '三个按钮样式类各自的真实归属（素材说法有误，已实测更正）',
    category: 'site-behavior',
    detail:
      '实测数据（2026-12-15，真实站点）：\n'
      + '· 数据源弹窗【确定】= el-button--primary —— 这是 .el-button--primary 在弹窗里真正命中的目标\n'
      + '· 数据源弹窗【新增】= el-button--default（**不是 primary**）\n'
      + '· 条件面板【确定】= #condition_panel_confirmbut，class 含 el-button--success\n'
      + '所以：素材那条「禁用 .el-button--primary（会命中新增）」的说法**不准确**——'
      + 'primary 命中的是弹窗的确定。但「不要靠宽泛类名点确定」这个结论仍然成立，因为两处文本一样。\n'
      + '正确做法：数据源弹窗用 `.el-dialog .el-button--primary`（弹窗作用域内），'
      + '条件面板用 `#condition_panel_confirmbut`（最稳），两者都校验文本 === "确定"。',
    why: '2026-12-15 实测：素材把 primary 的归属记错了，会导致点错按钮',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-15 bsk 实测：数据源弹窗三个按钮的 class 与文本对照'],
  },
  {
    id: 'SITE-13b',
    title: '素材里两个「确定」选择器其实是同一个节点',
    category: 'site-behavior',
    detail:
      '包硬规则写 `#condition_panel_confirmbut`，面板技能写 `.conditionPanel-footer .el-button--success`。'
      + '2026-12-15 实测确认：两者 **sameNode === true**，是同一个 DOM 节点的两种描述，**从来不是冲突**。'
      + '之前的判断错误在于把"两种写法"当成了"两个不同答案"。',
    why: '澄清一处曾被误判为"素材自相矛盾"的地方',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-15 实测 confirmIdentity: {idSelectorHit:true, classSelectorHit:true, sameNode:true}'],
  },
  {
    id: 'SITE-15',
    title: '数据源弹窗首次打开必定空白，必须刷新一次再点',
    category: 'site-behavior',
    detail:
      '2026-12-15 实测确认：页面刚加载完就点「选择数据源」，弹窗高度只有 262、tabs 为空、countryCount=0。'
      + '刷新页面后再点，高度 615、tabs=["进口国","出口国"]、countryCount=166，正常。'
      + '所以这不是"偶尔发生"，而是**首次必现**。数据没丢（是前端没挂载），处置就是刷新一次。'
      + '⚠️ 刷新会清空已设条件（实测日期回到默认 2026-01~2026-12、面板回到收起态），'
      + '所以**必须把刷新排在设条件之前**，不要设了一半再刷。',
    why: '站点前端挂载故障，首次必现',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    note: '与「0 刷新」红线冲突。因为首次必现，实际上应该允许在设条件前主动刷一次，而不是等踩坑。',
    evidence: ['2026-12-15 实测：未刷新 h=262/tabs=[]/count=0；刷新后 h=615/tabs=[进口国,出口国]/count=166'],
  },
  {
    id: 'SITE-16',
    title: '后台标签页 CSS 动画被节流，任何动画类交互都会"点不动"',
    category: 'environment',
    detail:
      '2026-12-15 定位到的根因：Agent Window 的标签页在后台，document.visibilityState === "hidden"，'
      + 'Chromium 会节流后台页的 CSS transition/animation。'
      + '慧思的条件面板靠 `transform: translateX(-600px)` + `transition: 0.25s` 做展开动画，'
      + '所以点「设置条件」后 transform 永远停在 -600，看起来完全没反应——'
      + '但 Vue 的 $data.show 其实已经变成 true 了，点击是生效的，只是视觉没动。\n'
      + '解法：脚本一启动就注入 `*{transition:none !important;animation:none !important;}`，之后点击立即到位。\n'
      + '这条不只影响面板展开，**任何依赖动画/过渡的交互都受影响**，所以应该作为启动前置而不是补救。',
    why: '后台标签页节流 + 站点用 CSS 动画做交互反馈',
    enforcedBy: 'instruction',
    obsoleteIf:
      'Agent Window 的标签页能保持 visible（例如 --focus 生效），且实测不注入禁动画也能把面板从 -600 点到 0。',
    verifyBy:
      '用 bsk session start --focus 建会话后，用 evaluate 读 document.visibilityState；若为 visible，'
      + '且不注入禁动画也能把面板从 -600 点到 0（evaluate 读 .conditionPanel 的 getBoundingClientRect），则本条可降级。',
    suspect: true,
    evidence: [
      '2026-12-15 实测：visibilityState=hidden，transform matrix(1,0,0,1,-600,0)，transition 0.25s',
      '注入禁动画后 1 秒内从 -600 到 0，Vue show=true',
    ],
  },
  {
    id: 'SITE-26',
    title: '日期要写 yyyyMM 六位字符串，写 yyyy-MM 只改显示不改模型',
    category: 'site-behavior',
    detail:
      '2026-12-16 实测。慧思的月份条件真实格式是 **6 位 yyyyMM 字符串**（如 "202401"），'
      + '不是页面显示的 "2024-01"。\n'
      + '两处都要写：\n'
      + '① vm.$data.dateObj_SimpleCondition.FieldValue = ["202401","202406"]\n'
      + '② vm.$data.SearchModelArr 里 FieldESKey 含 Months 的那条 SearchCon[].FieldValue = 同上（**提交真正用的是这个**）\n'
      + '写完再把两个显示框同步成 "2024-01"/"2024-06" 让界面一致。\n'
      + '⚠️ 只用原生 setter 往 .el-range-editor input 写 "2024-01"，DOM 回读是对的，'
      + '但提交后回显仍是默认值——因为只改了展示层。',
    why: '展示格式与存储格式不同，Element UI 的日期控件不会把手填值回写到 model',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: [
      '2026-12-16 实测：fill 写 2024-01/2024-06 后提交，回显仍是「月份在 202511 到 202610 之间」',
      '2026-12-16 实测：写 ["202401","202406"] 到 SearchModelArr 后提交，回显「月份在 202401 到 202406 之间」',
    ],
  },
  {
    id: 'SITE-27',
    title: '「共N条」在 .datatotal 里，不是 .el-pagination__total',
    category: 'site-behavior',
    detail:
      '2026-12-16 实测纠正（此前我读错过一次，写下来防再犯）：\n'
      + '总数元素是站点自己的 **`.pagination-container .datatotal`** div，文本形如「共2664条」「共33299条」。\n'
      + '**不是** Element UI 的 `.el-pagination__total` —— 那个在本站点上不存在，'
      + '读 `.el-pagination.is-background .el-pagination__total` 恒为 null。\n'
      + '分页容器结构：`.pagination-container.notranslate.dataSizeLimit` 下只有两个子元素：\n'
      + '  · `div.datatotal`         ← 总数在这里\n'
      + '  · `div.el-pagination.is-background.leftAligned`  ← 页码/页大小/跳页在这里\n'
      + '解析：从 .datatotal 的 innerText 里取第一段数字（可能带千分位逗号），去逗号转 int。\n'
      + '⚠️ 触顶判据仍然成立：「共N条」≥ 10000 就是被截断。实测截图案例：共33299条、末页334页，'
      + '33299 条只给看 10020 条，后面 23279 条静默丢失。',
    why: '站点用了自定义总数容器，不是 Element UI 标准组件',
    enforcedBy: 'code',
    obsoleteIf: '站点改用标准 .el-pagination__total 时。',
    verifyBy:
      '用 bsk evaluate 在结果页读 document.querySelector(".pagination-container .datatotal").innerText；'
      + '若含「共N条」即确认，同时确认 .el-pagination__total 仍为 null。',
    suspect: false,
    evidence: [
      '2026-12-16 实测：div.datatotal text="共2664条"，父容器 .pagination-container notranslate dataSizeLimit',
      '2026-12-16 用户截图：共33299条 / 末页 334 / 30条/页 → 触顶截断',
    ],
  },
  {
    id: 'SITE-28',
    title: '真分页器靠「可见 + is-background + 有 jump」识别，不能靠顺序',
    category: 'site-behavior',
    detail:
      '2026-12-16 实测：document.querySelectorAll(".el-pagination") 返回 **11 个**。\n'
      + '· 前 10 个：class 只有 el-pagination--small、父容器是 .el-popover、numberCount=1、nextDisabled=true —— 隐藏的弹窗壳\n'
      + '· 第 11 个：class 含 el-pagination is-background、父容器是 .pagination-container dataSizeLimit、有 .el-pagination__jump —— **真的**\n'
      + '可靠识别：找「宽高 > 0 且 display !== none 且含 .el-pagination__jump」的那个。'
      + '不要用"最后一个"——顺序不保证。',
    why: '站点复用分页组件，隐藏壳大量存在',
    enforcedBy: 'code',
    obsoleteIf: null,
    evidence: ['2026-12-16 实测：11 个分页器中前 10 个是 .el-popover 内的隐藏壳'],
  },
  {
    id: 'SITE-29',
    title: '改页大小要点 .el-pagination__sizes 的下拉，选项 display:none 也能点',
    category: 'site-behavior',
    detail:
      '2026-12-16 实测：真分页器里有 .el-pagination__sizes，值是 "10条/页"。'
      + '点它的 input（mousedown/mouseup）会打开下拉，下拉项文本是 "10条/页"/"20条/页"/"30条/页"。'
      + '如果下拉不可见，直接对匹配 "30条/页" 的 .el-select-dropdown__item 调 click() 也能生效（同 SITE-21 的原理）。\n'
      + '改完后行数会变成 30、末页号从 267 变 89，可据此验证成功。',
    why: 'Element UI 的 select 选项点击不依赖可见性',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-16 实测：点 30条/页 后 rowCount 10→30、lastPage 267→89'],
  },
  {
    id: 'SITE-30',
    title: '翻页用跳页框写页号 + 回车，三判据自证',
    category: 'site-behavior',
    detail:
      '2026-12-16 实测通过。跳页框：真分页器内的 .el-pagination__jump input。'
      + '写入页号（原生 setter + input/change 事件 + Enter keydown/keyup）即可翻页。\n'
      + '三判据（全部实测通过，页大小 30、翻到第 2 页）：\n'
      + '① 首行序号 === pageSize × page − (pageSize − 1)   → 30×2−29 = 31 ✅\n'
      + '② 行集指纹与上一页不同                           → 8529863d… → 944ac6dc… ✅\n'
      + '③ UI 页号（真分页器的 .el-pager li.active 或 jump 值）= 目标页 ✅\n'
      + '三条必须同时满足，任一不满足就停手，不要重试。',
    why: '站点翻页会静默失败，不核验就会重复采同一页',
    enforcedBy: 'code',
    obsoleteIf: null,
    evidence: ['2026-12-16 实测：serial=31 / fingerprintChanged=true / uiPage=2'],
  },
  {
    id: 'SITE-22',
    title: '数据源不要点弹窗，直接调组件 setSID（SID 是主键）',
    category: 'site-behavior',
    detail:
      '2026-12-16 打通。慧思是 Vue 2.6.10 + Element UI，「数据源(进出口)」弹窗经常打开就空白（显示「无数据」），'
      + '刷新也救不回——因为**不是渲染问题，是数据问题**：面板组件的 sourceList 是空数组。\n'
      + '真相：数据在 Vuex store 的 country.tree / country.dic 里（310 项），但需要组件方法 getUserCountries() '
      + '按用户权限（store.state.user.userSid）过滤后填进 sourceList。这个方法在某些路径下没被调用。\n'
      + '正确做法（完全绕开弹窗）：\n'
      + '① 用 .conditionPanel 的 el.__vue__ 拿到组件实例（组件名 ConditionPanelEX）\n'
      + '② 调 vm.getUserCountries() —— sourceList 从 0 变成 305\n'
      + '③ 调 vm.setSID([sid]) —— 面板立刻出现数据源标签\n'
      + 'SID 就是 store.country.dic 的 key（也是叶子节点的 value），例如越南进口=401、越南出口=403。\n'
      + '**这比点弹窗、按文本在 166 个 checkbox 里找国家稳得多**，而且不用刷新。',
    why: '站点交互依赖组件状态，DOM 层点击只是在敲外壳',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: [
      '2026-12-16 实测：getUserCountries() 后 sourceListLen 0→305、taglistItemsLen 0→2；setSID(["401"]) 后面板出现标签「越南」',
      '弹窗打开期间零网络请求，证明数据在内存而非接口',
    ],
  },
  {
    id: 'SITE-23',
    title: '用 SID 而不是国家名定位数据源',
    category: 'site-behavior',
    detail:
      'store.country.dic 的 key 就是 SID，与国家名一一对应，且带完整元信息'
      + '（titleCN / titleEN / type / bfState / continent / sidDesc）。'
      + 'type=1 是进口源，type=2 是出口源。例如越南=401(type1)、越南出口=403(type2)。\n'
      + '**按文本找国家不可靠**（弹窗 166 项、顺序会变），按 SID 找则稳定。'
      + '采集进口数据时要 type=1 的那个 SID。',
    why: 'SID 是数据主键，不随站点改版变化',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-16 实测：越南 key=401 type=1；越南出口 key=403 type=2'],
  },
  {
    id: 'SITE-24',
    title: '权限对账：userSid 与 tree 叶子对不上就是没授权',
    category: 'site-behavior',
    detail:
      'store.state.user.userSid 是用户有权限的 SID 列表，store.country.tree 的叶子是可选数据源。'
      + '两者对不上的叶子就是用户没授权，选中也可能无数据。'
      + '2026-12-16 实测：userSid 307 个、tree 叶子 310 个、能对上 305 个，'
      + '对不上的 5 个是 990/991/992/993/122（全球统计进口这类聚合源）。\n'
      + '建批次前先对一遍账，能避免"选了源却查不到数据"。',
    why: '能提前发现权限缺口，省掉无效查询',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-16 实测：userSidLen=307, leafCount=310, matched=305, missing=[990,991,992,993,122]'],
  },
  {
    id: 'SITE-25',
    title: '弹窗空白要先区分「渲染没挂载」还是「数据本来就是空」',
    category: 'site-behavior',
    detail:
      '判据：**看打开弹窗期间有没有网络请求**。\n'
      + '· 有请求 → 可能是渲染没挂载，刷新一次通常能救\n'
      + '· 零请求 → 数据在页面加载时就取好了，存在内存里，现在这份是空的；刷新没用，必须找填充它的代码\n'
      + '2026-12-16 实测：数据源弹窗零请求 → 顺着找到 sourceList=[] → 再找到 getUserCountries 没被调用。',
    why: '两种"空白"的处置完全不同，混在一起会白刷很多次',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-16 实测：hook fetch/XHR 后打开弹窗，捕获 0 条请求'],
  },
  {
    id: 'SITE-17',
    title: '「设置条件」是开关键，盲点第二次会关回去',
    category: 'site-behavior',
    detail:
      '这个按钮不是"打开"而是 toggle。所以流程必须是：先读 .conditionPanel 的横坐标，'
      + '只在 x === -600（完全关闭）时点一次；读到 0 就成功；读到中间值说明动画在跑（或已禁动画后不会再出现），只等待不重点。'
      + '2026-12-15 因为在一个循环里连点两次，结果开了又关，卡了整整一个下午。',
    why: '站点按钮语义是 toggle',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-15 实测：el.click() 连点两次，面板回到 -600'],
  },
  {
    id: 'SITE-18',
    title: 'Element UI 的 is-checked 是异步更新，动作和验证必须分开',
    category: 'site-behavior',
    detail:
      '在同一个 JS 执行块里"点完立刻读 class"，读到的一定是旧值。'
      + '必须：① 一个 evaluate 里点击 → ② sleep 1.5 秒 → ③ 另一个 evaluate 里读状态。'
      + '同样的问题也适用于所有 Vue 驱动的列表/标签/禁用态回读。'
      + '另外勾选国家要 `input.click()`；`label.click()` 是 toggle，已勾选时再点会取消。',
    why: 'Vue 的响应式更新是异步批处理的',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-15 实测：同块内读完 checked=false，sleep 后另起 evaluate 读到 true'],
  },
  {
    id: 'SITE-19',
    title: '选择器必须限域，class 裸查必失败',
    category: 'site-behavior',
    detail:
      '实测两次失败：\n'
      + '· `.el-dialog .el-button--primary` → matched 26 elements（页面里有大量隐藏弹窗壳）\n'
      + '· `.conditionPanel .inputarea` → matched 11 elements（11 个字段行各有一个）\n'
      + '正确做法：先用 JS 找「当前可见的那个容器」（宽高 > 0 且 display !== none），'
      + '再在它内部按**文本**挑目标，且文本命中数必须 === 1 才点。'
      + '两个「确定」文本完全一样，所以必须靠容器作用域区分。',
    why: '站点复用组件、隐藏壳大量存在',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-15 实测：26 elements / 11 elements 两次报错'],
  },
  {
    id: 'SITE-20',
    title: '慧思登录态会过期，采集前必须先验登录',
    category: 'environment',
    detail:
      '2026-12-15 实测：13:00 还是登录态，19:50 再访问已跳转 /login（显示微信扫码页）。'
      + '原因可能是会话时效到期，或反复 reload 触发。\n'
      + '**采集脚本第一步必须是登录态检查**：URL 含 /login 或页面出现「手机扫码」即判定掉登录，立即停手请用户扫码，不要继续往下跑。'
      + 'agent 不得代登录。',
    why: '凭据时效 + agent 不得代登录',
    enforcedBy: 'code',
    obsoleteIf: null,
    evidence: ['2026-12-15 实测：同一天内从已登录变为 /login'],
  },
  {
    id: 'SITE-21',
    title: '海关编码：输入后下拉选项已在 DOM 里，直接点 li 即可变标签',
    category: 'site-behavior',
    detail:
      '2026-12-16 打通。海关编码行结构：\n'
      + '.el-form-item > .el-form-item__content > .inputmain >\n'
      + '  .notranslate.alginputarea.inputarea.el-popover__reference >\n'
      + '    .el-select.sourceselect.tagStyle\n'
      + '      ├── .el-select__tags > input.el-select__input   （可输入，非 readonly）\n'
      + '      ├── .el-input > input.el-input__inner           （readonly，显示用）\n'
      + '      └── .el-select-dropdown.el-popper.is-multiple.selectpop  （下拉，就在 select 内部，不是 append-to-body）\n'
      + '\n正确路径（实测一次成功）：\n'
      + '① 往 .el-select__input 写编码——用原生 setter + dispatch input 事件（触发 Vue 的过滤）\n'
      + '② 等 2 秒，**不要管 dropdown 的 display:none**——选项已经渲染进 DOM 了\n'
      + '③ 直接对 .el-select-dropdown__item 调 target.click()，编码就变成 .el-tag\n'
      + '\n之前卡住的原因：一直以为要先「打开下拉」。实际上 Vue 的 click handler 绑在 li 上，'
      + 'display:none 完全不影响 el.click()；而真鼠标点击因为元素不可见必然失败。',
    why: 'Element UI 的 multiple+filterable 下拉，选项渲染与视觉展开是两件事',
    enforcedBy: 'instruction',
    obsoleteIf:
      '站点改成标准 el-select（下拉 append-to-body 或需要真实展开）时，这条要重验。',
    verifyBy:
      '对真实面板执行：往 .el-select__input 写 85235111 → 读 .el-select-dropdown__item 数量应 ≥ 1 →'
      + ' 对第一个 item 调 click() → 读 .el-tag 数量应变成 1。三次连续成功即确认。',
    suspect: false,
    evidence: [
      '2026-12-16 实测：输入后 optionCount=1/options=["85235111"]/display=none；点 li 后 tagCount=1/tags=["85235111"]',
    ],
  },

  // ============ 业务口径 ============
  {
    id: 'BIZ-01',
    title: '拆窗只能动日期，数据源和编码不动',
    category: 'business',
    detail: '触顶后对日期区间对半拆（递归）；加数据源或改编码 = 换成另一批数据，不是拆窗。',
    why: '保证拆出来的窗口还是同一批查询',
    enforcedBy: 'code',
    obsoleteIf: null,
  },
  {
    id: 'BIZ-02',
    title: '拆到底仍超顶必须记录截断，不能静默丢',
    category: 'business',
    detail: '单月仍 ≥ 10000 条时，只剩三条路：按编码拆、接受截断并写明、放弃并记录原因。无论哪条都要留痕。',
    why: '静默丢数会让后面所有统计都是错的',
    enforcedBy: 'code',
    obsoleteIf: null,
  },
  {
    id: 'BIZ-03',
    title: '提交次数：每个条件组合最多 2 次',
    category: 'business',
    detail:
      '初提 1 次 + 零结果复投 1 次 = 上限 2 次；被互斥拒绝不计次。'
      + '拆窗后每段是**不同的条件组合**，各自拥有 2 次额度（用户 2026-12-14 裁定 = 读法 A）。',
    why: '防连发触发风控',
    enforcedBy: 'code',
    obsoleteIf: null,
    evidence: ['README-本阶段.md §2-4', '用户 2026-12-14 裁定读法 A'],
  },
  {
    id: 'BIZ-04',
    title: '回读 ≠ 目标就停手，不猜不改',
    category: 'business',
    detail: '条件回显与目标不一致立即停手，不要反复写、不要改条件重试。',
    why: '改条件重试会把"条件没生效"伪装成"这条件没数据"',
    enforcedBy: 'instruction',
    obsoleteIf: null,
  },
  {
    id: 'BIZ-05',
    title: '五条红线：0重置 / 0导出 / 0重登 / 0重启扩展 / 0刷新',
    category: 'business',
    detail: '提交后不做这五件事。唯一例外且必做 = 把结果页设成 30 条/页并回读（不算改页面）。数据源弹窗全空时可刷新，但必须报用户批准。',
    why: '这些动作会丢条件或登录态，需用户微信扫码重登',
    enforcedBy: 'instruction',
    obsoleteIf: null,
  },
  {
    id: 'BIZ-06',
    title: '不导出、不入 ODMS',
    category: 'business',
    detail: '导出按钮素材从未实测，且有 0 导出红线。只走逐页抽取。',
    why: '未验证 + 明确禁止',
    enforcedBy: 'instruction',
    obsoleteIf: null,
  },

  // ============ 工具变通（bsk 升级后可能可删）============
  {
    id: 'TOOL-01',
    title: '工具回包硬截断，数据不能经过对话',
    category: 'tool-workaround',
    detail:
      '素材时代的评判：单次工具调用回包有硬上限（bsk/relay/ExecCommand 约 5 万字符），超限留头留尾、中间挖空且不报错。'
      + '整页抓取实测 31 万~71 万字符。规避：让脚本自己解析写盘，对话里只回摘要。',
    why: '当时 agent 工具的回包上限',
    enforcedBy: 'instruction',
    obsoleteIf:
      'bsk 的 extract 能把表格直接写文件、回包里不含行数据。',
    verifyBy:
      '对真实结果页跑 bsk extract table --selector "#searchTab" --format csv --out <临时文件>；'
      + '检查回包是否只含行数/列名等摘要（字符数 < 5000），且 CSV 行数与页面一致。'
      + '两项都成立则这条可删。',
    suspect: true,
  },
  {
    id: 'TOOL-02',
    title: '写一项读一项，不能用 plan 批量',
    category: 'tool-workaround',
    detail: '素材要求三条件（数据源→日期→编码）逐个设、每个设完立刻回读，不能连续写。',
    why: '当时 bsk 0.4.x 没有 plan 命令，且观察是整页快照，批量写容易"写错了不知道"',
    enforcedBy: 'instruction',
    obsoleteIf:
      'bsk 的 plan 能给每个字段独立 --expect 校验，合批不会掩盖写错。',
    verifyBy:
      '用 bsk plan 一次写两个字段（例如海关编码 + 日期），故意让第二个写错，'
      + '看 plan 是否在输入前用 --expect 拦住了；若能拦住，说明可以合批。',
    suspect: true,
  },
  {
    id: 'TOOL-03',
    title: '每个动作后都要单独 sync',
    category: 'tool-workaround',
    detail: '素材的做法是动作与观察分离，动作后手动 sync 再看结果。',
    why: 'bsk 0.4.x 的 action 与 observe 是两条命令',
    enforcedBy: 'instruction',
    obsoleteIf:
      'bsk 的 step / plan 回包里已含足够状态，独立 sync 可省。',
    verifyBy:
      '用 step 做一次翻页，检查回包的 post.context_id 与 post.observation 是否足以判断'
      + '（首行序号、页号、行数都在）；若够，则独立 sync 可省。',
    suspect: true,
  },
  {
    id: 'TOOL-04',
    title: '当前页 li 不可读，页号要从跳页框 input 读',
    category: 'tool-workaround',
    detail: 'active 的 li 不入元素表，读它会拿到空或上一项。',
    why: 'bsk 0.4.x 的元素表把 active li 漏了',
    enforcedBy: 'code',
    obsoleteIf:
      '可在 bsk 0.6.0 上直接读到当前页号，不必绕道跳页框。',
    verifyBy:
      '对真实结果页执行 bsk read --selector ".el-pager li.active" --fields-json \'[{"key":"p","read":"text"}]\'；'
      + '若返回的 p 是正确页号，说明 0.6.0 已能读，这条可降级为备选（仍保留跳页框作为 fallback）。',
    suspect: true,
  },
  {
    id: 'TOOL-05',
    title: 'bsk 借入用户标签页后必须带 --context',
    category: 'tool-workaround',
    detail: 'bsk 0.6.0 要求共享标签页的每个动作带 --context（help 原文：Required for shared-tab actions）。素材 0.4.x 的所有命令都没有这个参数。',
    why: '素材是 0.4.1 写的，本机是 0.6.0',
    enforcedBy: 'instruction',
    obsoleteIf: '仅当 bsk 版本变化时需要重新核对',
    suspect: false,
  },
  {
    id: 'TOOL-06',
    title: '提交后用整页 innerText 回读条件',
    category: 'tool-workaround',
    detail: '提交后面板自动收起，.trans-condition-conten 可能读不到，最省事的是读整个 body 的 innerText 核对顶部条件栏回显。',
    why: '提交后面板收起导致局部选择器失效',
    enforcedBy: 'instruction',
    obsoleteIf:
      '顶部条件栏有稳定独立容器，可以只读它而不用整页 innerText。',
    verifyBy:
      '提交后在结果页观察 DOM：若顶部条件回显有唯一且稳定的容器（不随面板收起而消失），'
      + '记下它的选择器，然后把指令里这一步换成读该容器。',
    suspect: true,
  },
  {
    id: 'TOOL-07',
    title: 'bsk evaluate 做只读探测要加 --unverified',
    category: 'tool-workaround',
    detail:
      'bsk 0.6.0 的 evaluate 默认要求"一次未被使用过的 strict observation"。'
      + '页面只要有一点变化（实测：面板展开时「重置」「确定」按钮的 visible 从 false 变 true）就会被拒：'
      + 'permission_denied / The strict observation changed before this action。'
      + '只读探测应该用 --unverified：不做页面比对，但仍校验控制权与标签归属，回包带 verified:false。',
    why: 'bsk 0.6.0 的 strict observation 机制对动态页面过严',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-15 实测：不加 --unverified 时被 observed_change 拒绝 4 次'],
  },
  {
    id: 'TOOL-08',
    title: 'JS 必须包成 IIFE，且从文件传入而不是拼在命令行里',
    category: 'tool-workaround',
    detail:
      '两个坑：① evaluate 的 JS 里不能有裸 return，必须是 (function(){ ... return ...; })()；'
      + '② 在 PowerShell 里用 here-string 传含中文的 JS，多次得到空输出（编码问题）。'
      + '把 JS 写进 .js 文件、用 Get-Content -Raw 读取后传给 --evaluate，稳定工作。',
    why: 'PowerShell 与命令行参数编码问题',
    enforcedBy: 'instruction',
    obsoleteIf: '换用能可靠传 UTF-8 参数的调用方式后可省',
    verifyBy: '用文件方式传入含中文的 JS，确认回包非空且中文正常。',
    suspect: false,
    evidence: ['2026-12-15 多次空输出后改为文件传入即正常'],
  },
  {
    id: 'TOOL-09',
    title: '会话 5 分钟 idle 就被回收；客户端环境变量改不了，只能心跳',
    category: 'environment',
    detail:
      'bsk 默认 session idle = 5 分钟。实测两种方案：\n'
      + '· 客户端设 BSK_SESSION_IDLE=8m → **无效**，6 分钟后照样被回收\n'
      + '· 每 60 秒 bsk sync 一次 → **有效**，8 分钟后会话仍存活\n'
      + '另外 bsk daemon start 在这个宿主里会失败（Job Object 不允许断连，os error 5），'
      + '所以不能靠重启 daemon 加 --session-idle 来解决。',
    why: 'bsk 的 idle 语义 + 宿主 Job Object 限制',
    enforcedBy: 'instruction',
    obsoleteIf: 'bsk 提供客户端可配的 idle，或宿主允许独立起 daemon',
    verifyBy:
      'bsk status --json 看 session_idle 是否可由客户端配置；'
      + '或设 BSK_SESSION_IDLE=8m 后静置 6 分钟，再用 bsk session list 看会话是否还在。',
    suspect: true,
    evidence: ['2026-12-15 对照实验：环境变量无效 / 心跳有效'],
  },

  // ============ 运行环境 ============
  {
    id: 'ENV-01',
    title: '不代登录，但可以自己开标签页（同 profile 共享登录态）',
    category: 'environment',
    detail:
      '登录需要用户微信扫码，agent 不得代为登录。'
      + '两种取页方式：\n'
      + '· 借用户已登录的标签页（tab borrow）：省一次登录，但**会话结束时若 Agent Window 被关，'
      + '借来的页会还不回去而被销毁**（实测有一次弄丢了用户的慧思标签页）。\n'
      + '· 自己开 Agent Window 标签页（navigate）：**同一 Chrome profile 的 cookie 共享，登录态照样在**（2026-12-15 实测确认）。'
      + '这种方式不会碰用户的标签页，更安全。**优先用这个。**',
    why: '凭据与授权边界；且借页有弄丢用户标签页的风险',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-15 实测：navigate 打开的标签页直接处于已登录状态'],
  },
  {
    id: 'ENV-02',
    title: '长停后会话会被回收，需重探重建',
    category: 'environment',
    detail: '跨长时间停顿 bsk 会话会消失（session not registered）。恢复：重新 session start → 重新 borrow → 重新 sync 取 context → 先补翻页。',
    why: '会话生命周期',
    enforcedBy: 'instruction',
    obsoleteIf: null,
  },
  {
    id: 'ENV-03',
    title: '谷歌约 20 次查询后出人机验证，出现即停手',
    category: 'environment',
    detail:
      '2026-12-23 实测：连续约 20 次 `site:linkedin.com/in "姓名"` 查询后，谷歌返回'
      + '「我们的系统检测到您的计算机网络中存在异常流量」验证页，出口 IP 68.166.252.182。'
      + '出现验证页必须立刻停止，不尝试任何绕过方式。'
      + '同一会话内查询控制在 10 次以内、间隔 60 秒以上、两批之间隔 6 小时。'
      + '需要批量查人时改用领英站内搜索，见 ENV-04。',
    why: '谷歌风控阈值实测在 20 次量级，且换 IP 前不会恢复',
    enforcedBy: 'instruction',
    obsoleteIf: null,
    evidence: ['2026-12-23 实测：第 20 条查询触发验证页'],
  },
  {
    id: 'ENV-04',
    title: '领英站内人员搜索只搜姓名，不要带公司名',
    category: 'environment',
    detail:
      '`https://www.linkedin.com/search/results/people/?keywords=<关键词>&origin=GLOBAL_SEARCH_HEADER`。'
      + '实测反直觉：姓名加公司名一起搜返回 0 条，只搜姓名返回 10 条。'
      + '因此关键词只放姓名，同名判定放在读结果卡片这一步做（卡片带公司名、职称、地区）。'
      + '只在已登录状态下可用。岗位查人可以走这条路替代谷歌，不受 ENV-03 的查询次数限制。',
    why: '姓名加公司名会把结果全部过滤掉',
    enforcedBy: 'instruction',
    obsoleteIf: '领英搜索支持姓名加公司名的组合检索时',
    evidence: ['2026-12-23 实测：20 人逐个站内搜，命中 16 个有效主页'],
  },
  {
    id: 'TOOL-10',
    title: '插件不许带第三方依赖：xlsx 只能用 node:zlib 手解 ZIP',
    category: 'environment',
    detail:
      'DSH 插件跑在宿主进程里，装依赖等于改宿主的 node_modules，升级宿主时会冲突。'
      + '所以 exceljs / xlsx / cheerio 这类库一个都不能引。读 xlsx 的做法：'
      + 'EOCD 回扫 66KB 找中央目录 → 逐条读压缩方法 → method 0 直接切片、method 8 用 inflateRawSync，'
      + '然后只解 xl/workbook.xml、xl/_rels/workbook.xml.rels、xl/worksheets/sheetN.xml、xl/sharedStrings.xml 四个文件。'
      + 'zip64 与加密文件直接报 400，不尝试支持。',
    why: '插件与宿主共用一套 node_modules，加依赖会在宿主升级时炸掉',
    enforcedBy: 'code',
    obsoleteIf: 'DSH 提供插件级依赖隔离（per-plugin node_modules）时',
    verifyBy:
      '看 plugin/package.json 的 dependencies 是否为空；'
      + '宿主升级后跑 plugin/run-tests.mjs，看 importer.mjs 是否仍全过。',
    suspect: false,
    evidence: ['2026-12-24 手写 ZIP + inflateRawSync，39 项解析测试全过，package.json 无 dependencies'],
  },
]

/** 按类别分组，便于阅读。 */
export function rulesByCategory() {
  const groups = {}
  for (const rule of RULES) {
    (groups[rule.category] || (groups[rule.category] = [])).push(rule)
  }
  return groups
}

/** 所有"可能因为工具升级而过期"的条目。 */
export function suspectRules() {
  return RULES.filter((r) => r.suspect === true).map((r) => ({
    id: r.id,
    title: r.title,
    obsoleteIf: r.obsoleteIf,
    verifyBy: r.verifyBy || null,
  }))
}

/** 统计：插件强制几条、只写在指令里几条。 */
export function ruleStats() {
  const byCategory = {}
  const byEnforcement = { code: 0, instruction: 0 }
  for (const rule of RULES) {
    byCategory[rule.category] = (byCategory[rule.category] || 0) + 1
    byEnforcement[rule.enforcedBy] = (byEnforcement[rule.enforcedBy] || 0) + 1
  }
  return {
    total: RULES.length,
    byCategory,
    byEnforcement,
    suspect: RULES.filter((r) => r.suspect === true).length,
  }
}
