/**
 * 增值税引擎：小规模 / 一般纳税人双轨。
 *
 * 六步里的第一、二、三、四、五步都落在这里（身份、税种、计税依据、税率与优惠、应纳税额）。
 * 第六步（实缴与应补退）在 engine/index.js 汇总。
 *
 * 三条最容易错的、这里专门处理：
 *   1. 含税价换算：减按 1% 的用 ÷(1+1%)，不是 ÷(1+3%)。
 *   2. 起征点按「申报期」判定，超了是全额计税，不是只对超出部分。
 *   3. 开具专票的部分不得免税，即使未超起征点也要缴。
 */

import {
  DOC, fmt, num, pct, pos, round2, round6, sumLines, taxLine,
} from './util.js'

/** 换算不含税销售额。rate 为该笔业务对应的征收率/税率（减按 1% 时传 0.01）。 */
export function fromTaxInclusive(amount, rate) {
  const r = num(rate)
  return round2(pos(amount) / (1 + r))
}

/** 由不含税额算含税额。 */
export function toTaxInclusive(amount, rate) {
  return round2(pos(amount) * (1 + num(rate)))
}

/**
 * 小规模纳税人。
 *
 * items: [{ name, amount, inclusive, rate, specialInvoice }]
 *   amount    金额（含税或不含税，看 inclusive）
 *   inclusive 是否含税价
 *   rate      '1%' | '3%' | '5%'  或小数
 *   specialInvoice 是否开具增值税专用发票（专票部分不得免税）
 *
 * opts: { cycle: 'month' | 'quarter', months: 3 }
 */
export function smallScaleVat(items, opts = {}) {
  const cycle = opts.cycle === 'month' ? 'month' : 'quarter'
  const threshold = cycle === 'month' ? 100000 : 300000
  const thresholdNote = cycle === 'month' ? '月 10 万' : '季 30 万'
  const warns = []

  const rows = items.map((item) => {
    const rate = normalizeRate(item.rate, 0.01)
    const special = item.specialInvoice === true
    const net = item.inclusive === true || item.inclusive === 'true'
      ? fromTaxInclusive(item.amount, rate)
      : round2(pos(item.amount))
    return {
      name: item.name || '',
      rate,
      special,
      net,
      gross: round2(net * (1 + rate)),
    }
  })

  const totalNet = round2(rows.reduce((sum, row) => sum + row.net, 0))
  const specialNet = round2(rows.filter((row) => row.special).reduce((sum, row) => sum + row.net, 0))
  const ordinaryNet = round2(totalNet - specialNet)

  // 起征点：按申报期销售总额（含专票）判定。超了全额计税。
  const overThreshold = totalNet > threshold
  if (totalNet > threshold && totalNet <= threshold * 1.05) {
    warns.push(`销售额 ${fmt(totalNet)} 略高于${thresholdNote}起征点 ${fmt(threshold)}：超过即全额计税，不是只对超出部分。临界点上下差 1 元，税额差 ${fmt(totalNet * 0.01)}（按 1%）——可考虑把开票时点挪到下一申报期，但必须与实际业务时点一致，不得跨期调节。`)
  }
  if (specialNet > 0 && !overThreshold) {
    warns.push(`开具增值税专用发票 ${fmt(specialNet)}：专票部分不得免税，即使未超起征点也要就专票部分缴税。`)
  }

  const lines = []
  for (const row of rows) {
    const taxable = overThreshold || row.special
    const rateLabel = pct(row.rate)
    const statutoryRate = row.rate === 0.01 ? 0.03 : row.rate
    const gross = round2(row.net * statutoryRate)
    const relief = round2(gross - row.net * row.rate)
    lines.push(taxLine({
      tax: '增值税',
      item: `${row.name || '销售额'}（小规模 ${rateLabel}${row.special ? '·专票' : ''}）`,
      basis: row.net,
      basisNote: row.inclusive ? undefined : '不含税销售额',
      rate: row.rate,
      rateNote: `${rateLabel} 征收率`,
      // 未达起征点：法定税额照算，全额作为"减免"列出来，实缴 0。
      // 这样税额表的"减免"列能看出免了多少，而不是 0 让人以为漏算。
      gross: taxable ? gross : round2(row.net * statutoryRate),
      relief: taxable ? relief : round2(row.net * statutoryRate),
      reliefNote: taxable
        ? (relief > 0
          ? `减征额 = 不含税销售额 × ${pct(statutoryRate - row.rate)}（${DOC.smallReduced2027}）`
          : '')
        : `未达${thresholdNote}起征点，全额免征（${DOC.vatThreshold}）`,
      payable: taxable ? round2(row.net * row.rate) : 0,
      citations: [DOC.vatThreshold, DOC.smallReduced2027],
      warn: taxable
        ? []
        : [`未达${thresholdNote}起征点，免征增值税（${DOC.vatThreshold}）`],
      detail: taxable ? [] : ['免税收入仍需在申报表"免税销售额"栏填报，不能不填。'],
    }))
  }

  return {
    taxpayer: 'small',
    cycle,
    threshold,
    totalNet,
    specialNet,
    ordinaryNet,
    overThreshold,
    // 附加税费的计税依据要用这个数（实际缴纳的增值税）
    payable: round2(lines.reduce((sum, line) => sum + pos(line.payable), 0)),
    lines,
    totals: sumLines(lines),
    warns,
    notes: [
      `起征点按申报期判定：本期${cycle === 'month' ? '按月' : '按季'}申报，标准 ${thresholdNote}（含本数）。`,
      '申报期一个会计年度内不得变更（' + DOC.vatFilingCycle + '）。',
      cycle === 'quarter'
        ? '若各月销售额波动明显、有明显低于 10 万的月份，改按月申报可能更省——但一年只能选一次。'
        : '按月申报下，单月未超 10 万即免，波动大的业务形态通常更优。',
    ],
  }
}

