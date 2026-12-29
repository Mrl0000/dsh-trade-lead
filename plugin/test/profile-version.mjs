// 画像版本管理的回归测试。
//
// 守的是一条不变式：账户上的分数必须能回答「按哪份评分卡算的」。
// 涉及迁移（老库补初版）、解析（active 卡从哪来）、发布/退休（每条线最多
// 一个 published）、快照隔离（改 config 不能污染已存版本）。
// 这些一旦破坏，错误不会当场报出来，只会在几个月后对账时发现分数查不清。
import assert from 'node:assert/strict'

import {
  resolveConfig, lineScorecard, lineDictionaries, resolveLineDictionaries,
  validateDictionariesPatch, buildPatchedDictionaries,
} from '../lib/config.js'
import {
  ENGINE_VERSION,
  VERSION_STATUSES,
  snapshotScorecard,
  snapshotDictionaries,
  makeVersion,
  nextSeq,
  publishedOf,
  publishedVersionOf,
  latestDraft,
  resolveScorecard,
  resolveVersionId,
  makeEvaluatedWith,
  ensureLegacyVersions,
  publishVersion,
  retireVersion,
  isMutable,
} from '../lib/profile.js'

const results = []
const test = async (label, fn) => {
  try { await fn(); results.push(['ok', label]) } catch (e) { results.push(['fail', label, e.message]) }
}

const AT = '2026-12-28T10:00:00.000Z'
const LINES = ['SATA-SSD', 'RDIMM', 'eMMC']
const config = resolveConfig({})

// ===========================================================================
// 一、迁移：老库补初版
// ===========================================================================

await test('迁移：三条线各生成一条 published 的 v1', () => {
  const { versions, created } = ensureLegacyVersions({}, config, AT)
  assert.deepEqual(created.sort(), [...LINES].sort())
  for (const line of LINES) {
    const list = versions[line]
    assert.equal(list.length, 1, `${line} 应只有一条版本`)
    const v = list[0]
    assert.equal(v.id, `${line}-v1`)
    assert.equal(v.seq, 1)
    assert.equal(v.status, 'published')
    assert.equal(v.origin, 'legacy')
    assert.equal(v.note, '从 config.productLines 迁移的初版')
    assert.equal(v.createdAt, AT)
    assert.equal(v.publishedAt, AT)
    assert.equal(v.retiredAt, null)
  }
})

await test('迁移：快照与 config 里的评分卡逐字段相等', () => {
  const { versions } = ensureLegacyVersions({}, config, AT)
  for (const line of LINES) {
    const fromConfig = JSON.parse(JSON.stringify(lineScorecard(config, line)))
    assert.deepEqual(versions[line][0].scorecard, fromConfig, `${line} 快照与 config 不一致`)
  }
})

await test('迁移：快照是深拷贝，改原 config 不影响已生成版本', () => {
  const local = resolveConfig({})
  const { versions } = ensureLegacyVersions({}, local, AT)
  const before = JSON.parse(JSON.stringify(versions['SATA-SSD'][0].scorecard))

  local.productLines['SATA-SSD'].scorecard.tierThresholds.A = 99
  local.productLines['SATA-SSD'].scorecard.dimensions[0].max = 1
  local.productLines['SATA-SSD'].scorecard.gates.push({ id: 'G8', label: 'x', rule: 'namedEntity' })

  assert.deepEqual(versions['SATA-SSD'][0].scorecard, before, '改 config 污染了已生成的版本')
  assert.equal(versions['SATA-SSD'][0].scorecard.tierThresholds.A, 75)
})

await test('迁移幂等：连调两次，第二次 created 为空、versions 不变', () => {
  const first = ensureLegacyVersions({}, config, AT)
  const state = { profileVersions: first.versions }
  const second = ensureLegacyVersions(state, config, AT)
  assert.deepEqual(second.created, [])
  assert.deepEqual(second.versions, first.versions)
})

await test('迁移：已有版本的线不会被覆盖', () => {
  const mine = makeVersion({
    lineKey: 'SATA-SSD',
    seq: 7,
    scorecard: { tierThresholds: { A: 90, B: 70, C: 50 }, doubleGate: [], gates: [], dimensions: [] },
    status: 'draft',
    origin: 'created',
    note: '我自己的草稿',
    at: AT,
  })
  const state = { profileVersions: { 'SATA-SSD': [mine] } }
  const { versions, created } = ensureLegacyVersions(state, config, AT)

  assert.deepEqual(versions['SATA-SSD'], [mine], '已有版本的线被追加或改动了')
  assert.deepEqual(created.sort(), ['RDIMM', 'eMMC'].sort())
  assert.equal(versions['RDIMM'].length, 1)
})

