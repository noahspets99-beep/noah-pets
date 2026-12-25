import { Buffer } from 'node:buffer'
import process from 'node:process'
import express from 'express'
import { transaction } from './database.js'
import cors from 'cors'
import {
  assertOrderAccess,
  createPendingOrder,
  getDb,
  getOrder,
  getOrderByRazorpayOrderId,
  initAdmin,
  markOrderPaid,
  resolveVerifiedUid,
  reserveInventory,
} from './orders.js'
import { priceCart } from './pricing.js'
import {
  createRazorpayOrder,
  fetchRazorpayPayment,
  getRazorpayCredentials,
  isSuccessfulPaymentStatus,
  verifyCheckoutSignature,
  verifyWebhookSignature,
} from './razorpayClient.js'
import { ensureDatabaseRole, requireAdmin } from './adminAuth.js'
import { registerFirestoreExportRoutes } from './firestoreExport.js'
import { publicError, rupeesToPaise, razorpayReceiptForOrder } from './util.js'

function corsOriginAllowlist() {
  const origins = new Set()
  const site = String(process.env.VITE_SITE_URL || process.env.SITE_URL || '')
    .trim()
    .replace(/\/$/, '')
  if (site) origins.add(site)
  if (process.env.VERCEL_URL) {
    origins.add(`https://${process.env.VERCEL_URL}`)
  }
  if (process.env.CORS_ORIGINS) {
    for (const part of String(process.env.CORS_ORIGINS).split(',')) {
      const o = part.trim().replace(/\/$/, '')
      if (o) origins.add(o)
    }
  }
  origins.add('http://localhost:5173')
  origins.add('http://127.0.0.1:5173')
  return origins
}

async function requireAuthenticatedUid(req) {
  const authUid = await resolveVerifiedUid(req)
  if (!authUid) {
    throw publicError(
      401,
      'unauthorized',
      'Sign in to continue with payment.',
    )
  }
  return authUid
}

/** Optional auth — guests may checkout with accessToken only. */
async function optionalAuthenticatedUid(req) {
  return resolveVerifiedUid(req)
}

async function attachRazorpayOrder(input) {
  const {keyId}=getRazorpayCredentials()
  const {order,amountPaise,receipt}=await transaction(async db=>{
    const result=await db.query("select data from public.noah_records where collection='orders' and id=$1 for update",[String(input.id)])
    const order=result.rows[0]?.data
    if(!order)throw publicError(404,'order_not_found','Order unavailable.')
    if(order.paymentStatus==='Paid')throw publicError(409,'already_paid','Order is already paid.')
    if(order.status==='Cancelled')throw publicError(409,'order_cancelled','Order has been cancelled.')
    const amountPaise=rupeesToPaise(order.total)
    if(!Number.isInteger(amountPaise)||amountPaise<100)throw publicError(400,'invalid_amount','Order amount is too low to charge.')
    const receipt=razorpayReceiptForOrder(order.id)
    if(!order.razorpayOrderId){
      const request=await db.query('insert into noah_private.gateway_requests(order_id,receipt) values($1,$2) on conflict(order_id) do nothing',[String(order.id),receipt])
      if(!request.rowCount)throw publicError(409,'gateway_pending','Payment initialization is awaiting confirmation.')
    }
    await reserveInventory(db,order)
    return {order,amountPaise,receipt}
  })
  const rzpOrder=order.razorpayOrderId ? {id:order.razorpayOrderId,amount:order.paymentAmountPaise,currency:order.currency,status:'created'} :
    await createRazorpayOrder({amountPaise,currency:order.currency || 'INR',receipt,notes:{internalOrderId:String(order.id)}})

  const razorpayAmountPaise = Number(rzpOrder.amount)
  const razorpayCurrency = String(rzpOrder.currency || 'INR').toUpperCase()

  if (
    !rzpOrder?.id ||
    !String(rzpOrder.id).startsWith('order_') ||
    !Number.isFinite(razorpayAmountPaise) ||
    !Number.isInteger(razorpayAmountPaise) ||
    razorpayAmountPaise !== amountPaise ||
    razorpayCurrency !== 'INR'
  ) {
    console.error('Razorpay order response validation failed', {
      hasId: Boolean(rzpOrder?.id),
      amountPaise,
      razorpayAmountPaise,
      currency: razorpayCurrency,
    })
    throw publicError(502, 'razorpay_create_failed', 'Invalid Razorpay order response.')
  }

  if(!order.razorpayOrderId) await getDb().query("update public.noah_records set data=data||$2::jsonb where collection='orders' and id=$1",[String(order.id),{
    razorpayOrderId: rzpOrder.id,
    paymentProvider: 'razorpay',
    paymentStatus: 'Pending',
    paymentAmountPaise: razorpayAmountPaise,updatedAt:new Date().toISOString(),
  }])

  console.log('[payments] create-order ok', {
    internalOrderId: order.id,
    razorpayOrderId: rzpOrder.id,
    amountPaise: razorpayAmountPaise,
    currency: razorpayCurrency,
    keyIdConfigured: Boolean(keyId),
    secretConfigured: true,
  })

  return {
    provider: 'razorpay',
    keyId,
    orderId: String(order.id),
    paymentOrderId: rzpOrder.id,
    razorpayOrderId: rzpOrder.id,
    amount: order.total,
    amountPaise: razorpayAmountPaise,
    currency: razorpayCurrency,
    status: rzpOrder.status || 'created',
  }
}

