/**
 * 附加税费、印花税、房产税、城镇土地使用税、土地增值税、消费税。
 *
 * 一条容易错到底的口径：**附加税费的计税依据是「实际缴纳的增值税＋消费税」，不是应纳增值税。**
 * 有即征即退、减免退税、留抵时两者不等。这里要求调用方把 actualVat / actualConsumption 传进来，
 * 不传就退化成应纳额并在 warn 里说明。
 */

import {
  CONSUMPTION_TABLE, DOC, LAT_BRACKETS, STAMP_KINDS,
  fmt, num, pct, pos, round2, round6, sumLines, taxLine,
} from './util.js'

/** 城建税：市区 7%、县城和镇 5%、其他 1%。 */
export const SURCHARGE_LOCATIONS = {
  city: { rate: 0.07, label: '市区 7%' },
  county: { rate: 0.05, label: '县城和镇 5%' },
  other: { rate: 0.01, label: '其他 1%' },
}

/**
 * 附加税费。
 *
 * opts: { location: 'city'|'county'|'other', halve: 是否享受六税两费减半 }
 * input: { actualVat, actualConsumption, payableVat, payableConsumption }
 */
export function surcharges(input = {}, opts = {}) {
  const location = SURCHARGE_LOCATIONS[opts.location] ? opts.location : 'city'
  const cityRate = SURCHARGE_LOCATIONS[location].rate
  const warns = []

  const actualVat = input.actualVat !== undefined ? pos(input.actualVat) : pos(input.payableVat)
  const actualConsumption = input.actualConsumption !== undefined
    ? pos(input.actualConsumption)
    : pos(input.payableConsumption)

  if (input.actualVat === undefined && pos(input.payableVat) > 0) {
    warns.push(`未提供"实际缴纳的增值税"，按应纳额 ${fmt(pos(input.payableVat))} 计算。若本期有即征即退、减免退税或留抵抵减，实际缴纳额与应纳额不等，请核准后传入 actualVat。`)
  }
  if (input.actualVat !== undefined && pos(input.payableVat) > 0
    && round2(pos(input.actualVat)) !== round2(pos(input.payableVat))) {
    warns.push(`应纳增值税 ${fmt(pos(input.payableVat))} 与实际缴纳 ${fmt(pos(input.actualVat))} 不等：附加税费按实际缴纳额计算，两者不能混用。`)
  }
  const base = round2(actualVat + actualConsumption)
  const halve = opts.halve === true

  const lines = []
  const defs = [
    { tax: '城市维护建设税', rate: cityRate, label: SURCHARGE_LOCATIONS[location].label },
    { tax: '教育费附加', rate: 0.03, label: '3%' },
    { tax: '地方教育附加', rate: 0.02, label: '2%' },
  ]
  for (const def of defs) {
    const gross = round2(base * def.rate)
    const relief = halve ? round2(gross * 0.5) : 0
    lines.push(taxLine({
      tax: def.tax,
      item: `${def.tax}（${def.label}）`,
      basis: base,
      basisNote: '实际缴纳的增值税 ＋ 消费税',
      rate: def.rate,
      gross,
      relief,
      reliefNote: halve ? `六税两费减半（${DOC.sixTaxTwoFee}）` : '',
      payable: round2(gross - relief),
      citations: [DOC.surcharge, ...(halve ? [DOC.sixTaxTwoFee] : [])],
    }))
  }

  if (halve) {
    warns.push('六税两费减半资格分段判定：1—6 月看上上年度汇算结果，7—12 月看上年度汇算结果。同一自然年内可能只有半年有资格。')
  }

  return {
    location,
    base,
    actualVat,
    actualConsumption,
    halve,
    lines,
    totals: sumLines(lines),
    warns,
    notes: ['计税依据是实际缴纳的增值税＋消费税，不是应纳增值税。'],
  }
}

/**
 * 印花税。
 *
 * items: [{ kind, amount, vatSeparated }]
 *   kind          STAMP_KINDS 的键
 *   amount        合同所列金额
 *   vatSeparated  合同是否明确分列增值税款（分列则不计入计税依据）
 *   vatAmount     分列的增值税额（vatSeparated 为 true 时必填；不填则按税率反推）
 *
 * opts: { halve: 六税两费减半 }
 */
