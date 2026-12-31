window.__ModuleLoader__.load({
  id: 'dsh-trade-lead',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useCallback, useRef } = React

    const NS = 'dsh-trade-lead'
    const PANEL_ID = 'trade-lead'
    const API = '/trade-lead'
    /** 后台任务轮询间隔。清单里标了 async 的操作走 /jobs，前端按这个间隔问状态。 */
    const JOB_POLL_MS = 600

    // 会话镜像宽度：只在本插件名下保存，不碰全局布局。
    // 默认 420，范围 320–840（840 是两倍默认宽度），左列至少留 360。
    const MIRROR_W_DEFAULT = 420
    const MIRROR_W_MIN = 320
    const MIRROR_W_MAX = 840
    const MIRROR_LEFT_MIN = 360
    const MIRROR_W_KEY = 'dsh-trade-lead:mirrorWidth'

    // ---------- 文案 ----------
    const DICT = {
      zh: {
        nav: '外贸客户开发',
        title: '外贸客户开发',
        subtitle: '批次 → 账户 → 决策人 → 触达，全链路进度与画像分层',
        mirrorOpen: '会话',
        mirrorClose: '收起会话',
        mirrorHint: '在面板右侧打开当前会话，与原生对话同一份状态',
        mirrorResize: '拖动调整会话宽度，双击恢复默认',
        tabPipeline: '流水线看板',
        tabScore: '画像评分卡',
        tabPeople: '线索池',
        tabOps: '操作台',
        refresh: '刷新',
        loading: '加载中…',
        empty: '暂无数据',
        emptyHint: '先用 Agent 工具建一个批次并导入采集数据，这里就会出现账户。',
        error: '加载失败',
        retry: '重试',
        batch: '批次',
        allBatches: '全部批次',
        productLine: '产品线',
        total: '账户总数',
        stale: '停滞',
        stage: '阶段',
        count: '数量',
        avgDays: '平均停留',
        staleCount: '停滞数',
        days: '天',
        company: '公司',
        country: '国家',
        score: '画像分',
        tier: '层级',
        confidence: '置信度',
        nextAction: '下一步',
        failReason: '失败原因',
        personalEmail: '人名邮箱',
        roleEmail: '角色邮箱',
        pool: '池',
        gates: '硬门槛',
        parts: '评分维度',
        passed: '通过',
        failed: '未通过',
        pending: '待核',
        // 待补证与待核分开：一个是材料没采回来，一个是属性要人去核实
        needsEvidence: '待补证',
        basis: '依据',
        detail: '详情',
        back: '返回列表',
        dmu: '决策人',
        // 四层改造：职能标签与关系标签分开显示，一个人可以同时有多个职能标签
        decision: '拍板管钱',
        purchasing: '采购经办',
        technical: '技术把关',
        user_dept: '使用部门',
        company_window: '公司窗口',
        noTag: '未判定职能',
        tagBasis: '标签依据',
        isDecisionMaker: '是否拍板',
        dmYes: '已确认拍板',
        dmNo: '确认不拍板',
        dmPending: '待确认',
        relationship: '关系',
        championRel: '内部推动者',
        blocker: '阻碍者',
        neutral: '中立',
        untouched: '未接触',
        roleBasis: '判定依据',
        evidence: '证据链',
        evidenceUnknown: '来源未知（这条记录没有可回溯的采集来源）',
        evidenceStrength: '强度',
        evidenceStrong: '可回溯',
        evidenceWeak: '不可回溯',
        confidence: '置信度',
        noContact: '尚未挖到决策人',
        emailType: '类型',
        verifyStatus: '验证',
        typePersonal: '人名',
        typeRole: '角色',
        typeCompany: '公司名',
        typeCatchall: '全收',
        typeUnknown: '判不了',
        kpiTitle: '指标与目标',
        target: '目标',
        current: '当前',
        warn: '告警',
        noTarget: '未设目标',
        touches: '触达记录',
        stageLog: '阶段历史',
        sequenceStep: '第几封',
        scoreTitle: '画像分构成',
        weight: '满分',
        accountList: '账户',
        selectAccount: '选择左侧账户查看详情',
        source: '来源',
        at: '时间',
        gap: '缺口',
        gapText: '缺决策人',
        domain: '域名',
        updatedAt: '更新于',
        refreshed: '已刷新',
        staleThreshold: '停滞阈值',
        staleThresholdValue: '采集/清洗/打分 2 天 · 深挖 5 天 · 验证/入池 3 天',
        noDmu: '无决策人',
        hasDmu: '有',
        sortHint: '默认按「停滞 → 画像分」排序',
        sortBy: '排序',
        sortDefault: '停滞优先',
        sortScore: '画像分',
        sortDays: '停留天数',
        sortPersonal: '人名邮箱',
        onlyStale: '只看停滞',
        all: '全部',
        verifyOk: '已验证',
        threshold: '阈值',
        natureTerminal: '终端制造',
        natureChannelA: '渠道·授权代理',
        natureChannelB: '渠道·独立分销',
        natureTrader: '纯贸易',
        natureUnknown: '未判定',
        verifyUnverified: '未验证',
        verifyMxOk: 'MX 通',
        verifySmtpValid: 'SMTP 通',
        verifySmtpInvalid: 'SMTP 不通',
        verifyCatchall: '全收·验不出',
        verifyTimeout: '超时',
        verifyHardBounce: '硬退',
        verifySoftBounce: '软退',
        scorecardEmpty: '还没有账户被评分',
        scorecardEmptyHint: '先导入采集数据，再运行 trade_lead_score 打分，A/B/C/D 四池就会出现在这里。',
        peopleEmptyHint: '先从流水线看板或画像评分卡点进一个账户，这里会显示它的决策人档案。',
        docTitle: '流水线看板',
        docSub: '每条客户在哪一阶段、卡了多久、还缺什么',
        docTitle2: '画像评分卡',
        docSub2: '每条产品线用自己的评分卡：门槛与权重按品类定义，G6 在不同线上考的不是同一件事',
        docTitle3: '线索池',
        docSub3: '职能标签、拍板三态、每个邮箱的类型与验证状态、证据链与可信度',
        docTitle4: '操作台',
        docSub4: '按清单渲染的表单，提交后直接调用后端既有接口',
        // 操作台：清单里每条操作自带确认与结果形状，前端只做渲染
        opsGroupEmpty: '该分组暂无操作',
        opsSubmit: '执行',
        opsRunning: '执行中',
        opsConfirm: '确认',
        opsCancel: '取消',
        opsReason: '原因',
        opsReasonRequired: '退回或排除必须填写原因',
        opsPreviewTitle: '预览结果',
        opsPreviewLoading: '正在预览',
        opsResult: '执行结果',
        opsHintFields: '该操作需要填写的字段',
        opsHintRaw: '该操作接收完整 JSON 请求体',
        opsArchived: '已归档批次',
        opsArchiveNote: '归档说明',
        opsAccountsUnder: '该批次下有 {n} 个账户',
        // 长任务走后台：提交后拿任务号，前端按固定间隔问一次状态
        opsJobQueued: '该操作已转为后台任务',
        opsJobRunning: '后台执行中',
        opsJobDone: '已完成',
        opsJobFailed: '后台执行失败',
        opsJobPollError: '查询任务状态失败',
        opsFileNone: '未选择文件',
        opsFileReadFailed: '读取文件失败',
        lineSwitching: '切换中',
        lineSwitchFailed: '切换产品线失败',
        autoRefresh: '自动刷新',
        autoRefreshOff: '关闭',
        autoRefreshSeconds: '{n} 秒',
        byProductLine: '按产品线分组',
        tuneOpen: '调整评分卡…',
        tuneTitle: '评分卡微调',
        tuneClose: '收起',
        tuneHint: '维度满分、分层阈值、门槛的 unknown 策略可以改；门槛规则本身不在这里改，换了等于换产品逻辑。保存只是存成草稿，不生效也不重算；发布之后这条线的账户才会按新版重算。',
        gatesTitle: '硬门槛',
        gatesHint: '门槛判不出来（缺编码、缺描述）时按这里的策略处置。require_evidence 不降层，只把账户放进待补证名单；cap_tier 最高压到 B。',
        gatePolicy: 'unknown 策略',
        gatePolicyUnset: '未设置（缺省 cap_tier）',
        gatePolicyEvidence: 'require_evidence · 不降层',
        gatePolicyCap: 'cap_tier · 最高 B',
        gatePolicyNa: '这条门槛只出过或不过，策略对它没有作用',
        gateRulesFixed: '规则不可改',
        // 词典分区。五个文本域一行一条，与从表格里整段粘贴的方式一致：这里改的是
        // 几十上百个词，逐个输入框排下来既占地方，也没法整段贴进来。
        dictTitle: '词典',
        dictHint: '一行一条。品类词决定 G2，编码白名单决定 G3，改完发布就会改变这条线的分层，所以词表与权重存在同一个版本里，能追溯。',
        dictCategory: '品类词（G2 用它判断描述里有没有本品类）',
        dictCodeInclude: '编码白名单 include（G3 只认这些 8 位编码）',
        dictCodeExclude: '编码白名单 exclude（命中即排除）',
        dictSoftware: '软件载体词（描述里有这些词说明不是买硬件）',
        dictPeer: '同行/原厂词（清洗时剔除）',
        dictNonBusiness: '非生产主体词（物流、地产、档口等）',
        dictFromVersion: '词表来自生效版本',
        dictFromConfig: '词表来自配置文件（这条线还没存过词表的版本）',
        dictEmptyForbidden: '品类词与白名单 include 不能清空：清空等于把 G2、G3 关掉',
        // 关键人策略分区。这里只读：它回答「先找谁」，实现上是岗位词表加五条
        // 优先序列，改它要动配置文件和测试。之所以展示，是因为档案页的联系人
        // 顺序按它排，不显示的话「为什么采购排在老板前面」解释不了。
        roleTitle: '关键人策略',
        roleHint: '按主体性质决定先联系哪一类岗位。档案页与线索池的联系人顺序按这张表排，这里只读，改词表要动配置文件。',
        roleNature: '主体性质',
        rolePriorityOrder: '联系顺序',
        roleAccountNature: '本账户按「{n}」排',
        dimension: '维度',
        current: '当前',
        newMax: '改为',
        sumLabel: '合计',
        previewBtn: '预览影响',
        saveBtn: '存为草稿',
        publishBtn: '发布并重算',
        retireBtn: '退休此版本',
        rollbackBtn: '回滚到此版本',
        mustPreview: '先预览才能存草稿',
        previewDone: '预览完成',
        accountsScored: '家已打分账户参与计算',
        savedHint: '已存为草稿，尚未生效。发布之后这条线的账户才会按新版重算。',
        publishedHint: '已发布，正在按新权重重算这条线的所有账户',
        retiredHint: '已退休。这条线退回配置文件兜底，已打的分不改。',
        rolledBackHint: '已回滚并发布为新版本，正在重算这条线',
        activeVersion: '生效版本',
        noVersion: '配置文件兜底（分上没有版本号）',
        pendingDraft: '未发布草稿',
        versionsTitle: '版本历史',
        versionsHint: '发布过的版本权重不可改，要改只能新建草稿。已打的分记着当时用的版本，改权重不会追溯改写。',
        statusDraft: '草稿',
        statusPublished: '生效中',
        statusRetired: '已退休',
        engineVersion: '引擎口径',
        versionTotalMax: '满分',
        supersededBy: '被替换为',
        fallbackConfig: '配置文件兜底',
        // 覆盖率与「未评估」标记是两件事：分数回答「拿到多少分」，
        // 覆盖率回答「有几个维度真算过」。只看分数读不出低分是规模小还是没材料。
        dimUnknown: '未评估',
        dimPartial: '部分数据',
        coverage: '覆盖',
        // 占位符沿用文件里现有的 .replace('{n}', ...) 写法；语序按中文来写，
        // 英文那边另写一句，不要在代码里拼词。
        // 括号里那句必须写明是「按权重」，否则读者会拿 {known}/{all} 去除百分比：
        // coverage 的分母是权重合计，不是维度个数，3/5 与 80% 同时出现看着像算错。
        coverageHint: '覆盖率 {pct}%（按权重计；{all} 个维度里 {known} 个有据可查）',
        // 单位放在文案里带占位符，中英各写各的语序；拼在调用处会出现
        // 英文句尾多一个「分」。
        normalizedScore: '按已评估维度归一 {n} 分',
        evalHistory: '评估历史',
        evalHistoryHint: '每次重算留一条，最多 5 条；内容完全相同的连续重算只更新时间',
        evalTime: '时间',
        evalVersion: '版本',
        evalScore: '分数',
        evalCoverage: '覆盖',
        evalTier: '层级',
        avgCoverage: '平均覆盖',
        retireReason: '退休原因（可留空）',
        confirmPublish: '发布后这条线所有账户会按新版重算，确认发布？',
        confirmRetire: '退休后这条线退回配置文件兜底，确认退休？',
        confirmRollback: '回滚会把这一版复制成新版本并立即发布，这条线会按它重算，确认回滚？',
        actions: '操作',
        savedAt: '时间',
        statusCol: '状态',
        impactTitle: '分层变化',
        noMove: '没有账户改变分层',
        tunerSaved: '已保存',
        qualityTitle: '关键人可信度',
        quality: '可信度',
        qualityHigh: '可信度高',
        qualityMedium: '可信度中',
        qualityLow: '可信度低',
        qualityFactors: '构成',
        qualityRole: '职能',
        qualityChannel: '渠道',
        qualityVerify: '验证',
        qualityComplete: '完整度',
        qualityReach: '可达度',
        qualityVetoed: '已剔除通道',
        qualityReason: '说明',
        // 分数回答"这个人值不值得跟"，邮箱标签回答"今天能不能发信"，两件事分开显示
        emailSendable: '可发开发信',
        emailMissing: '缺邮箱',
        emailDead: '邮箱无效',
        reachVia: '可触达',
        contactRoutes: '联系方式',
        routeEmail: '邮箱',
        routePhone: '电话',
        routeWhatsapp: 'WhatsApp',
        routeLinkedin: 'LinkedIn',
        routeSocial: '其他社交',
        socialsLabel: '社交通道',
        // 通道全貌：把八档通道按顺序摆出来，有的标值、没有的标「缺」。
        // 只列「有什么」看不出缺什么，而缺哪一个决定下一步去补哪条渠道。
        channelOverview: '通道全貌',
        channelHas: '有',
        channelMissing: '缺',
        standardChannel: '本国标准',
        otherChannels: '其他通道',
        recordOnly: '仅记录，不计分',
        socialStandardsTitle: '各国标准社交通道',
        noRoutes: '无任何联系方式',
        channelLabel: '渠道',
        channelsTitle: '关键人挖掘渠道',
        channelsSub: '按可信度排序；前一个拿不到才降级到下一个',
        channelTrustLabel: '可信度',
        waterfallLabel: '瀑布顺序',
        lotsMissing: '待补',
        scoreOf: '满分',
        gatesOf: '本线门槛',
        dimsOf: '本线维度',
        pending_: '待核',
        productionTitle: '生产属性与主体性质',
        productionVerified: '核验通过',
        productionRejected: '核验未通过',
        productionPending: '核验中',
        productionUnchecked: '未核验',
        productionNoCheck: '这家还没有生产属性核验记录，G7 按未通过计分，结论要等核验跑完。',
        verdictLabel: '核验结论',
        signalsLabel: '命中词',
        signalProduction: '生产信号',
        signalCertification: '认证',
        signalTrade: '贸易迹象',
        pagesLabel: '抓取页面',
        pageTitle: '标题',
        bodyLength: '正文长度',
        pageLimit: '只显示前 4 条',
        entityNatureLabel: '主体性质',
        natureScoreLabel: '得分',
        lineReadOnlyHint: '产品线在一轮里固定，改动走配置',
        leadSearch: '搜客户名 / 联系人名 / 职位',
        leadCapLabel: '联系方式',
        leadCapAll: '全部联系方式',
        leadCapMail: '有可发邮箱',
        leadCapSocial: '仅社交通道',
        leadCapLi: '仅 LinkedIn',
        leadCapNone: '暂无联系方式',
        leadCapMailShort: '邮箱',
        leadCapSocialShort: '社交',
        leadCapLiShort: 'LinkedIn',
        leadCapNoneShort: '无',
        leadCount: '共 {n} 户',
        leadEmpty: '没有符合条件的客户',
        leadColCompany: '客户',
        leadColCountry: '国家 / 城市',
        leadColSource: '线索来源',
        leadColFirstSeen: '发现时间',
        leadColStatus: '客户状态',
        leadDevStatus: '开发状态',
        leadDevNew: '待开发',
        leadDevWorking: '跟进中',
        leadDevAwaitingReply: '已发信待回复',
        leadDevReplied: '已回复',
        leadDevUpdatedAt: '上次变更',
        leadCity: '城市',
        leadCityMissing: '城市未采集',
        leadDomainMissing: '域名未确认',
        leadWebsite: '网站',
        leadShipment: '提单',
        leadShipmentValue: '{n} 单 / {m} 个供应商',
        leadUnitPeople: '{n} 人',
        leadUnitTouches: '{n} 条',
        leadClose: '关闭',
        leadTabSummary: '概况',
        leadTabContacts: '联系人',
        leadTabFollow: '跟进',
        leadTabSource: '来源',
        leadProfile: '画像与层级',
        leadTierBasis: '判定依据',
        leadEvaluatedWith: '评分版本',
        leadNoVersion: '配置文件兜底（无版本号）',
        leadReach: '联系能力',
        leadContacts: '联系人',
        leadDmConfirmed: '已确认拍板',
        leadEmailReady: '可直接发信',
        leadTouchCount: '触达记录',
        leadStageTimeline: '阶段轨迹',
        leadSendTimeline: '发送与回复',
        leadNoStageLog: '暂无阶段轨迹',
        leadNoTouch: '尚未发过开发信。发信后这里显示每封信的时间、收件人、送达与回复。',
        leadNoContacts: '该客户还没有联系人。点「一键补全」产一段提示词，写进会话让它跑官网收割与环球搜收割。',
        leadEmailOnly: '（仅邮箱，无姓名）',
        leadStrengthStrong: '可回溯',
        leadStrengthWeak: '不可回溯',
        leadActDevelop: '一键开发',
        leadActEnrich: '一键补全',
        leadActPending: '生成提示词，写进批次会话的草稿框',
        leadActEnrichHint: '逐家跑域名核验、官网收割、环球搜、邮箱验证与生产属性核验，跑完统一重算分层',
        leadSelectAll: '全选',
        leadSelectRow: '选择 {name}',
        leadBulkSelected: '已选 {n} 家',
        leadBulkClear: '取消选择',
        leadBulkStatus: '更新状态',
        // 域名复核：候选表是「这家到底是谁」的举证，四个动作都落在选中的那一条上。
        // 整表一起确认没有意义——人工签字要能指向具体一个域名。
        domainReviewOpen: '域名未确认，查看候选',
        domainCandidates: '候选域名',
        domainNoCandidate: '这个账户还没有候选域名，先跑一次域名解析。',
        domainRanNoCandidate: '本轮跑过域名解析，但一个候选都没留下，重跑一次域名解析。',
        domainTier: '档位',
        domainPageTitle: '页面标题',
        domainNoTitle: '无标题',
        domainBodyChars: '字',
        domainFetchFailed: '抓取失败',
        domainParked: '停放页',
        domainCountryMismatch: '国家不符',
        domainConfirmOwn: '确认归属',
        domainMarkRelated: '标为关联企业',
        domainReject: '不是这家',
        domainHumanReason: '人工理由（可空）',
        domainSaved: '已记录：{n}',
        domainVerdictConfirmed: '已确认',
        domainVerdictLikely: '疑似这家',
        domainVerdictRelated: '关联企业',
        domainVerdictNone: '不成立',
        domainVerdictRejected: '已否决',
        domainSrcEmail: '已知邮箱域名',
        domainSrcHuisi: '慧思站点',
        domainSrcSerpExact: '检索精确命中',
        domainSrcSerpFeature: '检索特征命中',
        domainSrcPattern: '域名拼猜',
        domainSrcUnknown: '来源未知',
        domainReviewFilter: '待复核域名（{n}）',
        domainReviewHint: '只显示域名未确认、机器给了倾向结论的账户',
        domainReviewUnavailable: '这个后端版本还没把待复核标记放进总览，筛选暂不可用',
        // 业务简介：G2 判品类时也读这段文字，不只是给人看的补充说明。
        briefTitle: '业务简介',
        briefMissing: '尚未采集。点「一键补全」产提示词补上',
        briefByAgent: '由 Agent 补写',
        briefSourceAbout: '官网关于页',
        briefSourceMeta: '网页描述标签',
        briefSourceOg: '分享卡片描述',
        briefSourceBlock: '首页正文',
        briefSourceAgent: 'Agent 补写',
        briefSourceUnknown: '未知',
        // 批次与会话：一个批次一条会话，切批次跟着切会话。
        newBatch: '新建批次',
        newBatchHint: '建一个批次，同时开一条新会话并把它绑到该批次',
        sessBoundK: '会话',
        sessUnbound: '未绑定会话',
        sessOpen: '打开',
        sessOpenHint: '切换界面到这条会话，然后回到本面板',
        sessBrief: '作业说明',
        sessBriefHint: '查看这条会话开局的系统提示内容',
        sessUnbind: '解绑',
        sessUnbindHint: '解除本批次与这条会话的绑定',
        sessBindCurrent: '绑定到当前会话',
        sessBindCurrentHint: '把当前正在用的会话绑到本批次',
        sessBound: '已把当前会话绑到本批次',
        sessUnboundDone: '已解绑。以后切到本批次不再跳会话',
        sessNoCurrent: '当前没有打开的会话，先切到一条会话再绑定',
        sessNoService: '宿主没有提供会话服务，绑定与切会话不可用',
        // 新建批次弹窗
        dlgCreateTitle: '新建批次',
        dlgCreateSub: '一个批次一条会话。创建后自动开一条空白会话，把作业说明写好并绑定到这个批次。',
        dlgClose: '关闭',
        fldName: '批次名称',
        fldNameAuto: '自动由下方国家、产品线、时间窗拼出，也可手改',
        fldNameManual: '已手改，下方国家与时间窗变化不再改名',
        fldNameReset: '恢复自动命名',
        fldLine: '产品线',
        fldLineFixed: '（当前产品线，不可在此处切换）',
        fldCountry: '国家',
        fldHs: 'HS 编码',
        fldHsHint: '多个编码用逗号隔开，8 位。',
        fldWindow: '时间窗',
        winWait: '已选起点 {from}，再点一个月份定终点',
        winHint: '点一个月份定起点，再点一个月份定终点；也可用左侧快捷区间',
        quickThisMonth: '本月',
        quickYtd: '今年至今',
        quickM6: '最近六个月',
        quickY1: '最近1年',
        quickY2: '最近2年',
        quickY3: '最近3年',
        pickPrevYear: '上一年',
        pickNextYear: '下一年',
        createFoot: '创建后不再询问，直接进入新会话',
        createCancel: '取消',
        createOk: '创建并新开会话',
        created: '已创建 {id}。作业提示词已写进新会话草稿框，去会话里点发送',
        createdUnbound: '已创建 {id}，但没能新开会话，该批次处于未绑定状态',
        createFailed: '新建批次失败',
        // 作业说明与提示词弹窗
        dlgBriefTitle: '新会话开局看到的作业说明',
        dlgBriefSub: '这是系统提示里的内容，不是发给模型的一次性消息。绑定之后，这条会话每一轮都带着它。',
        briefUnbound: '本批次未绑定会话，这段文字目前不会进入任何会话。',
        briefLoading: '正在读取作业说明…',
        briefFoot: '篇幅约一屏，不挤占作业指令',
        briefFailed: '读取作业说明失败',
        dlgPromptTitle: '{act} · 生成提示词',
        dlgPromptSub: '按钮不直接跑任务：把提示词写进该批次会话的草稿框，你点发送后由 Agent 执行，结果写回插件。',
        promptToBound: '写入会话 {sid} 的草稿框',
        promptToCurrent: '本批次未绑定会话，写入当前会话的草稿框',
        promptAppend: '方式：追加，不覆盖已有草稿',
        promptCopy: '复制',
        promptCopied: '已复制提示词',
        promptWrite: '写入会话草稿',
        promptWrote: '已写入会话草稿（{sid}）。去会话里点发送，Agent 会按提示词执行',
        promptWriteFailed: '写草稿失败',
        promptNoSession: '本批次未绑定会话，当前也没有打开的会话，无处可写',
        sessCurrent: '当前会话',
        createNoCountry: '国家没填，先填国家再创建',
        actEnrich: '一键补全',
        actDevelop: '一键开发',
        actStatus: '更新状态',
        actEnrichSub: '官网收割 + 环球搜收割，只写采购与决策职能',
        actDevelopSub: '写业务简介、定域名、判生产属性，再重跑打分',
        actStatusSub: '把开发状态改成 {label}',
      },
      en: {
        nav: 'Trade lead',
        title: 'Trade lead development',
        subtitle: 'Batch to account to decision maker to touch, with fit tiering and pipeline progress',
        mirrorOpen: 'Chat',
        mirrorClose: 'Collapse chat',
        mirrorHint: 'Open the current conversation beside this panel; it shares state with the native chat',
        mirrorResize: 'Drag to resize the chat column, double-click to reset',
        tabPipeline: 'Pipeline',
        tabScore: 'Fit scorecard',
        tabPeople: 'Lead pool',
        tabOps: 'Operations',
        refresh: 'Refresh',
        loading: 'Loading…',
        empty: 'No data',
        emptyHint: 'Create a batch and import collected rows with the agent tools; accounts appear here.',
        error: 'Failed to load',
        retry: 'Retry',
        batch: 'Batch',
        allBatches: 'All batches',
        productLine: 'Product line',
        total: 'Accounts',
        stale: 'Stale',
        stage: 'Stage',
        count: 'Count',
        avgDays: 'Avg days',
        staleCount: 'Stale',
        days: 'd',
        company: 'Company',
        country: 'Country',
        score: 'Score',
        tier: 'Tier',
        confidence: 'Confidence',
        nextAction: 'Next action',
        failReason: 'Blocked by',
        personalEmail: 'Personal',
        roleEmail: 'Role',
        pool: 'Pool',
        gates: 'Gates',
        parts: 'Dimensions',
        passed: 'Passed',
        failed: 'Failed',
        pending: 'Pending',
        needsEvidence: 'Needs evidence',
        basis: 'Basis',
        detail: 'Detail',
        back: 'Back',
        dmu: 'Decision maker',
        decision: 'Budget owner',
        purchasing: 'Purchasing',
        technical: 'Technical',
        user_dept: 'User dept',
        company_window: 'Company window',
        noTag: 'Untagged',
        tagBasis: 'Tag basis',
        isDecisionMaker: 'Decides',
        dmYes: 'Confirmed decider',
        dmNo: 'Confirmed not decider',
        dmPending: 'Pending',
        relationship: 'Relationship',
        championRel: 'Champion',
        blocker: 'Blocker',
        neutral: 'Neutral',
        untouched: 'Untouched',
        roleBasis: 'Role basis',
        evidence: 'Evidence',
        evidenceUnknown: 'Source unknown (no traceable collection origin for this record)',
        evidenceStrength: 'Strength',
        evidenceStrong: 'traceable',
        evidenceWeak: 'not traceable',
        confidence: 'Confidence',
        noContact: 'No decision maker found yet',
        emailType: 'Type',
        verifyStatus: 'Verify',
        typePersonal: 'personal',
        typeRole: 'role',
        typeCompany: 'company name',
        typeCatchall: 'catch-all',
        typeUnknown: 'undecidable',
        kpiTitle: 'Metrics and targets',
        target: 'Target',
        current: 'Current',
        warn: 'Warning',
        noTarget: 'No target',
        touches: 'Touches',
        stageLog: 'Stage history',
        sequenceStep: 'Step',
        scoreTitle: 'Score breakdown',
        weight: 'Max',
        accountList: 'Accounts',
        selectAccount: 'Select an account to inspect',
        source: 'Source',
        at: 'At',
        gap: 'Gap',
        gapText: 'missing decision maker',
        domain: 'Domain',
        updatedAt: 'Updated',
        refreshed: 'Refreshed',
        staleThreshold: 'Stale after',
        staleThresholdValue: 'S1-S3 2d · S4 5d · S5-S6 3d',
        noDmu: 'no decision maker',
        hasDmu: 'yes',
        sortHint: 'Sorted by stale, then fit score',
        sortBy: 'Sort',
        sortDefault: 'Stale first',
        sortScore: 'Fit score',
        sortDays: 'Days in stage',
        sortPersonal: 'Personal emails',
        onlyStale: 'Stale only',
        all: 'All',
        verifyOk: 'verified',
        threshold: 'threshold',
        natureTerminal: 'Terminal manufacturer',
        natureChannelA: 'Channel, authorised distributor',
        natureChannelB: 'Channel, independent distributor',
        natureTrader: 'Trading only',
        natureUnknown: 'Unclassified',
        verifyUnverified: 'unverified',
        verifyMxOk: 'MX ok',
        verifySmtpValid: 'SMTP valid',
        verifySmtpInvalid: 'SMTP invalid',
        verifyCatchall: 'catch-all',
        verifyTimeout: 'timeout',
        verifyHardBounce: 'hard bounce',
        verifySoftBounce: 'soft bounce',
        scorecardEmpty: 'No scored accounts yet',
        scorecardEmptyHint: 'Import collected rows and run trade_lead_score; the A/B/C/D pools appear here.',
        peopleEmptyHint: 'Open an account from the pipeline board or the scorecard to see its decision makers.',
        docTitle: 'Pipeline board',
        docSub: 'Where each account sits, how long it has been stuck and what it still lacks',
        docTitle2: 'Fit scorecard',
        docSub2: 'Each product line has its own scorecard; the sixth gate checks a different thing per line',
        docTitle3: 'Lead pool',
        docSub3: 'Function tags, decision-maker state, each email type, verification state, evidence chain and trust score',
        docTitle4: 'Operations',
        docSub4: 'Forms rendered from a manifest; submit calls the existing backend routes',
        opsGroupEmpty: 'No operation in this group',
        opsSubmit: 'Run',
        opsRunning: 'Running',
        opsConfirm: 'Confirm',
        opsCancel: 'Cancel',
        opsReason: 'Reason',
        opsReasonRequired: 'Moving back or excluding needs a reason',
        opsPreviewTitle: 'Preview',
        opsPreviewLoading: 'Loading preview',
        opsResult: 'Result',
        opsHintFields: 'Fields this operation takes',
        opsHintRaw: 'This operation takes a full JSON body',
        opsArchived: 'Archived batches',
        opsArchiveNote: 'Archive note',
        opsAccountsUnder: 'This batch has {n} accounts',
        opsJobQueued: 'Queued as a background job',
        opsJobRunning: 'Running in background',
        opsJobDone: 'Done',
        opsJobFailed: 'Background run failed',
        opsJobPollError: 'Failed to read job status',
        opsFileNone: 'No file chosen',
        opsFileReadFailed: 'Failed to read the file',
        lineSwitching: 'Switching',
        lineSwitchFailed: 'Switching product line failed',
        autoRefresh: 'Auto refresh',
        autoRefreshOff: 'Off',
        autoRefreshSeconds: '{n}s',
        byProductLine: 'By product line',
        tuneOpen: 'Adjust scorecard weights…',
        tuneTitle: 'Scorecard tuning',
        tuneClose: 'Close',
        tuneHint: 'Dimension maxima, tier thresholds and each gate policy are editable here. The gate rules themselves are not: changing what a gate checks is a product-logic change. Saving only writes a draft: nothing is rescored until you publish.',
        gatesTitle: 'Hard gates',
        gatesHint: 'How a gate behaves when its input is missing (no HS code, no description). require_evidence keeps the tier and only queues the account for evidence; cap_tier caps it at B.',
        gatePolicy: 'Pending policy',
        gatePolicyUnset: 'Unset (defaults to cap_tier)',
        gatePolicyEvidence: 'require_evidence, no tier cap',
        gatePolicyCap: 'cap_tier, B at most',
        gatePolicyNa: 'This gate only returns pass or fail; a policy has no effect',
        gateRulesFixed: 'rule fixed',
        dictTitle: 'Word lists',
        dictHint: 'One entry per line. Category words drive G2 and the code whitelist drives G3, so publishing a '
          + 'change moves tiers; that is why the lists are snapshotted into the same version as the weights.',
        dictCategory: 'Category words (G2 looks for these in the description)',
        dictCodeInclude: 'Code whitelist include (G3 accepts only these 8-digit codes)',
        dictCodeExclude: 'Code whitelist exclude (a hit is excluded)',
        dictSoftware: 'Software-carrier words (a hit means hardware is not what they buy)',
        dictPeer: 'Peer / original-manufacturer words (dropped by cleaning)',
        dictNonBusiness: 'Non-producer words (logistics, property, market stalls)',
        dictFromVersion: 'Word lists come from the active version',
        dictFromConfig: 'Word lists come from the config file (this line has no version carrying lists yet)',
        dictEmptyForbidden: 'Category words and whitelist include cannot be empty: that switches G2 and G3 off',
        roleTitle: 'Contact-first policy',
        roleHint: 'Which job function to contact first, by entity nature. The contact order in the account and the '
          + 'lead list follows this table; it is read-only here, editing the word lists means editing the config file.',
        roleNature: 'Entity nature',
        rolePriorityOrder: 'Contact order',
        roleAccountNature: 'This account is ordered by "{n}"',
        dimension: 'Dimension',
        current: 'Current',
        newMax: 'New max',
        sumLabel: 'Total',
        previewBtn: 'Preview impact',
        saveBtn: 'Save as draft',
        publishBtn: 'Publish and rescore',
        retireBtn: 'Retire this version',
        rollbackBtn: 'Roll back to this version',
        mustPreview: 'Preview before saving a draft',
        previewDone: 'Preview ready',
        accountsScored: 'scored accounts included',
        savedHint: 'Saved as a draft. Not in effect yet; publish it to rescore this line.',
        publishedHint: 'Published; rescoring every account of this line with the new weights',
        retiredHint: 'Retired. This line falls back to the config scorecard; existing scores unchanged.',
        rolledBackHint: 'Rolled back and published as a new version; rescoring this line',
        activeVersion: 'Active version',
        noVersion: 'Config fallback (scores carry no version id)',
        pendingDraft: 'Unpublished draft',
        versionsTitle: 'Version history',
        versionsHint: 'A published version is immutable; changing weights means creating a new draft. Existing scores keep the version they were computed with.',
        statusDraft: 'draft',
        statusPublished: 'active',
        statusRetired: 'retired',
        engineVersion: 'Engine',
        versionTotalMax: 'Total max',
        supersededBy: 'Replaced by',
        fallbackConfig: 'Config fallback',
        dimUnknown: 'not assessed',
        dimPartial: 'partial data',
        coverage: 'coverage',
        coverageHint: 'coverage {pct}% (by weight; {known} of {all} dimensions assessed)',
        normalizedScore: 'normalized over assessed dimensions: {n}',
        evalHistory: 'Evaluation history',
        evalHistoryHint: 'One entry per rescore, at most 5; identical consecutive rescores only update the time',
        evalTime: 'When',
        evalVersion: 'Version',
        evalScore: 'Score',
        evalCoverage: 'Coverage',
        evalTier: 'Tier',
        avgCoverage: 'avg coverage',
        retireReason: 'Retire reason (optional)',
        confirmPublish: 'Publishing rescores every account on this line. Continue?',
        confirmRetire: 'Retiring falls back to the config scorecard. Continue?',
        confirmRollback: 'Rolling back copies this version into a new one and publishes it, rescoring the line. Continue?',
        actions: 'Actions',
        savedAt: 'When',
        statusCol: 'Status',
        impactTitle: 'Tier changes',
        noMove: 'No account changes tier',
        tunerSaved: 'Saved',
        qualityTitle: 'Decision-maker trust',
        quality: 'Trust',
        qualityHigh: 'high trust',
        qualityMedium: 'medium trust',
        qualityLow: 'low trust',
        qualityFactors: 'Factors',
        qualityRole: 'Function',
        qualityChannel: 'Channel',
        qualityVerify: 'Verify',
        qualityComplete: 'Completeness',
        qualityReach: 'Reach',
        qualityVetoed: 'Vetoed',
        qualityReason: 'Why',
        emailSendable: 'can send email',
        emailMissing: 'no email',
        emailDead: 'email dead',
        reachVia: 'reachable',
        contactRoutes: 'Contact routes',
        routeEmail: 'Email',
        routePhone: 'Phone',
        routeWhatsapp: 'WhatsApp',
        routeLinkedin: 'LinkedIn',
        routeSocial: 'Other social',
        socialsLabel: 'Social channels',
        channelOverview: 'Channel coverage',
        channelHas: 'has',
        channelMissing: 'missing',
        standardChannel: 'country standard',
        otherChannels: 'Other channels',
        recordOnly: 'recorded, not scored',
        socialStandardsTitle: 'Standard social channel by country',
        noRoutes: 'No contact route',
        channelLabel: 'Channel',
        channelsTitle: 'Contact discovery channels',
        channelsSub: 'Ordered by trust; fall back to the next only when the previous yields nothing',
        channelTrustLabel: 'Trust',
        waterfallLabel: 'Waterfall',
        lotsMissing: 'to fill',
        scoreOf: 'of',
        gatesOf: 'Gates for this line',
        dimsOf: 'Dimensions for this line',
        pending_: 'pending',
        productionTitle: 'Production property and entity nature',
        productionVerified: 'production verified',
        productionRejected: 'production rejected',
        productionPending: 'check pending',
        productionUnchecked: 'not checked',
        productionNoCheck: 'No production check has been recorded yet; G7 counts as failed until it runs.',
        verdictLabel: 'Verdict',
        signalsLabel: 'Signals',
        signalProduction: 'Production',
        signalCertification: 'Certification',
        signalTrade: 'Trade',
        pagesLabel: 'Pages fetched',
        pageTitle: 'Title',
        bodyLength: 'Body length',
        pageLimit: 'first 4 only',
        entityNatureLabel: 'Entity nature',
        natureScoreLabel: 'Score',
        lineReadOnlyHint: 'Product line is fixed for a round; change it in config',
        leadSearch: 'Search company / contact / title',
        leadCapLabel: 'Contact route',
        leadCapAll: 'Any route',
        leadCapMail: 'Sendable email',
        leadCapSocial: 'Social only',
        leadCapLi: 'LinkedIn only',
        leadCapNone: 'No route',
        leadCapMailShort: 'email',
        leadCapSocialShort: 'social',
        leadCapLiShort: 'LinkedIn',
        leadCapNoneShort: 'none',
        leadCount: '{n} companies',
        leadEmpty: 'No company matches',
        leadColCompany: 'Company',
        leadColCountry: 'Country / city',
        leadColSource: 'Lead source',
        leadColFirstSeen: 'First seen',
        leadColStatus: 'Status',
        leadDevStatus: 'Development status',
        leadDevNew: 'To develop',
        leadDevWorking: 'In progress',
        leadDevAwaitingReply: 'Sent, awaiting reply',
        leadDevReplied: 'Replied',
        leadDevUpdatedAt: 'Last changed',
        leadCity: 'City',
        leadCityMissing: 'city not collected',
        leadDomainMissing: 'domain unconfirmed',
        leadWebsite: 'Website',
        leadShipment: 'Shipments',
        leadShipmentValue: '{n} shipments / {m} suppliers',
        leadUnitPeople: '{n}',
        leadUnitTouches: '{n}',
        leadClose: 'Close',
        leadTabSummary: 'Overview',
        leadTabContacts: 'Contacts',
        leadTabFollow: 'Follow-up',
        leadTabSource: 'Source',
        leadProfile: 'Fit and tier',
        leadTierBasis: 'Basis',
        leadEvaluatedWith: 'Scored with',
        leadNoVersion: 'config fallback (no version id)',
        leadReach: 'Reachability',
        leadContacts: 'Contacts',
        leadDmConfirmed: 'Confirmed deciders',
        leadEmailReady: 'Mailable now',
        leadTouchCount: 'Touches',
        leadStageTimeline: 'Stage history',
        leadSendTimeline: 'Sends and replies',
        leadNoStageLog: 'No stage history yet',
        leadNoTouch: 'No outreach yet. Once sent, each mail shows time, recipient, delivery and reply here.',
        leadNoContacts: 'No contact yet. Use "Enrich" to write a prompt into the conversation and run the site and global search harvest.',
        leadEmailOnly: '(mailbox only, no name)',
        leadStrengthStrong: 'traceable',
        leadStrengthWeak: 'not traceable',
        leadActDevelop: 'Develop',
        leadActEnrich: 'Enrich',
        leadActPending: 'Writes a task prompt into the batch conversation draft',
        leadActEnrichHint: 'Per account: domain check, site harvest, QHS harvest, email verify, production check; rescores when done',
        leadSelectAll: 'Select all',
        leadSelectRow: 'Select {name}',
        leadBulkSelected: '{n} selected',
        leadBulkClear: 'Clear selection',
        leadBulkStatus: 'Update status',
        domainReviewOpen: 'Domain unconfirmed, view candidates',
        domainCandidates: 'Candidate domains',
        domainNoCandidate: 'No candidate domains yet; run domain resolution first.',
        domainRanNoCandidate: 'Domain resolution ran but kept no candidate; run it again.',
        domainTier: 'Tier',
        domainPageTitle: 'Page title',
        domainNoTitle: 'No title',
        domainBodyChars: 'chars',
        domainFetchFailed: 'Fetch failed',
        domainParked: 'Parked page',
        domainCountryMismatch: 'Country mismatch',
        domainConfirmOwn: 'Confirm ownership',
        domainMarkRelated: 'Mark as related entity',
        domainReject: 'Not this company',
        domainHumanReason: 'Human reason (optional)',
        domainSaved: 'Recorded: {n}',
        domainVerdictConfirmed: 'Confirmed',
        domainVerdictLikely: 'Likely this company',
        domainVerdictRelated: 'Related entity',
        domainVerdictNone: 'Not supported',
        domainVerdictRejected: 'Rejected',
        domainSrcEmail: 'Known email domain',
        domainSrcHuisi: 'Huisi site',
        domainSrcSerpExact: 'Exact search hit',
        domainSrcSerpFeature: 'Feature search hit',
        domainSrcPattern: 'Domain guess',
        domainSrcUnknown: 'Unknown source',
        domainReviewFilter: 'Domain review ({n})',
        domainReviewHint: 'Only accounts without a confirmed domain whose machine verdict needs a human',
        domainReviewUnavailable: 'This backend version does not publish the review flag; filter unavailable',
        briefTitle: 'Business profile',
        briefMissing: 'Not collected yet. Use "Enrich all" to write a prompt and fill it',
        briefByAgent: 'Written by agent',
        briefSourceAbout: 'Site about section',
        briefSourceMeta: 'Meta description',
        briefSourceOg: 'OG description',
        briefSourceBlock: 'Home page body',
        briefSourceAgent: 'Written by agent',
        briefSourceUnknown: 'Unknown',
        newBatch: 'New batch',
        newBatchHint: 'Create a batch, open a new conversation, and bind it to that batch',
        sessBoundK: 'Session',
        sessUnbound: 'No session bound',
        sessOpen: 'Open',
        sessOpenHint: 'Switch the interface to this session, then come back to this panel',
        sessBrief: 'Brief',
        sessBriefHint: 'Read the system-prompt text this conversation starts with',
        sessUnbind: 'Unbind',
        sessUnbindHint: 'Remove the binding between this batch and its session',
        sessBindCurrent: 'Bind current session',
        sessBindCurrentHint: 'Bind the conversation currently open to this batch',
        sessBound: 'Current session bound to this batch',
        sessUnboundDone: 'Unbound. Switching to this batch no longer changes the conversation',
        sessNoCurrent: 'No conversation is open; switch to one before binding',
        sessNoService: 'The host exposes no session service; binding and switching are unavailable',
        dlgCreateTitle: 'New batch',
        dlgCreateSub: 'One batch, one conversation. Creating opens a blank conversation, binds it to the batch, and prepares the brief.',
        dlgClose: 'Close',
        fldName: 'Batch name',
        fldNameAuto: 'Built from the country, product line and window below; editable',
        fldNameManual: 'Edited by hand; country and window changes no longer rename it',
        fldNameReset: 'Back to automatic naming',
        fldLine: 'Product line',
        fldLineFixed: ' (current product line; not switchable here)',
        fldCountry: 'Country',
        fldHs: 'HS codes',
        fldHsHint: 'Comma separated, 8 digits each.',
        fldWindow: 'Window',
        winWait: 'Start {from} chosen; pick another month for the end',
        winHint: 'Pick one month for the start and another for the end; or use a preset on the left',
        quickThisMonth: 'This month',
        quickYtd: 'Year to date',
        quickM6: 'Last 6 months',
        quickY1: 'Last year',
        quickY2: 'Last 2 years',
        quickY3: 'Last 3 years',
        pickPrevYear: 'Previous year',
        pickNextYear: 'Next year',
        createFoot: 'Creates and opens the conversation at once',
        createCancel: 'Cancel',
        createOk: 'Create and open conversation',
        created: 'Created {id}. The task prompt is in the new conversation draft; send it there',
        createdUnbound: 'Created {id}, but the conversation could not be opened; the batch stays unbound',
        createFailed: 'Failed to create the batch',
        dlgBriefTitle: 'Brief a new conversation starts with',
        dlgBriefSub: 'This text lives in the system prompt, not in a one-off message. Once bound, every turn of that conversation carries it.',
        briefUnbound: 'This batch has no session; the text below reaches no conversation yet.',
        briefLoading: 'Reading the brief…',
        briefFoot: 'About one screen; it does not crowd out the task instructions',
        briefFailed: 'Failed to read the brief',
        dlgPromptTitle: '{act} · prompt',
        dlgPromptSub: 'The button does not run the task: it writes the prompt into the batch conversation draft, and the agent executes it once you send.',
        promptToBound: 'Written to the draft of session {sid}',
        promptToCurrent: 'No session bound to this batch; written to the current conversation',
        promptAppend: 'Appended; existing draft text is kept',
        promptCopy: 'Copy',
        promptCopied: 'Prompt copied',
        promptWrite: 'Write to draft',
        promptWrote: 'Written to the conversation draft ({sid}). Send it there and the agent will follow it',
        promptWriteFailed: 'Failed to write the draft',
        promptNoSession: 'No session bound to this batch and none open, so there is nowhere to write',
        sessCurrent: 'the current conversation',
        createNoCountry: 'Country is empty; fill it in before creating',
        actEnrich: 'Enrich all',
        actDevelop: 'Develop all',
        actStatus: 'Change status',
        actEnrichSub: 'Site harvest plus QHS harvest; purchasing and decision roles only',
        actDevelopSub: 'Write the profile brief, resolve the domain, judge production, then rescore',
        actStatusSub: 'Set the development status to {label}',
      },
    }

    // ---------- 样式 ----------
    const CSS = `
/* 外层是横向容器：左列放原有四个页签，右列放会话镜像。镜像关闭时右列不挂载，
   左列 flex:1 自动吃满，与改动前的单栏布局一致。 */
.tl-root { display:flex; flex-direction:row; height:100%; min-height:0; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font-size:13px; }
.tl-col { display:flex; flex-direction:column; flex:1 1 auto; min-width:0; min-height:0; height:100%; }
.tl-head { padding:16px 20px 0; }
/* 标题与右上角会话图标同一行，图标贴最右。标题 flex:1 吃掉剩余宽度，
   长标题换行时图标不会被挤走。 */
.tl-head-row { display:flex; align-items:flex-start; gap:8px; }
.tl-title { flex:1 1 auto; min-width:0; font-size:17px; font-weight:600; margin:0 0 4px; }
.tl-sub { font-size:12px; color:var(--dsw-alias-label-secondary); margin:0 0 14px; }
.tl-icon-btn { appearance:none; flex:none; display:inline-flex; align-items:center; justify-content:center; width:28px; height:28px; padding:0; border-radius:6px; cursor:pointer; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); }
.tl-icon-btn:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
.tl-icon-btn[data-active="true"] { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }
.tl-icon-btn:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }
/* 镜像栏：宽度写死像素而不是百分比。百分比宽度加上 scrollbar-gutter 会让
   容器宽度随内容高度来回跳：消息变长出滚动条、宽度变窄、正文换行、内容更高，
   再触发一轮 ResizeObserver 回写 CSS 变量。定宽之后这条回路消失。
   宽度改由 --tl-mirror-w 给，默认 420px：拖动时只改这个变量，面板不重渲染。
   max-width 两层：上限两倍默认宽度（840）；同时给左列留 360，窗口缩小时自动夹紧。
   外面再套一层 max(320px, …)，保证窄面板下算出来不会是负数把镜像压成 0。 */
.tl-mirror { display:flex; flex-direction:column; flex:0 0 var(--tl-mirror-w, 420px); width:var(--tl-mirror-w, 420px); max-width:min(840px, max(320px, calc(100% - 360px))); min-height:0; height:100%; background:var(--dsw-alias-bg-base); }
/* 拖动条：6px 透明命中区，窄了不好按；竖线由 ::after 画，不用边框，
   免得和镜像栏自己的边框叠成两条。touch-action:none 让触屏拖动不被滚动手势抢走。 */
.tl-split { flex:0 0 6px; width:6px; align-self:stretch; cursor:col-resize; position:relative; background:transparent; touch-action:none; }
.tl-split::after { content:''; position:absolute; top:0; bottom:0; left:2px; width:2px; border-radius:1px; background:var(--dsw-alias-border-l1); transition:background-color .12s ease; }
.tl-split:hover::after, .tl-split:focus-visible::after { background:var(--dsw-alias-brand-primary); }
.tl-split:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:-1px; border-radius:3px; }
.tl-mirror-head { display:flex; align-items:center; gap:8px; flex:none; padding:10px 12px; border-bottom:1px solid var(--dsw-alias-border-l1); }
.tl-mirror-t { flex:1 1 auto; min-width:0; font-size:12px; font-weight:500; color:var(--dsw-alias-label-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
/* 这一格必须是 flex 列。conversation.content 的外层锚点是 display:contents，
   不产生盒子，它的 .body 靠 flex:1 + min-height:0 从父级拿高度。父级若只是普通
   block，.body 就退成内容高度，.scrollBody 不再内部滚动，而 composerSeat 是
   scrollBody 的第二个子元素（sticky bottom:0 只在滚动容器里才贴底），于是被推到
   整段消息之后，被 overflow:hidden 裁掉——现象就是「只有消息记录，底部没有输入框」。
   顺带修掉卡顿：高度跟着内容走时，每次流式输出都改尺寸并回写 CSS 变量。 */
.tl-mirror-body { display:flex; flex-direction:column; flex:1 1 auto; min-height:0; height:100%; position:relative; overflow:hidden; }
/* 会话根节点自己有 height:100%，但中间隔着一层 display:contents 的工厂锚点。
   这条把它按父容器高度钉住，不依赖百分比在 flex item 里的解析细节。
   缺了它，正文会按内容撑开，composerSeat 被挤到可视区之外。 */
.tl-mirror-body [data-conversation-content] { height:100%; min-height:0; }
.tl-bar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:0 20px 12px; }
.tl-tabs { display:flex; gap:2px; padding:0 20px; border-bottom:1px solid var(--dsw-alias-border-l1); }
.tl-tab { appearance:none; background:none; border:none; border-bottom:2px solid transparent; color:var(--dsw-alias-label-secondary); font-size:13px; padding:8px 14px; cursor:pointer; font-family:inherit; }
.tl-tab:hover { color:var(--dsw-alias-label-primary); }
.tl-tab[data-active="true"] { color:var(--dsw-alias-brand-primary); border-bottom-color:var(--dsw-alias-brand-primary); font-weight:500; }
.tl-body { flex:1; min-height:0; overflow:auto; padding:16px 20px 28px; }
.tl-btn { appearance:none; font-family:inherit; font-size:12px; padding:5px 12px; border-radius:6px; cursor:pointer; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
.tl-btn:hover { background:var(--dsw-alias-bg-layer-2); }
.tl-select { font-family:inherit; font-size:12px; padding:5px 8px; border-radius:6px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
/* 聚焦只加外圈强调色，不动边框。早先这里同时把 border-color 改成品牌色、
   又用 outline-offset:-1px 把同色 outline 压在边框上，两层同色重合，1px 灰边
   等于被吞掉，看起来像「聚焦时边框消失」。outline 放到框外，边框保持原样。 */
.tl-select:focus, .tl-select:focus-visible {
  outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px;
}
/* 批量条那个下拉是 appearance:none，自绘控件上 outline 不绘制，改用 box-shadow。 */
.tl-lead-bulk-pick:focus, .tl-lead-bulk-pick:focus-visible {
  box-shadow:0 0 0 2px var(--dsw-alias-brand-primary);
}
.tl-cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(150px,1fr)); gap:10px; margin-bottom:16px; }
.tl-card { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); padding:10px 12px; }
.tl-card[data-alert="true"] { border-color:var(--dsw-alias-state-warn-primary); }
.tl-card-k { font-size:11px; color:var(--dsw-alias-label-secondary); margin-bottom:6px; }
.tl-card-v { font-size:19px; font-weight:600; font-variant-numeric:tabular-nums; }
.tl-card-x { font-size:11px; color:var(--dsw-alias-label-secondary); margin-top:4px; }
.tl-table { width:100%; border-collapse:collapse; font-size:12px; }
.tl-table th { text-align:left; font-weight:500; color:var(--dsw-alias-label-secondary); padding:6px 10px; border-bottom:1px solid var(--dsw-alias-border-l1); white-space:nowrap; font-size:11px; position:sticky; top:0; background:var(--dsw-alias-bg-base); z-index:1; }
.tl-table td { padding:7px 10px; border-bottom:1px solid var(--dsw-alias-border-l1); vertical-align:middle; }
.tl-table tbody tr:hover { background:var(--dsw-alias-bg-layer-1); cursor:pointer; }
.tl-table tbody tr[data-stale="true"] { background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, transparent); box-shadow: inset 3px 0 0 var(--dsw-alias-state-warn-primary); }
.tl-toolbar { display:flex; align-items:center; gap:10px; margin-bottom:8px; flex-wrap:wrap; }
.tl-spacer { flex:1; }
.tl-field { display:inline-flex; align-items:center; gap:5px; font-size:11px; color:var(--dsw-alias-label-secondary); }
.tl-field input[type="checkbox"] { margin:0; accent-color:var(--dsw-alias-brand-primary); }
.tl-cell-name { font-weight:500; }
.tl-cell-note { font-size:11px; color:var(--dsw-alias-label-secondary); max-width:220px; line-height:1.4; }
.tl-table tbody tr:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:-2px; }
.tl-pool[data-tier="A"] { box-shadow: inset 0 3px 0 var(--dsw-alias-state-success-primary); }
.tl-pool[data-tier="B"] { box-shadow: inset 0 3px 0 var(--dsw-alias-brand-primary); }
.tl-pool[data-tier="C"] { box-shadow: inset 0 3px 0 var(--dsw-alias-border-l2); }
.tl-pool[data-tier="D"] { box-shadow: inset 0 3px 0 var(--dsw-alias-state-error-primary); opacity:0.9; }
.tl-pool-rule { padding:6px 12px; font-size:10px; color:var(--dsw-alias-label-secondary); border-bottom:1px solid var(--dsw-alias-border-l1); }
.tl-input { font-family:inherit; font-size:12px; padding:4px 8px; border-radius:6px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
.tl-input:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }
.tl-input-num { width:72px; text-align:right; font-variant-numeric:tabular-nums; }
.tl-field[data-bad="true"] { color:var(--dsw-alias-state-error-primary); font-weight:500; }
.tl-ok { border:1px solid var(--dsw-alias-state-success-primary); border-radius:6px; color:var(--dsw-alias-state-success-primary); }
.tl-btn[disabled] { opacity:0.45; cursor:not-allowed; }
.tl-tuner { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:12px; background:var(--dsw-alias-bg-layer-1); }
.tl-mono { font-variant-numeric:tabular-nums; }
.tl-tag { display:inline-block; padding:1px 7px; border-radius:10px; font-size:11px; line-height:18px; border:1px solid transparent; white-space:nowrap; }
.tl-tag[data-t="A"] { color:var(--dsw-alias-state-success-primary); border-color:var(--dsw-alias-state-success-primary); }
.tl-tag[data-t="B"] { color:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); }
.tl-tag[data-t="C"] { color:var(--dsw-alias-label-secondary); border-color:var(--dsw-alias-border-l2); }
.tl-tag[data-t="D"] { color:var(--dsw-alias-state-error-primary); border-color:var(--dsw-alias-border-l2); opacity:0.75; }
.tl-tag[data-t="warn"] { color:var(--dsw-alias-state-warn-primary); border-color:var(--dsw-alias-state-warn-primary); }
.tl-tag[data-t="ok"] { color:var(--dsw-alias-state-success-primary); border-color:var(--dsw-alias-state-success-primary); }
.tl-tag[data-t="err"] { color:var(--dsw-alias-state-error-primary); border-color:var(--dsw-alias-state-error-primary); }
.tl-tag[data-t="idle"] { color:var(--dsw-alias-state-idle-primary); border-color:var(--dsw-alias-border-l2); }
.tl-pools { display:grid; grid-template-columns:repeat(4,1fr); gap:12px; }
.tl-pool { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; min-height:200px; }
.tl-pool-head { padding:9px 12px; border-bottom:1px solid var(--dsw-alias-border-l1); font-size:12px; font-weight:600; display:flex; justify-content:space-between; }
.tl-pool-body { flex:1; overflow:auto; max-height:52vh; }
.tl-pool-row { padding:8px 12px; border-bottom:1px solid var(--dsw-alias-border-l1); cursor:pointer; }
.tl-pool-row:hover { background:var(--dsw-alias-bg-layer-2); }
.tl-pool-row:last-child { border-bottom:none; }
.tl-pool-name { font-size:12px; margin-bottom:2px; }
.tl-pool-meta { font-size:11px; color:var(--dsw-alias-label-secondary); }
.tl-detail-head { display:flex; align-items:center; gap:10px; margin-bottom:14px; }
.tl-detail-name { font-size:15px; font-weight:600; }
.tl-section { margin-bottom:18px; }
.tl-section-t { font-size:12px; font-weight:600; margin:0 0 8px; color:var(--dsw-alias-label-primary); }
.tl-gates { display:flex; flex-wrap:wrap; gap:6px; }
/* 第 4 列放「未评估 / 部分数据」小标记。标记要留在同一行末尾：
   挪到下一行会被读成另一条维度的说明，而它回答的是「这一行的分从哪来」。 */
.tl-part { display:grid; grid-template-columns:1fr 60px 70px auto; gap:8px; align-items:center; padding:6px 0; border-bottom:1px dashed var(--dsw-alias-border-l1); font-size:12px; }
.tl-part-basis { grid-column:1/-1; font-size:11px; color:var(--dsw-alias-label-secondary); padding-bottom:4px; }
.tl-check { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); padding:10px 12px; }
.tl-check-h { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px; }
.tl-check-row { display:flex; align-items:baseline; gap:6px; flex-wrap:wrap; font-size:12px; margin-bottom:5px; }
.tl-check-k { font-size:11px; color:var(--dsw-alias-label-secondary); }
.tl-check-sigs { display:flex; flex-direction:column; gap:4px; }
.tl-check-sig-group { display:flex; align-items:center; gap:5px; flex-wrap:wrap; }
.tl-check-sig { display:inline-block; padding:1px 7px; border-radius:4px; font-size:11px; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); }
.tl-check-pages { font-size:11px; color:var(--dsw-alias-label-secondary); margin-top:6px; }
.tl-check-page { padding:4px 0; border-bottom:1px dashed var(--dsw-alias-border-l1); }
.tl-check-page:last-child { border-bottom:none; }
.tl-check-page-url { word-break:break-all; color:var(--dsw-alias-label-secondary); }
.tl-bar-track { height:6px; border-radius:3px; background:var(--dsw-alias-bg-layer-2); overflow:hidden; }
.tl-bar-fill { height:100%; background:var(--dsw-alias-brand-primary); }
.tl-basis { font-size:11px; color:var(--dsw-alias-label-secondary); margin-top:4px; line-height:1.5; }
/* 线索池：左栏列表常驻，详情走右侧抽屉 */
.tl-line-ro { display:inline-flex; align-items:center; gap:5px; font-size:12px; padding:5px 10px; border-radius:6px; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); white-space:nowrap; }
.tl-line-ro-k { color:var(--dsw-alias-label-secondary); }
.tl-line-ro-v { font-weight:600; color:var(--dsw-alias-label-primary); }
/* 列表与抽屉各滚各的：线索池这一屏把 .tl-body 变成竖向 flex，列表区吃掉剩余高度，
   滚动条只在列表区和抽屉正文里出现，外层不再出滚动条。
   不用 100vh 减像素猜高度：那个数字随页头、顶栏、页签任何一处改动都会失准。
   窗口太矮时 min-height 兜底，此时外层会滚，抽屉再 sticky 钉住顶部不随列表滑走。 */
.tl-body[data-tab="people"] { display:flex; flex-direction:column; overflow:auto; }
.tl-body[data-tab="people"] .tl-lead-wrap { flex:1; min-height:320px; }
.tl-lead-wrap { display:flex; gap:14px; align-items:stretch; }
.tl-lead-main { flex:1; min-width:0; overflow:auto; }
.tl-lead-filters { display:flex; gap:9px; align-items:center; flex-wrap:wrap; margin-bottom:12px; }
.tl-lead-search { position:relative; flex:1; min-width:200px; max-width:320px; }
.tl-lead-search svg { position:absolute; left:9px; top:9px; opacity:.45; }
.tl-lead-search input { width:100%; box-sizing:border-box; height:32px; padding:0 10px 0 28px; font-family:inherit; font-size:12px; border-radius:6px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); }
.tl-lead-search input:focus { outline:none; border-color:var(--dsw-alias-brand-primary); }
.tl-lead-hint { font-size:11px; color:var(--dsw-alias-label-secondary); }
.tl-lead-empty { text-align:center; padding:32px 0; color:var(--dsw-alias-label-secondary); font-size:12px; }
.tl-lead-co { font-weight:500; }
.tl-lead-co small { display:block; font-weight:400; font-size:10px; color:var(--dsw-alias-label-secondary); margin-top:2px; }
.tl-lead-cap { display:inline-block; padding:1px 7px; border-radius:4px; font-size:11px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-2); white-space:nowrap; }
.tl-lead-cap[data-cap="mail"] { color:var(--dsw-alias-state-success-primary); border-color:var(--dsw-alias-state-success-primary); }
.tl-lead-cap[data-cap="social"] { color:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); }
.tl-lead-cap[data-cap="li"] { color:var(--dsw-alias-label-primary); }
.tl-lead-cap[data-cap="none"] { color:var(--dsw-alias-label-secondary); }
.tl-lead-src { display:flex; gap:4px; flex-wrap:wrap; }
.tl-lead-src span { font-size:10px; padding:1px 6px; border-radius:4px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); white-space:nowrap; }
.tl-lead-st { display:inline-block; padding:1px 7px; border-radius:4px; font-size:11px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); white-space:nowrap; border:1px solid transparent; }
/* 开发状态四档各给一个颜色，扫一眼能分出「还没动」和「在跟」。
   与阶段标签区分开：阶段用 tl-lead-st 的灰底，这里按 data-dev 上色。 */
.tl-lead-st[data-dev="new"] { color:var(--dsw-alias-label-secondary); }
.tl-lead-st[data-dev="working"] { color:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); }
.tl-lead-st[data-dev="awaiting_reply"] { color:var(--dsw-alias-state-warn-primary); border-color:var(--dsw-alias-state-warn-primary); }
.tl-lead-st[data-dev="replied"] { color:var(--dsw-alias-state-success-primary); border-color:var(--dsw-alias-state-success-primary); }
.tl-lead-dev { display:inline-flex; align-items:center; gap:8px; }
.tl-lead-drawer { width:0; overflow:hidden; transition:width .18s ease; flex:none; height:100%; position:sticky; top:0; }
.tl-lead-drawer[data-open="true"] { width:430px; }
.tl-lead-dr-in { width:430px; box-sizing:border-box; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; height:100%; }
.tl-lead-dr-top { position:relative; padding:14px 16px 10px; border-bottom:1px solid var(--dsw-alias-border-l1); }
.tl-lead-dr-close { position:absolute; right:10px; top:10px; width:22px; height:22px; border:none; border-radius:5px; background:transparent; color:var(--dsw-alias-label-secondary); font-size:17px; line-height:1; cursor:pointer; }
.tl-lead-dr-close:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
.tl-lead-dr-name { font-size:14px; font-weight:600; padding-right:26px; }
.tl-lead-dr-meta { display:flex; gap:6px; flex-wrap:wrap; margin-top:7px; }
.tl-lead-dr-acts { display:flex; gap:7px; margin-top:11px; }
.tl-lead-act-primary { appearance:none; font-family:inherit; height:28px; padding:0 12px; border-radius:6px; border:1px solid var(--dsw-alias-brand-primary); background:var(--dsw-alias-brand-primary); color:#fff; font-size:12px; cursor:pointer; }
.tl-lead-act-primary:hover { filter:brightness(1.06); }
.tl-lead-act-ghost { appearance:none; font-family:inherit; height:28px; padding:0 12px; border-radius:6px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font-size:12px; cursor:pointer; }
.tl-lead-act-ghost:hover { background:var(--dsw-alias-bg-layer-2); }
.tl-lead-dr-tabs { display:flex; gap:2px; padding:0 10px; border-bottom:1px solid var(--dsw-alias-border-l1); }
.tl-lead-dr-tab { appearance:none; font-family:inherit; font-size:12px; padding:8px 10px; border:none; border-bottom:2px solid transparent; background:transparent; color:var(--dsw-alias-label-secondary); cursor:pointer; }
.tl-lead-dr-tab:hover { color:var(--dsw-alias-label-primary); }
.tl-lead-dr-tab[data-active="true"] { color:var(--dsw-alias-brand-primary); border-bottom-color:var(--dsw-alias-brand-primary); font-weight:500; }
.tl-lead-dr-body { padding:14px 16px; flex:1; min-height:0; overflow:auto; }
/* 抽屉头与页签不参与抽屉内滚动，滚的只有正文。 */
.tl-lead-kv { display:grid; grid-template-columns:76px 1fr; gap:5px 10px; font-size:12px; }
.tl-lead-kv-r { display:contents; }
.tl-lead-kv-k { color:var(--dsw-alias-label-secondary); }
.tl-lead-kv-v { word-break:break-all; }
.tl-lead-sect { margin-top:16px; padding-top:12px; border-top:1px solid var(--dsw-alias-border-l1); }
.tl-lead-sect-t { font-size:12px; font-weight:600; margin-bottom:8px; }
.tl-lead-score { display:flex; align-items:center; gap:10px; margin-bottom:6px; }
.tl-lead-mono { font-variant-numeric:tabular-nums; font-family:monospace; }
.tl-lead-dots { display:flex; gap:3px; }
.tl-lead-dots i { width:9px; height:9px; border-radius:2px; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); }
.tl-lead-dots i.f { background:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); }
.tl-lead-note { font-size:11px; color:var(--dsw-alias-label-secondary); line-height:1.6; white-space:pre-line; margin-top:6px; }
.tl-lead-ct { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:9px 10px; margin-bottom:8px; background:var(--dsw-alias-bg-base); }
.tl-lead-ct-h { display:flex; align-items:baseline; gap:8px; flex-wrap:wrap; }
.tl-lead-ct-n { font-size:12px; font-weight:600; }
.tl-lead-ct-t { font-size:11px; color:var(--dsw-alias-label-secondary); flex:1; min-width:0; }
.tl-lead-ct-sc { font-size:11px; font-variant-numeric:tabular-nums; color:var(--dsw-alias-label-secondary); }
.tl-lead-ct-row { display:flex; align-items:center; gap:5px; flex-wrap:wrap; margin-top:6px; }
.tl-lead-tag { display:inline-block; padding:1px 7px; border-radius:4px; font-size:10px; background:var(--dsw-alias-bg-layer-2); border:1px solid var(--dsw-alias-border-l1); color:var(--dsw-alias-label-secondary); }
.tl-lead-dm { display:inline-block; padding:1px 7px; border-radius:4px; font-size:10px; border:1px solid transparent; }
.tl-lead-dm[data-dm="yes"] { color:var(--dsw-alias-state-success-primary); border-color:var(--dsw-alias-state-success-primary); }
.tl-lead-dm[data-dm="no"] { color:var(--dsw-alias-state-error-primary); border-color:var(--dsw-alias-state-error-primary); }
.tl-lead-dm[data-dm="mid"] { color:var(--dsw-alias-state-warn-primary); border-color:var(--dsw-alias-state-warn-primary); }
.tl-lead-mail { display:flex; align-items:center; gap:6px; font-size:11px; padding:2px 0; }
.tl-lead-mail .tl-lead-mono { word-break:break-all; }
.tl-lead-type { font-size:10px; padding:0 5px; border-radius:3px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); }
.tl-lead-vd { font-size:10px; padding:0 5px; border-radius:3px; border:1px solid var(--dsw-alias-border-l1); color:var(--dsw-alias-label-secondary); white-space:nowrap; }
.tl-lead-vd[data-s="smtp_valid"] { color:var(--dsw-alias-state-success-primary); border-color:var(--dsw-alias-state-success-primary); }
.tl-lead-vd[data-s="mx_ok"], .tl-lead-vd[data-s="catchall"] { color:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); }
.tl-lead-vd[data-s="timeout"] { color:var(--dsw-alias-state-warn-primary); border-color:var(--dsw-alias-state-warn-primary); }
.tl-lead-vd[data-s="smtp_invalid"], .tl-lead-vd[data-s="hard_bounce"] { color:var(--dsw-alias-state-error-primary); border-color:var(--dsw-alias-state-error-primary); }
.tl-lead-tl { display:flex; flex-direction:column; gap:0; }
.tl-lead-tl-i { position:relative; padding:0 0 10px 14px; border-left:1px solid var(--dsw-alias-border-l1); }
.tl-lead-tl-i:last-child { padding-bottom:0; }
.tl-lead-tl-i:before { content:''; position:absolute; left:-3px; top:4px; width:5px; height:5px; border-radius:50%; background:var(--dsw-alias-brand-primary); }
.tl-lead-tl-d { font-size:12px; }
.tl-lead-tl-m { font-size:10px; color:var(--dsw-alias-label-secondary); margin-top:2px; }
.tl-lead-ev { padding:7px 0; border-bottom:1px dashed var(--dsw-alias-border-l1); }
.tl-lead-ev:last-child { border-bottom:none; }
.tl-lead-ev-h { display:flex; align-items:baseline; gap:6px; flex-wrap:wrap; font-size:11px; }
.tl-lead-ev-h b { font-size:12px; font-weight:600; }
.tl-lead-ev-h em { font-style:normal; color:var(--dsw-alias-label-secondary); font-variant-numeric:tabular-nums; }
.tl-lead-ev-h span { font-size:10px; color:var(--dsw-alias-label-secondary); }
.tl-lead-ev[data-strong="true"] .tl-lead-ev-h span { color:var(--dsw-alias-state-success-primary); }
.tl-lead-ev-u { font-size:10px; color:var(--dsw-alias-label-secondary); word-break:break-all; margin-top:3px; }
.tl-lead-ev-n { font-size:10px; margin-top:3px; }
/* 选中行要一眼看出来。原来只上 bg-layer-2，那个灰和行底色几乎同色，
   点完看着跟没点一样。改用品牌色淡底加左侧竖条，和原型一致。 */
.tl-table tbody tr[data-on="true"] td { background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
.tl-table tbody tr[data-on="true"] td:first-child { box-shadow: inset 3px 0 0 var(--dsw-alias-brand-primary); }
.tl-table tbody tr[data-on="true"]:hover td { background:color-mix(in srgb, var(--dsw-alias-brand-primary) 15%, transparent); }
/* 勾选列。宽度按 18px 复选框定死，免得表头和单元格对不齐。 */
.tl-lead-pick { width:34px; text-align:center; }
.tl-lead-pick input { margin:0; cursor:pointer; accent-color:var(--dsw-alias-brand-primary); }
/* 底部批量条。贴在线索池底部浮着，选了人才出现。 */
.tl-lead-bulk { position:sticky; bottom:0; margin-top:12px; display:flex; align-items:center; gap:9px;
  padding:9px 12px; border:1px solid var(--dsw-alias-border-l2); border-radius:8px;
  background:var(--dsw-alias-bg-layer-1); box-shadow:0 -2px 10px rgba(0,0,0,0.08); }
.tl-lead-bulk-n { font-size:12px; font-weight:600; white-space:nowrap; }
.tl-lead-bulk-pick { appearance:none; font-family:inherit; font-size:12px; padding:5px 22px 5px 8px; border-radius:6px;
  border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary);
  background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);
  background-position:calc(100% - 12px) 13px,calc(100% - 8px) 13px; background-size:4px 4px,4px 4px;
  background-repeat:no-repeat; }
.tl-lead-bulk-x { appearance:none; margin-left:auto; width:24px; height:24px; border:none; border-radius:5px;
  background:transparent; color:var(--dsw-alias-label-secondary); font-size:15px; line-height:1; cursor:pointer; }
.tl-lead-bulk-x:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
/* 待复核域名的入口：域名没确认时这一行要能点开看候选。入口做成虚线小按钮，
   与只读的文字值区分开——它是个动作，不是一条信息。 */
.tl-lead-domain-btn { appearance:none; font-family:inherit; font-size:11px; padding:2px 8px; border-radius:5px;
  border:1px dashed var(--dsw-alias-border-l2); background:transparent; color:var(--dsw-alias-brand-primary); cursor:pointer; }
.tl-lead-domain-btn:hover { background:var(--dsw-alias-bg-layer-2); }
.tl-lead-domain-btn:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }
.tl-domain-review { margin-top:10px; }
.tl-domain-actions { display:flex; flex-direction:column; gap:6px; margin-top:9px; }
.tl-domain-reason { width:100%; box-sizing:border-box; }
.tl-lead-act-primary[disabled], .tl-lead-act-ghost[disabled] { opacity:0.45; cursor:not-allowed; }
/* 业务简介正文放大行高：它是一段要读的文字，不是标签。 */
.tl-lead-brief { font-size:12px; line-height:1.65; white-space:pre-line; }
.tl-lead-brief-a { display:block; font-size:10px; color:var(--dsw-alias-brand-primary); word-break:break-all; margin-top:2px; }
.tl-empty { text-align:center; padding:48px 20px; color:var(--dsw-alias-label-secondary); font-size:12px; }
.tl-empty-t { font-size:13px; color:var(--dsw-alias-label-primary); margin-bottom:6px; }
.tl-err { padding:16px; border:1px solid var(--dsw-alias-state-error-primary); border-radius:8px; color:var(--dsw-alias-state-error-primary); font-size:12px; }
.tl-warn { padding:8px 12px; border:1px solid var(--dsw-alias-state-warn-primary); border-radius:6px; color:var(--dsw-alias-state-warn-primary); font-size:12px; margin-bottom:10px; }
.tl-kpi { display:grid; grid-template-columns:repeat(auto-fill,minmax(190px,1fr)); gap:10px; }
.tl-kpi-row { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:9px 12px; background:var(--dsw-alias-bg-layer-1); }
.tl-kpi-k { font-size:11px; color:var(--dsw-alias-label-secondary); margin-bottom:5px; }
.tl-kpi-v { font-size:15px; font-weight:600; font-variant-numeric:tabular-nums; }
.tl-kpi-g { font-size:11px; color:var(--dsw-alias-label-secondary); margin-top:3px; }
.tl-ops-grps { display:flex; gap:6px; flex-wrap:wrap; margin-bottom:14px; }
.tl-ops-grp { appearance:none; font-family:inherit; font-size:12px; padding:5px 12px; border-radius:14px; cursor:pointer; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); }
.tl-ops-grp:hover { color:var(--dsw-alias-label-primary); }
.tl-ops-grp[data-active="true"] { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); font-weight:500; }
.tl-ops-list { display:flex; flex-direction:column; gap:12px; }
.tl-ops-card { border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); padding:12px; }
.tl-ops-card-h { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px; }
.tl-ops-card-t { font-size:13px; font-weight:600; }
.tl-ops-note { font-size:11px; color:var(--dsw-alias-label-secondary); margin-bottom:8px; line-height:1.5; }
.tl-ops-form { display:grid; grid-template-columns:repeat(auto-fill,minmax(220px,1fr)); gap:10px; }
.tl-ops-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
.tl-ops-lbl { font-size:11px; color:var(--dsw-alias-label-secondary); }
.tl-ops-field .tl-input, .tl-ops-field .tl-select { width:100%; box-sizing:border-box; }
.tl-ops-hint { font-size:10px; color:var(--dsw-alias-label-secondary); line-height:1.4; }
.tl-ops-json { font-family:monospace; min-height:96px; width:100%; box-sizing:border-box; resize:vertical; }
/* 词典文本域：两列网格，窄屏自动落成一列。高度给够但不超过一屏，
   词表可能上百行，全靠同一个 textarea 滚动。 */
.tl-dict-grid { display:grid; grid-template-columns:repeat(auto-fit, minmax(240px, 1fr)); gap:10px; }
.tl-dict-cell { display:flex; flex-direction:column; gap:4px; min-width:0; }
.tl-dict-area { font-family:monospace; font-size:11px; min-height:104px; width:100%; box-sizing:border-box; resize:vertical; }
.tl-ops-foot { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-top:10px; }
.tl-ops-modal { position:fixed; inset:0; background:rgba(0,0,0,.45); display:flex; align-items:center; justify-content:center; z-index:50; }
.tl-ops-dialog { background:var(--dsw-alias-bg-base); border:1px solid var(--dsw-alias-border-l1); border-radius:10px; max-width:520px; width:calc(100% - 40px); padding:16px 18px; box-shadow:0 8px 28px rgba(0,0,0,.28); }
.tl-ops-dialog-t { font-size:14px; font-weight:600; margin-bottom:6px; }
.tl-ops-dialog .tl-ops-field { margin-bottom:10px; }
.tl-ops-preview { border:1px solid var(--dsw-alias-border-l1); border-radius:6px; padding:8px 10px; margin:10px 0; font-size:12px; }
.tl-ops-kv { display:grid; grid-template-columns:max-content 1fr; gap:4px 12px; }
.tl-ops-kv-k { font-size:11px; color:var(--dsw-alias-label-secondary); }
.tl-ops-kv-v { font-size:12px; word-break:break-all; }
.tl-ops-kv-v pre { margin:0; font-size:11px; white-space:pre-wrap; }
.tl-ops-result { margin-top:10px; border-top:1px solid var(--dsw-alias-border-l1); padding-top:10px; }
.tl-ops-result pre { margin:0; font-size:11px; white-space:pre-wrap; word-break:break-all; max-height:320px; overflow:auto; }
.tl-ops-err { margin-top:8px; color:var(--dsw-alias-state-error-primary); font-size:12px; }
.tl-ops-job { margin-top:8px; display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:12px; color:var(--dsw-alias-label-secondary); }
.tl-ops-job-id { font-family:monospace; }
.tl-ops-job-dot { width:7px; height:7px; border-radius:50%; background:var(--dsw-alias-brand-primary); animation:tl-pulse 1.1s ease-in-out infinite; }
@keyframes tl-pulse { 0%,100% { opacity:.35; } 50% { opacity:1; } }
.tl-ops-arch { margin-top:18px; border-top:1px solid var(--dsw-alias-border-l1); padding-top:12px; }
.tl-ops-arch-row { display:flex; align-items:center; gap:10px; padding:7px 0; border-bottom:1px dashed var(--dsw-alias-border-l1); font-size:12px; }
.tl-ops-arch-row:last-child { border-bottom:none; }
/* 批次会话条：已绑定时给会话短 id 与三个动作，未绑定时给绑定入口。
   放在工具条里与批次下拉同一行，切批次和看绑定关系是一件事。 */
.tl-sess { display:inline-flex; align-items:center; gap:6px; font-size:11px; color:var(--dsw-alias-label-secondary); border:1px solid var(--dsw-alias-border-l1); border-radius:14px; padding:2px 4px 2px 9px; }
.tl-sess-dot { width:6px; height:6px; border-radius:50%; background:var(--dsw-alias-label-secondary); opacity:.5; }
.tl-sess[data-bound="true"] { border-color:var(--dsw-alias-border-l2); color:var(--dsw-alias-label-primary); }
.tl-sess[data-bound="true"] .tl-sess-dot { background:var(--dsw-alias-state-success-primary); opacity:1; }
.tl-sess-k { color:var(--dsw-alias-label-secondary); }
.tl-sess-v { font-family:monospace; }
.tl-sess-btn { appearance:none; font-family:inherit; font-size:11px; padding:1px 7px; border-radius:10px; cursor:pointer; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
.tl-sess-btn:hover { background:var(--dsw-alias-bg-layer-2); }
/* 弹窗外壳复用操作台的遮罩与卡片：同一个面板里两种弹窗长得不一样会让人以为进了别的页面。 */
.tl-dlg-mask { position:fixed; inset:0; background:rgba(0,0,0,.45); display:flex; align-items:flex-start; justify-content:center; padding:56px 20px 40px; overflow:auto; z-index:60; }
.tl-dlg { background:var(--dsw-alias-bg-base); border:1px solid var(--dsw-alias-border-l1); border-radius:12px; width:100%; max-width:560px; box-shadow:0 8px 28px rgba(0,0,0,.28); }
.tl-dlg[data-wide="true"] { max-width:720px; }
.tl-dlg-h { display:flex; align-items:flex-start; gap:10px; padding:16px 20px 0; }
.tl-dlg-t { font-size:15px; font-weight:600; }
.tl-dlg-s { font-size:12px; color:var(--dsw-alias-label-secondary); margin-top:3px; line-height:1.6; }
.tl-dlg-x { margin-left:auto; flex:none; width:26px; height:26px; border:none; background:none; border-radius:6px; cursor:pointer; color:var(--dsw-alias-label-secondary); font-size:16px; line-height:1; }
.tl-dlg-x:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
.tl-dlg-b { padding:16px 20px 4px; }
.tl-dlg-f { display:flex; align-items:center; gap:8px; justify-content:flex-end; padding:12px 20px 16px; }
.tl-dlg-f .tl-left { margin-right:auto; font-size:12px; color:var(--dsw-alias-label-secondary); }
.tl-dlg-btn { appearance:none; font-family:inherit; font-size:12px; padding:5px 14px; border-radius:6px; cursor:pointer; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
.tl-dlg-btn:hover { background:var(--dsw-alias-bg-layer-2); }
.tl-dlg-btn[disabled] { opacity:.45; cursor:not-allowed; }
.tl-dlg-btn[data-primary="true"] { border-color:var(--dsw-alias-brand-primary); background:var(--dsw-alias-brand-primary); color:#fff; }
.tl-dlg-btn[data-primary="true"]:hover { filter:brightness(1.06); }
.tl-field { display:flex; flex-direction:column; gap:4px; margin-bottom:12px; min-width:0; }
.tl-field > label { font-size:11px; color:var(--dsw-alias-label-secondary); }
.tl-field input { font-family:inherit; font-size:12px; padding:5px 8px; border-radius:6px; border:1px solid var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
.tl-field input:focus-visible { outline:2px solid var(--dsw-alias-brand-primary); outline-offset:1px; }
.tl-row2 { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
.tl-fixed-val { font-size:12px; padding:5px 8px; border-radius:6px; border:1px dashed var(--dsw-alias-border-l1); color:var(--dsw-alias-label-secondary); }
.tl-tip { font-size:10px; color:var(--dsw-alias-label-secondary); line-height:1.5; }
/* 时间窗两个框：起点等第二次点击时用虚线，终点是当前值用实线，读的人一眼知道在等哪一步。 */
.tl-range-row { display:flex; align-items:center; gap:8px; margin-bottom:4px; }
.tl-range-box { font-family:monospace; font-size:12px; padding:5px 10px; border-radius:6px; border:1px solid var(--dsw-alias-border-l2); }
.tl-range-box[data-wait="true"] { border-style:dashed; color:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); }
.tl-range-box[data-cur="true"] { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }
.tl-range-sep { font-size:11px; color:var(--dsw-alias-label-secondary); }
/* 月份点选：左列快捷区间，右侧两年各十二个月，选中的深色、区间的浅色。 */
.tl-picker { display:flex; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; overflow:hidden; margin-top:6px; }
.tl-quick { flex:none; width:104px; background:var(--dsw-alias-bg-layer-1); border-right:1px solid var(--dsw-alias-border-l1); padding:6px 0; }
.tl-quick button { display:block; width:100%; text-align:left; border:none; background:none; font-family:inherit; font-size:11px; padding:4px 10px; cursor:pointer; color:var(--dsw-alias-label-primary); }
.tl-quick button:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-brand-primary); }
.tl-picker-cols { display:grid; grid-template-columns:1fr 1fr; gap:10px; padding:8px 10px; flex:1 1 auto; min-width:0; }
.tl-picker-col { min-width:0; }
.tl-picker-h { display:flex; align-items:center; justify-content:space-between; gap:4px; font-size:11px; color:var(--dsw-alias-label-secondary); margin-bottom:5px; }
.tl-picker-h button { appearance:none; border:none; background:none; cursor:pointer; font-size:13px; line-height:1; padding:0 4px; color:var(--dsw-alias-label-secondary); }
.tl-picker-h button:hover { color:var(--dsw-alias-brand-primary); }
.tl-months { display:grid; grid-template-columns:repeat(4,1fr); gap:3px; }
.tl-months button { appearance:none; font-family:inherit; font-size:11px; padding:4px 0; border-radius:4px; cursor:pointer; border:1px solid transparent; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
.tl-months button:hover { border-color:var(--dsw-alias-border-l2); }
.tl-months button[data-sel="true"] { background:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); color:#fff; }
.tl-months button[data-mid="true"] { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-brand-primary); }
.tl-prompt-meta { display:flex; gap:12px; flex-wrap:wrap; font-size:11px; color:var(--dsw-alias-label-secondary); margin-bottom:8px; }
.tl-prompt-meta .tl-ok { color:var(--dsw-alias-state-success-primary); }
.tl-prompt-box { font-family:monospace; font-size:11px; line-height:1.6; white-space:pre-wrap; word-break:break-word; background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:10px 12px; max-height:340px; overflow:auto; }
.tl-brief-box { font-size:12px; line-height:1.7; white-space:pre-wrap; word-break:break-word; background:var(--dsw-alias-bg-layer-1); border:1px solid var(--dsw-alias-border-l1); border-radius:8px; padding:10px 12px; max-height:420px; overflow:auto; }
/* 轻提示：写完草稿要让用户知道去哪儿发送，但不要拦住他继续操作。 */
.tl-toast-host { position:fixed; left:50%; bottom:32px; transform:translateX(-50%); display:flex; flex-direction:column; gap:8px; z-index:70; pointer-events:none; }
.tl-toast { display:flex; align-items:center; gap:8px; background:var(--dsw-alias-bg-base); border:1px solid var(--dsw-alias-border-l1); border-radius:8px; box-shadow:0 6px 20px rgba(0,0,0,.22); padding:8px 14px; font-size:12px; max-width:min(560px, 90vw); }
.tl-toast .tl-tk { color:var(--dsw-alias-state-success-primary); font-weight:700; }
`

    function useStyles() {
      useEffect(() => {
        const el = document.createElement('style')
        el.setAttribute('data-trade-lead', '')
        el.textContent = CSS
        document.head.appendChild(el)
        return () => {
          if (el.parentNode) el.parentNode.removeChild(el)
        }
      }, [])
    }

    // ---------- 工具函数 ----------
    const pct = (v, digits = 1) => `${((v || 0) * 100).toFixed(digits)}%`
    /**
     * 覆盖率转整数百分比。覆盖率和 pct() 分开：它只用来回答「几个维度有据可查」，
     * 小数位没有信息量，80.0% 与 80% 同义却占宽度，抽屉和表格里都放不下。
     */
    const covPct = (v) => `${Math.round((Number(v) || 0) * 100)}%`
    const EMAIL_TYPE_KEY = {
      personal: 'typePersonal', role: 'typeRole', company: 'typeCompany', unknown: 'typeUnknown',
    }
    const VERIFY_TONE = {
      smtp_valid: 'ok', mx_ok: 'ok', catchall: 'warn', timeout: 'idle',
      smtp_invalid: 'err', hard_bounce: 'err', soft_bounce: 'warn', unverified: 'idle',
    }
    const VERIFY_KEY = {
      unverified: 'verifyUnverified', mx_ok: 'verifyMxOk', smtp_valid: 'verifySmtpValid',
      smtp_invalid: 'verifySmtpInvalid', catchall: 'verifyCatchall', timeout: 'verifyTimeout',
      hard_bounce: 'verifyHardBounce', soft_bounce: 'verifySoftBounce',
    }
    const NATURE_KEY = {
      terminal: 'natureTerminal', channel_a: 'natureChannelA',
      channel_b: 'natureChannelB', trader: 'natureTrader', unknown: 'natureUnknown',
    }
    // 主体性质五态的固定顺序。表格与优先级列表都按它排，不按对象键序：
    // 键序是配置文件的书写顺序，改一次配置就换一遍列顺序。
    const NATURE_ORDER = ['terminal', 'channel_a', 'channel_b', 'trader', 'unknown']
    // 核验结论用三态色：通过/未通过/待定，和 Tag 的 tone 约定一致
    const VERDICT_TONE = { verified: 'ok', rejected: 'err', pending: 'warn' }
    // 硬门槛的三态色。fail 与 unknown 必须分开：前者是「证明不合格」，
    // 后者是「资料没采回来」，都涂红会让人以为补材料也没用。
    const GATE_TONE = { pass: 'ok', fail: 'err', unknown: 'warn' }
    const VERDICT_KEY = {
      verified: 'productionVerified', rejected: 'productionRejected', pending: 'productionPending',
    }

    /** ISO 时间 → 本地时间字符串。直接切 ISO 字符串会显示 UTC，比本地少 8 小时。 */
    function localTime(iso) {
      if (!iso) return '—'
      const ms = Date.parse(iso)
      if (!Number.isFinite(ms)) return String(iso)
      const d = new Date(ms)
      const pad = (n) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    /** ISO 时间 → 本地日期。列表和抽屉只到日，不需要时分。 */
    function localDate(iso) {
      if (!iso) return '—'
      const ms = Date.parse(iso)
      if (!Number.isFinite(ms)) return String(iso)
      const d = new Date(ms)
      const pad = (n) => String(n).padStart(2, '0')
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    }

    function clockTime(date) {
      const pad = (n) => String(n).padStart(2, '0')
      return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    function get(path) {
      return fetch(`${API}${path}`, { headers: { accept: 'application/json' } }).then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
        return body
      })
    }

    /** POST JSON。错误信息优先用 body.error，没有就报状态码。 */
    function postJSON(path, payload) {
      return fetch(`${API}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(payload === undefined ? {} : payload),
      }).then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
        return body
      })
    }

    // ---------- 月份与时间窗 ----------

    // 批次的时间窗按月份存（yyyy-MM），不按日期：海关数据是按月归集的，
    // 记到日反而让人以为能精确到某一天。
    const MON_LABEL = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二']

    function ymStr(y, m) { return `${y}-${m < 10 ? `0${m}` : String(m)}` }
    function ymYear(s) { return Number(String(s).slice(0, 4)) }
    function ymMon(s) { return Number(String(s).slice(5, 7)) }
    /** 月份加减。跨年靠总月数算，不要在月字段上直接减，12 月减 5 个月会变成 7 月。 */
    function ymAdd(s, n) {
      const m = ymYear(s) * 12 + (ymMon(s) - 1) + n
      return ymStr(Math.floor(m / 12), (m % 12) + 1)
    }
    function ymNow() {
      const d = new Date()
      return ymStr(d.getFullYear(), d.getMonth() + 1)
    }

    // 会话 id 在界面上只露前 8 位：完整 id 太长，放进下拉和气泡里会把行撑开。
    function shortSid(sid) { return String(sid || '').replace(/^s-/, '').slice(0, 8) }

    /**
     * 面板动作的提示词。
     *
     * 按钮不直接跑任务：它把带账户、批次信息的提示词写进会话草稿框，用户点发送后
     * 由 Agent 调工具执行。所以这段文字必须写清三件事——用哪个工具、对哪几家、
     * 做到什么算完成。只写「补全一下」，Agent 只能自己猜范围。
     *
     * @param kind - `enrich` 补全联系人，`develop` 深挖（S4）。
     * @param ids - 账户 id 列表。
     * @param info - `{ batch, names }`，batch 可为 null（没选具体批次），names 是 id → 公司名。
     * @returns 可直接发出去的提示词。
     */
    function promptText(kind, ids, info) {
      const batch = info && info.batch ? info.batch : null
      const names = (info && info.names) || {}
      const head = batch
        ? `所属批次 ${batch.id}（${batch.name || ''}，${batch.country || ''}，HS ${(batch.hsCodes || []).join('/') || '未设置'}）。`
        : ''
      const list = ids.map((id) => (names[id] ? `- ${id}（${names[id]}）` : `- ${id}`)).join('\n')
      if (kind === 'status') {
        // 状态值写英文枚举，括号里给中文：Agent 要的是 trade_lead_set_dev_status 的合法值，
        // 人看的是中文那一栏，两样都给，谁也不用来回猜。
        const status = (info && info.status) || 'working'
        const label = (info && info.statusLabel) || status
        return [
          '把下面这些账户的开发状态改掉。',
          head,
          '',
          list,
          '',
          `用 trade_lead_set_dev_status 统一改成 ${status}（${label}）。`,
          '回报：改了几条，有没有失败的。',
        ].filter((line) => line !== null).join('\n')
      }
      if (kind === 'develop') {
        return [
          '对下面这些账户推进深挖（S4），并把结果写回插件。',
          head,
          '',
          list,
          '',
          '每家做完三件事：用 trade_lead_write_profile_brief 写业务简介；用 trade_lead_research_domain 定域名，证据不够就留在待复核，不要猜；用 trade_lead_verify_production 判生产属性。',
          '然后按评分卡重跑一次 trade_lead_score。',
          '',
          '回报格式：每家一行，写域名、判定依据、以及是否进了 A/B 层。不要罗列工具名。',
        ].filter((line) => line !== null).join('\n')
      }
      return [
        '用 trade_lead_harvest_site 和 trade_lead_harvest_qhs 补全下面这些账户的联系人。',
        head,
        '',
        list,
        '',
        '每家的顺序：先跑官网收割，再跑环球搜，两个都要跑。只写入采购与决策职能的人，技术岗和销售岗不写。',
        '域名没确认的先用 trade_lead_research_domain 定域名，定不下来就跳过这家并在回报里写明原因。',
        '',
        '做完用 trade_lead_contact_quality 逐家回报：确认的决策人是谁、有没有可直接发送的邮箱、还缺什么。',
      ].filter((line) => line !== null).join('\n')
    }

    /**
     * 新建批次后写进新会话草稿的开工提示词。
     *
     * 六步顺序与硬规矩由系统提示里的作业说明负责，这里只说「这个批次现在从哪一步开始」，
     * 不重复一遍规则：重复的规则两处改一处忘一处，模型就按旧的那份走。
     */
    function startPrompt(batch) {
      const hs = (batch.hsCodes || []).join('/') || '未设置'
      const window = batch.windowFrom || batch.windowTo
        ? `${batch.windowFrom || '不限'} 至 ${batch.windowTo || '不限'}`
        : '未设置'
      return [
        `批次 ${batch.id}（${batch.name || ''}）已建好：${batch.country || ''}，HS ${hs}，时间窗 ${window}。`,
        '',
        '从 S1 采集开始：先用 trade_lead_create_crawl_plan 建采集计划，再用 trade_lead_crawl_status 读下一步该探哪个窗口。',
        '每个窗口都要先用 trade_lead_record_probe 报出总数与末页，确认没超一万行上限再开始翻页，不要跳过探测。',
      ].join('\n')
    }

    /**
     * 把提示词追加进某条会话的草稿框。
     *
     * 这条路径是 DSH 自己的插件在用的（ui-user-questions 的 appendToDraft），
     * 不是自建通道：retain 拿到引用 → 等它 open 完 → 从 binding 的会话上下文里取
     * conversation.input，要求追加草稿。释放引用放在 finally，否则会话一直被按住。
     *
     * `whenDraftExists: 'append'` 而不是覆盖：草稿框里可能是用户自己写了半截的内容。
     *
     * @param sessions - 宿主注入的会话服务。
     * @param sessionId - 目标会话。
     * @param prompt - 要追加的文字。
     * @returns 写入结果的字符串；抛错表示没写成。
     */
    async function appendToDraft(sessions, sessionId, prompt) {
      if (!sessions) throw new Error('no-sessions')
      if (!sessionId) throw new Error('no-session')
      const reference = sessions.retain(sessionId, { source: 'controllerOperation' })
      try {
        await reference.ready
        const binding = sessions.binding(sessionId)
        if (!binding) throw new Error('no-binding')
        const conversation = binding.ctx && typeof binding.ctx.get === 'function'
          ? binding.ctx.get('conversation')
          : undefined
        if (!conversation || !conversation.input) throw new Error('no-conversation')
        const result = conversation.input.requestDraftInitialization(binding, {
          prompt,
          whenDraftExists: 'append',
        })
        if (result === 'blocked') throw new Error('blocked')
        return result
      } finally {
        reference.release()
      }
    }

    // 上次选中的批次记在本插件名下：新建批次会切走面板再切回来，
    // 面板重挂载时靠这个键回到刚建的那一个，否则会退回「全部批次」。
    const LAST_BATCH_KEY = 'dsh-trade-lead:lastBatch'

    function readStoredBatchId() {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return ''
        return window.localStorage.getItem(LAST_BATCH_KEY) || ''
      } catch (e) {
        return ''
      }
    }

    function rememberBatchId(batchId) {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return
        if (batchId) window.localStorage.setItem(LAST_BATCH_KEY, batchId)
        else window.localStorage.removeItem(LAST_BATCH_KEY)
      } catch (e) {
        // 写不进去就只在本次打开期间生效
      }
    }

    /**
     * 新建批次的初始草稿。
     *
     * 国家与 HS 留空：预填一个「越南 + 85235111」看着省事，但它会在用户不看这一栏时
     * 直接建成一个错批次。时间窗预填最近六个月，这是最常用的区间，改起来也只看一眼。
     */
    function newBatchDraft() {
      return {
        name: '',
        country: '',
        hs: '',
        from: ymAdd(ymNow(), -5),
        to: ymNow(),
        anchor: null,
      }
    }

    /**
     * 批次名自动生成：国家 + 产品线 + 时间窗。
     *
     * 用户手改过名称就不再跟随（draft.name 非空即视为手改），改回与自动名一致时
     * 视为回到自动模式。这条规则同时写在输入框的 onChange 里，两处要一致。
     */
    function batchAutoName(draft, lineLabel) {
      const country = String(draft.country || '').trim() || '未填国家'
      return `${country} ${lineLabel} ${draft.from} 至 ${draft.to}`
    }

    /**
     * 取一个宿主服务。
     *
     * 切会话、写草稿要的服务都不在 slots 注入里，只能按名字问宿主。名字不认识、
     * 插件自己的 ctx 还没就绪、或服务由别的插件提供但已卸载，一律返回 undefined，
     * 调用方据此给提示，不抛错。
     */
    function hostService(ctx, name) {
      if (!ctx || typeof ctx.get !== 'function') return undefined
      try {
        return ctx.get(name)
      } catch (e) {
        return undefined
      }
    }

    // apply 里拿到的客户端 ctx。面板要切会话、切页签，这两个动作都在服务上，
    // 组件拿不到 ctx，所以在这里存一份。一个插件实例只有一个 ctx。
    let panelCtx = null

    // ---------- 小组件 ----------

    function Tag({ tone, children }) {
      return h('span', { className: 'tl-tag', 'data-t': tone }, children)
    }

    function StatCard({ label, value, extra, alert }) {
      return h('div', { className: 'tl-card', 'data-alert': alert ? 'true' : undefined },
        h('div', { className: 'tl-card-k' }, label),
        h('div', { className: 'tl-card-v tl-mono' }, value),
        extra ? h('div', { className: 'tl-card-x' }, extra) : null)
    }

    function Empty({ t, hint }) {
      return h('div', { className: 'tl-empty' },
        h('div', { className: 'tl-empty-t' }, t),
        hint ? h('div', null, hint) : null)
    }

    // ---------- Tab 1：流水线看板 ----------

    function PipelineTab({ t, data, onOpenAccount }) {
      const [sortBy, setSortBy] = useState('stale')
      const [onlyStale, setOnlyStale] = useState(false)

      if (!data) return h(Empty, { t: t('loading') })
      const { dashboard, kpi } = data
      if (!dashboard || dashboard.total === 0) {
        return h(Empty, { t: t('empty'), hint: t('emptyHint') })
      }
      const staleTotal = dashboard.stages.reduce((s, x) => s + x.staleCount, 0)

      const sorters = {
        stale: (a, b) => (Number(b.stale) - Number(a.stale)) || ((b.fitScore ?? -1) - (a.fitScore ?? -1)),
        score: (a, b) => (b.fitScore ?? -1) - (a.fitScore ?? -1),
        days: (a, b) => b.days - a.days,
        personal: (a, b) => b.personalEmails - a.personalEmails,
      }
      const visibleRows = dashboard.rows
        .filter((row) => !onlyStale || row.stale)
        .slice()
        .sort(sorters[sortBy] || sorters.stale)

      return h('div', null,
        h('div', { className: 'tl-cards' },
          h(StatCard, { label: t('total'), value: dashboard.total }),
          h(StatCard, {
            label: t('stale'), value: staleTotal, alert: staleTotal > 0,
            extra: t('staleThresholdValue'),
          }),
          h(StatCard, {
            label: t('personalEmail'),
            value: kpi.emails.personal,
            extra: `${t('current')} ${pct(kpi.metrics.personalEmailRatio)} / ${t('target')} ${pct(kpi.targets.personalEmailRatio, 0)}`,
            alert: kpi.metrics.personalEmailRatio < (kpi.targets.personalEmailRatio || 0),
          }),
          h(StatCard, {
            label: t('roleEmail'),
            value: kpi.emails.role + kpi.emails.company + kpi.emails.unknown,
            extra: [
              kpi.emails.role ? `${t('typeRole')} ${kpi.emails.role}` : '',
              kpi.emails.company ? `${t('typeCompany')} ${kpi.emails.company}` : '',
              kpi.emails.unknown ? `${t('typeUnknown')} ${kpi.emails.unknown}` : '',
            ].filter(Boolean).join(' · '),
          })),

        kpi.warnings.length > 0
          ? h('div', null, kpi.warnings.map((w, i) => h('div', { key: i, className: 'tl-warn' }, `${t('warn')}：${w}`)))
          : null,

        h('div', { className: 'tl-section' },
          h('div', { className: 'tl-section-t' }, t('stage')),
          h('div', { className: 'tl-cards' },
            dashboard.stages.map((s) => h(StatCard, {
              key: s.key,
              label: s.label,
              value: s.count,
              extra: `${t('avgDays')} ${s.avgDays}${t('days')}${s.staleCount ? ` · ${t('staleCount')} ${s.staleCount}` : ''}`,
              alert: s.staleCount > 0,
            })))),

        h('div', { className: 'tl-section' },
          h('div', { className: 'tl-toolbar' },
            h('div', { className: 'tl-section-t', style: { margin: 0 } }, t('accountList')),
            h('span', { className: 'tl-card-x', style: { margin: 0 } }, t('sortHint')),
            h('span', { className: 'tl-spacer' }),
            h('label', { className: 'tl-field' },
              h('span', null, t('sortBy')),
              h('select', {
                className: 'tl-select',
                value: sortBy,
                onChange: (event) => setSortBy(event.target.value),
              },
                h('option', { value: 'stale' }, t('sortDefault')),
                h('option', { value: 'score' }, t('sortScore')),
                h('option', { value: 'days' }, t('sortDays')),
                h('option', { value: 'personal' }, t('sortPersonal')))),
            h('label', { className: 'tl-field' },
              h('input', {
                type: 'checkbox',
                checked: onlyStale,
                onChange: (event) => setOnlyStale(event.target.checked),
              }),
              h('span', null, t('onlyStale')))),

          visibleRows.length === 0
            ? h(Empty, { t: t('empty') })
            : h('table', { className: 'tl-table' },
              h('thead', null, h('tr', null,
                h('th', { scope: 'col' }, t('company')),
                h('th', { scope: 'col' }, t('stage')),
                h('th', { scope: 'col' }, t('days')),
                h('th', { scope: 'col' }, t('score')),
                h('th', { scope: 'col' }, t('tier')),
                h('th', { scope: 'col' }, t('personalEmail')),
                h('th', { scope: 'col' }, t('roleEmail')),
                h('th', { scope: 'col' }, t('dmu')),
                h('th', { scope: 'col' }, t('nextAction')))),
              h('tbody', null, visibleRows.map((row) => h(AccountRow, {
                key: row.id, t, row, onOpen: () => onOpenAccount(row.id),
              }))))),

        h('div', { className: 'tl-section' },
          h('div', { className: 'tl-section-t' }, t('kpiTitle')),
          h('div', { className: 'tl-kpi' },
            h('div', { className: 'tl-kpi-row' },
              h('div', { className: 'tl-kpi-k' }, t('personalEmail')),
              h('div', { className: 'tl-kpi-v tl-mono' }, pct(kpi.metrics.personalEmailRatio)),
              h('div', { className: 'tl-kpi-g' }, `${t('target')} ${pct(kpi.targets.personalEmailRatio, 0)}`)),
            h('div', { className: 'tl-kpi-row' },
              h('div', { className: 'tl-kpi-k' }, t('verifyStatus')),
              h('div', { className: 'tl-kpi-v tl-mono' },
                `${kpi.emails.verified}/${kpi.emails.total}`),
              h('div', { className: 'tl-kpi-g' }, t('verifyStatus'))),
            h('div', { className: 'tl-kpi-row' },
              h('div', { className: 'tl-kpi-k' }, t('touches')),
              h('div', { className: 'tl-kpi-v tl-mono' }, kpi.touches.sent),
              h('div', { className: 'tl-kpi-g' }, `${t('typeCatchall')}：${kpi.emails.catchall}`)))))
    }

    /** 一行账户。可聚焦、支持键盘，点击或回车打开详情。 */
    function AccountRow({ t, row, onOpen }) {
      return h('tr', {
        'data-stale': row.stale ? 'true' : undefined,
        role: 'button',
        tabIndex: 0,
        onClick: onOpen,
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onOpen()
          }
        },
      },
        h('td', { className: 'tl-cell-name' }, row.name),
        h('td', null, row.stageLabel),
        h('td', { className: 'tl-mono' },
          row.stale
            ? h(Tag, { tone: 'err' }, `${row.days}${t('days')} / ${t('threshold')} ${row.staleLimit}${t('days')}`)
            : `${row.days}${t('days')}`),
        // 分数下面挂覆盖率：同一列里「分低」和「没材料」要能分开读。
        // 用 tl-card-x 这个既有的次要说明 class，样式由宿主注入，不新增 CSS。
        h('td', { className: 'tl-mono' },
          row.fitScore === null ? '—' : row.fitScore,
          row.coverage === null || row.coverage === undefined
            ? null
            : h('div', { className: 'tl-card-x', style: { marginTop: 0 } },
              `${t('coverage')} ${covPct(row.coverage)}`)),
        h('td', null, row.tier ? h(Tag, { tone: row.tier }, row.tier) : '—'),
        h('td', { className: 'tl-mono' }, row.personalEmails),
        h('td', { className: 'tl-mono' }, row.roleEmails),
        h('td', null, row.gap
          ? h(Tag, { tone: 'warn' }, t('noDmu'))
          : h(Tag, { tone: 'ok' }, t('hasDmu'))),
        h('td', { className: 'tl-cell-note' }, row.nextAction || '—'))
    }

    // ---------- Tab 2：画像评分卡 ----------

    function ScoreTab({ t, batchId, onOpenAccount, tick }) {
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(true)

      const load = useCallback(() => {
        setError(null)
        setLoading(true)
        const q = batchId ? `?batchId=${encodeURIComponent(batchId)}` : ''
        get(`/scorecard${q}`)
          .then(setData)
          .catch((e) => setError(e.message))
          .finally(() => setLoading(false))
      }, [batchId, tick])

      useEffect(() => { load() }, [load])

      if (error) {
        return h('div', null,
          h('div', { className: 'tl-err' }, `${t('error')}：${error}`),
          h('div', { style: { marginTop: 10 } },
            h('button', { className: 'tl-btn', onClick: load }, t('retry'))))
      }
      if (loading && !data) return h(Empty, { t: t('loading') })
      if (!data) return h(Empty, { t: t('loading') })
      // 空态要区分"没有账户"和"有账户但没打分"——后者该提示去打分，不是去建批次
      if (data.total === 0) {
        return h(Empty, { t: t('scorecardEmpty'), hint: t('scorecardEmptyHint') })
      }

      const lineRules = data.rules || {}
      const lineKeys = Object.keys(lineRules)
      const tunerLines = lineKeys.map((k) => ({ key: k, label: lineRules[k].label || k }))
      // 单条产品线时，池头直接显示这条线的规则；多条时按线分组显示
      const ruleFor = (tier) => {
        if (lineKeys.length === 1) return lineRules[lineKeys[0]][tier] || ''
        return lineKeys.map((k) => `${lineRules[k].label}：${lineRules[k][tier]}`).join('　·　')
      }

      return h('div', null,
        h('div', { className: 'tl-cards' },
          h(StatCard, { label: `A ${t('pool')}`, value: data.counts.A }),
          h(StatCard, { label: `B ${t('pool')}`, value: data.counts.B }),
          h(StatCard, { label: `C ${t('pool')}`, value: data.counts.C }),
          h(StatCard, { label: `D ${t('pool')}`, value: data.counts.D }),
          h(StatCard, { label: t('total'), value: data.total })),

        // 多产品线时先给一张按线分组的概览，让「哪些是 SSD、哪些是 RDIMM」一眼可见
        lineKeys.length > 1
          ? h('div', { className: 'tl-section' },
            h('div', { className: 'tl-section-t' }, t('byProductLine')),
            h('table', { className: 'tl-table' },
              h('thead', null, h('tr', null,
                h('th', { scope: 'col' }, t('productLine')),
                h('th', { scope: 'col' }, 'A'),
                h('th', { scope: 'col' }, 'B'),
                h('th', { scope: 'col' }, 'C'),
                h('th', { scope: 'col' }, 'D'),
                h('th', { scope: 'col' }, t('total')),
                h('th', { scope: 'col' }, t('avgCoverage')))),
              h('tbody', null, lineKeys.map((key) => h('tr', { key },
                h('td', null, lineRules[key].label),
                h('td', { className: 'tl-mono' }, data.byLine[key].A),
                h('td', { className: 'tl-mono' }, data.byLine[key].B),
                h('td', { className: 'tl-mono' }, data.byLine[key].C),
                h('td', { className: 'tl-mono' }, data.byLine[key].D),
                h('td', { className: 'tl-mono' }, data.byLine[key].total),
                // 平均覆盖紧挨着账户数：家数多但平均覆盖低，说明这条线的高分
                // 大量来自缺失维度的中性兜底，只看家数与分层读不出来。
                // null 表示这条线还没有算过覆盖率的账户，不给 0%——那是另一个结论。
                h('td', { className: 'tl-mono' },
                  typeof lineRules[key].avgCoverage === 'number'
                    ? covPct(lineRules[key].avgCoverage)
                    : '—'))))))
          : null,

        h('div', { className: 'tl-pools' },
          ['A', 'B', 'C', 'D'].map((tier) => h('div', { key: tier, className: 'tl-pool', 'data-tier': tier },
            h('div', { className: 'tl-pool-head' },
              h('span', null, `${tier} ${t('pool')}`),
              h('span', { className: 'tl-mono' }, (data.pools[tier] || []).length)),
            h('div', { className: 'tl-pool-rule' }, ruleFor(tier)),
            h('div', { className: 'tl-pool-body' },
              (data.pools[tier] || []).length === 0
                ? h('div', { className: 'tl-empty' }, t('empty'))
                : (data.pools[tier] || []).map((account) => h('div', {
                  key: account.id,
                  className: 'tl-pool-row',
                  role: 'button',
                  tabIndex: 0,
                  onClick: () => onOpenAccount(account.id),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onOpenAccount(account.id)
                    }
                  },
                },
                  h('div', { className: 'tl-pool-name' }, account.name),
                  h('div', { className: 'tl-pool-meta' },
                    `${account.fitScore}${account.scoreMax && account.scoreMax !== 100 ? `/${account.scoreMax}` : ''}`
                    + ` · ${account.country || '—'} · ${account.stage}`
                    + (lineKeys.length > 1 ? ` · ${account.productLine}` : '')),
                  account.fitDetail?.pendingProductionReview
                    ? h('div', { className: 'tl-pool-meta' }, h(Tag, { tone: 'warn' }, t('pending')))
                    : null,
                  // 待补证单独标一个：这种账户层级是真的，但材料补齐后会变，
                  // 和「已查清」的混在一起看，会把待办当成结论。
                  account.fitDetail?.needsEvidence
                    ? h('div', { className: 'tl-pool-meta' }, h(Tag, { tone: 'warn' }, t('needsEvidence')))
                    : null)))))),

        h(ScorecardTuner, { t, lines: tunerLines, onChanged: load }))
    }

    /**
     * 评分卡微调面板：改维度权重与 A/B 阈值，先预览影响再保存。
     * 只让改"权重和阈值"——门槛规则改了等于换产品逻辑，不放在这里。
     */
    function ScorecardTuner({ t, lines, onChanged }) {
      const [open, setOpen] = useState(false)
      const [line, setLine] = useState('')
      const [draft, setDraft] = useState(null)
      const [weights, setWeights] = useState({})
      const [thresholds, setThresholds] = useState({ A: 75, B: 60, C: 45 })
      // 门槛策略：{ 门槛 id: 'require_evidence' | 'cap_tier' | null }。
      // null 表示「不显式设置」，回到引擎缺省，与「设成 cap_tier」不是一回事。
      const [policies, setPolicies] = useState({})
      // 词典：六个文本域的编辑态，一行一条。存成字符串而不是数组，是因为中途会有
      // 空行与首尾空格，边输边转数组会让光标位置在每次回车后跳走。
      const [dictText, setDictText] = useState({
        categoryWords: '', codeInclude: '', codeExclude: '',
        softwareWords: '', peerWords: '', nonBusinessWords: '',
      })
      const [preview, setPreview] = useState(null)
      const [versions, setVersions] = useState(null)
      const [retireNote, setRetireNote] = useState('')
      const [message, setMessage] = useState(null)
      const [busy, setBusy] = useState(false)
      // 版本列表要能在保存草稿后单独重拉，用一个计数触发 effect。
      const [versionTick, setVersionTick] = useState(0)

      const activeLine = line || (lines[0] ? lines[0].key : '')

      // 把评分卡拉进界面状态。发布、回滚、首次打开都要做同一件事，
      // 三处各写一遍的话，哪天改了其中一个字段就会有一处停留在旧值上。
      const applyDraft = (next) => {
        setDraft(next)
        const w = {}
        for (const d of next.dimensions || []) w[d.key] = d.max
        setWeights(w)
        setThresholds({
          A: next.tierThresholds?.A ?? 75,
          B: next.tierThresholds?.B ?? 60,
          C: next.tierThresholds?.C ?? 45,
        })
        // 门槛策略同样要整体重设：换产品线之后沿用上一条线的映射，
        // 会出现「G3 上显示的是 SSD 的策略、实际保存的是 RDIMM 的卡」。
        const p = {}
        for (const g of next.gates || []) p[g.id] = g.unknownPolicy || null
        setPolicies(p)
        // 词表同样按行铺进文本域。换产品线时不重设，文本框里留的是上一条线的词，
        // 一保存就把 SSD 的品类词写进 RDIMM 那一版。
        const d = next.dictionaries || {}
        const join = (list) => (Array.isArray(list) ? list.join('\n') : '')
        setDictText({
          categoryWords: join(d.categoryWords),
          codeInclude: join(d.codeWhitelist?.include),
          codeExclude: join(d.codeWhitelist?.exclude),
          softwareWords: join(d.softwareWords),
          peerWords: join(d.peerWords),
          nonBusinessWords: join(d.nonBusinessWords),
        })
      }

      // 文本域 → 词表数组。空行与首尾空格在这里就清掉，与后端 normalizeWordList
      // 的规则一致；后端仍然会再清一遍，因为工具调用不经过这个界面。
      const splitWords = (text) => text.split('\n').map((s) => s.trim()).filter((s) => s !== '')

      // 生效卡换版之后重读一次。失败不打断：版本列表已经刷新了，
      // 界面上少一步重读不该弹一个错误盖掉「发布成功」的提示。
      const reloadDraft = () => get(`/scorecard-draft?line=${encodeURIComponent(activeLine)}`)
        .then((res) => applyDraft(res.draft))
        .catch(() => {})

      // 打开或换线时拉草稿
      useEffect(() => {
        if (!open || !activeLine) return
        let abandoned = false
        setMessage(null)
        setPreview(null)
        get(`/scorecard-draft?line=${encodeURIComponent(activeLine)}`)
          .then((body) => {
            if (abandoned) return
            applyDraft(body.draft)
          })
          .catch((e) => { if (!abandoned) setMessage({ tone: 'err', text: e.message }) })
        return () => { abandoned = true }
      }, [open, activeLine])

      // 版本历史单独拉：草稿里只有「当前生效」和「待发布」，历史要另一条路由。
      useEffect(() => {
        if (!open || !activeLine) return
        let abandoned = false
        get(`/profile-versions?line=${encodeURIComponent(activeLine)}`)
          .then((body) => {
            if (!abandoned) setVersions(body.lines?.[activeLine] || null)
          })
          .catch(() => { if (!abandoned) setVersions(null) })
        return () => { abandoned = true }
      }, [open, activeLine, versionTick])

      const total = draft
        ? draft.dimensions.reduce((s, d) => s + (Number(weights[d.key]) || 0), 0)
        : 0
      const totalOk = total === 100

      // 一次性把写请求收在一处：POST 的载荷形状不同（改卡 / 发布 / 退休），
      // 但错误处理与 busy 收尾完全一样，分开写三份只会三份走偏。
      const submit = async (path, payload, onOk) => {
        if (!draft) return
        setBusy(true)
        setMessage(null)
        try {
          const res = await fetch(`${API}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({ productLine: activeLine, ...payload }),
          })
          const body = await res.json().catch(() => ({}))
          if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`)
          onOk(body)
        } catch (e) {
          setMessage({ tone: 'err', text: e.message })
        } finally {
          setBusy(false)
        }
      }

      // 载荷形状：权重、阈值、门槛策略、词典各一块。词典始终整份发出去，不按
      // 「改过哪一项」挑着发——挑着发的判断要在前端做一遍，做错的后果是某次保存
      // 静默丢了一整份词表。
      const post = (path, onOk) => submit(
        path,
        {
          patch: {
            weights,
            tierThresholds: thresholds,
            gates: policies,
            dictionaries: {
              categoryWords: splitWords(dictText.categoryWords),
              codeWhitelist: {
                include: splitWords(dictText.codeInclude),
                exclude: splitWords(dictText.codeExclude),
              },
              softwareWords: splitWords(dictText.softwareWords),
              peerWords: splitWords(dictText.peerWords),
              nonBusinessWords: splitWords(dictText.nonBusinessWords),
            },
          },
        },
        onOk,
      )

      const doPreview = () => post('/scorecard-preview', (body) => {
        if (body.errors && body.errors.length > 0) {
          setMessage({ tone: 'err', text: body.errors.join('；') })
          setPreview(null)
          return
        }
        setPreview(body)
        setMessage({ tone: 'ok', text: `${t('previewDone')}（${body.scored} ${t('accountsScored')}）` })
      })

      const doSave = () => post('/scorecard-save', (body) => {
        setMessage({ tone: 'ok', text: t('savedHint') })
        setPreview(null)
        // 草稿的 id 变了，版本表要重拉，否则「存了但列表里看不到」
        setVersionTick((n) => n + 1)
        setDraft((prev) => (prev ? { ...prev, pendingDraft: body.draft || null } : prev))
        // 后端清过的词表要回填：粘贴进来的空行、重复项在保存时被清掉，
        // 界面不回填就与草稿里真正存下的内容不一致。
        if (Array.isArray(body.dictionaryWarnings) && body.dictionaryWarnings.length > 0) {
          setMessage({ tone: 'ok', text: `${t('savedHint')} ${body.dictionaryWarnings.join('；')}` })
        }
        if (onChanged) onChanged()
      })

      const doPublish = (versionId) => {
        if (typeof window !== 'undefined' && !window.confirm(t('confirmPublish'))) return
        submit('/profile-version-publish', { versionId }, () => {
          setMessage({ tone: 'ok', text: t('publishedHint') })
          setPreview(null)
          setVersionTick((n) => n + 1)
          // 生效卡换了一版，维度和阈值都要重读，否则界面还停在旧值上
          reloadDraft()
          if (onChanged) onChanged()
        })
      }

      const doRetire = (versionId) => {
        if (typeof window !== 'undefined' && !window.confirm(t('confirmRetire'))) return
        submit('/profile-version-retire', { versionId, reason: retireNote }, () => {
          setMessage({ tone: 'ok', text: t('retiredHint') })
          setRetireNote('')
          setVersionTick((n) => n + 1)
          if (onChanged) onChanged()
        })
      }

      // 回滚 = 把旧版本的卡复制成新版本再发布。旧记录保持退休状态，
      // 界面上会多出一行「回滚自 xxx」，两份记录都在。
      const doRollback = (versionId) => {
        if (typeof window !== 'undefined' && !window.confirm(t('confirmRollback'))) return
        submit('/profile-version-rollback', { versionId }, (body) => {
          setMessage({
            tone: 'ok',
            text: `${t('rolledBackHint')}（${t('activeVersion')} ${body.versionId}）`,
          })
          setPreview(null)
          setVersionTick((n) => n + 1)
          reloadDraft()
          if (onChanged) onChanged()
        })
      }

      if (!open) {
        return h('div', { className: 'tl-section' },
          h('button', { className: 'tl-btn', onClick: () => setOpen(true) }, t('tuneOpen')))
      }

      return h('div', { className: 'tl-section tl-tuner' },
        h('div', { className: 'tl-toolbar' },
          h('div', { className: 'tl-section-t', style: { margin: 0 } }, t('tuneTitle')),
          h('span', { className: 'tl-spacer' }),
          h('button', { className: 'tl-btn', onClick: () => setOpen(false) }, t('tuneClose'))),

        h('div', { className: 'tl-card-x', style: { marginTop: 0, marginBottom: 10 } }, t('tuneHint')),

        // 当前生效版本与待发布草稿分两行显示。合成一行的话，「改过但没发布」
        // 这种状态就看不出来，改完不发布会以为已经生效了。
        h('div', { className: 'tl-toolbar', style: { marginBottom: 8 } },
          h('span', { className: 'tl-field' },
            h('span', null, t('activeVersion')),
            h('b', { className: 'tl-mono' },
              draft && draft.profileVersionId ? draft.profileVersionId : t('noVersion'))),
          draft && draft.engineVersion
            ? h('span', { className: 'tl-card-x', style: { margin: 0 } },
              `${t('engineVersion')} ${draft.engineVersion}`)
            : null,
          draft && draft.pendingDraft
            ? h('span', { className: 'tl-field', 'data-bad': 'true' },
              `${t('pendingDraft')} ${draft.pendingDraft.id}`)
            : null),

        h('div', { className: 'tl-toolbar' },
          h('label', { className: 'tl-field' },
            h('span', null, t('productLine')),
            h('select', {
              className: 'tl-select',
              value: activeLine,
              onChange: (e) => setLine(e.target.value),
            }, lines.map((l) => h('option', { key: l.key, value: l.key }, l.label)))),
          h('label', { className: 'tl-field' },
            h('span', null, 'A ≥'),
            h('input', {
              className: 'tl-input tl-input-num',
              type: 'number',
              min: 0,
              max: 100,
              value: thresholds.A,
              onChange: (e) => setThresholds({ ...thresholds, A: Number(e.target.value) }),
            })),
          h('label', { className: 'tl-field' },
            h('span', null, 'B ≥'),
            h('input', {
              className: 'tl-input tl-input-num',
              type: 'number',
              min: 0,
              max: 100,
              value: thresholds.B,
              onChange: (e) => setThresholds({ ...thresholds, B: Number(e.target.value) }),
            })),
          h('label', { className: 'tl-field' },
            h('span', null, 'C ≥'),
            h('input', {
              className: 'tl-input tl-input-num',
              type: 'number',
              min: 0,
              max: 100,
              value: thresholds.C,
              onChange: (e) => setThresholds({ ...thresholds, C: Number(e.target.value) }),
            })),
          h('span', { className: 'tl-field', 'data-bad': totalOk ? undefined : 'true' },
            `${t('sumLabel')} ${total} / 100`)),

        message
          ? h('div', {
            className: message.tone === 'err' ? 'tl-err' : 'tl-ok',
            style: { marginBottom: 10, padding: '6px 10px', fontSize: 12 },
          }, message.text)
          : null,

        draft && draft.dimensions.length > 0
          ? h('table', { className: 'tl-table' },
            h('thead', null, h('tr', null,
              h('th', { scope: 'col' }, t('dimension')),
              h('th', { scope: 'col' }, t('current')),
              h('th', { scope: 'col' }, t('newMax')))),
            h('tbody', null, draft.dimensions.map((d) => h('tr', { key: d.key },
              h('td', null, d.label),
              h('td', { className: 'tl-mono' }, d.max),
              h('td', null, h('input', {
                className: 'tl-input tl-input-num',
                type: 'number',
                min: 0,
                max: 100,
                value: weights[d.key] ?? d.max,
                onChange: (e) => setWeights({ ...weights, [d.key]: Number(e.target.value) }),
              }))))))
          : h(Empty, { t: t('loading') }),

        // 硬门槛分区。只开放 unknownPolicy 一列：规则与参数属于「这条线在判什么」，
        // 换它等于换产品逻辑，只能改配置文件 + 测试，不给界面开口子。
        // 不出 unknown 的门槛把下拉换成一行说明，否则用户会以为配了有效。
        draft && draft.gates && draft.gates.length > 0
          ? h('div', { className: 'tl-section', style: { marginTop: 12 } },
            h('div', { className: 'tl-section-t' }, t('gatesTitle')),
            h('div', { className: 'tl-card-x', style: { marginBottom: 8 } }, t('gatesHint')),
            h('table', { className: 'tl-table' },
              h('thead', null, h('tr', null,
                h('th', { scope: 'col' }, 'ID'),
                h('th', { scope: 'col' }, t('dimension')),
                h('th', { scope: 'col' }, t('gatePolicy')))),
              h('tbody', null, draft.gates.map((g) => h('tr', {
                key: g.id,
                // 不可配的行整行标灰：它和数据行长得一样的话，
                // 「为什么这行没有下拉」会被当成界面坏了
                'data-na': g.policyEditable ? undefined : 'true',
                style: g.policyEditable ? undefined : { opacity: 0.55 },
              },
                h('td', { className: 'tl-mono' }, g.id),
                h('td', null,
                  g.label,
                  h('span', { className: 'tl-card-x', style: { margin: 0, marginLeft: 6 } },
                    `${g.rule} · ${t('gateRulesFixed')}`)),
                h('td', null, g.policyEditable
                  ? h('select', {
                    className: 'tl-select',
                    value: policies[g.id] || '',
                    onChange: (e) => setPolicies({ ...policies, [g.id]: e.target.value || null }),
                  },
                    h('option', { value: '' }, t('gatePolicyUnset')),
                    h('option', { value: 'require_evidence' }, t('gatePolicyEvidence')),
                    h('option', { value: 'cap_tier' }, t('gatePolicyCap')))
                  : h('span', { className: 'tl-card-x', style: { margin: 0 } }, t('gatePolicyNa'))))))))
          : null,

        // 词典分区。四个词表加两个编码表，都是文本域：改的是几十上百条，
        // 一条一个输入框排下来既占地方，也没法从表格或文档里整段贴进来。
        draft && draft.dictionaries
          ? h('div', { className: 'tl-section', style: { marginTop: 12 } },
            h('div', { className: 'tl-section-t' }, t('dictTitle')),
            h('div', { className: 'tl-card-x', style: { marginBottom: 8 } },
              `${t('dictHint')} ${draft.dictionariesFromVersion ? t('dictFromVersion') : t('dictFromConfig')}`),
            h('div', { className: 'tl-dict-grid' },
              [['categoryWords', 'dictCategory'], ['codeInclude', 'dictCodeInclude'],
                ['codeExclude', 'dictCodeExclude'], ['softwareWords', 'dictSoftware'],
                ['peerWords', 'dictPeer'], ['nonBusinessWords', 'dictNonBusiness']]
                .map(([key, labelKey]) => h('label', { key, className: 'tl-dict-cell' },
                  h('span', { className: 'tl-check-k' }, t(labelKey)),
                  h('textarea', {
                    className: 'tl-input tl-dict-area',
                    spellCheck: false,
                    value: dictText[key],
                    onChange: (e) => setDictText({ ...dictText, [key]: e.target.value }),
                  })))),
            h('div', { className: 'tl-card-x' }, t('dictEmptyForbidden')))
          : null,

        // 关键人策略分区，只读。它解释档案页的联系人为什么按这个顺序排；
        // 顺序本身由配置文件的 rolePolicy 决定，改它要动配置和测试。
        draft && draft.rolePolicy && draft.rolePolicy.rolePriority
          ? h('div', { className: 'tl-section', style: { marginTop: 12 } },
            h('div', { className: 'tl-section-t' }, t('roleTitle')),
            h('div', { className: 'tl-card-x', style: { marginBottom: 8 } }, t('roleHint')),
            h('table', { className: 'tl-table' },
              h('thead', null, h('tr', null,
                h('th', { scope: 'col' }, t('roleNature')),
                h('th', { scope: 'col' }, t('rolePriorityOrder')))),
              h('tbody', null, NATURE_ORDER.map((nature) => h('tr', { key: nature },
                h('td', null, t(NATURE_KEY[nature] || 'natureUnknown')),
                h('td', null, (draft.rolePolicy.rolePriority[nature] || [])
                  .map((tag) => t(tag)).join(' › ')))))))
          : null,

        h('div', { className: 'tl-toolbar', style: { marginTop: 10 } },
          h('button', {
            className: 'tl-btn', disabled: busy || !totalOk, onClick: doPreview,
          }, busy ? t('loading') : t('previewBtn')),
          h('button', {
            className: 'tl-btn', disabled: busy || !totalOk || !preview, onClick: doSave,
          }, t('saveBtn')),
          // 发布按钮直接给当前草稿：草稿是刚存下的那一版，
          // 让用户先去历史表里再点一次，是把两步并成一步的地方又拆开。
          draft && draft.pendingDraft
            ? h('button', {
              className: 'tl-btn',
              disabled: busy,
              onClick: () => doPublish(draft.pendingDraft.id),
            }, t('publishBtn'))
            : null,
          h('span', { className: 'tl-card-x', style: { margin: 0 } }, t('mustPreview'))),

        // 版本历史。草稿可以发布，生效中的可以退休，已退休的可以回滚
        // （回滚造一条新版本，不复活旧记录）。
        versions
          ? h('div', { className: 'tl-section', style: { marginTop: 12 } },
            h('div', { className: 'tl-section-t' }, t('versionsTitle')),
            h('div', { className: 'tl-card-x', style: { marginBottom: 8 } }, t('versionsHint')),
            h('table', { className: 'tl-table' },
              h('thead', null, h('tr', null,
                h('th', { scope: 'col' }, t('versionsTitle')),
                h('th', { scope: 'col' }, t('statusCol')),
                h('th', { scope: 'col' }, t('threshold')),
                h('th', { scope: 'col' }, t('versionTotalMax')),
                h('th', { scope: 'col' }, t('savedAt')),
                h('th', { scope: 'col' }, t('actions')))),
              h('tbody', null, versions.versions.map((v) => h('tr', { key: v.id },
                h('td', null,
                  h('span', { className: 'tl-mono' }, v.id),
                  v.origin === 'legacy'
                    ? h('span', { className: 'tl-card-x', style: { marginLeft: 6 } }, 'legacy')
                    : null,
                  v.note ? h('div', { className: 'tl-card-x' }, v.note) : null,
                  v.supersededBy
                    ? h('div', { className: 'tl-card-x' }, `${t('supersededBy')} ${v.supersededBy}`)
                    : null),
                h('td', null,
                  h('span', {
                    className: v.status === 'published' ? 'tl-ok' : 'tl-card-x',
                  }, t(`status${v.status.charAt(0).toUpperCase()}${v.status.slice(1)}`))),
                h('td', { className: 'tl-mono' },
                  v.tierThresholds
                    ? `A${v.tierThresholds.A}/B${v.tierThresholds.B}/C${v.tierThresholds.C}`
                    : '—'),
                h('td', { className: 'tl-mono' }, v.totalMax === null ? '—' : String(v.totalMax)),
                h('td', { className: 'tl-mono', style: { fontSize: 11 } },
                  (v.publishedAt || v.createdAt || '').slice(0, 16).replace('T', ' ')),
                h('td', null,
                  v.status === 'draft'
                    ? h('button', {
                      className: 'tl-btn', disabled: busy, onClick: () => doPublish(v.id),
                    }, t('publishBtn'))
                    : null,
                  v.status === 'published'
                    ? h('button', {
                      className: 'tl-btn', disabled: busy, onClick: () => doRetire(v.id),
                    }, t('retireBtn'))
                    : null,
                  // 已退休的可以回滚：回滚造一条新版本，不复活旧记录
                  v.status === 'retired'
                    ? h('button', {
                      className: 'tl-btn', disabled: busy, onClick: () => doRollback(v.id),
                    }, t('rollbackBtn'))
                    : null)))))
            ,
            // 退休原因可留空。留空也允许：写不出原因的时候强行要求填，
            // 只会得到一堆「不需要了」。
            h('input', {
              className: 'tl-input',
              style: { marginTop: 8 },
              placeholder: t('retireReason'),
              value: retireNote,
              onChange: (e) => setRetireNote(e.target.value),
            }))
          : null,

        preview
          ? h('div', { className: 'tl-section' },
            h('div', { className: 'tl-section-t' }, t('impactTitle')),
            h('div', { className: 'tl-cards' },
              ['A', 'B', 'C', 'D'].map((tier) => h(StatCard, {
                key: tier,
                label: `${tier} ${t('pool')}`,
                value: `${preview.before?.[tier] ?? 0} → ${preview.after?.[tier] ?? 0}`,
              }))),
            preview.moved && preview.moved.length > 0
              ? h('table', { className: 'tl-table' },
                h('thead', null, h('tr', null,
                  h('th', { scope: 'col' }, t('company')),
                  h('th', { scope: 'col' }, t('tier')),
                  h('th', { scope: 'col' }, t('score')))),
                h('tbody', null, preview.moved.map((m) => h('tr', { key: m.accountId },
                  h('td', null, m.name),
                  h('td', null, `${m.from || '—'} → ${m.to}`),
                  h('td', { className: 'tl-mono' }, `${m.fromScore ?? '—'} → ${m.toScore}`)))))
              : h('div', { className: 'tl-card-x' }, t('noMove')))
          : null)
    }

    // ---------- Tab 3：线索池 ----------

    // 左栏常驻列表，详情走右侧抽屉。早期版本列表与详情二选一，
    // 点开一个人就看不到列表，返回时还要把列表重拉一遍。
    const CAP_KEY = {
      all: 'leadCapAll',
      mail: 'leadCapMail',
      social: 'leadCapSocial',
      li: 'leadCapLi',
      none: 'leadCapNone',
    }

    const CAP_SHORT_KEY = {
      mail: 'leadCapMailShort',
      social: 'leadCapSocialShort',
      li: 'leadCapLiShort',
      none: 'leadCapNoneShort',
    }

    // 证据链里的 method 是数据词汇，展示时换成能看懂的名字。
    const METHOD_LABEL = {
      import: '慧思海关导入',
      official_site: '官网核验',
      qhs_api: '环球搜',
      registry: '工商登记库',
      linkedin_person: 'LinkedIn 个人页',
      linkedin_company: 'LinkedIn 公司页',
      google_search: 'Google 搜索',
      pattern_guess: '邮箱规律推测',
      enrichment_api: '富化接口',
      trade_show: '展会',
    }

    const SOCIAL_LABEL = {
      whatsapp: 'WhatsApp',
      zalo: 'Zalo',
      telegram: 'Telegram',
      line: 'LINE',
      kakao: 'KakaoTalk',
      wechat: 'WeChat',
      viber: 'Viber',
    }

    /**
     * 通道全貌的顺序，与后端 REACH_CHANNELS 一致（价值从高到低）。
     *
     * 前端不 import 后端常量：这个 bundle 跑在浏览器里，引 lib 目录会把整个
     * 服务端模块带进来。顺序写在这里，两边改动时对照改——顺序错了只是展示顺序
     * 不同，不影响任何判断。
     */
    const CHANNEL_ORDER = [
      { key: 'email_personal', label: '人名邮箱' },
      { key: 'email_role', label: '岗位邮箱' },
      { key: 'email_company', label: '公司邮箱' },
      { key: 'whatsapp', label: 'WhatsApp' },
      { key: 'phone', label: '电话' },
      { key: 'linkedin_dm', label: 'LinkedIn' },
      { key: 'zalo', label: 'Zalo/LINE/Telegram' },
      { key: 'wechat', label: '微信' },
    ]

    const PERSON_TAG_ORDER = ['decision', 'purchasing', 'technical', 'user_dept', 'company_window', 'noTag']

    // 客户开发状态。与 stage 是两根轴：stage 是数据加工进度（S1–S6），
    // 这里是跟进进度。值与后端的 DEV_STATUSES 一一对应，标签走文案表。
    const DEV_STATUS_ORDER = ['new', 'working', 'awaiting_reply', 'replied']
    const DEV_STATUS_KEY = {
      new: 'leadDevNew',
      working: 'leadDevWorking',
      awaiting_reply: 'leadDevAwaitingReply',
      replied: 'leadDevReplied',
    }

    const LEAD_TABS = [
      ['summary', 'leadTabSummary'],
      ['contacts', 'leadTabContacts'],
      ['follow', 'leadTabFollow'],
      ['source', 'leadTabSource'],
    ]

    // 候选域名的来源。后端用数据词汇，界面要翻成人话：huisi_site 是采集站点，
    // 不是客户自己的站，照抄「huisi_site」会让人以为那是客户官网。
    const DOMAIN_REASON_KEY = {
      email_domain: 'domainSrcEmail',
      huisi_site: 'domainSrcHuisi',
      serp_exact: 'domainSrcSerpExact',
      serp_feature: 'domainSrcSerpFeature',
      pattern_guess: 'domainSrcPattern',
    }

    const DOMAIN_VERDICT_KEY = {
      confirmed: 'domainVerdictConfirmed',
      likely: 'domainVerdictLikely',
      related_entity: 'domainVerdictRelated',
      none: 'domainVerdictNone',
      rejected: 'domainVerdictRejected',
    }

    /**
     * 默认选中哪条候选。
     *
     * 不选第一行：后端按 tier 升序排，而 tier 只说明「这个域名从哪来」，
     * 不说明「这个域名验过」。人工确认是盖章动作，默认落点要是机器最看好的
     * 那一条，否则一路点下去就是给错的公司盖章。同判定再按 tier 小的优先。
     */
    const DOMAIN_VERDICT_RANK = { confirmed: 0, likely: 1, related_entity: 2, none: 3, rejected: 4 }
    // 徽章配色按语义走，不按 rank：rank 只用来排序，confirmed 和 rejected 隔着三档，
    // 用同一个渐变色带会读成「程度不同」。
    const DOMAIN_VERDICT_TONE = {
      confirmed: 'ok', likely: 'warn', related_entity: 'idle', none: 'idle', rejected: 'err',
    }

    function defaultDomainPick(list) {
      let best = null
      for (const item of list) {
        if (!item || !item.domain) continue
        const rank = DOMAIN_VERDICT_RANK[item.verdict]
        const tier = Number.isFinite(item.tier) ? item.tier : 99
        if (!best) { best = { domain: item.domain, rank, tier }; continue }
        const bestRank = best.rank === undefined ? 9 : best.rank
        if (rank !== undefined && (rank < bestRank || (rank === bestRank && tier < best.tier))) {
          best = { domain: item.domain, rank, tier }
        }
      }
      return best ? best.domain : ''
    }

    // 简介来源。'' 是「采集到了文字但来源没记」，与「没采集」是两件事，
    // 所以这里给它一个「未知」而不是并到缺失文案里。
    const BRIEF_SOURCE_KEY = {
      about_section: 'briefSourceAbout',
      meta_description: 'briefSourceMeta',
      og_description: 'briefSourceOg',
      longest_block: 'briefSourceBlock',
      agent: 'briefSourceAgent',
    }

    /** 搜索命中范围：客户名、域名、城市，以及联系人的姓名与职位。 */
    function leadMatches(row, needle) {
      if (!needle) return true
      const hay = [row.name, row.domain, row.city].concat(row.contactNames || [])
      return hay.some((v) => v && String(v).toLowerCase().includes(needle))
    }

    function PeopleTab({ t, batchId, openAccountId, onConsumeOpen, tick, onBulk }) {
      const [selectedId, setSelectedId] = useState(null)
      const [drawerTab, setDrawerTab] = useState('summary')
      const [q, setQ] = useState('')
      const [capFilter, setCapFilter] = useState('all')
      const [detail, setDetail] = useState(null)
      const [error, setError] = useState(null)
      const [listError, setListError] = useState(null)
      const [accounts, setAccounts] = useState([])
      const [listLoading, setListLoading] = useState(true)
      const [channels, setChannels] = useState(null)
      // 抽屉里点重试时加一，详情 effect 的依赖里有它
      const [detailTick, setDetailTick] = useState(0)
      // 勾选集合只存 id：列表刷新后行对象是新的，id 才是稳定的。
      const [picked, setPicked] = useState([])
      // 待复核域名筛选。计数直接从列表行里现算，不为筛选另开一条请求：
      // /overview 已经把每个账户的 domainNeedsReview 带出来了。
      const [reviewOnly, setReviewOnly] = useState(false)

      // 渠道清单只需拉一次，和选中哪个账户无关
      useEffect(() => {
        get('/channels').then((body) => setChannels(body)).catch(() => {})
      }, [])

      // 一次性信号：父组件传来要打开的账户 id 时接进本组件选中态
      useEffect(() => {
        if (openAccountId) {
          setSelectedId(openAccountId)
          setDrawerTab('summary')
          onConsumeOpen()
        }
      }, [openAccountId, onConsumeOpen])

      // 列表一直要拉：抽屉开着时左栏还在，切批次也靠它刷新
      useEffect(() => {
        let abandoned = false
        setListLoading(true)
        const query = batchId ? `?batchId=${encodeURIComponent(batchId)}` : ''
        get(`/overview${query}`)
          .then((body) => {
            if (abandoned) return
            setAccounts(body.dashboard.rows)
            setListError(null)
          })
          .catch((e) => {
            if (!abandoned) setListError(e.message)
          })
          .finally(() => {
            if (!abandoned) setListLoading(false)
          })
        return () => { abandoned = true }
      }, [batchId, tick])

      // 选中账户时拉详情和关键人可信度。抽屉关掉就把 detail 清掉，
      // 否则再点开同一个人会先闪一帧上一个人的数据。
      useEffect(() => {
        if (!selectedId) {
          setDetail(null)
          setError(null)
          return undefined
        }
        let abandoned = false
        setError(null)
        Promise.all([
          get(`/account?id=${encodeURIComponent(selectedId)}`),
          get(`/contact-quality?id=${encodeURIComponent(selectedId)}`).catch(() => null),
        ])
          .then(([accountBody, qualityBody]) => {
            if (abandoned) return
            setDetail({ ...accountBody, quality: qualityBody })
          })
          .catch((e) => {
            if (!abandoned) setError(e.message)
          })
        return () => { abandoned = true }
      }, [selectedId, detailTick, tick])

      const closeDrawer = useCallback(() => {
        setSelectedId(null)
        setDetail(null)
        setDrawerTab('summary')
        setError(null)
      }, [])

      const needle = q.trim().toLowerCase()
      // 字段缺失说明后端这版还没把待复核标记放进总览。这时复选框置灰而不是
      // 静默勾上：勾了却筛不出任何行，看的人会以为库里真的没有待复核账户。
      const hasReviewField = accounts.some((row) => 'domainNeedsReview' in row)
      const reviewCount = accounts.filter((row) => row.domainNeedsReview === true).length
      const visible = accounts.filter((row) =>
        (capFilter === 'all' || row.capability === capFilter)
        && (!reviewOnly || row.domainNeedsReview === true)
        && leadMatches(row, needle))

      // 勾选只存 id，不存行对象：列表刷新后行对象是新的，id 才是稳定的。
      const togglePick = (id) => setPicked((cur) =>
        (cur.includes(id) ? cur.filter((x) => x !== id) : cur.concat(id)))
      // 表头勾选框管当前可见的这一屏，不包括被筛掉的
      const togglePage = () => setPicked((cur) => {
        const ids = visible.map((row) => row.id)
        const all = ids.length > 0 && ids.every((id) => cur.includes(id))
        return all
          ? cur.filter((id) => !ids.includes(id))
          : cur.concat(ids.filter((id) => !cur.includes(id)))
      })

      const pickedSet = {}
      for (const id of picked) pickedSet[id] = true
      const visIds = visible.map((row) => row.id)
      const pickedInView = visIds.filter((id) => pickedSet[id]).length
      const allPicked = visIds.length > 0 && pickedInView === visIds.length
      const somePicked = pickedInView > 0 && !allPicked
      // 浮条按「还在列表里的勾选」算：切了批次或改了筛选，勾选里已经消失的账户
      // 不该还挂在浮条上，否则会对着看不见的客户发动作。
      const liveSet = {}
      for (const row of accounts) liveSet[row.id] = true
      const pickedLive = picked.filter((id) => liveSet[id])

      /**
       * 批量动作的出口。
       *
       * 三个动作都交给面板层产提示词，本组件不发请求：改状态也一样，
       * 界面只把「改哪几家、改成什么」写清楚，由 Agent 调工具去改，
       * 结果回写后靠父组件的 tick 重拉。抽屉里的同名按钮与底部浮条走同一条路径，
       * 只是 ids 一个是单个、一个是勾选集合。
       */
      const fireBulk = (action, ids, extra) => {
        if (!ids || ids.length === 0) return
        if (typeof onBulk === 'function') onBulk(action, ids, extra)
      }

      return h('div', { className: 'tl-lead-wrap' },
        h('div', { className: 'tl-lead-main' },
          h('div', { className: 'tl-lead-filters' },
            h('div', { className: 'tl-lead-search' },
              h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', 'aria-hidden': 'true' },
                h('circle', { cx: 7, cy: 7, r: 5, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 }),
                h('line', { x1: 11.5, y1: 11.5, x2: 15, y2: 15, stroke: 'currentColor', strokeWidth: 1.6 })),
              h('input', {
                type: 'search',
                value: q,
                placeholder: t('leadSearch'),
                'aria-label': t('leadSearch'),
                onChange: (event) => setQ(event.target.value),
              })),
            h('select', {
              className: 'tl-select',
              value: capFilter,
              'aria-label': t('leadCapLabel'),
              onChange: (event) => setCapFilter(event.target.value),
            }, Object.keys(CAP_KEY).map((key) => h('option', { key, value: key }, t(CAP_KEY[key])))),
            h('label', {
              className: 'tl-field',
              title: hasReviewField ? t('domainReviewHint') : t('domainReviewUnavailable'),
            },
              h('input', {
                type: 'checkbox',
                checked: reviewOnly,
                disabled: !hasReviewField,
                onChange: (event) => setReviewOnly(event.target.checked),
              }),
              t('domainReviewFilter').replace('{n}', String(reviewCount))),
            h('span', { className: 'tl-lead-hint' }, t('leadCount').replace('{n}', visible.length))),

          hasReviewField
            ? null
            : h('div', { className: 'tl-lead-note' }, t('domainReviewUnavailable')),

          listError ? h('div', { className: 'tl-err' }, `${t('error')}：${listError}`) : null,

          listLoading
            ? h(Empty, { t: t('loading') })
            : visible.length === 0
              ? h('div', { className: 'tl-lead-empty' }, t('leadEmpty'))
              : h('table', { className: 'tl-table' },
                h('thead', null, h('tr', null,
                  h('th', { scope: 'col', className: 'tl-lead-pick' },
                    h('input', {
                      type: 'checkbox',
                      checked: allPicked,
                      ref: (node) => { if (node) node.indeterminate = somePicked },
                      'aria-label': t('leadSelectAll'),
                      onChange: togglePage,
                    })),
                  h('th', { scope: 'col' }, t('leadColCompany')),
                  h('th', { scope: 'col' }, t('leadColCountry')),
                  h('th', { scope: 'col' }, t('leadCapLabel')),
                  h('th', { scope: 'col' }, t('leadColSource')),
                  h('th', { scope: 'col' }, t('leadColFirstSeen')),
                  h('th', { scope: 'col' }, t('leadColStatus')))),
                h('tbody', null, visible.map((row) => {
                  const cap = row.capability || 'none'
                  const capText = t(CAP_SHORT_KEY[cap] || 'leadCapNoneShort')
                  const sources = row.sources || []
                  const on = pickedSet[row.id] === true
                  return h('tr', {
                    key: row.id,
                    role: 'button',
                    tabIndex: 0,
                    'data-on': selectedId === row.id ? 'true' : undefined,
                    onClick: () => setSelectedId(row.id),
                    onKeyDown: (event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        setSelectedId(row.id)
                      }
                    },
                  },
                    // 勾选框自己吃掉点击事件，否则勾一下顺手把抽屉也打开了
                    h('td', { className: 'tl-lead-pick' },
                      h('input', {
                        type: 'checkbox',
                        checked: on,
                        'aria-label': t('leadSelectRow').replace('{name}', row.name),
                        onClick: (event) => event.stopPropagation(),
                        onChange: () => togglePick(row.id),
                      })),
                    h('td', null, h('div', { className: 'tl-lead-co' },
                      row.name,
                      h('small', null, `${row.id} · ${row.domain || t('leadDomainMissing')}`))),
                    h('td', null,
                      row.country || '—',
                      h('div', { className: 'tl-lead-hint' }, row.city || t('leadCityMissing'))),
                    h('td', null, h('span', { className: 'tl-lead-cap', 'data-cap': cap },
                      row.contactCount
                        ? `${capText} · ${t('leadUnitPeople').replace('{n}', row.contactCount)}`
                        : capText)),
                    h('td', null, sources.length === 0
                      ? '—'
                      : h('div', { className: 'tl-lead-src' },
                        sources.map((label, i) => h('span', { key: `${label}-${i}` }, label)))),
                    h('td', { className: 'tl-mono' }, localDate(row.firstSeen)),
                    h('td', null, h('span', {
                      className: 'tl-lead-st',
                      'data-dev': row.devStatus || 'new',
                    }, t(DEV_STATUS_KEY[row.devStatus] || 'leadDevNew'))))
                }))),

          pickedLive.length > 0
            ? h('div', { className: 'tl-lead-bulk' },
              h('span', { className: 'tl-lead-bulk-n' },
                t('leadBulkSelected').replace('{n}', pickedLive.length)),
              h('button', {
                className: 'tl-lead-act-primary',
                title: t('leadActPending'),
                onClick: () => fireBulk('develop', pickedLive),
              }, t('leadActDevelop')),
              h('button', {
                className: 'tl-lead-act-ghost',
                title: t('leadActEnrichHint'),
                onClick: () => fireBulk('enrich', pickedLive),
              }, t('leadActEnrich')),
              h('select', {
                className: 'tl-lead-bulk-pick',
                // 受控值恒为空：这是动作选择器不是状态展示器。选完就执行并清空，
                // 否则选完还停在上一项，看起来像「这批客户就是这个状态」。
                value: '',
                'aria-label': t('leadBulkStatus'),
                onChange: (event) => {
                  const next = event.target.value
                  if (next) fireBulk('status', pickedLive, { status: next })
                },
              },
                h('option', { value: '' }, t('leadBulkStatus')),
                DEV_STATUS_ORDER.map((value) => h('option', { key: value, value },
                  t(DEV_STATUS_KEY[value])))),
              h('button', {
                className: 'tl-lead-bulk-x',
                title: t('leadBulkClear'),
                'aria-label': t('leadBulkClear'),
                onClick: () => setPicked([]),
              }, '×'))
            : null),

        h('div', { className: 'tl-lead-drawer', 'data-open': selectedId ? 'true' : 'false' },
          selectedId
            ? h(LeadDrawer, {
              t,
              detail,
              error,
              tab: drawerTab,
              channels,
              onTab: setDrawerTab,
              onClose: closeDrawer,
              onRetry: () => setDetailTick((n) => n + 1),
              onAction: fireBulk,
            })
            : null))
    }

    /**
     * 右侧抽屉。四个页签的数据都来自同一次 /account 请求，切页签不再发请求。
     * onAction 是「一键开发」「一键补全」的出口：两者都只产提示词，
     * 由面板层写进批次会话的草稿框。
     */
    function LeadDrawer({ t, detail, error, tab, channels, onTab, onClose, onRetry, onAction }) {
      const account = detail ? detail.account : null
      const meta = []
      if (account) {
        if (account.tier) meta.push(h(Tag, { key: 'tier', tone: account.tier }, account.tier))
        if (account.fitScore !== null && account.fitScore !== undefined) {
          const max = account.scoreMax && account.scoreMax !== 100 ? `/${account.scoreMax}` : ''
          meta.push(h(Tag, { key: 'score', tone: 'idle' }, `${t('score')} ${account.fitScore}${max}`))
        }
        if (account.stage) meta.push(h(Tag, { key: 'stage', tone: 'idle' }, account.stage))
        if (account.productLine) meta.push(h(Tag, { key: 'line', tone: 'idle' }, account.productLine))
      }

      let body
      if (error) {
        body = h('div', null,
          h('div', { className: 'tl-err' }, `${t('error')}：${error}`),
          h('div', { style: { marginTop: 10 } },
            h('button', { className: 'tl-btn', onClick: onRetry }, t('retry'))))
      } else if (!detail) {
        body = h(Empty, { t: t('loading') })
      } else if (tab === 'contacts') {
        body = h(LeadContactsPane, { t, detail, channels })
      } else if (tab === 'follow') {
        body = h(LeadFollowPane, { t, detail })
      } else if (tab === 'source') {
        body = h(LeadSourcePane, { t, detail, channels })
      } else {
        // onRetry 一路传到概况里的域名复核面板：确认完归属分层会变，
        // 抽屉手上这份详情已经旧了，让它按同一个入口自己重拉。
        body = h(LeadSummaryPane, { t, detail, onAction, onRetry })
      }

      return h('div', { className: 'tl-lead-dr-in' },
        h('div', { className: 'tl-lead-dr-top' },
          h('button', {
            className: 'tl-lead-dr-close',
            onClick: onClose,
            title: t('leadClose'),
            'aria-label': t('leadClose'),
          }, '×'),
          h('div', { className: 'tl-lead-dr-name' }, account ? account.name : t('loading')),
          h('div', { className: 'tl-lead-dr-meta' }, meta),
          account
            ? h('div', { className: 'tl-lead-dr-acts' },
              h('button', {
                className: 'tl-lead-act-primary',
                title: t('leadActPending'),
                onClick: () => onAction('develop', [account.id]),
              }, t('leadActDevelop')),
              h('button', {
                className: 'tl-lead-act-ghost',
                title: t('leadActEnrichHint'),
                onClick: () => onAction('enrich', [account.id]),
              }, t('leadActEnrich')))
            : null),
        h('div', { className: 'tl-lead-dr-tabs' }, LEAD_TABS.map(([key, dictKey]) => h('button', {
          key,
          className: 'tl-lead-dr-tab',
          'data-active': tab === key ? 'true' : 'false',
          onClick: () => onTab(key),
        }, t(dictKey)))),
        h('div', { className: 'tl-lead-dr-body' }, body))
    }

    function LeadSummaryPane({ t, detail, onAction, onRetry }) {
      const account = detail.account
      // 候选面板默认收起：域名定过的账户占多数，替所有人摊开一张表只是噪声。
      const [domainOpen, setDomainOpen] = useState(false)
      // 复核用的状态都放在这一层，面板本身做成无 hook 的纯渲染函数：
      // 测试里的假 React 按调用顺序存 hook 槽，嵌套组件各自从 0 起编会串值。
      const [review, setReview] = useState(null)
      const [reviewLoading, setReviewLoading] = useState(false)
      const [reviewError, setReviewError] = useState(null)
      const [pick, setPick] = useState('')
      const [reason, setReason] = useState('')
      const [reviewBusy, setReviewBusy] = useState(false)
      const [reviewSaved, setReviewSaved] = useState('')
      const shipment = account.shipment || {}
      const check = account.productionCheck
      const nature = check?.entityNature || account.entityNature
      const summary = account.contactSummary || {}
      const dmCount = (detail.decisionMakers || []).length
      const pendingCount = (detail.decisionMakerPendingContacts || []).length
      const touchCount = (detail.touches || []).length
      const topScore = detail.quality?.rows?.[0]?.quality?.score
      const domainConfirmed = typeof account.domain === 'string' && account.domain !== ''

      // 只有真的展开去核对时才拉清单：这一屏默认没人看候选表，
      // 每开一次抽屉就多一条请求是白花。
      useEffect(() => {
        if (!domainOpen || domainConfirmed) return undefined
        let abandoned = false
        setReviewLoading(true)
        setReviewError(null)
        const query = account.batchId ? `?batchId=${encodeURIComponent(account.batchId)}` : ''
        get(`/domain-review${query}`)
          .then((body) => {
            if (abandoned) return
            const list = Array.isArray(body.rows) ? body.rows : []
            const hit = list.find((item) => item.accountId === account.id) || null
            setReview(hit)
            setPick(hit ? defaultDomainPick(hit.candidates || []) : '')
          })
          .catch((e) => { if (!abandoned) setReviewError(e.message) })
          .finally(() => { if (!abandoned) setReviewLoading(false) })
        return () => { abandoned = true }
      }, [domainOpen, domainConfirmed, account.id, account.batchId])

      /**
       * 提交人工判定。
       *
       * 不拿返回值就地改分层：确认域名会让后端重算评分，抽屉手上这份详情
       * 整个旧了。走 onRetry 重拉一次，界面上分数、证据、候选表才会一致。
       */
      const submitDomain = (verdict) => {
        if (reviewBusy) return
        setReviewBusy(true)
        setReviewError(null)
        setReviewSaved('')
        postJSON('/confirm-domain', {
          accountId: account.id,
          domain: pick,
          verdict,
          reason: reason.trim(),
        })
          .then(() => {
            const shown = pick || t(DOMAIN_VERDICT_KEY[verdict] || 'domainVerdictNone')
            setReviewSaved(t('domainSaved').replace('{n}', shown))
            if (typeof onRetry === 'function') onRetry()
          })
          .catch((e) => setReviewError(e.message))
          .finally(() => setReviewBusy(false))
      }

      const dots = []
      const filled = Math.round((account.fitScore || 0) / 10)
      for (let i = 0; i < 10; i += 1) dots.push(h('i', { key: i, className: i < filled ? 'f' : undefined }))

      const kv = (label, value) => h('div', { className: 'tl-lead-kv-r', key: label },
        h('div', { className: 'tl-lead-kv-k' }, label),
        h('div', { className: 'tl-lead-kv-v' }, value))

      const shipmentText = shipment.shipmentCount
        ? t('leadShipmentValue').replace('{n}', shipment.shipmentCount).replace('{m}', shipment.supplierCount || 0)
        : '—'

      // 缺口按三态算：没有确认的拍板人才算缺口，「待确认」要单独说出来
      const gaps = []
      if (dmCount === 0 && pendingCount > 0) gaps.push(`${t('dmPending')} ${pendingCount}`)
      if (dmCount === 0 && pendingCount === 0) gaps.push(t('noContact'))

      const devStatus = account.devStatus || 'new'
      const devCaption = account.devStatusAt
        ? `${t('leadDevUpdatedAt')} ${localDate(account.devStatusAt)}`
        : ''

      // 覆盖率后半句要用真实的已知维度数算，不另造字段：分母取 parts 总数，
      // 分子数 known 为真的项——与后端算 coverage 的口径一致，两个数字才能对上。
      // 改造前存下的 fitDetail 没有 known 字段，这时按同一条 coverage 反推个数，
      // 而不是按 0 或按全算：那两个极端值都会让括号里的数和前面的百分比互相矛盾。
      const dimParts = account.fitDetail?.parts || []
      const anyKnownFlag = dimParts.some((part) => typeof part.known === 'boolean')
      const allDims = dimParts.length
      const knownDims = anyKnownFlag
        ? dimParts.filter((part) => part.known === true).length
        : (typeof account.coverage === 'number' ? Math.round(account.coverage * allDims) : allDims)

      return h('div', null,
        h('div', { className: 'tl-lead-kv' },
          kv(t('accountList'), account.id),
          kv(t('country'), account.country || '—'),
          kv(t('leadCity'), account.city || t('leadCityMissing')),
          // 域名没确认时这一格给动作而不是给一行灰字：只写「未采集」等于把
          // 「机器给了倾向但等你拍板」和「压根没跑过解析」说成同一件事。
          kv(t('domain'), account.domain
            || h('button', {
              className: 'tl-lead-domain-btn',
              'aria-expanded': domainOpen ? 'true' : 'false',
              title: t('domainReviewOpen'),
              onClick: () => setDomainOpen((open) => !open),
            }, `${t('leadDomainMissing')} · ${t('domainReviewOpen')}`)),
          kv(t('leadWebsite'), account.website || '—'),
          kv(t('leadShipment'), shipmentText),
          kv(t('entityNatureLabel'), t(NATURE_KEY[nature] || 'natureUnknown')),
          kv(t('verdictLabel'), check
            ? t(VERDICT_KEY[check.verdict] || 'productionUnchecked')
            : t('productionUnchecked')),
          // 开发状态改法：本下拉只产提示词，与底部批量条走同一条 fireBulk('status')，
          // 只是 ids 是单个账户。改完的实际写回由 Agent 调工具完成，界面靠 tick 重拉。
          // caption 用 title 显示，不改 kv 的排版。
          kv(t('leadDevStatus'), h('span', { className: 'tl-lead-dev' },
            h('select', {
              className: 'tl-select',
              value: devStatus,
              'aria-label': t('leadDevStatus'),
              title: devCaption || t('leadDevStatus'),
              onChange: (event) => onAction('status', [account.id], { status: event.target.value }),
            }, DEV_STATUS_ORDER.map((value) => h('option', { key: value, value },
              t(DEV_STATUS_KEY[value])))),
            devCaption ? h('span', { className: 'tl-lead-hint' }, devCaption) : null))),

        domainConfirmed || !domainOpen
          ? null
          : h(DomainReviewPanel, {
            t,
            loading: reviewLoading,
            error: reviewError,
            row: review,
            pick,
            reason,
            busy: reviewBusy,
            saved: reviewSaved,
            onPick: (domain) => setPick(domain),
            onReason: (value) => setReason(value),
            onSubmit: submitDomain,
          }),

        h('div', { className: 'tl-lead-sect' },
          h('div', { className: 'tl-lead-sect-t' }, t('leadProfile')),
          h('div', { className: 'tl-lead-score' },
            h('span', { className: 'tl-lead-mono' },
              `${account.fitScore ?? '—'}${account.scoreMax && account.scoreMax !== 100 ? `/${account.scoreMax}` : ''}`),
            h('div', { className: 'tl-lead-dots' }, dots)),
          account.tierReason
            ? h('div', { className: 'tl-lead-note' }, `${t('leadTierBasis')}：${account.tierReason}`)
            : null,
          // 覆盖率紧跟在分数下面：分数低要能一眼分清「规模小」和「维度压根没数据」。
          // coverage 为 null 表示这版之前打的账户还没算过覆盖率，显示 0% 会读成
          // 「一个维度都没依据」，那是另一个结论，所以整行不渲染。
          account.coverage === null || account.coverage === undefined
            ? null
            : h('div', { className: 'tl-lead-note' },
              t('coverageHint')
                .replace('{pct}', String(Math.round(account.coverage * 100)))
                .replace('{known}', String(knownDims))
                .replace('{all}', String(allDims))),
          // 覆盖率 100% 时归一分离原分一致，并排显示只是噪声，所以只在有缺项时补一句。
          account.coverage !== null && account.coverage !== undefined
            && account.fitDetail?.normalizedScore !== null
            && account.fitDetail?.normalizedScore !== undefined
            && account.coverage < 1
            ? h('div', { className: 'tl-lead-note' },
              t('normalizedScore').replace('{n}', String(account.fitDetail.normalizedScore)))
            : null,
          // 这一分按哪版评分卡算的。不显示的话，改过权重之后看到旧分数
          // 无法判断是「还没重算」还是「算错了」。
          account.fitScore !== null && account.fitScore !== undefined
            ? h('div', { className: 'tl-lead-note' },
              `${t('leadEvaluatedWith')}：${account.evaluatedWith?.profileVersionId
                || t('leadNoVersion')}${account.evaluatedWith?.engineVersion
                ? ` · ${account.evaluatedWith.engineVersion}` : ''}`)
            : null,
          account.fitDetail
            ? h('div', null, account.fitDetail.parts.map((part) => h('div', { key: part.key },
              h('div', { className: 'tl-part' },
                h('span', null, part.label),
                h('span', { className: 'tl-mono' }, `${part.score}/${part.max}`),
                h('span', { className: 'tl-bar-track' },
                  h('span', {
                    className: 'tl-bar-fill',
                    style: { width: `${part.max ? (part.score / part.max) * 100 : 0}%`, display: 'block', height: '100%' },
                  })),
                // 缺数据只在行尾加标记，不动进度条颜色：条的长度反映实际拿到的分，
                // 改颜色会让人以为分数算错了，而这里要说的是「这分是兜底分」。
                // 未评估与部分数据分开标：前者整条没材料，后者只靠一半材料。
                // 两者不互斥，同一个维度同时成立时都显示，否则会漏掉一种缺数据的方式。
                part.known === false || part.basisKey === 'partial'
                  ? h('span', { style: { display: 'inline-flex', gap: 4, flexWrap: 'wrap' } },
                    part.known === false
                      ? h(Tag, { key: 'unknown', tone: 'warn' }, t('dimUnknown'))
                      : null,
                    part.basisKey === 'partial'
                      ? h(Tag, { key: 'partial', tone: 'idle' }, t('dimPartial'))
                      : null)
                  : null),
              h('div', { className: 'tl-part-basis' }, part.basis))))
            : null),

        h('div', { className: 'tl-lead-sect' },
          h('div', { className: 'tl-lead-sect-t' }, t('leadReach')),
          h('div', { className: 'tl-lead-kv' },
            kv(t('leadContacts'), t('leadUnitPeople').replace('{n}', summary.total || 0)),
            kv(t('leadDmConfirmed'), t('leadUnitPeople').replace('{n}', dmCount)),
            kv(t('leadEmailReady'), t('leadUnitPeople').replace('{n}', summary.emailReadyCount || 0)),
            kv(t('reachVia'), t('leadUnitPeople').replace('{n}', summary.reachReadyCount || 0)),
            kv(t('leadTouchCount'), t('leadUnitTouches').replace('{n}', touchCount)),
            kv(t('gap'), gaps.length ? gaps.join(' / ') : '0'),
            kv(t('quality'), topScore ?? '—'))),

        h(BriefSection, { t, brief: account.profileBrief }),

        account.fitDetail
          ? h('div', { className: 'tl-lead-sect' },
            h('div', { className: 'tl-lead-sect-t' }, t('gates')),
            h('div', { className: 'tl-gates' }, account.fitDetail.gates.map((gate) => {
              // 按三态上色，不按 pass：资料没采回来（unknown）和证明不合格（fail）
              // 是两件事，都涂成红色会让人以为补材料也没用。
              // verdict 缺失时退回 pass，兼容改造前存下的 fitDetail。
              const verdict = gate.verdict || (gate.pass ? 'pass' : 'fail')
              const tone = GATE_TONE[verdict] || 'err'
              return h(Tag, { key: gate.id, tone }, `${gate.id} ${gate.label}`)
            })),
            h('div', { className: 'tl-basis' },
              account.fitDetail.gates.filter((g) => !g.pass)
                .map((g) => `${g.id}: ${g.detail}`).join('；') || '—'))
          : null,

        h(ProductionCheckPanel, { t, account }),

        // 历史有两个可能的位置：档案接口顶层透传的 detail.evalHistory，
        // 以及账户对象上的 account.evalHistory。取到哪个用哪个，免得接口
        // 收窄返回字段时整节静默消失。
        h(EvalHistoryPanel, { t, history: detail.evalHistory || account.evalHistory }))
    }

    /**
     * 域名复核候选表。
     *
     * 不带 hook 的纯渲染：状态全部由上面的概况层持有。这样做的原因是
     * 面板只在展开时才挂载，如果自己存 pick，收起再展开会丢掉已选的那一行，
     * 而外面那层的 state 不会。
     *
     * 每一行都要把机器看到的东西列全：候选域名、档位、来源、判定、页面标题、
     * 状态码与正文字数、抓不到的原文错误。让人能判断「凭什么说是这家」，
     * 而不是只给一个结论让人盖章。
     */
    function DomainReviewPanel({ t, loading, error, row, pick, reason, busy, saved, onPick, onReason, onSubmit }) {
      if (loading) return h('div', { className: 'tl-domain-review' }, h(Empty, { t: t('loading') }))
      if (error) return h('div', { className: 'tl-domain-review' }, h('div', { className: 'tl-err' }, error))

      const candidates = Array.isArray(row?.candidates) ? row.candidates : []
      if (candidates.length === 0) {
        // 空态有三种，得分开说，否则「跑过但一个候选都没记住」会被读成
        // 「压根没跑过」，而这两件事的动作不一样：前者要重跑，后者要先解析。
        //
        // 判据用 checkedAt 而不是 domainStatus：/domain-review 的行里没有
        // domainStatus 这个键（后端没给行加），拿不到；而 researchDomain 在
        // plan.candidates.length === 0 时提前 return，不写 domainStatus，这类
        // 账户身上的 domainStatus 是上一轮留下的旧值，用它判「本轮跑过」会误判。
        // checkedAt 只有真正落盘时才写，没跑过的账户是空的。
        //
        // 行本身不在清单里（row 为空）说明后端没把这个账户当成待复核，
        // 那种情况只能按「没有候选」说，也走 domainNoCandidate。
        const ranWithoutCandidates = typeof row?.checkedAt === 'string' && row.checkedAt !== ''
        return h('div', { className: 'tl-domain-review' },
          h('div', { className: 'tl-lead-sect-t' }, t('domainCandidates')),
          h('div', { className: 'tl-lead-note' },
            t(ranWithoutCandidates ? 'domainRanNoCandidate' : 'domainNoCandidate')))
      }

      return h('div', { className: 'tl-domain-review' },
        h('div', { className: 'tl-lead-sect-t' }, t('domainCandidates')),
        row?.basis ? h('div', { className: 'tl-lead-note' }, `${t('leadTierBasis')}：${row.basis}`) : null,
        h('table', { className: 'tl-table' },
          h('thead', null, h('tr', null,
            h('th', { scope: 'col' }, t('domain')),
            h('th', { scope: 'col' }, t('domainTier')),
            h('th', { scope: 'col' }, t('leadColSource')),
            h('th', { scope: 'col' }, t('verdictLabel')),
            h('th', { scope: 'col' }, t('domainPageTitle')))),
          h('tbody', null, candidates.map((item, i) => {
            const on = item.domain && item.domain === pick
            const verdictKey = DOMAIN_VERDICT_KEY[item.verdict]
            const notes = []
            if (item.parked) notes.push(t('domainParked'))
            if (item.countryMismatch) notes.push(t('domainCountryMismatch'))
            if (item.pageError) notes.push(`${t('domainFetchFailed')}：${item.pageError}`)
            return h('tr', {
              key: `${item.domain || 'x'}-${i}`,
              role: 'button',
              tabIndex: 0,
              'data-on': on ? 'true' : undefined,
              'aria-pressed': on ? 'true' : 'false',
              onClick: () => { if (item.domain) onPick(item.domain) },
              onKeyDown: (event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                if (event.preventDefault) event.preventDefault()
                if (item.domain) onPick(item.domain)
              },
            },
              h('td', { className: 'tl-mono' }, item.domain || '—'),
              h('td', { className: 'tl-mono' }, item.tier === null || item.tier === undefined ? '—' : String(item.tier)),
              h('td', null, t(DOMAIN_REASON_KEY[item.reason] || 'domainSrcUnknown')),
              h('td', null, verdictKey
                ? h(Tag, { tone: DOMAIN_VERDICT_TONE[item.verdict] || 'idle' }, t(verdictKey))
                : '—'),
              h('td', null,
                h('div', null, item.pageTitle || t('domainNoTitle')),
                h('div', { className: 'tl-lead-hint' },
                  `${item.pageStatus ?? '—'} / ${item.bodyLength || 0} ${t('domainBodyChars')}`),
                notes.length > 0
                  ? h('div', { className: 'tl-lead-hint', style: { color: 'var(--dsw-alias-state-warn-primary)' } },
                    notes.join(' · '))
                  : null,
                item.basis ? h('div', { className: 'tl-lead-hint' }, item.basis) : null))
          }))),

        h('div', { className: 'tl-domain-actions' },
          h('input', {
            className: 'tl-input tl-domain-reason',
            type: 'text',
            value: reason,
            placeholder: t('domainHumanReason'),
            'aria-label': t('domainHumanReason'),
            onChange: (event) => onReason(event.target.value),
          }),
          h('button', {
            className: 'tl-lead-act-primary',
            disabled: busy || !pick,
            onClick: () => onSubmit('confirmed'),
          }, t('domainConfirmOwn')),
          h('button', {
            className: 'tl-lead-act-ghost',
            disabled: busy,
            onClick: () => onSubmit('related_entity'),
          }, t('domainMarkRelated')),
          h('button', {
            className: 'tl-lead-act-ghost',
            disabled: busy,
            onClick: () => onSubmit('rejected'),
          }, t('domainReject'))),

        saved ? h('div', { className: 'tl-lead-note', style: { color: 'var(--dsw-alias-state-success-primary)' } }, saved) : null)
    }

    /**
     * 业务简介。
     *
     * 单独一节而不是塞进概况网格：简介是整段文字，进网格会被压成一行省略号。
     * 没有简介时也保留这一节，写清「未采集」和补的入口——整节不渲染的话，
     * 看的人不会知道这个字段存在，也就不会想到去跑补全。
     */
    function BriefSection({ t, brief }) {
      const text = typeof brief?.text === 'string' ? brief.text.trim() : ''
      if (!text) {
        return h('div', { className: 'tl-lead-sect' },
          h('div', { className: 'tl-lead-sect-t' }, t('briefTitle')),
          h('div', { className: 'tl-lead-note' }, t('briefMissing')))
      }
      const sourceKey = BRIEF_SOURCE_KEY[brief.source] || 'briefSourceUnknown'
      const url = typeof brief.url === 'string' ? brief.url : ''
      return h('div', { className: 'tl-lead-sect' },
        h('div', { className: 'tl-lead-sect-t' }, t('briefTitle')),
        h('div', { className: 'tl-lead-brief' }, text),
        h('div', { className: 'tl-lead-brief-a' },
          `${t(sourceKey)} · ${localDate(brief.at)}`,
          url
            ? [' · ', h('a', {
              key: 'a',
              href: url,
              target: '_blank',
              rel: 'noreferrer noopener',
            }, url)]
            : null),
        // byAgent 要单独标出来：那份是读完整个官网后写的，比句子抽取准，
        // 而且官网重抓不会覆盖它。看的人得知道眼前这段是哪种来源。
        brief.byAgent === true
          ? h('div', { className: 'tl-lead-hint' }, t('briefByAgent'))
          : null)
    }

    /**
     * 评估历史。回答「上次重算之前是多少分」——只留最近几次，所以不做分页。
     *
     * 后端按时间升序存，这里倒序显示：看历史时最关心的是上一次改了什么。
     * 时间用 localTime，只到分钟：秒级变化说明不了任何结论，只占宽度。
     */
    function EvalHistoryPanel({ t, history }) {
      const list = Array.isArray(history) ? history : []
      // 空历史整节不渲染：老账户没这个字段，留一个空表格等于让人以为数据丢了。
      if (list.length === 0) return null

      // 倒序但遇到无法解析的时间不回退成随机顺序：解析失败时保持原有相对次序。
      const rows = list.slice().sort((a, b) => {
        const ta = Date.parse(a?.at)
        const tb = Date.parse(b?.at)
        if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 0
        return tb - ta
      })

      return h('div', { className: 'tl-section', style: { marginTop: 16 } },
        h('div', { className: 'tl-section-t' }, t('evalHistory')),
        h('div', { className: 'tl-card-x', style: { marginBottom: 8 } }, t('evalHistoryHint')),
        h('table', { className: 'tl-table' },
          h('thead', null, h('tr', null,
            h('th', { scope: 'col' }, t('evalTime')),
            h('th', { scope: 'col' }, t('evalVersion')),
            h('th', { scope: 'col' }, t('evalScore')),
            h('th', { scope: 'col' }, t('evalCoverage')),
            h('th', { scope: 'col' }, t('evalTier')))),
          h('tbody', null, rows.map((item, i) => h('tr', { key: `${item?.at || ''}-${i}` },
            h('td', { className: 'tl-mono' }, localTime(item?.at)),
            h('td', null, item?.profileVersionId || t('leadNoVersion')),
            h('td', { className: 'tl-mono' },
              `${item?.score ?? '—'}${item?.scoreMax && item.scoreMax !== 100 ? `/${item.scoreMax}` : ''}`),
            h('td', { className: 'tl-mono' },
              typeof item?.coverage === 'number' ? covPct(item.coverage) : '—'),
            h('td', null, item?.tier ? h(Tag, { tone: item.tier }, item.tier) : '—'))))))
    }

    function LeadContactsPane({ t, detail, channels }) {
      const grouped = detail.grouped || {}
      const people = []
      for (const tag of PERSON_TAG_ORDER) {
        for (const contact of grouped[tag] || []) people.push({ tag, contact })
      }
      if (people.length === 0) {
        return h('div', { className: 'tl-lead-note' }, t('leadNoContacts'))
      }
      // 国家标准通道表随下拉的渠道信息一起拿到；拿不到就只是不标「本国标准」，
      // 卡片本身仍然能显示，不让一个可选信息把整个页签卡住。
      const standards = channels?.socialStandards || null
      const country = detail.account?.country || ''
      // 同一个人可能挂在多个职能标签下，key 要带标签前缀
      return h('div', null, people.map(({ tag, contact }) =>
        h(LeadContactCard, {
          key: `${tag}-${contact.id}`,
          t,
          contact,
          tag,
          socialStandards: standards,
          country,
        })))
    }

    /**
     * 一个人手上有哪些通道、缺哪些。
     *
     * 为什么不是只列「有什么」：只列有的，看的人不知道是「这个人只有电话」还是
     * 「这个人还有 Zalo 没采到」。缺的那一格是下一个动作的目标。
     *
     * 有值的标出来，没值的按通道顺序留在原位并标灰，缺口的形状才看得出来。
     */
    function channelOverview(contact, socialStandards, country) {
      const standard = country && socialStandards ? socialStandards[country] || '' : ''
      const emailTypes = new Set((contact.emails || [])
        .filter((e) => e.verifyStatus !== 'smtp_invalid')
        .map((e) => e.type || 'unknown'))
      // 联系人身上的社交字段名与通道 key 不完全一致，逐个映射，
      // 不做「字段名等于通道名」的想当然——wechat 之外还有 zalo 承载 LINE/Telegram。
      const socialHit = {
        whatsapp: Boolean(contact.whatsapp),
        zalo: Boolean(contact.zalo || contact.telegram || contact.line || contact.kakao),
        wechat: Boolean(contact.wechat),
      }
      const rows = []
      for (const channel of CHANNEL_ORDER) {
        let has = false
        if (channel.key === 'email_personal') has = emailTypes.has('personal')
        else if (channel.key === 'email_role') has = emailTypes.has('role')
        else if (channel.key === 'email_company') has = emailTypes.has('company') || emailTypes.has('unknown')
        else if (channel.key === 'phone') has = (contact.phones || []).length > 0
        else if (channel.key === 'linkedin_dm') has = Boolean(contact.linkedin)
        else has = socialHit[channel.key] === true
        rows.push({
          key: channel.key,
          label: channel.label,
          has,
          // 标准通道跟着国家走：越南的 Zalo、印尼的 WhatsApp 要标出来，
          // 否则看的人会以为 Zalo 天生比 WhatsApp 低一档。
          standard: standard !== '' && standard === channel.key,
        })
      }
      return rows
    }

    /** 抽屉里的联系人卡片：整页档案卡的压缩版，只留决策要看的那几行。 */
    function LeadContactCard({ t, contact, tag, socialStandards, country }) {
      const quality = contact.quality || {}
      const score = typeof quality.score === 'number' ? quality.score : null
      const qualityKey = quality.label === 'high' ? 'qualityHigh'
        : quality.label === 'medium' ? 'qualityMedium' : 'qualityLow'
      // 死地址不列出来：列了等于给人一个发不出去的邮箱
      const emails = (contact.emails || []).filter((e) => e.verifyStatus !== 'smtp_invalid')
      const routes = []
      for (const item of contact.socials || []) routes.push(SOCIAL_LABEL[item.channel] || item.channel)
      if (contact.whatsapp) routes.push(SOCIAL_LABEL.whatsapp)
      if (contact.linkedin) routes.push(t('routeLinkedin'))
      for (const phone of contact.phones || []) routes.push(phone.value || String(phone))
      // 只记录不计分的通道单独一组，不能混进 routes：
      // 混进去会让人以为 Viber 和电话一样有分量。
      const others = contact.otherChannels || []
      const dm = contact.isDecisionMaker === true ? 'yes'
        : contact.isDecisionMaker === false ? 'no' : 'mid'
      const dmText = dm === 'yes' ? t('dmYes') : dm === 'no' ? t('dmNo') : t('dmPending')
      const overview = channelOverview(contact, socialStandards, country)

      return h('div', { className: 'tl-lead-ct' },
        h('div', { className: 'tl-lead-ct-h' },
          h('div', { className: 'tl-lead-ct-n' }, contact.name || t('leadEmailOnly')),
          h('div', { className: 'tl-lead-ct-t' }, contact.title || '—'),
          h('div', { className: 'tl-lead-ct-sc' }, score === null ? '—' : `${score} 分`)),
        h('div', { className: 'tl-lead-ct-row' },
          h('span', { className: 'tl-lead-tag' }, t(tag)),
          h('span', { className: 'tl-lead-dm', 'data-dm': dm }, dmText),
          contact.department ? h('span', { className: 'tl-lead-hint' }, contact.department) : null),
        emails.length === 0
          ? h('div', { className: 'tl-lead-hint' }, t('emailMissing'))
          : h('div', null, emails.map((email) => h('div', { key: email.address, className: 'tl-lead-mail' },
            h('span', { className: 'tl-lead-mono' }, email.address),
            h('span', { className: 'tl-lead-type', 'data-t': email.type || 'unknown' },
              t(EMAIL_TYPE_KEY[email.type] || 'typeUnknown')),
            h('span', { className: 'tl-lead-vd', 'data-s': email.verifyStatus || 'unverified' },
              t(VERIFY_KEY[email.verifyStatus] || 'verifyUnverified'))))),
        routes.length > 0
          ? h('div', { className: 'tl-lead-ct-row' },
            routes.map((route, i) => h('span', { key: `${route}-${i}`, className: 'tl-lead-tag' }, route)))
          : null,
        others.length > 0
          ? h('div', { className: 'tl-lead-ct-row' },
            h('span', { className: 'tl-lead-hint' }, t('otherChannels')),
            others.map((item, i) => h('span', {
              key: `${item.channel}-${i}`,
              className: 'tl-lead-tag',
              title: t('recordOnly'),
            }, `${SOCIAL_LABEL[item.channel] || item.channel} ${item.value}`)))
          : null,
        h('div', { className: 'tl-lead-ct-row' },
          h('span', { className: 'tl-lead-hint' }, `${t('channelOverview')}：`),
          overview.map((row) => h('span', {
            key: row.key,
            className: 'tl-lead-tag',
            'data-has': row.has ? 'yes' : 'no',
            style: row.has ? undefined : { opacity: 0.45 },
            title: row.standard ? t('standardChannel') : undefined,
          }, `${row.label}${row.standard ? '*' : ''}${row.has ? '' : `（${t('channelMissing')}）`} `))),
        score === null ? null : h('div', { className: 'tl-lead-hint' }, `${t('quality')}：${t(qualityKey)}`))
    }

    function LeadFollowPane({ t, detail }) {
      const logs = detail.stageLogs || []
      const touches = detail.touches || []
      return h('div', null,
        h('div', { className: 'tl-lead-sect' },
          h('div', { className: 'tl-lead-sect-t' }, t('leadStageTimeline')),
          logs.length === 0
            ? h('div', { className: 'tl-lead-note' }, t('leadNoStageLog'))
            : h('div', { className: 'tl-lead-tl' }, logs.map((log, i) => h('div', {
              key: i,
              className: 'tl-lead-tl-i',
            },
              h('div', { className: 'tl-lead-tl-d' }, `${log.from} → ${log.to}`),
              h('div', { className: 'tl-lead-tl-m' },
                `${localDate(log.at)}${log.reason ? ` · ${log.reason}` : ''}`))))),
        touches.length > 0
          ? h(TouchTable, { t, touches })
          : h('div', { className: 'tl-lead-sect' },
            h('div', { className: 'tl-lead-sect-t' }, t('leadSendTimeline')),
            h('div', { className: 'tl-lead-note' }, t('leadNoTouch'))))
    }

    function LeadSourcePane({ t, detail, channels }) {
      const account = detail.account
      const evidence = (account.evidence || []).filter((e) => e && e.source)
      return h('div', null,
        h('div', { className: 'tl-lead-sect' },
          h('div', { className: 'tl-lead-sect-t' }, t('evidence')),
          evidence.length === 0
            ? h('div', { className: 'tl-lead-note' }, t('evidenceUnknown'))
            : h('div', null, evidence.map((item, i) => h('div', {
              key: i,
              className: 'tl-lead-ev',
              'data-strong': item.strength === 'strong' ? 'true' : 'false',
            },
              h('div', { className: 'tl-lead-ev-h' },
                h('b', null, METHOD_LABEL[item.method] || item.method || '—'),
                h('em', null, localDate(item.at)),
                h('span', null, t(item.strength === 'strong' ? 'leadStrengthStrong' : 'leadStrengthWeak'))),
              h('div', { className: 'tl-lead-ev-u' }, String(item.source)),
              item.note ? h('div', { className: 'tl-lead-ev-n' }, item.note) : null))),
          h('div', { className: 'tl-lead-note' }, `${t('confidence')}：${account.confidence ?? '—'}`)),
        h(ChannelsPanel, { t, info: channels }))
    }

    /** 触达记录表。拆成独立组件，避免和档案卡的主 return 嵌套过深。 */
    function TouchTable({ t, touches }) {
      const toneOf = (status) => {
        if (status === 'bounced_hard') return 'err'
        if (status === 'replied') return 'ok'
        if (status === 'bounced_soft') return 'warn'
        return 'idle'
      }
      return h('div', { className: 'tl-section' },
        h('div', { className: 'tl-section-t' }, t('touches')),
        h('table', { className: 'tl-table' },
          h('thead', null, h('tr', null,
            h('th', { scope: 'col' }, t('at')),
            h('th', { scope: 'col' }, t('sequenceStep')),
            h('th', { scope: 'col' }, t('verifyStatus')))),
          h('tbody', null, touches.map((touch) => h('tr', { key: touch.id },
            h('td', { className: 'tl-mono' }, localTime(touch.sentAt)),
            h('td', { className: 'tl-mono' }, touch.sequenceStep),
            h('td', null, h(Tag, { tone: toneOf(touch.deliveryStatus) }, touch.deliveryStatus)))))))
    }

    /**
     * 生产属性与主体性质的核验底稿。
     * G7 只看结论，但结论对不对要看依据和抓过哪些页面，所以把命中词和页面一起摊开。
     * 没有核验记录时不能说「未通过」——那是没跑过，不是判过了。
     */
    function ProductionCheckPanel({ t, account }) {
      const check = account.productionCheck
      const naturePart = (account.fitDetail?.parts || []).find((p) => p.key === 'entityNature')
      const nature = check?.entityNature || account.entityNature
      const natureText = nature ? t(NATURE_KEY[nature] || 'natureUnknown') : t('natureUnknown')
      // 得分来自评分卡维度，核验只给主体性质标签，两者不一致时以评分卡为准
      const natureScore = naturePart ? `${naturePart.score}/${naturePart.max}` : '—'

      if (!check) {
        // 没有核验记录就是没跑过，不能拿账户级三态去猜依据：这块本来就是给人看判定从哪来的
        return h('div', { className: 'tl-section' },
          h('div', { className: 'tl-section-t' }, t('productionTitle')),
          h('div', { className: 'tl-check' },
            h('div', { className: 'tl-check-h' },
              h(Tag, { tone: 'idle' }, t('productionUnchecked')),
              h('span', { className: 'tl-check-k' }, `${t('entityNatureLabel')}：${natureText}`),
              h('span', { className: 'tl-check-k tl-mono' }, `${t('natureScoreLabel')} ${natureScore}`)),
            h('div', { className: 'tl-basis', style: { marginTop: 0 } }, t('productionNoCheck'))))
      }

      const signals = check.signals || {}
      const sigRows = [
        ['signalProduction', signals.production],
        ['signalCertification', signals.certification],
        ['signalTrade', signals.trade],
      ].filter(([, list]) => Array.isArray(list) && list.length > 0)
      const pages = Array.isArray(check.pages) ? check.pages : []
      const shownPages = pages.slice(0, 4)

      return h('div', { className: 'tl-section' },
        h('div', { className: 'tl-section-t' }, t('productionTitle')),
        h('div', { className: 'tl-check' },
          h('div', { className: 'tl-check-h' },
            h(Tag, { tone: VERDICT_TONE[check.verdict] || 'idle' },
              t(VERDICT_KEY[check.verdict] || 'productionUnchecked')),
            h('span', { className: 'tl-check-k' }, `${t('entityNatureLabel')}：${natureText}`),
            h('span', { className: 'tl-check-k tl-mono' }, `${t('natureScoreLabel')} ${natureScore}`),
            check.checkedAt
              ? h('span', { className: 'tl-check-k' }, `${t('at')} ${localTime(check.checkedAt)}`)
              : null),

          check.basis
            ? h('div', { className: 'tl-check-row' },
              h('span', { className: 'tl-check-k' }, `${t('verdictLabel')}：`),
              h('span', null, check.basis))
            : null,

          check.entityBasis
            ? h('div', { className: 'tl-check-row' },
              h('span', { className: 'tl-check-k' }, `${t('basis')}：`),
              h('span', null, check.entityBasis))
            : null,

          sigRows.length > 0
            ? h('div', { className: 'tl-check-row' },
              h('span', { className: 'tl-check-k' }, `${t('signalsLabel')}：`),
              h('span', { className: 'tl-check-sigs' },
                sigRows.map(([key, list]) => h('span', { key, className: 'tl-check-sig-group' },
                  h(Tag, { tone: 'idle' }, t(key)),
                  list.map((word, i) => h('span', { key: i, className: 'tl-check-sig' }, word))))))
            : null,

          // 页面列表是判定的可回溯证据，超过 4 条只列前 4 条并说明还有多少
          h('div', { className: 'tl-check-pages' },
            `${t('pagesLabel')}：${pages.length}`
            + (pages.length > shownPages.length ? `（${t('pageLimit')}）` : ''),
            shownPages.length === 0
              ? h('div', { className: 'tl-basis' }, '—')
              : shownPages.map((page, i) => h('div', { key: i, className: 'tl-check-page' },
                h('div', { className: 'tl-check-page-url' }, page.url || '—'),
                h('div', { className: 'tl-check-k' },
                  `${t('pageTitle')}：${page.title || '—'}　${t('bodyLength')}：${page.bodyLength ?? '—'}`))))
        ))
    }


    /** 渠道清单：回答"这个人的联系方式还能从哪补、哪个渠道更可信"。 */
    function ChannelsPanel({ t, info }) {
      if (!info) return null
      return h('div', { className: 'tl-section' },
        h('div', { className: 'tl-section-t' }, t('channelsTitle')),
        h('div', { className: 'tl-card-x', style: { marginTop: 0, marginBottom: 8 } }, t('channelsSub')),
        h('table', { className: 'tl-table' },
          h('thead', null, h('tr', null,
            h('th', { scope: 'col' }, t('channelLabel')),
            h('th', { scope: 'col' }, t('channelTrustLabel')),
            h('th', { scope: 'col' }, t('basis')))),
          h('tbody', null, (info.channels || []).map((c) => h('tr', { key: c.key },
            h('td', null, c.label),
            h('td', { className: 'tl-mono' }, Math.round(c.trust * 100)),
            h('td', { className: 'tl-cell-note' }, c.note))))),
        h('div', { className: 'tl-basis' },
          `${t('waterfallLabel')}：${(info.waterfall || []).map((k) => {
            const found = (info.channels || []).find((c) => c.key === k)
            return found ? found.label : k
          }).join(' → ')}`),

        // 通道（怎么联系）与渠道（从哪找到）是两份清单，分开列。
        // 找到人但联系不上，问题出在通道上，不在渠道上。
        (info.reachChannels || []).length > 0
          ? h('div', { style: { marginTop: 10 } },
            h('div', { className: 'tl-section-t' }, t('contactRoutes')),
            h('table', { className: 'tl-table' },
              h('thead', null, h('tr', null,
                h('th', { scope: 'col' }, t('channelLabel')),
                h('th', { scope: 'col' }, t('channelTrustLabel')),
                h('th', { scope: 'col' }, t('basis')))),
              h('tbody', null, info.reachChannels.map((c) => h('tr', { key: c.key },
                h('td', null, c.label),
                h('td', { className: 'tl-mono' }, Math.round(c.value * 100)),
                h('td', { className: 'tl-cell-note' }, c.note))))))
          : null,

        // 各国标准社交通道。这一张表解释「为什么越南账户的 Zalo 按 70 算、WhatsApp 按 55 算」，
        // 不摆出来的话，通道表里那些固定的基准值看着就像凭空定的。
        info.socialStandards && Object.keys(info.socialStandards).length > 0
          ? h('div', { style: { marginTop: 10 } },
            h('div', { className: 'tl-section-t' }, t('socialStandardsTitle')),
            h('div', { className: 'tl-basis' },
              Object.entries(info.socialStandards)
                .map(([country, key]) => `${country} → ${SOCIAL_LABEL[key] || key}`)
                .join('　')))
          : null,

        // 只记录不计分的通道。列出来是为了能解释「Viber 有值，但这个人分数没变」。
        (info.recordOnlyChannels || []).length > 0
          ? h('div', { style: { marginTop: 10 } },
            h('div', { className: 'tl-section-t' }, t('otherChannels')),
            h('div', { className: 'tl-basis' },
              info.recordOnlyChannels
                .map((c) => `${c.label}：${c.note}`)
                .join('　')))
          : null)
    }

    // ---------- Tab 4：操作台 ----------

    /**
     * 字段初始值。checkbox 存 boolean，其余统一存字符串，提交前再按 type 转。
     * select 必填且没给默认值时取第一个选项，否则下拉看着有值、实际提交被拦。
     * 清单里没写默认值的字段会带 default:''，空串等同「没给」，不能让它顶掉第一条。
     */
    function opsDefaults(op) {
      const out = {}
      for (const field of op.fields || []) {
        if (field.type === 'checkbox') {
          out[field.key] = field.default === true
        } else if (field.default !== undefined && field.default !== null && String(field.default) !== '') {
          out[field.key] = String(field.default)
        } else if (field.type === 'select' && field.required && (field.options || []).length > 0) {
          out[field.key] = field.options[0].value
        } else {
          out[field.key] = ''
        }
      }
      return out
    }

    /**
     * 刷新后合并表单值：已填的输入保留，但下拉里已经不存在的值要重新落位。
     * 批次被归档、账户被排除之后，下拉里就没有那一项了，继续留着旧值会让
     * 下拉显示空白、提交却带着已经不存在的 id。
     */
    function mergeOpsValues(prev, payload) {
      const next = {}
      for (const op of payload.operations || []) {
        const old = prev[op.id]
        if (!old) {
          next[op.id] = opsDefaults(op)
          continue
        }
        const merged = { ...opsDefaults(op), ...old }
        for (const field of op.fields || []) {
          if (field.type !== 'select') continue
          const options = field.options || []
          const known = options.some((option) => option.value === merged[field.key])
          if (known) continue
          merged[field.key] = field.required && options.length > 0 ? options[0].value : ''
        }
        next[op.id] = merged
      }
      return next
    }

    /** list 字段用逗号或换行分隔。 */
    function splitList(text) {
      return String(text || '')
        .split(/[,，\n]/)
        .map((item) => item.trim())
        .filter(Boolean)
    }

    /**
     * 本地文件 → base64（不带 data: 前缀）。
     * 优先 FileReader：老一些的嵌入式浏览器里 File.arrayBuffer 没有。
     * 失败原因不带文案：这个函数在模块作用域，取不到当前语言的 t()，
     * 由调用方翻成提示。
     */
    function readFileAsBase64(file) {
      return new Promise((resolve, reject) => {
        const failed = () => reject(new Error('file-read-failed'))
        if (typeof FileReader === 'function') {
          const reader = new FileReader()
          reader.onerror = failed
          reader.onabort = failed
          reader.onload = () => {
            const result = String(reader.result || '')
            const comma = result.indexOf(',')
            resolve(comma >= 0 ? result.slice(comma + 1) : result)
          }
          reader.readAsDataURL(file)
          return
        }
        if (typeof file.arrayBuffer === 'function') {
          file.arrayBuffer().then((buffer) => {
            const bytes = new Uint8Array(buffer)
            let binary = ''
            // 一次拼 0x8000 字节：整个文件塞进 apply 会爆栈。
            for (let i = 0; i < bytes.length; i += 0x8000) {
              binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
            }
            resolve(btoa(binary))
          }).catch(failed)
          return
        }
        failed()
      })
    }

    /**
     * 表单值 → 请求体里的值。
     * skip 表示该字段不写进请求体；error 表示值不合法（json 解析失败、number 不是数）。
     */
    function coerceField(field, raw) {
      if (field.type === 'checkbox') return { value: raw === true }
      if (field.type === 'file') {
        // 选完文件就把 { filename, contentBase64 } 存进表单，这里只判断有没有选。
        // 把它当字符串处理会被 String(raw) 变成 '[object Object]' 发上去。
        if (!raw || typeof raw !== 'object' || !raw.contentBase64) return { skip: true }
        return { value: { filename: raw.filename, contentBase64: raw.contentBase64 } }
      }
      if (field.type === 'number') {
        if (raw === '' || raw === undefined || raw === null) return { skip: true }
        const num = Number(raw)
        if (!Number.isFinite(num)) return { error: String(raw) }
        return { value: num }
      }
      if (field.type === 'list') {
        const list = splitList(raw)
        if (list.length === 0) return { skip: true }
        return { value: list }
      }
      if (field.type === 'json') {
        const text = String(raw === undefined || raw === null ? '' : raw).trim()
        if (text === '') return { skip: true }
        try {
          return { value: JSON.parse(text) }
        } catch (e) {
          return { error: e.message }
        }
      }
      const text = raw === undefined || raw === null ? '' : String(raw)
      if (text === '') return { skip: true }
      return { value: text }
    }

    /**
     * 按契约 2.5 组装请求体。
     * 返回 { body } / { missing }（必填未填）/ { error }（值不合法）。
     */
    function buildOpsBody(op, values) {
      const fields = op.fields || []
      if (op.submit === 'raw') {
        const field = fields[0] || { key: 'body' }
        const raw = values[field.key]
        const text = raw === undefined || raw === null ? '' : String(raw).trim()
        if (text === '') return { missing: [field.label || field.key] }
        try {
          return { body: JSON.parse(text) }
        } catch (e) {
          return { error: e.message }
        }
      }
      const body = {}
      const missing = []
      for (const field of fields) {
        const raw = values[field.key]
        const blank = raw === undefined || raw === null || raw === ''
          || (field.type === 'checkbox' && raw !== true)
        if (field.required && blank) {
          missing.push(field.label || field.key)
          continue
        }
        const converted = coerceField(field, raw)
        if (converted.error) return { error: `${field.label || field.key}：${converted.error}` }
        if (converted.skip) continue
        body[field.key] = converted.value
      }
      if (missing.length > 0) return { missing }
      return { body }
    }

    /** 预览请求体里的 $fieldKey 占位换成当前表单值，未填的字段换成空串。 */
    function fillPreviewBody(previewBody, op, values) {
      const out = {}
      for (const key of Object.keys(previewBody || {})) {
        const value = previewBody[key]
        if (typeof value === 'string' && value.charAt(0) === '$') {
          const fieldKey = value.slice(1)
          const field = (op.fields || []).find((item) => item.key === fieldKey)
          // 占位指向的字段不认识就发空串，发 undefined 会被 JSON.stringify 整条丢掉
          const converted = field
            ? coerceField(field, values[fieldKey])
            : { skip: true }
          out[key] = converted.skip || converted.error || converted.value === undefined
            ? '' : converted.value
        } else {
          out[key] = value
        }
      }
      return out
    }

    /** 按点分路径取预览响应里的对象，如 showPath: 'report'。 */
    function pickPath(source, path) {
      if (!path) return source
      let node = source
      for (const part of String(path).split('.')) {
        if (node === null || typeof node !== 'object') return undefined
        node = node[part]
      }
      return node
    }

    /** 标量显示：空显示破折号，对象和数组给 JSON。 */
    function opsScalar(value) {
      if (value === undefined || value === null || value === '') return '—'
      if (typeof value === 'object') return JSON.stringify(value, null, 2)
      return String(value)
    }

    /**
     * 确认弹窗。confirm.preview 存在时先发预览请求，把数字摊开再让人确认。
     * 不做键盘焦点陷阱，Esc 与点遮罩都能关。
     */
    function OpsConfirmDialog({ t, op, confirm, values, onCancel, onConfirm }) {
      const [reason, setReason] = useState('')
      // 有预览就先当加载中，避免首帧按钮可点、预览数字还没到就确认
      const [preview, setPreview] = useState(() => (confirm.preview ? { loading: true } : null))
      const needReason = confirm.requireReason === true
      const previewLoading = Boolean(preview && preview.loading)
      const canConfirm = (!needReason || reason.trim() !== '') && !previewLoading

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') onCancel()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [onCancel])

      useEffect(() => {
        const spec = confirm.preview
        if (!spec) return undefined
        let abandoned = false
        setPreview({ loading: true })
        postJSON(spec.endpoint, fillPreviewBody(spec.body, op, values))
          .then((payload) => {
            if (abandoned) return
            const source = pickPath(payload, spec.showPath)
            const rows = (spec.show || []).map((key) => ({
              key,
              value: source && typeof source === 'object' ? source[key] : undefined,
            }))
            setPreview({ rows })
          })
          .catch((e) => {
            if (!abandoned) setPreview({ error: e.message })
          })
        return () => { abandoned = true }
      }, [confirm, op, values])

      return h('div', {
        className: 'tl-ops-modal',
        onClick: (event) => {
          if (event.target === event.currentTarget) onCancel()
        },
      },
        h('div', { className: 'tl-ops-dialog', role: 'dialog', 'aria-modal': 'true' },
          h('div', { className: 'tl-ops-dialog-t' }, confirm.title || t('opsConfirm')),
          confirm.hint ? h('div', { className: 'tl-ops-note' }, confirm.hint) : null,

          preview
            ? h('div', { className: 'tl-ops-preview' },
              h('div', { className: 'tl-ops-lbl' }, t('opsPreviewTitle')),
              preview.loading
                ? h('div', { className: 'tl-ops-hint' }, t('opsPreviewLoading'))
                : preview.error
                  ? h('div', { className: 'tl-ops-err', style: { marginTop: 4 } }, preview.error)
                  : h('div', { className: 'tl-ops-kv' }, preview.rows.map((row) => [
                    h('div', { key: `k-${row.key}`, className: 'tl-ops-kv-k' }, row.key),
                    h('div', { key: `v-${row.key}`, className: 'tl-ops-kv-v' }, opsScalar(row.value)),
                  ])))
            : null,

          needReason
            ? h('label', { className: 'tl-ops-field' },
              h('span', { className: 'tl-ops-lbl' }, t('opsReason')),
              h('input', {
                className: 'tl-input',
                value: reason,
                placeholder: t('opsReasonRequired'),
                onChange: (event) => setReason(event.target.value),
              }),
              h('span', { className: 'tl-ops-hint' }, t('opsReasonRequired')))
            : null,

          h('div', { className: 'tl-ops-foot' },
            h('button', {
              className: 'tl-btn',
              disabled: !canConfirm,
              onClick: () => onConfirm(reason.trim()),
            }, t('opsConfirm')),
            h('button', { className: 'tl-btn', onClick: onCancel }, t('opsCancel')))))
    }

    /**
     * 操作台页签。操作清单由后端给，前端只按字段声明渲染控件。
     * 每条操作自己持有表单值、执行中状态、结果与错误，互不影响。
     */
    function OpsTab({ t, onChanged, onBusyChange }) {
      const [data, setData] = useState(null)
      const [overview, setOverview] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(true)
      const [group, setGroup] = useState('')
      const [values, setValues] = useState({})
      const [busy, setBusy] = useState({})
      const [jobs, setJobs] = useState({})
      const [results, setResults] = useState({})
      const [errors, setErrors] = useState({})
      const [dialog, setDialog] = useState(null)
      const [archOpen, setArchOpen] = useState(false)
      const [restoring, setRestoring] = useState('')
      const [archError, setArchError] = useState(null)
      // 每条后台任务的轮询计时器。放 ref 是因为它不属于渲染结果，
      // 放进 state 每次轮询都会引发一次无意义的重渲染。
      const pollTimers = useRef({})
      const pollFails = useRef({})

      // 批次列表和归档区都来自 overview。任何一条操作跑完都可能改批次状态
      // （归档、导入、打分），所以要能单独再拉一次，不能等页面刷新。
      const loadOverview = useCallback(() => get('/overview')
        .then(setOverview)
        .catch(() => setOverview(null)), [])

      const load = useCallback(() => {
        setError(null)
        setLoading(true)
        get('/operations')
          .then((payload) => {
            setData(payload)
            // 已有输入在刷新后保留，但下拉要按新选项校验，失效的值重新落位
            setValues((prev) => mergeOpsValues(prev, payload))
          })
          .catch((e) => setError(e.message))
          .finally(() => setLoading(false))
        loadOverview()
      }, [loadOverview])

      useEffect(() => { load() }, [load])

      const setOne = (setter, id, value) => {
        setter((prev) => ({ ...prev, [id]: value }))
      }

      const setFieldValue = (op, key, value) => {
        setValues((prev) => {
          const current = prev[op.id] || opsDefaults(op)
          return { ...prev, [op.id]: { ...current, [key]: value } }
        })
      }

      const runRequest = (op, body) => {
        // 同一张卡片重新提交前先停掉上一次的轮询，否则两个计时器会同时写结果。
        stopPoll(op.id)
        setOne(setBusy, op.id, true)
        setOne(setErrors, op.id, null)
        setOne(setResults, op.id, null)
        setOne(setJobs, op.id, null)
        // 清单里标了 async 的操作耗时不确定，走后台任务：先拿任务号，再按间隔问状态。
        // 直接同步等响应会把页面卡在「执行中」，也没法中途看到进度。
        if (op.async === true) {
          runJob(op, body)
          return
        }
        postJSON(op.endpoint, body)
          .then((payload) => {
            setOne(setResults, op.id, payload)
            // 操作会改批次与账户状态，下拉选项和归档区都是服务端算出来的，
            // 只叫父组件刷新解决不了本页签下拉，这里自己整份重拉。
            load()
            if (onChanged) onChanged()
          })
          .catch((e) => setOne(setErrors, op.id, e.message))
          .finally(() => setOne(setBusy, op.id, false))
      }

      const settle = (op, job) => {
        setOne(setBusy, op.id, false)
        if (job && job.status === 'failed') {
          const message = job.error && job.error.message ? job.error.message : t('opsJobFailed')
          setOne(setErrors, op.id, message)
        }
        load()
        if (onChanged) onChanged()
      }

      /**
       * 提交后台任务并轮询到结束。任务结果整份放在 job.result 里，
       * 外层没有 ok 字段，所以结果解包要看 op.result 而不是最后响应本身。
       */
      const runJob = (op, body) => {
        postJSON('/jobs', { endpoint: op.endpoint, body })
          .then((payload) => {
            const job = payload.job
            setOne(setJobs, op.id, job)
            pollJob(op.id, job.id, op)
          })
          .catch((e) => {
            setOne(setErrors, op.id, e.message)
            setOne(setBusy, op.id, false)
          })
      }

      const stopPoll = (opId) => {
        const timer = pollTimers.current[opId]
        if (timer) clearTimeout(timer)
        delete pollTimers.current[opId]
        delete pollFails.current[opId]
      }

      const pollJob = (opId, jobId, op) => {
        get(`/jobs?id=${encodeURIComponent(jobId)}`)
          .then((payload) => {
            const job = payload.job
            delete pollFails.current[opId]
            setOne(setJobs, opId, job)
            if (job.status === 'done' || job.status === 'failed') {
              stopPoll(opId)
              // 后台结果只带执行体自己的返回值（report / summary / result），
              // 同步接口的外层还有个 ok。补上它，两种走法的结果渲染才是同一个形状。
              if (job.status === 'done') {
                setOne(setResults, opId, { ok: true, ...(job.result || {}) })
              }
              settle(op, job)
              return
            }
            pollTimers.current[opId] = setTimeout(
              () => pollJob(opId, jobId, op),
              JOB_POLL_MS,
            )
          })
          .catch((e) => {
            // 单次读状态失败不等于任务失败：任务在 Host 里照跑，网络抖一下不该把
            // 界面判成出错。连续失败三次才停，并把原因显示出来。
            const fails = (pollFails.current[opId] || 0) + 1
            pollFails.current[opId] = fails
            if (fails >= 3) {
              stopPoll(opId)
              setOne(setErrors, opId, `${t('opsJobPollError')}：${e.message}`)
              setOne(setBusy, opId, false)
              return
            }
            pollTimers.current[opId] = setTimeout(
              () => pollJob(opId, jobId, op),
              JOB_POLL_MS,
            )
          })
      }

      // 页面切走时把还在排队的轮询停掉，否则计时器会继续往已卸载的组件里写状态。
      useEffect(() => () => {
        Object.keys(pollTimers.current).forEach((id) => {
          const timer = pollTimers.current[id]
          if (timer) clearTimeout(timer)
        })
        pollTimers.current = {}
        pollFails.current = {}
      }, [])

      // 自动刷新要避开手上正在做的事：有操作在跑或确认框开着时暂停，
      // 否则定时重拉会在用户填表填到一半时替换掉整份清单。
      const anyBusy = Object.keys(busy).some((id) => busy[id] === true) || dialog !== null
      useEffect(() => {
        if (typeof onBusyChange === 'function') onBusyChange(anyBusy)
      }, [anyBusy, onBusyChange])

      const startRun = (op, opValues) => {
        const built = buildOpsBody(op, opValues)
        if (built.missing) {
          setOne(setErrors, op.id, `${t('opsHintFields')}：${built.missing.join(' / ')}`)
          return
        }
        if (built.error) {
          setOne(setErrors, op.id, built.error)
          return
        }
        setOne(setErrors, op.id, null)
        // 生产属性核验在预览模式（dryRun 为 true）下不写数据，不用确认
        const skipConfirm = !op.confirm || (op.id === 'production' && opValues.dryRun === true)
        if (skipConfirm) {
          runRequest(op, built.body)
          return
        }
        setDialog({ op, confirm: op.confirm, values: { ...opValues } })
      }

      const confirmRun = (reason) => {
        if (!dialog) return
        const built = buildOpsBody(dialog.op, dialog.values)
        const target = dialog.op
        setDialog(null)
        if (!built.body) {
          setOne(setErrors, target.id, built.error || t('error'))
          return
        }
        const body = { ...built.body }
        if (dialog.confirm.requireReason === true) body.reason = reason
        runRequest(target, body)
      }

      const restore = (batchId) => {
        setRestoring(batchId)
        setArchError(null)
        postJSON('/batch-unarchive', { batchId })
          .then(() => {
            load()
            if (onChanged) onChanged()
          })
          .catch((e) => setArchError(e.message))
          .finally(() => setRestoring(''))
      }

      const renderKv = (value) => {
        if (value === null || value === undefined) {
          return h('div', { className: 'tl-ops-kv-v' }, '—')
        }
        if (typeof value !== 'object') {
          return h('div', { className: 'tl-ops-kv' },
            h('div', { className: 'tl-ops-kv-k' }, 'value'),
            h('div', { className: 'tl-ops-kv-v' }, String(value)))
        }
        const entries = Array.isArray(value)
          ? value.map((item, index) => [String(index), item])
          : Object.keys(value).map((key) => [key, value[key]])
        return h('div', { className: 'tl-ops-kv' }, entries.map(([key, item]) => [
          h('div', { key: `k-${key}`, className: 'tl-ops-kv-k' }, key),
          h('div', { key: `v-${key}`, className: 'tl-ops-kv-v' },
            item !== null && typeof item === 'object'
              ? h('pre', null, JSON.stringify(item, null, 2))
              : opsScalar(item)),
        ]))
      }

      const renderResult = (op, payload) => {
        const spec = op.result || { kind: 'json' }
        let content
        if (spec.kind === 'text') {
          content = h('div', { className: 'tl-ops-kv-v' },
            opsScalar(spec.key ? payload[spec.key] : payload))
        } else if (spec.kind === 'object') {
          content = renderKv(spec.key ? payload[spec.key] : payload)
        } else {
          content = h('pre', null, JSON.stringify(payload, null, 2))
        }
        return h('div', { className: 'tl-ops-result' },
          h('div', { className: 'tl-ops-lbl', style: { marginBottom: 6 } }, t('opsResult')),
          content)
      }

      /** 后台任务状态条：有任务号才画。运行中显示脉冲点和任务号，结束就只剩结果。 */
      const renderJob = (job) => {
        if (!job) return null
        const running = job.status === 'queued' || job.status === 'running'
        const text = {
          queued: t('opsJobQueued'),
          running: t('opsJobRunning'),
          failed: t('opsJobFailed'),
          done: t('opsJobDone'),
        }[job.status] || job.status
        // 一秒以内按毫秒显示，否则 54 个账户的打分会显示成 0s，看着像没跑。
        const duration = job.durationMs === null || job.durationMs === undefined
          ? null
          : job.durationMs < 1000
            ? `${job.durationMs}ms`
            : `${Math.round(job.durationMs / 100) / 10}s`
        return h('div', { className: 'tl-ops-job' },
          running ? h('span', { className: 'tl-ops-job-dot' }) : null,
          h('span', { className: 'tl-ops-job-id' }, job.id),
          h('span', null, text),
          duration === null ? null : h('span', { className: 'tl-mono' }, duration))
      }

      const renderControl = (op, field, value) => {
        if (field.type === 'checkbox') {
          return h('input', {
            type: 'checkbox',
            checked: value === true,
            onChange: (event) => setFieldValue(op, field.key, event.target.checked),
          })
        }
        if (field.type === 'select') {
          return h('select', {
            className: 'tl-select',
            value,
            onChange: (event) => setFieldValue(op, field.key, event.target.value),
          },
            field.required ? null : h('option', { value: '' }, '—'),
            (field.options || []).map((option) => h('option', {
              key: option.value,
              value: option.value,
            }, option.label)))
        }
        if (field.type === 'file') {
          // 文件当场读成 base64 存进表单：提交体是纯 JSON，不搞 multipart，
          // Host 那边 readBody 只管读一段 JSON，不额外解析表单。
          const picked = value && typeof value === 'object' ? value : null
          return h('div', { className: 'tl-ops-file' },
            h('input', {
              type: 'file',
              className: 'tl-ops-file-input',
              accept: '.csv,.tsv,.txt,.xlsx',
              onChange: (event) => {
                const chosen = event.target.files && event.target.files[0]
                if (!chosen) {
                  setFieldValue(op, field.key, '')
                  return
                }
                // 读失败留在字段上说不清是哪一步，直接进这条操作的错误区。
                readFileAsBase64(chosen)
                  .then((contentBase64) => setFieldValue(op, field.key, {
                    filename: chosen.name,
                    contentBase64,
                  }))
                  .catch(() => {
                    setFieldValue(op, field.key, '')
                    setOne(setErrors, op.id, `${t('opsFileReadFailed')}：${chosen.name}`)
                  })
              },
            }),
            h('span', { className: 'tl-ops-file-name' },
              picked && picked.filename ? picked.filename : t('opsFileNone')))
        }
        if (field.type === 'json') {
          return h('textarea', {
            className: 'tl-input tl-ops-json',
            value,
            placeholder: field.placeholder || '',
            spellCheck: false,
            onChange: (event) => setFieldValue(op, field.key, event.target.value),
          })
        }
        if (field.type === 'number') {
          return h('input', {
            className: 'tl-input',
            type: 'number',
            value,
            placeholder: field.placeholder || '',
            min: field.min === undefined ? undefined : field.min,
            max: field.max === undefined ? undefined : field.max,
            onChange: (event) => setFieldValue(op, field.key, event.target.value),
          })
        }
        return h('input', {
          className: 'tl-input',
          type: 'text',
          value,
          placeholder: field.placeholder || '',
          onChange: (event) => setFieldValue(op, field.key, event.target.value),
        })
      }

      const renderForm = (op, opValues) => {
        const fields = op.fields || []
        if (op.submit === 'raw') {
          const field = fields[0] || { key: 'body', label: 'body' }
          return h('div', { className: 'tl-ops-form' },
            h('label', { className: 'tl-ops-field', style: { gridColumn: '1/-1' } },
              h('span', { className: 'tl-ops-lbl' }, field.label || field.key),
              renderControl(op, field, opValues[field.key] === undefined ? '' : opValues[field.key]),
              field.hint ? h('span', { className: 'tl-ops-hint' }, field.hint) : null))
        }
        return h('div', { className: 'tl-ops-form' }, fields.map((field) =>
          h('label', { key: field.key, className: 'tl-ops-field' },
            h('span', { className: 'tl-ops-lbl' }, field.required ? `${field.label} *` : field.label),
            renderControl(op, field, opValues[field.key] === undefined ? '' : opValues[field.key]),
            field.hint ? h('span', { className: 'tl-ops-hint' }, field.hint) : null)))
      }

      if (error) {
        return h('div', null,
          h('div', { className: 'tl-err' }, `${t('error')}：${error}`),
          h('div', { style: { marginTop: 10 } },
            h('button', { className: 'tl-btn', onClick: load }, t('retry'))))
      }
      if (loading && !data) return h(Empty, { t: t('loading') })
      if (!data) return h(Empty, { t: t('loading') })

      const groups = data.groups || []
      const operations = data.operations || []
      const activeGroup = group || (groups[0] ? groups[0].id : '')
      const visible = operations.filter((op) => op.group === activeGroup)
      const batches = (overview && overview.batches) || []
      // 后端还没给 archived 字段时不显示归档区，免得显示一个永远空的分组
      const hasArchiveField = batches.some((batch) => batch && Object.prototype.hasOwnProperty.call(batch, 'archived'))
      const archived = hasArchiveField ? batches.filter((batch) => batch.archived === true) : null
      // 「恢复」这个动作本身也是清单里的一条操作，按钮文字直接取它的标题
      const restoreLabel = (operations.find((op) => op.id === 'batch-unarchive') || {}).title || t('opsSubmit')

      return h('div', null,
        h('div', { className: 'tl-ops-grps' }, groups.map((item) => h('button', {
          key: item.id,
          className: 'tl-ops-grp',
          'data-active': activeGroup === item.id ? 'true' : 'false',
          onClick: () => setGroup(item.id),
        }, item.label))),

        visible.length === 0
          ? h(Empty, { t: t('opsGroupEmpty') })
          : h('div', { className: 'tl-ops-list' }, visible.map((op) => {
            const opValues = values[op.id] || opsDefaults(op)
            const running = busy[op.id] === true
            const cardError = errors[op.id]
            const result = results[op.id]
            const job = jobs[op.id]
            return h('div', { key: op.id, className: 'tl-ops-card' },
              h('div', { className: 'tl-ops-card-h' },
                h('span', { className: 'tl-ops-card-t' }, op.title),
                h(Tag, { tone: 'idle' }, op.endpoint),
                op.async === true ? h(Tag, { tone: 'warn' }, 'async') : null,
                op.method ? h(Tag, { tone: 'idle' }, op.method) : null),
              op.note ? h('div', { className: 'tl-ops-note' }, op.note) : null,
              h('div', { className: 'tl-ops-hint', style: { marginBottom: 6 } },
                op.submit === 'raw' ? t('opsHintRaw') : t('opsHintFields')),
              renderForm(op, opValues),
              h('div', { className: 'tl-ops-foot' },
                h('button', {
                  className: 'tl-btn',
                  disabled: running,
                  onClick: () => startRun(op, opValues),
                }, running ? t('opsRunning') : t('opsSubmit'))),
              renderJob(job),
              cardError ? h('div', { className: 'tl-ops-err' }, cardError) : null,
              result ? renderResult(op, result) : null)
          })),

        archived
          ? h('div', { className: 'tl-ops-arch' },
            h('button', { className: 'tl-btn', onClick: () => setArchOpen((open) => !open) },
              `${t('opsArchived')}（${archived.length}）`),
            archError ? h('div', { className: 'tl-ops-err' }, archError) : null,
            archOpen
              ? h('div', { style: { marginTop: 10 } },
                archived.length === 0
                  ? h('div', { className: 'tl-ops-hint' }, t('empty'))
                  : archived.map((batch) => h('div', { key: batch.id, className: 'tl-ops-arch-row' },
                    h('span', { className: 'tl-mono' }, batch.id),
                    h('span', null, batch.name || '—'),
                    batch.archiveNote
                      ? h('span', { className: 'tl-ops-hint' },
                        `${t('opsArchiveNote')}：${batch.archiveNote}`)
                      : null,
                    // 批次记录里目前不带账户数，后端补了 accountCount 才显示这一格
                    Number.isFinite(batch.accountCount)
                      ? h('span', { className: 'tl-ops-hint' },
                        t('opsAccountsUnder').replace('{n}', batch.accountCount))
                      : null,
                    h('span', { className: 'tl-spacer' }),
                    h('button', {
                      className: 'tl-btn',
                      disabled: restoring === batch.id,
                      onClick: () => restore(batch.id),
                    }, restoreLabel))))
              : null)
          : null,

        dialog
          ? h(OpsConfirmDialog, {
            t,
            op: dialog.op,
            confirm: dialog.confirm,
            values: dialog.values,
            onCancel: () => setDialog(null),
            onConfirm: confirmRun,
          })
          : null)
    }

    // ---------- 主面板 ----------

    // 会话镜像渲染的是 DSH 自己的会话：局部 slot 里再取一次 conversation.session，
    // 与原生对话是同一份对象，不是另一份需要同步的状态。
    function FixedChatView(viewProps) {
      return viewProps.renderSlot('conversation.session', { view: 'chat' })
    }

    // 入参与局部 slot 都提到模块级：每次渲染新建对象，会让 FactoryOutlet 收到的
    // inputProps 与 slots 引用每帧都变，整棵会话树跟着重渲染。定成常量之后，
    // 面板自己的 tick（自动刷新、勾选、切页签）不再传导进会话区。
    // hero 为 false 时工作区选择器不渲染，这个回调不会被调用。
    const MIRROR_OPTIONS = { slots: { views: FixedChatView } }

    const MIRROR_INPUT = {
      variant: 'embedded',
      phase: 'active',
      hero: false,
      onWorkspaceSelected: () => {},
    }

    // 宽度落盘只在本插件名下，不碰全局布局：键带插件前缀，别的插件和壳子都读不到。
    // localStorage 在隐私模式和配额满时会抛，读写都不让它影响面板渲染。
    function readMirrorWidth() {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return MIRROR_W_DEFAULT
        const n = Number(window.localStorage.getItem(MIRROR_W_KEY))
        if (!Number.isFinite(n)) return MIRROR_W_DEFAULT
        return Math.min(MIRROR_W_MAX, Math.max(MIRROR_W_MIN, Math.round(n)))
      } catch (e) {
        return MIRROR_W_DEFAULT
      }
    }

    function writeMirrorWidth(width) {
      try {
        if (typeof window === 'undefined' || !window.localStorage) return
        window.localStorage.setItem(MIRROR_W_KEY, String(Math.round(width)))
      } catch (e) {
        // 写不进去就只在本次打开期间生效，不影响使用
      }
    }

    // ---------- 弹窗 ----------

    /**
     * 时间窗月份选择器。
     *
     * 左列快捷区间，右侧两年各十二格。点一格定起点、再点一格定终点，
     * 起终点深色、中间浅色，让人看出自己圈的是哪一段而不是两个孤立月份。
     * 翻年按钮只放在两端：左列往左翻、右列往右翻，中间两列共用一条时间轴。
     */
    function MonthPicker({ t, draft, year, onYear, onPickMonth, onPickQuick }) {
      const quicks = [
        ['thisMonth', 'quickThisMonth'],
        ['ytd', 'quickYtd'],
        ['m6', 'quickM6'],
        ['y1', 'quickY1'],
        ['y2', 'quickY2'],
        ['y3', 'quickY3'],
      ]
      return h('div', { className: 'tl-picker' },
        h('div', { className: 'tl-quick' },
          quicks.map(([kind, labelKey]) => h('button', {
            key: kind,
            type: 'button',
            onClick: () => onPickQuick(kind),
          }, t(labelKey)))),
        h('div', { className: 'tl-picker-cols' },
          [0, 1].map((k) => {
            const y = year + k
            return h('div', { key: y, className: 'tl-picker-col' },
              h('div', { className: 'tl-picker-h' },
                k === 0
                  ? h('button', {
                    type: 'button',
                    onClick: () => onYear(-1),
                    title: t('pickPrevYear'),
                    'aria-label': t('pickPrevYear'),
                  }, '‹')
                  : h('span'),
                h('span', null, `${y}`),
                k === 1
                  ? h('button', {
                    type: 'button',
                    onClick: () => onYear(1),
                    title: t('pickNextYear'),
                    'aria-label': t('pickNextYear'),
                  }, '›')
                  : h('span')),
              h('div', { className: 'tl-months' },
                MON_LABEL.map((label, index) => {
                  const s = ymStr(y, index + 1)
                  // 区间按字符串比：yyyy-MM 定长补零后字典序与时间序一致。
                  const sel = s === draft.from || s === draft.to
                  const mid = !sel && s > draft.from && s < draft.to
                  return h('button', {
                    key: s,
                    type: 'button',
                    'data-sel': sel ? 'true' : undefined,
                    'data-mid': mid ? 'true' : undefined,
                    onClick: () => onPickMonth(s),
                  }, `${label}月`)
                })))
          })))
    }

    /**
     * 新建批次弹窗。
     *
     * 名称默认自动拼，手改过就不再跟随；改回与自动名一致时视为回到自动。
     * 国家必填：海关数据按目的国查，国家空着的批次采不出任何东西。
     */
    function BatchDialog({ t, draft, onPatch, year, onYear, onPickMonth, onPickQuick, lineLabel, creating, onClose, onSubmit }) {
      const autoName = batchAutoName(draft, lineLabel)
      const manual = String(draft.name || '') !== ''
      return h('div', { className: 'tl-dlg-mask' },
        h('div', { className: 'tl-dlg' },
          h('div', { className: 'tl-dlg-h' },
            h('div', null,
              h('div', { className: 'tl-dlg-t' }, t('dlgCreateTitle')),
              h('div', { className: 'tl-dlg-s' }, t('dlgCreateSub'))),
            h('button', {
              className: 'tl-dlg-x',
              type: 'button',
              onClick: onClose,
              title: t('dlgClose'),
              'aria-label': t('dlgClose'),
            }, '×')),
          h('div', { className: 'tl-dlg-b' },
            h('div', { className: 'tl-field' },
              h('label', null, t('fldName')),
              h('input', {
                value: manual ? draft.name : autoName,
                onChange: (event) => {
                  const value = event.target.value
                  // 改回与自动名一致时清空，让名称重新跟随国家与时间窗。
                  onPatch({ name: value === autoName ? '' : value })
                },
              }),
              h('div', { className: 'tl-tip' }, t(manual ? 'fldNameManual' : 'fldNameAuto')),
              manual
                ? h('button', {
                  className: 'tl-dlg-btn',
                  type: 'button',
                  style: { alignSelf: 'flex-start', marginTop: 2 },
                  onClick: () => onPatch({ name: '' }),
                }, t('fldNameReset'))
                : null),
            h('div', { className: 'tl-row2' },
              h('div', { className: 'tl-field' },
                h('label', null, t('fldLine')),
                h('div', { className: 'tl-fixed-val' }, `${lineLabel}${t('fldLineFixed')}`)),
              h('div', { className: 'tl-field' },
                h('label', null, t('fldCountry')),
                h('input', {
                  value: draft.country,
                  onChange: (event) => onPatch({ country: event.target.value }),
                }))),
            h('div', { className: 'tl-field' },
              h('label', null, t('fldHs')),
              h('input', {
                value: draft.hs,
                onChange: (event) => onPatch({ hs: event.target.value }),
              }),
              h('div', { className: 'tl-tip' }, t('fldHsHint'))),
            h('div', { className: 'tl-field' },
              h('label', null, t('fldWindow')),
              h('div', { className: 'tl-range-row' },
                h('div', { className: 'tl-range-box', 'data-wait': draft.anchor ? 'true' : undefined }, draft.from),
                h('div', { className: 'tl-range-sep' }, '至'),
                h('div', { className: 'tl-range-box', 'data-cur': draft.anchor ? undefined : 'true' }, draft.to)),
              h('div', { className: 'tl-tip' },
                draft.anchor ? t('winWait').replace('{from}', draft.anchor) : t('winHint')),
              h(MonthPicker, {
                t, draft, year,
                onYear, onPickMonth, onPickQuick,
              }))),
          h('div', { className: 'tl-dlg-f' },
            h('span', { className: 'tl-left' }, t('createFoot')),
            h('button', { className: 'tl-dlg-btn', type: 'button', onClick: onClose }, t('createCancel')),
            h('button', {
              className: 'tl-dlg-btn',
              type: 'button',
              'data-primary': 'true',
              disabled: creating,
              onClick: onSubmit,
            }, t('createOk')))))
    }

    /** 作业说明弹窗：只读，正文来自 /brief，界面不另存一份。 */
    function BriefDialog({ t, text, busy, error, bound, onClose }) {
      return h('div', { className: 'tl-dlg-mask' },
        h('div', { className: 'tl-dlg', 'data-wide': 'true' },
          h('div', { className: 'tl-dlg-h' },
            h('div', null,
              h('div', { className: 'tl-dlg-t' }, t('dlgBriefTitle')),
              h('div', { className: 'tl-dlg-s' }, t('dlgBriefSub'))),
            h('button', {
              className: 'tl-dlg-x',
              type: 'button',
              onClick: onClose,
              title: t('dlgClose'),
              'aria-label': t('dlgClose'),
            }, '×')),
          h('div', { className: 'tl-dlg-b' },
            bound ? null : h('div', { className: 'tl-warn' }, t('briefUnbound')),
            h('div', { className: 'tl-brief-box' },
              busy ? t('briefLoading') : (error || text || ''))),
          h('div', { className: 'tl-dlg-f' },
            h('span', { className: 'tl-left' }, t('briefFoot')),
            h('button', {
              className: 'tl-dlg-btn',
              type: 'button',
              'data-primary': 'true',
              onClick: onClose,
            }, t('dlgClose')))))
    }

    /** 提示词弹窗：正文只读，可以复制，也可以直接写进会话草稿框。 */
    function PromptDialog({ t, kind, body, busy, bound, sid, footText, onCopy, onWrite, onClose }) {
      const actKey = { enrich: 'actEnrich', develop: 'actDevelop', status: 'actStatus' }[kind] || 'actEnrich'
      return h('div', { className: 'tl-dlg-mask' },
        h('div', { className: 'tl-dlg', 'data-wide': 'true' },
          h('div', { className: 'tl-dlg-h' },
            h('div', null,
              h('div', { className: 'tl-dlg-t' }, t('dlgPromptTitle').replace('{act}', t(actKey))),
              h('div', { className: 'tl-dlg-s' }, t('dlgPromptSub'))),
            h('button', {
              className: 'tl-dlg-x',
              type: 'button',
              onClick: onClose,
              title: t('dlgClose'),
              'aria-label': t('dlgClose'),
            }, '×')),
          h('div', { className: 'tl-dlg-b' },
            h('div', { className: 'tl-prompt-meta' },
              bound
                ? h('span', { className: 'tl-ok' }, t('promptToBound').replace('{sid}', sid))
                : h('span', null, t('promptToCurrent')),
              h('span', null, t('promptAppend'))),
            h('div', { className: 'tl-prompt-box' }, body)),
          h('div', { className: 'tl-dlg-f' },
            h('span', { className: 'tl-left' }, footText),
            h('button', { className: 'tl-dlg-btn', type: 'button', onClick: onCopy }, t('promptCopy')),
            h('button', {
              className: 'tl-dlg-btn',
              type: 'button',
              'data-primary': 'true',
              disabled: busy,
              onClick: onWrite,
            }, t('promptWrite')))))
    }

    function Panel(props) {
      useStyles()
      // 当前主视图里的会话。宿主把这两个查询做成标准 hook，面板不能自己记一份：
      // 用户在侧栏切了会话，面板这边看到的必须是同一份状态，否则「绑定到当前会话」
      // 会绑到一条早已不是当前的会话上。
      //
      // 两个 hook 都可能不存在（老版本宿主、渲染测试的假入口），一律先判类型再调，
      // 拿不到就当空值处理：绑定入口隐藏，切会话退回只切数据。
      const useSessions = props ? props.useSessions : undefined
      const currentSessionId = typeof useSessions === 'function'
        ? useSessions((state) => {
          const byId = (state && state.byId) || {}
          return Object.values(byId)
            .find((s) => s && s.retainedBy && (s.retainedBy.mainView || 0) > 0)?.id
        }) || ''
        : ''
      const useWorkspaces = props ? props.useWorkspaces : undefined
      // 新会话必须开在一个工作区里。优先当前会话所在的那个，没有就用第一个：
      // 用户主要是想让会话出现在自己正看的目录下。
      const workspaceId = typeof useWorkspaces === 'function'
        ? useWorkspaces((state) => {
          const items = (state && state.items) || []
          const hit = items.find((w) => currentSessionId && (w.sessionIds || []).includes(currentSessionId))
          return (hit || items[0] || {}).workspaceId
        })
        : undefined
      const [tab, setTab] = useState('pipeline')
      // 上次选中的批次记在 localStorage：新建批次会切走会话再切回来，
      // 面板重挂载时靠这个键回到刚建的那一个，否则会退回「全部批次」。
      const [batchId, setBatchId] = useState(readStoredBatchId)
      const [overview, setOverview] = useState(null)
      const [error, setError] = useState(null)
      const [openAccountId, setOpenAccountId] = useState(null)
      const [tick, setTick] = useState(0)
      const [refreshedAt, setRefreshedAt] = useState(null)
      const [refreshing, setRefreshing] = useState(false)
      // 会话镜像默认收起：面板的主职是看数据，会话是临时摊开的一块。
      const [mirrorOpen, setMirrorOpen] = useState(false)
      // 镜像宽度：惰性初始化从本插件名下的键读，切出面板再回来也能恢复。
      // 拖动帧里不碰 state，只改根节点上的 CSS 变量，避免整张账户表跟着重渲染；
      // 松手才回写 state，让 React 手里那份值和实际宽度一致。不回写的话，
      // 面板下一次因别的原因重渲染时，会把内联 style 拿旧值盖回去。
      const [mirrorW, setMirrorW] = useState(readMirrorWidth)
      const rootRef = useRef(null)
      // 拖动中的临时状态放 ref：它不参与渲染，改了也不会触发重渲染。
      // 镜像栏元素通过 querySelector 直接取，避免把 DOM 节点存进 React 状态。
      const dragRef = useRef(null)
      // 实际宽度以 ref 为准：拖动时只改它和 CSS 变量，state 只在松手时跟上。
      // 面板若在拖动中途因别的原因重渲染，下面那个 effect 会把变量按 ref 再写一遍，
      // 不会被 React 手里的旧宽度盖回去。
      const widthRef = useRef(mirrorW)
      // 产品线只作显示：选项来自后端，用来把 key 翻成中文标签，不再提供切换入口
      const [lines, setLines] = useState(null)
      const [lineError, setLineError] = useState(null)
      // 自动刷新间隔，0 表示关。放 state 而不是 ref：选了之后要让选择器自己动
      const [autoMs, setAutoMs] = useState(0)
      // 操作台有后台任务在跑或确认框开着时暂停自动刷新，否则定时重拉会打断手上这步
      const [opsBusy, setOpsBusy] = useState(false)
      // 新建批次弹窗。草稿整组放一个对象而不是七八个 state：打开时要重置成初值，
      // 拆开就得逐个 set，漏一个下次打开会带着上次的残留。
      const [createOpen, setCreateOpen] = useState(false)
      const [draft, setDraft] = useState(newBatchDraft)
      const [pickYear, setPickYear] = useState(0)
      const [creating, setCreating] = useState(false)
      // 作业说明弹窗：正文从 /brief 取，取的过程要能看到在等
      const [briefOpen, setBriefOpen] = useState(false)
      const [briefText, setBriefText] = useState('')
      const [briefBusy, setBriefBusy] = useState(false)
      const [briefError, setBriefError] = useState(null)
      // 提示词弹窗。kind 是动作名，ids 是勾选的账户，status 只在改状态时用。
      const [promptOpen, setPromptOpen] = useState(null)
      const [promptBusy, setPromptBusy] = useState(false)
      // 轻提示：一句话，四秒后自己消失，不挡住继续操作
      const [toast, setToast] = useState('')
      const toastTimer = useRef(null)

      // renderFactorySlot 由 slot 入口固定拿到。拿不到时不画图标，
      // 免得给一个点了没反应的按钮。
      const renderFactorySlot = props && props.renderFactorySlot
      const canMirror = typeof renderFactorySlot === 'function'

      const t = useCallback((key) => {
        const lang = (typeof navigator !== 'undefined' && navigator.language || 'zh').toLowerCase()
        const dict = lang.startsWith('en') ? DICT.en : DICT.zh
        return dict[key] || key
      }, [])

      const load = useCallback(() => {
        setError(null)
        setRefreshing(true)
        const q = batchId ? `?batchId=${encodeURIComponent(batchId)}` : ''
        get(`/overview${q}`)
          .then((body) => {
            setOverview(body)
            setRefreshedAt(new Date())
          })
          .catch((e) => setError(e.message))
          .finally(() => setRefreshing(false))
      }, [batchId, tick])

      useEffect(() => { load() }, [load])

      const loadLines = useCallback(() => get('/product-lines')
        .then((body) => {
          setLines(body.lines || [])
          setLineError(null)
        })
        .catch((e) => setLineError(e.message)), [])

      useEffect(() => { loadLines() }, [loadLines])

      // 顶部显示的产品线名：优先用总览里的当前线，未加载完就退回列表里标了 active 的那条
      const activeLine = overview ? overview.config.activeProductLine : ''
      const lineLabel = useMemo(() => {
        if (!activeLine) return '—'
        const hit = (lines || []).find((line) => line.key === activeLine)
        return hit ? hit.label : activeLine
      }, [activeLine, lines])

      // 自动刷新：定时把 tick 加一，load 的依赖里有 tick，重拉逻辑只写一份
      useEffect(() => {
        if (!autoMs || opsBusy) return undefined
        const timer = setInterval(() => setTick((n) => n + 1), autoMs)
        return () => clearInterval(timer)
      }, [autoMs, opsBusy])

      const openAccount = useCallback((id) => {
        setOpenAccountId(id)
        setTab('people')
      }, [])

      const consumeOpen = useCallback(() => setOpenAccountId(null), [])

      // ---------- 批次、会话与提示词 ----------

      /**
       * 轻提示。
       *
       * 新建批次、绑会话、写草稿这些动作要么离开本面板要么没有可见落点，
       * 得有一句话告诉用户做成了。四秒后自己撤，不拦后续操作。
       * 先清旧计时器：连点两次时，先弹的那条会按自己的计时把后弹的提前清掉。
       */
      const say = useCallback((text) => {
        if (toastTimer.current) clearTimeout(toastTimer.current)
        setToast(text)
        toastTimer.current = setTimeout(() => setToast(''), 4200)
      }, [])

      useEffect(() => () => {
        if (toastTimer.current) clearTimeout(toastTimer.current)
      }, [])

      // 当前选中的批次。下拉停在「全部批次」时为 null，会话相关的按钮全不出现：
      // 没有批次就没有可绑的对象。
      const selectedBatch = useMemo(() => {
        const list = (overview && overview.batches) || []
        return list.find((batch) => batch.id === batchId) || null
      }, [overview, batchId])

      // 账户 id → 公司名。提示词里带上名字，Agent 回报时能用上，
      // 用户在弹窗里也一眼看出勾的是哪几家。
      const accountNames = useMemo(() => {
        const rows = (overview && overview.dashboard && overview.dashboard.rows) || []
        const map = {}
        for (const row of rows) map[row.id] = row.name || ''
        return map
      }, [overview])

      /**
       * 切到一条会话，再切回本面板。
       *
       * 顺序不能倒：openSession 内部会把面板切走（它按 reveal 处理，末了一步是
       * selectPanel(null)），先切面板会被它盖回去。
       */
      const openSessionOf = useCallback((sid) => {
        if (!sid) return
        const uiWorkspace = hostService(panelCtx, 'uiWorkspace')
        const layout = hostService(panelCtx, 'layout')
        if (uiWorkspace && typeof uiWorkspace.openSession === 'function') uiWorkspace.openSession(sid)
        if (layout && typeof layout.selectPanel === 'function') layout.selectPanel(PANEL_ID)
      }, [])

      /** 把当前正在用的会话绑到本批次。没有当前会话、宿主没有会话服务，都只提示不报错。 */
      const bindCurrent = useCallback(() => {
        if (!batchId) return
        if (!hostService(panelCtx, 'sessions')) {
          say(t('sessNoService'))
          return
        }
        if (!currentSessionId) {
          say(t('sessNoCurrent'))
          return
        }
        postJSON('/batch-bind-session', { batchId, sessionId: currentSessionId })
          .then(() => {
            say(t('sessBound'))
            setTick((n) => n + 1)
          })
          .catch((e) => say(e.message))
      }, [batchId, currentSessionId, t, say])

      const unbindBatch = useCallback(() => {
        if (!batchId) return
        postJSON('/batch-unbind-session', { batchId })
          .then(() => {
            say(t('sessUnboundDone'))
            setTick((n) => n + 1)
          })
          .catch((e) => say(e.message))
      }, [batchId, t, say])

      // 作业说明从后端取：内容由 brief.js 一处生成，界面不另存一份，
      // 否则改了一处另一处还按旧文本展示。
      const openBrief = useCallback(() => {
        if (!batchId) return
        setBriefOpen(true)
        setBriefBusy(true)
        setBriefError(null)
        setBriefText('')
        get(`/brief?batchId=${encodeURIComponent(batchId)}`)
          .then((body) => setBriefText(body.text || ''))
          .catch((e) => setBriefError(`${t('briefFailed')}：${e.message}`))
          .finally(() => setBriefBusy(false))
      }, [batchId, t])

      // ---------- 新建批次 ----------

      const openCreate = useCallback(() => {
        setDraft(newBatchDraft())
        setPickYear(0)
        setCreating(false)
        setCreateOpen(true)
      }, [])

      const closeCreate = useCallback(() => {
        setCreateOpen(false)
        setCreating(false)
      }, [])

      const setDraftField = useCallback((patch) => {
        setDraft((cur) => ({ ...cur, ...patch }))
      }, [])

      /**
       * 点月份定区间：第一次点定起点，第二次点定终点。
       * 再点更早的月份视为重来，否则会写出 from > to 的倒序窗口。
       */
      const pickMonth = useCallback((m) => {
        setDraft((cur) => {
          if (!cur.anchor) return { ...cur, anchor: m, from: m, to: m }
          if (m >= cur.anchor) return { ...cur, from: cur.anchor, to: m, anchor: null }
          return { ...cur, anchor: m, from: m, to: m }
        })
      }, [])

      // 快捷区间把年份选择器同步到起点那年，翻月列表时不用再自己翻回去。
      const pickQuick = useCallback((kind) => {
        const now = ymNow()
        let from = now
        let to = now
        if (kind === 'ytd') { from = `${ymYear(now)}-01`; to = now }
        else if (kind === 'm6') { from = ymAdd(now, -5); to = now }
        else if (kind === 'y1') { from = ymAdd(now, -11); to = now }
        else if (kind === 'y2') { from = ymAdd(now, -23); to = now }
        else if (kind === 'y3') { from = ymAdd(now, -35); to = now }
        setDraft((cur) => ({ ...cur, from, to, anchor: null }))
        setPickYear(ymYear(from))
      }, [])

      /**
       * 建批次、开一条空白会话、把会话绑到批次、把开工提示词写进草稿框。
       *
       * 四步里前一步失败不该撤销前一步的成果：批次建成了但会话开不出来，
       * 批次照样留着（只是未绑定），否则用户以为没建，再点一次就是重复批次。
       */
      const submitCreate = useCallback(() => {
        if (creating) return
        const country = String(draft.country || '').trim()
        if (!country) {
          say(t('createNoCountry'))
          return
        }
        const name = String(draft.name || '').trim() || batchAutoName(draft, lineLabel)
        setCreating(true)
        postJSON('/batch', {
          name,
          productLine: activeLine || undefined,
          country,
          hsCodes: String(draft.hs || '').split(/[,，\s]+/).filter(Boolean),
          windowFrom: draft.from,
          windowTo: draft.to,
        })
          .then((body) => {
            const batch = body.batch || {}
            setCreateOpen(false)
            setCreating(false)
            setDraft(newBatchDraft())
            setPickYear(0)
            rememberBatchId(batch.id)
            setBatchId(batch.id)
            setTick((n) => n + 1)
            const uiWorkspace = hostService(panelCtx, 'uiWorkspace')
            if (!uiWorkspace || typeof uiWorkspace.connectWorkspace !== 'function' || !workspaceId) {
              say(t('createdUnbound').replace('{id}', batch.id))
              return undefined
            }
            return uiWorkspace.connectWorkspace(workspaceId)
              .then((sid) => {
                if (!sid) throw new Error('no-session')
                return postJSON('/batch-bind-session', { batchId: batch.id, sessionId: sid })
                  .then(() => appendToDraft(hostService(panelCtx, 'sessions'), sid, startPrompt(batch))
                    // 提示词没写进去不影响绑定：会话还在，用户可以在会话里让 Agent 起头。
                    .catch(() => undefined)
                    .then(() => {
                      openSessionOf(sid)
                      say(t('created').replace('{id}', batch.id))
                    }))
              })
              .catch(() => say(t('createdUnbound').replace('{id}', batch.id)))
          })
          .catch((e) => {
            setCreating(false)
            say(`${t('createFailed')}：${e.message}`)
          })
      }, [creating, draft, lineLabel, activeLine, workspaceId, openSessionOf, t, say])

      // ---------- 提示词 ----------

      // 三个批量动作都走这里：不再直连接口，只生成一段提示词。
      // 谁执行、执行到什么程度由 Agent 按提示词里的工具去办，界面只负责把
      // 范围与要求写清楚，并把文字放进用户看得见、点得到发送的地方。
      const bulkDispatch = useCallback((action, ids, extra) => {
        if (!ids || ids.length === 0) return
        setPromptOpen({ kind: action, ids, status: extra && extra.status })
      }, [])

      const promptBody = promptOpen
        ? promptText(promptOpen.kind, promptOpen.ids, {
          batch: selectedBatch,
          names: accountNames,
          status: promptOpen.status,
          statusLabel: promptOpen.status
            ? t(DEV_STATUS_KEY[promptOpen.status] || 'leadDevNew')
            : '',
        })
        : ''

      const copyPrompt = useCallback(() => {
        const text = promptBody
        if (!text) return
        const clip = typeof navigator !== 'undefined' && navigator ? navigator.clipboard : null
        if (!clip || typeof clip.writeText !== 'function') return
        clip.writeText(text).then(() => say(t('promptCopied'))).catch(() => undefined)
      }, [promptBody, t, say])

      // 写入目标：优先本批次绑定的会话，其次当前打开的会话。两个都没有就无处可写，
      // 提示用户先绑定，不静默丢掉。
      const promptTarget = (selectedBatch && selectedBatch.sessionId) || currentSessionId || ''

      const writePrompt = useCallback(() => {
        if (!promptOpen || !promptBody) return
        if (!promptTarget) {
          say(t('promptNoSession'))
          return
        }
        const sessions = hostService(panelCtx, 'sessions')
        if (!sessions) {
          say(t('sessNoService'))
          return
        }
        setPromptBusy(true)
        const bound = Boolean(selectedBatch && selectedBatch.sessionId)
        appendToDraft(sessions, promptTarget, promptBody)
          .then(() => {
            say(t('promptWrote').replace('{sid}', bound ? shortSid(promptTarget) : t('sessCurrent')))
            setPromptOpen(null)
          })
          .catch((e) => say(`${t('promptWriteFailed')}：${e.message}`))
          .finally(() => setPromptBusy(false))
      }, [promptOpen, promptBody, promptTarget, selectedBatch, t, say])

      const tabDoc = {
        pipeline: ['docTitle', 'docSub'],
        score: ['docTitle2', 'docSub2'],
        people: ['docTitle3', 'docSub3'],
        ops: ['docTitle4', 'docSub4'],
      }[tab] || ['docTitle', 'docSub']

      // 宽度上限随容器算：容器宽度减掉左列最小 360，再与两倍默认宽度取小。
      // 用计算而不是纯 CSS，是因为拖动时要拿到实数写进变量；CSS 那条 max-width
      // 只负责窗口缩小、记忆宽度放不下时的兜底夹紧。
      const clampMirrorW = useCallback((width) => {
        const host = rootRef.current
        const room = host && host.clientWidth ? host.clientWidth - MIRROR_LEFT_MIN : MIRROR_W_MAX
        const max = Math.max(MIRROR_W_MIN, Math.min(MIRROR_W_MAX, room))
        return Math.min(max, Math.max(MIRROR_W_MIN, Math.round(width)))
      }, [])

      // 宽度写根节点的 CSS 变量，不走 state：拖动每帧改 state 会让整张账户表重渲染，
      // 拖起来就一顿一顿。这里只改一个变量，浏览器按变量重算宽度，React 不介入。
      // 顺带把 aria-valuenow 同步上，读屏时不至于一直报旧宽度。
      const applyMirrorW = useCallback((width) => {
        const host = rootRef.current
        widthRef.current = width
        if (!host) return
        host.style.setProperty('--tl-mirror-w', `${width}px`)
        const split = host.querySelector('[data-mirror-split]')
        if (split) split.setAttribute('aria-valuenow', String(Math.round(width)))
      }, [])

      // 根节点的内联 style 用的是 state，而拖动只改 ref 与 CSS 变量。
      // 面板一旦因别的原因重渲染（自动刷新、勾选账户、切页签），React 会把变量
      // 按 state 里那份旧宽度再写一遍，宽度就跳回去了。所以这条 effect 不带依赖
      // 数组：每次提交后都按 ref 把变量校正回实际值，拖动横跨一次渲染也不会停在
      // 中途那个值上。它只写 DOM 不 setState，不会引起下一轮渲染。
      useEffect(() => {
        applyMirrorW(widthRef.current)
      })

      // 落盘与回写 state 只在松手时做：
      // 拖动帧里写 localStorage 是同步磁盘写，会拖慢拖拽；回写 state 会重渲染整张表。
      const commitMirrorW = useCallback((width) => {
        const next = clampMirrorW(width)
        applyMirrorW(next)
        writeMirrorWidth(next)
        setMirrorW(next)
      }, [clampMirrorW, applyMirrorW])

      // pointerdown 记起点，pointermove 算差值。镜像在右侧，指针往左移它就变宽，
      // 所以是减而不是加。拖动期间禁掉文本选中与光标，否则会选到旁边的表格文字。
      // 监听挂在 window 上：指针甩出透视条甚至甩出面板也要继续跟手。
      const onSplitDown = useCallback((event) => {
        if (event.button !== undefined && event.button !== 0) return
        const host = rootRef.current
        if (!host) return
        const mirror = host.querySelector('[data-mirror="open"]')
        if (!mirror) return
        const startX = event.clientX
        const startW = mirror.getBoundingClientRect().width
        if (event.preventDefault) event.preventDefault()
        dragRef.current = { startX, startW }
        if (typeof document !== 'undefined' && document.body) {
          document.body.style.userSelect = 'none'
          document.body.style.cursor = 'col-resize'
        }
        let last = clampMirrorW(startW)
        const move = (e) => {
          const d = dragRef.current
          if (!d) return
          last = clampMirrorW(d.startW - (e.clientX - d.startX))
          applyMirrorW(last)
        }
        const done = () => {
          dragRef.current = null
          if (typeof document !== 'undefined' && document.body) {
            document.body.style.userSelect = ''
            document.body.style.cursor = ''
          }
          if (typeof window !== 'undefined' && window.removeEventListener) {
            window.removeEventListener('pointermove', move)
            window.removeEventListener('pointerup', done)
            window.removeEventListener('pointercancel', done)
          }
          // 松手才落盘并回写 state：拖动帧里写 localStorage 是同步磁盘写，会拖慢拖拽。
          // state 一变镜像子树重建一次，但拖动已结束，不影响跟手。
          writeMirrorWidth(last)
          setMirrorW(last)
        }
        if (typeof window !== 'undefined' && window.addEventListener) {
          window.addEventListener('pointermove', move)
          window.addEventListener('pointerup', done)
          window.addEventListener('pointercancel', done)
        }
      }, [clampMirrorW, applyMirrorW])

      // 双击恢复默认，键盘左右方向键微调 16px，松键才落盘
      const onSplitReset = useCallback(() => {
        commitMirrorW(MIRROR_W_DEFAULT)
      }, [commitMirrorW])

      const onSplitKey = useCallback((event) => {
        const key = event.key
        if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home') return
        if (event.preventDefault) event.preventDefault()
        if (key === 'Home') { commitMirrorW(MIRROR_W_DEFAULT); return }
        const host = rootRef.current
        const mirror = host ? host.querySelector('[data-mirror="open"]') : null
        const current = mirror ? mirror.getBoundingClientRect().width : MIRROR_W_DEFAULT
        commitMirrorW(current + (key === 'ArrowLeft' ? 16 : -16))
      }, [commitMirrorW])

      // 镜像栏只在打开且入口给到 renderFactorySlot 时挂载：收起即卸载，
      // 不留一个隐藏的空盒子占位，也不让会话在看不见时继续跑渲染。
      //
      // 整个元素用 useMemo 固定住：面板自己的状态一变（自动刷新、勾选账户、
      // 切页签、操作台回报忙碌）就会整体重渲染，若每次都新建这个元素，React 会
      // 认为子树要更新，把整棵会话树跟着重跑一遍。元素引用不变时 React 直接跳过
      // 该子树，会话区只在会话本身变化时才渲染。
      const mirrorColumn = useMemo(() => (mirrorOpen && canMirror
        ? [
          h('div', {
            key: 'split',
            className: 'tl-split',
            'data-mirror-split': 'true',
            role: 'separator',
            tabIndex: 0,
            'aria-orientation': 'vertical',
            'aria-label': t('mirrorResize'),
            'aria-valuemin': MIRROR_W_MIN,
            'aria-valuemax': MIRROR_W_MAX,
            'aria-valuenow': Math.round(mirrorW),
            title: t('mirrorResize'),
            onPointerDown: onSplitDown,
            onDoubleClick: onSplitReset,
            onKeyDown: onSplitKey,
          }),
          h('div', { key: 'mirror', className: 'tl-mirror', 'data-mirror': 'open' },
            h('div', { className: 'tl-mirror-head' },
              h('span', { className: 'tl-mirror-t' }, t('mirrorOpen')),
              h('button', {
                className: 'tl-icon-btn',
                onClick: () => setMirrorOpen(false),
                title: t('mirrorClose'),
                'aria-label': t('mirrorClose'),
              }, h(CloseIcon, { size: 14 }))),
            h('div', { className: 'tl-mirror-body' },
              renderFactorySlot('conversation.content', MIRROR_INPUT, MIRROR_OPTIONS))),
        ]
        : null), [mirrorOpen, canMirror, t, renderFactorySlot,
        onSplitDown, onSplitReset, onSplitKey])

      // 宽度变量挂在根节点上：拖动时只改这里一个变量，镜像栏跟着变宽变窄，
      // React 不重渲染，账目表格也就不跟着重排。
      return h('div', {
        className: 'tl-root',
        ref: rootRef,
        style: { '--tl-mirror-w': `${mirrorW}px` },
      },
        h('div', { className: 'tl-col' },
          h('div', { className: 'tl-head' },
            h('div', { className: 'tl-head-row' },
              h('h1', { className: 'tl-title' }, t('title')),
              canMirror
                ? h('button', {
                  className: 'tl-icon-btn',
                  'data-active': mirrorOpen ? 'true' : 'false',
                  'aria-pressed': mirrorOpen ? 'true' : 'false',
                  onClick: () => setMirrorOpen((open) => !open),
                  title: mirrorOpen ? t('mirrorClose') : t('mirrorHint'),
                  'aria-label': mirrorOpen ? t('mirrorClose') : t('mirrorOpen'),
                }, h(ChatIcon, { size: 15 }))
                : null),
            h('p', { className: 'tl-sub' }, t('subtitle'))),

          h('div', { className: 'tl-bar' },
            // 产品线是显示值，不是筛选器：一轮只做一个产品线，切换要走配置，
            // 放在顶部下拉里等于随时能换视角，容易把两个产品线的批次看混。
            overview
              ? h('span', {
                className: 'tl-line-ro',
                title: t('lineReadOnlyHint'),
              },
                h('span', { className: 'tl-line-ro-k' }, `${t('productLine')}：`),
                h('span', { className: 'tl-line-ro-v' }, lineLabel))
              : null,
            h('select', {
              className: 'tl-select',
              value: batchId,
              onChange: (event) => {
                const next = event.target.value
                rememberBatchId(next)
                setBatchId(next)
                // 切批次跟着切会话：一个批次一条会话，数据与上下文是一件事。
                // 没绑会话的批次只切数据，不把界面拽到某条不相干的会话上。
                const hit = (overview?.batches || []).find((batch) => batch.id === next)
                if (hit && hit.sessionId) openSessionOf(hit.sessionId)
              },
              'aria-label': t('batch'),
            },
              h('option', { value: '' }, t('allBatches')),
              // 归档批次不进顶部筛选：归档就是让列表清净，要看它们去操作台的已归档区。
              // 账户本身没被藏起来，选「全部批次」仍然看得到，统计也不变。
              (overview?.batches || [])
                .filter((batch) => batch.archived !== true)
                .map((batch) => h('option', { key: batch.id, value: batch.id },
                  `${batch.id} · ${batch.name} · ${batch.sessionId
                    ? `${t('sessBoundK')} ${shortSid(batch.sessionId)}`
                    : t('sessUnbound')}`))),
            h('button', {
              className: 'tl-btn',
              onClick: openCreate,
              title: t('newBatchHint'),
            }, t('newBatch')),
            // 会话条只在选了具体批次时出现：没有批次就没有可绑的对象。
            selectedBatch
              ? h('span', {
                className: 'tl-sess',
                'data-bound': selectedBatch.sessionId ? 'true' : 'false',
              },
                h('span', { className: 'tl-sess-dot' }),
                selectedBatch.sessionId
                  ? h('span', null,
                    h('span', { className: 'tl-sess-k' }, `${t('sessBoundK')} `),
                    h('span', { className: 'tl-sess-v' }, shortSid(selectedBatch.sessionId)))
                  : h('span', { className: 'tl-sess-k' }, t('sessUnbound')),
                selectedBatch.sessionId
                  ? h('button', {
                    className: 'tl-sess-btn',
                    onClick: () => openSessionOf(selectedBatch.sessionId),
                    title: t('sessOpenHint'),
                  }, t('sessOpen'))
                  : null,
                h('button', {
                  className: 'tl-sess-btn',
                  onClick: openBrief,
                  title: t('sessBriefHint'),
                }, t('sessBrief')),
                selectedBatch.sessionId
                  ? h('button', {
                    className: 'tl-sess-btn',
                    onClick: unbindBatch,
                    title: t('sessUnbindHint'),
                  }, t('sessUnbind'))
                  : h('button', {
                    className: 'tl-sess-btn',
                    onClick: bindCurrent,
                    title: t('sessBindCurrentHint'),
                  }, t('sessBindCurrent')))
              : null,
            h('select', {
              className: 'tl-select',
              value: String(autoMs),
              onChange: (event) => setAutoMs(Number(event.target.value)),
              'aria-label': t('autoRefresh'),
              title: t('autoRefresh'),
            },
              h('option', { value: '0' }, `${t('autoRefresh')}：${t('autoRefreshOff')}`),
              [5000, 10000, 30000, 60000].map((ms) => h('option', { key: ms, value: String(ms) },
                `${t('autoRefresh')}：${t('autoRefreshSeconds').replace('{n}', ms / 1000)}`))),
            h('button', {
              className: 'tl-btn',
              onClick: () => setTick((n) => n + 1),
              disabled: refreshing,
            }, refreshing ? t('loading') : t('refresh')),
            refreshedAt
              ? h('span', { className: 'tl-card-x', style: { margin: 0 } },
                `${t('updatedAt')} ${clockTime(refreshedAt)}`)
              : null,
            lineError ? h('span', { className: 'tl-ops-err', style: { margin: 0 } }, lineError) : null),

          h('div', { className: 'tl-tabs' },
            [['pipeline', 'tabPipeline'], ['score', 'tabScore'], ['people', 'tabPeople'], ['ops', 'tabOps']]
              .map(([key, labelKey]) => h('button', {
                key,
                className: 'tl-tab',
                'data-active': tab === key ? 'true' : 'false',
                onClick: () => setTab(key),
              }, t(labelKey)))),

          h('div', { className: 'tl-body', 'data-tab': tab },
            h('div', { className: 'tl-section-t' }, t(tabDoc[0])),
            h('div', { className: 'tl-card-x', style: { marginTop: 0, marginBottom: 14 } }, t(tabDoc[1])),

            error ? h('div', { className: 'tl-err' },
              `${t('error')}：${error}`,
              h('div', { style: { marginTop: 10 } },
                h('button', { className: 'tl-btn', onClick: () => setTick((n) => n + 1) }, t('retry')))) : null,

            !error && tab === 'pipeline'
              ? h(PipelineTab, { t, data: overview, onOpenAccount: openAccount }) : null,
            !error && tab === 'score'
              ? h(ScoreTab, { t, batchId, onOpenAccount: openAccount, tick }) : null,
            !error && tab === 'people'
              ? h(PeopleTab, {
                t, batchId, openAccountId, onConsumeOpen: consumeOpen, onOpenAccount: openAccount, tick,
                onBulk: bulkDispatch,
              }) : null,
            !error && tab === 'ops'
              ? h(OpsTab, {
                t,
                onChanged: () => setTick((n) => n + 1),
                onBusyChange: setOpsBusy,
              }) : null)),
        mirrorColumn,

        // 三个弹窗与轻提示挂在根节点最后：遮罩是 fixed，位置与面板布局无关，
        // 放最后能保证它们盖在镜像栏与抽屉之上。
        createOpen
          ? h(BatchDialog, {
            t,
            draft,
            onPatch: setDraftField,
            year: pickYear || ymYear(draft.from),
            onYear: (delta) => setPickYear((cur) => (cur || ymYear(draft.from)) + delta),
            onPickMonth: pickMonth,
            onPickQuick: pickQuick,
            lineLabel,
            creating,
            onClose: closeCreate,
            onSubmit: submitCreate,
          })
          : null,
        briefOpen
          ? h(BriefDialog, {
            t,
            text: briefText,
            busy: briefBusy,
            error: briefError,
            bound: Boolean(selectedBatch && selectedBatch.sessionId),
            onClose: () => setBriefOpen(false),
          })
          : null,
        promptOpen
          ? h(PromptDialog, {
            t,
            kind: promptOpen.kind,
            body: promptBody,
            busy: promptBusy,
            bound: Boolean(selectedBatch && selectedBatch.sessionId),
            sid: shortSid(promptTarget),
            footText: promptOpen.kind === 'status'
              ? t('actStatusSub').replace('{label}', t(DEV_STATUS_KEY[promptOpen.status] || 'leadDevNew'))
              : t(promptOpen.kind === 'develop' ? 'actDevelopSub' : 'actEnrichSub'),
            onCopy: copyPrompt,
            onWrite: writePrompt,
            onClose: () => setPromptOpen(null),
          })
          : null,
        toast
          ? h('div', { className: 'tl-toast-host' },
            h('div', { className: 'tl-toast' },
              h('span', { className: 'tl-tk' }, '✓'),
              h('span', null, toast)))
          : null)
    }

    // ---------- 图标 ----------

    function Icon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M3 6h18M3 12h12M3 18h7' }),
        h('circle', { cx: 19, cy: 17, r: 2.4 }),
        h('path', { d: 'M19 19.4V22' }))
    }

    // 右上角的会话图标：对话气泡，与侧栏那个列表图标区分开
    function ChatIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M20 12.5a7.5 7.5 0 0 1-7.5 7.5H8l-3.5 2V12.5A7.5 7.5 0 0 1 12 5h.5A7.5 7.5 0 0 1 20 12.5Z' }),
        h('path', { d: 'M9 11h6M9 14.5h4' }))
    }

    function CloseIcon({ size = 16 }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M6 6l12 12M18 6L6 18' }))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // 面板要切会话、切页签，这两个动作都在宿主服务上，组件内部拿不到 ctx。
        panelCtx = ctx
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
        }, Panel))

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 6,
          label: () => DICT.zh.nav,
        }, (owner) => h(Icon, { size: owner?.size ?? 16 })))
      },
    }
  },
})