export function createApp() {
  initAdmin()

  const app = express()
  app.set('trust proxy', 1)

  // Vercel routes /api/(.*) → /api. Normalize so Express /api/* handlers always match.
  app.use((req, _res, next) => {
    const headerPath = [
      req.headers['x-invoke-path'],
      req.headers['x-matched-path'],
      req.headers['x-forwarded-uri'],
    ]
      .map((v) => (v == null ? '' : String(v).split('?')[0]))
      .find((p) => p.startsWith('/api/'))

    const current = String(req.url || '')
    const pathOnly = current.split('?')[0] || ''
    const qs = current.includes('?') ? current.slice(current.indexOf('?')) : ''

    if (headerPath && !pathOnly.startsWith('/api/')) {
      req.url = `${headerPath}${qs}`
      return next()
    }

    if (pathOnly.startsWith('/api/') || pathOnly === '/api') {
      return next()
    }

    const apiRelative =
      pathOnly === '/health' ||
      pathOnly.startsWith('/orders') ||
      pathOnly.startsWith('/checkout') ||
      pathOnly.startsWith('/payments') ||
      pathOnly.startsWith('/admin') ||
      pathOnly.startsWith('/auth/')

    if (apiRelative) {
      req.url = `/api${pathOnly.startsWith('/') ? pathOnly : `/${pathOnly}`}${qs}`
    }
    return next()
  })

  const allowlist = corsOriginAllowlist()
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin) return callback(null, true)
        if (allowlist.has(origin)) return callback(null, true)
        if (
          /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin) &&
          process.env.VERCEL
        ) {
          return callback(null, true)
        }
        if (!process.env.VERCEL && process.env.NODE_ENV !== 'production') {
          return callback(null, true)
        }
        return callback(null, false)
      },
      methods: ['GET', 'POST', 'OPTIONS'],
    }),
  )

  app.post(
    '/api/payments/razorpay/webhook',
    express.raw({ type: 'application/json' }),
    async (req, res) => {
      try {
        const signature = req.headers['x-razorpay-signature']
        if (!Buffer.isBuffer(req.body)) throw publicError(400,'invalid_body','Raw webhook body required.')
        const rawBody=req.body
        verifyWebhookSignature(rawBody, signature)
        const event = JSON.parse(rawBody.toString('utf8'))
        await handleWebhookEvent(event)
        return res.status(200).json({ received: true })
      } catch (err) {
        return sendError(res, err)
      }
    },
  )

  app.use(express.json({ limit: '256kb' }))

  app.post('/api/auth/database-role', async (req,res)=>{
    try {await ensureDatabaseRole(req);res.sendStatus(204)}
    catch(error){sendError(res,error)}
  })

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'noah-payments', runtime: 'vercel' })
  })

  /**
   * Admin session check — security tests (customer → 403).
   * Catalog/admin CRUD remains Firestore client + security rules.
   */
  app.get('/api/admin/ping', async (req, res) => {
    try {
      const admin = await requireAdmin(req)
      return res.json({
        ok: true,
        admin: true,
        uid: admin.uid,
        email: admin.email || null,
      })
    } catch (err) {
      return sendError(res, err)
    }
  })

  registerFirestoreExportRoutes(app)

  app.post('/api/orders/pending', async (req, res) => {
    try {
      const authUid = await optionalAuthenticatedUid(req)
      const { items, customer: rawCustomer, shippingAddress, couponCode } =
        req.body || {}
      if (!Array.isArray(items) || items.length === 0) {
        throw publicError(400, 'empty_cart', 'Cart is empty.')
      }
      const customer = {
        name: String(rawCustomer?.name || '').trim(),
        email: String(rawCustomer?.email || '').trim(),
        mobile: String(rawCustomer?.mobile || rawCustomer?.contact || '')
          .replace(/\D/g, '')
          .slice(-10),
        address: String(rawCustomer?.address || '').trim(),
        area: String(rawCustomer?.area || '').trim(),
        city: String(rawCustomer?.city || '').trim(),
        district: String(rawCustomer?.district || '').trim(),
        state: String(rawCustomer?.state || '').trim(),
        pincode: String(rawCustomer?.pincode || '').trim(),
        landmark: String(rawCustomer?.landmark || '').trim(),
        country: String(rawCustomer?.country || 'India').trim() || 'India',
      }
      if (!customer.name || !customer.email || customer.mobile.length !== 10) {
        throw publicError(400, 'invalid_customer', 'Customer details are required.')
      }

      const {lines,totals}=await priceCart(getDb(),items,couponCode)
      if (totals.total < 1) {
        throw publicError(400, 'invalid_amount', 'Order total must be at least ₹1.')
      }

      const { order, accessToken } = await createPendingOrder({
        requestKey:req.body?.requestKey,
        lineItems: lines,
        totals,
        customer,
        shippingAddress: shippingAddress || customer,
        customerId: authUid || null,
        paymentMethod: 'manual_whatsapp',
        paymentProvider: 'manual_whatsapp',
      })

      return res.status(201).json({
        orderId: String(order.id),
        accessToken,
        amount: order.total,
        currency: order.currency,
        paymentStatus: order.paymentStatus,
        status: order.status,
        paymentMethod: order.paymentMethod,
        order,
      })
    } catch (err) {
      return sendError(res, err)
    }
  })

  app.post('/api/checkout/razorpay', async (req, res) => {
    try {
      const authUid = await optionalAuthenticatedUid(req)
      const { items, customer: rawCustomer, shippingAddress, couponCode } =
        req.body || {}
      if (!Array.isArray(items) || items.length === 0) {
        throw publicError(400, 'empty_cart', 'Cart is empty.')
      }
      const customer = {
        name: String(rawCustomer?.name || '').trim(),
        email: String(rawCustomer?.email || '').trim(),
        mobile: String(rawCustomer?.mobile || rawCustomer?.contact || '')
          .replace(/\D/g, '')
          .slice(-10),
        address: String(rawCustomer?.address || '').trim(),
        area: String(rawCustomer?.area || '').trim(),
        city: String(rawCustomer?.city || '').trim(),
        district: String(rawCustomer?.district || '').trim(),
        state: String(rawCustomer?.state || '').trim(),
        pincode: String(rawCustomer?.pincode || '').trim(),
        landmark: String(rawCustomer?.landmark || '').trim(),
        country: String(rawCustomer?.country || 'India').trim() || 'India',
      }
      if (!customer.name || !customer.email || customer.mobile.length !== 10) {
        throw publicError(400, 'invalid_customer', 'Customer details are required.')
      }

      const {lines,totals}=await priceCart(getDb(),items,couponCode)
      console.info('[checkout/razorpay] totals', {
        itemCount: lines.length,
        subtotal: totals.subtotal,
        tax: totals.tax,
        shipping: totals.shipping,
        discount: totals.discount,
        total: totals.total,
      })
      if (totals.total < 1) {
        throw publicError(400, 'invalid_amount', 'Order total must be at least ₹1.')
      }

      const { order, accessToken } = await createPendingOrder({
        requestKey:req.body?.requestKey,
        lineItems: lines,
        totals,
        customer,
        shippingAddress: shippingAddress || customer,
        customerId: authUid || null,
      })

      const checkout = await attachRazorpayOrder(order)
      console.info('[checkout/razorpay] ok', {
        customerOrderId: String(order.id),
        razorpayOrderId: checkout.razorpayOrderId,
        amountPaise: checkout.amountPaise,
      })
      return res.status(201).json({
        ...checkout,
        orderId: String(order.id),
        accessToken,
        amount: order.total,
        currency: order.currency,
        paymentStatus: order.paymentStatus,
        status: order.status,
      })
    } catch (err) {
      console.warn('[checkout/razorpay] failed', {
        status: err?.status || 500,
        code: typeof err?.code === 'string' ? err.code : 'server_error',
        grpcCode: typeof err?.code === 'number' ? err.code : null,
        message: err?.expose ? err.message : String(err?.message || 'hidden').slice(0, 120),
      })
      return sendError(res, err)
    }
  })

  app.post('/api/payments/razorpay/create-order', async (req, res) => {
    try {
      const { orderId, accessToken } = req.body || {}
      if (!orderId) {
        throw publicError(400, 'missing_order_id', 'Order ID is required.')
      }

      const order = await getOrder(orderId)
      const authUid = await optionalAuthenticatedUid(req)
      assertOrderAccess(order, accessToken, authUid)

      const checkout = await attachRazorpayOrder(order)
      return res.json(checkout)
    } catch (err) {
      return sendError(res, err)
    }
  })

  app.post('/api/payments/razorpay/verify', async (req, res) => {
    try {
      const {
        orderId,
        accessToken,
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
      } = req.body || {}

      if (!orderId) {
        throw publicError(400, 'missing_order_id', 'Order ID is required.')
      }

      const order = await getOrder(orderId)
      const authUid = await optionalAuthenticatedUid(req)
      assertOrderAccess(order, accessToken, authUid)

      verifyCheckoutSignature({
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
      })

      if (order.razorpayOrderId && order.razorpayOrderId !== razorpay_order_id) {
        throw publicError(
          400,
          'order_mismatch',
          'Razorpay order does not match this ecommerce order.',
        )
      }

      const payment = await fetchRazorpayPayment(razorpay_payment_id)
      if (!['captured','authorized'].includes(payment.status)) {
        throw publicError(400, 'payment_not_captured', 'Payment is not completed.')
      }

      if (payment.order_id !== razorpay_order_id || payment.id !== razorpay_payment_id) {
        throw publicError(
          400,
          'order_mismatch',
          'Payment does not belong to this Razorpay order.',
        )
      }

      const expectedPaise = rupeesToPaise(order.total)
      if (payment.currency !== order.currency || Number(payment.amount) !== expectedPaise) {
        throw publicError(
          400,
          'amount_mismatch',
          'Paid amount does not match the order total.',
        )
      }

      if(payment.status==='authorized' && order.paymentStatus!=='Paid'){
        const safe={...order}
        delete safe.accessTokenHash
        return res.status(202).json({provider:'razorpay',status:'pending',order:safe,orderId:safe.id})
      }

      const { order: paidOrder, alreadyPaid, persisted } = await markOrderPaid({
        orderId,
        razorpayOrderId: razorpay_order_id,
        razorpayPaymentId: razorpay_payment_id,
        paymentMethod: payment.method || null,
        amountPaise: expectedPaise,
      })

      console.info('[payments] verify ok', {
        orderId: paidOrder.id,
        alreadyPaid: Boolean(alreadyPaid),
        databasePersisted: persisted !== false,
      })

      return res.json({
        provider: 'razorpay',
        orderId: paidOrder.id,
        paymentId: razorpay_payment_id,
        paymentOrderId: razorpay_order_id,
        status: 'paid',
        alreadyPaid,
        persisted: persisted !== false,
        method: paidOrder.paymentMethod || payment.method || null,
        amount: paidOrder.total,
        currency: paidOrder.currency || 'INR',
        verifiedAt: paidOrder.verifiedAt,
        order: paidOrder,
      })
    } catch (err) {
      return sendError(res, err)
    }
  })

  app.get('/api/payments/razorpay/status/:paymentId', async (req, res) => {
    try {
      const uid=await requireAuthenticatedUid(req)
      const paymentId = req.params.paymentId
      if (!paymentId) {
        throw publicError(400, 'missing_payment_id', 'Payment ID is required.')
      }
      const owned=await getDb().query("select 1 from public.noah_records where collection='payments' and id=$1 and data->>'customerId'=$2",[paymentId,uid])
      if (!owned.rowCount) throw publicError(404,'payment_not_found','Payment unavailable.')
      const payment = await fetchRazorpayPayment(paymentId)
      return res.json({
        paymentId: payment.id,
        status: payment.status,
        amount: payment.amount,
        currency: payment.currency,
        method: payment.method || null,
        orderId: payment.order_id || null,
        provider: 'razorpay',
        captured: Boolean(payment.captured),
      })
    } catch (err) {
      return sendError(res, err)
    }
  })

  app.get('/api/orders/:orderId', async (req, res) => {
    try {
      const order = await getOrder(req.params.orderId)
      const authUid = await resolveVerifiedUid(req)
      assertOrderAccess(
        order,
        req.query.accessToken || req.headers['x-order-access-token'],
        authUid,
      )
      const safe={...order}
      delete safe.accessTokenHash
      return res.json({ order: safe })
    } catch (err) {
      return sendError(res, err)
    }
  })

  app.use((_req, res) => {
    res.status(404).json({ error: 'not_found', message: 'Not found.' })
  })

  return app
}