await test('迁移：不修改传入的 state', () => {
  const state = { profileVersions: {} }
  ensureLegacyVersions(state, config, AT)
  assert.deepEqual(state, { profileVersions: {} }, 'ensureLegacyVersions 就地改了 state')
})

// ===========================================================================
// 二、序号与状态查询
// ===========================================================================

await test('nextSeq：空数组得 1、取最大值加一、脏 seq 被忽略', () => {
  assert.equal(nextSeq([]), 1)
  assert.equal(nextSeq(null), 1)
  assert.equal(nextSeq([{ seq: 1 }, { seq: 3 }]), 4)
  assert.equal(nextSeq([{ seq: 1 }, { seq: 'abc' }, { seq: NaN }, { seq: 2 }]), 3)
  assert.equal(nextSeq([{ seq: '5' }, {}]), 6)
  // null / '' / true 不算序号：Number() 会把它们变成 0 或 1，从而混进排序
  assert.equal(nextSeq([{ seq: 2 }, { seq: null }, { seq: '' }, { seq: true }]), 3)
})

await test('publishedOf：没有 published 返回 null，两条 published 抛错', () => {
  assert.equal(publishedOf([]), null)
  assert.equal(publishedOf([{ id: 'a-v1', seq: 1, status: 'draft' }]), null)

  const dup = [
    { id: 'a-v1', seq: 1, status: 'published' },
    { id: 'a-v2', seq: 2, status: 'published' },
  ]
  assert.throws(() => publishedOf(dup), /published/)
})

await test('latestDraft：取 seq 最大的 draft，没有返回 null', () => {
  assert.equal(latestDraft([]), null)
  assert.equal(latestDraft([{ seq: 1, status: 'published' }]), null)

  const list = [
    { id: 'a-v1', seq: 1, status: 'draft' },
    { id: 'a-v2', seq: 2, status: 'published' },
    { id: 'a-v3', seq: 3, status: 'draft' },
    { id: 'a-v4', seq: 4, status: 'retired' },
  ]
  assert.equal(latestDraft(list).id, 'a-v3')
  // 只有脏 seq 的草稿也得能被选出来，否则界面上看不见、删不掉
  assert.equal(latestDraft([{ id: 'a-vx', seq: 'x', status: 'draft' }]).id, 'a-vx')
})

// ===========================================================================
// 三、发布与退休
// ===========================================================================

const draftCard = (threshold) => ({
  tierThresholds: { A: threshold, B: 60, C: 45 }, doubleGate: [], gates: [], dimensions: [],
})

const legacyLine = () => {
  const { versions } = ensureLegacyVersions({}, config, AT)
  return versions['SATA-SSD']
}

await test('发布：draft 转 published，原 published 转 retired', () => {
  const v1 = legacyLine()[0]
  const v2 = makeVersion({
    lineKey: 'SATA-SSD', seq: 2, scorecard: draftCard(80), at: '2026-12-29T01:00:00.000Z', note: '调高 A 线',
  })
  const next = publishVersion([v1, v2], 'SATA-SSD-v2', '2026-12-30T02:00:00.000Z')

  assert.equal(next.length, 2)
  const nv1 = next.find((v) => v.id === 'SATA-SSD-v1')
  const nv2 = next.find((v) => v.id === 'SATA-SSD-v2')
  assert.equal(nv2.status, 'published')
  assert.equal(nv2.publishedAt, '2026-12-30T02:00:00.000Z')
  assert.equal(nv2.retiredAt, null)
  assert.equal(nv1.status, 'retired')
  assert.equal(nv1.retiredAt, '2026-12-30T02:00:00.000Z')
  assert.equal(nv1.publishedAt, AT, '退休不该抹掉原来的发布时间')
  assert.equal(publishedOf(next).id, 'SATA-SSD-v2')
  assert.equal(next.find((v) => v.id === 'SATA-SSD-v2').scorecard.tierThresholds.A, 80)
})

