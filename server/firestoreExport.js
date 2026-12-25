/* global process, Buffer */
/**
 * Trusted read-only Firestore enumeration & paginated export routes.
 * Mounted inside server/createApp.js and bundled by Vercel (includeFiles: server/**).
 *
 * Strictly read-only: NEVER writes, updates, or deletes any Firestore document.
 */
import { FieldPath } from 'firebase-admin/firestore'
import { requireAdmin } from './adminAuth.js'
import { firestoreWebApiKey } from './firestoreRest.js'
import { getDb, initAdmin } from './orders.js'
import { publicError } from './util.js'

const ADMIN_EMAIL = String(
  process.env.ADMIN_EMAIL || 'noahspets99@gmail.com',
).toLowerCase()

const MAX_DISCOVERY_DEPTH = 6
const SMALL_COLLECTION_FULL_SCAN_LIMIT = 300
const LARGE_COLLECTION_SAMPLE_LIMIT = 200
const DEFAULT_PAGE_LIMIT = 250
const MAX_PAGE_LIMIT = 500
const SUBCOLLECTION_CONCURRENCY = 25
const COUNT_CONCURRENCY = 20

function extractBearerToken(req) {
  const header = req?.headers?.authorization || ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() : ''
}

async function verifyAdminViaIdentityToolkit(idToken) {
  const apiKey = firestoreWebApiKey()
  if (!apiKey) return null
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    },
  )
  if (!res.ok) {
    throw publicError(401, 'unauthorized', 'Invalid or expired session.')
  }
  const json = await res.json()
  const user = json?.users?.[0]
  if (!user?.localId) {
    throw publicError(401, 'unauthorized', 'Invalid or expired session.')
  }
  const email = String(user.email || '').toLowerCase()
  if (!email || email !== ADMIN_EMAIL) {
    throw publicError(403, 'forbidden', 'Admin access required.')
  }
  return user
}

/**
 * Ensures the caller is an authenticated admin and the Admin SDK Firestore
 * instance is initialized. If Admin SDK credentials are not configured on the
 * server, verifies admin identity via Identity Toolkit (when web API key is
 * available) before returning 503 admin_sdk_unconfigured.
 */
async function ensureAdminForExport(req) {
  const token = extractBearerToken(req)
  if (!token) {
    throw publicError(401, 'unauthorized', 'Sign in required.')
  }

  const db = initAdmin() || getDb()
  if (!db) {
    await verifyAdminViaIdentityToolkit(token)
    throw publicError(
      503,
      'admin_sdk_unconfigured',
      'Firebase Admin SDK credentials are not configured on the server. Configure FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY (or FIREBASE_SERVICE_ACCOUNT_JSON) for full dynamic root and subcollection enumeration.',
    )
  }

  await requireAdmin(req)
  return db
}

async function mapConcurrent(items, concurrency, mapper) {
  if (!Array.isArray(items) || items.length === 0) return []
  const results = new Array(items.length)
  let nextIndex = 0

  const workerCount = Math.min(Math.max(1, concurrency), items.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex
      nextIndex += 1
      results[current] = await mapper(items[current], current)
    }
  })

  await Promise.all(workers)
  return results
}

function parseCollectionPathInfo(collectionPath) {
  const segments = String(collectionPath || '')
    .split('/')
    .filter(Boolean)
  const hierarchySegments = []
  const displaySegments = []

  for (let i = 0; i < segments.length; i += 1) {
    if (i % 2 === 0) {
      hierarchySegments.push(segments[i])
      displaySegments.push(segments[i])
    } else {
      displaySegments.push('{doc}')
    }
  }

  return {
    segments,
    collectionId: segments[segments.length - 1] || '',
    hierarchyKey: hierarchySegments.join('/'),
    displayPath: displaySegments.join('/'),
    type: segments.length > 1 ? 'subcollection' : 'collection',
    depth: Math.floor(segments.length / 2),
  }
}

