/**
 * Admin-only, strictly read-only Firestore discovery & CSV/ZIP export service.
 *
 * Tier 1 (Primary): Trusted backend Admin SDK endpoints (`/api/admin/export/*`)
 *   for complete dynamic root + recursive subcollection enumeration.
 * Tier 2 (Fallback): Authenticated Admin Client SDK mode reusing `db` & `auth`
 *   from `src/lib/firebase.js` when server Admin SDK credentials are unconfigured
 *   or the local `/api` dev server is offline.
 *
 * Never weakens security rules, never exposes secrets, and never performs writes.
 */
import {
  collection,
  documentId,
  getCountFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  startAfter,
} from 'firebase/firestore'
import { isAdminUser } from '../config/admin'
import { auth, db, isFirebaseConfigured } from '../lib/firebase'
import {
  buildUniqueCsvFilename,
  formatBackupZipFilename,
  serializeCollectionToCsv,
} from '../lib/firestoreCsv'
import { createZipArchive } from '../lib/zipArchive'

export const BATCH_SIZE = 250

/**
 * All 24 collections declared in `firestore.rules` (used for Client SDK fallback).
 */
export const KNOWN_PROJECT_COLLECTIONS = [
  'products',
  'categories',
  'brands',
  'subcategories',
  'productVariants',
  'banners',
  'homepageSections',
  'reviews',
  'blogPosts',
  'coupons',
  'storeSettings',
  'shippingSettings',
  'taxSettings',
  'seoSettings',
  'adminUsers',
  'customers',
  'users',
  'addresses',
  'cart',
  'wishlist',
  'orders',
  'orderItems',
  'payments',
  'adminNotifications',
]

function isAbortError(err) {
  return err?.name === 'AbortError' || err?.code === 'aborted'
}

function isPermissionError(err) {
  const code = String(err?.code || '').toLowerCase()
  const msg = String(err?.message || '').toLowerCase()
  return (
    code === 'permission-denied' ||
    code === 'unauthenticated' ||
    code === 'forbidden' ||
    msg.includes('missing or insufficient permissions') ||
    msg.includes('permission-denied')
  )
}

function friendlyFirestoreError(err) {
  const code = String(err?.code || '').toLowerCase()
  if (code === 'permission-denied') {
    return 'Permission denied by Firestore security rules.'
  }
  if (code === 'unauthenticated') {
    return 'Authentication required. Please sign in again as admin.'
  }
  if (code === 'unavailable' || code === 'deadline-exceeded') {
    return 'Network or Firestore service temporarily unavailable.'
  }
  if (code === 'resource-exhausted') {
    return 'Firestore read quota exceeded. Please retry later.'
  }
  if (code === 'failed-precondition') {
    return err?.message || 'Firestore query precondition failed.'
  }
  return err?.message || 'Failed to read from Firestore.'
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Export cancelled by administrator.')
    err.name = 'AbortError'
    throw err
  }
}

async function sleep(ms, signal) {
  throwIfAborted(signal)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      const err = new Error('Export cancelled by administrator.')
      err.name = 'AbortError'
      reject(err)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function withRetry(fn, { retries = 2, baseDelayMs = 600, signal } = {}) {
  let attempt = 0
  while (true) {
    throwIfAborted(signal)
    try {
      return await fn()
    } catch (err) {
      if (isAbortError(err) || isPermissionError(err) || attempt >= retries) {
        throw err
      }
      const status = err?.status
      if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429) {
        throw err
      }
      const waitMs = baseDelayMs * 2 ** attempt
      attempt += 1
      await sleep(waitMs, signal)
    }
  }
}

function assertAdminSession() {
  if (!isFirebaseConfigured || !db || !auth) {
    const err = new Error(
      'Firebase is not configured. Check your VITE_FIREBASE_* environment variables.',
    )
    err.code = 'firebase_unconfigured'
    throw err
  }
  const user = auth.currentUser
  if (!user) {
    const err = new Error('Sign in required. Please log in as administrator.')
    err.code = 'unauthenticated'
    throw err
  }
  if (!isAdminUser(user)) {
    const err = new Error('Admin access required to export the database.')
    err.code = 'permission-denied'
    throw err
  }
  return user
}

