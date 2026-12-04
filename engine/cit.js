/**
 * 企业所得税：预缴、汇算调整链、小微判定。
 *
 * 最容易混的两个数：
 *   - 预缴表填的是「实际利润额」，不是「应纳税所得额」。
 *   - 限额类调整（招待费、广宣费、福利费、教育经费、捐赠）一律留到汇算，预缴不做。
 * 这两条不分开，预缴和汇算永远对不上，还会让人以为自己算错了。
 */

import { DOC, fmt, num, pct, pos, round2, round6, sumLines, taxLine } from './util.js'

/** 小型微利企业门槛（"335"）。 */
export const SMALL_MICRO = {
  taxableCeiling: 3000000,
  staffCeiling: 300,
  assetCeiling: 50000000,
}

/**
 * 小微判定。三个条件必须同时满足，且应纳税所得额是"超过一分钱全年不能享受"，不是分段。
 */
export function smallMicroCheck(input = {}) {
  const taxable = round2(pos(input.taxableIncome))
  const staff = num(input.staffAverage)
  const assets = num(input.assetAverage)
  const restricted = input.restrictedIndustry === true

  const fails = []
  if (taxable > SMALL_MICRO.taxableCeiling) {
    fails.push(`应纳税所得额 ${fmt(taxable)} 超过 300 万，全年不能享受小微优惠（不是分段计算）。超出 ${fmt(taxable - SMALL_MICRO.taxableCeiling)}，多缴约 ${fmt(round2((taxable - SMALL_MICRO.taxableCeiling) * 0.2))}。`)
  }
  if (staff > SMALL_MICRO.staffCeiling) fails.push(`从业人数 ${fmt(staff, 0)} 超过 300 人（全年季度平均值，含劳务派遣）。`)
  if (assets > SMALL_MICRO.assetCeiling) fails.push(`资产总额 ${fmt(assets)} 超过 5,000 万（全年季度平均值，不是期末数）。`)
  if (restricted) fails.push('属国家限制和禁止行业，不得享受。')

  const eligible = fails.length === 0
  const warns = []
  if (eligible && taxable > SMALL_MICRO.taxableCeiling * 0.9) {
    warns.push(`应纳税所得额 ${fmt(taxable)} 已接近 300 万临界点：跨过去是全额按 25% 计税，税负从 5% 跳到 25%，多缴约 ${fmt(round2(taxable * 0.25 - taxable * 0.05))}。年底前核一遍可扣除凭证与优惠事项。`)
  }
  if (input.staffAverage === undefined || input.assetAverage === undefined) {
    warns.push('未提供从业人数与资产总额的全年季度平均值，小微资格未完成判定。季度平均值 =（季初＋季末）÷2；全年 = 各季度平均值之和 ÷ 4。')
  }

  return {
    eligible,
    fails,
    warns,
    taxable,
    staff,
    assets,
    // 小微：应纳税所得额 × 25% × 20% = 实际税负 5%
    effectiveRate: eligible ? 0.05 : 0.25,
  }
}

/**
 * 预缴（按季）。
 * input: {
 *   profitTotal,                 利润总额（累计）
 *   specificTaxable,             特定业务计算的应纳税所得额
 *   nonTaxableIncome,            不征税收入
 *   taxFreeIncome,               免税收入/减计收入/加计扣除等
 *   acceleratedDepreciation,     加速折旧调减
 *   lossOffset,                  弥补以前年度亏损
 *   smallMicro: { taxableIncome, staffAverage, assetAverage, restrictedIndustry }
 *   prepaid,                     本年已预缴
 * }
 */
