# TEST READY: FoodFast — Decision Roulette, Group Order & Cloud Hardening

> **Tài liệu nghiệm thu kiểm thử tự động toàn diện (Test Readiness Attestation)**  
> **Dự án:** FoodFast (`foodorders`) — "Hôm nay ăn gì?" (Decision Roulette), "Lập kèo ăn trưa" (Group Order) & Hardening 5 Microservices  
> **Milestone:** Milestone 4+ (Security Hardening, Architecture Isolation, Frontend Code-Splitting & CI/CD)  
> **Trạng thái:** ✅ **SẴN SÀNG CHO PRODUCTION (TEST READY - EXIT CODE 0)**  
> **Ngày cập nhật:** 05/12/2026  

---

## 1. Tóm Tắt Nghiệm Thu (Executive Summary)

Toàn bộ các tính năng cốt lõi (**Decision Roulette**, **Group Order**, **Server-side Price Verification**, **Merchant Settlement Snapshot**, **Database-per-Service Isolation**, và **Frontend Code-Splitting**) đã được triển khai đồng bộ trên cả 5 Microservices và Frontend, vượt qua 100% các bộ kiểm thử Unit, Security, Architecture và E2E.

| Hạng mục kiểm thử | Công cụ / Runner | Kết quả | Thời gian | Chi tiết |
| :--- | :--- | :---: | :---: | :--- |
| **Full 5-Service Backend Suite** | `npm test` (`scripts/run-all-tests.js`) | **PASS (5/5)** | 39.30s | Unit + Security Hardening + Step 2 Architecture đạt 100% |
| **E2E Integration Suite** | `npm run test:e2e` (`tests/e2e/*`) | **PASS (2/2)** | 9.43s | 34/34 Tests (Roulette, Group Order, Cross-Service Hardening & Live Render) đạt 100% |
| **Frontend Production Build** | `npm run build --prefix frontend` (Vite) | **PASS** | 5.15s | 1632 modules, main chunk giảm **83.7%** còn `246.28 kB` (`68.09 kB` gzip) |
| **GitHub Actions CI Pipeline** | `.github/workflows/ci.yml` | **READY** | — | Tự động chạy Unit, E2E, Build Frontend & kiểm tra Icon |
| **GEMINI.md Compliance Check** | PowerShell Regex Case-Insensitive Check | **PASS** | < 1s | **0 `Sparkles` icon** trong `frontend/src`, **0 `useDb()`** xuyên DB |

---

## 2. Bảng Ma Trận Tính Năng & Kiểm Thử (Feature Inventory Matrix)

