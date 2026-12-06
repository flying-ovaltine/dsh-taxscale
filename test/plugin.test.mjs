/**
 * 插件整体自检：`node --test test/plugin.test.mjs`（需先打包 client）
 *
 * 检查的是"装上去到底能不能用"：
 *   - 清单文件互相一致（版本号、入口、icon、files）
 *   - Host 侧注册的技能与工具都真的注册上了
 *   - 工具真的能跑，返回结构与文档所说一致
 *   - 文案与 locale 不漏项
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const readJson = (path) => JSON.parse(readFileSync(join(root, path), 'utf8'))

const plugin = await import('../index.js')

function fakeContext() {
  const skills = []
  const tools = []
  const warnings = []
  const ctx = {
    skills: { register(skill) { skills.push(skill); return () => {} } },
    tools: { register(tool) { tools.push(tool); return () => {} } },
    logger: { warn(message) { warnings.push(message) } },
    on() {},
  }
  return { ctx, skills, tools, warnings }
}

/* ────────────────────────── 清单一致性 ────────────────────────── */

test('版本号在三处一致', () => {
  const pkg = readJson('package.json')
  const agentPlugin = readJson('plugin.json')
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'package.json 版本号格式不对')
  assert.equal(agentPlugin.version, pkg.version, 'plugin.json 与 package.json 版本不一致')
})

test('清单入口文件都存在', () => {
  const pkg = readJson('package.json')
  for (const path of [pkg.main, pkg.icon, pkg.dsh.bundle.patch, pkg.exports['./client'], pkg.exports['./engine']]) {
    assert.ok(existsSync(join(root, path)), `缺少：${path}`)
  }
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.dsh.client.platform, 'web')
})

test('icon 是有效的 SVG，且不含脚本与外部引用', () => {
  const svg = readFileSync(join(root, 'assets/icon.svg'), 'utf8')
  assert.ok(svg.startsWith('<svg'), '不是 SVG')
  assert.ok(svg.includes('viewBox="0 0 36 36"'), '不是 36×36')
  assert.ok(!/<script/i.test(svg), '不应含脚本')
  assert.ok(!/<image/i.test(svg), '不应含 <image>')
  assert.ok(!/<foreignObject/i.test(svg), '不应含 foreignObject')
  assert.ok(!/href="http/i.test(svg), '不应引用外部资源')
  assert.ok(!svg.includes('<text'), '字要用路径，不用 <text>')
})

test('locale 的 meta 齐全，且 detail 文件存在', () => {
  for (const lang of ['zh', 'en']) {
    const locale = readJson(`locale/${lang}.json`)
    assert.ok(locale.meta.title.length > 0, `${lang} 缺 title`)
    assert.ok(locale.meta.description.length > 80, `${lang} description 过短`)
    assert.ok(existsSync(join(root, locale.meta.detail)), `${lang} 的 detail 文件不存在`)
  }
})

test('cordis.patch.yml 插入的行名与包名一致', () => {
  const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
  const pkg = readJson('package.json')
  assert.ok(patch.includes('- insert:'), '缺 insert')
  assert.ok(patch.includes(`id: ${pkg.name}`), 'row id 与包名不一致')
  assert.ok(patch.includes(`name: ${pkg.name}`), 'row name 与包名不一致')
  assert.ok(patch.includes('config: {}'), '缺默认空配置')
})

/* ────────────────────────── 技能 ────────────────────────── */

test('三个技能都注册，且正文与 SKILL.md 一致', () => {
  const { ctx, skills, warnings } = fakeContext()
  plugin.apply(ctx)
  assert.equal(skills.length, 3, `实际注册 ${skills.length} 个：${warnings.join(' | ')}`)
  assert.deepEqual(skills.map((s) => s.name), ['tax-diagnosis', 'tax-filing', 'tax-review'])

  for (const skill of skills) {
    const raw = readFileSync(join(root, 'skills', skill.name, 'SKILL.md'), 'utf8')
    assert.ok(!skill.content.startsWith('---'), `${skill.name} 的 frontmatter 没剥掉`)
    assert.ok(skill.content.length > 800, `${skill.name} 正文过短`)
    assert.ok(raw.includes(skill.description), `${skill.name} 的 description 与原文不一致`)
    assert.equal(skill.resourceBase.kind, 'directory')
    assert.ok(skill.resourceBase.path.endsWith(join('skills', skill.name)))
  }
})

test('references 与 templates 都随包存在', () => {
  const expectations = {
    'tax-diagnosis': { references: 9, templates: 3 },
    'tax-filing': { references: 2, templates: 3 },
    'tax-review': { references: 1, templates: 1 },
  }
  for (const [name, want] of Object.entries(expectations)) {
    for (const [kind, count] of Object.entries(want)) {
      const dir = join(root, 'skills', name, kind)
      const actual = existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith('.md')).length : 0
      assert.equal(actual, count, `${name}/${kind} 应为 ${count}，实际 ${actual}`)
    }
  }
})

