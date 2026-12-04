/**
 * 金额数量级校验自检：`node --test test/sanity.test.mjs`
 *
 * 校验的是"输入错了"这类问题，不是税额本身。规则钉死在这里：
 * 多填零、税率选错、累计当单月、利润当收入，都要能抓出来，但不能误伤真实大额业务。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { sanityCheck } from '../engine/sanity.js'
import { computeAll } from '../engine/index.js'

function run(profile) {
  const result = computeAll(profile)
  return { result, sanity: sanityCheck(profile, result) }
}

test('单笔收入远超三表收入：提醒漏填或口径搞混', () => {
  const { sanity } = run({
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 50000000, rate: '1%' }] },
    statements: { income: { revenue: 500000 } },
  })
  assert.ok(sanity.some((w) => w.includes('营业收入')), '应提醒收入口径异常')
})

test('税额占比过高：提醒税率或基础填错', () => {
  const { sanity } = run({
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 100000, rate: '1%' }] },
    // 用 statements 制造税额/基础比例失衡：实际上单笔 10 万、税率 1% 不会触发，这里测的是税率选错场景
  })
  // 上面的正常数据不该触发"占比过高"
  assert.ok(!sanity.some((w) => w.includes('同时这么高')))

  // 税率选错：13 亿对 1 亿收入 → 占比异常
  const bad = run({
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 100000000, rate: '100%' }] },
  })
  assert.ok(bad.sanity.some((w) => w.includes('同时这么高') || w.includes('税率')), '税率选错应被提醒')
})

test('个税月工资超百万：提醒可能是累计数当单月', () => {
  const { sanity } = run({
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    payroll: { month: 12, monthlyIncome: 5000000 },
  })
  assert.ok(sanity.some((w) => w.includes('单月数')), '月薪超百万应提醒')
})

test('利润率异常高：提醒可能把收入当利润', () => {
  const { sanity } = run({
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 1000000, rate: '1%' }] },
    cit: { profitTotal: 900000 },
    statements: { income: { revenue: 1000000 } },
  })
  assert.ok(sanity.some((w) => w.includes('利润率')), '利润率 90% 应提醒')
})

test('正常小额业务不误报', () => {
  const { sanity } = run({
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city', employeeCount: 20, assetTotal: 5000000 },
    revenue: { items: [{ name: '服务', amount: 400000, rate: '1%' }] },
    statements: { income: { revenue: 400000 } },
  })
  assert.equal(sanity.length, 0, `不应有误报：${sanity.join(' | ')}`)
})

test('未填从业人数或资产总额：提示小微资格按未提供处理', () => {
  const { sanity } = run({
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 400000, rate: '1%' }] },
  })
  assert.ok(sanity.some((w) => w.includes('从业人数')), '缺身份数据应提醒')
})

test('sanity 结果并入 computeAll.warnings', () => {
  const result = computeAll({
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 50000000, rate: '1%' }] },
    statements: { income: { revenue: 500000 } },
  })
  assert.ok(result.warnings.some((w) => w.includes('营业收入')), '校验警告应出现在 result.warnings')
})
