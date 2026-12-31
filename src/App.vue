<script setup>
import { ref, computed, onMounted, shallowRef, reactive } from 'vue'
import { deriveKey, roomId } from './crypto.js'
import { openStore, syncNow } from './store.js'
import { getToken, hasValidToken, signOut, createDriveAdapter } from './drive.js'
import { createGistAdapter } from './gist.js'
import { createWorkerAdapter } from './workerSync.js'
import { extractUrl, fetchMeta, canFetchMeta, domainOf } from './meta.js'

const S = 'lb-settings'

function loadSettings() {
  const raw = JSON.parse(localStorage.getItem(S) || '{}')
  if (raw.code) {
    if (!raw.syncProvider) raw.syncProvider = raw.clientId ? 'google-drive' : 'none'
    if (!raw.metaProvider) raw.metaProvider = raw.metaEndpoint ? 'apps-script' : 'none'
  }
  return raw
}

const settings = reactive(loadSettings())
const saveSettings = () => localStorage.setItem(S, JSON.stringify(settings))

const SYNC_LABELS = {
  'github-gist': 'GitHub Gist',
  'cloudflare-worker': 'Cloudflare Worker',
  'google-drive': 'Google Drive',
  none: 'Chỉ trên máy'
}

const view = ref(settings.code ? 'loading' : 'setup')
const setupForm = reactive({
  code: '',
  syncProvider: settings.syncProvider || 'github-gist',
  metaProvider: settings.metaProvider || 'microlink',
  // GitHub Gist
  githubToken: settings.githubToken || '',
  gistId: settings.gistId || '',
  // Cloudflare Worker
  workerUrl: settings.workerUrl || '',
  workerSecret: settings.workerSecret || '',
  metaWorkerUrl: settings.metaWorkerUrl || '',
  metaWorkerSecret: settings.metaWorkerSecret || '',
  // Google Drive + Apps Script
  clientId: settings.clientId || '',
  metaEndpoint: settings.metaEndpoint || '',
  metaSecret: settings.metaSecret || ''
})

let store = null
let key = null
let room = ''
const items = shallowRef([])
const query = ref('')
const activeTag = ref('')
const status = ref('')
const syncing = ref(false)
const loggedIn = ref(hasValidToken())

const editing = ref(null) // bookmark object being edited, or null
const fetchingMeta = ref(false)

const metaEnabled = computed(() => canFetchMeta(settings))

// ---------- init ----------
async function start() {
  key = await deriveKey(settings.code)
  room = await roomId(settings.code)
  store = openStore(room)
  await store.ready
  const refresh = () => {
    items.value = [...store.map.values()].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
  }
  store.map.observe(refresh)
  refresh()
  view.value = 'list'
  handleShareParams()
  trySync(false)
}

onMounted(() => {
  if (settings.code) start()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && store) trySync(false)
  })
})

function collectProviderSettings() {
  return {
    syncProvider: setupForm.syncProvider,
    metaProvider: setupForm.metaProvider,
    githubToken: setupForm.githubToken.trim(),
    gistId: setupForm.gistId.trim(),
    workerUrl: setupForm.workerUrl.trim().replace(/\/+$/, ''),
    workerSecret: setupForm.workerSecret.trim(),
    metaWorkerUrl: setupForm.metaWorkerUrl.trim().replace(/\/+$/, ''),
    metaWorkerSecret: setupForm.metaWorkerSecret.trim(),
    clientId: setupForm.clientId.trim(),
    metaEndpoint: setupForm.metaEndpoint.trim(),
    metaSecret: setupForm.metaSecret.trim()
  }
}

async function finishSetup() {
  if (setupForm.code.trim().length < 8) {
    alert('Shared-code nên dài ít nhất 8 ký tự (càng dài càng an toàn).')
    return
  }
  Object.assign(settings, { code: setupForm.code.trim() }, collectProviderSettings())
  saveSettings()
  view.value = 'loading'
  await start()
}

function openSettings() {
  Object.assign(setupForm, {
    code: '',
    syncProvider: settings.syncProvider || 'none',
    metaProvider: settings.metaProvider || 'none',
    githubToken: settings.githubToken || '',
    gistId: settings.gistId || '',
    workerUrl: settings.workerUrl || '',
    workerSecret: settings.workerSecret || '',
    metaWorkerUrl: settings.metaWorkerUrl || '',
    metaWorkerSecret: settings.metaWorkerSecret || '',
    clientId: settings.clientId || '',
    metaEndpoint: settings.metaEndpoint || '',
    metaSecret: settings.metaSecret || ''
  })
  view.value = 'settings'
}