async function handleWebhookEvent(event) {
  const eventType = event?.event
  const paymentEntity = event?.payload?.payment?.entity
  if (!paymentEntity) return

  if (
    eventType === 'payment.captured'
  ) {
    const razorpayPaymentId = paymentEntity.id
    const razorpayOrderId = paymentEntity.order_id
    const internalOrderId =
      paymentEntity.notes?.internalOrderId ||
      event?.payload?.order?.entity?.notes?.internalOrderId

    let order = internalOrderId ? await getOrder(internalOrderId) : null
    if (!order && razorpayOrderId) {
      order = await getOrderByRazorpayOrderId(razorpayOrderId)
    }
    if (!order) throw publicError(503,'order_pending','Order reconciliation pending.')

    if (
      !isSuccessfulPaymentStatus(paymentEntity.status) &&
      !paymentEntity.captured
    ) {
      return
    }

    const expectedPaise = rupeesToPaise(order.total)
    if (paymentEntity.currency !== order.currency || Number(paymentEntity.amount) !== expectedPaise) {
      console.error('Webhook amount mismatch for order', order.id)
      return
    }

    await markOrderPaid({
      orderId: order.id,
      razorpayOrderId,
      razorpayPaymentId,
      paymentMethod: paymentEntity.method || null,
      amountPaise: expectedPaise,
    })
  }
}

function sendError(res, err) {
  const status = err?.status || 500
  // Never leak raw gRPC/Firestore numeric codes (e.g. 8) as the public error field.
  const code =
    typeof err?.code === 'string' && err.code
      ? err.code
      : 'server_error'
  const message =
    err?.expose || status < 500
      ? err.message || 'Request failed.'
      : 'Something went wrong. Please try again.'

  if (status >= 400) {
    console.warn('Payments API', status, code, message)
  }
  if (status >= 500) {
    console.error('Payments API error', code, err?.message || err)
  }

  return res.status(status).json({ error: code, message })
}
