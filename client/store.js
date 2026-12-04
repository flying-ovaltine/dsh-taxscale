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
export function emptyProfile() {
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

export function emptyWorkspace() {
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

export function loadWorkspace() {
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

export function saveWorkspace(workspace) {
  try {
    localStorage.setItem(V2_KEY, JSON.stringify(workspace))
    return true
  } catch {
    return false
  }
}

export function clearWorkspace() {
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

export function findClient(workspace, clientId) {
  return (workspace.clients || []).find((client) => client.id === clientId)
}

export function findPeriod(client, periodId) {
  return (client?.periods || []).find((period) => period.id === periodId)
}

export function activePeriod(workspace) {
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
export function switchPeriod(workspace, clientId, periodId) {
  const client = findClient(workspace, clientId)
  const period = findPeriod(client, periodId)
  if (!period) return workspace
  return { ...workspace, active: { clientId, periodId } }
}

/** 新增一个客户，返回新 workspace 与客户 id。 */
export function addClient(workspace, name) {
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
export function inheritProfile(template, label) {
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
export function addPeriod(workspace, clientId, label, templateProfile) {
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
export function upsertPeriodProfile(workspace, clientId, periodId, profile) {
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
export function renameClient(workspace, clientId, name) {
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
export function loadReview(periodId) {
  try {
    const raw = localStorage.getItem(REVIEW_KEY)
    if (!raw) return null
    const all = JSON.parse(raw)
    return all[periodId] || null
  } catch {
    return null
  }
}

export function saveReview(periodId, review) {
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
export function clean(value) {
  if (value === '' || value === null || value === undefined) return undefined
  if (typeof value === 'string' && value.trim() === '') return undefined
  return value
}

export function toEngineProfile(profile) {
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