function parseCollectionPathInfo(collectionPath) {
  const segments = String(collectionPath || '')
    .split('/')
    .map((s) => s.trim())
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

function parentMetaFromPath(docPath) {
  const parts = String(docPath || '').split('/').filter(Boolean)
  if (parts.length < 4) {
    return { parentDocumentId: null, parentCollectionPath: null }
  }
  return {
    parentDocumentId: parts[parts.length - 3],
    parentCollectionPath: parts.slice(0, parts.length - 3).join('/'),
  }
}

function normalizeCustomPath(raw) {
  return String(raw || '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '/')
}

function isTemplatePath(path) {
  const segments = path.split('/').filter(Boolean)
  return segments.some(
    (seg, idx) => idx % 2 === 1 && (seg === '{doc}' || seg === '*'),
  )
}

async function listParentDocumentIds(collectionPath, signal) {
  const ids = []
  let cursor = null
  const colRef = collection(db, collectionPath)

  while (true) {
    throwIfAborted(signal)
    const constraints = cursor
      ? [orderBy(documentId()), startAfter(cursor), limit(BATCH_SIZE)]
      : [orderBy(documentId()), limit(BATCH_SIZE)]
    const snap = await withRetry(() => getDocs(query(colRef, ...constraints)), {
      signal,
    })
    for (const docSnap of snap.docs) {
      ids.push(docSnap.id)
    }
    if (snap.docs.length < BATCH_SIZE) break
    cursor = snap.docs[snap.docs.length - 1].id
  }

  return ids
}

/**
 * Expands template paths like `orders/{doc}/events` or `users/{doc}/pets` into
 * concrete Firestore collection paths by reading parent document IDs.
 */
async function expandCustomPath(rawPath, signal) {
  const cleaned = normalizeCustomPath(rawPath)
  if (!cleaned) return { concretePaths: [], error: null, displayPath: '' }

  const segments = cleaned.split('/').filter(Boolean)
  if (segments.some((s) => s === '.' || s === '..')) {
    return {
      concretePaths: [],
      error: `Invalid path "${cleaned}".`,
      displayPath: cleaned,
    }
  }
  if (segments.length % 2 !== 1) {
    return {
      concretePaths: [],
      error: `Path "${cleaned}" must point to a collection (odd number of segments, e.g. "orders/{doc}/items").`,
      displayPath: cleaned,
    }
  }

  if (!isTemplatePath(cleaned)) {
    return {
      concretePaths: [cleaned],
      error: null,
      displayPath: parseCollectionPathInfo(cleaned).displayPath,
    }
  }

  let currentPrefixes = ['']
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    if (i % 2 === 0) {
      currentPrefixes = currentPrefixes.map((prefix) =>
        prefix ? `${prefix}/${seg}` : seg,
      )
    } else if (seg === '{doc}' || seg === '*') {
      const nextPrefixes = []
      for (const parentColPath of currentPrefixes) {
        try {
          const docIds = await listParentDocumentIds(parentColPath, signal)
          for (const docId of docIds) {
            nextPrefixes.push(`${parentColPath}/${docId}`)
          }
        } catch (err) {
          return {
            concretePaths: [],
            error: `Could not read parent collection "${parentColPath}": ${friendlyFirestoreError(err)}`,
            displayPath: cleaned.replace(/\*/g, '{doc}'),
          }
        }
      }
      currentPrefixes = nextPrefixes
      if (currentPrefixes.length === 0) break
    } else {
      currentPrefixes = currentPrefixes.map((prefix) => `${prefix}/${seg}`)
    }
  }

  return {
    concretePaths: currentPrefixes,
    error: null,
    displayPath: cleaned.replace(/\*/g, '{doc}'),
  }
}

async function probeConcreteCollectionClient(concretePath, signal) {
  throwIfAborted(signal)
  const colRef = collection(db, concretePath)
  try {
    const countSnap = await getCountFromServer(colRef)
    const count = Number(countSnap.data()?.count) || 0
    return { accessible: true, documentCount: count, error: null }
  } catch (err) {
    if (isAbortError(err) || isPermissionError(err)) {
      return {
        accessible: false,
        documentCount: null,
        error: friendlyFirestoreError(err),
      }
    }
    // Fallback if aggregation count fails for a non-permission reason
    try {
      const sampleSnap = await getDocs(query(colRef, limit(1)))
      return {
        accessible: true,
        documentCount: sampleSnap.empty ? 0 : null,
        error: null,
      }
    } catch (fallbackErr) {
      return {
        accessible: false,
        documentCount: null,
        error: friendlyFirestoreError(fallbackErr),
      }
    }
  }
}

async function parseJsonSafe(res) {
  const contentType = res.headers.get('content-type') || ''
  if (!contentType.toLowerCase().includes('application/json')) {
    return null
  }
  try {
    return await res.json()
  } catch {
    return null
  }
}

function assignFilenames(collections) {
  const usedNamesLower = new Set()
  return collections.map((col) => ({
    ...col,
    fileName: buildUniqueCsvFilename(col.key || col.path, usedNamesLower),
  }))
}

async function probeAndMergeCustomPathsClient(
  existingCollections,
  customPaths,
  signal,
) {
  if (!customPaths.length) return existingCollections
  const byKey = new Map(existingCollections.map((c) => [c.key, { ...c, concretePaths: [...c.concretePaths] }]))

  for (const rawCustom of customPaths) {
    const normalized = normalizeCustomPath(rawCustom)
    if (!normalized) continue
    const expanded = await expandCustomPath(normalized, signal)
    const info = parseCollectionPathInfo(normalized.replace(/\*/g, '{doc}'))

    if (expanded.error) {
      if (!byKey.has(info.hierarchyKey)) {
        byKey.set(info.hierarchyKey, {
          key: info.hierarchyKey,
          path: info.hierarchyKey,
          displayPath: expanded.displayPath || info.displayPath,
          collectionId: info.collectionId,
          type: info.type,
          depth: info.depth,
          concretePaths: [],
          documentCount: null,
          accessible: false,
          error: expanded.error,
          isCustom: true,
        })
      }
      continue
    }

    if (expanded.concretePaths.length === 0) {
      if (!byKey.has(info.hierarchyKey)) {
        byKey.set(info.hierarchyKey, {
          key: info.hierarchyKey,
          path: info.hierarchyKey,
          displayPath: expanded.displayPath || info.displayPath,
          collectionId: info.collectionId,
          type: info.type,
          depth: info.depth,
          concretePaths: [],
          documentCount: 0,
          accessible: true,
          error: null,
          isCustom: true,
        })
      }
      continue
    }

    const entry = byKey.get(info.hierarchyKey) || {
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
      isCustom: true,
    }

    for (const concretePath of expanded.concretePaths) {
      if (entry.concretePaths.includes(concretePath)) continue
      const probe = await probeConcreteCollectionClient(concretePath, signal)
      if (!probe.accessible) {
        entry.concretePaths.push(concretePath)
        entry.accessible = false
        entry.error = entry.error
          ? `${entry.error}; ${probe.error}`
          : probe.error
      } else if (probe.documentCount === 0 && info.type === 'subcollection' && expanded.concretePaths.length > 1) {
        // Skip empty child paths when expanding wildcard templates
        continue
      } else {
        entry.concretePaths.push(concretePath)
        if (entry.documentCount !== null && probe.documentCount !== null) {
          entry.documentCount += probe.documentCount
        } else if (probe.documentCount !== null) {
          entry.documentCount = probe.documentCount
        }
      }
    }

    byKey.set(info.hierarchyKey, entry)
  }

  return Array.from(byKey.values()).sort((a, b) => {
    if (a.type !== b.type) return a.type === 'collection' ? -1 : 1
    return a.displayPath.localeCompare(b.displayPath)
  })
}

/**
 * Discovers accessible Firestore collections dynamically (Admin SDK backend first,
 * Authenticated Admin Client SDK fallback if Admin SDK credentials are absent or offline).
 */
export async function discoverFirestoreCollections({
  customPaths = [],
  includeEmptySchemaCollections = false,
  signal,
} = {}) {
  const user = assertAdminSession()
  throwIfAborted(signal)

  const idToken = await user.getIdToken()
  let backendMessage

  try {
    const res = await fetch('/api/admin/export/collections', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
      },
      signal,
    })

    const json = await parseJsonSafe(res)

    if (res.ok && json?.ok && Array.isArray(json.collections)) {
      const normalized = json.collections.map((c) => ({
        ...c,
        concretePaths:
          Array.isArray(c.concretePaths) && c.concretePaths.length
            ? c.concretePaths
            : [c.path || c.key],
        status: c.accessible === false ? 'error' : 'idle',
      }))

      // Include any extra custom paths the admin explicitly asked to probe
      const extraCustom = customPaths
        .map(normalizeCustomPath)
        .filter((p) => p && !normalized.some((c) => c.key === p || c.displayPath === p))

      const merged = extraCustom.length
        ? await probeAndMergeCustomPathsClient(normalized, extraCustom, signal)
        : normalized

      return {
        mode: 'admin-sdk',
        backendMessage: null,
        collections: assignFilenames(merged),
        emptySkippedCount: 0,
      }
    }

    // Never fall back on genuine authorization/authentication failures
    if (res.status === 401 || res.status === 403) {
      const err = new Error(
        json?.message || 'Admin authorization failed for database export.',
      )
      err.code = json?.error || (res.status === 403 ? 'permission-denied' : 'unauthenticated')
      throw err
    }

    if (res.status === 503 && json?.error === 'admin_sdk_unconfigured') {
      backendMessage =
        json.message ||
        'Server Admin SDK credentials are not configured. Using Authenticated Client SDK mode.'
    } else if (res.status >= 500 || !json) {
      backendMessage =
        'Backend export API is unavailable right now. Using Authenticated Client SDK mode.'
    } else {
      backendMessage =
        json?.message ||
        'Backend enumeration unavailable. Using Authenticated Client SDK mode.'
    }
  } catch (err) {
    if (
      isAbortError(err) ||
      err?.code === 'permission-denied' ||
      err?.code === 'unauthenticated'
    ) {
      throw err
    }
    backendMessage =
      'Local/server export API is offline. Using Authenticated Client SDK mode.'
  }

  // Tier 2: Authenticated Admin Client SDK discovery across all 24 schema collections
  const results = []
  let emptySkippedCount = 0

  for (const name of KNOWN_PROJECT_COLLECTIONS) {
    throwIfAborted(signal)
    const probe = await probeConcreteCollectionClient(name, signal)
    if (!probe.accessible) {
      results.push({
        key: name,
        path: name,
        displayPath: name,
        collectionId: name,
        type: 'collection',
        depth: 0,
        concretePaths: [name],
        documentCount: null,
        accessible: false,
        error: probe.error,
        status: 'error',
      })
      continue
    }

    if (probe.documentCount === 0 && !includeEmptySchemaCollections) {
      emptySkippedCount += 1
      continue
    }

    results.push({
      key: name,
      path: name,
      displayPath: name,
      collectionId: name,
      type: 'collection',
      depth: 0,
      concretePaths: [name],
      documentCount: probe.documentCount,
      accessible: true,
      error: null,
      status: 'idle',
    })
  }

  const withCustom = await probeAndMergeCustomPathsClient(
    results,
    customPaths,
    signal,
  )

  return {
    mode: 'client-sdk',
    backendMessage,
    collections: assignFilenames(withCustom),
    emptySkippedCount,
  }
}

