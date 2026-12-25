import { requireAdmin } from './adminAuth.js'
import { getDb } from './database.js'

export function registerFirestoreExportRoutes(app) {
  const route = (path, handler) =>
    app.get(path, async (req, res) => {
      try {
        await requireAdmin(req)
        res.set('Cache-Control', 'private, no-store').json(await handler(req))
      } catch (error) {
        res
          .status(error.status || 500)
          .json({
            error: error.code || 'export_failed',
            message: error.expose ? error.message : 'Export unavailable.',
          })
      }
    })
  route('/api/admin/export/collections', async () => {
    const { rows } = await getDb().query(
      'select collection,count(*)::integer as count from public.noah_records group by collection order by collection',
    )
    return {
      ok: true,
      mode: 'admin-sdk',
      collections: rows.map(({ collection, count }) => ({
        key: collection,
        path: collection,
        displayPath: collection,
        collectionId: collection,
        type: 'collection',
        depth: 0,
        concretePaths: [collection],
        documentCount: count,
        accessible: true,
      })),
    }
  })
  route('/api/admin/export/documents', async (req) => {
    const name = String(req.query.collectionPath || '')
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 250))
    const { rows } = await getDb().query(
      `select r.id,r.data || case when a.token_hash is null then '{}'::jsonb else jsonb_build_object('accessTokenHash',a.token_hash) end as data
      from public.noah_records r left join noah_private.order_access a on r.collection='orders' and r.id=a.id
      where r.collection=$1 and r.id>$2 order by r.id limit $3`,
      [name, String(req.query.cursor || ''), limit + 1],
    )
    const documents = rows.slice(0, limit).map((row) => ({ ...row, path: name + '/' + row.id }))
    return {
      ok: true,
      documents,
      hasMore: rows.length > limit,
      nextCursor: rows.length > limit ? documents.at(-1).id : null,
    }
  })
}
