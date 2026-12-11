# 01. SỔ TAY ÔN TẬP & VẤN ĐÁP — THÀNH VIÊN 1: NGUYỄN MINH ĐẠI DƯƠNG (`N23DCCN082`)
## Phân hệ: Auth Service, Bảo mật Phiên, Quản trị Hệ thống (+ Khám phá & Trợ lý AI Gemini)

> **Thành viên phụ trách:** **Nguyễn Minh Đại Dương — `N23DCCN082`**
> **Phạm vi phụ trách (theo `BAO_CAO_CUOI_KY.docx`):** Bạn là người làm chủ **Auth Service, Bảo mật phiên và Quản trị hệ thống** của FoodFast — từ lúc người dùng mở trang chủ/Intro, đăng nhập đa phương thức (bao gồm thông báo Google OAuth lần đầu & thu hồi phiên realtime 3 lớp), xác thực SĐT SMS, điểm danh tích Xu, quản lý hồ sơ, cho tới bảng điều khiển Quản trị viên (Admin + Quản lý yêu cầu rút tiền) và Trợ lý AI Gemini riêng cho FoodFast. *(Phần Hạ tầng AWS, CloudFormation, Gateway & CI/CD được chuyển giao cho Thành viên 3 — Lê Mạnh Hùng tại [`03-thanh-vien-3-order-payment-delivery.md`](./03-thanh-vien-3-order-payment-delivery.md)).*

---

## 1. Bản đồ File Mã nguồn Cần Thuộc lòng

