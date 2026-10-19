# Smart PDF OCR — Frontend (Hono + Cloudflare Workers)

> UI nền tảng: **PhongDang UI (PDUI) v1.0.0** · profile `tool` · adapter tại `frontend/src/vendor/`.

Frontend ứng dụng số hóa và trích xuất tài liệu PDF thông minh, được xây dựng để triển khai frontend trên **Cloudflare Workers Static Assets**, với Hono cho lớp HTTP (tại `https://phongdang.io.vn/smartpdf` hoặc domain tùy chỉnh).

Ứng dụng kết nối trực tiếp tới Backend OCR trên Home Server thông qua Cloudflare Tunnel (`https://smartpdf.phongdang.io.vn`).

---

## 🌟 Tính Năng Ứng Dụng

- **Triển khai tĩnh không cần Node server**: Chỉ gồm `index.html` và thư mục `assets/` tĩnh, tải siêu nhanh trên Cloudflare CDN.
- **Cloudflare Workers Static Assets**: Sử dụng đường dẫn tương đối (`base: './'`), hoạt động mượt mà ở mọi cấp đường dẫn (`/smartpdf` hoặc root domain).
- **Kết nối Backend Server**: Mặc định kết nối tới `https://smartpdf.phongdang.io.vn` (có bảng Cài đặt ⚙️ cho phép đổi API URL & kiểm tra Ping latency).
- **Real-time Updates**: Tự động kết nối WebSocket (`wss://...`) với cơ chế **HTTP Polling dự phòng tự động** đảm bảo không bị gián đoạn.
- **Đa định dạng xuất file**: Tải về 1-click các định dạng **Markdown (.md)**, **Word (.docx)**, **Văn bản thuần (.txt)**, **HTML**, **JSON** và gói **ZIP**.

---

## ⚡ Hạn Mức Sử Dụng (Quota Rules)

- **Tối đa 5 trang / lần OCR**: Giao diện chọn trang tự động giới hạn tối đa 5 trang kèm các nút chọn nhanh tiện lợi (*"5 trang đầu"*, *"Chỉ scan"*, *"Tất cả (5 trang)"*).
- **Tối đa 5 lượt chạy / ngày**: Kiểm soát qua `localStorage` phía client, tự động reset vào `00:00` hàng ngày kèm đồng hồ đếm ngược thời gian thực.
- **Hiển thị trực quan**: Huy hiệu trên thanh Header cập nhật theo thời gian thực số lượt còn lại trong ngày.

---

## 📁 Cấu Trúc Thư Mục

```text
smartpdf/
├── worker/index.mjs   # Hono edge Worker, health tại /_health
├── wrangler.jsonc     # Cấu hình deploy duy nhất
├── package.json       # Lệnh build/dev/deploy tại root
├── pnpm-lock.yaml     # Lockfile chung cho frontend và Worker
├── frontend/
│   ├── src/           # React UI, gọi backend OCR ngoài
│   ├── public/        # Static headers và tài nguyên
│   ├── dist/          # Output build, Workers Assets phục vụ trực tiếp
│   ├── package.json
│   └── vite.config.js
└── README.md
```

---

## 🚀 Hướng Dẫn Phát Triển & Build

```bash
# 1. Tại thư mục smartpdf (root project)

# 2. Cài đặt thư viện
pnpm install

# 3. Chạy dev server
pnpm dev

# 4. Build frontend vào frontend/dist/
pnpm build

# 5. Chạy thử Hono và assets cục bộ
pnpm dev:worker

# 6. Deploy khi sẵn sàng
pnpm run deploy
```


## Hono trên Cloudflare Workers

Worker HTTP dùng Hono tại `worker/index.mjs`. File tĩnh được Cloudflare phục vụ
trực tiếp; chỉ đường dẫn động mới chạy Worker. Mỗi project deploy độc lập.

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm dev:worker     # thử Worker và assets trên máy
pnpm check:worker   # bundle thử, không publish
pnpm run deploy         # Wrangler tự build một lần trước khi deploy
```

Health của Worker: `/_health`. Giữ `pnpm dev` cho workflow frontend hiện có.
Cấu hình domains và bindings nằm trong `wrangler.jsonc`; secrets dùng
`pnpm exec wrangler secret put TEN_SECRET`, không đưa vào file assets.

Đây là migration frontend/edge. Dịch vụ OCR ngoài tại `https://smartpdf.phongdang.io.vn` vẫn được frontend gọi như trước; mã nguồn backend OCR không có trong repo này. `/_health` chỉ kiểm tra frontend Worker, không kiểm tra OCR. Cấu hình frontend Wrangler dùng chung file tại root.
