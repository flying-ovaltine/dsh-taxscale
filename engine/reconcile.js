/**
 * 三表勾稽与申报表差异穿透。
 *
 * 这一层不做判断，只做「把差异摆到桌面上」。每个差异都带：
 *   等式（怎么算出来的）、差额、常见成因清单、要什么资料才能落实、解释不了意味着什么。
 *
 * 依据：skills/tax-diagnosis/references/02_报表穿透与稽查指标.md 的七组差异。
 *
 * 一条纪律：**差异不等于问题。** 每一行都必须能写出一句解释；写不出来才去查。
 * 所以这里输出的不是"风险清单"，是"待解释清单"。
 */

import { DOC, fmt, num, pct, pos, round2, round6 } from './util.js'

/** 一组差异的标准结构。 */
function finding(input) {
  return {
    id: input.id,
    group: input.group,
    title: input.title,
    left: round2(input.left),
    leftLabel: input.leftLabel,
    right: round2(input.right),
    rightLabel: input.rightLabel,
    diff: round2(input.left - input.right),
    diffRate: input.right !== 0 ? round6((input.left - input.right) / Math.abs(input.right)) : null,
    equation: input.equation,
    severity: input.severity || 'info',
    causes: input.causes || [],
    needs: input.needs || [],
    ifUnexplained: input.ifUnexplained || '',
    citation: input.citation || '',
    resolved: false,
    explanation: '',
  }
}

/**
 * 三表内部平衡（资产负债表 / 利润表 / 现金流量表）。
 * input: { balance, income, cashflow }
 */
export function statementInternal(input = {}) {
  const findings = []
  const b = input.balance || {}
  const i = input.income || {}
  const c = input.cashflow || {}

  // 1. 资产 = 负债 + 所有者权益
  if (b.totalAssets !== undefined && (b.totalLiabilities !== undefined || b.totalEquity !== undefined)) {
    const right = round2(num(b.totalLiabilities) + num(b.totalEquity))
    const diff = round2(num(b.totalAssets) - right)
    findings.push(finding({
      id: 'BAL-01',
      group: '表内平衡',
      title: '资产总计 = 负债和所有者权益总计',
      left: num(b.totalAssets), leftLabel: '资产总计',
      right, rightLabel: '负债合计 ＋ 所有者权益合计',
      equation: `${fmt(b.totalAssets)} − (${fmt(b.totalLiabilities)} + ${fmt(b.totalEquity)}) = ${fmt(diff)}`,
      severity: Math.abs(diff) > 0.01 ? 'high' : 'ok',
      causes: ['科目方向录错', '未结转损益', '报表取数区间不一致'],
      needs: ['科目余额表', '试算平衡表'],
      ifUnexplained: '报表本身不平，后面所有勾稽都没有意义，必须先平表。',
    }))
  }

  // 2. 利润表：营业利润 = 营业收入 − 营业成本 − 税金及附加 − 期间费用
  if (i.revenue !== undefined && i.operatingProfit !== undefined) {
    const expense = round2(num(i.cost) + num(i.taxSurcharge) + num(i.sellingExpense)
      + num(i.adminExpense) + num(i.financeExpense))
    const calc = round2(num(i.revenue) - expense + num(i.otherIncome) - num(i.otherExpense))
    const diff = round2(num(i.operatingProfit) - calc)
    findings.push(finding({
      id: 'INC-01',
      group: '表内平衡',
      title: '营业利润与成本费用倒轧一致',
      left: num(i.operatingProfit), leftLabel: '报表营业利润',
      right: calc, rightLabel: '收入 − 成本 − 税金及附加 − 期间费用 ± 其他',
      equation: `${fmt(i.operatingProfit)} − ${fmt(calc)} = ${fmt(diff)}`,
      severity: Math.abs(diff) > 100 ? 'high' : (Math.abs(diff) > 0.01 ? 'warn' : 'ok'),
      causes: ['其他收益/投资收益未纳入倒轧', '资产减值损失未计入', '公允价值变动损益未计入'],
      needs: ['利润表全表', '明细账'],
      ifUnexplained: '营业利润对不上，说明利润表口径与科目不一致，税额测算的基数就不可靠。',
    }))
  }

  // 3. 净利润 = 利润总额 − 所得税费用
  if (i.totalProfit !== undefined && i.netProfit !== undefined) {
    const diff = round2(num(i.totalProfit) - num(i.incomeTax) - num(i.netProfit))
    findings.push(finding({
      id: 'INC-02',
      group: '表内平衡',
      title: '净利润 = 利润总额 − 所得税费用',
      left: num(i.netProfit), leftLabel: '净利润',
      right: round2(num(i.totalProfit) - num(i.incomeTax)),
      rightLabel: '利润总额 − 所得税费用',
      equation: `${fmt(i.netProfit)} − (${fmt(i.totalProfit)} − ${fmt(i.incomeTax)}) = ${fmt(diff)}`,
      severity: Math.abs(diff) > 0.01 ? 'warn' : 'ok',
      causes: ['所得税费用含递延部分，与当期应交不同属正常'],
      needs: ['所得税费用明细（当期/递延）'],
      ifUnexplained: '若差异来自递延所得税，属正常；否则是结转错误。',
    }))
  }

  // 4. 现金流量表：期末现金 = 期初 + 净增加额
  if (c.endingCash !== undefined && c.beginningCash !== undefined) {
    const calc = round2(num(c.beginningCash) + num(c.netIncrease))
    const diff = round2(num(c.endingCash) - calc)
    findings.push(finding({
      id: 'CASH-01',
      group: '表内平衡',
      title: '期末现金 = 期初现金 ＋ 现金净增加额',
      left: num(c.endingCash), leftLabel: '期末现金及现金等价物',
      right: calc, rightLabel: '期初 ＋ 净增加额',
      equation: `${fmt(c.endingCash)} − ${fmt(calc)} = ${fmt(diff)}`,
      severity: Math.abs(diff) > 0.01 ? 'high' : 'ok',
      causes: ['汇率变动影响未计入', '现金等价物口径不一致'],
      needs: ['现金流量表全表'],
      ifUnexplained: '现金流量表不平，资金流分析就无法做。',
    }))
  }

  return findings
}

