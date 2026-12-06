/**
 * 编排层：把身份、项目收入、进项、费用、工资、三表串成一次完整测算。
 *
 * 六步固定顺序，一步都不能跳：
 *   1 定身份  2 定税种  3 定计税依据  4 定税率与优惠  5 算应纳税额  6 算实缴与应补退
 *
 * 出口只有一个 `computeAll(profile)`：
 *   面板、对话工具、底稿导出、报告生成，全部走这一个函数。
 *   面板里的数字和底稿上的数字永远一致，因为它们来自同一个返回值。
 */

import {
  POLICY_AS_OF, fmt, num, payableLines, pct, pos, round2, round6, sumLines,
} from './util.js'
import { computeVat, identityCheck } from './vat.js'
import {
  consumptionTax, landUseTax, landValueAddedTax, propertyTax, stampDuty, surcharges, taxStructure,
} from './other-taxes.js'
import { citAnnual, citPrepay, limitDeductions, lossLedger, smallMicroCheck } from './cit.js'
import {
  iitAnnual, iitBonus, iitBusiness, iitLabor, iitSalaryCumulative, specialDeductionTotal,
} from './iit.js'
import { crossStatement, ratios, statementInternal, summarize } from './reconcile.js'
import { sanityCheck } from './sanity.js'

/**
 * profile 结构（面板录入的就是这一份）：
 * {
 *   meta: { companyName, period, preparer, region, cityLevel },
 *   identity: {
 *     taxpayer: 'small' | 'general',
 *     cycle: 'month' | 'quarter',
 *     industry, restrictedIndustry, highTech, smallMicro,
 *     socialCreditLevel, employeeCount, assetTotal,
 *   },
 *   revenue: {
 *     items: [{ name, amount, inclusive, rate, specialInvoice, category, quantity }],
 *     // 一般纳税人用 outputs；小规模用 items
 *     outputs: [{ name, net, rate }],
 *     inputs: [{ name, net, rate, nonDeductible, reason }],
 *     carryForward, addDeductionRate,
 *   },
 *   stamps: [{ kind, amount, vatSeparated, vatAmount }],
 *   property: { fromValue: {...}, fromRent: [...] },
 *   landUse: [{ name, area, unitTax, months }],
 *   consumption: [{ kind, amount, quantity }],
 *   lat: { transferIncome, deductible, ordinaryHousing, oldHouse },
 *   payroll: {
 *     month, monthlyIncome, cumulativeSpecial, specialAddItems, cumulativeOther, cumulativePrepaid,
 *     bonus, annualTaxable,
 *     labor: [{ amount }],
 *   },
 *   cit: { profitTotal, adjustAdd, adjustLess, lossOffset, prepaid, ... 限额项 },
 *   statements: { balance, income, cashflow, vatDeclared, payrollDeclared, inventory, bank },
 *   halve: 是否享受六税两费减半,
 * }
 */
