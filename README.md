# Smart PDF OCR — Frontend (Cloudflare Pages)

> UI nền tảng: **PhongDang UI (PDUI) v1.0.0** · profile `tool` · adapter tại `frontend/src/vendor/`.

Frontend ứng dụng số hóa và trích xuất tài liệu PDF thông minh, được xây dựng để triển khai tĩnh 100% trên **Cloudflare Pages** (tại [phongdang.io.vn/smartpdf](https://phongdang.io.vn/smartpdf) hoặc domain tùy chỉnh).

Ứng dụng kết nối trực tiếp tới Backend OCR trên Home Server thông qua Cloudflare Tunnel ([smartpdf.phongdang.io.vn](https://smartpdf.phongdang.io.vn)).

---

## 🌟 Tính Năng Ứng Dụng

- **Triển khai tĩnh không cần Node server**: Chỉ gồm `index.html` và thư mục `assets/` tĩnh, tải siêu nhanh trên Cloudflare CDN.
- **Tương thích hoàn toàn Cloudflare Pages**: Sử dụng đường dẫn tương đối (`base: './'`), hoạt động mượt mà ở mọi cấp đường dẫn (`/smartpdf` hoặc root domain).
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
├── index.html        # Entrypoint tĩnh phục vụ trực tiếp trên Cloudflare Pages
├── assets/           # CSS & JS bundles tĩnh
├── frontend/         # Mã nguồn React 19 + Vite (dành cho phát triển & build)
│   ├── src/
│   │   ├── App.jsx   # Logic giao diện & Quota 5 trang / 5 lần/ngày
│   │   ├── index.css # Glassmorphism Dark mode UI
│   │   ├── vendor/   # PDUI được đồng bộ tự động, không sửa trực tiếp
│   │   └── main.jsx
│   ├── package.json
│   └── vite.config.js
└── README.md
```

---

## 🚀 Hướng Dẫn Phát Triển & Build

```bash
# 1. Đi vào thư mục frontend
cd frontend

# 2. Cài đặt thư viện
pnpm install

# 3. Chạy dev server
pnpm run dev

# 4. Build và tự động đồng bộ ra thư mục tĩnh Cloudflare Pages
pnpm run build:deploy
```