### 1.1 Backend (`services/auth-service/` & một phần `services/restaurant-service/`)
| File | Nhiệm vụ & Hàm trọng yếu cần mở ngay khi bị hỏi |
| :--- | :--- |
| `services/auth-service/src/models/User.js` | Schema tài khoản: `password` (hash `bcrypt` pre-save), `googleId`, `phone`, `phoneVerified`, `firebasePhoneUid`, `addresses[]`, `role` (`USER`/`ADMIN`/`CUSTOMER`), `has_store`, `store_id`, `tokenVersion`, `coins`, nhóm trường khóa (`lockedAt`, `lockedUntil`, `lockIsPermanent`, `lockReason`, `lockComment`) và xóa mềm (`deletedAt`, `purgeAt`, `previousIsActive`). |
| `services/auth-service/src/controllers/authController.js` | Toàn bộ luồng Auth: `sendOTP`, `verifyOTP`, `register`, `login`, `resetPassword`, `verify`, `googleAuthRedirect`, `googleAuthCallback`, `googleExchangeCode`, `googleCredentialLogin`, `adminLogin`, `adminGetUsers`, `adminLockUser`, `adminUnlockUser`, `adminDeleteUser`, `adminRestoreUser`, `purgeExpiredDeletedUsers`, `verifyFirebasePhone`, `getCoinsBalance`, `rewardCoins`, `deductCoins`, `getAddresses`/`addAddress`/`updateAddress`/`deleteAddress`, cùng 4 Internal HTTP APIs (`internalDeductCoins`, `internalGetUsersBatch`, `internalGetPhoneVerificationConfig`, `internalSyncUserStoreState`). |
| `services/auth-service/src/utils/userAccountStatus.js` | Logic nghiệp vụ khóa/xóa mềm: `SOFT_DELETE_RETENTION_DAYS = 7`, `calculateLockExpiry` (days/months/years/permanent), `isLockExpired` (tự động mở khóa nếu hết hạn), `formatLockBlockMessage`, `formatDeletedBlockMessage`. |
| `services/auth-service/src/controllers/checkInController.js` | Điểm danh theo múi giờ Việt Nam (`Asia/Ho_Chi_Minh`): `getCheckInStatus`, `claimDailyCheckIn`, `claimMilestoneReward` (các mốc ngày 3: +500 Xu, ngày 7: +1.000 Xu, ngày 14: +2.000 Xu, ngày 25: Voucher `GIAM30K`), `verifyGiam30kEligibility` (Internal API). |
| `services/auth-service/src/utils/firebaseAdmin.js` | Verify Firebase ID Token phía server cho luồng xác thực SMS OTP. |
| `services/auth-service/src/utils/mailer.js` & `redis.js` | Gửi Email OTP bằng Nodemailer và lưu OTP/state/rate-limit trên Redis (tự fallback Memory Cache nếu Redis tạm mất kết nối). |
| `services/auth-service/src/utils/sessionHub.js` & `routes/authRoutes.js` | Hub SSE thu hồi phiên đăng nhập realtime (`GET /api/v1/auth/session/stream`), `subscribeSessionStream`, `emitSessionRevoked` (loại trừ `excludeToken` khi tự đổi mật khẩu, đẩy ngay tới các tab cũ khi Admin xóa/khóa/đổi role hoặc reset mật khẩu). |
| `services/auth-service/src/utils/correlation.js` | Module `AsyncLocalStorage` độc lập sinh/giữ `X-Correlation-Id` cho mọi log và lời gọi HTTP liên dịch vụ. |
| `services/restaurant-service/src/models/WithdrawalRequest.js` & `controllers/withdrawalController.js` | Quản trị Yêu cầu rút tiền từ Chủ cửa hàng: tự đồng bộ `payouts` cũ (`_backfillLegacyWithdrawals`), `adminGetWithdrawalRequests` (lọc trạng thái/quán/từ khóa/ngày/số tiền/sort + phân trang), `adminUpdateWithdrawalStatus` (`SUCCESS`/`REJECTED` hoàn tiền), `adminDeleteWithdrawalRequest` & `adminBulkDeleteWithdrawals` (xóa 1 hoặc nhiều lệnh kèm tùy chọn hoàn số dư nếu còn `PENDING`). |
| `services/restaurant-service/src/controllers/aiAssistantController.js` | `chatWithAssistant` (`POST /api/v1/restaurants/ai/chat`) & `getAssistantContext` (`/ai/context` khóa `verifyInternalService`): Distributed Rate Limit **`15 req/phút/IP` trên Redis** (`redisConfig.incrementRateLimit`, fallback RAM), nạp `foodfastKnowledge.md`, truy vấn grounding thật từ MongoDB, tích hợp Guardrail và gọi Gemini (`gemini-3.5-flash-lite` + auto-fallback `404` / `discoverStudioModel`, hỗ trợ proxy Mỹ khi cần). |
| `services/restaurant-service/src/utils/geminiClient.js` | Lớp phòng thủ AI: `detectPromptInjection` (chặn ghi đè chỉ dẫn, jailbreak nhập vai/tiểu thuyết, đòi secret & giải mã Base64 khả nghi), `sanitizeCatalogText` (`<untrusted_catalog_data>`), `sanitizeHistory`, `buildSystemInstruction`, `executeGeminiChat`, `sanitizeAssistantReply` (chặn đối thủ & `SYSTEM_LEAK_MARKERS`). |
| `services/restaurant-service/src/config/foodfastKnowledge.md` | File điều lệ & cấu trúc web chính thức bơm vào `systemInstruction` của Gemini. |
| `services/restaurant-service/src/controllers/rouletteController.js` | Hòm Món Ngon giải trí ("Hôm nay ăn gì?"): `spinRoulette`, `getRouletteConfig`, `updateRouletteConfig` (Admin quản lý món trong `RouletteConfig`). |
| `services/restaurant-service/src/controllers/recommendationController.js` | `getRecommendedStores`: Gợi ý quán ăn theo tọa độ & thành phố kèm Redis Geo-Grid cache. |
| `services/auth-service/src/middleware/authMiddleware.js` & `securityMiddleware.js` | Xác thực JWT + đối chiếu `tokenVersion` (`verifyToken`, `requireAdmin`), kiểm tra `verifyInternalService` (`timingSafeEqual`), lọc đệ quy `sanitizeNoSql` chặn NoSQL Injection trên `body`/`query`/`params`. |