export function computeAll(profile = {}) {
  const meta = profile.meta || {}
  const identity = normalizeIdentity(profile.identity || {})
  const revenue = profile.revenue || {}
  const citInput = profile.cit || {}
  const payroll = profile.payroll || {}
  const warnings = []
  const steps = []

  // ── 第一步 · 定身份 ──────────────────────────────────────────────
  const annualSalesGuess = round2(pos(revenue.items || revenue.outputs
    ? sumAmount(revenue, identity) : 0) * (identity.cycle === 'month' ? 12 : 4))
  const identityResult = identityCheck(annualSalesGuess)
  steps.push({
    step: 1,
    title: '定身份',
    facts: [
      `纳税人身份：${identity.taxpayer === 'general' ? '一般纳税人' : '小规模纳税人'}`,
      `申报期：${identity.cycle === 'month' ? '按月' : '按季'}`,
      `行业：${identity.industry || '未填'}`,
      identity.highTech ? '高新技术企业：是' : '',
      `年化销售额估算 ${fmt(annualSalesGuess)}（${identityResult.over ? '已超' : '距'} 500 万登记线）`,
    ].filter(Boolean),
    warn: identityResult.over ? [identityResult.note] : [],
  })
  if (identityResult.over) warnings.push(identityResult.note)

  // ── 第二步 · 定税种 ──────────────────────────────────────────────
  const vatResult = computeVat({
    taxpayer: identity.taxpayer,
    cycle: identity.cycle,
    items: revenue.items || [],
    outputs: revenue.outputs || [],
    inputs: revenue.inputs || [],
    carryForward: revenue.carryForward,
    addDeductionRate: revenue.addDeductionRate,
  })
  warnings.push(...vatResult.warns)

  const vatPayable = vatResult.payable || 0
  const halveDecision = resolveHalveEligibility(profile, identity, citInput)
  const halve = halveDecision.halve
  if (halveDecision.note) warnings.push(halveDecision.note)

  const surchargeResult = surcharges(
    { actualVat: vatPayable },
    { location: identity.cityLevel, halve },
  )
  warnings.push(...surchargeResult.warns)

  const stampResult = stampDuty(profile.stamps || [], { halve, taxpayer: identity.taxpayer })
  warnings.push(...stampResult.warns)

  const propertyResult = propertyTax(profile.property || {}, { halve, cycle: identity.cycle })
  warnings.push(...propertyResult.warns)

  const landUseResult = landUseTax(profile.landUse || [], { halve, cycle: identity.cycle })
  const consumptionResult = consumptionTax(profile.consumption || [])
  if ((profile.consumption || []).length > 0) warnings.push(...consumptionResult.warns)

  const latResult = profile.lat && pos(profile.lat.transferIncome) > 0
    ? landValueAddedTax(profile.lat)
    : { lines: [], totals: sumLines([]), warns: [], notes: [] }
  warnings.push(...latResult.warns)

  const citPrepayResult = citPrepay({
    profitTotal: citInput.profitTotal,
    specificTaxable: citInput.specificTaxable,
    nonTaxableIncome: citInput.nonTaxableIncome,
    taxFreeIncome: citInput.taxFreeIncome,
    acceleratedDepreciation: citInput.acceleratedDepreciation,
    lossOffset: citInput.lossOffset,
    businessEntertainment: citInput.limits?.businessEntertainment,
    advertising: citInput.limits?.advertising,
    prepaid: citInput.prepaid,
    smallMicro: {
      taxableIncome: citInput.taxableIncome,
      staffAverage: identity.employeeCount,
      assetAverage: identity.assetTotal,
      restrictedIndustry: identity.restrictedIndustry,
    },
  })
  warnings.push(...citPrepayResult.warns)

  if (profile.citAnnual === true || pos(citInput.lossAvailable) > 0) {
    const annual = citAnnual({      profitTotal: citInput.profitTotal,
      adjustAdd: citInput.adjustAdd,
      adjustLess: citInput.adjustLess,
      overseasIncome: citInput.overseasIncome,
      lossOffset: citInput.lossOffset,
      lossAvailable: citInput.lossAvailable,
      lossYearsLeft: citInput.lossYearsLeft,
      prepaid: citInput.prepaid,
      highTech: identity.highTech,
      rdExpense: citInput.rdExpense,
      rdCredit: citInput.rdCredit,
      taxCredit: citInput.taxCredit,
      revenue: revenue.items ? sumNet(revenue, identity) : citInput.revenue,
      staffAverage: identity.employeeCount,
      assetAverage: identity.assetTotal,
      restrictedIndustry: identity.restrictedIndustry,
      limits: citInput.limits || {},
    })
    warnings.push(...annual.warns)
    citPrepayResult.annual = annual
  }

  const payrollResult = computePayroll(payroll, identity)
  warnings.push(...payrollResult.warns)

  const involvedTaxes = ['增值税']
  if (vatPayable > 0) involvedTaxes.push('附加税费')
  if ((profile.stamps || []).length > 0) involvedTaxes.push('印花税')
  if (pos(citInput.profitTotal) > 0) involvedTaxes.push('企业所得税')
  // 个税按税种只算一次（工资薪金与年终奖是同一税种的两种计税方式，不是一个税种）
  if (pos(payroll.monthlyIncome) > 0 || pos(payroll.bonus) > 0) involvedTaxes.push('个人所得税')
  if (profile.property?.fromValue || profile.property?.fromRent) involvedTaxes.push('房产税')
  if ((profile.landUse || []).length > 0) involvedTaxes.push('城镇土地使用税')
  if ((profile.consumption || []).length > 0) involvedTaxes.push('消费税')
  if (profile.lat && pos(profile.lat.transferIncome) > 0) involvedTaxes.push('土地增值税')

  steps.push({
    step: 2,
    title: '定税种',
    facts: [
      `本期涉及 ${involvedTaxes.length} 个税种：${involvedTaxes.join('、')}。`,
      '一笔业务可能同时触发多个税种——卖货触发增值税＋附加＋印花（买卖合同）＋企税，卖房再加土增税。先把税种列全，再算金额；漏一个税种，整张表都要重做。',
    ],
    warn: [],
  })

  // ── 第三步 · 定计税依据 ──────────────────────────────────────────
  const vatBasisText = identity.taxpayer === 'general'
    ? `销项税额 ${fmt(vatResult.outputTax)} − 可抵扣进项 ${fmt(vatResult.inputDeductible)}${vatResult.carryForwardIn > 0 ? ` − 抵减期初留抵 ${fmt(vatResult.carryForwardIn)}` : ''} = 应纳 ${fmt(vatPayable)}`
    : `不含税销售额 ${fmt(vatResult.totalNet)}${vatResult.overThreshold ? '（已超起征点，全额计税）' : '（未超起征点，免征）'}`
  steps.push({
    step: 3,
    title: '定计税依据',
    facts: [
      `增值税：${vatBasisText}`,
      `附加税费：以实际缴纳的增值税 ${fmt(vatPayable)} 为基数（不是应纳额；有即征即退、减免退税时两者不等）`,
      '印花税：合同所列金额；明确列明的增值税款不计入（印花税法第五条）',
      `企业所得税：利润总额 ± 纳税调整${pos(citInput.profitTotal) > 0 ? `，本期利润总额 ${fmt(citInput.profitTotal)}` : '（未填利润总额）'}`,
      '个人所得税：累计收入 − 减除费用 − 专项扣除 − 专项附加扣除 − 其他扣除',
    ],
    warn: [],
  })

  // ── 第四步 · 定税率与优惠 ────────────────────────────────────────
  const reliefs = collectReliefs(identity, vatResult, halve, payrollResult)
  steps.push({
    step: 4,
    title: '定税率与优惠',
    facts: reliefs.map((r) => `${r.name}：${r.note}`),
    warn: reliefs.filter((r) => r.risk).map((r) => r.risk),
  })

  // ── 第五步 · 算应纳税额 ──────────────────────────────────────────
  // 没录数据的税种不往税额表里塞空行——一张表上五行为零，看的人会以为哪里错了。
  const citLines = (pos(citInput.profitTotal) > 0 || pos(citInput.taxableIncome) > 0)
    ? [...citPrepayResult.lines, ...(citPrepayResult.annual ? citPrepayResult.annual.lines : [])]
    : []

  const allLines = [
    ...vatResult.lines,
    ...surchargeResult.lines,
    ...stampResult.lines,
    ...propertyResult.lines,
    ...landUseResult.lines,
    ...consumptionResult.lines,
    ...latResult.lines,
    ...citLines,
    ...payrollResult.lines,
  ].filter((line) => !(line.gross === 0 && line.relief === 0 && line.payable === 0 && line.basis === 0))

  // 第五步落实成"先全额、再减免、最后相减"的算式，这正是申报表的结构
  const taxOnlyForStep = payableLines(allLines)
  const stepFiveFacts = []
  for (const line of taxOnlyForStep) {
    if (line.relief > 0) {
      stepFiveFacts.push(`${line.tax}·${line.item}：法定 ${fmt(line.gross)} − 减免 ${fmt(line.relief)} = ${fmt(line.payable)}${line.reliefNote ? `（${line.reliefNote}）` : ''}`)
    } else {
      stepFiveFacts.push(`${line.tax}·${line.item}：${line.rateNote ? `${line.rateNote}，` : ''}应纳 ${fmt(line.payable)}`)
    }
  }
  steps.push({
    step: 5,
    title: '算应纳税额',
    facts: [
      '先按法定税率算全额，再算减免额，最后相减——这是申报表的结构，也是复核的路径。',
      ...stepFiveFacts,
    ],
    warn: [],
  })

  // ── 第六步 · 算实缴与应补退 ──────────────────────────────────────
  // 汇总与税额结构只用真正的税额行，过程行（销项/进项/加计抵减）不算进去，
  // 否则销项与应纳会被加两遍。
  const taxOnly = payableLines(allLines)
  const grossTotal = round2(taxOnly.reduce((sum, line) => sum + pos(line.gross), 0))
  const reliefTotal = round2(taxOnly.reduce((sum, line) => sum + pos(line.relief), 0))
  const payableTotal = round2(taxOnly.reduce((sum, line) => sum + pos(line.payable), 0))
  const composition = taxStructure(taxOnly)

  steps.push({
    step: 6,
    title: '算实缴与应补退',
    facts: [
      `法定税额合计 ${fmt(grossTotal)}`,
      `减免合计 ${fmt(reliefTotal)}`,
      `本期应纳税费合计 ${fmt(payableTotal)}`,
      '累计口径一把算到底，中途不取整。',
    ],
    warn: [],
  })

  // ── 三表勾稽 ────────────────────────────────────────────────────
  const st = profile.statements || {}
  const findings = [
    ...statementInternal(st),
    ...crossStatement({
      income: st.income,
      vat: st.vatDeclared
        ? { ...st.vatDeclared, outputTax: vatResult.outputTax || vatResult.totals?.gross }
        : (st.vatDeclared === undefined && st.income
          ? { declaredSales: st.income?.revenue }
          : st.vatDeclared),
      payroll: st.payrollDeclared,
      inventory: st.inventory,
      bank: st.bank,
      property: st.property,
    }),
  ]
  const recon = summarize(findings)
  if (recon.high > 0) {
    warnings.push(`三表勾稽有 ${recon.high} 处高危差异，合计影响 ${fmt(recon.affectedAmount)} 元。差异不等于问题，但每一条都必须写出一句解释。`)
  }

  const ratioRows = ratios({
    income: st.income,
    balance: st.balance,
    vat: { payable: vatPayable },
    cit: { payable: citPrepayResult.payable },
  })

  // ── 风险体检 ────────────────────────────────────────────────────
  const checklist = buildChecklist({ identity, vatResult, surchargeResult, stampResult, citInput, payroll, findings, profile, annualSalesGuess, identityResult })
  const score = scoreChecklist(checklist)

  // ── 金额数量级校验：查输入，不查税 ────────────────────────────────
  const sanityWarns = sanityCheck(profile, {
    identity,
    vat: vatResult,
    totals: { payable: payableTotal },
  })

  return {
    schema: 'taxscale.workbench/1',
    policyAsOf: POLICY_AS_OF,
    generatedAt: new Date().toISOString(),
    meta: {
      companyName: meta.companyName || '未填写企业名称',
      period: meta.period || '',
      preparer: meta.preparer || '',
      region: meta.region || '',
    },
    identity,
    identityCheck: identityResult,
    involvedTaxes,
    taxCount: involvedTaxes.length,
    steps,
    vat: vatResult,
    surcharges: surchargeResult,
    stamps: stampResult,
    property: propertyResult,
    landUse: landUseResult,
    consumption: consumptionResult,
    lat: latResult,
    cit: citPrepayResult,
    payroll: payrollResult,
    reliefs,
    lines: allLines,
    composition,
    totals: {
      gross: grossTotal,
      relief: reliefTotal,
      payable: payableTotal,
      byTax: composition,
    },
    reconciliation: { findings, summary: recon, ratios: ratioRows },
    checklist,
    score,
    warnings: dedupe([...warnings, ...sanityWarns]),
    notes: [
      '本期测算为技术性测算，非鉴证意见；申报以主管税务机关口径与当期表样为准。',
      `政策口径截止 ${POLICY_AS_OF}。申报表行次、减免性质代码每年可能微调，填报时按当期表样核对。`,
    ],
  }
}

