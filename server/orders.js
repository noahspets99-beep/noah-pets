import { sellingPrice } from '../src/lib/sellableStock.js'
import process from 'node:process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getApps, initializeApp, applicationDefault, cert } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getDb, transaction } from './database.js'
import {
  createOrderAccessToken,
  generateOrderId,
  hashToken,
  publicError,
  safeEqual,
} from './util.js'
export { getDb }
function loadLocalServiceAccount() {
  const dir = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    join(dir, 'serviceAccount.json'),
    join(dir, '..', 'serviceAccount.json'),
    join(dir, '..', 'functions', 'serviceAccount.json'),
    join(dir, '..', 'serviceAccountKey.json'),
  ]
  for (const file of candidates) {
    if (!existsSync(file)) continue
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch (err) {
      console.warn('[payments] Could not parse', file, err?.message || err)
    }
  }
  return null
}

function resolveProjectId(sa) {
  return (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GCLOUD_PROJECT ||
    process.env.GCP_PROJECT ||
    sa?.project_id ||
    'noahpets'
  )
}

function normalizePrivateKey(raw) {
  if (!raw) return ''
  let key = String(raw).trim()
  // Vercel env often stores newlines as literal \n
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    key = key.slice(1, -1)
  }
  return key.replace(/\\n/g, '\n')
}

export function initAdmin() {
  if (getApps().length) return
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT_JSON
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON)
    : loadLocalServiceAccount()
  const projectId = resolveProjectId(sa)
  const credential = sa
    ? cert(sa)
    : process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY
      ? cert({
          projectId,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
          privateKey: normalizePrivateKey(process.env.FIREBASE_PRIVATE_KEY),
        })
      : applicationDefault()
  initializeApp({ projectId, credential })
}
export async function resolveVerifiedUid(req) {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
  if (!token) return null
  try {
    return (await getAuth().verifyIdToken(token)).uid
  } catch {
    throw publicError(401, 'unauthorized', 'Invalid or expired session.')
  }
}
export async function createPendingOrder({
  requestKey,
  lineItems,
  totals,
  customer,
  shippingAddress,
  customerId = null,
  paymentMethod = null,
  paymentProvider = null,
}) {
  if (
    requestKey &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestKey)
  )
    throw publicError(400, 'invalid_request_key', 'Invalid checkout request.')
  const accessToken = requestKey || createOrderAccessToken()
  const fingerprint = hashToken(
    JSON.stringify({
      lineItems,
      totals,
      customer,
      shippingAddress,
      customerId,
      paymentProvider,
      paymentMethod,
    }),
  )
  const now = new Date().toISOString()
  const maxAttempts = 40

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const orderId = generateOrderId()

    const order = {
      id: orderId,
      customerId: customerId || null,
      customer: customer || null,
      shippingAddress: shippingAddress || customer || null,
      items: lineItems,
      subtotal: totals.subtotal,
      discount: totals.discount,
      shipping: totals.shipping,
      tax: totals.tax,
      total: totals.total,
      currency: totals.currency,
      coupon: totals.coupon,
      status: 'Pending',
      paymentStatus: 'Pending',
      paymentProvider: paymentProvider || null,
      razorpayOrderId: null,
      razorpayPaymentId: null,
      paymentMethod: paymentMethod || null,
      paymentAmountPaise: null,
      verifiedAt: null,
      inventoryAdjusted: false,
      createdAt: now,
      updatedAt: now,
      timeline: [
        { label: 'Pending', at: now, done: true },
        { label: 'Confirmed', at: null, done: false },
        { label: 'Delivered', at: null, done: false },
      ],
    }

    try {
      const saved = await transaction(async (db) => {
        if (requestKey) {
          const hash = hashToken(requestKey)
          const inserted = await db.query(
            'insert into noah_private.checkout_requests values($1,$2,$3) on conflict(token_hash) do nothing',
            [hash, fingerprint, orderId],
          )
          if (!inserted.rowCount) {
            const existing = await db.query(
              "select k.fingerprint,r.data from noah_private.checkout_requests k join public.noah_records r on r.collection='orders' and r.id=k.order_id where k.token_hash=$1",
              [hash],
            )
            if (existing.rows[0]?.fingerprint !== fingerprint)
              throw publicError(
                409,
                'checkout_changed',
                'Checkout changed. Review your cart before continuing.',
              )
            return existing.rows[0].data
          }
        }
        await db.query("insert into public.noah_records values ('orders',$1,$2)", [orderId, order])
        await db.query('insert into noah_private.order_access values($1,$2)', [
          orderId,
          hashToken(accessToken),
        ])
        return order
      })
      return { order: saved, accessToken }
    } catch (error) {
      if (error.code !== '23505') throw error
    }
  }
  throw publicError(503, 'order_id_exhausted', 'Unable to create order.')
}
export async function getOrder(id) {
  const result = await getDb().query(
    "select r.data,s.token_hash from public.noah_records r left join noah_private.order_access s on r.id=s.id where r.collection='orders' and r.id=$1",
    [String(id)],
  )
  const row = result.rows[0]
  return row ? { ...row.data, accessTokenHash: row.token_hash } : null
}
export async function getOrderByRazorpayOrderId(id) {
  const result = await getDb().query(
    "select data from public.noah_records where collection='orders' and data->>'razorpayOrderId'=$1",
    [id],
  )
  return result.rows[0]?.data || null
}
export function assertOrderAccess(order, accessToken, authUid) {
  if (!order) {
    throw publicError(404, 'order_not_found', 'Order does not exist.')
  }
  if (authUid && order.customerId && order.customerId === authUid) {
    return
  }
  if (!accessToken || !order.accessTokenHash) {
    throw publicError(403, 'forbidden', 'Not allowed to access this order.')
  }
  if (!safeEqual(order.accessTokenHash, hashToken(accessToken))) {
    throw publicError(403, 'forbidden', 'Not allowed to access this order.')
  }
}

