# FoodFast (`foodorders`) — Hướng dẫn dự án cho Agent

> Tài liệu chuẩn giúp agent nắm nhanh kiến trúc, quy tắc nghiệp vụ và lệnh kiểm thử ngay khi bắt đầu phiên làm việc. Trả lời người dùng bằng **tiếng Việt**.

---

## 1. Thương hiệu & Stack công nghệ
- **Thương hiệu chính thức:** **FoodFast** *(tuyệt đối không dùng tên bên thứ ba như ShopeeFood / Shopee Partner trong giao diện, email, API response hay nội dung mới)*.
- **Frontend:** React 18 + Vite + TailwindCSS (`frontend/`, dev `5173`, Docker `3000`, deploy Vercel qua [`vercel.json`](vercel.json) & [`frontend/vercel.json`](frontend/vercel.json)).
- **Giao diện & Icon chuẩn TMĐT:** Tuyệt đối không dùng các icon ngôi sao 4 cánh (`Sparkles` / logo Gemini AI) trong giao diện để tránh cảm giác "AI". Thay bằng các icon chuẩn ứng dụng ẩm thực & thương mại điện tử thực tế như `Star`, `Flame`, `Tag`, `Coins`, `Zap`.
- **API Gateway:** Nginx (`gateway/nginx.conf`, Docker host port `8080 -> 80`), chuyển tiếp `/api/v1/auth`, `/api/v1/restaurants`, `/api/v1/notifications`, `/api/v1/orders`, `/api/v1/payments`, `/api/v1/deliveries`.
- **Hạ tầng dữ liệu:** MongoDB Atlas (`cluster1.1aa64fz.mongodb.net`), Redis, RabbitMQ (`foodfast_events`), Firebase Phone Authentication (`foodfast-38ac0`).

---

## 2. Bản đồ Microservices & Databases

| Service | Thư mục | Port | MongoDB Atlas DB | Nhiệm vụ chính |
| :--- | :--- | :---: | :--- | :--- |
| **Auth Service** | `services/auth-service` | `3005` | `auth_db` | JWT (`JWT_SECRET`), Email OTP (Nodemailer), Google OAuth, Firebase Phone Auth, Profile & Avatar |
| **Restaurant Service** | `services/restaurant-service` | `3001` | `restaurant_db` | Quán ăn, Thực đơn, Voucher, Đánh giá, Ví đối tác & Quyết toán, Admin tặng tiền ví, Thông báo chuông & SSE |
| **Order Service** | `services/order-service` | `3002` | `order_db` | Tạo/quản lý đơn hàng (`order.created`), tính quyết toán (`settlementEngine.js`), SSE đơn hàng |
| **Payment Service** | `services/payment-service` | `3003` | `payment_db` | Thanh toán VNPay Sandbox & COD, bắn event thanh toán RabbitMQ |
| **Delivery Service** | `services/delivery-service` | `3004` | `delivery_db` | Điều phối giao hàng, tính cước & worker RabbitMQ (`deliveryWorker.js`) |

---

## 3. Quy tắc nghiệp vụ cốt lõi
1. **Dữ liệu & dòng tiền thật 100%:**
   - Doanh thu hôm nay, số đơn thành công, đánh giá quán, số dư ví và lịch sử giao dịch/quyết toán đều phải tính từ thao tác & dữ liệu thật trên DB (không tự sinh số liệu ảo/hardcode). Test ví/voucher qua chức năng Admin tặng tiền cho quán.
   - Giữ quán mẫu hợp lệ để test bộ lọc/search; tránh sinh user ảo rác.
2. **Công thức quyết toán & Voucher quán** ([`settlementEngine.js`](services/order-service/src/utils/settlementEngine.js)):
   - `Tiền Quán Nhận = (Giá gốc món - Voucher Quán) - Phí chiết khấu sàn - Thuế khấu trừ hộ (nếu có) + Phí đóng gói`
   - **Voucher của Quán (`STORE`):** Trừ trực tiếp vào doanh thu tính chiết khấu & tính thuế (`taxableRevenue = grossFoodTotal - storeVoucherDiscount`); chỉ trừ tiền khi đơn hoàn tất, không giam trước. Mặc định chiết khấu sàn `25%`; Hộ kinh doanh (`HOUSEHOLD`) & Cá nhân (`INDIVIDUAL`) khấu trừ hộ `1% GTGT + 0.5% TNCN = 1.5%`.
   - **Voucher của Sàn (`PLATFORM`):** Quán vẫn tính trên giá gốc món ăn, sàn tự bù phần giảm giá.
