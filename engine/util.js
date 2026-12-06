/**
 * 通用工具：金额、比率、结果行结构、税额表常驻数据。
 *
 * 口径纪律（写在这里，所有模块遵守）：
 *   1. 中间计算一律用 JS 双精度全精度，只在**输出**时四舍五入到分。
 *      「累计口径一把算到底，中途不取整」——中途取整的误差会一路带进汇算。
 *   2. 每一条结果都带 citations（文号 + 到期日）。没有文号的结论不许出现在底稿里。
 *   3. 拿不准的口径标 warn，不假装确定。⚠️ 标记在底稿里原样保留。
 */

/** 政策口径截止日。改这个日子，等于宣布整套引擎按哪天复核过。 */
export const POLICY_AS_OF = '2026-12-04'

/** 四舍五入到分（half-up，避开 -0 和浮点尾巴）。 */
export function round2(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  const scaled = n * 100
  const rounded = Math.sign(scaled) * Math.round(Math.abs(scaled) + 1e-9)
  return Object.is(rounded, -0) ? 0 : rounded / 100
}

/** 四舍五入到 6 位，用于比率与税额占比这类中间展示值。 */
export function round6(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 1e6) / 1e6
}

/** 安全取数：字符串数字、空值、NaN 统一变 0。 */
export function num(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[,，\s￥¥]/g, ''))
  return Number.isFinite(n) ? n : fallback
}

/** 取正数，负数按 0（金额栏出现负数多半是录错了，由校验层单独报）。 */
export function pos(value) {
  const n = num(value)
  return n > 0 ? n : 0
}

/** 金额格式化：千分位 + 两位小数。底稿和面板共用。 */
export function fmt(value, digits = 2) {
  const n = num(value)
  const fixed = n.toFixed(digits)
  const [int, dec] = fixed.split('.')
  const sign = int.startsWith('-') ? '-' : ''
  const body = sign ? int.slice(1) : int
  const grouped = body.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return dec === undefined ? `${sign}${grouped}` : `${sign}${grouped}.${dec}`
}

/** 百分比展示。0.03 → 3% */
export function pct(rate, digits = 2) {
  return `${round6(num(rate) * 100).toFixed(digits).replace(/\.?0+$/, '')}%`
}

/**
 * 造一条税额结果行。
 * 每一行都自证：依据多少、什么比率、减了什麼、最后缴多少。
 */
export function taxLine(input) {
  const gross = round2(input.gross)
  const relief = round2(input.relief)
  const payable = round2(input.payable !== undefined ? input.payable : gross - relief)
  return {
    tax: input.tax,
    item: input.item || '',
    basis: round2(input.basis || 0),
    basisNote: input.basisNote || '',
    rate: input.rate === undefined ? null : input.rate,
    rateNote: input.rateNote || '',
    gross,
    relief,
    reliefNote: input.reliefNote || '',
    payable,
    citations: input.citations || [],
    warn: input.warn || [],
    detail: input.detail || [],
    // 过程行（销项、进项、加计抵减）：进税额表，但不计入汇总与税额结构
    component: input.component === true,
  }
}

/** 只保留真正的税额行（排除过程行）。 */
export function payableLines(lines) {
  return lines.filter((line) => line.component !== true)
}

/** 汇总一组结果行。 */
export function sumLines(lines) {
  const out = { gross: 0, relief: 0, payable: 0 }
  for (const line of lines) {
    out.gross += num(line.gross)
    out.relief += num(line.relief)
    out.payable += num(line.payable)
  }
  return { gross: round2(out.gross), relief: round2(out.relief), payable: round2(out.payable) }
}

