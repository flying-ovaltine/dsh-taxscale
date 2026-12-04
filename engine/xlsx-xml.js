/**
 * xlsx 的 XML 层：纯逻辑，Node 与浏览器共用。
 *
 * 拆出来的原因很实际：面板在浏览器里也要能导入/导出 xlsx，
 * 而 node:zlib 在那边不存在。所以这一层只碰字符串，
 * 压缩与解压由调用方注入（sheets.js 会在 Node 侧接 zlib）。
 */

/** XML 实体反转义。 */
export function unescapeXml(text) {
  return String(text)
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

export function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 取标签内所有 <t> 文本拼接（富文本会被拆成多个 run）。 */
function joinTextRuns(xml) {
  const parts = []
  const regex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g
  let match = regex.exec(xml)
  while (match !== null) {
    parts.push(unescapeXml(match[1]))
    match = regex.exec(xml)
  }
  return parts.join('')
}

/** 解析 sharedStrings.xml。 */
export function parseSharedStrings(xml) {
  if (!xml) return []
  const out = []
  const chunks = String(xml).split('<si>').slice(1)
  if (chunks.length === 0) {
    // 自闭合写法 <si/>
    const alt = String(xml).split(/<si\s*\/>/).slice(1)
    return alt.map(() => '')
  }
  for (const chunk of chunks) out.push(joinTextRuns(chunk))
  return out
}

/** 列号：A→1, AA→27。 */
export function columnIndex(ref) {
  const letters = String(ref).replace(/[^A-Za-z]/g, '').toUpperCase()
  let index = 0
  for (const ch of letters) {
    index = index * 26 + (ch.charCodeAt(0) - 64)
  }
  return index
}

/** "B7" → { col: 2, row: 7 } */
export function parseRef(ref) {
  const match = /^([A-Za-z]+)(\d+)$/.exec(String(ref).trim())
  if (match === null) return null
  return { col: columnIndex(match[1]), row: Number(match[2]) }
}

/** 列号数字转字母：1→A */
export function columnLetter(index) {
  let n = index
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

/** 解析一张 sheet 的 XML，返回二维数组。 */
export function parseSheet(xml, sharedStrings) {
  const rows = []
  const rowRegex = /<row[^>]*?(?:r="(\d+)")?[^>]*>([\s\S]*?)<\/row>/g
  let rowMatch = rowRegex.exec(xml)
  let fallbackRow = 0

  while (rowMatch !== null) {
    fallbackRow += 1
    const rowNumber = rowMatch[1] ? Number(rowMatch[1]) : fallbackRow
    const body = rowMatch[2]
    const cells = []
    const cellRegex = /<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g
    let cellMatch = cellRegex.exec(body)
    let fallbackCol = 0

    while (cellMatch !== null) {
      fallbackCol += 1
      const attrs = cellMatch[1] || ''
      const inner = cellMatch[2] || ''
      const refMatch = /r="([A-Za-z]+\d+)"/.exec(attrs)
      const typeMatch = /t="([^"]+)"/.exec(attrs)
      const type = typeMatch ? typeMatch[1] : 'n'
      const parsed = refMatch ? parseRef(refMatch[1]) : null
      const col = parsed ? parsed.col : fallbackCol

      let value = ''
      if (type === 's') {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner)
        const index = vMatch ? Number(vMatch[1]) : -1
        value = sharedStrings[index] ?? ''
      } else if (type === 'inlineStr') {
        value = joinTextRuns(inner)
      } else {
        const vMatch = /<v>([\s\S]*?)<\/v>/.exec(inner)
        const raw = vMatch ? unescapeXml(vMatch[1]) : ''
        if (raw !== '' && type === 'n') {
          const n = Number(raw)
          value = Number.isFinite(n) ? n : raw
        } else {
          value = raw
        }
      }

      while (cells.length < col - 1) cells.push('')
      cells[col - 1] = value
      cellMatch = cellRegex.exec(body)
    }

    while (rows.length < rowNumber - 1) rows.push([])
    rows[rowNumber - 1] = cells
    rowMatch = rowRegex.exec(xml)
  }

  return rows
}