function saveOtherSettings() {
  Object.assign(settings, collectProviderSettings())
  saveSettings()
  view.value = 'list'
  trySync(false)
}

function resetDevice() {
  if (!confirm('Xóa shared-code và cài đặt trên máy này? Dữ liệu đã đồng bộ vẫn còn.')) return
  signOut()
  localStorage.removeItem(S)
  location.reload()
}

// ---------- sync ----------
function buildSyncAdapter() {
  const provider = settings.syncProvider || 'none'
  if (provider === 'google-drive') {
    return createDriveAdapter()
  }
  if (provider === 'github-gist') {
    return createGistAdapter({
      token: settings.githubToken,
      gistId: settings.gistId,
      room,
      onGistId: id => {
        settings.gistId = id
        saveSettings()
      }
    })
  }
  if (provider === 'cloudflare-worker') {
    return createWorkerAdapter({
      url: settings.workerUrl,
      secret: settings.workerSecret
    })
  }
  return null
}

async function trySync(interactive) {
  const provider = settings.syncProvider || 'none'
  if (provider === 'none') {
    status.value = 'Chỉ lưu trên máy (không đồng bộ)'
    return
  }
  if (provider === 'google-drive' && !settings.clientId) {
    status.value = 'Chưa nhập Google Client ID (vào Cài đặt)'
    return
  }
  if (provider === 'github-gist' && !settings.githubToken) {
    status.value = 'Chưa nhập GitHub Token (vào Cài đặt)'
    return
  }
  if (provider === 'cloudflare-worker' && !settings.workerUrl) {
    status.value = 'Chưa nhập Cloudflare Worker URL (vào Cài đặt)'
    return
  }
  if (syncing.value) return

  try {
    if (provider === 'google-drive') {
      if (interactive) await getToken(settings.clientId, true)
      if (!hasValidToken()) {
        loggedIn.value = false
        status.value = 'Cần kết nối Google để đồng bộ'
        return
      }
      loggedIn.value = true
    }
    syncing.value = true
    status.value = `Đang đồng bộ (${SYNC_LABELS[provider] || provider})…`
    const adapter = buildSyncAdapter()
    const r = await syncNow({ doc: store.doc, key, room, adapter })
    status.value = `Đã đồng bộ ${new Date().toLocaleTimeString('vi-VN')} · ${r.devices} thiết bị (${SYNC_LABELS[provider] || provider})`
  } catch (e) {
    if (e.message === 'NEED_LOGIN') {
      loggedIn.value = false
      status.value = 'Phiên Google hết hạn — bấm Kết nối'
    } else {
      status.value = 'Lỗi đồng bộ: ' + e.message
    }
  } finally {
    syncing.value = false
  }
}

// ---------- share target ----------
function handleShareParams() {
  const p = new URLSearchParams(location.search)
  const sharedUrl = p.get('url') || extractUrl(p.get('text') || '') || extractUrl(p.get('title') || '')
  if (!sharedUrl && !p.get('text')) return
  history.replaceState(null, '', location.pathname)
  const existing = items.value.find(b => b.url === sharedUrl)
  if (existing) { editBookmark(existing); return }
  const text = (p.get('text') || '').replace(sharedUrl, '').trim()
  editing.value = blank({ url: sharedUrl, title: p.get('title') || '', note: text })
  autoMeta()
}

// ---------- bookmarks ----------
function blank(over = {}) {
  return { id: '', url: '', title: '', description: '', image: '', tags: '', note: '', ...over }
}

function newBookmark() {
  editing.value = blank()
}

function editBookmark(b) {
  editing.value = { ...b, tags: (b.tags || []).join(', ') }
}

async function autoMeta() {
  const e = editing.value
  if (!e?.url || !canFetchMeta(settings)) return
  fetchingMeta.value = true
  try {
    const m = await fetchMeta(e.url, settings)
    if (editing.value !== e) return
    if (!e.title && m.title) e.title = m.title
    if (!e.description) e.description = m.summary || m.description || m.excerpt || ''
    if (!e.image && m.image) e.image = m.image
    if (!e.tags && m.tags?.length) e.tags = m.tags.join(', ')
    if (m.error) status.value = 'Không lấy được thông tin trang: ' + m.error
  } catch (err) {
    status.value = 'Lỗi lấy thông tin: ' + err.message
  } finally {
    fetchingMeta.value = false
  }
}

