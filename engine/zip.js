/**
 * ZIP 读写：纯逻辑，不依赖 node:zlib，也不依赖浏览器 API。
 *
 * 写入一律用 STORED（不压缩）——xlsx 内容本身是 XML，压缩率有限，
 * 而"不压缩"让这段代码在 Node 和浏览器里走同一条路径。文件大几倍，但只有几十 KB。
 *
 * 读取把「解压」交给调用方：Node 用 zlib.inflateRawSync，浏览器用 DecompressionStream。
 */

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[i] = c
  }
  return table
})()

export function crc32(bytes) {
  let crc = -1
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ -1) >>> 0
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input
  if (typeof input === 'string') {
    // 只在有 TextEncoder 的环境（浏览器/Node 都有）使用
    return new TextEncoder().encode(input)
  }
  throw new Error('buildZip: 条目内容必须是字符串或 Uint8Array')
}

function concat(chunks, total) {
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

/**
 * 造一个 ZIP。files: [{ name, data }]（data 为字符串或 Uint8Array）
 * 全部使用 STORED（method 0）。
 */
export function buildZip(files) {
  const chunks = []
  const central = []
  let offset = 0
  const encoder = new TextEncoder()

  for (const file of files) {
    const nameBytes = encoder.encode(file.name)
    const data = toBytes(file.data)
    const crc = crc32(data)

    const local = new Uint8Array(30)
    const localView = new DataView(local.buffer)
    localView.setUint32(0, 0x04034b50, true)
    localView.setUint16(4, 20, true)
    localView.setUint16(6, 0x0800, true) // UTF-8 文件名
    localView.setUint16(8, 0, true) // stored
    localView.setUint16(10, 0, true)
    localView.setUint16(12, 0, true)
    localView.setUint32(14, crc, true)
    localView.setUint32(18, data.length, true)
    localView.setUint32(22, data.length, true)
    localView.setUint16(26, nameBytes.length, true)
    localView.setUint16(28, 0, true)

    chunks.push(local, nameBytes, data)

    const centralHeader = new Uint8Array(46)
    const centralView = new DataView(centralHeader.buffer)
    centralView.setUint32(0, 0x02014b50, true)
    centralView.setUint16(4, 20, true)
    centralView.setUint16(6, 20, true)
    centralView.setUint16(8, 0x0800, true)
    centralView.setUint16(10, 0, true)
    centralView.setUint16(12, 0, true)
    centralView.setUint16(14, 0, true)
    centralView.setUint32(16, crc, true)
    centralView.setUint32(20, data.length, true)
    centralView.setUint32(24, data.length, true)
    centralView.setUint16(28, nameBytes.length, true)
    centralView.setUint16(30, 0, true)
    centralView.setUint16(32, 0, true)
    centralView.setUint16(34, 0, true)
    centralView.setUint16(36, 0, true)
    centralView.setUint32(38, 0, true)
    centralView.setUint32(42, offset, true)
    central.push(centralHeader, nameBytes)

    offset += local.length + nameBytes.length + data.length
  }

  const centralBytes = concat(central, central.reduce((sum, chunk) => sum + chunk.length, 0))
  const end = new Uint8Array(22)
  const endView = new DataView(end.buffer)
  endView.setUint32(0, 0x06054b50, true)
  endView.setUint16(8, files.length, true)
  endView.setUint16(10, files.length, true)
  endView.setUint32(12, centralBytes.length, true)
  endView.setUint32(16, offset, true)

  const all = [...chunks, centralBytes, end]
  const total = all.reduce((sum, chunk) => sum + chunk.length, 0)
  return concat(all, total)
}

/**
 * 列出 ZIP 条目（不解压）。
 * 返回 [{ name, method, compressedSize, raw }]，raw 是压缩后的字节。
 */
export function listZipEntries(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  let eocd = -1
  const start = Math.max(0, bytes.length - 65557)
  for (let i = bytes.length - 22; i >= start; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是有效的 xlsx（找不到 ZIP 结尾记录）')

  const count = view.getUint16(eocd + 10, true)
  let offset = view.getUint32(eocd + 16, true)
  const entries = []
  const decoder = new TextDecoder('utf-8')

  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) break
    const method = view.getUint16(offset + 10, true)
    const compressedSize = view.getUint32(offset + 20, true)
    const nameLen = view.getUint16(offset + 28, true)
    const extraLen = view.getUint16(offset + 30, true)
    const commentLen = view.getUint16(offset + 32, true)
    const localOffset = view.getUint32(offset + 42, true)
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen))

    const localNameLen = view.getUint16(localOffset + 26, true)
    const localExtraLen = view.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    const raw = bytes.subarray(dataStart, dataStart + compressedSize)

    entries.push({ name, method, compressedSize, raw })
    offset += 46 + nameLen + extraLen + commentLen
  }

  return entries
}