function validateCollectionPath(rawPath) {
  const trimmed = String(rawPath || '').trim()
  if (!trimmed) {
    throw publicError(
      400,
      'invalid_collection_path',
      'collectionPath query parameter is required.',
    )
  }
  if (trimmed.startsWith('/') || trimmed.endsWith('/') || trimmed.includes('..')) {
    throw publicError(
      400,
      'invalid_collection_path',
      'Invalid Firestore collection path.',
    )
  }
  const segments = trimmed.split('/')
  if (segments.some((s) => !s || s === '.' || s === '..')) {
    throw publicError(
      400,
      'invalid_collection_path',
      'Invalid Firestore collection path segments.',
    )
  }
  if (segments.length % 2 !== 1) {
    throw publicError(
      400,
      'invalid_collection_path',
      'collectionPath must reference a Firestore collection (odd number of path segments).',
    )
  }
  return trimmed
}

function serializeAdminValue(value, seen = new Set()) {
  if (value === null || value === undefined) return null
  const t = typeof value
  if (t === 'boolean' || t === 'string') return value
  if (t === 'number') return Number.isFinite(value) ? value : String(value)
  if (t === 'bigint') return value.toString()

  if (value instanceof Date) {
    return !Number.isNaN(value.getTime()) ? value.toISOString() : String(value)
  }

  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return {
      __type: 'Bytes',
      base64: Buffer.from(value).toString('base64'),
    }
  }

  if (typeof value.toDate === 'function') {
    try {
      const date = value.toDate()
      return date instanceof Date && !Number.isNaN(date.getTime())
        ? date.toISOString()
        : String(date)
    } catch {
      return String(value)
    }
  }

  if (
    typeof value.path === 'string' &&
    typeof value.id === 'string' &&
    ('firestore' in value || 'parent' in value)
  ) {
    return {
      __type: 'DocumentReference',
      path: value.path,
    }
  }

  if (
    typeof value.latitude === 'number' &&
    typeof value.longitude === 'number' &&
    (value.constructor?.name === 'GeoPoint' || typeof value.isEqual === 'function')
  ) {
    return {
      __type: 'GeoPoint',
      latitude: value.latitude,
      longitude: value.longitude,
    }
  }

  if (typeof value.toArray === 'function') {
    try {
      const arr = value.toArray()
      if (Array.isArray(arr)) {
        return arr.map((item) => serializeAdminValue(item, seen))
      }
    } catch {
      /* fall through */
    }
  }

  if (seen.has(value)) return '[Circular]'
  seen.add(value)
  try {
    if (Array.isArray(value)) {
      return value.map((item) => serializeAdminValue(item, seen))
    }
    const out = {}
    for (const [key, nested] of Object.entries(value)) {
      if (nested === undefined) continue
      out[key] = serializeAdminValue(nested, seen)
    }
    return out
  } finally {
    seen.delete(value)
  }
}

function formatDocParentMeta(docRef) {
  const parentCol = docRef.parent
  const parentDoc = parentCol ? parentCol.parent : null
  return {
    parentDocumentId: parentDoc ? parentDoc.id : null,
    parentCollectionPath: parentDoc?.parent ? parentDoc.parent.path : null,
  }
}

function sendExportError(res, err) {
  const status = err?.status || 500
  const code =
    typeof err?.code === 'string' && err.code
      ? err.code
      : 'export_error'
  const message =
    err?.expose || status < 500
      ? err.message || 'Export request failed.'
      : 'Failed to read Firestore export data.'

  if (status >= 500 && code !== 'admin_sdk_unconfigured') {
    console.error('[firestore-export]', status, code, err?.message || err)
  } else if (status >= 400) {
    console.warn('[firestore-export]', status, code, message)
  }

  return res.status(status).json({ error: code, message })
}

