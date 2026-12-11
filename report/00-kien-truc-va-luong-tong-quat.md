# 00. KIẾN TRÚC TỔNG QUAN & LUỒNG LIÊN DỊCH VỤ (PHẦN CHUNG CẢ 3 THÀNH VIÊN)

> **Bắt buộc:** Cả 3 thành viên đều phải học thuộc tài liệu này trước khi đi sâu vào phân hệ của riêng mình. Khi giảng viên hỏi câu hỏi mở đầu kiểu *"Em giới thiệu kiến trúc đồ án của nhóm xem?"* hay *"Các service giao tiếp với nhau bằng cách nào?"*, bất kỳ thành viên nào cũng phải trả lời mạch lạc, thống nhất.

---

## 1. Bức tranh tổng thể & Tech Stack của FoodFast

**FoodFast** là nền tảng đặt đồ ăn trực tuyến xây dựng theo kiến trúc **Microservices kết hợp Event-Driven Architecture**, triển khai chính thức trên **AWS ECS Fargate (`ap-southeast-1`) + Application Load Balancer HTTPS (`https://lmh.id.vn`) + Service Connect DNS nội bộ + GitHub Actions OIDC CI/CD**, Cơ sở dữ liệu trên **MongoDB Atlas** (5 DB độc lập), Cache / Pub/Sub / Rate Limit trên **Upstash Redis**, Message Broker trên **RabbitMQ / CloudAMQP** (`RABBITMQ_PREFIX=aws`); môi trường phát triển dùng **Docker Compose + Nginx (`gateway/nginx.conf`)**, và giữ các tệp Render/Vercel cũ ở mức dự phòng.

```mermaid
flowchart LR
    CLIENT["React 18 + Vite + TailwindCSS<br/>(frontend/ — ECS Nginx :3000 / Dev :5173)"]
    GW["API Gateway<br/>AWS ALB HTTPS (lmh.id.vn)<br/>hoặc Nginx Local (:8080 -> :80)"]

    AUTH["Auth Service (:3005)<br/>auth_db"]
    REST["Restaurant Service (:3001)<br/>restaurant_db"]
    ORD["Order Service (:3002)<br/>order_db"]
    PAY["Payment Service (:3003)<br/>payment_db"]
    DEL["Delivery Service (:3004)<br/>delivery_db"]

    REDIS[("Redis Cache, Pub/Sub SSE & Rate Limit")]
    MQ[["RabbitMQ / CloudAMQP<br/>food_order_topic & foodfast_events<br/>(HMAC-SHA256 + x-correlation-id)"]]
    EXT["Third-Party APIs<br/>VNPay • Firebase Phone • Google OAuth<br/>Cloudinary • Open-Meteo • OSRM • Gemini AI"]

    CLIENT -->|"REST / Authenticated SSE<br/>(X-Correlation-Id)"| GW
    GW -->|"/api/v1/auth"| AUTH
    GW -->|"/api/v1/restaurants, /stores, /vouchers, /reviews, /notifications, /upload"| REST
    GW -->|"/api/v1/orders"| ORD
    GW -->|"/api/v1/payments"| PAY
    GW -->|"/api/v1/deliveries"| DEL

    AUTH <-->|"Internal HTTP (x-internal-service-key + cid)"| REST
    ORD <-->|"Internal HTTP"| REST
    ORD <-->|"Internal HTTP"| AUTH
    DEL -->|"Internal HTTP"| ORD
    PAY -->|"Internal HTTP"| ORD

    ORD <--> MQ
    PAY <--> MQ
    DEL <--> MQ
    REST <--> MQ

    AUTH --- REDIS
    REST --- REDIS
    ORD --- REDIS
    DEL --- REDIS

    AUTH -.-> EXT
    REST -.-> EXT
    PAY -.-> EXT
    DEL -.-> EXT
```

### Bảng bản đồ 5 Microservices & 5 Database độc lập