/**
 * 六税两费减半资格（财税〔2023〕12 号，延续至 2027-12-31）：
 * 增值税小规模纳税人、小型微利企业、个体工商户。这里按身份与小微三项指标判定。
 * 返回 { eligible, halve, note }：eligible 是资格，halve 是实际生效的减半开关。
 * 勾了但没资格 → halve 强制为 false，并给出 note，绝不默默按 50% 减。
 */
export function resolveHalveEligibility(profile, identity, citInput) {
  const requested = profile.halve !== undefined ? profile.halve === true : identity.taxpayer === 'small'
  if (!requested) return { eligible: false, halve: false, note: '' }

  // 小规模天然有资格；一般纳税人要看是不是小型微利企业
  if (identity.taxpayer === 'small') return { eligible: true, halve: true, note: '' }

  // 一般纳税人要拿减半，必须先拿小微资格坐实：应纳税所得额、从业人数、资产总额
  // 三项缺一不可。smallMicroCheck 对缺失项只给 warn、不进 fails，不能用它当资格证明。
  const taxable = citInput.taxableIncome ?? citInput.profitTotal
  const missing = []
  if (taxable === undefined || taxable === null || taxable === '') missing.push('应纳税所得额')
  if (identity.employeeCount === undefined || identity.employeeCount === null || identity.employeeCount === '') missing.push('从业人数')
  if (identity.assetTotal === undefined || identity.assetTotal === null || identity.assetTotal === '') missing.push('资产总额')
  if (missing.length > 0) {
    return {
      eligible: false,
      halve: false,
      note: `已勾选六税两费减半，但一般纳税人必须先确认小型微利企业资格，而${missing.join('、')}还没填：本次按不减半计算。补齐三项指标并重算，确认符合小微后再勾选。`,
    }
  }

  const micro = smallMicroCheck({
    taxableIncome: taxable,
    staffAverage: identity.employeeCount,
    assetAverage: identity.assetTotal,
    restrictedIndustry: identity.restrictedIndustry,
  })
  if (micro.eligible) {
    return { eligible: true, halve: true, note: '一般纳税人按小型微利企业资格享受六税两费减半；资格随年度汇算结果变动，需按当年口径核对。' }
  }
  return {
    eligible: false,
    halve: false,
    note: `已勾选六税两费减半，但按当前数据不满足小微资格（${micro.fails.join('；')}）：一般纳税人只有属于小型微利企业才能减半，本次已按不减半计算。`,
  }
}

