import { createClient } from '@supabase/supabase-js'
import { auth, isFirebaseConfigured } from '../lib/firebase'

export { isFirebaseConfigured }
const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
const pending = new WeakMap()
async function token() {
  if (!auth) return null
  await auth.authStateReady()
  const user = auth.currentUser
  if (!user) return null
  const session = await user.getIdTokenResult()
  if (session.claims.role === 'authenticated') return session.token
  if (!pending.has(user)) {
    pending.set(
      user,
      (async () => {
        const response = await fetch('/api/auth/database-role', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + session.token },
        })
        if (!response.ok) throw Error('Database session could not be initialized.')
        const refreshed = await user.getIdTokenResult(true)
        if (refreshed.claims.role !== 'authenticated') throw Error('Database role unavailable.')
        return refreshed.token
      })().finally(() => pending.delete(user)),
    )
  }
  return pending.get(user)
}
const sessionClient = url && key ? createClient(url, key, { accessToken: token }) : null
const storefront = url && key ? createClient(url, key, { accessToken: async () => null }) : null
export const fsQuery = {
  where: (field, operator, value) => ({ field, operator, value }),
  limit: (value) => ({ limit: value }),
  orderBy: (field, direction) => ({ field, direction }),
}
function records(client, name) {
  if (!client) throw Error('Supabase is not configured.')
  return client
    .from(client === storefront ? 'noah_storefront' : 'noah_records')
    .select('id,data')
    .eq('collection', name)
}
async function list(client, name, constraints = []) {
  const max = constraints.find((c) => c.limit)?.limit ?? Infinity
  const data = []
  const size = Math.min(max, 500)
  while (data.length < max) {
    let query = records(client, name)
    for (const c of constraints) {
      if (c.direction)
        query = query.order('data->>' + c.field, {
          ascending: c.direction !== 'desc',
          nullsFirst: false,
        })
      if (c.operator === '==') query = query.eq('data->>' + c.field, String(c.value))
    }
    const length = Math.min(size, max - data.length)
    const result = await query
      .order('id')
      .range(data.length, data.length + length - 1)
      .throwOnError()
    data.push(...result.data.map((r) => ({ ...r.data, id: r.id })))
    if (result.data.length < length) break
  }
  return { mode: 'supabase', data }
}
async function one(client, name, id) {
  const { data } = await records(client, name).eq('id', String(id)).maybeSingle().throwOnError()
  return { mode: 'supabase', data: data ? { ...data.data, id: data.id } : null }
}
export const listCollection = (name, filters) => list(sessionClient, name, filters)
export const listPublic = (name, filters) => list(storefront, name, filters)
export const getDocument = (name, id) => one(sessionClient, name, id)
export const getPublic = (name, id) => one(storefront, name, id)
async function write(operation, kind, id, changes = {}) {
  await sessionClient
    .rpc('noah_write', { operation, kind, key: String(id), changes })
    .throwOnError()
  return { mode: 'supabase', ok: true }
}
export const upsertDocument = (name, id, data) => write('upsert', name, id, data)
export const patchDocument = (name, id, data) => write('patch', name, id, data)
export const removeDocument = (name, id) => write('delete', name, id)

function watch(client, name, onChange, onError, onReady) {
  const channel = client.channel('changes-' + name + '-' + crypto.randomUUID())
  channel
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'noah_changes', filter: 'collection=eq.' + name },
      onChange,
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') onReady?.()
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT')
        onError?.('Database subscription unavailable.')
    })
  return () => {
    void client.removeChannel(channel)
  }
}
export const watchStorefront = (onChange, onError) =>
  watch(storefront, 'storefront', onChange, onError)
export function subscribeCollection(name, filters, { onData, onError }) {
  let active = true
  let revision = 0
  const read = async () => {
    const current = ++revision
    try {
      const result = await listCollection(name, filters)
      if (active && revision === current) onData(result.data)
    } catch (error) {
      if (active) onError?.(error.message)
    }
  }
  void read()
  const owner = filters.find((filter) => filter.field === 'customerId')?.value
  const marker = name === 'orders' && owner ? 'orders/' + owner : name
  const close = watch(sessionClient, marker, read, onError, read)
  return () => {
    active = false
    close()
  }
}

export async function publicSnapshot(metadataOnly = false) {
  const { data } = await storefront
    .rpc(metadataOnly ? 'noah_store_metadata' : 'noah_storefront_snapshot')
    .throwOnError()
  return data
}

export async function adjustProductStock(id, delta) {
  const { data } = await sessionClient
    .rpc('noah_adjust_stock', { product_id: String(id), delta })
    .throwOnError()
  return data
}
export async function storefrontRevision() {
  const { data } = await storefront
    .from('noah_changes')
    .select('revision')
    .eq('collection', 'storefront')
    .maybeSingle()
    .throwOnError()
  return data?.revision
}
export async function browseProducts(args, signal) {
  const { data } = await storefront.rpc('noah_products', args).abortSignal(signal).throwOnError()
  return data
}
