# 03. SỔ TAY ÔN TẬP & VẤN ĐÁP — THÀNH VIÊN 3: LÊ MẠNH HÙNG (`N23DCCN091`)
## Phân hệ: Order, Payment, Delivery Service & Hạ tầng AWS (ECS Fargate, ALB, CloudFormation, CI/CD)

> **Thành viên phụ trách:** **Lê Mạnh Hùng — `N23DCCN091`**
> **Phạm vi phụ trách (theo `BAO_CAO_CUOI_KY.docx`):** Bạn làm chủ cả **"xương sống giao dịch và dòng tiền"** gồm 3 microservices (`order-service`, `payment-service`, `delivery-service` — gồm API thống kê doanh thu quán theo ngày/tháng/năm, Luồng Phương án B, VNPay Sandbox, Quyết toán, Surge Pricing & Bản đồ) **LẪN toàn bộ Hạ tầng Đám mây AWS & CI/CD** của FoodFast (`https://lmh.id.vn` — VPC, ALB HTTPS, 6 ECS Fargate Services, Service Connect, SSM Parameter Store, CloudWatch/SNS/Budgets, CloudFormation `aws/01..03*.yaml`, GitHub Actions OIDC `.github/workflows/deploy-aws.yml`, `frontend/Dockerfile.aws`, `frontend/nginx.aws.conf`, `gateway/nginx.conf`, `docker-compose.yml`).

---

## 1. Bản đồ File Mã nguồn Cần Thuộc lòng

### 1.1 Backend (`order-service`, `payment-service`, `delivery-service`)
| Service / File | Nhiệm vụ & Hàm trọng yếu cần mở ngay khi bị hỏi |
| :--- | :--- |
| `services/order-service/src/models/Order.js` & `GroupOrder.js` | Schema đơn hàng: tách bạch `status` (`PENDING` → `PREPARING` → `READY`/`FINDING_DRIVER` → `DRIVER_ASSIGNED` → `PICKED_UP` → `DELIVERING` → `DELIVERED`/`CANCELLED`) và `paymentStatus` (`UNPAID`/`PAID`/`COD`/`FAILED`/`REFUND_PENDING`/`REFUNDED`), cùng `clientRequestId`, `coinDiscount`, `coinsRefunded`, `vnpayRefundedToCoins`, `vnpayRefundCoinsAmount`, `voucherRedeemed`, `voucherReleased`, `storeVoucherDiscount`, `platformVoucherDiscount`, `shippingDiscount`, `voucherApplyTo` (`FOOD`/`SHIPPING`), `shippingFee`. |
| `services/order-service/src/controllers/orderController.js` | `createOrder` (idempotency theo `clientRequestId`, gọi `restaurant-service` xác thực trạng thái quán + giá món có/không topping, redeem voucher nguyên tử, trừ Xu qua `auth-service`, rollback nếu lỗi), `updateOrderStatus` (phân quyền Admin/Driver/Merchant/Customer, luật hủy đơn, hoàn Xu + **quy đổi tiền VNPay `PAID` thành Xu**, hoàn Voucher, phát `order.ready`/`order.cancelled`), `getRestaurantRevenueStats` (thống kê doanh thu thật theo Ngày/Tháng/Năm & khoảng lịch giờ VN `+07:00`, gọi Internal HTTP lấy cấu hình quán & tính quyết toán), `modifyOrderItems`, `streamOrders`, 4 Internal APIs (`internalGetOrderById`, `internalGetOrdersByStore`, `internalGetReadyQueue`, `internalSyncDeliveryStatus`). |
| `services/order-service/src/controllers/groupOrderController.js` | Đặt đơn nhóm ("Lập kèo ăn trưa"): `createGroupRoom`, `joinGroupRoom`, `addGroupItem`, `removeGroupItem`, `lockGroupRoom`, `checkoutGroupRoom`, `streamGroupRoom` (SSE realtime đồng bộ giỏ nhóm). |
| `services/order-service/src/config/redis.js` & `utils/realtimeHub.js` | **Redis Pub/Sub SSE Backplane** cho `order-service` (`foodfast:<prefix>:sse:order`, `rediss://` TLS Upstash, lọc chống lặp theo `INSTANCE_ID`, luôn publish kể cả khi local `clients.size === 0`) giúp `emitOrderEvent` và `emitGroupOrderEvent` đồng bộ tức thì xuyên ECS tasks kèm fallback RAM. |
| `services/order-service/src/utils/settlementEngine.js` | Động cơ quyết toán tài chính `calculateMerchantSettlement(order, store)`: chiết khấu sàn `25%`, thuế khấu trừ hộ `1% GTGT + 0.5% TNCN = 1.5%` cho `HOUSEHOLD`/`INDIVIDUAL`, phân biệt `STORE` vs `PLATFORM` voucher. |
| `services/order-service/src/workers/orderEventWorker.js` | Lắng nghe RabbitMQ (`payment.success`, `order.paid`, `payment.failed`, `delivery.*`, `order.completed`), áp `ALLOWED_EVENT_TRANSITIONS` (chống event trễ/lặp ghi đè ngược `DELIVERED`/`CANCELLED`). |
| `services/payment-service/src/services/vnpayService.js` | `sortObject`, `createVNPayUrl` (`vnp_Amount = Math.round(amount * 100)`, ký **HMAC-SHA512**), `verifyVNPayReturn` (đối chiếu `vnp_SecureHash` bằng `crypto.timingSafeEqual` chống Timing Attack). |
| `services/payment-service/src/controllers/paymentController.js` | `createVNPayPaymentUrl` (xác thực `Order.totalPrice` thực từ `order-service`), `vnpayReturn` (kiểm chữ ký, idempotency guard nếu đã `SUCCESS`, kiểm khớp `existingPayment.amount` vs `vnp_Amount`, chống F5 replay callback thất bại, bắn `payment.success`/`order.paid` hoặc `payment.failed`). |
| `services/payment-service/src/workers/paymentEventWorker.js` | Lắng nghe `order.created` để tự khởi tạo bản ghi `Payment` cho đơn `COD`. |
| `services/delivery-service/src/workers/deliveryWorker.js` | Lắng nghe `order.ready` (không nghe `order.created`/`order.paid` để tuân thủ Phương án B), chống tạo trùng bằng `inFlightOrderIds` (Set) + `Delivery.findOne`, dừng ở `FINDING_DRIVER` khi `ENABLE_DELIVERY_SIMULATION=false`. |
| `services/delivery-service/src/services/deliveryStateMachine.js` | `VALID_TRANSITIONS` (`FINDING_DRIVER` → `DRIVER_ASSIGNED` → `PICKED_UP` → `DELIVERING` → `COMPLETED`/`DELIVERED`), đồng bộ 2 kênh: phát RabbitMQ + gọi HTTP `PATCH /api/v1/orders/internal/:id/sync-delivery-status`. |
| `services/delivery-service/src/controllers/deliveryController.js` | Driver/Admin APIs: `acceptDelivery`, `pickUpDelivery`, `completeDelivery`, `updateLocation`, `simulateDelivery` (mô phỏng 11s theo yêu cầu Admin), `toggleAutoSimulation`, `getShippingFee`, `deleteDelivery`. |
| `services/delivery-service/src/utils/pricingEngine.js` & `weatherService.js` | Tính cước động Surge Pricing (khoảng cách, giờ VN `Asia/Ho_Chi_Minh`, thời tiết Open-Meteo), khóa cờ mock `x-mock-hour`/`x-simulate-rain` ở production. |
| `services/order-service`, `payment-service`, `delivery-service` — `src/utils/correlation.js` | Module `AsyncLocalStorage` độc lập lan truyền `X-Correlation-Id` xuyên suốt HTTP nội bộ và RabbitMQ (`properties.correlationId` + `headers['x-correlation-id']`). |