function normalizeIdentity(input) {
  return {
    taxpayer: input.taxpayer === 'general' ? 'general' : 'small',
    cycle: input.cycle === 'month' ? 'month' : 'quarter',
    industry: input.industry || '',
    restrictedIndustry: input.restrictedIndustry === true,
    highTech: input.highTech === true,
    cityLevel: ['city', 'county', 'other'].includes(input.cityLevel) ? input.cityLevel : 'city',
    socialCreditLevel: input.socialCreditLevel || '',
    employeeCount: input.employeeCount,
    assetTotal: input.assetTotal,
  }
}

function sumAmount(revenue, identity) {
  if (identity.taxpayer === 'general') {
    return (revenue.outputs || []).reduce((sum, row) => sum + pos(row.net), 0)
  }
  return (revenue.items || []).reduce((sum, row) => sum + pos(row.amount), 0)
}

function sumNet(revenue, identity) {
  if (identity.taxpayer === 'general') {
    return round2((revenue.outputs || []).reduce((sum, row) => sum + pos(row.net), 0))
  }
  return round2((revenue.items || []).reduce((sum, row) => sum + pos(row.amount), 0))
}

function computePayroll(payroll, identity) {
  const warns = []
  const lines = []
  let salary = null
  let bonus = null
  let specialAdd = null

  if (pos(payroll.monthlyIncome) > 0 || pos(payroll.cumulativeIncome) > 0) {
    const specialItems = payroll.specialAddItems || {}
    specialAdd = specialDeductionTotal(specialItems)
    warns.push(...specialAdd.warns)
    salary = iitSalaryCumulative({
      month: payroll.month,
      monthlyIncome: payroll.monthlyIncome,
      cumulativeIncome: payroll.cumulativeIncome,
      cumulativeTaxFree: payroll.cumulativeTaxFree,
      cumulativeSpecial: payroll.cumulativeSpecial,
      cumulativeSpecialAdd: payroll.cumulativeSpecialAdd !== undefined
        ? payroll.cumulativeSpecialAdd
        : round2(specialAdd.monthly * num(payroll.month, 1)),
      cumulativeOther: payroll.cumulativeOther,
      cumulativePrepaid: payroll.cumulativePrepaid,
    })
    warns.push(...salary.warns)
    lines.push(...salary.lines)
  }

  if (pos(payroll.bonus) > 0) {
    bonus = iitBonus({ bonus: payroll.bonus, annualTaxable: payroll.annualTaxable })
    warns.push(...bonus.warns)
    lines.push(...bonus.lines)
  }

  const laborResults = (payroll.labor || []).filter((row) => pos(row.amount) > 0).map((row) => {
    const result = iitLabor({ amount: row.amount })
    warns.push(...result.warns)
    lines.push(...result.lines)
    return result
  })

  return {
    salary,
    bonus,
    labor: laborResults,
    specialAdd,
    lines,
    totals: sumLines(lines),
    warns,
  }
}