export function citPrepay(input = {}) {
  const warns = []
  const profit = round2(num(input.profitTotal))
  const actualProfit = round2(
    profit
    + num(input.specificTaxable)
    - num(input.nonTaxableIncome)
    - num(input.taxFreeIncome)
    - num(input.acceleratedDepreciation)
    - num(input.lossOffset),
  )

  if (num(input.businessEntertainment) > 0 || num(input.advertising) > 0) {
    warns.push('预缴阶段不做业务招待费、广宣费、福利费、教育经费等限额调整——这些留到汇算清缴。看到"实际利润额"和"应纳税所得额"不等是正常的，相等才是特例。')
  }

  const micro = smallMicroCheck({
    taxableIncome: input.smallMicro?.taxableIncome !== undefined ? input.smallMicro.taxableIncome : actualProfit,
    staffAverage: input.smallMicro?.staffAverage,
    assetAverage: input.smallMicro?.assetAverage,
    restrictedIndustry: input.smallMicro?.restrictedIndustry,
  })

  const statutory = round2(actualProfit * 0.25)
  const relief = micro.eligible ? round2(actualProfit * 0.2) : 0
  const payable = round2(statutory - relief)
  const prepaid = round2(pos(input.prepaid))
  const due = round2(payable - prepaid)

  const lines = [
    taxLine({
      tax: '企业所得税',
      item: '预缴·法定税额',
      basis: actualProfit,
      basisNote: `实际利润额（利润总额 ${fmt(profit)} ± 调整）`,
      rate: 0.25,
      gross: statutory,
      relief,
      reliefNote: micro.eligible
        ? `小型微利企业：应纳税所得额按 25% 计入、20% 税率，减免 ${fmt(relief)}（${DOC.citSmallMicro}）`
        : '',
      payable,
      citations: [DOC.citLaw, DOC.citPrepay, ...(micro.eligible ? [DOC.citSmallMicro] : [])],
      detail: micro.eligible ? [`实际税负 ${fmt(micro.effectiveRate * 100, 1)}%，减免后应纳 ${fmt(payable)}`] : [],
    }),
    taxLine({
      tax: '企业所得税',
      item: '本期应补（退）',
      basis: payable,
      basisNote: `应纳 ${fmt(payable)} − 已预缴 ${fmt(prepaid)}`,
      gross: payable,
      relief: prepaid,
      payable: due,
      citations: [DOC.citPrepay],
      detail: due >= 0 ? [`本期应补 ${fmt(due)}`] : [`本期应退/留抵 ${fmt(Math.abs(due))}`],
    }),
  ]

  return {
    actualProfit,
    statutory,
    relief,
    payable,
    prepaid,
    due,
    smallMicro: micro,
    lines,
    totals: sumLines(lines),
    warns: [...warns, ...micro.warns],
    notes: [
      '预缴表 A200000 的核心栏是"实际利润额"，不是"应纳税所得额"。',
      '跨地区经营：总机构统一计算，50% 由分支机构按营业收入 0.35、职工薪酬 0.35、资产总额 0.30 三因素分摊。',
    ],
  }
}

/**
 * 限额扣除。bas e 一律是「工资薪金总额」，不是应付职工薪酬总额，也不含社保公积金。
 */
export function limitDeductions(input = {}, revenue = 0) {
  const rows = []
  const warns = []
  const wageTotal = round2(pos(input.wageTotal))
  const rev = round2(pos(revenue))

  const push = (item, limit, actual, note, carry = false) => {
    const actualAmount = round2(pos(actual))
    if (actualAmount === 0 && limit === 0) return
    const over = round2(Math.max(0, actualAmount - limit))
    rows.push({
      item,
      basis: wageTotal || rev,
      limit: round2(limit),
      actual: actualAmount,
      over,
      note,
      carry,
      ok: over === 0,
    })
  }

  // 业务招待费：发生额 60% 与收入 5‰ 孰低
  if (pos(input.businessEntertainment) > 0) {
    const a = round2(pos(input.businessEntertainment) * 0.6)
    const b = round2(rev * 0.005)
    push('业务招待费', Math.min(a, b), input.businessEntertainment,
      `发生额 60% = ${fmt(a)}，收入 5‰ = ${fmt(b)}，孰低 ${fmt(Math.min(a, b))}；超额部分永久性调增，不得结转`)
  }
  // 广告和业务宣传费：15%（特殊行业 30%）
  if (pos(input.advertising) > 0) {
    const rate = input.advertisingRate === undefined ? 0.15 : num(input.advertisingRate)
    push('广告和业务宣传费', round2(rev * rate), input.advertising, `收入 × ${pct(rate)}；超额部分可结转以后年度扣除`, true)
  }
  // 职工福利费 14%
  if (pos(input.welfare) > 0) {
    push('职工福利费', round2(wageTotal * 0.14), input.welfare, '工资薪金总额 × 14%；永久性差异', false)
  }
  // 职工教育经费 8%
  if (pos(input.education) > 0) {
    push('职工教育经费', round2(wageTotal * 0.08), input.education, '工资薪金总额 × 8%；超额部分可结转', true)
  }
  // 工会经费 2%
  if (pos(input.unionFee) > 0) {
    push('工会经费', round2(wageTotal * 0.02), input.unionFee, '工资薪金总额 × 2%；须取得工会经费收入专用收据', false)
  }
  // 公益性捐赠 12%
  if (pos(input.donation) > 0) {
    const profit = round2(num(input.profitTotal))
    push('公益性捐赠', round2(Math.max(0, profit) * 0.12), input.donation, '利润总额 × 12%；超额部分可结转三年；须通过公益性社会组织或县级以上政府', true)
  }

  if (wageTotal === 0 && (pos(input.welfare) > 0 || pos(input.education) > 0 || pos(input.unionFee) > 0)) {
    warns.push('三项经费的基数是「工资薪金总额」，不是应付职工薪酬总额，也不含社保和公积金。基数为 0 时无法判定限额，请补 wageTotal。')
  }

  const totalOver = round2(rows.reduce((sum, row) => sum + row.over, 0))
  return { rows, totalOver, wageTotal, revenue: rev, warns }
}