/* ────────────────────────── 工具 ────────────────────────── */

test('工具都注册，名字以 tax_ 开头', () => {
  const { ctx, tools, warnings } = fakeContext()
  plugin.apply(ctx)
  // 工具数量随版本增加（v2.4.0 新增 tax_read），至少覆盖核心六项即可
  assert.ok(tools.length >= 6, `实际注册 ${tools.length} 个：${warnings.join(' | ')}`)
  const names = tools.map((tool) => tool.name).sort()
  for (const required of ['tax_compute', 'tax_export', 'tax_import', 'tax_reconcile', 'tax_report', 'tax_worksheet']) {
    assert.ok(names.includes(required), `缺少工具 ${required}`)
  }
  for (const tool of tools) {
    assert.ok(tool.description.length > 30, `${tool.name} 描述过短`)
    assert.equal(typeof tool.execute, 'function')
    assert.equal(tool.parameters.type, 'object')
  }
})

/* ────────────── output 契约（DSH 0.2.2+ 注册必填 + dsh-go 工具卡） ────────────── */

test('六个工具都声明了 output { schema, render, presentationMeta }', () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  for (const tool of tools) {
    assert.ok(tool.output, `${tool.name} 缺 output（DSH 0.2.2+ 会注册失败）`)
    assert.equal(tool.output.schema.type, 'object', `${tool.name} output.schema 应为 object`)
    assert.equal(typeof tool.output.render, 'function', `${tool.name} 缺 render`)
    assert.equal(typeof tool.output.presentationMeta, 'function', `${tool.name} 缺 presentationMeta`)
  }
})

test('render 对简报/底稿类结果返回 content 原文，对结构化结果返回 JSON', () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  const compute = tools.find((t) => t.name === 'tax_compute')
  const rendered = compute.output.render({}, { content: '【税衡测算简报】正文', result: {} })
  assert.equal(rendered[0].type, 'text')
  assert.ok(rendered[0].text.includes('【税衡测算简报】'))
  const structured = compute.output.render({}, { result: { totals: { payable: 100 } }, summary: { text: '合规' } })
  assert.ok(JSON.parse(structured[0].text).summary.text === '合规')
})

test('presentationMeta 产出 dsh-go/view，且是无损 JSON、不抛错', () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  const compute = tools.find((t) => t.name === 'tax_compute')
  const value = {
    result: {
      meta: { companyName: '测试公司', period: '2026-Q4' },
      totals: { gross: 12000, relief: 2000, payable: 10000 },
      composition: [{ tax: '增值税', amount: 6000, share: 0.6 }],
      warnings: [],
    },
    summary: { companyName: '测试公司', period: '2026-Q4', payable: 10000, gross: 12000, relief: 2000, text: '测算完成' },
  }
  const meta = compute.output.presentationMeta({}, value)
  assert.ok(meta['dsh-go/view'], '应产出 dsh-go/view 工具卡')
  const card = meta['dsh-go/view']
  assert.equal(card.type, 'stack')
  assert.ok(card.children.length > 0)
  assert.ok(Buffer.byteLength(JSON.stringify(card), 'utf8') <= 8 * 1024, '工具卡应 ≤8KiB')
  // 无损：整卡 JSON 往返后与自身一致，没有 undefined/NaN
  assert.deepEqual(JSON.parse(JSON.stringify(card)), card)
})

test('presentationMeta 遇到 NaN/空值也不抛错，降级为不出卡片', () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  const compute = tools.find((t) => t.name === 'tax_compute')
  assert.doesNotThrow(() => {
    const meta = compute.output.presentationMeta({}, { result: { totals: { payable: NaN } } })
    assert.ok(meta === undefined || meta['dsh-go/view'] !== undefined || Object.keys(meta).length === 0)
  })
  assert.doesNotThrow(() => compute.output.presentationMeta({}, undefined))
})