3. **Realtime & Phân trang:**
   - Thông báo chuông chủ quán, cập nhật đơn hàng, số liệu ví/doanh thu và voucher phải đồng bộ **realtime** (SSE `/stream`, `/my-store/stream`, `/admin/stream`, `realtimeSync.js`, RabbitMQ relay), tránh bắt người dùng F5 mới thấy số liệu.
   - Toàn bộ danh sách dữ liệu (users, quán, đơn hàng, voucher, giao dịch, đánh giá...) phải hỗ trợ **phân trang**.
4. **Xác thực SĐT & Firebase Phone Auth:**
   - Bật kiểm soát SĐT khi `REQUIRE_PHONE_VERIFICATION=true` (Frontend dùng `VITE_FIREBASE_*` + invisible reCAPTCHA tại [`frontend/src/utils/firebase.js`](frontend/src/utils/firebase.js); Backend verify token qua [`firebaseAdmin.js`](services/auth-service/src/utils/firebaseAdmin.js)).
   - Chỉ nhận SĐT di động Việt Nam hợp lệ 10 chữ số đầu `03/05/07/08/09` (E.164 `+84...`); mỗi SĐT đã xác thực chỉ gắn với 1 tài khoản duy nhất.
5. **Phân quyền Role ADMIN & Quản trị hệ thống:**
   - Tài khoản `role: 'ADMIN'` chỉ chuyên tâm giám sát, duyệt quán, quản lý voucher sàn và điều phối hệ thống.
   - Ẩn hoàn toàn nút **"Cửa hàng của tôi"** trên Navbar đối với `ADMIN`, tự động điều hướng sang `/admin` khi truy cập trang merchant, và chặn API đăng ký quán (`/stores/register`) đối với tài khoản `ADMIN`.

---

## 4. Quy tắc làm việc, Bảo mật & Kiểm thử
- **Bảo mật & Git:** Tuyệt đối **không** commit `.env`, Service Account JSON, hay token bí mật lên Git. **Không tự ý chạy `git push`** nếu người dùng chưa yêu cầu rõ ràng.
- **Thay đổi trong phạm vi repo:** Trước khi trả lời xong, luôn chạy kiểm tra lại các test/build liên quan sau lần sửa cuối cùng:
  - Test toàn bộ 5 backend services: `npm test` (chạy [`scripts/run-all-tests.js`](scripts/run-all-tests.js))
  - Test từng service riêng: `npm test --prefix services/auth-service` (hoặc `restaurant-service`, `order-service`, `payment-service`, `delivery-service`)
  - Build frontend kiểm tra lỗi bundle: `npm run build --prefix frontend`
- **Deploy:** Backend cấu hình theo [`render.yaml`](render.yaml) (`auth-service` và `restaurant-service` dùng chung `JWT_SECRET` và `REQUIRE_PHONE_VERIFICATION=true`); Frontend deploy Vercel.
- **Knowledge Graph & Sơ đồ/Chẩn đoán kiến trúc:** Tra cứu kiến trúc qua `graphify` (`graphify-out/`). Khi cần vẽ sơ đồ HTML/SVG hoặc chẩn đoán coupling/cycle/complexity, dùng skill `archify` (`.agents/skills/archify/SKILL.md`, output đặt trong `.archify/`).
- **Đồng bộ ngữ cảnh dự án:** Sau khi hoàn tất thay đổi lớn về nghiệp vụ hoặc kiến trúc, luôn cập nhật lại mục 5 của [`GEMINI.md`](GEMINI.md) (và tài liệu tổng quan liên quan như [`report.md`](report.md)) kèm `graphify update .` để giữ ngữ cảnh luôn chính xác.
- **Kiểm toán bảo mật (`security-audit`):** Dùng skill `security-audit` (`.agents/skills/security-audit/SKILL.md`, rule `.agents/rules/security-audit.md`) trỏ tới `D:\aKTS\github\security-audit-skill-main\skills\security-audit`; mặc định chạy `Guidance mode` và chỉ lưu output trong repo vào `.security-audit/` khi được yêu cầu.

---