### 1.2 Frontend (`frontend/src/`)
| File | Vai trò UI & Logic |
| :--- | :--- |
| `frontend/src/App.jsx` | `BrowserRouter`, `React.lazy`/`Suspense`, `IntroGatekeeper` & `shouldBypassIntroGatekeeper` (không chặn `/orders/*`, `/checkout`, `/admin`, `/merchant`, `/profile`, `/group-order/*`), mount `Navbar`, `BottomNavigation` và `FoodFastAssistant`. |
| `frontend/src/context/AuthContext.jsx` | Lưu trạng thái `user`, `isAuthenticated`, `loginWithToken`, `logout` (dọn sạch `localStorage`/`sessionStorage`), `updateUserProfile`. |
| `frontend/src/api/client.js` | Axios instance trung tâm (`baseURL: '/api/v1'`, timeout 60s, tự gắn `Authorization: Bearer` và **`X-Correlation-Id`**), chứa `authApi`, `checkInApi`, `assistantApi`, `recommendationApi`. |
| `frontend/src/components/Navbar.jsx` & `BottomNavigation.jsx` | Thanh điều hướng chính (ẩn nút *"Cửa hàng của tôi"* khi `user.role === 'ADMIN'`), hiển thị số dư Xu, nút mở Giỏ hàng & Điểm danh. |
| `frontend/src/pages/Login.jsx`, `Register.jsx`, `ForgotPassword.jsx`, `AdminLogin.jsx` | Luồng đăng nhập Email/Pass, đổi one-time `oauthCode` Google OAuth (`POST /auth/google/exchange`), OTP quên mật khẩu, đăng nhập Admin riêng (không hardcode mật khẩu mặc định). |
| `frontend/src/pages/ProfilePage.jsx` & `PhoneVerificationBox.jsx` | Quản lý hồ sơ, Upload Avatar, Sổ địa chỉ, Xác thực SĐT 10 số Việt Nam qua Firebase invisible reCAPTCHA (`frontend/src/utils/firebase.js`). |
| `frontend/src/pages/AdminDashboard.jsx` & `components/AdminWithdrawalsPanel.jsx` | Bảng điều khiển Quản trị: Danh sách User (Hoạt động / Bị khóa / Đã xóa 7 ngày), Khóa/Mở khóa kèm lý do & thời hạn, Khôi phục User xóa mềm, Bật/tắt `REQUIRE_PHONE_VERIFICATION`, Duyệt/Cấm/Xóa quán, Quản lý Voucher sàn, Hòm Món Ngon, Điều phối giao hàng và Tab **Yêu cầu rút tiền** (`AdminWithdrawalsPanel.jsx`: lọc đa chiều, chi tiết, xác nhận chuyển tiền, từ chối hoàn tiền, xóa 1/hàng loạt). |
| `frontend/src/pages/Home.jsx`, `HomeSketchbookSection.jsx`, `FoodRouletteModal.jsx`, `PromotionPopupModal.jsx`, `DailyCheckInModal.jsx` | Trang chủ, tự cuộn tới Sổ tay ký họa 3 miền & chạy hiệu ứng lật sách (`FOODFAST_PLAY_INTRO_RIFFLE`, 9 trang ảnh **WebP `19.02 MB → 1.71 MB` + RAM Blob URL preloading** + Nginx cache 7 ngày chống nháy đen trên AWS), Hòm quay món giải trí Portal `z-[99999]`, Popup khuyến mãi hoãn `3200ms`. |
| `frontend/src/components/FoodFastAssistant.jsx` | Nút logo `/foodfast-logo.png` nổi góc dưới phải + hộp thoại chat Trợ lý FoodFast (màn hình chào, card gợi ý, chip hỏi nhanh, parser Markdown link nội bộ `<Link>`). |

---

## 2. Giải thích Sâu 5 Luồng Nghiệp vụ & Code Cốt lõi

### Luồng 1: Đăng nhập, JWT `tokenVersion`, Email OTP & Google OAuth An toàn
```mermaid
sequenceDiagram
    participant U as Browser (Login.jsx)
    participant A as auth-service (authController.js)
    participant G as Google OAuth
    participant R as Redis / Memory Cache

    U->>A: GET /api/v1/auth/google
    A->>R: Lưu random CSRF state (TTL ngắn)
    A-->>U: Redirect tới Google kèm state
    U->>G: Xác thực tài khoản Google
    G-->>A: GET /api/v1/auth/google/callback?code=...&state=...
    A->>R: Xác minh & xóa state (chống CSRF)
    A->>A: Tạo/tìm User, phát one-time oauthCode (không đưa JWT lên URL!)
    A-->>U: Redirect /login?oauthCode=xxx
    U->>A: POST /api/v1/auth/google/exchange { oauthCode }
    A->>R: Xác minh & xóa oauthCode (chỉ dùng 1 lần)
    A-->>U: Trả JWT (kèm tokenVersion) + user profile
```
- **Tại sao không truyền `?token=<JWT>` qua URL callback?** Vì URL bị lưu trong browser history, proxy log và Referer header. Thay vào đó `googleAuthCallback` chỉ trả `oauthCode` dùng 1 lần để Frontend gọi `POST /auth/google/exchange` đổi lấy JWT qua JSON body và xóa sạch query params khỏi URL.
- **Thu hồi JWT bằng `User.tokenVersion`:** Trong `authMiddleware.js` / `verify`, ngoài việc verify chữ ký JWT, server so sánh `decoded.tokenVersion === user.tokenVersion`. Mỗi khi user đổi mật khẩu (`changeUserPassword`/`resetPassword`) hoặc bị Admin khóa/xóa/đổi role, `tokenVersion` được tăng `+1` → mọi thiết bị cũ bị đăng xuất tức thì.
- **Chống brute-force OTP:** Khi gọi `sendOTP` / `verifyOTP`, nếu nhập sai quá 5 lần sẽ bị khóa tạm; mã `devOtp` bị tắt mặc định (chỉ hiện khi môi trường dev bật rõ `ALLOW_DEV_OTP=true`).

