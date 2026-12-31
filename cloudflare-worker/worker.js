/**
 * Linkbox Cloudflare Worker — Encrypted Yjs Sync (KV) + Link Metadata (+ optional AI summary)
 *
 * Bindings & Environment Variables:
 *   LINKBOX_KV     — Cloudflare KV Namespace binding (required for /sync)
 *   API_SECRET     — Shared secret for Authorization: Bearer <API_SECRET> (strongly recommended)
 *   ALLOWED_ORIGIN — Optional CORS origin (defaults to '*')
 *   AI_API_URL     — Optional OpenAI-compatible endpoint (e.g. https://api.openai.com/v1 or full /chat/completions URL)
 *   AI_API_KEY     — Optional API key for AI_API_URL
 *   AI_MODEL       — Optional model name (defaults to 'gpt-4o-mini')
 */

const VALID_KEY_RE = /^lb-[a-zA-Z0-9._-]+\.bin$/

export default {
  async fetch(request, env) {
    const cors = buildCorsHeaders(request, env)
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors })
    }

    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, '') || '/'

    if (path === '/' && request.method === 'GET') {
      return json({ ok: true, service: 'linkbox-worker' }, 200, cors)
    }

    if (!isAuthorized(request, url, env)) {
      return json({ error: 'unauthorized' }, 401, cors)
    }

    try {
      if (path === '/sync' && request.method === 'GET') {
        return await handleSyncList(url, env, cors)
      }
      if (path.startsWith('/sync/')) {
        const name = decodeURIComponent(path.slice('/sync/'.length))
        if (!VALID_KEY_RE.test(name)) {
          return json({ error: 'invalid key name' }, 400, cors)
        }
        if (request.method === 'GET') return await handleSyncGet(name, env, cors)
        if (request.method === 'PUT') return await handleSyncPut(name, request, env, cors)
        return json({ error: 'method not allowed' }, 405, cors)
      }
      if (path === '/meta' && request.method === 'GET') {
        return await handleMeta(url, env, cors)
      }
      return json({ error: 'not found' }, 404, cors)
    } catch (err) {
      return json({ error: String(err?.message || err) }, 500, cors)
    }
  }
}

function buildCorsHeaders(request, env) {
  const allowed = (env.ALLOWED_ORIGIN || '*').trim()
  const reqOrigin = request.headers.get('Origin') || ''
  const origin = allowed === '*' ? '*' : (allowed.split(',').map(s => s.trim()).includes(reqOrigin) ? reqOrigin : allowed.split(',')[0].trim())
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400'
  }
}

function json(data, status = 200, cors = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors }
  })
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function isAuthorized(request, url, env) {
  const secret = (env.API_SECRET || env.SECRET || '').trim()
  if (!secret) return true
  const auth = request.headers.get('Authorization') || ''
  if (auth.startsWith('Bearer ') && safeEqual(auth.slice(7).trim(), secret)) return true
  const queryKey = url.searchParams.get('k') || ''
  if (queryKey && safeEqual(queryKey, secret)) return true
  return false
}

// ---------- KV Sync ----------

async function handleSyncList(url, env, cors) {
  if (!env.LINKBOX_KV) return json({ error: 'LINKBOX_KV binding is not configured' }, 500, cors)
  const prefix = url.searchParams.get('prefix') || ''
  if (!prefix.startsWith('lb-')) return json({ error: 'invalid prefix' }, 400, cors)

  const files = []
  let cursor
  do {
    const page = await env.LINKBOX_KV.list({ prefix, cursor })
    for (const key of page.keys) {
      files.push({
        id: key.name,
        name: key.name,
        modifiedTime: key.metadata?.modifiedTime || ''
      })
    }
    cursor = page.list_complete ? undefined : page.cursor
  } while (cursor)

  return json({ files }, 200, cors)
}

async function handleSyncGet(name, env, cors) {
  if (!env.LINKBOX_KV) return json({ error: 'LINKBOX_KV binding is not configured' }, 500, cors)
  const buf = await env.LINKBOX_KV.get(name, 'arrayBuffer')
  if (buf === null) return json({ error: 'not found' }, 404, cors)
  return new Response(buf, {
    status: 200,
    headers: { 'Content-Type': 'application/octet-stream', ...cors }
  })
}

async function handleSyncPut(name, request, env, cors) {
  if (!env.LINKBOX_KV) return json({ error: 'LINKBOX_KV binding is not configured' }, 500, cors)
  const buf = await request.arrayBuffer()
  const modifiedTime = new Date().toISOString()
  await env.LINKBOX_KV.put(name, buf, { metadata: { modifiedTime } })
  return json({ id: name, name, modifiedTime }, 200, cors)
}

// ---------- Link Metadata ----------

async function handleMeta(url, env, cors) {
  const target = url.searchParams.get('url') || ''
  if (!/^https?:\/\//i.test(target)) {
    return json({ error: 'invalid url' }, 400, cors)
  }

  const out = { url: target }
  try {
    const res = await fetch(target, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36',
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8'
      }
    })
    const html = (await res.text()).slice(0, 800000)

    out.title = extractMeta(html, ['og:title', 'twitter:title']) ||
      decodeHtml(((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').trim())
    out.description = extractMeta(html, ['og:description', 'twitter:description', 'description'])
    out.siteName = extractMeta(html, ['og:site_name'])
    const img = extractMeta(html, ['og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'])
    if (img) {
      try { out.image = new URL(img, target).href } catch { out.image = img }
    }

    const body = html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
    const paras = (body.match(/<p[^>]*>[\s\S]*?<\/p>/gi) || [])
      .map(p => decodeHtml(p.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()))
      .filter(p => p.length > 60)
    const text = paras.join('\n').slice(0, 6000)
    out.excerpt = text.slice(0, 400)

    if (env.AI_API_URL && env.AI_API_KEY && (text || out.description)) {
      const ai = await summarizeWithAi(env, out.title, out.description, text)
      if (ai) {
        if (ai.summary) out.summary = ai.summary
        if (Array.isArray(ai.tags)) out.tags = ai.tags
      }
    }
  } catch (err) {
    out.error = String(err?.message || err)
  }
  return json(out, 200, cors)
}

function extractMeta(html, names) {
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]*content=["']([^"']*)["']`, 'i')
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${escaped}["']`, 'i')
    const m = html.match(re1) || html.match(re2)
    if (m && m[1].trim()) return decodeHtml(m[1].trim())
  }
  return ''
}

function decodeHtml(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
}

async function summarizeWithAi(env, title, description, text) {
  const rawUrl = env.AI_API_URL.trim().replace(/\/+$/, '')
  const endpoint = rawUrl.endsWith('/chat/completions') ? rawUrl : `${rawUrl}/chat/completions`
  const model = (env.AI_MODEL || 'gpt-4o-mini').trim()
  const prompt = 'Tóm tắt trang web sau trong 2-3 câu, cùng ngôn ngữ với nội dung trang, ' +
    'và gợi ý 3-5 tag ngắn viết thường. Trả về JSON dạng {"summary": string, "tags": string[]}.\n\n' +
    `Tiêu đề: ${title || ''}\nMô tả: ${description || ''}\nNội dung:\n${text}`

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.AI_API_KEY.trim(),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content: prompt }]
      })
    })
    if (!res.ok) return null
    const data = await res.json()
    const content = data?.choices?.[0]?.message?.content || ''
    const cleaned = content.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim()
    return JSON.parse(cleaned)
  } catch {
    return null
  }
}