| Microservice | Thư mục nguồn | Port Local | Database MongoDB Atlas | Vai trò cốt lõi |
| :--- | :--- | :---: | :--- | :--- |
| **Auth Service** | `services/auth-service` | `3005` | `auth_db` | Đăng ký/Đăng nhập, JWT (`tokenVersion`), Email OTP, Google OAuth, Firebase Phone Auth, Sổ địa chỉ, Điểm danh & Ví Xu, Admin khóa/xóa mềm 7 ngày |
| **Restaurant Service** | `services/restaurant-service` | `3001` | `restaurant_db` | Quán ăn, Thực đơn, Danh mục & Topping, Voucher, Đánh giá Shopee-style, Thông báo chuông + **Redis Pub/Sub SSE**, Ví đối tác, Hòm Món Ngon, **Trợ lý AI Gemini (Distributed Rate Limit & Guardrail)** |
| **Order Service** | `services/order-service` | `3002` | `order_db` | Tạo đơn hàng (đơn lẻ, đa quán, đơn nhóm `GroupOrder`), công thức quyết toán (`settlementEngine.js`), quản lý trạng thái Phương án B, **Hoàn tiền VNPay thành Xu**, **Redis Pub/Sub Order/Group SSE** |
| **Payment Service** | `services/payment-service` | `3003` | `payment_db` | Tạo link thanh toán VNPay Sandbox (HMAC-SHA512), xác thực VNPay Return URL & chống F5 replay, xử lý COD, phát event thanh toán |
| **Delivery Service** | `services/delivery-service` | `3004` | `delivery_db` | Điều phối giao hàng (`FINDING_DRIVER` → `DELIVERED`), máy trạng thái vận đơn, tính cước động Surge Pricing + thời tiết Open-Meteo, Driver API |

### Bảng phân công 3 thành viên (đồng bộ theo [`BAO_CAO_CUOI_KY.docx`](../docs/report-cloud/BAO_CAO_CUOI_KY.docx))

| STT | Thành viên | MSSV | Phần việc phụ trách chính | Tài liệu chi tiết |
| :---: | :--- | :---: | :--- | :--- |
| 1 | **Nguyễn Minh Đại Dương** | `N23DCCN082` | Auth Service, Bảo mật phiên, Quản trị hệ thống *(+ Khám phá & Trợ lý AI Gemini)* | [`01-thanh-vien-1-auth-admin-ai.md`](./01-thanh-vien-1-auth-admin-ai.md) |
| 2 | **Đinh Trung Kiên** | `N23DCCN033` | Restaurant Service, Thực đơn, Voucher, Ví đối tác *(+ Giỏ hàng Đa quán & Đánh giá 1.000 Xu)* | [`02-thanh-vien-2-merchant-menu-cart-review.md`](./02-thanh-vien-2-merchant-menu-cart-review.md) |
| 3 | **Lê Mạnh Hùng** | `N23DCCN091` | Order, Payment, Delivery Service & **Hạ tầng AWS** *(ECS Fargate, ALB, CloudFormation, CI/CD)* | [`03-thanh-vien-3-order-payment-delivery.md`](./03-thanh-vien-3-order-payment-delivery.md) |

---

## 2. Nguyên tắc Database-per-Service tuyệt đối (Zero `useDb()`)

Đây là **điểm cộng rất lớn về mặt kiến trúc Microservices** mà cả 3 thành viên cần nhấn mạnh khi vấn đáp:

