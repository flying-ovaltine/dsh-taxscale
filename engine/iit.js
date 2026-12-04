/**
 * 个人所得税：工资累计预扣、年终奖临界点、劳务报酬、汇算、经营所得、专项附加扣除。
 *
 * 核心纪律：工资薪金必须用**累计数**，不能按月单独算。按月单独算会把税率档次用错，
 * 一年下来差几千到几万。这里所有函数都按累计口径，month 只用于定位期数。
 */

import {
  BONUS_BREAKPOINTS, DOC, IIT_BRACKETS, IIT_BIZ_BRACKETS,
  bracketOf, bizTax, bonusStandalone, comprehensiveTax,
  fmt, num, pct, pos, round2, round6, sumLines, taxLine,
} from './util.js'

/** 专项附加扣除标准（2026 年度维持不变，国发〔2023〕13 号）。 */
export const SPECIAL_DEDUCTIONS = {
  infant: { label: '3 岁以下婴幼儿照护', monthly: 2000, note: '每孩每月；父母各 50% 或一方 100%，一年内不得变更' },
  education: { label: '子女教育', monthly: 2000, note: '每孩每月；含学前教育至博士；分配方式同上' },
  continuing: { label: '继续教育（学历）', monthly: 400, note: '最长 48 个月；同一学历只能扣一次' },
  housingLoan: { label: '住房贷款利息', monthly: 1000, note: '首套，最长 240 个月；与住房租金不可同时享受' },
  housingRent: { label: '住房租金', monthly: 1500, note: '1,500／1,100／800 按城市规模；夫妻同城只能一方扣' },
  elderly: { label: '赡养老人', monthly: 3000, note: '独生 3,000；非独生分摊每人 ≤1,500；父母年满 60 周岁' },
}

/** 继续教育职业资格：取证当年一次性 3,600。 */
export const CONTINUING_CERT = 3600
/** 大病医疗：医保目录内自付超 1.5 万部分，限额 8 万，只能汇算时扣。 */
export const MEDICAL = { threshold: 15000, cap: 80000 }
/** 个人养老金：每年 12,000 限额。 */
export const PENSION = { annual: 12000 }

/**
 * 累计预扣法。
 *
 * input: {
 *   month,                    本年度第几个月（1—12）
 *   monthlyIncome,            本月工资收入（或 cumulativeIncome 直接给累计）
 *   cumulativeIncome,         累计收入（优先）
 *   cumulativeTaxFree,        累计免税收入
 *   cumulativeBasicDeduction, 累计减除费用（默认 5000 × month）
 *   cumulativeSpecial,        累计专项扣除（三险一金个人部分）
 *   cumulativeSpecialAdd,     累计专项附加扣除
 *   cumulativeOther,          累计其他扣除（企业年金、商业健康险、个人养老金等）
 *   cumulativePrepaid         累计已预扣预缴税额
 * }
 */
export function iitSalaryCumulative(input = {}) {
  const month = Math.min(12, Math.max(1, num(input.month, 1)))
  const cumulativeIncome = input.cumulativeIncome !== undefined
    ? round2(pos(input.cumulativeIncome))
    : round2(pos(input.monthlyIncome) * month)
  const basicDeduction = input.cumulativeBasicDeduction !== undefined
    ? round2(pos(input.cumulativeBasicDeduction))
    : round2(5000 * month)
  const taxFree = round2(pos(input.cumulativeTaxFree))
  const special = round2(pos(input.cumulativeSpecial))
  const specialAdd = round2(pos(input.cumulativeSpecialAdd))
  const other = round2(pos(input.cumulativeOther))
  const prepaid = round2(pos(input.cumulativePrepaid))

  const taxable = round2(Math.max(0,
    cumulativeIncome - taxFree - basicDeduction - special - specialAdd - other))
  const calc = comprehensiveTax(taxable)
  const current = round2(Math.max(0, calc.tax - prepaid))

  const warns = []
  if (month >= 10 && calc.rate >= 0.1) {
    warns.push(`进入第 ${month} 个月，累计应纳税所得额已到 ${pct(calc.rate)} 档。年末两个月最容易出现"工资没变、到手变少"，这是累计预扣的正常现象，不是算错。`)
  }

  const line = taxLine({
    tax: '个人所得税',
    item: `工资薪金·累计预扣（第 ${month} 期）`,
    basis: taxable,
    basisNote: `累计收入 ${fmt(cumulativeIncome)} − 免税 ${fmt(taxFree)} − 减除费用 ${fmt(basicDeduction)} − 专项扣除 ${fmt(special)} − 专项附加 ${fmt(specialAdd)} − 其他 ${fmt(other)}`,
    rate: calc.rate,
    rateNote: `预扣率 ${pct(calc.rate)}，速算扣除数 ${fmt(calc.quick)}`,
    gross: calc.tax,
    relief: prepaid,
    reliefNote: '累计已预扣预缴',
    payable: current,
    citations: [DOC.iitLaw, DOC.iitSpecial],
    detail: [`累计应纳税额 ${fmt(calc.tax)} − 累计已预扣 ${fmt(prepaid)} = 本期应预扣 ${fmt(current)}`],
    warn: month >= 10 && calc.rate >= 0.1 ? ['年末税率档位跳升属正常。'] : [],
  })

  return {
    month,
    cumulativeIncome,
    taxable,
    cumulativeTax: calc.tax,
    rate: calc.rate,
    quick: calc.quick,
    prepaid,
    current,
    lines: [line],
    totals: sumLines([line]),
    warns,
    notes: [
      '必须用累计数。月度单独算会把税率档次用错。',
      '累计应纳税所得额 = 累计收入 − 累计免税收入 − 累计减除费用 − 累计专项扣除 − 累计专项附加扣除 − 累计其他扣除。',
      '累计已预扣预缴税额要减掉，否则每月重复缴。',
    ],
  }
}

