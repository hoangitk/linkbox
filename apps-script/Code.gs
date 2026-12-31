/**
 * Linkbox metadata service — deploy as a Google Apps Script Web App.
 * GET ?url=<link>[&k=<secret>]  ->  { title, description, image, siteName, excerpt, summary?, tags? }
 *
 * Script properties (Project Settings > Script properties), all optional:
 *   SECRET          — if set, requests must pass &k=<SECRET>
 *   GEMINI_API_KEY  — enables AI summary + tag suggestions
 *   GEMINI_MODEL    — defaults to gemini-2.5-flash (change if Google retires it)
 */
function doGet(e) {
  var props = PropertiesService.getScriptProperties();
  var out = {};
  try {
    var secret = props.getProperty('SECRET');
    if (secret && e.parameter.k !== secret) throw new Error('unauthorized');
    var url = e.parameter.url;
    if (!/^https?:\/\//i.test(url || '')) throw new Error('invalid url');
    out.url = url;

    var res = UrlFetchApp.fetch(url, {
      muteHttpExceptions: true,
      followRedirects: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36' }
    });
    var html = res.getContentText().slice(0, 800000);

    out.title = meta_(html, ['og:title', 'twitter:title']) || decode_(((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').trim());
    out.description = meta_(html, ['og:description', 'twitter:description', 'description']);
    out.siteName = meta_(html, ['og:site_name']);
    var img = meta_(html, ['og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']);
    if (img) out.image = absolutize_(img, url);

    var body = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
    var paras = (body.match(/<p[^>]*>[\s\S]*?<\/p>/gi) || [])
      .map(function (p) { return decode_(p.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()); })
      .filter(function (p) { return p.length > 60; });
    var text = paras.join('\n').slice(0, 6000);
    out.excerpt = text.slice(0, 400);

    var apiKey = props.getProperty('GEMINI_API_KEY');
    if (apiKey && (text || out.description)) {
      var ai = gemini_(apiKey, props.getProperty('GEMINI_MODEL') || 'gemini-2.5-flash', out.title, out.description, text);
      if (ai) { out.summary = ai.summary; out.tags = ai.tags; }
    }
  } catch (err) {
    out.error = String(err.message || err);
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function meta_(html, names) {
  for (var i = 0; i < names.length; i++) {
    var n = names[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    var re1 = new RegExp('<meta[^>]+(?:property|name)=["\']' + n + '["\'][^>]*content=["\']([^"\']*)["\']', 'i');
    var re2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + n + '["\']', 'i');
    var m = html.match(re1) || html.match(re2);
    if (m && m[1].trim()) return decode_(m[1].trim());
  }
  return '';
}

function absolutize_(src, base) {
  if (/^https?:\/\//i.test(src)) return src;
  var origin = base.match(/^https?:\/\/[^\/]+/i)[0];
  if (src.indexOf('//') === 0) return base.split(':')[0] + ':' + src;
  if (src.charAt(0) === '/') return origin + src;
  return base.replace(/[^\/]*$/, '') + src;
}

function decode_(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(+d); })
    .replace(/&#x([0-9a-f]+);/gi, function (_, h) { return String.fromCharCode(parseInt(h, 16)); });
}

function gemini_(apiKey, model, title, description, text) {
  var prompt = 'Tóm tắt trang web sau trong 2-3 câu, cùng ngôn ngữ với nội dung trang, ' +
    'và gợi ý 3-5 tag ngắn viết thường. Trả về JSON dạng {"summary": string, "tags": string[]}.\n\n' +
    'Tiêu đề: ' + (title || '') + '\nMô tả: ' + (description || '') + '\nNội dung:\n' + text;
  var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent?key=' + apiKey, {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    payload: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.3 }
    })
  });
  if (res.getResponseCode() !== 200) return null;
  try {
    var data = JSON.parse(res.getContentText());
    return JSON.parse(data.candidates[0].content.parts[0].text);
  } catch (e) { return null; }
}
