// 画像版本管理：评分卡的历史存档，以及「这一分用的是哪份卡」的解析。
//
// 为什么需要版本：权重、阈值、门槛都是可改的配置数据，改一次配置文件，
// 下次重算就把全库账户的分数一起改掉。事后看到某账户 79 分，无法回答它是
// 按哪版权重算出来的，也无法用同一份卡复现同一结果。版本记录把评分卡在
// 某个时刻的完整样子单独存档，分数只引用档案 id，改权重不再覆盖历史。
//
// 为什么版本快照不复制到账户上：一份版本会被同一条产品线的所有账户引用，
// 复制到每个账户意味着改一次权重就要写遍全库，存储量随账户数线性增长；
// 而且同一版版本在库里会有成千上万份内容相同的副本，任何一份不一致都无法
// 判断哪个才是当时用的。账户上只存 profileVersionId，权重只有一处定义。
//
// 本模块只做纯数据变换：不读写文件、不发请求、不 import 任何模块。
// 什么时候读 state、什么时候写回，由 service 层决定。

// 本版权重口径的标识。口径指分数的算法含义，不是权重数值：
// 「门槛三态（过/不过/不知道）+ 描述归一」之后，同样的记录算出来的分数
// 含义已经变了，所以换一个新的口径标识，把口径前后算出的分数分开。
// scoring-3 是置信度口径变更（按 claim 取最强证据、按独立来源去重、字段覆盖计权），
// 与 scoring-2 分数含义不同。
// 只改权重、改阈值不动这个值，那种差异由 profileVersionId 区分。
export const ENGINE_VERSION = 'scoring-3'

// draft 可改可弃；published 正在给新分数使用；retired 是退场的历史档案。
export const VERSION_STATUSES = ['draft', 'published', 'retired']

const LEGACY_NOTE = '从 config.productLines 迁移的初版'

const isObj = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const listOf = (versions) => (Array.isArray(versions) ? versions : [])

// JSON 往返而不是结构化克隆：版本记录最终要写进 state.json，
// 只有 JSON 能表达的值才存得住。undefined、函数这类值在落盘时本来就会消失，
// 提前在这一步丢掉，快照和磁盘上的内容才一致。
//
// 必须深拷贝：快照如果和别处共用引用，谁就地改一下卡（比如保存权重时复用
// 了同一个对象），版本记录里存的那份也跟着变，档案就成了「现在这份」，
// 事后拿它对账对不回去。
export function snapshotScorecard(scorecard) {
  if (scorecard === undefined || scorecard === null) return null
  return JSON.parse(JSON.stringify(scorecard))
}

// 词典快照，口径与评分卡快照一致：JSON 往返、深拷贝。
//
// 为什么要存词典：categoryWords 决定 G2，codeWhitelist 决定 G3，改一次词表，
// 下次重算就把全库账户的分层一起改掉。事后看到某账户 G2 没过，必须能答出
// 「当时用的是哪份词表」，否则分数和权重一样说不清。
//
// 为什么不并进 scorecard：词典不属于评分卡。scorecard 是打分引擎的输入契约
// （门槛、维度、阈值），词典是采集与匹配口径，两者改动的原因不同；混在一起
// 之后，只调了词表也会看起来像换了整张卡。
export function snapshotDictionaries(dicts) {
  if (dicts === undefined || dicts === null) return null
  return JSON.parse(JSON.stringify(dicts))
}

// 造一条版本记录。`at` 缺省为 null 时字段就写 null，不拿当前时间充当：
// 调用方没给时间戳，说明它不知道这一刻是什么时候，模块自己编一个会让
// 「迁移发生的时间」和「版本产生的时间」混成一件事。
//
// dictionaries 与 scorecard 同级，不塞进 scorecard：见 snapshotDictionaries。
// 老版本记录没有这个字段，读出来是 undefined，读侧一律按「没有快照」处理，
// 退回 config 里的词表，不因为缺字段报错。
export function makeVersion({
  lineKey,
  seq,
  scorecard,
  dictionaries,
  status = 'draft',
  note = '',
  origin = 'created',
  at = null,
} = {}) {
  if (!VERSION_STATUSES.includes(status)) {
    throw new Error(`版本状态不合法：${status}，只允许 ${VERSION_STATUSES.join(' / ')}`)
  }
  return {
    id: `${lineKey}-v${seq}`,
    seq,
    status,
    scorecard: snapshotScorecard(scorecard),
    // 调用方没传词表时写 null。null 与老版本记录的「字段不存在」在读侧同义：
    // 都表示这一版没有存词表，一律退回 config 里的词表。
    dictionaries: snapshotDictionaries(dictionaries),
    origin,
    note,
    createdAt: at,
    publishedAt: status === 'published' ? at : null,
    retiredAt: null,
    // 被哪一版替换掉。手工退休时保持 null，与「被新版顶掉」区分开。
    supersededBy: null,
  }
}

