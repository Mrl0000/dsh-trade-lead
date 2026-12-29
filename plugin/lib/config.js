// 插件配置默认值。分四层：
// - productLines[line].scorecard：**评分卡是数据**，换产品线就换评分卡，引擎不动
// - productLines[line] 的词典/白名单：采集与匹配口径，也按产品线走
// - dictionaries：所有产品线共用的词表（同行、非生产主体）
// - targets：管理目标，只告警不阻断

// 门槛的 unknownPolicy 取值范围与「哪道门槛配了才有用」的判断都在打分引擎里，
// 从那里取而不是在这里再抄一份常量：抄一份的结果是两边慢慢不一致，
// 界面上能选的值和引擎实际认的值就会对不上。
import { UNKNOWN_POLICIES, gateSupportsUnknownPolicy } from './scoring.js'

// 词典解析要问「这条产品线有没有生效版本」，这个判断只在 profile.js 里有一份。
// 依赖方向是 config → profile → 无，scoring → confidence → 无，不构成环。
import { publishedVersionOf } from './profile.js'

export const DEFAULT_CONFIG = {
  activeProductLine: 'SATA-SSD',

  productLines: {
    // =====================================================================
    // 线 A：SATA 固态硬盘（整机级成品盘）
    // 白名单取自产品编码台账「当地编码」列；排除表承接台账要求剔除的噪声码。
    // 用 8 位白名单而非 4 位前缀黑名单：8471 前缀里既有该留的 847170，也有该剔的 847150。
    // =====================================================================
    'SATA-SSD': {
      label: 'SATA 固态硬盘',
      level: '整机级',
      codeWhitelist: {
        include: ['85235111', '85235100', '85235119', '85235199', '85235130', '84717090', '84717020'],
        exclude: ['85235121', '85238020', '9901'],
      },
      categoryWords: [
        'ssd', 'solid state drive', 'solid-state drive', 'nvme', 'pcie ssd',
        'm.2', 'u.2', 'sata ssd', '2.5 inch ssd', 'ssd unit',
      ],
      scorecard: {
        // 四层分层：A ≥ 75 且双门槛都过；B 60–74，或 ≥75 但双门槛没过；C 45–59；D < 45 或命中硬门槛
        tierThresholds: { A: 75, B: 60, C: 45 },
        // 双门槛：总分够了还要看这两项，避免「规模大但品类不对」的账户进 A
        doubleGate: [
          { key: 'categoryStrength', label: '品类匹配度', min: 20 },
          { key: 'entityNature', label: '角色可信度', min: 16 },
        ],
        gates: [
          { id: 'G1', label: '主体可识别', rule: 'namedEntity' },
          { id: 'G2', label: '品类对味', rule: 'categoryMatch', unknownPolicy: 'require_evidence' },
          { id: 'G3', label: '编码在目标码族白名单内', rule: 'codeWhitelist', unknownPolicy: 'require_evidence' },
          { id: 'G4', label: '非同行/原厂', rule: 'notPeer' },
          { id: 'G5', label: '非投资/物流/地产/档口', rule: 'notNonBusiness' },
          // G6 只属于这条产品线：SSD 有"软件载体"这个特有噪声（授权 U 盘、工具 U 盘）
          { id: 'G6', label: '非软件载体', rule: 'notSoftwareCarrier' },
          { id: 'G7', label: '有生产属性', manual: true },
        ],
        dimensions: [
          { key: 'categoryStrength', label: '采购对味强度', max: 30, rule: 'categoryStrength' },
          { key: 'scaleActivity', label: '规模与活跃度', max: 25, rule: 'scaleActivity' },
          { key: 'entityNature', label: '主体性质', max: 20, rule: 'entityNature' },
          { key: 'productMix', label: '产品结构匹配度', max: 15, rule: 'productMix' },
          { key: 'reachability', label: '数据可及性', max: 10, rule: 'reachability' },
        ],
      },
    },

    // =====================================================================
    // 线 B：内存模组 RDIMM（模组级成品内存条）
    // 与 SSD 的差别：
    //   - 没有"软件载体"问题，但多了"裸颗粒 vs 模组"的分水岭 → G6 换成 notRawComponent
    //   - 规模维度改成"层级匹配"权重更高（只买裸颗粒的不是成品客户）
    //   - 权重调整：层级匹配 25，对味强度降到 20
    // =====================================================================
    RDIMM: {
      label: '内存模组 RDIMM',
      level: '模组级',
      codeWhitelist: {
        include: ['84733030', '84733099', '84733090', '84733010', '84733004', '84733049', '85423200', '84717020'],
        exclude: ['9901'],
      },
      categoryWords: [
        'rdimm', 'lrdimm', 'registered dimm', 'ecc reg', 'dimm', 'server memory',
        'pc4-25600', 'pc5', 'memory module',
      ],
      rawsWords: ['dram', 'ddr4', 'ddr5', 'lpddr', 'gdde', 'gddr', 'nand flash', 'flash ic', '颗粒'],
      componentWords: ['dram', 'ddr4', 'ddr5', 'lpddr', 'gddr', 'nand', '颗粒', 'chip', 'ic'],
      scorecard: {
        // 四层分层，阈值与 SSD 相同的分档线；B 段是 60 起
        tierThresholds: { A: 75, B: 60, C: 45 },
        doubleGate: [
          { key: 'categoryStrength', label: '品类匹配度', min: 13 },
          { key: 'entityNature', label: '角色可信度', min: 12 },
        ],
        gates: [
          { id: 'G1', label: '主体可识别', rule: 'namedEntity' },
          { id: 'G2', label: '品类对味', rule: 'categoryMatch', unknownPolicy: 'require_evidence' },
          { id: 'G3', label: '编码在目标码族白名单内', rule: 'codeWhitelist', unknownPolicy: 'require_evidence' },
          { id: 'G4', label: '非同行/原厂', rule: 'notPeer' },
          { id: 'G5', label: '非投资/物流/地产/档口', rule: 'notNonBusiness' },
          // G6 在这条线上换成了"非纯裸元件采购"
          {
            id: 'G6',
            label: '非纯裸元件采购',
            rule: 'notRawComponent',
            params: {
              rawWords: ['dram', 'ddr4', 'ddr5', 'lpddr', 'gddr', 'nand flash', 'flash ic'],
              moduleWords: ['rdimm', 'lrdimm', 'dimm', 'memory module', 'server memory'],
            },
          },
          { id: 'G7', label: '有生产属性', manual: true },
        ],
        dimensions: [
          { key: 'levelMatch', label: '层级匹配（模组 vs 颗粒）', max: 25, rule: 'levelMatch', params: {
            moduleWords: ['rdimm', 'lrdimm', 'dimm', 'memory module', 'server memory', 'ecc reg'],
            componentWords: ['dram', 'ddr4', 'ddr5', 'lpddr', 'gddr', 'nand', 'chip', 'ic'],
          } },
          { key: 'categoryStrength', label: '采购对味强度', max: 20, rule: 'categoryStrength' },
          { key: 'scaleActivity', label: '规模与活跃度', max: 20, rule: 'scaleActivity' },
          { key: 'entityNature', label: '主体性质', max: 15, rule: 'entityNature' },
          { key: 'supplierStructure', label: '供应商结构', max: 10, rule: 'supplierStructure' },
          { key: 'reachability', label: '数据可及性', max: 10, rule: 'reachability' },
        ],
      },
    },

    // =====================================================================
    // 线 C：eMMC 芯片（元件级 BGA）
    // 与上面两条线的根本差别：**客户是模组厂/方案商，不是终端品牌**
    //   - G6 换成"非整机厂"：买含 eMMC 整机/板卡的公司不是客户（它不直接买颗粒）
    //   - 权重转向：采购对味强度最高（40），因为元件级生意靠精准型号匹配
    //   - 不需要"层级匹配"（本身就是元件级），改为"方案商属性"
    // =====================================================================
    'eMMC': {
      label: 'eMMC 芯片',
      level: '元件级',
      codeWhitelist: {
        include: ['85423200', '85423202', '85235111', '85235199', '85235119'],
        exclude: ['9901'],
      },
      categoryWords: ['emmc', 'e.mmc', 'e-mmc', 'emcp', 'emcc', 'embedded flash'],
      scorecard: {
        // eMMC 的 A 线比另两条低 5 分：元件级生意靠型号精准匹配，总分门槛相应下调
        tierThresholds: { A: 70, B: 60, C: 45 },
        doubleGate: [
          { key: 'categoryStrength', label: '品类匹配度', min: 27 },
          { key: 'entityNature', label: '角色可信度', min: 12 },
        ],
        gates: [
          { id: 'G1', label: '主体可识别', rule: 'namedEntity' },
          { id: 'G2', label: '品类对味', rule: 'categoryMatch', unknownPolicy: 'require_evidence' },
          { id: 'G3', label: '编码在目标码族白名单内', rule: 'codeWhitelist', unknownPolicy: 'require_evidence' },
          { id: 'G4', label: '非同行/原厂', rule: 'notPeer' },
          { id: 'G5', label: '非投资/物流/地产/档口', rule: 'notNonBusiness' },
          // G6 换成"非整机厂"：买含 eMMC 整机的公司，eMMC 只是它 BOM 里一颗料
          {
            id: 'G6',
            label: '非整机厂（只买含 eMMC 整机）',
            rule: 'notRawComponent',
            params: {
              rawWords: ['smartphone', 'mobile phone', 'tablet', 'set top box', 'stb', 'router',
                '整机', '手机', '机顶盒', '路由'],
              moduleWords: ['emmc', 'e.mmc', 'emcp', 'embedded flash', 'bga', 'chip', 'ic', '颗粒'],
            },
          },
          { id: 'G7', label: '有生产属性', manual: true },
        ],
        dimensions: [
          { key: 'categoryStrength', label: '型号对味强度', max: 40, rule: 'categoryStrength' },
          { key: 'scaleActivity', label: '规模与活跃度', max: 20, rule: 'scaleActivity' },
          { key: 'entityNature', label: '主体性质', max: 15, rule: 'entityNature' },
          { key: 'supplierStructure', label: '供应商结构', max: 15, rule: 'supplierStructure' },
          { key: 'reachability', label: '数据可及性', max: 10, rule: 'reachability' },
        ],
      },
    },
  },

  // 所有产品线共用
  dictionaries: {
    // 同行/原厂：存储颗粒与模组原厂、同级品牌，进口量再大也不是客户。
    // 注意：这条表偏"存储"品类；换到完全不同的品类需要按产品线覆盖。
    peerWords: [
      'micron', 'samsung', 'sk hynix', 'hynix', 'kioxia', 'toshiba', 'western digital',
      'sandisk', 'longsys', 'biwin', 'winbond', 'macronix', 'gigadevice', 'ymtc',
      'seagate', 'intel', 'kingston', 'transcend', 'crucial', 'adata', 'lexar',
      '美光', '三星', '海力士', '铠侠', '东芝', '西部数据', '闪迪', '长江存储', '金士顿', '威刚',
    ],
    // 非生产主体：投资/物流/地产/档口，这一层几乎与品类无关，可全产品线共用
    //
    // 「import export」必须收进来：2026-12-17 实测，越南市场里
    // MINH DUC TECHNOLOGY IMPORT EXPORT、THT VIETNAM IMPORT EXPORT
    // 这类公司名不含 trading/trade，只写 IMPORT EXPORT，会被漏判。
    // 越南语 tương tự：xuất nhập khẩu（进出口）、thương mại（贸易）。
    nonBusinessWords: [
      'invest', 'investment', 'capital', 'real estate', 'logistics', 'freight',
      'shipping', 'courier', 'trading', 'trade', 'impex', 'supply chain',
      'import export', 'import-export', 'importexport', 'export import',
      '投资', '地产', '置业', '物流', '货代', '报关', '快递', '贸易', '商贸', '进出口', '供应链',
      // 越南语要同时收带声调与不带声调两种写法：海关数据的公司名经常是无调形式
      'xuất nhập khẩu', 'xuat nhap khau', 'thương mại', 'thuong mai',
      'xuất khẩu', 'xuat khau', 'nhập khẩu', 'nhap khau',
    ],
    softwareWords: [
      'contains software', 'authorization', 'licence', 'license', 'windows iot',
      'fpga tool', 'software usb',
    ],
  },

  /**
   * 各国主流社交通道。键是国家名（与 account.country 同一套写法），值是通道 key。
   *
   * 为什么需要这张表：社交通道的价值不是绝对的，是相对的。同一个 Zalo 在越南是
   * 主流、在印尼基本没人用；WhatsApp 反过来。原来所有社交通道一律按固定价值算，
   * 等于默认「WhatsApp 比 Zalo 高一档」，这在越南数据上是反的。
   *
   * 标准通道取 STANDARD_SOCIAL_VALUE（0.7），非标准通道保持各自基准值（0.55 / 0.5）。
   * 表里没有的国家不设标准，全部按基准值算，不做猜测。
   *
   * 这张表可以改，改了不影响分层：分层只看「能发信的人数」与「能触达的人数」两个
   * 计数，这两个数不随通道价值变化。它只影响联系人可信度分与面板上的通道排序。
   */
  socialStandards: {
    越南: 'zalo',
    印尼: 'whatsapp',
    马来西亚: 'whatsapp',
    菲律宾: 'whatsapp',
    新加坡: 'whatsapp',
    印度: 'whatsapp',
    阿联酋: 'whatsapp',
    沙特阿拉伯: 'whatsapp',
    泰国: 'line',
    日本: 'line',
    台湾: 'line',
    韩国: 'kakao',
    中国: 'wechat',
    香港: 'wechat',
  },

  /**
   * 岗位词典与找人的优先序列。
   *
   * 为什么在配置里而不在模型里：词表是口径，换市场就会变（越南语职称、越南本地公司
   * 对一把手的叫法都和英文不一样），口径不该编译进引擎。model.js 是纯函数模块，
   * 不 import 配置，所以它自己保留一份同样的内置缺省 DEFAULT_ROLE_POLICY，
   * 两边内容必须逐字一致，靠测试对账。删词要两边一起删：只删一边不会报错，
   * 只会让同一份数据在走配置的路径和不走配置的路径上判出不同标签。
   *
   * 两个字段的分工：
   * - seniority 是职级，只影响置信度，不产生职能标签。
   * - functionWords 是职能，一个人可以同时命中多类，全部保留；键的先后只影响
   *   依据文案的排列，不影响标签是否成立。
   *
   * rolePriority 是「先联系谁」的序列，按主体性质分五条，越靠前越先联系。
   * 五条含的标签完全相同，只是排法不同：
   * - terminal  终端客户（自己有生产、自己会用）：先找拍板的人。预算与产线规划卡在
   *             那里，采购经办只是执行；技术把关排第三，进厂要过参数与认证；
   *             使用部门只提需求；前台窗口最后。
   * - channel_a 一级渠道/授权代理：采购经办既选型又议价，谈的都是他的事；老板
   *             通常不管具体型号，排第二；技术上要对原厂和下级同时负责（兼容、
   *             售后），排第三；门店销售反馈在这类公司不挡事。
   * - channel_b 分销零售：卖什么由门店与销售反馈决定，采购按反馈下单，所以使用
   *             部门排在老板前面；没有产线，技术判断不参与决策。
   * - trader    贸易商：多为十几个人的小公司，报价往往老板一句话定，先找老板比先
   *             找跟单采购快；转手买卖没有技术把关，也没有门店销售。
   * - unknown   判不出主体性质时与终端同序。漏掉拍板人的代价比多问一句大，所以按
   *             「直接买家」假设排。
   *
   * 产品线级覆盖（productLines[line].rolePolicy）这一轮不做：现在没有产品线的
   * 词表需求差异，先留顶层一份。
   */
  rolePolicy: {
    seniority: {
      owner: { words: ['owner', 'proprietor', 'president', 'ceo', 'chief executive', 'chairman', 'founder', 'managing director', 'general director', 'general manager', 'tổng giám đốc', 'giám đốc', '总经理', '老板', '董事', '总裁', '法人'], weight: 1 },
      head: { words: ['vice president', 'vp', 'director', 'head of', 'chief', 'md', 'gm', 'deputy general manager', 'phó tổng giám đốc', 'phó giám đốc', '副总', '总监'], weight: 0.85 },
      manager: { words: ['manager', 'supervisor', 'lead', 'trưởng phòng', 'trưởng bộ phận', '经理', '主管', '组长'], weight: 0.6 },
      staff: { words: ['executive', 'officer', 'specialist', 'coordinator', 'assistant', 'engineer', 'buyer', 'nhân viên', 'chuyên viên', '专员', '工程师', '助理'], weight: 0.4 },
    },
    functionWords: {
      decision: ['owner', 'proprietor', 'president', 'ceo', 'chief executive', 'chairman', 'founder',
        'managing director', 'general director', 'general manager', 'tổng giám đốc', 'giám đốc',
        '总经理', '老板', '董事', '总裁', '法人'],
      purchasing: ['purchas', 'procure', 'buyer', 'buying', 'sourcing', 'supply chain', 'category manager',
        'import manager', 'mua hàng', 'thu mua', 'cung ứng', '采购', '买手', '供应链', '寻源'],
      technical: ['engineer', 'engineering', 'technical', 'technology', 'quality', 'q&a', 'qc', 'qa',
        'r&d', 'rd ', 'product', 'technologist', 'production', 'plant', 'kỹ thuật', 'chất lượng',
        '工程', '技术', '品质', '研发', '生产', '品控'],
      user_dept: ['sales manager', 'sales director', 'business development', 'project manager',
        'export manager', '业务', '项目', '销售'],
      company_window: ['assistant', 'secretary', 'receptionist', 'admin', 'office manager', 'front desk',
        'clerk', 'thư ký', '助理', '秘书', '前台', '文员'],
    },
    rolePriority: {
      terminal: ['decision', 'purchasing', 'technical', 'user_dept', 'company_window'],
      channel_a: ['purchasing', 'decision', 'technical', 'user_dept', 'company_window'],
      channel_b: ['purchasing', 'user_dept', 'decision', 'technical', 'company_window'],
      trader: ['decision', 'purchasing', 'user_dept', 'technical', 'company_window'],
      unknown: ['decision', 'purchasing', 'technical', 'user_dept', 'company_window'],
    },
  },

  /**
   * 各国城市表，用于从官网正文回填 account.city。
   *
   * 匹配在去声调之后的文本上做，所以 aliases 一律写小写无调形式；带调写法由
   * foldVietnamese 归一后自然命中，不必重复列。
   *
   * 为什么不写全部 63 个越南省市：这张表只用于「官网正文里能不能认出一座城市」，
   * 认出来才写，认不出留空。写错的代价比留空大，所以只收工业区与直辖市这批
   * 电子类进口商实际会落的城市。
   */
  geo: {
    越南: [
      { city: '胡志明市', aliases: ['ho chi minh', 'hcm', 'tp.hcm', 'tphcm', 'sai gon', 'saigon', 'thu duc'] },
      { city: '河内市', aliases: ['ha noi', 'hanoi', 'ha noi city'] },
      { city: '海防市', aliases: ['hai phong', 'haiphong'] },
      { city: '岘港市', aliases: ['da nang', 'danang'] },
      { city: '芹苴市', aliases: ['can tho', 'cantho'] },
      { city: '顺化市', aliases: ['hue', 'thua thien hue'] },
      { city: '平阳省', aliases: ['binh duong', 'thu dau mot', 'di an', 'thuan an'] },
      { city: '同奈省', aliases: ['dong nai', 'bien hoa', 'long thanh', 'nhoi trang'] },
      { city: '巴地头顿省', aliases: ['ba ria', 'vung tau', 'ba ria vung tau'] },
      { city: '北宁省', aliases: ['bac ninh', 'tu son', 'que vo', 'yen phong'] },
      { city: '北江省', aliases: ['bac giang', 'hiep hoa', 'yen dung'] },
      { city: '海阳省', aliases: ['hai duong', 'chi linh', 'cam giang'] },
      { city: '兴安省', aliases: ['hung yen', 'van lam', 'my hao'] },
      { city: '永福省', aliases: ['vinh phuc', 'vinh yen', 'binh xuyen'] },
      { city: '太原省', aliases: ['thai nguyen', 'song cong', 'pho yen'] },
      { city: '富寿省', aliases: ['phu tho', 'viet tri'] },
      { city: '河南省', aliases: ['ha nam', 'dong van', 'duy tien'] },
      { city: '南定省', aliases: ['nam dinh'] },
      { city: '太平省', aliases: ['thai binh'] },
      { city: '清化省', aliases: ['thanh hoa', 'sam son'] },
      { city: '义安省', aliases: ['nghe an', 'vinh', 'cua lo'] },
      { city: '河静省', aliases: ['ha tinh', 'ky anh', 'vung ang'] },
      { city: '广宁省', aliases: ['quang ninh', 'ha long', 'cam pha', 'dong trieu'] },
      { city: '广南省', aliases: ['quang nam', 'tam ky', 'chu lai'] },
      { city: '广义省', aliases: ['quang ngai', 'dung quat'] },
      { city: '平定省', aliases: ['binh dinh', 'quy nhon'] },
      { city: '庆和省', aliases: ['khanh hoa', 'nha trang'] },
      { city: '林同省', aliases: ['lam dong', 'da lat'] },
      { city: '隆安省', aliases: ['long an', 'tan an', 'ben luc', 'duc hoa'] },
      { city: '前江省', aliases: ['tien giang', 'my tho'] },
      { city: '永隆省', aliases: ['vinh long'] },
      { city: '安江省', aliases: ['an giang', 'long xuyen'] },
      { city: '坚江省', aliases: ['kien giang', 'rach gia'] },
      { city: '西宁省', aliases: ['tay ninh', 'trang bang'] },
    ],
  },

  staleness: { S1: 2, S2: 2, S3: 2, S4: 5, S5: 3, S6: 3 },

  scoring: {
    // 全局兜底阈值。每条产品线用自己的 tierThresholds，这里只在该线没配时生效。
    tierThresholds: { A: 75, B: 60, C: 45 },
    confidenceFloor: 40,
  },

  // 管理目标：只告警，不阻断
  targets: {
    personalEmailRatio: 0.3,
    hardBounceRate: 0.015,
    replyRate: 0.015,
  },

  // 外部集成：本期全部预留，未配置时不启用
  integrations: {
    huisi: { mode: 'export', enabled: false },
    enrichment: { provider: 'none', enabled: false },
    verifier: { provider: 'local', enabled: false },
    marketingPool: { enabled: false, endpoint: '' },
    sendResult: { mode: 'none', enabled: false, endpoint: '' },
  },
}

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/**
 * 深合并并**深拷贝**。
 *
 * 必须拷贝：早先的实现用 `{ ...base }` 浅拷贝，结果 out.productLines 与
 * DEFAULT_CONFIG.productLines 是同一个引用——保存评分卡时就地改掉了模块级默认值，
 * 同一进程里后续所有 resolveConfig({}) 都会拿到被污染的默认配置。
 * 测试里表现为"改 RDIMM 的阈值，SSD 的阈值也跟着变"。
 */
