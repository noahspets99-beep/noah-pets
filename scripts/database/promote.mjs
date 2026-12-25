import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import pg from 'pg'
import dotenv from 'dotenv'
import { parse } from 'csv-parse/sync'
import { serializeCollectionToCsv } from '../../src/lib/firestoreCsv.js'

const root = new URL('../../', import.meta.url)
const file = process.argv[2]
if (!/^source-\d+\.json$/.test(file || ''))
  throw Error('Pass the snapshot filename from snapshot.mjs')
const snapshot = JSON.parse(await readFile(new URL('migration/' + file, root)))
const env = dotenv.parse(await readFile(new URL('.env.local', root)))
if (snapshot.project !== env.VITE_FIREBASE_PROJECT_ID || snapshot.project !== 'noahpets')
  throw Error('Firebase project mismatch')
function decode(field) {
  if ('mapValue' in field)
    return Object.fromEntries(
      Object.entries(field.mapValue.fields || {}).map(([k, v]) => [k, decode(v)]),
    )
  if ('arrayValue' in field) return (field.arrayValue.values || []).map(decode)
  if ('integerValue' in field) {
    const n = Number(field.integerValue)
    if (!Number.isSafeInteger(n)) throw Error('Unrepresentable integer')
    return n
  }
  for (const type of ['stringValue', 'booleanValue', 'doubleValue', 'nullValue', 'timestampValue'])
    if (type in field) return field[type]
  throw Error('Unmapped source type')
}
const groups = new Map()
for (const doc of snapshot.documents) {
  const [collection, id, ...nested] = doc.name.split('/documents/')[1].split('/')
  if (nested.length) throw Error('Review subcollection before promotion')
  if (!groups.has(collection)) groups.set(collection, [])
  groups.get(collection).push({ id, data: decode({ mapValue: { fields: doc.fields } }) })
}
function compareCells(a, b) {
  if (a === b) return true
  if (!a || !b || !['[', '{'].includes(a[0])) return false
  try {
    return isDeepStrictEqual(JSON.parse(a), JSON.parse(b))
  } catch {
    return false
  }
}
const rows = []
const secrets = []
for (const [collection, docs] of groups) {
  const source = new Map(
    parse(await readFile(new URL('migration/' + collection + '.csv', root)), {
      bom: true,
      columns: true,
    }).map((r) => [r.document_id, r]),
  )
  const exported = parse(serializeCollectionToCsv(docs).csv, { bom: true, columns: true })
  let changed = 0
  for (const record of exported) {
    const original = source.get(record.document_id)
    if (
      !original ||
      !Object.keys({ ...record, ...original }).every((key) =>
        compareCells(record[key], original[key]),
      )
    )
      changed++
    source.delete(record.document_id)
  }
  console.log(collection, docs.length, 'added or changed', changed, 'CSV only', source.size)
  if (source.size || changed) throw Error('Reconcile source differences before promotion')
  for (const { id, data } of docs) {
    if (data.accessTokenHash) {
      secrets.push({ id, token_hash: data.accessTokenHash })
      delete data.accessTokenHash
    }
    rows.push({ collection, id, data })
  }
}
const uri = new URL(env.DATABASE_URL)
if (
  uri.username !== 'postgres.' + new URL(env.VITE_SUPABASE_URL).hostname.split('.')[0] ||
  !uri.hostname.endsWith('.pooler.supabase.com') ||
  uri.port !== '5432' ||
  uri.search ||
  uri.hash
)
  throw Error('Pooler project mismatch')
const db = new pg.Client({
  connectionString: uri.href,
  ssl: { ca: await readFile(new URL('server/supabase-ca.crt', root)), rejectUnauthorized: true },
})
await db.connect()
try {
  await db.query('begin')
  await db.query(await readFile(new URL('./application.sql', import.meta.url), 'utf8'))
  await db.query(
    'create temp table promotion (like public.noah_records including all) on commit drop',
  )
  await db.query(
    'insert into promotion(collection,id,data) select * from jsonb_to_recordset($1) as x(collection text,id text,data jsonb)',
    [JSON.stringify(rows)],
  )
  const parity = await db.query(
    'select count(*) from noah_import.documents s full join promotion p on (s.collection,s.document_id)=(p.collection,p.id) where p.id is null or s.document_id is null',
  )
  if (Number(parity.rows[0].count)) throw Error('CSV and snapshot IDs differ')
  await db.query(
    'insert into public.noah_records(collection,id,data) select collection,id,data from promotion on conflict do nothing',
  )
  const diff = await db.query(
    'select count(*) from promotion p full join public.noah_records r using(collection,id) where p.data is distinct from r.data',
  )
  if (Number(diff.rows[0].count)) throw Error('Destination already contains different records')
  await db.query(
    'insert into noah_private.order_access select * from jsonb_to_recordset($1) as x(id text,token_hash text) on conflict do nothing',
    [JSON.stringify(secrets)],
  )
  const hashes = await db.query(
    'select count(*) from jsonb_to_recordset($1) as x(id text,token_hash text) full join noah_private.order_access s using(id) where x.token_hash is distinct from s.token_hash',
    [JSON.stringify(secrets)],
  )
  if (Number(hashes.rows[0].count)) throw Error('Order access fields differ')
  await db.query('commit')
  console.log(rows.length, 'destination documents verified')
} catch (error) {
  await db.query('rollback')
  console.error('Promotion failed', error.code || error.name, error.position || '')
  process.exitCode = 1
} finally {
  await db.end()
}