/**
 * 把 '1%' / '3%' / 0.01 / 0.05 / 6 统一成小数。
 *
 * 注意 '1%' 与 1 的区别：带百分号一律除以 100，否则 1% 会被当成 100%。
 * 不带百分号且大于 1 的（如 6、13）按百分数处理。
 */
export function normalizeRate(rate, fallback = 0.01) {
  if (rate === null || rate === undefined || rate === '') return fallback
  if (typeof rate === 'number') return rate > 1 ? rate / 100 : rate
  const raw = String(rate).trim()
  const hasPercent = raw.includes('%')
  const n = Number(raw.replace('%', ''))
  if (!Number.isFinite(n)) return fallback
  if (hasPercent) return n / 100
  return n > 1 ? n / 100 : n
}

/**
 * 一般纳税人。
 *
 * outputs: [{ name, net, rate, category }]          销项（不含税额）
 * inputs:  [{ name, net, rate, nonDeductible, reason, special }]
 *   nonDeductible 该笔进项不得抵扣的金额（不是比率）
 *
 * opts: {
 *   carryForward: 期初留抵,
 *   addDeductionRate: 加计抵减比率（如 0.05），0 表示不适用,
 *   mixedUseAssets: [{ name, originalValue }] 单项原值超 500 万的混合用途长期资产
 * }
 */