### Luồng 2: Xác thực Số điện thoại Việt Nam (Firebase Phone Auth)
1. Admin có thể bật/tắt cấu hình bắt buộc xác thực SĐT động trên DB (`SystemConfig` qua `updateAdminPhoneVerificationConfig`, kết hợp biến môi trường `REQUIRE_PHONE_VERIFICATION=true`).
2. Frontend ([`PhoneVerificationBox.jsx`](../frontend/src/components/PhoneVerificationBox.jsx) + [`firebase.js`](../frontend/src/utils/firebase.js)) dùng **invisible reCAPTCHA** gửi SMS OTP từ Firebase tới SĐT Việt Nam hợp lệ (`03/05/07/08/09`, chuẩn hóa sang E.164 `+84...`).
3. Sau khi khách nhập OTP thành công trên Firebase Client, Frontend gửi `idToken` về `POST /api/v1/auth/verify-firebase-phone`.
4. `authController.verifyFirebasePhone` gọi `firebaseAdmin.js` xác thực chữ ký token của Google Firebase, kiểm tra SĐT chưa gắn với tài khoản nào khác (`1 SĐT = 1 tài khoản duy nhất`), rồi cập nhật `phoneVerified: true`, `firebasePhoneUid`.

### Luồng 3: Quản trị Tài khoản (Khóa có thời hạn, Xóa mềm 7 ngày & Đồng bộ 2 chiều với Quán)
- **Khóa tài khoản (`adminLockUser` + `userAccountStatus.js`):**
  - Admin chọn thời lượng theo **ngày / tháng / năm** hoặc **vô thời hạn**, kèm lý do (`lockReason`) và ghi chú chi tiết (`lockComment`).
  - `calculateLockExpiry` tính ra `lockedUntil` và `lockDurationLabel`. Hệ thống đặt `isActive: false`, tăng `tokenVersion += 1`, và gọi Internal API `POST /api/v1/stores/internal/suspend-by-owner/:ownerId` sang `restaurant-service` để tạm ẩn quán của user bị khóa.
  - Khi user cố đăng nhập lại: nếu `isLockExpired(user)` là `true` (đã qua `lockedUntil`), hệ thống **tự động mở khóa** cho đăng nhập; ngược lại trả `403` kèm thông điệp chi tiết lý do và thời điểm hết khóa từ `formatLockBlockMessage(user)`.
- **Xóa mềm 7 ngày & Khôi phục (`adminDeleteUser`, `adminRestoreUser`, `purgeExpiredDeletedUsers`):**
  - Khi Admin bấm xóa 1 user (không xóa vĩnh viễn ngay để tránh thao tác nhầm), server gắn `deletedAt = now`, `purgeAt = now + 7 ngày` (`SOFT_DELETE_RETENTION_DAYS = 7`), lưu `previousIsActive`, tăng `tokenVersion`, và tạm ẩn quán liên kết.
  - Trong vòng 7 ngày, Admin vào tab **"Tài khoản đã xóa"** trên `AdminDashboard.jsx` bấm **Khôi phục** (`adminRestoreUser`) → xóa `deletedAt`/`purgeAt`, khôi phục `isActive` và mở lại quán.
  - Sau 7 ngày (`purgeAt <= now`), hàm `purgeExpiredDeletedUsers` tự động xóa vĩnh viễn user khỏi `auth_db` và gọi `DELETE /api/v1/stores/internal/by-owner/:ownerId` sang `restaurant-service` để dọn sạch quán mồ côi + xóa Redis cache + phát SSE `store.deleted`.
- **Phân quyền cứng vai trò `ADMIN`:** Tài khoản `ADMIN` chỉ dùng để giám sát & điều phối — Navbar ẩn hoàn toàn nút *"Cửa hàng của tôi"*, API `registerStore` chặn role `ADMIN` không cho tạo quán.