export async function markOrderPaid({
  orderId,
  razorpayOrderId,
  razorpayPaymentId,
  paymentMethod,
  amountPaise,
  provider = 'razorpay',
}) {
  return transaction(async (db) => {
    const row = await db.query(
      "select data from public.noah_records where collection='orders' and id=$1 for update",
      [String(orderId)],
    )
    const order = row.rows[0]?.data
    if (!order) throw publicError(404, 'order_not_found', 'Order unavailable.')
    if (
      !razorpayPaymentId ||
      !razorpayOrderId ||
      razorpayOrderId !== order.razorpayOrderId ||
      amountPaise !== Math.round(Number(order.total) * 100)
    )
      throw publicError(409, 'payment_mismatch', 'Payment details differ.')
    if (order.paymentStatus === 'Paid') {
      if (order.razorpayPaymentId !== razorpayPaymentId)
        throw publicError(409, 'payment_conflict', 'Payment already linked.')
      return { order, alreadyPaid: true, persisted: true }
    }
    const now = new Date().toISOString()
    let reconciliation = null
    if (!order.inventoryAdjusted) {
      await db.query('savepoint inventory')
      try {
        await applyInventory(db, order, false)
      } catch (error) {
        if (!['invalid_variant', 'insufficient_stock', 'product_missing'].includes(error.code))
          throw error
        await db.query('rollback to savepoint inventory')
        reconciliation = error.code
        await db.query(
          "insert into public.noah_records(collection,id,data) values('adminNotifications',$1,$2) on conflict do nothing",
          [
            'payment-stock-' + orderId,
            {
              title: 'Paid order requires inventory review',
              message: 'Review stock before fulfilling order ' + orderId,
              orderId: String(orderId),
              type: 'order',
              read: false,
              createdAt: now,
            },
          ],
        )
      }
    }
    await db.query('delete from noah_private.stock_holds where order_id=$1', [String(orderId)])
    const paid = {
      ...order,
      paymentStatus: 'Paid',
      paymentProvider: provider,
      razorpayPaymentId,
      paymentMethod,
      paymentAmountPaise: amountPaise,
      verifiedAt: now,
      updatedAt: now,
      inventoryAdjusted: !reconciliation,
      ...(reconciliation ? { inventoryException: reconciliation } : {}),
    }
    await db.query("insert into public.noah_records values('payments',$1,$2)", [
      razorpayPaymentId,
      {
        internalOrderId: String(orderId),
        razorpayOrderId,
        razorpayPaymentId,
        paymentProvider: provider,
        paymentStatus: 'Paid',
        paymentMethod,
        amount: order.total,
        amountPaise,
        currency: order.currency,
        verifiedAt: now,
        createdAt: now,
        customerId: order.customerId,
      },
    ])
    await db.query("update public.noah_records set data=$2 where collection='orders' and id=$1", [
      String(orderId),
      paid,
    ])
    return { order: paid, alreadyPaid: false, persisted: true }
  })
}
export async function reserveInventory(db, order) {
  await applyInventory(db, order, true)
}
async function applyInventory(db, order, reserve) {
  const items = order.items
  for (const id of [...new Set(items.map((x) => String(x.id)))].sort()) {
    const row = await db.query(
      "select data from public.noah_records where collection='products' and id=$1 for update",
      [id],
    )
    const product = row.rows[0]?.data
    if (!product) throw publicError(409, 'product_missing', 'Product unavailable.')
    const variants = product.variants || []
    const tracked = variants.some((v) => Number(v.stock) > 0)
    await db.query(
      'delete from noah_private.stock_holds where product_id=$1 and expires_at<=now()',
      [id],
    )
    const { rows: holds } = await db.query(
      'select variant_key,sum(quantity)::integer as held from noah_private.stock_holds where product_id=$1 and order_id<>$2 group by variant_key',
      [id, String(order.id)],
    )
    const held = new Map(holds.map((row) => [row.variant_key, row.held]))
    const desired = new Map()
    for (const item of items.filter((x) => String(x.id) === id)) {
      const variant = item.variantId ? variants.find((v) => v.id === item.variantId) : null
      if (item.variantId && !variant)
        throw publicError(409, 'invalid_variant', 'Variant unavailable.')
      const target = tracked ? variant : product
      const key = tracked ? String(item.variantId) : ''
      const quantity = (desired.get(key) || 0) + item.quantity
      if (
        !target ||
        !Number.isInteger(item.quantity) ||
        item.quantity <= 0 ||
        !(Number(target.stock) - (held.get(key) || 0) >= quantity)
      )
        throw publicError(409, 'insufficient_stock', 'Insufficient stock.')
      if (
        reserve &&
        (product.active === false ||
          product.status !== 'Active' ||
          sellingPrice(product, variant) !== item.price)
      )
        throw publicError(409, 'price_changed', 'Product changed. Review your cart.')
      desired.set(key, quantity)
    }
    if (reserve) {
      for (const [key, qty] of desired)
        await db.query(
          `insert into noah_private.stock_holds values($1,$2,$3,$4,now()+interval '30 minutes')
        on conflict(order_id,product_id,variant_key) do update set quantity=excluded.quantity,expires_at=excluded.expires_at`,
          [String(order.id), id, key, qty],
        )
    } else {
      for (const [key, qty] of desired) {
        const target = tracked ? variants.find((v) => String(v.id) === key) : product
        target.stock = Number(target.stock) - qty
      }
      if (tracked) product.stock = variants.reduce((sum, v) => sum + Number(v.stock || 0), 0)
      if (product.stock === 0 && product.status === 'Active') product.status = 'Out of Stock'
      product.updatedAt = new Date().toISOString()
      await db.query(
        "update public.noah_records set data=$2 where collection='products' and id=$1",
        [id, product],
      )
    }
  }
}
