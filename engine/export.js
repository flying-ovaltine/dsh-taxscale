/**
 * 表格导出：把测算结果写成 xlsx（多 sheet）或 CSV。
 *
 * 底稿的 sheet 划分对应会计实际填表的顺序：
 *   1 封面  2 税额表  3 增值税明细  4 勾稽差异  5 风险体检  6 依据索引
 */

import { fmt, pct, round2 } from './util.js'
import { writeXlsx } from './xlsx.js'

/**
 * 税额表里要显示哪些行：
 *   过程行（销项/进项/加计抵减）保留——会计要看；
 *   纯过渡行（应纳税所得额，金额全为零）不显示——容易被当成税额。
 */
function displayLines(result) {
  return result.lines.filter((line) => !(
    line.component !== true
    && line.gross === 0
    && line.relief === 0
    && line.payable === 0
    && /应纳税所得额/.test(line.item)
  ))
}

/** 把结果整理成若干张 sheet 的行数据。 */
export function buildWorkbookSheets(result) {
  const sheets = []
  const m = result.meta

  sheets.push({
    name: '封面',
    headerRows: 1,
    columnWidths: [22, 42],
    rows: [
      ['项', '内容'],
      ['测算对象', m.companyName],
      ['纳税人身份', result.identity.taxpayer === 'general' ? '一般纳税人' : '小规模纳税人'],
      ['申报期', result.identity.cycle === 'month' ? '按月' : '按季'],
      ['所属期间', m.period || '—'],
      ['编制人', m.preparer || '—'],
      ['编制日期', result.generatedAt.slice(0, 10)],
      ['政策截止日', result.policyAsOf],
      ['本期应纳税费合计', result.totals.payable],
      ['底稿性质', '技术性测算，非鉴证意见、非审计报告'],
    ],
  })

  sheets.push({
    name: '税额表',
    headerRows: 1,
    columnWidths: [16, 34, 18, 18, 16, 14, 16],
    rows: [
      ['税种', '项目', '计税依据', '税率/征收率', '法定税额', '减免', '实缴'],
      ...displayLines(result).map((line) => [
        line.component === true ? `${line.tax}（过程）` : line.tax,
        line.item,
        round2(line.basis),
        line.rateNote || (line.rate !== null ? pct(line.rate) : ''),
        round2(line.gross),
        round2(line.relief),
        round2(line.payable),
      ]),
      ['合计', '', '', '', round2(result.totals.gross), round2(result.totals.relief), round2(result.totals.payable)],
    ],
  })

  const vatRows = [['税种', '项目', '计税依据', '税额']]
  if (result.vat.taxpayer === 'general') {
    vatRows.push(['销项', '不含税销售额合计', round2(result.vat.outputNet), ''])
    for (const row of result.vat.outRows) {
      vatRows.push(['销项', row.name, round2(row.net), round2(row.tax)])
    }
    for (const row of result.vat.inRows) {
      vatRows.push(['进项', row.name, round2(row.net), round2(row.deductible)])
    }
    vatRows.push(['留抵', '期初留抵', '', round2(result.vat.carryForwardIn)])
    vatRows.push(['留抵', '期末留抵', '', round2(result.vat.carryForwardOut)])
    vatRows.push(['应纳', '本期应纳增值税', round2(result.vat.outputNet), round2(result.vat.payable)])
  } else {
    vatRows.push(['小规模', `申报期 ${result.vat.cycle === 'month' ? '按月' : '按季'}`, '起征点', round2(result.vat.threshold)])
    vatRows.push(['小规模', '本期销售额', '', round2(result.vat.totalNet)])
    vatRows.push(['小规模', result.vat.overThreshold ? '已超起征点，全额计税' : '未超起征点，免征', '', round2(result.vat.payable)])
    for (const line of result.vat.lines) {
      vatRows.push(['明细', line.item, round2(line.basis), round2(line.payable)])
    }
  }
  sheets.push({ name: '增值税明细', headerRows: 1, columnWidths: [14, 36, 18, 16], rows: vatRows })

  const findings = result.reconciliation.findings
  sheets.push({
    name: '勾稽差异',
    headerRows: 1,
    columnWidths: [12, 36, 46, 16, 10],
    rows: [
      ['编号', '差异项', '等式', '差额', '等级'],
      ...findings.map((item) => [
        item.id,
        item.title,
        item.equation,
        round2(item.diff),
        item.severity === 'high' ? '高' : (item.severity === 'warn' ? '中' : '通过'),
      ]),
    ],
  })

  sheets.push({
    name: '风险体检',
    headerRows: 1,
    columnWidths: [10, 16, 40, 12, 50],
    rows: [
      ['编号', '维度', '检查项', '状态', '说明'],
      ...result.checklist.map((row) => [
        row.id,
        row.dimension,
        row.item,
        row.status === 'high' ? '红灯' : (row.status === 'warn' ? '黄灯' : (row.status === 'ok' ? '绿灯' : '未判定')),
        row.note || '',
      ]),
    ],
  })

  // 依据索引：按文号聚合，避免同一文号在税种行里反复出现、注解重复。
  // 一个文号只列一行，注明它支持哪些税种/项目。
  const citeMap = new Map()
  for (const line of result.lines) {
    for (const cite of line.citations || []) {
      if (!citeMap.has(cite)) citeMap.set(cite, { taxes: new Set(), notes: new Set() })
      const entry = citeMap.get(cite)
      entry.taxes.add(`${line.tax}·${line.item}`)
      for (const note of (line.warn || [])) entry.notes.add(note)
    }
  }
  const citeRows = [['依据文号', '适用税种/项目', '备注']]
  for (const [cite, entry] of citeMap) {
    citeRows.push([cite, [...entry.taxes].join('；'), [...entry.notes].join(' / ')])
  }
  sheets.push({ name: '依据索引', headerRows: 1, columnWidths: [70, 50, 50], rows: citeRows })

  return sheets
}

/** 导出 xlsx 的字节。 */
export function exportWorkbook(result) {
  return writeXlsx(buildWorkbookSheets(result))
}

/** 导出税额表 CSV（带 BOM，Excel 直接打开不乱码）。 */
export function exportTaxCsv(result) {
  const header = ['税种', '项目', '计税依据', '税率/征收率', '法定税额', '减免', '实缴']
  const rows = displayLines(result).map((line) => [
    line.component === true ? `${line.tax}（过程）` : line.tax,
    line.item,
    round2(line.basis),
    line.rateNote || (line.rate !== null ? pct(line.rate) : ''),
    round2(line.gross),
    round2(line.relief),
    round2(line.payable),
  ])
  rows.push(['合计', '', '', '', round2(result.totals.gross), round2(result.totals.relief), round2(result.totals.payable)])

  const lines = [header, ...rows].map((row) => row.map(csvCell).join(','))
  return '\uFEFF' + lines.join('\r\n')
}

function csvCell(value) {
  const text = String(value ?? '')
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}
