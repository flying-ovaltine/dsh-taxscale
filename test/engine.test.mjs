/**
 * 引擎口径自检：`node --test test/engine.test.mjs`
 *
 * 每一条用例都对着 SKILL.md 里的口径写的，不是凭空造的期望值。
 * 改引擎前先看这里——这里挂了，说明某条口径被改了。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { round2, fmt, pct, bonusStandalone, comprehensiveTax } from '../engine/util.js'
import {
  fromTaxInclusive, generalVat, identityCheck, normalizeRate, smallScaleVat,
} from '../engine/vat.js'
import {
  consumptionTax, landUseTax, landValueAddedTax, propertyTax, stampDuty, surcharges,
} from '../engine/other-taxes.js'
import { citAnnual, citPrepay, limitDeductions, lossLedger, smallMicroCheck } from '../engine/cit.js'
import {
  iitAnnual, iitBonus, iitBusiness, iitLabor, iitSalaryCumulative, specialDeductionTotal,
} from '../engine/iit.js'
import { crossStatement, statementInternal, summarize } from '../engine/reconcile.js'
import { computeAll, quickTaxTable } from '../engine/index.js'

/* ────────────────────────── 基础 ────────────────────────── */

test('取整：只在输出时取到分，中间不取', () => {
  assert.equal(round2(1.005), 1.01)
  assert.equal(round2(2.675), 2.68)
  assert.equal(round2(-0.001), 0)
  assert.equal(round2(NaN), 0)
  assert.equal(fmt(1234567.891), '1,234,567.89')
  assert.equal(fmt(-1234.5), '-1,234.50')
  assert.equal(pct(0.03), '3%')
  assert.equal(pct(0.0003), '0.03%')
})

/* ────────────────────────── 增值税 ────────────────────────── */

test('减按 1% 换算用 ÷(1+1%)，不是 ÷(1+3%)', () => {
  // 含税 10,100 元，1% 口径 → 10,000 元
  assert.equal(fromTaxInclusive(10100, 0.01), 10000)
  // 若误用 3% 会得 9805.83，差近 200 元
  assert.equal(fromTaxInclusive(10100, 0.03), 9805.83)
})

test('小规模未超起征点：免税，但仍要填免税销售额栏', () => {
  const result = smallScaleVat(
    [{ name: '服务收入', amount: 200000, inclusive: false, rate: '1%' }],
    { cycle: 'quarter' },
  )
  assert.equal(result.totalNet, 200000)
  assert.equal(result.overThreshold, false)
  assert.equal(result.totals.payable, 0)
  assert.ok(result.lines[0].detail.some((d) => d.includes('免税销售额')))
  // 免税也要在税额表"减免"列看得出免了多少：法定税额按 3% 算出，全额减免，实缴 0。
  // 200000 × 3% = 6000。若 gross/relief 都是 0，用户会以为漏算。
  assert.equal(result.lines[0].gross, 6000, '免税行的法定税额应照算')
  assert.equal(result.lines[0].relief, 6000, '免税行的减免列应显示免征额，不能是 0')
  assert.equal(result.lines[0].payable, 0, '免税行实缴仍为 0')
  assert.ok(result.lines[0].reliefNote.includes('全额免征'))
})

test('小规模超起征点：全额计税，不是只对超出部分', () => {
  const result = smallScaleVat(
    [{ name: '服务收入', amount: 320000, inclusive: false, rate: '1%' }],
    { cycle: 'quarter' },
  )
  assert.equal(result.overThreshold, true)
  // 320,000 × 1% = 3,200（SKILL.md 的经典例子）
  assert.equal(result.totals.payable, 3200)
})

test('专票部分不得免税，即使未超起征点', () => {
  const result = smallScaleVat(
    [{ name: '普票', amount: 100000, rate: '1%' }, { name: '专票', amount: 50000, rate: '1%', specialInvoice: true }],
    { cycle: 'quarter' },
  )
  assert.equal(result.overThreshold, false)
  // 专票 50,000 × 1% = 500
  assert.equal(result.totals.payable, 500)
  assert.ok(result.warns.some((w) => w.includes('专票')))
})