| # | Tính năng | Nguồn yêu cầu | Vị trí mã nguồn | Trạng thái |
| :-: | :--- | :---: | :--- | :-: |
| **F1** | API Vòng quay Roulette giải trí (`unlimited: true`): trả 8 món gợi ý, `winnerItem`, `winnerIndex` (0–7), phân hạng `COMMON`/`RARE`/`LEGENDARY` | R1 | `services/restaurant-service/src/controllers/rouletteController.js` | ✅ VERIFIED |
| **F2** | Quản trị kho món gợi ý `RouletteConfig` dành riêng cho `ADMIN` (`GET/PUT /roulette/config`), chặn người dùng thường (`403`) | R1 | `services/restaurant-service/src/models/RouletteConfig.js` | ✅ VERIFIED |
| **F3** | Tương thích ngược `RouletteSession` (`GET /session/:id`, `POST /session/:id/consume`): kiểm tra hết hạn, chủ sở hữu và khớp món | R1 | `services/restaurant-service/src/models/RouletteSession.js` | ✅ VERIFIED |
| **F4** | Xác thực giá thực đơn phía Server (chống sửa giá 1đ) & đính kèm `settlement` snapshot chuẩn hóa hoa hồng 25% + thuế 1.5% | R2, Sec | `services/order-service/src/controllers/orderController.js` | ✅ VERIFIED |
| **F5** | Chuẩn hóa vòng đời đơn COD / VNPay (gỡ bỏ auto-`DELIVERED` 45s, tự hủy đơn VNPay `PENDING` quá hạn 15 phút) | Arch | `services/order-service/src/controllers/orderController.js` | ✅ VERIFIED |
| **F6** | Khởi tạo phòng Group Order: Host tạo phòng gắn `restaurantId`, sinh mã phòng 6 ký tự `roomCode` | R3 | `services/order-service/src/models/GroupOrder.js` | ✅ VERIFIED |
| **F7** | Quản lý thành viên & giỏ hàng chung: Tham gia phòng, thêm món, phân quyền xóa món chỉ chủ món hoặc Host | R3 | `services/order-service/src/controllers/groupOrderController.js` | ✅ VERIFIED |
| **F8** | Thuật toán chia đều phí ship (Bill Splitting Engine): chỉ chia đều cho các thành viên có đặt món (`splitCount`) | R3 | `services/order-service/src/controllers/groupOrderController.js` | ✅ VERIFIED |
| **F9** | Khóa phòng & Chốt đơn nhóm (Lock & Checkout): Host khóa phòng, tạo thành `Order` hoàn chỉnh có `groupOrderInfo` | R3 | `services/order-service/src/controllers/groupOrderController.js` | ✅ VERIFIED |
| **F10**| Component `FoodRouletteModal.jsx`: Hộp gợi ý món ăn chuyển động mượt, bộ lọc ngân sách & món chay, âm thanh Web Audio | R4 | `frontend/src/components/FoodRouletteModal.jsx` | ✅ VERIFIED |
| **F11**| Trang phòng đặt nhóm `/group-order/:roomCode`, duyệt thực đơn nhóm (`GroupOrderMenuModal.jsx`) & bảng chia tiền | R5 | `frontend/src/pages/GroupOrderPage.jsx` | ✅ VERIFIED |
| **F12**| Tối ưu `App.jsx` & `vite.config.js`: `React.lazy` cho 14 route nặng, `manualChunks` tách vendor, `IntroGatekeeper` miễn trừ deep link | Perf | `frontend/src/App.jsx`, `frontend/vite.config.js` | ✅ VERIFIED |
| **F13**| Bảo mật toàn diện 5 Microservices: chống lộ `devOtp`, khóa brute-force OTP, chặn IDOR/escalate quyền, xác thực chữ ký & số tiền VNPay | Sec | `services/*/tests/securityHardening.test.js` | ✅ VERIFIED |
| **F14**| Cô lập Database-per-Service: loại bỏ 100% truy vấn xuyên DB `useDb()`, giao tiếp nội bộ qua `x-internal-secret` & RabbitMQ | Arch | `services/*/tests/step2Architecture.test.js` | ✅ VERIFIED |
| **F15**| Tuân thủ quy tắc `GEMINI.md`: Tuyệt đối không dùng icon `Sparkles`, hỗ trợ Light/Dark mode, màu chuẩn `#EE4D2D` | Quy tắc | `frontend/src/**` | ✅ VERIFIED |

---

## 3. Chi Tiết Các Cấp Độ Kiểm Thử E2E (Tiers 1 – 4)

Bộ test tích hợp E2E đặt tại `tests/e2e/decisionRouletteAndGroupOrder.test.js` (23 tests) và `tests/e2e/crossServiceHardening.test.js` (11 tests) đã thực thi thành công **34/34 tests**:

### Tier 1: Functional Happy Paths (Features 1 – 8)
- **T1.1 (F1):** `POST /api/v1/restaurants/roulette/spin` trả về đúng 8 món ăn gợi ý, chỉ số trúng `winnerIndex` (0–7), hạng độ hiếm (`COMMON`/`RARE`/`LEGENDARY`) và cờ giải trí không giới hạn `unlimited: true`.
- **T1.2 (F2):** `GET /api/v1/restaurants/roulette/status` xác nhận chế độ quay giải trí không giới hạn (`unlimited: true`, `spinsRemaining: null`).
- **T1.3 (F3):** `GET /api/v1/restaurants/roulette/config` trả về danh sách món đang hoạt động và `GET /api/v1/restaurants/roulette/session/:id` đảm bảo tương thích ngược.
- **T1.4 (F4):** Đặt hàng sau khi nhận gợi ý tạo `Order` hợp lệ với giá được đối chiếu từ thực đơn gốc, `coinBonusMultiplier: 1` và đính kèm bản ghi đối soát `settlement`.
- **T1.5 (F5):** Khởi tạo phòng đặt nhóm sinh mã phòng 6 ký tự viết hoa `roomCode`, Host là thành viên đầu tiên.
- **T1.6 (F6):** Đồng nghiệp tham gia phòng qua mã phòng và thêm món ăn vào giỏ hàng chung thành công.
- **T1.7 (F7):** Bộ máy tính tiền (Bill Splitting Engine) chia đều phí giao hàng 16.000đ cho các thành viên có đặt món.
- **T1.8 (F8):** Host khóa phòng và chốt đơn tạo thành đơn hàng `Order` hoàn chỉnh mang thông tin `groupOrderInfo`.

