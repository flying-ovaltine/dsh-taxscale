/**
 * 表格导入：把 xlsx / csv 的文件读成工作台能吃的 profile 片段。
 *
 * 设计原则：**不猜。** 列名对不上就原样报出"我没认出来"，让人手工映射，
 * 不许把"营业收入"塞进"营业成本"里然后算出一个好看的数。
 *
 * 三张常用模板的列名在这里集中定义，面板的"下载模板"与这里的解析共用同一份。
 */

import { num, pos, round2 } from './util.js'

/** 三张模板的列定义。面板下载模板时也读这份。 */
export const TEMPLATES = {
  revenue: {
    title: '收入明细表',
    sheetName: '收入明细',
    columns: [
      { key: '项目名称', label: '项目名称', width: 28, sample: '技术服务收入' },
      { key: '金额', label: '金额（元）', width: 16, sample: 400000 },
      { key: '是否含税', label: '是否含税（是/否）', width: 16, sample: '否' },
      { key: '征收率', label: '征收率/税率', width: 14, sample: '1%' },
      { key: '是否专票', label: '是否开专票（是/否）', width: 18, sample: '否' },
      { key: '业务类别', label: '业务类别', width: 18, sample: '现代服务' },
    ],
  },
  input: {
    title: '进项明细表',
    sheetName: '进项明细',
    columns: [
      { key: '项目名称', label: '项目名称', width: 28, sample: '原材料采购' },
      { key: '金额', label: '金额（不含税，元）', width: 20, sample: 600000 },
      { key: '税率', label: '税率', width: 12, sample: '13%' },
      { key: '不得抵扣金额', label: '不得抵扣金额（元）', width: 20, sample: 0 },
      { key: '原因', label: '不得抵扣原因', width: 24, sample: '用于集体福利' },
    ],
  },
  stamp: {
    title: '合同台账',
    sheetName: '合同台账',
    columns: [
      { key: '税目', label: '税目', width: 22, sample: 'sale' },
      { key: '合同金额', label: '合同金额（元）', width: 18, sample: 1130000 },
      { key: '是否分列增值税', label: '是否分列增值税（是/否）', width: 22, sample: '是' },
      { key: '增值税额', label: '列明的增值税额（元）', width: 22, sample: 130000 },
    ],
  },
  balance: {
    title: '资产负债表',
    sheetName: '资产负债表',
    columns: [
      { key: '项目', label: '项目', width: 28, sample: '资产总计' },
      { key: '期末余额', label: '期末余额（元）', width: 20, sample: 10000000 },
    ],
  },
  income: {
    title: '利润表',
    sheetName: '利润表',
    columns: [
      { key: '项目', label: '项目', width: 28, sample: '营业收入' },
      { key: '本期金额', label: '本期金额（元）', width: 20, sample: 5000000 },
    ],
  },
}

/** 三表项目名 → 内部字段。允许同义写法，别名越多越好用。 */
const BALANCE_MAP = {
  '资产总计': 'totalAssets', '资产合计': 'totalAssets', '资产总额': 'totalAssets',
  '负债合计': 'totalLiabilities', '负债总计': 'totalLiabilities', '负债总额': 'totalLiabilities',
  '所有者权益合计': 'totalEquity', '所有者权益总计': 'totalEquity', '股东权益合计': 'totalEquity',
  '存货': 'inventory', '存货净额': 'inventory',
}

const INCOME_MAP = {
  '营业收入': 'revenue', '营业总收入': 'revenue', '主营业务收入': 'revenue', '收入合计': 'revenue',
  '营业成本': 'cost', '营业总成本': 'cost', '主营业务成本': 'cost',
  '税金及附加': 'taxSurcharge', '营业税金及附加': 'taxSurcharge',
  '销售费用': 'sellingExpense', '管理费用': 'adminExpense', '财务费用': 'financeExpense',
  '投资收益': 'investmentIncome', '其他收益': 'otherIncome',
  '营业利润': 'operatingProfit', '利润总额': 'totalProfit',
  '所得税费用': 'incomeTax', '净利润': 'netProfit',
}

const CASHFLOW_MAP = {
  '期初现金及现金等价物余额': 'beginningCash', '期初现金余额': 'beginningCash',
  '期末现金及现金等价物余额': 'endingCash', '期末现金余额': 'endingCash',
  '现金及现金等价物净增加额': 'netIncrease', '现金净增加额': 'netIncrease',
}

/** 把"是/否/含税/专票"这类文本归一成布尔。 */
export function toBool(value) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  const text = String(value ?? '').trim().toLowerCase()
  if (text === '') return false
  return ['是', 'y', 'yes', 'true', '1', '含税', '专票', '有', '√', '✓'].some((word) => text === word || text.startsWith(word))
}