/** 引用短号，底稿里直接印。 */
export const DOC = {
  vatLaw: '《中华人民共和国增值税法》（主席令第四十一号，2026-01-01 施行）',
  vatReg: '《增值税法实施条例》（国务院令第826号）',
  vatNotice10: '财政部 税务总局公告 2026 年第 10 号（增值税法施行后优惠政策衔接）',
  // 2026-01-01 起小规模优惠按 2026 年第 10 号公告执行（承接 2023 年第 19 号，实体口径与到期日不变）。
  // 条款号"第三条第（三）部分第 6 点"来自国家税务总局公告 2026 年第 4 号第四条。
  smallReduced: '财政部 税务总局公告 2026 年第 10 号第三条第（三）部分第 6 点（小规模 3% 减按 1%，承接 2023 年第 19 号，至 2027-12-31）',
  smallReduced2027: '财政部 税务总局公告 2026 年第 10 号第三条第（三）部分第 6 点 ✅ 小规模 3% 减按 1%，执行至 2027-12-31',
  vatThreshold: '财政部 税务总局公告 2026 年第 10 号第一条（起征点：月 10 万 / 季 30 万）',
  mixedSale: '财政部 税务总局公告 2026 年第 13 号《关于增值税进项税额抵扣等有关事项的公告》第三条第（二）项（一项应税交易涉及两个以上税率·货物安装从货物税率）',
  // 原依据国家税务总局公告 2023 年第 1 号已自 2026-01-01 废止（国家税务总局公告 2026 年第 4 号第五条）。
  // "一个会计年度内不得变更"的现行文号依据未核实，降级为提示，不用于税额计算、不编造新依据。
  vatFilingCycle: '⚠️ 申报期一个会计年度内不得变更：原依据（国家税务总局公告 2023 年第 1 号）已自 2026-01-01 废止（国家税务总局公告 2026 年第 4 号第五条），现行文号依据未核实，仅作提示、以主管税务机关口径为准',
  surcharge: '《城市维护建设税法》《征收教育费附加的暂行规定》',
  sixTaxTwoFee: '财政部 税务总局公告 2023 年第 12 号（六税两费减半，至 2027-12-31）',
  stampLaw: '《中华人民共和国印花税法》（2022-07-01 施行）第五条（计税依据不含列明增值税款）',
  citLaw: '《中华人民共和国企业所得税法》及其实施条例',
  citSmallMicro: '财政部 税务总局公告 2023 年第 12 号（小型微利企业，至 2027-12-31）',
  citPrepay: '《企业所得税月（季）度预缴纳税申报表（A 类）》A200000',
  lossCarry: '《企业所得税法》第十八条（一般 5 年；高新技术企业 10 年）',
  iitLaw: '《中华人民共和国个人所得税法》及实施条例',
  iitAnnual: '财政部 税务总局公告 2023 年第 30 号（年终奖单独计税，至 2027-12-31）',
  iitSpecial: '国发〔2023〕13 号（专项附加扣除标准）',
  iitBiz: '财政部 税务总局公告 2023 年第 12 号（个体工商户 200 万以下减半，至 2027-12-31）',
  propertyTax: '《中华人民共和国房产税暂行条例》',
  landUseTax: '《中华人民共和国城镇土地使用税暂行条例》',
  lat: '《中华人民共和国土地增值税暂行条例》及实施细则',
  consumptionTax: '《中华人民共和国消费税暂行条例》及现行税率表',
  // 申报表操作层面：影响填报栏次与表样，不改变测算引擎的税额口径。
  vatReturnFormAdjust: '国家税务总局公告 2026 年第 6 号（调整增值税纳税申报有关事项：「加工修理修配劳务」改按「加工修理修配服务」口径填报）',
  vatReturnFormNew: '国家税务总局公告 2026 年第 24 号（新《增值税及附加税费申报表》，2027-01-01 起施行，统一一般/小规模表样）',
}

/** 增值税税率表（一般纳税人）。 */
export const VAT_RATES = {
  goods13: { rate: 0.13, label: '13% 货物 / 加工修理修配 / 有形动产租赁 / 进口' },
  transport9: { rate: 0.09, label: '9% 交通运输 / 邮政 / 基础电信' },
  construction9: { rate: 0.09, label: '9% 建筑服务' },
  immovable9: { rate: 0.09, label: '9% 不动产租赁与销售 / 转让土地使用权' },
  agriculture9: { rate: 0.09, label: '9% 农产品' },
  service6: { rate: 0.06, label: '6% 现代服务 / 金融 / 生活服务 / 无形资产转让' },
  zero: { rate: 0, label: '0% 出口等零税率' },
}

/** 小规模征收率。 */
export const SMALL_RATES = {
  standard3: { rate: 0.03, label: '3% 征收率（可减按 1%）' },
  oldProject5: { rate: 0.05, label: '5% 征收率（老项目，六类）' },
}