### Tier 2: Boundary Value Analysis (BVA) & Corner/Edge Cases
- **T2.1:** Quay liên tiếp không giới hạn & bộ lọc: 5 lượt quay liên tiếp thành công (`200 OK`), bộ lọc `above_70k` trả đúng hạng `LEGENDARY` và `vegetarianOnly` lọc đúng món chay.
- **T2.2:** Ranh giới hết hạn phiên: Tiêu thụ `RouletteSession` quá hạn 1 giây bị từ chối với **HTTP 400** (`SESSION_EXPIRED`).
- **T2.3:** Quyền sở hữu phiên: Người dùng B cố tình tiêu thụ phiên của người dùng A bị chặn với **HTTP 403** (`USER_MISMATCH`).
- **T2.4:** Khớp món ăn: Tiêu thụ phiên với sai `menuItemId` bị từ chối với **HTTP 400** (`ITEM_MISMATCH`).
- **T2.5:** Không phân biệt hoa thường mã phòng: Mã phòng chữ thường hoặc chữ hoa đều truy vấn đúng phòng đặt nhóm.
- **T2.6:** Loại trừ thành viên không đặt món: Thành viên chọn 0 món ăn được tính `shippingShare = 0đ` và `totalPayable = 0đ`.
- **T2.7:** Cơ chế khóa/mở khóa phòng: Khi phòng `LOCKED`, thêm món bị chặn **HTTP 400**; khi Host mở khóa (`unlock: true`), thêm món hoạt động bình thường.
- **T2.8:** Chặn chốt đơn khi giỏ hàng nhóm rỗng: Giỏ hàng 0 món ăn bị từ chối chốt đơn với **HTTP 400**.

### Tier 3: Combinatorial Matrix Tests (Cart Combinations & Discounts)
- **T3.1:** Kèo ăn trưa 4 thành viên với số lượng món tùy chỉnh, phí ship 24.000đ chia đều mỗi người 6.000đ, tổng tiền nhóm và từng cá nhân chính xác tuyệt đối.
- **T3.2:** Đơn hàng áp dụng Voucher của Quán (`storeVoucherDiscount = 20.000đ`) tính toán chính xác doanh thu chịu phí (`110.000đ`) và thực nhận của quán (`netMerchant = 80.850đ`).

### Tier 4: Real-World Application Scenarios (1 – 5)
- **Scenario 1 (Solo Diner Discovery & Delivery):** Khách quay tìm cảm hứng món ăn -> Đặt đơn hàng xác thực giá -> Tài xế giao thành công (`DELIVERED`) -> Phát sự kiện `order.completed` qua RabbitMQ.
- **Scenario 2 (Office Lunch Party):** Trưởng nhóm tạo phòng -> 3 đồng nghiệp mở link tham gia -> Chọn món -> Chia đều ship 4 người -> Trưởng nhóm khóa phòng & chốt đơn VNPay.
- **Scenario 3 (Admin Curated Pool & RBAC):** Khách thường cố sửa `RouletteConfig` bị chặn **HTTP 403** -> Admin cập nhật danh sách món đặc sản -> Lượt quay kế tiếp phản ánh ngay danh sách mới.
- **Scenario 4 (Fraud & Price Tampering Prevention):** Chặn đặt đơn không đăng nhập (**HTTP 401**), tự động tính lại tổng tiền chuẩn (`101.000đ`) khi kẻ gian sửa giá món `85.000đ` xuống `1đ`, và chặn replay `RouletteSession` đã dùng (`SESSION_ALREADY_USED`).
- **Scenario 5 (Group Cart Conflict & Permissions):** Chặn thành viên xóa món của người khác (**HTTP 403**), chặn thành viên tự ý khóa phòng hoặc chốt đơn thay Host (**HTTP 403**).

---

## 4. Kết Quả Kiểm Thử Hồi Quy 5 Microservices (`npm test`)

```
==============================================================================
📊 BẢNG TỔNG HỢP KẾT QUẢ KIỂM THỬ UNIT TEST (TEST MATRIX)
==============================================================================
TÊN MICROSERVICE          | TRẠNG THÁI   | THỜI GIAN  | CHI TIẾT TESTS
------------------------------------------------------------------------------
auth-service              | ✔ PASS       | 11.06s     | Tất cả Đạt
restaurant-service        | ✔ PASS       | 12.80s     | Tất cả Đạt
order-service             | ✔ PASS       | 5.82s      | Tất cả Đạt
payment-service           | ✔ PASS       | 2.35s      | Tất cả Đạt
delivery-service          | ✔ PASS       | 7.27s      | Tất cả Đạt
------------------------------------------------------------------------------
Tổng kết: 5/5 Services Pass | Thất bại: 0 | Tổng thời gian chạy: 39.30s

🎉 XUẤT SẮC! TOÀN BỘ 5 MICROSERVICES ĐỀU VƯỢT QUA TEST SUITE 100%!
```

---

## 5. Kết Quả Kiểm Tra Frontend Build (Code-Splitting) & Tuân Thủ GEMINI.md