- **Vấn đề thường gặp ở đồ án sinh viên:** Nhiều hệ thống tự nhận là Microservices nhưng các service lại chọc trực tiếp vào database của nhau bằng `mongoose.connection.useDb('other_db')`, dẫn đến **tight coupling** (phụ thuộc chặt schema, vi phạm biên giới dữ liệu).
- **Cách FoodFast giải quyết:**
  - Loại bỏ **100% lệnh `useDb()`** trên toàn bộ 5 services.
  - Mỗi service chỉ có quyền đọc/ghi duy nhất 1 database của chính nó.
  - Khi cần dữ liệu hoặc tác động sang service khác, hệ thống sử dụng 2 kênh chuẩn:
    1. **Kênh đồng bộ (Internal HTTP APIs có xác thực):** Gắn header `x-internal-service-key` / `x-internal-secret` (dùng `INTERNAL_SERVICE_SECRET` hoặc fallback `JWT_SECRET`), đối chiếu bằng `crypto.timingSafeEqual` để chống timing attack.
       - `auth-service`: `GET /api/v1/auth/verify`, `POST /api/v1/auth/coins/reward`, `POST /api/v1/auth/internal/coins/deduct`, `POST /api/v1/auth/internal/users/batch`, `GET /api/v1/auth/internal/config/phone-verification`, `POST /api/v1/auth/internal/users/:id/store-sync`.
       - `restaurant-service`: `GET /api/v1/stores/internal/:id`, `GET /api/v1/stores/internal/owner-check`, `POST /api/v1/stores/internal/by-owners`, `POST /api/v1/stores/internal/sync-owner/:ownerId`, `POST /api/v1/stores/internal/suspend-by-owner/:ownerId`, `DELETE /api/v1/stores/internal/by-owner/:ownerId`, `POST /api/v1/vouchers/internal/redeem`, `POST /api/v1/vouchers/internal/release`.
       - `order-service`: `GET /api/v1/orders/internal/:id`, `GET /api/v1/orders/internal/by-store/:restaurantId`, `GET /api/v1/orders/internal/ready-queue`, `PATCH /api/v1/orders/internal/:id/sync-delivery-status`.
    2. **Kênh bất đồng bộ (RabbitMQ Events):** Phát sự kiện qua Topic Exchange để các service khác xử lý độc lập không gây nghẽn chuỗi request.
  - **Bằng chứng kiểm chứng:** Trong [`tests/e2e/crossServiceHardening.test.js`](../tests/e2e/crossServiceHardening.test.js), bộ test cố tình gài spy chặn cứng `mongoose.connection.useDb()` ném lỗi nếu có bất kỳ service nào gọi chéo DB.

---

## 3. Giao tiếp Bất đồng bộ (RabbitMQ) & Đồng bộ Realtime (SSE)

### 3.1 Bản đồ Sự kiện RabbitMQ (Topic Exchange)
Hệ thống dùng 2 Topic Exchange chính: `food_order_topic` (mặc định cho vòng đời đơn hàng, thanh toán, vận chuyển) và `foodfast_events` (cho sự kiện đánh giá `review.submitted`, có fallback sang `food_order_topic`). Mọi message xuất đi đều được ký **HMAC-SHA256** (`signAmqpPayload` / `verifyAmqpPayload` trong `src/rabbitmq.js`) để chống giả mạo sự kiện.

