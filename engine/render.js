/**
 * 底稿与报告生成器：把 computeAll() 的返回值渲染成可粘贴的 Markdown。
 *
 * 两种产出：
 *   renderWorksheet()  测算底稿——给会计自己看，逐税种逐栏，带依据和算式
 *   renderReport()     体检报告——给客户看，六段结构，带风险清单与整改建议
 *
 * 一条纪律：不在这两个函数里做任何新的计算。所有数字都来自 computeAll()，
 * 面板上看到的和底稿上印的必须一模一样。
 */

import { fmt, pct, round2, POLICY_AS_OF } from './util.js'

/* ────────────────────────── 测算底稿 ────────────────────────── */

export function renderWorksheet(result) {
  const lines = []
  const m = result.meta

  lines.push(`# ${m.companyName} 税费测算底稿`)
  lines.push('')
  lines.push('| 项 | 内容 |')
  lines.push('|---|---|')
  lines.push(`| 测算对象 | ${m.companyName}（${result.identity.taxpayer === 'general' ? '一般纳税人' : '小规模纳税人'}，${result.identity.cycle === 'month' ? '按月' : '按季'}申报） |`)
  lines.push(`| 所属期间 | ${m.period || '—'} |`)
  lines.push(`| 编制人 | ${m.preparer || '—'} |`)
  lines.push(`| 编制日期 | ${result.generatedAt.slice(0, 10)} |`)
  lines.push(`| 政策截止日 | ${POLICY_AS_OF}（此后以最新文件复核） |`)
  lines.push(`| 底稿性质 | 技术性测算，**非鉴证意见、非审计报告** |`)
  lines.push('')

  // 六步
  lines.push('## 一、算税六步')
  lines.push('')
  for (const step of result.steps) {
    lines.push(`**第 ${step.step} 步 · ${step.title}**`)
    for (const fact of step.facts) {
      if (fact) lines.push(`- ${fact}`)
    }
    for (const warn of step.warn || []) {
      lines.push(`- ⚠️ ${warn}`)
    }
    lines.push('')
  }

  // 税额表
  lines.push('## 二、税额表')
  lines.push('')
  lines.push('| 税种 | 项目 | 计税依据 | 税率/征收率 | 法定税额 | 减免 | 实缴 |')
  lines.push('|---|---|---|---|---|---|---|')
  for (const line of result.lines) {
    // 纯过渡行不列入（金额全零的"应纳税所得额"容易被误读成税额）
    const transitional = line.component !== true
      && line.gross === 0 && line.relief === 0 && line.payable === 0
      && /应纳税所得额/.test(line.item)
    if (transitional) continue
    const taxLabel = line.component === true ? `${line.tax}（过程）` : line.tax
    lines.push(`| ${taxLabel} | ${line.item} | ${fmt(line.basis)} | ${line.rateNote || (line.rate !== null ? pct(line.rate) : '—')} | ${fmt(line.gross)} | ${fmt(line.relief)} | ${fmt(line.payable)} |`)
  }
  lines.push(`| **合计** | | | | **${fmt(result.totals.gross)}** | **${fmt(result.totals.relief)}** | **${fmt(result.totals.payable)}** |`)
  lines.push('')
  if (result.lines.some((line) => line.component === true)) {
    lines.push('> "过程"行（销项税额、进项税额、加计抵减）只用于看构成，不计入合计——否则销项与应纳会被加两遍。')
    lines.push('')
  }

  // 税额结构
  if (result.composition.length > 0) {
    lines.push('## 三、税额结构')
    lines.push('')
    lines.push('| 税种 | 金额 | 占比 |')
    lines.push('|---|---|---|')
    for (const row of result.composition) {
      lines.push(`| ${row.tax} | ${fmt(row.amount)} | ${pct(row.share)} |`)
    }
    lines.push('')
  }

  // 逐条算式
  lines.push('## 四、逐条算式与依据')
  lines.push('')
  for (const line of result.lines) {
    const hasDetail = (line.detail || []).length > 0
    const hasCite = (line.citations || []).length > 0
    if (!hasDetail && !hasCite && !line.basisNote) continue
    lines.push(`**${line.tax} · ${line.item}**`)
    if (line.basisNote) lines.push(`- 计税依据：${line.basisNote}`)
    for (const detail of line.detail || []) lines.push(`- ${detail}`)
    if (hasCite) lines.push(`- 依据：${line.citations.join('；')}`)
    for (const warn of line.warn || []) lines.push(`- ⚠️ ${warn}`)
    lines.push('')
  }

  // 落地的税种细节
  if (result.vat.taxpayer === 'general') {
    lines.push('## 五、增值税明细（一般纳税人）')
    lines.push('')
    lines.push('### 销项')
    lines.push('')
    lines.push('| 项目 | 不含税销售额 | 税率 | 销项税额 |')
    lines.push('|---|---|---|---|')
    for (const row of result.vat.outRows) {
      lines.push(`| ${row.name} | ${fmt(row.net)} | ${pct(row.rate)} | ${fmt(row.tax)} |`)
    }
    lines.push('')
    lines.push('### 进项')
    lines.push('')
    lines.push('| 项目 | 金额 | 税率 | 可抵扣 | 转出 | 说明 |')
    lines.push('|---|---|---|---|---|---|')
    for (const row of result.vat.inRows) {
      lines.push(`| ${row.name} | ${fmt(row.net)} | ${row.calc ? '计算抵扣' : pct(row.rate)} | ${fmt(row.deductible)} | ${fmt(row.blocked)} | ${row.reason || ''} |`)
    }
    lines.push('')
    lines.push(`期初留抵 ${fmt(result.vat.carryForwardIn)}，期末留抵 ${fmt(result.vat.carryForwardOut)}，本期应纳 ${fmt(result.vat.payable)}。`)
    lines.push('')
  } else {
    lines.push('## 五、增值税明细（小规模）')
    lines.push('')
    lines.push(`申报期：${result.vat.cycle === 'month' ? '按月' : '按季'}；起征点 ${fmt(result.vat.threshold)}；本期销售额 ${fmt(result.vat.totalNet)}；${result.vat.overThreshold ? '**已超起征点，全额计税**' : '未超起征点，免征'}。`)
    lines.push('')
  }

  // 填报要点
  lines.push('## 六、填报要点')
  lines.push('')
  for (const note of buildFilingNotes(result)) {
    lines.push(`- ${note}`)
  }
  lines.push('')

  // 待核
  if (result.warnings.length > 0) {
    lines.push('## 七、待核事项')
    lines.push('')
    result.warnings.forEach((warn, index) => {
      lines.push(`${index + 1}. ${warn}`)
    })
    lines.push('')
  }

  lines.push('## 八、边界')
  lines.push('')
  lines.push('本底稿为技术性测算，不构成审计报告、鉴证意见或税务鉴定结论，不能替代注册会计师、税务师的正式执业意见。')
  lines.push(`政策适用以主管税务机关口径为准；本底稿政策截止日 ${POLICY_AS_OF}，此后以最新文件复核。`)
  lines.push('')

  return lines.join('\n')
}

