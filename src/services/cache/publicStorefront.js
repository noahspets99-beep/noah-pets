import {
  storefrontRevision,
  publicSnapshot,
  isFirebaseConfigured,
  listPublic as listCollection,
} from '../database'
import { cacheDecision, PUBLIC_CACHE_TTL_MS } from './cachePolicy'
import { idbDelete, idbGet, idbSet } from './indexedDbCache'

const CACHE_KEY = 'storefront-supabase-v1'
const LEGACY_LOCAL_KEYS = [
  'noah_catalog_cache_v5',
  'noah_catalog_cache_v4',
  'noah_catalog_cache_v3',
]

const devLog = (...args) => {
  if (import.meta.env.DEV) console.info('[Cache]', ...args)
}

function toPlain(value) {
  if (value == null) return value
  if (typeof value?.toDate === 'function') {
    try {
      return value.toDate().toISOString()
    } catch {
      return null
    }
  }
  if (Array.isArray(value)) return value.map(toPlain)
  if (typeof value === 'object') {
    const out = {}
    for (const [key, nested] of Object.entries(value)) {
      out[key] = toPlain(nested)
    }
    return out
  }
  return value
}

async function readEntry() {
  try {
    return await idbGet(CACHE_KEY)
  } catch (err) {
    devLog('indexedDB read failed', err?.message || err)
    return null
  }
}

async function writeEntry(data) {
  const now = Date.now()
  const entry = {
    data: toPlain(data),
    cachedAt: now,
    expiresAt: now + PUBLIC_CACHE_TTL_MS,
  }
  try {
    await idbSet(CACHE_KEY, entry)
  } catch (err) {
    devLog('indexedDB write failed', err?.message || err)
  }
  memoryEntry = entry
  return entry
}

/** In-tab copy so StrictMode remounts and route changes do not touch Firestore. */
let memoryEntry = null
let inflight = null
let generation = 0

function dropLegacyLocalStorage() {
  try {
    for (const key of LEGACY_LOCAL_KEYS) localStorage.removeItem(key)
    sessionStorage.removeItem('noah_catalog_cache_v2')
  } catch {
    /* ignore */
  }
}

async function fetchStorefront(metadataOnly=false) {
  if (!isFirebaseConfigured) return null
  const rows=await publicSnapshot(metadataOnly)
  return {
    revision:rows.revision,
    products:rows.products || [],categories:rows.categories || [],coupons:rows.coupons || [],
    banners:rows.banners || [],blogPosts:rows.blogPosts || [],homepageSections:rows.homepageSections || [],
    reviews:rows.reviews || [],brands:rows.brands || [],seoSettings:rows.seoSettings?.[0] || null,
    shippingSettings:rows.shippingSettings?.[0] || null,taxSettings:rows.taxSettings?.[0] || null,storeSettings:rows.storeSettings?.[0] || null,
  }
}

function fetchDeduped() {
  if (!inflight) {
    const gen = generation
    inflight = fetchStorefront()
      .then(async (data) => {
        if (gen !== generation) return data
        if (data) await writeEntry(data)
        return data
      })
      .finally(() => {
        inflight = null
      })
  }
  return inflight
}

/**
 * Public catalog for this browser.
 * A fresh cache returns before any Firestore query is created.
 * Expired cache is returned immediately; refresh happens in the background.
 */
let metadata
let metadataRequest
export async function loadPublicStorefront({ force = false,metadataOnly=false } = {}) {
  if(metadataOnly){
    if(!force && metadata && Date.now()-metadata.at<PUBLIC_CACHE_TTL_MS)return {data:metadata.data,cache:'hit'}
    metadataRequest ||= fetchStorefront(true).then(data=>{
      metadata={at:Date.now(),data}
      return {data,cache:'miss'}
    }).finally(()=>{metadataRequest=null})
    return metadataRequest
  }
  dropLegacyLocalStorage()
  if (!force && memoryEntry && cacheDecision(memoryEntry) === 'hit') {
    devLog('storefront HIT (memory)')
    return { data: memoryEntry.data, cache: 'hit' }
  }

  if (!force) {
    const entry = memoryEntry || (await readEntry())
    if (entry) memoryEntry = entry
    const decision = cacheDecision(entry)
    if (decision === 'hit') {
      devLog('storefront HIT')
      watchCatalogFreshness(entry.data)
      return { data: entry.data, cache: 'hit' }
    }
    if (decision === 'expired') {
      devLog('storefront EXPIRED — showing cache, refreshing in background')
      void fetchDeduped()
        .then((data) => {
          if (data) window.dispatchEvent(new CustomEvent('noah:storefront-updated'))
        })
        .catch((err) => {
          devLog('background refresh failed', err?.message || err)
          window.dispatchEvent(new CustomEvent('noah:storefront-refresh-failed'))
        })
      return { data: entry.data, cache: 'stale' }
    }
  }

  devLog(force ? 'storefront FORCE' : 'storefront MISS')
  try {
    const data = await fetchDeduped()
    return { data, cache: 'miss' }
  } catch (err) {
    const fallback = memoryEntry || (await readEntry())
    if (fallback?.data) {
      devLog('storefront fetch failed — keeping previous cache')
      return { data: fallback.data, cache: 'stale', error: err }
    }
    throw err
  }
}

let couponInflight = null

/** Coupons are read live when a code is applied, not on every page view. */
export async function loadPublicCoupons() {
  if (!isFirebaseConfigured) return []
  if (!couponInflight) {
    couponInflight = listCollection('coupons')
      .then((coupons) => {
        if (coupons.mode !== 'supabase') {
          throw new Error(coupons.error || 'Coupons are unavailable')
        }
        return coupons.data || []
      })
      .finally(() => {
        couponInflight = null
      })
  }
  return couponInflight
}

let freshnessStarted=false
function watchCatalogFreshness(data) {
  if(freshnessStarted)return
  freshnessStarted=true
  storefrontRevision().then(revision=>{
    if(revision!==data.revision)window.dispatchEvent(new Event('noah:catalog-invalidate'))
  }).catch(()=>{freshnessStarted=false})
}

export async function invalidatePublicStorefrontCache() {
  metadata=null
  generation += 1
  memoryEntry = null
  inflight = null
  try {
    await idbDelete(CACHE_KEY)
  } catch {
    /* ignore */
  }
  dropLegacyLocalStorage()
  devLog('storefront invalidated')
}

export function friendlyStoreError(err) {
  const code = String(err?.code || '')
  const message = String(err?.message || '')
  if (
    code === 'resource-exhausted' ||
    code === '8' ||
    /quota/i.test(message)
  ) {
    return 'The store is busy right now. Showing saved catalog data when available.'
  }
  if (/unavailable|network|offline/i.test(message) || code === 'unavailable') {
    return 'Catalog is temporarily unavailable.'
  }
  return 'Catalog is temporarily unavailable.'
}
