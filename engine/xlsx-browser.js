/**
 * 浏览器侧的 xlsx 读写：跟 Node 走同一套 ZIP 与 XML 逻辑，只把解压换成 DecompressionStream。
 *
 * 面板里点"导入表格"走这里；对话工具走 engine/xlsx.js。两条路的解析结果必须一致，
 * 所以两边都只调用 xlsx-xml.js，没有各自的解析实现。
 */

import { buildZip, listZipEntries } from './zip.js'
import {
  buildWorkbookParts, parseSharedStrings, parseSheet, parseWorkbookSheets, tableToObject,
} from './xlsx-xml.js'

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
export async function readXlsxBrowser(input) {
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
export function writeXlsxBrowser(sheets) {
  return buildZip(buildWorkbookParts(sheets))
}

/**
 * 浏览器侧的同名导出：面板内联打包时用它顶替 xlsx.js（那边依赖 node:zlib）。
 * 写入是同步的，所以可以直接给 export.js 用。
 */
export const writeXlsx = writeXlsxBrowser