export function stampDuty(items = [], opts = {}) {
  const warns = []
  const halve = opts.halve === true
  const lines = []

  for (const item of items) {
    const kind = STAMP_KINDS[item.kind]
    if (!kind) {
      warns.push(`印花税税目「${item.kind}」不在内置税目表内，已跳过。`)
      continue
    }
    const grossAmount = round2(pos(item.amount))
    if (grossAmount === 0) continue

    // 计税依据不含"合同明确列明"的增值税款（印花税法第五条）。
    // 关键：必须是合同上白纸黑字列明的税额，不能按税率反推——
    // 反推出的数不是列明额，且建筑/运输/租赁 9%、现代服务 6%，一律按 13% 会压小税基、少缴。
    let basis = grossAmount
    let separated = false
    if (item.vatSeparated === true) {
      if (item.vatAmount !== undefined && pos(item.vatAmount) > 0) {
        separated = true
        basis = round2(grossAmount - round2(pos(item.vatAmount)))
      } else {
        // 勾了"已分列"却没填列明税额：按未分列全额计税，并提醒补填，绝不自己造一个数。
        warns.push(`合同「${kind.label} ${fmt(grossAmount)}」勾选了"已分列增值税"却没填列明的税额，本次按合同全额计税。请填合同上实际列明的增值税额再重算。`)
      }
    }

    const gross = round2(basis * kind.rate)
    const relief = halve ? round2(gross * 0.5) : 0
    lines.push(taxLine({
      tax: '印花税',
      item: `${kind.label}${separated ? '（已分列增值税）' : '（未分列，按合计金额）'}`,
      basis,
      basisNote: separated ? '合同金额 − 列明的增值税款' : '合同所列金额',
      rate: kind.rate,
      gross,
      relief,
      reliefNote: halve ? `六税两费减半（${DOC.sixTaxTwoFee}）` : '',
      payable: round2(gross - relief),
      citations: [DOC.stampLaw, ...(halve ? [DOC.sixTaxTwoFee] : [])],
      warn: separated ? [] : (kind.rate >= 0.001
        ? [`未分列增值税：合同写"含税价 X"且不分列的，按含税额计税，税基被抬高。加一行字就能省。`]
        : []),
    }))
  }

  if (lines.some((line) => line.warn.length > 0)) {
    warns.push('印花税计税依据不含合同明确列明的增值税款。同一份合同，写"含税 113 万"与写"不含税 100 万＋税额 13 万"，出租合同能差 1,300 元。')
  }

  return {
    lines,
    totals: sumLines(lines),
    halve,
    warns,
    notes: [
      '只对书面合同计税；口头、未书面化的订单不征，但被认定存在应税凭证时仍要补。',
      '营业账簿按实收资本＋资本公积合计，只对增加部分计税。',
      '借款合同仅指银行及其他金融机构借款，企业间借款不征。',
    ],
  }
}

/**
 * 房产税。
 *
 * input: fromValue / fromRent（见下）
 * opts:  { halve: 六税两费减半（房产税属于"六税"，小规模/小微可减半）, cycle: 'month'|'quarter' }
 *        房产税按期缴纳：用户没填 months 时，按申报期默认（月 1 / 季 3），
 *        不再一律全年 12 个月——否则一个季度期会把全年税额算进去，结转时再重复计。
 */
export function propertyTax(input = {}, opts = {}) {
  const warns = []
  const lines = []
  const halve = opts.halve === true
  // 显式传了申报期：按季默认 3 个月、按月 1 个月；
  // 没传 cycle（老调用/直接调用）：保持历史语义"全年 12 个月"，向后兼容。
  const defaultMonths = opts.cycle === 'quarter' ? 3 : (opts.cycle === 'month' ? 1 : 12)

  const value = input.fromValue
  if (value && pos(value.originalValue) > 0) {
    const deductRate = value.deductRate === undefined ? 0.3 : num(value.deductRate)
    const months = value.months === undefined || value.months === '' ? defaultMonths : num(value.months)
    const original = round2(pos(value.originalValue))
    const residual = round2(original * (1 - deductRate))
    const annual = round2(residual * 0.012)
    const gross = round2(annual * (months / 12))
    const relief = halve ? round2(gross * 0.5) : 0
    if (value.landIncluded === false) {
      warns.push('房产原值未包含地价：从价计征的房产原值应包含取得土地使用权支付的价款及附属设备。地价未计入会少缴，属常见补税点。')
    }
    if (value.selfBuilt === true) {
      warns.push('自建房产：应按完工（验收）时点转固并自次月起计征，不得等房产证办下来才报。')
    }
    lines.push(taxLine({
      tax: '房产税',
      item: '从价计征',
      basis: residual,
      basisNote: `房产原值 ${fmt(original)} × (1 − ${pct(deductRate)})`,
      rate: 0.012,
      gross,
      relief,
      reliefNote: halve ? `六税两费减半（${DOC.sixTaxTwoFee}）` : '',
      payable: round2(gross - relief),
      citations: [DOC.propertyTax, ...(halve ? [DOC.sixTaxTwoFee] : [])],
      detail: [`计征月份 ${months} 个月`],
      warn: value.landIncluded === false ? ['原值未含地价，须补计。'] : [],
    }))
  }

  for (const rent of input.fromRent || []) {
    const monthly = round2(pos(rent.monthlyRent))
    const months = rent.months === undefined || rent.months === '' ? defaultMonths : num(rent.months)
    if (monthly === 0) continue
    const gross = round2(monthly * months * 0.12)
    const relief = halve ? round2(gross * 0.5) : 0
    lines.push(taxLine({
      tax: '房产税',
      item: `从租计征${rent.name ? '·' + rent.name : ''}`,
      basis: round2(monthly * months),
      basisNote: `月租金 ${fmt(monthly)} × ${months} 个月`,
      rate: 0.12,
      gross,
      relief,
      reliefNote: halve ? `六税两费减半（${DOC.sixTaxTwoFee}）` : '',
      payable: round2(gross - relief),
      citations: [DOC.propertyTax, ...(halve ? [DOC.sixTaxTwoFee] : [])],
      warn: months === 0 ? ['免租期：免租期间由产权所有人按房产余值从价计征，不能两头都免。'] : [],
    }))
  }

  return { lines, totals: sumLines(lines), warns, notes: ['从价 1.2%（按余值）、从租 12%（按租金收入）。'] }
}

