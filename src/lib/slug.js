export function slugify(text = '') {
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export const PRODUCTION_ORIGIN = 'https://noahspets.in'

/** Production store origin. Ignores a Google URL or the unused noahspets.com host. */
export function siteOrigin() {
  const raw = String(
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_SITE_URL) ||
      PRODUCTION_ORIGIN,
  ).trim()
  try {
    const host = new URL(raw).hostname.toLowerCase()
    if (
      host === 'google.com' ||
      host.endsWith('.google.com') ||
      host === 'noahspets.com' ||
      host.endsWith('.noahspets.com')
    ) {
      return PRODUCTION_ORIGIN
    }
    return new URL(raw).origin
  } catch {
    return PRODUCTION_ORIGIN
  }
}

export function absoluteUrl(path = '/') {
  const base = siteOrigin()
  const normalized = path.startsWith('/') ? path : `/${path}`
  return `${base}${normalized}`
}