function clone(value) {
  if (Array.isArray(value)) return value.map(clone)
  if (isObj(value)) {
    const out = {}
    for (const [key, item] of Object.entries(value)) out[key] = clone(item)
    return out
  }
  return value
}

function deepMerge(base, patch) {
  if (!isObj(base) || !isObj(patch)) return patch === undefined ? clone(base) : clone(patch)
  const out = {}
  // 先把 base 完整拷一份，再叠加 patch：这样没被 patch 覆盖的深层节点也是独立副本
  for (const [key, value] of Object.entries(base)) out[key] = clone(value)
  for (const [key, value] of Object.entries(patch)) {
    out[key] = isObj(value) && isObj(base[key]) ? deepMerge(base[key], value) : clone(value)
  }
  return out
}

export function resolveConfig(raw) {
  return deepMerge(DEFAULT_CONFIG, raw || {})
}

/** 某条产品线的采集/匹配词典（白名单、品类词、软件载体词）。 */
export function lineDictionaries(config, lineKey) {
  const key = lineKey || config.activeProductLine
  const line = config.productLines?.[key] || {}
  return {
    categoryWords: line.categoryWords || [],
    codeWhitelist: line.codeWhitelist || { include: [], exclude: [] },
    softwareWords: [
      ...(config.dictionaries?.softwareWords || []),
      ...(line.descriptionExcludeWords || []),
    ],
    peerWords: line.peerWords || config.dictionaries?.peerWords || [],
    nonBusinessWords: line.nonBusinessWords || config.dictionaries?.nonBusinessWords || [],
  }
}