test('临界点提示：略超起征点给警示', () => {
  const result = smallScaleVat([{ amount: 302000, rate: '1%' }], { cycle: 'quarter' })
  assert.ok(result.warns.some((w) => w.includes('全额计税')))
})

test('一般纳税人：销项减进项，留抵结转', () => {
  const result = generalVat(
    [{ name: '货物销售', net: 1000000, rate: 0.13 }],
    [{ name: '采购', net: 600000, rate: 0.13 }],
  )
  assert.equal(result.outputTax, 130000)
  assert.equal(result.inputDeductible, 78000)
  assert.equal(result.payable, 52000)
  assert.equal(result.carryForwardOut, 0)
})

test('一般纳税人：过程行不计入汇总，销项与应纳不会加两遍', () => {
  const result = generalVat(
    [{ name: '货物销售', net: 1000000, rate: 0.13 }],
    [{ name: '采购', net: 600000, rate: 0.13 }],
  )
  // 销项行与进项行是过程行
  const components = result.lines.filter((line) => line.component === true)
  assert.equal(components.length, 2)
  // 汇总只算应纳那一条：52,000
  assert.equal(result.totals.payable, 52000)
  const taxOnly = result.lines.filter((line) => line.component !== true)
  assert.equal(taxOnly.length, 1)
  assert.equal(taxOnly[0].item, '本期应纳增值税')
})

test('税额行满足：法定税额 − 减免 = 实缴', () => {
  const result = generalVat(
    [{ name: '货物销售', net: 1000000, rate: 0.13 }],
    [{ name: '采购', net: 600000, rate: 0.13 }],
    { carryForward: 10000 },
  )
  // 过程行（销项、进项）不是税额，不套这个恒等式
  const taxRows = result.lines.filter((line) => line.component !== true)
  assert.ok(taxRows.length > 0)
  for (const line of taxRows) {
    const diff = round2(line.gross - line.relief - line.payable)
    assert.ok(Math.abs(diff) < 0.01, `${line.item}：${line.gross} − ${line.relief} ≠ ${line.payable}`)
  }
  // 期末留抵应当出现在减免说明里，否则表上加减对不上
  const main = taxRows[0]
  assert.ok(main.reliefNote.includes('抵减期初留抵'), '减免说明没有写清留抵抵减')
})

test('一般纳税人：进项大于销项时形成留抵', () => {
  const result = generalVat(
    [{ name: '销售', net: 100000, rate: 0.13 }],
    [{ name: '大额采购', net: 500000, rate: 0.13 }],
  )
  assert.equal(result.payable, 0)
  assert.equal(result.carryForwardOut, 52000)
})

test('一般纳税人：期初留抵抵减本期应纳', () => {
  const result = generalVat(
    [{ name: '销售', net: 1000000, rate: 0.13 }],
    [{ name: '采购', net: 600000, rate: 0.13 }],
    { carryForward: 20000 },
  )
  assert.equal(result.payable, 32000) // 52000 - 20000
  assert.equal(result.carryForwardOut, 0)
})

test('一般纳税人：进项转出减少可抵额', () => {
  const result = generalVat(
    [{ name: '销售', net: 100000, rate: 0.13 }],
    [{ name: '采购', net: 100000, rate: 0.13, nonDeductible: 1300, reason: '集体福利' }],
  )
  assert.equal(result.inputBlocked, 1300)
  assert.equal(result.inputDeductible, 11700)
  assert.ok(result.warns.some((w) => w.includes('进项转出')))
})

test('贷款利息抵扣会告警（2026 仍是暂不得抵）', () => {
  const result = generalVat(
    [{ name: '销售', net: 100000, rate: 0.06 }],
    [{ name: '银行贷款利息', net: 10000, rate: 0.06 }],
  )
  assert.ok(result.warns.some((w) => w.includes('贷款服务')))
})

test('身份临界：超 500 万应登记一般纳税人', () => {
  assert.equal(identityCheck(4800000).over, false)
  assert.equal(identityCheck(5200000).over, true)
  assert.ok(identityCheck(5200000).note.includes('应登记'))
})