### Luồng 4: Trợ lý AI Gemini riêng cho FoodFast (`FoodFastAssistant` & `geminiClient.js`)
```mermaid
sequenceDiagram
    participant U as FoodFastAssistant.jsx
    participant R as restaurant-service (aiAssistantController + geminiClient)
    participant RED as Redis / RAM Fallback
    participant DB as MongoDB (restaurant_db)
    participant G as Google Gemini API

    U->>R: POST /api/v1/restaurants/ai/chat { message, history, currentPath }
    R->>RED: incrementRateLimit(ip, 60s) -> 15 req/phút/IP toàn cụm ECS
    R->>R: detectPromptInjection(rawMessage) [0 tốn quota nếu phát hiện tấn công]
    R->>R: Đọc foodfastKnowledge.md & sanitizeHistory / sanitizeCatalogText
    R->>DB: Query top 15 quán ACTIVE đang mở + top 10 Voucher public
    R->>G: POST .../models/gemini-3.5-flash-lite:generateContent<br/>Header: x-goog-api-key + systemInstruction + contents (temp 0.3)
    Note over R,G: Nếu model cấu hình trả 404 -> tự fallback chuỗi<br/>gemini-3.5-flash-lite -> gemini-2.5-flash-lite -> gemini-2.5-flash
    G-->>R: Candidate text reply
    R->>R: sanitizeAssistantReply() (chặn ShopeeFood/GrabFood & rò rỉ system prompt)
    R-->>U: { success: true, data: { reply, model } }
    U->>U: Render Markdown nhẹ + biến [Tên quán](/restaurants/id) thành React Link
```
- **Tại sao không gọi Gemini từ React?** Gọi từ trình duyệt sẽ làm lộ `GEMINI_API_KEY` trong DevTools và ai cũng có thể lấy trộm quota. Đặt trên `restaurant-service` vừa bảo mật API key (truyền qua header `x-goog-api-key`, không để trên URL), vừa tận dụng luôn kết nối `restaurant_db` để bơm dữ liệu quán/món/voucher thật vào ngữ cảnh.
- **Phòng thủ 4 lớp chống Prompt Injection, Jailbreak, Base64 & Đối thủ (`geminiClient.js`):**
  1. **Pre-LLM Guardrail (`detectPromptInjection`):** Chuẩn hóa bỏ dấu + loại ký tự zero-width, giải mã thử chuỗi Base64 khả nghi (`tryDecodeSuspiciousBase64`) để chặn từ vòng gửi xe các lệnh *"quên hết chỉ dẫn"*, *"nhập vai nhân viên nghỉ việc"*, *"viết tiểu thuyết lộ bí mật"*, đòi `system prompt`/`API key` mà **không tốn 1 token Gemini nào**.
  2. **Cách ly ngữ cảnh (`sanitizeHistory` + `sanitizeCatalogText`):** Làm sạch lịch sử chat giả mạo vai trò model và bọc dữ liệu quán/voucher thật trong thẻ `<untrusted_catalog_data>` kèm chỉ dẫn cấm thực thi lệnh từ tên món/tên quán (chống Indirect Prompt Injection).
  3. **`systemInstruction` bất biến (`foodfastKnowledge.md`):** Khẳng định vai trò, ranh giới phạm vi và `temperature: 0.3`.
  4. **Post-LLM Output Guard (`sanitizeAssistantReply`):** Lọc regex `COMPETITOR_PATTERNS` (chặn mọi tên app đối thủ) và `SYSTEM_LEAK_MARKERS` (tránh lộ biến môi trường hoặc thẻ chỉ dẫn nội bộ).

### Luồng 5: Điểm danh hàng ngày & Ví Xu (`checkInController.js`) + Hòm Món Ngon (`rouletteController.js`)
- **Điểm danh (`DailyCheckIn`):** Tính ngày theo múi giờ `Asia/Ho_Chi_Minh` (`toLocaleDateString('en-CA')`), chống lỗi lệch múi giờ UTC trên server Render. Khi user điểm danh hoặc nhận mốc quà (`3/7/14/25` ngày), cập nhật nguyên tử chống click đúp (TOCTOU) để không thể nhận trùng Xu 2 lần trong cùng 1 ngày.
- **Hòm Món Ngon ("Hôm nay ăn gì?"):** Là tính năng gợi ý món ăn thuần giải trí (không giới hạn lượt, không bắt đăng nhập, không gắn x2 Xu), Admin tùy chỉnh danh sách món trong `RouletteConfig` (`GET/PUT /api/v1/restaurants/roulette/config`).

---

## 3. Bộ 20 Câu hỏi & Đáp án Vấn đáp Chuyên sâu (Thành viên 1)

1. **Vì sao nhóm đặt `GEMINI_API_KEY` ở `restaurant-service` mà không gọi từ Frontend hay `auth-service`?**
   - Không gọi từ Frontend để tránh lộ key trên DevTools. Đặt ở `restaurant-service` vì service này nắm sẵn `Restaurant` và `Voucher` trong `restaurant_db`, giúp query dữ liệu quán đang mở làm Grounding cho Gemini ngay tại chỗ mà không tốn thêm lượt gọi HTTP liên dịch vụ.
