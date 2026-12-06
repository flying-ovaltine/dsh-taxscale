/**
 * 工具的 output 契约：render（给模型）+ presentationMeta（给 dsh-go 原生卡片）。
 *
 * DSH 0.2.2+ 的 tools.register() 硬性要求每个工具声明 output { schema, render }，
 * 否则注册直接抛 TypeError（旧版工具定义只有 name/description/parameters/execute 会注册失败）。
 * presentationMeta 是可选回调：成功时被调用，返回一个 JsonValue；dsh-go 只读其中的
 * 'dsh-go/view' 键，画成原生工具卡；网页版/桌面 DSH 忽略这个键，照常画通用卡。
 *
 * 两条硬纪律（违反会让整次工具调用失败）：
 *   1. presentationMeta / render 必须是**同步纯函数、不抛错**。
 *   2. 返回值必须是无损 JSON（不能有 undefined / NaN / Infinity / Date / Map）。
 *      财税测算里除以零很容易出 NaN/Infinity，所以统一过一遍 sanitize。
 */

import { fmt } from './util.js'

/** 把任意值收敛成无损 JSON：undefined→null，非有限数→null，其它原样。 */
function clean(value, depth = 0) {
  if (depth > 12) return null
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.slice(0, 60).map((item) => clean(item, depth + 1))
  if (typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (/^__/.test(key)) continue
      out[key] = clean(item, depth + 1)
    }
    return out
  }
  return null
}

/** 包一层 presentationMeta：任何异常/超限都降级成"不出卡片"，绝不影响工具调用本身。 */
export function toolCard(build, maxBytes = 8 * 1024) {
  return (args, value) => {
    try {
      const view = build(args, value)
      const text = JSON.stringify(clean(view))
      if (!text || Buffer.byteLength(text, 'utf8') > maxBytes) return {}
      return { 'dsh-go/view': JSON.parse(text) }
    } catch {
      return {}
    }
  }
}

/** render：优先返回工具已经渲染好的 content（简报/底稿/报告），否则把结构化结果转成可读文本。 */
export function makeRender() {
  return (_args, value) => {
    try {
      if (value && typeof value.content === 'string' && value.content.length > 0) {
        return [{ type: 'text', text: value.content }]
      }
      const text = JSON.stringify(clean(value), null, 2)
      return [{ type: 'text', text: text || '' }]
    } catch {
      return [{ type: 'text', text: '' }]
    }
  }
}

/** execute 返回值统一是对象，schema 用宽松 object 即可。 */
export const OUTPUT_SCHEMA = { type: 'object' }

/* ────────────── 各工具的工具卡视图 ────────────── */

function metric(label, value, tone) {
  const node = { type: 'metric', label, value: value === null || value === undefined ? '—' : String(value) }
  if (tone) node.tone = tone
  return node
}

function money(value) {
  return typeof value === 'number' && Number.isFinite(value) ? fmt(value) : '—'
}

/** 税额测算卡：三个核心数字 + 税额构成表。 */
export function computeView(_args, value) {
  const result = value?.result || {}
  const summary = value?.summary || result?.summary || {}
  const totals = result?.totals || summary || {}
  const composition = Array.isArray(result?.composition) ? result.composition : []
  const rows = composition.slice(0, 12).map((row) => [
    String(row.tax ?? '—'),
    `¥${money(row.amount)}`,
    `${Number.isFinite(row.share) ? (row.share * 100).toFixed(1) : '—'}%`,
  ])
  const children = [
    {
      type: 'row',
      children: [
        metric('本期应纳税费', `¥${money(totals.payable ?? summary.payable)}`, 'info'),
        metric('法定税额', `¥${money(totals.gross ?? summary.gross)}`),
        metric('减免合计', `¥${money(totals.relief ?? summary.relief)}`, 'good'),
      ],
    },
  ]
  if (rows.length > 0) {
    children.push({
      type: 'table',
      columns: [{ label: '税种' }, { label: '金额', align: 'end' }, { label: '占比', align: 'end' }],
      rows,
    })
  }
  if (summary.text) children.push({ type: 'text', text: String(summary.text), tone: 'muted' })
  const notes = Array.isArray(result?.warnings) ? result.warnings.slice(0, 3) : []
  for (const note of notes) children.push({ type: 'callout', text: String(note), tone: 'warn' })
  return {
    type: 'stack',
    title: `${summary.companyName || result?.meta?.companyName || '财税测算'} · ${summary.period || result?.meta?.period || ''}`,
    children,
  }
}

/** 简报卡：纯文本简报。 */
export function briefView(_args, value) {
  const content = typeof value?.content === 'string' ? value.content : ''
  return {
    type: 'stack',
    title: '测算简报',
    children: [
      { type: 'text', text: content.slice(0, 3000) || '暂无简报内容' },
      { type: 'text', text: '技术性测算 · 非鉴证意见', tone: 'muted' },
    ],
  }
}

