// 插件配置默认值。分四层：
// - productLines[line].scorecard：**评分卡是数据**，换产品线就换评分卡，引擎不动
// - productLines[line] 的词典/白名单：采集与匹配口径，也按产品线走
// - dictionaries：所有产品线共用的词表（同行、非生产主体）
// - targets：管理目标，只告警不阻断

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
 * 校验一份评分卡改动：维度满分 + 阈值。
 * 返回错误清单（空 = 通过）和归一化后的值。
 *
 * 为什么强制满分合计 100：不同产品线的总分不同会让 A/B 池之间不可比。
 * 如果你确实想要不同满分，改这条规则同时也要改界面上的"分数/满分"显示口径。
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

  return { errors, nextMax, tierThresholds: { A, B, C }, sum }
}

/** 用改动生成一份候选评分卡（不落盘，用于预览与保存）。 */
export function buildPatchedScorecard(template, patch = {}) {
  const { errors, nextMax, tierThresholds } = validateScorecardPatch(template, patch)
  if (errors.length > 0) return { errors }
  const dimensions = template.dimensions.map((d) => ({ ...d, max: nextMax[d.key] }))
  return { errors: [], template: { ...template, dimensions, tierThresholds } }
}