/**
 * 汇算清缴：完整调整链。
 * 利润总额 → ± 纳税调整 → ± 境外所得 → − 弥补亏损 → 应纳税所得额 → × 税率 → − 减免 − 抵免 → 应纳 → − 已预缴 → 应补退
 */
export function citAnnual(input = {}) {
  const warns = []
  const profit = round2(num(input.profitTotal))
  const adjustAdd = round2(pos(input.adjustAdd))
  const adjustLess = round2(pos(input.adjustLess))
  const overseas = round2(num(input.overseasIncome))
  const lossOffset = round2(pos(input.lossOffset))
  const lossAvailable = round2(pos(input.lossAvailable))
  const prepaid = round2(pos(input.prepaid))

  const limits = limitDeductions(input.limits || {}, input.revenue || 0)

  if (lossOffset > lossAvailable) {
    warns.push(`弥补亏损 ${fmt(lossOffset)} 大于可弥补余额 ${fmt(lossAvailable)}，超出部分不得弥补。`)
  }
  if (input.lossYearsLeft !== undefined && num(input.lossYearsLeft) <= 1) {
    warns.push(`可弥补亏损将于今年到期（剩余 ${fmt(input.lossYearsLeft, 0)} 年）：一般企业结转 5 年、高新与科技型中小企业 10 年，过期作废不能延。今年必须想办法用掉。`)
  }

  const taxable = round2(Math.max(0, profit + adjustAdd - adjustLess + overseas - lossOffset))
  const micro = smallMicroCheck({
    taxableIncome: taxable,
    staffAverage: input.staffAverage,
    assetAverage: input.assetAverage,
    restrictedIndustry: input.restrictedIndustry,
  })

  // 高新技术企业 15%
  const highTech = input.highTech === true
  const rate = strongRate({ highTech, eligible: micro.eligible })
  const statutory = round2(taxable * rate.baseRate)
  const reliefRate = micro.eligible ? round2(statutory - taxable * micro.effectiveRate) : 0
  const rdCredit = round2(pos(input.rdCredit))
  const otherCredit = round2(pos(input.taxCredit))
  const payable = round2(Math.max(0, statutory - reliefRate - rdCredit - otherCredit))
  const due = round2(payable - prepaid)

  if (highTech && micro.eligible) {
    warns.push('同时符合高新技术企业与小型微利企业：可选择最优。本引擎按 15% 高新口径算，小微实际税负 5% 通常更优，请对比后选定，不能叠加。')
  }
  if (pos(input.rdExpense) > 0 && rdCredit === 0) {
    warns.push('填了研发费用但未填研发费用加计扣除额：加计扣除需设辅助账，无辅助账是被剔除的第一原因；另外研发失败、未形成成果的支出一样可以加计。')
  }

  const lines = [
    taxLine({
      tax: '企业所得税',
      item: '应纳税所得额',
      basis: taxable,
      basisNote: `利润总额 ${fmt(profit)} ＋ 调增 ${fmt(adjustAdd)} − 调减 ${fmt(adjustLess)} ＋ 境外 ${fmt(overseas)} − 弥补亏损 ${fmt(lossOffset)}`,
      gross: 0,
      relief: 0,
      payable: 0,
      citations: [DOC.citLaw],
    }),
    taxLine({
      tax: '企业所得税',
      item: '应纳所得税额',
      basis: taxable,
      rate,
      gross: statutory,
      relief: round2(reliefRate + rdCredit + otherCredit),
      reliefNote: [
        micro.eligible ? `小微减免 ${fmt(reliefRate)}` : '',
        rdCredit > 0 ? `研发加计抵减 ${fmt(rdCredit)}` : '',
        otherCredit > 0 ? `其他抵免 ${fmt(otherCredit)}` : '',
      ].filter(Boolean).join('；'),
      payable,
      citations: [DOC.citLaw, DOC.citSmallMicro],
      detail: [`适用税率 ${pct(rate.baseRate)}（${rate.label}）`],
    }),
    taxLine({
      tax: '企业所得税',
      item: '汇算应补（退）',
      basis: payable,
      basisNote: `应纳 ${fmt(payable)} − 已预缴 ${fmt(prepaid)}`,
      gross: payable,
      relief: prepaid,
      payable: due,
      citations: [DOC.citLaw],
      detail: due >= 0 ? [`应补 ${fmt(due)}，期限：次年 1 月 1 日—5 月 31 日`] : [`应退 ${fmt(Math.abs(due))}`],
    }),
  ]

  return {
    taxable,
    statutory,
    relief: round2(reliefRate + rdCredit + otherCredit),
    payable,
    prepaid,
    due,
    rate,
    smallMicro: micro,
    limits,
    lines,
    totals: sumLines(lines),
    warns: [...warns, ...micro.warns, ...limits.warns],
    notes: [
      '调整链：利润总额 → ± 纳税调整 → ± 境外所得 → − 弥补亏损 → 应纳税所得额 → × 税率 → − 减免 − 抵免 → 应纳 → − 已预缴 → 应补退。',
      '弥补亏损：一般 5 年，高新技术企业与科技型中小企业 10 年，过期作废。',
    ],
  }
}