/** 某条产品线的评分卡。缺模板时返回 null，由调用方给出明确错误。 */
export function lineScorecard(config, lineKey) {
  const key = lineKey || config.activeProductLine
  return config.productLines?.[key]?.scorecard || null
}

/**
 * 打分实际用哪份词典：已发布版本里存了词表快照就用它，否则退回 config。
 *
 * 为什么要这一层：词典和权重一样会改分层，账户上的分数只记了 profileVersionId，
 * 「G2 没过」这件事必须能回溯到当时用的词表。没有快照时退回 config 是兼容期
 * 兜底，与 resolveScorecard 同一条思路，否则所有还没发布过词典版本的库立刻
 * 拿不到词表。
 *
 * 返回深拷贝：调用方可能把词表交给打分引擎，谁哪天在返回的对象上就地补一项，
 * 改的就是已发布版本的存档本身。拷一次的成本比追溯失效低。
 *
 * 只有「是对象且不为 null」的快照才算数：老版本记录没有这个字段，写成 null 或
 * 被别的流程写坏成字符串，都按没有快照处理，退回 config 而不是抛错。
 */
export function resolveLineDictionaries(state, config, lineKey) {
  const snapshot = publishedVersionOf(state, lineKey)?.dictionaries
  if (snapshot !== null && typeof snapshot === 'object' && !Array.isArray(snapshot)) {
    return clone(snapshot)
  }
  return lineDictionaries(config, lineKey)
}