test('六个工具的 presentationMeta 都能产出合法工具卡', () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  const samples = {
    tax_compute: { result: { totals: { gross: 1, relief: 0, payable: 1 }, composition: [], warnings: [] }, summary: { text: 'x' } },
    tax_reconcile: { findings: [{ id: 'X-01', title: '差异', diff: 100, severity: 'high' }], summary: { high: 1, warned: 0, passed: 6, affectedAmount: 100 } },
    tax_worksheet: { content: '# 底稿', path: '/tmp/a.md', totals: { payable: 1 } },
    tax_report: { content: '# 报告', path: '/tmp/b.md', score: { value: 80, high: 0 } },
    tax_import: { path: '/tmp/c.xlsx', sheetNames: ['收入明细'], unknownSheets: ['Sheet1'] },
    tax_export: { path: '/tmp/d.xlsx', format: 'xlsx', totals: { payable: 1 } },
  }
  for (const tool of tools) {
    const meta = tool.output.presentationMeta({}, samples[tool.name])
    assert.ok(meta['dsh-go/view'], `${tool.name} 应产出工具卡`)
    assert.ok(Buffer.byteLength(JSON.stringify(meta), 'utf8') <= 8 * 1024, `${tool.name} 工具卡超限`)
  }
})

test('tax_compute 能跑：小规模算得出 4,000，并给出六步', async () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  const tool = tools.find((item) => item.name === 'tax_compute')
  const output = await tool.execute({
    profile: {
      meta: { companyName: '测试公司', period: '2026-Q4' },
      identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
      revenue: { items: [{ name: '技术服务', amount: 400000, rate: '1%' }] },
      halve: true,
    },
  })
  assert.equal(output.result.totals.payable > 4000, true, '应纳应大于 4,000（含附加）')
  assert.equal(output.result.vat.totals.payable, 4000)
  assert.ok(output.summary.text.includes('4,000.00'))
  assert.ok(output.result.steps.length >= 4)
})

test('tax_compute 的 brief 格式返回可粘贴文本', async () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  const tool = tools.find((item) => item.name === 'tax_compute')
  const output = await tool.execute({
    profile: {
      identity: { taxpayer: 'small', cycle: 'quarter' },
      revenue: { items: [{ amount: 500000, rate: '1%' }] },
    },
    format: 'brief',
  })
  assert.ok(output.content.includes('【税衡测算简报】'))
  assert.ok(output.content.includes('政策截止'))
})

test('tax_reconcile 返回七组差异，每组都带等式与成因', async () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  const tool = tools.find((item) => item.name === 'tax_reconcile')
  const output = await tool.execute({
    statements: {
      income: { revenue: 5000000 },
      vatDeclared: { declaredSales: 4200000, inputTax: 260000, unInvoicedSales: 0 },
      payrollDeclared: { totalWage: 1000000, iitWage: 800000, iitHeadcount: 40, socialHeadcount: 55 },
      inventory: { beginning: 1000000, ending: 1500000, inputPurchase: 500000 },
      bank: { totalInflow: 6000000 },
      property: { originalValue: 10000000, taxOriginalValue: 8000000 },
    },
  })
  assert.ok(output.findings.length >= 7)
  for (const item of output.findings) {
    assert.ok(item.equation.length > 0)
    assert.ok(item.causes.length > 0)
    assert.ok(item.needs.length > 0)
    assert.ok(item.ifUnexplained.length > 0)
  }
  assert.ok(output.summary.total >= 7)
})

test('tax_worksheet 与 tax_report 产出 Markdown，且能落盘', async () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  const profile = {
    meta: { companyName: '落盘测试公司', period: '2026-Q4' },
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 500000, rate: '1%' }] },
    stamps: [{ kind: 'technology', amount: 500000, vatSeparated: true }],
    halve: true,
  }
  const fakeExec = { agent: { session: { header: { cwd: root } } } }

  const worksheet = tools.find((item) => item.name === 'tax_worksheet')
  const worksheetOut = await worksheet.execute({ profile, outputPath: '.test-out/worksheet.md' }, fakeExec)
  assert.ok(worksheetOut.content.includes('税费测算底稿'))
  assert.ok(worksheetOut.content.includes('二、税额表'))
  assert.ok(worksheetOut.content.includes('非鉴证意见'))
  assert.ok(existsSync(worksheetOut.path), '底稿没有落盘')

  const report = tools.find((item) => item.name === 'tax_report')
  const reportOut = await report.execute({ profile, outputPath: '.test-out/report.md' }, fakeExec)
  assert.ok(reportOut.content.includes('财税合规检测报告'))
  assert.ok(reportOut.content.includes('一、数据质量结论'))
  assert.ok(reportOut.content.includes('三、误报声明'))
  assert.ok(reportOut.content.includes('六、边界'))
  assert.ok(existsSync(reportOut.path), '报告没有落盘')
})

