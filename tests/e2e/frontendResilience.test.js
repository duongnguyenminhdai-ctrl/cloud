const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');

function loadEsmUtility(relPath) {
  const fullPath = path.join(ROOT, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const cjsSrc = src
    .replace(/export\s+const\s+([A-Za-z0-9_$]+)\s*=/g, 'const $1 = exports.$1 =')
    .replace(/export\s+function\s+([A-Za-z0-9_$]+)\s*\(/g, 'exports.$1 = function $1(');
  const sandbox = { exports: {}, window: undefined, sessionStorage: undefined, console };
  vm.runInNewContext(cjsSrc, sandbox, { filename: fullPath });
  return sandbox.exports;
}

describe('Frontend Rolling-Deploy Chunk Recovery & Session Resilience', () => {
  test('chunkLoadRecovery phát hiện đúng lỗi tải chunk Vite/Rollup và chống vòng lặp reload vô hạn', () => {
    const mod = loadEsmUtility('frontend/src/utils/chunkLoadRecovery.js');

    expect(mod.isChunkLoadError(new Error('Failed to fetch dynamically imported module: https://lmh.id.vn/assets/Login-old.js'))).toBe(true);
    expect(mod.isChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
    expect(mod.isChunkLoadError({ name: 'ChunkLoadError', message: 'Loading chunk 4 failed' })).toBe(true);
    expect(mod.isChunkLoadError(new TypeError('Cannot read properties of undefined'))).toBe(false);

    const mem = new Map();
    const storage = {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v))
    };
    let reloadCount = 0;
    const reload = () => {
      reloadCount += 1;
    };

    // Lần 1 tại /login -> cho phép reload 1 lần để lấy index.html mới
    expect(mod.attemptChunkReloadOnce({ storage, pathname: '/login', now: 100000, reload, cooldownMs: 15000 })).toBe(true);
    expect(reloadCount).toBe(1);

    // Lần 2 ngay sau đó 2 giây tại /login -> CHẶN reload để không bị vòng lặp vô hạn
    expect(mod.attemptChunkReloadOnce({ storage, pathname: '/login', now: 102000, reload, cooldownMs: 15000 })).toBe(false);
    expect(reloadCount).toBe(1);

    // Sau khi hết cooldown 15s -> cho phép reload lại nếu có đợt deploy mới
    expect(mod.attemptChunkReloadOnce({ storage, pathname: '/login', now: 120000, reload, cooldownMs: 15000 })).toBe(true);
    expect(reloadCount).toBe(2);
  });

  test('shouldForceLogoutOnVerifyError chỉ đăng xuất khi 401 hoặc 403 thu hồi phiên, giữ nguyên phiên khi 502/503/lỗi mạng', () => {
    const mod = loadEsmUtility('frontend/src/utils/chunkLoadRecovery.js');

    expect(mod.shouldForceLogoutOnVerifyError({ status: 401, code: 'TOKEN_INVALID' })).toBe(true);
    expect(mod.shouldForceLogoutOnVerifyError({ status: 401, code: 'SESSION_REVOKED' })).toBe(true);
    expect(mod.shouldForceLogoutOnVerifyError({ status: 403, code: 'ACCOUNT_LOCKED' })).toBe(true);
    expect(mod.shouldForceLogoutOnVerifyError({ status: 403, code: 'ACCOUNT_DELETED' })).toBe(true);

    // Lỗi mạng tạm thời, timeout hoặc 502/503 khi rolling deploy / redirect VNPay -> KHÔNG xóa token
    expect(mod.shouldForceLogoutOnVerifyError({ status: undefined, code: undefined })).toBe(false);
    expect(mod.shouldForceLogoutOnVerifyError({ status: 502, code: undefined })).toBe(false);
    expect(mod.shouldForceLogoutOnVerifyError({ status: 503, code: 'AUTH_SERVICE_UNAVAILABLE' })).toBe(false);
    expect(mod.shouldForceLogoutOnVerifyError({ status: 504, code: undefined })).toBe(false);
    expect(mod.shouldForceLogoutOnVerifyError({ status: 403, code: 'FORBIDDEN_RESOURCE' })).toBe(false);
  });

  test('isPublicAuthEndpoint nhận diện đầy đủ các route OTP, Google Credential và kiểm tra SĐT công khai', () => {
    const mod = loadEsmUtility('frontend/src/utils/chunkLoadRecovery.js');

    expect(mod.isPublicAuthEndpoint('/auth/login')).toBe(true);
    expect(mod.isPublicAuthEndpoint('/auth/admin/login')).toBe(true);
    expect(mod.isPublicAuthEndpoint('/auth/otp/send')).toBe(true);
    expect(mod.isPublicAuthEndpoint('/auth/otp/verify')).toBe(true);
    expect(mod.isPublicAuthEndpoint('/auth/google/exchange')).toBe(true);
    expect(mod.isPublicAuthEndpoint('/auth/google/credential')).toBe(true);
    expect(mod.isPublicAuthEndpoint('/auth/phone/check-available')).toBe(true);
    expect(mod.isPublicAuthEndpoint('/auth/phone/config-status')).toBe(true);

    // Các route yêu cầu phiên hợp lệ không được coi là public auth
    expect(mod.isPublicAuthEndpoint('/auth/verify')).toBe(false);
    expect(mod.isPublicAuthEndpoint('/auth/profile')).toBe(false);
    expect(mod.isPublicAuthEndpoint('/orders')).toBe(false);
    expect(mod.isPublicAuthEndpoint('/payments/create-vnpay-url')).toBe(false);
  });

  test('frontend/src/api/client.js không còn chứa bất kỳ fallback cứng onrender.com nào và App.jsx bọc RouteErrorBoundary + lazyWithRetry', () => {
    const clientSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/api/client.js'), 'utf8');
    expect(clientSrc).not.toMatch(/onrender\.com/i);

    const appSrc = fs.readFileSync(path.join(ROOT, 'frontend/src/App.jsx'), 'utf8');
    expect(appSrc).toContain('RouteErrorBoundary');
    expect(appSrc).toContain('lazyWithRetry');
  });
});