/** 进项可抵税率档（用于进项结构与匹配性检查）。 */
export const INPUT_RATES = {
  in13: { rate: 0.13, label: '13% 进项' },
  in9: { rate: 0.09, label: '9% 进项' },
  in6: { rate: 0.06, label: '6% 进项' },
  in5: { rate: 0.05, label: '5% 进项（不动产等）' },
  in3: { rate: 0.03, label: '3% 进项' },
  in1: { rate: 0.01, label: '1% 进项（农产品等）' },
  inCalc: { rate: 0, label: '计算抵扣（旅客运输 / 通行费 / 农产品收购）——按票面计算，需手工填可抵额' },
}

/** 印花税税目表。rate 为小数。 */
export const STAMP_KINDS = {
  sale: { rate: 0.0003, label: '买卖合同 万分之三' },
  contract: { rate: 0.0003, label: '承揽合同 万分之三' },
  construction: { rate: 0.0003, label: '建设工程合同 万分之三' },
  transport: { rate: 0.0003, label: '运输合同 万分之三' },
  technology: { rate: 0.0003, label: '技术合同 万分之三' },
  lease: { rate: 0.001, label: '租赁合同 千分之一' },
  loan: { rate: 0.00005, label: '借款合同 万分之零点五（仅金融机构借款）' },
  book: { rate: 0.00025, label: '营业账簿 万分之二点五（实收资本＋资本公积增加额）' },
  equityTransfer: { rate: 0.0005, label: '产权转移书据·股权转让 万分之五' },
  ipTransfer: { rate: 0.0003, label: '产权转移书据·专利权/著作权等 万分之三' },
}

/** 个人所得税综合所得年度税率表（也是累计预扣率表）。 */
export const IIT_BRACKETS = [
  { ceiling: 36000, rate: 0.03, quick: 0 },
  { ceiling: 144000, rate: 0.1, quick: 2520 },
  { ceiling: 300000, rate: 0.2, quick: 16920 },
  { ceiling: 420000, rate: 0.25, quick: 31920 },
  { ceiling: 660000, rate: 0.3, quick: 52920 },
  { ceiling: 960000, rate: 0.35, quick: 85920 },
  { ceiling: Infinity, rate: 0.45, quick: 181920 },
]

/** 个人所得税经营所得税率表。 */
export const IIT_BIZ_BRACKETS = [
  { ceiling: 30000, rate: 0.05, quick: 0 },
  { ceiling: 90000, rate: 0.1, quick: 1500 },
  { ceiling: 300000, rate: 0.2, quick: 10500 },
  { ceiling: 500000, rate: 0.3, quick: 40500 },
  { ceiling: Infinity, rate: 0.35, quick: 65500 },
]

/** 按税率表取档。 */
export function bracketOf(brackets, taxable) {
  const amount = pos(taxable)
  for (const bracket of brackets) {
    if (amount <= bracket.ceiling) return bracket
  }
  return brackets[brackets.length - 1]
}

/** 年终奖/一次性收入的临界点（多发 1 元就跳档的那几个数）。 */
export const BONUS_BREAKPOINTS = [36000, 144000, 300000, 420000, 660000, 960000]

/**
 * 全年一次性奖金单独计税用的**月度**税率表。
 *
 * 这是最容易错的一处：找税率用「奖金 ÷ 12」对应月度的税率表，
 * 速算扣除数也用**月度**的数（210 / 1410 / 2660 / 4410 / 7160 / 15160），
 * 不是年度表的 2,520 / 16,920 那些。混用了结果会差几千。
 */
export const BONUS_BRACKETS = [
  { ceiling: 3000, rate: 0.03, quick: 0 },
  { ceiling: 12000, rate: 0.1, quick: 210 },
  { ceiling: 25000, rate: 0.2, quick: 1410 },
  { ceiling: 35000, rate: 0.25, quick: 2660 },
  { ceiling: 55000, rate: 0.3, quick: 4410 },
  { ceiling: 80000, rate: 0.35, quick: 7160 },
  { ceiling: Infinity, rate: 0.45, quick: 15160 },
]

/**
 * 年终奖单独计税：全额 × 月税率 − 月速算扣除数。
 * 找税率用「奖金 ÷ 12」，计税用「全额」，这两步分开是最容易算错的地方。
 */
