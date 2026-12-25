import assert from 'node:assert/strict'
import { randomUUID, createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import dotenv from 'dotenv'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { createApp } from '../../server/createApp.js'
import { connectPool } from '../../server/database.js'
import { getRazorpayClient } from '../../server/razorpayClient.js'

dotenv.config({ path: '.env.local' })
const ownerPool = connectPool(process.env.DATABASE_URL)
const env = process.env
const id = 'migration-test-' + randomUUID()
const password = randomUUID() + '!7a'
const users = []
const orderIds = []
const config = JSON.parse(
  await readFile(join(homedir(), '.config/configstore/firebase-tools.json')),
)
const auth = getAuth(
  initializeApp({
    projectId: env.VITE_FIREBASE_PROJECT_ID,
    credential: {
      getAccessToken: async () => ({ access_token: config.tokens.access_token, expires_in: 900 }),
    },
  }),
)
env.RAZORPAY_KEY_ID = 'rzp_test_local'
env.RAZORPAY_KEY_SECRET = randomUUID()
env.RAZORPAY_WEBHOOK_SECRET = randomUUID()
const gateway = getRazorpayClient()
let next = 0
gateway.orders.create = async ({ amount, currency }) => ({
  amount,
  currency,
  id: 'order_' + id + ++next,
  status: 'created',
})
let payment
gateway.payments.fetch = async () => payment
const app = createApp()
const server = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s))
})
const api = 'http://127.0.0.1:' + server.address().port
const db = ownerPool
async function json(url, body, token, extra = {}) {
  const res = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...extra,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, data: await res.json().catch(() => null) }
}
const rest = (path, token, body) =>
  json(env.VITE_SUPABASE_URL + '/rest/v1/' + path, body, token, {
    apikey: env.VITE_SUPABASE_PUBLISHABLE_KEY,
  })
