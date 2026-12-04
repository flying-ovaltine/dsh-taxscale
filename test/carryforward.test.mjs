/**
 * 跨期结转自检：`node --test test/carryforward.test.mjs`
 *
 * 规则钉死在这里：留抵跨年不清零、累计预扣跨年归零、企税已预缴带过去、亏损余额带过去。
 * 这些是报税的硬规则，改错一处，下一期的数就全错。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  periodYear, sameYear, nextPeriod, extractCarryForward, applyCarryForward, rollForward, rollForwardFresh,
} from '../engine/carryforward.js'
import { computeAll } from '../engine/index.js'

/* ────────────── 期间解析 ────────────── */

test('期间年份：认 Q 期、月期、裸年份', () => {
  assert.equal(periodYear('2026-Q4'), 2026)
  assert.equal(periodYear('2026-11'), 2026)
  assert.equal(periodYear('2026'), 2026)
  assert.equal(periodYear('2026年4季度'), 2026)
  assert.equal(periodYear(''), null)
  assert.equal(periodYear('Q4'), null)
})

test('同年判断：跨年返回 false，认不出返回 null', () => {
  assert.equal(sameYear('2026-Q4', '2027-Q1'), false)
  assert.equal(sameYear('2026-Q1', '2026-Q4'), true)
  assert.equal(sameYear('2026', '2027'), false)
  assert.equal(sameYear('Q4', '2026-Q4'), null)
})

test('下一期：季度跨年、月度跨年、常规递增', () => {
  assert.equal(nextPeriod('2026-Q4'), '2027-Q1')
  assert.equal(nextPeriod('2026-Q1'), '2026-Q2')
  assert.equal(nextPeriod('2026-12'), '2027-01')
  assert.equal(nextPeriod('2026-11'), '2026-12')
  assert.equal(nextPeriod(''), '')
})

/* ────────────── 结转提取 ────────────── */

test('一般纳税人：期末留抵被提取为结转值', () => {
  const result = computeAll({
    meta: { period: '2026-Q4' },
    identity: { taxpayer: 'general', cycle: 'month', cityLevel: 'city' },
    revenue: {
      outputs: [{ name: '销售', net: 100000, rate: 0.13 }],
      inputs: [{ name: '采购', net: 500000, rate: 0.13 }],
    },
  })
  const carry = extractCarryForward(result)
  // 13000 销项 − 65000 进项 = 52000 留抵
  assert.equal(carry.vatCarryForward, 52000)
  assert.equal(carry.year, 2026)
})

test('工资累计预扣：提取累计已预扣与月份', () => {
  const result = computeAll({
    meta: { period: '2026-03' },
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    payroll: { month: 3, monthlyIncome: 30000, cumulativeSpecial: 6000 },
  })
  const carry = extractCarryForward(result)
  assert.equal(carry.iitMonth, 3)
  assert.ok(carry.iitCumulativePrepaid > 0, '累计已预扣应为正')
})

test('企税已预缴：应补时结转 = 已预缴 + 应补', () => {
  const result = computeAll({
    meta: { period: '2026-Q4' },
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    cit: { profitTotal: 2000000, prepaid: 50000 },
  })
  const carry = extractCarryForward(result)
  // 小微 5% → 应纳 10 万，已预缴 5 万，应补 5 万，结转已预缴 = 10 万
  assert.equal(carry.citPrepaid, 100000)
})

/* ────────────── 结转应用 ────────────── */

test('留抵结转：跨年不清零', () => {
  const profile = {
    meta: { period: '2026-Q4', companyName: 'A' },
    identity: { taxpayer: 'general', cycle: 'month' },
    revenue: { outputs: [], inputs: [] },
  }
  const carry = { period: '2026-Q4', year: 2026, vatCarryForward: 52000 }
  const next = applyCarryForward(profile, carry, '2027-Q1')
  assert.equal(next.revenue.carryForward, '52000', '留抵跨年必须保留')
  assert.equal(next.meta.period, '2027-Q1')
})

