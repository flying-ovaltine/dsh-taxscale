/**
 * dsh-taxscale —— 税衡 · 财税师工作台（DeepSeek Harness Host 半边）
 *
 * 这一侧只做两件事：
 *   1. 把 skills/ 下的三个技能注册进宿主技能表（v1.4.0 起就有的能力，保留）；
 *   2. 注册四个财税工具，让对话能直接算税、跑勾稽、出底稿、导文件。
 *
 * 算税的全部逻辑在 engine/ 里，面板（client/）和这里的工具调用的是同一套函数。
 * 所以面板上看到的数字和我在对话里报的数字永远一致。
 */

import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { computeAll, quickTaxTable } from './engine/index.js'
import { renderBrief, renderReport, renderWorksheet } from './engine/render.js'
import { exportTaxCsv, exportWorkbook } from './engine/export.js'
import { readTable } from './engine/xlsx.js'
import { importWorkbook, parseCsv } from './engine/import.js'
import { fmt, pct } from './engine/util.js'
import { buildToolOutputs } from './engine/tool-output.js'
import { readDocument, summarizeDocument, SUPPORTED as DOC_FORMATS } from './engine/doc-read.js'

export const name = 'dsh-taxscale'

/** 声明依赖：技能与工具服务。 */
export const inject = ['skills', 'tools']

const packageRoot = fileURLToPath(new URL('.', import.meta.url))
const skillsDir = join(packageRoot, 'skills')

/* ────────────────────────── 技能注册 ────────────────────────── */

