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
export async function readDocumentBrowser(file) {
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
