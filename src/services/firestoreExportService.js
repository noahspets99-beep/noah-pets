import { isAdminUser } from '../config/admin'
import { auth, isFirebaseConfigured } from '../lib/firebase'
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
  if (!isFirebaseConfigured || !auth) {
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

export async function discoverFirestoreCollections({customPaths=[],includeEmptySchemaCollections=false,signal}={}) {
  const user=assertAdminSession()
  const res=await fetch('/api/admin/export/collections',{headers:{Authorization:'Bearer '+await user.getIdToken()},signal})
  const json=await parseJsonSafe(res)
  if (!res.ok || !json?.ok) throw Error(json?.message || 'Database export unavailable.')
  const entries=json.collections
  const known=new Set(entries.map(c=>c.key))
  const extra=includeEmptySchemaCollections ? [...KNOWN_PROJECT_COLLECTIONS,...customPaths] : customPaths
  for(const name of new Set(extra)){
    if(name && !known.has(name)) entries.push({key:name,path:name,displayPath:name,collectionId:name,type:'collection',concretePaths:[name],documentCount:0,accessible:true})
  }
  return {mode:'admin-sdk',collections:assignFilenames(entries),emptySkippedCount:KNOWN_PROJECT_COLLECTIONS.filter(n=>!known.has(n)&&!includeEmptySchemaCollections).length}
}

export async function exportSingleCollection(
  collectionEntry,
  {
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

      {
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
