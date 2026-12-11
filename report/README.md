# BỘ TÀI LIỆU PHÂN CHIA ÔN TẬP & VẤN ĐÁP ĐỒ ÁN FOODFAST (`foodorders`)

> **Mục tiêu:** Giúp nhóm **3 thành viên** học sâu, hiểu rõ từ kiến trúc tổng thể đến từng luồng nghiệp vụ, từng file mã nguồn và từng tình huống phản biện để tự tin vấn đáp với giảng viên bộ môn.

---

## 1. Mục lục tài liệu trong thư mục `report/`

| STT | Tài liệu | Đối tượng học | Nội dung chính |
| :---: | :--- | :--- | :--- |
| 0 | [`00-kien-truc-va-luong-tong-quat.md`](./00-kien-truc-va-luong-tong-quat.md) | **Cả 3 thành viên (Bắt buộc)** | Kiến trúc 5 Microservices, 5 DB Atlas & Zero `useDb()`, API Gateway (AWS ALB HTTPS / Nginx local), RabbitMQ + SSE Redis Pub/Sub + Distributed Tracing (`X-Correlation-Id`), Bảo mật STRIDE & AI Guardrail, 9 bộ E2E (60 tests) |
| 1 | [`01-thanh-vien-1-auth-admin-ai.md`](./01-thanh-vien-1-auth-admin-ai.md) | **Thành viên 1** | **Auth Service** (JWT/OTP/Google OAuth/Firebase Phone), **Bảo mật phiên** realtime 3 lớp (`tokenVersion` & SSE `sessionHub`), Khóa & Xóa mềm 7 ngày, **Quản trị hệ thống** (Admin & Yêu cầu rút tiền), Khám phá/Hòm Món Ngon & **Trợ lý AI Gemini (Distributed Rate Limit & Chống Prompt Injection)** |
| 2 | [`02-thanh-vien-2-merchant-menu-cart-review.md`](./02-thanh-vien-2-merchant-menu-cart-review.md) | **Thành viên 2** | **Restaurant Service** (Onboarding, vận hành & Sửa hồ sơ quán xác minh lại SĐT), **Thực đơn** & Nhóm Size/Topping, Giỏ hàng Đa quán, Lọc món theo thực đơn thật & Ưu đãi hôm nay realtime, **Voucher** (`preview/redeem/release` & `FREE_SHIPPING`), Đánh giá 1.000 Xu, **Ví đối tác** & Thống kê Doanh thu, Redis Pub/Sub SSE |
| 3 | [`03-thanh-vien-3-order-payment-delivery.md`](./03-thanh-vien-3-order-payment-delivery.md) | **Thành viên 3** | **Order, Payment, Delivery Service** (Checkout Đa quán & Đơn nhóm, Luồng Phương án B, VNPay Sandbox, Quyết toán, Hủy đơn hoàn VNPay thành Xu, Giao hàng, Surge Pricing & Bản đồ, Redis Pub/Sub Order/Group SSE) & **Hạ tầng AWS** (VPC/ALB HTTPS `lmh.id.vn`, 6 ECS Fargate Services, Service Connect, CloudFormation IaC, SSM/CloudWatch, GitHub OIDC CI/CD, Nginx Gateway) |
| 4 | [`04-bo-cau-hoi-van-dap-tong-hop.md`](./04-bo-cau-hoi-van-dap-tong-hop.md) | **Cả 3 thành viên** | Kịch bản Demo 7 phút phối hợp 3 người + Ngân hàng 18 câu hỏi phản biện nâng cao + **Hướng phát triển tương lai** |

---

## 2. Bảng Phân công Trách nhiệm 3 Thành viên

> **Danh sách nhóm 3 thành viên (đồng bộ 100% theo trang bìa [`BAO_CAO_CUOI_KY.docx`](../docs/report-cloud/BAO_CAO_CUOI_KY.docx)):**
> - **Thành viên 1:** **Nguyễn Minh Đại Dương — `N23DCCN082`** — *Auth Service, Bảo mật phiên, Quản trị hệ thống (+ Khám phá & Trợ lý AI Gemini)*
> - **Thành viên 2:** **Đinh Trung Kiên — `N23DCCN033`** — *Restaurant Service, Thực đơn, Voucher, Ví đối tác (+ Giỏ hàng Đa quán & Đánh giá 1.000 Xu)*
> - **Thành viên 3:** **Lê Mạnh Hùng — `N23DCCN091`** — *Order, Payment, Delivery Service & Hạ tầng AWS*