/** 取 frontmatter 里的单行字段（零依赖，只认 name/description）。 */
function frontmatterField(text, key) {
  const head = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---/.exec(text.replace(/^\uFEFF/, ''))
  if (head === null) return ''
  const line = new RegExp(`^${key}:[ \\t]*(.*)$`, 'm').exec(head[1] ?? '')
  if (line === null) return ''
  return (line[1] ?? '').trim().replace(/^["']|["']$/g, '')
}

/** 去掉 frontmatter，只留正文（技能内容）。 */
function skillBody(text) {
  const match = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n?/.exec(text.replace(/^\uFEFF/, ''))
  return match === null ? text : text.slice(match[0].length).trimStart()
}

/** 列出 skills/ 下的技能目录。 */
function listSkillDirs() {
  try {
    return readdirSync(skillsDir)
      .filter((entry) => {
        try {
          return statSync(join(skillsDir, entry)).isDirectory()
        } catch {
          return false
        }
      })
      .sort()
  } catch {
    return []
  }
}

function registerSkills(ctx, warn, disposers) {
  if (ctx.skills === undefined || typeof ctx.skills.register !== 'function') {
    warn('[taxscale] 宿主没有 skills 服务：技能无法注册，插件不会提供技能能力')
    return
  }

  for (const id of listSkillDirs()) {
    const dir = join(skillsDir, id)
    try {
      const raw = readFileSync(join(dir, 'SKILL.md'), 'utf8')
      const skillName = frontmatterField(raw, 'name') || id
      const description = frontmatterField(raw, 'description')
      const content = skillBody(raw)
      if (description === '' || content === '') {
        warn(`[taxscale] ${id}/SKILL.md 的 frontmatter 不完整，已跳过`)
        continue
      }
      disposers.push(
        ctx.skills.register({
          name: skillName,
          description,
          content,
          resourceBase: { kind: 'directory', path: dir },
          source: 'runtime',
        }),
      )
    } catch (error) {
      warn(`[taxscale] 技能 ${id} 注册失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/* ────────────────────────── 工具 ────────────────────────── */

function asRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function sessionCwd(exec) {
  return exec?.agent?.session?.header?.cwd ?? process.cwd()
}

/** 把相对路径落到会话工作目录。 */
function resolvePath(raw, exec) {
  const value = String(raw || '').trim()
  if (value === '') return null
  return resolve(sessionCwd(exec), value)
}

const PROFILE_SCHEMA = {
  type: 'object',
  description: '测算输入。只填已知项，其余留空。',
  properties: {
    meta: {
      type: 'object',
      properties: {
        companyName: { type: 'string', description: '企业名称。' },
        period: { type: 'string', description: '所属期间，如 2026-Q4 或 2026-11。' },
        preparer: { type: 'string', description: '编制人。' },
        region: { type: 'string', description: '所在地区。' },
      },
    },
    identity: {
      type: 'object',
      description: '纳税人身份与资格。',
      properties: {
        taxpayer: { type: 'string', enum: ['small', 'general'], description: 'small 小规模；general 一般纳税人。' },
        cycle: { type: 'string', enum: ['month', 'quarter'], description: '申报期：按月或按季。' },
        industry: { type: 'string', description: '行业。' },
        cityLevel: { type: 'string', enum: ['city', 'county', 'other'], description: '城建税分档：市区/县城和镇/其他。' },
        highTech: { type: 'boolean', description: '是否高新技术企业（15% 税率）。' },
        restrictedIndustry: { type: 'boolean', description: '是否属国家限制和禁止行业（影响小微资格）。' },
        employeeCount: { type: 'number', description: '从业人数（全年季度平均值，含劳务派遣）。' },
        assetTotal: { type: 'number', description: '资产总额（全年季度平均值）。' },
        socialCreditLevel: { type: 'string', description: '纳税信用等级。' },
      },
    },
    revenue: {
      type: 'object',
      description: '收入与进项。小规模用 items；一般纳税人用 outputs 与 inputs。',
      properties: {
        items: {
          type: 'array',
          description: '小规模纳税人逐笔销售。',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              amount: { type: 'number', description: '金额。' },
              inclusive: { type: 'boolean', description: '该金额是否含税。' },
              rate: { type: 'string', description: "征收率，如 '1%'、'3%'、'5%'。" },
              specialInvoice: { type: 'boolean', description: '是否开具增值税专用发票（专票不得免税）。' },
            },
            required: ['amount'],
          },
        },
        outputs: {
          type: 'array',
          description: '一般纳税人销项（不含税额）。',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              net: { type: 'number', description: '不含税销售额。' },
              rate: { type: 'number', description: '税率，如 0.13 / 0.09 / 0.06。' },
            },
            required: ['net'],
          },
        },
        inputs: {
          type: 'array',
          description: '一般纳税人进项。',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              net: { type: 'number', description: '金额（不含税）。' },
              rate: { type: 'number', description: '税率。' },
              nonDeductible: { type: 'number', description: '不得抵扣金额（不是比率）。' },
              reason: { type: 'string', description: '不得抵扣原因，如 集体福利 / 免税项目 / 贷款利息。' },
            },
            required: ['net'],
          },
        },
        carryForward: { type: 'number', description: '期初留抵税额。' },
        addDeductionRate: { type: 'number', description: '加计抵减比率，如 0.05；不适用填 0。' },
      },
    },
    stamps: {
      type: 'array',
      description: '印花税合同台账。',
      items: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['sale', 'contract', 'construction', 'transport', 'technology', 'lease', 'loan', 'book', 'equityTransfer', 'ipTransfer'],
            description: '税目：sale 买卖、contract 承揽、construction 建设工程、transport 运输、technology 技术、lease 租赁、loan 借款（仅金融机构）、book 营业账簿、equityTransfer 股权转让、ipTransfer 知识产权转让。',
          },
          amount: { type: 'number', description: '合同金额。' },
          vatSeparated: { type: 'boolean', description: '合同是否明确分列增值税款。' },
          vatAmount: { type: 'number', description: '分列的增值税额。' },
        },
        required: ['kind', 'amount'],
      },
    },
    property: {
      type: 'object',
      description: '房产税。',
      properties: {
        fromValue: {
          type: 'object',
          properties: {
            originalValue: { type: 'number', description: '房产原值（应含地价及附属设备）。' },
            landIncluded: { type: 'boolean', description: '原值是否已含地价。' },
            deductRate: { type: 'number', description: '扣除比例，默认 0.3。' },
            months: { type: 'number', description: '计征月份，默认 12。' },
          },
        },
        fromRent: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              monthlyRent: { type: 'number' },
              months: { type: 'number' },
            },
          },
        },
      },
    },
    landUse: {
      type: 'array',
      description: '城镇土地使用税。',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          area: { type: 'number', description: '实际占用面积（平方米）。' },
          unitTax: { type: 'number', description: '单位税额（元/平方米·年）。' },
          months: { type: 'number' },
        },
      },
    },
    consumption: {
      type: 'array',
      description: '消费税。',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', description: '税目键，如 liquor_baijiu / cosmetic / jewelry_gold / watch。' },
          amount: { type: 'number', description: '不含增值税销售额。' },
          quantity: { type: 'number', description: '从量计税数量。' },
        },
      },
    },
    lat: {
      type: 'object',
      description: '土地增值税。',
      properties: {
        transferIncome: { type: 'number', description: '转让收入（不含增值税）。' },
        deductible: { type: 'number', description: '扣除项目合计。' },
        ordinaryHousing: { type: 'boolean', description: '是否普通住宅（增值率未超 20% 可免）。' },
        oldHouse: { type: 'boolean', description: '是否旧房转让（不适用 20% 加计）。' },
      },
    },
    payroll: {
      type: 'object',
      description: '个人所得税。',
      properties: {
        month: { type: 'number', description: '本年度第几个月（1—12）。' },
        monthlyIncome: { type: 'number', description: '本月工资收入。' },
        cumulativeIncome: { type: 'number', description: '累计收入（有则优先）。' },
        cumulativeSpecial: { type: 'number', description: '累计专项扣除（三险一金个人部分）。' },
        cumulativeSpecialAdd: { type: 'number', description: '累计专项附加扣除。' },
        cumulativeOther: { type: 'number', description: '累计其他扣除。' },
        cumulativePrepaid: { type: 'number', description: '累计已预扣预缴税额。' },
        specialAddItems: {
          type: 'object',
          description: '专项附加扣除分项。',
          properties: {
            infant: { type: 'object', properties: { count: { type: 'number' }, share: { type: 'number' } } },
            education: { type: 'object', properties: { count: { type: 'number' }, share: { type: 'number' } } },
            continuing: { type: 'object', properties: { count: { type: 'number' } } },
            housingLoan: { type: 'object', properties: { count: { type: 'number' } } },
            housingRent: { type: 'object', properties: { count: { type: 'number' } } },
            elderly: { type: 'object', properties: { count: { type: 'number' }, share: { type: 'number' } } },
          },
        },
        bonus: { type: 'number', description: '年终奖金额。' },
        annualTaxable: { type: 'number', description: '不含奖金的年度应纳税所得额（用于对比单独计税与并入）。' },
        labor: {
          type: 'array',
          description: '劳务报酬。',
          items: { type: 'object', properties: { amount: { type: 'number' } } },
        },
      },
    },
    cit: {
      type: 'object',
      description: '企业所得税。',
      properties: {
        profitTotal: { type: 'number', description: '利润总额。' },
        taxableIncome: { type: 'number', description: '应纳税所得额（小微判定用）。' },
        adjustAdd: { type: 'number', description: '纳税调增。' },
        adjustLess: { type: 'number', description: '纳税调减。' },
        taxFreeIncome: { type: 'number', description: '免税收入/减计收入/加计扣除。' },
        nonTaxableIncome: { type: 'number', description: '不征税收入。' },
        lossOffset: { type: 'number', description: '弥补以前年度亏损。' },
        lossAvailable: { type: 'number', description: '可弥补亏损余额。' },
        lossYearsLeft: { type: 'number', description: '最近一笔亏损剩余结转年数。' },
        prepaid: { type: 'number', description: '本年已预缴。' },
        rdCredit: { type: 'number', description: '研发费用加计抵减额。' },
        taxCredit: { type: 'number', description: '其他税额抵免。' },
        limits: {
          type: 'object',
          description: '限额扣除项。',
          properties: {
            wageTotal: { type: 'number', description: '工资薪金总额（三项经费的基数）。' },
            businessEntertainment: { type: 'number' },
            advertising: { type: 'number' },
            welfare: { type: 'number' },
            education: { type: 'number' },
            unionFee: { type: 'number' },
            donation: { type: 'number' },
          },
        },
      },
    },
    statements: {
      type: 'object',
      description: '三表与申报表数据，用于勾稽。只填有的项。',
      properties: {
        balance: {
          type: 'object',
          properties: {
            totalAssets: { type: 'number' },
            totalLiabilities: { type: 'number' },
            totalEquity: { type: 'number' },
            inventory: { type: 'number' },
          },
        },
        income: {
          type: 'object',
          properties: {
            revenue: { type: 'number' },
            cost: { type: 'number' },
            taxSurcharge: { type: 'number' },
            sellingExpense: { type: 'number' },
            adminExpense: { type: 'number' },
            financeExpense: { type: 'number' },
            operatingProfit: { type: 'number' },
            totalProfit: { type: 'number' },
            incomeTax: { type: 'number' },
            netProfit: { type: 'number' },
          },
        },
        cashflow: {
          type: 'object',
          properties: {
            beginningCash: { type: 'number' },
            endingCash: { type: 'number' },
            netIncrease: { type: 'number' },
          },
        },
        vatDeclared: {
          type: 'object',
          description: '增值税申报表读数。',
          properties: {
            declaredSales: { type: 'number' },
            inputTax: { type: 'number' },
            unInvoicedSales: { type: 'number' },
          },
        },
        payrollDeclared: {
          type: 'object',
          description: '个税申报与社保读数。',
          properties: {
            totalWage: { type: 'number' },
            iitWage: { type: 'number' },
            iitHeadcount: { type: 'number' },
            socialHeadcount: { type: 'number' },
          },
        },
        inventory: {
          type: 'object',
          properties: {
            beginning: { type: 'number' },
            ending: { type: 'number' },
            inputPurchase: { type: 'number' },
          },
        },
        bank: {
          type: 'object',
          properties: { totalInflow: { type: 'number' } },
        },
        property: {
          type: 'object',
          properties: { originalValue: { type: 'number' }, taxOriginalValue: { type: 'number' } },
        },
      },
    },
    halve: { type: 'boolean', description: '是否享受六税两费减半。小规模默认是。' },
    citAnnual: { type: 'boolean', description: '是否做汇算清缴（而不是只做预缴）。' },
  },
}

function buildTaxTools() {
  return [
    {
      name: 'tax_compute',
      description: '财税测算：按六步（定身份→定税种→定计税依据→定税率优惠→算应纳→算应补退）算出一张完整的税额表，含增值税、附加税费、印花税、企业所得税、个人所得税、房产税、城镇土地使用税、土地增值税、消费税，并给出减免、临界点提示与待核事项。只算不判断，返回结构化的税额结果。中文：给一期的业务数据，算该缴多少税、逐税种拆开。',
      parameters: {
        type: 'object',
        properties: {
          profile: PROFILE_SCHEMA,
          format: {
            type: 'string',
            enum: ['json', 'brief'],
            description: 'json 返回完整结构（默认）；brief 返回可粘贴的测算简报。',
          },
        },
        required: ['profile'],
      },
      async execute(rawArgs) {
        const args = asRecord(rawArgs)
        const result = computeAll(asRecord(args.profile))
        if (args.format === 'brief') {
          return { content: renderBrief(result), result }
        }
        return { result, summary: buildSummary(result) }
      },
    },
    {
      name: 'tax_reconcile',
      description: '三表勾稽与申报表穿透：比对利润表收入与增值税申报销售额、工资总额与个税申报、个税人数与社保人数、存货变动与进项、银行流水与申报收入、房产原值与计税原值、未开票收入，共七组差异。每处差异给等式、差额、可能成因、需要什么资料、解释不了意味着什么。差异不等于问题。',
      parameters: {
        type: 'object',
        properties: {
          statements: PROFILE_SCHEMA.properties.statements,
          meta: PROFILE_SCHEMA.properties.meta,
        },
        required: ['statements'],
      },
      async execute(rawArgs) {
        const args = asRecord(rawArgs)
        const result = computeAll({
          meta: asRecord(args.meta),
          statements: asRecord(args.statements),
        })
        return {
          findings: result.reconciliation.findings,
          summary: result.reconciliation.summary,
          ratios: result.reconciliation.ratios,
        }
      },
    },
    {
      name: 'tax_worksheet',
      description: '出测算底稿（Markdown）：逐税种、逐栏、带依据文号与算式，含填报要点与待核事项。可直接保存为底稿文件或粘进报告。中文：把税额表落成能交给会计复核的底稿。',
      parameters: {
        type: 'object',
        properties: {
          profile: PROFILE_SCHEMA,
          outputPath: {
            type: 'string',
            description: '可选：写到这个路径（相对会话工作目录）。不填则只返回内容。',
          },
        },
        required: ['profile'],
      },
      async execute(rawArgs, exec) {
        const args = asRecord(rawArgs)
        const result = computeAll(asRecord(args.profile))
        const content = renderWorksheet(result)
        const target = args.outputPath ? resolvePath(args.outputPath, exec) : null
        if (target) {
          mkdirSync(dirname(target), { recursive: true })
          writeFileSync(target, content, 'utf8')
        }
        return { content, path: target, totals: result.totals }
      },
    },
    {
      name: 'tax_report',
      description: '出财税合规检测报告（Markdown，六段结构）：数据质量结论、风险清单、误报声明、整改建议、待核清单、边界。含风险体检打分与绿灯/黄灯/红灯清单。报告性质是风险排查与整改参考，非审计报告、非鉴证意见。',
      parameters: {
        type: 'object',
        properties: {
          profile: PROFILE_SCHEMA,
          outputPath: { type: 'string', description: '可选：写到这个路径（相对会话工作目录）。' },
        },
        required: ['profile'],
      },
      async execute(rawArgs, exec) {
        const args = asRecord(rawArgs)
        const result = computeAll(asRecord(args.profile))
        const content = renderReport(result)
        const target = args.outputPath ? resolvePath(args.outputPath, exec) : null
        if (target) {
          mkdirSync(dirname(target), { recursive: true })
          writeFileSync(target, content, 'utf8')
        }
        return { content, path: target, score: result.score, summary: result.reconciliation.summary }
      },
    },
    {
      name: 'tax_import',
      description: '读本地 xlsx / csv 表格并转成测算输入：按工作表名识别收入明细、进项明细、合同台账、资产负债表、利润表、现金流量表。认不出的列或表会原样报出，不猜。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '本地 xlsx 或 csv 路径（相对会话工作目录或绝对路径）。' },
          sheet: { type: 'string', description: '可选：只读这一张表。' },
        },
        required: ['path'],
      },
      async execute(rawArgs, exec) {
        const args = asRecord(rawArgs)
        const target = resolvePath(args.path, exec)
        if (!target) throw new Error('请提供 path')
        if (target.toLowerCase().endsWith('.csv')) {
          const text = readFileSync(target, 'utf8')
          const table = parseCsv(text)
          const name = 'CSV'
          const imported = importWorkbook([{ name, rows: [table.header, ...table.rows.map((row) => table.header.map((key) => row[key] ?? ''))] }])
          return { path: target, sheetNames: [name], ...imported }
        }
        const buffer = readFileSync(target)
        const first = readTable(buffer, args.sheet)
        const { sheets } = await import('./engine/xlsx.js').then((module) => module.readXlsx(buffer))
        const imported = importWorkbook(sheets)
        return {
          path: target,
          sheetNames: sheets.map((sheet) => sheet.name),
          preview: { header: first.header, rowCount: first.rows.length, firstRows: first.rows.slice(0, 5) },
          ...imported,
        }
      },
    },
    {
      name: 'tax_export',
      description: '导出测算文件：xlsx 工作簿（封面/税额表/增值税明细/勾稽差异/风险体检/依据索引六张表）或税额表 CSV。写到会话工作目录。',
      parameters: {
        type: 'object',
        properties: {
          profile: PROFILE_SCHEMA,
          format: { type: 'string', enum: ['xlsx', 'csv'], description: 'xlsx（默认）或 csv。' },
          outputPath: { type: 'string', description: '输出路径（相对会话工作目录）。默认在工作目录下生成。' },
        },
        required: ['profile'],
      },
      async execute(rawArgs, exec) {
        const args = asRecord(rawArgs)
        const result = computeAll(asRecord(args.profile))
        const format = args.format === 'csv' ? 'csv' : 'xlsx'
        const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
        const fallback = `taxscale-${result.meta.companyName || 'workspace'}-${stamp}.${format}`.replace(/[\\/:*?"<>|]/g, '_')
        const target = args.outputPath
          ? resolvePath(args.outputPath, exec)
          : resolve(sessionCwd(exec), fallback)
        mkdirSync(dirname(target), { recursive: true })
        if (format === 'csv') {
          writeFileSync(target, exportTaxCsv(result), 'utf8')
        } else {
          writeFileSync(target, exportWorkbook(result))
        }
        return { path: target, format, totals: result.totals }
      },
    },
    {
      name: 'tax_read',
      description: '自动读取本地 PDF / Word(docx) / Excel(xlsx,csv) / Markdown(txt) 文档，抽取正文文字与表格，并从表格里尽力识别财税数据（收入、三表科目、进项、合同）。PDF 只支持文本型，扫描件需 OCR；识别不出的如实报出，不猜数。中文：读一份文档，把里面的文字和财税表格抽出来。',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: '本地文件路径，相对会话工作目录或绝对路径。' },
          mode: {
            type: 'string',
            enum: ['all', 'text', 'finance'],
            description: 'all=正文+表格+财税识别（默认）；text=只要正文与表格；finance=只要财税数据。',
          },
          maxChars: { type: 'number', description: '正文最多返回多少字，默认 20000，防止长文档灌爆上下文。' },
        },
        required: ['path'],
      },
      async execute(rawArgs, exec) {
        const args = asRecord(rawArgs)
        const target = resolvePath(args.path, exec)
        if (!target) throw new Error('请提供 path')
        const doc = await readDocument(target)
        const mode = args.mode === 'text' || args.mode === 'finance' ? args.mode : 'all'
        const maxChars = Number.isFinite(args.maxChars) && args.maxChars > 0 ? Math.floor(args.maxChars) : 20000
        const text = doc.text.length > maxChars ? `${doc.text.slice(0, maxChars)}\n…（已截断，共 ${doc.text.length} 字）` : doc.text
        const out = {
          path: target,
          kind: doc.kind,
          text: mode === 'finance' ? '' : text,
          truncated: doc.text.length > maxChars,
          tables: mode === 'finance' ? [] : doc.tables.slice(0, 20),
          tableCount: doc.tables.length,
          finance: mode === 'text' ? null : (doc.finance || (doc.imported ? {
            patch: doc.imported.patch,
            recognized: (doc.workbook || []).length - (doc.imported.unknownSheets || []).length,
            unknown: doc.imported.unknownSheets,
          } : null)),
          warnings: doc.warnings,
          summary: summarizeDocument(doc),
        }
        return out
      },
    },
  ]
}

/**
 * 给每个工具补上 output 契约。
 * DSH 0.2.2+ 的 tools.register() 硬性要求 output { schema, render }（缺了直接注册失败），
 * presentationMeta 则给 dsh-go 画原生工具卡。两者都在 engine/tool-output.js 里集中定义。
 */
function withToolOutputs(definitions) {
  const outputs = buildToolOutputs()
  return definitions.map((definition) => {
    const output = outputs[definition.name]
    return output ? { ...definition, output } : definition
  })
}

function buildSummary(result) {
  return {
    companyName: result.meta.companyName,
    period: result.meta.period,
    taxpayer: result.identity.taxpayer,
    gross: result.totals.gross,
    relief: result.totals.relief,
    payable: result.totals.payable,
    composition: result.composition,
    warnings: result.warnings.length,
    steps: result.steps.map((step) => `第${step.step}步 ${step.title}`),
    text: `法定税额 ${fmt(result.totals.gross)}，减免 ${fmt(result.totals.relief)}，本期应纳 ${fmt(result.totals.payable)}。构成：${result.composition.map((row) => `${row.tax} ${fmt(row.amount)}（${pct(row.share)}）`).join('，') || '无'}。`,
  }
}

function registerTools(ctx, warn, disposers) {
  if (ctx.tools === undefined || typeof ctx.tools.register !== 'function') {
    warn('[taxscale] 宿主没有 tools 服务：算税工具未注册（技能与面板仍可用）')
    return
  }
  for (const definition of withToolOutputs(buildTaxTools())) {
    try {
      disposers.push(ctx.tools.register(definition))
    } catch (error) {
      warn(`[taxscale] 工具 ${definition.name} 注册失败：${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/* ────────────────────────── 插件主体 ────────────────────────── */

export function apply(ctx) {
  const warn = (message) => {
    ctx.logger?.warn?.(message)
  }
  const disposers = []

  registerSkills(ctx, warn, disposers)
  registerTools(ctx, warn, disposers)

  ctx.on?.('dispose', () => {
    for (const dispose of disposers.reverse()) {
      try {
        if (typeof dispose === 'function') dispose()
      } catch {
        // 卸载阶段不再上抛。
      }
    }
  })
}

/** 供面板与测试复用的导出。 */
export { computeAll, quickTaxTable, renderBrief, renderReport, renderWorksheet }