export function generalVat(outputs, inputs, opts = {}) {
  const warns = []
  const outRows = outputs.map((item) => {
    const rate = normalizeRate(item.rate, 0.13)
    return {
      name: item.name || '',
      rate,
      net: round2(pos(item.net)),
      tax: round2(pos(item.net) * rate),
      category: item.category || '',
    }
  })
  const outTotalNet = round2(outRows.reduce((sum, row) => sum + row.net, 0))
  const outTax = round2(outRows.reduce((sum, row) => sum + row.tax, 0))

  // 进项：按税率差额法由含税额推可抵税额，或直接用不含税额×税率。
  const inRows = inputs.map((item) => {
    const rate = item.rate === 'calc' ? 0 : normalizeRate(item.rate, 0.13)
    const net = round2(pos(item.net))
    const full = item.rate === 'calc' ? round2(pos(item.calcDeductible || item.net)) : round2(net * rate)
    const blocked = round2(Math.min(full, pos(item.nonDeductible)))
    return {
      name: item.name || '',
      rate,
      net,
      full,
      blocked,
      deductible: round2(full - blocked),
      reason: item.reason || '',
      calc: item.rate === 'calc',
    }
  })
  const inTotalNet = round2(inRows.reduce((sum, row) => sum + row.net, 0))
  const inFull = round2(inRows.reduce((sum, row) => sum + row.full, 0))
  const inBlocked = round2(inRows.reduce((sum, row) => sum + row.blocked, 0))
  const inDeductible = round2(inRows.reduce((sum, row) => sum + row.deductible, 0))

  // 口径检查：贷款利息、餐饮娱乐是否误抵。
  for (const row of inRows) {
    const word = `${row.name}${row.reason}`
    if (row.full > 0 && row.blocked === 0) {
      if (/贷款|利息/.test(word)) {
        warns.push(`进项「${row.name}」疑似贷款服务利息。贷款服务利息及与该贷款直接相关的投融资顾问费、手续费、咨询费，2026 年仍是"暂"不得抵扣（${DOC.vatReg}第 21 条）。`)
      } else if (/餐|娱乐|居民日常/.test(word)) {
        warns.push(`进项「${row.name}」属餐饮/居民日常/娱乐。2026 年判据已改为"购进并直接用于消费的才不得抵"：转售、会务、食堂外包可以抵，直接消费不得抵。请核准用途后填 blocked。`)
      }
    }
  }

  const carryForwardIn = round2(pos(opts.carryForward))
  const addRate = num(opts.addDeductionRate)
  const addDeduction = addRate > 0 ? round2(inDeductible * addRate) : 0
  if (addRate > 0) {
    warns.push(`加计抵减按 ${pct(addRate)} 计算，得 ${fmt(addDeduction)} 元。该政策有到期日与行业限制，请逐项核当期文件后使用。`)
  }

  // 销项 − 可抵进项 − 加计抵减，再用期初留抵抵减，余额转下期留抵。
  const net = round2(outTax - inDeductible - addDeduction)
  let payable
  let carryForwardOut
  if (net >= 0) {
    payable = round2(Math.max(0, net - carryForwardIn))
    carryForwardOut = round2(Math.max(0, carryForwardIn - net))
  } else {
    payable = 0
    carryForwardOut = round2(carryForwardIn + Math.abs(net))
  }

  if (payable === 0 && carryForwardOut > 0) {
    warns.push(`本期无应纳税额，期末留抵 ${fmt(carryForwardOut)}。长期大额留抵叠加长期零申报是典型异常组合；留抵退税需纳税信用 A 或 B 级、36 个月无骗税虚开记录（${DOC.vatNotice10}）。`)
  }
  if (outRows.some((row) => row.rate === 0.13) && outRows.some((row) => row.rate === 0.09)
    && inRows.some((row) => row.rate === 0.13)) {
    // 仅提示，不定性
    warns.push('存在 13% 与 9% 销项并存、且进项集中在 13%：若进销项税率结构长期错配，会进入纳税评估的进销项匹配指标。请确认业务结构真实，并保留分类核算依据。')
  }
  if (inBlocked > 0) {
    warns.push(`本期进项转出 ${fmt(inBlocked)}：用于简易计税、免税、集体福利、个人消费及非正常损失的进项必须转出，漏转是常见补税点。`)
  }

  // 销项 / 进项 / 加计抵减这三行是"过程行"，不是独立的应纳税额。
  // component: true 让汇总与税额结构跳过它们——否则销项和应纳会被加两遍。
  const lines = [
    taxLine({
      tax: '增值税',
      item: '销项税额合计',
      basis: outTotalNet,
      basisNote: '不含税销售额',
      gross: outTax,
      relief: 0,
      payable: outTax,
      citations: [DOC.vatLaw, DOC.vatReg],
      component: true,
    }),
    taxLine({
      tax: '增值税',
      item: '进项税额（可抵扣）',
      basis: inTotalNet,
      basisNote: '可抵扣进项合计（已扣减转出）',
      gross: inDeductible,
      relief: 0,
      payable: 0,
      citations: [DOC.vatReg],
      component: true,
      detail: inBlocked > 0 ? [`其中不得抵扣/进项转出 ${fmt(inBlocked)}`] : [],
    }),
  ]
  if (addDeduction > 0) {
    lines.push(taxLine({
      tax: '增值税',
      item: '加计抵减额',
      basis: inDeductible,
      rateNote: `${pct(addRate)} 加计`,
      gross: 0,
      relief: addDeduction,
      payable: 0,
      citations: [DOC.vatNotice10],
      component: true,
      warn: ['加计抵减有到期日与行业限制，须逐项核当期文件。'],
    }))
  }
  // 期初留抵实际抵减了多少：只有净额为正时才用得上
  const carryUsed = net >= 0 ? round2(Math.min(carryForwardIn, net)) : 0
  const totalRelief = round2(inDeductible + addDeduction + carryUsed)

  lines.push(taxLine({
    tax: '增值税',
    item: '本期应纳增值税',
    basis: outTotalNet,
    gross: outTax,
    relief: totalRelief,
    // 这一行必须满足：法定税额 − 减免 = 实缴，否则底稿上加减对不上
    reliefNote: [
      inDeductible > 0 ? `进项税额 ${fmt(inDeductible)}` : '',
      addDeduction > 0 ? `加计抵减 ${fmt(addDeduction)}` : '',
      carryUsed > 0 ? `抵减期初留抵 ${fmt(carryUsed)}` : '',
    ].filter(Boolean).join(' ＋ '),
    payable,
    citations: [DOC.vatLaw],
    detail: [
      `销项税额 ${fmt(outTax)}（不含税销售额 ${fmt(outTotalNet)}）`,
      `可抵扣进项 ${fmt(inDeductible)}${inBlocked > 0 ? `（已转出 ${fmt(inBlocked)}）` : ''}`,
      addDeduction > 0 ? `加计抵减 ${fmt(addDeduction)}` : '',
      `期初留抵 ${fmt(carryForwardIn)}，本期动用 ${fmt(carryUsed)}`,
      `期末留抵 ${fmt(carryForwardOut)}`,
    ].filter(Boolean),
  }))

  return {
    taxpayer: 'general',
    outputNet: outTotalNet,
    outputTax: outTax,
    inputNet: inTotalNet,
    inputFull: inFull,
    inputBlocked: inBlocked,
    inputDeductible: inDeductible,
    addDeduction,
    carryForwardIn,
    carryForwardOut,
    payable,
    burdenRate: outTotalNet > 0 ? round6(payable / outTotalNet) : 0,
    outRows,
    inRows,
    lines,
    totals: { gross: outTax, relief: round2(inDeductible + addDeduction), payable },
    warns,
    notes: [
      '一般纳税人应纳税额 = 销项税额 − 进项税额，凭票抵扣（认证/勾选确认）。',
      '混合用途长期资产单项原值 500 万元以内可全额抵扣；超过的分档分摊。',
      '无法划分用途的进项按销售额比例分摊，次年 1 月申报期内做全年汇总清算——错过要补税加滞纳金。',
    ],
  }
}

/**
 * 一般纳税人与小规模的身份临界：应登记未登记检查。
 * 年应征销售额超过 500 万应登记一般纳税人。
 */
export function identityCheck(annualSales) {
  const sales = pos(annualSales)
  const threshold = 5000000
  return {
    annualSales: sales,
    threshold,
    over: sales > threshold,
    gap: round2(threshold - sales),
    note: sales > threshold
      ? `连续 12 个月应征销售额 ${fmt(sales)} 已超 500 万，应登记为一般纳税人；未登记按小规模申报属高风险。`
      : `距 500 万登记线 ${fmt(Math.max(0, threshold - sales))}。`,
  }
}

/** 由 items 数组直接算增值税，自动按身份分流。 */
export function computeVat(input) {
  const taxpayer = input.taxpayer === 'general' ? 'general' : 'small'
  if (taxpayer === 'general') {
    return generalVat(input.outputs || [], input.inputs || [], {
      carryForward: input.carryForward,
      addDeductionRate: input.addDeductionRate,
    })
  }
  return smallScaleVat(input.items || [], { cycle: input.cycle, months: input.months })
}