/**
 * 校验一份评分卡改动：维度满分 + 阈值 + 门槛 unknown 策略。
 * 返回错误清单（空 = 通过）和归一化后的值。
 *
 * 为什么强制满分合计 100：不同产品线的总分不同会让 A/B 池之间不可比。
 * 如果你确实想要不同满分，改这条规则同时也要改界面上的"分数/满分"显示口径。
 *
 * 门槛部分只允许改 unknownPolicy，这不是保守，是分界：换 rule 或换 params
 * 等于换这条产品线在判什么，属于产品逻辑，改它要动配置文件和测试，不该让
 * 一个界面下拉框顺手改掉。所以这里按 id 匹配模板，只合入策略一个字段。
 */
export function validateScorecardPatch(template, patch = {}) {
  const errors = []
  const dims = template?.dimensions || []
  if (dims.length === 0) return { errors: ['这条产品线没有评分维度，无法编辑'], nextMax: {}, tierThresholds: {} }

  const nextMax = {}
  for (const dim of dims) {
    const raw = patch.weights?.[dim.key]
    const value = raw === undefined ? dim.max : Number(raw)
    if (!Number.isFinite(value) || value < 0) {
      errors.push(`「${dim.label}」的满分必须是非负数字`)
      nextMax[dim.key] = dim.max
    } else if (!Number.isInteger(value)) {
      errors.push(`「${dim.label}」的满分必须是整数`)
      nextMax[dim.key] = dim.max
    } else {
      nextMax[dim.key] = value
    }
  }

  const sum = dims.reduce((s, d) => s + (nextMax[d.key] ?? 0), 0)
  if (sum !== 100) errors.push(`维度满分合计必须为 100，当前 ${sum}`)

  const baseA = template.tierThresholds?.A ?? 75
  const baseB = template.tierThresholds?.B ?? 60
  const baseC = template.tierThresholds?.C ?? 45
  const A = patch.tierThresholds?.A === undefined ? baseA : Number(patch.tierThresholds.A)
  const B = patch.tierThresholds?.B === undefined ? baseB : Number(patch.tierThresholds.B)
  const C = patch.tierThresholds?.C === undefined ? baseC : Number(patch.tierThresholds.C)
  if (!Number.isFinite(A) || !Number.isFinite(B) || !Number.isFinite(C)) {
    errors.push('阈值必须是数字')
  } else {
    // 四层要求严格递减：A > B > C > 0
    if (B >= A) errors.push(`A 阈值（${A}）必须大于 B 阈值（${B}）`)
    if (C >= B) errors.push(`B 阈值（${B}）必须大于 C 阈值（${C}）`)
    if (C < 0) errors.push('C 阈值不能小于 0')
    if (A > 100) errors.push('A 阈值不能大于 100')
  }

  return { errors, nextMax, tierThresholds: { A, B, C }, sum, nextGates: patchGates(template, patch, errors) }
}