### 1.2 Frontend (`frontend/src/`)
| File | Vai trò UI & Logic |
| :--- | :--- |
| `frontend/src/pages/Checkout.jsx` | Thanh toán **Đa quán** (`activeGroups`, `selectedStoreIds` tick chọn quán, `?store=` đặt riêng 1 quán), tính khoảng cách & phí ship riêng từng quán (`shippingByStoreMap`), áp Voucher riêng từng quán (`appliedVouchersByStore`, hiển thị tách bạch **Giảm phí vận chuyển** cho mã `FREE_SHIPPING`/`FREESHIP*` vs giảm tiền món), phân bổ FoodFast Xu (`coinAllocationByStore`), tạo 1 đơn/quán (`clientRequestId` riêng từng đơn, `toPersistableOrderImage`), Box Demo Surge Pricing (6 nút gồm **Nắng ráo (+0k)** & **Giờ thường 15h (+0k)** so sánh trực tiếp). |
| `frontend/src/pages/OrdersPage.jsx` | 4 tab quản lý đơn của khách: **Đang đến**, **Lịch sử**, **Đơn nháp/Giỏ hàng** (nhóm theo quán), **Đánh giá** (gửi đánh giá nhận 1.000 Xu). |
| `frontend/src/pages/OrderTracking.jsx` | Theo dõi đơn realtime (SSE), hiển thị Timeline chuẩn Phương án B, bản đồ Leaflet + đường đi OSRM (`geocoding.js`, `deliveryEstimate.js`), nút **Hủy đơn** (khi `PENDING`) và **Thanh toán lại VNPay** (`handleRetryVNPay` cho đơn `VNPAY` `UNPAID`). |
| `frontend/src/pages/GroupOrderPage.jsx` | Phòng đặt đơn nhóm chia sẻ mã phòng `roomCode`, đồng bộ món của các thành viên qua SSE, trưởng nhóm khóa phòng và checkout. |
| `frontend/src/components/AddressPickerModal.jsx` & `frontend/src/utils/pricingEngine.js` | Chọn vị trí trên bản đồ OpenStreetMap/Leaflet + tìm địa chỉ Nominatim/Photon + tính phí ship động phía Client (ngưỡng mưa thực tế Open-Meteo `>= 0.2 mm`). |