/**
 * 跨表勾稽：报表与申报表之间的七组差异。
 * input: {
 *   income: { revenue },
 *   vat: { declaredSales, outputTax, inputTax, unInvoicedSales },
 *   cit: { declaredRevenue },
 *   payroll: { totalWage, iitHeadcount, socialHeadcount, iitWage },
 *   inventory: { beginning, ending, inputPurchase },
 *   bank: { totalInflow },
 *   property: { originalValue, taxOriginalValue },
 * }
 */
export function crossStatement(input = {}) {
  const findings = []
  const income = input.income || {}
  const vat = input.vat || {}
  const payroll = input.payroll || {}
  const inventory = input.inventory || {}
  const property = input.property || {}

  // ① 利润表收入 vs 增值税销售额
  if (income.revenue !== undefined && vat.declaredSales !== undefined) {
    const diff = round2(num(income.revenue) - num(vat.declaredSales))
    findings.push(finding({
      id: 'X-01',
      group: '跨表勾稽',
      title: '利润表营业收入 vs 增值税申报销售额',
      left: num(income.revenue), leftLabel: '利润表营业收入',
      right: num(vat.declaredSales), rightLabel: '增值税申报销售额',
      equation: `${fmt(income.revenue)} − ${fmt(vat.declaredSales)} = ${fmt(diff)}`,
      severity: Math.abs(diff) > Math.max(10000, Math.abs(num(income.revenue)) * 0.05) ? 'high' : 'info',
      causes: [
        '有免税收入（增值税不申报，所得税申报）',
        '有未开票但已申报的收入',
        '有视同销售未计增值税',
        '有预收款已开票但会计未确认收入（方向相反）',
        '有处置固定资产、价外费用（增值税口径大于会计）',
      ],
      needs: ['收入明细账', '开票台账', '合同与发货记录', '免税备案资料'],
      ifUnexplained: diff > 0
        ? '会计收入大于申报销售额且解释不了 → 少报销售额。'
        : '申报销售额大于会计收入且解释不了 → 账外收入或提前开票。',
    }))
  }

  // ② 工资总额 vs 个税申报工资
  if (payroll.totalWage !== undefined && payroll.iitWage !== undefined) {
    const diff = round2(num(payroll.totalWage) - num(payroll.iitWage))
    findings.push(finding({
      id: 'X-02',
      group: '跨表勾稽',
      title: '工资总额 vs 个税申报工资',
      left: num(payroll.totalWage), leftLabel: '账面工资总额',
      right: num(payroll.iitWage), rightLabel: '个税申报工资薪金',
      equation: `${fmt(payroll.totalWage)} − ${fmt(payroll.iitWage)} = ${fmt(diff)}`,
      severity: diff > Math.max(10000, Math.abs(num(payroll.totalWage)) * 0.03) ? 'high' : 'info',
      causes: ['劳务派遣用工（不在本单位个税申报）', '非全日制/实习生', '离职补偿金', '劳务外包'],
      needs: ['工资表', '劳务派遣合同与结算单', '社保缴费明细'],
      ifUnexplained: '账面工资大于申报工资且解释不了 → 虚列人工，可套成本少缴企业所得税。',
      citation: '《企业所得税法》第八条；国税发〔2005〕43 号',
    }))
  }

  // ③ 个税申报人数 vs 社保缴纳人数
  if (payroll.iitHeadcount !== undefined && payroll.socialHeadcount !== undefined) {
    const diff = round2(num(payroll.iitHeadcount) - num(payroll.socialHeadcount))
    findings.push(finding({
      id: 'X-03',
      group: '跨表勾稽',
      title: '个税申报人数 vs 社保缴纳人数',
      left: num(payroll.iitHeadcount), leftLabel: '个税申报人数',
      right: num(payroll.socialHeadcount), rightLabel: '社保缴纳人数',
      equation: `${fmt(payroll.iitHeadcount, 0)} − ${fmt(payroll.socialHeadcount, 0)} = ${fmt(diff, 0)}`,
      severity: diff < 0 ? 'high' : (diff > 0 ? 'warn' : 'ok'),
      causes: ['退休返聘（不缴社保）', '实习生', '劳务外包', '未参保或选择性参保'],
      needs: ['花名册', '劳动合同', '社保缴费明细', '退休返聘协议'],
      ifUnexplained: diff < 0 ? '申报个税人数少于社保人数 → 有工资未申报个税。' : '申报多于社保 → 可能未参保，属社保稽核范围。',
    }))
  }

  // ④ 存货增加 vs 进项
  if (inventory.ending !== undefined && inventory.beginning !== undefined && vat.inputTax !== undefined) {
    const increase = round2(num(inventory.ending) - num(inventory.beginning))
    const impliedInput = round2(pos(inventory.inputPurchase) * 0.13)
    const diff = round2(impliedInput - num(vat.inputTax))
    findings.push(finding({
      id: 'X-04',
      group: '跨表勾稽',
      title: '存货变动 vs 进项税额',
      left: impliedInput, leftLabel: '按存货增加推算的进项（13% 估算）',
      right: num(vat.inputTax), rightLabel: '申报进项税额',
      equation: `存货增加 ${fmt(increase)} × 13% ≈ ${fmt(impliedInput)}；申报进项 ${fmt(vat.inputTax)}；差 ${fmt(diff)}`,
      severity: increase > 0 && diff > Math.max(50000, Math.abs(impliedInput) * 0.2) ? 'warn' : 'info',
      causes: ['暂估入库未取得发票', '委托加工', '农产品收购（9% 或计算抵扣）', '税率结构不是 13%'],
      needs: ['存货明细账', '采购台账', '暂估入库清单', '农产品收购凭证'],
      ifUnexplained: '存货增加而进项很小且解释不了 → 无票采购、账外经营。',
    }))
  }

  // ⑤ 银行流水 vs 申报收入
  if (input.bank && num(input.bank.totalInflow) > 0 && vat.declaredSales !== undefined) {
    const diff = round2(num(input.bank.totalInflow) - num(vat.declaredSales))
    findings.push(finding({
      id: 'X-05',
      group: '跨表勾稽',
      title: '银行流水 vs 申报收入',
      left: num(input.bank.totalInflow), leftLabel: '对公账户流入合计',
      right: num(vat.declaredSales), rightLabel: '申报销售额',
      equation: `${fmt(input.bank.totalInflow)} − ${fmt(vat.declaredSales)} = ${fmt(diff)}`,
      severity: diff > Math.max(100000, Math.abs(num(vat.declaredSales)) * 0.1) ? 'high' : 'info',
      causes: ['有借款、往来款、股东投入', '有承兑贴现、内部划转', '含税与不含税口径差异（差 13%）'],
      needs: ['银行对账单', '往来款明细', '借款合同', '股东出资凭证'],
      ifUnexplained: '流水大于申报收入且解释不了 → 隐匿收入。银税互动下这一条权重最高。',
      citation: '国税发〔2005〕43 号（资金流分析法）；金税四期指标',
    }))
  }

  // ⑥ 房产原值 vs 房产税计税原值
  if (property.originalValue !== undefined && property.taxOriginalValue !== undefined) {
    const book = num(property.originalValue)
    const taxBase = num(property.taxOriginalValue)
    const diff = round2(book - taxBase)
    // 房产税从价计征按原值减除 10%—30% 后的余值计税（各地比例不同，常用 30%）。
    // "计税原值"栏很多人填的是扣除后的余值；此时 book−taxBase ≈ book×30%，
    // 是正常的口径差异，不是少缴。只有差额明显超出合理扣除区间才判高危。
    const maxDeduct = round2(book * 0.32)
    const minDeduct = round2(book * 0.08)
    const looksLikeNetOfDeduction = diff >= minDeduct && diff <= maxDeduct
    findings.push(finding({
      id: 'X-06',
      group: '跨表勾稽',
      title: '房产原值 vs 房产税计税原值',
      left: book, leftLabel: '账面房产原值',
      right: taxBase, rightLabel: '房产税计税原值/余值',
      equation: `${fmt(book)} − ${fmt(taxBase)} = ${fmt(diff)}`,
      // 落在扣除区间内也只降到"关注"、留在待解释清单里，不直接判通过：
      // 用户实际用的扣除比例可能不是 30%，需要本人确认这一栏填的是原值还是余值。
      severity: looksLikeNetOfDeduction ? 'warn' : (diff > 0 ? 'high' : 'ok'),
      causes: looksLikeNetOfDeduction
        ? ['该差额可能是按 30% 扣除后的计税余值（正常口径差异）']
        : ['在建工程未转固', '地价未计入计税原值', '免租期处理', '附属设备未计入'],
      needs: ['固定资产明细账', '房产证', '土地出让合同', '在建工程台账'],
      ifUnexplained: looksLikeNetOfDeduction
        ? '若这一栏填的确实是扣除 30% 后的余值，本项通过；若填的是原值却少了 30%，才需要解释。'
        : '账面原值大于计税原值且解释不了 → 少缴房产税。',
    }))
  }

  // ⑦ 未开票收入长期为零
  if (vat.unInvoicedSales !== undefined && vat.declaredSales !== undefined && num(vat.declaredSales) > 0) {
    const unInvoiced = num(vat.unInvoicedSales)
    findings.push(finding({
      id: 'X-07',
      group: '跨表勾稽',
      title: '未开票收入是否合理',
      left: unInvoiced, leftLabel: '申报未开票收入',
      right: num(vat.declaredSales), rightLabel: '申报销售额',
      equation: `未开票收入占比 = ${fmt(unInvoiced)} ÷ ${fmt(vat.declaredSales)}`,
      severity: unInvoiced === 0 && num(vat.declaredSales) > 1000000 ? 'warn' : 'ok',
      causes: ['客户全是个人，确实不要票', '走平台代收，平台开票', '有未申报收入'],
      needs: ['客户结构说明', '平台结算单', '收款记录'],
      ifUnexplained: '未开票收入长期为零而客户多为企业 → 可疑，因为企业客户几乎都要票。',
    }))
  }

  return findings
}

