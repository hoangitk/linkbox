// Pluggable link metadata providers:
//   - 'microlink'         : https://api.microlink.io (zero-config)
//   - 'cloudflare-worker' : <workerUrl>/meta?url=... (reuses sync worker URL/secret when configured)
//   - 'apps-script'       : Google Apps Script Web App (?url=...&k=...)
//   - 'none'              : disabled

export function extractUrl(text = '') {
  const m = text.match(/https?:\/\/[^\s<>"']+/i)
  return m ? m[0].replace(/[),.;!?]+$/, '') : ''
}

export function resolveMetaWorker(settings = {}) {
  const reuseSync = settings.syncProvider === 'cloudflare-worker'
  const rawUrl = reuseSync ? settings.workerUrl : (settings.metaWorkerUrl || settings.workerUrl)
  const rawSecret = reuseSync ? settings.workerSecret : (settings.metaWorkerSecret || settings.workerSecret)
  const url = (rawUrl || '').trim().replace(/\/+$/, '')
  const secret = (rawSecret || '').trim()
  return { url, secret, reused: reuseSync }
}

export function canFetchMeta(settings = {}) {
  const provider = settings.metaProvider || (settings.metaEndpoint ? 'apps-script' : 'none')
  if (provider === 'microlink') return true
  if (provider === 'cloudflare-worker') return !!resolveMetaWorker(settings).url
  if (provider === 'apps-script') return !!(settings.metaEndpoint || '').trim()
  return false
}

export async function fetchMeta(url, settings = {}) {
  if (!url) return {}
  const provider = settings.metaProvider || (settings.metaEndpoint ? 'apps-script' : 'none')

  if (provider === 'none') return {}

  if (provider === 'microlink') {
    const res = await fetch(`https://api.microlink.io/?url=${encodeURIComponent(url)}`)
    if (!res.ok) throw new Error('Microlink ' + res.status)
    const json = await res.json()
    if (json.status === 'fail' || !json.data) {
      return { error: json.message || 'Microlink không lấy được thông tin trang' }
    }
    const d = json.data
    return {
      title: d.title || '',
      description: d.description || '',
      image: d.image?.url || d.logo?.url || '',
      siteName: d.publisher || ''
    }
  }

  if (provider === 'cloudflare-worker') {
    const { url: base, secret } = resolveMetaWorker(settings)
    if (!base) return {}
    const headers = {}
    if (secret) headers.Authorization = 'Bearer ' + secret
    const res = await fetch(`${base}/meta?url=${encodeURIComponent(url)}`, { headers })
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Worker ${res.status}: Sai secret`)
    }
    if (!res.ok) throw new Error('Worker Meta ' + res.status)
    return res.json()
  }

  if (provider === 'apps-script') {
    const endpoint = (settings.metaEndpoint || '').trim()
    if (!endpoint) return {}
    const u = new URL(endpoint)
    u.searchParams.set('url', url)
    if (settings.metaSecret) u.searchParams.set('k', settings.metaSecret)
    const res = await fetch(u.toString())
    if (!res.ok) throw new Error('Meta ' + res.status)
    return res.json()
  }

  return {}
}

export function domainOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' }
}