## 5. Trạng thái dự án & Tính năng gần nhất (Handover Context)
- **Hòm Món Ngon ("Hôm nay ăn gì?") — Commits `615376d`, `8cbb6fb`, `635c2a4`:**
  - Giao diện băng chuyền trượt ngang mở hòm tại [`FoodRouletteModal.jsx`](frontend/src/components/FoodRouletteModal.jsx) sử dụng React Portal (`z-[99999]`) và header cố định (`shrink-0`) để không bị Navbar che.
  - Vận hành theo cơ chế **gợi ý món ăn thuần giải trí**: **không giới hạn lượt quay**, **không yêu cầu đăng nhập**, **không gắn link cứng vào quán** và **đã bỏ hoàn toàn cơ chế thưởng x2 Xu / đếm ngược phiên** (cả trên UI `Navbar.jsx`, `Home.jsx`, `Checkout.jsx` lẫn backend `rouletteController.js`, `orderController.js`).
  - **Quản trị Admin:** Tab **"Hòm Quay Món Ngon"** trên [`AdminDashboard.jsx`](frontend/src/pages/AdminDashboard.jsx) cho phép Admin thêm/sửa/xóa, bật/tắt hoặc khôi phục danh sách món tiêu biểu trong hòm (`RouletteConfig` tại `restaurant_db`, API `GET/PUT /api/v1/restaurants/roulette/config`).
- **Sổ Tay Ký Họa Ẩm Thực Ba Miền & Tự động Scroll — Commit `c239434`:**
  - Khi mở Trang Chủ `/` ở trạng thái mặc định (không có query `?search=`, `?dish=`, `?tab=`, `?filter=`), [`HomeSketchbookSection.jsx`](frontend/src/components/HomeSketchbookSection.jsx) tự động cuộn mượt để căn giữa cuốn sách dưới Navbar (`72px`), sau đó gửi tín hiệu `FOODFAST_PLAY_INTRO_RIFFLE` sang [`meng-to-sketchbook.html`](frontend/public/landing-pages/meng-to-sketchbook.html) để chạy hiệu ứng lật sách 3D ngay trong tầm nhìn (tự hủy nếu người dùng tự cuộn tay).
  - [`PromotionPopupModal.jsx`](frontend/src/components/PromotionPopupModal.jsx) hoãn hiện popup lần đầu `3200ms` để tránh che khuất cuốn sách lúc đang chạy hiệu ứng lật trang.
- **Giao diện Checkout & Voucher — Commit `615376d`:**
  - Đã khắc phục lỗi tràn nút **"Áp dụng"** ở card Mã Giảm Giá / Voucher trên [`Checkout.jsx`](frontend/src/pages/Checkout.jsx) (`min-w-0`, `shrink-0`, `overflow-hidden`).
  - Voucher mặc định hệ thống: `FREESHIP50`, `QUANNGON20`, `FOODFAST10`.
- **Hệ thống Đánh giá & Xu thưởng (Shopee-style) — Commit `91fdb24`:**
  - **Dọn sạch 100% đánh giá ảo:** Reset rating/review_count của các quán ăn về dữ liệu thật.
  - **Giao diện Đánh giá Shop chuẩn Shopee:** Khung điểm số trung bình (`4.9 trên 5` + 5 sao `#EE4D2D`), bộ lọc (`Tất Cả`, `5 Sao`..`1 Sao`, `Có Hình Ảnh`, `Có Bình Luận`), tiêu chí chi tiết (Hương vị, Đóng gói, Tốc độ giao), Lightbox ảnh, thẻ món đã mua, nút "👍 Hữu ích?".
  - Khách nhận hàng thành công (`DELIVERED`) đánh giá nhận ngay **1.000 Xu FoodFast** lưu vào DB thật (`User.coins` trong `auth_db`); quyền đánh giá và thông báo có thời hạn **7 ngày** (MongoDB TTL Index).
  - Chặn hoàn toàn việc tạo mã đơn hàng ảo `ord_${Date.now()}`; loại bỏ text kỹ thuật RabbitMQ trong Modal đánh giá quán.