await test('发布：已 published 的版本再发布抛错，找不到 id 抛错', () => {
  const v1 = legacyLine()[0]
  assert.throws(() => publishVersion([v1], 'SATA-SSD-v1', AT), /draft/)
  assert.throws(() => publishVersion([v1], 'SATA-SSD-v9', AT), /找不到/)
})

await test('发布不会修改传入的数组和元素', () => {
  const v1 = legacyLine()[0]
  const v2 = makeVersion({ lineKey: 'SATA-SSD', seq: 2, scorecard: draftCard(80), at: AT })
  const input = [v1, v2]
  const snapshot = JSON.parse(JSON.stringify(input))

  publishVersion(input, 'SATA-SSD-v2', '2026-12-30T02:00:00.000Z')
  assert.deepEqual(input, snapshot, 'publishVersion 就地改了传入数组')

  const retired = retireVersion(input, 'SATA-SSD-v1', '2026-12-30T03:00:00.000Z')
  assert.deepEqual(input, snapshot, 'retireVersion 就地改了传入数组')
  assert.equal(retired[0].status, 'retired')
  assert.equal(retired[1].status, 'draft')
})

await test('退休：只能退休 published，退休后 publishedOf 为 null、解析退回 config', () => {
  const versions = legacyLine()
  const retired = retireVersion(versions, 'SATA-SSD-v1', '2026-12-31T00:00:00.000Z')

  assert.equal(retired[0].status, 'retired')
  assert.equal(retired[0].retiredAt, '2026-12-31T00:00:00.000Z')
  assert.equal(retired[0].publishedAt, AT)
  assert.equal(publishedOf(retired), null)

  const state = { profileVersions: { 'SATA-SSD': retired } }
  const card = resolveScorecard(state, config, 'SATA-SSD')
  assert.deepEqual(card, JSON.parse(JSON.stringify(lineScorecard(config, 'SATA-SSD'))))
  assert.equal(resolveVersionId(state, config, 'SATA-SSD'), null)

  const draft = makeVersion({ lineKey: 'SATA-SSD', seq: 2, scorecard: draftCard(80), at: AT })
  assert.throws(() => retireVersion([draft], 'SATA-SSD-v2', AT), /published/)
  assert.throws(() => retireVersion([draft], 'SATA-SSD-v9', AT), /找不到/)
})

await test('发布：该线没有旧 published 时不误改其它状态，已退休的保持退休', () => {
  const v1 = { ...legacyLine()[0], status: 'retired', retiredAt: '2026-12-20T00:00:00.000Z' }
  const v2 = makeVersion({ lineKey: 'SATA-SSD', seq: 2, scorecard: draftCard(80), at: AT })
  const v3 = makeVersion({ lineKey: 'SATA-SSD', seq: 3, scorecard: draftCard(82), at: AT })

  const next = publishVersion([v1, v2, v3], 'SATA-SSD-v2', '2026-12-30T02:00:00.000Z')
  assert.equal(next[0].status, 'retired')
  assert.equal(next[0].retiredAt, '2026-12-20T00:00:00.000Z', '已退休版本的退休时间被覆盖了')
  assert.equal(next[1].status, 'published')
  assert.equal(next[2].status, 'draft', '别的草稿被连带发布了')
  assert.equal(publishedOf(next).id, 'SATA-SSD-v2')
})

await test('退休后发布新草稿，该线重新有生效版本', () => {
  const versions = legacyLine()
  const retiredList = retireVersion(versions, 'SATA-SSD-v1', '2026-12-31T00:00:00.000Z')
  const v2 = makeVersion({ lineKey: 'SATA-SSD', seq: 2, scorecard: draftCard(88), at: AT })
  const next = publishVersion([...retiredList, v2], 'SATA-SSD-v2', '2027-01-01T00:00:00.000Z')

  const state = { profileVersions: { 'SATA-SSD': next } }
  assert.equal(resolveVersionId(state, config, 'SATA-SSD'), 'SATA-SSD-v2')
  assert.equal(resolveScorecard(state, config, 'SATA-SSD').tierThresholds.A, 88)
  assert.equal(next.find((v) => v.id === 'SATA-SSD-v1').retiredAt, '2026-12-31T00:00:00.000Z')
})

await test('isMutable：只有 draft 为 true', () => {
  assert.equal(isMutable({ status: 'draft' }), true)
  assert.equal(isMutable({ status: 'published' }), false)
  assert.equal(isMutable({ status: 'retired' }), false)
  assert.equal(isMutable(null), false)
})