| Routing Key | Bên phát (Publisher) | Bên nhận (Consumer / Queue) | Hành động thực thi |
| :--- | :--- | :--- | :--- |
| `order.created` | `order-service` | `payment-service` (`paymentEventWorker.js`), `restaurant-service` (`q.restaurant_rt_order_created`) | Tạo bản ghi Payment COD nếu là COD; bắn chuông SSE tới Chủ quán (chỉ bắn ngay với COD, **chặn chuông với VNPay `UNPAID`**) |
| `payment.success` / `order.paid` | `payment-service` | `order-service` (`orderEventWorker.js`) | Cập nhật `Order.paymentStatus = 'PAID'` (giữ nguyên `status: 'PENDING'` theo Phương án B — không bỏ qua Bếp) rồi phát `order.status_updated` |
| `payment.failed` | `payment-service` | `order-service` (`orderEventWorker.js`) | Chuyển đơn sang `CANCELLED`, hoàn Xu (`creditUserCoins`) và hoàn lượt Voucher (`releaseOrderVoucherIfNeeded`) |
| `order.ready` | `order-service` (khi quán bấm nấu xong) | `delivery-service` (`deliveryWorker.js`) | Khởi tạo bản ghi `Delivery` ở trạng thái `FINDING_DRIVER`, chống tạo trùng bằng `inFlightOrderIds` |
| `order.cancelled` | `order-service` | `delivery-service`, `restaurant-service` (`q.restaurant_rt_order_cancelled`) | Đóng chuyến `Delivery` nếu đang tìm tài xế; gửi thông báo `SYSTEM` cho khách nếu quán hủy đơn |
| `delivery.created` / `delivery.driver_assigned` / `delivery.delivering` / `order.completed` | `delivery-service` | `order-service` (`orderEventWorker.js`), `restaurant-service` | Cập nhật tiến độ đơn hàng qua State Machine Guard (`ALLOWED_EVENT_TRANSITIONS`), bắn SSE realtime; khi `DELIVERED`/`order.completed` tự tạo thông báo mời đánh giá nhận 1.000 Xu (hạn 7 ngày) |
| `review.submitted` | `restaurant-service` (`reviewController.js`) | `restaurant-service` (`voucherIncentiveWorker.js` - `q.voucher_incentive`) | Đánh giá `<= 2 sao` tặng mã đền bù `SORRY-XXXXXX` (giảm 20%); đánh giá `5 sao` tặng mã tri ân `THANKYOU-XXXXXX` (giảm 10%) |

### 3.2 Vì sao dùng SSE (Server-Sent Events) thay vì Polling hay truyền `?token=` trên URL?
- **Realtime 1 chiều Server → Client:** Các màn hình `MerchantDashboard`, `AdminDashboard`, `OrderTracking`, `NotificationBell` cần nhận tin ngay lập tức khi có đơn mới hoặc đổi trạng thái mà không phải F5.
- **Bảo mật SSE:** `EventSource` mặc định của trình duyệt không hỗ trợ gắn header `Authorization`, buộc nhiều app phải đưa JWT lên query string `?token=...` (dễ lộ qua access log / lịch sử trình duyệt). FoodFast đã viết hàm **Authenticated Fetch SSE** trong [`frontend/src/utils/realtimeSync.js`](../frontend/src/utils/realtimeSync.js) dùng `fetch()` stream kèm header `Authorization: Bearer <token>` và cô lập phòng SSE riêng tư (`/my-store/stream`, `/admin/stream`, `/orders/stream`).

### 3.3 Distributed Tracing (`X-Correlation-Id`) & Đồng bộ SSE đa Replica qua Redis Pub/Sub (2A)
- **Distributed Tracing (`X-Correlation-Id`):**
  - Mỗi service có module độc lập `src/utils/correlation.js` sử dụng `AsyncLocalStorage` tích hợp sẵn của Node.js (0 dependency mới, 0 import chéo giữa các service).
  - [`frontend/src/api/client.js`](../frontend/src/api/client.js) tự gắn `X-Correlation-Id` cho mọi request từ trình duyệt; cả 5 `app.js` và [`gateway/nginx.conf`](../gateway/nginx.conf) chạy `correlationMiddleware` + mở CORS `exposedHeaders: ['X-Correlation-Id']`.
  - Toàn bộ Internal HTTP calls (`getCorrelationHeaders()`) và mọi message RabbitMQ (`properties.correlationId` + `headers['x-correlation-id']` trong `publishEvent`/`setupConsumer`) tự động lan truyền mã này để truy vết trọn vẹn một đơn hàng trên AWS CloudWatch Logs (`[cid=...]`).