test('税率归一化：字符串与小数都认', () => {
  assert.equal(normalizeRate('1%'), 0.01)
  assert.equal(normalizeRate('13%'), 0.13)
  assert.equal(normalizeRate(0.06), 0.06)
  assert.equal(normalizeRate(6), 0.06)
  assert.equal(normalizeRate(undefined, 0.13), 0.13)
})

/* ────────────────────────── 附加税费 ────────────────────────── */

test('附加税费基数是实际缴纳的增值税，不是应纳增值税', () => {
  const result = surcharges({ actualVat: 10000, payableVat: 15000 }, { location: 'city' })
  assert.equal(result.base, 10000)
  assert.equal(result.totals.gross, 1200) // 10000 × (7%+3%+2%)
  assert.ok(result.warns.some((w) => w.includes('应纳额') || w.includes('实际缴纳')))
})

test('六税两费减半：附加费减半', () => {
  const result = surcharges({ actualVat: 10000 }, { location: 'city', halve: true })
  assert.equal(result.totals.gross, 1200)
  assert.equal(result.totals.relief, 600)
  assert.equal(result.totals.payable, 600)
  assert.ok(result.warns.some((w) => w.includes('分段判定')))
})

test('城建税分档：市区 7% / 县城 5% / 其他 1%', () => {
  assert.equal(surcharges({ actualVat: 10000 }, { location: 'city' }).lines[0].gross, 700)
  assert.equal(surcharges({ actualVat: 10000 }, { location: 'county' }).lines[0].gross, 500)
  assert.equal(surcharges({ actualVat: 10000 }, { location: 'other' }).lines[0].gross, 100)
})

/* ────────────────────────── 印花税 ────────────────────────── */

test('印花税：合同分列增值税的，计税依据不含税款', () => {
  const separated = stampDuty([{ kind: 'sale', amount: 1130000, vatSeparated: true, vatAmount: 130000 }])
  assert.equal(separated.lines[0].basis, 1000000)
  assert.equal(separated.lines[0].gross, 300) // 100万 × 0.3‰

  const merged = stampDuty([{ kind: 'sale', amount: 1130000, vatSeparated: false }])
  assert.equal(merged.lines[0].basis, 1130000)
  assert.equal(merged.lines[0].gross, 339) // 113万 × 0.3‰
})

test('印花税租赁合同千分之一：一行字的差别能差上千元', () => {
  const separated = stampDuty([{ kind: 'lease', amount: 1130000, vatSeparated: true, vatAmount: 130000 }])
  const merged = stampDuty([{ kind: 'lease', amount: 1130000 }])
  assert.equal(separated.lines[0].gross, 1000)
  assert.equal(merged.lines[0].gross, 1130)
})

test('印花税：未知税目跳过并告警', () => {
  const result = stampDuty([{ kind: 'unknown', amount: 100000 }])
  assert.equal(result.lines.length, 0)
  assert.ok(result.warns.some((w) => w.includes('不在内置税目表')))
})

/* ────────────────────────── 房产税 / 土增税 / 消费税 ────────────────────────── */

test('房产税从价：余值 1.2%，默认扣 30%', () => {
  const result = propertyTax({ fromValue: { originalValue: 10000000 } })
  // 1000万 × 70% × 1.2% = 84,000
  assert.equal(result.totals.payable, 84000)
})

test('房产税：原值未含地价要告警', () => {
  const result = propertyTax({ fromValue: { originalValue: 10000000, landIncluded: false } })
  assert.ok(result.warns.some((w) => w.includes('地价')))
})

test('房产税从租：12%', () => {
  const result = propertyTax({ fromRent: [{ monthlyRent: 20000, months: 6 }] })
  // 20,000 × 6 × 12% = 14,400
  assert.equal(result.totals.payable, 14400)
})

test('土增税四级超率累进：增值率 60% 适用 40%', () => {
  const result = landValueAddedTax({ transferIncome: 1600000, deductible: 1000000 })
  // 增值额 60 万，增值率 60% → 40% 档，速算扣除 5%
  // 600000 × 40% − 1000000 × 5% = 240000 − 50000 = 190000
  assert.equal(result.valueAdded, 600000)
  assert.equal(result.ratio, 0.6)
  assert.equal(result.totals.payable, 190000)
})