/** 关键财务比率与税负指标。 */
export function ratios(input = {}) {
  const i = input.income || {}
  const b = input.balance || {}
  const vat = input.vat || {}
  const cit = input.cit || {}

  const revenue = num(i.revenue)
  const rows = []

  const add = (name, value, note, benchmark) => {
    rows.push({ name, value: value === null ? null : round6(value), note, benchmark: benchmark || '' })
  }

  if (revenue > 0) {
    add('增值税税负率', vat.payable !== undefined ? num(vat.payable) / revenue : null,
      '应纳增值税 ÷ 营业收入（用不含税收入更准）', '低于行业下限且连续 6 个月＝异常')
    add('所得税贡献率', cit.payable !== undefined ? num(cit.payable) / revenue : null,
      '应纳企业所得税 ÷ 营业收入', '长期接近零＝异常')
    add('毛利率', num(i.cost) > 0 ? (revenue - num(i.cost)) / revenue : null,
      '(营业收入 − 营业成本) ÷ 营业收入', '大幅波动且无法解释＝异常')
    add('净利率', num(i.netProfit) !== 0 ? num(i.netProfit) / revenue : null,
      '净利润 ÷ 营业收入', '')
    add('期间费用率', (num(i.sellingExpense) + num(i.adminExpense) + num(i.financeExpense)) / revenue,
      '(销售＋管理＋财务费用) ÷ 营业收入', '')
  }

  if (num(b.totalAssets) > 0) {
    add('资产负债率', num(b.totalLiabilities) / num(b.totalAssets),
      '负债合计 ÷ 资产合计', '注意：这是偿债能力，不是税务指标，别写进税务清单')
    add('存货周转率', num(i.cost) > 0 && num(b.inventory) > 0 ? num(i.cost) / num(b.inventory) : null,
      '营业成本 ÷ 存货', '与收入增长背离＝异常')
  }

  return rows
}