function buildFilingNotes(result) {
  const notes = []
  const vat = result.vat

  if (vat.taxpayer === 'small') {
    notes.push('增值税及附加税费申报表（小规模纳税人适用）：第 1 行填**不含税**销售额；减按 1% 的按 ÷(1+1%) 换算，不是 ÷(1+3%)。')
    notes.push('第 18 行"本期应纳税额减征额"填 `不含税销售额 × 2%`，不是直接填 1% 的结果。')
    if (vat.specialNet > 0) {
      notes.push(`开具专票部分 ${fmt(vat.specialNet)} 需在第 2 行单列，该部分不得免税。`)
    }
    if (!vat.overThreshold) {
      notes.push('未超起征点：免税销售额必须填，不能不填；不填会被视为未申报收入。')
    }
  } else {
    notes.push('增值税申报表主表：第 20 栏"期末留抵税额"要与账面留抵一致，长期大额留抵叠加零申报是稽查入口。')
    notes.push('无法划分用途的进项按销售额比例分摊，**次年 1 月申报期内**做全年汇总清算，错过要补税加滞纳金。')
    if (result.surcharges.base > 0) {
      notes.push(`附加税费按实际缴纳的增值税 ${fmt(result.surcharges.actualVat)} 计算，不是应纳额。`)
    }
  }

  notes.push(`印花税：合同明确列明增值税款的，计税依据不含税款（${fmt(result.totals.byTax.find((r) => r.tax === '印花税')?.amount || 0)} 元已按此口径）。`)
  notes.push('企业所得税预缴表 A200000：核心栏是"实际利润额"，不是"应纳税所得额"；限额类调整一律留到汇算。')
  notes.push('个人所得税：工资薪金用累计预扣法，累计已预扣要减掉；年终奖单独计税一年只能用一笔。')
  notes.push('行次与减免性质代码每年可能微调，**按当期表样核对，不按记忆填**。')

  return notes
}

