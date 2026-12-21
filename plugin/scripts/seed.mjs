// 种子数据：往插件真实存储里写入一批示例数据，让面板首次打开就有内容可看。
// 全部账户名/域名都是虚构的示例，不是真实客户。重复执行会跳过（检测到批次已存在就退出）。
//
// 用法：node scripts/seed.mjs [--reset]
import { TradeLeadService } from '../lib/service.js'
import { resolveConfig } from '../lib/config.js'

const RESET = process.argv.includes('--reset')
const config = resolveConfig({})
const service = new TradeLeadService(config)

const existing = await service.listBatches()
if (!RESET && existing.length > 0) {
  console.log(`已有 ${existing.length} 个批次，跳过种子写入。要重来请加 --reset`)
  process.exit(0)
}

if (RESET) {
  await service.store.mutate((state) => {
    state.batches = {}
    state.accounts = {}
    state.contacts = {}
    state.touches = {}
    state.stageLogs = []
    state.cursor = { batch: 0, account: 0, contact: 0, touch: 0 }
  })
  console.log('已清空旧数据')
}

// ---------- 批次 ----------
const batch = await service.createBatch({
  name: '示例 · 马来西亚 SATA SSD',
  productLine: 'SATA-SSD',
  country: '马来西亚',
  hsCodes: ['85235111', '84717090'],
  windowFrom: '2025-03-01',
  windowTo: '2026-02-29',
  note: '示例数据，用于演示面板；公司名均为虚构。',
})
console.log(`批次 ${batch.id} 已建立`)

// ---------- 采集行（模拟慧思导出） ----------
// 故意包含：同公司多条记录、同行、软件载体、非生产主体、编码不在白名单，
// 用来演示去重合并与七道硬门槛如何各拦一类。
const rows = [
  { name: 'Aurora Storage Solutions Sdn Bhd', domain: 'aurorastorage.example', country: '马来西亚', hsCode: '85235111', description: 'SATA SSD 2.5 INCH SOLID STATE DRIVE', address: 'Lot 12, Industrial Zone, Penang', shipmentCount: 11, daysSinceLastShipment: 42, supplierCount: 4, sourceUrl: 'https://huisi.example/rec/1001' },
  { name: 'AURORA STORAGE SOLUTIONS SDN BHD', domain: 'https://www.aurorastorage.example/about', country: '马来西亚', hsCode: '84717090', description: 'SSD UNIT 480GB ENTERPRISE', shipmentCount: 6, daysSinceLastShipment: 25, supplierCount: 4, sourceUrl: 'https://huisi.example/rec/1002' },
  { name: 'Bintang Digital Distribution', domain: 'bintangdigital.example', country: '马来西亚', hsCode: '85235119', description: 'NVME PCIE SSD M.2 1TB', address: 'Level 8, Menara Business Center, KL', shipmentCount: 26, daysSinceLastShipment: 15, supplierCount: 7, sourceUrl: 'https://huisi.example/rec/1003' },
  { name: 'Cendana Technology Industries', domain: 'cendanatech.example', country: '马来西亚', hsCode: '85235111', description: 'SOLID STATE DRIVE SATA 2.5 INCH', address: 'Plot 44, Kulim Industrial Park', shipmentCount: 3, daysSinceLastShipment: 210, supplierCount: 2, sourceUrl: 'https://huisi.example/rec/1004' },
  { name: 'Micron Technology Malaysia', domain: 'micron.example', country: '马来西亚', hsCode: '85235111', description: 'SSD SOLID STATE DRIVE', shipmentCount: 40, daysSinceLastShipment: 5, supplierCount: 9, sourceUrl: 'https://huisi.example/rec/1005' },
  { name: 'Delta Global Freight Sdn Bhd', domain: 'deltaglobalfreight.example', country: '马来西亚', hsCode: '85235111', description: 'SSD CONSIGNMENT', address: 'Warehouse 3, Port Klang', shipmentCount: 18, daysSinceLastShipment: 30, supplierCount: 5, sourceUrl: 'https://huisi.example/rec/1006' },
  { name: 'Everstar Media Trading', domain: 'everstarmedia.example', country: '马来西亚', hsCode: '85235199', description: 'USB FLASH DRIVE THAT CONTAINS SOFTWARE', shipmentCount: 9, daysSinceLastShipment: 60, supplierCount: 3, sourceUrl: 'https://huisi.example/rec/1007' },
  { name: 'Fajar Elektronik Manufacturing', domain: 'fajarelektronik.example', country: '马来西亚', hsCode: '85235100', description: 'SATA SSD 240GB', address: 'Kawasan Perindustrian Shah Alam', shipmentCount: 14, daysSinceLastShipment: 70, supplierCount: 3, sourceUrl: 'https://huisi.example/rec/1008' },
  { name: 'Gading Semiconductor Systems', domain: 'gadingsemi.example', country: '马来西亚', hsCode: '84717020', description: 'SSD UNIT ENTERPRISE STORAGE', address: 'Bayan Lepas Free Industrial Zone', shipmentCount: 8, daysSinceLastShipment: 95, supplierCount: 2, sourceUrl: 'https://huisi.example/rec/1009' },
  { name: 'Harapan Digital Depot', domain: 'harapandigital.example', country: '马来西亚', hsCode: '85235111', description: 'SSD SATA 512GB', address: 'Unit 5, Digital Mall, Petaling Jaya', shipmentCount: 2, daysSinceLastShipment: 320, supplierCount: 1, sourceUrl: 'https://huisi.example/rec/1010' },
]

