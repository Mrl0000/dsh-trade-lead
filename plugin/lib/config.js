// 插件配置默认值。分四层：
// - productLines[line].scorecard：**评分卡是数据**，换产品线就换评分卡，引擎不动
// - productLines[line] 的词典/白名单：采集与匹配口径，也按产品线走
// - dictionaries：所有产品线共用的词表（同行、非生产主体）
// - targets：管理目标，只告警不阻断

// 门槛的 unknownPolicy 取值范围与「哪道门槛配了才有用」的判断都在打分引擎里，
// 从那里取而不是在这里再抄一份常量：抄一份的结果是两边慢慢不一致，
// 界面上能选的值和引擎实际认的值就会对不上。
import { UNKNOWN_POLICIES, gateSupportsUnknownPolicy } from './scoring.js'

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