/* ────────────────────────── 体检报告 ────────────────────────── */

export function renderReport(result) {
  const lines = []
  const m = result.meta
  const findings = result.reconciliation.findings
  const summary = result.reconciliation.summary

  lines.push(`# ${m.companyName} 财税合规检测报告`)
  lines.push('')
  lines.push('| 项 | 内容 |')
  lines.push('|---|---|')
  lines.push(`| 检测对象 | ${m.companyName}，${result.identity.taxpayer === 'general' ? '一般纳税人' : '小规模纳税人'}，${m.period || '—'} |`)
  lines.push(`| 检测基准日 | ${result.generatedAt.slice(0, 10)} |`)
  lines.push(`| 政策截止日 | ${POLICY_AS_OF}（所有政策以此日有效版本为准） |`)
  lines.push(`| 勾稽执行 | ${summary.total} 组，通过 ${summary.passed}，差异 ${summary.warned}，高危 ${summary.high} |`)
  lines.push(`| 影响金额 | ${fmt(summary.affectedAmount)} 元 |`)
  lines.push(`| 报告性质 | 风险排查与整改参考，**非审计报告、非鉴证意见** |`)
  lines.push('')

  // 一、数据质量
  lines.push('## 一、数据质量结论')
  lines.push('')
  lines.push(`执行了 ${summary.total} 组勾稽验数：通过 ${summary.passed} 组，有差异 ${summary.warned + summary.high} 组，其中高危 ${summary.high} 组，合计影响金额 ${fmt(summary.affectedAmount)} 元。`)
  lines.push('')
  if (summary.high > 0) {
    lines.push(`**必须说明：本报告有 ${summary.high} 处高危差异。差异不等于问题，但每一处都必须写出一句能被单据证明的解释；写不出来的就是问题。**`)
    lines.push('')
    lines.push('| 编号 | 差异 | 等式 | 差额 | 等级 |')
    lines.push('|---|---|---|---|---|')
    for (const item of findings.filter((f) => f.severity === 'high')) {
      lines.push(`| ${item.id} | ${item.title} | ${item.equation} | ${fmt(item.diff)} | 高 |`)
    }
    lines.push('')
  }
  if (findings.length === 0) {
    lines.push('未执行勾稽：未提供三表数据。**未验数不等于数据没问题**，请补齐资产负债表、利润表、现金流量表后再出报告。')
    lines.push('')
  }

  // 重点差异
  const explained = findings.filter((f) => f.diff !== 0)
  if (explained.length > 0) {
    lines.push('**重点差异**（每处写：等式、差额、可能成因、需要什么资料落实）：')
    lines.push('')
    let index = 1
    for (const item of explained) {
      lines.push(`${index}. **${item.title}**：${item.equation}`)
      lines.push(`   - 成因可能有：${item.causes.join('；')}`)
      lines.push(`   - 需调：${item.needs.join('、')}`)
      lines.push(`   - **解释不了就是**：${item.ifUnexplained}`)
      index += 1
    }
    lines.push('')
  }

  // 二、风险清单
  lines.push('## 二、风险清单')
  lines.push('')
  lines.push('等级按「被查概率 × 后果」排，不按金额排。')
  lines.push('')
  lines.push('| # | 问题 | 依据（文号） | 等级 | 后果 | 金额 | 确定性 |')
  lines.push('|---|---|---|---|---|---|---|')
  let riskIndex = 1
  for (const finding of findings.filter((f) => f.severity === 'high' || f.severity === 'warn')) {
    lines.push(`| ${riskIndex} | ${finding.title} | ${finding.citation || '—'} | ${finding.severity === 'high' ? '高' : '中'} | 补税·滞纳金 | ${fmt(Math.abs(finding.diff))} | ⚠️ |`)
    riskIndex += 1
  }
  for (const item of result.checklist.filter((row) => row.status === 'high')) {
    lines.push(`| ${riskIndex} | ${item.item} | — | 高 | 补税·罚款·信用 | — | ⚠️ |`)
    riskIndex += 1
  }
  if (riskIndex === 1) {
    lines.push('| — | 本次自动检查未发现高危项 | — | — | — | — | — |')
  }
  lines.push('')

  // 三、误报声明
  lines.push('## 三、误报声明')
  lines.push('')
  lines.push('写不出三条，说明在乱报。以下各项看着可疑，但不构成税务问题：')
  lines.push('')
  lines.push('| # | 可疑点 | 为什么不是问题 | 依据/验算 |')
  lines.push('|---|---|---|---|')
  const falsePositives = buildFalsePositives(result)
  falsePositives.forEach((row, index) => {
    lines.push(`| ${index + 1} | ${row.point} | ${row.reason} | ${row.proof} |`)
  })
  lines.push('')

  // 四、整改建议
  lines.push('## 四、整改建议')
  lines.push('')
  lines.push('| 优先级 | 动作 | 时限 | 预期效果 |')
  lines.push('|---|---|---|---|')
  for (const item of buildActions(result)) {
    lines.push(`| ${item.priority} | ${item.action} | ${item.deadline} | ${item.effect} |`)
  }
  lines.push('')
  lines.push('时限落到日历日，不写"尽快""近期"。涉及汇算、申报期、年末判定的，写死日期并说明依据。')
  lines.push('')

  // 五、待核清单
  lines.push('## 五、待核清单')
  lines.push('')
  if (result.warnings.length === 0 && result.checklist.filter((r) => r.status === 'skip').length === 0) {
    lines.push('本次测算未发现待核事项。')
  } else {
    lines.push('| 待核事项 | 影响 |')
    lines.push('|---|---|')
    result.warnings.forEach((warn) => {
      lines.push(`| ${warn} | 见上文 |`)
    })
    for (const item of result.checklist.filter((r) => r.status === 'skip' && r.note)) {
      lines.push(`| ${item.item}：${item.note} | 未自动判定 |`)
    }
  }
  lines.push('')
  lines.push('**把"不知道什么"摆明，报告反而更硬。** 看到通篇确定数，读者会怀疑全部；标明哪几项是或有，剩下的才立得住。')
  lines.push('')

  // 六、边界
  lines.push('## 六、边界')
  lines.push('')
  lines.push('本报告为风险排查与整改参考，不构成审计报告、鉴证意见或税务鉴定结论，不能替代注册会计师、税务师的正式执业意见。')
  lines.push('涉及重组、跨境、大额留抵退税、已立案稽查的，须由执业税务师出具正式意见；涉刑事项须同时取得律师意见。')
  lines.push('')
  lines.push('红线项（一票否决）：隐匿收入、虚开或接受虚开、骗取留抵退税、两套账、虚列人工、阴阳合同、销毁或伪造凭证——触及任一条，停止税负优化讨论，转执业税务师与刑事律师。')
  lines.push('')
  lines.push(`政策适用以主管税务机关口径为准；本报告政策截止日 ${POLICY_AS_OF}，此后以最新文件复核。`)
  lines.push('')

  return lines.join('\n')
}