/**
 * 门槛 unknown 策略的合入。
 *
 * patch.gates 是「门槛 id → 策略」的映射，形状与 weights 一致。写法上用映射
 * 而不是数组：数组要靠顺序对齐，界面少发一个元素就会把策略错配到下一道门槛上。
 *
 * 传 null 或空串表示「撤掉显式设置」，回到引擎缺省。这条要留着：把 G2 从
 * require_evidence 改回默认，除了删配置没有第二种表达。
 */
function patchGates(template, patch, errors) {
  const gates = Array.isArray(template?.gates) ? template.gates : []
  const byId = new Map(gates.map((g) => [g.id, g]))
  const next = {}
  const requested = patch.gates
  if (requested === undefined || requested === null) return next
  if (typeof requested !== 'object' || Array.isArray(requested)) {
    errors.push('门槛策略必须是「门槛 id → 策略」的映射')
    return next
  }
  for (const [id, raw] of Object.entries(requested)) {
    const gate = byId.get(id)
    if (!gate) {
      errors.push(`没有编号为「${id}」的门槛`)
      continue
    }
    const value = raw === null || raw === '' ? null : String(raw)
    if (value !== null && !UNKNOWN_POLICIES.has(value)) {
      errors.push(`门槛「${gate.label || id}」的策略只能是 ${[...UNKNOWN_POLICIES].join(' 或 ')}`)
      continue
    }
    // 没变的一律放过：界面可能整张表都发上来，把「本来就对」的行报成错误
    // 会让每一次保存都失败。
    const current = gate.unknownPolicy ?? null
    if (value === current) continue
    if (!gateSupportsUnknownPolicy(gate)) {
      // 这条门槛不会返回 unknown，或者它的 unknown 不走这条策略（人工门槛）。
      // 收下它等于让界面显示一个「配了也没用」的值，所以直接拒，并说清原因。
      errors.push(
        `门槛「${gate.label || id}」的判定不会落到 unknown，策略对它没有作用，不能设置`,
      )
      continue
    }
    next[id] = value
  }
  return next
}

