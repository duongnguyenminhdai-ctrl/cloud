# BỘ TÀI LIỆU PHÂN CHIA ÔN TẬP & VẤN ĐÁP ĐỒ ÁN FOODFAST (`foodorders`)

> **Mục tiêu:** Giúp nhóm **3 thành viên** học sâu, hiểu rõ từ kiến trúc tổng thể đến từng luồng nghiệp vụ, từng file mã nguồn và từng tình huống phản biện để tự tin vấn đáp với giảng viên bộ môn.

---

## 1. Mục lục tài liệu trong thư mục `report/`

| STT | Tài liệu | Đối tượng học | Nội dung chính |
| :---: | :--- | :--- | :--- |
| 0 | [`00-kien-truc-va-luong-tong-quat.md`](./00-kien-truc-va-luong-tong-quat.md) | **Cả 3 thành viên (Bắt buộc)** | Kiến trúc 5 Microservices, 5 DB Atlas & Zero `useDb()`, API Gateway (Nginx/Vercel), RabbitMQ + SSE Realtime, Bảo mật STRIDE, Hệ thống kiểm thử tự động |
| 1 | [`01-thanh-vien-1-auth-admin-ai.md`](./01-thanh-vien-1-auth-admin-ai.md) | **Thành viên 1** | Auth (JWT/OTP/Google OAuth/Firebase Phone), Khóa & Xóa mềm 7 ngày, Quản trị Admin, Hạ tầng Gateway/Deploy, Khám phá/Hòm Món Ngon & **Trợ lý AI Gemini** |
| 2 | [`02-thanh-vien-2-merchant-menu-cart-review.md`](./02-thanh-vien-2-merchant-menu-cart-review.md) | **Thành viên 2** | Onboarding & Vận hành quán ăn, Danh mục & Nhóm Size/Topping, **Giỏ hàng Đa quán**, Voucher (`preview/redeem/release`), Đánh giá 1.000 Xu & Ví đối tác |
| 3 | [`03-thanh-vien-3-order-payment-delivery.md`](./03-thanh-vien-3-order-payment-delivery.md) | **Thành viên 3** | Checkout Đa quán & Đơn nhóm, **Luồng Phương án B**, Thanh toán **VNPay Sandbox**, Quyết toán tài chính, Hủy đơn & Hoàn trả, Giao hàng, Surge Pricing & Bản đồ |
| 4 | [`04-bo-cau-hoi-van-dap-tong-hop.md`](./04-bo-cau-hoi-van-dap-tong-hop.md) | **Cả 3 thành viên** | Kịch bản Demo 7 phút phối hợp 3 người + Ngân hàng câu hỏi "bẫy" phản biện nâng cao từ giảng viên |

---

## 2. Bảng Phân công Trách nhiệm 3 Thành viên

> **Danh sách nhóm 3 thành viên:**
> - **Thành viên 1:** **Nguyễn Minh Đại Dương — `N23DCCN082`** — *Auth, Thu hồi phiên realtime, Bảo mật, Admin & Yêu cầu rút tiền, Gateway & Trợ lý AI Gemini*
> - **Thành viên 2:** **Đinh Trung Kiên — `N23DCCN033`** — *Quán ăn (Merchant), Thực đơn/Topping, Giỏ hàng Đa quán, Voucher, Đánh giá & Thống kê Doanh thu / Ví đối tác*
> - **Thành viên 3:** **Lê Mạnh Hùng — `N23DCCN091`** — *Đơn hàng (Order) & API Thống kê Doanh thu, Thanh toán VNPay, Quyết toán, Giao hàng (Delivery) & Bản đồ*

```mermaid
flowchart TB
    CORE["PHẦN CHUNG CẢ 3 THÀNH VIÊN (00-kien-truc-va-luong-tong-quat.md)<br/>5 Microservices • 5 MongoDB Atlas DBs (Zero useDb) • RabbitMQ • SSE • STRIDE Security • Jest/E2E"]
    CORE --> M1["THÀNH VIÊN 1: Nguyễn Minh Đại Dương (N23DCCN082)<br/>auth-service + Admin (User/Store/Withdrawals) + Gateway + Discovery + Gemini AI"]
    CORE --> M2["THÀNH VIÊN 2: Đinh Trung Kiên (N23DCCN033)<br/>restaurant-service (Merchant, Menu, Topping, Voucher, Review, Wallet/Revenue) + Multi-Store Cart"]
    CORE --> M3["THÀNH VIÊN 3: Lê Mạnh Hùng (N23DCCN091)<br/>order-service (+ Revenue Stats) + payment-service + delivery-service + Checkout & Tracking"]
```

### Ma trận phân chia chi tiết theo lớp kỹ thuật