### 1.3 Hạ tầng AWS, API Gateway & CI/CD (`aws/`, `.github/workflows/`, `gateway/`)
| File | Nhiệm vụ & Cấu hình trọng yếu cần mở ngay khi bị hỏi |
| :--- | :--- |
| `aws/01-foundation.yaml` | CloudFormation Stack nền tảng (`ap-southeast-1`): VPC Public Subnets, Security Groups, 6 kho ảnh **Amazon ECR**, **Application Load Balancer (ALB)** HTTPS 443 (`https://lmh.id.vn`, chứng chỉ ACM, `idle_timeout=180s` cho SSE, Stickiness cho Frontend & Socket.IO), Listener Rules định tuyến `/api/v1/*` tới 5 Target Groups, và namespace **ECS Service Connect** nội bộ. |
| `aws/02-ecs-services.yaml` | CloudFormation Stack dịch vụ: 6 **Amazon ECS Fargate** Services (`frontend`, `auth`, `restaurant`, `order`, `payment`, `delivery`), Auto Scaling (`1 → 3` tasks theo CPU/RAM), Deployment Circuit Breaker (tự rollback nếu container mới lỗi), Service Connect DNS nội bộ (`http://auth-service:3005`, `http://restaurant-service:3001`, `http://order-service:3002`), tiêm biến bí mật từ **AWS SSM Parameter Store** (`REDIS_URL`, `MONGO_URI_*`, `JWT_SECRET`, `INTERNAL_SERVICE_SECRET`...), `RABBITMQ_PREFIX=aws`, `ENABLE_DELIVERY_SIMULATION=false`, CloudWatch Log Groups & Alarms. |
| `aws/03-ops-and-cicd.yaml` | CloudFormation Stack vận hành & bảo mật CI/CD: **AWS Budgets** + **SNS** cảnh báo chi phí và **IAM Role GitHub OIDC** (xác thực không cần lưu `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` tĩnh trên GitHub). |
| `.github/workflows/deploy-aws.yml` & `.github/workflows/ci.yml` | Pipeline CI/CD tự động: chạy `npm test` + `npm run test:e2e` + `vite build` + kiểm tra chính sách `SPARKLES_COUNT=0`, sau đó dùng OIDC build/push 6 Docker images lên ECR và rolling-update 6 ECS Fargate services không downtime. |
| `frontend/Dockerfile.aws` & `frontend/nginx.aws.conf` | Multi-stage Docker build (Node 20 → Nginx Alpine :3000) cho Frontend trên ECS; cấu hình SPA fallback `try_files`, security headers và `Cache-Control: public, max-age=604800` (7 ngày) cho tài nguyên tĩnh/WebP. |
| `gateway/nginx.conf` & `docker-compose.yml` | API Gateway cục bộ (cổng `8080 -> 80`) với CORS allowlist (`map $http_origin $cors_origin`), proxy SSE tắt buffering (`proxy_buffering off`), chuyển tiếp `X-Correlation-Id`, giới hạn body `20M`; chạy toàn bộ stack bằng Docker Compose (đồng thời giữ `render.yaml`/`vercel.json` làm dự phòng tham chiếu). |
| `tests/e2e/awsInfrastructureAudit.test.js` | Bộ kiểm thử tự động kiểm tra tính nhất quán của `aws/01..03*.yaml`, `.github/workflows/deploy-aws.yml`, Service Connect DNS và không rò rỉ secret. |

---

## 2. Giải thích Sâu 7 Luồng Nghiệp vụ, Công thức & Hạ tầng AWS Cốt lõi

### Luồng 1: Luồng Đơn hàng Chuẩn (Phương án B — Không nhảy cóc qua Bếp Quán)
Đây là luồng nghiệp vụ quan trọng nhất của toàn bộ đồ án. **Tuyệt đối phải thuộc sơ đồ chuyển trạng thái này:**

```mermaid
stateDiagram-v2
    [*] --> PENDING_UNPAID: Tạo đơn VNPAY (paymentStatus=UNPAID, chưa báo Bếp)
    [*] --> PENDING_COD: Tạo đơn COD (paymentStatus=COD, báo Bếp ngay)
    PENDING_UNPAID --> PENDING_PAID: VNPay Return (00) -> payment.success (chỉ đổi paymentStatus=PAID, KHÔNG bỏ qua Bếp!)
    PENDING_UNPAID --> CANCELLED: payment.failed hoặc Khách hủy
    PENDING_COD --> CANCELLED: Khách hủy (trước khi quán nhận) hoặc Quán từ chối
    PENDING_PAID --> CANCELLED: Khách hủy (trước khi quán nhận) hoặc Quán từ chối
    PENDING_COD --> PREPARING: Chủ quán bấm "Xác nhận làm đơn"
    PENDING_PAID --> PREPARING: Chủ quán bấm "Xác nhận làm đơn"
    PREPARING --> CANCELLED: Chủ quán hủy do sự cố (Khách KHÔNG tự hủy được!)
    PREPARING --> FINDING_DRIVER: Chủ quán bấm "Đã nấu xong" -> bắn RabbitMQ "order.ready"
    FINDING_DRIVER --> DRIVER_ASSIGNED: Tài xế / Admin nhận cuốc
    DRIVER_ASSIGNED --> PICKED_UP: Tài xế lấy món tại quán
    PICKED_UP --> DELIVERING: Đang giao hàng
    DELIVERING --> DELIVERED: Giao xong -> Quyết toán Ví + Thông báo đánh giá 1.000 Xu
```

- **Điểm đắt giá của Phương án B:**
  1. Tách riêng 2 biến trạng thái `Order.status` (tiến độ bếp/giao vận) và `Order.paymentStatus` (tiến độ tiền nong).
  2. Khi nhận `payment.success` / `order.paid`, `orderEventWorker.js` **CHỈ cập nhật `paymentStatus: 'PAID'`**, giữ nguyên `status: 'PENDING'` để Chủ quán tự bấm **Xác nhận làm đơn** (`PREPARING`) rồi mới bấm **Đã nấu xong** (`FINDING_DRIVER`, phát event `order.ready`).
  3. `delivery-service` chỉ lắng nghe `order.ready` (không lắng nghe `order.created`/`order.paid`), nên tài xế chỉ được điều phối **sau khi quán thực sự nấu xong**.
  4. Trên cấu hình AWS ECS ([`aws/02-ecs-services.yaml`](../aws/02-ecs-services.yaml), cũng giữ trên `render.yaml` dự phòng), `ENABLE_DELIVERY_SIMULATION="false"` để đơn dừng thật ở `FINDING_DRIVER` cho Admin/Tài xế thao tác thật (hoặc bấm nút **Mô phỏng Tài xế (11s)** khi cần demo nhanh).

### Luồng 2: Thanh toán Đa quán (`Checkout.jsx`) & Tạo Đơn An toàn (`createOrder`)
- **Vì sao backend vẫn giữ 1 `Order` = 1 `restaurantId` thay vì nhồi nhiều quán vào 1 `Order`?**
  - Vì mỗi quán có 1 Bếp xử lý độc lập, 1 tọa độ lấy hàng (OSRM pickup), 1 công thức quyết toán ví (`settlementEngine.js`) và 1 chuyến giao vận riêng.