function buildFalsePositives(result) {
  const rows = []
  const st = result.reconciliation

  rows.push({
    point: '财务比率难看（资产负债率偏高）',
    reason: '属偿债能力问题，进授信报告，不进税务清单。',
    proof: '税务关注的是收入完整性与扣除合规，不是资本结构。',
  })

  const x01 = st.findings.find((f) => f.id === 'X-01')
  if (x01 && x01.diff < 0) {
    rows.push({
      point: '增值税销售额大于会计收入',
      reason: '方向相反于隐匿收入：这通常是预收款已开票、处置固定资产或价外费用，增值税口径本来就大于会计收入。',
      proof: `差额 ${fmt(Math.abs(x01.diff))} 元，若能在开票台账中找到对应预收或资产处置，即属正常。`,
    })
  }

  rows.push({
    point: '工资偏低但账面与个税申报互相印证',
    reason: '两个来源一致说明内部自洽。',
    proof: '**注意：内部一致不等于独立验证。** 要证明工资真实性，还需要社保记录、银行代发流水、劳动合同三样外部证据。',
  })

  if (result.payroll.salary) {
    rows.push({
      point: '年末两个月到手工资变少',
      reason: '累计预扣法下，累计应纳税所得额跨入更高税率档，属正常现象，不是算错。',
      proof: `本期适用预扣率 ${pct(result.payroll.salary.rate)}，累计应纳 ${fmt(result.payroll.salary.cumulativeTax)} 元。`,
    })
  }

  return rows
}

