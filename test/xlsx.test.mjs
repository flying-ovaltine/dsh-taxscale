/**
 * xlsx 读写与表格导入自检：`node --test test/xlsx.test.mjs`
 *
 * 重点不是"能不能读到"，是**写出去再读回来必须一模一样**——
 * 中间任何一处 XML 转义、列号、共享字符串出错，都会在真实账表上变成串列。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { readXlsx, readTable, writeXlsx, tableToObject } from '../engine/xlsx.js'
import { buildZip, listZipEntries, crc32 } from '../engine/zip.js'
import { columnLetter, columnIndex, parseRef, escapeXml, unescapeXml } from '../engine/xlsx-xml.js'
import { parseCsv, parseRevenueTable, parseIncomeTable, parseBalanceTable, importWorkbook } from '../engine/import.js'
import { buildWorkbookSheets, exportTaxCsv, exportWorkbook } from '../engine/export.js'
import { computeAll } from '../engine/index.js'

const SAMPLE_PROFILE = {
  meta: { companyName: '样例科技有限公司', period: '2026-Q4', preparer: '张会计' },
  identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
  revenue: { items: [{ name: '技术服务', amount: 400000, rate: '1%' }] },
  stamps: [{ kind: 'technology', amount: 400000, vatSeparated: true }],
  cit: { profitTotal: 200000 },
}

/* ────────────────────────── 基础 ────────────────────────── */

test('列号转换：1→A，26→Z，27→AA', () => {
  assert.equal(columnLetter(1), 'A')
  assert.equal(columnLetter(26), 'Z')
  assert.equal(columnLetter(27), 'AA')
  assert.equal(columnLetter(52), 'AZ')
  assert.equal(columnIndex('A'), 1)
  assert.equal(columnIndex('Z'), 26)
  assert.equal(columnIndex('AA'), 27)
})

test('单元格引用解析', () => {
  assert.deepEqual(parseRef('B7'), { col: 2, row: 7 })
  assert.deepEqual(parseRef('AA100'), { col: 27, row: 100 })
  assert.equal(parseRef('7B'), null)
})

test('XML 转义往返：中文、引号、尖括号、& 都不能丢', () => {
  for (const raw of ['技术服务收入', 'a<b>c', 'x&y', '他说"好"', "it's"]) {
    assert.equal(unescapeXml(escapeXml(raw)), raw)
  }
})

test('CRC32 与已知值一致', () => {
  assert.equal(crc32(new TextEncoder().encode('')), 0)
  assert.equal(crc32(new TextEncoder().encode('a')), 0xe8b7be43)
  assert.equal(crc32(new TextEncoder().encode('abc')), 0x352441c2)
})

/* ────────────────────────── ZIP ────────────────────────── */

test('ZIP 往返：写入的条目都能列出来，内容不丢', () => {
  const zip = buildZip([
    { name: 'a.txt', data: '中文内容' },
    { name: 'dir/b.txt', data: 'second' },
  ])
  const entries = listZipEntries(zip)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].name, 'a.txt')
  assert.equal(entries[1].name, 'dir/b.txt')
  // STORED：raw 就是原文
  assert.equal(new TextDecoder().decode(entries[0].raw), '中文内容')
})

/* ────────────────────────── xlsx ────────────────────────── */

test('xlsx 往返：写出去再读回来，数值与文本都一致', () => {
  const bytes = writeXlsx([{
    name: '税额表',
    headerRows: 1,
    rows: [
      ['税种', '金额'],
      ['增值税', 4000],
      ['附加税费', 48],
    ],
  }])

  const { sheets, sheetNames } = readXlsx(bytes)
  assert.deepEqual(sheetNames, ['税额表'])
  assert.deepEqual(sheets[0].rows[0], ['税种', '金额'])
  assert.equal(sheets[0].rows[1][0], '增值税')
  assert.equal(sheets[0].rows[1][1], 4000)
})

