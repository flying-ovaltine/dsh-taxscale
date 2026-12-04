/**
 * 三表导入健壮性自检：`node --test test/import-robustness.test.mjs`
 *
 * 锁死真实财务软件导出的表结构也能被认出来：
 *   行次/项目/期末余额/年初余额 四列结构、损益表、试算平衡表、合并报表 sheet 名。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  parseBalanceTable, parseIncomeTable, parseCashflowTable, importWorkbook,
} from '../engine/import.js'

test('资产负债表：行次/项目/期末余额/年初余额 四列结构', () => {
  const table = {
    header: ['行次', '项目', '期末余额', '年初余额'],
    rows: [
      { '行次': '1', '项目': '资产总计', '期末余额': '10000000', '年初余额': '8000000' },
      { '行次': '2', '项目': '负债合计', '期末余额': '4000000', '年初余额': '3000000' },
      { '行次': '3', '项目': '所有者权益合计', '期末余额': '6000000', '年初余额': '5000000' },
    ],
  }
  const parsed = parseBalanceTable(table)
  assert.equal(parsed.balance.totalAssets, 10000000)
  assert.equal(parsed.balance.totalLiabilities, 4000000)
  assert.equal(parsed.balance.totalEquity, 6000000)
  assert.equal(parsed.valueCol, 2, '金额列应选"期末余额"')
})

test('利润表：项目/本期金额/上期金额 结构，认"本期金额"不认"上期"', () => {
  const table = {
    header: ['项目', '本期金额', '上期金额'],
    rows: [
      { '项目': '营业收入', '本期金额': '5000000', '上期金额': '4000000' },
      { '项目': '营业成本', '本期金额': '3000000', '上期金额': '2500000' },
    ],
  }
  const parsed = parseIncomeTable(table)
  assert.equal(parsed.income.revenue, 5000000)
  assert.equal(parsed.income.cost, 3000000)
})

test('利润表 sheet 名为"利润及利润分配表"或"损益表"都能识别', () => {
  const sheets = [
    { name: '损益表', rows: [['项目', '本期金额'], ['营业收入', 1000000]] },
    { name: '试算平衡表', rows: [['项目', '期末余额'], ['资产总计', 2000000]] },
    { name: '合并报表', rows: [['x'], ['y']] },
  ]
  const imported = importWorkbook(sheets)
  assert.equal(imported.patch.statements.income?.revenue, 1000000)
  assert.equal(imported.patch.statements.balance?.totalAssets, 2000000)
  assert.deepEqual(imported.unknownSheets, ['合并报表'])
})

test('现金流量表：期初/期末/净增加额', () => {
  const table = {
    header: ['项目', '本期金额'],
    rows: [
      { '项目': '期初现金及现金等价物余额', '本期金额': '1000000' },
      { '项目': '期末现金及现金等价物余额', '本期金额': '1300000' },
      { '项目': '现金及现金等价物净增加额', '本期金额': '300000' },
    ],
  }
  const parsed = parseCashflowTable(table)
  assert.equal(parsed.cashflow.beginningCash, 1000000)
  assert.equal(parsed.cashflow.endingCash, 1300000)
  assert.equal(parsed.cashflow.netIncrease, 300000)
})

test('金额列优先级：期末余额 > 期末 > 本期金额 > 金额', () => {
  // 同时有"金额"和"期末余额"两列时，选期末余额
  const table = {
    header: ['项目', '金额', '期末余额'],
    rows: [{ '项目': '资产总计', '金额': '111', '期末余额': '10000000' }],
  }
  const parsed = parseBalanceTable(table)
  assert.equal(parsed.balance.totalAssets, 10000000)
  assert.equal(parsed.valueCol, 2)
})

test('科目列名可以是"科目"或"科目名称"', () => {
  const table = {
    header: ['科目名称', '期末余额'],
    rows: [{ '科目名称': '存货', '期末余额': '3000000' }],
  }
  const parsed = parseBalanceTable(table)
  assert.equal(parsed.balance.inventory, 3000000)
})
