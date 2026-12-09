const crypto = require('crypto');

const verifiedTokenCache = new Map();
const VERIFIED_CACHE_TTL_MS = 3000;

function getJwtSecret() {
  const raw =
    process.env.JWT_SECRET ||
    (process.env.NODE_ENV === 'test' ? 'super_secret_jwt_key_123' : '');
  return String(raw).trim();
}

function getAuthServiceUrl() {
  return String(
    process.env.AUTH_SERVICE_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'http://auth-service:3005'
        : 'http://localhost:3005')
  ).replace(/\/+$/, '');
}

function extractToken(req) {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return req.headers.authorization.split(' ')[1].trim();
  }
  if (req.headers['x-access-token']) {
    return String(req.headers['x-access-token']).trim();
  }
  return null;
}

function verifyJwtToken(token, secret = getJwtSecret()) {
  try {
    if (!secret || !token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, signatureB64] = parts;
    const data = `${headerB64}.${payloadB64}`;

    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(data)
      .digest('base64url');

    const sigBuf = Buffer.from(signatureB64, 'utf-8');
    const expBuf = Buffer.from(expectedSig, 'utf-8');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
    if (payload.exp && Math.floor(Date.now() / 1000) > payload.exp) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Kiểm tra & đồng bộ trạng thái tài khoản trực tiếp qua auth-service (Zero useDb())
 * Dùng cả khi xác thực live revocation lẫn fallback khi JWT_SECRET cục bộ chưa đồng bộ.
 */
async function verifyViaAuthService(token, { skipCache = false, failClosed = false } = {}) {
  const shouldEnforceInTest = process.env.ENFORCE_LIVE_AUTH_VERIFY === 'true';
  if ((process.env.NODE_ENV === 'test' && !shouldEnforceInTest) || !token) {
    return { ok: true, skipped: true };
  }

  const cacheKey = crypto.createHash('sha256').update(token).digest('hex');
  if (!skipCache) {
    const cached = verifiedTokenCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }
  } else {
    verifiedTokenCache.delete(cacheKey);
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), failClosed ? 12000 : 8000);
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
      if (verifiedTokenCache.size > 500) verifiedTokenCache.clear();
      verifiedTokenCache.set(cacheKey, { result: failRes, expiresAt: Date.now() + VERIFIED_CACHE_TTL_MS });
      return failRes;
    }
    const data = await resp.json();
    if (resp.ok && data && data.success && data.user) {
      const normalizedUser = {
        ...data.user,
        userId: data.user.userId || data.user.id || data.user._id,
        role: String(data.user.role || '').toUpperCase()
      };
      const okRes = { ok: true, user: normalizedUser };
      if (verifiedTokenCache.size > 500) verifiedTokenCache.clear();
      verifiedTokenCache.set(cacheKey, {
        result: okRes,
        expiresAt: Date.now() + VERIFIED_CACHE_TTL_MS
      });
      return okRes;
    }
  } catch (err) {
    console.warn('[delivery authMiddleware] ⚠️ auth-service verify lỗi:', err.message);
    if (failClosed) {
      return {
        ok: false,
        status: 503,
        code: 'AUTH_SERVICE_UNAVAILABLE',
        message: 'Hệ thống xác thực tài khoản đang tạm gián đoạn. Vui lòng thử lại sau vài giây.'
      };
    }
  } finally {
    clearTimeout(timeoutId);
  }
  if (failClosed) {
    return {
      ok: false,
      status: 503,
      code: 'AUTH_SERVICE_UNAVAILABLE',
      message: 'Hệ thống xác thực tài khoản đang tạm gián đoạn. Vui lòng thử lại sau vài giây.'
    };
  }
  return { ok: true, unavailable: true };
}

const verifyToken = async (req, res, next) => {
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_MISSING',
      message: 'Không tìm thấy Token xác thực. Vui lòng đăng nhập.'
    });
  }

  const method = String(req.method || 'GET').toUpperCase();
  const isWriteOp = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const localDecoded = verifyJwtToken(token);

  if (!localDecoded) {
    const fallbackRes = await verifyViaAuthService(token, { skipCache: isWriteOp, failClosed: true });
    if (!fallbackRes.ok || !fallbackRes.user) {
      return res.status(fallbackRes.status || 401).json({
        success: false,
        code: fallbackRes.code || 'TOKEN_INVALID',
        message: fallbackRes.message || 'Token không hợp lệ hoặc đã hết hạn.'
      });
    }
    req.user = fallbackRes.user;
    return next();
  }

  const liveRes = await verifyViaAuthService(token, { skipCache: isWriteOp, failClosed: isWriteOp });
  if (!liveRes.ok) {
    return res.status(liveRes.status || 401).json({
      success: false,
      code: liveRes.code || 'SESSION_REVOKED',
      message: liveRes.message
    });
  }

  req.user = localDecoded;
  next();
};

const requireAdmin = (req, res, next) => {
  const role = String(req.user?.role || req.user?.userRole || '').toUpperCase();
  if (!req.user || role !== 'ADMIN') {
    return res.status(403).json({
      success: false,
      message: 'Chỉ Admin mới có quyền truy cập tài nguyên này.'
    });
  }
  next();
};

const requireDriverOrAdmin = (req, res, next) => {
  const role = String(req.user?.role || req.user?.userRole || '').toUpperCase();
  if (!req.user || !['DRIVER', 'ADMIN'].includes(role)) {
    return res.status(403).json({
      success: false,
      message: 'Chỉ Tài xế (DRIVER) hoặc Admin mới có quyền thao tác đơn giao vận.'
    });
  }
  next();
};

module.exports = {
  verifyToken,
  requireAdmin,
  requireDriverOrAdmin,
  verifyJwtToken
};