// 取序号。null、''、布尔、数组都算脏：`Number(null)` 是 0、`Number('')` 是 0、
// `Number(true)` 是 1，直接 Number() 会把它们当成合法序号，于是脏数据反而参与
// 排序和自增。只有数字和数字字符串算数。
const seqOf = (version) => {
  const raw = version?.seq
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw === 'string' && raw.trim() !== '') {
    const value = Number(raw)
    return Number.isFinite(value) ? value : null
  }
  return null
}

// 下一个可用序号。版本记录是手写和迁移混着来的，脏数据不该把序号顶到 NaN 上，
// 否则新版本 id 就成了 `xxx-vNaN`。
export function nextSeq(versions) {
  let max = 0
  for (const version of listOf(versions)) {
    const seq = seqOf(version)
    if (seq === null) continue
    if (seq > max) max = seq
  }
  return max + 1
}

// 当前生效版本。出现两条 published 时直接抛错而不是取第一条：
// 数据已经坏了，静默选一个会让「哪个版本在生效」随数组顺序变化，
// 同一份 state 在不同进程里算出不同的分数。
export function publishedOf(versions) {
  const published = listOf(versions).filter((version) => version?.status === 'published')
  if (published.length === 0) return null
  if (published.length > 1) {
    throw new Error(`同一产品线出现 ${published.length} 条 published 版本：${published.map((v) => v?.id).join(', ')}`)
  }
  return published[0]
}

// 最近一条草稿，给编辑界面回显用。seq 脏的记录排最后，不抢占正常草稿；
// 一条正常草稿都没有时仍然返回那条脏的：它在库里，界面得能看见它才能删掉。
export function latestDraft(versions) {
  let best = null
  let bestSeq = -Infinity
  for (const version of listOf(versions)) {
    if (version?.status !== 'draft') continue
    if (best === null) {
      best = version
      bestSeq = seqOf(version) ?? -Infinity
      continue
    }
    const seq = seqOf(version) ?? -Infinity
    if (seq > bestSeq) {
      best = version
      bestSeq = seq
    }
  }
  return best
}

// 某条产品线的版本列表。state 可能是空对象、null、字段被别的流程写坏，
// 这些情况一律当「没有版本」，不让读侧抛错：读侧一抛，打分和界面全挂。
function versionsOf(state, lineKey) {
  if (!isObj(state)) return []
  const all = state.profileVersions
  if (!isObj(all)) return []
  const versions = all[lineKey]
  return Array.isArray(versions) ? versions : []
}

// 当前生效版本的记录本体。
//
// publishedOf 收的是版本数组，versionsOf 才是「按 state 和产品线取数组」这一步。
// 本模块内部两处都用这两步组合；config.js 解析词典时也要走同一条路径，
// 所以把这组合暴露成一个导出函数。让 config.js 自己去读 state.profileVersions
// 会多出第二处形状判断，两处判断迟早不一致。
//
// 返回的是版本记录本身，不是它的拷贝：调用方要自己决定拷不拷（取快照时必须拷）。
// 没有生效版本、state 形状不对都返回 null，不抛错，理由与 versionsOf 一致。
export function publishedVersionOf(state, lineKey) {
  return publishedOf(versionsOf(state, lineKey))
}

// 打分实际用哪份卡：已发布版本 → 配置文件 → null。
//
// 第三条是兼容期兜底：没发布过版本的库（以及版本被全部退休的线）仍然按
// config 里的卡打分，否则这些库立刻打不了分。这条路径算出来的分数没有
// 版本 id，账上就是兼容期的账，resolveVersionId 会返回 null，不编假 id。
//
// 返回快照的拷贝，不返回版本记录里那份对象。打分侧会把模板交给 scoreAccount，
// 谁哪天在调用方顺手补个默认值、就地改一下 dimensions，写的就是已发布版本的
// 存档本身——历史权重被悄悄改写，而且没有任何痕迹。拷贝一次的成本是每账户
// 一次 JSON 往返，比追溯失效便宜得多。
export function resolveScorecard(state, config, lineKey) {
  const published = publishedOf(versionsOf(state, lineKey))
  if (published) return snapshotScorecard(published.scorecard)
  const fromConfig = config?.productLines?.[lineKey]?.scorecard
  return snapshotScorecard(fromConfig)
}

// 当前生效版本的 id。兜底打分时返回 null，说明这个分没有对应版本可查。
// 这里不编造类似 `legacy` 的假 id：假 id 一旦写进账户，事后查版本记录查不到，
// 比空值更难查清楚。
//
// config 参数保留是为了和 resolveScorecard 的调用形状一致：两者总在同一处
// 一起取，签名错开会让调用方容易接错参数。
export function resolveVersionId(state, config, lineKey) {
  const published = publishedOf(versionsOf(state, lineKey))
  return published ? published.id : null
}

// 分数上挂的「按谁算的」三元组。versionId 为空串/undefined 时统一写 null，
// 避免库里同时出现 '' 和 null 两种「没有版本」的写法。
export function makeEvaluatedWith(versionId, at) {
  return {
    profileVersionId: versionId || null,
    engineVersion: ENGINE_VERSION,
    at: at ?? null,
  }
}