function collectReliefs(identity, vat, halve, payroll) {
  const list = []
  if (identity.taxpayer === 'small') {
    list.push({
      name: '小规模减按 1%',
      note: '3% 征收率减按 1%，执行至 2027-12-31（财政部 税务总局公告 2026 年第 10 号第三条第（三）部分第 6 点，承接 2023 年第 19 号）',
      risk: '',
    })
    list.push({
      name: '起征点',
      note: `${identity.cycle === 'month' ? '月 10 万' : '季 30 万'}以下免征（2026 年第 10 号公告第一条）；超过即全额计税`,
      risk: '',
    })
  }
  if (halve) {
    list.push({
      name: '六税两费减半',
      note: '城建税、印花税、房产税、城镇土地使用税、教育费附加、地方教育附加减半，至 2027-12-31',
      risk: '资格分段判定：1—6 月看上上年度汇算结果，7—12 月看上年度汇算结果。同一自然年内可能只有半年有资格。',
    })
  }
  if (payroll.bonus && payroll.bonus.better) {
    list.push({
      name: '年终奖单独计税',
      note: payroll.bonus.better === 'standalone'
        ? `单独计税更省 ${fmt(payroll.bonus.saving)} 元；至 2027-12-31，一年只能用一笔`
        : `并入综合所得更省 ${fmt(payroll.bonus.saving)} 元`,
      risk: '',
    })
  }
  list.push({
    name: '小型微利企业',
    note: '应纳税所得额 ≤300 万、人数 ≤300、资产 ≤5,000 万，实际税负 5%；超一分钱全年不能享受',
    risk: '',
  })
  return list
}