- **Cách `Checkout.jsx` xử lý khi khách chọn 2–3 quán cùng lúc:**
  1. Tính khoảng cách và `calculateShippingFee` song song (`Promise.all`) lưu vào `shippingByStoreMap[restaurantId]`.
  2. Cho phép áp **Voucher riêng cho từng quán** (`appliedVouchersByStore`), chặn áp trùng cùng 1 mã lên 2 quán trong cùng đợt.
  3. Phân bổ **FoodFast Xu** tuần tự qua các quán (`coinAllocationByStore`) sao cho tổng Xu trừ không vượt quá `userCoins` và không vượt tiền món sau voucher của mỗi quán.
  4. Vòng lặp tạo từng đơn độc lập qua `orderApi.create` với `clientRequestId = ${baseId}_${idx}` khác nhau; quán nào tạo xong lập tức gọi `clearRestaurantCart(group.restaurantId)` (nếu quán thứ 2 lỗi mạng, quán thứ 1 đã được xóa khỏi giỏ nên bấm lại không bao giờ bị đặt trùng).
  5. Nếu chọn `VNPAY` cho nhiều quán: mở cổng VNPay cho đơn đầu tiên; các đơn chưa thanh toán tiếp theo nằm trong `/orders?tab=active` và có sẵn nút **Thanh toán lại VNPay** (`handleRetryVNPay` ở `OrderTracking.jsx`).
- **Xác thực chống giả mạo phía Server (`orderController.createOrder`):**
  - Chặn `paymentMethod` ngoài whitelist (`VNPAY`, `COD`), ép sàn `shippingFee >= 16000`.
  - Gọi `restaurant-service` xác minh quán đang `ACTIVE`, mở cửa, không bận và đối chiếu giá từng món.
  - Gọi `restaurant-service` (`/vouchers/internal/redeem`) trừ lượt voucher, gọi `auth-service` (`/internal/coins/deduct`) trừ Xu. Nếu bước sau lỗi hoặc `Order.save()` lỗi → tự động **rollback** hoàn lại Xu (`creditUserCoins`) và hoàn lượt Voucher (`/vouchers/internal/release`)!

### Luồng 3: Công thức Quyết toán Tài chính (`settlementEngine.js`)
**Học thuộc lòng công thức và 2 ví dụ số học dưới đây để trả lời giảng viên trong 10 giây:**

$$\text{taxableRevenue} = \max(0,\; \text{grossFoodTotal} - \text{storeVoucherDiscount})$$

$$\text{platformCommission} = \text{round}(\text{taxableRevenue} \times \text{commissionRate})$$

$$\text{withholdingTax} = \begin{cases} \text{round}(\text{taxableRevenue} \times 1\%) + \text{round}(\text{taxableRevenue} \times 0.5\%) & \text{nếu Hộ KD / Cá nhân} \\ 0 & \text{nếu Doanh nghiệp} \end{cases}$$

$$\text{Tiền Quán Nhận} = (\text{taxableRevenue} - \text{platformCommission}) - \text{withholdingTax} + \text{packagingFee}$$

- **Ví dụ 1 — Đơn 100.000đ, dùng Voucher của QUÁN (`STORE`) giảm 20.000đ, Hộ kinh doanh (chiết khấu 25%):**
  - `taxableRevenue` = `100.000 - 20.000` = **`80.000đ`** *(Voucher Quán được giảm trừ trực tiếp vào doanh thu tính chiết khấu & thuế!)*
  - Chiết khấu sàn (25%): `80.000 × 25%` = `20.000đ`
  - Thuế khấu trừ hộ (1% GTGT + 0,5% TNCN = 1,5%): `800 + 400` = `1.200đ`
  - **Tiền Quán Nhận** = `80.000 - 20.000 - 1.200` = **`58.800đ`**
- **Ví dụ 2 — Đơn 100.000đ, dùng Voucher của SÀN (`PLATFORM`, ví dụ `FOODFAST10`) giảm 20.000đ, Hộ kinh doanh:**
  - `storeVoucherDiscount` = `0đ` → `taxableRevenue` vẫn là **`100.000đ`** *(Sàn tự bù 20.000đ cho khách!)*
  - Chiết khấu sàn (25%): `25.000đ`; Thuế (1,5%): `1.500đ`
  - **Tiền Quán Nhận** = `100.000 - 25.000 - 1.500` = **`73.500đ`**

### Luồng 4: Thanh toán VNPay Sandbox & Bảo mật Chống Giả mạo Callback
1. `createVNPayPaymentUrl`: Bắt buộc `verifyToken`, gọi `order-service` lấy `Order.totalPrice` thật (không tin số tiền client gửi), sắp xếp tham số theo bảng chữ cái (`sortObject`), nhân `amount * 100`, ký **HMAC-SHA512** bằng `VNP_HASH_SECRET`.
2. `vnpayReturn`:
   - Kiểm tra chữ ký `vnp_SecureHash` bằng `crypto.timingSafeEqual` (chống Timing Attack).
   - **Idempotency Guard:** Nếu `existingPayment.status === 'SUCCESS'`, không bắn lại RabbitMQ event khi user bấm F5 trên trang return URL.
   - **Amount Integrity Guard:** Kiểm tra `Math.abs(existingPayment.amount - amount) <= 1` chống chỉnh sửa số tiền trên URL.
   - Nếu `vnp_ResponseCode === '00'`: lưu `Payment.status = 'SUCCESS'`, bắn `payment.success` & `order.paid`. Nếu thất bại: chỉ bắn `payment.failed` lần đầu (F5 replay guard), từ đó `orderEventWorker.js` hủy đơn + hoàn Xu + hoàn Voucher.