```mermaid
flowchart TB
    CORE["PHẦN CHUNG CẢ 3 THÀNH VIÊN (00-kien-truc-va-luong-tong-quat.md)<br/>5 Microservices • 5 MongoDB Atlas DBs (Zero useDb) • AWS ECS Fargate • X-Correlation-Id • RabbitMQ • Redis Pub/Sub SSE • STRIDE Security • Jest/E2E"]
    CORE --> M1["THÀNH VIÊN 1: Nguyễn Minh Đại Dương (N23DCCN082)<br/>Auth Service + Bảo mật phiên (tokenVersion & SSE) + Quản trị hệ thống (Admin/Withdrawals) + Discovery & Gemini AI"]
    CORE --> M2["THÀNH VIÊN 2: Đinh Trung Kiên (N23DCCN033)<br/>Restaurant Service (Merchant, Thực đơn/Topping, Voucher, Ví đối tác/Revenue, Review) + Giỏ hàng Đa quán"]
    CORE --> M3["THÀNH VIÊN 3: Lê Mạnh Hùng (N23DCCN091)<br/>Order (+ Revenue Stats) + Payment + Delivery Service + Checkout/Tracking & Hạ tầng AWS (ECS/ALB/CloudFormation/CI-CD)"]
```

### Ma trận phân chia chi tiết theo lớp kỹ thuật

| Lớp hệ thống | Thành viên 1: Nguyễn Minh Đại Dương (`N23DCCN082`) | Thành viên 2: Đinh Trung Kiên (`N23DCCN033`) | Thành viên 3: Lê Mạnh Hùng (`N23DCCN091`) |
| :--- | :--- | :--- | :--- |
| **Backend Services** | `auth-service` (`3005`, gồm `sessionHub.js`) + phần Admin (`withdrawalController.js`), AI (`aiAssistantController.js`), Roulette (`rouletteController.js`), Gợi ý (`recommendationController.js`) của `restaurant-service` | `restaurant-service` (`3001`): `restaurantController.js`, `voucherController.js`, `reviewController.js`, `uploadController.js`, `customerNotificationController.js`, `voucherIncentiveWorker.js`, `storeAccess.js` | `order-service` (`3002`, gồm `getRestaurantRevenueStats`), `payment-service` (`3003`), `delivery-service` (`3004`) |
| **Databases (MongoDB Atlas)** | `auth_db` (`User`, `DailyCheckIn`, `SystemConfig`) + `RouletteConfig`, `WithdrawalRequest` | `restaurant_db` (`Restaurant`, `Voucher`, `Review`, `CustomerNotification`) | `order_db` (`Order`, `GroupOrder`), `payment_db` (`Payment`), `delivery_db` (`Delivery`) |
| **Frontend Pages & Components** | `App.jsx`, `AuthContext.jsx`, `Navbar.jsx`, `BottomNavigation.jsx`, `Login/Register/ForgotPassword/AdminLogin`, `ProfilePage.jsx`, `AdminDashboard.jsx`, `AdminWithdrawalsPanel.jsx`, `Home.jsx`, `IntroPage.jsx`, `HomeSketchbookSection.jsx`, `FoodRouletteModal.jsx`, `FoodFastAssistant.jsx`, `DailyCheckInModal.jsx`, `PhoneVerificationBox.jsx` | `RestaurantDetail.jsx`, `DishCustomizationModal.jsx`, `UpdateVariantModal.jsx`, `CartContext.jsx`, `CartDrawerModal.jsx`, `VoucherPickerModal.jsx`, `NotificationBell.jsx`, `MerchantRegister.jsx`, `MerchantStatus.jsx`, `MerchantDashboard.jsx`, `MerchantRevenueAnalytics.jsx` | `Checkout.jsx`, `OrdersPage.jsx`, `OrderTracking.jsx`, `GroupOrderPage.jsx`, `AddressPickerModal.jsx` |
| **Hạ tầng & Tích hợp bên thứ 3** | Google OAuth (CSRF `state` + `oauthCode`), Firebase Phone Auth, Nodemailer OTP, Gemini AI + Guardrail 4 lớp chống Prompt Injection, Distributed AI Rate Limit (Redis), Thu hồi phiên realtime (`sessionHub.js`) | Redis Cache + Redis Pub/Sub SSE (`foodfast:aws:sse:restaurant`), Cloudinary Media Upload, SSE Realtime chủ quán & khách hàng | **Hạ tầng AWS chính thức** (`aws/01-foundation.yaml`, `aws/02-ecs-services.yaml`, `aws/03-ops-and-cicd.yaml`, VPC/ALB HTTPS `https://lmh.id.vn`, 6 ECS Fargate Services, Service Connect, SSM Parameter Store, CloudWatch/SNS/Budgets, GitHub OIDC CI/CD `.github/workflows/deploy-aws.yml`, `frontend/Dockerfile.aws`, `frontend/nginx.aws.conf`), Nginx local (`gateway/nginx.conf`), `docker-compose.yml` (Render/Vercel dự phòng), Distributed Tracing (`X-Correlation-Id`), VNPay Sandbox (HMAC-SHA512), RabbitMQ Workers (`RABBITMQ_PREFIX=aws`), Redis Pub/Sub SSE (`foodfast:aws:sse:order`), Open-Meteo API, Leaflet + Google Tiles + OSRM Routing |