const report = await service.importRows(batch.id, rows)
console.log(`导入完成：新建 ${report.created}，合并 ${report.merged}，跳过 ${report.skipped.length}`)

const scoring = await service.scoreBatch(batch.id)
console.log(`打分完成：A=${scoring.A} B=${scoring.B} C=${scoring.C} D=${scoring.D}`)

// ---------- 可选：人工确认产线（演示 G7 从"待核"变成"已核"） ----------
const state = await service.state()
const all = Object.values(state.accounts)
const byName = (fragment) => all.find((a) => a.name.toLowerCase().includes(fragment))

const markProduction = async (fragment, value, nature) => {
  const account = byName(fragment)
  if (!account) return
  await service.store.mutate((s) => {
    s.accounts[account.id].productionVerified = value
    if (nature) s.accounts[account.id].entityNature = nature
  })
}

await markProduction('aurora', true, 'terminal')
await markProduction('bintang', true, 'channel_b')
await markProduction('fajar', true, 'terminal')
await markProduction('cendana', true, 'terminal')

// 重新打分，让 G7/主体性质的改动反映到分层
await service.scoreBatch(batch.id)

// ---------- 演示：推进阶段 ----------
const fresh = await service.state()
const aurora = Object.values(fresh.accounts).find((a) => a.name.toLowerCase().includes('aurora'))
const bintang = Object.values(fresh.accounts).find((a) => a.name.toLowerCase().includes('bintang'))
const fajar = Object.values(fresh.accounts).find((a) => a.name.toLowerCase().includes('fajar'))
const cendana = Object.values(fresh.accounts).find((a) => a.name.toLowerCase().includes('cendana'))

const advance = async (account, stages) => {
  if (!account) return
  let current = (await service.state()).accounts[account.id].stage
  for (const target of stages) {
    if (current === target) continue
    await service.advanceStage(account.id, target, { reason: '示例推进' })
    current = target
  }
}

// Aurora 走到 S5（已验证，等入池）
await advance(aurora, ['S2', 'S3', 'S4', 'S5'])
// Bintang 走到 S4（深挖中）
await advance(bintang, ['S2', 'S3', 'S4'])
// Fajar 走到 S3（已打分）
await advance(fajar, ['S2', 'S3'])
// Cendana 留在 S2（清洗完，未打分）
await advance(cendana, ['S2'])

