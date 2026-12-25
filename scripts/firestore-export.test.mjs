import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildUniqueCsvFilename,
  formatBackupZipFilename,
  serializeCollectionToCsv,
} from '../src/lib/firestoreCsv.js'
import { crc32, createZipArchive } from '../src/lib/zipArchive.js'
import { createApp } from '../server/createApp.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')

/**
 * Full RFC 4180 CSV parser (preserves empty quoted strings vs unquoted empty cells).
 */
function parseCsv(text) {
  const input = text.startsWith('\uFEFF') ? text.slice(1) : text
  const rows = []
  let row = []
  let cell = ''
  let inQuotes = false
  let wasQuoted = false
  let i = 0

  while (i < input.length) {
    const ch = input[i]
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"'
          i += 2
        } else {
          inQuotes = false
          i += 1
        }
      } else {
        cell += ch
        i += 1
      }
    } else if (ch === '"' && cell === '') {
      inQuotes = true
      wasQuoted = true
      i += 1
    } else if (ch === ',') {
      row.push({ value: cell, quoted: wasQuoted })
      cell = ''
      wasQuoted = false
      i += 1
    } else if (ch === '\r' && input[i + 1] === '\n') {
      row.push({ value: cell, quoted: wasQuoted })
      rows.push(row)
      row = []
      cell = ''
      wasQuoted = false
      i += 2
    } else if (ch === '\n') {
      row.push({ value: cell, quoted: wasQuoted })
      rows.push(row)
      row = []
      cell = ''
      wasQuoted = false
      i += 1
    } else {
      cell += ch
      i += 1
    }
  }

  if (cell !== '' || wasQuoted || row.length > 0) {
    row.push({ value: cell, quoted: wasQuoted })
    rows.push(row)
  }

  return rows
}

function rowToObject(headers, row) {
  const out = {}
  headers.forEach((h, idx) => {
    out[h] = row[idx] ?? { value: '', quoted: false }
  })
  return out
}