test('土增税：无增值额不缴', () => {
  const result = landValueAddedTax({ transferIncome: 900000, deductible: 1000000 })
  assert.equal(result.totals.payable, 0)
})

test('土增税：普通住宅增值率未超 20% 免征', () => {
  const result = landValueAddedTax({ transferIncome: 1150000, deductible: 1000000, ordinaryHousing: true })
  assert.equal(result.totals.payable, 0)
  assert.ok(result.warns.some((w) => w.includes('普通住宅')))
})

test('消费税：从价 20% 加从量复合（白酒）', () => {
  const result = consumptionTax([{ kind: 'liquor_baijiu', amount: 100000, quantity: 2000 }])
  // 100,000 × 20% = 20,000；2000 × 0.5 = 1,000
  assert.equal(result.totals.payable, 21000)
})

/* ────────────────────────── 企业所得税 ────────────────────────── */

test('预缴填的是实际利润额，不是应纳税所得额', () => {
  const result = citPrepay({
    profitTotal: 1000000,
    taxFreeIncome: 100000,
    lossOffset: 200000,
  })
  // 100万 − 10万 − 20万 = 70万
  assert.equal(result.actualProfit, 700000)
})

test('预缴阶段不做限额调整', () => {
  const result = citPrepay({
    profitTotal: 1000000,
    businessEntertainment: 100000,
    advertising: 50000,
  })
  assert.equal(result.actualProfit, 1000000)
  assert.ok(result.warns.some((w) => w.includes('留到汇算')))
})

test('小微：应纳税所得额 300 万内实际税负 5%', () => {
  const result = citPrepay({
    profitTotal: 2000000,
    smallMicro: { taxableIncome: 2000000, staffAverage: 50, assetAverage: 10000000 },
  })
  // 200万 × 25% = 50万；减免 200万 × 20% = 40万；实缴 10万 = 5%
  assert.equal(result.statutory, 500000)
  assert.equal(result.relief, 400000)
  assert.equal(result.payable, 100000)
})

test('小微：超 300 万一分钱，全年不能享受（不是分段）', () => {
  const check = smallMicroCheck({ taxableIncome: 3000001, staffAverage: 50, assetAverage: 10000000 })
  assert.equal(check.eligible, false)
  assert.ok(check.fails[0].includes('不是分段'))
})

test('小微：接近临界点给警示', () => {
  const check = smallMicroCheck({ taxableIncome: 2900000, staffAverage: 50, assetAverage: 10000000 })
  assert.equal(check.eligible, true)
  assert.ok(check.warns.some((w) => w.includes('临界点')))
})

test('小微：人数与资产是季度平均值，不是期末数', () => {
  const check = smallMicroCheck({ taxableIncome: 1000000, staffAverage: 301, assetAverage: 10000000 })
  assert.equal(check.eligible, false)
  assert.ok(check.fails.some((f) => f.includes('季度平均')))
})

test('限额：业务招待费取 60% 与收入 5‰ 孰低', () => {
  const result = limitDeductions({
    revenue: 10000000,
    businessEntertainment: 100000,
  }, 10000000)
  const row = result.rows.find((r) => r.item === '业务招待费')
  // 发生额 60% = 60,000；收入 5‰ = 50,000 → 孰低 50,000；超 50,000
  assert.equal(row.limit, 50000)
  assert.equal(row.over, 50000)
})

test('限额：三项经费基数是工资薪金总额', () => {
  const result = limitDeductions({
    wageTotal: 1000000,
    welfare: 200000,
    education: 100000,
    unionFee: 30000,
  })
  assert.equal(result.rows.find((r) => r.item === '职工福利费').limit, 140000)
  assert.equal(result.rows.find((r) => r.item === '职工教育经费').limit, 80000)
  assert.equal(result.rows.find((r) => r.item === '工会经费').limit, 20000)
})

test('限额：工资基数为 0 时告警', () => {
  const result = limitDeductions({ welfare: 100000 })
  assert.ok(result.warns.some((w) => w.includes('工资薪金总额')))
})

test('汇算调整链：利润总额 调整 弥补亏损 应纳税所得额', () => {
  const result = citAnnual({
    profitTotal: 5000000,
    adjustAdd: 200000,
    adjustLess: 100000,
    lossOffset: 300000,
    staffAverage: 400,
    assetAverage: 100000000,
  })
  // 500万 + 20万 − 10万 − 30万 = 480万
  assert.equal(result.taxable, 4800000)
})