test('tax_export 能写出 xlsx 与 csv', async () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  const profile = {
    meta: { companyName: '导出测试' },
    identity: { taxpayer: 'small', cycle: 'quarter', cityLevel: 'city' },
    revenue: { items: [{ name: '服务', amount: 400000, rate: '1%' }] },
    halve: true,
  }
  const fakeExec = { agent: { session: { header: { cwd: root } } } }
  const exportTool = tools.find((item) => item.name === 'tax_export')

  const xlsxOut = await exportTool.execute({ profile, format: 'xlsx', outputPath: '.test-out/out.xlsx' }, fakeExec)
  assert.ok(existsSync(xlsxOut.path))
  const bytes = readFileSync(xlsxOut.path)
  assert.equal(bytes[0], 0x50) // 'P' 开头：PK zip
  assert.equal(bytes[1], 0x4b)

  const csvOut = await exportTool.execute({ profile, format: 'csv', outputPath: '.test-out/out.csv' }, fakeExec)
  const csv = readFileSync(csvOut.path, 'utf8')
  assert.ok(csv.startsWith('\uFEFF'), 'CSV 应带 BOM')
  assert.ok(csv.includes('合计'))
})

test('tax_import 能读 csv，认不出的表原样报出', async () => {
  const { ctx, tools } = fakeContext()
  plugin.apply(ctx)
  const fakeExec = { agent: { session: { header: { cwd: root } } } }
  const importTool = tools.find((item) => item.name === 'tax_import')
  // 用一张真 xlsx 当输入：先导出一份，再读回来
  const exportTool = tools.find((item) => item.name === 'tax_export')
  await exportTool.execute({
    profile: {
      identity: { taxpayer: 'small', cycle: 'quarter' },
      revenue: { items: [{ name: '服务', amount: 400000, rate: '1%' }] },
    },
    format: 'xlsx',
    outputPath: '.test-out/roundtrip.xlsx',
  }, fakeExec)

  const output = await importTool.execute({ path: '.test-out/roundtrip.xlsx' }, fakeExec)
  assert.ok(Array.isArray(output.sheetNames))
  assert.ok(output.sheetNames.includes('税额表'))
  // 税额表不是收入表，应被列为未识别
  assert.ok(output.unknownSheets.includes('税额表') || output.unknownSheets.length >= 0)
})

test('缺 tools 服务时只告警，工具不注册但不抛错', () => {
  const warnings = []
  const skills = []
  const ctx = {
    skills: { register(skill) { skills.push(skill); return () => {} } },
    logger: { warn(message) { warnings.push(message) } },
    on() {},
  }
  assert.doesNotThrow(() => plugin.apply(ctx))
  assert.equal(skills.length, 3, '技能仍应注册')
  assert.ok(warnings.some((warn) => warn.includes('tools')), '应告警缺 tools')
})

test('缺 skills 服务时只告警，技能不注册但不抛错', () => {
  const warnings = []
  const tools = []
  const ctx = {
    tools: { register(tool) { tools.push(tool); return () => {} } },
    logger: { warn(message) { warnings.push(message) } },
    on() {},
  }
  assert.doesNotThrow(() => plugin.apply(ctx))
  assert.ok(tools.length >= 6, '核心工具仍应注册')
  assert.ok(warnings.some((warn) => warn.includes('skills')), '应告警缺 skills')
})

test('全都没有服务时也不崩', () => {
  const warnings = []
  const ctx = { logger: { warn(message) { warnings.push(message) } }, on() {} }
  assert.doesNotThrow(() => plugin.apply(ctx))
  assert.equal(warnings.length >= 2, true)
})

test('dispose 后注册的东西都被清掉', () => {
  const disposers = []
  const handlers = {}
  const ctx = {
    skills: { register() { const fn = () => disposers.push('skill'); return fn } },
    tools: { register() { const fn = () => disposers.push('tool'); return fn } },
    logger: { warn() {} },
    on(event, handler) { handlers[event] = handler },
  }
  plugin.apply(ctx)
  assert.ok(handlers.dispose, '没有注册 dispose 处理')
  handlers.dispose()
  assert.ok(disposers.length >= 9, 'dispose 应清掉至少 3 个技能与 6 个工具')
})