/** 年终奖：单独计税与并入综合所得，两条路都算，给结论。 */
export function iitBonus(input = {}) {
  const bonus = round2(pos(input.bonus))
  const warns = []

  if (bonus === 0) {
    return { bonus: 0, warns: ['年终奖金额为 0。'], notes: [] }
  }

  const standalone = bonusStandalone(bonus)

  // 并入综合所得：把奖金加进年度应纳税所得额重算
  const baseTaxable = round2(pos(input.annualTaxable))
  const merged = comprehensiveTax(round2(baseTaxable + bonus))
  const base = comprehensiveTax(baseTaxable)
  const mergedDelta = round2(merged.tax - base.tax)

  const better = mergedDelta <= standalone.tax ? 'merge' : 'standalone'
  const saving = round2(Math.abs(mergedDelta - standalone.tax))

  // 临界点：奖金落在断点右侧极少区间内的，压到断点更省
  let breakpoint = null
  for (const point of BONUS_BREAKPOINTS) {
    if (bonus > point && bonus <= point + point * 0.08) {
      const atPoint = bonusStandalone(point)
      const diff = round2(standalone.tax - atPoint.tax)
      if (diff > 0) {
        breakpoint = {
          point,
          currentTax: standalone.tax,
          taxAtPoint: atPoint.tax,
          saving: diff,
          margin: round2(point - bonus),
          note: `多发 ${fmt(bonus - point)} 元，多缴 ${fmt(diff)} 元。压到 ${fmt(point)}，差额 ${fmt(bonus - point)} 并入当月工资或延到下一年。`,
        }
      }
    }
  }
  if (breakpoint) {
    warns.push(`年终奖 ${fmt(bonus)} 刚过 ${fmt(breakpoint.point)} 临界点：多发 ${fmt(bonus - breakpoint.point)} 元，多缴 ${fmt(breakpoint.saving)} 元。这是税率跳档，不是算错。`)
  }

  const lines = [
    taxLine({
      tax: '个人所得税',
      item: '年终奖·单独计税',
      basis: bonus,
      basisNote: `全额 ${fmt(bonus)} 计税，按 ÷12 = ${fmt(standalone.monthly)} 找税率`,
      rate: standalone.rate,
      rateNote: `${pct(standalone.rate)}，速算扣除数 ${fmt(standalone.quick)}`,
      gross: standalone.tax,
      relief: 0,
      payable: standalone.tax,
      citations: [DOC.iitAnnual],
      detail: [`${fmt(bonus)} × ${pct(standalone.rate)} − ${fmt(standalone.quick)} = ${fmt(standalone.tax)}`],
    }),
    taxLine({
      tax: '个人所得税',
      item: '年终奖·并入综合所得',
      basis: round2(baseTaxable + bonus),
      basisNote: `原应纳税所得额 ${fmt(baseTaxable)} ＋ 奖金 ${fmt(bonus)}`,
      rate: merged.rate,
      rateNote: `${pct(merged.rate)}`,
      gross: merged.tax,
      relief: base.tax,
      reliefNote: '原综合所得应纳税额',
      payable: mergedDelta,
      citations: [DOC.iitLaw],
      detail: [`并入后年税 ${fmt(merged.tax)} − 原年税 ${fmt(base.tax)} = 增量 ${fmt(mergedDelta)}`],
    }),
  ]

  return {
    bonus,
    standalone,
    mergedDelta,
    mergedTotal: merged.tax,
    baseTax: base.tax,
    better,
    saving,
    breakpoint,
    lines,
    totals: sumLines(lines),
    warns: [
      ...warns,
      '同一纳税年度内，只能对一笔年终奖使用单独计税（' + DOC.iitAnnual + '）。',
      better === 'standalone'
        ? `结论：单独计税更省 ${fmt(saving)} 元。`
        : `结论：并入综合所得更省 ${fmt(saving)} 元。`,
    ],
    notes: [
      '单独计税：找税率用"奖金 ÷ 12"，计税用"全额"，这两步分开是最容易算错的地方。',
      '两边都算一遍再定，不要凭印象。',
    ],
  }
}

