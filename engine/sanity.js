/**
 * 金额数量级校验：在算税之前，先抓"多填一个零"这种输入错误。
 *
 * 这不是查税，是查输入。税算得再对，喂进去的数是错的，结果就是错上加错。
 *
 * 规则不是绝对阈值，是「跨字段互相矛盾」的启发式：
 *   - 单笔收入比三表合计高一大截，多半是把三表漏填了，或把含税/不含税搞混了
 *   - 应纳税额是收入的几十倍，多半是税率选错（1% 选了 100%，或把含税当不含税）
 *   - 个税工资月均百万级，多半是累计数填成了单月数（或反之）
 *
 * 所有结论都是「提醒」，不是「拦截」——因为真的有大额业务。
 * 所以只往 result.warnings 里加，不改变任何数字。
 */

import { fmt, num, pos, round2 } from './util.js'

/**
 * 检查一次测算结果，返回要追加的警告（字符串数组）。
 * 传入 profile 原始输入 + computeAll 的结果。
 */
export function sanityCheck(profile, result) {
  const warns = []
  const identity = result.identity || {}
  const rev = profile.revenue || {}
  const cit = profile.cit || {}
  const payroll = profile.payroll || {}

  // 1. 单笔收入 vs 三表收入
  const stRevenue = num(profile.statements?.income?.revenue)
  if (stRevenue > 0) {
    const itemsTotal = (rev.items || []).reduce((sum, row) => sum + pos(row.amount), 0)
    const outputsTotal = (rev.outputs || []).reduce((sum, row) => sum + pos(row.net), 0)
    const inputTotal = (rev.inputs || []).reduce((sum, row) => sum + pos(row.net), 0)
    if (itemsTotal > 0 && stRevenue > 0 && itemsTotal > stRevenue * 5) {
      warns.push(`单笔收入合计 ${fmt(itemsTotal)} 是利润表营业收入 ${fmt(stRevenue)} 的 ${(itemsTotal / stRevenue).toFixed(1)} 倍：要么漏填了多期/多张表，要么把含税与不含税、金额与数量搞混了。`)
    }
    if (outputsTotal > 0 && outputsTotal > stRevenue * 5) {
      warns.push(`销项合计 ${fmt(outputsTotal)} 是营业收入 ${fmt(stRevenue)} 的 ${(outputsTotal / stRevenue).toFixed(1)} 倍，请核对。`)
    }
    if (inputTotal > stRevenue * 3) {
      warns.push(`进项合计 ${fmt(inputTotal)} 远超营业收入 ${fmt(stRevenue)}，若是真实大额采购请确认是否该计进存货或长期资产。`)
    }
  }

  // 2. 税额占比异常：应纳税费比计税基础还高
  if (result.totals.payable > 0 && result.vat?.totalNet > 0) {
    const ratio = result.totals.payable / result.vat.totalNet
    if (ratio > 0.5) {
      warns.push(`应纳税费合计 ${fmt(result.totals.payable)} 是增值税计税基础 ${fmt(result.vat.totalNet)} 的 ${(ratio * 100).toFixed(0)}%：增值税、附加、企税、个税不可能同时这么高，多半是税率或基础填错了（1% 选成 100%、含税当不含税）。`)
    }
  }

  // 3. 个税工资口径：月均过百万，多半是累计数当成了单月数
  if (payroll.monthlyIncome !== undefined && num(payroll.monthlyIncome) > 1000000) {
    warns.push(`本月工资 ${fmt(payroll.monthlyIncome)} 超过 100 万：个税累计预扣的"本月工资"应是单月数，不是累计数。若确实是月薪，请忽略；若填的是累计收入，请改填到"累计收入"栏。`)
  }

  // 4. 企税利润 vs 收入：利润率异常（亏损或超高利润），提示确认
  const profit = num(cit.profitTotal)
  if (profit > 0 && stRevenue > 0) {
    const margin = profit / stRevenue
    if (margin > 0.8) {
      warns.push(`利润总额 ${fmt(profit)} 是营业收入的 ${(margin * 100).toFixed(0)}%：利润率异常高，请确认是否漏填成本费用，或把收入当成了利润。`)
    }
  }

  // 5. 从业人数/资产总额为 0 但仍享受小微：提示核实
  if (identity.taxpayer === 'small' && (num(profile.identity?.employeeCount) === 0 || num(profile.identity?.assetTotal) === 0)) {
    warns.push('未填从业人数或资产总额，小微资格按"未提供"处理，实际税负可能被高估或低估。')
  }

  // 6. 人数/资产明显异常：多半是多填了零或把金额填进了人数字段
  const staff = num(profile.identity?.employeeCount)
  if (staff > 10000) {
    warns.push(`从业人数填了 ${fmt(staff, 0)} 人：单个纳税人不可能有这么多员工（全年季度平均值，含劳务派遣），多半是多填了零或把金额填错栏。`)
  }
  const assets = num(profile.identity?.assetTotal)
  if (assets > 0 && assets < 10000) {
    warns.push(`资产总额填了 ${fmt(assets)} 元，明显偏小：确认单位是不是元、是不是把"万元"填进来了。`)
  }

  return warns
}

/** 把 sanityCheck 的结果合并进 result.warnings（去重）。 */
export function applySanityCheck(profile, result) {
  const extra = sanityCheck(profile, result)
  if (extra.length === 0) return result
  const seen = new Set(result.warnings || [])
  const merged = [...(result.warnings || [])]
  for (const warn of extra) {
    if (!seen.has(warn)) {
      seen.add(warn)
      merged.push(warn)
    }
  }
  return { ...result, warnings: merged }
}