| Lớp hệ thống | Thành viên 1: Nguyễn Minh Đại Dương (`N23DCCN082`) | Thành viên 2: Đinh Trung Kiên (`N23DCCN033`) | Thành viên 3: Lê Mạnh Hùng (`N23DCCN091`) |
| :--- | :--- | :--- | :--- |
| **Backend Services** | `auth-service` (`3005`, gồm `sessionHub.js`) + phần Admin (`withdrawalController.js`), AI (`aiAssistantController.js`), Roulette (`rouletteController.js`), Gợi ý (`recommendationController.js`) của `restaurant-service` | `restaurant-service` (`3001`): `restaurantController.js`, `voucherController.js`, `reviewController.js`, `uploadController.js`, `customerNotificationController.js`, `voucherIncentiveWorker.js`, `storeAccess.js` | `order-service` (`3002`, gồm `getRestaurantRevenueStats`), `payment-service` (`3003`), `delivery-service` (`3004`) |
| **Databases (MongoDB Atlas)** | `auth_db` (`User`, `DailyCheckIn`, `SystemConfig`) + `RouletteConfig`, `WithdrawalRequest` | `restaurant_db` (`Restaurant`, `Voucher`, `Review`, `CustomerNotification`) | `order_db` (`Order`, `GroupOrder`), `payment_db` (`Payment`), `delivery_db` (`Delivery`) |
| **Frontend Pages & Components** | `App.jsx`, `AuthContext.jsx`, `Navbar.jsx`, `BottomNavigation.jsx`, `Login/Register/ForgotPassword/AdminLogin`, `ProfilePage.jsx`, `AdminDashboard.jsx`, `AdminWithdrawalsPanel.jsx`, `Home.jsx`, `IntroPage.jsx`, `HomeSketchbookSection.jsx`, `FoodRouletteModal.jsx`, `FoodFastAssistant.jsx`, `DailyCheckInModal.jsx`, `PhoneVerificationBox.jsx` | `RestaurantDetail.jsx`, `DishCustomizationModal.jsx`, `UpdateVariantModal.jsx`, `CartContext.jsx`, `CartDrawerModal.jsx`, `VoucherPickerModal.jsx`, `NotificationBell.jsx`, `MerchantRegister.jsx`, `MerchantStatus.jsx`, `MerchantDashboard.jsx`, `MerchantRevenueAnalytics.jsx` | `Checkout.jsx`, `OrdersPage.jsx`, `OrderTracking.jsx`, `GroupOrderPage.jsx`, `AddressPickerModal.jsx` |
| **Hạ tầng & Tích hợp bên thứ 3** | Nginx Gateway (`gateway/nginx.conf`), Vercel (`vercel.json`), Render (`render.yaml`), Google OAuth, Firebase Phone Auth, Nodemailer OTP, Gemini API | Redis Cache & Voucher Quota, Cloudinary Media Upload, SSE Realtime chủ quán & khách hàng | VNPay Sandbox (HMAC-SHA512), RabbitMQ Workers, Open-Meteo API, Leaflet + Google Tiles + OSRM Routing |

---

## 3. Lộ trình 5 Buổi Ôn luyện Chắc chắn trước Ngày Vấn đáp

| Buổi | Mục tiêu | Hoạt động cụ thể của cả nhóm |
| :---: | :--- | :--- |
| **Buổi 1** | Nắm bức tranh tổng thể | Cả 3 đọc kỹ [`00-kien-truc-va-luong-tong-quat.md`](./00-kien-truc-va-luong-tong-quat.md). Mở `docker-compose.yml`, `render.yaml`, `vercel.json`, `gateway/nginx.conf` và vẽ lại bằng tay sơ đồ 5 services + 5 DBs + RabbitMQ + SSE. |
| **Buổi 2** | Đọc sâu code phân hệ riêng | Mỗi thành viên đọc file sổ tay của mình (`01`, `02`, `03`), mở đúng từng file code được liệt kê trong sổ tay và đánh dấu các hàm cốt lõi (controller, model, worker, UI page). |
| **Buổi 3** | Luyện giải thích luồng End-to-End | 3 người ghép nối lại thành 1 dòng chảy duy nhất: **TV1** đăng nhập/xác thực SĐT & mở Trợ lý AI → **TV2** vào quán chọn topping từ 2 quán khác nhau, áp voucher → **TV3** thanh toán VNPay/COD, duyệt đơn Phương án B, giao hàng & quyết toán → **TV2** đánh giá nhận 1.000 Xu → **TV1** kiểm tra trên AdminDashboard. |
| **Buổi 4** | Vấn đáp chéo (Mock Defense) | Dùng bộ câu hỏi trong các file `01..03` và [`04-bo-cau-hoi-van-dap-tong-hop.md`](./04-bo-cau-hoi-van-dap-tong-hop.md) để hỏi chéo nhau. Mỗi câu trả lời phải chỉ ra được **tên file** và **cơ chế thực thi trong code**. |
| **Buổi 5** | Diễn tập Demo & Chạy Test | Chạy `npm test`, `npm run test:e2e`, `npm run build --prefix frontend` ngay trên máy để biết rõ output test; tập demo mượt trên web live theo đúng kịch bản 7 phút trong file `04`. |

---

## 4. Checklist Kỹ thuật trước giờ Vào phòng Vấn đáp

- [ ] Mở sẵn 3 tab trên trình duyệt (hoặc 3 cửa sổ tách tài khoản): **Khách hàng**, **Chủ quán (Merchant)** và **Quản trị viên (Admin)**.
- [ ] Làm nóng (warm-up) các service trên Render bằng cách mở trang chủ trước khi demo 2 phút (do Render Free Tier có thể cold-start sau thời gian nhàn rỗi).
- [ ] Đảm bảo máy có mở sẵn VS Code / IDE ở thư mục dự án `d:\aKTS\DM\foodorders` để khi giảng viên yêu cầu *"Mở đoạn code xử lý X cho thầy xem"* thì tìm đúng file trong vòng 5 giây.
- [ ] Nhớ lệnh chạy kiểm thử nhanh tại chỗ:
  - Toàn bộ 5 backend services: `npm test`
  - E2E liên dịch vụ (chạy 4 HTTP server nội bộ thật + khóa `useDb`): `npm run test:e2e`
  - Build bundle Frontend: `npm run build --prefix frontend`
