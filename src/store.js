import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import { encrypt, decrypt } from './crypto.js'

// Local-first store: a Yjs document persisted in IndexedDB.
// Each bookmark is a plain object in a Y.Map keyed by id; concurrent edits to
// the same bookmark resolve last-writer-wins, adds/deletes merge cleanly.
export function openStore(room) {
  const doc = new Y.Doc()
  const persistence = new IndexeddbPersistence('linkbox-' + room, doc)
  const map = doc.getMap('bookmarks')
  const dirtyAtKey = 'lb-dirty-at-' + room
  doc.on('update', (_u, origin) => {
    if (origin !== 'remote' && origin !== persistence) {
      localStorage.setItem(dirtyAtKey, String(Date.now()))
    }
  })
  return { doc, map, ready: persistence.whenSynced }
}

export function deviceId() {
  let id = localStorage.getItem('lb-device')
  if (!id) {
    id = crypto.randomUUID().slice(0, 8)
    localStorage.setItem('lb-device', id)
  }
  return id
}

// Sync model: every device owns one encrypted blob per room:
//   lb-<room>-<device>.bin = AES-GCM(full Yjs state of that device)
// Adapter contract:
//   { id: string, listFiles(prefix), download(id), upload(name, bytes, existingId) }
// Sync = download other devices' blobs that changed, merge them (CRDT merge is
// idempotent), then upload our own state if we have unpushed local changes.
export async function syncNow({ doc, key, room, adapter }) {
  if (!adapter) throw new Error('Chưa cấu hình nhà cung cấp đồng bộ')
  const providerId = adapter.id || 'default'
  const prefix = `lb-${room}-`
  const ownName = `${prefix}${deviceId()}.bin`
  const seenKey = `lb-seen-${providerId}-${room}`
  const pushedAtKey = `lb-pushed-at-${providerId}-${room}`
  const dirtyAtKey = 'lb-dirty-at-' + room
  const legacyDirtyKey = 'lb-dirty-' + room
  const seen = JSON.parse(localStorage.getItem(seenKey) || '{}')

  const files = (await adapter.listFiles(prefix)).filter(f => f.name.endsWith('.bin'))
  let pulled = 0
  for (const f of files) {
    if (f.name === ownName || (f.modifiedTime && seen[f.id] === f.modifiedTime)) continue
    try {
      const plain = await decrypt(key, await adapter.download(f.id))
      Y.applyUpdate(doc, plain, 'remote')
      if (f.modifiedTime) seen[f.id] = f.modifiedTime
      pulled++
    } catch (e) {
      console.warn('Bỏ qua file không giải mã được', f.name, e)
    }
  }
  localStorage.setItem(seenKey, JSON.stringify(seen))

  const own = files.find(f => f.name === ownName)
  const dirtyAt = Number(localStorage.getItem(dirtyAtKey) || 0)
  const pushedAt = Number(localStorage.getItem(pushedAtKey) || 0)
  const hasLegacyDirty = !!localStorage.getItem(legacyDirtyKey)

  let pushed = false
  if (!own || dirtyAt > pushedAt || hasLegacyDirty) {
    const syncStartedAt = Date.now()
    const ct = await encrypt(key, Y.encodeStateAsUpdate(doc))
    await adapter.upload(ownName, ct, own?.id)
    localStorage.setItem(pushedAtKey, String(Math.max(syncStartedAt, dirtyAt)))
    if (hasLegacyDirty) localStorage.removeItem(legacyDirtyKey)
    pushed = true
  }
  const devices = own || !pushed ? files.length : files.length + 1
  return { pulled, pushed, devices }
}
