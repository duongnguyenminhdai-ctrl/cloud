# FoodFast Full-System Audit, Testing & Bug-Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Vá triệt để 7 nhóm lỗi bảo mật, độ tin cậy phiên đăng nhập, tải gói giao diện khi rolling deploy và hạ tầng AWS CloudFormation phát hiện qua kiểm toán tĩnh + probe thực tế trên `https://lmh.id.vn`, đồng thời khóa chặt bằng bộ kiểm thử tự động (Unit + E2E + Live Probe).

**Architecture:** Giữ nguyên kiến trúc 5 Microservices Database-per-Service (Zero `useDb()`) và Frontend SPA sau AWS ALB (`https://lmh.id.vn`), sửa đúng tại nguồn gây lỗi theo nguyên tắc tối giản (`ponytail.md`, không cài thêm thư viện mới). Mọi bản vá code đều bắt đầu bằng bài test thất bại trước (`test-driven-development`), sau đó cập nhật hạ tầng AWS CloudFormation/ECR và kiểm chứng thực nghiệm lại trên `https://lmh.id.vn`.

**Tech Stack:** Node.js 20, Express, Mongoose, Redis (`redis`), Jest + Supertest, React 18 + Vite + React Router v6, Nginx, AWS CloudFormation (ALB, ECS Fargate, ECR, SSM Parameter Store), GitHub Actions OIDC.

**Spec:** `GEMINI.md` & `.gemini/rules/ponytail.md`

## Global Constraints

- Thương hiệu chính thức: **FoodFast** (tuyệt đối không dùng tên bên thứ ba như ShopeeFood / Shopee Partner).
- Tuyệt đối không dùng icon `Sparkles` trong `frontend/src` (0 kết quả).
- Cô lập Database-per-Service tuyệt đối: 0 lệnh `useDb()` trên toàn bộ `services/`.
- Không tự ý cài đặt thêm npm package mới (`ponytail.md`).
- Không commit `.env`, `aws/.env.aws`, Service Account JSON hay token bí mật; không tự ý chạy `git push` khi người dùng chưa yêu cầu rõ ràng.
- Luồng giao hàng Phương án B: `ENABLE_DELIVERY_SIMULATION=false` mặc định trên môi trường cloud để đơn dừng ở `FINDING_DRIVER` chờ điều phối hoặc bấm mô phỏng 11s.
- Bắt buộc chạy xanh `npm test`, `npm run test:e2e` và `npm run build --prefix frontend` sau lần sửa cuối cùng.

## Review Focus

- `FIREBASE_SERVICE_ACCOUNT_JSON="not-configured"` (giá trị placeholder từ AWS SSM) kết hợp với bản ghi cũ `SystemConfig(REQUIRE_PHONE_VERIFICATION=true)` trong MongoDB Atlas không được làm log lỗi `JSON.parse` và không được gây deadlock bắt buộc SMS OTP khi `firebaseConfigured === false`.
- `REDIS_URL` dạng `rediss://default:<password>@host:6379` trên `auth-service` phải được che mật khẩu (`******`) trong mọi dòng log console/CloudWatch và không tự mở kết nối ngầm khi `NODE_ENV === 'test'`.
- Khi trình duyệt đang mở tab cũ hoặc gặp rolling deploy ECS khiến file chunk `React.lazy` trả về `404`, ứng dụng phải tự reload có kiểm soát đúng 1 lần (chống vòng lặp reload vô hạn qua `sessionStorage`) hoặc hiển thị khung khôi phục lỗi thay vì trắng màn hình `#ece7dc`.
- Khi `authApi.verify()` lúc tải trang gặp lỗi mạng tạm thời / `502` / `503` (ví dụ lúc redirect từ VNPay Sandbox về `/orders/:id` hoặc lúc rolling deploy), `AuthContext` phải giữ nguyên phiên đăng nhập cục bộ thay vì gọi `logout()` xóa sạch token và giỏ hàng.
- Mọi truy cập HTTP cổng 80 vào `/api/v1/*` trên tên miền HTTPS `lmh.id.vn` phải nhận `301` chuyển hướng sang `https://lmh.id.vn:443/...` và phản hồi SPA từ `frontend/nginx.aws.conf` phải có đầy đủ security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).

---

### Task 1: Bảo mật Log Redis, Đóng Socket Test & Xử lý Placeholder Firebase trên `auth-service`

**Files:**
- Modify: `services/auth-service/src/utils/redis.js:1-46`
- Modify: `services/auth-service/src/utils/firebaseAdmin.js:1-66`
- Create: `services/auth-service/tests/runtimeHardening.test.js`