test('xlsx 往返：中文字段名与特殊字符不串列', () => {
  const bytes = writeXlsx([{
    name: '测试',
    rows: [
      ['项目名称（元）', '是否含税'],
      ['技术服务 & 咨询', '是'],
      ['<特殊>字符', '否'],
    ],
  }])
  const table = readTable(bytes)
  assert.deepEqual(table.header, ['项目名称（元）', '是否含税'])
  assert.equal(table.rows[0]['项目名称（元）'], '技术服务 & 咨询')
  assert.equal(table.rows[1]['项目名称（元）'], '<特殊>字符')
})

test('xlsx 多表：表名与顺序保持', () => {
  const bytes = writeXlsx([
    { name: '封面', rows: [['a'], ['1']] },
    { name: '税额表', rows: [['b'], ['2']] },
    { name: '勾稽差异', rows: [['c'], ['3']] },
  ])
  const { sheetNames } = readXlsx(bytes)
  assert.deepEqual(sheetNames, ['封面', '税额表', '勾稽差异'])
})

test('xlsx 表名非法字符会被替换', () => {
  const bytes = writeXlsx([{ name: 'a/b:c*d', rows: [['x']] }])
  const { sheetNames } = readXlsx(bytes)
  assert.ok(!/[\/:*?[\]]/.test(sheetNames[0]))
})

test('xlsx 空单元格与中间空列不串位', () => {
  const bytes = writeXlsx([{
    name: 'S',
    rows: [
      ['A', '', 'C'],
      ['1', '', '3'],
    ],
  }])
  const { sheets } = readXlsx(bytes)
  assert.equal(sheets[0].rows[0][0], 'A')
  assert.equal(sheets[0].rows[0][2], 'C')
  assert.equal(sheets[0].rows[1][2], '3')
})

test('readTable 首行当表头并跳过空行', () => {
  const bytes = writeXlsx([{
    name: 'S',
    rows: [
      ['名称', '金额'],
      ['甲', 100],
      ['', ''],
      ['乙', 200],
    ],
  }])
  const table = readTable(bytes)
  assert.equal(table.rows.length, 2)
  assert.equal(table.rows[1]['名称'], '乙')
})

test('非 xlsx 字节会明确报错，不是静默返回空', () => {
  assert.throws(() => readXlsx(new Uint8Array([1, 2, 3, 4])), /不是有效的 xlsx/)
})

/* ────────────────────────── 导入 ────────────────────────── */

test('CSV 解析：引号内的逗号与换行', () => {
  const csv = '名称,金额\n"含,逗号的",100\n"含\n换行",200'
  const table = parseCsv(csv)
  assert.deepEqual(table.header, ['名称', '金额'])
  assert.equal(table.rows[0]['名称'], '含,逗号的')
  assert.equal(table.rows[1]['金额'], '200')
})

test('CSV 解析：去掉 BOM', () => {
  const table = parseCsv('\uFEFF名称,金额\n甲,1')
  assert.equal(table.header[0], '名称')
})

test('收入表解析：认列名、归一布尔、默认征收率', () => {
  const table = {
    header: ['项目名称', '金额（元）', '是否含税（是/否）', '征收率', '是否开专票（是/否）'],
    rows: [
      { '项目名称': '技术服务', '金额（元）': '400000', '是否含税（是/否）': '否', '征收率': '1%', '是否开专票（是/否）': '否' },
      { '项目名称': '设备销售', '金额（元）': '113000', '是否含税（是/否）': '是', '征收率': '', '是否开专票（是/否）': '是' },
    ],
  }
  const parsed = parseRevenueTable(table)
  assert.equal(parsed.items.length, 2)
  assert.equal(parsed.items[0].amount, 400000)
  assert.equal(parsed.items[0].inclusive, false)
  assert.equal(parsed.items[0].rate, '1%')
  assert.equal(parsed.items[1].inclusive, true)
  assert.equal(parsed.items[1].rate, '1%') // 空值默认
  assert.equal(parsed.items[1].specialInvoice, true)
  assert.deepEqual(parsed.missing, [])
})

test('收入表解析：缺必需列要说出来，不猜', () => {
  const parsed = parseRevenueTable({ header: ['名称'], rows: [{ '名称': '甲' }] })
  assert.ok(parsed.missing.includes('金额'))
  assert.ok(parsed.warnings[0].includes('缺少必需列'))
})

