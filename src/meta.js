// Link preview (title, image, summary, tags) comes from your own Google Apps
// Script web app, because browsers can't fetch other sites directly (CORS).

export function extractUrl(text = '') {
  const m = text.match(/https?:\/\/[^\s<>"']+/i)
  return m ? m[0].replace(/[),.;!?]+$/, '') : ''
}

export async function fetchMeta(url, endpoint, secret) {
  if (!endpoint || !url) return {}
  const u = new URL(endpoint)
  u.searchParams.set('url', url)
  if (secret) u.searchParams.set('k', secret)
  const res = await fetch(u.toString())
  if (!res.ok) throw new Error('Meta ' + res.status)
  return res.json()
}

export function domainOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' }
}