test('累计预扣结转：同一年内月份 +1、带累计', () => {
  const profile = {
    meta: { period: '2026-03' },
    payroll: { month: 3, monthlyIncome: 30000, cumulativeSpecial: 6000 },
  }
  const carry = { period: '2026-03', year: 2026, iitMonth: 3, iitCumulativePrepaid: 4080 }
  const next = applyCarryForward(profile, carry, '2026-04')
  assert.equal(next.payroll.month, 4)
  assert.equal(next.payroll.cumulativePrepaid, '4080')
})

test('累计预扣结转：跨年月份归 1、累计归零', () => {
  const profile = {
    meta: { period: '2026-12' },
    payroll: { month: 12, monthlyIncome: 30000, cumulativeSpecial: 6000, cumulativePrepaid: '20000' },
  }
  const carry = { period: '2026-12', year: 2026, iitMonth: 12, iitCumulativePrepaid: 50000 }
  const next = applyCarryForward(profile, carry, '2027-01')
  assert.equal(next.payroll.month, 1, '跨年月份回到 1')
  assert.equal(next.payroll.cumulativePrepaid, '', '跨年累计预扣归零')
  // 长期设定要保留
  assert.equal(next.payroll.monthlyIncome, 30000)
})

test('企税已预缴：跨年归零（本年累计口径，A200000 表每年从零开始）', () => {
  const profile = { meta: { period: '2026-Q4' }, cit: { profitTotal: '2000000', prepaid: '100000' } }
  const carry = { period: '2026-Q4', year: 2026, citPrepaid: 100000 }
  // 2026-Q4 → 2027-Q1 跨年，已预缴应归零
  const next = applyCarryForward(profile, carry, '2027-Q1')
  assert.equal(next.cit.prepaid, '', '企税已预缴跨年必须归零')
  // 同一年内则保留
  const profile2 = { meta: { period: '2026-Q3' }, cit: { prepaid: '80000' } }
  const carry2 = { period: '2026-Q3', year: 2026, citPrepaid: 80000 }
  const next2 = applyCarryForward(profile2, carry2, '2026-Q4')
  assert.equal(next2.cit.prepaid, '80000', '同一年内企税已预缴应保留')
})

test('亏损余额结转带过去，且跨年时提醒核对结转年限', () => {
  const profile = { meta: { period: '2026-Q4' }, cit: {} }
  const carry = { period: '2026-Q4', year: 2026, lossAvailable: 800000 }
  const next = applyCarryForward(profile, carry, '2027-Q1')
  assert.equal(next.cit.lossAvailable, '800000')
  // 跨年结转亏损：必须提醒核对剩余年限，不能让用户以为亏损永久有效
  assert.ok(next.carryNotes && next.carryNotes.some((n) => n.includes('超期作废')), '跨年结转亏损应提醒核对年限')
})

test('期间格式认不出时：不动月份与累计，交给使用者', () => {
  const profile = { meta: { period: '某期' }, payroll: { month: 5, cumulativePrepaid: '123' } }
  const carry = { period: '某期', year: null, iitMonth: 5, iitCumulativePrepaid: 999 }
  const next = applyCarryForward(profile, carry, '下一期')
  assert.equal(next.payroll.month, 5, '认不出年份时月份不动')
  assert.equal(next.payroll.cumulativePrepaid, '123', '认不出年份时累计不动')
})

/* ────────────── 结转不复制本期发生额 ────────────── */