/** 劳务报酬预扣（按次，20%—40% 三级超额累进）。 */
export function iitLabor(input = {}) {
  const gross = round2(pos(input.amount))
  const warns = []
  if (gross === 0) return { lines: [], totals: sumLines([]), warns, notes: [] }

  // 预扣：每次收入 ≤4000 减 800；>4000 减 20%；余额为预扣预缴应纳税所得额
  const base = gross <= 4000 ? round2(Math.max(0, gross - 800)) : round2(gross * 0.8)
  const table = [
    { ceiling: 20000, rate: 0.2, quick: 0 },
    { ceiling: 50000, rate: 0.3, quick: 2000 },
    { ceiling: Infinity, rate: 0.4, quick: 7000 },
  ]
  const bracket = table.find((b) => base <= b.ceiling) || table[table.length - 1]
  const tax = round2(Math.max(0, base * bracket.rate - bracket.quick))

  const line = taxLine({
    tax: '个人所得税',
    item: '劳务报酬·预扣预缴',
    basis: base,
    basisNote: gross <= 4000 ? `收入 ${fmt(gross)} − 800` : `收入 ${fmt(gross)} × (1 − 20%)`,
    rate: bracket.rate,
    rateNote: `预扣率 ${pct(bracket.rate)}，速算扣除数 ${fmt(bracket.quick)}`,
    gross: tax,
    relief: 0,
    payable: tax,
    citations: [DOC.iitLaw],
    detail: [`预扣 ${fmt(tax)}；年度汇算时并入综合所得，按 3%—45% 重算，多退少补`],
  })

  if (gross > 4000 && gross <= 4400) {
    warns.push('收入刚过 4,000 元：≤4,000 减 800、>4,000 减 20%，4,000 元处有跳点。')
  }

  return { lines: [line], totals: sumLines([line]), base, tax, warns, notes: ['劳务报酬年度汇算时并入综合所得，按综合所得税率重算。'] }
}

/** 综合所得年度汇算。 */
export function iitAnnual(input = {}) {
  const income = round2(pos(input.comprehensiveIncome))
  const basicDeduction = round2(input.basicDeduction === undefined ? 60000 : pos(input.basicDeduction))
  const special = round2(pos(input.specialDeduction))
  const specialAdd = round2(pos(input.specialAddDeduction))
  const other = round2(pos(input.otherDeduction))
  const donation = round2(pos(input.donation))
  const prepaid = round2(pos(input.prepaid))
  const incomeThreshold = 120000
  const dueThreshold = 400

  const taxable = round2(Math.max(0, income - basicDeduction - special - specialAdd - other - donation))
  const calc = comprehensiveTax(taxable)
  const due = round2(calc.tax - prepaid)

  const mustFile = (prepaid > calc.tax) || (income > incomeThreshold && due > dueThreshold)
  const exempt = (!mustFile) || (income <= incomeThreshold && due <= dueThreshold) || due <= dueThreshold
  const warns = []
  if (due < 0) {
    warns.push(`预缴多于应纳，可退 ${fmt(Math.abs(due))} 元。退税有追征期限制（一般 3 年），越早申请越好。`)
  }
  if (pos(input.medicalSelfPaid) > 0 && pos(input.medicalDeduction) === 0) {
    warns.push(`大病医疗自付 ${fmt(pos(input.medicalSelfPaid))}：只能汇算时扣，不能在预扣时扣。可扣 = min(自付 − 15,000, 80,000)。`)
  }

  const lines = [
    taxLine({
      tax: '个人所得税',
      item: '综合所得年度应纳税额',
      basis: taxable,
      basisNote: `收入 ${fmt(income)} − 减除费用 ${fmt(basicDeduction)} − 专项 ${fmt(special)} − 专项附加 ${fmt(specialAdd)} − 其他 ${fmt(other)} − 捐赠 ${fmt(donation)}`,
      rate: calc.rate,
      rateNote: `${pct(calc.rate)}，速算扣除数 ${fmt(calc.quick)}`,
      gross: calc.tax,
      relief: prepaid,
      reliefNote: '已预扣预缴',
      payable: due,
      citations: [DOC.iitLaw, DOC.iitSpecial],
      detail: [due >= 0 ? `应补 ${fmt(due)}` : `应退 ${fmt(Math.abs(due))}`],
    }),
  ]

  return {
    taxable,
    annualTax: calc.tax,
    prepaid,
    due,
    mustFile,
    exempt,
    lines,
    totals: sumLines(lines),
    warns,
    notes: [
      '期限：次年 3 月 1 日—6 月 30 日。',
      '免于办：需补税但年度综合所得不超过 12 万；补税金额不超过 400 元；已预缴与应纳一致；符合退税条件但不申请退税。',
    ],
  }
}