function saveBookmark() {
  const e = editing.value
  if (!e.url.trim()) { alert('Cần có URL'); return }
  const now = Date.now()
  const id = e.id || crypto.randomUUID()
  const prev = store.map.get(id)
  store.map.set(id, {
    id,
    url: e.url.trim(),
    title: e.title.trim() || domainOf(e.url),
    description: e.description.trim(),
    image: e.image.trim(),
    note: e.note.trim(),
    tags: [...new Set(e.tags.split(',').map(t => t.trim().toLowerCase()).filter(Boolean))],
    createdAt: prev?.createdAt || now,
    updatedAt: now
  })
  editing.value = null
  trySync(false)
}

function deleteBookmark() {
  if (!confirm('Xóa bookmark này?')) return
  store.map.delete(editing.value.id)
  editing.value = null
  trySync(false)
}

// ---------- list / filter ----------
const allTags = computed(() => {
  const count = {}
  for (const b of items.value) for (const t of b.tags || []) count[t] = (count[t] || 0) + 1
  return Object.entries(count).sort((a, b) => b[1] - a[1]).map(([t]) => t)
})

const filtered = computed(() => {
  const q = query.value.trim().toLowerCase()
  return items.value.filter(b => {
    if (activeTag.value && !(b.tags || []).includes(activeTag.value)) return false
    if (!q) return true
    return [b.title, b.url, b.description, b.note, ...(b.tags || [])].join(' ').toLowerCase().includes(q)
  })
})

