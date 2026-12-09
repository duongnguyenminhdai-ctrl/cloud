const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const JWT_SECRET =
  process.env.JWT_SECRET ||
  (process.env.NODE_ENV === 'test' ? 'super_secret_jwt_key_123' : '');
const INTERNAL_SERVICE_SECRET =
  process.env.INTERNAL_SERVICE_SECRET ||
  process.env.INTERNAL_API_SECRET ||
  JWT_SECRET ||
  (process.env.NODE_ENV === 'test' ? 'internal_test_secret_key' : '');

const liveRevokeCache = new Map();
const LIVE_REVOKE_CACHE_TTL_MS = 3000;

function getAuthServiceUrl() {
  return String(
    process.env.AUTH_SERVICE_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'http://auth-service:3005'
        : 'http://localhost:3005')
  ).replace(/\/+$/, '');
}

function safeCompareSecret(provided, expected) {
  if (!provided || !expected || typeof provided !== 'string') return false;
  const a = Buffer.from(provided.trim(), 'utf8');
  const b = Buffer.from(expected.trim(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const verifyInternalService = (req, res, next) => {
  const serviceKey = req.headers['x-internal-service-key'] || req.headers['x-internal-secret'];
  if (
    safeCompareSecret(serviceKey, INTERNAL_SERVICE_SECRET) ||
    safeCompareSecret(serviceKey, JWT_SECRET)
  ) {
    req.isInternalService = true;
    return next();
  }
  return verifyToken(req, res, () => requireAdmin(req, res, next));
};

function extractToken(req) {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return req.headers.authorization.split(' ')[1];
  }
  if (req.headers['x-access-token']) {
    return req.headers['x-access-token'];
  }
  if (req.query && req.query.token) {
    return req.query.token;
  }
  return null;
}

/**
 * Kiểm tra trạng thái hoạt động & tokenVersion thông qua Internal/Auth API (không truy vấn chéo auth_db)
 */
async function checkLiveUserRevocation(token, decoded, { skipCache = false, failClosed = false } = {}) {
  const shouldEnforceInTest = process.env.ENFORCE_LIVE_AUTH_VERIFY === 'true';
  if ((process.env.NODE_ENV === 'test' && !shouldEnforceInTest) || !token || !decoded?.userId) {
    return { ok: true };
  }
  const cacheKey = crypto.createHash('sha256').update(token).digest('hex');
  if (!skipCache) {
    const cached = liveRevokeCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }
  } else {
    liveRevokeCache.delete(cacheKey);
  }

  const controller = new AbortController();
  const timeoutMs = failClosed ? 12000 : 5000;
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { getCorrelationHeaders } = require('../utils/correlation');
    const resp = await fetch(`${getAuthServiceUrl()}/api/v1/auth/verify`, {
      method: 'GET',
      headers: getCorrelationHeaders({
        Accept: 'application/json',
        Authorization: `Bearer ${token}`
      }),
      signal: controller.signal
    });
    if (resp.status === 401 || resp.status === 403 || resp.status === 404) {
      let msg = 'Phiên đăng nhập không còn hiệu lực. Vui lòng đăng nhập lại.';
      let code = resp.status === 403 ? 'ACCOUNT_LOCKED' : 'SESSION_REVOKED';
      try {
        const errBody = await resp.json();
        if (errBody?.message) msg = errBody.message;
        if (errBody?.code) code = errBody.code;
      } catch {}
      const failRes = { ok: false, status: resp.status === 403 ? 403 : 401, code, message: msg };
      if (liveRevokeCache.size > 500) liveRevokeCache.clear();
      liveRevokeCache.set(cacheKey, { result: failRes, expiresAt: Date.now() + LIVE_REVOKE_CACHE_TTL_MS });
      return failRes;
    }
    if (resp.ok) {
      const okRes = { ok: true };
      if (liveRevokeCache.size > 500) liveRevokeCache.clear();
      liveRevokeCache.set(cacheKey, { result: okRes, expiresAt: Date.now() + LIVE_REVOKE_CACHE_TTL_MS });
      return okRes;
    }
    if (failClosed) {
      return {
        ok: false,
        status: 503,
        code: 'AUTH_SERVICE_UNAVAILABLE',
        message: 'Hệ thống xác thực tài khoản đang khởi động hoặc tạm gián đoạn. Vui lòng thử lại sau vài giây.'
      };
    }
  } catch {
    if (failClosed) {
      return {
        ok: false,
        status: 503,
        code: 'AUTH_SERVICE_UNAVAILABLE',
        message: 'Không thể kết nối tới dịch vụ xác thực tài khoản. Vui lòng thử lại sau vài giây.'
      };
    }
  } finally {
    clearTimeout(timeoutId);
  }
  return { ok: true };
}

/**
 * Middleware xác thực JWT Token từ Header Authorization
 */
const verifyToken = async (req, res, next) => {
  if (!JWT_SECRET) {
    return res.status(500).json({
      success: false,
      code: 'SERVER_CONFIG_ERROR',
      message: 'Cấu hình xác thực JWT_SECRET chưa sẵn sàng trên máy chủ.'
    });
  }

  const token = extractToken(req);

  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_MISSING',
      message: 'Không tìm thấy Token xác thực. Vui lòng đăng nhập.'
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const method = String(req.method || 'GET').toUpperCase();
    const isWriteOp = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
    const reqPath = String(req.originalUrl || req.path || '').toLowerCase();
    const isSensitiveWrite =
      isWriteOp &&
      ['/wallet', '/withdraw', '/grant-wallet', '/register', '/reviews', '/vouchers', '/admin'].some((seg) =>
        reqPath.includes(seg)
      );

    const liveCheck = await checkLiveUserRevocation(token, decoded, {
      skipCache: isWriteOp,
      failClosed: isSensitiveWrite
    });
    if (!liveCheck.ok) {
      return res.status(liveCheck.status).json({
        success: false,
        code: liveCheck.code || 'SESSION_REVOKED',
        message: liveCheck.message
      });
    }
    req.user = decoded; // { userId, role, email, name, ... }
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_INVALID',
      message: 'Token không hợp lệ hoặc đã hết hạn.'
    });
  }
};

/**
 * Middleware xác thực JWT tùy chọn (dùng cho public endpoints có phân tách dữ liệu cá nhân)
 */
const optionalAuth = (req, res, next) => {
  if (!JWT_SECRET) return next();
  const token = extractToken(req);
  if (token) {
    try {
      req.user = jwt.verify(token, JWT_SECRET);
    } catch {
      // Bỏ qua token không hợp lệ ở route công khai
    }
  }
  next();
};

/**
 * Middleware phân quyền Quản trị viên (ADMIN)
 */
const requireAdmin = (req, res, next) => {
  const role = String(req.user?.role || req.user?.userRole || '').toUpperCase();
  if (!req.user || role !== 'ADMIN') {
    return res.status(403).json({
      success: false,
      message: 'Quyền truy cập bị từ chối. Chỉ Quản trị viên (ADMIN) mới được phép.'
    });
  }
  next();
};

module.exports = {
  verifyToken,
  optionalAuth,
  requireAdmin,
  verifyInternalService,
  JWT_SECRET,
  INTERNAL_SERVICE_SECRET
};
