// Everything stored on Google Drive is encrypted with a key derived from the
// shared code. Google (or anyone reading the Drive files) sees only ciphertext.

const enc = new TextEncoder()

export async function deriveKey(code) {
  const base = await crypto.subtle.importKey('raw', enc.encode(code.trim()), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('linkbox-v1-salt'), iterations: 310000, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

// Public, non-secret identifier for a shared code. Used in file names so that
// several codes (e.g. "personal" and "work") never mix their data.
export async function roomId(code) {
  const hash = await crypto.subtle.digest('SHA-256', enc.encode('linkbox-room:' + code.trim()))
  return [...new Uint8Array(hash)].slice(0, 8).map(b => b.toString(16).padStart(2, '0')).join('')
}

export async function encrypt(key, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data))
  const out = new Uint8Array(iv.length + ct.length)
  out.set(iv, 0)
  out.set(ct, iv.length)
  return out
}

export async function decrypt(key, buf) {
  const iv = buf.slice(0, 12)
  const ct = buf.slice(12)
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct))
}
