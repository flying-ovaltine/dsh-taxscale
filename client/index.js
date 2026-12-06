/**
 * 税衡 · 财税师工作台 —— Web 半边（左侧边栏入口 + 测算面板）。
 *
 * 这个文件是**生成产物**，不要直接改。
 * 改 client/panel.js、client/strings.js、client/store.js 或 engine/*.js，
 * 然后跑：node scripts/build-client.mjs
 *
 * 面板负责：录项目收入、实时算税额、跑三表勾稽、导出底稿与报告。
 * 算税逻辑与 Host 工具共用同一份 engine/，面板上看到的数与对话里报的数一定一致。
 *
 * 自包含：只 require("react")，不联网、不引 CDN、不用外部图标。
 */
(function () {
  function makeFactory() {
    return (require) => {
      const module = { exports: {} }
      const React = require('react')
      const h = React.createElement
      const { useState, useEffect, useMemo, useRef, useCallback } = React

/* ── engine/util.js ── */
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
const POLICY_AS_OF = '2026-12-04'

/** 四舍五入到分（half-up，避开 -0 和浮点尾巴）。 */
function round2(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  const scaled = n * 100
  const rounded = Math.sign(scaled) * Math.round(Math.abs(scaled) + 1e-9)
  return Object.is(rounded, -0) ? 0 : rounded / 100
}

/** 四舍五入到 6 位，用于比率与税额占比这类中间展示值。 */
function round6(value) {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.round(n * 1e6) / 1e6
}

/** 安全取数：字符串数字、空值、NaN 统一变 0。 */
function num(value, fallback = 0) {
  if (value === null || value === undefined || value === '') return fallback
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[,，\s￥¥]/g, ''))
  return Number.isFinite(n) ? n : fallback
}

/** 取正数，负数按 0（金额栏出现负数多半是录错了，由校验层单独报）。 */
function pos(value) {
  const n = num(value)
  return n > 0 ? n : 0
}

/** 金额格式化：千分位 + 两位小数。底稿和面板共用。 */
function fmt(value, digits = 2) {
  const n = num(value)
  const fixed = n.toFixed(digits)
  const [int, dec] = fixed.split('.')
  const sign = int.startsWith('-') ? '-' : ''
  const body = sign ? int.slice(1) : int
  const grouped = body.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return dec === undefined ? `${sign}${grouped}` : `${sign}${grouped}.${dec}`
}

/** 百分比展示。0.03 → 3% */
function pct(rate, digits = 2) {
  return `${round6(num(rate) * 100).toFixed(digits).replace(/\.?0+$/, '')}%`
}

/**
 * 造一条税额结果行。
 * 每一行都自证：依据多少、什么比率、减了什麼、最后缴多少。
 */
function taxLine(input) {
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
function payableLines(lines) {
  return lines.filter((line) => line.component !== true)
}

/** 汇总一组结果行。 */
function sumLines(lines) {
  const out = { gross: 0, relief: 0, payable: 0 }
  for (const line of lines) {
    out.gross += num(line.gross)
    out.relief += num(line.relief)
    out.payable += num(line.payable)
  }
  return { gross: round2(out.gross), relief: round2(out.relief), payable: round2(out.payable) }
}

/** 引用短号，底稿里直接印。 */
const DOC = {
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
const VAT_RATES = {
  goods13: { rate: 0.13, label: '13% 货物 / 加工修理修配 / 有形动产租赁 / 进口' },
  transport9: { rate: 0.09, label: '9% 交通运输 / 邮政 / 基础电信' },
  construction9: { rate: 0.09, label: '9% 建筑服务' },
  immovable9: { rate: 0.09, label: '9% 不动产租赁与销售 / 转让土地使用权' },
  agriculture9: { rate: 0.09, label: '9% 农产品' },
  service6: { rate: 0.06, label: '6% 现代服务 / 金融 / 生活服务 / 无形资产转让' },
  zero: { rate: 0, label: '0% 出口等零税率' },
}

/** 小规模征收率。 */
const SMALL_RATES = {
  standard3: { rate: 0.03, label: '3% 征收率（可减按 1%）' },
  oldProject5: { rate: 0.05, label: '5% 征收率（老项目，六类）' },
}

/** 进项可抵税率档（用于进项结构与匹配性检查）。 */
const INPUT_RATES = {
  in13: { rate: 0.13, label: '13% 进项' },
  in9: { rate: 0.09, label: '9% 进项' },
  in6: { rate: 0.06, label: '6% 进项' },
  in5: { rate: 0.05, label: '5% 进项（不动产等）' },
  in3: { rate: 0.03, label: '3% 进项' },
  in1: { rate: 0.01, label: '1% 进项（农产品等）' },
  inCalc: { rate: 0, label: '计算抵扣（旅客运输 / 通行费 / 农产品收购）——按票面计算，需手工填可抵额' },
}

/** 印花税税目表。rate 为小数。 */
const STAMP_KINDS = {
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
const IIT_BRACKETS = [
  { ceiling: 36000, rate: 0.03, quick: 0 },
  { ceiling: 144000, rate: 0.1, quick: 2520 },
  { ceiling: 300000, rate: 0.2, quick: 16920 },
  { ceiling: 420000, rate: 0.25, quick: 31920 },
  { ceiling: 660000, rate: 0.3, quick: 52920 },
  { ceiling: 960000, rate: 0.35, quick: 85920 },
  { ceiling: Infinity, rate: 0.45, quick: 181920 },
]

/** 个人所得税经营所得税率表。 */
const IIT_BIZ_BRACKETS = [
  { ceiling: 30000, rate: 0.05, quick: 0 },
  { ceiling: 90000, rate: 0.1, quick: 1500 },
  { ceiling: 300000, rate: 0.2, quick: 10500 },
  { ceiling: 500000, rate: 0.3, quick: 40500 },
  { ceiling: Infinity, rate: 0.35, quick: 65500 },
]

/** 按税率表取档。 */
function bracketOf(brackets, taxable) {
  const amount = pos(taxable)
  for (const bracket of brackets) {
    if (amount <= bracket.ceiling) return bracket
  }
  return brackets[brackets.length - 1]
}

/** 年终奖/一次性收入的临界点（多发 1 元就跳档的那几个数）。 */
const BONUS_BREAKPOINTS = [36000, 144000, 300000, 420000, 660000, 960000]

/**
 * 全年一次性奖金单独计税用的**月度**税率表。
 *
 * 这是最容易错的一处：找税率用「奖金 ÷ 12」对应月度的税率表，
 * 速算扣除数也用**月度**的数（210 / 1410 / 2660 / 4410 / 7160 / 15160），
 * 不是年度表的 2,520 / 16,920 那些。混用了结果会差几千。
 */
const BONUS_BRACKETS = [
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
function bonusStandalone(bonus) {
  const amount = pos(bonus)
  if (amount === 0) return { taxable: 0, rate: 0, quick: 0, tax: 0, monthly: 0, bracket: null }
  const monthly = amount / 12
  const bracket = bracketOf(BONUS_BRACKETS, monthly)
  const tax = round2(Math.max(0, amount * bracket.rate - bracket.quick))
  return { taxable: amount, monthly: round2(monthly), rate: bracket.rate, quick: bracket.quick, tax, bracket }
}

/** 按年度综合所得税率表算税（全精度，只在最后取整）。 */
function comprehensiveTax(taxable) {
  const amount = pos(taxable)
  if (amount === 0) return { tax: 0, rate: 0, quick: 0, bracket: null }
  const bracket = bracketOf(IIT_BRACKETS, amount)
  const tax = Math.max(0, amount * bracket.rate - bracket.quick)
  return { tax: round2(tax), rate: bracket.rate, quick: bracket.quick, bracket }
}

/** 经营所得。 */
function bizTax(taxable) {
  const amount = pos(taxable)
  if (amount === 0) return { tax: 0, rate: 0, quick: 0, bracket: null }
  const bracket = bracketOf(IIT_BIZ_BRACKETS, amount)
  const tax = Math.max(0, amount * bracket.rate - bracket.quick)
  return { tax: round2(tax), rate: bracket.rate, quick: bracket.quick, bracket }
}

/** 土地增值税四级超率累进。 */
const LAT_BRACKETS = [
  { ceiling: 0.5, rate: 0.3, quick: 0 },
  { ceiling: 1.0, rate: 0.4, quick: 0.05 },
  { ceiling: 2.0, rate: 0.5, quick: 0.15 },
  { ceiling: Infinity, rate: 0.6, quick: 0.35 },
]

/** 消费税税率表（从价 / 从量 / 复合）。从量单位税额按现行税率表，默认值须按当期表核对。 */
const CONSUMPTION_TABLE = {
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
function isBlank(value) {
  return value === null || value === undefined || String(value).trim() === ''
}

/* ── engine/zip.js ── */
/**
 * ZIP 读写：纯逻辑，不依赖 node:zlib，也不依赖浏览器 API。
 *
 * 写入一律用 STORED（不压缩）——xlsx 内容本身是 XML，压缩率有限，
 * 而"不压缩"让这段代码在 Node 和浏览器里走同一条路径。文件大几倍，但只有几十 KB。
 *
 * 读取把「解压」交给调用方：Node 用 zlib.inflateRawSync，浏览器用 DecompressionStream。
 */

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c
  }
  return table
})()

function crc32(bytes) {
  let crc = -1
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ -1) >>> 0
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input
  if (typeof input === 'string') {
    // 只在有 TextEncoder 的环境（浏览器/Node 都有）使用
    return new TextEncoder().encode(input)
  }
  throw new Error('buildZip: 条目内容必须是字符串或 Uint8Array')
}

function concat(chunks, total) {
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

/**
 * 造一个 ZIP。files: [{ name, data }]（data 为字符串或 Uint8Array）
 * 全部使用 STORED（method 0）。
 */
function buildZip(files) {
  const chunks = []
  const central = []
  let offset = 0
  const encoder = new TextEncoder()

  for (const file of files) {
    const nameBytes = encoder.encode(file.name)
    const data = toBytes(file.data)
    const crc = crc32(data)

    const local = new Uint8Array(30)
    const localView = new DataView(local.buffer)
    localView.setUint32(0, 0x04034b50, true)
    localView.setUint16(4, 20, true)
    localView.setUint16(6, 0x0800, true) // UTF-8 文件名
    localView.setUint16(8, 0, true) // stored
    localView.setUint16(10, 0, true)
    localView.setUint16(12, 0, true)
    localView.setUint32(14, crc, true)
    localView.setUint32(18, data.length, true)
    localView.setUint32(22, data.length, true)
    localView.setUint16(26, nameBytes.length, true)
    localView.setUint16(28, 0, true)

    chunks.push(local, nameBytes, data)

    const centralHeader = new Uint8Array(46)
    const centralView = new DataView(centralHeader.buffer)
    centralView.setUint32(0, 0x02014b50, true)
    centralView.setUint16(4, 20, true)
    centralView.setUint16(6, 20, true)
    centralView.setUint16(8, 0x0800, true)
    centralView.setUint16(10, 0, true)
    centralView.setUint16(12, 0, true)
    centralView.setUint16(14, 0, true)
    centralView.setUint32(16, crc, true)
    centralView.setUint32(20, data.length, true)
    centralView.setUint32(24, data.length, true)
    centralView.setUint16(28, nameBytes.length, true)
    centralView.setUint16(30, 0, true)
    centralView.setUint16(32, 0, true)
    centralView.setUint16(34, 0, true)
    centralView.setUint16(36, 0, true)
    centralView.setUint32(38, 0, true)
    centralView.setUint32(42, offset, true)
    central.push(centralHeader, nameBytes)

    offset += local.length + nameBytes.length + data.length
  }

  const centralBytes = concat(central, central.reduce((sum, chunk) => sum + chunk.length, 0))
  const end = new Uint8Array(22)
  const endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054b50, true)
  endView.setUint16(8, files.length, true)
  endView.setUint16(10, files.length, true)
  endView.setUint32(12, centralBytes.length, true)
  endView.setUint32(16, offset, true)

  const all = [...chunks, centralBytes, end]
  const total = all.reduce((sum, chunk) => sum + chunk.length, 0)
  return concat(all, total)
}

/**
 * 列出 ZIP 条目（不解压）。
 * 返回 [{ name, method, compressedSize, raw }]，raw 是压缩后的字节。
 */
function listZipEntries(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  let eocd = -1
  const start = Math.max(0, bytes.length - 65557)
  for (let i = bytes.length - 22; i >= start; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是有效的 xlsx（找不到 ZIP 结尾记录）')

  const count = view.getUint16(eocd + 10, true)
  let offset = view.getUint32(eocd + 16, true)
  const entries = []
  const decoder = new TextDecoder('utf-8')

  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) break
    const method = view.getUint16(offset + 10, true)
    const compressedSize = view.getUint32(offset + 20, true)
    const nameLen = view.getUint16(offset + 28, true)
    const extraLen = view.getUint16(offset + 30, true)
    const commentLen = view.getUint16(offset + 32, true)
    const localOffset = view.getUint32(offset + 42, true)
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen))

    const localNameLen = view.getUint16(localOffset + 26, true)
    const localExtraLen = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const raw = bytes.subarray(dataStart, dataStart + compressedSize)

    entries.push({ name, method, compressedSize, raw })
    offset += 46 + nameLen + extraLen + commentLen
  }

  return entries
}

/* ── engine/xlsx-xml.js ── */
/**
 * xlsx 的 XML 层：纯逻辑，Node 与浏览器共用。
 *
 * 拆出来的原因很实际：面板在浏览器里也要能导入/导出 xlsx，
 * 而 node:zlib 在那边不存在。所以这一层只碰字符串，
 * 压缩与解压由调用方注入（sheets.js 会在 Node 侧接 zlib）。
 */

/** XML 实体反转义。 */
function unescapeXml(text) {
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 取标签内所有 <t> 文本拼接（富文本会被拆成多个 run）。 */
function joinTextRuns(xml) {
  const parts = []
  const regex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
  let match = regex.exec(xml)
  while (match !== null) {
    parts.push(unescapeXml(match[1]))
    match = regex.exec(xml)
  }
  return parts.join('')
}

/** 解析 sharedStrings.xml。 */
function parseSharedStrings(xml) {
  if (!xml) return []
  const out = []
  const chunks = String(xml).split('<si>').slice(1)
  if (chunks.length === 0) {
    // 自闭合写法 <si/>
    const alt = String(xml).split(/<si\s*\/>/).slice(1)
    return alt.map(() => '')
  }
  for (const chunk of chunks) out.push(joinTextRuns(chunk))
  return out
}

/** 列号：A→1, AA→27。 */
function columnIndex(ref) {
  const letters = String(ref).replace(/[^A-Za-z]/g, '').toUpperCase()
  let index = 0
  for (const ch of letters) {
    index = index * 26 + (ch.charCodeAt(0) - 64)
  }
  return index
}

/** "B7" → { col: 2, row: 7 } */
function parseRef(ref) {
  const match = /^([A-Za-z]+)(\d+)$/.exec(String(ref).trim())
  if (match === null) return null
  return { col: columnIndex(match[1]), row: Number(match[2]) }
}

/** 列号数字转字母：1→A */
function columnLetter(index) {
  let n = index
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

/** 解析一张 sheet 的 XML，返回二维数组。 */
function parseSheet(xml, sharedStrings) {
  const rows = []
  const rowRegex = /<row[^>]*?(?:r="(\d+)")?[^>]*>([\s\S]*?)<\/row>/g
  let rowMatch = rowRegex.exec(xml)
  let fallbackRow = 0

  while (rowMatch !== null) {
    fallbackRow += 1
    const rowNumber = rowMatch[1] ? Number(rowMatch[1]) : fallbackRow
    const body = rowMatch[2]
    const cells = []
    const cellRegex = /<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cellMatch = cellRegex.exec(body)
    let fallbackCol = 0

    while (cellMatch !== null) {
      fallbackCol += 1
      const attrs = cellMatch[1] || ''
      const inner = cellMatch[2] || ''
      const refMatch = /r="([A-Za-z]+\d+)"/.exec(attrs)
      const typeMatch = /t="([^"]+)"/.exec(attrs)
      const type = typeMatch ? typeMatch[1] : 'n'
      const parsed = refMatch ? parseRef(refMatch[1]) : null
      const col = parsed ? parsed.col : fallbackCol

      let value = ''
      if (type === 's') {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner)
        const index = vMatch ? Number(vMatch[1]) : -1
        value = sharedStrings[index] ?? ''
      } else if (type === 'inlineStr') {
        value = joinTextRuns(inner)
      } else {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner)
        const raw = vMatch ? unescapeXml(vMatch[1]) : ''
        if (raw !== '' && type === 'n') {
          const n = Number(raw)
          value = Number.isFinite(n) ? n : raw
        } else {
          value = raw
        }
      }

      while (cells.length < col - 1) cells.push('')
      cells[col - 1] = value
      cellMatch = cellRegex.exec(body)
    }

    while (rows.length < rowNumber - 1) rows.push([])
    rows[rowNumber - 1] = cells
    rowMatch = rowRegex.exec(xml)
  }

  return rows
}

/** 由 workbook.xml + rels 算出「表名 → 内部路径」。 */
function parseWorkbookSheets(workbookXml, relsXml) {
  const relMap = new Map()
  if (relsXml) {
    const relRegex = /<Relationship([^>]*?)\/?>/g
    let match = relRegex.exec(relsXml)
    while (match !== null) {
      const idMatch = /Id="([^"]+)"/.exec(match[1])
      const targetMatch = /Target="([^"]+)"/.exec(match[1])
      if (idMatch && targetMatch) {
        let target = targetMatch[1]
        if (target.startsWith('/')) target = target.slice(1)
        else if (!target.startsWith('xl/')) target = `xl/${target}`
        relMap.set(idMatch[1], target.replace(/^xl\/xl\//, 'xl/'))
      }
      match = relRegex.exec(relsXml)
    }
  }

  const sheets = []
  if (workbookXml) {
    // 注意：必须要求 <sheet 后面跟空白，否则 <sheets> 也会被匹配，多出一张假表。
    const sheetRegex = /<sheet\s+([^>]*?)\/?>/g
    let match = sheetRegex.exec(workbookXml)
    let index = 0
    while (match !== null) {
      index += 1
      const nameMatch = /name="([^"]*)"/.exec(match[1])
      const ridMatch = /r:id="([^"]+)"/.exec(match[1])
      const name = nameMatch ? unescapeXml(nameMatch[1]) : `Sheet${index}`
      const target = ridMatch ? relMap.get(ridMatch[1]) : null
      sheets.push({ name, path: target || `xl/worksheets/sheet${index}.xml` })
      match = sheetRegex.exec(workbookXml)
    }
  }

  return sheets
}

/** 生成一张 sheet 的 XML。 */
function buildSheetXml(rows, options = {}) {
  const headerRows = options.headerRows === undefined ? 1 : options.headerRows
  const columnWidths = options.columnWidths || []
  const parts = []
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')
  parts.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">')

  if (columnWidths.length > 0) {
    parts.push('<cols>')
    columnWidths.forEach((width, index) => {
      parts.push(`<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`)
    })
    parts.push('</cols>')
  }

  parts.push('<sheetData>')
  rows.forEach((row, rowIndex) => {
    const r = rowIndex + 1
    const cells = []
    row.forEach((cell, colIndex) => {
      if (cell === null || cell === undefined || cell === '') return
      const ref = `${columnLetter(colIndex + 1)}${r}`
      const isHeader = r <= headerRows
      if (typeof cell === 'number' && Number.isFinite(cell)) {
        cells.push(`<c r="${ref}"${isHeader ? ' s="1"' : ' s="2"'}><v>${cell}</v></c>`)
      } else {
        cells.push(`<c r="${ref}" t="inlineStr"${isHeader ? ' s="1"' : ''}><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`)
      }
    })
    parts.push(`<row r="${r}">${cells.join('')}</row>`)
  })
  parts.push('</sheetData>')
  parts.push('</worksheet>')
  return parts.join('')
}

function buildStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
<fonts count="3">
<font><sz val="11"/><color theme="1"/><name val="等线"/><family val="2"/></font>
<font><b/><sz val="11"/><color theme="1"/><name val="等线"/><family val="2"/></font>
<font><sz val="11"/><color theme="1"/><name val="等线"/><family val="2"/></font>
</fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="2" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`
}

/** 生成 wb 级别的那几个 XML 文件。 */
function buildWorkbookParts(sheets) {
  const safeNames = sheets.map((sheet, index) => String(sheet.name || `Sheet${index + 1}`)
    .replace(/[[\]:*?/\\]/g, '_')
    .slice(0, 31))

  const parts = []
  parts.push({
    name: '[Content_Types].xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
</Types>`,
  })

  parts.push({
    name: '_rels/.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  })

  parts.push({
    name: 'xl/workbook.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
${safeNames.map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('\n')}
</sheets>
</workbook>`,
  })

  parts.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  })

  parts.push({ name: 'xl/styles.xml', data: buildStylesXml() })

  sheets.forEach((sheet, index) => {
    parts.push({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: buildSheetXml(sheet.rows, {
        headerRows: sheet.headerRows,
        columnWidths: sheet.columnWidths,
      }),
    })
  })

  return parts
}

/** 把 { name, rows } 转成 { header, rows: object[] }。 */
function tableToObject(sheet) {
  const rows = sheet.rows || []
  const header = (rows[0] || []).map((cell) => String(cell ?? '').trim())
  const objects = rows.slice(1)
    .filter((row) => row.some((cell) => String(cell ?? '').trim() !== ''))
    .map((row) => {
      const record = {}
      header.forEach((key, index) => {
        if (key === '') return
        record[key] = row[index] ?? ''
      })
      return record
    })
  return { header, rows: objects }
}

/* ── engine/xlsx-browser.js ── */
/**
 * 浏览器侧的 xlsx 读写：跟 Node 走同一套 ZIP 与 XML 逻辑，只把解压换成 DecompressionStream。
 *
 * 面板里点"导入表格"走这里；对话工具走 engine/xlsx.js。两条路的解析结果必须一致，
 * 所以两边都只调用 xlsx-xml.js，没有各自的解析实现。
 */



async function inflate(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持解压 xlsx（缺 DecompressionStream）')
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const buffer = await new Response(stream).arrayBuffer()
  return new Uint8Array(buffer)
}

async function entryText(entries, name) {
  const entry = entries.find((item) => item.name === name)
  if (!entry) return null
  const bytes = entry.method === 0 ? entry.raw : await inflate(entry.raw)
  return new TextDecoder('utf-8').decode(bytes)
}

/** 读 xlsx（浏览器）。参数是 ArrayBuffer 或 Uint8Array。 */
async function readXlsxBrowser(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const entries = listZipEntries(bytes)

  const sharedXml = await entryText(entries, 'xl/sharedStrings.xml')
  const sharedStrings = sharedXml ? parseSharedStrings(sharedXml) : []
  const workbookXml = await entryText(entries, 'xl/workbook.xml')
  const relsXml = await entryText(entries, 'xl/_rels/workbook.xml.rels')

  const declared = parseWorkbookSheets(workbookXml, relsXml)
  const sheets = []

  for (const [index, item] of declared.entries()) {
    const xml = (await entryText(entries, item.path))
      || (await entryText(entries, `xl/worksheets/sheet${index + 1}.xml`))
    if (!xml) continue
    sheets.push({ name: item.name, rows: parseSheet(xml, sharedStrings) })
  }

  if (sheets.length === 0) {
    const fallback = entries
      .filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name))
    for (const [index, entry] of fallback.entries()) {
      const bytesOfSheet = entry.method === 0 ? entry.raw : await inflate(entry.raw)
      const xml = new TextDecoder('utf-8').decode(bytesOfSheet)
      sheets.push({ name: `Sheet${index + 1}`, rows: parseSheet(xml, sharedStrings) })
    }
  }

  if (sheets.length === 0) throw new Error('xlsx 内没有工作表')
  return { sheets, sheetNames: sheets.map((sheet) => sheet.name) }
}

/** 写 xlsx（浏览器），返回 Uint8Array。 */
function writeXlsxBrowser(sheets) {
  return buildZip(buildWorkbookParts(sheets))
}

/**
 * 浏览器侧的同名导出：面板内联打包时用它顶替 xlsx.js（那边依赖 node:zlib）。
 * 写入是同步的，所以可以直接给 export.js 用。
 */
const writeXlsx = writeXlsxBrowser

/* ── engine/vat.js ── */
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


/** 换算不含税销售额。rate 为该笔业务对应的征收率/税率（减按 1% 时传 0.01）。 */
function fromTaxInclusive(amount, rate) {
  const r = num(rate)
  return round2(pos(amount) / (1 + r))
}

/** 由不含税额算含税额。 */
function toTaxInclusive(amount, rate) {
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
function smallScaleVat(items, opts = {}) {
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
function normalizeRate(rate, fallback = 0.01) {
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
function generalVat(outputs, inputs, opts = {}) {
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
function identityCheck(annualSales) {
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
function computeVat(input) {
  const taxpayer = input.taxpayer === 'general' ? 'general' : 'small'
  if (taxpayer === 'general') {
    return generalVat(input.outputs || [], input.inputs || [], {
      carryForward: input.carryForward,
      addDeductionRate: input.addDeductionRate,
    })
  }
  return smallScaleVat(input.items || [], { cycle: input.cycle, months: input.months })
}

/* ── engine/other-taxes.js ── */
/**
 * 附加税费、印花税、房产税、城镇土地使用税、土地增值税、消费税。
 *
 * 一条容易错到底的口径：**附加税费的计税依据是「实际缴纳的增值税＋消费税」，不是应纳增值税。**
 * 有即征即退、减免退税、留抵时两者不等。这里要求调用方把 actualVat / actualConsumption 传进来，
 * 不传就退化成应纳额并在 warn 里说明。
 */


/** 城建税：市区 7%、县城和镇 5%、其他 1%。 */
const SURCHARGE_LOCATIONS = {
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
function surcharges(input = {}, opts = {}) {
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
function stampDuty(items = [], opts = {}) {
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
function propertyTax(input = {}, opts = {}) {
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
function landUseTax(items = [], opts = {}) {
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
function landValueAddedTax(input = {}) {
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
function consumptionTax(items = []) {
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
function taxStructure(lines) {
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

/* ── engine/cit.js ── */
/**
 * 企业所得税：预缴、汇算调整链、小微判定。
 *
 * 最容易混的两个数：
 *   - 预缴表填的是「实际利润额」，不是「应纳税所得额」。
 *   - 限额类调整（招待费、广宣费、福利费、教育经费、捐赠）一律留到汇算，预缴不做。
 * 这两条不分开，预缴和汇算永远对不上，还会让人以为自己算错了。
 */


/** 小型微利企业门槛（"335"）。 */
const SMALL_MICRO = {
  taxableCeiling: 3000000,
  staffCeiling: 300,
  assetCeiling: 50000000,
}

/**
 * 小微判定。三个条件必须同时满足，且应纳税所得额是"超过一分钱全年不能享受"，不是分段。
 */
function smallMicroCheck(input = {}) {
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
function citPrepay(input = {}) {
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
function limitDeductions(input = {}, revenue = 0) {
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
function citAnnual(input = {}) {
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
function lossLedger(losses = [], currentYear, highTech = false) {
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

/* ── engine/iit.js ── */
/**
 * 个人所得税：工资累计预扣、年终奖临界点、劳务报酬、汇算、经营所得、专项附加扣除。
 *
 * 核心纪律：工资薪金必须用**累计数**，不能按月单独算。按月单独算会把税率档次用错，
 * 一年下来差几千到几万。这里所有函数都按累计口径，month 只用于定位期数。
 */


/** 专项附加扣除标准（2026 年度维持不变，国发〔2023〕13 号）。 */
const SPECIAL_DEDUCTIONS = {
  infant: { label: '3 岁以下婴幼儿照护', monthly: 2000, note: '每孩每月；父母各 50% 或一方 100%，一年内不得变更' },
  education: { label: '子女教育', monthly: 2000, note: '每孩每月；含学前教育至博士；分配方式同上' },
  continuing: { label: '继续教育（学历）', monthly: 400, note: '最长 48 个月；同一学历只能扣一次' },
  housingLoan: { label: '住房贷款利息', monthly: 1000, note: '首套，最长 240 个月；与住房租金不可同时享受' },
  housingRent: { label: '住房租金', monthly: 1500, note: '1,500／1,100／800 按城市规模；夫妻同城只能一方扣' },
  elderly: { label: '赡养老人', monthly: 3000, note: '独生 3,000；非独生分摊每人 ≤1,500；父母年满 60 周岁' },
}

/** 继续教育职业资格：取证当年一次性 3,600。 */
const CONTINUING_CERT = 3600
/** 大病医疗：医保目录内自付超 1.5 万部分，限额 8 万，只能汇算时扣。 */
const MEDICAL = { threshold: 15000, cap: 80000 }
/** 个人养老金：每年 12,000 限额。 */
const PENSION = { annual: 12000 }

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
function iitSalaryCumulative(input = {}) {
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
function iitBonus(input = {}) {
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
function iitLabor(input = {}) {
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
function iitAnnual(input = {}) {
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
function iitBusiness(input = {}) {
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
function specialDeductionTotal(items = {}) {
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

/* ── engine/reconcile.js ── */
/**
 * 三表勾稽与申报表差异穿透。
 *
 * 这一层不做判断，只做「把差异摆到桌面上」。每个差异都带：
 *   等式（怎么算出来的）、差额、常见成因清单、要什么资料才能落实、解释不了意味着什么。
 *
 * 依据：skills/tax-diagnosis/references/02_报表穿透与稽查指标.md 的七组差异。
 *
 * 一条纪律：**差异不等于问题。** 每一行都必须能写出一句解释；写不出来才去查。
 * 所以这里输出的不是"风险清单"，是"待解释清单"。
 */


/** 一组差异的标准结构。 */
function finding(input) {
  return {
    id: input.id,
    group: input.group,
    title: input.title,
    left: round2(input.left),
    leftLabel: input.leftLabel,
    right: round2(input.right),
    rightLabel: input.rightLabel,
    diff: round2(input.left - input.right),
    diffRate: input.right !== 0 ? round6((input.left - input.right) / Math.abs(input.right)) : null,
    equation: input.equation,
    severity: input.severity || 'info',
    causes: input.causes || [],
    needs: input.needs || [],
    ifUnexplained: input.ifUnexplained || '',
    citation: input.citation || '',
    resolved: false,
    explanation: '',
  }
}

/**
 * 三表内部平衡（资产负债表 / 利润表 / 现金流量表）。
 * input: { balance, income, cashflow }
 */
function statementInternal(input = {}) {
  const findings = []
  const b = input.balance || {}
  const i = input.income || {}
  const c = input.cashflow || {}

  // 1. 资产 = 负债 + 所有者权益
  if (b.totalAssets !== undefined && (b.totalLiabilities !== undefined || b.totalEquity !== undefined)) {
    const right = round2(num(b.totalLiabilities) + num(b.totalEquity))
    const diff = round2(num(b.totalAssets) - right)
    findings.push(finding({
      id: 'BAL-01',
      group: '表内平衡',
      title: '资产总计 = 负债和所有者权益总计',
      left: num(b.totalAssets), leftLabel: '资产总计',
      right, rightLabel: '负债合计 ＋ 所有者权益合计',
      equation: `${fmt(b.totalAssets)} − (${fmt(b.totalLiabilities)} + ${fmt(b.totalEquity)}) = ${fmt(diff)}`,
      severity: Math.abs(diff) > 0.01 ? 'high' : 'ok',
      causes: ['科目方向录错', '未结转损益', '报表取数区间不一致'],
      needs: ['科目余额表', '试算平衡表'],
      ifUnexplained: '报表本身不平，后面所有勾稽都没有意义，必须先平表。',
    }))
  }

  // 2. 利润表：营业利润 = 营业收入 − 营业成本 − 税金及附加 − 期间费用
  if (i.revenue !== undefined && i.operatingProfit !== undefined) {
    const expense = round2(num(i.cost) + num(i.taxSurcharge) + num(i.sellingExpense)
      + num(i.adminExpense) + num(i.financeExpense))
    const calc = round2(num(i.revenue) - expense + num(i.otherIncome) - num(i.otherExpense))
    const diff = round2(num(i.operatingProfit) - calc)
    findings.push(finding({
      id: 'INC-01',
      group: '表内平衡',
      title: '营业利润与成本费用倒轧一致',
      left: num(i.operatingProfit), leftLabel: '报表营业利润',
      right: calc, rightLabel: '收入 − 成本 − 税金及附加 − 期间费用 ± 其他',
      equation: `${fmt(i.operatingProfit)} − ${fmt(calc)} = ${fmt(diff)}`,
      severity: Math.abs(diff) > 100 ? 'high' : (Math.abs(diff) > 0.01 ? 'warn' : 'ok'),
      causes: ['其他收益/投资收益未纳入倒轧', '资产减值损失未计入', '公允价值变动损益未计入'],
      needs: ['利润表全表', '明细账'],
      ifUnexplained: '营业利润对不上，说明利润表口径与科目不一致，税额测算的基数就不可靠。',
    }))
  }

  // 3. 净利润 = 利润总额 − 所得税费用
  if (i.totalProfit !== undefined && i.netProfit !== undefined) {
    const diff = round2(num(i.totalProfit) - num(i.incomeTax) - num(i.netProfit))
    findings.push(finding({
      id: 'INC-02',
      group: '表内平衡',
      title: '净利润 = 利润总额 − 所得税费用',
      left: num(i.netProfit), leftLabel: '净利润',
      right: round2(num(i.totalProfit) - num(i.incomeTax)),
      rightLabel: '利润总额 − 所得税费用',
      equation: `${fmt(i.netProfit)} − (${fmt(i.totalProfit)} − ${fmt(i.incomeTax)}) = ${fmt(diff)}`,
      severity: Math.abs(diff) > 0.01 ? 'warn' : 'ok',
      causes: ['所得税费用含递延部分，与当期应交不同属正常'],
      needs: ['所得税费用明细（当期/递延）'],
      ifUnexplained: '若差异来自递延所得税，属正常；否则是结转错误。',
    }))
  }

  // 4. 现金流量表：期末现金 = 期初 + 净增加额
  if (c.endingCash !== undefined && c.beginningCash !== undefined) {
    const calc = round2(num(c.beginningCash) + num(c.netIncrease))
    const diff = round2(num(c.endingCash) - calc)
    findings.push(finding({
      id: 'CASH-01',
      group: '表内平衡',
      title: '期末现金 = 期初现金 ＋ 现金净增加额',
      left: num(c.endingCash), leftLabel: '期末现金及现金等价物',
      right: calc, rightLabel: '期初 ＋ 净增加额',
      equation: `${fmt(c.endingCash)} − ${fmt(calc)} = ${fmt(diff)}`,
      severity: Math.abs(diff) > 0.01 ? 'high' : 'ok',
      causes: ['汇率变动影响未计入', '现金等价物口径不一致'],
      needs: ['现金流量表全表'],
      ifUnexplained: '现金流量表不平，资金流分析就无法做。',
    }))
  }

  return findings
}

/**
 * 跨表勾稽：报表与申报表之间的七组差异。
 * input: {
 *   income: { revenue },
 *   vat: { declaredSales, outputTax, inputTax, unInvoicedSales },
 *   cit: { declaredRevenue },
 *   payroll: { totalWage, iitHeadcount, socialHeadcount, iitWage },
 *   inventory: { beginning, ending, inputPurchase },
 *   bank: { totalInflow },
 *   property: { originalValue, taxOriginalValue },
 * }
 */
function crossStatement(input = {}) {
  const findings = []
  const income = input.income || {}
  const vat = input.vat || {}
  const payroll = input.payroll || {}
  const inventory = input.inventory || {}
  const property = input.property || {}

  // ① 利润表收入 vs 增值税销售额
  if (income.revenue !== undefined && vat.declaredSales !== undefined) {
    const diff = round2(num(income.revenue) - num(vat.declaredSales))
    findings.push(finding({
      id: 'X-01',
      group: '跨表勾稽',
      title: '利润表营业收入 vs 增值税申报销售额',
      left: num(income.revenue), leftLabel: '利润表营业收入',
      right: num(vat.declaredSales), rightLabel: '增值税申报销售额',
      equation: `${fmt(income.revenue)} − ${fmt(vat.declaredSales)} = ${fmt(diff)}`,
      severity: Math.abs(diff) > Math.max(10000, Math.abs(num(income.revenue)) * 0.05) ? 'high' : 'info',
      causes: [
        '有免税收入（增值税不申报，所得税申报）',
        '有未开票但已申报的收入',
        '有视同销售未计增值税',
        '有预收款已开票但会计未确认收入（方向相反）',
        '有处置固定资产、价外费用（增值税口径大于会计）',
      ],
      needs: ['收入明细账', '开票台账', '合同与发货记录', '免税备案资料'],
      ifUnexplained: diff > 0
        ? '会计收入大于申报销售额且解释不了 → 少报销售额。'
        : '申报销售额大于会计收入且解释不了 → 账外收入或提前开票。',
    }))
  }

  // ② 工资总额 vs 个税申报工资
  if (payroll.totalWage !== undefined && payroll.iitWage !== undefined) {
    const diff = round2(num(payroll.totalWage) - num(payroll.iitWage))
    findings.push(finding({
      id: 'X-02',
      group: '跨表勾稽',
      title: '工资总额 vs 个税申报工资',
      left: num(payroll.totalWage), leftLabel: '账面工资总额',
      right: num(payroll.iitWage), rightLabel: '个税申报工资薪金',
      equation: `${fmt(payroll.totalWage)} − ${fmt(payroll.iitWage)} = ${fmt(diff)}`,
      severity: diff > Math.max(10000, Math.abs(num(payroll.totalWage)) * 0.03) ? 'high' : 'info',
      causes: ['劳务派遣用工（不在本单位个税申报）', '非全日制/实习生', '离职补偿金', '劳务外包'],
      needs: ['工资表', '劳务派遣合同与结算单', '社保缴费明细'],
      ifUnexplained: '账面工资大于申报工资且解释不了 → 虚列人工，可套成本少缴企业所得税。',
      citation: '《企业所得税法》第八条；国税发〔2005〕43 号',
    }))
  }

  // ③ 个税申报人数 vs 社保缴纳人数
  if (payroll.iitHeadcount !== undefined && payroll.socialHeadcount !== undefined) {
    const diff = round2(num(payroll.iitHeadcount) - num(payroll.socialHeadcount))
    findings.push(finding({
      id: 'X-03',
      group: '跨表勾稽',
      title: '个税申报人数 vs 社保缴纳人数',
      left: num(payroll.iitHeadcount), leftLabel: '个税申报人数',
      right: num(payroll.socialHeadcount), rightLabel: '社保缴纳人数',
      equation: `${fmt(payroll.iitHeadcount, 0)} − ${fmt(payroll.socialHeadcount, 0)} = ${fmt(diff, 0)}`,
      severity: diff < 0 ? 'high' : (diff > 0 ? 'warn' : 'ok'),
      causes: ['退休返聘（不缴社保）', '实习生', '劳务外包', '未参保或选择性参保'],
      needs: ['花名册', '劳动合同', '社保缴费明细', '退休返聘协议'],
      ifUnexplained: diff < 0 ? '申报个税人数少于社保人数 → 有工资未申报个税。' : '申报多于社保 → 可能未参保，属社保稽核范围。',
    }))
  }

  // ④ 存货增加 vs 进项
  if (inventory.ending !== undefined && inventory.beginning !== undefined && vat.inputTax !== undefined) {
    const increase = round2(num(inventory.ending) - num(inventory.beginning))
    const impliedInput = round2(pos(inventory.inputPurchase) * 0.13)
    const diff = round2(impliedInput - num(vat.inputTax))
    findings.push(finding({
      id: 'X-04',
      group: '跨表勾稽',
      title: '存货变动 vs 进项税额',
      left: impliedInput, leftLabel: '按存货增加推算的进项（13% 估算）',
      right: num(vat.inputTax), rightLabel: '申报进项税额',
      equation: `存货增加 ${fmt(increase)} × 13% ≈ ${fmt(impliedInput)}；申报进项 ${fmt(vat.inputTax)}；差 ${fmt(diff)}`,
      severity: increase > 0 && diff > Math.max(50000, Math.abs(impliedInput) * 0.2) ? 'warn' : 'info',
      causes: ['暂估入库未取得发票', '委托加工', '农产品收购（9% 或计算抵扣）', '税率结构不是 13%'],
      needs: ['存货明细账', '采购台账', '暂估入库清单', '农产品收购凭证'],
      ifUnexplained: '存货增加而进项很小且解释不了 → 无票采购、账外经营。',
    }))
  }

  // ⑤ 银行流水 vs 申报收入
  if (input.bank && num(input.bank.totalInflow) > 0 && vat.declaredSales !== undefined) {
    const diff = round2(num(input.bank.totalInflow) - num(vat.declaredSales))
    findings.push(finding({
      id: 'X-05',
      group: '跨表勾稽',
      title: '银行流水 vs 申报收入',
      left: num(input.bank.totalInflow), leftLabel: '对公账户流入合计',
      right: num(vat.declaredSales), rightLabel: '申报销售额',
      equation: `${fmt(input.bank.totalInflow)} − ${fmt(vat.declaredSales)} = ${fmt(diff)}`,
      severity: diff > Math.max(100000, Math.abs(num(vat.declaredSales)) * 0.1) ? 'high' : 'info',
      causes: ['有借款、往来款、股东投入', '有承兑贴现、内部划转', '含税与不含税口径差异（差 13%）'],
      needs: ['银行对账单', '往来款明细', '借款合同', '股东出资凭证'],
      ifUnexplained: '流水大于申报收入且解释不了 → 隐匿收入。银税互动下这一条权重最高。',
      citation: '国税发〔2005〕43 号（资金流分析法）；金税四期指标',
    }))
  }

  // ⑥ 房产原值 vs 房产税计税原值
  if (property.originalValue !== undefined && property.taxOriginalValue !== undefined) {
    const book = num(property.originalValue)
    const taxBase = num(property.taxOriginalValue)
    const diff = round2(book - taxBase)
    // 房产税从价计征按原值减除 10%—30% 后的余值计税（各地比例不同，常用 30%）。
    // "计税原值"栏很多人填的是扣除后的余值；此时 book−taxBase ≈ book×30%，
    // 是正常的口径差异，不是少缴。只有差额明显超出合理扣除区间才判高危。
    const maxDeduct = round2(book * 0.32)
    const minDeduct = round2(book * 0.08)
    const looksLikeNetOfDeduction = diff >= minDeduct && diff <= maxDeduct
    findings.push(finding({
      id: 'X-06',
      group: '跨表勾稽',
      title: '房产原值 vs 房产税计税原值',
      left: book, leftLabel: '账面房产原值',
      right: taxBase, rightLabel: '房产税计税原值/余值',
      equation: `${fmt(book)} − ${fmt(taxBase)} = ${fmt(diff)}`,
      // 落在扣除区间内也只降到"关注"、留在待解释清单里，不直接判通过：
      // 用户实际用的扣除比例可能不是 30%，需要本人确认这一栏填的是原值还是余值。
      severity: looksLikeNetOfDeduction ? 'warn' : (diff > 0 ? 'high' : 'ok'),
      causes: looksLikeNetOfDeduction
        ? ['该差额可能是按 30% 扣除后的计税余值（正常口径差异）']
        : ['在建工程未转固', '地价未计入计税原值', '免租期处理', '附属设备未计入'],
      needs: ['固定资产明细账', '房产证', '土地出让合同', '在建工程台账'],
      ifUnexplained: looksLikeNetOfDeduction
        ? '若这一栏填的确实是扣除 30% 后的余值，本项通过；若填的是原值却少了 30%，才需要解释。'
        : '账面原值大于计税原值且解释不了 → 少缴房产税。',
    }))
  }

  // ⑦ 未开票收入长期为零
  if (vat.unInvoicedSales !== undefined && vat.declaredSales !== undefined && num(vat.declaredSales) > 0) {
    const unInvoiced = num(vat.unInvoicedSales)
    findings.push(finding({
      id: 'X-07',
      group: '跨表勾稽',
      title: '未开票收入是否合理',
      left: unInvoiced, leftLabel: '申报未开票收入',
      right: num(vat.declaredSales), rightLabel: '申报销售额',
      equation: `未开票收入占比 = ${fmt(unInvoiced)} ÷ ${fmt(vat.declaredSales)}`,
      severity: unInvoiced === 0 && num(vat.declaredSales) > 1000000 ? 'warn' : 'ok',
      causes: ['客户全是个人，确实不要票', '走平台代收，平台开票', '有未申报收入'],
      needs: ['客户结构说明', '平台结算单', '收款记录'],
      ifUnexplained: '未开票收入长期为零而客户多为企业 → 可疑，因为企业客户几乎都要票。',
    }))
  }

  return findings
}

/** 关键财务比率与税负指标。 */
function ratios(input = {}) {
  const i = input.income || {}
  const b = input.balance || {}
  const vat = input.vat || {}
  const cit = input.cit || {}

  const revenue = num(i.revenue)
  const rows = []

  const add = (name, value, note, benchmark) => {
    rows.push({ name, value: value === null ? null : round6(value), note, benchmark: benchmark || '' })
  }

  if (revenue > 0) {
    add('增值税税负率', vat.payable !== undefined ? num(vat.payable) / revenue : null,
      '应纳增值税 ÷ 营业收入（用不含税收入更准）', '低于行业下限且连续 6 个月＝异常')
    add('所得税贡献率', cit.payable !== undefined ? num(cit.payable) / revenue : null,
      '应纳企业所得税 ÷ 营业收入', '长期接近零＝异常')
    add('毛利率', num(i.cost) > 0 ? (revenue - num(i.cost)) / revenue : null,
      '(营业收入 − 营业成本) ÷ 营业收入', '大幅波动且无法解释＝异常')
    add('净利率', num(i.netProfit) !== 0 ? num(i.netProfit) / revenue : null,
      '净利润 ÷ 营业收入', '')
    add('期间费用率', (num(i.sellingExpense) + num(i.adminExpense) + num(i.financeExpense)) / revenue,
      '(销售＋管理＋财务费用) ÷ 营业收入', '')
  }

  if (num(b.totalAssets) > 0) {
    add('资产负债率', num(b.totalLiabilities) / num(b.totalAssets),
      '负债合计 ÷ 资产合计', '注意：这是偿债能力，不是税务指标，别写进税务清单')
    add('存货周转率', num(i.cost) > 0 && num(b.inventory) > 0 ? num(i.cost) / num(b.inventory) : null,
      '营业成本 ÷ 存货', '与收入增长背离＝异常')
  }

  return rows
}

/**
 * 七组差异的"必须能解释"清单，供报告与面板直接渲染。
 */
function explainChecklist(findings) {
  return findings.map((item) => ({
    id: item.id,
    title: item.title,
    equation: item.equation,
    diff: item.diff,
    severity: item.severity,
    question: item.diff === 0
      ? '无差异，无需解释'
      : `差 ${fmt(Math.abs(item.diff))} 元（${item.diff > 0 ? '左大' : '右大'}），写一句解释：`,
    hints: item.causes,
    needs: item.needs,
    ifUnexplained: item.ifUnexplained,
  }))
}

/** 汇总：通过 / 差异 / 高危。 */
function summarize(findings) {
  const high = findings.filter((f) => f.severity === 'high')
  const warn = findings.filter((f) => f.severity === 'warn')
  // info（提示性、无需解释）和 ok（通过）都算"非差异项"，保证 passed+warmed+high=total。
  const ok = findings.filter((f) => f.severity === 'ok' || f.severity === 'info')
  // 影响额只统计真正的差异（高危 + 关注），标"通过"的项差额不能算进来——
  // 通过项代表的是"已经对上"，把它计入影响额会夸大风险敞口。
  const affected = round2([...high, ...warn].reduce((sum, f) => sum + Math.abs(f.diff), 0))
  return {
    total: findings.length,
    passed: ok.length,
    warned: warn.length,
    high: high.length,
    affectedAmount: affected,
    level: high.length > 0 ? 'high' : (warn.length > 0 ? 'warn' : 'ok'),
  }
}

/* ── engine/index.js ── */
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
function computeAll(profile = {}) {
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
function resolveHalveEligibility(profile, identity, citInput) {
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
function quickTaxTable(profile = {}) {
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

/* ── engine/carryforward.js ── */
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


/** 把 "2026-Q4" / "2026-11" / "2026" 解析成年份。拿不准返回 null，不猜。 */
function periodYear(period) {
  if (!period) return null
  const text = String(period).trim()
  const match = /(20\d{2})/.exec(text)
  if (match === null) return null
  return Number(match[1])
}

/** 判断两个期间是否同一自然年度。任一解析不出年份，视为"不确定"返回 null。 */
function sameYear(periodA, periodB) {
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
function extractCarryForward(result) {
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
function applyCarryForward(profile, carry, nextPeriod) {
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
function rollForward(profile, result, nextPeriod) {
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
function rollForwardFresh(profile, result, nextPeriodLabel) {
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
function nextPeriod(period) {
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

/* ── engine/sanity.js ── */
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


/**
 * 检查一次测算结果，返回要追加的警告（字符串数组）。
 * 传入 profile 原始输入 + computeAll 的结果。
 */
function sanityCheck(profile, result) {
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
function applySanityCheck(profile, result) {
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

/* ── engine/render.js ── */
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


/* ────────────────────────── 测算底稿 ────────────────────────── */

function renderWorksheet(result) {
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

function renderReport(result) {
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
function renderBrief(result) {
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

/* ── engine/export.js ── */
/**
 * 表格导出：把测算结果写成 xlsx（多 sheet）或 CSV。
 *
 * 底稿的 sheet 划分对应会计实际填表的顺序：
 *   1 封面  2 税额表  3 增值税明细  4 勾稽差异  5 风险体检  6 依据索引
 */



/**
 * 税额表里要显示哪些行：
 *   过程行（销项/进项/加计抵减）保留——会计要看；
 *   纯过渡行（应纳税所得额，金额全为零）不显示——容易被当成税额。
 */
function displayLines(result) {
  return result.lines.filter((line) => !(
    line.component !== true
    && line.gross === 0
    && line.relief === 0
    && line.payable === 0
    && /应纳税所得额/.test(line.item)
  ))
}

/** 把结果整理成若干张 sheet 的行数据。 */
function buildWorkbookSheets(result) {
  const sheets = []
  const m = result.meta

  sheets.push({
    name: '封面',
    headerRows: 1,
    columnWidths: [22, 42],
    rows: [
      ['项', '内容'],
      ['测算对象', m.companyName],
      ['纳税人身份', result.identity.taxpayer === 'general' ? '一般纳税人' : '小规模纳税人'],
      ['申报期', result.identity.cycle === 'month' ? '按月' : '按季'],
      ['所属期间', m.period || '—'],
      ['编制人', m.preparer || '—'],
      ['编制日期', result.generatedAt.slice(0, 10)],
      ['政策截止日', result.policyAsOf],
      ['本期应纳税费合计', result.totals.payable],
      ['底稿性质', '技术性测算，非鉴证意见、非审计报告'],
    ],
  })

  sheets.push({
    name: '税额表',
    headerRows: 1,
    columnWidths: [16, 34, 18, 18, 16, 14, 16],
    rows: [
      ['税种', '项目', '计税依据', '税率/征收率', '法定税额', '减免', '实缴'],
      ...displayLines(result).map((line) => [
        line.component === true ? `${line.tax}（过程）` : line.tax,
        line.item,
        round2(line.basis),
        line.rateNote || (line.rate !== null ? pct(line.rate) : ''),
        round2(line.gross),
        round2(line.relief),
        round2(line.payable),
      ]),
      ['合计', '', '', '', round2(result.totals.gross), round2(result.totals.relief), round2(result.totals.payable)],
    ],
  })

  const vatRows = [['税种', '项目', '计税依据', '税额']]
  if (result.vat.taxpayer === 'general') {
    vatRows.push(['销项', '不含税销售额合计', round2(result.vat.outputNet), ''])
    for (const row of result.vat.outRows) {
      vatRows.push(['销项', row.name, round2(row.net), round2(row.tax)])
    }
    for (const row of result.vat.inRows) {
      vatRows.push(['进项', row.name, round2(row.net), round2(row.deductible)])
    }
    vatRows.push(['留抵', '期初留抵', '', round2(result.vat.carryForwardIn)])
    vatRows.push(['留抵', '期末留抵', '', round2(result.vat.carryForwardOut)])
    vatRows.push(['应纳', '本期应纳增值税', round2(result.vat.outputNet), round2(result.vat.payable)])
  } else {
    vatRows.push(['小规模', `申报期 ${result.vat.cycle === 'month' ? '按月' : '按季'}`, '起征点', round2(result.vat.threshold)])
    vatRows.push(['小规模', '本期销售额', '', round2(result.vat.totalNet)])
    vatRows.push(['小规模', result.vat.overThreshold ? '已超起征点，全额计税' : '未超起征点，免征', '', round2(result.vat.payable)])
    for (const line of result.vat.lines) {
      vatRows.push(['明细', line.item, round2(line.basis), round2(line.payable)])
    }
  }
  sheets.push({ name: '增值税明细', headerRows: 1, columnWidths: [14, 36, 18, 16], rows: vatRows })

  const findings = result.reconciliation.findings
  sheets.push({
    name: '勾稽差异',
    headerRows: 1,
    columnWidths: [12, 36, 46, 16, 10],
    rows: [
      ['编号', '差异项', '等式', '差额', '等级'],
      ...findings.map((item) => [
        item.id,
        item.title,
        item.equation,
        round2(item.diff),
        item.severity === 'high' ? '高' : (item.severity === 'warn' ? '中' : '通过'),
      ]),
    ],
  })

  sheets.push({
    name: '风险体检',
    headerRows: 1,
    columnWidths: [10, 16, 40, 12, 50],
    rows: [
      ['编号', '维度', '检查项', '状态', '说明'],
      ...result.checklist.map((row) => [
        row.id,
        row.dimension,
        row.item,
        row.status === 'high' ? '红灯' : (row.status === 'warn' ? '黄灯' : (row.status === 'ok' ? '绿灯' : '未判定')),
        row.note || '',
      ]),
    ],
  })

  // 依据索引：按文号聚合，避免同一文号在税种行里反复出现、注解重复。
  // 一个文号只列一行，注明它支持哪些税种/项目。
  const citeMap = new Map()
  for (const line of result.lines) {
    for (const cite of line.citations || []) {
      if (!citeMap.has(cite)) citeMap.set(cite, { taxes: new Set(), notes: new Set() })
      const entry = citeMap.get(cite)
      entry.taxes.add(`${line.tax}·${line.item}`)
      for (const note of (line.warn || [])) entry.notes.add(note)
    }
  }
  const citeRows = [['依据文号', '适用税种/项目', '备注']]
  for (const [cite, entry] of citeMap) {
    citeRows.push([cite, [...entry.taxes].join('；'), [...entry.notes].join(' / ')])
  }
  sheets.push({ name: '依据索引', headerRows: 1, columnWidths: [70, 50, 50], rows: citeRows })

  return sheets
}

/** 导出 xlsx 的字节。 */
function exportWorkbook(result) {
  return writeXlsx(buildWorkbookSheets(result))
}

/** 导出税额表 CSV（带 BOM，Excel 直接打开不乱码）。 */
function exportTaxCsv(result) {
  const header = ['税种', '项目', '计税依据', '税率/征收率', '法定税额', '减免', '实缴']
  const rows = displayLines(result).map((line) => [
    line.component === true ? `${line.tax}（过程）` : line.tax,
    line.item,
    round2(line.basis),
    line.rateNote || (line.rate !== null ? pct(line.rate) : ''),
    round2(line.gross),
    round2(line.relief),
    round2(line.payable),
  ])
  rows.push(['合计', '', '', '', round2(result.totals.gross), round2(result.totals.relief), round2(result.totals.payable)])

  const lines = [header, ...rows].map((row) => row.map(csvCell).join(','))
  return '\uFEFF' + lines.join('\r\n')
}

function csvCell(value) {
  const text = String(value ?? '')
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

/* ── engine/import.js ── */
/**
 * 表格导入：把 xlsx / csv 的文件读成工作台能吃的 profile 片段。
 *
 * 设计原则：**不猜。** 列名对不上就原样报出"我没认出来"，让人手工映射，
 * 不许把"营业收入"塞进"营业成本"里然后算出一个好看的数。
 *
 * 三张常用模板的列名在这里集中定义，面板的"下载模板"与这里的解析共用同一份。
 */


/** 三张模板的列定义。面板下载模板时也读这份。 */
const TEMPLATES = {
  revenue: {
    title: '收入明细表',
    sheetName: '收入明细',
    columns: [
      { key: '项目名称', label: '项目名称', width: 28, sample: '技术服务收入' },
      { key: '金额', label: '金额（元）', width: 16, sample: 400000 },
      { key: '是否含税', label: '是否含税（是/否）', width: 16, sample: '否' },
      { key: '征收率', label: '征收率/税率', width: 14, sample: '1%' },
      { key: '是否专票', label: '是否开专票（是/否）', width: 18, sample: '否' },
      { key: '业务类别', label: '业务类别', width: 18, sample: '现代服务' },
    ],
  },
  input: {
    title: '进项明细表',
    sheetName: '进项明细',
    columns: [
      { key: '项目名称', label: '项目名称', width: 28, sample: '原材料采购' },
      { key: '金额', label: '金额（不含税，元）', width: 20, sample: 600000 },
      { key: '税率', label: '税率', width: 12, sample: '13%' },
      { key: '不得抵扣金额', label: '不得抵扣金额（元）', width: 20, sample: 0 },
      { key: '原因', label: '不得抵扣原因', width: 24, sample: '用于集体福利' },
    ],
  },
  stamp: {
    title: '合同台账',
    sheetName: '合同台账',
    columns: [
      { key: '税目', label: '税目', width: 22, sample: 'sale' },
      { key: '合同金额', label: '合同金额（元）', width: 18, sample: 1130000 },
      { key: '是否分列增值税', label: '是否分列增值税（是/否）', width: 22, sample: '是' },
      { key: '增值税额', label: '列明的增值税额（元）', width: 22, sample: 130000 },
    ],
  },
  balance: {
    title: '资产负债表',
    sheetName: '资产负债表',
    columns: [
      { key: '项目', label: '项目', width: 28, sample: '资产总计' },
      { key: '期末余额', label: '期末余额（元）', width: 20, sample: 10000000 },
    ],
  },
  income: {
    title: '利润表',
    sheetName: '利润表',
    columns: [
      { key: '项目', label: '项目', width: 28, sample: '营业收入' },
      { key: '本期金额', label: '本期金额（元）', width: 20, sample: 5000000 },
    ],
  },
}

/** 三表项目名 → 内部字段。允许同义写法，别名越多越好用。 */
const BALANCE_MAP = {
  '资产总计': 'totalAssets', '资产合计': 'totalAssets', '资产总额': 'totalAssets',
  '负债合计': 'totalLiabilities', '负债总计': 'totalLiabilities', '负债总额': 'totalLiabilities',
  '所有者权益合计': 'totalEquity', '所有者权益总计': 'totalEquity', '股东权益合计': 'totalEquity',
  '存货': 'inventory', '存货净额': 'inventory',
}

const INCOME_MAP = {
  '营业收入': 'revenue', '营业总收入': 'revenue', '主营业务收入': 'revenue', '收入合计': 'revenue',
  '营业成本': 'cost', '营业总成本': 'cost', '主营业务成本': 'cost',
  '税金及附加': 'taxSurcharge', '营业税金及附加': 'taxSurcharge',
  '销售费用': 'sellingExpense', '管理费用': 'adminExpense', '财务费用': 'financeExpense',
  '投资收益': 'investmentIncome', '其他收益': 'otherIncome',
  '营业利润': 'operatingProfit', '利润总额': 'totalProfit',
  '所得税费用': 'incomeTax', '净利润': 'netProfit',
}

const CASHFLOW_MAP = {
  '期初现金及现金等价物余额': 'beginningCash', '期初现金余额': 'beginningCash',
  '期末现金及现金等价物余额': 'endingCash', '期末现金余额': 'endingCash',
  '现金及现金等价物净增加额': 'netIncrease', '现金净增加额': 'netIncrease',
}

/** 把"是/否/含税/专票"这类文本归一成布尔。 */
function toBool(value) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  const text = String(value ?? '').trim().toLowerCase()
  if (text === '') return false
  return ['是', 'y', 'yes', 'true', '1', '含税', '专票', '有', '√', '✓'].some((word) => text === word || text.startsWith(word))
}

/** 列名模糊匹配：忽略空格、括号内容、全半角差异。 */
function normalizeHeader(text) {
  return String(text ?? '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\s\u3000:：*]/g, '')
    .replace(/元$/, '')
}

/** 科目名专用归一化：在 normalizeHeader 基础上再剥掉"合计/本期数"等尾部修饰。 */
function normalizeSubject(text) {
  return normalizeHeader(text).replace(/(合计|总计|总额|本期数|本期|期末数|期末|年初数|年初|上期|数)$/g, '')
}

/**
 * 科目名 → 内部字段，带模糊：先精确，再去后缀精确，再双向包含。
 * 财务软件导出的科目名常带"其中:"/"—"前缀或"本期数"后缀，死板的精确匹配会漏。
 */
function matchField(item, map) {
  const key = normalizeSubject(item)
  if (!key) return null
  if (map[key]) return map[key]
  // 双向包含：map 的键是"营业收入"，item 是"营业收入本期数"→ 命中
  for (const [name, field] of Object.entries(map)) {
    const nk = normalizeSubject(name)
    if (nk.length >= 2 && (key.includes(nk) || nk.includes(key))) return field
  }
  return null
}

/**
 * 按表头与前几行内容猜表类型：表名不规范时的兜底。
 * 返回 'revenue'|'input'|'stamp'|'balance'|'income'|'cashflow'|null
 */
function detectTableType(table) {
  const header = (table.header || []).map(normalizeHeader).join(' ')
  // rows 可能是 object[]（tableToObject 后）或 string[][]，两种都取到单元格值
  const sample = (table.rows || []).slice(0, 8).map((row) =>
    (row && typeof row === 'object' && !Array.isArray(row) ? Object.values(row) : row)
  ).flat().map((cell) => normalizeHeader(cell)).join(' ')
  const all = `${header} ${sample}`
  const has = (...words) => words.some((word) => all.includes(normalizeHeader(word)))

  // 三表先判：它们的首列是科目名，特征词明确
  if (has('资产总计', '负债合计', '所有者权益', '资产合计', '试算平衡')) return 'balance'
  if (has('营业利润', '利润总额', '净利润', '营业成本')) return 'income'
  if (has('现金及现金等价物', '现金净增加额', '现金流量')) return 'cashflow'
  // 明细表
  if (has('不得抵扣', '进项税额', '采购')) return 'input'
  if (has('合同金额', '印花税', '税目')) return 'stamp'
  if (has('征收率', '含税', '专票', '开票金额')) return 'revenue'
  // 收入表最宽松：有"项目名称+金额"或表头含"金额/销售额"
  if (has('项目名称', '销售额', '收入')) return 'revenue'
  return null
}

/**
 * 找到表头行里对应的列索引。
 * 接受多个候选写法（同义列名），先精确、再包含，最后再看是否有一方包含另一方。
 */
function findColumn(header, ...keys) {
  const targets = keys.map(normalizeHeader).filter((key) => key !== '')

  for (const target of targets) {
    const exact = header.findIndex((cell) => normalizeHeader(cell) === target)
    if (exact >= 0) return exact
  }
  for (const target of targets) {
    const partial = header.findIndex((cell) => {
      const text = normalizeHeader(cell)
      return text !== '' && text.includes(target)
    })
    if (partial >= 0) return partial
  }
  for (const target of targets) {
    const reverse = header.findIndex((cell) => {
      const text = normalizeHeader(cell)
      return text !== '' && target.includes(text) && text.length >= 2
    })
    if (reverse >= 0) return reverse
  }
  return -1
}

/**
 * 解析收入明细。
 * table: { header: string[], rows: object[] }（来自 xlsx.readTable 或 csv）
 */
function parseRevenueTable(table) {
  const header = table.header || []
  const cols = {
    name: findColumn(header, '项目名称', '名称', '项目', '收入项目'),
    amount: findColumn(header, '金额', '收入金额', '开票金额', '金额元'),
    inclusive: findColumn(header, '是否含税', '含税'),
    rate: findColumn(header, '征收率', '税率', '征收率税率'),
    special: findColumn(header, '是否专票', '是否开专票', '专票'),
    category: findColumn(header, '业务类别', '类别', '业务类型'),
  }
  const missing = []
  if (cols.name < 0) missing.push('项目名称')
  if (cols.amount < 0) missing.push('金额')

  const items = (table.rows || []).map((row, index) => {
    const keys = header
    const pick = (colIndex) => (colIndex >= 0 ? row[keys[colIndex]] : '')
    const rateRaw = pick(cols.rate)
    return {
      name: String(pick(cols.name) || `第 ${index + 1} 行`).trim(),
      amount: pos(pick(cols.amount)),
      inclusive: toBool(pick(cols.inclusive)),
      rate: rateRaw === '' || rateRaw === 0 ? '1%' : String(rateRaw),
      specialInvoice: toBool(pick(cols.special)),
      category: String(pick(cols.category) || '').trim(),
    }
  }).filter((item) => item.amount > 0)

  return {
    items,
    missing,
    warnings: missing.length > 0
      ? [`收入表缺少必需列：${missing.join('、')}。请按模板补齐，或手工映射列。`]
      : [],
  }
}

/** 解析进项明细。 */
function parseInputTable(table) {
  const header = table.header || []
  const cols = {
    name: findColumn(header, '项目名称'),
    amount: findColumn(header, '金额'),
    rate: findColumn(header, '税率'),
    blocked: findColumn(header, '不得抵扣'),
    reason: findColumn(header, '原因'),
  }
  const missing = []
  if (cols.amount < 0) missing.push('金额')

  const inputs = (table.rows || []).map((row, index) => {
    const pick = (colIndex) => (colIndex >= 0 ? row[header[colIndex]] : '')
    return {
      name: String(pick(cols.name) || `第 ${index + 1} 行`).trim(),
      net: pos(pick(cols.amount)),
      rate: pick(cols.rate) === '' ? '13%' : String(pick(cols.rate)),
      nonDeductible: pos(pick(cols.blocked)),
      reason: String(pick(cols.reason) || '').trim(),
    }
  }).filter((row) => row.net > 0)

  return { inputs, missing, warnings: missing.length > 0 ? [`进项表缺少必需列：${missing.join('、')}`] : [] }
}

/** 解析合同台账。 */
function parseStampTable(table) {
  const header = table.header || []
  const cols = {
    kind: findColumn(header, '税目'),
    amount: findColumn(header, '合同金额'),
    separated: findColumn(header, '是否分列增值税'),
    vat: findColumn(header, '增值税额'),
  }
  const stamps = (table.rows || []).map((row) => {
    const pick = (colIndex) => (colIndex >= 0 ? row[header[colIndex]] : '')
    return {
      kind: String(pick(cols.kind) || '').trim(),
      amount: pos(pick(cols.amount)),
      vatSeparated: toBool(pick(cols.separated)),
      vatAmount: pos(pick(cols.vat)),
    }
  }).filter((row) => row.amount > 0)

  return { stamps, missing: cols.kind < 0 ? ['税目'] : [], warnings: [] }
}

/**
 * 找金额列：财务软件导出的三表常见"行次/项目/期末余额/年初余额"结构，
 * 或者"项目/本期金额/上期金额"。这里按优先级挑一个最像"当前期金额"的列：
 *   期末余额 > 期末 > 本期金额 > 本期 > 金额 > 第一个纯数值列
 * 找不到就返回 -1，由调用方报"没认出来"。
 */
function findValueColumn(header) {
  const order = ['期末余额', '期末', '本期金额', '本期发生额', '本期', '金额']
  for (const key of order) {
    const index = findColumn(header, key)
    if (index >= 0) return index
  }
  // 退路：找第一个名字看起来像数值的列（含"额/数/余"字的）
  const fallback = header.findIndex((cell) => {
    const text = normalizeHeader(cell)
    return text !== '' && /[额数余]/.test(text) && !/[项目科目名称]/.test(text)
  })
  return fallback
}

/** 解析资产负债表（项目/金额两列）。 */
function parseBalanceTable(table) {
  const header = table.header || []
  const itemCol = findColumn(header, '项目', '科目', '科目名称')
  const valueCol = findValueColumn(header)
  const out = {}
  const unknown = []

  for (const row of table.rows || []) {
    const item = String(itemCol >= 0 ? row[header[itemCol]] : '').trim()
    const value = pos(valueCol >= 0 ? row[header[valueCol]] : 0)
    if (!item) continue
    const field = matchField(item, BALANCE_MAP)
    if (field) out[field] = round2(value)
    else unknown.push(item)
  }

  return {
    balance: out,
    unknown,
    warnings: unknown.length > 0 ? [`以下项目未识别：${unknown.slice(0, 6).join('、')}（已忽略）`] : [],
    valueCol,
  }
}

/** 解析利润表。 */
function parseIncomeTable(table) {
  const header = table.header || []
  const itemCol = findColumn(header, '项目', '科目', '科目名称')
  const valueCol = findValueColumn(header)
  const out = {}
  const unknown = []

  for (const row of table.rows || []) {
    const item = String(itemCol >= 0 ? row[header[itemCol]] : '').trim()
    const value = num(valueCol >= 0 ? row[header[valueCol]] : 0)
    if (!item) continue
    const field = matchField(item, INCOME_MAP)
    if (field) out[field] = round2(value)
    else unknown.push(item)
  }

  return { income: out, unknown, warnings: [], valueCol }
}

/** 解析现金流量表。 */
function parseCashflowTable(table) {
  const header = table.header || []
  const itemCol = findColumn(header, '项目', '科目', '科目名称')
  const valueCol = findValueColumn(header)
  const out = {}
  for (const row of table.rows || []) {
    const item = String(itemCol >= 0 ? row[header[itemCol]] : '').trim()
    const value = num(valueCol >= 0 ? row[header[valueCol]] : 0)
    if (!item) continue
    const field = matchField(item, CASHFLOW_MAP)
    if (field) out[field] = round2(value)
  }
  return { cashflow: out, warnings: [], valueCol }
}

/**
 * 一次导入一整个工作簿：按 sheet 名字猜类型。
 * 返回要合并进 profile 的片段 + 认不出的 sheet 清单。
 */
function importWorkbook(sheets) {
  const patch = { revenue: {}, stamps: [], statements: {} }
  const unknownSheets = []
  const warnings = []

  for (const sheet of sheets) {
    const table = tableToObject(sheet)
    const name = String(sheet.name || '')

    // 先按表名认；表名不规范（Sheet1/表1/我的数据）时按表头与内容兜底猜。
    let type = null
    if (/收入|销售|开票|销项/.test(name)) type = 'revenue'
    else if (/进项|采购/.test(name)) type = 'input'
    else if (/合同|印花/.test(name)) type = 'stamp'
    else if (/资产负债|试算平衡|资产/.test(name)) type = 'balance'
    else if (/利润|损益/.test(name)) type = 'income'
    else if (/现金流量|现金/.test(name)) type = 'cashflow'
    else type = detectTableType(table)

    if (type === 'revenue') {
      const parsed = parseRevenueTable(table)
      patch.revenue.items = [...(patch.revenue.items || []), ...parsed.items]
      warnings.push(...parsed.warnings)
    } else if (type === 'input') {
      const parsed = parseInputTable(table)
      patch.revenue.inputs = [...(patch.revenue.inputs || []), ...parsed.inputs]
      warnings.push(...parsed.warnings)
    } else if (type === 'stamp') {
      const parsed = parseStampTable(table)
      patch.stamps = [...patch.stamps, ...parsed.stamps]
      warnings.push(...parsed.warnings)
    } else if (type === 'balance') {
      const parsed = parseBalanceTable(table)
      patch.statements.balance = { ...(patch.statements.balance || {}), ...parsed.balance }
      warnings.push(...parsed.warnings)
    } else if (type === 'income') {
      const parsed = parseIncomeTable(table)
      patch.statements.income = { ...(patch.statements.income || {}), ...parsed.income }
      warnings.push(...parsed.warnings)
    } else if (type === 'cashflow') {
      const parsed = parseCashflowTable(table)
      patch.statements.cashflow = { ...(patch.statements.cashflow || {}), ...parsed.cashflow }
      warnings.push(...parsed.warnings)
    } else {
      unknownSheets.push(name)
    }
  }

  if (unknownSheets.length > 0) {
    warnings.push(`以下工作表未识别为财税表（已跳过）：${unknownSheets.join('、')}。支持的名称含"收入/销项/进项/采购/合同/印花/资产负债/试算平衡/利润/损益/现金流量/现金"。`)
  }

  // 三表齐全时，用利润表收入回填申报销售额（若未单独提供）
  if (patch.statements.income?.revenue && patch.statements.vatDeclared === undefined) {
    warnings.push('已从利润表读取营业收入；增值税申报销售额请单独填，不会自动等同——这两者的差本身就是要看的。')
  }

  return { patch, unknownSheets, warnings }
}

/** 把 { name, rows } 转成 { header, rows: object[] }。 */
function tableToObject(sheet) {
  const rows = sheet.rows || []
  const header = (rows[0] || []).map((cell) => String(cell ?? '').trim())
  const objects = rows.slice(1)
    .filter((row) => row.some((cell) => String(cell ?? '').trim() !== ''))
    .map((row) => {
      const record = {}
      header.forEach((key, index) => {
        if (key === '') return
        record[key] = row[index] ?? ''
      })
      return record
    })
  return { header, rows: objects }
}

/** 极简 CSV 解析（处理引号与换行）。 */
function parseCsv(text) {
  const content = String(text).replace(/^\uFEFF/, '')
  const rows = []
  let row = []
  let cell = ''
  let inQuotes = false

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i]
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') { cell += '"'; i += 1 } else inQuotes = false
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"') { inQuotes = true; continue }
    if (ch === ',') { row.push(cell); cell = ''; continue }
    if (ch === '\r') continue
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue }
    cell += ch
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row) }

  const header = (rows[0] || []).map((value) => String(value ?? '').trim())
  const objects = rows.slice(1)
    .filter((line) => line.some((value) => String(value ?? '').trim() !== ''))
    .map((line) => {
      const record = {}
      header.forEach((key, index) => {
        if (key === '') return
        record[key] = line[index] ?? ''
      })
      return record
    })

  return { header, rows: objects }
}

/* ── engine/doc-parse.js ── */
/**
 * 文档抽取的纯逻辑层：docx / pdf / markdown 的文本与表格抽取。
 *
 * 约束：**不猜数字**。这是财税工具，抽取出来的内容给人/Agent 看，
 * 但绝不把不确定的 OCR/编码结果当成可计算的财税数据。读不准就说读不准。
 *
 * 这一层不依赖 node:zlib 也不依赖浏览器 API——解压通过 inflate(raw) 回调注入：
 *   Node 侧传 inflateRawSync，浏览器侧传 DecompressionStream 版（见 doc-browser.js）。
 * 与 xlsx 的分层一致：XML/ZIP 布局只有一份代码。
 */


/** 从 ZIP bytes 里取一个条目的文本；entry.method!==0 时调用注入的 inflate（可同步可异步）。 */
async function zipEntryText(entries, name, inflate) {
  const entry = entries.find((item) => item.name === name)
  if (!entry) return null
  let bytes = entry.raw
  if (entry.method !== 0) {
    if (typeof inflate !== 'function') throw new Error('该 docx 条目已压缩，但当前环境没有注入解压器')
    bytes = await inflate(bytes)
  }
  return new TextDecoder('utf-8').decode(bytes)
}

/* ────────────────────────── DOCX ────────────────────────── */

function xmlUnescape(text) {
  return String(text)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
}

/** 把一段 w:txbxContent/w:p 的 XML 抽成纯文本（只取 w:t，跳过 w:instrText 等）。 */
function docxParagraphText(xml) {
  const parts = []
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g
  let m
  while ((m = re.exec(xml)) !== null) parts.push(xmlUnescape(m[1]))
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/** docx 表格：每个 w:tr → 若干 w:tc → cell 文本。 */
function docxTables(xml) {
  const tables = []
  const tableRe = /<w:tbl>([\s\S]*?)<\/w:tbl>/g
  let tm
  while ((tm = tableRe.exec(xml)) !== null) {
    const rows = []
    const rowRe = /<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g
    let rm
    while ((rm = rowRe.exec(tm[1])) !== null) {
      const cells = []
      const cellRe = /<w:tc(?:\s[^>]*)?>([\s\S]*?)<\/w:tc>/g
      let cm
      while ((cm = cellRe.exec(rm[1])) !== null) cells.push(docxParagraphText(cm[1]))
      if (cells.length > 0) rows.push(cells)
    }
    if (rows.length > 0) tables.push(rows)
  }
  return tables
}

/** 解析 docx：返回 { text, tables, warnings }。 */
async function parseDocx(bytes, inflate) {
  const entries = listZipEntries(bytes)
  const xml = await zipEntryText(entries, 'word/document.xml', inflate)
  if (!xml) throw new Error('docx 里没有 word/document.xml，可能不是有效的 Word 文档')

  // 按 w:p 拆段落（表格里的段落也会出现，但主文本流已经覆盖正文顺序）
  const paragraphs = []
  const pRe = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g
  let pm
  while ((pm = pRe.exec(xml)) !== null) {
    const text = docxParagraphText(pm[1])
    if (text) paragraphs.push(text)
  }
  const tables = docxTables(xml)
  const warnings = []
  if (paragraphs.length === 0 && tables.length === 0) {
    warnings.push('文档里没有可提取的文字：可能是纯图片扫描件，需要用 OCR。')
  }
  return {
    text: paragraphs.join('\n'),
    tables,
    warnings,
  }
}

/* ────────────────────────── Markdown / 纯文本 ────────────────────────── */

/** markdown 原样返回（去掉 BOM、统一换行），保留结构给 Agent 看。 */
function parseMarkdown(bytes) {
  let text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  // markdown 表格即"表格"，抽出来给结构化识别用
  const tables = []
  const lines = text.split('\n')
  let current = []
  for (const line of lines) {
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim())
      const isSeparator = cells.every((cell) => /^[\s:-]+$/.test(cell) && cell.length > 0)
      if (isSeparator) continue // 分隔行属于当前表，不打断也不当数据
      current.push(cells)
    } else if (current.length > 0) {
      tables.push(current)
      current = []
    }
  }
  if (current.length > 0) tables.push(current)
  return { text, tables, warnings: [] }
}

/* ────────────────────────── PDF ────────────────────────── */

/** PDF 字符串字面量解码：(...) 里的转义 + <hex>。 */
function decodePdfString(raw) {
  let s = raw
  if (/^<[0-9a-fA-F\s]+>$/.test(s)) {
    const hex = s.slice(1, -1).replace(/\s/g, '')
    let out = ''
    for (let i = 0; i + 1 < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16))
    return out
  }
  s = s.replace(/\\([nrtbf()\\])/g, (_m, c) => ({
    n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '(': '(', ')': ')', '\\': '\\',
  }[c] ?? c))
  s = s.replace(/\\([0-7]{1,3})/g, (_m, o) => String.fromCharCode(parseInt(o, 8)))
  s = s.replace(/\\\r?\n/g, '')
  return s
}

/** 从一个内容流里提取所有 Tj / TJ / ' / " 的文字。 */
function extractTextOps(stream) {
  const chunks = []
  // 字面量字符串 (...) 数组形式 [(A) -250 (B)] TJ
  const tjArrayRe = /\[((?:[^\]\\]|\\.)*?)\]\s*TJ/g
  let m
  while ((m = tjArrayRe.exec(stream)) !== null) {
    const strRe = /(\((?:[^\\)]|\\.)*\)|<[0-9a-fA-F\s]+>)/g
    let sm
    while ((sm = strRe.exec(m[1])) !== null) chunks.push(decodePdfString(sm[1]))
  }
  // 单个 Tj / ' / " ：(...) Tj
  const tjRe = /(\((?:[^\\)]|\\.)*\)|<[0-9a-fA-F\s]+>)\s*(?:Tj|'|\")/g
  while ((m = tjRe.exec(stream)) !== null) chunks.push(decodePdfString(m[1]))
  return chunks
}

/**
 * 解析 PDF：尽力提取文本型 PDF 的文字。
 *
 * 重要边界：PDF 的中文多用 CID 字体 + ToUnicode CMap 映射，扫描件是图片。
 * 这个轻量提取器只可靠处理" literal/hex 字符串直接编码"的文本（多为拉丁文/数字），
 * 不解码 CID/CMap。提取结果若几乎全是不可读字符，明确告警，绝不把乱码当数据。
 */
async function parsePdf(bytes, inflate) {
  const warnings = []
  const streams = []
  // 字节级扫描 stream...endstream，避免把二进制流 decode→encode 弄坏字节。
  const needle = (s, from = 0) => {
    const arr = new TextEncoder().encode(s)
    for (let i = from; i + arr.length <= bytes.length; i += 1) {
      let ok = true
      for (let j = 0; j < arr.length; j += 1) {
        if (bytes[i + j] !== arr[j]) { ok = false; break }
      }
      if (ok) return i
    }
    return -1
  }
  let pos = 0
  while (pos < bytes.length) {
    const start = needle('stream', pos)
    if (start < 0) break
    const end = needle('endstream', start + 6)
    if (end < 0 || end <= start) break
    let dataStart = start + 6
    if (bytes[dataStart] === 0x0d) dataStart += 1
    if (bytes[dataStart] === 0x0a) dataStart += 1
    let dataEnd = end
    if (bytes[dataEnd - 1] === 0x0a) dataEnd -= 1
    if (bytes[dataEnd - 1] === 0x0d) dataEnd -= 1
    const before = new TextDecoder('latin1').decode(bytes.slice(Math.max(0, start - 400), start))
    const chunk = bytes.slice(dataStart, dataEnd)
    if (/\/FlateDecode/.test(before)) {
      if (typeof inflate !== 'function') {
        warnings.push('PDF 内容流是压缩的，但当前环境没有解压器，无法提取文字。')
      } else {
        try {
          streams.push(new TextDecoder('latin1').decode(await inflate(chunk)))
        } catch {
          warnings.push('PDF 压缩流解压失败，该页文字未能提取。')
        }
      }
    } else {
      streams.push(new TextDecoder('latin1').decode(chunk))
    }
    pos = end + 9
  }

  const chunks = []
  for (const stream of streams) chunks.push(...extractTextOps(stream))
  let text = chunks.join(' ').replace(/\s+/g, ' ').trim()

  // 可读性判断：可读字符（中文/字母/数字/常见标点）占比过低 → 判定为编码不支持
  const readable = (text.match(/[\u4e00-\u9fa5A-Za-z0-9，。、；：￥¥%.,;:\-()（）/\s]/g) || []).length
  const ratio = text.length === 0 ? 0 : readable / text.length
  if (text.length === 0) {
    warnings.push('没有从 PDF 提取到任何文字。若为扫描件（图片），需要 OCR，本工具不做 OCR。')
  } else if (ratio < 0.6) {
    warnings.push('PDF 文字疑似用了 CID/CMap 或特殊字体编码，提取结果可能乱码。请人工核对，不要把这段文本里的数字直接当财税数据。')
  }

  return { text, tables: [], warnings }
}

/* ────────────────────────── 财税数据识别 ────────────────────────── */

/**
 * 从抽取出的表格里认财税数据（复用 import 的解析思路，但只认"能明确对上"的）。
 * 返回 patch + 未识别提示。不猜、不覆盖——认不出就留给人工。
 */
function recognizeFinanceTables(tables, importWorkbook) {
  if (!Array.isArray(tables) || tables.length === 0) {
    return { patch: null, recognized: 0, note: '没有可识别的表格结构' }
  }
  // importWorkbook 靠 sheet 名字里的关键词判类型。文档里抽出的表没有名字，
  // 这里按表头/首列里出现的关键词给一个语义名，能对上才认，认不上就原样报出。
  const sheets = tables.map((rows, index) => {
    const flat = rows.slice(0, 3).flat().join(' ')
    let name = `表${index + 1}`
    // 顺序要紧：利润表/资产负债表里也含"收入/成本"字样，必须先判，
    // 否则会被当成普通收入明细，把"营业收入/利润总额"变成两条销售收入。
    if (/资产总计|负债合计|试算平衡|所有者权益/.test(flat)) name = '资产负债表'
    else if (/营业收入|营业成本|利润总额|净利润|营业利润/.test(flat)) name = '利润表'
    else if (/现金及现金等价物|现金流量|期末现金/.test(flat)) name = '现金流量表'
    else if (/进项|采购|不含税金额|不得抵扣/.test(flat)) name = '进项明细'
    else if (/合同金额|印花|税目/.test(flat)) name = '合同台账'
    else if (/收入|销售|开票|销项|征收率/.test(flat)) name = '收入明细'
    return { name, rows }
  })
  const imported = importWorkbook(sheets)
  const recognized = sheets.length - (imported.unknownSheets || []).length
  return {
    patch: imported.patch,
    recognized,
    unknown: imported.unknownSheets,
    note: recognized === 0 ? '这些表格的列名没能对上财税模板，请人工核对后再录入。' : '',
  }
}

/* ── client/strings.js ── */
/**
 * 税衡 · 财税师工作台 —— 面板文案与样式。
 *
 * 文案集中在这里，是因为面板上有一半的字是"口径提醒"，改口径时要一眼能找到。
 * 口径句一律带文号或写清"以当期表样为准"，不许出现没有依据的断言。
 */

const DICT = {
  zh: {
    panel: '税衡',
    title: '税衡 · 财税师工作台',
    subtitle: '录项目收入 → 看税额表 → 跑勾稽 → 出底稿。算完点「复制测算简报」，拿去复核或留档。',

    // 客户与期间切换条
    clientLabel: '客户',
    periodLabel: '期间',
    addClient: '新建客户',
    addPeriod: '新建期间',
    rollNext: '结转到下一期',
    rollConfirm: '把本期的期末留抵、累计已预扣、企税已预缴、可弥补亏损结转到下一期？跨年的累计预扣会自动归零。',
    rollDone: '已结转到下一期',
    noPeriod: '暂无期间',
    dataPrivacy: '数据只存在本机浏览器 localStorage。「复制简报」会把客户的收入、工资、税负发进对话（即交给模型），发之前先确认你得到客户授权。',

    tabProfile: '① 企业与身份',
    tabRevenue: '② 项目与收入',
    tabTax: '③ 税额表',
    tabRecon: '④ 勾稽验数',
    tabReport: '⑤ 底稿与报告',
    tabAi: '⑥ AI 复核',

    // ① 身份
    companyName: '企业名称',
    period: '所属期间',
    preparer: '编制人',
    taxpayer: '纳税人身份',
    taxpayerSmall: '小规模纳税人',
    taxpayerGeneral: '一般纳税人',
    cycle: '申报期',
    cycleMonth: '按月',
    cycleQuarter: '按季',
    industry: '行业',
    cityLevel: '城建税分档',
    cityCity: '市区 7%',
    cityCounty: '县城和镇 5%',
    cityOther: '其他 1%',
    highTech: '高新技术企业（15%）',
    restricted: '限制或禁止行业',
    employeeCount: '从业人数（全年季度平均值）',
    assetTotal: '资产总额（全年季度平均值）',
    halve: '六税两费减半',
    halveNote: '小规模、小型微利企业、个体工商户可享，至 2027-12-31；资格分段判定，同一自然年内可能只有半年有资格。',

    // ② 收入
    items: '项目收入明细',
    addItem: '加一行项目',
    itemName: '项目名称',
    amount: '金额',
    inclusive: '含税',
    rate: '征收率/税率',
    special: '开专票',
    category: '业务类别',
    outputs: '销项（不含税额）',
    inputs: '进项',
    addInput: '加一行进项',
    inputRate: '税率',
    blocked: '不得抵扣额',
    reason: '不得抵扣原因',
    carryForward: '期初留抵',
    addDeductionRate: '加计抵减比率',
    stamps: '合同台账（印花税）',
    addStamp: '加一份合同',
    stampKind: '税目',
    stampAmount: '合同金额',
    vatSeparated: '已分列增值税',
    vatAmount: '列明的增值税额',
    import: '导入表格',
    importHint: '支持 xlsx / csv / docx / md / txt：按表名或表头识别收入明细、进项明细、合同台账、资产负债表、利润表、现金流量表，认出的表格自动并入当期录入，文档正文弹出可复制。列名用第一行表头，认不出的表原样报出、不猜。PDF 请用对话里的 tax_read 工具读取（网页面板读不准 PDF 中文与扫描件）。点「下载模板」拿标准样例。',
    downloadTemplate: '下载模板',
    clear: '清空本次录入',
    clearConfirm: '清空本次全部录入？数据只存在本机浏览器，清掉就没了。',

    // ③ 税额表
    totalPayable: '本期应纳税费合计',
    grossTax: '法定税额',
    reliefTotal: '减免合计',
    lineTax: '税种',
    lineItem: '项目',
    lineBasis: '计税依据',
    lineRate: '税率',
    lineGross: '法定税额',
    lineRelief: '减免',
    linePayable: '实缴',
    composition: '税额结构',
    steps: '算税六步',
    warnings: '待核与提示',

    // ④ 勾稽
    reconHint: '差异不等于问题。每一处都必须写出一句能被单据证明的解释；写不出来才是问题。',
    reconEmpty: '还没有三表数据。填了资产负债表、利润表、增值税申报读数后，这里会自动跑九组勾稽。',
    balanceSheet: '资产负债表',
    incomeStatement: '利润表',
    cashflow: '现金流量表',
    vatDeclared: '增值税申报读数',
    payrollDeclared: '个税与社保读数',
    inventoryData: '存货与采购',
    bankData: '银行流水',
    propertyData: '房产原值',
    finding: '差异',
    equation: '等式',
    diffAmount: '差额',
    causes: '可能成因',
    needs: '需要什么资料',
    ifUnexplained: '解释不了就是',
    sevHigh: '高危',
    sevWarn: '关注',
    sevOk: '通过',

    // ⑤ 报告
    copyBrief: '复制测算简报',
    copied: '已复制，粘到对话里发给我',
    copyFail: '复制失败，请手动全选复制',
    exportXlsx: '导出工作簿',
    exportCsv: '导出税额表 CSV',
    copyWorksheet: '复制测算底稿',
    copyReport: '复制检测报告',
    preview: '预览',
    previewWorksheet: '测算底稿',
    previewReport: '检测报告',

    // 通用
    fixedLine: '测算结果以当期表样与主管税务机关口径为准',
    fixedNote: '本工具不出鉴证意见、不签字、不代持纳税人身份提交申报。触及虚开或逃税，停止税负优化讨论，转执业税务师与律师。',
    policyAsOf: '政策口径截止',
    notEvaluated: '未评价',
    noData: '还没有数据',
    yes: '是',
    no: '否',
    remove: '删除',
    expand: '展开',

    scoreTitle: '风险体检',
    scoreLevel: '等级',
    scoreOk: '绿灯',
    scoreWarn: '黄灯',
    scoreHigh: '红灯',
    scoreSkip: '未判定',

    itemsEmpty: '还没有项目。点「加一行项目」开始，或者在导入里贴表。',
    thresholdHint: '起征点按申报期判定，超了是全额计税，不是只对超出部分。',
    specialHint: '开具专票的部分不得免税，即使未超起征点也要缴。',
  },
}

const __default__ = DICT

const CSS = `
/* 变量定义在 .tx-root 上：Dialog 是 .tx 的兄弟节点， Must 能继承到同一套 token。 */
.tx-root{--tx-bg:var(--dsw-alias-bg-layer-1,#fff);--tx-soft:var(--dsw-alias-bg-layer-2,#f6f7f9);--tx-text:var(--dsw-alias-label-primary,#171a1f);--tx-muted:var(--dsw-alias-label-secondary,#646c78);--tx-border:var(--dsw-alias-border-l3,#e4e7ec);--tx-accent:#1f6feb;--tx-accent-soft:#eef4ff;--tx-danger:#b42318;--tx-danger-soft:#fff5f4;--tx-warn:#8a5a00;--tx-warn-soft:#fffbef;--tx-ok:#1f7a4d;color:var(--tx-text);font:14px/1.65 var(--dsh-font-family-content,system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif);height:100%;min-height:0;overflow:hidden;position:relative}
.tx{height:100%;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:calc(20px + var(--dsh-frame-top-clearance,0px)) 24px 40px max(24px,var(--dsh-frame-leading-clearance,0px));box-sizing:border-box}
.tx-modal-mask{position:absolute;inset:0;background:rgba(15,20,30,.45);display:flex;align-items:center;justify-content:center;z-index:80;padding:20px}
.tx-modal{background:var(--tx-bg);border:1px solid var(--tx-border);border-radius:14px;padding:18px 20px;width:min(420px,100%);box-shadow:0 12px 40px rgba(0,0,0,.25);color:var(--tx-text)}
.tx-modal h3{margin:0 0 8px;font-size:16px}
.tx-root *{box-sizing:border-box}
.tx h1{font-size:22px;margin:0;font-weight:650;line-height:1.3}
.tx h2{font-size:14px;margin:0 0 8px;font-weight:600}
.tx h3{font-size:13px;margin:0 0 6px;font-weight:600}
.tx p{margin:0}
.tx-head{display:flex;justify-content:space-between;gap:16px;align-items:flex-start;flex-wrap:wrap;margin-bottom:12px}
.tx-sub{color:var(--tx-muted);font-size:12.5px;margin-top:5px;max-width:70ch}
.tx-actions{display:flex;gap:8px;flex-wrap:wrap}
.tx-root button{font:inherit;cursor:pointer;border:1px solid var(--tx-border);background:var(--tx-bg);color:inherit;border-radius:8px;padding:6px 11px;min-height:32px;font-size:13px}
.tx-root button:hover{background:var(--tx-soft)}
.tx-root button:disabled{opacity:.45;cursor:not-allowed}
.tx-primary{background:var(--tx-accent)!important;border-color:var(--tx-accent)!important;color:#fff!important}
.tx-ghost{border-color:transparent!important;background:transparent!important;padding:4px 8px!important;min-height:26px!important;font-size:12px!important}
.tx-danger{color:var(--tx-danger)!important;border-color:#f1c8c4!important}
.tx-tabs{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--tx-border);margin-bottom:14px;position:sticky;top:0;z-index:20;background:var(--tx-bg);padding:6px 0}
.tx-tabs button{border:none;border-bottom:2px solid transparent;border-radius:0;background:none;padding:8px 12px;color:var(--tx-muted);min-height:36px}
.tx-tabs button[data-on=true]{color:var(--tx-accent);border-bottom-color:var(--tx-accent);font-weight:600}
.tx-card{background:var(--tx-bg);border:1px solid var(--tx-border);border-radius:12px;padding:13px 14px;margin-bottom:12px}
.tx-card>header{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:8px;flex-wrap:wrap}
.tx-grid{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(190px,1fr))}
.tx-field{display:grid;gap:3px;min-width:0}
.tx-field>span{font-size:11px;color:var(--tx-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tx-root input,.tx-root select,.tx-root textarea{font:inherit;color:inherit;width:100%;background:var(--tx-bg);border:1px solid var(--tx-border);border-radius:7px;padding:5px 8px;min-width:0;font-size:13px}
.tx-root input[type=checkbox]{width:auto;min-width:0}
.tx-root textarea{resize:vertical;min-height:52px;font-family:var(--dsh-font-family-code,ui-monospace,Consolas,monospace);font-size:12px}
.tx-modal p{margin:0}
.tx-modal .tx-hint{color:var(--tx-muted);font-size:12px;line-height:1.7}
.tx-root :focus-visible{outline:2px solid var(--tx-accent);outline-offset:2px}
.tx :focus-visible{outline:2px solid var(--tx-accent);outline-offset:2px}
.tx-row{display:grid;gap:6px;grid-template-columns:minmax(0,2fr) repeat(4,minmax(0,1fr)) auto;align-items:end;border-bottom:1px dashed var(--tx-border);padding-bottom:7px;margin-bottom:7px}
.tx-row:last-child{border-bottom:0;margin-bottom:0;padding-bottom:0}
.tx-row-5{grid-template-columns:minmax(0,2fr) repeat(3,minmax(0,1fr)) auto}
.tx-row-4{grid-template-columns:minmax(0,1.4fr) repeat(2,minmax(0,1fr)) auto}
.tx-hint{font-size:12px;color:var(--tx-muted);line-height:1.7;margin-top:6px}
.tx-table{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums}
.tx-table th,.tx-table td{border-bottom:1px solid var(--tx-border);padding:5px 7px;text-align:left;vertical-align:top}
.tx-table th{font-weight:600;color:var(--tx-muted);font-size:11.5px;white-space:nowrap}
.tx-table td.num,.tx-table th.num{text-align:right;white-space:nowrap}
.tx-table tr.sum td{font-weight:650;border-top:2px solid var(--tx-border);border-bottom:none}
.tx-scroll{overflow-x:auto}
.tx-kpis{display:grid;gap:10px;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-bottom:12px}
.tx-kpi{border:1px solid var(--tx-border);border-radius:11px;padding:10px 12px;background:var(--tx-soft)}
.tx-kpi b{display:block;font-size:20px;font-weight:650;line-height:1.25;font-variant-numeric:tabular-nums}
.tx-kpi span{font-size:11.5px;color:var(--tx-muted)}
.tx-kpi[data-tone=accent]{background:var(--tx-accent-soft);border-color:#c9dcff}
.tx-kpi[data-tone=good]{background:#f0f9f3;border-color:#c6e6d3}
.tx-kpi[data-tone=warn]{background:var(--tx-warn-soft);border-color:#eadfbc}
.tx-kpi[data-tone=bad]{background:var(--tx-danger-soft);border-color:#f1c8c4}
.tx-chip{display:inline-block;border-radius:6px;padding:1px 7px;font-size:11px;border:1px solid var(--tx-border);background:var(--tx-soft);white-space:nowrap}
.tx-chip[data-tone=bad]{color:var(--tx-danger);background:var(--tx-danger-soft);border-color:#f1c8c4}
.tx-chip[data-tone=warn]{color:var(--tx-warn);background:var(--tx-warn-soft);border-color:#eadfbc}
.tx-chip[data-tone=good]{color:var(--tx-ok);background:#f0f9f3;border-color:#c6e6d3}
.tx-note{font-size:12px;color:var(--tx-muted);line-height:1.7}
.tx-warnbox{border:1px solid #eadfbc;background:var(--tx-warn-soft);border-radius:9px;padding:9px 11px;margin-bottom:8px}
.tx-warnbox h3{color:var(--tx-warn);margin-bottom:4px}
.tx-warnbox ol,.tx-warnbox ul{margin:0;padding-inline-start:18px;font-size:12.5px;line-height:1.75}
.tx-badbox{border:1px solid #f1c8c4;background:var(--tx-danger-soft);border-radius:9px;padding:9px 11px;margin-bottom:8px}
.tx-badbox h3{color:var(--tx-danger);margin-bottom:4px}
.tx-okbox{border:1px solid #c6e6d3;background:#f0f9f3;border-radius:9px;padding:9px 11px;margin-bottom:8px}
.tx-finding{border:1px solid var(--tx-border);border-radius:10px;padding:10px 12px;margin-bottom:9px}
.tx-finding[data-sev=high]{border-color:#f1c8c4;background:var(--tx-danger-soft)}
.tx-finding[data-sev=warn]{border-color:#eadfbc;background:var(--tx-warn-soft)}
.tx-finding h3{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.tx-eq{font-family:var(--dsh-font-family-code,ui-monospace,Consolas,monospace);font-size:12px;background:var(--tx-soft);border-radius:6px;padding:5px 8px;margin:6px 0;overflow-x:auto;white-space:pre-wrap;word-break:break-word}
.tx-finding dl{margin:0;font-size:12px;line-height:1.7}
.tx-finding dt{color:var(--tx-muted);font-size:11px;margin-top:5px}
.tx-finding dd{margin:0}
.tx-steps{counter-reset:txstep}
.tx-step{border-left:3px solid var(--tx-border);padding:2px 0 2px 11px;margin-bottom:9px}
.tx-step b{font-size:12.5px}
.tx-step ul{margin:2px 0 0;padding-inline-start:17px;font-size:12.5px;line-height:1.7;color:var(--tx-muted)}
.tx-raw{font-family:var(--dsh-font-family-code,ui-monospace,Consolas,monospace);font-size:11.5px;line-height:1.75;white-space:pre-wrap;word-break:break-word;background:var(--tx-soft);border:1px solid var(--tx-border);border-radius:9px;padding:10px 12px;max-height:520px;overflow:auto;margin:0}
.tx-fixed{margin-top:12px;background:var(--tx-accent-soft);border:1px solid #c9dcff;border-radius:10px;padding:8px 12px;font-size:12px;color:#1c4b9c}
.tx-fixed span{color:var(--tx-muted)}
.tx-empty{border:1px dashed var(--tx-border);border-radius:10px;padding:18px;text-align:center;color:var(--tx-muted);font-size:12.5px}
.tx-toast{position:fixed;right:22px;bottom:22px;background:#171a1f;color:#fff;border-radius:9px;padding:9px 14px;font-size:12.5px;z-index:60;box-shadow:0 6px 22px rgba(0,0,0,.22)}
.tx-seg{display:inline-flex;border:1px solid var(--tx-border);border-radius:8px;overflow:hidden}
.tx-seg button{border:none;border-radius:0;padding:5px 11px;min-height:30px;font-size:12.5px;background:var(--tx-bg)}
.tx-seg button[data-on=true]{background:var(--tx-accent);color:#fff}
@media (max-width:900px){.tx-row,.tx-row-5,.tx-row-4{grid-template-columns:1fr 1fr}.tx{padding:16px 14px 32px}}
`

/* ── client/store.js ── */
/**
 * 面板状态：多客户、多期间的工作区，存本机 localStorage。
 *
 * 数据模型（v2）：
 *   {
 *     version: 2,
 *     clients: [
 *       {
 *         id,             // 稳定 id（新客户用时间戳，不随名字变）
 *         name,           // 客户名（税号可放这里或单独字段）
 *         periods: [ { id, label, profile, review, createdAt, updatedAt } ]
 *       }
 *     ],
 *     active: { clientId, periodId }
 *   }
 *
 * 纪律不变：**只存原始录入，不存计算结果。**
 * 结果永远由 computeAll(profile) 现算——改了引擎，旧数据自动按新口径重算。
 *
 * 向后兼容：v1 只存一个 profile（dsh.taxscale.workbench.v1），
 * 第一次读到 v1 数据时自动迁成一个客户、一个期间，不丢用户的数。
 */

const V1_KEY = 'dsh.taxscale.workbench.v1'
const V2_KEY = 'dsh.taxscale.workbench.v2'
const REVIEW_KEY = 'dsh.taxscale.review.v1' // 复核留痕单独一份，避免混进 profile

let uidCounter = 0
function uid() {
  uidCounter += 1
  return `${Date.now().toString(36)}-${uidCounter}-${Math.random().toString(36).slice(2, 7)}`
}

/** 空 profile：一个期间的录入骨架。 */
function emptyProfile() {
  return {
    meta: { companyName: '', period: '', preparer: '', region: '' },
    identity: {
      taxpayer: 'small',
      cycle: 'quarter',
      industry: '',
      cityLevel: 'city',
      highTech: false,
      restrictedIndustry: false,
      employeeCount: '',
      assetTotal: '',
      socialCreditLevel: '',
    },
    revenue: {
      items: [],
      outputs: [],
      inputs: [],
      carryForward: '',
      addDeductionRate: '',
    },
    stamps: [],
    property: { fromValue: { originalValue: '', landIncluded: true, deductRate: '', months: '' }, fromRent: [] },
    landUse: [],
    consumption: [],
    lat: { transferIncome: '', deductible: '', ordinaryHousing: false, oldHouse: false },
    payroll: {
      month: 12,
      monthlyIncome: '',
      cumulativeIncome: '',
      cumulativeSpecial: '',
      cumulativeSpecialAdd: '',
      cumulativeOther: '',
      cumulativePrepaid: '',
      specialAddItems: {},
      bonus: '',
      annualTaxable: '',
      labor: [],
    },
    cit: {
      profitTotal: '',
      taxableIncome: '',
      adjustAdd: '',
      adjustLess: '',
      taxFreeIncome: '',
      nonTaxableIncome: '',
      lossOffset: '',
      lossAvailable: '',
      lossYearsLeft: '',
      prepaid: '',
      rdCredit: '',
      taxCredit: '',
      limits: {
        wageTotal: '',
        businessEntertainment: '',
        advertising: '',
        welfare: '',
        education: '',
        unionFee: '',
        donation: '',
      },
    },
    statements: {
      balance: { totalAssets: '', totalLiabilities: '', totalEquity: '', inventory: '' },
      income: {
        revenue: '',
        cost: '',
        taxSurcharge: '',
        sellingExpense: '',
        adminExpense: '',
        financeExpense: '',
        operatingProfit: '',
        totalProfit: '',
        incomeTax: '',
        netProfit: '',
      },
      cashflow: { beginningCash: '', endingCash: '', netIncrease: '' },
      vatDeclared: { declaredSales: '', inputTax: '', unInvoicedSales: '' },
      payrollDeclared: { totalWage: '', iitWage: '', iitHeadcount: '', socialHeadcount: '' },
      inventory: { beginning: '', ending: '', inputPurchase: '' },
      bank: { totalInflow: '' },
      property: { originalValue: '', taxOriginalValue: '' },
    },
    halve: true,
    citAnnual: false,
  }
}

/** 深合并：只补缺失的键，不覆盖已录入的值。 */
function mergeDefaults(defaults, saved) {
  if (Array.isArray(defaults)) return Array.isArray(saved) ? saved : defaults
  if (defaults === null || typeof defaults !== 'object') {
    return saved === undefined || saved === null ? defaults : saved
  }
  const out = {}
  for (const [key, value] of Object.entries(defaults)) {
    out[key] = mergeDefaults(value, saved && typeof saved === 'object' ? saved[key] : undefined)
  }
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    for (const key of Object.keys(saved)) {
      if (!(key in out)) out[key] = saved[key]
    }
  }
  return out
}

function emptyPeriod(label) {
  const now = new Date().toISOString()
  return {
    id: uid(),
    label: label || '',
    profile: emptyProfile(),
    review: null,
    createdAt: now,
    updatedAt: now,
  }
}

function currentQuarterLabel() {
  const now = new Date()
  return `${now.getFullYear()}-Q${Math.floor(now.getMonth() / 3) + 1}`
}

function emptyClient(name) {
  // 新客户的第一个期间给个合理的当前季标签，别叫"未命名期间"
  const period = emptyPeriod(currentQuarterLabel())
  return {
    id: uid(),
    name: name || '未命名客户',
    periods: [period],
  }
}

function emptyWorkspace() {
  const client = emptyClient('')
  return {
    version: 2,
    clients: [client],
    active: { clientId: client.id, periodId: client.periods[0].id },
  }
}

/* ────────────── 读写 ────────────── */

function readV2() {
  try {
    const raw = localStorage.getItem(V2_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || parsed.version !== 2 || !Array.isArray(parsed.clients)) return null
    return parsed
  } catch {
    return null
  }
}

function readV1() {
  try {
    const raw = localStorage.getItem(V1_KEY)
    if (!raw) return null
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function migrateV1(workspace, v1) {
  // v1 只存一个 profile，迁成一个客户一个期间
  const client = emptyClient(v1?.meta?.companyName || '历史数据')
  client.periods[0].profile = mergeDefaults(emptyProfile(), v1 || {})
  client.periods[0].label = v1?.meta?.period || '历史期间'
  workspace.clients = [client]
  workspace.active = { clientId: client.id, periodId: client.periods[0].id }
  return workspace
}

function loadWorkspace() {
  const v2 = readV2()
  if (v2) {
    // 补 profile 缺失字段（升级新字段时向前兼容）
    for (const client of v2.clients) {
      for (const period of client.periods || []) {
        period.profile = mergeDefaults(emptyProfile(), period.profile || {})
      }
    }
    return v2
  }
  const v1 = readV1()
  if (v1) {
    const ws = migrateV1(emptyWorkspace(), v1)
    saveWorkspace(ws)
    return ws
  }
  return emptyWorkspace()
}

function saveWorkspace(workspace) {
  try {
    localStorage.setItem(V2_KEY, JSON.stringify(workspace))
    return true
  } catch {
    return false
  }
}

function clearWorkspace() {
  try {
    localStorage.removeItem(V2_KEY)
    localStorage.removeItem(V1_KEY)
    localStorage.removeItem(REVIEW_KEY)
  } catch {
    // 忽略：隐私模式下可能不能写
  }
  return emptyWorkspace()
}

/* ────────────── 查询与操作 ────────────── */

function findClient(workspace, clientId) {
  return (workspace.clients || []).find((client) => client.id === clientId)
}

function findPeriod(client, periodId) {
  return (client?.periods || []).find((period) => period.id === periodId)
}

function activePeriod(workspace) {
  const client = findClient(workspace, workspace.active?.clientId)
  const period = findPeriod(client, workspace.active?.periodId)
  if (!client || !period) {
    // 活动引用失效，回落到第一个客户第一个期间
    const first = workspace.clients?.[0]
    if (first) {
      workspace.active = { clientId: first.id, periodId: first.periods?.[0]?.id }
      return first.periods?.[0] || null
    }
    return null
  }
  return period
}

/** 把当前活动期间换成另一个期间。 */
function switchPeriod(workspace, clientId, periodId) {
  const client = findClient(workspace, clientId)
  const period = findPeriod(client, periodId)
  if (!period) return workspace
  return { ...workspace, active: { clientId, periodId } }
}

/** 新增一个客户，返回新 workspace 与客户 id。 */
function addClient(workspace, name) {
  const client = emptyClient(name || '未命名客户')
  return {
    workspace: {
      ...workspace,
      clients: [...(workspace.clients || []), client],
      active: { clientId: client.id, periodId: client.periods[0].id },
    },
    clientId: client.id,
  }
}

/**
 * 从模板 profile 里挑出"客户级长期设定"，作为新期间的起点。
 * 继承：企业名/期间格式、身份、行业、人数、资产、城建分档、高新/限制行业、
 *       房产与土地等长期资产设定、加计抵减比率、六税两费开关。
 * 不继承：收入、进项、合同、工资、企税、三表、复核——这些是每期发生额，
 *         每期必须从零录，否则新期间会带着上一期的数，等于重复申报。
 */
function inheritProfile(template, label) {
  const base = emptyProfile()
  if (!template) {
    base.meta.period = label || ''
    return base
  }
  const src = template
  base.meta = {
    ...base.meta,
    companyName: src.meta?.companyName || '',
    preparer: src.meta?.preparer || '',
    region: src.meta?.region || '',
    period: label || '',
  }
  const keepIdentity = ['taxpayer', 'cycle', 'industry', 'cityLevel', 'highTech',
    'restrictedIndustry', 'employeeCount', 'assetTotal', 'socialCreditLevel']
  for (const key of keepIdentity) {
    if (src.identity?.[key] !== undefined) base.identity[key] = src.identity[key]
  }
  base.halve = src.halve !== undefined ? src.halve : base.halve
  base.citAnnual = src.citAnnual === true
  // 长期资产设定：房产原值、土地、消费税/土增的常设参数（不含每期发生额）
  if (src.property) base.property = JSON.parse(JSON.stringify(src.property))
  if (src.landUse) base.landUse = JSON.parse(JSON.stringify(src.landUse))
  if (src.revenue?.addDeductionRate !== undefined) {
    base.revenue.addDeductionRate = src.revenue.addDeductionRate
  }
  return base
}

/** 给客户加一个新期间，返回新 workspace 与期间 id。可传 templateProfile 继承客户级设定。 */
function addPeriod(workspace, clientId, label, templateProfile) {
  const client = findClient(workspace, clientId)
  if (!client) return { workspace, periodId: null }
  const period = emptyPeriod(label || '')
  period.profile = inheritProfile(templateProfile, label || '')
  const nextClient = { ...client, periods: [...(client.periods || []), period] }
  return {
    workspace: {
      ...workspace,
      clients: workspace.clients.map((item) => (item.id === clientId ? nextClient : item)),
      active: { clientId, periodId: period.id },
    },
    periodId: period.id,
  }
}

/** 把某个期间替换成新 profile（结转到下一期用）。 */
function upsertPeriodProfile(workspace, clientId, periodId, profile) {
  const client = findClient(workspace, clientId)
  if (!client) return workspace
  const nextClient = {
    ...client,
    periods: (client.periods || []).map((period) => {
      if (period.id !== periodId) return period
      return { ...period, profile, updatedAt: new Date().toISOString() }
    }),
  }
  return {
    ...workspace,
    clients: workspace.clients.map((item) => (item.id === clientId ? nextClient : item)),
  }
}

/** 改名客户。 */
function renameClient(workspace, clientId, name) {
  const client = findClient(workspace, clientId)
  if (!client) return workspace
  return {
    ...workspace,
    clients: workspace.clients.map((item) => (item.id === clientId ? { ...item, name } : item)),
  }
}

/* ────────────── 复核留痕 ────────────── */

/**
 * 复核记录：一次复核 = 谁、什么时候、核了哪几项、结论哪档。
 * 结论四档沿用 tax-review：A 可入账可扣 / B 可入账缺资料 / C 可入账不可扣 / D 不可入账。
 * 复核对象是"这期测算"，所以结论用 通过/有条件通过/需整改/退回 更贴切。
 */
function loadReview(periodId) {
  try {
    const raw = localStorage.getItem(REVIEW_KEY)
    if (!raw) return null
    const all = JSON.parse(raw)
    return all[periodId] || null
  } catch {
    return null
  }
}

function saveReview(periodId, review) {
  try {
    const raw = localStorage.getItem(REVIEW_KEY)
    const all = raw ? JSON.parse(raw) : {}
    all[periodId] = {
      ...review,
      at: new Date().toISOString(),
    }
    localStorage.setItem(REVIEW_KEY, JSON.stringify(all))
    return true
  } catch {
    return false
  }
}

/* ────────────── 引擎输入规整（原样保留 v1 逻辑） ────────────── */

/** 空字符串转 undefined，避免把 "" 当成 0 喂给引擎。 */
function clean(value) {
  if (value === '' || value === null || value === undefined) return undefined
  if (typeof value === 'string' && value.trim() === '') return undefined
  return value
}

function toEngineProfile(profile) {
  const out = {
    meta: { ...profile.meta },
    identity: prune(profile.identity),
    revenue: {
      items: (profile.revenue.items || []).filter((row) => Number(row.amount) > 0).map((row) => ({
        name: row.name || '',
        amount: Number(row.amount) || 0,
        inclusive: row.inclusive === true,
        rate: row.rate || '1%',
        specialInvoice: row.specialInvoice === true,
        category: row.category || '',
      })),
      outputs: (profile.revenue.outputs || []).filter((row) => Number(row.net) > 0).map((row) => ({
        name: row.name || '',
        net: Number(row.net) || 0,
        rate: row.rate || '13%',
      })),
      inputs: (profile.revenue.inputs || []).filter((row) => Number(row.net) > 0).map((row) => ({
        name: row.name || '',
        net: Number(row.net) || 0,
        rate: row.rate || '13%',
        nonDeductible: Number(row.nonDeductible) || 0,
        reason: row.reason || '',
      })),
    },
    stamps: (profile.stamps || []).filter((row) => Number(row.amount) > 0).map((row) => ({
      kind: row.kind || 'sale',
      amount: Number(row.amount) || 0,
      vatSeparated: row.vatSeparated === true,
      vatAmount: clean(row.vatAmount) === undefined ? undefined : Number(row.vatAmount),
    })),
    halve: profile.halve === true,
  }

  if (clean(profile.revenue.carryForward) !== undefined) out.revenue.carryForward = Number(profile.revenue.carryForward)
  if (clean(profile.revenue.addDeductionRate) !== undefined) out.revenue.addDeductionRate = Number(profile.revenue.addDeductionRate) / 100

  const fv = profile.property?.fromValue
  if (fv && clean(fv.originalValue) !== undefined) {
    out.property = {
      fromValue: prune({
        originalValue: fv.originalValue,
        landIncluded: fv.landIncluded === true,
        deductRate: clean(fv.deductRate) === undefined ? undefined : Number(fv.deductRate) / 100,
        months: clean(fv.months) === undefined ? undefined : Number(fv.months),
      }),
    }
    const rents = (profile.property.fromRent || []).filter((row) => Number(row.monthlyRent) > 0)
    // months 空白要保留为 undefined，交给引擎按申报期默认值（季3/月1）算，
    // 不能写死 12——否则按季申报会把全年租金重复计四次。
    if (rents.length > 0) out.property.fromRent = rents.map((row) => ({
      name: row.name || '', monthlyRent: Number(row.monthlyRent),
      months: clean(row.months) === undefined ? undefined : Number(row.months),
    }))
  }

  const landUse = (profile.landUse || []).filter((row) => Number(row.area) > 0 && Number(row.unitTax) > 0)
  if (landUse.length > 0) {
    out.landUse = landUse.map((row) => ({
      name: row.name || '', area: Number(row.area), unitTax: Number(row.unitTax),
      months: clean(row.months) === undefined ? undefined : Number(row.months),
    }))
  }

  const consumption = (profile.consumption || []).filter((row) => Number(row.amount) > 0 || Number(row.quantity) > 0)
  if (consumption.length > 0) {
    out.consumption = consumption.map((row) => ({ kind: row.kind, amount: Number(row.amount) || 0, quantity: Number(row.quantity) || 0 }))
  }

  if (clean(profile.lat?.transferIncome) !== undefined) {
    out.lat = {
      transferIncome: Number(profile.lat.transferIncome),
      deductible: Number(profile.lat.deductible) || 0,
      ordinaryHousing: profile.lat.ordinaryHousing === true,
      oldHouse: profile.lat.oldHouse === true,
    }
  }

  const payroll = {}
  const pr = profile.payroll || {}
  for (const key of ['month', 'monthlyIncome', 'cumulativeIncome', 'cumulativeSpecial', 'cumulativeSpecialAdd', 'cumulativeOther', 'cumulativePrepaid', 'bonus', 'annualTaxable']) {
    if (clean(pr[key]) !== undefined) payroll[key] = Number(pr[key])
  }
  if (pr.specialAddItems && Object.keys(pr.specialAddItems).length > 0) {
    payroll.specialAddItems = pr.specialAddItems
    delete payroll.cumulativeSpecialAdd
  }
  const labor = (pr.labor || []).filter((row) => Number(row.amount) > 0)
  if (labor.length > 0) payroll.labor = labor.map((row) => ({ amount: Number(row.amount) }))
  if (Object.keys(payroll).length > 0) out.payroll = payroll

  const cit = {}
  const c = profile.cit || {}
  for (const key of ['profitTotal', 'taxableIncome', 'adjustAdd', 'adjustLess', 'taxFreeIncome', 'nonTaxableIncome', 'lossOffset', 'lossAvailable', 'lossYearsLeft', 'prepaid', 'rdCredit', 'taxCredit']) {
    if (clean(c[key]) !== undefined) cit[key] = Number(c[key])
  }
  const limits = {}
  for (const [key, value] of Object.entries(c.limits || {})) {
    if (clean(value) !== undefined) limits[key] = Number(value)
  }
  if (Object.keys(limits).length > 0) cit.limits = limits
  if (Object.keys(cit).length > 0) out.cit = cit

  const statements = {}
  for (const [group, fields] of Object.entries(profile.statements || {})) {
    const picked = {}
    for (const [key, value] of Object.entries(fields || {})) {
      if (clean(value) !== undefined) picked[key] = Number(value)
    }
    if (Object.keys(picked).length > 0) statements[group] = picked
  }
  if (Object.keys(statements).length > 0) out.statements = statements

  if (profile.citAnnual === true) out.citAnnual = true
  return out
}

function prune(object) {
  const out = {}
  for (const [key, value] of Object.entries(object || {})) {
    if (value === '' || value === null || value === undefined) continue
    out[key] = value
  }
  return out
}

/* ── client/doc-browser.js ── */
/**
 * 面板侧的文档读取（webview）：复用 doc-parse.js 的抽取逻辑，
 * 解压用浏览器的 DecompressionStream('deflate-raw')。
 *
 * 支持 .docx / .md / .txt（面板内联解析）；.xlsx / .csv 仍走原有导入链路；
 * .pdf 在面板里不解析——PDF 的 CID/CMap 与扫描件在 webview 里读不准，
 * 明确引导用对话里的 tax_read 工具，避免把乱码当财税数据。
 */

/** 浏览器版 inflate：deflate-raw → Uint8Array。 */
async function browserInflate(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持解压该文档，请用对话里的 tax_read 工具读取。')
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const buffer = await new Response(stream).arrayBuffer()
  return new Uint8Array(buffer)
}

/**
 * 读一个 File，返回可直接合并进 profile 的结果。
 * { text, tables, patch, warnings, note }
 */
async function readDocumentBrowser(file) {
  const name = String(file?.name || '')
  const warnings = []

  if (/\.pdf$/i.test(name)) {
    return {
      text: '',
      tables: [],
      patch: null,
      warnings: ['PDF 请在对话里用 tax_read 工具读取：网页面板无法可靠解析 PDF 的中文编码与扫描件。'],
    }
  }

  let text = ''
  let tables = []
  if (/\.md$/i.test(name) || /\.txt$/i.test(name)) {
    const parsed = parseMarkdown(new Uint8Array(await file.arrayBuffer()))
    text = parsed.text
    tables = parsed.tables
    warnings.push(...parsed.warnings)
  } else if (/\.docx$/i.test(name)) {
    const parsed = await parseDocx(new Uint8Array(await file.arrayBuffer()), browserInflate)
    text = parsed.text
    tables = parsed.tables
    warnings.push(...parsed.warnings)
  } else {
    throw new Error('面板内联导入只认 .docx / .md / .txt；Excel 请用 .xlsx/.csv，PDF 请用对话工具。')
  }

  let patch = null
  if (tables.length > 0) {
    const guessed = recognizeFinanceTables(tables, importWorkbook)
    if (guessed.recognized > 0) patch = guessed.patch
    if (guessed.note) warnings.push(guessed.note)
  }

  return { text, tables, patch, warnings }
}


/* ── client/panel.js ── */
/**
 * 税衡 · 财税师工作台 —— 面板主体（React 组件 + 插槽注册）。
 *
 * 五个页签对应一遍真实的活：
 *   ① 企业与身份 → ② 项目与收入 → ③ 税额表 → ④ 勾稽验数 → ⑤ 底稿与报告
 *
 * 面板只负责录入与展示，所有数字来自 computeAll()。这里不做任何税额计算——
 * 一旦面板自己算一遍，它和底稿就会出现第二个真相源。
 */












/**
 * 模块 id = package.json 的 name。这是硬要求：
 * dsh-client-modules 用 packageName 建 boot graph 行，浏览器侧再拿这个 id
 * 去 Loader 里解析插件条目。对不上，面板整块不加载，而且不报错。
 * scripts/build-client.mjs 会把这里的值改写成 manifest 里的 name，两处永远一致。
 */
const PLUGIN_ID = 'dsh-taxscale'
const LANG = 'zh'
const t = (key) => DICT[LANG][key] ?? key

let cssInstalled = false
// 由 apply 注入的 DSH 会话服务（模块级，避免改变 slot 注册形态）
let hostUiWorkspace = null
function ensureCss() {
  if (cssInstalled || typeof document === 'undefined') return
  cssInstalled = true
  const style = document.createElement('style')
  style.setAttribute('data-plugin', PLUGIN_ID)
  style.textContent = CSS
  document.head.appendChild(style)
}

/* ────────────────────────── 小工具 ────────────────────────── */

function Kpi(props) {
  return h('div', { className: 'tx-kpi', 'data-tone': props.tone }, h('b', null, props.value), h('span', null, props.label))
}

function Field(props) {
  return h('label', { className: 'tx-field', style: props.span ? { gridColumn: `span ${props.span}` } : undefined },
    h('span', null, props.label),
    props.children)
}

function NumberInput(props) {
  return h('input', {
    type: 'number',
    inputMode: 'decimal',
    value: props.value ?? '',
    placeholder: props.placeholder || '0',
    onChange: (event) => props.onChange(event.target.value),
    step: props.step || '0.01',
    min: props.min,
  })
}

function TextInput(props) {
  return h('input', {
    type: 'text',
    value: props.value ?? '',
    placeholder: props.placeholder || '',
    onChange: (event) => props.onChange(event.target.value),
  })
}

function Select(props) {
  return h('select', {
    value: props.value,
    onChange: (event) => props.onChange(event.target.value),
  }, (props.options || []).map((option) => h('option', { key: option.value, value: option.value }, option.label)))
}

function Check(props) {
  return h('input', {
    type: 'checkbox',
    checked: props.checked === true,
    onChange: (event) => props.onChange(event.target.checked),
  })
}

function copyText(text) {
  return new Promise((resolve) => {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => resolve(true)).catch(() => resolve(fallbackCopy(text)))
        return
      }
    } catch {
      // 落到下面的退路
    }
    resolve(fallbackCopy(text))
  })
}

function fallbackCopy(text) {
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

function downloadBytes(bytes, filename, mime) {
  const blob = new Blob([bytes], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}

function downloadText(text, filename, mime) {
  downloadBytes(new TextEncoder().encode(text), filename, mime || 'text/markdown;charset=utf-8')
}

function stamp() {
  return new Date().toISOString().slice(0, 10).replace(/-/g, '')
}

function safeName(text) {
  return String(text || 'workspace').replace(/[\\/:*?"<>|]/g, '_').slice(0, 40)
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

/* ────────────────────────── 主组件 ────────────────────────── */

/**
 * 面板内对话框。webview 里 window.prompt/confirm 弹不出来（点了像没反应），
 * 所以客户/期间的新建、改名、结转确认一律走这个自定义对话框。
 * mode: 'prompt'（带输入框）| 'confirm'（只确认）。
 */
function Dialog(props) {
  const [value, setValue] = useState(props.defaultValue ?? '')
  const textRef = useRef(null)
  // text 模式挂载后自动聚焦并全选，用户直接 Ctrl+C 就能拿走
  useEffect(() => {
    if (props.mode === 'text' && textRef.current) {
      textRef.current.focus()
      textRef.current.select()
    }
  }, [props.mode])
  const empty = props.mode === 'prompt' && !String(value).trim()
  const ok = () => {
    if (empty) return
    props.onOk(props.mode === 'prompt' ? String(value).trim() : true)
  }
  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      props.onCancel()
    } else if (event.key === 'Enter' && props.mode !== 'text' && !empty) {
      event.stopPropagation()
      ok()
    }
    // 阻止 Enter/Esc 冒泡到背后的表单控件（否则会误触发触发按钮）
  }
  return h('div', {
    className: 'tx-modal-mask',
    onClick: props.onCancel,
    onKeyDown,
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': props.title || '对话框',
  },
    h('div', { className: 'tx-modal', onClick: (event) => event.stopPropagation(), onKeyDown },
      h('h3', null, props.title || ''),
      props.message ? h('p', { className: 'tx-hint' }, props.message) : null,
      props.mode === 'prompt'
        ? h('input', {
          type: 'text',
          autoFocus: true,
          value: value,
          placeholder: props.placeholder || '',
          onChange: (event) => setValue(event.target.value),
        })
        : null,
      empty ? h('p', { className: 'tx-hint', style: { color: 'var(--tx-danger)', marginTop: 6 } }, '请先填写名称') : null,
      props.mode === 'text'
        ? h('textarea', {
          ref: textRef,
          value: props.text || '',
          readOnly: true,
          style: { minHeight: 260, maxHeight: '50vh' },
          onFocus: (event) => event.target.select(),
        })
        : null,
      h('div', { className: 'tx-actions', style: { marginTop: 12, justifyContent: 'flex-end' } },
        props.mode === 'text'
          ? h('button', { type: 'button', onClick: props.onCancel }, '关闭')
          : h('button', { type: 'button', onClick: props.onCancel }, '取消'),
        props.mode !== 'text' && typeof props.onShowText === 'function'
          ? h('button', { type: 'button', onClick: props.onShowText }, '显示文本')
          : null,
        props.mode === 'text'
          ? null
          : h('button', { type: 'button', className: 'tx-primary', onClick: ok, disabled: empty }, props.confirmLabel || '确定'))))
}

function Workbench() {
  ensureCss()
  const uiWorkspace = hostUiWorkspace
  const [workspace, setWorkspace] = useState(() => loadWorkspace())
  const [tab, setTab] = useState('identity')
  const [toast, setToast] = useState('')
  const [dialog, setDialog] = useState(null)
  const [aiPrompt, setAiPrompt] = useState('')
  const fileRef = useRef(null)

  // 随改随存
  useEffect(() => {
    saveWorkspace(workspace)
  }, [workspace])

  // 活动期间：从 workspace 里取，profile 是它的一部分
  const period = activePeriod(workspace)
  const profile = period ? period.profile : emptyProfile()
  const clientId = workspace.active?.clientId
  const periodId = workspace.active?.periodId
  const client = findClient(workspace, clientId)

  // 结果永远现算，不缓存
  const engineProfile = useMemo(() => toEngineProfile(profile), [profile])
  const result = useMemo(() => computeAll(engineProfile), [engineProfile])

  // 复核留痕：跟着期间走
  const review = useMemo(() => (periodId ? loadReview(periodId) : null), [periodId])

  const flash = useCallback((message) => {
    setToast(message)
    setTimeout(() => setToast(''), 2200)
  }, [])

  /** 改活动期间的 profile 某一支。 */
  const update = useCallback((path, value) => {
    setWorkspace((current) => {
      const next = clone(current)
      const active = activePeriod(next)
      if (!active) return current
      const profileCopy = clone(active.profile)
      const keys = path.split('.')
      let cursor = profileCopy
      for (const key of keys.slice(0, -1)) {
        if (cursor[key] === undefined || cursor[key] === null) cursor[key] = {}
        cursor = cursor[key]
      }
      cursor[keys[keys.length - 1]] = value
      active.profile = profileCopy
      active.updatedAt = new Date().toISOString()
      return next
    })
  }, [])

  /** 对活动期间的 profile 做原地修改，写回 workspace。 */
  const mutateActiveProfile = useCallback((mutator) => {
    setWorkspace((current) => {
      const next = clone(current)
      const active = activePeriod(next)
      if (!active) return current
      const profileCopy = clone(active.profile)
      mutator(profileCopy)
      active.profile = profileCopy
      active.updatedAt = new Date().toISOString()
      return next
    })
  }, [])

  const updateRow = useCallback((path, index, key, value) => {
    mutateActiveProfile((profileCopy) => {
      const keys = path.split('.')
      let cursor = profileCopy
      for (const part of keys) {
        if (cursor[part] === undefined) cursor[part] = []
        cursor = cursor[part]
      }
      if (!Array.isArray(cursor)) return
      if (!cursor[index]) cursor[index] = {}
      cursor[index][key] = value
    })
  }, [mutateActiveProfile])

  const pushRow = useCallback((path, row) => {
    mutateActiveProfile((profileCopy) => {
      const keys = path.split('.')
      let cursor = profileCopy
      for (const part of keys.slice(0, -1)) {
        if (cursor[part] === undefined) cursor[part] = {}
        cursor = cursor[part]
      }
      const last = keys[keys.length - 1]
      if (!Array.isArray(cursor[last])) cursor[last] = []
      cursor[last].push(row)
    })
  }, [mutateActiveProfile])

  const removeRow = useCallback((path, index) => {
    mutateActiveProfile((profileCopy) => {
      const keys = path.split('.')
      let cursor = profileCopy
      for (const part of keys.slice(0, -1)) {
        if (cursor[part] === undefined) cursor[part] = {}
        cursor = cursor[part]
      }
      const last = keys[keys.length - 1]
      if (Array.isArray(cursor[last])) cursor[last].splice(index, 1)
    })
  }, [mutateActiveProfile])

  /* ── 导入 / 导出 ── */

  const onPickFile = useCallback(async (event) => {
    const file = event.target.files && event.target.files[0]
    event.target.value = ''
    if (!file) return
    try {
      let imported
      let sourceCount = 0
      let docText = ''

      if (/\.pdf$/i.test(file.name)) {
        // PDF 在 webview 里读不准中文编码/扫描件，明确引导走对话工具
        setDialog({
          mode: 'info',
          title: 'PDF 请用对话工具读取',
          message: '网页面板无法可靠解析 PDF 的中文编码与扫描件。请在对话里说「用 tax_read 读这个 PDF」，把路径给我，正文与表格都能抽出来。',
          confirmLabel: '知道了',
          onOk: () => {},
        })
        return
      } else if (/\.csv$/i.test(file.name)) {
        const text = await file.text()
        const table = parseCsv(text)
        const sheets = [{ name: 'CSV', rows: [table.header, ...table.rows.map((row) => table.header.map((key) => row[key] ?? ''))] }]
        const guessed = recognizeFinanceTables([sheets[0].rows], importWorkbook)
        imported = { patch: guessed.patch, warnings: guessed.note ? [guessed.note] : [] }
        sourceCount = 1
      } else if (/\.xlsx$/i.test(file.name)) {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const parsed = await readXlsxBrowser(bytes)
        imported = importWorkbook(parsed.sheets)
        sourceCount = parsed.sheets.length
      } else if (/\.(docx|md|txt)$/i.test(file.name)) {
        const doc = await readDocumentBrowser(file)
        imported = { patch: doc.patch || { revenue: {}, stamps: [], statements: {} }, warnings: doc.warnings }
        sourceCount = doc.tables.length
        docText = doc.text
      } else {
        flash('支持 .xlsx / .csv / .docx / .md / .txt；PDF 请用对话工具')
        return
      }

      const patch = imported.patch || {}
      mutateActiveProfile((profileCopy) => {
        profileCopy.revenue.items = [...(profileCopy.revenue.items || []), ...(patch.revenue?.items || [])]
        profileCopy.revenue.inputs = [...(profileCopy.revenue.inputs || []), ...(patch.revenue?.inputs || [])]
        profileCopy.stamps = [...(profileCopy.stamps || []), ...(patch.stamps || [])]
        for (const [group, fields] of Object.entries(patch.statements || {})) {
          profileCopy.statements[group] = { ...(profileCopy.statements[group] || {}), ...fields }
        }
      })

      const totalRows = (patch.revenue?.items || []).length
        + (patch.revenue?.inputs || []).length
        + (patch.stamps || []).length
      flash(`读到 ${sourceCount} 张表、${totalRows} 行明细`)

      // 文档正文用对话框展示，可全选复制；表格数据已并入当期录入
      if (docText) {
        setDialog({
          mode: 'text',
          title: `文档正文 · ${file.name}`,
          message: '正文已抽取（文本框已全选）。其中能识别的财税表格已并入当前期间，请核对。',
          text: docText.length > 20000 ? `${docText.slice(0, 20000)}\n…（已截断）` : docText,
          onOk: () => {},
        })
      } else if (imported.warnings && imported.warnings.length > 0) {
        setToast(imported.warnings.join('；'))
        setTimeout(() => setToast(''), 6000)
      }
    } catch (error) {
      flash(`导入失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [flash, mutateActiveProfile])

  const onDownloadTemplate = useCallback((kind) => {
    const template = TEMPLATES[kind]
    if (!template) return
    const rows = [
      template.columns.map((column) => column.label),
      template.columns.map((column) => column.sample),
    ]
    const bytes = writeXlsxBrowser([{
      name: template.sheetName,
      headerRows: 1,
      columnWidths: template.columns.map((column) => column.width),
      rows,
    }])
    downloadBytes(bytes, `税衡模板-${template.title}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  }, [])

  // 文件名以所属期间为主：归档时一眼能认出是哪期，编制日期放最后。
  const exportBase = () => {
    const company = safeName(profile.meta.companyName)
    const period = safeName(profile.meta.period || '未填期间')
    return `${company}-${period}-${stamp()}`
  }

  const onExportXlsx = useCallback(() => {
    try {
      const bytes = writeXlsxBrowser(buildWorkbookSheets(result))
      downloadBytes(bytes, `税衡-${exportBase()}.xlsx`,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      flash('工作簿已导出')
    } catch (error) {
      flash(`导出失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }, [result, profile.meta.companyName, profile.meta.period, flash])

  const onExportCsv = useCallback(() => {
    const csv = exportTaxCsv(result)
    try {
      downloadText(csv, `税衡税额表-${exportBase()}.csv`, 'text/csv;charset=utf-8')
    } catch (error) {
      // 下载被拦也要让用户拿到数据：弹出可选中的 CSV 文本
      setDialog({
        mode: 'text',
        title: '浏览器拦下了下载',
        message: '文本框已全选，按 Ctrl+C 复制后粘到表格软件里，另存为 .csv 即可。',
        text: csv,
        onOk: () => {},
      })
      return
    }
    // 明确反馈，避免"点了没反应"
    setDialog({
      mode: 'info',
      title: '税额表 CSV 已导出',
      message: '文件已下载。若没找到，点「显示文本」手动复制后另存为 .csv。',
      text: csv,
      onShowText: () => setDialog({
        mode: 'text', title: '手动复制 CSV',
        message: '文本框已全选，按 Ctrl+C 复制后粘到表格软件里。',
        text: csv, onOk: () => {},
      }),
      onOk: () => {},
    })
  }, [result, profile.meta.companyName, profile.meta.period])

  const onCopy = useCallback(async (kind) => {
    const text = kind === 'brief' ? renderBrief(result)
      : kind === 'worksheet' ? renderWorksheet(result)
        : renderReport(result)
    const ok = await copyText(text)
    if (ok) {
      // P1-1：报告说复制按钮「点了没反应」。弹一个明确的确认框，
      // 并提供「显示文本」兜底——webview 的剪贴板 API 不稳定，用户至少能手动拿到文本。
      setDialog({
        mode: 'info',
        title: kind === 'brief' ? '简报已复制' : kind === 'worksheet' ? '底稿已复制' : '报告已复制',
        message: `${t('copied')}　共 ${text.length} 字。若粘贴框里没有内容，点「显示文本」手动复制。`,
        confirmLabel: '知道了',
        text,
        onShowText: () => setDialog({
          mode: 'text',
          title: '手动复制',
          message: '文本框已全选，按 Ctrl+C 复制后粘到对话里。',
          text,
          onOk: () => {},
        }),
        onOk: () => {},
      })
    } else {
      setDialog({
        mode: 'text',
        title: '自动复制失败，请手动复制',
        message: '浏览器没给剪贴板权限。文本框已全选，按 Ctrl+C 复制后粘到对话里。',
        text,
        onOk: () => {},
      })
    }
  }, [result])

  /**
   * AI 复核：把用户的问题 + 本期测算简报预填到一个新会话的草稿里，
   * 由用户自己按发送。绝不自动发——避免未经确认地调用模型、扣积分。
   */
  const onSendToAi = useCallback(() => {
    const brief = renderBrief(result)
    const question = String(aiPrompt || '').trim()
      || '请按 tax-filing 的六步复核这份测算：指出算错的口径、漏算的税种，以及能合规优化的地方。'
    const prompt = `${question}\n\n—— 以下是本期测算数据 ——\n${brief}`
    if (!uiWorkspace || typeof uiWorkspace.startSession !== 'function') {
      // 没有会话服务：降级为复制，让用户手动粘进对话
      copyText(prompt).then((ok) => flash(ok ? '已复制问题与测算数据，请粘进对话发送' : '复制失败，请手动选择文本'))
      return
    }
    setDialog({
      mode: 'confirm',
      title: '发给 AI 复核',
      message: '会把你的问题和本期测算简报填进一个新会话的草稿里，不会自动发送、不会扣积分。确认后你在对话里按发送即可。',
      confirmLabel: '确认，填进新会话',
      onOk: () => {
        try {
          uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'append' })
          flash('已填进新会话草稿，去对话里按发送')
        } catch (error) {
          flash(`发起失败：${error instanceof Error ? error.message : String(error)}，已为你复制文本`)
          copyText(prompt)
        }
      },
    })
  }, [result, aiPrompt, uiWorkspace, flash])

  const onClear = useCallback(() => {
    setDialog({
      mode: 'confirm',
      title: '清空本次录入',
      message: t('clearConfirm'),
      confirmLabel: '确认清空',
      onOk: () => {
        // 只清空当前期间的录入，不删客户和期间结构
        mutateActiveProfile((profileCopy) => {
          const fresh = emptyProfile()
          fresh.meta = profileCopy.meta // 保留企业名、期间、编制人
          Object.keys(profileCopy).forEach((key) => {
            if (key !== 'meta') profileCopy[key] = fresh[key]
          })
        })
        flash('已清空本期间录入')
      },
    })
  }, [flash, mutateActiveProfile, t])

  /* ── 客户与期间 ── */

  const onAddClient = useCallback(() => {
    setDialog({
      mode: 'prompt',
      title: '新建客户',
      message: '一个客户下可以有多个申报期间，各自独立保存。',
      placeholder: '如：某某科技有限公司',
      onOk: (name) => {
        if (!name) return
        const { workspace: next, clientId: newId } = addClient(workspace, name)
        setWorkspace(next)
        const newClient = findClient(next, newId)
        const newPeriod = newClient?.periods?.[0]
        if (newPeriod) {
          setWorkspace((current) => upsertPeriodProfile(current, newId, newPeriod.id, {
            ...newPeriod.profile,
            meta: { ...newPeriod.profile.meta, companyName: name, period: newPeriod.label || newPeriod.profile.meta.period },
          }))
        }
        flash('已新建客户')
      },
    })
  }, [workspace, flash])

  const onAddPeriod = useCallback(() => {
    if (!clientId) return
    setDialog({
      mode: 'prompt',
      title: '新建期间',
      message: '建议按 2026-Q4 或 2026-11 的格式填，方便结转时自动识别跨年。',
      placeholder: '如：2026-Q4',
      defaultValue: nextPeriod(profile.meta.period) || '',
      onOk: (label) => {
        if (!label) return
        const { workspace: next } = addPeriod(workspace, clientId, label, profile)
        setWorkspace(next)
        flash(`已新建期间 ${label}：企业名、行业、身份、人数、资产等客户级信息已继承，收入合同等发生额从零开始`)
      },
    })
  }, [workspace, clientId, profile, flash])

  const onSwitchClient = useCallback((nextClientId) => {
    const client = findClient(workspace, nextClientId)
    if (!client) return
    setWorkspace(switchPeriod(workspace, nextClientId, client.periods[0]?.id))
    flash(`已切到客户「${client.name || '未命名'}」：各客户的数据分开存，切回来还在。`)
  }, [workspace, flash])

  const onSwitchPeriod = useCallback((nextPeriodId) => {
    setWorkspace(switchPeriod(workspace, clientId, nextPeriodId))
    const label = findClient(workspace, clientId)?.periods?.find((p) => p.id === nextPeriodId)?.label
    flash(`已切到期间「${label || '未命名'}」：各期间的录入分开存。`)
  }, [workspace, clientId, flash])

  const onRenameClient = useCallback(() => {
    if (!clientId) return
    setDialog({
      mode: 'prompt',
      title: '客户改名',
      message: '只改显示名，不动这个客户的收入和其他数据。',
      placeholder: '客户名称',
      defaultValue: client?.name || '',
      onOk: (name) => {
        if (!name) return
        setWorkspace(renameClient(workspace, clientId, name))
        flash('已改名')
      },
    })
  }, [workspace, clientId, client, flash])

  const doRollForward = useCallback(() => {
    const nextLabel = nextPeriod(profile.meta.period)
    const nextProfile = rollForwardFresh(profile, result, nextLabel)
    // 新期间放进同一客户
    const { workspace: afterAdd, periodId: newPeriodId } = addPeriod(workspace, clientId, nextLabel)
    const ws = upsertPeriodProfile(afterAdd, clientId, newPeriodId, nextProfile)
    setWorkspace(ws)

    // 结转附带的提醒（如亏损年限）要亮出来，不能静默存进 profile
    const notes = nextProfile.carryNotes || []
    // carryNotes 是一次性提醒，不随 profile 一直挂着
    delete nextProfile.carryNotes
    const ws2 = upsertPeriodProfile(ws, clientId, newPeriodId, nextProfile)
    setWorkspace(ws2)

    if (notes.length > 0) {
      setToast(`${t('rollDone')}　${notes.join('　')}`)
      setTimeout(() => setToast(''), 6000)
    } else {
      flash(t('rollDone'))
    }
  }, [clientId, profile, result, workspace, flash])

  const onRollForward = useCallback(() => {
    if (!clientId || !periodId) return
    setDialog({
      mode: 'confirm',
      title: '结转到下一期',
      message: t('rollConfirm'),
      confirmLabel: '确认结转',
      onOk: () => doRollForward(),
    })
  }, [clientId, periodId, t, doRollForward])

  const onSaveReview = useCallback((draft) => {
    if (!periodId) return
    saveReview(periodId, draft)
    // 触发 re-render 让复核区刷新
    setWorkspace((current) => ({ ...current }))
    flash('复核已记录')
  }, [periodId])

  /* ── 渲染 ── */

  const tabs = [
    { key: 'identity', label: t('tabProfile') },
    { key: 'revenue', label: t('tabRevenue') },
    { key: 'tax', label: t('tabTax') },
    { key: 'recon', label: t('tabRecon') },
    { key: 'report', label: t('tabReport') },
    { key: 'ai', label: t('tabAi') },
  ]

  return h('div', { className: 'tx-root' },
    h('div', { className: 'tx' },
    h('div', { className: 'tx-head' },
      h('div', null,
        h('h1', null, t('title')),
        h('p', { className: 'tx-sub' }, t('subtitle'))),
      h('div', { className: 'tx-actions' },
        h('button', { type: 'button', onClick: () => onCopy('brief'), className: 'tx-primary' }, t('copyBrief')),
        h('button', { type: 'button', onClick: onExportXlsx }, t('exportXlsx')),
        h('button', { type: 'button', onClick: () => fileRef.current && fileRef.current.click() }, t('import')),
        h('input', {
          ref: fileRef,
          type: 'file',
          accept: '.xlsx,.csv,.docx,.md,.txt,.pdf',
          style: { display: 'none' },
          onChange: onPickFile,
        }))),

    h('p', { className: 'tx-hint', style: { marginBottom: 10 } }, t('importHint')),

    h('div', { className: 'tx-tabs' }, tabs.map((item) => h('button', {
      key: item.key,
      type: 'button',
      'data-on': tab === item.key ? 'true' : 'false',
      onClick: () => setTab(item.key),
    }, item.label))),

    // 客户 / 期间切换条
    h('section', { className: 'tx-card', style: { marginBottom: 12 } },
      h('header', null, h('h2', null, '客户与期间')),
      h('div', { className: 'tx-grid', style: { alignItems: 'end' } },
        h(Field, { label: t('clientLabel') }, h(Select, {
          value: clientId || '',
          onChange: onSwitchClient,
          options: (workspace.clients || []).map((item) => ({ value: item.id, label: item.name || '未命名客户' })),
        })),
        h(Field, { label: t('periodLabel') }, h(Select, {
          value: periodId || '',
          onChange: onSwitchPeriod,
          options: (client?.periods || []).map((item) => ({ value: item.id, label: item.label || '未命名期间' })),
        })),
        h(Field, { label: '操作' }, h('div', { className: 'tx-actions' },
          h('button', { type: 'button', onClick: onRenameClient }, '改名'),
          h('button', { type: 'button', onClick: onAddClient }, t('addClient')),
          h('button', { type: 'button', onClick: onAddPeriod }, t('addPeriod')),
          h('button', {
            type: 'button',
            className: 'tx-primary',
            onClick: onRollForward,
            disabled: !profile.meta.period || !nextPeriod(profile.meta.period),
          }, t('rollNext'))))),
      h('p', { className: 'tx-hint' }, t('dataPrivacy'))),

    tab === 'identity' ? renderIdentity() : null,
    tab === 'revenue' ? renderRevenue() : null,
    tab === 'tax' ? renderTax() : null,
    tab === 'recon' ? renderRecon() : null,
    tab === 'report' ? renderReportTab() : null,
    tab === 'ai' ? renderAi() : null,

    h('div', { className: 'tx-fixed' },
      `${t('fixedLine')}　`,
      h('span', null, `${t('policyAsOf')} ${result.policyAsOf}。${t('fixedNote')}`)),

    toast ? h('div', { className: 'tx-toast' }, toast) : null
    ),

    dialog ? h(Dialog, {
      mode: dialog.mode,
      title: dialog.title,
      message: dialog.message,
      placeholder: dialog.placeholder,
      defaultValue: dialog.defaultValue,
      confirmLabel: dialog.confirmLabel,
      text: dialog.text,
      onShowText: dialog.onShowText,
      onOk: (value) => { setDialog(null); dialog.onOk(value) },
      onCancel: () => setDialog(null),
    }) : null)


  /* ───── ① 身份 ───── */
  function renderIdentity() {
    const identity = profile.identity
    return h('div', null,
      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('tabProfile'))),
        h('div', { className: 'tx-grid' },
          h(Field, { label: t('companyName'), span: 2 }, h(TextInput, {
            value: profile.meta.companyName,
            placeholder: '例如：杭州某某科技有限公司',
            onChange: (value) => update('meta.companyName', value),
          })),
          h(Field, { label: t('period') }, h(TextInput, {
            value: profile.meta.period,
            placeholder: '2026-Q4 或 2026-11',
            onChange: (value) => update('meta.period', value),
          })),
          h(Field, { label: t('preparer') }, h(TextInput, {
            value: profile.meta.preparer,
            placeholder: '',
            onChange: (value) => update('meta.preparer', value),
          })),
          h(Field, { label: t('industry') }, h(TextInput, {
            value: identity.industry,
            placeholder: '如：软件和信息技术服务',
            onChange: (value) => update('identity.industry', value),
          })),
          h(Field, { label: t('taxpayer') }, h(Select, {
            value: identity.taxpayer,
            onChange: (value) => {
              if (value === identity.taxpayer) return
              update('identity.taxpayer', value)
              flash('身份已切换：小规模填的收入行与一般纳税人填的销项/进项是分开存的，切回来还在，不是数据丢了。')
            },
            options: [
              { value: 'small', label: t('taxpayerSmall') },
              { value: 'general', label: t('taxpayerGeneral') },
            ],
          })),
          h(Field, { label: t('cycle') }, h(Select, {
            value: identity.cycle,
            onChange: (value) => update('identity.cycle', value),
            options: [
              { value: 'quarter', label: t('cycleQuarter') },
              { value: 'month', label: t('cycleMonth') },
            ],
          })),
          h(Field, { label: t('cityLevel') }, h(Select, {
            value: identity.cityLevel,
            onChange: (value) => update('identity.cityLevel', value),
            options: [
              { value: 'city', label: t('cityCity') },
              { value: 'county', label: t('cityCounty') },
              { value: 'other', label: t('cityOther') },
            ],
          })),
          h(Field, { label: t('employeeCount') }, h(NumberInput, {
            value: identity.employeeCount,
            step: '1',
            onChange: (value) => update('identity.employeeCount', value),
          })),
          h(Field, { label: t('assetTotal') }, h(NumberInput, {
            value: identity.assetTotal,
            onChange: (value) => update('identity.assetTotal', value),
          })))),
      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '资格与优惠')),
        h('div', { className: 'tx-grid' },
          h('label', { className: 'tx-field' }, h('span', null, t('highTech')),
            h('div', null, h(Check, { checked: identity.highTech, onChange: (value) => update('identity.highTech', value) }))),
          h('label', { className: 'tx-field' }, h('span', null, t('restricted')),
            h('div', null, h(Check, { checked: identity.restrictedIndustry, onChange: (value) => update('identity.restrictedIndustry', value) }))),
          h('label', { className: 'tx-field' }, h('span', null, t('halve')),
            h('div', null, h(Check, { checked: profile.halve, onChange: (value) => update('halve', value) }))),
          h('label', { className: 'tx-field' }, h('span', null, '做汇算清缴（不只是预缴）'),
            h('div', null, h(Check, { checked: profile.citAnnual, onChange: (value) => update('citAnnual', value) })))),
        h('p', { className: 'tx-hint' }, t('halveNote'))),
      h('div', { className: 'tx-kpis' },
        h(Kpi, { label: t('totalPayable'), value: fmt(result.totals.payable), tone: 'accent' }),
        h(Kpi, { label: t('grossTax'), value: fmt(result.totals.gross) }),
        h(Kpi, { label: t('reliefTotal'), value: fmt(result.totals.relief), tone: result.totals.relief > 0 ? 'good' : undefined }),
        h(Kpi, {
          label: '勾稽',
          value: result.reconciliation.summary.total === 0 ? '—' : `${result.reconciliation.summary.high} 高危`,
          tone: result.reconciliation.summary.high > 0 ? 'bad' : (result.reconciliation.summary.warned > 0 ? 'warn' : 'good'),
        })))
  }

  /* ───── ② 收入 ───── */
  function renderRevenue() {
    const isSmall = profile.identity.taxpayer !== 'general'
    return h('div', null,
      h('section', { className: 'tx-card' },
        h('header', null,
          h('h2', null, isSmall ? t('items') : t('outputs')),
          h('div', { className: 'tx-actions' },
            isSmall
              ? h('button', { type: 'button', onClick: () => pushRow('revenue.items', { name: '', amount: '', inclusive: false, rate: '1%', specialInvoice: false, category: '' }) }, t('addItem'))
              : h('button', { type: 'button', onClick: () => pushRow('revenue.outputs', { name: '', net: '', rate: '13%' }) }, t('addItem')),
            h('button', { type: 'button', onClick: () => onDownloadTemplate(isSmall ? 'revenue' : 'input') }, t('downloadTemplate')))),
        isSmall ? renderSmallItems() : renderOutputs(),
        h('p', { className: 'tx-hint' }, `${t('thresholdHint')} ${t('specialHint')}`)),

      isSmall ? null : h('section', { className: 'tx-card' },
        h('header', null,
          h('h2', null, t('inputs')),
          h('div', { className: 'tx-actions' },
            h('button', {
              type: 'button',
              onClick: () => pushRow('revenue.inputs', { name: '', net: '', rate: '13%', nonDeductible: '', reason: '' }),
            }, t('addInput')),
            h('button', { type: 'button', onClick: () => onDownloadTemplate('input') }, t('downloadTemplate')))),
        renderInputs(),
        h('div', { className: 'tx-grid', style: { marginTop: 10 } },
          h(Field, { label: t('carryForward') }, h(NumberInput, {
            value: profile.revenue.carryForward,
            onChange: (value) => update('revenue.carryForward', value),
          })),
          h(Field, { label: t('addDeductionRate') }, h(NumberInput, {
            value: profile.revenue.addDeductionRate,
            placeholder: '如 5 表示 5%',
            onChange: (value) => update('revenue.addDeductionRate', value),
          })))),

      h('section', { className: 'tx-card' },
        h('header', null,
          h('h2', null, t('stamps')),
          h('div', { className: 'tx-actions' },
            h('button', { type: 'button', onClick: () => pushRow('stamps', { kind: 'sale', amount: '', vatSeparated: true, vatAmount: '' }) }, t('addStamp')),
            h('button', { type: 'button', onClick: () => onDownloadTemplate('stamp') }, t('downloadTemplate')))),
        renderStamps(),
        h('p', { className: 'tx-hint' }, '合同明确列明增值税款的，计税依据不含税款。一行字的差别，租赁合同能差上千元。')),

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '其他税种（有就填，没有留空）')),
        renderOthers()),

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '工资与个税')),
        renderPayroll()))
  }

  function renderSmallItems() {
    const items = profile.revenue.items || []
    if (items.length === 0) return h('div', { className: 'tx-empty' }, t('itemsEmpty'))
    return h('div', null, items.map((row, index) => h('div', { className: 'tx-row', key: index },
      h(Field, { label: t('itemName') }, h(TextInput, { value: row.name, onChange: (value) => updateRow('revenue.items', index, 'name', value) })),
      h(Field, { label: t('amount') }, h(NumberInput, { value: row.amount, onChange: (value) => updateRow('revenue.items', index, 'amount', value) })),
      h(Field, { label: t('rate') }, h(Select, {
        value: row.rate || '1%',
        onChange: (value) => updateRow('revenue.items', index, 'rate', value),
        options: [
          { value: '1%', label: '1%（减按）' },
          { value: '3%', label: '3%' },
          { value: '5%', label: '5%（老项目）' },
        ],
      })),
      h(Field, { label: t('inclusive') }, h(Check, { checked: row.inclusive, onChange: (value) => updateRow('revenue.items', index, 'inclusive', value) })),
      h(Field, { label: t('special') }, h(Check, { checked: row.specialInvoice, onChange: (value) => updateRow('revenue.items', index, 'specialInvoice', value) })),
      h('button', { type: 'button', className: 'tx-ghost tx-danger', onClick: () => removeRow('revenue.items', index) }, t('remove')))))
  }

  function renderOutputs() {
    const rows = profile.revenue.outputs || []
    if (rows.length === 0) return h('div', { className: 'tx-empty' }, t('itemsEmpty'))
    return h('div', null, rows.map((row, index) => h('div', { className: 'tx-row-5 tx-row', key: index },
      h(Field, { label: t('itemName') }, h(TextInput, { value: row.name, onChange: (value) => updateRow('revenue.outputs', index, 'name', value) })),
      h(Field, { label: '不含税销售额' }, h(NumberInput, { value: row.net, onChange: (value) => updateRow('revenue.outputs', index, 'net', value) })),
      h(Field, { label: t('inputRate') }, h(Select, {
        value: row.rate || '13%',
        onChange: (value) => updateRow('revenue.outputs', index, 'rate', value),
        options: [
          { value: '13%', label: '13%' },
          { value: '9%', label: '9%' },
          { value: '6%', label: '6%' },
          { value: '0%', label: '0%' },
        ],
      })),
      h(Field, { label: '销项税额' }, h('div', { style: { fontSize: 13, paddingTop: 6 } }, fmt(Number(row.net) * Number(String(row.rate || '13%').replace('%', '')) / 100))),
      h('button', { type: 'button', className: 'tx-ghost tx-danger', onClick: () => removeRow('revenue.outputs', index) }, t('remove')))))
  }

  function renderInputs() {
    const rows = profile.revenue.inputs || []
    if (rows.length === 0) return h('div', { className: 'tx-empty' }, '还没有进项。一般纳税人填了销项不填进项，会算出一个虚高的应纳额。')
    return h('div', null, rows.map((row, index) => h('div', { className: 'tx-row', key: index },
      h(Field, { label: t('itemName') }, h(TextInput, { value: row.name, onChange: (value) => updateRow('revenue.inputs', index, 'name', value) })),
      h(Field, { label: '不含税金额' }, h(NumberInput, { value: row.net, onChange: (value) => updateRow('revenue.inputs', index, 'net', value) })),
      h(Field, { label: t('inputRate') }, h(Select, {
        value: row.rate || '13%',
        onChange: (value) => updateRow('revenue.inputs', index, 'rate', value),
        options: [
          { value: '13%', label: '13%' },
          { value: '9%', label: '9%' },
          { value: '6%', label: '6%' },
          { value: '3%', label: '3%' },
          { value: '1%', label: '1%' },
          { value: 'calc', label: '计算抵扣' },
        ],
      })),
      h(Field, { label: t('blocked') }, h(NumberInput, { value: row.nonDeductible, onChange: (value) => updateRow('revenue.inputs', index, 'nonDeductible', value) })),
      h(Field, { label: t('reason') }, h(TextInput, { value: row.reason, placeholder: '集体福利/免税项目', onChange: (value) => updateRow('revenue.inputs', index, 'reason', value) })),
      h('button', { type: 'button', className: 'tx-ghost tx-danger', onClick: () => removeRow('revenue.inputs', index) }, t('remove')))))
  }

  function renderStamps() {
    const rows = profile.stamps || []
    if (rows.length === 0) return h('div', { className: 'tx-empty' }, '还没有合同。印花税是最容易漏缴的小税种，金额小但漏缴率高。')
    const kinds = [
      { value: 'sale', label: '买卖合同 0.3‰' },
      { value: 'contract', label: '承揽合同 0.3‰' },
      { value: 'construction', label: '建设工程合同 0.3‰' },
      { value: 'transport', label: '运输合同 0.3‰' },
      { value: 'technology', label: '技术合同 0.3‰' },
      { value: 'lease', label: '租赁合同 1‰' },
      { value: 'loan', label: '借款合同 0.05‰' },
      { value: 'book', label: '营业账簿 0.25‰' },
      { value: 'equityTransfer', label: '股权转让 0.5‰' },
      { value: 'ipTransfer', label: '知识产权转让 0.3‰' },
    ]
    return h('div', null, rows.map((row, index) => h('div', null,
      h('div', { className: 'tx-row-4 tx-row', key: index },
        h(Field, { label: t('stampKind') }, h(Select, {
          value: row.kind || 'sale',
          onChange: (value) => updateRow('stamps', index, 'kind', value),
          options: kinds,
        })),
        h(Field, { label: `${t('stampAmount')}（含税填含税额）` }, h(NumberInput, { value: row.amount, onChange: (value) => updateRow('stamps', index, 'amount', value) })),
        h(Field, { label: t('vatSeparated') }, h(Check, { checked: row.vatSeparated, onChange: (value) => updateRow('stamps', index, 'vatSeparated', value) })),
        h('button', { type: 'button', className: 'tx-ghost tx-danger', onClick: () => removeRow('stamps', index) }, t('remove'))),
      row.vatSeparated
        ? h('div', { className: 'tx-grid', style: { marginTop: 4, marginBottom: 8 } },
          h(Field, { label: '合同列明的增值税额' }, h(NumberInput, {
            value: row.vatAmount,
            placeholder: '按合同上实际写明的税额填，不填则按含税额全额计税',
            onChange: (value) => updateRow('stamps', index, 'vatAmount', value),
          })))
        : null)))
  }

  function renderOthers() {
    const property = profile.property || { fromValue: {}, fromRent: [] }
    const landUse = profile.landUse || []
    const lat = profile.lat || {}
    return h('div', null,
      h('h3', null, '房产税'),
      h('div', { className: 'tx-grid' },
        h(Field, { label: '房产原值（含地价）' }, h(NumberInput, {
          value: property.fromValue?.originalValue,
          onChange: (value) => update('property.fromValue.originalValue', value),
        })),
        h(Field, { label: '扣除比例 %' }, h(NumberInput, {
          value: property.fromValue?.deductRate,
          placeholder: '默认 30',
          onChange: (value) => update('property.fromValue.deductRate', value),
        })),
        h(Field, { label: '计征月份' }, h(NumberInput, {
          value: property.fromValue?.months,
          placeholder: '默认 12',
          step: '1',
          onChange: (value) => update('property.fromValue.months', value),
        })),
        h(Field, { label: '原值已含地价' }, h(Check, {
          checked: property.fromValue?.landIncluded !== false,
          onChange: (value) => update('property.fromValue.landIncluded', value),
        }))),

      h('h3', { style: { marginTop: 12 } }, '城镇土地使用税'),
      h('div', { className: 'tx-row-4 tx-row' },
        h(Field, { label: '土地名称' }, h(TextInput, {
          value: landUse[0]?.name || '',
          onChange: (value) => {
            if (landUse.length === 0) pushRow('landUse', { name: value, area: '', unitTax: '', months: 12 })
            else updateRow('landUse', 0, 'name', value)
          },
        })),
        h(Field, { label: '面积（㎡）' }, h(NumberInput, {
          value: landUse[0]?.area || '',
          onChange: (value) => {
            if (landUse.length === 0) pushRow('landUse', { name: '', area: value, unitTax: '', months: 12 })
            else updateRow('landUse', 0, 'area', value)
          },
        })),
        h(Field, { label: '单位税额（元/㎡·年）' }, h(NumberInput, {
          value: landUse[0]?.unitTax || '',
          onChange: (value) => {
            if (landUse.length === 0) pushRow('landUse', { name: '', area: '', unitTax: value, months: 12 })
            else updateRow('landUse', 0, 'unitTax', value)
          },
        })),
        h('span', null)),

      h('h3', { style: { marginTop: 12 } }, '土地增值税'),
      h('div', { className: 'tx-grid' },
        h(Field, { label: '转让收入（不含增值税）' }, h(NumberInput, { value: lat.transferIncome, onChange: (value) => update('lat.transferIncome', value) })),
        h(Field, { label: '扣除项目合计' }, h(NumberInput, { value: lat.deductible, onChange: (value) => update('lat.deductible', value) })),
        h(Field, { label: '普通住宅' }, h(Check, { checked: lat.ordinaryHousing, onChange: (value) => update('lat.ordinaryHousing', value) })),
        h(Field, { label: '旧房转让' }, h(Check, { checked: lat.oldHouse, onChange: (value) => update('lat.oldHouse', value) }))))
  }

  function renderPayroll() {
    const payroll = profile.payroll || {}
    const specialKeys = [
      { key: 'infant', label: '婴幼儿照护 2000/孩' },
      { key: 'education', label: '子女教育 2000/孩' },
      { key: 'continuing', label: '继续教育 400' },
      { key: 'housingLoan', label: '房贷款利息 1000' },
      { key: 'housingRent', label: '住房租金 1500' },
      { key: 'elderly', label: '赡养老人 3000' },
    ]
    return h('div', null,
      h('div', { className: 'tx-grid' },
        h(Field, { label: '本年度第几个月' }, h(NumberInput, { value: payroll.month, step: '1', min: '1', onChange: (value) => update('payroll.month', value) })),
        h(Field, { label: '本月工资收入' }, h(NumberInput, { value: payroll.monthlyIncome, onChange: (value) => update('payroll.monthlyIncome', value) })),
        h(Field, { label: '累计专项扣除（三险一金）' }, h(NumberInput, { value: payroll.cumulativeSpecial, onChange: (value) => update('payroll.cumulativeSpecial', value) })),
        h(Field, { label: '累计已预扣预缴' }, h(NumberInput, { value: payroll.cumulativePrepaid, onChange: (value) => update('payroll.cumulativePrepaid', value) })),
        h(Field, { label: '年终奖金额' }, h(NumberInput, { value: payroll.bonus, onChange: (value) => update('payroll.bonus', value) })),
        h(Field, { label: '不含奖金的年度应纳税所得额' }, h(NumberInput, { value: payroll.annualTaxable, onChange: (value) => update('payroll.annualTaxable', value) }))),

      h('h3', { style: { marginTop: 12 } }, '专项附加扣除（勾选即按月计）'),
      h('div', { className: 'tx-grid' }, specialKeys.map((item) => h('label', { className: 'tx-field', key: item.key },
        h('span', null, item.label),
        h(Check, {
          checked: Boolean(payroll.specialAddItems && payroll.specialAddItems[item.key]),
          onChange: (checked) => {
            const next = { ...(payroll.specialAddItems || {}) }
            if (checked) next[item.key] = { count: 1, share: 1 }
            else delete next[item.key]
            update('payroll.specialAddItems', next)
          },
        })))),
      h('p', { className: 'tx-hint' }, '住房贷款利息与住房租金不可同时享受；婴幼儿照护与子女教育是父母各 50% 或一方 100%，一年内不得变更。'))
  }

  /* ───── ③ 税额表 ───── */
  function renderTax() {
    return h('div', null,
      h('div', { className: 'tx-kpis' },
        h(Kpi, { label: t('totalPayable'), value: fmt(result.totals.payable), tone: 'accent' }),
        h(Kpi, { label: t('grossTax'), value: fmt(result.totals.gross) }),
        h(Kpi, { label: t('reliefTotal'), value: fmt(result.totals.relief), tone: result.totals.relief > 0 ? 'good' : undefined }),
        h(Kpi, { label: '税种数', value: String(result.taxCount ?? result.composition.length) })),

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '税额表')),
        h('div', { className: 'tx-scroll' },
          h('table', { className: 'tx-table' },
            h('thead', null, h('tr', null,
              h('th', null, t('lineTax')),
              h('th', null, t('lineItem')),
              h('th', { className: 'num' }, t('lineBasis')),
              h('th', null, t('lineRate')),
              h('th', { className: 'num' }, t('lineGross')),
              h('th', { className: 'num' }, t('lineRelief')),
              h('th', { className: 'num' }, t('linePayable')))),
            h('tbody', null,
              result.lines
                .filter((line) => !(line.component !== true
                  && line.gross === 0 && line.relief === 0 && line.payable === 0
                  && /应纳税所得额/.test(line.item)))
                .map((line, index) => h('tr', { key: index, style: line.component === true ? { color: 'var(--tx-muted)' } : undefined },
                  h('td', null, line.component === true ? `${line.tax}（过程）` : line.tax),
                  h('td', null, line.item),
                  h('td', { className: 'num' }, fmt(line.basis)),
                  h('td', null, line.rateNote || (line.rate !== null ? pct(line.rate) : '—')),
                  h('td', { className: 'num' }, fmt(line.gross)),
                  h('td', { className: 'num' }, fmt(line.relief)),
                  h('td', { className: 'num' }, fmt(line.payable)))),
              h('tr', { className: 'sum' },
                h('td', { colSpan: 4 }, '合计'),
                h('td', { className: 'num' }, fmt(result.totals.gross)),
                h('td', { className: 'num' }, fmt(result.totals.relief)),
                h('td', { className: 'num' }, fmt(result.totals.payable))))))),

      result.composition.length > 0 ? h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('composition'))),
        h('div', { className: 'tx-scroll' },
          h('table', { className: 'tx-table' },
            h('thead', null, h('tr', null, h('th', null, '税种'), h('th', { className: 'num' }, '金额'), h('th', { className: 'num' }, '占比'))),
            h('tbody', null, result.composition.map((row) => h('tr', { key: row.tax },
              h('td', null, row.tax),
              h('td', { className: 'num' }, fmt(row.amount)),
              h('td', { className: 'num' }, pct(row.share)))))))) : null,

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('steps'))),
        h('div', { className: 'tx-steps' }, result.steps.map((step) => h('div', { className: 'tx-step', key: step.step },
          h('b', null, `第 ${step.step} 步 · ${step.title}`),
          h('ul', null, step.facts.filter(Boolean).map((fact, index) => h('li', { key: index }, fact)),
            (step.warn || []).map((warn, index) => h('li', { key: `w${index}`, style: { color: 'var(--tx-danger)' } }, `⚠️ ${warn}`))))))),

      result.warnings.length > 0 ? h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('warnings'))),
        h('div', { className: 'tx-warnbox' },
          h('ol', null, result.warnings.map((warn, index) => h('li', { key: index }, warn))))) : null,

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '导出')),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', onClick: onExportXlsx, className: 'tx-primary' }, t('exportXlsx')),
          h('button', { type: 'button', onClick: onExportCsv }, t('exportCsv')),
          h('button', { type: 'button', onClick: () => onCopy('worksheet') }, t('copyWorksheet')),
          h('button', { type: 'button', onClick: () => onCopy('brief'), className: 'tx-primary' }, t('copyBrief')))))
  }

  /* ───── ④ 勾稽 ───── */
  function renderRecon() {
    const findings = result.reconciliation.findings
    const summary = result.reconciliation.summary
    const st = profile.statements

    return h('div', null,
      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('tabRecon'))),
        h('p', { className: 'tx-finding-hint tx-note' }, t('reconHint')),
        h('div', { className: 'tx-grid' },
          h(Field, { label: '利润表·营业收入' }, h(NumberInput, { value: st.income.revenue, onChange: (value) => update('statements.income.revenue', value) })),
          h(Field, { label: '利润表·营业成本' }, h(NumberInput, { value: st.income.cost, onChange: (value) => update('statements.income.cost', value) })),
          h(Field, { label: '利润表·利润总额' }, h(NumberInput, { value: st.income.totalProfit, onChange: (value) => update('statements.income.totalProfit', value) })),
          h(Field, { label: '增值税申报销售额' }, h(NumberInput, { value: st.vatDeclared.declaredSales, onChange: (value) => update('statements.vatDeclared.declaredSales', value) })),
          h(Field, { label: '增值税申报进项税额' }, h(NumberInput, { value: st.vatDeclared.inputTax, onChange: (value) => update('statements.vatDeclared.inputTax', value) })),
          h(Field, { label: '未开票收入' }, h(NumberInput, { value: st.vatDeclared.unInvoicedSales, onChange: (value) => update('statements.vatDeclared.unInvoicedSales', value) })),
          h(Field, { label: '账面工资总额' }, h(NumberInput, { value: st.payrollDeclared.totalWage, onChange: (value) => update('statements.payrollDeclared.totalWage', value) })),
          h(Field, { label: '个税申报工资' }, h(NumberInput, { value: st.payrollDeclared.iitWage, onChange: (value) => update('statements.payrollDeclared.iitWage', value) })),
          h(Field, { label: '个税申报人数' }, h(NumberInput, { value: st.payrollDeclared.iitHeadcount, step: '1', onChange: (value) => update('statements.payrollDeclared.iitHeadcount', value) })),
          h(Field, { label: '社保缴纳人数' }, h(NumberInput, { value: st.payrollDeclared.socialHeadcount, step: '1', onChange: (value) => update('statements.payrollDeclared.socialHeadcount', value) })),
          h(Field, { label: '对公账户流入合计' }, h(NumberInput, { value: st.bank.totalInflow, onChange: (value) => update('statements.bank.totalInflow', value) })),
          h(Field, { label: '房产账面原值' }, h(NumberInput, { value: st.property.originalValue, onChange: (value) => update('statements.property.originalValue', value) })),
          h(Field, { label: '房产税计税原值' }, h(NumberInput, { value: st.property.taxOriginalValue, onChange: (value) => update('statements.property.taxOriginalValue', value) })))),
      findings.length > 0 ? h('div', { className: 'tx-kpis' },
        h(Kpi, { label: '勾稽组数', value: String(summary.total) }),
        h(Kpi, { label: '高危', value: String(summary.high), tone: summary.high > 0 ? 'bad' : 'good' }),
        h(Kpi, { label: '关注', value: String(summary.warned), tone: summary.warned > 0 ? 'warn' : undefined }),
        h(Kpi, { label: '合计影响', value: fmt(summary.affectedAmount) })) : null,
      findings.length === 0 ? h('div', { className: 'tx-card' }, h('div', { className: 'tx-empty' }, t('reconEmpty'))) : null,
      findings.length > 0 ? h('div', { className: 'tx-card' }, h('header', null, h('h2', null, t('finding'))) 
        , findings.map((finding) => h('div', { key: finding.id, className: 'tx-finding', 'data-sev': finding.severity },
          h('h3', null,
            h('span', { className: 'tx-chip', 'data-tone': finding.severity === 'high' ? 'bad' : (finding.severity === 'warn' ? 'warn' : 'good') },
              finding.severity === 'high' ? t('sevHigh') : (finding.severity === 'warn' ? t('sevWarn') : t('sevOk'))),
            finding.title,
            h('span', { className: 'tx-note' }, finding.id)),
          h('div', { className: 'tx-eq' }, finding.equation),
          h('dl', null,
            h('dt', null, t('diffAmount')),
            h('dd', null, fmt(finding.diff)),
            h('dt', null, t('causes')),
            h('dd', null, finding.causes.join('；')),
            h('dt', null, t('needs')),
            h('dd', null, finding.needs.join('、')),
            h('dt', null, t('ifUnexplained')),
            h('dd', null, finding.ifUnexplained))))) : null)
  }

  /* ───── ⑤ 报告 ───── */
  function renderReportTab() {
    // 预览不藏在按钮后面：底稿与报告是这一页的主体内容，默认就展开。
    // 之前做成"点按钮才显示"，按钮状态和滚动位置一配合就变成点了没反应，
    // 与其猜状态，不如让它一直在。
    const previewCard = h('section', { className: 'tx-card' },
      h('header', null,
        h('h2', null, t('previewWorksheet')),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', onClick: () => onCopy('worksheet') }, '复制这份底稿'))),
      h('pre', { className: 'tx-raw' }, renderWorksheet(result)))

    const reportCard = h('section', { className: 'tx-card' },
      h('header', null,
        h('h2', null, t('previewReport')),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', onClick: () => onCopy('report') }, '复制这份报告'))),
      h('pre', { className: 'tx-raw' }, renderReport(result)))

    // 复核留痕：这期的核对了没有、结论是什么
    const reviewCard = h('section', { className: 'tx-card' },
      h('header', null, h('h2', null, '复核留痕')),
      review
        ? h('div', null,
          h('div', { className: 'tx-kpis' },
            h(Kpi, { label: '结论', value: review.verdict || '未定', tone: review.verdict === '通过' ? 'good' : (review.verdict === '需整改' ? 'bad' : 'warn') }),
            h(Kpi, { label: '复核人', value: review.reviewer || '未填' }),
            h(Kpi, { label: '时间', value: (review.at || '').slice(0, 10) })),
          h('p', { className: 'tx-note', style: { marginBottom: 6 } }, review.note || ''),
          h('p', { className: 'tx-hint' }, '完成标志必须是能拿出来的东西：核了哪几项、结论哪档、谁核的。留在这里，客户来问时能对得上。'))
        : h('div', null,
          h('p', { className: 'tx-hint', style: { marginBottom: 8 } }, '这期还没留复核记录。核完填一句：核了哪几项、结论、谁核的。'),
          h(ReviewForm, { onSave: onSaveReview, defaultReviewer: profile.meta.preparer })))

    return h('div', null,
      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('tabReport'))),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', onClick: () => onCopy('brief'), className: 'tx-primary' }, t('copyBrief')),
          h('button', { type: 'button', onClick: () => onCopy('worksheet') }, t('copyWorksheet')),
          h('button', { type: 'button', onClick: () => onCopy('report') }, t('copyReport')),
          h('button', { type: 'button', onClick: onExportXlsx }, t('exportXlsx')),
          h('button', { type: 'button', onClick: onExportCsv }, t('exportCsv'))),
        h('p', { className: 'tx-hint' }, '复制出去的简报可以直接发给客户或留给复核人；里面只有测算事实与待核提示，不含给模型的操作指令。')),

      reviewCard,

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, t('scoreTitle')), h('span', { className: 'tx-chip', 'data-tone': result.score.high > 0 ? 'bad' : (result.score.warn > 0 ? 'warn' : 'good') }, result.score.level)),
        h('div', { className: 'tx-kpis' },
          h(Kpi, { label: '已判定项', value: String(result.score.evaluated) }),
          h(Kpi, { label: t('scoreOk'), value: String(result.score.ok) }),
          h(Kpi, { label: t('scoreWarn'), value: String(result.score.warn), tone: result.score.warn > 0 ? 'warn' : undefined }),
          h(Kpi, { label: t('scoreHigh'), value: String(result.score.high), tone: result.score.high > 0 ? 'bad' : undefined }),
          h(Kpi, { label: '未判定', value: String(result.score.skipped) })),
        h('p', { className: 'tx-hint' }, '只要有红灯项，分数即作废，直接按高风险处理。分数可以补，红线补不了。'),
        // 这张表很长；限定高度让它自己滚，免得把底稿和报告挤到看不见的地方
        h('div', { className: 'tx-scroll', style: { maxHeight: 420, overflowY: 'auto', marginTop: 8 } },
          h('table', { className: 'tx-table' },
            h('thead', null, h('tr', null, h('th', null, '编号'), h('th', null, '维度'), h('th', null, '检查项'), h('th', null, '状态'), h('th', null, '说明'))),
            h('tbody', null, result.checklist.map((row) => h('tr', { key: row.id },
              h('td', null, row.id),
              h('td', null, row.dimension),
              h('td', null, row.item),
              h('td', null, h('span', {
                className: 'tx-chip',
                'data-tone': row.status === 'high' ? 'bad' : (row.status === 'warn' ? 'warn' : (row.status === 'ok' ? 'good' : undefined)),
              }, row.status === 'high' ? t('scoreHigh') : (row.status === 'warn' ? t('scoreWarn') : (row.status === 'ok' ? t('scoreOk') : t('scoreSkip')))),
              h('td', { className: 'tx-note' }, row.note || ''))))))),

      previewCard,
      reportCard,

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '清空')),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', className: 'tx-danger', onClick: onClear }, t('clear'))),
        h('p', { className: 'tx-hint' }, '数据只存在本机浏览器 localStorage，不上传任何第三方。清空后不可恢复。'))))
  }

  /** ⑥ AI 复核：把问题 + 本期简报填进新会话草稿，用户自己发送。 */
  function renderAi() {
    return h('div', null,
      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, 'AI 复核')),
        h('p', { className: 'tx-hint', style: { marginBottom: 10 } },
          '把本期测算交给 AI 复核。这里只把问题和数据填进一个新会话的草稿，不会自动发送——你在对话里确认后再按发送，积分由你掌控。'),
        h('label', { className: 'tx-field', style: { marginBottom: 10 } },
          h('span', null, '你想问什么'),
          h('textarea', {
            value: aiPrompt,
            placeholder: '例如：帮我核一遍房产税的减半和按季分摊对不对，还有没有漏掉的税种？',
            style: { minHeight: 120 },
            onChange: (event) => setAiPrompt(event.target.value),
          })),
        h('div', { className: 'tx-actions' },
          h('button', { type: 'button', className: 'tx-primary', onClick: onSendToAi }, '发给 AI 复核（新会话）'),
          h('button', {
            type: 'button',
            onClick: () => {
              const text = `${aiPrompt || '请复核本期测算'}\n\n${renderBrief(result)}`
              copyText(text).then((ok) => flash(ok ? '已复制，粘进对话发送' : '复制失败'))
            },
          }, '复制问题与数据')),
        h('p', { className: 'tx-hint', style: { marginTop: 10 } },
          uiWorkspace
            ? '会话服务可用：点第一个按钮会新开会话并预填，你按发送即可。'
            : '当前没有会话服务，只能用「复制问题与数据」手动粘进对话。')),

      h('section', { className: 'tx-card' },
        h('header', null, h('h2', null, '本期将一起发给 AI 的数据')),
        h('pre', { className: 'tx-raw', style: { maxHeight: 360 } }, renderBrief(result)),
        h('p', { className: 'tx-hint' }, '上面是即将随问题一起填入草稿的测算简报。发送前可以在对话里删掉不想给模型的部分。')))
  }
}

