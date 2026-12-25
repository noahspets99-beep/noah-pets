import { publicError } from './util.js'
import { productStock, sellingPrice } from '../src/lib/sellableStock.js'
import { shippingFeeForOrder } from '../src/lib/shippingFee.js'
import { evaluateCoupon } from '../src/lib/couponDiscount.js'

const FREE_SHIPPING_MIN = 999
const STANDARD_SHIPPING_FEE = 49
/** Fallback only when Firestore taxSettings is unavailable — never invent a positive rate */
const DEFAULT_TAX_RATE = 0

export async function priceCart(db, items, couponCode) {
  if (items.length > 50) throw publicError(400, 'too_many_items', 'Cart contains too many items.')
  const ids = items.map((item) => String(item.productId || item.id || ''))
  const { rows } = await db.query(
    `select collection,id,data from public.noah_records where
    (collection='products' and id=any($1::text[])) or
    (collection in ('shippingSettings','taxSettings') and id='default') or
    (collection='coupons' and data->>'code'=$2)`,
    [ids, couponCode ? String(couponCode).trim().toUpperCase() : null],
  )
  const products = new Map(
    rows.filter((row) => row.collection === 'products').map((row) => [row.id, row.data]),
  )
  const settings = Object.fromEntries(
    rows.filter((row) => row.collection !== 'products').map((row) => [row.collection, row.data]),
  )
  if (!settings.shippingSettings || !settings.taxSettings)
    throw publicError(503, 'settings_missing', 'Checkout settings unavailable.')
  const quantities = new Map()
  const lines = items.map((item, i) => {
    const source = products.get(ids[i])
    const line = resolveLineItem(source, ids[i], item.variantId || null, item.quantity)
    const key = JSON.stringify([
      line.id,
      source.variants?.some((v) => Number(v.stock) > 0) ? line.variantId : null,
    ])
    const total = (quantities.get(key) || 0) + line.quantity
    quantities.set(key, total)
    if (
      total >
      productStock(
        source,
        source.variants?.find((v) => v.id === line.variantId),
      )
    )
      throw publicError(400, 'insufficient_stock', 'Insufficient stock.')
    return line
  })
  const totals = calculateTotals(lines, couponCode, settings.coupons, {
    ...settings.shippingSettings,
    taxRate: settings.taxSettings.defaultRate,
  })
  return { lines, totals }
}
function resolveLineItem(source, productId, variantId, quantity) {
  const qty = Number(quantity)
  if (!productId || !Number.isInteger(qty) || qty < 1 || qty > 99)
    throw publicError(400, 'invalid_item', 'Invalid cart item.')
  if (!source || source.active === false || source.status !== 'Active')
    throw publicError(400, 'product_not_found', 'Product unavailable.')
  const name = source.name
  const variant = variantId ? source.variants?.find((v) => v.id === variantId) : null
  if (variantId && !variant)
    throw publicError(400, 'invalid_variant', 'Product variant unavailable.')
  if (!variant && source.variants?.some((v) => Number(v.stock) > 0))
    throw publicError(400, 'variant_required', 'Select a product variant.')
  const unitPrice = variant ? sellingPrice(source, variant) : Number(source.price)
  const variantLabel = variant?.label || variant?.weight || null
  const stock = productStock(source, variant)

  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    throw publicError(400, 'invalid_price', 'Unable to price order items.')
  }

  if (stock != null && Number(stock) < qty) {
    throw publicError(400, 'insufficient_stock', `Insufficient stock for ${name}.`)
  }

  return {
    id: String(productId),
    variantId: variantId || null,
    variantLabel,
    name,
    quantity: qty,
    price: unitPrice,
    lineTotal: unitPrice * qty,
    shippingWeight: source?.shippingWeight ?? '',
    categoryId: source?.categoryId || '',
    categorySlug: source?.categorySlug || '',
    category: source?.category || source?.subcategory || '',
  }
}

export function calculateTotals(lineItems, couponCode, couponDoc = null, options = {}) {
  const subtotal = lineItems.reduce((sum, item) => sum + item.lineTotal, 0)
  let discount = 0
  let appliedCoupon = null

  if (couponCode) {
    const code = String(couponCode).trim().toUpperCase()
    const result = evaluateCoupon(couponDoc || null, lineItems, subtotal)
    if (!result.ok) {
      throw publicError(400, result.code, result.message)
    }
    discount = result.discount
    appliedCoupon = code
  }

  const taxable = Math.max(0, subtotal - discount)
  const shipping = shippingFeeForOrder(
    taxable,
    options,
    {
      freeShippingMinOrder: FREE_SHIPPING_MIN,
      standardShippingFee: STANDARD_SHIPPING_FEE,
    },
    lineItems,
  )
  const taxRate = Number(options.taxRate)
  const safeRate = Number.isFinite(taxRate) && taxRate > 0 ? taxRate : DEFAULT_TAX_RATE
  const tax = Math.round((taxable * safeRate) / 100)
  const total = Math.max(0, taxable + shipping + tax)

  return {
    subtotal,
    discount,
    shipping,
    tax,
    total,
    coupon: appliedCoupon,
    currency: 'INR',
  }
}