export function registerFirestoreExportRoutes(app) {
  /**
   * Read-only dynamic discovery of all top-level Firestore collections and
   * nested subcollections (grouped by logical hierarchy key).
   */
  app.get('/api/admin/export/collections', async (req, res) => {
    try {
      const db = await ensureAdminForExport(req)

      const rootCollections = await db.listCollections()
      const discoveredConcretePaths = new Set()
      const queue = []

      for (const colRef of rootCollections) {
        if (!discoveredConcretePaths.has(colRef.path)) {
          discoveredConcretePaths.add(colRef.path)
          queue.push(colRef.path)
        }
      }

      const grouped = new Map()

      const ensureGroupEntry = (info) => {
        let entry = grouped.get(info.hierarchyKey)
        if (!entry) {
          entry = {
            key: info.hierarchyKey,
            path: info.hierarchyKey,
            displayPath: info.displayPath,
            collectionId: info.collectionId,
            type: info.type,
            depth: info.depth,
            concretePaths: [],
            documentCount: 0,
            accessible: true,
            error: null,
            partialSubcollectionScan: false,
          }
          grouped.set(info.hierarchyKey, entry)
        }
        return entry
      }

      let cursorIndex = 0
      while (cursorIndex < queue.length) {
        const wave = queue.slice(cursorIndex)
        cursorIndex = queue.length

        const waveResults = await mapConcurrent(
          wave,
          COUNT_CONCURRENCY,
          async (concretePath) => {
            const info = parseCollectionPathInfo(concretePath)
            const colRef = db.collection(concretePath)
            let count = 0
            let countError = null

            try {
              const countSnap = await colRef.count().get()
              count = Number(countSnap.data()?.count) || 0
            } catch (err) {
              countError = err?.message || 'Failed to read collection count.'
            }

            let docRefsToScan = []
            let partialSubcollectionScan = false

            if (!countError && info.depth < MAX_DISCOVERY_DEPTH) {
              try {
                if (count <= SMALL_COLLECTION_FULL_SCAN_LIMIT) {
                  // listDocuments() also finds phantom parent docs with count === 0
                  docRefsToScan = await colRef.listDocuments()
                  if (docRefsToScan.length > SMALL_COLLECTION_FULL_SCAN_LIMIT) {
                    docRefsToScan = docRefsToScan.slice(
                      0,
                      SMALL_COLLECTION_FULL_SCAN_LIMIT,
                    )
                    partialSubcollectionScan = true
                  }
                } else {
                  const sampleSnap = await colRef
                    .select()
                    .limit(LARGE_COLLECTION_SAMPLE_LIMIT)
                    .get()
                  docRefsToScan = sampleSnap.docs.map((d) => d.ref)
                  partialSubcollectionScan = true
                }
              } catch {
                partialSubcollectionScan = true
              }
            }

            return {
              concretePath,
              info,
              count,
              countError,
              docRefsToScan,
              partialSubcollectionScan,
            }
          },
        )

        const allDocRefsToInspect = []
        for (const result of waveResults) {
          const entry = ensureGroupEntry(result.info)
          if (!entry.concretePaths.includes(result.concretePath)) {
            entry.concretePaths.push(result.concretePath)
          }
          if (result.countError) {
            entry.accessible = false
            entry.error = entry.error
              ? `${entry.error}; ${result.concretePath}: ${result.countError}`
              : result.countError
          } else {
            entry.documentCount += result.count
          }
          if (result.partialSubcollectionScan) {
            entry.partialSubcollectionScan = true
          }
          for (const docRef of result.docRefsToScan) {
            allDocRefsToInspect.push(docRef)
          }
        }

        if (allDocRefsToInspect.length > 0) {
          const childLists = await mapConcurrent(
            allDocRefsToInspect,
            SUBCOLLECTION_CONCURRENCY,
            async (docRef) => {
              try {
                return await docRef.listCollections()
              } catch {
                return []
              }
            },
          )

          for (const childCols of childLists) {
            for (const childCol of childCols) {
              if (!discoveredConcretePaths.has(childCol.path)) {
                discoveredConcretePaths.add(childCol.path)
                queue.push(childCol.path)
              }
            }
          }
        }
      }

      const collections = Array.from(grouped.values()).sort((a, b) => {
        if (a.type !== b.type) {
          return a.type === 'collection' ? -1 : 1
        }
        return a.displayPath.localeCompare(b.displayPath)
      })

      return res.json({
        ok: true,
        mode: 'admin-sdk',
        collections,
      })
    } catch (err) {
      return sendExportError(res, err)
    }
  })

  /**
   * Read-only cursor-paginated document export for a concrete collection path.
   * Uses FieldPath.documentId() single-collection index (no collectionGroup index required).
   */
  app.get('/api/admin/export/documents', async (req, res) => {
    try {
      const db = await ensureAdminForExport(req)
      const collectionPath = validateCollectionPath(req.query.collectionPath)
      const cursor =
        typeof req.query.cursor === 'string' && req.query.cursor.length > 0
          ? req.query.cursor
          : null
      const parsedLimit = Number.parseInt(String(req.query.limit || ''), 10)
      const pageSize = Number.isFinite(parsedLimit)
        ? Math.min(Math.max(parsedLimit, 1), MAX_PAGE_LIMIT)
        : DEFAULT_PAGE_LIMIT
      const checkSubcollections = req.query.checkSubcollections === '1'

      const colRef = db.collection(collectionPath)
      let queryRef = colRef.orderBy(FieldPath.documentId()).limit(pageSize)
      if (cursor) {
        queryRef = queryRef.startAfter(cursor)
      }

      const snap = await queryRef.get()
      const documents = snap.docs.map((docSnap) => {
        const parentMeta = formatDocParentMeta(docSnap.ref)
        return {
          id: docSnap.id,
          path: docSnap.ref.path,
          parentDocumentId: parentMeta.parentDocumentId,
          parentCollectionPath: parentMeta.parentCollectionPath,
          data: serializeAdminValue(docSnap.data()),
        }
      })

      const discoveredSubcollections = []
      const seenSubPaths = new Set()

      if (checkSubcollections) {
        const info = parseCollectionPathInfo(collectionPath)
        if (info.depth < MAX_DISCOVERY_DEPTH) {
          let refsToInspect = snap.docs.map((d) => d.ref)
          if (!cursor && snap.empty) {
            try {
              const phantomRefs = await colRef.listDocuments()
              refsToInspect = phantomRefs.slice(0, SMALL_COLLECTION_FULL_SCAN_LIMIT)
            } catch {
              refsToInspect = []
            }
          }

          if (refsToInspect.length > 0) {
            const subLists = await mapConcurrent(
              refsToInspect,
              SUBCOLLECTION_CONCURRENCY,
              async (docRef) => {
                try {
                  return await docRef.listCollections()
                } catch {
                  return []
                }
              },
            )

            for (const cols of subLists) {
              for (const subCol of cols) {
                if (seenSubPaths.has(subCol.path)) continue
                seenSubPaths.add(subCol.path)
                const subInfo = parseCollectionPathInfo(subCol.path)
                discoveredSubcollections.push({
                  concretePath: subCol.path,
                  hierarchyKey: subInfo.hierarchyKey,
                  displayPath: subInfo.displayPath,
                  collectionId: subInfo.collectionId,
                  depth: subInfo.depth,
                })
              }
            }
          }
        }
      }

      const hasMore = snap.docs.length === pageSize
      const nextCursor =
        hasMore && snap.docs.length > 0
          ? snap.docs[snap.docs.length - 1].id
          : null

      return res.json({
        ok: true,
        collectionPath,
        documents,
        nextCursor,
        hasMore,
        discoveredSubcollections,
      })
    } catch (err) {
      return sendExportError(res, err)
    }
  })
}