await test('发布：被顶掉的旧版记下 supersededBy，手工退休保持 null', () => {
  const v1 = legacyLine()[0]
  const v2 = makeVersion({ lineKey: 'SATA-SSD', seq: 2, scorecard: draftCard(80), at: AT })
  const afterPublish = publishVersion([v1, v2], 'SATA-SSD-v2', '2026-12-30T02:00:00.000Z')
  const old = afterPublish.find((v) => v.id === 'SATA-SSD-v1')
  assert.equal(old.status, 'retired')
  assert.equal(old.supersededBy, 'SATA-SSD-v2', '被顶掉的旧版没记下替换者')

  const afterRetire = retireVersion(legacyLine(), 'SATA-SSD-v1', '2026-12-31T00:00:00.000Z')
  assert.equal(afterRetire[0].status, 'retired')
  assert.equal(afterRetire[0].supersededBy, null, '手工退休不该记替换者')
})

// ===========================================================================
// 四、解析：这一分按哪份卡算的
// ===========================================================================

await test('resolveScorecard：有 published 用版本里的卡', () => {
  const versions = legacyLine()
  const custom = makeVersion({ lineKey: 'SATA-SSD', seq: 2, scorecard: draftCard(85), at: AT })
  const after = publishVersion([versions[0], custom], 'SATA-SSD-v2', AT)
  const state = { profileVersions: { 'SATA-SSD': after } }

  const card = resolveScorecard(state, config, 'SATA-SSD')
  assert.equal(card.tierThresholds.A, 85, '应使用发布版本的快照，而不是 config')
  assert.equal(resolveVersionId(state, config, 'SATA-SSD'), 'SATA-SSD-v2')
})

await test('resolveScorecard：state 缺失或形状不对时不抛，退回 config', () => {
  const expect = JSON.parse(JSON.stringify(lineScorecard(config, 'RDIMM')))
  const bad = [
    {},
    { profileVersions: null },
    { profileVersions: [] },
    { profileVersions: { RDIMM: null } },
    { profileVersions: { RDIMM: 'broken' } },
    null,
  ]
  for (const state of bad) {
    assert.deepEqual(resolveScorecard(state, config, 'RDIMM'), expect, `state=${JSON.stringify(state)} 未退回 config`)
    assert.equal(resolveVersionId(state, config, 'RDIMM'), null)
  }
})

await test('resolveScorecard：state 里出现两条 published 时抛错，不静默取第一条', () => {
  const state = {
    profileVersions: {
      'SATA-SSD': [
        { id: 'SATA-SSD-v1', seq: 1, status: 'published', scorecard: draftCard(70) },
        { id: 'SATA-SSD-v2', seq: 2, status: 'published', scorecard: draftCard(80) },
      ],
    },
  }
  assert.throws(() => resolveScorecard(state, config, 'SATA-SSD'), /published/)
  assert.throws(() => resolveVersionId(state, config, 'SATA-SSD'), /published/)
})

await test('迁移：profileVersions 为 null 或数组时按没有版本处理', () => {
  for (const state of [{ profileVersions: null }, { profileVersions: [] }, null]) {
    const { versions, created } = ensureLegacyVersions(state, config, AT)
    assert.deepEqual(created.sort(), [...LINES].sort(), `state=${JSON.stringify(state)} 未生成初版`)
    assert.equal(versions['SATA-SSD'][0].id, 'SATA-SSD-v1')
  }
})

await test('resolveScorecard：未知产品线返回 null', () => {
  assert.equal(resolveScorecard({}, config, 'NOPE'), null)
  assert.equal(resolveScorecard({}, null, 'SATA-SSD'), null)
  assert.equal(resolveVersionId({}, config, 'NOPE'), null)
})

await test('makeEvaluatedWith：形状正确，空 id 归一为 null', () => {
  const ok = makeEvaluatedWith('SATA-SSD-v2', AT)
  assert.deepEqual(ok, { profileVersionId: 'SATA-SSD-v2', engineVersion: ENGINE_VERSION, at: AT })
  // 口径号写死成字面量的话，每次升口径都要来改测试，而这条断言真正要守的是
  // 「返回值里的口径号与常量一致」，不是某个具体数字。
  assert.equal(ok.engineVersion, ENGINE_VERSION)

  assert.equal(makeEvaluatedWith(undefined, AT).profileVersionId, null)
  assert.equal(makeEvaluatedWith('', AT).profileVersionId, null)
})