/**
 * Exports all documents of a single collection entry (across all its concrete paths)
 * using cursor pagination, retry backoff, and duplicate elimination.
 * Strictly read-only.
 */
export async function exportSingleCollection(
  collectionEntry,
  {
    mode = 'client-sdk',
    onProgress,
    onSubcollectionsDiscovered,
    signal,
  } = {},
) {
  const user = assertAdminSession()
  throwIfAborted(signal)

  const concretePaths =
    Array.isArray(collectionEntry.concretePaths) &&
    collectionEntry.concretePaths.length > 0
      ? collectionEntry.concretePaths
      : [collectionEntry.path || collectionEntry.key]

  const allDocs = []
  const seenPaths = new Set()
  let duplicatesSkipped = 0

  for (const concretePath of concretePaths) {
    let cursor = null
    let hasMore = true

    while (hasMore) {
      throwIfAborted(signal)

      if (mode === 'admin-sdk') {
        const page = await withRetry(
          async () => {
            const idToken = await user.getIdToken()
            const params = new URLSearchParams({
              collectionPath: concretePath,
              limit: String(BATCH_SIZE),
              checkSubcollections: '1',
            })
            if (cursor) params.set('cursor', cursor)

            const res = await fetch(`/api/admin/export/documents?${params.toString()}`, {
              method: 'GET',
              headers: {
                Authorization: `Bearer ${idToken}`,
              },
              signal,
            })
            const json = await parseJsonSafe(res)
            if (!res.ok || !json?.ok) {
              const err = new Error(
                json?.message || `Failed to export "${concretePath}" (HTTP ${res.status}).`,
              )
              err.status = res.status
              err.code =
                res.status === 403
                  ? 'permission-denied'
                  : res.status === 401
                    ? 'unauthenticated'
                    : json?.error || 'export_error'
              throw err
            }
            return json
          },
          { retries: 2, baseDelayMs: 600, signal },
        )

        const docs = Array.isArray(page.documents) ? page.documents : []
        for (const docItem of docs) {
          const docKey = docItem.path || docItem.id
          if (seenPaths.has(docKey)) {
            duplicatesSkipped += 1
            continue
          }
          seenPaths.add(docKey)
          allDocs.push(docItem)
        }

        if (
          Array.isArray(page.discoveredSubcollections) &&
          page.discoveredSubcollections.length > 0
        ) {
          onSubcollectionsDiscovered?.(page.discoveredSubcollections)
        }

        hasMore = Boolean(page.hasMore && page.nextCursor)
        cursor = page.nextCursor || null
      } else {
        const colRef = collection(db, concretePath)
        const snap = await withRetry(
          async () => {
            const constraints = cursor
              ? [orderBy(documentId()), startAfter(cursor), limit(BATCH_SIZE)]
              : [orderBy(documentId()), limit(BATCH_SIZE)]
            return getDocs(query(colRef, ...constraints))
          },
          { retries: 2, baseDelayMs: 600, signal },
        )

        for (const docSnap of snap.docs) {
          const docPath = docSnap.ref?.path || `${concretePath}/${docSnap.id}`
          if (seenPaths.has(docPath)) {
            duplicatesSkipped += 1
            continue
          }
          seenPaths.add(docPath)
          const parentMeta = parentMetaFromPath(docPath)
          allDocs.push({
            id: docSnap.id,
            path: docPath,
            parentDocumentId: parentMeta.parentDocumentId,
            parentCollectionPath: parentMeta.parentCollectionPath,
            data: docSnap.data(),
          })
        }

        hasMore = snap.docs.length === BATCH_SIZE
        cursor = hasMore && snap.docs.length > 0
          ? snap.docs[snap.docs.length - 1].id
          : null
      }

      onProgress?.({
        exportedDocs: allDocs.length,
        currentCollection: collectionEntry.displayPath || collectionEntry.path,
      })
    }
  }

  const serialized = serializeCollectionToCsv(allDocs, {
    isSubcollection: collectionEntry.type === 'subcollection',
    includeBom: true,
  })

  return {
    fileName: collectionEntry.fileName,
    csv: serialized.csv,
    rowCount: serialized.rowCount,
    columnCount: serialized.columnCount,
    duplicatesSkipped: duplicatesSkipped + serialized.duplicatesSkipped,
  }
}

