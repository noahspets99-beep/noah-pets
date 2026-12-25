import { useEffect, useRef, useState } from 'react'
import { browseProducts } from '../services/database'
import { adminProductToStorefront } from '../services/catalogMapper'

// A fixed page serves existing Previous/Next controls. A continuous list fetches
// another bounded page only when its sentinel approaches the viewport.
export function useProductPage({
  enabled,
  pet = '',
  category = '',
  term = '',
  sort = 'popular',
  size = 24,
  page = 1,
  continuous = false,
}) {
  const key = JSON.stringify([pet, category, term, sort, size, page])
  const [result, setResult] = useState(null)
  const [generation, refresh] = useState(0)
  const sentinel = useRef(null)
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    let observer
    let busy = false
    let offset = (page - 1) * size
    let items = []
    const load = async () => {
      if (busy || controller.signal.aborted) return
      busy = true
      try {
        const data = await browseProducts(
          { pet, category, term, sort_by: sort, page_size: size, page_start: offset },
          controller.signal,
        )
        if (controller.signal.aborted) return
        items = items.concat(data.rows.map(adminProductToStorefront))
        offset += data.rows.length
        setResult({ key, items, total: data.total })
        if (continuous && sentinel.current && offset < data.total && data.rows.length) {
          observer?.disconnect()
          observer = new IntersectionObserver(
            (entries) => {
              if (entries.some((e) => e.isIntersecting)) void load()
            },
            { rootMargin: '280px' },
          )
          observer.observe(sentinel.current)
        } else observer?.disconnect()
      } catch (error) {
        if (!controller.signal.aborted)
          setResult({
            key,
            items,
            total: items.length,
            error: error.message || 'Unable to load products.',
          })
      } finally {
        busy = false
      }
    }
    queueMicrotask(load)
    const invalidate = () => refresh((n) => n + 1)
    window.addEventListener('noah:catalog-invalidate', invalidate)
    return () => {
      controller.abort()
      observer?.disconnect()
      window.removeEventListener('noah:catalog-invalidate', invalidate)
    }
  }, [enabled, key, pet, category, term, sort, size, page, continuous, generation])
  const current = enabled && result?.key === key ? result : null
  return {
    items: current?.items || [],
    total: current?.total || 0,
    loading: enabled && !current,
    error: current?.error,
    sentinel,
  }
}