### Frontend Production Build
Nhờ áp dụng `React.lazy` + `Suspense` cho 14 trang thứ cấp/quản trị và `manualChunks` trong `vite.config.js`, dung lượng entry bundle `index.js` đã giảm **83.7%** (từ `1,507.92 kB` xuống còn **`246.28 kB`**, tức **`68.09 kB` gzip**), triệt tiêu hoàn toàn cảnh báo chunk > 500 kB:

```
> food-delivery-frontend@1.0.0 build
> vite build

vite v5.4.21 building for production...
✓ 1632 modules transformed.
dist/index.html                                 1.91 kB │ gzip:  0.86 kB
dist/assets/vendor-leaflet-Dgihpmma.css        15.04 kB │ gzip:  6.38 kB
dist/assets/index-KhEYRNMR.css                205.93 kB │ gzip: 31.53 kB
dist/assets/GroupOrderPage-Cajo4UYN.js         32.50 kB │ gzip:  7.99 kB
dist/assets/Checkout-DHY-L97b.js               37.44 kB │ gzip: 11.09 kB
dist/assets/vendor-icons-BmGWYDZp.js           42.42 kB │ gzip:  7.89 kB
dist/assets/RestaurantDetail-BtlIWl9T.js       61.46 kB │ gzip: 15.84 kB
dist/assets/MerchantDashboard-DkCXk0nD.js     149.21 kB │ gzip: 32.74 kB
dist/assets/vendor-leaflet-BiMwLIbw.js        149.59 kB │ gzip: 43.36 kB
dist/assets/AdminDashboard-n5lPzJmF.js        155.02 kB │ gzip: 30.11 kB
dist/assets/vendor-firebase-DfG7QgzD.js       176.71 kB │ gzip: 36.18 kB
dist/assets/vendor-core-BVxt2xs2.js           223.19 kB │ gzip: 75.06 kB
dist/assets/index-F7NRY1KF.js                 246.28 kB │ gzip: 68.09 kB
✓ built in 5.15s
Exit Code: 0
```

### Tuân thủ Bộ Quy Tắc GEMINI.md
- **Icon `Sparkles` (Sao 4 cánh AI):** Kiểm tra toàn bộ mã nguồn `frontend/src` qua regex không phân biệt chữ hoa chữ thường: **0 kết quả**.
- **Màu sắc & Giao diện:** Sử dụng màu đỏ cam `#EE4D2D`, nâu vàng `#9a6a3e` / `#845831`, hỗ trợ mượt mà cả Light Mode và Dark Mode.
- **Toàn vẹn dữ liệu & Bảo mật:** Không lộ thông tin nhạy cảm hay mật khẩu thật trong repository; toàn bộ đơn hàng đối chiếu giá thực đơn từ phía server.

---

## 6. Lệnh Tái Hiện & Kiểm Chứng Độc Lập (Reproduction Commands)

Người kiểm thử độc lập (Auditor / QA) có thể chạy các lệnh sau tại thư mục gốc dự án `cloud/`:

```powershell
# 1. Chạy bộ kiểm thử tích hợp E2E (Tiers 1 - 4)
npm run test:e2e

# 2. Chạy toàn bộ test suites 5 backend microservices
npm test

# 3. Kiểm tra build sản phẩm Frontend (Vite Code-Splitting)
npm run build --prefix frontend

# 4. Kiểm tra nghiêm ngặt không tồn tại icon Sparkles trong frontend/src
Get-ChildItem -Path frontend/src -Recurse -Include *.js,*.jsx,*.ts,*.tsx | Select-String -Pattern 'sparkles' -CaseSensitive:$false
```

---

## 7. Bảng Ký Duyệt Nghiệm Thu (Sign-off Checklist)

- [x] **Bước 1 (Security & Cloud Config):** Gỡ bỏ mật khẩu lộ, khóa OTP leak/brute-force, phân quyền JWT/RBAC, chống sửa giá & đồng bộ `docker-compose.yml` / `render.yaml` / `vercel.json`.
- [x] **Bước 2 (Architecture & Lifecycle):** Gỡ bỏ auto-`DELIVERED` 45s, hủy đơn VNPay treo >15m, xóa sạch 100% `useDb()` xuyên DB, gộp `settlement` snapshot & dọn sạch file thừa.
- [x] **Bước 3 (Frontend Perf, Deep Links, E2E & CI):** Giảm 83.7% main bundle xuống `246.28 kB`, sửa `IntroGatekeeper` cho callback/deep link, đồng bộ 34/34 E2E tests & thiết lập `.github/workflows/ci.yml`.
- [x] **GEMINI.md Compliance:** 0 icon `Sparkles`, giao diện chuẩn thương hiệu **FoodFast**.

**KẾT LUẬN:** Hệ thống đạt chuẩn nghiệm thu kỹ thuật cao nhất và sẵn sàng cho môi trường Production.
