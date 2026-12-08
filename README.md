# FoodFast (`foodorders`)

Nền tảng đặt đồ ăn trực tuyến theo kiến trúc Microservices, kết hợp giao diện Sổ Tay Ký Họa Ẩm Thực Ba Miền, đặt đơn nhóm realtime và thanh toán trực tuyến.

> **Tài liệu ngữ cảnh cho AI Agent & Developer:** xem [`GEMINI.md`](GEMINI.md) để nắm nhanh quy tắc nghiệp vụ, công thức quyết toán và lệnh kiểm thử; xem [`report.md`](report.md) để tra cứu cây thư mục chi tiết, API endpoints và luồng nghiệp vụ End-to-End.

---

## Kiến trúc hệ thống

| Thành phần | Thư mục | Cổng | Nhiệm vụ chính |
| :--- | :--- | :---: | :--- |
| **Frontend SPA** | `frontend/` | `5173` (dev) / `3000` | React 18 + Vite + TailwindCSS, Sổ tay Ký họa 3D, Hòm gợi ý món ăn, Group Order, Checkout |
| **API Gateway** | `gateway/` | `8080` | Nginx reverse proxy local cho 5 microservices (`/api/v1/*`) |
| **Auth Service** | `services/auth-service` | `3005` | JWT, Email OTP, Google OAuth, Firebase Phone Auth, Sổ địa chỉ, Điểm danh & Xu (`auth_db`) |
| **Restaurant Service** | `services/restaurant-service` | `3001` | Quán ăn, Thực đơn, Phân quyền nhân viên (`storeAccess.js`), Voucher, Đánh giá Shopee-style, Ví đối tác, Hòm Món Ngon, Thông báo & SSE (`restaurant_db`) |
| **Order Service** | `services/order-service` | `3002` | Đơn hàng, Đặt đơn nhóm realtime (SSE), `settlementEngine.js` (`order_db`) |
| **Payment Service** | `services/payment-service` | `3003` | Thanh toán VNPay Sandbox & COD, RabbitMQ events (`payment_db`) |
| **Delivery Service** | `services/delivery-service` | `3004` | Điều phối giao hàng, tính cước & RabbitMQ worker (`delivery_db`) |

Hạ tầng dữ liệu: **MongoDB Atlas**, **Redis**, **RabbitMQ**, **Cloudinary**, **Firebase Auth**.

---

## Kiểm thử & Build nhanh

```bash
# Chạy toàn bộ unit tests của 5 backend microservices
npm test

# Chạy test riêng từng service
npm test --prefix services/auth-service
npm test --prefix services/restaurant-service
npm test --prefix services/order-service
npm test --prefix services/payment-service
npm test --prefix services/delivery-service

# Build production Frontend
npm run build --prefix frontend
```

---

## Cấu trúc tài liệu & Công cụ trong Repo
- [`GEMINI.md`](GEMINI.md): Quy tắc dự án, công thức quyết toán và Handover Context mới nhất.
- [`report.md`](report.md): Tài liệu tổng quan kỹ thuật & hướng dẫn kiểm thử QA.
- `graphify-out/`: Đồ thị tri thức mã nguồn (`GRAPH_REPORT.md`, `graph.json`, `graph.html`), cập nhật bằng `graphify update .`.
- `.agents/rules/` & `.agents/skills/`: Quy tắc và kỹ năng tích hợp (`graphify`, `archify`, `security-audit`).