test('亏损台账：5 年结转，临界到期要提示', () => {
  const ledger = lossLedger([
    { year: 2021, amount: 1000000 },
    { year: 2023, amount: 500000 },
  ], 2026, false)
  // 2021 年亏损 → 2026 年到期（2021+5）
  assert.equal(ledger.rows[0].expireYear, 2026)
  assert.equal(ledger.rows[0].yearsLeft, 0)
  assert.equal(ledger.rows[0].expiring, true)
  assert.ok(ledger.warns.some((w) => w.includes('今年到期')))
})

test('亏损台账：高新 10 年', () => {
  const ledger = lossLedger([{ year: 2021, amount: 1000000 }], 2026, true)
  assert.equal(ledger.carryYears, 10)
  assert.equal(ledger.rows[0].expiring, false)
})

/* ────────────────────────── 个人所得税 ────────────────────────── */

test('工资累计预扣：必须用累计数', () => {
  const result = iitSalaryCumulative({
    month: 3,
    monthlyIncome: 30000,
    cumulativeSpecial: 6000,
    cumulativeSpecialAdd: 3000,
  })
  // 累计收入 90,000 − 减除 15,000 − 专项 6,000 − 专附 3,000 = 66,000
  assert.equal(result.cumulativeIncome, 90000)
  assert.equal(result.taxable, 66000)
  // 66,000 在 10% 档（36,000—144,000），速算扣除 2,520
  assert.equal(result.rate, 0.1)
  assert.equal(result.cumulativeTax, 4080) // 66000×10% − 2520
})

test('工资累计预扣：减掉累计已预扣', () => {
  const result = iitSalaryCumulative({
    month: 2,
    monthlyIncome: 30000,
    cumulativePrepaid: 1000,
  })
  // 累计 60,000 − 10,000 = 50,000 → 10% 档 → 5000 − 2520 = 2480；本期 2480 − 1000 = 1480
  assert.equal(result.cumulativeTax, 2480)
  assert.equal(result.current, 1480)
})

test('年终奖：找税率用 ÷12 查月度表，速算扣除数也用月度表', () => {
  const result = bonusStandalone(144000)
  // 144,000 ÷ 12 = 12,000 → 月度表 3,000—12,000 档，10%，月速算扣除 210
  // 144,000 × 10% − 210 = 14,190
  assert.equal(result.monthly, 12000)
  assert.equal(result.rate, 0.1)
  assert.equal(result.quick, 210)
  assert.equal(result.tax, 14190)
})

test('年终奖断点：多发 1 元多缴 2,310', () => {
  const a = bonusStandalone(36000)
  const b = bonusStandalone(36001)
  assert.equal(a.tax, 1080)      // 36000×3% − 0
  assert.equal(b.tax, 3390.1)    // 36001×10% − 210
  assert.equal(round2(b.tax - a.tax), 2310.1)
})

test('年终奖：两边都算，给结论', () => {
  const result = iitBonus({ bonus: 100000, annualTaxable: 60000 })
  assert.ok(result.standalone.tax > 0)
  assert.ok(result.mergedDelta > 0)
  assert.ok(['standalone', 'merge'].includes(result.better))
  assert.ok(result.warns.some((w) => w.includes('结论')))
})

test('年终奖临界点提示', () => {
  const result = iitBonus({ bonus: 36500, annualTaxable: 0 })
  assert.ok(result.breakpoint !== null)
  assert.ok(result.warns.some((w) => w.includes('临界点')))
})

test('劳务报酬：4000 以下减 800，以上减 20%', () => {
  const small = iitLabor({ amount: 3000 })
  assert.equal(small.base, 2200)
  const big = iitLabor({ amount: 10000 })
  assert.equal(big.base, 8000)
  // 8000 × 20% = 1600
  assert.equal(big.tax, 1600)
})

test('劳务报酬：三级超额累进', () => {
  const result = iitLabor({ amount: 100000 })
  // 100,000 × 80% = 80,000 → 40% 档，速算 7,000
  // 80,000 × 40% − 7,000 = 25,000
  assert.equal(result.tax, 25000)
})

