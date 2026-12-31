// Cloudflare Worker + KV sync adapter.
// Talks to a Linkbox Cloudflare Worker exposing:
//   GET  /sync?prefix=<prefix>  -> { files: [{ id, name, modifiedTime }] }
//   GET  /sync/<name>           -> application/octet-stream (encrypted Yjs blob)
//   PUT  /sync/<name>           -> { id, name, modifiedTime }

export function createWorkerAdapter({ url, secret = '' }) {
  const base = (url || '').trim().replace(/\/+$/, '')

  async function api(path, opts = {}) {
    if (!base) throw new Error('Chưa nhập Cloudflare Worker URL')
    const headers = { ...(opts.headers || {}) }
    if (secret) headers.Authorization = 'Bearer ' + secret
    const res = await fetch(base + path, { ...opts, headers })
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Worker ${res.status}: Sai secret hoặc thiếu quyền truy cập`)
    }
    if (!res.ok) throw new Error(`Worker ${res.status}: ${await res.text()}`)
    return res
  }

  async function listFiles(prefix) {
    const res = await api(`/sync?prefix=${encodeURIComponent(prefix)}`)
    const data = await res.json()
    return Array.isArray(data.files) ? data.files : []
  }

  async function download(id) {
    const res = await api(`/sync/${encodeURIComponent(id)}`)
    return new Uint8Array(await res.arrayBuffer())
  }

  async function upload(name, bytes) {
    const res = await api(`/sync/${encodeURIComponent(name)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: bytes
    })
    const data = await res.json()
    return data.id || name
  }

  return { id: 'cloudflare-worker', listFiles, download, upload }
}