### Luồng 5: Hủy đơn & Hoàn trả Nguyên tử (`updateOrderStatus`)
- **Ai được hủy lúc nào?**
  - **Khách hàng:** Chỉ hủy được khi `order.status === 'PENDING'` (trước khi quán nhận làm). Từ `PREPARING` trở đi trả `400`.
  - **Chủ quán:** Hủy được ở `PENDING`, `PREPARING`, `READY`/`FINDING_DRIVER`, nhưng bị chặn từ `PICKED_UP` / `DELIVERING` / `DELIVERED` trở đi.
  - **Admin:** Có toàn quyền điều phối trong tình huống khẩn cấp.
- **Hoàn trả khi `CANCELLED` (`orderController.js`):**
  - Hoàn `coinDiscount` nguyên tử về `auth_db` có cờ `coinsRefunded` để không bao giờ hoàn 2 lần.
  - Hoàn lượt Voucher qua `releaseOrderVoucherIfNeeded` (cờ `voucherReleased`).
  - Nếu đơn VNPay đã `PAID` → **tự động quy đổi 100% `totalPrice` thành FoodFast Xu (`1 VNĐ = 1 Xu`)** cộng ngay vào tài khoản khách qua `auth-service` (`vnpayRefundedToCoins = true`, `vnpayRefundCoinsAmount = totalPrice`, đổi `paymentStatus = 'REFUNDED'`, phát `coins.updated` + chuông thông báo); chỉ fallback giữ `paymentStatus = 'REFUND_PENDING'` nếu `auth-service` tạm thời không phản hồi để đối soát lại.
  - Bắn `order.cancelled` qua RabbitMQ để `delivery-service` đóng chuyến đang tìm tài xế và `restaurant-service` gửi thông báo `SYSTEM` cho khách.

### Luồng 6: Tính cước động Surge Pricing & Bản đồ Giao hàng
- **Công thức cước phí (`pricingEngine.js` ở cả Frontend & `delivery-service`):**
  - Cước cơ bản: **16.000đ** cho **2 km đầu**, mỗi km tiếp theo **+5.000đ/km**.
  - Khung giờ (`Asia/Ho_Chi_Minh`): Cao điểm trưa (`11h–13h`) hoặc tối (`18h–20h`) **+5.000đ**; Đêm khuya (`22h–06h`) **+8.000đ**.
  - Thời tiết mưa bão (Open-Meteo real-time `precipitation >= 0.2 mm`): **+5.000đ**.
- **Bản đồ:** Dùng **OpenStreetMap + Leaflet** hiển thị bản đồ, **Nominatim / Photon** cho tìm kiếm & reverse geocoding địa chỉ (`AddressPickerModal.jsx`), **OSRM** vẽ lộ trình đường bộ thực tế và công thức Haversine × `1.25` (hệ số đường bộ) ước tính cước phí.

### Luồng 7: Kiến trúc Hạ tầng AWS ECS Fargate, ALB, Service Connect & CI/CD GitHub OIDC
```mermaid
flowchart LR
    DEV["Git Push -> main"] --> GHA["GitHub Actions<br/>(ci.yml + deploy-aws.yml)"]
    GHA -->|"OIDC AssumeRole<br/>(0 static AWS keys)"| ECR["Amazon ECR<br/>(6 Docker Repos)"]
    ECR -->|"Rolling Update +<br/>Circuit Breaker"| ECS["AWS ECS Fargate Cluster<br/>(6 Services • Auto Scaling 1->3)"]
    USER["Người dùng<br/>https://lmh.id.vn"] --> ALB["AWS ALB (HTTPS 443)<br/>idle_timeout=180s • Same-Origin Proxy"]
    ALB -->|"/api/v1/* & /*"| ECS
    ECS <-->|"Service Connect DNS<br/>http://*-service:300x"| ECS
    SSM["SSM Parameter Store<br/>(Secrets)"] -.-> ECS
    ECS -.-> CW["CloudWatch Logs ([cid=...])<br/>+ Alarms + AWS Budgets/SNS"]
```
- **Triển khai Infrastructure as Code (IaC) 3 tầng CloudFormation:**
  1. `aws/01-foundation.yaml`: Khởi tạo mạng VPC, Security Groups, 6 ECR repos, ALB HTTPS (`https://lmh.id.vn`) cùng Listener Rules định tuyến `/api/v1/auth*`, `/api/v1/restaurants*`, `/api/v1/orders*`, `/api/v1/payments*`, `/api/v1/deliveries*` và namespace Service Connect.
  2. `aws/02-ecs-services.yaml`: Triển khai 6 ECS Fargate services always-on (không cold-start), cấu hình Auto Scaling `1 → 3` tasks, Circuit Breaker tự rollback nếu task mới không pass healthcheck, tiêm secret an toàn từ SSM Parameter Store và thiết lập `RABBITMQ_PREFIX=aws`, `ENABLE_DELIVERY_SIMULATION=false`.
  3. `aws/03-ops-and-cicd.yaml`: Thiết lập giám sát ngân sách (AWS Budgets + SNS) và IAM Role xác thực qua **GitHub OIDC** để `.github/workflows/deploy-aws.yml` tự động test → build → push ECR → rolling-update ECS mà không cần lưu AWS Access Key tĩnh.

---

## 3. Bộ 27 Câu hỏi & Đáp án Vấn đáp Chuyên sâu (Thành viên 3)

1. **"Phương án B" trong luồng đơn hàng nghĩa là gì và vì sao lại quan trọng?**
   - Phương án B quy định thanh toán (`paymentStatus`) và chế biến (`Order.status`) tách biệt: đơn VNPay chưa trả tiền không hiện trên bếp; khi thanh toán VNPay thành công (`payment.success`), hệ thống chỉ đổi `paymentStatus = 'PAID'` chứ **không tự nhảy thẳng sang `FINDING_DRIVER`**. Chủ quán phải tự xác nhận nấu (`PREPARING`) rồi bấm nấu xong (`FINDING_DRIVER` phát `order.ready`) thì `delivery-service` mới gọi tài xế.