/* ────────────────────────── 复核表单 ────────────────────────── */

function ReviewForm(props) {
  const [verdict, setVerdict] = useState('通过')
  const [reviewer, setReviewer] = useState(props.defaultReviewer || '')
  const [note, setNote] = useState('')

  return h('div', null,
    h('div', { className: 'tx-grid', style: { marginBottom: 8 } },
      h(Field, { label: '结论' }, h(Select, {
        value: verdict,
        onChange: setVerdict,
        options: [
          { value: '通过', label: '通过' },
          { value: '有条件通过', label: '有条件通过' },
          { value: '需整改', label: '需整改' },
          { value: '退回', label: '退回' },
        ],
      })),
      h(Field, { label: '复核人' }, h('input', {
        type: 'text',
        value: reviewer,
        placeholder: '谁核的',
        onChange: (event) => setReviewer(event.target.value),
      }))),
    h('label', { className: 'tx-field', style: { marginBottom: 8 } },
      h('span', null, '核了哪几项（留下可追溯的记录）'),
      h('textarea', {
        value: note,
        placeholder: '例如：核了销项与进项勾稽、小微三项指标、个税累计预扣，结论通过。',
        onChange: (event) => setNote(event.target.value),
      })),
    h('button', {
      type: 'button',
      className: 'tx-primary',
      onClick: () => props.onSave({ verdict, reviewer, note }),
    }, '记录复核'))
}

/* ────────────────────────── 插槽注册 ────────────────────────── */

const inject = ['slots']

function apply(ctx) {
  // uiWorkspace 是 DSH core client 服务：startSession 把 prompt 预填到新会话草稿，
  // 由用户自己按发送——不擅自调用模型、不扣积分。取不到时面板的 AI 页会降级为"复制文本"。
  hostUiWorkspace = ctx.uiWorkspace
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PLUGIN_ID }, Workbench))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: PLUGIN_ID,
    order: 58,
    label: () => t('panel'),
  }, Icon))
}

function Icon(props) {
  const size = (props && props.size) || 20
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
    // 天平：一条横梁、一个支点、两个托盘
    h('path', {
      d: 'M12 4v13M8 20h8M5 9h14M5 9l-2.5 4.5a3 3 0 0 0 5 0L5 9zM19 9l-2.5 4.5a3 3 0 0 0 5 0L19 9z',
      stroke: 'currentColor',
      strokeWidth: 1.7,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
    }))
}


      module.exports = { apply, inject, name: PLUGIN_ID }
      return module.exports
    }
  }

  window.__ModuleLoader__.load({ id: "dsh-taxscale", factory: makeFactory() })
})()
