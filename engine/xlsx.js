/**
 * xlsx 的 Node 适配层：把 zip.js 与 xlsx-xml.js 接起来，解压用 node:zlib。
 *
 * 浏览器那边走同一条逻辑，只是解压换成 DecompressionStream——
 * 所以 XML 解析和 ZIP 布局这两层都没有第二份代码，面板和工具读出来的表一定一样。
 */

import { inflateRawSync } from 'node:zlib'
import { buildZip, listZipEntries } from './zip.js'
import {
  buildWorkbookParts, parseSharedStrings, parseSheet, parseWorkbookSheets, tableToObject,
} from './xlsx-xml.js'

export { columnIndex, columnLetter, parseRef, tableToObject } from './xlsx-xml.js'

function entryText(entries, name) {
  const entry = entries.find((item) => item.name === name)
  if (!entry) return null
  const bytes = entry.method === 0 ? entry.raw : inflateRawSync(entry.raw)
  return new TextDecoder('utf-8').decode(bytes)
}

/**
 * 读一个 xlsx。
 * 返回 { sheets: [{ name, rows }], sheetNames }
 */
export function readXlsx(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const entries = listZipEntries(bytes)

  const sharedXml = entryText(entries, 'xl/sharedStrings.xml')
  const sharedStrings = sharedXml ? parseSharedStrings(sharedXml) : []
  const workbookXml = entryText(entries, 'xl/workbook.xml')
  const relsXml = entryText(entries, 'xl/_rels/workbook.xml.rels')

  const declared = parseWorkbookSheets(workbookXml, relsXml)
  const sheets = []

  for (const [index, item] of declared.entries()) {
    const xml = entryText(entries, item.path) || entryText(entries, `xl/worksheets/sheet${index + 1}.xml`)
    if (!xml) continue
    sheets.push({ name: item.name, rows: parseSheet(xml, sharedStrings) })
  }

  if (sheets.length === 0) {
    const fallback = entries
      .filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name))
    for (const [index, entry] of fallback.entries()) {
      const bytesOfSheet = entry.method === 0 ? entry.raw : inflateRawSync(entry.raw)
      const xml = new TextDecoder('utf-8').decode(bytesOfSheet)
      sheets.push({ name: `Sheet${index + 1}`, rows: parseSheet(xml, sharedStrings) })
    }
  }

  if (sheets.length === 0) throw new Error('xlsx 内没有工作表')
  return { sheets, sheetNames: sheets.map((sheet) => sheet.name) }
}

/** 把第一张（或指定名字的）表读成对象数组，首行当表头。 */
export function readTable(buffer, sheetName) {
  const { sheets } = readXlsx(buffer)
  const sheet = sheetName ? (sheets.find((item) => item.name === sheetName) || sheets[0]) : sheets[0]
  if (!sheet) return { header: [], rows: [] }
  const table = tableToObject(sheet)
  return { ...table, sheetName: sheet.name, sheetNames: sheets.map((item) => item.name) }
}

/**
 * 写一个 xlsx。
 * sheets: [{ name, rows, headerRows, columnWidths }]
 */
export function writeXlsx(sheets) {
  return buildZip(buildWorkbookParts(sheets))
}
