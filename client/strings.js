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

export default DICT

export const CSS = `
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
