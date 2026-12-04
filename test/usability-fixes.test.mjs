/**
 * 可用性测试报告 13 项缺陷的引擎层回归。
 * 覆盖：P1-3 六税两费资格、P2-1 风险体检 A1、P2-4 依据索引去重、P2-5 人数异常。
 * P0/P1 的界面类缺陷（原生弹窗、进项按钮、滚动、复制）由 client.test/host-smoke/GUI 实测覆盖。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { computeAll, resolveHalveEligibility, smallMicroCheck } from '../engine/index.js'
import { buildWorkbookSheets } from '../engine/export.js'
import { sanityCheck } from '../engine/sanity.js'

/* ── P1-3：六税两费减半资格 ── */

test('六税两费：小规模默认有资格，减半生效', () => {
  const decision = resolveHalveEligibility(
    { halve: true },
    { taxpayer: 'small' },
    {},
  )
  assert.equal(decision.eligible, true)
  assert.equal(decision.halve, true)
})

test('六税两费：一般纳税人勾了但无小微资格 → 强制不减半并说明', () => {
  const decision = resolveHalveEligibility(
    { halve: true },
    { taxpayer: 'general', employeeCount: 500, assetTotal: 80000000, restrictedIndustry: false },
    { taxableIncome: 5000000 },
  )
  assert.equal(decision.eligible, false)
  assert.equal(decision.halve, false, '没资格就必须强制关掉减半')
  assert.ok(decision.note.includes('不满足小微资格'))
  assert.ok(decision.note.includes('按不减半计算'))
})

test('六税两费：一般纳税人三项指标全空也不放行减半（复核第1条）', () => {
  const decision = resolveHalveEligibility(
    { halve: true },
    { taxpayer: 'general' },
    {},
  )
  assert.equal(decision.halve, false, '一项指标都没填，绝不能拿到减半')
  assert.ok(decision.note.includes('还没填'))
})

test('六税两费：一般纳税人满足小微三项 → 可减半', () => {
  const decision = resolveHalveEligibility(
    { halve: true },
    { taxpayer: 'general', employeeCount: 50, assetTotal: 20000000, restrictedIndustry: false },
    { taxableIncome: 1000000 },
  )
  assert.equal(decision.eligible, true)
  assert.equal(decision.halve, true)
})

test('computeAll：一般纳税人无小微资格，附加税费不减半且给警告', () => {
  const result = computeAll({
    identity: { taxpayer: 'general', cycle: 'month', employeeCount: 500, assetTotal: 80000000 },
    revenue: { outputs: [{ name: '销售', net: 1000000, rate: 0.13 }] },
    halve: true,
    cit: { taxableIncome: 5000000 },
  })
  const surcharges = result.lines.filter((line) => ['城市维护建设税', '教育费附加', '地方教育附加'].includes(line.tax))
  assert.ok(surcharges.length > 0, '应算出附加税费')
  assert.ok(surcharges.every((line) => line.relief === 0 || line.reliefNote.indexOf('六税两费') === -1),
    '无资格时附加税费不应有六税两费减免')
  assert.ok(result.warnings.some((w) => w.includes('不满足资格') || w.includes('按不减半计算')),
    '应给出不满足资格的警告')
})

/* ── P2-1：风险体检 A1 ── */

test('风险体检 A1：已算出年化销售额，不再显示未判定', () => {
  const result = computeAll({
    identity: { taxpayer: 'small', cycle: 'quarter' },
    revenue: { items: [{ name: '服务', amount: 400000, rate: '1%' }] },
  })
  const a1 = result.checklist.find((row) => row.id === 'A1')
  assert.ok(a1, '应有 A1 检查项')
  assert.notEqual(a1.status, 'skip', '已算出年化销售额就不该再是未判定')
  // 季 40 万 × 4 = 年化 160 万，未超 500 万，小规模身份匹配 → ok
  assert.equal(a1.status, 'ok')
  assert.ok(a1.note.includes('年化销售额'))
})

test('风险体检 A1：小规模年化超 500 万 → 高危', () => {
  const result = computeAll({
    identity: { taxpayer: 'small', cycle: 'quarter' },
    revenue: { items: [{ name: '服务', amount: 2000000, rate: '1%' }] },
  })
  const a1 = result.checklist.find((row) => row.id === 'A1')
  assert.equal(a1.status, 'high')
  assert.ok(a1.note.includes('应登记为一般纳税人'))
})

test('风险体检 A1：完全没录入销售额 → 才是未判定', () => {
  const result = computeAll({ identity: { taxpayer: 'small', cycle: 'quarter' } })
  const a1 = result.checklist.find((row) => row.id === 'A1')
  assert.equal(a1.status, 'skip')
})

/* ── P2-4：依据索引按文号去重 ── */

test('依据索引：同一文号只列一行，不重复注解', () => {
  const result = computeAll({
    identity: { taxpayer: 'general', cycle: 'month' },
    revenue: {
      outputs: [{ name: '销售A', net: 200000, rate: 0.13 }, { name: '销售B', net: 100000, rate: 0.09 }],
      inputs: [{ name: '采购', net: 50000, rate: 0.13 }],
    },
  })
  const sheets = buildWorkbookSheets(result)
  const cite = sheets.find((s) => s.name === '依据索引')
  const docColumn = cite.rows.slice(1).map((row) => row[0])
  const unique = new Set(docColumn)
  assert.equal(docColumn.length, unique.size, '同一依据文号不该重复出现')
})

/* ── P2-5：人数/资产异常值 ── */

test('人数填 120000：给出明显异常提醒', () => {
  const result = computeAll({ identity: { taxpayer: 'general', employeeCount: 120000 } })
  assert.ok(result.warnings.some((w) => w.includes('从业人数') && w.includes('多填了零')))
})

test('人数正常值不误报', () => {
  const result = computeAll({ identity: { taxpayer: 'general', employeeCount: 50, assetTotal: 20000000 } })
  assert.ok(!result.warnings.some((w) => w.includes('多填了零')))
})