// ===========================================================================
// 五、版本记录本身
// ===========================================================================

await test('makeVersion：非法 status 抛错，draft 的 publishedAt 为 null', () => {
  assert.throws(() => makeVersion({ lineKey: 'SATA-SSD', seq: 1, status: 'live', at: AT }), /状态/)
  const draft = makeVersion({ lineKey: 'SATA-SSD', seq: 1, scorecard: draftCard(75), at: AT })
  assert.equal(draft.status, 'draft')
  assert.equal(draft.publishedAt, null)
  assert.equal(draft.retiredAt, null)
  assert.equal(draft.id, 'SATA-SSD-v1')
  assert.deepEqual(VERSION_STATUSES, ['draft', 'published', 'retired'])
})

await test('snapshotScorecard：深拷贝成 JSON 安全对象，undefined 被丢掉', () => {
  const src = { a: 1, nested: { b: [1, 2] }, drop: undefined, list: [{ c: 3 }] }
  const snap = snapshotScorecard(src)
  assert.deepEqual(snap, { a: 1, nested: { b: [1, 2] }, list: [{ c: 3 }] })

  src.nested.b.push(9)
  src.list[0].c = 99
  assert.deepEqual(snap.nested.b, [1, 2], '嵌套数组未隔离')
  assert.deepEqual(snap.list, [{ c: 3 }], '嵌套对象未隔离')
  assert.equal(snapshotScorecard(null), null)
})

// ===========================================================================
// 六、词典快照：改词表也要能回溯
//
// 词典决定 G2（品类词）与 G3（编码白名单），和权重一样会改分层。这里守的是
// 「账户当时 G2 没过，用的是哪份词表」这件事有答案，以及没存过快照时退回
// config 而不是报错。
// ===========================================================================

await test('lineDictionaries：两参返回值的形状与内容不变', () => {
  const dicts = lineDictionaries(config, 'SATA-SSD')
  assert.deepEqual(
    Object.keys(dicts).sort(),
    ['categoryWords', 'codeWhitelist', 'nonBusinessWords', 'peerWords', 'softwareWords'],
    '词典形状变了，打分侧与清洗侧都按这五个键取值',
  )
  assert.equal(dicts.categoryWords.length, 10)
  assert.deepEqual(dicts.codeWhitelist.exclude, ['85235121', '85238020', '9901'])
  assert.deepEqual(dicts.softwareWords, config.dictionaries.softwareWords, '线里没有额外排除词时就是全局那份')
  assert.deepEqual(dicts.peerWords, config.dictionaries.peerWords)
  assert.deepEqual(dicts.nonBusinessWords, config.dictionaries.nonBusinessWords)

  // 线层覆盖与拼接的语义也要钉住：softwareWords 是拼接，peerWords 是覆盖。
  const local = resolveConfig({
    productLines: {
      'SATA-SSD': {
        descriptionExcludeWords: ['oem only'],
        peerWords: ['micron'],
      },
    },
  })
  const custom = lineDictionaries(local, 'SATA-SSD')
  assert.deepEqual(custom.softwareWords, [...local.dictionaries.softwareWords, 'oem only'])
  assert.deepEqual(custom.peerWords, ['micron'])
})

await test('snapshotDictionaries：JSON 往返深拷贝，缺失值得 null', () => {
  const src = { categoryWords: ['ssd'], codeWhitelist: { include: ['85235111'], exclude: [] } }
  const snap = snapshotDictionaries(src)
  src.categoryWords.push('nvme')
  src.codeWhitelist.include.push('84717090')
  assert.deepEqual(snap, { categoryWords: ['ssd'], codeWhitelist: { include: ['85235111'], exclude: [] } })
  assert.equal(snapshotDictionaries(undefined), null)
  assert.equal(snapshotDictionaries(null), null)
})

