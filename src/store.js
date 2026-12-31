import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import { encrypt, decrypt } from './crypto.js'
import { listFiles, download, upload } from './drive.js'

// Local-first store: a Yjs document persisted in IndexedDB.
// Each bookmark is a plain object in a Y.Map keyed by id; concurrent edits to
// the same bookmark resolve last-writer-wins, adds/deletes merge cleanly.
export function openStore(room) {
  const doc = new Y.Doc()
  const persistence = new IndexeddbPersistence('linkbox-' + room, doc)
  const map = doc.getMap('bookmarks')
  const dirtyKey = 'lb-dirty-' + room
  doc.on('update', (_u, origin) => {
    if (origin !== 'remote' && origin !== persistence) localStorage.setItem(dirtyKey, '1')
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

// Sync model: every device owns one file in Drive appData:
//   lb-<room>-<device>.bin = AES-GCM(full Yjs state of that device)
// Sync = download other devices' files that changed, merge them (CRDT merge is
// idempotent), then upload our own state if we have local changes.
export async function syncNow({ doc, key, room }) {
  const prefix = `lb-${room}-`
  const ownName = `${prefix}${deviceId()}.bin`
  const seenKey = 'lb-seen-' + room
  const dirtyKey = 'lb-dirty-' + room
  const seen = JSON.parse(localStorage.getItem(seenKey) || '{}')

  const files = (await listFiles(prefix)).filter(f => f.name.endsWith('.bin'))
  let pulled = 0
  for (const f of files) {
    if (f.name === ownName || seen[f.id] === f.modifiedTime) continue
    try {
      const plain = await decrypt(key, await download(f.id))
      Y.applyUpdate(doc, plain, 'remote')
      seen[f.id] = f.modifiedTime
      pulled++
    } catch (e) {
      console.warn('Bỏ qua file không giải mã được', f.name, e)
    }
  }
  localStorage.setItem(seenKey, JSON.stringify(seen))

  const own = files.find(f => f.name === ownName)
  let pushed = false
  if (!own || localStorage.getItem(dirtyKey)) {
    const ct = await encrypt(key, Y.encodeStateAsUpdate(doc))
    await upload(ownName, ct, own?.id)
    localStorage.removeItem(dirtyKey)
    pushed = true
  }
  return { pulled, pushed, devices: files.length }
}
