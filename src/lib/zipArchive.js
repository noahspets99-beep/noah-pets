/**
 * Pure, zero-dependency PKZIP 2.04g archive builder.
 * Supports UTF-8 filenames (flag 0x0800), CRC-32 checksums, MS-DOS timestamps,
 * and standard deflate-raw compression via Web CompressionStream with automatic
 * STORE (method 0) fallback.
 */

const textEncoder = new TextEncoder()

// Precompute standard IEEE 802.3 CRC-32 lookup table
const CRC32_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i += 1) {
  let c = i
  for (let bit = 0; bit < 8; bit += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  CRC32_TABLE[i] = c >>> 0
}

/**
 * Computes unsigned 32-bit CRC-32 for a Uint8Array.
 */
export function crc32(bytes) {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function toDosDateTime(date = new Date()) {
  const safeDate = date instanceof Date && !Number.isNaN(date.getTime())
    ? date
    : new Date()
  const year = Math.min(Math.max(safeDate.getFullYear(), 1980), 2107)
  const month = safeDate.getMonth() + 1
  const day = safeDate.getDate()
  const hours = safeDate.getHours()
  const minutes = safeDate.getMinutes()
  const seconds = Math.floor(safeDate.getSeconds() / 2)

  const dosTime = (hours << 11) | (minutes << 5) | seconds
  const dosDate = ((year - 1980) << 9) | (month << 5) | day
  return { dosTime: dosTime & 0xffff, dosDate: dosDate & 0xffff }
}

function normalizeEntryPath(path) {
  return String(path || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
}

async function tryDeflateRaw(rawBytes) {
  if (typeof CompressionStream !== 'function') return null
  if (rawBytes.length === 0) return null
  try {
    const cs = new CompressionStream('deflate-raw')
    const writer = cs.writable.getWriter()
    writer.write(rawBytes)
    writer.close()
    const compressedBuffer = await new Response(cs.readable).arrayBuffer()
    const compressed = new Uint8Array(compressedBuffer)
    return compressed.length < rawBytes.length ? compressed : null
  } catch {
    return null
  }
}

function concatChunks(chunks) {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const result = new Uint8Array(totalLength)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}

/**
 * Packages an array of `{ path, content }` entries into a valid ZIP Uint8Array.
 * `content` may be a UTF-8 string or a Uint8Array.
 */
export async function createZipArchive(
  files = [],
  { now = new Date(), compress = true } = {},
) {
  const { dosTime, dosDate } = toDosDateTime(now)
  const localParts = []
  const centralParts = []
  let localOffset = 0
  let entryCount = 0

  for (const file of files) {
    if (!file || !file.path) continue
    const normalizedPath = normalizeEntryPath(file.path)
    if (!normalizedPath) continue

    const nameBytes = textEncoder.encode(normalizedPath)
    const rawBytes =
      file.content instanceof Uint8Array
        ? file.content
        : textEncoder.encode(String(file.content ?? ''))

    const crc = crc32(rawBytes)
    let method = 0 // STORE
    let payloadBytes = rawBytes

    if (compress) {
      const deflated = await tryDeflateRaw(rawBytes)
      if (deflated) {
        method = 8 // DEFLATE
        payloadBytes = deflated
      }
    }

    const flags = 0x0800 // UTF-8 filename encoding
    const versionNeeded = 20 // PKZIP 2.0

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(localHeader.buffer)
    lv.setUint32(0, 0x04034b50, true) // signature
    lv.setUint16(4, versionNeeded, true)
    lv.setUint16(6, flags, true)
    lv.setUint16(8, method, true)
    lv.setUint16(10, dosTime, true)
    lv.setUint16(12, dosDate, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, payloadBytes.length, true)
    lv.setUint32(22, rawBytes.length, true)
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true) // extra length
    localHeader.set(nameBytes, 30)

    localParts.push(localHeader, payloadBytes)

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(centralHeader.buffer)
    cv.setUint32(0, 0x02014b50, true) // signature
    cv.setUint16(4, 20, true) // version made by (2.0)
    cv.setUint16(6, versionNeeded, true)
    cv.setUint16(8, flags, true)
    cv.setUint16(10, method, true)
    cv.setUint16(12, dosTime, true)
    cv.setUint16(14, dosDate, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, payloadBytes.length, true)
    cv.setUint32(24, rawBytes.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint16(30, 0, true) // extra length
    cv.setUint16(32, 0, true) // comment length
    cv.setUint16(34, 0, true) // disk number start
    cv.setUint16(36, 0, true) // internal file attrs
    cv.setUint32(38, 0, true) // external file attrs
    cv.setUint32(42, localOffset, true)
    centralHeader.set(nameBytes, 46)

    centralParts.push(centralHeader)

    localOffset += localHeader.length + payloadBytes.length
    entryCount += 1
  }

  const centralDirectory = concatChunks(centralParts)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true) // signature
  ev.setUint16(4, 0, true) // disk number
  ev.setUint16(6, 0, true) // central dir start disk
  ev.setUint16(8, entryCount, true)
  ev.setUint16(10, entryCount, true)
  ev.setUint32(12, centralDirectory.length, true)
  ev.setUint32(16, localOffset, true)
  ev.setUint16(20, 0, true) // comment length

  return concatChunks([...localParts, centralDirectory, eocd])
}
