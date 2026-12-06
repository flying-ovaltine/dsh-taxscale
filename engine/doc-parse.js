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

import { listZipEntries } from './zip.js'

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
export async function parseDocx(bytes, inflate) {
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
export function parseMarkdown(bytes) {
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
export async function parsePdf(bytes, inflate) {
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
export function recognizeFinanceTables(tables, importWorkbook) {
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