/** 用改动生成一份候选评分卡（不落盘，用于预览与保存）。 */
export function buildPatchedScorecard(template, patch = {}) {
  const { errors, nextMax, tierThresholds, nextGates } = validateScorecardPatch(template, patch)
  if (errors.length > 0) return { errors }
  const dimensions = template.dimensions.map((d) => ({ ...d, max: nextMax[d.key] }))
  const gates = (template.gates || []).map((g) => {
    if (!(g.id in nextGates)) return g
    // 只换策略，rule 与 params 原样带过去：params 属于「这条门槛判什么」，
    // 不在可编辑范围内，被界面覆盖掉就是产品逻辑被悄悄改了。
    const merged = { ...g }
    if (nextGates[g.id] === null) delete merged.unknownPolicy
    else merged.unknownPolicy = nextGates[g.id]
    return merged
  })
  return { errors: [], template: { ...template, dimensions, tierThresholds, gates } }
}

// 允许通过 patch 改的五个键。列表之外的键一律报错：要么是打错了（拼错的键
// 静默忽略，保存看似成功而实际什么都没改），要么是改到了不该改的东西。
const EDITABLE_DICTIONARY_KEYS = ['categoryWords', 'codeWhitelist', 'softwareWords', 'peerWords', 'nonBusinessWords']