await test('makeVersion：dictionaries 是 scorecard 的兄弟字段，且为深拷贝', () => {
  const local = resolveConfig({})
  const dicts = lineDictionaries(local, 'SATA-SSD')
  const version = makeVersion({
    lineKey: 'SATA-SSD', seq: 2, scorecard: draftCard(80), dictionaries: dicts, at: AT,
  })

  assert.deepEqual(version.dictionaries, JSON.parse(JSON.stringify(dicts)))
  // 词典不属于评分卡，塞进去会让「只改了词表」看起来像换了整张卡
  assert.equal('dictionaries' in version.scorecard, false, 'dictionaries 不该被塞进 scorecard')

  // 改原 config（词典就挂在 productLines 顶层）不能影响已存快照
  local.productLines['SATA-SSD'].categoryWords.push('新增词')
  local.productLines['SATA-SSD'].codeWhitelist.include.push('99999999')
  assert.equal(version.dictionaries.categoryWords.includes('新增词'), false, '改 config 污染了词典快照')
  assert.equal(version.dictionaries.codeWhitelist.include.includes('99999999'), false)
})

await test('makeVersion：没传 dictionaries 时字段为 null，不编造空词表', () => {
  const version = makeVersion({ lineKey: 'SATA-SSD', seq: 3, scorecard: draftCard(80), at: AT })
  assert.equal(version.dictionaries, null)
})

await test('publishedVersionOf：有 published 返回记录本体，没有或 state 坏掉返回 null', () => {
  const versions = publishVersion(
    [makeVersion({ lineKey: 'SATA-SSD', seq: 1, scorecard: draftCard(75), at: AT })],
    'SATA-SSD-v1',
    AT,
  )
  assert.equal(publishedVersionOf({ profileVersions: { 'SATA-SSD': versions } }, 'SATA-SSD').id, 'SATA-SSD-v1')

  for (const state of [{}, null, { profileVersions: null }, { profileVersions: { 'SATA-SSD': 'broken' } }]) {
    assert.equal(publishedVersionOf(state, 'SATA-SSD'), null, `state=${JSON.stringify(state)} 应返回 null`)
  }
  // 两条 published 仍然抛错，不静默取第一条
  assert.throws(() => publishedVersionOf({
    profileVersions: {
      'SATA-SSD': [
        { id: 'SATA-SSD-v1', seq: 1, status: 'published' },
        { id: 'SATA-SSD-v2', seq: 2, status: 'published' },
      ],
    },
  }, 'SATA-SSD'), /published/)
})

await test('resolveLineDictionaries：有生效版本时用版本里的词典快照', () => {
  const snapshot = {
    categoryWords: ['ssd 专用词'],
    codeWhitelist: { include: ['85235111'], exclude: [] },
    softwareWords: ['snapshot only'],
    peerWords: ['snapshot peer'],
    nonBusinessWords: ['snapshot nonbusiness'],
  }
  const version = makeVersion({
    lineKey: 'SATA-SSD', seq: 2, scorecard: draftCard(80), dictionaries: snapshot, status: 'draft', at: AT,
  })
  const published = publishVersion([version], 'SATA-SSD-v2', AT)
  const state = { profileVersions: { 'SATA-SSD': published } }

  assert.deepEqual(resolveLineDictionaries(state, config, 'SATA-SSD'), snapshot)
  // 同一条线上的另一条产品线没有版本，仍按 config
  assert.deepEqual(resolveLineDictionaries(state, config, 'RDIMM'), lineDictionaries(config, 'RDIMM'))
})

await test('resolveLineDictionaries：无生效版本、老版本没有 dictionaries 字段时退回 config', () => {
  const fromConfig = JSON.parse(JSON.stringify(lineDictionaries(config, 'SATA-SSD')))
  // 老版本记录：字段根本不存在
  const legacy = { id: 'SATA-SSD-v1', seq: 1, status: 'published', scorecard: draftCard(75), origin: 'legacy', note: '' }
  const states = [
    {},
    null,
    { profileVersions: {} },
    { profileVersions: { 'SATA-SSD': [legacy] } },
    // 字段被写成 null，与缺失同义
    { profileVersions: { 'SATA-SSD': [{ ...legacy, dictionaries: null }] } },
    // 被别的流程写坏成字符串或数组
    { profileVersions: { 'SATA-SSD': [{ ...legacy, dictionaries: 'broken' }] } },
    { profileVersions: { 'SATA-SSD': [{ ...legacy, dictionaries: ['broken'] }] } },
    // 只有草稿，没有生效版本
    { profileVersions: { 'SATA-SSD': [{ ...legacy, status: 'draft' }] } },
    // 生效版本已退休
    { profileVersions: { 'SATA-SSD': [{ ...legacy, status: 'retired' }] } },
  ]
  for (const state of states) {
    assert.deepEqual(
      resolveLineDictionaries(state, config, 'SATA-SSD'),
      fromConfig,
      `state=${JSON.stringify(state)} 未退回 config`,
    )
  }
})