// ---------- 演示：决策人 ----------
const state2 = await service.state()
const auroraNow = Object.values(state2.accounts).find((a) => a.name.toLowerCase().includes('aurora'))
if (auroraNow) {
  const dir = await service.upsertContact({
    accountId: auroraNow.id,
    name: 'Lim Wei Ming',
    title: 'Purchasing Manager',
    emails: ['weiming.lim@aurorastorage.example'],
    phones: ['+60 4 555 0101'],
    linkedin: 'https://www.linkedin.com/in/example-weiming',
    channel: 'official_site',
    sourceUrl: 'https://aurorastorage.example/team',
  })
  await service.updateEmailVerification(dir.id, 'weiming.lim@aurorastorage.example', 'smtp_valid')

  const owner = await service.upsertContact({
    accountId: auroraNow.id,
    name: 'Tan Ah Kow',
    title: 'Managing Director',
    emails: ['tan.ahkow@aurorastorage.example'],
    channel: 'linkedin_person',
    linkedin: 'https://www.linkedin.com/in/example-tan',
    sourceUrl: 'https://www.linkedin.com/company/example-aurora',
  })
  await service.updateEmailVerification(owner.id, 'tan.ahkow@aurorastorage.example', 'catchall')

  // 角色邮箱兜底（只有 info@，是守门人）
  await service.upsertContact({
    accountId: auroraNow.id,
    title: 'Sales mailbox',
    emails: ['info@aurorastorage.example'],
    channel: 'official_site',
    sourceUrl: 'https://aurorastorage.example/contact',
  })

  await service.recordTouch({
    accountId: auroraNow.id,
    contactId: dir.id,
    channel: 'email',
    sequenceStep: 1,
    deliveryStatus: 'delivered',
    source: 'import',
  })
}

const bintangNow = Object.values((await service.state()).accounts).find((a) => a.name.toLowerCase().includes('bintang'))
if (bintangNow) {
  await service.upsertContact({
    accountId: bintangNow.id,
    name: 'Siti Nurhaliza',
    title: 'Sourcing Executive',
    emails: ['siti@bintangdigital.example'],
    sourceUrl: 'https://bintangdigital.example/about-us',
  })
}

// 只拿到角色邮箱的账户：演示"缺口"
const fajarNow = Object.values((await service.state()).accounts).find((a) => a.name.toLowerCase().includes('fajar'))
if (fajarNow) {
  await service.upsertContact({
    accountId: fajarNow.id,
    title: 'Sales mailbox',
    emails: ['sales@fajarelektronik.example'],
    sourceUrl: 'https://fajarelektronik.example/contact',
  })
}

const finalKpi = await service.kpi(batch.id)
const finalBoard = await service.dashboard(batch.id)

// ---------- 演示：把两个账户的"进入当前阶段时间"往前挪，让停滞预警看得出来 ----------
await service.store.mutate((s) => {
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString()
  for (const account of Object.values(s.accounts)) {
    if (account.name.toLowerCase().includes('cendana')) account.stageEnteredAt = daysAgo(6)   // S2，阈值 2 天
    if (account.name.toLowerCase().includes('gading')) account.stageEnteredAt = daysAgo(9)    // S1，阈值 2 天
    if (account.name.toLowerCase().includes('bintang')) account.stageEnteredAt = daysAgo(7)   // S4，阈值 5 天
  }
})

const boardAfter = await service.dashboard(batch.id)
const staleCount = boardAfter.stages.reduce((sum, s) => sum + s.staleCount, 0)

console.log('\n=== 种子完成 ===')
console.log(`账户 ${boardAfter.total}，阶段分布：${boardAfter.stages.filter((s) => s.count > 0).map((s) => `${s.label} ${s.count}`).join(' / ')}`)
console.log(`停滞 ${staleCount} 条（用于演示预警）`)
console.log(`邮箱：人名 ${finalKpi.emails.personal}，角色 ${finalKpi.emails.role}，全收 ${finalKpi.emails.catchall}，已验 ${finalKpi.emails.verified}`)
console.log(`人名邮箱占比 ${(finalKpi.metrics.personalEmailRatio * 100).toFixed(1)}%（目标 ${(finalKpi.targets.personalEmailRatio * 100).toFixed(0)}%）`)
console.log(`状态文件：${service.store.file}`)