/**
 * 风险体检清单：按 tax-diagnosis 的 42 项压缩成可自动判定的项。
 * 每项 { id, dimension, item, status: 'ok'|'warn'|'high'|'skip', note }
 */
function buildChecklist(context) {
  const { identity, vatResult, surchargeResult, stampResult, citInput, payroll, findings, profile, annualSalesGuess, identityResult } = context
  const rows = []
  const add = (id, dimension, item, status, note) => rows.push({ id, dimension, item, status, note })

  // A 登记与资格
  // A1：第一步已算出年化销售额，这里必须接着判，不能永远显示"未判定"。
  // 一般纳税人登记线 500 万；小规模超过 500 万应转登记一般纳税人。
  if (annualSalesGuess === undefined || annualSalesGuess === null || annualSalesGuess <= 0) {
    add('A1', '登记与资格', '纳税人身份与年销售额匹配',
      'skip', '未录入销售额，无法判定年化销售额是否触及 500 万登记线。')
  } else if (identity.taxpayer === 'small' && identityResult?.over) {
    add('A1', '登记与资格', '纳税人身份与年销售额匹配',
      'high', `年化销售额 ${fmt(annualSalesGuess)} 已超 500 万，应登记为一般纳税人，不应继续按小规模申报。`)
  } else if (identity.taxpayer === 'general' && !identityResult?.over) {
    add('A1', '登记与资格', '纳税人身份与年销售额匹配',
      'warn', `年化销售额 ${fmt(annualSalesGuess)} 未达 500 万，已是一般纳税人：可由纳税人自愿选择，但需注意一经登记不得随意转回。`)
  } else {
    add('A1', '登记与资格', '纳税人身份与年销售额匹配',
      'ok', `年化销售额 ${fmt(annualSalesGuess)}，${identity.taxpayer === 'general' ? '一般纳税人' : '小规模纳税人'}身份与登记线匹配。`)
  }
  add('A3', '登记与资格', '税种认定齐全',
    (profile.stamps || []).length === 0 ? 'warn' : 'ok',
    (profile.stamps || []).length === 0 ? '未录入任何印花税合同：有合同未认定印花税是常见漏项。' : '已录入印花税合同台账。')
  add('A4', '登记与资格', '优惠资格在有效期',
    identity.highTech ? 'warn' : 'ok',
    identity.highTech ? '高新资格需核对证书有效期，过期仍按 15% 申报是红灯。' : '')

  // B 流转税
  add('B1', '流转税', '销项完整性（账面收入 vs 申报销售额）',
    findings.some((f) => f.id === 'X-01' && f.severity === 'high') ? 'high' : 'ok',
    findings.find((f) => f.id === 'X-01')?.ifUnexplained || '')
  add('B3', '流转税', '税率/征收率适用',
    vatResult.warns.some((w) => w.includes('税率结构')) ? 'warn' : 'ok', '')
  add('B6', '流转税', '进项应转出是否转出',
    identity.taxpayer === 'general' && pos(vatResult.inputBlocked) > 0 ? 'ok' : 'skip',
    identity.taxpayer === 'general' ? '' : '小规模不涉及进项抵扣。')
  add('B7', '流转税', '贷款利息进项未误抵',
    vatResult.warns.some((w) => w.includes('贷款服务')) ? 'high' : 'ok',
    vatResult.warns.find((w) => w.includes('贷款服务')) || '')
  add('B10', '流转税', '无法划分进项年度清算',
    'skip', '次年 1 月申报期内做全年汇总清算，本工具不做自动判定。')
  add('B12', '流转税', '发票异常（作废率/红冲率/顶额开票）',
    vatResult.warns.some((w) => w.includes('起征点')) ? 'warn' : 'ok',
    vatResult.warns.find((w) => w.includes('起征点')) || '')

  // C 所得税
  add('C3', '所得税', '限额扣除是否调增',
    'skip', '预缴阶段不做限额调整；汇算时按限额表逐项核。')
  add('C8', '所得税', '小微判定（335）',
    citInput.taxableIncome !== undefined || pos(citInput.profitTotal) > 0 ? 'ok' : 'skip', '')
  add('C9', '所得税', '个税代扣准确性',
    payroll.salary ? 'ok' : 'skip',
    payroll.salary ? '已按累计预扣法测算。' : '未录入工资数据。')

  // D 财产行为税
  add('D1', '财产行为税', '印花税申报',
    (profile.stamps || []).length > 0 ? 'ok' : 'warn',
    (profile.stamps || []).length > 0 ? '' : '未录入合同台账，印花税是最容易漏缴的小税种。')
  add('D2', '财产行为税', '房产税原值含地价',
    profile.property?.fromValue?.landIncluded === false ? 'high' : 'skip', '')

  // E 凭证与账务
  add('E1', '凭证与账务', '税前扣除凭证合规',
    'skip', '需抽凭判定；小额零星 2026 年起为 1,000 元/次。')

  // F 征管与应对
  add('F1', '征管与应对', '申报及时性',
    'skip', '需录入近 24 个月逾期记录。')

  return rows
}