/** 由 workbook.xml + rels 算出「表名 → 内部路径」。 */
export function parseWorkbookSheets(workbookXml, relsXml) {
  const relMap = new Map()
  if (relsXml) {
    const relRegex = /<Relationship([^>]*?)\/?>/g
    let match = relRegex.exec(relsXml)
    while (match !== null) {
      const idMatch = /Id="([^"]+)"/.exec(match[1])
      const targetMatch = /Target="([^"]+)"/.exec(match[1])
      if (idMatch && targetMatch) {
        let target = targetMatch[1]
        if (target.startsWith('/')) target = target.slice(1)
        else if (!target.startsWith('xl/')) target = `xl/${target}`
        relMap.set(idMatch[1], target.replace(/^xl\/xl\//, 'xl/'))
      }
      match = relRegex.exec(relsXml)
    }
  }

  const sheets = []
  if (workbookXml) {
    // 注意：必须要求 <sheet 后面跟空白，否则 <sheets> 也会被匹配，多出一张假表。
    const sheetRegex = /<sheet\s+([^>]*?)\/?>/g
    let match = sheetRegex.exec(workbookXml)
    let index = 0
    while (match !== null) {
      index += 1
      const nameMatch = /name="([^"]*)"/.exec(match[1])
      const ridMatch = /r:id="([^"]+)"/.exec(match[1])
      const name = nameMatch ? unescapeXml(nameMatch[1]) : `Sheet${index}`
      const target = ridMatch ? relMap.get(ridMatch[1]) : null
      sheets.push({ name, path: target || `xl/worksheets/sheet${index}.xml` })
      match = sheetRegex.exec(workbookXml)
    }
  }

  return sheets
}

/** 生成一张 sheet 的 XML。 */
export function buildSheetXml(rows, options = {}) {
  const headerRows = options.headerRows === undefined ? 1 : options.headerRows
  const columnWidths = options.columnWidths || []
  const parts = []
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>')
  parts.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">')

  if (columnWidths.length > 0) {
    parts.push('<cols>')
    columnWidths.forEach((width, index) => {
      parts.push(`<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`)
    })
    parts.push('</cols>')
  }

  parts.push('<sheetData>')
  rows.forEach((row, rowIndex) => {
    const r = rowIndex + 1
    const cells = []
    row.forEach((cell, colIndex) => {
      if (cell === null || cell === undefined || cell === '') return
      const ref = `${columnLetter(colIndex + 1)}${r}`
      const isHeader = r <= headerRows
      if (typeof cell === 'number' && Number.isFinite(cell)) {
        cells.push(`<c r="${ref}"${isHeader ? ' s="1"' : ' s="2"'}><v>${cell}</v></c>`)
      } else {
        cells.push(`<c r="${ref}" t="inlineStr"${isHeader ? ' s="1"' : ''}><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`)
      }
    })
    parts.push(`<row r="${r}">${cells.join('')}</row>`)
  })
  parts.push('</sheetData>')
  parts.push('</worksheet>')
  return parts.join('')
}

export function buildStylesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00"/></numFmts>
<fonts count="3">
<font><sz val="11"/><color theme="1"/><name val="等线"/><family val="2"/></font>
<font><b/><sz val="11"/><color theme="1"/><name val="等线"/><family val="2"/></font>
<font><sz val="11"/><color theme="1"/><name val="等线"/><family val="2"/></font>
</fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="164" fontId="2" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`
}

/** 生成 wb 级别的那几个 XML 文件。 */
export function buildWorkbookParts(sheets) {
  const safeNames = sheets.map((sheet, index) => String(sheet.name || `Sheet${index + 1}`)
    .replace(/[[\]:*?/\\]/g, '_')
    .slice(0, 31))

  const parts = []
  parts.push({
    name: '[Content_Types].xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('\n')}
</Types>`,
  })

  parts.push({
    name: '_rels/.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  })

  parts.push({
    name: 'xl/workbook.xml',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>
${safeNames.map((name, index) => `<sheet name="${escapeXml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('\n')}
</sheets>
</workbook>`,
  })

  parts.push({
    name: 'xl/_rels/workbook.xml.rels',
    data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('\n')}
<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  })

  parts.push({ name: 'xl/styles.xml', data: buildStylesXml() })

  sheets.forEach((sheet, index) => {
    parts.push({
      name: `xl/worksheets/sheet${index + 1}.xml`,
      data: buildSheetXml(sheet.rows, {
        headerRows: sheet.headerRows,
        columnWidths: sheet.columnWidths,
      }),
    })
  })

  return parts
}

/** 把 { name, rows } 转成 { header, rows: object[] }。 */
export function tableToObject(sheet) {
  const rows = sheet.rows || []
  const header = (rows[0] || []).map((cell) => String(cell ?? '').trim())
  const objects = rows.slice(1)
    .filter((row) => row.some((cell) => String(cell ?? '').trim() !== ''))
    .map((row) => {
      const record = {}
      header.forEach((key, index) => {
        if (key === '') return
        record[key] = row[index] ?? ''
      })
      return record
    })
  return { header, rows: objects }
}