test('结转下一期：清空收入/进项/合同/三表，只留结转字段与身份设定', () => {
  const profile = {
    meta: { companyName: '甲公司', period: '2026-Q4', preparer: '小王' },
    identity: { taxpayer: 'general', cycle: 'quarter', industry: '制造', employeeCount: 30, assetTotal: 10000000 },
    revenue: {
      items: [{ name: '服务', amount: 400000, rate: '1%' }],
      outputs: [{ name: '销售', net: 850000, rate: 0.13 }],
      inputs: [{ name: '采购', net: 120000, rate: 0.13 }],
      carryForward: '',
    },
    stamps: [{ kind: 'sale', amount: 970000 }],
    property: { fromValue: { originalValue: 2000000 } },
    payroll: { month: 12, monthlyIncome: 25000, cumulativeIncome: 300000, bonus: 120000 },
    statements: { income: { revenue: 850000 } },
    cit: { profitTotal: 100000, prepaid: 5000 },
  }
  const result = computeAll(profile)
  const next = rollForwardFresh(profile, result, '2027-Q1')

  // 本期发生额全部清空，避免下一期重复申报
  assert.deepEqual(next.revenue.items, [])
  assert.deepEqual(next.revenue.outputs, [], '销项收入不能带到下一期')
  assert.deepEqual(next.revenue.inputs, [], '进项不能带到下一期')
  assert.deepEqual(next.stamps, [], '合同台账不能带到下一期')
  assert.equal(next.payroll.monthlyIncome, '', '本月工资不能带')
  assert.equal(next.payroll.bonus, '', '年终奖不能带')
  assert.equal(next.statements.income, undefined, '三表读数不能带')

  // 身份设定保留（P2-11 继承）
  assert.equal(next.meta.companyName, '甲公司')
  assert.equal(next.meta.preparer, '小王')
  assert.equal(next.identity.taxpayer, 'general')
  assert.equal(next.identity.industry, '制造')
  assert.equal(next.identity.employeeCount, 30)
  assert.equal(next.property.fromValue.originalValue, 2000000, '房产设定是长期设定，保留')

  // 结转字段照常写入
  assert.equal(next.cit.prepaid, '', '跨年企税已预缴归零')
})

test('期末留抵用完后结转：下一期期初留抵必须清空，不能残留造成重复抵扣', () => {
  const profile = {
    meta: { period: '2026-Q3' },
    identity: { taxpayer: 'general', cycle: 'month' },
    revenue: { carryForward: '50000', outputs: [{ net: 100000, rate: 0.13 }], inputs: [{ net: 100000, rate: 0.13 }] },
  }
  // 销项=进项，期初留抵 50000 未实际抵扣完——构造一个 carryForwardOut=0 的结果
  const carry = { period: '2026-Q3', year: 2026, vatCarryForward: 0 }
  const next = applyCarryForward(profile, carry, '2026-Q4')
  assert.equal(next.revenue.carryForward, '', '本期期末留抵为 0 时，下一期期初必须写空，不能留着旧的 50000')
})

/* ────────────── 端到端 rollForward ────────────── */

test('rollForward：一般纳税人留抵滚进下一期，下一期算对', () => {
  const profile = {
    meta: { companyName: 'B', period: '2026-Q4' },
    identity: { taxpayer: 'general', cycle: 'month', cityLevel: 'city' },
    revenue: {
      outputs: [{ name: '销售', net: 100000, rate: 0.13 }],
      inputs: [{ name: '采购', net: 500000, rate: 0.13 }],
    },
  }
  const result = computeAll(profile)
  assert.equal(result.vat.carryForwardOut, 52000)

  const nextProfile = rollForward(profile, result, '2027-Q1')
  // 下一期同样的进项，留抵继续累计
  const nextResult = computeAll(nextProfile)
  assert.equal(nextResult.vat.carryForwardOut, 104000, '留抵应跨期累计')
})

test('rollForward：累计预扣跨年归零，不带着上一年的数', () => {
  const profile = {
    meta: { period: '2026-12' },
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    payroll: { month: 12, monthlyIncome: 30000, cumulativeSpecial: 6000, cumulativePrepaid: '18000' },
  }
  const result = computeAll(profile)
  const nextProfile = rollForward(profile, result, '2027-01')
  assert.equal(nextProfile.payroll.month, 1)
  assert.equal(nextProfile.payroll.cumulativePrepaid, '')
})