// 词表里的空值、重复项、首尾空白都在这一步清掉。
//
// 为什么要去重：categoryWords 用来在描述里找品类词，重复项不影响判定，但会
// 让「这个词表有几条」这个数失真，改没改过也看不出来。保留首次出现的顺序，
// 因为顺序对外可见，重排会让两份内容相同的词表比较起来不相等。
//
// 空串直接丢，不报错：从表格里粘过来的词表常带空行，那是粘贴残留，不是用户
// 想加一个空词。只有本来就该拦的（整个列表清空）在调用处单独报错。
function normalizeWordList(value, label, errors) {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    errors.push(`「${label}」必须是字符串数组`)
    return undefined
  }
  const out = []
  const seen = new Set()
  for (const item of value) {
    if (typeof item !== 'string') {
      errors.push(`「${label}」里有非字符串项，只能改字符串`)
      return undefined
    }
    const word = item.trim()
    if (word === '') continue
    if (seen.has(word)) continue
    seen.add(word)
    out.push(word)
  }
  return out
}

// 编码表：结构问题报错，脏值只报 warning。
//
// 台账里实际出现过带后缀、位数不对的编码（比如 9901、85235111-1）。硬拒会让
// 一次带着历史脏值的保存整体失败，用户只能先去别的工具里改数据才能保存词表；
// 而这类值真正的影响是「这个码永远匹配不上」，属于该提示不该拦的事。
function normalizeCodeList(value, label, warnings, errors) {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    errors.push(`「${label}」必须是字符串数组`)
    return undefined
  }
  const out = []
  const seen = new Set()
  for (const item of value) {
    if (typeof item !== 'string') {
      errors.push(`「${label}」里有非字符串项，只能改字符串`)
      return undefined
    }
    const code = item.trim()
    if (code === '') continue
    if (seen.has(code)) continue
    seen.add(code)
    out.push(code)
    if (!/^\d{8}$/.test(code)) {
      warnings.push(`「${label}」里的 ${code} 不是 8 位数字编码，海关编码按 8 位比对，它不会命中`)
    }
  }
  return out
}

