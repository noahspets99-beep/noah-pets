import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import dotenv from 'dotenv'
import { connectPool } from '../../server/database.js'

dotenv.config({ path: '.env.local' })
const ownerPool = connectPool(process.env.DATABASE_URL)
const projectId = process.env.VITE_FIREBASE_PROJECT_ID
if (projectId !== 'noahpets') throw Error('Unexpected Firebase project')
const config = JSON.parse(
  await readFile(join(homedir(), '.config/configstore/firebase-tools.json')),
)
const credential = {
  getAccessToken: async () => ({
    access_token: config.tokens.access_token,
    expires_in: Math.max(0, Math.floor((config.tokens.expires_at - Date.now()) / 1000)),
  }),
}
const auth = getAuth(initializeApp({ projectId, credential }))
const users = []
let next
do {
  const page = await auth.listUsers(1000, next)
  users.push(...page.users)
  next = page.pageToken
} while (next)
if (users.some((user) => user.customClaims?.role && user.customClaims.role !== 'authenticated'))
  throw Error('Existing role conflict. Resolve before changing claims.')
let updated = 0
try {
  for (const user of users) {
    if (user.customClaims?.role !== 'authenticated') {
      await auth.setCustomUserClaims(user.uid, { ...user.customClaims, role: 'authenticated' })
      updated++
    }
    // Existing admin access is bound once to the UID of the configured account.
    if (
      !user.disabled &&
      user.email?.toLowerCase() ===
        (process.env.ADMIN_EMAIL || 'noahspets99@gmail.com').toLowerCase()
    ) {
      await ownerPool.query('insert into noah_private.admins values($1) on conflict do nothing', [
        user.uid,
      ])
    }
  }
  console.log('Firebase accounts scanned', users.length, 'claims updated', updated)
} finally {
  await ownerPool.end()
}