**Interfaces:**
- Produces:
  - `maskRedisUrl(url: string) -> string` exported from `services/auth-service/src/utils/redis.js`
  - `resetFirebaseAdminStateForTests() -> void` and placeholder-safe `isFirebaseAdminConfigured() -> boolean` in `services/auth-service/src/utils/firebaseAdmin.js`

- [ ] **Step 1: Write the failing test in `services/auth-service/tests/runtimeHardening.test.js`**

```javascript
const { maskRedisUrl } = require('../src/utils/redis');
const firebaseAdmin = require('../src/utils/firebaseAdmin');

describe('Auth Service Runtime Hardening', () => {
  const origFbJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  afterEach(() => {
    if (origFbJson === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = origFbJson;
    if (typeof firebaseAdmin.resetFirebaseAdminStateForTests === 'function') {
      firebaseAdmin.resetFirebaseAdminStateForTests();
    }
  });

  test('maskRedisUrl ẩn hoàn toàn mật khẩu trong chuỗi kết nối rediss:// Upstash', () => {
    const raw = 'rediss://default:secretToken123@chief-fly-247931.upstash.io:6379';
    const masked = maskRedisUrl(raw);
    expect(masked).not.toContain('secretToken123');
    expect(masked).toContain('******');
    expect(masked).toContain('chief-fly-247931.upstash.io:6379');
  });

  test('isFirebaseAdminConfigured bỏ qua giá trị placeholder "not-configured" mà không ghi console.error', () => {
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = 'not-configured';
    if (typeof firebaseAdmin.resetFirebaseAdminStateForTests === 'function') {
      firebaseAdmin.resetFirebaseAdminStateForTests();
    }
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(firebaseAdmin.isFirebaseAdminConfigured()).toBe(false);
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --prefix services/auth-service -- tests/runtimeHardening.test.js`
Expected: FAIL (`maskRedisUrl is not a function` & `console.error` called with `"not-configured" is not valid JSON`)

- [ ] **Step 3: Implement `maskRedisUrl`, test-env guard in `redis.js`, and placeholder guard in `firebaseAdmin.js`**

In `services/auth-service/src/utils/redis.js`:
- Add `maskRedisUrl(url)` (using `new URL(url)` + regex fallback `/:([^:@]+)@/` -> `:******@`), use `maskRedisUrl(REDIS_URL)` in `connect` and `error` logs, guard auto-execution at startup with `if (process.env.NODE_ENV !== 'test') { connectRedis().catch(() => {}); }`, and export `maskRedisUrl`.
In `services/auth-service/src/utils/firebaseAdmin.js`:
- Ignore placeholder values (`'not-configured'`, `'none'`, `'false'`, `'null'`, `'undefined'`, `''`) before `JSON.parse`, and export `resetFirebaseAdminStateForTests()` resetting `firebaseApp = null; initAttempted = false;`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test --prefix services/auth-service -- tests/runtimeHardening.test.js`
Expected: PASS

---

### Task 2: Chống Deadlock Bắt Buộc SMS OTP Khi Server Chưa Cấu Hình Firebase Admin SDK

**Files:**
- Modify: `services/auth-service/src/utils/systemConfig.js:1-60`
- Modify: `services/auth-service/src/controllers/authController.js:2008-2030`
- Test: `services/auth-service/tests/runtimeHardening.test.js`

**Interfaces:**
- Consumes: `isFirebaseAdminConfigured()` from `services/auth-service/src/utils/firebaseAdmin.js`
- Produces: `getPhoneVerificationSetting() -> Promise<boolean>` returning `false` whenever `isFirebaseAdminConfigured() === false`; `PUT /api/v1/auth/admin/config/phone-verification` returning HTTP `400` when `{ required: true }` is requested while `isFirebaseAdminConfigured() === false`.

- [ ] **Step 1: Add failing deadlock-prevention tests to `services/auth-service/tests/runtimeHardening.test.js`**

```javascript
const request = require('supertest');
const jwt = require('jsonwebtoken');
const SystemConfig = require('../src/models/SystemConfig');
const { clearConfigCache, getPhoneVerificationSetting } = require('../src/utils/systemConfig');
const app = require('../app');