/**
 * 校验一份词典改动，返回 { errors, warnings, next }。
 *
 * next 里只放 patch 提到并归一化后的键，调用方按它覆盖当前值，没提到的键保持原值。
 *
 * 为什么空词表要分情况：categoryWords 清空后 G2（品类对味）对全部账户返回
 * unknown，codeWhitelist.include 清空后 G3（编码在白名单内）同样如此，整条线
 * 的账户会一次性全部降级成「证据不足」。这不是「暂时没填」，是把判定关掉了，
 * 所以按错误拦下。其余三项清空只影响拦截与剔除，允许。
 */
export function validateDictionariesPatch(current, patch = {}) {
  const errors = []
  const warnings = []
  const next = {}

  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    errors.push('词典改动必须是对象')
    return { errors, warnings, next }
  }

  const unknown = Object.keys(patch).filter((key) => !EDITABLE_DICTIONARY_KEYS.includes(key))
  for (const key of unknown) errors.push(`不能通过这里改「${key}」，可改的只有 ${EDITABLE_DICTIONARY_KEYS.join(' / ')}`)

  const source = current || {}
  const words = {
    categoryWords: '品类词',
    softwareWords: '软件载体词',
    peerWords: '同行/原厂词',
    nonBusinessWords: '非生产主体词',
  }
  for (const [key, label] of Object.entries(words)) {
    const value = normalizeWordList(patch[key], label, errors)
    if (value === undefined) continue
    if (key === 'categoryWords' && value.length === 0) {
      // 空品类词表等于关掉 G2，见上面的说明。
      errors.push('品类词不能清空：清空后 G2（品类对味）对全部账户都判定为证据不足')
      continue
    }
    next[key] = value
  }

  if (patch.codeWhitelist !== undefined) {
    const raw = patch.codeWhitelist
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      errors.push('编码白名单必须是 { include, exclude } 形状')
    } else {
      const currentList = source.codeWhitelist || {}
      const include = normalizeCodeList(raw.include, '白名单 include', warnings, errors)
      const exclude = normalizeCodeList(raw.exclude, '白名单 exclude', warnings, errors)
      const merged = {
        include: include === undefined ? (Array.isArray(currentList.include) ? [...currentList.include] : []) : include,
        exclude: exclude === undefined ? (Array.isArray(currentList.exclude) ? [...currentList.exclude] : []) : exclude,
      }
      if (merged.include.length === 0) {
        errors.push('白名单 include 不能清空：清空后 G3（编码在白名单内）对全部账户都判定为证据不足')
      } else {
        next.codeWhitelist = merged
      }
    }
  }

  return { errors, warnings, next }
}

/**
 * 用改动生成一份候选词典（不落盘，用于预览与保存）。
 *
 * 有错误时只返回 { errors, warnings }，不返回一份「部分合入」的词典：半成品
 * 被当成下一次的 current 用，错误那几项会被悄悄丢掉，看不出是没改还是改漏了。
 */
export function buildPatchedDictionaries(current, patch = {}) {
  const { errors, warnings, next } = validateDictionariesPatch(current, patch)
  if (errors.length > 0) return { errors, warnings }
  const source = current || {}
  // 没被 patch 提到的键也拷一份再给出去：直接把 current 里的数组交回去，
  // 调用方在后面追加一个词，改的就是当前生效的那份词表，保存动作还没发生。
  const dictionaries = {
    categoryWords: clone('categoryWords' in next ? next.categoryWords : (source.categoryWords || [])),
    codeWhitelist: clone('codeWhitelist' in next ? next.codeWhitelist : {
      include: source.codeWhitelist?.include || [],
      exclude: source.codeWhitelist?.exclude || [],
    }),
    softwareWords: clone('softwareWords' in next ? next.softwareWords : (source.softwareWords || [])),
    peerWords: clone('peerWords' in next ? next.peerWords : (source.peerWords || [])),
    nonBusinessWords: clone('nonBusinessWords' in next ? next.nonBusinessWords : (source.nonBusinessWords || [])),
  }
  return { errors: [], warnings, dictionaries }
}