// ---------------------------------------------------------------------------
// 1. CSV fidelity, Firestore types, escaping, BOM, collision guard
// ---------------------------------------------------------------------------
{
  const sharedMeta = { tag: 'premium', origin: 'India' }
  const circularRef = {
    id: 'cat-dogs',
    path: 'categories/cat-dogs',
  }
  circularRef.firestore = { self: circularRef }

  const createdDate = new Date('2026-01-15T08:30:45.123Z')
  const nestedTs = { seconds: 1737000000, nanoseconds: 250000000 }
  const internalTs = { _seconds: 1737000060, _nanoseconds: 0 }
  const geoPoint = {
    latitude: 13.0827,
    longitude: 80.2707,
    isEqual: () => false,
  }
  const bytesVal = new Uint8Array([72, 101, 108, 108, 111]) // "Hello"

  const docs = [
    {
      id: 'prod-1',
      path: 'products/prod-1',
      data: {
        id: 'internal-1',
        document_id: 'raw-user-field-value',
        name: 'Chicken Bites, "Jumbo"\nLine 2\r\nLine 3',
        price: 499.5,
        stock: 0,
        adjustment: -45.5,
        badNumber: Number.NaN,
        infNumber: Number.POSITIVE_INFINITY,
        active: true,
        featured: false,
        emptyStr: '',
        nullVal: null,
        phone: '+91 9876543210',
        currencyLabel: '₹499 — Special',
        createdAt: { toDate: () => createdDate },
        updatedAt: nestedTs,
        archivedAt: internalTs,
        categoryRef: circularRef,
        location: geoPoint,
        rawBytes: bytesVal,
        vector: { toArray: () => [0.1, 0.25, 0.9] },
        metaA: sharedMeta,
        metaB: sharedMeta,
        nested: {
          when: { toDate: () => createdDate },
          tags: ['dog', 'treat', nestedTs],
        },
        onlyInDoc1: 'present',
      },
    },
    {
      id: 'prod-2',
      path: 'products/prod-2',
      data: {
        name: 'Catnip Toy',
        onlyInDoc2: 42,
      },
    },
  ]

  const result = serializeCollectionToCsv(docs, {
    isSubcollection: false,
    includeBom: true,
  })

  assert.equal(result.rowCount, 2)
  assert.equal(result.duplicatesSkipped, 0)
  assert.ok(result.csv.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM for Excel')
  assert.ok(result.csv.includes('\r\n'), 'CSV must use CRLF line endings')

  const parsed = parseCsv(result.csv)
  assert.equal(parsed.length, 3)
  const headers = parsed[0].map((c) => c.value)
  assert.equal(headers[0], 'document_id')
  assert.ok(headers.includes('id'))
  assert.ok(headers.includes('_field_document_id'))

  const r1 = rowToObject(headers, parsed[1])
  const r2 = rowToObject(headers, parsed[2])

  assert.equal(r1.document_id.value, 'prod-1')
  assert.equal(r1.id.value, 'internal-1')
  assert.equal(r1._field_document_id.value, 'raw-user-field-value')
  assert.equal(r1.name.value, 'Chicken Bites, "Jumbo"\nLine 2\r\nLine 3')
  assert.equal(r1.price.value, '499.5')
  assert.equal(r1.stock.value, '0')
  assert.equal(r1.adjustment.value, '-45.5')
  assert.equal(r1.badNumber.value, 'NaN')
  assert.equal(r1.infNumber.value, 'Infinity')
  assert.equal(r1.active.value, 'true')
  assert.equal(r1.featured.value, 'false')
  assert.equal(r1.emptyStr.value, '')
  assert.equal(r1.emptyStr.quoted, true, 'Literal empty string must stay quoted')
  assert.equal(r1.nullVal.value, '')
  assert.equal(r1.nullVal.quoted, false, 'null must serialize as unquoted empty cell')
  assert.equal(r1.phone.value, '+91 9876543210', 'Phone number must not have leading apostrophe')
  assert.equal(r1.currencyLabel.value, '₹499 — Special')
  assert.equal(r1.createdAt.value, '2026-01-15T08:30:45.123Z')
  assert.equal(r1.updatedAt.value, new Date(1737000000 * 1000 + 250).toISOString())
  assert.equal(r1.archivedAt.value, new Date(1737000060 * 1000).toISOString())

  assert.deepEqual(JSON.parse(r1.categoryRef.value), {
    __type: 'DocumentReference',
    path: 'categories/cat-dogs',
  })
  assert.deepEqual(JSON.parse(r1.location.value), {
    __type: 'GeoPoint',
    latitude: 13.0827,
    longitude: 80.2707,
  })
  assert.deepEqual(JSON.parse(r1.rawBytes.value), {
    __type: 'Bytes',
    base64: 'SGVsbG8=',
  })
  assert.deepEqual(JSON.parse(r1.vector.value), [0.1, 0.25, 0.9])
  assert.deepEqual(JSON.parse(r1.metaA.value), sharedMeta)
  assert.deepEqual(JSON.parse(r1.metaB.value), sharedMeta)

  const parsedNested = JSON.parse(r1.nested.value)
  assert.equal(parsedNested.when, '2026-01-15T08:30:45.123Z')
  assert.equal(parsedNested.tags[2], new Date(1737000000 * 1000 + 250).toISOString())

  // Heterogeneous fields across docs
  assert.equal(r1.onlyInDoc1.value, 'present')
  assert.equal(r1.onlyInDoc2.value, '')
  assert.equal(r2.document_id.value, 'prod-2')
  assert.equal(r2.onlyInDoc1.value, '')
  assert.equal(r2.onlyInDoc2.value, '42')
}

// ---------------------------------------------------------------------------
// 2. Subcollection metadata, deduplication, filenames, large collection (1,250 docs)
// ---------------------------------------------------------------------------
{
  const subDocs = [
    {
      id: 'ev1',
      path: 'orders/1001/events/ev1',
      parentDocumentId: '1001',
      parentCollectionPath: 'orders',
      data: { type: 'created', note: 'Placed online' },
    },
    {
      id: 'ev1',
      path: 'orders/1001/events/ev1',
      parentDocumentId: '1001',
      parentCollectionPath: 'orders',
      data: { type: 'duplicate-should-skip' },
    },
    {
      id: 'ev2',
      path: 'orders/1002/events/ev2',
      parentDocumentId: '1002',
      parentCollectionPath: 'orders',
      data: { type: 'paid' },
    },
  ]

  const res = serializeCollectionToCsv(subDocs, { isSubcollection: true })
  assert.equal(res.rowCount, 2)
  assert.equal(res.duplicatesSkipped, 1)
  const parsed = parseCsv(res.csv)
  const headers = parsed[0].map((c) => c.value)
  assert.deepEqual(headers.slice(0, 4), [
    'document_id',
    'document_path',
    'parent_document_id',
    'parent_collection_path',
  ])
  const row1 = rowToObject(headers, parsed[1])
  assert.equal(row1.document_id.value, 'ev1')
  assert.equal(row1.document_path.value, 'orders/1001/events/ev1')
  assert.equal(row1.parent_document_id.value, '1001')
  assert.equal(row1.parent_collection_path.value, 'orders')

  // Large collection without truncation (1,250 docs)
  const largeDocs = Array.from({ length: 1250 }, (_, idx) => ({
    id: `doc-${String(idx + 1).padStart(4, '0')}`,
    path: `items/doc-${idx + 1}`,
    data: { index: idx + 1, label: `Item ₹${idx + 1}` },
  }))
  const largeRes = serializeCollectionToCsv(largeDocs)
  assert.equal(largeRes.rowCount, 1250)
  const largeParsed = parseCsv(largeRes.csv)
  assert.equal(largeParsed.length, 1251)

  // Unique filename sanitization & case-insensitive collision handling
  const used = new Set()
  assert.equal(buildUniqueCsvFilename('products', used), 'products.csv')
  assert.equal(buildUniqueCsvFilename('Products', used), 'Products_2.csv')
  assert.equal(buildUniqueCsvFilename('orders/events', used), 'orders__events.csv')
  assert.equal(
    formatBackupZipFilename(new Date(2026, 11, 25)),
    'firebase-database-backup-2026-12-25.zip',
  )
}

// ---------------------------------------------------------------------------
// 3. ZIP Packaging & real Windows OS extraction check
// ---------------------------------------------------------------------------
{
  const crc = crc32(new TextEncoder().encode('123456789'))
  assert.equal(crc, 0xcbf43926, 'CRC-32 standard check vector mismatch')

  const csvA = '\uFEFFdocument_id,name\r\np1,"Bowls, ₹299"\r\n'
  const csvB =
    '\uFEFFdocument_id,document_path,parent_document_id,parent_collection_path,status\r\n' +
    'e1,orders/1001/events/e1,1001,orders,Paid\r\n'

  const zipBytes = await createZipArchive([
    { path: 'database-backup/products.csv', content: csvA },
    { path: 'database-backup/orders__events.csv', content: csvB },
  ])
  assert.ok(zipBytes.length > 0)

  const tempDir = mkdtempSync(join(tmpdir(), 'noah-export-test-'))
  try {
    const zipPath = join(tempDir, 'backup.zip')
    const outDir = join(tempDir, 'extracted')
    writeFileSync(zipPath, zipBytes)

    execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-Command',
        `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${zipPath.replace(/'/g, "''")}', '${outDir.replace(/'/g, "''")}')`,
      ],
      { stdio: 'pipe' },
    )

    const extractedA = readFileSync(
      join(outDir, 'database-backup', 'products.csv'),
      'utf8',
    )
    const extractedB = readFileSync(
      join(outDir, 'database-backup', 'orders__events.csv'),
      'utf8',
    )
    assert.equal(extractedA, csvA, 'Extracted products.csv mismatch')
    assert.equal(extractedB, csvB, 'Extracted orders__events.csv mismatch')
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 4. Backend auth guard (401 without token)
// ---------------------------------------------------------------------------
{
  const app = createApp()
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s))
  })
  try {
    const { port } = server.address()
    const baseUrl = `http://127.0.0.1:${port}`

    const colRes = await fetch(`${baseUrl}/api/admin/export/collections`)
    assert.equal(colRes.status, 401, 'Unauthenticated collections request must return 401')

    const docRes = await fetch(
      `${baseUrl}/api/admin/export/documents?collectionPath=products`,
    )
    assert.equal(docRes.status, 401, 'Unauthenticated documents request must return 401')
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

// ---------------------------------------------------------------------------
// 5. Static zero-write audit across all created export files
// ---------------------------------------------------------------------------
{
  const filesToAudit = [
    'src/lib/firestoreCsv.js',
    'src/lib/zipArchive.js',
    'src/services/firestoreExportService.js',
    'src/pages/admin/DatabaseExportPage.jsx',
    'server/firestoreExport.js',
  ]
  const forbiddenPatterns = [
    /\bsetDoc\b/,
    /\baddDoc\b/,
    /\bupdateDoc\b/,
    /\bdeleteDoc\b/,
    /\bwriteBatch\b/,
    /\brunTransaction\b/,
    /\bupsertDocument\b/,
    /\bpatchDocument\b/,
    /\bremoveDocument\b/,
    /\.batch\s*\(/,
    /\bcolRef\.add\s*\(/,
    /\bdocRef\.(?:set|update|delete|create)\s*\(/,
  ]

  for (const relPath of filesToAudit) {
    const content = readFileSync(join(root, relPath), 'utf8')
    for (const pattern of forbiddenPatterns) {
      assert.equal(
        pattern.test(content),
        false,
        `Forbidden Firestore write pattern ${pattern} found in ${relPath}`,
      )
    }
  }
}

console.log('firestore export tests ok')