export function bonusStandalone(bonus) {
  const amount = pos(bonus)
  if (amount === 0) return { taxable: 0, rate: 0, quick: 0, tax: 0, monthly: 0, bracket: null }
  const monthly = amount / 12
  const bracket = bracketOf(BONUS_BRACKETS, monthly)
  const tax = round2(Math.max(0, amount * bracket.rate - bracket.quick))
  return { taxable: amount, monthly: round2(monthly), rate: bracket.rate, quick: bracket.quick, tax, bracket }
}

/** 按年度综合所得税率表算税（全精度，只在最后取整）。 */
export function comprehensiveTax(taxable) {
  const amount = pos(taxable)
  if (amount === 0) return { tax: 0, rate: 0, quick: 0, bracket: null }
  const bracket = bracketOf(IIT_BRACKETS, amount)
  const tax = Math.max(0, amount * bracket.rate - bracket.quick)
  return { tax: round2(tax), rate: bracket.rate, quick: bracket.quick, bracket }
}

/** 经营所得。 */
export function bizTax(taxable) {
  const amount = pos(taxable)
  if (amount === 0) return { tax: 0, rate: 0, quick: 0, bracket: null }
  const bracket = bracketOf(IIT_BIZ_BRACKETS, amount)
  const tax = Math.max(0, amount * bracket.rate - bracket.quick)
  return { tax: round2(tax), rate: bracket.rate, quick: bracket.quick, bracket }
}

/** 土地增值税四级超率累进。 */
export const LAT_BRACKETS = [
  { ceiling: 0.5, rate: 0.3, quick: 0 },
  { ceiling: 1.0, rate: 0.4, quick: 0.05 },
  { ceiling: 2.0, rate: 0.5, quick: 0.15 },
  { ceiling: Infinity, rate: 0.6, quick: 0.35 },
]

/** 消费税税率表（从价 / 从量 / 复合）。从量单位税额按现行税率表，默认值须按当期表核对。 */
export const CONSUMPTION_TABLE = {
  liquor_baijiu: { label: '白酒（复合）', adValorem: 0.2, perUnit: 0.5, unit: '500克/500毫升', note: '另加从量 0.5 元/500g' },
  beer_a: { label: '啤酒·甲类（从量）', adValorem: 0, perUnit: 250, unit: '吨', note: '出厂价 ≥3000 元/吨' },
  beer_b: { label: '啤酒·乙类（从量）', adValorem: 0, perUnit: 220, unit: '吨', note: '出厂价 <3000 元/吨' },
  cigarette_a: { label: '卷烟·甲类（复合）', adValorem: 0.56, perUnit: 0.003, unit: '支', note: '调拨价 ≥70 元/条' },
  cigarette_b: { label: '卷烟·乙类（复合）', adValorem: 0.36, perUnit: 0.003, unit: '支', note: '调拨价 <70 元/条' },
  cosmetic: { label: '高档化妆品（从价）', adValorem: 0.15, perUnit: 0, unit: '', note: '不含普通护肤护发品' },
  jewelry_gold: { label: '金银首饰·铂金（零售，从价）', adValorem: 0.05, perUnit: 0, unit: '', note: '零售环节' },
  jewelry_other: { label: '其他贵重首饰及珠宝玉石（从价）', adValorem: 0.1, perUnit: 0, unit: '', note: '' },
  golf: { label: '高尔夫球及球具（从价）', adValorem: 0.1, perUnit: 0, unit: '', note: '' },
  watch: { label: '高档手表（从价）', adValorem: 0.2, perUnit: 0, unit: '', note: '不含税价 ≥1 万元/只' },
  yacht: { label: '游艇（从价）', adValorem: 0.1, perUnit: 0, unit: '', note: '' },
  woodFloor: { label: '实木地板（从价）', adValorem: 0.05, perUnit: 0, unit: '', note: '' },
  battery: { label: '电池（从价）', adValorem: 0.04, perUnit: 0, unit: '', note: '' },
  coating: { label: '涂料（从价）', adValorem: 0.04, perUnit: 0, unit: '', note: 'VOC 含量低的可免征' },
  motorcycle_small: { label: '摩托车·小排量（从价）', adValorem: 0.03, perUnit: 0, unit: '', note: '气缸 ≤250ml' },
  motorcycle_large: { label: '摩托车·大排量（从价）', adValorem: 0.1, perUnit: 0, unit: '', note: '气缸 >250ml' },
}

/** 金额是否为负、日期是否为空这类基础校验，统一在 engine/index 汇总。 */
export function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === ''
}