/** 列名模糊匹配：忽略空格、括号内容、全半角差异。 */
function normalizeHeader(text) {
  return String(text ?? '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s\u3000:：*]/g, '')
    .replace(/元$/, '')
}

/** 科目名专用归一化：在 normalizeHeader 基础上再剥掉"合计/本期数"等尾部修饰。 */
function normalizeSubject(text) {
  return normalizeHeader(text).replace(/(合计|总计|总额|本期数|本期|期末数|期末|年初数|年初|上期|数)$/g, '')
}

/**
 * 科目名 → 内部字段，带模糊：先精确，再去后缀精确，再双向包含。
 * 财务软件导出的科目名常带"其中:"/"—"前缀或"本期数"后缀，死板的精确匹配会漏。
 */
function matchField(item, map) {
  const key = normalizeSubject(item)
  if (!key) return null
  if (map[key]) return map[key]
  // 双向包含：map 的键是"营业收入"，item 是"营业收入本期数"→ 命中
  for (const [name, field] of Object.entries(map)) {
    const nk = normalizeSubject(name)
    if (nk.length >= 2 && (key.includes(nk) || nk.includes(key))) return field
  }
  return null
}

/**
 * 按表头与前几行内容猜表类型：表名不规范时的兜底。
 * 返回 'revenue'|'input'|'stamp'|'balance'|'income'|'cashflow'|null
 */
export function detectTableType(table) {
  const header = (table.header || []).map(normalizeHeader).join(' ')
  // rows 可能是 object[]（tableToObject 后）或 string[][]，两种都取到单元格值
  const sample = (table.rows || []).slice(0, 8).map((row) =>
    (row && typeof row === 'object' && !Array.isArray(row) ? Object.values(row) : row)
  ).flat().map((cell) => normalizeHeader(cell)).join(' ')
  const all = `${header} ${sample}`
  const has = (...words) => words.some((word) => all.includes(normalizeHeader(word)))

  // 三表先判：它们的首列是科目名，特征词明确
  if (has('资产总计', '负债合计', '所有者权益', '资产合计', '试算平衡')) return 'balance'
  if (has('营业利润', '利润总额', '净利润', '营业成本')) return 'income'
  if (has('现金及现金等价物', '现金净增加额', '现金流量')) return 'cashflow'
  // 明细表
  if (has('不得抵扣', '进项税额', '采购')) return 'input'
  if (has('合同金额', '印花税', '税目')) return 'stamp'
  if (has('征收率', '含税', '专票', '开票金额')) return 'revenue'
  // 收入表最宽松：有"项目名称+金额"或表头含"金额/销售额"
  if (has('项目名称', '销售额', '收入')) return 'revenue'
  return null
}

/**
 * 找到表头行里对应的列索引。
 * 接受多个候选写法（同义列名），先精确、再包含，最后再看是否有一方包含另一方。
 */
function findColumn(header, ...keys) {
  const targets = keys.map(normalizeHeader).filter((key) => key !== '')

  for (const target of targets) {
    const exact = header.findIndex((cell) => normalizeHeader(cell) === target)
    if (exact >= 0) return exact
  }
  for (const target of targets) {
    const partial = header.findIndex((cell) => {
      const text = normalizeHeader(cell)
      return text !== '' && text.includes(target)
    })
    if (partial >= 0) return partial
  }
  for (const target of targets) {
    const reverse = header.findIndex((cell) => {
      const text = normalizeHeader(cell)
      return text !== '' && target.includes(text) && text.length >= 2
    })
    if (reverse >= 0) return reverse
  }
  return -1
}

/**
 * 解析收入明细。
 * table: { header: string[], rows: object[] }（来自 xlsx.readTable 或 csv）
 */
export function parseRevenueTable(table) {
  const header = table.header || []
  const cols = {
    name: findColumn(header, '项目名称', '名称', '项目', '收入项目'),
    amount: findColumn(header, '金额', '收入金额', '开票金额', '金额元'),
    inclusive: findColumn(header, '是否含税', '含税'),
    rate: findColumn(header, '征收率', '税率', '征收率税率'),
    special: findColumn(header, '是否专票', '是否开专票', '专票'),
    category: findColumn(header, '业务类别', '类别', '业务类型'),
  }
  const missing = []
  if (cols.name < 0) missing.push('项目名称')
  if (cols.amount < 0) missing.push('金额')

  const items = (table.rows || []).map((row, index) => {
    const keys = header
    const pick = (colIndex) => (colIndex >= 0 ? row[keys[colIndex]] : '')
    const rateRaw = pick(cols.rate)
    return {
      name: String(pick(cols.name) || `第 ${index + 1} 行`).trim(),
      amount: pos(pick(cols.amount)),
      inclusive: toBool(pick(cols.inclusive)),
      rate: rateRaw === '' || rateRaw === 0 ? '1%' : String(rateRaw),
      specialInvoice: toBool(pick(cols.special)),
      category: String(pick(cols.category) || '').trim(),
    }
  }).filter((item) => item.amount > 0)

  return {
    items,
    missing,
    warnings: missing.length > 0
      ? [`收入表缺少必需列：${missing.join('、')}。请按模板补齐，或手工映射列。`]
      : [],
  }
}

/** 解析进项明细。 */
export function parseInputTable(table) {
  const header = table.header || []
  const cols = {
    name: findColumn(header, '项目名称'),
    amount: findColumn(header, '金额'),
    rate: findColumn(header, '税率'),
    blocked: findColumn(header, '不得抵扣'),
    reason: findColumn(header, '原因'),
  }
  const missing = []
  if (cols.amount < 0) missing.push('金额')

  const inputs = (table.rows || []).map((row, index) => {
    const pick = (colIndex) => (colIndex >= 0 ? row[header[colIndex]] : '')
    return {
      name: String(pick(cols.name) || `第 ${index + 1} 行`).trim(),
      net: pos(pick(cols.amount)),
      rate: pick(cols.rate) === '' ? '13%' : String(pick(cols.rate)),
      nonDeductible: pos(pick(cols.blocked)),
      reason: String(pick(cols.reason) || '').trim(),
    }
  }).filter((row) => row.net > 0)

  return { inputs, missing, warnings: missing.length > 0 ? [`进项表缺少必需列：${missing.join('、')}`] : [] }
}

/** 解析合同台账。 */
export function parseStampTable(table) {
  const header = table.header || []
  const cols = {
    kind: findColumn(header, '税目'),
    amount: findColumn(header, '合同金额'),
    separated: findColumn(header, '是否分列增值税'),
    vat: findColumn(header, '增值税额'),
  }
  const stamps = (table.rows || []).map((row) => {
    const pick = (colIndex) => (colIndex >= 0 ? row[header[colIndex]] : '')
    return {
      kind: String(pick(cols.kind) || '').trim(),
      amount: pos(pick(cols.amount)),
      vatSeparated: toBool(pick(cols.separated)),
      vatAmount: pos(pick(cols.vat)),
    }
  }).filter((row) => row.amount > 0)

  return { stamps, missing: cols.kind < 0 ? ['税目'] : [], warnings: [] }
}

/**
 * 找金额列：财务软件导出的三表常见"行次/项目/期末余额/年初余额"结构，
 * 或者"项目/本期金额/上期金额"。这里按优先级挑一个最像"当前期金额"的列：
 *   期末余额 > 期末 > 本期金额 > 本期 > 金额 > 第一个纯数值列
 * 找不到就返回 -1，由调用方报"没认出来"。
 */
function findValueColumn(header) {
  const order = ['期末余额', '期末', '本期金额', '本期发生额', '本期', '金额']
  for (const key of order) {
    const index = findColumn(header, key)
    if (index >= 0) return index
  }
  // 退路：找第一个名字看起来像数值的列（含"额/数/余"字的）
  const fallback = header.findIndex((cell) => {
    const text = normalizeHeader(cell)
    return text !== '' && /[额数余]/.test(text) && !/[项目科目名称]/.test(text)
  })
  return fallback
}

/** 解析资产负债表（项目/金额两列）。 */
export function parseBalanceTable(table) {
  const header = table.header || []
  const itemCol = findColumn(header, '项目', '科目', '科目名称')
  const valueCol = findValueColumn(header)
  const out = {}
  const unknown = []

  for (const row of table.rows || []) {
    const item = String(itemCol >= 0 ? row[header[itemCol]] : '').trim()
    const value = pos(valueCol >= 0 ? row[header[valueCol]] : 0)
    if (!item) continue
    const field = matchField(item, BALANCE_MAP)
    if (field) out[field] = round2(value)
    else unknown.push(item)
  }

  return {
    balance: out,
    unknown,
    warnings: unknown.length > 0 ? [`以下项目未识别：${unknown.slice(0, 6).join('、')}（已忽略）`] : [],
    valueCol,
  }
}

/** 解析利润表。 */
export function parseIncomeTable(table) {
  const header = table.header || []
  const itemCol = findColumn(header, '项目', '科目', '科目名称')
  const valueCol = findValueColumn(header)
  const out = {}
  const unknown = []

  for (const row of table.rows || []) {
    const item = String(itemCol >= 0 ? row[header[itemCol]] : '').trim()
    const value = num(valueCol >= 0 ? row[header[valueCol]] : 0)
    if (!item) continue
    const field = matchField(item, INCOME_MAP)
    if (field) out[field] = round2(value)
    else unknown.push(item)
  }

  return { income: out, unknown, warnings: [], valueCol }
}

/** 解析现金流量表。 */
export function parseCashflowTable(table) {
  const header = table.header || []
  const itemCol = findColumn(header, '项目', '科目', '科目名称')
  const valueCol = findValueColumn(header)
  const out = {}
  for (const row of table.rows || []) {
    const item = String(itemCol >= 0 ? row[header[itemCol]] : '').trim()
    const value = num(valueCol >= 0 ? row[header[valueCol]] : 0)
    if (!item) continue
    const field = matchField(item, CASHFLOW_MAP)
    if (field) out[field] = round2(value)
  }
  return { cashflow: out, warnings: [], valueCol }
}

/**
 * 一次导入一整个工作簿：按 sheet 名字猜类型。
 * 返回要合并进 profile 的片段 + 认不出的 sheet 清单。
 */
export function importWorkbook(sheets) {
  const patch = { revenue: {}, stamps: [], statements: {} }
  const unknownSheets = []
  const warnings = []

  for (const sheet of sheets) {
    const table = tableToObject(sheet)
    const name = String(sheet.name || '')

    // 先按表名认；表名不规范（Sheet1/表1/我的数据）时按表头与内容兜底猜。
    let type = null
    if (/收入|销售|开票|销项/.test(name)) type = 'revenue'
    else if (/进项|采购/.test(name)) type = 'input'
    else if (/合同|印花/.test(name)) type = 'stamp'
    else if (/资产负债|试算平衡|资产/.test(name)) type = 'balance'
    else if (/利润|损益/.test(name)) type = 'income'
    else if (/现金流量|现金/.test(name)) type = 'cashflow'
    else type = detectTableType(table)

    if (type === 'revenue') {
      const parsed = parseRevenueTable(table)
      patch.revenue.items = [...(patch.revenue.items || []), ...parsed.items]
      warnings.push(...parsed.warnings)
    } else if (type === 'input') {
      const parsed = parseInputTable(table)
      patch.revenue.inputs = [...(patch.revenue.inputs || []), ...parsed.inputs]
      warnings.push(...parsed.warnings)
    } else if (type === 'stamp') {
      const parsed = parseStampTable(table)
      patch.stamps = [...patch.stamps, ...parsed.stamps]
      warnings.push(...parsed.warnings)
    } else if (type === 'balance') {
      const parsed = parseBalanceTable(table)
      patch.statements.balance = { ...(patch.statements.balance || {}), ...parsed.balance }
      warnings.push(...parsed.warnings)
    } else if (type === 'income') {
      const parsed = parseIncomeTable(table)
      patch.statements.income = { ...(patch.statements.income || {}), ...parsed.income }
      warnings.push(...parsed.warnings)
    } else if (type === 'cashflow') {
      const parsed = parseCashflowTable(table)
      patch.statements.cashflow = { ...(patch.statements.cashflow || {}), ...parsed.cashflow }
      warnings.push(...parsed.warnings)
    } else {
      unknownSheets.push(name)
    }
  }

  if (unknownSheets.length > 0) {
    warnings.push(`以下工作表未识别为财税表（已跳过）：${unknownSheets.join('、')}。支持的名称含"收入/销项/进项/采购/合同/印花/资产负债/试算平衡/利润/损益/现金流量/现金"。`)
  }

  // 三表齐全时，用利润表收入回填申报销售额（若未单独提供）
  if (patch.statements.income?.revenue && patch.statements.vatDeclared === undefined) {
    warnings.push('已从利润表读取营业收入；增值税申报销售额请单独填，不会自动等同——这两者的差本身就是要看的。')
  }

  return { patch, unknownSheets, warnings }
}

/** 把 { name, rows } 转成 { header, rows: object[] }。 */
export function tableToObject(sheet) {
  const rows = sheet.rows || []
  const header = (rows[0] || []).map((cell) => String(cell ?? '').trim())
  const objects = rows.slice(1)
    .filter((row) => row.some((cell) => String(cell ?? '').trim() !== ''))
    .map((row) => {
      const record = {}
      header.forEach((key, index) => {
        if (key === '') return
        record[key] = row[index] ?? ''
      })
      return record
    })
  return { header, rows: objects }
}

/** 极简 CSV 解析（处理引号与换行）。 */
export function parseCsv(text) {
  const content = String(text).replace(/^\uFEFF/, '')
  const rows = []
  let row = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i]
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') { cell += '"'; i += 1 } else inQuotes = false
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') { inQuotes = true; continue }
    if (ch === ',') { row.push(cell); cell = ''; continue }
    if (ch === '\r') continue
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue }
    cell += ch
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row) }

  const header = (rows[0] || []).map((value) => String(value ?? '').trim())
  const objects = rows.slice(1)
    .filter((line) => line.some((value) => String(value ?? '').trim() !== ''))
    .map((line) => {
      const record = {}
      header.forEach((key, index) => {
        if (key === '') return
        record[key] = line[index] ?? ''
      })
      return record
    })

  return { header, rows: objects }
}