test('利润表解析：项目名映射到字段', () => {
  const parsed = parseIncomeTable({
    header: ['项目', '本期金额（元）'],
    rows: [
      { '项目': '营业收入', '本期金额（元）': '5000000' },
      { '项目': '营业成本', '本期金额（元）': '3000000' },
      { '项目': '净利润', '本期金额（元）': '800000' },
      { '项目': '研发费用', '本期金额（元）': '100000' },
    ],
  })
  assert.equal(parsed.income.revenue, 5000000)
  assert.equal(parsed.income.cost, 3000000)
  assert.equal(parsed.income.netProfit, 800000)
  assert.ok(parsed.unknown.includes('研发费用'))
})

test('资产负债表解析：资产/负债/权益映射', () => {
  const parsed = parseBalanceTable({
    header: ['项目', '期末余额'],
    rows: [
      { '项目': '资产总计', '期末余额': 10000000 },
      { '项目': '负债合计', '期末余额': 4000000 },
      { '项目': '所有者权益合计', '期末余额': 6000000 },
    ],
  })
  assert.equal(parsed.balance.totalAssets, 10000000)
  assert.equal(parsed.balance.totalLiabilities, 4000000)
  assert.equal(parsed.balance.totalEquity, 6000000)
})

test('整本导入：按表名分流到收入/进项/合同/三表', () => {
  const sheets = [
    { name: '收入明细', rows: [['项目名称', '金额'], ['技术服务', 400000]] },
    { name: '进项明细', rows: [['项目名称', '金额', '税率'], ['采购', 600000, '13%']] },
    { name: '合同台账', rows: [['税目', '合同金额', '是否分列增值税'], ['sale', 1130000, '是']] },
    { name: '利润表', rows: [['项目', '本期金额'], ['营业收入', 5000000]] },
    { name: '看不懂的表', rows: [['x'], ['y']] },
  ]
  const imported = importWorkbook(sheets)
  assert.equal(imported.patch.revenue.items.length, 1)
  assert.equal(imported.patch.revenue.inputs.length, 1)
  assert.equal(imported.patch.stamps.length, 1)
  assert.equal(imported.patch.statements.income.revenue, 5000000)
  assert.deepEqual(imported.unknownSheets, ['看不懂的表'])
  assert.ok(imported.warnings.some((w) => w.includes('未识别')))
})

/* ────────────────────────── 导出 ────────────────────────── */

test('导出工作簿：六张表齐全，数字能读回', () => {
  const result = computeAll(SAMPLE_PROFILE)
  const bytes = exportWorkbook(result)
  const { sheets, sheetNames } = readXlsx(bytes)
  assert.deepEqual(sheetNames, ['封面', '税额表', '增值税明细', '勾稽差异', '风险体检', '依据索引'])
  const taxSheet = sheets.find((s) => s.name === '税额表')
  assert.equal(taxSheet.rows[0][0], '税种')
  assert.ok(taxSheet.rows.length > 1)
})

test('导出工作簿：合计行等于税额表汇总', () => {
  const result = computeAll(SAMPLE_PROFILE)
  const sheets = buildWorkbookSheets(result)
  const taxRows = sheets.find((s) => s.name === '税额表').rows
  const last = taxRows[taxRows.length - 1]
  assert.equal(last[0], '合计')
  assert.equal(last[6], result.totals.payable)
})

test('导出 CSV：带 BOM、含合计行、金额不带千分位', () => {
  const result = computeAll(SAMPLE_PROFILE)
  const csv = exportTaxCsv(result)
  assert.ok(csv.startsWith('\uFEFF'))
  assert.ok(csv.includes('合计'))
  assert.ok(!csv.includes('4,000')) // 数字不能带千分位，否则 Excel 当文本
})

test('tableToObject：表头当键、空行过滤', () => {
  const table = tableToObject({
    rows: [['a', 'b'], [1, 2], ['', ''], [3, 4]],
  })
  assert.deepEqual(table.header, ['a', 'b'])
  assert.equal(table.rows.length, 2)
  assert.deepEqual(table.rows[0], { a: 1, b: 2 })
})