await test('resolveLineDictionaries：返回深拷贝，改返回值不污染版本存档与 config', () => {
  const version = makeVersion({
    lineKey: 'SATA-SSD',
    seq: 2,
    scorecard: draftCard(80),
    dictionaries: lineDictionaries(config, 'SATA-SSD'),
    status: 'published',
    at: AT,
  })
  const state = { profileVersions: { 'SATA-SSD': [version] } }
  const before = JSON.parse(JSON.stringify(version.dictionaries))

  const dicts = resolveLineDictionaries(state, config, 'SATA-SSD')
  dicts.categoryWords.push('就地追加')
  dicts.codeWhitelist.include.push('99999999')

  assert.deepEqual(state.profileVersions['SATA-SSD'][0].dictionaries, before, '改返回值污染了版本存档')
  assert.equal(config.productLines['SATA-SSD'].categoryWords.includes('就地追加'), false, '改返回值污染了 config')
})

// ===========================================================================
// 七、词典改动的校验与合入
// ===========================================================================

const baseDicts = () => lineDictionaries(resolveConfig({}), 'SATA-SSD')

await test('validateDictionariesPatch：五个键各自单独改都通过', () => {
  const single = [
    [{ categoryWords: ['ssd'] }, 'categoryWords'],
    [{ codeWhitelist: { include: ['85235111'], exclude: [] } }, 'codeWhitelist'],
    [{ softwareWords: ['license'] }, 'softwareWords'],
    [{ peerWords: ['micron'] }, 'peerWords'],
    [{ nonBusinessWords: ['trading'] }, 'nonBusinessWords'],
  ]
  for (const [patch, key] of single) {
    const out = validateDictionariesPatch(baseDicts(), patch)
    assert.deepEqual(out.errors, [], `${key} 的好路径被判成错误：${out.errors.join('; ')}`)
    assert.deepEqual(Object.keys(out.next), [key], `${key} 的 next 只该带这一个键`)
  }

  // 一次全改也通过，顺序不敏感
  const all = validateDictionariesPatch(baseDicts(), {
    categoryWords: ['ssd'],
    codeWhitelist: { include: ['85235111', '84717090'], exclude: ['85235121'] },
    softwareWords: ['license'],
    peerWords: ['micron'],
    nonBusinessWords: ['trading'],
  })
  assert.deepEqual(all.errors, [])
  assert.deepEqual(all.warnings, [])
  assert.deepEqual(all.next.categoryWords, ['ssd'])
  assert.deepEqual(all.next.codeWhitelist, { include: ['85235111', '84717090'], exclude: ['85235121'] })
})

await test('validateDictionariesPatch：未知键报错，拼错的键不会被静默忽略', () => {
  const out = validateDictionariesPatch(baseDicts(), { categoryWord: ['ssd'] })
  assert.equal(out.errors.length, 1)
  assert.match(out.errors[0], /categoryWord/)
  assert.deepEqual(out.next, {}, '认不出的键不该被合入')

  // 评分卡那些键也不能从这里进来
  const bad = validateDictionariesPatch(baseDicts(), { tierThresholds: { A: 90 } })
  assert.match(bad.errors[0], /tierThresholds/)
})

await test('validateDictionariesPatch：非字符串元素与形状不对都报错', () => {
  assert.match(validateDictionariesPatch(baseDicts(), { categoryWords: ['ssd', 1] }).errors[0], /非字符串/)
  assert.match(validateDictionariesPatch(baseDicts(), { peerWords: 'micron' }).errors[0], /数组/)
  assert.match(validateDictionariesPatch(baseDicts(), { codeWhitelist: 'include' }).errors[0], /include/)
  assert.match(validateDictionariesPatch(baseDicts(), { codeWhitelist: { include: '85235111' } }).errors[0], /数组/)
  assert.match(validateDictionariesPatch(baseDicts(), null).errors[0], /对象/)
  assert.match(validateDictionariesPatch(baseDicts(), ['ssd']).errors[0], /对象/)
})