- **Phân quyền Nhân viên Quán, Xử lý Đơn Đối tác & Hoàn thiện E2E (Local uncommitted):**
  - Chuẩn hóa phân quyền nhân viên cửa hàng (`OWNER`, `MANAGER`, `CASHIER`, `CHEF`, `STAFF`) qua [`storeAccess.js`](services/restaurant-service/src/utils/storeAccess.js), vô hiệu hóa cache Redis/localStorage khi nhận lời mời hoặc xóa nhân viên, và ẩn/khóa UI theo vai trò tại [`MerchantDashboard.jsx`](frontend/src/pages/MerchantDashboard.jsx).
  - Cho phép Chủ quán & Nhân viên `ACTIVE` cập nhật trạng thái/sửa món đơn hàng tại [`orderController.js`](services/order-service/src/controllers/orderController.js) dù JWT mang role `CUSTOMER`/`USER`, đồng bộ trạng thái `READY` / `FINDING_DRIVER`.
  - Bổ sung proxy `/api/v1/notifications` trên [`vite.config.js`](frontend/vite.config.js), [`vercel.json`](vercel.json), [`frontend/vercel.json`](frontend/vercel.json), auto-retry kết nối MongoDB trong `db.js` của 4 service còn lại, chống lỗi HTTP 500 `CastError` cho non-ObjectId trên `getRestaurantById` / `getStoreReviews`, và sửa tràn/đè Navbar Mobile `390px` + tương phản tiêu đề banner [`RestaurantDetail.jsx`](frontend/src/pages/RestaurantDetail.jsx).


- **Kiểm toán & Vá Lỗ Hổng Bảo Mật Toàn Hệ Thống (`security-audit-skill-main` + Remediation):**
  - Hoàn tất báo cáo kiểm toán 6 pha (tài liệu `.security-audit/`) và xử lý triệt để các lỗ hổng đã xác minh trên 5 microservices, Gateway, Deploy Configs & Frontend:
    - **Secrets, TLS & Auth/OTP/OAuth (`auth-service`):** Xóa bỏ hardcoded MongoDB Atlas URI, Gmail SMTP credentials và fallback `JWT_SECRET` ngoài môi trường `test`; xóa `rejectUnauthorized: false` trên Redis TLS/Nodemailer; thêm `User.tokenVersion` thu hồi token khi đổi mật khẩu/khóa/đổi role; bảo vệ nội bộ `POST /coins/reward` & `verify-giam30k-eligibility` qua `x-internal-service-key` (`timingSafeEqual`); vá IDOR/TOCTOU trên `deductCoins`, `claimDailyCheckIn`, `claimMilestoneReward`; tắt `devOtp` khi không bật `ALLOW_DEV_OTP=true` ở dev, khóa brute-force OTP sau 5 lần sai; thêm CSRF `state` & one-time `oauthCode` exchange (`POST /auth/google/exchange`) thay cho truyền `?token=` qua URL.
    - **Restaurant, Voucher, Review, Wallet, Upload & SSE (`restaurant-service`):** Khóa `requireAdmin`/`requireStoreAccess` cho route admin/cửa hàng/upload/thông báo; bỏ fallback `ownerId` mặc định và chống giả mạo mass-assignment `wallet`/`staff`/`commissionRate`; hash PIN ví đối tác bằng `bcrypt` kèm khóa brute-force 5 lần sai và xóa fallback `'123456'`; xác thực đơn hàng `DELIVERED` thật khi cộng 1.000 Xu review; cô lập phòng SSE riêng tư khỏi public stream; chống NoSQL `$regex` injection và allowlist MIME/URL cho Cloudinary upload.
    - **Order, Payment, Delivery & RabbitMQ (`order/payment/delivery-service`):** Bắt buộc `verifyToken` & phân quyền/sở hữu trên tạo/xem/sửa/hủy đơn, thanh toán VNPay và Driver API; xác thực giá/voucher/trừ Xu phía server và `Order.totalPrice` khi tạo VNPay URL kèm kiểm tra idempotency + `vnp_Amount`; sửa lỗi chặn khách tự hủy đơn `PENDING`; chặn auto-`DELIVERED` trên `GET` và startup loop nếu không bật `ENABLE_DEV_AUTO_COMPLETE=true`; khóa `VALID_TRANSITIONS` + chống trùng `Delivery`/`Voucher` khi RabbitMQ lặp event và bổ sung chữ ký HMAC `x-foodfast-sig` cho message RabbitMQ; khóa `x-mock-hour`/`x-simulate-rain` ở production.
    - **Frontend & Gateway (`frontend/`, `gateway/nginx.conf`, `vercel.json`):** Gỡ bỏ mật khẩu Admin mặc định trong [`AdminLogin.jsx`](frontend/src/pages/AdminLogin.jsx); chuyển luồng Google Login sang đổi one-time `oauthCode` và xóa query params khỏi URL; thay `EventSource` `?token=` sang authenticated `fetch` SSE header `Authorization: Bearer` tại [`realtimeSync.js`](frontend/src/utils/realtimeSync.js) & [`NotificationBell.jsx`](frontend/src/components/NotificationBell.jsx); đặt mặc định `userCoins = 0` khi chưa đăng nhập tại [`Checkout.jsx`](frontend/src/pages/Checkout.jsx); xóa sạch key `localStorage`/`sessionStorage` khi đăng xuất; siết CORS allowlist trên Nginx và bổ sung security headers trên Vercel & Nginx.