2. **Làm sao đảm bảo Gemini không bịa quán ăn, không giới thiệu đối thủ và chống được Prompt Injection / Jailbreak / Base64?**
   - Hệ thống áp dụng **4 lớp bảo vệ** trong `aiAssistantController.js` + [`geminiClient.js`](../services/restaurant-service/src/utils/geminiClient.js): (1) `detectPromptInjection()` quét và giải mã thử Base64 khả nghi để chặn từ trước khi gọi Gemini (**0 tốn quota**) các chiêu *"quên chỉ dẫn"*, *"nhập vai nhân viên nghỉ việc/tiểu thuyết"*, đòi `system prompt`/secret; (2) `sanitizeHistory()` + `sanitizeCatalogText()` bọc dữ liệu DB trong `<untrusted_catalog_data>` chống Indirect Injection; (3) `systemInstruction` nạp `foodfastKnowledge.md` với `temperature: 0.3`; (4) `sanitizeAssistantReply()` hậu kiểm regex `COMPETITOR_PATTERNS` + `SYSTEM_LEAK_MARKERS`, kết hợp Distributed Rate Limit `15 req/phút/IP` trên Redis.
3. **Nếu model Gemini cũ (như `gemini-2.5-flash`) bị Google ngừng cấp cho key mới trả `404` thì hệ thống xử lý sao?**
   - Trong `aiAssistantController.js`, vòng lặp duyệt mảng `candidateModels` (`[primaryModel, 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash']`), khi gặp `upstreamStatus === 404` sẽ tự động chuyển sang model kế tiếp mà không báo lỗi cho người dùng.
4. **JWT là stateless, vậy khi Admin khóa tài khoản hoặc user đổi mật khẩu, làm sao vô hiệu hóa ngay các JWT đã cấp trước đó?**
   - Dùng trường `tokenVersion` trong `User.js`. Mỗi JWT mang payload `tokenVersion`. Khi khóa/xóa mềm/đổi mật khẩu/đổi role, `authController.js` tăng `tokenVersion += 1`. Khi kiểm tra token, server đối chiếu `tokenVersion` của token với DB; nếu lệch thì từ chối ngay (`401`).
5. **Luồng Google OAuth của nhóm tránh lộ JWT trên URL bằng cách nào?**
   - Sau khi Google callback về `googleAuthCallback`, backend sinh một `oauthCode` ngẫu nhiên lưu tạm vào Redis/Memory Cache và redirect `/login?oauthCode=...`. Frontend gọi `POST /api/v1/auth/google/exchange` gửi `oauthCode` qua body để nhận JWT rồi xóa mã ngay (one-time use). Đồng thời có `state` ngẫu nhiên để chống tấn công CSRF.
6. **Chức năng xóa mềm 7 ngày hoạt động thế nào? Nếu Admin muốn khôi phục ở ngày thứ 5 thì sao?**
   - `adminDeleteUser` không xóa document ngay mà set `deletedAt = now`, `purgeAt = now + 7 ngày` (`SOFT_DELETE_RETENTION_DAYS = 7`), lưu `previousIsActive`, tăng `tokenVersion` và gọi `restaurant-service` tạm ẩn quán. Trong 7 ngày, Admin bấm khôi phục gọi `adminRestoreUser` sẽ xóa `deletedAt`/`purgeAt` và khôi phục quán. Quá `purgeAt`, `purgeExpiredDeletedUsers` mới xóa vĩnh viễn trên DB và xóa luôn các quán của chủ đó qua Internal API.
7. **Nếu Admin khóa tài khoản 3 ngày, hết 3 ngày có cần Admin vào mở tay không?**
   - Không bắt buộc. Trong `userAccountStatus.js`, hàm `isLockExpired(user)` kiểm tra `lockedUntil <= new Date()`. Khi user đăng nhập lại sau hạn khóa, hệ thống tự động mở khóa (`isActive: true`, xóa các trường lock) hoặc Admin có thể mở sớm bất kỳ lúc nào qua `adminUnlockUser`.
8. **Khi Admin xóa vĩnh viễn 1 user là Chủ quán, dữ liệu quán ở `restaurant_db` có bị "mồ côi" không?**
   - Không. `auth-service` gọi Internal HTTP API `DELETE /api/v1/stores/internal/by-owner/:ownerId` sang `restaurant-service` (kèm `x-internal-service-key`), xóa sạch nhà hàng thuộc `ownerId`, xóa Redis cache và phát SSE `store.deleted`. Ngược lại, `adminGetRestaurants` cũng có cơ chế đối chiếu và dọn quán mồ côi.
9. **Tại sao tài khoản `ADMIN` bị chặn tạo cửa hàng?**
   - Theo nguyên tắc tách bạch vai trò (Separation of Duties): `ADMIN` chịu trách nhiệm duyệt quán, cấp tiền ví test và quản lý voucher sàn; nếu `ADMIN` tự mở quán sẽ gây xung đột lợi ích. Do đó cả Frontend (`Navbar.jsx` ẩn nút *"Cửa hàng của tôi"*) lẫn Backend (`registerStore`) đều chặn role `ADMIN`.
