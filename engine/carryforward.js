/**
 * 跨期结转：从一次 computeAll 的结果里，提取"下一期要带过去"的数字。
 *
 * 这是工作台和"一次性计算器"的分水岭：
 *   计算器每次从零开始，工作台能把上期的期末余额接进下期的期初。
 *
 * 纪律：
 *   1. 这里只做「提取 + 期间归因」，不做任何税额计算。
 *      计算只发生在 engine 里，结转层读引擎的结果。
 *   2. 跨年清零：留抵、累计预扣这些是"年度内滚动"的，换年度要重新起算。
 *      这里只按「期间里的年份」判断，不假装懂会计年度（有的企业会计年度≠自然年）。
 *      会计年度不同步的，由使用者在档案里显式声明 fiscalYearStart。
 *   3. 结转不是"自动生效"——面板把它算出来，使用者点"结转到下一期"才写入下一期。
 *      否则一个数字错了会一路滚下去，比不滚还糟。
 */

import { num, pos, round2 } from './util.js'

/** 把 "2026-Q4" / "2026-11" / "2026" 解析成年份。拿不准返回 null，不猜。 */
export function periodYear(period) {
  if (!period) return null
  const text = String(period).trim()
  const match = /(20\d{2})/.exec(text)
  if (match === null) return null
  return Number(match[1])
}

/** 判断两个期间是否同一自然年度。任一解析不出年份，视为"不确定"返回 null。 */
export function sameYear(periodA, periodB) {
  const a = periodYear(periodA)
  const b = periodYear(periodB)
  if (a === null || b === null) return null
  return a === b
}

/**
 * 从 computeAll 的结果提取结转值。
 * 返回：{
 *   year,               // 结果所属年份
 *   period,             // 原样带回
 *   vatCarryForward,    // 期末留抵税额（一般纳税人）
 *   iitCumulativePrepaid, // 工资累计已预扣（下期 cumulativePrepaid 的期初）
 *   iitMonth,           // 已推进到第几个月（下期 month+1）
 *   citPrepaid,         // 企税累计已预缴
 *   lossAvailable,      // 可弥补亏损余额（汇算口径，不跨自然年滚动，但余额要带）
 *   lossYearsLeft,      // 最近一笔亏损剩余年数（跨年递减，由损失台账单独处理）
 * }
 */
export function extractCarryForward(result) {
  const period = result?.meta?.period || ''
  const year = periodYear(period)

  const vat = result?.vat
  const payroll = result?.payroll
  const cit = result?.cit

  const carry = {
    period,
    year,
    vatCarryForward: round2(pos(vat?.carryForwardOut)),
    iitMonth: null,
    iitCumulativePrepaid: null,
    citPrepaid: null,
    lossAvailable: round2(pos(cit?.annual?.lossAvailable ?? 0)),
  }

  if (payroll?.salary) {
    // 累计预扣：下期要把「累计已预扣」接过去。月份在自然年内 +1，跨年归零。
    carry.iitMonth = num(payroll.salary.month, 1)
    carry.iitCumulativePrepaid = round2(payroll.salary.cumulativeTax)
  }

  if (cit) {
    // 企税预缴：本期应纳之后的累计已预缴 = 已预缴 + 本期应纳（若应补）
    const base = round2(pos(cit.prepaid))
    const due = round2(cit.due ?? 0)
    carry.citPrepaid = round2(base + (due > 0 ? due : 0))
  }

  return carry
}

/**
 * 把上一期的结转值，写进下一期的 profile 输入。
 * 关键：这里写的是「期初」字段，不是覆盖使用者已经填的数——
 * 只有明确是"接上一期"的字段才用结转值，其余一律不动。
 */
export function applyCarryForward(profile, carry, nextPeriod) {
  const out = JSON.parse(JSON.stringify(profile))
  out.meta = out.meta || {}
  out.meta.period = nextPeriod || ''

  const isSameYear = sameYear(carry.period, nextPeriod)

  // 1. 期末留抵 → 下期期初留抵（增值税留抵可以跨年结转，不归零）
  //    必须无条件赋值：本期把留抵用完（carryForwardOut=0）时，若不写空，
  //    克隆的旧 carryForward 会留在下一期，同一笔留抵被用两次 → 少缴增值税。
  out.revenue = out.revenue || {}
  out.revenue.carryForward = carry.vatCarryForward > 0 ? String(carry.vatCarryForward) : ''

  // 2. 累计预扣：自然年内滚动，跨年归零（个税累计预扣按纳税年度起算）
  if (carry.iitCumulativePrepaid !== null) {
    out.payroll = out.payroll || {}
    if (isSameYear === true && carry.iitMonth !== null) {
      out.payroll.month = Math.min(12, carry.iitMonth + 1)
      out.payroll.cumulativePrepaid = String(carry.iitCumulativePrepaid)
      // 累计收入、专项等是「累计口径」，也要带过去，否则累计预扣断了
      // 这些不在 carry 里，因为它们是输入不是结果；面板结转时会连同带过去的 profile 一起保留。
    } else if (isSameYear === false) {
      // 跨年：累计预扣归零，月份回到 1，但保留月度工资与专项附加这些"长期设定"
      out.payroll.month = 1
      out.payroll.cumulativePrepaid = ''
    }
    // isSameYear === null（期间格式认不出）：不碰月份与累计，交给使用者自己定
  }

  // 3. 企税累计已预缴：这是「本年累计」口径，A200000 表每年从零开始。
  //    同一年内带过去；跨年归零（新一年度重新累计预缴）。
  if (carry.citPrepaid !== null && carry.citPrepaid > 0) {
    out.cit = out.cit || {}
    if (isSameYear === true) {
      out.cit.prepaid = String(carry.citPrepaid)
    } else if (isSameYear === false) {
      out.cit.prepaid = ''
    }
    // isSameYear === null：期间认不出，不碰，交给使用者
  }

  // 4. 可弥补亏损余额：跨年保留（亏损可结转 5 年/10 年），只有真正弥补时由引擎扣减。
  //    注意：单个余额无法表达「不同年度亏损到期年份不同」，这里只做余额结转，
  //    到期作废的判断需要分年度台账（lossLedger），不在结转层自动做——
  //    跨年结转后，使用者必须核对该笔亏损的剩余年限，超期不能继续弥补。
  if (carry.lossAvailable > 0) {
    out.cit = out.cit || {}
    out.cit.lossAvailable = String(carry.lossAvailable)
    if (isSameYear === false) {
      // 跨年结转亏损：明确提醒，别让用户以为亏损永久有效
      out.carryNotes = out.carryNotes || []
      out.carryNotes.push('可弥补亏损跨年结转：亏损结转一般 5 年（高新技术企业/科技型中小企业 10 年），请核对该笔亏损的剩余年限，超期作废，不能继续弥补。')
    }
  }

  return out
}

