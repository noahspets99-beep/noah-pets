import { randomBytes } from 'node:crypto'
import { readFile, appendFile } from 'node:fs/promises'
import pg from 'pg'
import dotenv from 'dotenv'

const root = new URL('../../', import.meta.url)
const file = new URL('.env.local', root)
const env = dotenv.parse(await readFile(file))
if (!env.NOAH_API_DATABASE_URL) {
  const uri = new URL(env.DATABASE_URL)
  const project = new URL(env.VITE_SUPABASE_URL).hostname.split('.')[0]
  if (
    uri.username !== 'postgres.' + project ||
    !uri.hostname.endsWith('.pooler.supabase.com') ||
    uri.port !== '5432' ||
    uri.search
  )
    throw Error('Unexpected database target')
  const ca = await readFile(new URL('server/supabase-ca.crt', root))
  const db = new pg.Client({ connectionString: uri.href, ssl: { ca, rejectUnauthorized: true } })
  await db.connect()
  try {
    const role = (
      await db.query(
        "select rolcanlogin,rolsuper,rolbypassrls from pg_roles where rolname='noah_api'",
      )
    ).rows[0]
    if (!role || role.rolcanlogin || role.rolsuper || role.rolbypassrls)
      throw Error('Runtime role requires manual reconciliation')
    const password = randomBytes(32).toString('hex')
    await db.query('begin')
    // DDL does not accept bind parameters. PostgreSQL quotes the generated password.
    const ddl = await db.query(
      "select format('alter role noah_api login password %L',$1::text) stmt",
      [password],
    )
    await db.query(ddl.rows[0].stmt)
    uri.username = 'noah_api.' + project
    uri.password = password
    await appendFile(file, '\nNOAH_API_DATABASE_URL=' + uri.href + '\n')
    await db.query('commit')
    console.log('Runtime database login provisioned in ignored local environment.')
  } catch (error) {
    await db.query('rollback')
    throw Error('Runtime provisioning failed: ' + (error.code || error.name))
  } finally {
    await db.end()
  }
}