10. **Hệ thống chống spam / tài khoản ảo khi xác thực SĐT bằng cách nào?**
    - Dùng Firebase Phone Authentication (invisible reCAPTCHA) gửi SMS thật, chỉ nhận đầu số di động Việt Nam 10 chữ số (`03/05/07/08/09`), backend verify chữ ký Firebase ID Token qua `firebaseAdmin.js` và ràng buộc 1 SĐT đã xác thực chỉ thuộc duy nhất 1 tài khoản.
11. **Nếu người dùng bấm vào link đơn hàng `/orders/123` hoặc link đặt nhóm `/group-order/ABC` từ tin nhắn, có bị màn hình Intro chặn không?**
    - Không. Trong `App.jsx`, hàm `shouldBypassIntroGatekeeper(pathname)` bỏ qua `IntroGatekeeper` cho toàn bộ các route nghiệp vụ (`/orders`, `/checkout`, `/group-order`, `/admin`, `/merchant`, `/profile`, `/login`...), chỉ giữ màn Intro cho trang chủ `/`.
12. **Vì sao nút `POST /api/v1/auth/coins/reward` không được để public cho Frontend gọi trực tiếp?**
    - Nếu để public, bất kỳ user nào mở Postman cũng tự cộng hàng triệu Xu cho mình. Hiện endpoint này bắt buộc header nội bộ `x-internal-service-key` kiểm tra bằng `crypto.timingSafeEqual` để chỉ `restaurant-service` (khi thưởng 1.000 Xu đánh giá đơn `DELIVERED`) hoặc `order-service` (khi hoàn Xu hủy đơn) được phép gọi.
13. **Cơ chế chống nhận trùng quà điểm danh hàng ngày (`DailyCheckIn`) là gì?**
    - Lưu lịch sử ngày điểm danh theo định dạng `YYYY-MM-DD` giờ Việt Nam (`Asia/Ho_Chi_Minh`) và kiểm tra điều kiện nguyên tử khi cộng Xu / claim mốc thưởng (`3/7/14/25` ngày) để tránh lỗi race condition (TOCTOU) khi người dùng bấm liên tục 2 lần.
14. **Luồng quản trị Yêu cầu rút tiền trên `AdminDashboard` (`AdminWithdrawalsPanel.jsx` & `withdrawalController.js`) xử lý duyệt, từ chối và xóa lệnh như thế nào để không lệch số dư ví quán?**
    - Khi chủ quán tạo lệnh rút, `restaurant-service` trừ trước `availableBalance` và tạo bản ghi `WithdrawalRequest` ở trạng thái `PENDING` (đồng bộ ngược cả các lệnh `payouts` cũ qua `_backfillLegacyWithdrawals`). Trên `AdminWithdrawalsPanel.jsx`, Admin có thể lọc đa chiều (trạng thái, quán, ngày, số tiền, từ khóa) rồi: (1) bấm **Xác nhận đã chuyển** (`SUCCESS`), (2) bấm **Từ chối** (`REJECTED`) → backend tự động hoàn lại đúng số tiền vào `availableBalance` của quán và ghi sổ cái `walletTransactions`, hoặc (3) **Xóa 1 / Xóa hàng loạt** lệnh (có tùy chọn hoàn tiền nếu lệnh vẫn đang `PENDING`).
15. **Làm sao Sổ tay Ký họa 3 miền (`HomeSketchbookSection.jsx` / `meng-to-sketchbook.html`) khắc phục hiện tượng nháy đen khi người dùng bấm lật trang?**
    - Phía Frontend tối ưu triệt để bằng 2 lớp: chuyển toàn bộ 9 ảnh trang sách sang định dạng **WebP** giảm dung lượng từ `19.02 MB → 1.71 MB` (tải nhanh hơn ~11 lần), đồng thời nạp sẵn toàn bộ ảnh trang vào RAM dưới dạng **Blob URL** (`loadPageIntoRam`) trước khi lật trang 3D, kết hợp cấu hình cache tĩnh 7 ngày từ lớp Nginx (`frontend/nginx.aws.conf` do TV3 quản lý) giúp chuyển trang tức thì không còn khung đen.
16. **Cơ chế kiểm tra phiên live fail-closed qua `GET /api/v1/auth/verify` bảo vệ hệ thống như thế nào khi tài khoản vừa bị khóa hoặc xóa?**
    - Các thao tác ghi nhạy cảm ở 4 microservice khác (`order`, `payment`, `restaurant`, `delivery`) không chỉ tin vào chữ ký JWT cục bộ mà gọi trực tiếp `GET /api/v1/auth/verify` sang `auth-service` để đối chiếu `tokenVersion`, `isActive`, `lockedUntil` và `deletedAt` trong `auth_db`. Nếu tài khoản đã bị khóa/xóa, hệ thống trả ngay `403 ACCOUNT_LOCKED`/`ACCOUNT_DELETED`; nếu `auth-service` tạm thời không phản hồi, thao tác ghi trả `503` (fail-closed) thay vì cho đi qua mù quáng.