2. **Tại sao đơn `0đ` (sau khi trừ Voucher + Xu) khi chọn VNPay lại không chuyển sang cổng VNPay?**
   - Vì cổng VNPay không chấp nhận giao dịch `0đ`. Ở `orderController.js`, nếu `calculatedTotal === 0`, server đặt ngay `initialPaymentStatus = 'PAID'` (vẫn giữ `status: 'PENDING'` chờ quán nhận làm) và `Checkout.jsx` điều hướng thẳng tới `/orders/:id?payment=success`.
3. **Chống đặt trùng đơn hàng khi khách bấm nút "Xác nhận đặt hàng" 2 lần liên tiếp hoặc mạng chập chờn retry bằng cách nào?**
   - Frontend sinh `clientRequestId` (UUID) gắn vào payload. Ở đầu `createOrder`, backend tìm `Order.findOne({ customerId, clientRequestId })` — nếu đã tồn tại thì trả lại ngay đơn cũ (`HTTP 200`) thay vì tạo đơn thứ 2 (Idempotency).
4. **Nếu khách sửa giá món trên trình duyệt từ 120.000đ xuống 1.000đ rồi gửi `POST /api/v1/orders`, hệ thống có bị lừa không?**
   - Không. `orderController.createOrder` gọi `GET /api/v1/stores/internal/:restaurantId` lấy thực đơn thật từ `restaurant-service`. Với món không có topping, server ghi đè thẳng bằng `matchedMenu.price`; với món có Size/Topping (`hasOptions`), server đảm bảo `safePrice >= baseMenuPrice`. Tương tự, `shippingFee` bị ép sàn tối thiểu `16.000đ`.
5. **Nếu bước trừ Xu thành công nhưng bước lưu đơn `newOrder.save()` bị lỗi kết nối MongoDB, khách có bị mất oan Xu không?**
   - Không. Khối `catch` của `createOrder` kiểm tra biến `deductedCoins > 0` và `redeemedVoucherCode` để lập tức gọi rollback hoàn Xu (`creditUserCoins`) và hoàn lượt Voucher (`/vouchers/internal/release`).
6. **Giải thích sự khác nhau về tài chính giữa Voucher của Quán (`STORE`) và Voucher của Sàn (`PLATFORM`) trong `settlementEngine.js`?**
   - Với `STORE`, quán tự khuyến mãi nên trừ thẳng vào doanh thu tính chiết khấu & thuế (`taxableRevenue = grossFoodTotal - storeVoucherDiscount`), giúp quán giảm cả phí chiết khấu 25% và thuế 1,5%. Với `PLATFORM`, sàn tự tài trợ nên `taxableRevenue = grossFoodTotal`, quán nhận đủ trên giá gốc món.
7. **Thuế khấu trừ hộ 1,5% áp dụng cho đối tượng nào?**
   - Áp dụng cho `merchantType === 'HOUSEHOLD'` (Hộ kinh doanh) và `'INDIVIDUAL'` (Cá nhân kinh doanh TMĐT), gồm **1% GTGT + 0,5% TNCN**. Mô hình doanh nghiệp (`ENTERPRISE`) tự kê khai thuế nên `isTaxWithheld = false` (0%).
8. **Chữ ký bảo mật VNPay được tạo và kiểm tra như thế nào? Vì sao dùng `crypto.timingSafeEqual`?**
   - Tham số `vnp_*` được sắp xếp tăng dần theo key (`sortObject`), nối chuỗi query không encode lại rồi ký **HMAC-SHA512** với `VNP_HASH_SECRET`. Khi nhận `vnpayReturn`, server tính lại chữ ký và so sánh bằng `crypto.timingSafeEqual` để thời gian so sánh là hằng số, chống kẻ tấn công đo độ trễ mili-giây đoán từng ký tự hash (Timing Attack).
9. **Nếu kẻ xấu bắt được link `vnpay-return` thành công rồi sửa tham số `vnp_Amount` hoặc bấm F5 tải lại trang nhiều lần thì sao?**
   - Sửa `vnp_Amount` sẽ làm sai chữ ký HMAC-SHA512 → bị chặn (`checksum_failed`), ngoài ra server còn đối chiếu thêm `Math.abs(existingPayment.amount - amount) <= 1` (`amount_mismatch`). Nếu user bấm F5 khi `existingPayment.status === 'SUCCESS'`, Idempotency Guard chỉ redirect lại trang thành công mà không bắn trùng sự kiện RabbitMQ.
10. **Khi tạo link thanh toán VNPay (`POST /payments/create-vnpay-url`), sao không dùng luôn trường `amount` do Frontend gửi lên?**
    - Để chống giả mạo số tiền (Tampering). `paymentController.createVNPayPaymentUrl` gọi Internal HTTP API sang `order-service` lấy `Order.totalPrice` thực tế đã được tính trên server.
11. **Nếu RabbitMQ gửi sự kiện trễ (ví dụ `delivery.driver_assigned` đến sau khi đơn đã `DELIVERED` hoặc `CANCELLED`), đơn hàng có bị nhảy ngược trạng thái không?**
    - Không. Trong `orderEventWorker.js`, bảng `ALLOWED_EVENT_TRANSITIONS` chỉ cho phép `Order.findOneAndUpdate({ _id, status: { $in: allowedFrom } })`. Đơn đã `DELIVERED` hoặc `CANCELLED` không nằm trong `allowedFrom` nên update bị từ chối an toàn. Tương tự `deliveryStateMachine.js` khóa chuyển trạng thái bằng `VALID_TRANSITIONS`.