- **Redis Pub/Sub SSE Backplane (`restaurant-service` & `order-service`):**
  - Khi AWS ECS Auto Scaling chạy nhiều container (`1 → 3` tasks), khách hàng/chủ quán có thể giữ kết nối SSE trên Task A trong khi API ghi/RabbitMQ event rơi vào Task B.
  - [`services/restaurant-service/src/config/redis.js`](../services/restaurant-service/src/config/redis.js) + [`realtimeHub.js`](../services/restaurant-service/src/utils/realtimeHub.js) (kênh `foodfast:<prefix>:sse:restaurant`) và [`services/order-service/src/config/redis.js`](../services/order-service/src/config/redis.js) + [`realtimeHub.js`](../services/order-service/src/utils/realtimeHub.js) (kênh `foodfast:<prefix>:sse:order`) luôn **publish lên Redis Pub/Sub kể cả khi local có `0` SSE client**, gắn `INSTANCE_ID` để lọc chống lặp 2 lần, tự hồi phục kết nối subscriber và tự fallback về RAM nếu Redis mất kết nối.
- **Distributed AI Rate Limit trên Redis:** Endpoint `POST /api/v1/restaurants/ai/chat` dùng `incrementRateLimit` (`INCR` + `PEXPIRE`, ngưỡng `15 req/phút/IP`) trên Upstash Redis để chặn spam đồng nhất toàn cụm ECS thay vì đếm rời rạc trong RAM từng container (vẫn giữ RAM fallback khi Redis offline).

---

## 4. API Gateway, Hạ tầng Triển khai & Bảo mật (STRIDE)

1. **API Gateway & Hạ tầng Cloud AWS ECS Fargate (Chính thức):**
   - **AWS Production (`https://lmh.id.vn`):** Định nghĩa bằng CloudFormation tại [`aws/01-foundation.yaml`](../aws/01-foundation.yaml) (VPC Public Subnets, 6 ECR repos, Application Load Balancer HTTPS 443 chuyển hướng `/api/v1/*` về 5 Target Groups + `idle_timeout=180s` + stickiness cho Frontend/Socket.IO), [`aws/02-ecs-services.yaml`](../aws/02-ecs-services.yaml) (6 ECS Fargate services + Auto Scaling + CloudWatch Alarms, Service Connect DNS nội bộ `http://auth-service:3005`, `http://restaurant-service:3001`, `http://order-service:3002`, `RABBITMQ_PREFIX=aws`, `ENABLE_DELIVERY_SIMULATION=false`, tiêm SSM `REDIS_URL` vào `auth`, `restaurant`, `order`, `delivery`), [`aws/03-ops-and-cicd.yaml`](../aws/03-ops-and-cicd.yaml) + [`.github/workflows/deploy-aws.yml`](../.github/workflows/deploy-aws.yml) (GitHub OIDC rolling deploy tự động), và [`frontend/nginx.aws.conf`](../frontend/nginx.aws.conf) (security headers + cache ảnh tĩnh 7 ngày).
   - **Local & Dự phòng:** Docker Compose dùng Nginx (`gateway/nginx.conf`, cổng `8080 -> 80`) với CORS allowlist (`localhost` / `*.vercel.app` / `lmh.id.vn`), giới hạn body `20M` và security headers; các file `render.yaml`, `vercel.json`, `frontend/vercel.json` vẫn được giữ trong repo để tham chiếu dự phòng.
