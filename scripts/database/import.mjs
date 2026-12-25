import { readFile, readdir } from 'node:fs/promises'
import { parse } from 'csv-parse/sync'
import { PGlite } from '@electric-sql/pglite'
import pg from 'pg'
import dotenv from 'dotenv'

const root = new URL('../../', import.meta.url)
const directory = new URL('migration/', root)
const expected =
  'adminNotifications banners blogPosts brands categories coupons homepageSections orders payments products reviews seoSettings shippingSettings storeSettings taxSettings'.split(
    ' ',
  )
const arrays = new Set(
  'tags categoryIds categoryNames categorySlugs productIds items pets timeline images variants locationSeo priorityCities serviceableStates rates'.split(
    ' ',
  ),
)
const objects = new Set('seo config customer shippingAddress defaults homepage social'.split(' '))
const booleans = new Set(
  'read active featured enabled inventoryAdjusted bestseller deliveryAvailable newArrival codAvailable weightBased enableReviews enableWishlist showOutOfStock cgstSgstSplit pricesIncludeTax'.split(
    ' ',
  ),
)
const numbers = new Set(
  'sortOrder productCount maxDiscount minOrder usageLimit used value discount paymentAmountPaise shipping subtotal tax total amount amountPaise lowStockThreshold minOrderQty mrp price sales stock weight rating codFee codMaxOrderValue expressShippingFee freeShippingMinOrder remoteAreaSurcharge standardShippingFee deliveryFee freeDeliveryThreshold minimumOrderAmount taxPercent defaultRate'.split(
    ' ',
  ),
)

// Construct JSON text for PostgreSQL. Preserve arbitrary-precision JSON numbers,
// text identifiers, leading zeroes and nested data exactly as represented in CSV.
function typedJson(collection, cells) {
  const fields = []
  for (const [key, value] of Object.entries(cells)) {
    if (key === 'document_id') continue
    let json = JSON.stringify(value)
    if (value !== null && value !== '') {
      if (
        arrays.has(key) ||
        (objects.has(key) && !(key === 'customer' && collection === 'reviews'))
      ) {
        if (
          Array.isArray(JSON.parse(value)) !== arrays.has(key) ||
          (!arrays.has(key) && !value.trimStart().startsWith('{'))
        )
          throw Error('Invalid nested field ' + key)
        json = value
      } else if (booleans.has(key)) {
        if (!['true', 'false'].includes(value)) throw Error('Invalid boolean ' + key)
        json = value
      } else if (numbers.has(key)) {
        if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value))
          throw Error('Invalid number ' + key)
        json = value
      }
    }
    fields.push(JSON.stringify(key) + ':' + json)
  }
  return '{' + fields.join(',') + '}'
}

async function importSnapshot(db, schema) {
  await db.query('begin')
  try {
    await db.exec(schema)
    await db.exec(
      'create temp table incoming (like noah_import.documents including all) on commit drop',
    )
    for (const collection of expected) {
      const records = parse(await readFile(new URL(collection + '.csv', directory)), {
        bom: true,
        columns(headers) {
          if (headers[0] !== 'document_id' || new Set(headers).size !== headers.length)
            throw Error('Unexpected CSV headers')
          return headers
        },
        cast(value, context) {
          return value === '' && !context.quoting ? null : value
        },
      })
      for (const record of records) {
        await db.query('insert into incoming values ($1,$2,$3::jsonb,$4::jsonb)', [
          collection,
          record.document_id,
          JSON.stringify(record),
          typedJson(collection, record),
        ])
      }
    }
    await db.exec('insert into noah_import.documents select * from incoming on conflict do nothing')
    const differences =
      await db.query(`select count(*) as count from incoming i full join noah_import.documents d
      using(collection,document_id) where i.source_cells is distinct from d.source_cells or i.payload is distinct from d.payload`)
    if (Number(differences.rows[0].count))
      throw Error(
        'Snapshot differs from existing staging records. Resolve the differences before import.',
      )
    await db.query('commit')
  } catch (error) {
    await db.query('rollback')
    throw error
  }
}

async function main() {
  const mode = process.argv[2]
  if (!['--local', '--supabase'].includes(mode)) throw Error('Specify --local or --supabase')
  const files = (await readdir(directory)).filter((name) => name.endsWith('.csv')).sort()
  if (
    files.join() !==
    expected
      .map((name) => name + '.csv')
      .sort()
      .join()
  )
    throw Error('Unexpected CSV file set. Review the collection mapping.')
  const schema = await readFile(new URL('./staging.sql', import.meta.url), 'utf8')
  let db
  if (mode === '--local') {
    db = new PGlite()
    await db.exec('create role anon; create role authenticated;')
  } else {
    const env = dotenv.parse(await readFile(new URL('.env.local', root)))
    let uri
    try {
      uri = new URL(env.DATABASE_URL)
    } catch {
      throw Error('Invalid session pooler URI in .env.local')
    }
    const project = new URL(env.VITE_SUPABASE_URL).hostname.split('.')[0]
    if (
      uri.protocol !== 'postgresql:' ||
      uri.port !== '5432' ||
      !uri.hostname.endsWith('.pooler.supabase.com') ||
      uri.username !== 'postgres.' + project ||
      !uri.password ||
      uri.search ||
      uri.hash ||
      uri.pathname !== '/postgres'
    )
      throw Error('Review target session pooler URI')
    db = new pg.Client({
      connectionString: uri.href,
      ssl: {
        ca: await readFile(new URL('server/supabase-ca.crt', root)),
        rejectUnauthorized: true,
      },
      connectionTimeoutMillis: 10000,
    })
    await db.connect()
    db.exec = (sql) => db.query(sql)
  }
  try {
    await importSnapshot(db, schema)
    if (mode === '--local') await importSnapshot(db, schema)
    console.table(
      (
        await db.query(
          'select collection,count(*) from noah_import.documents group by collection order by collection',
        )
      ).rows,
    )
    console.table(
      (
        await db.query(`select
      sum((payload->>'total')::numeric) filter (where collection='orders') order_total,
      sum((payload->>'amountPaise')::bigint) filter (where collection='payments') payment_paise
      from noah_import.documents`)
      ).rows,
    )
  } finally {
    if (mode === '--local') await db.close()
    else await db.end()
  }
}
main().catch((error) => {
  // Driver diagnostics can include imported values. Limit output to known safe messages.
  console.error(
    'Migration failed.',
    /^(Invalid session pooler URI|Review target session pooler URI|Snapshot differs|Unexpected CSV file set)/.test(
      error.message,
    )
      ? error.message
      : 'Inspect source structure and connection settings. Code ' + (error.code || error.name),
  )
  process.exitCode = 1
})