await test('validateDictionariesPatch：清空品类词与白名单 include 报错，其余三项清空合法', () => {
  const emptyCategories = validateDictionariesPatch(baseDicts(), { categoryWords: [] })
  assert.equal(emptyCategories.errors.length, 1)
  assert.match(emptyCategories.errors[0], /G2/)

  const emptyInclude = validateDictionariesPatch(baseDicts(), { codeWhitelist: { include: [], exclude: [] } })
  assert.equal(emptyInclude.errors.length, 1)
  assert.match(emptyInclude.errors[0], /G3/)

  for (const key of ['softwareWords', 'peerWords', 'nonBusinessWords']) {
    const out = validateDictionariesPatch(baseDicts(), { [key]: [] })
    assert.deepEqual(out.errors, [], `${key} 清空是合法值`)
    assert.deepEqual(out.next[key], [])
  }
  // exclude 清空也合法：等于不做排除
  const noExclude = validateDictionariesPatch(baseDicts(), { codeWhitelist: { include: ['85235111'], exclude: [] } })
  assert.deepEqual(noExclude.errors, [])
  assert.deepEqual(noExclude.next.codeWhitelist, { include: ['85235111'], exclude: [] })
  // 只发 include 不发 exclude：exclude 保持当前值，不能被空数组顶掉，
  // 否则一次只改白名单的保存会顺手撤掉全部排除码
  const onlyInclude = validateDictionariesPatch(baseDicts(), { codeWhitelist: { include: ['85235111'] } })
  assert.deepEqual(onlyInclude.errors, [])
  assert.deepEqual(onlyInclude.next.codeWhitelist.exclude, baseDicts().codeWhitelist.exclude)
})

await test('validateDictionariesPatch：去重与 trim 生效，保留首次出现的顺序', () => {
  const out = validateDictionariesPatch(baseDicts(), {
    categoryWords: ['  SSD ', 'SSD', '', 'nvme', 'SSD', '  ', '\tnvme\t'],
    codeWhitelist: { include: [' 85235111', '85235111', '85235111 '], exclude: [] },
  })
  assert.deepEqual(out.errors, [])
  assert.deepEqual(out.next.categoryWords, ['SSD', 'nvme'], '去重与 trim 没生效')
  assert.deepEqual(out.next.codeWhitelist.include, ['85235111'])
})

await test('validateDictionariesPatch：非 8 位编码只给 warning，不拦保存', () => {
  const out = validateDictionariesPatch(baseDicts(), {
    codeWhitelist: { include: ['85235111', '9901', '85235111-1'], exclude: ['x'] },
  })
  assert.deepEqual(out.errors, [], '脏编码不该让整次保存失败')
  assert.equal(out.warnings.length, 3, `应给三条提示，实际 ${out.warnings.length}`)
  assert.match(out.warnings[0], /8 位/)
  assert.deepEqual(out.next.codeWhitelist.include, ['85235111', '9901', '85235111-1'], '提示归提示，值要留着')
})

await test('buildPatchedDictionaries：未提到的键保持原值，成功时返回完整五键', () => {
  const current = baseDicts()
  const before = JSON.parse(JSON.stringify(current))
  const out = buildPatchedDictionaries(current, { categoryWords: ['ssd', 'nvme'] })

  assert.deepEqual(out.errors, [])
  assert.deepEqual(out.dictionaries.categoryWords, ['ssd', 'nvme'])
  assert.deepEqual(out.dictionaries.codeWhitelist, before.codeWhitelist)
  assert.deepEqual(out.dictionaries.peerWords, before.peerWords)
  assert.deepEqual(
    Object.keys(out.dictionaries).sort(),
    ['categoryWords', 'codeWhitelist', 'nonBusinessWords', 'peerWords', 'softwareWords'],
  )
  // 没改的键也不能与 current 共用引用
  out.dictionaries.peerWords.push('就地追加')
  assert.deepEqual(current.peerWords, before.peerWords, 'buildPatchedDictionaries 把 current 的数组直接交了出来')
})

await test('buildPatchedDictionaries：有错误时只返回 errors 与 warnings，不给半成品', () => {
  const out = buildPatchedDictionaries(baseDicts(), { categoryWords: [], peerWords: ['micron'] })
  assert.ok(out.errors.length > 0)
  assert.deepEqual(out.warnings, [])
  assert.equal('dictionaries' in out, false, '有错误时不该返回一份部分合入的词典')
})

// ---------- 报告 ----------
const failed = results.filter(([s]) => s === 'fail')
for (const [status, label, message] of results) {
  console.log(`${status === 'ok' ? 'PASS' : 'FAIL'}  ${label}${message ? `\n        ${message}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length > 0) process.exitCode = 1