describe('Phone Verification Deadlock Guard when Firebase is not configured', () => {
  const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
  const adminToken = jwt.sign(
    { userId: '507f1f77bcf86cd799439011', role: 'ADMIN', email: 'admin@foodfast.vn' },
    JWT_SECRET
  );

  beforeEach(() => {
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = 'not-configured';
    firebaseAdmin.resetFirebaseAdminStateForTests();
    clearConfigCache();
  });

  test('Trả về required=false kể cả khi DB lưu REQUIRE_PHONE_VERIFICATION=true nếu Firebase chưa cấu hình', async () => {
    const spy = jest.spyOn(SystemConfig, 'findOne').mockReturnValue({
      lean: jest.fn().mockResolvedValue({ key: 'REQUIRE_PHONE_VERIFICATION', value: true })
    });
    try {
      expect(await getPhoneVerificationSetting()).toBe(false);
      const res = await request(app).get('/api/v1/auth/phone/config-status');
      expect(res.statusCode).toBe(200);
      expect(res.body.firebaseConfigured).toBe(false);
      expect(res.body.required).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  test('Chặn 400 khi Admin cố bật required=true nhưng máy chủ chưa cấu hình Firebase Admin SDK', async () => {
    const res = await request(app)
      .put('/api/v1/auth/admin/config/phone-verification')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ required: true });
    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/Firebase/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --prefix services/auth-service -- tests/runtimeHardening.test.js`
Expected: FAIL (`expect(received).toBe(false)` received `true`, and `PUT` returned `200` instead of `400`)

- [ ] **Step 3: Update `systemConfig.js` and `authController.js`**

- In `services/auth-service/src/utils/systemConfig.js`: check `if (!isFirebaseAdminConfigured()) return false;` at the top of `getPhoneVerificationSetting()`.
- In `services/auth-service/src/controllers/authController.js` (`updateAdminPhoneVerificationConfig`): after boolean type validation, if `targetValue === true && !isFirebaseAdminConfigured()`, return `res.status(400).json({ success: false, message: 'Máy chủ chưa cấu hình Firebase Admin SDK nên không thể bật bắt buộc xác thực SMS OTP.' })`.

- [ ] **Step 4: Run full `auth-service` test suite to verify green**

Run: `npm test --prefix services/auth-service`
Expected: PASS (all existing `phoneVerification.test.js`, `adversarialChallenge.test.js`, `auth.test.js`, and `runtimeHardening.test.js` green)

---

### Task 3: Chống Trắng Màn Hình Rolling Deploy (`lazyWithRetry` + `RouteErrorBoundary`) & Bền Vững Phiên Frontend

**Files:**
- Create: `frontend/src/utils/chunkLoadRecovery.js`
- Create: `frontend/src/components/RouteErrorBoundary.jsx`
- Modify: `frontend/src/App.jsx:1-30,137-176`
- Modify: `frontend/src/api/client.js:55-95,900-940,1115-1232`
- Modify: `frontend/src/context/AuthContext.jsx:120-147`
- Modify: `frontend/src/pages/OrderTracking.jsx:39-46,123-131,155-185`
- Create: `tests/e2e/frontendResilience.test.js`

**Interfaces:**
- Produces:
  - `isChunkLoadError(err: unknown) -> boolean`
  - `attemptChunkReloadOnce(options?: { storage?: Storage, pathname?: string, now?: number, reload?: () => void, cooldownMs?: number }) -> boolean`
  - `shouldForceLogoutOnVerifyError({ status?: number, code?: string }) -> boolean`
- Consumes: `PUBLIC_AUTH_ENDPOINT_REGEX` & `dispatchSessionRevokedIfNeeded` in `frontend/src/api/client.js`

- [ ] **Step 1: Write the failing test in `tests/e2e/frontendResilience.test.js`**

Test cases (reading/importing pure logic & auditing `client.js` / `App.jsx` invariants):
1. `isChunkLoadError` detects Vite/Rollup dynamic import errors (`Failed to fetch dynamically imported module`, `Importing a module script failed`, `ChunkLoadError`, `error loading dynamically imported module`) and rejects normal runtime `TypeError`.
2. `attemptChunkReloadOnce` calls `reload()` on first chunk failure for `/login`, skips reload if already reloaded within `15000ms` for `/login` (preventing infinite loop!), and allows reload again after cooldown expires.
3. `shouldForceLogoutOnVerifyError` returns `true` for `401` and `403` with `ACCOUNT_LOCKED`/`ACCOUNT_DELETED`/`SESSION_REVOKED`, and returns `false` for transient errors (`undefined`, `500`, `502`, `503`, `504`) so `AuthContext` never wipes `localStorage.token` on network hiccups or rolling deploys.
4. `PUBLIC_AUTH_ENDPOINT_REGEX` / `dispatchSessionRevokedIfNeeded` does NOT trigger `foodfast:session-revoked` on `401` responses from `/auth/otp/send`, `/auth/otp/verify`, `/auth/google/credential`, `/auth/phone/check-available`.
5. `frontend/src/api/client.js` contains **0** hardcoded `onrender.com` URLs.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/e2e/frontendResilience.test.js`
Expected: FAIL (`Cannot find module '../../frontend/src/utils/chunkLoadRecovery.js'` and `onrender.com` found in `client.js`)

- [ ] **Step 3: Implement `chunkLoadRecovery.js`, `RouteErrorBoundary.jsx`, and patch `App.jsx`, `client.js`, `AuthContext.jsx`, `OrderTracking.jsx`**

- `frontend/src/utils/chunkLoadRecovery.js` (ESM/CJS universal or ESM transpiled cleanly; export `isChunkLoadError`, `attemptChunkReloadOnce`, `shouldForceLogoutOnVerifyError`, `installVitePreloadErrorHandler`).
- `frontend/src/components/RouteErrorBoundary.jsx`: React ErrorBoundary with `resetKey={location.pathname}`, Vietnamese FoodFast recovery UI + **"Tải lại trang"** button, calling `attemptChunkReloadOnce` automatically if `isChunkLoadError(error)`.
- `frontend/src/App.jsx`: wrap all 14 `lazy(...)` imports with `lazyWithRetry`, call `installVitePreloadErrorHandler()`, and wrap `<Suspense>` in `<RouteErrorBoundary resetKey={location.pathname}>`.
- `frontend/src/api/client.js`: expand `PUBLIC_AUTH_ENDPOINT_REGEX` to cover `otp\/(send|verify)|google\/(exchange|credential)|phone\/(check-available|config-status)`, and remove all 7 hardcoded `onrender.com` fallback blocks (lines 910, 931, 1127, 1152, 1176, 1200, 1224), keeping localhost fallbacks strictly gated on `isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL`.
- `frontend/src/context/AuthContext.jsx`: in `verifySavedToken`, use `shouldForceLogoutOnVerifyError({ status, code: data?.code })` — only call `forceLogout` on explicit `401` or `403` revocation; on transient network/`5xx` errors keep cached session and log a warning instead of calling `logout()`.
- `frontend/src/pages/OrderTracking.jsx`: distinguish `401`/`403` error (`authError = true`) so an unauthenticated visitor sees `"Vui lòng đăng nhập đúng tài khoản đã đặt đơn để xem tiến trình đơn hàng này."` with a **"Đăng nhập ngay"** button leading to `/login` instead of misleading `"Không thể tìm thấy thông tin đơn hàng này."`.

- [ ] **Step 4: Run test & frontend production build to verify green**

Run: `npx jest tests/e2e/frontendResilience.test.js` and `npm run build --prefix frontend`
Expected: PASS and `vite build` exit 0

---

### Task 4: Chuẩn Hóa AWS CloudFormation (`01-foundation.yaml`, `02-ecs-services.yaml`), Nginx Security Headers & GitHub Actions CD

**Files:**
- Modify: `aws/01-foundation.yaml:35-40,280-296,548-634`
- Modify: `aws/02-ecs-services.yaml:217-232,333-346,439-451,533-552,639-652`
- Modify: `frontend/nginx.aws.conf:1-30`
- Modify: `.github/workflows/deploy-aws.yml:100-135`
- Create: `tests/e2e/awsInfrastructureAudit.test.js`

**Interfaces:**
- Produces: Validated AWS CloudFormation templates + Nginx security headers + drift-free GitHub Actions CD workflow.

- [ ] **Step 1: Write the failing infrastructure audit test in `tests/e2e/awsInfrastructureAudit.test.js`**

Assertions against repo files:
1. `aws/02-ecs-services.yaml`:
   - `AuthTaskDefinition` defines `RESTAURANT_SERVICE_URL` (`http://restaurant-service:3001`) and `ORDER_SERVICE_URL` (`http://order-service:3002`).
   - `DeliveryTaskDefinition` defines `AUTH_SERVICE_URL`, `RESTAURANT_SERVICE_URL`, `ORDER_SERVICE_URL`, and sets `ENABLE_DELIVERY_SIMULATION` to `'false'`.
   - `RestaurantTaskDefinition` includes `GEMINI_API_KEY` secret and `AUTH_SERVICE_URL` + `ORDER_SERVICE_URL`.
   - `PaymentTaskDefinition` includes `AUTH_SERVICE_URL`, `RESTAURANT_SERVICE_URL`, `ORDER_SERVICE_URL`.
2. `aws/01-foundation.yaml`:
   - Defines `HasNoHttps: !Not [!Condition HasHttps]` and attaches `Condition: HasNoHttps` to HTTP port 80 API forward rules (`AuthListenerRule`, `RestaurantListenerRulePrimary`, `RestaurantListenerRuleSecondary`, `OrderListenerRule`, `PaymentListenerRule`, `DeliveryListenerRule`) so HTTP `/api/v1/*` redirects `301` to HTTPS when `HasHttps` is true.
   - `FrontendTargetGroup` enables `lb_cookie` stickiness to prevent chunk mismatch during rolling deployments.
3. `frontend/nginx.aws.conf`:
   - Includes `X-Content-Type-Options "nosniff"`, `X-Frame-Options "SAMEORIGIN"`, `Referrer-Policy "strict-origin-when-cross-origin"`, and `Permissions-Policy "camera=(), microphone=()"`.
4. `.github/workflows/deploy-aws.yml`:
   - Deploys `aws/02-ecs-services.yaml` via `aws cloudformation deploy` instead of `jq` cloning stale task definitions.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/e2e/awsInfrastructureAudit.test.js`
Expected: FAIL on all 4 groups of assertions

- [ ] **Step 3: Update `aws/01-foundation.yaml`, `aws/02-ecs-services.yaml`, `frontend/nginx.aws.conf`, and `.github/workflows/deploy-aws.yml`**

Apply exact IaC, Nginx header (`always` flag in both `/assets/` and `/` locations), and CD workflow updates while preserving `Metadata.AWSToolsMetrics.AWSAgentToolkit: aws-cloudformation@3` and all existing CloudFormation `Outputs`/`Exports`.

- [ ] **Step 4: Run E2E audit test & AWS CloudFormation server-side validation**

Run: `npx jest tests/e2e/awsInfrastructureAudit.test.js` and `aws cloudformation validate-template --template-body file://aws/01-foundation.yaml` and `aws cloudformation validate-template --template-body file://aws/02-ecs-services.yaml`
Expected: PASS and valid JSON output from CloudFormation API

---

### Task 5: Triển Khai Bản Vá Lên AWS (`ap-southeast-1`) & Kiểm Chứng End-to-End Thực Tế Trên `https://lmh.id.vn`

**Files:**
- No new source files; verifies complete workspace + live deployment on `https://lmh.id.vn`.

- [ ] **Step 1: Run complete local test & build verification gate**

Run: `npm test`, `npm run test:e2e`, `npm run build --prefix frontend`, Zero `Sparkles` & Zero `useDb()` scan.
Expected: 5/5 backend test suites PASS, 4/4 E2E test suites PASS, `vite build` exit 0, 0 policy violations.

- [ ] **Step 2: Deploy updated Foundation Stack (`01-foundation.yaml`), Build & Push Updated ECR Images, and Update Services Stack (`02-ecs-services.yaml`)**

Run:
1. `aws cloudformation deploy --stack-name foodfast-aws --template-file aws/01-foundation.yaml ...` (preserving `CustomDomainName=lmh.id.vn` and `AcmCertificateArn`).
2. Build & push updated Docker images (`frontend`, `auth-service`, `restaurant-service`, `order-service`, `payment-service`, `delivery-service`) with a fresh tag (`fix-<timestamp>`) via `aws/scripts/03-build-and-push.ps1` and deploy `aws/scripts/04-deploy-services.ps1 -ImageTag <tag> -RequirePhoneVerification false`.
3. Wait for `aws ecs wait services-stable` across all 6 ECS services.

- [ ] **Step 3: Execute Full Live Multi-Service Verification Probe & CloudWatch Log Audit**

Run live probe against `http://lmh.id.vn` and `https://lmh.id.vn` + check `/ecs/foodfast-aws/auth-service` logs:
Expected:
- `http://lmh.id.vn/` AND `http://lmh.id.vn/api/v1/vouchers/banners` -> `301` redirect to `https://lmh.id.vn:443/...`
- `https://lmh.id.vn/` -> `200` with `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, and `AWSALB` stickiness cookie
- `GET https://lmh.id.vn/api/v1/auth/phone/config-status` -> `{"success":true,"firebaseConfigured":false,"required":false}`
- All 6 services `ACTIVE (1/1)`, health checks `200`, restaurants/menu/reviews/vouchers/roulette/Gemini AI `200`, auth guards `401`, SSE stream `200 text/event-stream`
- CloudWatch Logs of `auth-service`: Redis password masked (`rediss://default:******@...`) and zero `[Firebase Admin] ❌` JSON parse errors!