/**
 * 一次性算完并生成下一期的 profile 骨架。
 * 这是面板「结转到下一期」按钮调用的入口：把 computeAll 的结果 + 当前 profile + 下一期期间串起来。
 */
export function rollForward(profile, result, nextPeriod) {
  const carry = extractCarryForward(result)
  return applyCarryForward(profile, carry, nextPeriod)
}

/**
 * 面板「结转到下一期」真正该用的入口。
 *
 * rollForward 只负责把结转字段写进下一期（留抵/累计预扣/企税已缴/亏损），
 * 但它默认克隆了整份 profile——收入、进项、合同、三表读数都会跟过去。
 * 那样下一期等于把上期申报过的内容又报一遍。这里在此基础上清空"本期发生额"，
 * 只留下身份设定（企业名/行业/人数/资产/房产等长期设定）和结转字段。
 *
 * 累计口径字段（cumulativeIncome/Special/Prepaid）在同一年内要保留，否则累计预扣断了；
 * 跨年时 applyCarryForward 已把 cumulativePrepaid 清零，这里同步清掉累计收入与专项。
 */
export function rollForwardFresh(profile, result, nextPeriodLabel) {
  const next = rollForward(profile, result, nextPeriodLabel)
  const isSameYear = sameYear(profile?.meta?.period, nextPeriodLabel)

  next.revenue = next.revenue || {}
  next.revenue.items = []
  next.revenue.outputs = []
  next.revenue.inputs = []
  next.stamps = []
  next.statements = {}
  // 消费税、土地增值税的金额是本期发生额，跟着 profile 滚动会重复计征。
  // 土增税的普通住宅/旧房标志是交易属性，也一并清掉，下期有新交易重新填。
  next.consumption = []
  if (next.lat) {
    next.lat.transferIncome = ''
    next.lat.deductible = ''
  }
  next.cit = next.cit || {}
  for (const k of ['profitTotal', 'taxableIncome', 'adjustAdd', 'adjustLess', 'taxFreeIncome',
    'nonTaxableIncome', 'lossOffset', 'rdCredit', 'taxCredit']) next.cit[k] = ''

  next.payroll = next.payroll || {}
  // 本月工资、年终奖、劳务是本期发生额，清空
  for (const k of ['monthlyIncome', 'bonus', 'annualTaxable']) next.payroll[k] = ''
  next.payroll.labor = []
  if (isSameYear === false) {
    // 跨年：累计口径整体归零，下一年从头累计
    for (const k of ['cumulativeIncome', 'cumulativeSpecial', 'cumulativeOther', 'cumulativePrepaid',
      'cumulativeSpecialAdd']) next.payroll[k] = ''
    next.payroll.specialAddItems = {}
    // 三项经费限额是年度累计口径，跨年也要重新起算
    if (next.cit.limits) {
      for (const k of Object.keys(next.cit.limits)) next.cit.limits[k] = ''
    }
    next.carryNotes = next.carryNotes || []
    next.carryNotes.push('已跨年：个税累计预扣、累计收入、专项附加扣除已归零，请在下一期重新填写本月工资与累计口径数据。')
  }

  return next
}

/** 生成下一期期间的字符串：同一年内递增，跨年回到 1 月/1 季。 */
export function nextPeriod(period) {
  const m = /^(\d{4})-Q([1-4])$/i.exec(String(period || ''))
  if (m) {
    const year = Number(m[1])
    const q = Number(m[2])
    return q === 4 ? `${year + 1}-Q1` : `${year}-Q${q + 1}`
  }
  const mm = /^(\d{4})-(\d{2})$/.exec(String(period || ''))
  if (mm) {
    const year = Number(mm[1])
    const mon = Number(mm[2])
    return mon === 12 ? `${year + 1}-01` : `${year}-${String(mon + 1).padStart(2, '0')}`
  }
  return ''
}