/** 城镇土地使用税：按实际占用面积 × 单位税额。也是六税之一，小规模/小微可减半。 */
export function landUseTax(items = [], opts = {}) {
  const halve = opts.halve === true
  // 与房产税一致：按季默认 3 个月、按月 1 个月、不传保持 12（向后兼容）
  const defaultMonths = opts.cycle === 'quarter' ? 3 : (opts.cycle === 'month' ? 1 : 12)
  const lines = items.map((item) => {
    const area = pos(item.area)
    const unit = num(item.unitTax)
    const months = item.months === undefined || item.months === '' ? defaultMonths : num(item.months)
    const gross = round2(area * unit * (months / 12))
    const relief = halve ? round2(gross * 0.5) : 0
    return taxLine({
      tax: '城镇土地使用税',
      item: item.name || '实际占用土地',
      basis: area,
      basisNote: `${fmt(area)} 平方米 × ${fmt(unit)} 元/平方米·年`,
      gross,
      relief,
      reliefNote: halve ? `六税两费减半（${DOC.sixTaxTwoFee}）` : '',
      payable: round2(gross - relief),
      citations: [DOC.landUseTax, ...(halve ? [DOC.sixTaxTwoFee] : [])],
      detail: [`计征月份 ${months} 个月`],
    })
  })
  const warns = []
  if (items.some((item) => item.areaNote)) {
    warns.push('计税面积应按实际占用面积，含围墙外道路、绿化等，不只按房产证面积。')
  }
  return { lines, totals: sumLines(lines), warns, notes: ['单位税额按当地分级标准，须查本地区文件。'] }
}

/**
 * 土地增值税（四级超率累进）。
 *
 * input: {
 *   transferIncome,          转让收入（不含增值税）
 *   deductible,              扣除项目合计（取得土地价款＋开发成本＋开发费用＋税金＋加计扣除）
 *   oldHouse,                旧房转让（不适用 20% 加计扣除）
 * }
 */