/** 勾稽卡：差异概览 + 前若干条差异表。 */
export function reconcileView(_args, value) {
  const summary = value?.summary || {}
  const findings = Array.isArray(value?.findings) ? value.findings : []
  const rows = findings.slice(0, 12).map((item) => [
    String(item.id ?? '—'),
    String(item.title ?? '—'),
    `¥${money(item.diff)}`,
    item.severity === 'high' ? '高' : (item.severity === 'warn' ? '中' : '通过'),
  ])
  return {
    type: 'stack',
    title: '三表勾稽',
    children: [
      {
        type: 'row',
        children: [
          metric('高危', summary.high ?? 0, (summary.high ?? 0) > 0 ? 'bad' : 'good'),
          metric('关注', summary.warned ?? 0),
          metric('通过', summary.passed ?? 0, 'good'),
          metric('影响额', `¥${money(summary.affectedAmount)}`),
        ],
      },
      rows.length > 0
        ? { type: 'table', columns: ['编号', '差异项', { label: '差额', align: 'end' }, '等级'], rows }
        : { type: 'text', text: '暂无勾稽差异' },
      { type: 'text', text: '差异不等于问题；每一处都要写出能被单据证明的解释。', tone: 'muted' },
    ],
  }
}

/** 底稿/报告卡：落盘路径 + 开头摘要。 */
export function documentView(title) {
  return (_args, value) => {
    const children = []
    if (value?.path) children.push({ type: 'keyValue', items: [['文件', String(value.path)]] })
    if (value?.totals?.payable !== undefined) {
      children.push(metric('本期应纳税费', `¥${money(value.totals.payable)}`, 'info'))
    }
    if (value?.score) {
      const score = value.score
      children.push({
        type: 'row',
        children: [
          metric('分数', score.value ?? score.score ?? '—'),
          metric('红灯', score.high ?? 0, (score.high ?? 0) > 0 ? 'bad' : 'good'),
        ],
      })
    }
    const content = typeof value?.content === 'string' ? value.content : ''
    children.push({ type: 'text', text: content.slice(0, 1200) || '已生成' })
    children.push({ type: 'text', text: '技术性测算 · 非鉴证意见', tone: 'muted' })
    return { type: 'stack', title, children }
  }
}

/** 导入卡：识别到的表 + 告警。 */
export function importView(_args, value) {
  const sheets = Array.isArray(value?.sheetNames) ? value.sheetNames : []
  const unknown = Array.isArray(value?.unknownSheets) ? value.unknownSheets : []
  const children = [
    metric('识别工作表', sheets.length),
    { type: 'keyValue', items: [['工作簿', String(value?.path ?? '—')]] },
  ]
  if (sheets.length > 0) children.push({ type: 'text', text: `已识别：${sheets.join('、')}` })
  if (unknown.length > 0) children.push({ type: 'callout', text: `未识别（原样保留）：${unknown.join('、')}`, tone: 'warn' })
  return { type: 'stack', title: '表格导入', children }
}

/** 导出卡：文件格式 + 路径 + 合计。 */
export function exportView(_args, value) {
  const children = [
    metric('格式', String(value?.format ?? '—').toUpperCase(), 'info'),
    { type: 'keyValue', items: [['文件', String(value?.path ?? '—')]] },
  ]
  if (value?.totals?.payable !== undefined) children.push(metric('本期应纳税费', `¥${money(value.totals.payable)}`))
  return { type: 'stack', title: '文件已导出', children }
}

/** 文档读取卡：格式、字数、表格数、识别到的财税字段、告警。 */
export function readView(_args, value) {
  const children = [
    {
      type: 'row',
      children: [
        metric('格式', String(value?.kind ?? '—').toUpperCase(), 'info'),
        metric('正文', value?.text ? `${value.text.length} 字` : '—'),
        metric('表格', value?.tableCount ?? 0),
      ],
    },
    { type: 'keyValue', items: [['文件', String(value?.path ?? '—')]] },
  ]
  if (value?.finance) {
    const statements = value.finance.patch?.statements || {}
    const groups = Object.keys(statements)
    children.push({ type: 'text', text: groups.length > 0 ? `识别到财税字段：${groups.join('、')}` : '未识别到可直接填入的财税字段' })
  }
  if (value?.text) children.push({ type: 'text', text: String(value.text).slice(0, 1500) })
  for (const note of (value?.warnings || []).slice(0, 3)) {
    children.push({ type: 'callout', text: String(note), tone: 'warn' })
  }
  return { type: 'stack', title: '文档已读取', children }
}

/** 为各工具生成 output 契约。key 是工具名。 */
export function buildToolOutputs() {
  return {
    tax_compute: {
      schema: OUTPUT_SCHEMA,
      render: makeRender(),
      presentationMeta: toolCard((args, value) => (
        args?.format === 'brief' ? briefView(args, value) : computeView(args, value)
      )),
    },
    tax_reconcile: {
      schema: OUTPUT_SCHEMA,
      render: makeRender(),
      presentationMeta: toolCard(reconcileView),
    },
    tax_worksheet: {
      schema: OUTPUT_SCHEMA,
      render: makeRender(),
      presentationMeta: toolCard(documentView('测算底稿')),
    },
    tax_report: {
      schema: OUTPUT_SCHEMA,
      render: makeRender(),
      presentationMeta: toolCard(documentView('检测报告')),
    },
    tax_import: {
      schema: OUTPUT_SCHEMA,
      render: makeRender(),
      presentationMeta: toolCard(importView),
    },
    tax_export: {
      schema: OUTPUT_SCHEMA,
      render: makeRender(),
      presentationMeta: toolCard(exportView),
    },
    tax_read: {
      schema: OUTPUT_SCHEMA,
      render: makeRender(),
      presentationMeta: toolCard(readView),
    },
  }
}
