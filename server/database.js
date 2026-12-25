import process from 'node:process'
import pg from 'pg'
import { readFileSync } from 'node:fs'

let pool
export function connectPool(connectionString) {
  const uri = new URL(connectionString)
  if (
    uri.protocol !== 'postgresql:' ||
    uri.search ||
    uri.hash ||
    !uri.hostname.endsWith('.pooler.supabase.com')
  )
    throw Error('Invalid server database configuration')
  return new pg.Pool({
    connectionString: uri.href,
    max: 2,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 8000,
    ssl: {
      ca: readFileSync(new URL('./supabase-ca.crt', import.meta.url)),
      rejectUnauthorized: true,
    },
  })
}
export function getDb() {
  pool ||= connectPool(process.env.NOAH_API_DATABASE_URL)
  return pool
}
export async function transaction(work) {
  const client = await getDb().connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}