12. **Làm sao ngăn `delivery-service` tạo 2 bản ghi `Delivery` trùng cho 1 đơn hàng khi nhận 2 event `order.ready` đồng thời?**
    - Dùng 2 lớp trong `deliveryWorker.js`: (1) `inFlightOrderIds` (JS `Set`) khóa ngay trên RAM đối với các event bắn song song cùng mili-giây; (2) `Delivery.findOne({ $or: [{ orderId }, { order_id }] })` kiểm tra trong MongoDB.
13. **Tại sao `deliveryStateMachine.js` vừa bắn RabbitMQ event vừa gọi HTTP `PATCH /api/v1/orders/internal/:id/sync-delivery-status`?**
    - Để bảo đảm tính nhất quán cao ngay cả khi CloudAMQP/RabbitMQ tạm trễ hoặc đang reconnect — HTTP sync cập nhật trạng thái đơn ngay lập tức, còn RabbitMQ giúp phát tán bất đồng bộ sang `restaurant-service` (chuông & thông báo 1.000 Xu).
14. **Khách hàng hủy đơn khi nào được phép, và nếu hủy đơn đã dùng 10.000 Xu + Voucher + VNPay đã trả thì chuyện gì xảy ra?**
    - Khách chỉ hủy được ở `PENDING` (trước khi quán xác nhận nấu). Khi hủy hợp lệ, `updateOrderStatus` tự động: (1) gọi `creditUserCoins` hoàn lại `10.000 Xu` đã trừ (`coinsRefunded = true`); (2) gọi `releaseOrderVoucherIfNeeded` trả lượt Voucher (`voucherReleased = true`); (3) với số tiền VNPay thực đã thanh toán (`totalPrice`, `paymentStatus === 'PAID'`), **tự động quy đổi 100% thành FoodFast Xu (`1 VNĐ = 1 Xu`)** cộng thẳng vào ví Xu của khách (`vnpayRefundedToCoins = true`, chuyển `paymentStatus = 'REFUNDED'`, chỉ fallback `REFUND_PENDING` nếu `auth-service` lỗi); (4) phát `order.cancelled` để đóng vận đơn và báo chuông cho khách.
15. **Đặt nhiều quán cùng lúc hoạt động ra sao nếu khách có 30.000 Xu nhưng đặt 2 quán (Quán A 20.000đ, Quán B 50.000đ)?**
    - `coinAllocationByStore` trong `Checkout.jsx` phân bổ tuần tự: Quán A nhận `20.000 Xu` (hết tiền món Quán A), Quán B nhận `10.000 Xu` còn lại. Khi tạo 2 đơn, mỗi đơn gửi đúng phần `coinDiscount` của nó và `order-service` trừ nguyên tử từng phần trong `auth_db`.
16. **Giải thích cơ chế Đặt đơn nhóm (`GroupOrderPage.jsx` & `groupOrderController.js`)?**
    - Trưởng nhóm tạo phòng (`createGroupRoom`) lấy mã `roomCode` gửi bạn bè; các thành viên tham gia (`joinGroupRoom`) và thêm/xóa món của riêng mình, mọi người thấy thay đổi realtime qua SSE (`streamGroupRoom`). Khi đủ món, trưởng nhóm khóa phòng (`lockGroupRoom`) và thanh toán (`checkoutGroupRoom`) để tạo 1 đơn chung kèm thông tin chia tiền từng người (`calculateGroupSummary`).
17. **Tại sao trong `delivery-service` phải khóa header `x-mock-hour` và `x-simulate-rain` ở môi trường Production?**
    - Để tránh khách hàng hoặc hacker tự chèn header giả lập thay đổi giờ/thời tiết khi gọi API tính cước trên production (chỉ cho phép demo ở UI hội đồng hoặc môi trường dev/test kiểm soát).
18. **Tại sao đồ án dùng Leaflet + Google Maps Tiles + OpenStreetMap + OSRM thay vì Google Places API trả phí? Điểm hạn chế là gì?**
    - Mô hình kết hợp Google Maps Tiles công cộng (hiển thị nền bản đồ tên đường Việt Nam) + OpenStreetMap Nominatim/Photon (tìm kiếm địa chỉ) + Leaflet & OSRM (vẽ lộ trình đường bộ thực tế) miễn phí hoàn toàn, không yêu cầu thẻ tín dụng billing như Google Maps Platform. Hạn chế duy nhất là Nominatim/Photon có dữ liệu hẻm nhỏ/POI tại Việt Nam ít chi tiết hơn Google Places nên giao diện cho phép người dùng ghim tay trực tiếp trên bản đồ hoặc nhập địa chỉ bổ sung.
19. **Vì sao trong Box Demo Surge Pricing ở `Checkout.jsx` có thêm nút "Giờ thường 15h (+0k)" và "Nắng ráo (+0k)"?**
    - Nếu người thuyết trình demo đúng vào giờ cao điểm trưa (`11h–13h`) hoặc lúc Open-Meteo đang có mưa thực tế, giá gốc đã tự cộng sẵn `+5.000đ`, khiến việc bấm *"Cao điểm trưa"* hay *"Mô phỏng mưa"* không thấy giá thay đổi. Thêm 2 nút nền `+0đ` giúp chuyển về mức cơ bản rồi bấm sang cao điểm/mưa/23h thấy rõ độ chênh `+0đ ↔ +5.000đ ↔ +8.000đ` ngay lập tức.
20. **Vì sao trước đây từng có lỗi `toSafeRemoteImageUrl is not defined` khi bấm đặt hàng và nhóm đã xử lý triệt để thế nào?**
    - Do quá trình refactor ảnh món ăn đổi helper sang `toPersistableOrderImage` (cắt bỏ base64 > 250KB tránh lỗi `413 Payload Too Large` nhưng vẫn giữ URL/ảnh nhỏ) nhưng bỏ sót 1 chỗ gọi cho `restaurantImage`. Đã đồng nhất dùng `toPersistableOrderImage` và nâng cấp hiển thị lỗi rõ ràng trong khối `catch` của `Checkout.jsx`.