/**
 * 七组差异的"必须能解释"清单，供报告与面板直接渲染。
 */
export function explainChecklist(findings) {
  return findings.map((item) => ({
    id: item.id,
    title: item.title,
    equation: item.equation,
    diff: item.diff,
    severity: item.severity,
    question: item.diff === 0
      ? '无差异，无需解释'
      : `差 ${fmt(Math.abs(item.diff))} 元（${item.diff > 0 ? '左大' : '右大'}），写一句解释：`,
    hints: item.causes,
    needs: item.needs,
    ifUnexplained: item.ifUnexplained,
  }))
}

/** 汇总：通过 / 差异 / 高危。 */
export function summarize(findings) {
  const high = findings.filter((f) => f.severity === 'high')
  const warn = findings.filter((f) => f.severity === 'warn')
  // info（提示性、无需解释）和 ok（通过）都算"非差异项"，保证 passed+warmed+high=total。
  const ok = findings.filter((f) => f.severity === 'ok' || f.severity === 'info')
  // 影响额只统计真正的差异（高危 + 关注），标"通过"的项差额不能算进来——
  // 通过项代表的是"已经对上"，把它计入影响额会夸大风险敞口。
  const affected = round2([...high, ...warn].reduce((sum, f) => sum + Math.abs(f.diff), 0))
  return {
    total: findings.length,
    passed: ok.length,
    warned: warn.length,
    high: high.length,
    affectedAmount: affected,
    level: high.length > 0 ? 'high' : (warn.length > 0 ? 'warn' : 'ok'),
  }
}