test('综合所得汇算：应补退', () => {
  const result = iitAnnual({
    comprehensiveIncome: 300000,
    specialDeduction: 60000,
    specialAddDeduction: 36000,
    prepaid: 20000,
  })
  // 300,000 − 60,000 − 60,000 − 36,000 = 144,000 → 10% 档
  // 144,000 × 10% − 2,520 = 11,880
  assert.equal(result.taxable, 144000)
  assert.equal(result.annualTax, 11880)
  assert.equal(result.due, round2(11880 - 20000)) // 退税
})

test('经营所得：个体工商户 200 万以下减半', () => {
  const result = iitBusiness({
    revenue: 3000000,
    cost: 2000000,
    entity: 'individualBusiness',
  })
  // 应纳税所得额 100 万 → 35% 档，速算 65,500 → 350,000 − 65,500 = 284,500
  assert.equal(result.taxable, 1000000)
  assert.equal(result.tax, 284500)
  assert.equal(result.payable, 142250)
})

test('经营所得：个人独资企业不适用减半', () => {
  const result = iitBusiness({
    revenue: 3000000,
    cost: 2000000,
    entity: 'soleProprietorship',
  })
  assert.equal(result.relief, 0)
  assert.ok(result.warns.some((w) => w.includes('个人独资')))
})

test('专项附加扣除：房贷款与租金不可同时享受', () => {
  const result = specialDeductionTotal({
    housingLoan: { count: 1 },
    housingRent: { count: 1 },
  })
  assert.ok(result.warns.some((w) => w.includes('不可同时享受')))
})

test('专项附加扣除：婴幼儿照护每孩每月 2,000', () => {
  const result = specialDeductionTotal({ infant: { count: 2, share: 0.5 } })
  assert.equal(result.monthly, 2000) // 2,000 × 2 × 50%
  assert.equal(result.annual, 24000)
})

/* ────────────────────────── 勾稽 ────────────────────────── */

test('表内平衡：资产不等于负债加权益时报高危', () => {
  const findings = statementInternal({
    balance: { totalAssets: 1000000, totalLiabilities: 400000, totalEquity: 500000 },
  })
  const item = findings.find((f) => f.id === 'BAL-01')
  assert.equal(item.severity, 'high')
  assert.equal(item.diff, 100000)
})

test('跨表：会计收入大于申报销售额，解释不了就是少报', () => {
  const findings = crossStatement({
    income: { revenue: 5000000 },
    vat: { declaredSales: 4200000 },
  })
  const item = findings.find((f) => f.id === 'X-01')
  assert.equal(item.diff, 800000)
  assert.ok(item.causes.length >= 3)
  assert.ok(item.ifUnexplained.includes('少报'))
})

test('跨表：每个差异都带成因、资料、解释不了意味着什么', () => {
  const findings = crossStatement({
    income: { revenue: 5000000 },
    vat: { declaredSales: 4200000, inputTax: 260000, unInvoicedSales: 0 },
    payroll: { totalWage: 1000000, iitWage: 800000, iitHeadcount: 40, socialHeadcount: 55 },
    inventory: { beginning: 1000000, ending: 1500000, inputPurchase: 500000 },
    bank: { totalInflow: 6000000 },
    property: { originalValue: 10000000, taxOriginalValue: 8000000 },
  })
  assert.ok(findings.length >= 7, `只产出 ${findings.length} 组差异`)
  for (const item of findings) {
    assert.ok(item.causes.length > 0, `${item.id} 缺成因`)
    assert.ok(item.needs.length > 0, `${item.id} 缺所需资料`)
    assert.ok(item.ifUnexplained.length > 0, `${item.id} 缺解释不了的含义`)
    assert.ok(item.equation.length > 0, `${item.id} 缺等式`)
  }
})

test('勾稽汇总：有高危则 level=high', () => {
  const findings = crossStatement({
    income: { revenue: 5000000 },
    vat: { declaredSales: 3000000 },
  })
  const summary = summarize(findings)
  assert.equal(summary.level, 'high')
  assert.ok(summary.affectedAmount > 0)
})