- **Chuẩn hóa Luồng Đơn Hàng (Phương án B) & Cơ chế Hủy đơn / Hoàn Xu:**
  - **Không nhảy cóc qua Bếp Quán (`order-service` + `delivery-service` + `restaurant-service`):**
    - Tách rõ `paymentStatus` (`UNPAID`, `PAID`, `COD`, `FAILED`, `REFUND_PENDING`, `REFUNDED`) khỏi `Order.status`. Đơn `VNPAY` chưa thanh toán (`UNPAID`) không hiện trong hàng đợi bếp và không phát chuông quán cho tới khi `payment.success` xác nhận `PAID`.
    - Sự kiện `payment.success` / `order.paid` và đơn `COD` mới đều giữ nguyên đơn ở `PENDING` trong tab **`Đơn mới`** trên [`MerchantDashboard.jsx`](frontend/src/pages/MerchantDashboard.jsx) để Chủ quán tự bấm **`Xác nhận làm đơn`** (`PREPARING`) → **`Đã nấu xong - Báo tài xế lấy món`** (`FINDING_DRIVER` phát event RabbitMQ `order.ready`).
    - [`delivery-service/server.js`](services/delivery-service/server.js) lắng nghe `order.ready` thay vì `order.created`/`order.paid`, giữ chuyến giao hàng ở `FINDING_DRIVER` (`ENABLE_DELIVERY_SIMULATION=false` trên [`render.yaml`](render.yaml)) để Admin thao tác thật trên tab **Điều phối Giao hàng** của [`AdminDashboard.jsx`](frontend/src/pages/AdminDashboard.jsx) hoặc bấm **`Mô phỏng Tài xế (11s)`** (`POST /api/v1/deliveries/:id/simulate`). Xóa cơ chế tự động hoàn tất 45s trên `localStorage` tại [`OrdersPage.jsx`](frontend/src/pages/OrdersPage.jsx).
  - **Cơ chế Hủy đơn & Hoàn trả đồng bộ:**
    - **Khách hàng:** Hủy được đơn ở `PENDING` (trước khi quán nhận làm) tại [`OrderTracking.jsx`](frontend/src/pages/OrderTracking.jsx) & [`OrdersPage.jsx`](frontend/src/pages/OrdersPage.jsx); bị khóa hủy từ `PREPARING` trở đi.
    - **Chủ quán:** Có thể **Từ chối / Hủy đơn** ở tab `Đơn mới` hoặc **Hủy đơn (Sự cố)** ở tab `Đang chuẩn bị` trong modal [`MerchantDashboard.jsx`](frontend/src/pages/MerchantDashboard.jsx) (bị chặn từ `PICKED_UP`/`DELIVERING` trở đi).
    - Khi `CANCELLED`, [`orderController.js`](services/order-service/src/controllers/orderController.js) hoàn trả nguyên tử `coinDiscount` (`coinsRefunded` flag), gắn `REFUND_PENDING` cho VNPay đã `PAID`, phát `order.cancelled` để đóng chuyến `Delivery` nếu đang tìm tài xế, và gửi thông báo `SYSTEM` cho khách qua [`voucherIncentiveWorker.js`](services/restaurant-service/src/workers/voucherIncentiveWorker.js).