let stage = 'setup'
try {
  const identities = []
  for (const label of ['customer', 'admin']) {
    stage = 'Firebase ' + label + ' registration'
    const email = id + '-' + label + '@example.invalid'
    const sign = async (action) =>
      json(
        'https://identitytoolkit.googleapis.com/v1/accounts:' +
          action +
          '?key=' +
          env.VITE_FIREBASE_API_KEY,
        { email, password, returnSecureToken: true },
      )
    const registered = await sign('signUp')
    assert.equal(registered.status, 200)
    users.push(registered.data.localId)
    if (label === 'admin')
      await db.query('insert into noah_private.admins values($1)', [registered.data.localId])
    assert.equal(
      (await json(api + '/api/auth/database-role', {}, registered.data.idToken)).status,
      204,
    )
    const logged = await sign('signInWithPassword')
    assert.equal(logged.status, 200)
    const refresh = await fetch(
      'https://securetoken.googleapis.com/v1/token?key=' + env.VITE_FIREBASE_API_KEY,
      {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: logged.data.refreshToken,
        }),
      },
    )
    assert.equal(refresh.status, 200)
    const refreshed = await refresh.json()
    identities.push(refreshed.id_token)
    assert.equal((await auth.getUser(registered.data.localId)).customClaims.role, 'authenticated')
    assert.ok(await auth.generatePasswordResetLink(email))
  }
  const [customer, admin] = identities
  stage = 'Supabase JWT and RLS'
  assert.equal((await rest('rpc/noah_admin', admin, {})).data, true)
  assert.equal((await rest('rpc/noah_admin', customer, {})).data, false)
  assert.ok((await rest('noah_records?select=id&limit=1')).status >= 400)
  assert.ok((await rest('noah_records?select=id&limit=1', 'invalid')).status >= 400)
  const write = (token, kind, key, changes, operation = 'upsert') =>
    rest('rpc/noah_write', token, { kind, key, changes, operation })
  for (const kind of ['products', 'payments', 'adminUsers', 'coupons', 'orders'])
    assert.ok((await write(customer, kind, id, { price: 1, paymentStatus: 'Paid' })).status >= 400)
  stage = 'Admin and public catalogue'
  assert.ok(
    (
      await write(admin, 'products', id, {
        id,
        name: 'Migration verification',
        active: true,
        status: 'Active',
        stock: 1,
        price: 125,
        variants: [],
      })
    ).status < 300,
  )
  assert.equal((await rest('noah_storefront?select=data&id=eq.' + id)).data[0].data.price, 125)
  assert.ok((await write(admin, 'products', id, { price: 150 }, 'patch')).status < 300)
  stage = 'Checkout'
  const cart = {
    requestKey: randomUUID(),
    items: [{ productId: id, quantity: 1, price: 1 }],
    customer: { name: 'Verification', email: 'test@example.invalid', mobile: '0000000000' },
  }
  const checkout = await json(api + '/api/checkout/razorpay', cart, customer)
  assert.equal(checkout.status, 201)
  const order = checkout.data
  orderIds.push(order.orderId)
  const repeat = await json(api + '/api/checkout/razorpay', cart, customer)
  assert.equal(repeat.data.orderId, order.orderId)
  assert.equal(repeat.data.razorpayOrderId, order.razorpayOrderId)
  assert.equal(next, 1)
  const blocked = await json(
    api + '/api/checkout/razorpay',
    { ...cart, requestKey: randomUUID() },
    customer,
  )
  assert.equal(blocked.status, 409)
  assert.equal(next, 1)
  const created = await db.query(
    "select id from public.noah_records where collection='orders' and data->>'customerId'=$1",
    [users[0]],
  )
  orderIds.splice(0, orderIds.length, ...created.rows.map((row) => row.id))
  const owned = 'noah_records?select=data&collection=eq.orders&id=eq.' + order.orderId
  assert.equal((await rest(owned, customer)).data.length, 1)
  const other = 'noah_records?select=id&collection=eq.orders&data->>customerId=neq.' + users[0]
  assert.equal((await rest(other, customer)).data.length, 0)
  assert.equal((await rest(owned, customer)).data[0].data.subtotal, 150)
  assert.equal((await rest(owned, customer)).data[0].data.accessTokenHash, undefined)
  assert.equal((await json(api + '/api/orders/' + order.orderId)).status, 403)
  stage = 'Payment signatures, statuses, duplicates'
  const fields = {
    orderId: order.orderId,
    razorpay_order_id: order.razorpayOrderId,
    razorpay_payment_id: 'pay_' + id,
  }
  const verify = (signature) =>
    json(
      api + '/api/payments/razorpay/verify',
      { ...fields, razorpay_signature: signature },
      customer,
    )
  assert.equal((await verify('invalid')).status, 400)
  const signature = createHmac('sha256', env.RAZORPAY_KEY_SECRET)
    .update(fields.razorpay_order_id + '|' + fields.razorpay_payment_id)
    .digest('hex')
  payment = {
    id: fields.razorpay_payment_id,
    order_id: fields.razorpay_order_id,
    amount: order.amountPaise,
    currency: 'INR',
    status: 'failed',
  }
  assert.equal((await verify(signature)).status, 400)
  payment.status = 'authorized'
  assert.equal((await verify(signature)).status, 202)
  assert.equal((await rest(owned, customer)).data[0].data.paymentStatus, 'Pending')
  payment.status = 'captured'
  const event = { event: 'payment.captured', payload: { payment: { entity: payment } } }
  const webhook = (sig) =>
    json(api + '/api/payments/razorpay/webhook', event, null, { 'x-razorpay-signature': sig })
  assert.equal((await webhook('invalid')).status, 401)
  const webhookSignature = createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET)
    .update(JSON.stringify(event))
    .digest('hex')
  const callbacks = await Promise.all([
    webhook(webhookSignature),
    verify(signature),
    webhook(webhookSignature),
  ])
  assert.deepEqual(
    callbacks.map((x) => x.status),
    [200, 200, 200],
  )
  assert.equal((await rest(owned, customer)).data[0].data.paymentStatus, 'Paid')
  assert.equal((await rest('noah_storefront?select=data&id=eq.' + id)).data[0].data.stock, 0)
  assert.equal(
    (
      await db.query("select id from public.noah_records where collection='payments' and id=$1", [
        payment.id,
      ])
    ).rowCount,
    1,
  )
  assert.ok((await write(admin, 'products', id, {}, 'delete')).status < 300)
  stage = 'Password reset redemption'
  const email = id + '-customer@example.invalid'
  const resetLink = await auth.generatePasswordResetLink(email)
  const oobCode = new URL(resetLink).searchParams.get('oobCode')
  const resetPassword = randomUUID() + '!R'
  const reset = await json(
    'https://identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=' +
      env.VITE_FIREBASE_API_KEY,
    { oobCode, newPassword: resetPassword },
  )
  assert.equal(reset.status, 200)
  const signInAfterReset = await json(
    'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' +
      env.VITE_FIREBASE_API_KEY,
    { email, password: resetPassword, returnSecureToken: true },
  )
  assert.equal(signInAfterReset.status, 200)
  console.log(
    'PASS real Firebase registration, sign-in, claim issuance, reset link, Firebase JWT through Data API, RLS, ownership, admin CRUD, authoritative checkout, concurrent mock callbacks, single deduction.',
  )
} catch (error) {
  console.error(
    'FAIL',
    stage,
    error.code || error.name,
    'expected',
    typeof error.expected === 'object' ? 'object' : error.expected,
    'actual',
    typeof error.actual === 'object' ? 'object' : error.actual,
  )
  process.exitCode = 1
} finally {
  await db.query('delete from noah_private.stock_holds where product_id=$1', [id])
  await db.query('delete from noah_private.gateway_requests where order_id=any($1::text[])', [
    orderIds,
  ])
  await db.query('delete from noah_private.checkout_requests where order_id=any($1::text[])', [
    orderIds,
  ])
  await db.query('delete from noah_private.order_access where id=any($1::text[])', [orderIds])
  await db.query(
    "delete from public.noah_records where (collection='products' and id=$1) or (collection='payments' and id=$2) or (collection='orders' and id=any($3::text[]))",
    [id, 'pay_' + id, orderIds],
  )
  for (const uid of users) {
    await db.query('delete from noah_private.admins where uid=$1', [uid])
    await db.query('delete from public.noah_changes where collection=$1', ['orders/' + uid])
    await auth.deleteUser(uid)
  }
  await db.end()
  await new Promise((resolve) => server.close(resolve))
}