/* ────────────────────────── 编排层 ────────────────────────── */

test('computeAll：小规模全套，附加税费以实际缴纳的增值税为基数', () => {
  const result = computeAll({
    meta: { companyName: '测试公司', period: '2026-Q4' },
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '技术服务', amount: 400000, rate: '1%' }] },
    stamps: [{ kind: 'technology', amount: 400000, vatSeparated: true }],
    cit: { profitTotal: 200000, prepaid: 0 },
    payroll: { month: 12, monthlyIncome: 20000, cumulativeSpecial: 24000 },
  })
  assert.equal(result.schema, 'taxscale.workbench/1')
  assert.equal(result.vat.totals.payable, 4000)
  assert.equal(result.vat.payable, 4000, '小规模也要暴露 payable，否则附加税费基数为 0')
  // 附加税费 = 4,000 × 12% × 50%（六税两费减半）= 240
  assert.equal(result.surcharges.base, 4000)
  assert.equal(result.surcharges.totals.payable, 240)
  // 总额 = 增值税 4,000 + 附加 240 + 企税 + 个税，所以只断言"至少包含这两块"
  assert.ok(result.totals.payable > 4240, '总额应包含企税与个税')
  const vatLine = result.lines.find((line) => line.tax === '增值税')
  assert.equal(vatLine.payable, 4000)
  assert.ok(result.steps.length >= 4)
  assert.ok(result.composition.length > 0)
  assert.ok(Array.isArray(result.warnings))
  assert.ok(result.notes.some((n) => n.includes('非鉴证意见')))
})

test('computeAll：没录数据的税种不出现在税额表里', () => {
  const result = computeAll({
    identity: { taxpayer: 'small', cycle: 'quarter' },
    revenue: { items: [{ amount: 400000, rate: '1%' }] },
  })
  const taxes = new Set(result.lines.map((line) => line.tax))
  assert.ok(taxes.has('增值税'))
  assert.ok(!taxes.has('企业所得税'), '没填利润总额就不应出现企税行')
  assert.ok(!taxes.has('消费税'))
})

test('computeAll：一般纳税人带进项与留抵', () => {
  const result = computeAll({
    identity: { taxpayer: 'general', cycle: 'month' },
    revenue: {
      outputs: [{ name: '货物', net: 1000000, rate: 0.13 }],
      inputs: [{ name: '采购', net: 600000, rate: 0.13 }],
      carryForward: 10000,
    },
    cit: { profitTotal: 300000 },
  })
  assert.equal(result.vat.payable, 42000) // 130000 − 78000 − 10000
})

test('computeAll：六步都输出，且顺序是 1→6', () => {
  const result = computeAll({
    identity: { taxpayer: 'small', cycle: 'quarter' },
    revenue: { items: [{ amount: 500000, rate: '1%' }] },
    cit: { profitTotal: 100000 },
  })
  const steps = result.steps.map((s) => s.step)
  assert.deepEqual(steps, [1, 2, 3, 4, 5, 6], '六步一步都不能跳')
  // 第五步必须给出"先全额、再减免、最后相减"的算式
  const step5 = result.steps.find((s) => s.step === 5)
  assert.ok(step5.facts.length >= 2)
  assert.ok(step5.facts.some((fact) => fact.includes('法定税率算全额')))
})

test('computeAll：空 profile 不崩', () => {
  const result = computeAll({})
  assert.equal(result.totals.payable, 0)
  assert.ok(result.meta.companyName.includes('未填写'))
})

test('quickTaxTable：轻量入口只算增值税加附加加印花', () => {
  const table = quickTaxTable({
    identity: { taxpayer: 'small', cycle: 'quarter' },
    revenue: { items: [{ amount: 400000, rate: '1%' }] },
  })
  assert.ok(table.lines.length >= 4)
  assert.ok(table.totals.payable > 0)
})

test('computeAll：政策截止日写进结果', () => {
  const result = computeAll({})
  // 政策口径随版本更新，只断言格式合法、且确实写进了结果，不写死日期
  assert.match(result.policyAsOf, /^20\d{2}-\d{2}-\d{2}$/, `policyAsOf 应为 YYYY-MM-DD，实际 ${result.policyAsOf}`)
})