---

## 3. Lộ trình 5 Buổi Ôn luyện Chắc chắn trước Ngày Vấn đáp

| Buổi | Mục tiêu | Hoạt động cụ thể của cả nhóm |
| :---: | :--- | :--- |
| **Buổi 1** | Nắm bức tranh tổng thể | Cả 3 đọc kỹ [`00-kien-truc-va-luong-tong-quat.md`](./00-kien-truc-va-luong-tong-quat.md). Mở `aws/01-foundation.yaml`, `aws/02-ecs-services.yaml`, `.github/workflows/deploy-aws.yml`, `docker-compose.yml` và `gateway/nginx.conf` (kèm `render.yaml`/`vercel.json` dự phòng) rồi vẽ lại bằng tay sơ đồ 5 services + 5 DBs + RabbitMQ + Redis Pub/Sub SSE + `X-Correlation-Id`. |
| **Buổi 2** | Đọc sâu code phân hệ riêng | Mỗi thành viên đọc file sổ tay của mình (`01`, `02`, `03`), mở đúng từng file code được liệt kê trong sổ tay và đánh dấu các hàm cốt lõi (controller, model, worker, UI page). |
| **Buổi 3** | Luyện giải thích luồng End-to-End | 3 người ghép nối lại thành 1 dòng chảy duy nhất: **TV1** đăng nhập/bảo mật phiên, quản trị Admin & mở Trợ lý AI → **TV2** vào quán chọn topping từ 2 quán khác nhau, áp voucher → **TV3** thanh toán VNPay/COD, duyệt đơn Phương án B, giao hàng, quyết toán & giải thích hạ tầng AWS (`https://lmh.id.vn`) → **TV2** đánh giá nhận 1.000 Xu → **TV1** kiểm tra tổng thể trên AdminDashboard. |
| **Buổi 4** | Vấn đáp chéo (Mock Defense) | Dùng bộ câu hỏi trong các file `01..03` và [`04-bo-cau-hoi-van-dap-tong-hop.md`](./04-bo-cau-hoi-van-dap-tong-hop.md) để hỏi chéo nhau. Mỗi câu trả lời phải chỉ ra được **tên file** và **cơ chế thực thi trong code**. |
| **Buổi 5** | Diễn tập Demo & Chạy Test | Chạy `npm test`, `npm run test:e2e`, `npm run build --prefix frontend` ngay trên máy để biết rõ output test; tập demo mượt trên web live theo đúng kịch bản 7 phút trong file `04`. |

---

## 4. Checklist Kỹ thuật trước giờ Vào phòng Vấn đáp

- [ ] Mở sẵn 3 tab trên trình duyệt (hoặc 3 cửa sổ tách tài khoản): **Khách hàng**, **Chủ quán (Merchant)** và **Quản trị viên (Admin)**.
- [ ] Kiểm tra nhanh trực tiếp môi trường production **`https://lmh.id.vn`** (AWS ECS Fargate always-on không ngủ cold-start) và mở sẵn tab Network trên DevTools để xem header `X-Correlation-Id` đi xuyên request khi giảng viên hỏi về Distributed Tracing.
- [ ] Đảm bảo máy có mở sẵn VS Code / IDE ở thư mục dự án `d:\aKTS\DM\foodorders` để khi giảng viên yêu cầu *"Mở đoạn code xử lý X cho thầy xem"* thì tìm đúng file trong vòng 5 giây.
- [ ] Nhớ lệnh chạy kiểm thử nhanh tại chỗ:
  - Toàn bộ 5 backend services: `npm test`
  - E2E liên dịch vụ (9 bộ E2E / 60 tests gồm khóa `useDb()`, Distributed Tracing, Redis Pub/Sub & AI Rate Limit): `npm run test:e2e`
  - Build bundle Frontend: `npm run build --prefix frontend`
