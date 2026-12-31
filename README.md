# Linkbox

PWA bookmark cá nhân: hiện trong menu **Chia sẻ** của Android, có ảnh đại diện, tóm tắt và tag, mã hóa đầu-cuối bằng **shared-code**. Hỗ trợ nhiều cách đồng bộ và lấy metadata (có thể chuyển đổi trong **Cài đặt** để trải nghiệm và so sánh):

1. **GitHub Gist (Private) + Microlink** — không cần server, không liên quan Google, cài đặt nhanh nhất.
2. **Cloudflare Worker + KV** — tự chủ hoàn toàn (một Worker duy nhất lo cả đồng bộ KV, lấy metadata `/meta`, và tóm tắt AI tùy chọn).
3. **Google Drive (appData) + Apps Script** — cách ban đầu, vẫn được hỗ trợ đầy đủ.

## Kiến trúc

- **Vue 3 + Vite + vite-plugin-pwa**: `manifest.share_target` (GET) đưa link được chia sẻ vào `index.html?title=&text=&url=`.
- **Yjs + y-indexeddb**: dữ liệu nằm trên máy và dùng được offline. CRDT tự gộp thay đổi giữa các máy.
- **Đồng bộ (Pluggable Adapter)**: mỗi thiết bị giữ một bản mã hóa AES-GCM trạng thái Yjs (`lb-<room>-<device>.bin`, hoặc `.bin.b64` trên Gist). Khi đồng bộ, app tải bản của các máy khác về, gộp vào, rồi tải bản của mình lên nếu có thay đổi.
- **Khóa**: sinh từ shared-code bằng PBKDF2 (310k vòng). `room` là hash của mã, nên các shared-code khác nhau không bị trộn dữ liệu.
- **Lấy metadata (Pluggable Provider)**: chọn giữa Microlink API (zero-config), Cloudflare Worker (`/meta`), Google Apps Script (`apps-script/Code.gs`), hoặc tắt.

---

## Cách 1: GitHub Gist (Private) + Microlink (nhanh nhất, không cần server)

### Bước 1: Tạo GitHub Personal Access Token (PAT)
1. Vào https://github.com/settings/tokens (Classic) hoặc https://github.com/settings/personal-access-tokens/new (Fine-grained).
   - Với **Classic token**: chọn duy nhất quyền **`gist`**.
   - Với **Fine-grained token**: ở mục *Account permissions*, bật **Gists: Read and write**.
2. Copy token (`ghp_...` hoặc `github_pat_...`).

### Bước 2: Cấu hình trong Linkbox
1. Ở màn hình Setup hoặc **Cài đặt**:
   - **Nhà cung cấp đồng bộ**: chọn **GitHub Gist (Private)**.
   - Dán **GitHub Personal Access Token**.
   - **Gist ID**: để trống — ở lần đồng bộ đầu tiên, app sẽ tự tìm Gist riêng tư của room hiện tại hoặc tự tạo mới một **Secret/Private Gist**, sau đó tự lưu và hiển thị Gist ID trong Cài đặt.
   - **Nguồn metadata**: chọn **Microlink API** (không cần cấu hình thêm; bản miễn phí giới hạn khoảng 50 lượt/ngày).
2. Trên các thiết bị khác, nhập **cùng shared-code** và **cùng GitHub Token** (hoặc cùng Gist ID) là tự đồng bộ.

---

## Cách 2: Cloudflare Worker + KV (tự chủ, 1 Worker cho cả Sync + Metadata)

Thư mục `cloudflare-worker/` chứa sẵn `worker.js` và `wrangler.toml` xử lý cả:
- `GET /sync?prefix=...`, `GET /sync/:name`, `PUT /sync/:name`: lưu blob Yjs đã mã hóa trong Cloudflare KV (`LINKBOX_KV`) kèm `modifiedTime`.
- `GET /meta?url=...`: đọc `og:title`, `og:description`, `og:image`, `og:site_name`, `<title>`, trích đoạn văn bản và (tùy chọn) tóm tắt + gợi ý tag bằng bất kỳ API nào tương thích OpenAI.

### Bước 1: Tạo KV Namespace và deploy Worker
Cần cài Node.js và có tài khoản Cloudflare miễn phí:

```bash
cd cloudflare-worker
npx wrangler login
npx wrangler kv namespace create LINKBOX_KV
```

1. Copy giá trị `id` mà lệnh trên trả về, thay vào `REPLACE_WITH_YOUR_KV_NAMESPACE_ID` trong `cloudflare-worker/wrangler.toml`.
2. Đặt secret bảo vệ Worker (bắt buộc nên đặt):

```bash
npx wrangler secret put API_SECRET
```

3. *(Tùy chọn)* Bật tóm tắt AI và gợi ý tag với bất kỳ endpoint tương thích OpenAI nào (OpenAI, OpenRouter, Groq, DeepSeek, Ollama tunnel...):
   - Mở `cloudflare-worker/wrangler.toml`, bỏ comment phần `[vars]` và điền `AI_API_URL` (vd. `https://api.openai.com/v1`), `AI_MODEL` (vd. `gpt-4o-mini`). Có thể giới hạn CORS bằng `ALLOWED_ORIGIN`.
   - Lưu API key dưới dạng secret:
     ```bash
     npx wrangler secret put AI_API_KEY
     ```