21. **Tại sao API thống kê doanh thu quán (`getRestaurantRevenueStats`) đặt ở `order-service` mà vẫn tính được đúng chiết khấu và thuế của từng quán ở `restaurant_db`?**
    - Tuân thủ nguyên tắc Zero `useDb()`: `order-service` không chọc trực tiếp `restaurant_db` mà gọi Internal HTTP `GET /api/v1/stores/internal/:id` lấy `commissionRate` và `merchantType` của quán, rồi chạy `calculateMerchantSettlement(order, storeConfig)` cho từng đơn hoàn tất trong khoảng thời gian yêu cầu.
22. **Khi `order-service` chạy nhiều container trên AWS ECS, làm sao `OrderTracking` và phòng đặt nhóm `GroupOrderPage` nhận cập nhật realtime không bị mất tin, và làm sao truy vết 1 đơn lỗi qua 5 service?**
    - Để đồng bộ SSE đa replica, `order-service` kết nối Upstash Redis (qua SSM `REDIS_URL` trong `OrderTaskDefinition`) và dùng Redis Pub/Sub (`foodfast:<prefix>:sse:order`, `INSTANCE_ID` chống lặp) phát cả `emitOrderEvent` lẫn `emitGroupOrderEvent` xuyên mọi container ECS (tự fallback RAM nếu Redis ngắt). Để truy vết lỗi, mọi HTTP call nội bộ và message RabbitMQ (`order.created` → `payment.success` → `order.ready`) đều mang chung `X-Correlation-Id` giữ bởi `AsyncLocalStorage` (`correlation.js`), cho phép lọc trọn chuỗi log trên AWS CloudWatch bằng 1 mã `[cid=...]` duy nhất.
23. **Khi deploy chính thức lên AWS (`https://lmh.id.vn`), làm sao trình duyệt gọi `/api/v1/*` tới 5 backend mà không dính lỗi CORS, và vì sao ALB đặt `idle_timeout=180s`?**
    - AWS Application Load Balancer ([`aws/01-foundation.yaml`](../aws/01-foundation.yaml)) đóng vai trò **Reverse Proxy HTTPS cùng nguồn (same-origin)** tại `https://lmh.id.vn`: mọi request `/api/v1/auth*`, `/api/v1/restaurants*`..., `/api/v1/orders*`, `/api/v1/payments*`, `/api/v1/deliveries*` đều đi qua đúng 1 domain `https://lmh.id.vn` và được ALB Listener Rules định tuyến thẳng tới 5 ECS Target Groups tương ứng. Đặt `idle_timeout=180s` giúp giữ kết nối **SSE (`/stream`)** và Socket.IO ổn định, không bị ALB cắt sớm sau 60s mặc định.
24. **Trong `gateway/nginx.conf` (chạy Docker local) và `frontend/nginx.aws.conf` (chạy trên ECS), nhóm cấu hình bảo mật và tối ưu tải trang như thế nào?**
    - `gateway/nginx.conf` dùng `map $http_origin $cors_origin` chỉ cho phép origin hợp lệ (`localhost`/`127.0.0.1`/`lmh.id.vn`/`*.vercel.app`) thay vì `*`, tắt buffering cho các đường dẫn SSE (`proxy_buffering off`), chuyển tiếp `X-Correlation-Id` và giới hạn body `20M`. `frontend/nginx.aws.conf` cấu hình SPA fallback, security headers và `Cache-Control` 7 ngày cho tài nguyên tĩnh/ảnh WebP để loại bỏ độ trễ tải lại.
25. **Vì sao nhóm chọn AWS ECS Fargate + Service Connect thay vì dùng EC2 tự cài Docker hay Kubernetes (EKS)?**
    - ECS Fargate là serverless container: không phải quản trị/vá lỗi OS máy chủ EC2, vẫn đáp ứng đủ container orchestration cho 6 services (Auto Scaling `1 → 3` tasks, Service Connect DNS nội bộ `http://order-service:3002`, Circuit Breaker tự rollback). So với EKS, ECS Fargate tiết kiệm chi phí control plane (~73 USD/tháng của EKS) và gọn nhẹ hơn nhiều về cấu hình CloudFormation cho quy mô đồ án & SME.
26. **Pipeline CI/CD (`.github/workflows/deploy-aws.yml`) triển khai lên AWS không cần lưu Access Key tĩnh bằng cách nào? Nếu bản deploy mới bị lỗi crash container thì sao?**
    - Dùng **GitHub OIDC (`aws/03-ops-and-cicd.yaml`)**: GitHub Actions xin token ngắn hạn từ IAM Role qua OIDC trust policy, không bao giờ lưu `AWS_ACCESS_KEY_ID` tĩnh trong Secrets. Khi rolling-update trên ECS, Deployment Circuit Breaker (`aws/02-ecs-services.yaml`) kiểm tra healthcheck của task mới; nếu container mới crash liên tục, ECS tự động **rollback** về revision ổn định trước đó mà không làm sập production.
27. **Tại sao chuyển từ Render Free Tier sang AWS ECS Fargate lại khắc phục triệt để độ trễ cold-start, và các file `render.yaml`/`vercel.json` cũ hiện dùng làm gì?**
    - Render Free Tier tự cho service ngủ sau 15 phút không có traffic (cold-start mất 30–60s). Trên AWS ECS Fargate (`ap-southeast-1`), các service chạy `DesiredCount >= 1` always-on và giao tiếp nội bộ qua Service Connect trong cùng VPC nên phản hồi tức thì. Các file `render.yaml`/`vercel.json` chỉ giữ lại trong repo ở mức tham chiếu dự phòng, hệ thống thực tế vận hành 100% trên AWS (`https://lmh.id.vn`).