function exportJson() {
  const blob = new Blob([JSON.stringify(items.value, null, 2)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `linkbox-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
}

function importJson(ev) {
  const file = ev.target.files[0]
  if (!file) return
  file.text().then(t => {
    const arr = JSON.parse(t)
    store.doc.transact(() => {
      for (const b of arr) if (b.url) store.map.set(b.id || crypto.randomUUID(), { ...b, id: b.id || crypto.randomUUID() })
    })
    trySync(false)
  }).catch(e => alert('File không hợp lệ: ' + e.message))
}
</script>

<template>
  <!-- Setup -->
  <main v-if="view === 'setup'" class="wrap narrow">
    <h1>Linkbox</h1>
    <p class="muted">Nhập cùng một <b>shared-code</b> trên mọi thiết bị. Mã này vừa xác định kho dữ liệu, vừa là khóa mã hóa đầu-cuối — mất mã là không giải mã lại được dữ liệu đã đồng bộ.</p>
    <label>Shared-code<input v-model="setupForm.code" type="password" autocomplete="off" placeholder="ví dụ: một câu dài dễ nhớ" /></label>

    <div class="section-title">Đồng bộ dữ liệu</div>
    <label>Nhà cung cấp đồng bộ
      <select v-model="setupForm.syncProvider">
        <option value="github-gist">GitHub Gist (Private)</option>
        <option value="cloudflare-worker">Cloudflare Worker + KV</option>
        <option value="google-drive">Google Drive (appData)</option>
        <option value="none">Không đồng bộ (chỉ lưu trên máy)</option>
      </select>
    </label>

    <template v-if="setupForm.syncProvider === 'github-gist'">
      <label>GitHub Personal Access Token (quyền gist)<input v-model="setupForm.githubToken" type="password" autocomplete="off" placeholder="ghp_… hoặc github_pat_…" /></label>
      <label>Gist ID (tùy chọn)<input v-model="setupForm.gistId" placeholder="Để trống để tự tìm hoặc tạo Gist riêng tư mới" /></label>
    </template>

    <template v-else-if="setupForm.syncProvider === 'cloudflare-worker'">
      <label>Cloudflare Worker URL<input v-model="setupForm.workerUrl" type="url" placeholder="https://linkbox-worker.<subdomain>.workers.dev" /></label>
      <label>Worker Secret<input v-model="setupForm.workerSecret" type="password" autocomplete="off" placeholder="API_SECRET đã cấu hình trên Worker" /></label>
    </template>

    <template v-else-if="setupForm.syncProvider === 'google-drive'">
      <label>Google OAuth Client ID<input v-model="setupForm.clientId" placeholder="xxxx.apps.googleusercontent.com" /></label>
    </template>

    <div class="section-title">Lấy thông tin trang (Metadata)</div>
    <label>Nguồn metadata
      <select v-model="setupForm.metaProvider">
        <option value="microlink">Microlink API (miễn phí, không cần cấu hình)</option>
        <option value="cloudflare-worker">Cloudflare Worker (/meta)</option>
        <option value="apps-script">Google Apps Script</option>
        <option value="none">Tắt</option>
      </select>
    </label>

    <p v-if="setupForm.metaProvider === 'microlink'" class="hint">Tự động lấy tiêu đề, mô tả, ảnh qua api.microlink.io (bản miễn phí ~50 lượt/ngày).</p>

    <template v-else-if="setupForm.metaProvider === 'cloudflare-worker'">
      <p v-if="setupForm.syncProvider === 'cloudflare-worker'" class="hint">Tự động dùng chung Worker URL và Secret đã nhập ở phần Đồng bộ.</p>
      <template v-else>
        <label>Cloudflare Worker URL<input v-model="setupForm.metaWorkerUrl" type="url" placeholder="https://linkbox-worker.<subdomain>.workers.dev" /></label>
        <label>Worker Secret (tùy chọn)<input v-model="setupForm.metaWorkerSecret" type="password" autocomplete="off" /></label>
      </template>
    </template>

    <template v-else-if="setupForm.metaProvider === 'apps-script'">
      <label>Apps Script URL<input v-model="setupForm.metaEndpoint" placeholder="https://script.google.com/macros/s/…/exec" /></label>
      <label>Apps Script secret (tùy chọn)<input v-model="setupForm.metaSecret" type="password" autocomplete="off" /></label>
    </template>

    <button class="primary" @click="finishSetup">Bắt đầu</button>
  </main>

  <main v-else-if="view === 'loading'" class="wrap"><p class="muted">Đang mở…</p></main>

  <!-- Settings -->
  <main v-else-if="view === 'settings'" class="wrap narrow">
    <h2>Cài đặt</h2>

    <div class="section-title">Đồng bộ dữ liệu</div>
    <label>Nhà cung cấp đồng bộ
      <select v-model="setupForm.syncProvider">
        <option value="github-gist">GitHub Gist (Private)</option>
        <option value="cloudflare-worker">Cloudflare Worker + KV</option>
        <option value="google-drive">Google Drive (appData)</option>
        <option value="none">Không đồng bộ (chỉ lưu trên máy)</option>
      </select>
    </label>

    <template v-if="setupForm.syncProvider === 'github-gist'">
      <label>GitHub Personal Access Token (quyền gist)<input v-model="setupForm.githubToken" type="password" autocomplete="off" placeholder="ghp_… hoặc github_pat_…" /></label>
      <label>Gist ID (tự lưu sau lần đồng bộ đầu)<input v-model="setupForm.gistId" placeholder="Để trống để tự tìm hoặc tạo mới" /></label>
    </template>

    <template v-else-if="setupForm.syncProvider === 'cloudflare-worker'">
      <label>Cloudflare Worker URL<input v-model="setupForm.workerUrl" type="url" placeholder="https://linkbox-worker.<subdomain>.workers.dev" /></label>
      <label>Worker Secret<input v-model="setupForm.workerSecret" type="password" autocomplete="off" /></label>
    </template>

    <template v-else-if="setupForm.syncProvider === 'google-drive'">
      <label>Google OAuth Client ID<input v-model="setupForm.clientId" /></label>
    </template>

    <div class="section-title">Lấy thông tin trang (Metadata)</div>
    <label>Nguồn metadata
      <select v-model="setupForm.metaProvider">
        <option value="microlink">Microlink API (miễn phí, không cần cấu hình)</option>
        <option value="cloudflare-worker">Cloudflare Worker (/meta)</option>
        <option value="apps-script">Google Apps Script</option>
        <option value="none">Tắt</option>
      </select>
    </label>

    <p v-if="setupForm.metaProvider === 'microlink'" class="hint">Tự động lấy tiêu đề, mô tả, ảnh qua api.microlink.io (bản miễn phí ~50 lượt/ngày).</p>

    <template v-else-if="setupForm.metaProvider === 'cloudflare-worker'">
      <p v-if="setupForm.syncProvider === 'cloudflare-worker'" class="hint">Tự động dùng chung Worker URL và Secret ở phần Đồng bộ.</p>
      <template v-else>
        <label>Cloudflare Worker URL<input v-model="setupForm.metaWorkerUrl" type="url" placeholder="https://linkbox-worker.<subdomain>.workers.dev" /></label>
        <label>Worker Secret (tùy chọn)<input v-model="setupForm.metaWorkerSecret" type="password" autocomplete="off" /></label>
      </template>
    </template>

    <template v-else-if="setupForm.metaProvider === 'apps-script'">
      <label>Apps Script URL<input v-model="setupForm.metaEndpoint" /></label>
      <label>Apps Script secret<input v-model="setupForm.metaSecret" type="password" autocomplete="off" /></label>
    </template>

    <div class="row">
      <button class="primary" @click="saveOtherSettings">Lưu</button>
      <button @click="view = 'list'">Hủy</button>
    </div>
    <hr />
    <div class="row">
      <button @click="exportJson">Xuất JSON</button>
      <label class="btn">Nhập JSON<input type="file" accept="application/json" hidden @change="importJson" /></label>
    </div>
    <div class="row">
      <button v-if="loggedIn" @click="signOut(); loggedIn = false">Đăng xuất Google</button>
      <button class="danger" @click="resetDevice">Quên shared-code trên máy này</button>
    </div>
  </main>

  <!-- List -->
  <main v-else class="wrap">
    <header class="top">
      <input v-model="query" class="search" type="search" placeholder="Tìm bookmark…" />
      <button class="icon" title="Cài đặt" @click="openSettings">⚙</button>
    </header>

    <div class="syncbar">
      <span class="muted small">{{ status }}</span>
      <button v-if="settings.syncProvider === 'google-drive' && !loggedIn" class="small" @click="trySync(true)">Kết nối Google</button>
      <button v-else-if="settings.syncProvider !== 'none'" class="small" :disabled="syncing" @click="trySync(false)">↻</button>
    </div>

    <nav v-if="allTags.length" class="tags">
      <button :class="{ on: !activeTag }" @click="activeTag = ''">Tất cả</button>
      <button v-for="t in allTags" :key="t" :class="{ on: activeTag === t }" @click="activeTag = activeTag === t ? '' : t">#{{ t }}</button>
    </nav>

    <p v-if="!filtered.length" class="muted empty">Chưa có bookmark. Chia sẻ một link vào Linkbox hoặc bấm +.</p>

    <article v-for="b in filtered" :key="b.id" class="card">
      <a :href="b.url" target="_blank" rel="noopener" class="cardlink">
        <img v-if="b.image" :src="b.image" loading="lazy" referrerpolicy="no-referrer" @error="$event.target.style.display = 'none'" />
        <div class="body">
          <h3>{{ b.title }}</h3>
          <div class="muted small">{{ domainOf(b.url) }}</div>
          <p v-if="b.description" class="desc">{{ b.description }}</p>
        </div>
      </a>
      <footer>
        <span v-for="t in b.tags" :key="t" class="tag" @click="activeTag = t">#{{ t }}</span>
        <button class="small ghost" @click="editBookmark(b)">Sửa</button>
      </footer>
    </article>

    <button class="fab" @click="newBookmark">+</button>
  </main>

  <!-- Editor sheet -->
  <div v-if="editing" class="sheet-bg" @click.self="editing = null">
    <section class="sheet">
      <h2>{{ editing.id ? 'Sửa bookmark' : 'Thêm bookmark' }}</h2>
      <label>URL<input v-model="editing.url" type="url" @change="autoMeta" /></label>
      <div class="row">
        <button class="small" :disabled="fetchingMeta || !metaEnabled" @click="autoMeta">
          {{ fetchingMeta ? 'Đang lấy…' : 'Lấy tiêu đề, ảnh, tóm tắt' }}
        </button>
      </div>
      <img v-if="editing.image" :src="editing.image" class="preview" referrerpolicy="no-referrer" />
      <label>Tiêu đề<input v-model="editing.title" /></label>
      <label>Tóm tắt<textarea v-model="editing.description" rows="4"></textarea></label>
      <label>Tag (cách nhau bởi dấu phẩy)<input v-model="editing.tags" placeholder="vue, đọc sau" /></label>
      <label>Ghi chú<textarea v-model="editing.note" rows="2"></textarea></label>
      <label>Ảnh đại diện (URL)<input v-model="editing.image" /></label>
      <div class="row">
        <button class="primary" @click="saveBookmark">Lưu</button>
        <button @click="editing = null">Hủy</button>
        <button v-if="editing.id" class="danger" @click="deleteBookmark">Xóa</button>
      </div>
    </section>
  </div>
</template>