/** 经营所得。 */
export function iitBusiness(input = {}) {
  const revenue = round2(pos(input.revenue))
  const cost = round2(pos(input.cost))
  const loss = round2(pos(input.loss))
  const taxable = round2(Math.max(0, revenue - cost - loss))
  const calc = bizTax(taxable)

  // 个体工商户：年应纳税所得额不超 200 万部分减半（个人独资、合伙企业不适用）
  const isIndividualBusiness = input.entity === 'individualBusiness'
  const halfBase = Math.min(taxable, 2000000)
  const relief = isIndividualBusiness ? round2(bizTax(halfBase).tax * 0.5) : 0
  const payable = round2(Math.max(0, calc.tax - relief))

  const warns = []
  if (input.entity === 'soleProprietorship' || input.entity === 'partnership') {
    warns.push('个人独资企业、合伙企业不适用个体工商户 200 万以下减半政策——名字像，待遇不同。')
  }
  if (isIndividualBusiness && taxable > 2000000) {
    warns.push(`年应纳税所得额 ${fmt(taxable)} 超过 200 万：减半只适用于 200 万以下部分。`)
  }

  const lines = [
    taxLine({
      tax: '个人所得税',
      item: '经营所得',
      basis: taxable,
      basisNote: `收入 ${fmt(revenue)} − 成本费用 ${fmt(cost)} − 损失 ${fmt(loss)}`,
      rate: calc.rate,
      rateNote: `五级超额累进 ${pct(calc.rate)}，速算扣除数 ${fmt(calc.quick)}`,
      gross: calc.tax,
      relief,
      reliefNote: relief > 0 ? '个体工商户 200 万以下减半（' + DOC.iitBiz + '）' : '',
      payable,
      citations: [DOC.iitLaw, ...(relief > 0 ? [DOC.iitBiz] : [])],
    }),
  ]

  return {
    taxable,
    tax: calc.tax,
    relief,
    payable,
    lines,
    totals: sumLines(lines),
    warns,
    notes: ['申报：月度/季度预缴（A 表），次年 3 月 31 日前汇算（B 表），多处经营所得填 C 表。'],
  }
}

/** 专项附加扣除合计。 */
export function specialDeductionTotal(items = {}) {
  const rows = []
  let monthly = 0
  for (const [key, def] of Object.entries(SPECIAL_DEDUCTIONS)) {
    const item = items[key]
    if (!item) continue
    const count = num(item.count, 1)
    const share = item.share === undefined ? 1 : num(item.share)
    const amount = round2(def.monthly * count * share)
    if (amount === 0) continue
    monthly += amount
    rows.push({ key, label: def.label, monthly: amount, annual: round2(amount * 12), note: def.note })
  }
  const warns = []
  if (items.housingLoan && items.housingRent) {
    warns.push('住房贷款利息与住房租金不可同时享受，请二选一。')
  }
  if (items.infant && num(items.infant.share) !== 0.5 && num(items.infant.share) !== 1) {
    warns.push('婴幼儿照护与子女教育：父母各 50% 或一方 100%，一年内不得变更。')
  }
  return { rows, monthly: round2(monthly), annual: round2(monthly * 12), warns }
}