function buildActions(result) {
  const actions = []
  const today = new Date(result.generatedAt)
  const plus = (days) => {
    const d = new Date(today.getTime() + days * 86400000)
    return d.toISOString().slice(0, 10)
  }

  const highFindings = result.reconciliation.findings.filter((f) => f.severity === 'high')
  if (highFindings.length > 0) {
    actions.push({
      priority: 'P0',
      action: `就 ${highFindings.slice(0, 3).map((f) => f.title).join('、')} 逐项取证并书面说明`,
      deadline: plus(30),
      effect: '把"解释不了"变成"能自圆其说"，或确认需要补税',
    })
  }

  const vatWarns = result.vat.warns.filter((w) => w.includes('专票') || w.includes('起征点'))
  if (vatWarns.length > 0) {
    actions.push({
      priority: 'P0',
      action: '核对本期开票时点与申报期归属，确认专票部分已单独计税',
      deadline: plus(7),
      effect: `避免在本申报期形成少缴 ${fmt(result.vat.payable)} 元口径的错误`,
    })
  }

  if (result.cit.smallMicro && result.cit.smallMicro.warns.length > 0) {
    actions.push({
      priority: 'P1',
      action: '复核小微三项指标（应纳税所得额/人数/资产），年底前确认临界点',
      deadline: '12-31 前',
      effect: '跨过 300 万是全年失去优惠，不是分段，代价约 20% 税负差',
    })
  }

  if (result.cit && result.cit.annual === undefined && result.checklist.some((c) => c.id === 'C3' && c.status === 'skip')) {
    actions.push({
      priority: 'P1',
      action: '汇算前逐项核对限额扣除（招待费、广宣费、福利费、教育经费、捐赠）并做纳税调整',
      deadline: '次年 5-31 前',
      effect: '避免该调没调被补税加滞纳金',
    })
  }

  if (result.lines.some((line) => line.tax === '印花税')) {
    actions.push({
      priority: 'P2',
      action: '在合同模板中加入"价款与增值税款分列"条款',
      deadline: plus(60),
      effect: '印花税税基直接降 13%，一次改动长期生效',
    })
  }

  if (result.identity.taxpayer === 'small' && result.vat.cycle === 'quarter') {
    actions.push({
      priority: 'P2',
      action: '复盘近 12 个月各月销售额波动，评估改按月申报是否更省',
      deadline: plus(60),
      effect: '申报期一年只能选一次，选错要等一年',
    })
  }

  if (actions.length === 0) {
    actions.push({
      priority: 'P2',
      action: '补充三表与申报表数据，重新执行勾稽验数',
      deadline: plus(30),
      effect: '未验数不等于数据没问题',
    })
  }

  return actions
}

/** 把结果渲染成可粘进对话的简报（给 Agent 读的事实包）。 */
export function renderBrief(result) {
  const m = result.meta
  const lines = []
  lines.push(`【税衡测算简报】${m.companyName}｜${m.period || '未填期间'}`)
  lines.push(`身份：${result.identity.taxpayer === 'general' ? '一般纳税人' : '小规模纳税人'}，${result.identity.cycle === 'month' ? '按月' : '按季'}申报，${result.identity.industry || '行业未填'}`)
  lines.push(`法定税额 ${fmt(result.totals.gross)}，减免 ${fmt(result.totals.relief)}，本期应纳 ${fmt(result.totals.payable)}`)
  lines.push('')
  lines.push('税额构成：')
  for (const row of result.composition) {
    lines.push(`- ${row.tax}：${fmt(row.amount)}（${pct(row.share)}）`)
  }
  if (result.reconciliation.findings.length > 0) {
    lines.push('')
    lines.push(`勾稽：${result.reconciliation.summary.total} 组，高危 ${result.reconciliation.summary.high} 组，影响 ${fmt(result.reconciliation.summary.affectedAmount)}`)
  }
  if (result.warnings.length > 0) {
    lines.push('')
    lines.push('待核与提示：')
    result.warnings.slice(0, 8).forEach((warn, index) => {
      lines.push(`${index + 1}. ${warn}`)
    })
  }
  lines.push('')
  lines.push(`政策截止 ${POLICY_AS_OF}。本简报为技术性测算，非鉴证意见；申报以主管税务机关口径与当期表样为准。`)
  return lines.join('\n')
}