- **Đồng bộ 2 chiều Tài khoản User & Cửa hàng (`auth-service` ↔ `restaurant-service` ↔ `AdminDashboard.jsx`):**
  - Khi Admin xóa tài khoản tại [`authController.js`](services/auth-service/src/controllers/authController.js) (`adminDeleteUser`), hệ thống tự động xóa toàn bộ nhà hàng thuộc tài khoản đó trong `restaurant_db` và gọi endpoint nội bộ `DELETE /api/v1/stores/internal/by-owner/:ownerId` trên [`restaurantController.js`](services/restaurant-service/src/controllers/restaurantController.js) để làm sạch Redis Cache & phát SSE `store.deleted`.
  - Đồng bộ 2 chiều: `registerStore` bật `User.has_store = true`, `adminDeleteRestaurant` reset `has_store = false` khi hết quán, `adminGetUsers` gắn trực tiếp `linkedStore` + tự sửa `has_store`, `adminGetRestaurants` tự dọn quán mồ côi có `ownerId` nhưng user đã bị xóa (giữ nguyên quán mẫu không có `ownerId`) và đính kèm `ownerInfo`; cập nhật tên/SĐT User tự đồng bộ `representativeName` / `repPhone` sang quán liên kết.
- **Tích hợp chọn lọc cải tiến từ PR #1 & PR #2 (Giữ nguyên 100% Phương án B & Quy tắc hệ thống):**
  - **CI & Frontend Performance / Deep-link:** Thêm GitHub Actions CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) kiểm tra `npm test`, `npm run test:e2e`, build Frontend và chính sách không icon `Sparkles`; cấu hình `manualChunks` tại [`vite.config.js`](frontend/vite.config.js) + `React.lazy`/`Suspense` & `shouldBypassIntroGatekeeper` tại [`App.jsx`](frontend/src/App.jsx) giúp các đường dẫn `/orders/*`, `/checkout`, `/admin`, `/merchant`, `/profile`, `/group-order/*` mở thẳng không bị chặn bởi màn Intro.
  - **Voucher Preview/Redeem/Release, Cô lập Voucher cá nhân & Chống lách đơn hàng:** Thêm `POST /api/v1/vouchers/preview` (không tiêu hao quota tại [`voucherController.js`](services/restaurant-service/src/controllers/voucherController.js)) và `/internal/redeem`, `/internal/release`; ẩn & chặn 403 voucher `user_id` của người khác; cập nhật [`Checkout.jsx`](frontend/src/pages/Checkout.jsx) dùng `voucherApi.preview`, đồng bộ số dư Xu mới nhất khi tải trang và xử lý đơn `0đ` trực tiếp; [`orderController.js`](services/order-service/src/controllers/orderController.js) & [`groupOrderController.js`](services/order-service/src/controllers/groupOrderController.js) khóa whitelist `paymentMethod` (`VNPAY`/`COD`), ép sàn `shippingFee >= 16000`, trừ/hoàn nguyên tử `used_count` khi tạo/hủy đơn (`releaseOrderVoucherIfNeeded`, trường `voucherRedeemed`/`voucherReleased` trên [`Order.js`](services/order-service/src/models/Order.js)), và đánh dấu `paymentStatus: 'PAID'` cho đơn `0đ` (vẫn giữ `status: 'PENDING'` trong hàng đợi Bếp).
  - **State Machine Guard & Chống Race RabbitMQ Workers:** Tách [`orderEventWorker.js`](services/order-service/src/workers/orderEventWorker.js) (`ALLOWED_EVENT_TRANSITIONS`) & [`paymentEventWorker.js`](services/payment-service/src/workers/paymentEventWorker.js) giữ nguyên luồng Phương án B (`payment.success`/`order.paid` chỉ cập nhật `paymentStatus: 'PAID'`, không bỏ qua Bếp; `payment.failed` hoàn Xu & lượt Voucher); thêm F5 replay guard cho callback thất bại tại [`paymentController.js`](services/payment-service/src/controllers/paymentController.js); thêm `inFlightOrderIds` chống trùng đơn giao tại [`deliveryWorker.js`](services/delivery-service/src/workers/deliveryWorker.js); bổ sung bộ E2E & unit test [`decisionRouletteAndGroupOrder.test.js`](tests/e2e/decisionRouletteAndGroupOrder.test.js) & [`crossServiceHardening.test.js`](tests/e2e/crossServiceHardening.test.js).
