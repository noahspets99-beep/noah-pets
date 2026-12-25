import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

// Use the locally signed-in Firebase CLI session for a read-only point-in-time inventory.
const config = JSON.parse(
  await readFile(join(homedir(), '.config/configstore/firebase-tools.json')),
)
const project = JSON.parse(await readFile(new URL('../../.firebaserc', import.meta.url))).projects
  .default
const root =
  'https://firestore.googleapis.com/v1/projects/' +
  encodeURIComponent(project) +
  '/databases/(default)/documents'
const headers = {
  Authorization: 'Bearer ' + config.tokens.access_token,
  'Content-Type': 'application/json',
}
const readTime = new Date(Date.now() - 3000).toISOString()
const documents = []
async function request(url, options) {
  const response = await fetch(url, { headers, ...options })
  if (!response.ok) throw Error('Firebase read failed with HTTP ' + response.status)
  return response.json()
}
async function scan(parent) {
  let token
  do {
    const result = await request(parent + ':listCollectionIds', {
      method: 'POST',
      body: JSON.stringify({ readTime, pageToken: token, pageSize: 100 }),
    })
    for (const collection of result.collectionIds || []) {
      let cursor
      do {
        const query = new URLSearchParams({ readTime, pageSize: '300', showMissing: 'true' })
        if (cursor) query.set('pageToken', cursor)
        const page = await request(parent + '/' + encodeURIComponent(collection) + '?' + query)
        const rows = page.documents || []
        documents.push(...rows.filter((row) => row.createTime))
        for (let i = 0; i < rows.length; i += 5)
          await Promise.all(
            rows
              .slice(i, i + 5)
              .map((row) =>
                scan(
                  'https://firestore.googleapis.com/v1/' +
                    row.name.split('/').map(encodeURIComponent).join('/'),
                ),
              ),
          )
        cursor = page.nextPageToken
      } while (cursor)
    }
    token = result.nextPageToken
  } while (token)
}
await scan(root)
const location = new URL('../../migration/source-' + Date.now() + '.json', import.meta.url)
await writeFile(location, JSON.stringify({ project, readTime, documents }), { flag: 'wx' })
console.log(
  'Read-only consistent source snapshot:',
  documents.length,
  'documents.',
  location.pathname.split('/').pop(),
)
