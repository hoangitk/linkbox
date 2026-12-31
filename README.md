# Linkbox

PWA bookmark cá nhân: hiện trong menu **Chia sẻ** của Android, có ảnh đại diện, tóm tắt và tag, đồng bộ giữa các máy qua **Google Drive appData**, mã hóa đầu-cuối bằng shared-code. Bạn không phải chạy server riêng.

## Kiến trúc

- **Vue 3 + Vite + vite-plugin-pwa**: `manifest.share_target` (GET) đưa link được chia sẻ vào `index.html?title=&text=&url=`.
- **Yjs + y-indexeddb**: dữ liệu nằm trên máy và dùng được offline. CRDT tự gộp thay đổi giữa các máy.
- **Đồng bộ**: mỗi thiết bị giữ một file `lb-<room>-<device>.bin` trong Drive appData, chứa trạng thái Yjs đầy đủ đã mã hóa AES-GCM. Khi đồng bộ, app tải file của các máy khác về, gộp vào, rồi tải bản của mình lên nếu có thay đổi.
- **Khóa**: sinh từ shared-code bằng PBKDF2 (310k vòng). `room` là hash của mã, nên các shared-code khác nhau không bị trộn dữ liệu.
- **Lấy metadata**: Google Apps Script của bạn (`apps-script/Code.gs`) đọc og:title/og:image/mô tả và trích đoạn văn bản. Nếu có `GEMINI_API_KEY` thì nó tóm tắt và gợi ý tag bằng AI.

## 1. Google Cloud (OAuth Client ID)

1. Vào https://console.cloud.google.com, tạo project mới.
2. **APIs & Services --> Library**, bật **Google Drive API**.
3. **OAuth consent screen**: chọn External, để ở chế độ *Testing*, thêm email của bạn vào **Test users**. Scope cần dùng là `.../auth/drive.appdata`.
4. **Credentials --> Create credentials --> OAuth client ID --> Web application**.
   - Authorized JavaScript origins: `http://localhost:5173` và `https://<username>.github.io`
5. Copy **Client ID** lại để dùng ở bước sau.

> Mọi thiết bị phải đăng nhập **cùng một tài khoản Google**, vì appData là riêng của từng tài khoản.

## 2. Apps Script (lấy ảnh, tóm tắt): tùy chọn nhưng nên có

1. Vào https://script.google.com, tạo project mới, dán nội dung `apps-script/Code.gs` vào.
2. **Project Settings --> Script properties**:
   - `SECRET`: một chuỗi ngẫu nhiên (nên đặt, để người khác không dùng ké quota của bạn).
   - `GEMINI_API_KEY`: lấy tại https://aistudio.google.com (tùy chọn, dùng cho tóm tắt AI và gợi ý tag).
   - `GEMINI_MODEL`: mặc định là `gemini-2.5-flash`, đổi nếu Google ngừng hỗ trợ model đó.
3. **Deploy --> New deployment --> Web app**, chọn *Execute as: Me*, *Who has access: Anyone*. Copy URL `/exec`.

## 3. Chạy và deploy

```bash
pnpm install
pnpm run dev          # http://localhost:5173
```

Deploy lên GitHub Pages:
1. Push lên repo `linkbox` (nhánh `main`).
2. **Settings --> Pages --> Source: GitHub Actions**. Workflow trong `.github/workflows/deploy.yml` sẽ tự build.
3. App sẽ chạy tại `https://<username>.github.io/linkbox/`.

## 4. Cài trên Galaxy S24 Ultra

1. Mở URL bằng **Chrome**, chọn menu ⋮ --> **Thêm vào màn hình chính --> Cài đặt**. Phải cài bằng Chrome thì app mới hiện trong menu Chia sẻ.
2. Mở app, nhập shared-code, Client ID, URL Apps Script và secret.
3. Bấm **Kết nối Google**.
4. Từ bất kỳ app nào, chọn Chia sẻ --> **Linkbox**. App tự lấy thông tin trang, bạn thêm tag rồi bấm Lưu.

Trên PC: mở cùng URL bằng Chrome/Edge, cài app, nhập **cùng shared-code**.

## Lưu ý

- **Mất shared-code là không đọc lại được dữ liệu trên Drive.** Bản trên máy vẫn còn, và nên thỉnh thoảng bấm *Xuất JSON* để sao lưu.
- Shared-code được lưu trong localStorage của từng máy để không phải nhập lại.
- Token Google sống khoảng 1 giờ. Khi hết hạn, app hiện nút *Kết nối Google*, bấm một lần là xong.
- Đồng bộ chạy khi mở app, khi quay lại app và sau mỗi lần lưu. Không có đồng bộ nền.
- Hai máy cùng sửa **một** bookmark cùng lúc thì bản sửa sau thắng. Thêm/xóa các bookmark khác nhau thì luôn gộp đúng.
- Trên Windows/macOS không có share target. Có thể làm thêm bookmarklet: `javascript:location='https://<username>.github.io/linkbox/?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title)`.