/**
 * Exports a queue of collections into a single ZIP archive (`database-backup/<file>.csv`).
 * Supports retrying only failed collections while preserving already-exported CSVs in
 * `existingExportsMap`. Never marks `isComplete: true` if any collection failed.
 */
export async function exportCollectionsToZip(
  collectionsToExport,
  {
    mode = 'client-sdk',
    existingExportsMap = new Map(),
    onCollectionUpdate,
    onOverallProgress,
    onDynamicCollectionAdded,
    signal,
  } = {},
) {
  assertAdminSession()
  throwIfAborted(signal)

  const queue = collectionsToExport.map((c) => ({
    ...c,
    concretePaths: Array.isArray(c.concretePaths)
      ? [...c.concretePaths]
      : [c.path || c.key],
  }))

  const knownByKey = new Map(queue.map((c) => [c.key, c]))
  const knownConcretePaths = new Set()
  for (const col of queue) {
    for (const cp of col.concretePaths) knownConcretePaths.add(cp)
  }

  const usedFilenamesLower = new Set(
    queue.map((c) => String(c.fileName || '').toLowerCase()).filter(Boolean),
  )

  const exportsMap = new Map(existingExportsMap)
  const failedCollections = []
  let completedCount = 0
  let totalExportedDocs = 0

  const handleSubcollectionsDiscovered = (subItems) => {
    for (const sub of subItems) {
      if (!sub?.concretePath || knownConcretePaths.has(sub.concretePath)) continue
      knownConcretePaths.add(sub.concretePath)

      const existingEntry = knownByKey.get(sub.hierarchyKey)
      if (existingEntry) {
        if (!existingEntry.concretePaths.includes(sub.concretePath)) {
          existingEntry.concretePaths.push(sub.concretePath)
        }
        // If this hierarchy was already exported earlier in this loop, re-queue it
        // so the newly discovered concrete subcollection path is included without loss.
        const currentIdx = queue.findIndex((item) => item.key === existingEntry.key)
        if (currentIdx >= 0 && currentIdx < completedCount) {
          exportsMap.delete(existingEntry.key)
          queue.push(existingEntry)
        }
      } else {
        const fileName = buildUniqueCsvFilename(
          sub.hierarchyKey,
          usedFilenamesLower,
        )
        const newEntry = {
          key: sub.hierarchyKey,
          path: sub.hierarchyKey,
          displayPath: sub.displayPath,
          collectionId: sub.collectionId,
          type: 'subcollection',
          depth: sub.depth || 1,
          concretePaths: [sub.concretePath],
          documentCount: null,
          accessible: true,
          error: null,
          fileName,
          status: 'pending',
        }
        knownByKey.set(newEntry.key, newEntry)
        queue.push(newEntry)
        onDynamicCollectionAdded?.(newEntry)
      }
    }
  }

  // Re-count docs from any previously succeeded collections carried over for retry
  const queueKeys = new Set(queue.map((c) => c.key))
  for (const [key, cached] of exportsMap.entries()) {
    if (!queueKeys.has(key) && cached?.csv != null) {
      totalExportedDocs += Number(cached.rowCount) || 0
    }
  }

  for (let i = 0; i < queue.length; i += 1) {
    throwIfAborted(signal)
    const entry = queue[i]

    // Avoid duplicate processing if entry was re-queued for newly discovered subcollection paths
    const alreadyDoneLater =
      queue.slice(i + 1).some((item) => item.key === entry.key)
    if (alreadyDoneLater) {
      completedCount += 1
      continue
    }

    onCollectionUpdate?.(entry.key, {
      status: 'exporting',
      error: null,
      exportedCount: 0,
    })

    onOverallProgress?.({
      currentCollection: entry.displayPath || entry.path,
      completedCollections: completedCount,
      totalCollections: queue.length,
      exportedDocuments: totalExportedDocs,
      percent: Math.round((completedCount / Math.max(queue.length, 1)) * 100),
    })

    try {
      const result = await exportSingleCollection(entry, {
        mode,
        signal,
        onSubcollectionsDiscovered:
          mode === 'admin-sdk' ? handleSubcollectionsDiscovered : undefined,
        onProgress: ({ exportedDocs, currentCollection }) => {
          onCollectionUpdate?.(entry.key, {
            status: 'exporting',
            exportedCount: exportedDocs,
          })
          onOverallProgress?.({
            currentCollection,
            completedCollections: completedCount,
            totalCollections: queue.length,
            exportedDocuments: totalExportedDocs + exportedDocs,
            percent: Math.round(
              ((completedCount + 0.5) / Math.max(queue.length, 1)) * 100,
            ),
          })
        },
      })

      exportsMap.set(entry.key, {
        ...result,
        displayPath: entry.displayPath || entry.path,
      })
      totalExportedDocs += result.rowCount

      onCollectionUpdate?.(entry.key, {
        status: 'success',
        error: null,
        exportedCount: result.rowCount,
        columnCount: result.columnCount,
        duplicatesSkipped: result.duplicatesSkipped,
        fileName: result.fileName,
      })
    } catch (err) {
      if (isAbortError(err)) throw err
      const friendly = friendlyFirestoreError(err)
      failedCollections.push({
        key: entry.key,
        displayPath: entry.displayPath || entry.path,
        error: friendly,
        estimatedDocs:
          typeof entry.documentCount === 'number' ? entry.documentCount : null,
      })
      onCollectionUpdate?.(entry.key, {
        status: 'error',
        error: friendly,
      })
    }

    completedCount += 1
    onOverallProgress?.({
      currentCollection: entry.displayPath || entry.path,
      completedCollections: completedCount,
      totalCollections: queue.length,
      exportedDocuments: totalExportedDocs,
      percent: Math.round((completedCount / Math.max(queue.length, 1)) * 100),
    })
  }

  // Package all successful CSV files ONLY (under database-backup/)
  const zipEntries = []
  let succeededDocsTotal = 0
  for (const [, exported] of exportsMap.entries()) {
    if (!exported?.fileName || typeof exported.csv !== 'string') continue
    zipEntries.push({
      path: `database-backup/${exported.fileName}`,
      content: exported.csv,
    })
    succeededDocsTotal += Number(exported.rowCount) || 0
  }

  const zipFilename = formatBackupZipFilename(new Date())
  const zipBytes = zipEntries.length
    ? await createZipArchive(zipEntries, { now: new Date(), compress: true })
    : null

  let failedDocuments = 0
  let unknownFailedCollectionsCount = 0
  for (const failed of failedCollections) {
    if (typeof failed.estimatedDocs === 'number') {
      failedDocuments += failed.estimatedDocs
    } else {
      unknownFailedCollectionsCount += 1
    }
  }

  return {
    zipBytes,
    zipFilename,
    exportsMap,
    totalCollections: exportsMap.size + failedCollections.length,
    succeededCollections: exportsMap.size,
    failedCollections,
    exportedDocuments: succeededDocsTotal,
    failedDocuments,
    unknownFailedCollectionsCount,
    isComplete: failedCollections.length === 0 && exportsMap.size > 0,
  }
}

/**
 * Triggers a browser file download and revokes the object URL after 60s so
 * large ZIP/CSV downloads never abort prematurely.
 */
export function triggerBrowserDownload(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 60_000)
}
