/**
 * 文档读取的 Node 适配层：按扩展名分发，注入 node:zlib 解压。
 * 面板（webview）走 doc-browser.js，两边共用 doc-parse.js 的抽取逻辑。
 */

import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { extname } from 'node:path'

import { parseDocx, parseMarkdown, parsePdf, recognizeFinanceTables } from './doc-parse.js'
import { readXlsx, readTable } from './xlsx.js'
import { parseCsv, importWorkbook } from './import.js'

const SUPPORTED = ['.pdf', '.docx', '.xlsx', '.csv', '.md', '.txt']

/** 字节 → zlib.inflateRawSync 版解压器（PDF 的 FlateDecode 是 zlib 裸流）。 */
function inflate(bytes) {
  return new Uint8Array(inflateRawSync(Buffer.from(bytes)))
}

/**
 * 读一个本地文件并抽取内容。
 * 返回 { kind, text, tables, warnings, workbook?, finance? }
 */
export async function readDocument(filePath) {
  const ext = extname(filePath).toLowerCase()
  if (!SUPPORTED.includes(ext)) {
    throw new Error(`不支持的文件类型「${ext || '无扩展名'}」。支持：${SUPPORTED.join('、')}`)
  }
  const buf = readFileSync(filePath)
  const bytes = new Uint8Array(buf)
  const result = { kind: ext.slice(1), text: '', tables: [], warnings: [], finance: null }

  if (ext === '.md' || ext === '.txt') {
    const parsed = parseMarkdown(bytes)
    result.text = parsed.text
    result.tables = parsed.tables
    result.warnings = parsed.warnings
  } else if (ext === '.docx') {
    const parsed = await parseDocx(bytes, inflate)
    result.text = parsed.text
    result.tables = parsed.tables
    result.warnings = parsed.warnings
  } else if (ext === '.pdf') {
    const parsed = await parsePdf(bytes, inflate)
    result.text = parsed.text
    result.tables = parsed.tables
    result.warnings = parsed.warnings
  } else if (ext === '.csv') {
    const table = parseCsv(new TextDecoder('utf-8').decode(bytes))
    const matrix = [table.header, ...table.rows.map((row) => table.header.map((h) => row[h] ?? ''))]
    result.text = matrix.map((row) => row.join(' | ')).join('\n')
    result.tables = [matrix]
    // CSV 没有 sheet 名，按表头内容猜类型（与 docx/md 表格同一套逻辑）
    const guessed = recognizeFinanceTables([matrix], importWorkbook)
    result.imported = { patch: guessed.patch, unknownSheets: guessed.unknown, warnings: guessed.note ? [guessed.note] : [] }
    result.warnings = result.imported.warnings
  } else if (ext === '.xlsx') {
    const book = readXlsx(buf)
    result.workbook = book.sheets
    result.tables = book.sheets.map((sheet) => sheet.rows)
    result.text = book.sheets.map((sheet) => `【${sheet.name}】\n${sheet.rows.map((row) => row.map((cell) => cell ?? '').join(' | ')).join('\n')}`).join('\n\n')
    result.imported = importWorkbook(book.sheets)
    result.warnings = result.imported.warnings || []
  }

  // 非表格文档里若有表格，尝试认财税数据（认不出不猜）
  if (result.tables.length > 0 && !result.imported) {
    const recognized = recognizeFinanceTables(result.tables, importWorkbook)
    if (recognized.recognized > 0) result.finance = recognized
    if (recognized.note) result.warnings.push(recognized.note)
  }

  return result
}

/** 给 presentationMeta / render 用的简短摘要。 */
export function summarizeDocument(result) {
  const parts = [`已读取 ${result.kind.toUpperCase()} 文档`]
  if (result.text) parts.push(`正文 ${result.text.length} 字`)
  if (result.tables.length > 0) parts.push(`${result.tables.length} 张表`)
  if (result.finance) parts.push(`识别财税字段 ${Object.keys(result.finance.patch?.statements || {}).length} 组`)
  if (result.warnings.length > 0) parts.push(`${result.warnings.length} 条提示`)
  return parts.join(' · ')
}

export { SUPPORTED }
