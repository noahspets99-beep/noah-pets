import { getAuth } from 'firebase-admin/auth'
import { getDb, initAdmin } from './orders.js'
import { publicError } from './util.js'

async function verify(req) {
  initAdmin()
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
  if (!token) throw publicError(401, 'unauthorized', 'Sign in required.')
  try {
    return await getAuth().verifyIdToken(token)
  } catch {
    throw publicError(401, 'unauthorized', 'Invalid or expired session.')
  }
}
async function isAdmin(decoded) {
  if (decoded.admin === true) return true
  const result = await getDb().query('select 1 from noah_private.admins where uid=$1', [
    decoded.uid,
  ])
  return Boolean(result.rowCount)
}
export async function requireAdmin(req) {
  const decoded = await verify(req)
  if (!(await isAdmin(decoded))) throw publicError(403, 'forbidden', 'Admin access required.')
  return decoded
}
export async function ensureDatabaseRole(req) {
  const decoded = await verify(req)
  const auth = getAuth()
  const user = await auth.getUser(decoded.uid)
  if (user.disabled) throw publicError(403, 'forbidden', 'Account disabled.')
  const claims = user.customClaims || {}
  if (claims.role && claims.role !== 'authenticated')
    throw publicError(409, 'role_conflict', 'Account role requires review.')
  if (claims.role !== 'authenticated')
    await auth.setCustomUserClaims(user.uid, { ...claims, role: 'authenticated' })
}