export function landValueAddedTax(input = {}) {
  const income = round2(pos(input.transferIncome))
  const deductible = round2(pos(input.deductible))
  const warns = []

  if (income === 0) return { lines: [], totals: sumLines([]), warns, notes: [] }
  if (deductible === 0) {
    warns.push('扣除项目合计为 0：土增税必须逐项归集取得土地价款、开发成本、开发费用、税金与加计扣除，缺项会让增值率虚高、税率跳档。')
  }

  const valueAdded = round2(income - deductible)
  if (valueAdded <= 0) {
    return {
      lines: [taxLine({
        tax: '土地增值税',
        item: '无增值额',
        basis: income,
        gross: 0,
        relief: 0,
        payable: 0,
        citations: [DOC.lat],
        detail: [`转让收入 ${fmt(income)}，扣除项目 ${fmt(deductible)}，增值额 ${fmt(valueAdded)}`],
      })],
      totals: sumLines([]),
      warns,
      notes: ['增值额未超过扣除项目金额 20% 的普通住宅，免征土地增值税。'],
    }
  }

  const ratio = deductible > 0 ? valueAdded / deductible : Infinity
  const bracket = LAT_BRACKETS.find((b) => ratio <= b.ceiling) || LAT_BRACKETS[LAT_BRACKETS.length - 1]
  const tax = round2(Math.max(0, valueAdded * bracket.rate - deductible * bracket.quick))

  const ordinaryExempt = ratio <= 0.2 && input.ordinaryHousing === true
  if (ordinaryExempt) {
    warns.push('增值率未超过 20% 且属普通住宅：符合免征条件（《土地增值税暂行条例》第八条）。请核准"普通住宅"认定标准（各省不同）。')
  }
  if (ratio > 0.2 && ratio < 0.25) {
    warns.push('增值率在 20%—25% 区间：普通住宅免税临界点附近，1 元的成本归集差异可能决定免还是全额征，务必核准扣除项目。')
  }

  const lines = [taxLine({
    tax: '土地增值税',
    item: `四级超率累进（增值率 ${pct(ratio)}，适用 ${pct(bracket.rate)}）`,
    basis: valueAdded,
    basisNote: `转让收入 ${fmt(income)} − 扣除项目 ${fmt(deductible)}`,
    rate: bracket.rate,
    gross: round2(valueAdded * bracket.rate),
    relief: round2(deductible * bracket.quick) + (ordinaryExempt ? tax : 0),
    reliefNote: bracket.quick > 0
      ? `速算扣除 = 扣除项目 ${fmt(deductible)} × ${pct(bracket.quick)}`
      : (ordinaryExempt ? '普通住宅增值率未超 20%，免征' : ''),
    payable: ordinaryExempt ? 0 : tax,
    citations: [DOC.lat],
    detail: [
      `增值额 ${fmt(valueAdded)}`,
      `增值率 = 增值额 ÷ 扣除项目 = ${pct(ratio)}`,
      input.oldHouse === true ? '旧房转让：不适用 20% 加计扣除' : '新房：开发费用按 10% 以内计算扣除，另可加计 20%',
    ],
    warn: ratio > 0.2 && ratio < 0.25 ? ['增值率贴近 20% 免税临界点，请核准扣除项目归集。'] : [],
  })]

  return { lines, totals: sumLines(lines), valueAdded, ratio, warns, notes: ['四级超率累进：30% / 40% / 50% / 60%。'] }
}

/**
 * 消费税。
 *
 * items: [{ kind, amount, quantity }]
 *   amount    不含增值税销售额
 *   quantity  从量计税的数量（按税率表单位）
 */
export function consumptionTax(items = []) {
  const warns = []
  const lines = []

  for (const item of items) {
    const def = CONSUMPTION_TABLE[item.kind]
    if (!def) {
      warns.push(`消费税税目「${item.kind}」不在内置税率表内，已跳过。`)
      continue
    }
    const amount = round2(pos(item.amount))
    const qty = pos(item.quantity)
    const adValorem = round2(amount * def.adValorem)
    const perUnit = round2(qty * def.perUnit)
    const gross = round2(adValorem + perUnit)
    if (gross === 0) continue
    lines.push(taxLine({
      tax: '消费税',
      item: def.label,
      basis: amount,
      basisNote: amount > 0 ? '不含增值税销售额' : '',
      rate: def.adValorem || null,
      rateNote: [
        def.adValorem > 0 ? pct(def.adValorem) : '',
        def.perUnit > 0 ? `${fmt(def.perUnit, 3)} 元/${def.unit || '单位'}` : '',
      ].filter(Boolean).join(' ＋ '),
      gross,
      relief: 0,
      payable: gross,
      citations: [DOC.consumptionTax],
      detail: [
        adValorem > 0 ? `从价 ${fmt(amount)} × ${pct(def.adValorem)} = ${fmt(adValorem)}` : '',
        perUnit > 0 ? `从量 ${fmt(qty)} × ${fmt(def.perUnit, 3)} = ${fmt(perUnit)}` : '',
        def.note,
      ].filter(Boolean),
    }))
  }

  warns.push('消费税税率表须按当期最新税率表核对（本引擎内置值为参考值，烟酒类分级以调拨价/出厂价判定）。')
  return { lines, totals: sumLines(lines), warns, notes: [] }
}

/** 各税种占比，用于底稿的税额结构表。 */
export function taxStructure(lines) {
  const total = round2(lines.reduce((sum, line) => sum + pos(line.payable), 0))
  const map = new Map()
  for (const line of lines) {
    const key = line.tax
    map.set(key, round2((map.get(key) || 0) + pos(line.payable)))
  }
  return [...map.entries()]
    .map(([tax, amount]) => ({
      tax,
      amount,
      share: total > 0 ? round6(amount / total) : 0,
    }))
    .sort((a, b) => b.amount - a.amount)
}