4. Deploy Worker:

```bash
npx wrangler deploy
```

Copy URL Worker sau khi deploy (dạng `https://linkbox-worker.<subdomain>.workers.dev`).

### Bước 2: Cấu hình trong Linkbox
- **Nhà cung cấp đồng bộ**: chọn **Cloudflare Worker + KV**, nhập **Worker URL** và **Worker Secret** (`API_SECRET`).
- **Nguồn metadata**: chọn **Cloudflare Worker (`/meta`)** — app tự dùng chung Worker URL và Secret đã nhập ở phần Đồng bộ.

---

## Cách 3: Google Drive (appData) + Apps Script

### 3.1. Google Cloud (OAuth Client ID)

1. Vào https://console.cloud.google.com, tạo project mới.
2. **APIs & Services --> Library**, bật **Google Drive API**.
3. **OAuth consent screen**: chọn External, để ở chế độ *Testing*, thêm email của bạn vào **Test users**. Scope cần dùng là `.../auth/drive.appdata`.
4. **Credentials --> Create credentials --> OAuth client ID --> Web application**.
   - Authorized JavaScript origins: `http://localhost:5173` và `https://<username>.github.io`
5. Copy **Client ID** lại để nhập vào Linkbox (chọn nhà cung cấp đồng bộ **Google Drive (appData)**).

> Mọi thiết bị phải đăng nhập **cùng một tài khoản Google**, vì appData là riêng của từng tài khoản.

### 3.2. Apps Script (lấy ảnh, tóm tắt): tùy chọn

1. Vào https://script.google.com, tạo project mới, dán nội dung `apps-script/Code.gs` vào.
2. **Project Settings --> Script properties**:
   - `SECRET`: một chuỗi ngẫu nhiên (nên đặt, để người khác không dùng ké quota của bạn).
   - `GEMINI_API_KEY`: lấy tại https://aistudio.google.com (tùy chọn, dùng cho tóm tắt AI và gợi ý tag).
   - `GEMINI_MODEL`: mặc định là `gemini-2.5-flash`, đổi nếu Google ngừng hỗ trợ model đó.
3. **Deploy --> New deployment --> Web app**, chọn *Execute as: Me*, *Who has access: Anyone*. Copy URL `/exec` và nhập vào Linkbox (chọn nguồn metadata **Google Apps Script**).

---

## Chạy và deploy

```bash
npm install
npm run dev          # http://localhost:5173
```

Deploy lên GitHub Pages:
1. Push lên repo `linkbox` (nhánh `main`).
2. **Settings --> Pages --> Source: GitHub Actions**. Workflow trong `.github/workflows/deploy.yml` sẽ tự build.
3. App sẽ chạy tại `https://<username>.github.io/linkbox/`.

## Cài trên Android (Galaxy S24 Ultra)

1. Mở URL bằng **Chrome**, chọn menu ⋮ --> **Thêm vào màn hình chính --> Cài đặt**. Phải cài bằng Chrome thì app mới hiện trong menu Chia sẻ.
2. Mở app, nhập **shared-code** và chọn nhà cung cấp Đồng bộ + Metadata mong muốn.
3. Nếu dùng Google Drive, bấm **Kết nối Google**; với GitHub Gist hoặc Cloudflare Worker thì app tự đồng bộ ngay.
4. Từ bất kỳ app nào, chọn Chia sẻ --> **Linkbox**. App tự lấy thông tin trang, bạn thêm tag rồi bấm Lưu.

Trên PC: mở cùng URL bằng Chrome/Edge, cài app, nhập **cùng shared-code** và cấu hình đồng bộ tương ứng.

## Lưu ý

- **Mất shared-code là không giải mã lại được dữ liệu đã đồng bộ.** Bản trên máy vẫn còn, và nên thỉnh thoảng bấm *Xuất JSON* để sao lưu.
- Shared-code và token/secret được lưu trong `localStorage` của từng máy để không phải nhập lại.
- Bạn có thể đổi giữa GitHub Gist, Cloudflare Worker và Google Drive ngay trong **Cài đặt** — dữ liệu local trên máy sẽ tự được đẩy lên provider mới khi đồng bộ.
- Token Google sống khoảng 1 giờ. Khi hết hạn, app hiện nút *Kết nối Google*, bấm một lần là xong. GitHub PAT và Cloudflare Worker secret không cần bấm đăng nhập lại.
- Đồng bộ chạy khi mở app, khi quay lại app và sau mỗi lần lưu. Không có đồng bộ nền.
- Hai máy cùng sửa **một** bookmark cùng lúc thì bản sửa sau thắng. Thêm/xóa các bookmark khác nhau thì luôn gộp đúng.
- Trên Windows/macOS không có share target. Có thể làm thêm bookmarklet: `javascript:location='https://<username>.github.io/linkbox/?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title)`.
