/** Authorized Noah Pets administrator (Firebase Auth email). */
export const ADMIN_EMAIL = 'noahspets99@gmail.com'

const claimAdmins = new WeakSet()

export async function resolveAdminUser(user) {
  if (!user) return false
  const result=await user.getIdTokenResult()
  if(result.claims.admin === true) claimAdmins.add(user)
  else claimAdmins.delete(user)
  return isAdminUser(user)
}

export function isAdminUser(user) {
  return Boolean(
    claimAdmins.has(user) || (user?.email && user.email.toLowerCase() === ADMIN_EMAIL.toLowerCase()),
  )
}
