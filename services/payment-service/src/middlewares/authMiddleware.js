const crypto = require('crypto');

const JWT_SECRET =
  process.env.JWT_SECRET ||
  (process.env.NODE_ENV === 'test' ? 'super_secret_jwt_key_123' : '');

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

function extractToken(req) {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return req.headers.authorization.split(' ')[1];
  }
  if (req.headers['x-access-token']) {
    return req.headers['x-access-token'];
  }
  return null;
}

function verifyJwtToken(token, secret = JWT_SECRET) {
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
      const failRes = {
        ok: false,
        status: resp.status === 403 ? 403 : 401,
        code,
        message: msg
      };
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

const verifyToken = async (req, res, next) => {
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_MISSING',
      message: 'Không tìm thấy Token xác thực. Vui lòng đăng nhập.'
    });
  }
  const decoded = verifyJwtToken(token);
  if (!decoded) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_INVALID',
      message: 'Token không hợp lệ hoặc đã hết hạn.'
    });
  }

  const method = String(req.method || 'GET').toUpperCase();
  const isWriteOp = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const liveCheck = await checkLiveUserRevocation(token, decoded, {
    skipCache: isWriteOp,
    failClosed: isWriteOp
  });

  if (!liveCheck.ok) {
    return res.status(liveCheck.status).json({
      success: false,
      code: liveCheck.code || 'SESSION_REVOKED',
      message: liveCheck.message
    });
  }

  req.user = decoded;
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

module.exports = {
  verifyToken,
  requireAdmin,
  verifyJwtToken
};