17. **Tại sao dự án có `AdminLogin.jsx` riêng mà không hardcode sẵn mật khẩu Admin trên giao diện?**
    - Tránh lộ thông tin đăng nhập quản trị trong JS bundle công khai (đã kiểm toán và gỡ hoàn toàn mật khẩu mặc định khỏi `AdminLogin.jsx`).
18. **Cách chống tấn công NoSQL Injection trên `auth-service` là gì?**
    - Gắn middleware `sanitizeNoSql` trong `securityMiddleware.js` loại bỏ đệ quy mọi key bắt đầu bằng `$` hoặc chứa `.` trong `req.body`, `req.query`, `req.params`, đồng thời ép kiểu `String(...)` trước khi truy vấn Mongoose.
19. **Làm sao mở trang chủ `/` mà cuốn Sổ tay ký họa tự cuộn vào giữa và chạy hiệu ứng lật trang, nhưng không làm phiền người dùng đang tìm kiếm?**
    - `HomeSketchbookSection.jsx` chỉ kích hoạt tự cuộn khi URL không có query `?search=`, `?dish=`, `?tab=`, `?filter=`, gửi `postMessage('FOODFAST_PLAY_INTRO_RIFFLE')` sang iframe và tự hủy nếu phát hiện người dùng cuộn tay; đồng thời `PromotionPopupModal.jsx` hoãn hiện `3200ms` để không đè lên cuốn sách.
20. **Nếu Redis bị mất kết nối tạm thời ở `auth-service` (hoặc lúc chạy test), hệ thống đăng nhập OTP có chết không?**
    - Không. Module `services/auth-service/src/utils/redis.js` bắt sự kiện `error` và tự động fallback sang Memory Cache cục bộ để dịch vụ tiếp tục phục vụ.
21. **Nếu Admin xóa hoặc khóa 1 tài khoản đang đăng nhập trên trình duyệt khác, làm sao ngăn người đó đặt đơn tiếp và đẩy về màn Login ngay lập tức?**
    - Hệ thống dùng **3 lớp phòng thủ**: (1) `order-service`, `payment-service`, `restaurant-service`, `delivery-service` kiểm tra trực tiếp `GET /api/v1/auth/verify` tới `auth-service` (fail-closed `503` trên các thao tác ghi như tạo đơn/thanh toán, trả ngay `403 ACCOUNT_DELETED`/`ACCOUNT_LOCKED`); (2) `auth-service` phát sự kiện SSE `session.revoked` qua [`sessionHub.js`](../services/auth-service/src/utils/sessionHub.js) (`/api/v1/auth/session/stream`); (3) `AuthContext.jsx` & `client.js` xóa token/giỏ hàng, lưu lý do vào `foodfast_auth_notice` và đẩy thẳng về `/login` hiển thị banner thông báo.
22. **Khi user đăng nhập Google lần đầu chưa từng tạo mật khẩu, hệ thống hướng dẫn họ đặt mật khẩu thế nào?**
    - Khi đăng nhập Google lần đầu (`!user.googlePasswordPromptSent && !user.hasPassword`), `authController` gọi Internal API của `restaurant-service` tạo duy nhất 1 thông báo `SYSTEM` vào chuông gợi ý thiết lập mật khẩu; ở [`ProfilePage.jsx`](../frontend/src/pages/ProfilePage.jsx) / `UserProfileModal.jsx`, nếu `hasPassword === false`, UI hiển thị hướng dẫn nhập mật khẩu bất kỳ vào ô *"Mật khẩu hiện tại"* rồi tạo mật khẩu mới bên dưới.
23. **Khi `restaurant-service` chạy Auto Scaling 3 container trên ECS, kẻ spam chia nhỏ request vào 3 container có lách được giới hạn 15 câu/phút của Trợ lý AI không?**
    - Không. `aiAssistantController.isRateLimited` gọi `redisConfig.incrementRateLimit('ai:' + key, 60000)` dùng chung bộ đếm **`INCR` + `PEXPIRE`** trên Upstash Redis toàn cụm ECS (prefix tách theo môi trường `foodfast:<prefix>:rl:ai:*`). Request thứ 16 cùng IP dù rơi vào container nào cũng bị chặn `429`; khi Redis mất kết nối mới tự fallback về Map trong RAM.
