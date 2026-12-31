// Minimal Google Drive client that runs entirely in the browser.
// Uses Google Identity Services (token model) + Drive REST v3, appDataFolder only.

const SCOPE = 'https://www.googleapis.com/auth/drive.appdata'
const TOKEN_KEY = 'lb-gtoken'
let tokenClient = null
let gisLoading = null

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve()
  if (gisLoading) return gisLoading
  gisLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script')
    s.src = 'https://accounts.google.com/gsi/client'
    s.async = true
    s.onload = resolve
    s.onerror = () => reject(new Error('Không tải được Google Identity Services'))
    document.head.appendChild(s)
  })
  return gisLoading
}

function cachedToken() {
  try {
    const t = JSON.parse(localStorage.getItem(TOKEN_KEY) || 'null')
    if (t && t.expiresAt > Date.now() + 60_000) return t.value
  } catch {}
  return null
}

export function hasValidToken() {
  return !!cachedToken()
}

export function signOut() {
  const t = cachedToken()
  localStorage.removeItem(TOKEN_KEY)
  if (t && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(t, () => {})
}

// interactive=true must be called from a user gesture (button click),
// otherwise the browser blocks the Google popup.
export async function getToken(clientId, interactive = false) {
  const cached = cachedToken()
  if (cached) return cached
  if (!interactive) throw new Error('NEED_LOGIN')
  await loadGis()
  return new Promise((resolve, reject) => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: resp => {
        if (resp.error) return reject(new Error(resp.error))
        localStorage.setItem(TOKEN_KEY, JSON.stringify({
          value: resp.access_token,
          expiresAt: Date.now() + Number(resp.expires_in) * 1000
        }))
        resolve(resp.access_token)
      },
      error_callback: err => reject(new Error(err?.type || 'popup_failed'))
    })
    tokenClient.requestAccessToken({ prompt: '' })
  })
}

async function api(path, opts = {}) {
  const token = cachedToken()
  if (!token) throw new Error('NEED_LOGIN')
  const res = await fetch('https://www.googleapis.com' + path, {
    ...opts,
    headers: { Authorization: 'Bearer ' + token, ...(opts.headers || {}) }
  })
  if (res.status === 401) {
    localStorage.removeItem(TOKEN_KEY)
    throw new Error('NEED_LOGIN')
  }
  if (!res.ok) throw new Error(`Drive ${res.status}: ${await res.text()}`)
  return res
}

export async function listFiles(prefix) {
  const q = encodeURIComponent(`name contains '${prefix}' and trashed = false`)
  const fields = encodeURIComponent('files(id,name,modifiedTime)')
  const res = await api(`/drive/v3/files?spaces=appDataFolder&q=${q}&fields=${fields}&pageSize=1000`)
  const { files } = await res.json()
  return files.filter(f => f.name.startsWith(prefix))
}

export async function download(id) {
  const res = await api(`/drive/v3/files/${id}?alt=media`)
  return new Uint8Array(await res.arrayBuffer())
}

export async function upload(name, bytes, existingId) {
  if (existingId) {
    await api(`/upload/drive/v3/files/${existingId}?uploadType=media`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: bytes
    })
    return existingId
  }
  const boundary = 'lb' + Math.random().toString(36).slice(2)
  const meta = { name, parents: ['appDataFolder'] }
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
    `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    bytes,
    `\r\n--${boundary}--`
  ])
  const res = await api('/upload/drive/v3/files?uploadType=multipart&fields=id', {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body
  })
  return (await res.json()).id
}

export function createDriveAdapter() {
  return { id: 'google-drive', listFiles, download, upload }
}