// 为配置文件里的评分卡补一条初版记录，让老库也能开始记版本。
//
// 迁移只写版本记录、不重新打分：存档的分数是历史事实，重算会把「当初按
// 旧卡算的 79 分」改写成「现在按同一份卡算的 79 分」，两者概念不同，
// 改写之后再也分不出哪些分数是版本化之前产生的。
//
// 不修改传入的 state：迁移可能在任何一次读 state 时被触发，就地改会让
// 「谁在什么时候写了 state」变得说不清。返回新对象，由调用方决定落盘时机。
//
// 第四个参数是取词表的回调，不是词表本身。理由：本模块零 import，不能调
// config.js 的 lineDictionaries（那道合并规则只该有一份实现）。回调也不由
// 本模块调用，而是由 service 传进来；不传时 v1 的词典写成 null，读侧退回
// config，与「老库没有词表快照」同一条兜底路径。
export function ensureLegacyVersions(state, config, at, dictionariesOf) {
  const existing = isObj(state) && isObj(state.profileVersions) ? state.profileVersions : {}
  const versions = {}
  for (const [lineKey, list] of Object.entries(existing)) {
    // 不是数组的值原样带回去：那是别的流程写坏的数据，读侧本来就会忽略它，
    // 迁移没有理由顺手删掉，删了就没有线索可查。
    versions[lineKey] = Array.isArray(list) ? [...list] : list
  }

  const created = []
  for (const [lineKey, line] of Object.entries(config?.productLines || {})) {
    if (!line?.scorecard) continue
    // 已有记录一律不追加：迁移要幂等，第二次调用不能给同一条线塞第二个 v1。
    if (Array.isArray(versions[lineKey]) && versions[lineKey].length > 0) continue
    versions[lineKey] = [
      makeVersion({
        lineKey,
        seq: 1,
        scorecard: line.scorecard,
        // v1 的词典取迁移这一刻配置文件里的合并结果：这一版记的是「库一开始
        // 按哪份词表判的」，之后改词表要发新版，v1 的词表就不再变。
        dictionaries: typeof dictionariesOf === 'function' ? dictionariesOf(lineKey) : null,
        status: 'published',
        origin: 'legacy',
        note: LEGACY_NOTE,
        at,
      }),
    ]
    created.push(lineKey)
  }

  return { versions, created }
}

// 发布草稿。每条线最多一个 published 这条不变式在这里强制：
// 新版本生效的同时把旧 published 退休，中间不存在两个版本同时生效的窗口，
// 否则 resolveScorecard 会撞上 publishedOf 的抛错。
//
// 只有 draft 能发布。已发布的版本要改内容只能新建草稿，
// 在原版本上改会让引用它的账户的「当时权重」全部变成新内容。
//
// 被顶掉的旧版记 supersededBy 指向新 id。手工退休与被新版顶掉在数据里
// 本来长得一模一样，而这两件事的含义差很远：前者是「这版权重不再用了」，
// 后者是「下一版替换了它」，回溯时要知道该往哪条线上追。
export function publishVersion(versions, versionId, at) {
  const list = listOf(versions)
  const target = list.find((version) => version?.id === versionId)
  if (!target) throw new Error(`找不到版本：${versionId}`)
  if (target.status !== 'draft') {
    throw new Error(`只有 draft 版本能发布，${versionId} 当前是 ${target.status}`)
  }
  return list.map((version) => {
    if (version === target) {
      return {
        ...version, status: 'published', publishedAt: at ?? null, retiredAt: null, supersededBy: null,
      }
    }
    if (version?.status === 'published') {
      return {
        ...version, status: 'retired', retiredAt: at ?? null, supersededBy: versionId,
      }
    }
    return version
  })
}

// 退休当前生效版本，这条线退回配置文件兜底。
//
// 这是刻意留的退路：宁可按 config 的卡继续打分，也不要让整条线打不了分。
// 代价是此后的分数没有版本 id，界面必须提示「当前无生效版本」，
// 否则用户会以为分数还挂在某个版本上。
//
// publishedAt 保留不动，那是历史事实；只写 retiredAt。
export function retireVersion(versions, versionId, at) {
  const list = listOf(versions)
  const target = list.find((version) => version?.id === versionId)
  if (!target) throw new Error(`找不到版本：${versionId}`)
  if (target.status !== 'published') {
    throw new Error(`只有 published 版本能退休，${versionId} 当前是 ${target.status}`)
  }
  return list.map((version) => (version === target ? { ...version, status: 'retired', retiredAt: at ?? null } : version))
}

// 只有草稿能原地改。published 和 retired 一旦被账户引用就是历史证据：
// 账户上只存版本 id，改快照等于把引用这个 id 的所有账户的「当时权重」
// 一起换成现在这份，追溯直接失效，而且没有任何痕迹留下。
export function isMutable(version) {
  return version?.status === 'draft'
}