function strongRate({ highTech, eligible }) {
  if (highTech) return { baseRate: 0.15, label: '高新技术企业 15%' }
  if (eligible) return { baseRate: 0.25, label: '法定 25%，小微企业减免后实际 5%' }
  return { baseRate: 0.25, label: '法定 25%' }
}

/**
 * 亏损弥补台账：按年度滚动，标出快到期的那部分。
 * losses: [{ year, amount }]  input.year: 本纳税年度
 */
export function lossLedger(losses = [], currentYear, highTech = false) {
  const carryYears = highTech ? 10 : 5
  const rows = (losses || []).map((loss) => {
    const year = num(loss.year)
    const expireYear = year + carryYears
    const left = expireYear - num(currentYear)
    return {
      year,
      amount: round2(pos(loss.amount)),
      expireYear,
      yearsLeft: left,
      expiring: left <= 1,
      expired: left < 0,
      note: left < 0 ? '已过结转期，不能再弥补' : (left <= 1 ? `今年是最后一年（${expireYear} 年到期）` : `还有 ${left} 年`),
    }
  })
  const usable = rows.filter((row) => !row.expired).reduce((sum, row) => sum + row.amount, 0)
  const expiring = rows.filter((row) => row.expiring && !row.expired).reduce((sum, row) => sum + row.amount, 0)
  const warns = []
  if (expiring > 0) {
    warns.push(`今年到期的可弥补亏损 ${fmt(expiring)}：过期作废不能延，汇算前必须先确认今年有足够的应纳税所得额，否则这部分就白扔了。`)
  }
  return { rows, usable: round2(usable), expiring: round2(expiring), carryYears, warns }
}