2. **Các lớp phòng thủ bảo mật chính (đã kiểm toán & vá toàn diện):**
   - **Authentication & Session (Thu hồi phiên Realtime 3 lớp):** JWT ký bằng `JWT_SECRET` (không hardcode fallback ngoài `NODE_ENV=test`), gắn `User.tokenVersion` và kết hợp 3 lớp bảo vệ: (1) 4 backend (`order`, `payment`, `restaurant`, `delivery`) gọi trực tiếp `GET /api/v1/auth/verify` **fail-closed (`503`)** cho thao tác ghi nhạy cảm; (2) `auth-service` cung cấp SSE [`sessionHub.js`](../services/auth-service/src/utils/sessionHub.js) (`GET /api/v1/auth/session/stream` qua Nginx/ALB tắt buffering) bắn `session.revoked` tức thì khi Admin xóa/khóa/đổi role hoặc đổi/reset mật khẩu; (3) Frontend (`client.js`, `realtimeSync.js`, `AuthContext.jsx`) tự xóa giỏ/token, lưu `foodfast_auth_notice` và đẩy về `/login` hiển thị lý do thu hồi.
   - **Authorization & Anti-IDOR:** Kiểm tra sở hữu tài nguyên (chỉ chủ đơn / chủ quán / Admin mới xem hoặc thao tác đơn; cô lập voucher cá nhân theo `user_id`; khóa role `ADMIN` không cho đăng ký quán).
   - **Data Integrity & Concurrency:** Chặn Mass-Assignment (không cho client tự gửi `wallet`, `commissionRate`, `totalPrice` giả), xác thực lại toàn bộ giá món/voucher/Xu ở backend `orderController.js`, chống race condition bằng `clientRequestId` (idempotency), atomic `$inc` MongoDB / Redis quota và `inFlightOrderIds`.
   - **Input, Injection & AI Guardrail Defense:** Middleware `sanitizeNoSql` lọc toàn bộ key chứa `$` và `.` trên `req.body`, `req.query`, `req.params`; thoát ký tự đặc biệt chống NoSQL `$regex` injection; allowlist MIME/URL cho Cloudinary upload; và bộ lọc **AI Guardrail** (`geminiClient.js`) chặn Prompt Injection, Jailbreak nhập vai/tiểu thuyết, giải mã Base64 khả nghi, Indirect Injection (`<untrusted_catalog_data>`) và rò rỉ bí mật.

---

## 5. Hệ thống Kiểm thử Tự động (Automated Testing)

Cả 3 thành viên phải nắm cách chạy và giải thích ý nghĩa của 3 lệnh kiểm thử sau:

| Lệnh | Script / Công cụ | Phạm vi kiểm chứng |
| :--- | :--- | :--- |
| `npm test` | `scripts/run-all-tests.js` (Jest + Supertest) | Chạy lần lượt unit/integration test của cả 5 microservices (`auth`, `restaurant`, `order`, `payment`, `delivery`), in ra bảng Test Matrix tổng hợp (`5/5 PASS`) |
| `npm run test:e2e` | `jest tests/e2e --detectOpenHandles --forceExit` | Chạy **9 bộ E2E test suites (60 tests, 0 open handles)**: [`crossServiceHardening.test.js`](../tests/e2e/crossServiceHardening.test.js) (4 HTTP server thật + khóa `useDb()`), [`decisionRouletteAndGroupOrder.test.js`](../tests/e2e/decisionRouletteAndGroupOrder.test.js), [`distributedTracing.test.js`](../tests/e2e/distributedTracing.test.js) (`X-Correlation-Id` qua 5 services + RabbitMQ), [`redisPubSubAndRateLimit.test.js`](../tests/e2e/redisPubSubAndRateLimit.test.js) (SSE đa replica & Distributed AI Rate Limit), [`awsInfrastructureAudit.test.js`](../tests/e2e/awsInfrastructureAudit.test.js), [`paymentOrderSyncAndRabbitPrefix.test.js`](../tests/e2e/paymentOrderSyncAndRabbitPrefix.test.js), [`storeMenuFiltering.test.js`](../tests/e2e/storeMenuFiltering.test.js), [`todayDeals.test.js`](../tests/e2e/todayDeals.test.js) và [`frontendResilience.test.js`](../tests/e2e/frontendResilience.test.js) |
| `npm run build --prefix frontend` | Vite 5 + Rollup | Kiểm tra bundle production, code-splitting (`manualChunks`), đảm bảo không lỗi cú pháp/import và chính sách `SPARKLES_COUNT=0` |
