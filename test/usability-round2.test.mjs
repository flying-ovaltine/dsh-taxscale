/**
 * 可用性测试第二轮：算税口径与导出链路的回归。
 * 覆盖：房产税减半/按季、印花税剥税、勾稽假高危、影响额口径、税种数、简报边界、期间继承。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeAll } from '../engine/index.js'
import { renderBrief } from '../engine/render.js'
import { summarize } from '../engine/reconcile.js'
import { propertyTax, stampDuty } from '../engine/other-taxes.js'
import { inheritProfile, addPeriod, emptyWorkspace, addClient } from '../client/store.js'

/* ── P1-3 / P1-4：房产税 ── */

test('房产税：小规模可享受六税两费减半', () => {
  const result = computeAll({
    identity: { taxpayer: 'small', cycle: 'quarter' },
    property: { fromValue: { originalValue: 20000000, deductRate: 0.3 } },
    halve: true,
  })
  const line = result.lines.find((l) => l.tax === '房产税' && l.item === '从价计征')
  assert.ok(line, '应有房产税从价行')
  // 2000万×70%×1.2%×(3/12)=42000，减半后 21000
  assert.equal(line.gross, 42000)
  assert.equal(line.relief, 21000, '房产税应享受六税两费减半')
  assert.equal(line.payable, 21000)
})

test('房产税：按季申报默认只算 3 个月，不是全年 12 个月', () => {
  const result = computeAll({
    identity: { taxpayer: 'small', cycle: 'quarter' },
    property: { fromValue: { originalValue: 2000000, deductRate: 0.3 } },
    halve: false,
  })
  const line = result.lines.find((l) => l.tax === '房产税' && l.item === '从价计征')
  // 2,000,000×70%×1.2% = 16,800/年，按季 = 4,200
  assert.equal(line.gross, 4200, '按季申报房产税应为全年 1/4')
  assert.ok(line.detail.some((d) => d.includes('3 个月')))
})

test('房产税：按月申报默认 1 个月，用户填了 months 以用户为准', () => {
  const line = propertyTax({ fromValue: { originalValue: 2000000, deductRate: 0.3 } }, { cycle: 'month' }).lines[0]
  assert.equal(line.gross, 1400, '按月应为 1 个月')
  const custom = propertyTax({ fromValue: { originalValue: 2000000, deductRate: 0.3, months: 6 } }, { cycle: 'month' }).lines[0]
  assert.equal(custom.gross, 8400, '用户显式填 months 时以用户为准')
})

/* ── P1-5：印花税剥税（只认合同列明的税额，不按税率反推） ── */

test('印花税：勾了分列并填了列明税额时按税额扣减', () => {
  const lines = stampDuty([{ kind: 'sale', amount: 1130000, vatSeparated: true, vatAmount: 130000 }], {}).lines
  assert.equal(lines[0].basis, 1000000)
})

test('印花税：勾了分列却没填税额时按合同全额计税并提醒，绝不反推', () => {
  const r = stampDuty([{ kind: 'sale', amount: 970000, vatSeparated: true }], {})
  assert.equal(r.lines[0].basis, 970000, '没填列明税额必须按全额，不能自己造税额')
  assert.ok(r.warns.some((w) => w.includes('没填列明的税额')))
})

/* ── P2-7：勾稽房产税假高危 ── */

test('勾稽 X-06：账面200万 vs 计税余值140万（按70%扣）不应判高危', () => {
  const result = computeAll({
    identity: { taxpayer: 'small', cycle: 'quarter' },
    statements: { property: { originalValue: 2000000, taxOriginalValue: 1400000 } },
  })
  const x06 = result.reconciliation.findings.find((f) => f.id === 'X-06')
  assert.ok(x06)
  assert.notEqual(x06.severity, 'high', '按70%扣除后的余值差不该判高危')
})

test('勾稽 X-06：账面200万 vs 计税100万（差额100万）仍应判高危', () => {
  const result = computeAll({
    statements: { property: { originalValue: 2000000, taxOriginalValue: 1000000 } },
  })
  const x06 = result.reconciliation.findings.find((f) => f.id === 'X-06')
  assert.equal(x06.severity, 'high')
})

/* ── P2-8：影响额只算差异项 ── */

test('勾稽影响额：不含标为通过的项', () => {
  const findings = [
    { severity: 'high', diff: 80000 },
    { severity: 'warn', diff: 100 },
    { severity: 'ok', diff: 970000 }, // 通过项，差额不该计入
  ]
  const s = summarize(findings)
  assert.equal(s.affectedAmount, 80100)
})

/* ── P2-9：税种数 ── */

test('税种数：个税工资+年终奖只算一个税种', () => {
  const result = computeAll({
    payroll: { monthlyIncome: 25000, month: 12, bonus: 120000 },
  })
  assert.equal(result.taxCount, result.involvedTaxes.length)
  const iitCount = result.involvedTaxes.filter((x) => x.includes('个人所得税')).length
  assert.equal(iitCount, 1, '个人所得税只能算一个税种')
})

/* ── P2-10：简报边界 ── */

test('简报尾部不再混入给 AI 的指令', () => {
  const brief = renderBrief(computeAll({ identity: { taxpayer: 'small' } }))
  assert.ok(!brief.includes('tax-filing'), '简报不应出现 tax-filing 技能名')
  assert.ok(!brief.includes('请按'), '简报不应出现给 AI 的指令')
  assert.ok(brief.includes('非鉴证意见'), '简报应有中性边界声明')
})

/* ── P2-11 / 次要：期间继承 ── */

test('新建期间：继承企业名/行业/身份/人数/资产，不继承收入合同', () => {
  const template = {
    meta: { companyName: '甲公司', preparer: '小王', period: '2026-Q4' },
    identity: { taxpayer: 'general', cycle: 'quarter', industry: '制造', employeeCount: 30, assetTotal: 10000000, cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 400000 }], addDeductionRate: '5' },
    stamps: [{ kind: 'sale', amount: 970000 }],
    halve: true,
  }
  const next = inheritProfile(template, '2027-Q1')
  assert.equal(next.meta.companyName, '甲公司')
  assert.equal(next.meta.period, '2027-Q1')
  assert.equal(next.identity.industry, '制造')
  assert.equal(next.identity.employeeCount, 30)
  assert.equal(next.identity.assetTotal, 10000000)
  assert.equal(next.identity.taxpayer, 'general')
  assert.equal(next.halve, true)
  assert.deepEqual(next.revenue.items, [], '收入不能继承')
  assert.deepEqual(next.stamps, [], '合同不能继承')
})

test('新建客户：第一个期间有当前季标签，不叫未命名期间', () => {
  const { workspace, clientId } = addClient(emptyWorkspace(), '新客户')
  const client = workspace.clients.find((c) => c.id === clientId)
  assert.match(client.periods[0].label, /^\d{4}-Q[1-4]$/, '新客户期间应有季度标签')
})

test('addPeriod：传模板时继承客户级设定', () => {
  const { workspace, clientId } = addClient(emptyWorkspace(), '甲公司')
  const client = workspace.clients.find((c) => c.id === clientId)
  const template = {
    ...client.periods[0].profile,
    meta: { companyName: '甲公司', period: '2026-Q3' },
    identity: { taxpayer: 'general', industry: '制造', employeeCount: 20 },
  }
  const { workspace: next, periodId } = addPeriod(workspace, clientId, '2026-Q4', template)
  const added = next.clients.find((c) => c.id === clientId).periods.find((p) => p.id === periodId)
  assert.equal(added.profile.meta.companyName, '甲公司')
  assert.equal(added.profile.identity.industry, '制造')
})
