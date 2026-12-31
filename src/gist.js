// GitHub Private Gist sync adapter.
// Stores each device's encrypted Yjs blob as base64 UTF-8 text inside a single
// private Gist per room: lb-<room>-<device>.bin.b64

const API = 'https://api.github.com'
const enc = new TextEncoder()

function bytesToBase64(bytes) {
  let binary = ''
  const chunk = 0x2000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function base64ToBytes(b64) {
  const binary = atob(b64.replace(/\s+/g, ''))
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

async function shortHash(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text))
  return [...new Uint8Array(digest)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('')
}

export function createGistAdapter({ token, gistId = '', room, onGistId }) {
  let currentGistId = (gistId || '').trim()
  let cachedFiles = {}
  const descTag = `linkbox-sync:${room}`

  async function api(path, opts = {}) {
    if (!token) throw new Error('Chưa nhập GitHub Personal Access Token')
    const res = await fetch(API + path, {
      ...opts,
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(opts.headers || {})
      }
    })
    if (res.status === 401 || res.status === 403) {
      throw new Error(`GitHub ${res.status}: Token không hợp lệ hoặc thiếu quyền gist`)
    }
    if (!res.ok) {
      const err = new Error(`GitHub ${res.status}: ${await res.text()}`)
      err.status = res.status
      throw err
    }
    return res.json()
  }

  async function findExistingGist(prefix) {
    for (let page = 1; page <= 5; page++) {
      const list = await api(`/gists?per_page=100&page=${page}`)
      if (!Array.isArray(list) || !list.length) break
      const match = list.find(g => {
        if (g.public) return false
        if ((g.description || '').includes(descTag)) return true
        return Object.keys(g.files || {}).some(name => name.startsWith(prefix))
      })
      if (match) return match.id
      if (list.length < 100) break
    }
    return ''
  }

  async function loadGist(prefix) {
    if (currentGistId) {
      try {
        return await api(`/gists/${encodeURIComponent(currentGistId)}`)
      } catch (e) {
        if (e.status !== 404) throw e
        currentGistId = ''
      }
    }
    const foundId = await findExistingGist(prefix)
    if (!foundId) return null
    currentGistId = foundId
    onGistId?.(foundId)
    return api(`/gists/${encodeURIComponent(foundId)}`)
  }

  async function listFiles(prefix) {
    cachedFiles = {}
    const gist = await loadGist(prefix)
    if (!gist) return []

    const entries = Object.values(gist.files || {})
    const out = []
    for (const file of entries) {
      if (!file?.filename) continue
      const isB64 = file.filename.endsWith('.bin.b64')
      const isBin = file.filename.endsWith('.bin')
      if (!file.filename.startsWith(prefix) || (!isB64 && !isBin)) continue
      cachedFiles[file.filename] = file
      const normalizedName = isB64 ? file.filename.slice(0, -4) : file.filename
      const modifiedTime = file.truncated
        ? `${gist.updated_at}:${file.size}`
        : `${file.size}:${await shortHash(file.content || '')}`
      out.push({ id: file.filename, name: normalizedName, modifiedTime })
    }
    return out
  }

  async function download(id) {
    const file = cachedFiles[id]
    if (!file) throw new Error('Không tìm thấy file trong Gist: ' + id)
    let content = file.content || ''
    if (file.truncated && file.raw_url) {
      const res = await fetch(file.raw_url, {
        headers: { Authorization: 'Bearer ' + token }
      })
      if (!res.ok) throw new Error(`GitHub raw ${res.status}`)
      content = await res.text()
    }
    return base64ToBytes(content)
  }

  async function upload(name, bytes) {
    const gistFilename = name.endsWith('.b64') ? name : `${name}.b64`
    const content = bytesToBase64(bytes)
    if (currentGistId) {
      await api(`/gists/${encodeURIComponent(currentGistId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: { [gistFilename]: { content } } })
      })
      return gistFilename
    }
    const created = await api('/gists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        description: `Linkbox encrypted sync (${descTag})`,
        public: false,
        files: { [gistFilename]: { content } }
      })
    })
    currentGistId = created.id
    onGistId?.(created.id)
    return gistFilename
  }

  return { id: 'github-gist', listFiles, download, upload }
}