function scoreChecklist(checklist) {
  const scored = checklist.filter((row) => row.status !== 'skip')
  const high = scored.filter((row) => row.status === 'high').length
  const warn = scored.filter((row) => row.status === 'warn').length
  const ok = scored.filter((row) => row.status === 'ok').length
  const weightTotal = scored.length * 2
  const points = ok * 2 + warn * 1
  const percent = weightTotal > 0 ? round6(points / weightTotal) : null

  let level = '未评价'
  if (percent !== null) {
    if (high > 0) level = '高风险（有红灯项，分数作废）'
    else if (percent >= 0.85) level = '稳健'
    else if (percent >= 0.7) level = '可控'
    else if (percent >= 0.55) level = '需整改'
    else level = '高风险'
  }

  return {
    evaluated: scored.length,
    skipped: checklist.length - scored.length,
    ok,
    warn,
    high,
    points,
    weightTotal,
    percent,
    level,
  }
}

function dedupe(list) {
  const seen = new Set()
  const out = []
  for (const item of list) {
    if (!item || seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

/** 只要税额表的轻量入口（面板首屏用，不跑勾稽与体检）。 */
export function quickTaxTable(profile = {}) {
  const identity = normalizeIdentity(profile.identity || {})
  const revenue = profile.revenue || {}
  const vatResult = computeVat({
    taxpayer: identity.taxpayer,
    cycle: identity.cycle,
    items: revenue.items || [],
    outputs: revenue.outputs || [],
    inputs: revenue.inputs || [],
    carryForward: revenue.carryForward,
    addDeductionRate: revenue.addDeductionRate,
  })
  const halve = resolveHalveEligibility(profile, identity, profile.cit || {}).halve
  const surchargeResult = surcharges({ actualVat: vatResult.payable || 0 }, { location: identity.cityLevel, halve })
  const stampResult = stampDuty(profile.stamps || [], { halve, taxpayer: identity.taxpayer })
  const lines = [...vatResult.lines, ...surchargeResult.lines, ...stampResult.lines]
  return {
    lines,
    totals: {
      gross: round2(lines.reduce((sum, line) => sum + pos(line.gross), 0)),
      relief: round2(lines.reduce((sum, line) => sum + pos(line.relief), 0)),
      payable: round2(lines.reduce((sum, line) => sum + pos(line.payable), 0)),
    },
    composition: taxStructure(payableLines(lines)),
  }
}

export { lossLedger, smallMicroCheck, iitAnnual, iitBusiness, limitDeductions, specialDeductionTotal }
