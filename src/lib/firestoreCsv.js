/**
 * Pure, zero-dependency Firestore → UTF-8 CSV serialization helpers.
 * Safe for both browser bundles and Node.js scripts/tests.
 * Strictly read-only: performs formatting and normalization only.
 */

const INVALID_FILENAME_CHARS_RE = /[<>:"/\\|?*\p{Cc}]/gu

/**
 * Pure JS Uint8Array → Base64 encoder (works in browser and Node without Buffer).
 */
function bytesToBase64(bytes) {
  if (!bytes || bytes.length === 0) return ''
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...chunk)
  }
  if (typeof btoa === 'function') {
    return btoa(binary)
  }
  // Fallback pure-JS base64 encoder if btoa is unavailable
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let output = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0
    const triplet = (a << 16) | (b << 8) | c
    output += alphabet[(triplet >> 18) & 63]
    output += alphabet[(triplet >> 12) & 63]
    output += i + 1 < bytes.length ? alphabet[(triplet >> 6) & 63] : '='
    output += i + 2 < bytes.length ? alphabet[triplet & 63] : '='
  }
  return output
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function timestampFromSecondsNanos(seconds, nanoseconds = 0) {
  const sec = Number(seconds)
  const nanos = Number(nanoseconds) || 0
  if (!Number.isFinite(sec) || !Number.isFinite(nanos)) return null
  const ms = sec * 1000 + Math.round(nanos / 1e6)
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function tryExtractPlainTimestampIso(value) {
  if (!isPlainObject(value)) return null
  const keys = Object.keys(value)
  if (keys.length === 0 || keys.length > 2) return null

  const isPublicShape = keys.every(
    (k) => k === 'seconds' || k === 'nanoseconds',
  )
  if (isPublicShape && typeof value.seconds === 'number') {
    if (
      'nanoseconds' in value &&
      typeof value.nanoseconds !== 'number'
    ) {
      return null
    }
    return timestampFromSecondsNanos(value.seconds, value.nanoseconds ?? 0)
  }

  const isInternalShape = keys.every(
    (k) => k === '_seconds' || k === '_nanoseconds',
  )
  if (isInternalShape && typeof value._seconds === 'number') {
    if (
      '_nanoseconds' in value &&
      typeof value._nanoseconds !== 'number'
    ) {
      return null
    }
    return timestampFromSecondsNanos(value._seconds, value._nanoseconds ?? 0)
  }

  return null
}

/**
 * Recursively normalizes any Firestore SDK value (client or serialized backend)
 * into a lossless JSON-safe value with Timestamps converted to ISO 8601 strings.
 */
export function normalizeFirestoreValue(value, seen = new Set()) {
  if (value === null || value === undefined) return null

  const t = typeof value
  if (t === 'boolean' || t === 'string') return value
  if (t === 'number') return Number.isFinite(value) ? value : String(value)
  if (t === 'bigint') return value.toString()
  if (t === 'symbol' || t === 'function') return String(value)

  // Date instance
  if (value instanceof Date) {
    return !Number.isNaN(value.getTime()) ? value.toISOString() : String(value)
  }

  // Binary data (Uint8Array / Node Buffer)
  if (value instanceof Uint8Array) {
    return {
      __type: 'Bytes',
      base64: bytesToBase64(value),
    }
  }

  // Firestore Timestamp instance (client or Admin SDK)
  if (typeof value.toDate === 'function') {
    try {
      const date = value.toDate()
      if (date instanceof Date && !Number.isNaN(date.getTime())) {
        return date.toISOString()
      }
      return String(date)
    } catch {
      return String(value)
    }
  }

  // Firestore Bytes instance (client SDK)
  if (typeof value.toBase64 === 'function') {
    try {
      return {
        __type: 'Bytes',
        base64: value.toBase64(),
      }
    } catch {
      return { __type: 'Bytes', base64: '' }
    }
  }

  // Pre-serialized backend Timestamp marker
  if (
    value.__type === 'Timestamp' &&
    typeof value.iso === 'string' &&
    value.iso.length > 0
  ) {
    return value.iso
  }

  // Pre-serialized backend Bytes marker
  if (value.__type === 'Bytes' && typeof value.base64 === 'string') {
    return { __type: 'Bytes', base64: value.base64 }
  }

  // Firestore DocumentReference (client or Admin SDK, or pre-serialized marker)
  if (
    (value.__type === 'DocumentReference' && typeof value.path === 'string') ||
    (typeof value.path === 'string' &&
      typeof value.id === 'string' &&
      ('firestore' in value || 'parent' in value))
  ) {
    return { __type: 'DocumentReference', path: value.path }
  }

  // Firestore GeoPoint (client or Admin SDK, or pre-serialized marker)
  if (
    typeof value.latitude === 'number' &&
    typeof value.longitude === 'number' &&
    (value.__type === 'GeoPoint' ||
      value.constructor?.name === 'GeoPoint' ||
      typeof value.isEqual === 'function')
  ) {
    return {
      __type: 'GeoPoint',
      latitude: value.latitude,
      longitude: value.longitude,
    }
  }

  // Firestore VectorValue
  if (typeof value.toArray === 'function') {
    try {
      const arr = value.toArray()
      if (Array.isArray(arr)) {
        return arr.map((item) => normalizeFirestoreValue(item, seen))
      }
    } catch {
      /* fall through to plain object handling */
    }
  }

  // Plain Timestamp shape ({ seconds, nanoseconds } or { _seconds, _nanoseconds })
  const plainIso = tryExtractPlainTimestampIso(value)
  if (plainIso !== null) {
    return plainIso
  }

  // Branch-scoped cycle guard (allows shared non-circular references in full)
  if (seen.has(value)) {
    return '[Circular]'
  }
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => normalizeFirestoreValue(item, seen))
    }

    const out = {}
    for (const [key, nested] of Object.entries(value)) {
      if (nested === undefined) continue
      out[key] = normalizeFirestoreValue(nested, seen)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

/**
 * RFC 4180 CSV field escaper.
 * Preserves literal empty strings as "" so they stay distinguishable from null/missing.
 */
function escapeCsvString(str, { quoteEmpty = true } = {}) {
  if (str === '') return quoteEmpty ? '""' : ''
  const needsQuotes =
    str.includes(',') ||
    str.includes('"') ||
    str.includes('\r') ||
    str.includes('\n') ||
    str.includes('\t') ||
    str.trim() !== str
  if (!needsQuotes) return str
  return `"${str.replace(/"/g, '""')}"`
}

/**
 * Formats a single Firestore field value into an RFC 4180 CSV cell.
 * Does NOT prepend apostrophes to +/- values so phone numbers and signed numbers
 * remain clean for Excel and Supabase migration.
 */
export function formatCsvCell(rawValue) {
  const val = normalizeFirestoreValue(rawValue)
  if (val === null || val === undefined) return ''
  if (typeof val === 'boolean') return val ? 'true' : 'false'
  if (typeof val === 'number') return String(val)
  if (typeof val === 'object') {
    return escapeCsvString(JSON.stringify(val), { quoteEmpty: true })
  }
  return escapeCsvString(String(val), { quoteEmpty: true })
}

function chooseSafeFieldHeader(rawKey, takenHeaders) {
  if (!takenHeaders.has(rawKey)) {
    takenHeaders.add(rawKey)
    return rawKey
  }
  let candidate = `_field_${rawKey}`
  let counter = 2
  while (takenHeaders.has(candidate)) {
    candidate = `_field_${counter}_${rawKey}`
    counter += 1
  }
  takenHeaders.add(candidate)
  return candidate
}

/**
 * Serializes an array of Firestore documents into a single UTF-8 CSV string.
 *
 * Each document entry should have:
 *   { id, path?, parentDocumentId?, parentCollectionPath?, data }
 */
export function serializeCollectionToCsv(
  documents = [],
  { isSubcollection = false, includeBom = true } = {},
) {
  const metaHeaders = isSubcollection
    ? [
        'document_id',
        'document_path',
        'parent_document_id',
        'parent_collection_path',
      ]
    : ['document_id']

  const seenDocKeys = new Set()
  const uniqueDocs = []
  let duplicatesSkipped = 0

  for (const doc of documents) {
    if (!doc) continue
    const dedupeKey = doc.path || doc.id
    if (!dedupeKey) continue
    if (seenDocKeys.has(dedupeKey)) {
      duplicatesSkipped += 1
      continue
    }
    seenDocKeys.add(dedupeKey)
    uniqueDocs.push(doc)
  }

  const fieldKeysSet = new Set()
  for (const doc of uniqueDocs) {
    const data = doc.data
    if (!data || typeof data !== 'object') continue
    for (const key of Object.keys(data)) {
      fieldKeysSet.add(key)
    }
  }

  const sortedFieldKeys = Array.from(fieldKeysSet).sort((a, b) =>
    a.localeCompare(b),
  )

  const takenHeaders = new Set(metaHeaders)
  const fieldHeaderPairs = sortedFieldKeys.map((rawKey) => ({
    rawKey,
    header: chooseSafeFieldHeader(rawKey, takenHeaders),
  }))

  const headers = [...metaHeaders, ...fieldHeaderPairs.map((p) => p.header)]
  const lines = [
    headers.map((h) => escapeCsvString(h, { quoteEmpty: false })).join(','),
  ]

  for (const doc of uniqueDocs) {
    const data =
      doc.data && typeof doc.data === 'object' ? doc.data : {}
    const row = isSubcollection
      ? [
          formatCsvCell(doc.id ?? ''),
          formatCsvCell(doc.path ?? doc.id ?? ''),
          formatCsvCell(doc.parentDocumentId ?? null),
          formatCsvCell(doc.parentCollectionPath ?? null),
        ]
      : [formatCsvCell(doc.id ?? '')]

    for (const { rawKey } of fieldHeaderPairs) {
      if (Object.prototype.hasOwnProperty.call(data, rawKey)) {
        row.push(formatCsvCell(data[rawKey]))
      } else {
        row.push('')
      }
    }

    lines.push(row.join(','))
  }

  const csvBody = `${lines.join('\r\n')}\r\n`
  const csv = includeBom ? `\uFEFF${csvBody}` : csvBody

  return {
    csv,
    rowCount: uniqueDocs.length,
    columnCount: headers.length,
    headers,
    duplicatesSkipped,
  }
}

/**
 * Generates a unique, filesystem-safe CSV filename for a collection hierarchy key.
 * Collisions are checked case-insensitively for Windows/macOS compatibility.
 */
export function buildUniqueCsvFilename(hierarchyKey, usedNamesLower = new Set()) {
  const rawBase = String(hierarchyKey || 'collection')
    .trim()
    .replace(/\//g, '__')
    .replace(INVALID_FILENAME_CHARS_RE, '_')
    .replace(/\s+/g, '_')
    .replace(/_{3,}/g, '__')
    .replace(/^[._]+|[._]+$/g, '')

  const base = rawBase || 'collection'
  let candidate = `${base}.csv`
  let suffix = 2

  while (usedNamesLower.has(candidate.toLowerCase())) {
    candidate = `${base}_${suffix}.csv`
    suffix += 1
  }

  usedNamesLower.add(candidate.toLowerCase())
  return candidate
}

/**
 * Formats the ZIP archive filename using local calendar YYYY-MM-DD.
 */
export function formatBackupZipFilename(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `firebase-database-backup-${year}-${month}-${day}.zip`
}