- **Cô lập Database-per-Service tuyệt đối (Zero `useDb()` trên cả 5 Microservices):**
  - Loại bỏ 100% lệnh truy vấn chéo database `mongoose.connection.useDb(...)` khỏi mã nguồn và tests của cả 5 services (`auth-service`, `restaurant-service`, `order-service`, `payment-service`, `delivery-service`), thay thế hoàn toàn bằng **Internal HTTP APIs có xác thực** (`x-internal-service-key` / `x-internal-secret` dùng `INTERNAL_SERVICE_SECRET` hoặc `JWT_SECRET`) kết hợp đồng bộ sự kiện **RabbitMQ** giữa `order-service`, `payment-service`, `delivery-service` và `restaurant-service` (riêng `auth-service` ↔ `restaurant-service` giao tiếp trực tiếp qua Internal HTTP APIs).
  - **Nhóm Internal APIs đã bổ sung:**
    - `auth-service`: `GET /api/v1/auth/verify`, `POST /api/v1/auth/coins/reward`, `POST /api/v1/auth/internal/coins/deduct`, `POST /api/v1/auth/internal/users/batch`, `GET /api/v1/auth/internal/config/phone-verification`, `POST /api/v1/auth/internal/users/:id/store-sync`.
    - `restaurant-service`: `GET /api/v1/stores/internal/:id`, `GET /api/v1/stores/internal/owner-check`, `POST /api/v1/stores/internal/by-owners`, `POST /api/v1/stores/internal/sync-owner/:id`, `DELETE /api/v1/stores/internal/by-owner/:ownerId` (cùng `voucherRoutes` `/internal/redeem` & `/internal/release`).
    - `order-service`: `GET /api/v1/orders/internal/:id`, `GET /api/v1/orders/internal/by-store/:restaurantId`, `GET /api/v1/orders/internal/ready-queue`, `PATCH /api/v1/orders/internal/:id/sync-delivery-status`.
  - Cập nhật biến môi trường `AUTH_SERVICE_URL`, `RESTAURANT_SERVICE_URL`, `ORDER_SERVICE_URL`, `INTERNAL_SERVICE_SECRET` trên [`render.yaml`](render.yaml) và nâng cấp [`crossServiceHardening.test.js`](tests/e2e/crossServiceHardening.test.js) chạy 4 HTTP server nội bộ thực tế + chặn cứng `useDb()` ném lỗi nếu bị gọi.
- **Quản trị tài khoản Admin, Danh mục Quán, Topping & Đặt nhiều quán cùng lúc:**
  - Bổ sung Khóa/Mở khóa tài khoản có thời hạn & lý do, Xóa mềm giữ 7 ngày trước khi tự động xóa vĩnh viễn + Khôi phục tài khoản (`auth-service`, `AdminDashboard.jsx`), và CRUD + sắp xếp danh mục món ăn cho Chủ quán (`restaurantController.js`, `MerchantDashboard.jsx`).
  - Hỗ trợ chọn Size/Topping kiểu Shopee khi thêm món (`DishCustomizationModal.jsx`, `CartDrawerModal.jsx`), và cho phép **thêm/đặt món từ nhiều quán cùng lúc** không xóa giỏ cũ (`CartContext.jsx`, `OrdersPage.jsx`, `Checkout.jsx`), tự tách 1 đơn độc lập cho mỗi quán kèm tính ship/voucher/Xu riêng biệt từng quán.
- **Trợ lý AI Gemini riêng cho FoodFast (`FoodFastAssistant`):**
  - Backend [`aiAssistantController.js`](services/restaurant-service/src/controllers/aiAssistantController.js) + tri thức điều lệ [`foodfastKnowledge.md`](services/restaurant-service/src/config/foodfastKnowledge.md) cung cấp API `POST /api/v1/restaurants/ai/chat` dùng Gemini (`GEMINI_API_KEY`, model mặc định `gemini-3.5-flash-lite` kèm tự động fallback 404) gắn `systemInstruction` cứng, Grounding dữ liệu quán/món/voucher thật từ MongoDB và hậu kiểm lọc tên đối thủ bên thứ ba.
  - Frontend [`FoodFastAssistant.jsx`](frontend/src/components/FoodFastAssistant.jsx) hiển thị nút logo `/foodfast-logo.png` nổi góc dưới phải, mở hộp thoại hỏi nhanh/chat kèm link điều hướng nội bộ (`/restaurants/:id`, `/checkout`, `/orders`) và không dùng icon `Sparkles`.
