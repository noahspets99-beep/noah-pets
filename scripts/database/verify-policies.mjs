import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import process from 'node:process'
import dotenv from 'dotenv'
import { connectPool } from '../../server/database.js'

dotenv.config({ path: '.env.local' })
const ownerPool = connectPool(process.env.DATABASE_URL)
const db = await ownerPool.connect()
const id = 'migration-verify-' + randomUUID()
const admin = id + '-admin'
const user = id + '-customer'
const claims = async (uid, project = 'noahpets') => {
  await db.query("select set_config('request.jwt.claims',$1,true)", [
    JSON.stringify({
      sub: uid,
      aud: project,
      iss: 'https://securetoken.google.com/' + project,
      role: 'authenticated',
    }),
  ])
}
const write = (kind, changes, operation = 'upsert') =>
  db.query('select public.noah_write($1,$2,$3,$4)', [kind, id, changes, operation])
const hidden = async (kind) =>
  Number(
    (
      await db.query('select count(*) from public.noah_storefront where collection=$1 and id=$2', [
        kind,
        id,
      ])
    ).rows[0].count,
  ) === 0
const rejected = async (fn) => {
  await db.query('savepoint expect_denial')
  try {
    await fn()
  } catch (error) {
    await db.query('rollback to expect_denial')
    if (['42501', 'P0001', '23503', '23514', '23505'].includes(error.code)) return
    throw error
  }
  throw Error('Expected database rejection')
}
try {
  await db.query('begin')
  await db.query('insert into noah_private.admins values($1)', [admin])
  await db.query("insert into public.noah_records(collection,id,data) values('orders',$1,$2)", [
    id,
    { id, customerId: user, status: 'Pending', total: 125, paymentStatus: 'Pending' },
  ])
  await db.query('set local role authenticated')
  await claims(admin)
  for (const name of [
    'products',
    'categories',
    'brands',
    'coupons',
    'reviews',
    'banners',
    'blogPosts',
    'homepageSections',
    'storeSettings',
    'seoSettings',
    'shippingSettings',
    'taxSettings',
    'adminNotifications',
    'subcategories',
    'productVariants',
  ]) {
    await write(name, { status: 'Draft', active: false, stock: 2, config: { nested: 1, keep: 2 } })
    await write(name, { config: { nested: 3 } })
    await write(name, { title: 'Updated' }, 'patch')
    const row = (
      await db.query('select data from public.noah_records where collection=$1 and id=$2', [
        name,
        id,
      ])
    ).rows[0]
    assert.equal(row.data.config.keep, 2)
    assert.equal(row.data.config.nested, 3)
    assert.equal(row.data.title, 'Updated')
    if (
      [
        'products',
        'brands',
        'coupons',
        'reviews',
        'banners',
        'blogPosts',
        'adminNotifications',
      ].includes(name)
    )
      assert.ok(await hidden(name))
    if (name === 'products')
      assert.equal(
        (await db.query('select public.noah_adjust_stock($1,2) patch', [id])).rows[0].patch.stock,
        4,
      )
    await write(name, {}, 'delete')
    assert.equal(
      (
        await db.query('select id from public.noah_records where collection=$1 and id=$2', [
          name,
          id,
        ])
      ).rowCount,
      0,
    )
  }
  await write('orders', { status: 'Confirmed' }, 'patch')
  await rejected(() => write('orders', { paymentStatus: 'Paid' }, 'patch'))
  await claims(user)
  assert.equal(
    (await db.query("select id from public.noah_records where collection='orders' and id=$1", [id]))
      .rowCount,
    1,
  )
  await rejected(() => write('orders', { customerId: admin }, 'patch'))
  await write('orders', { status: 'Cancelled' }, 'patch')
  await rejected(() => write('orders', { status: 'Cancelled' }, 'patch'))
  await claims(admin, 'unrelated-project')
  assert.equal(
    (await db.query("select id from public.noah_records where collection='orders' and id=$1", [id]))
      .rowCount,
    0,
  )
  await rejected(() => write('products', { price: 1 }))
  await db.query('reset role')
  await rejected(() =>
    db.query("insert into public.noah_records(collection,id,data) values('payments',$1,$2)", [
      id,
      { internalOrderId: id, amount: 12, amountPaise: 100 },
    ]),
  )
  await db.query('set constraints all immediate')
  await rejected(() =>
    db.query("insert into public.noah_records(collection,id,data) values('payments',$1,$2)", [
      id,
      { internalOrderId: id + '-missing', amount: 1, amountPaise: 100 },
    ]),
  )
  await db.query('set local role anon')
  await rejected(() => db.query('select * from noah_import.documents limit 1'))
  await rejected(() => db.query('select * from noah_private.order_access limit 1'))
  console.log(
    'PASS 15 admin CRUD workflows, nested merge, public visibility, atomic stock adjustment, customer cancellation, cross-project isolation, payment constraints, private schema grants.',
  )
} catch (error) {
  console.error('Database verification failed', error.code || error.name)
  process.exitCode = 1
} finally {
  await db.query('rollback')
  db.release()
  await ownerPool.end()
}
