const crypto = require('crypto');

const verifiedTokenCache = new Map();
const VERIFIED_CACHE_TTL_MS = 15000;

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
        ? 'https://food-delivery-auth-service-mcmn.onrender.com'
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
 * Fallback xác thực token trực tiếp qua auth-service khi JWT_SECRET cục bộ chưa đồng bộ
 * (an toàn 100%: auth-service kiểm tra chữ ký, hạn token, isActive và tokenVersion từ DB)
 */
async function verifyViaAuthService(token) {
  if (process.env.NODE_ENV === 'test' || !token) return null;

  const cacheKey = crypto.createHash('sha256').update(token).digest('hex');
  const cached = verifiedTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch(`${getAuthServiceUrl()}/api/v1/auth/verify`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`
      },
      signal: controller.signal
    });
    if (!resp.ok) {
      verifiedTokenCache.delete(cacheKey);
      return null;
    }
    const data = await resp.json();
    if (data && data.success && data.user) {
      const normalizedUser = {
        ...data.user,
        userId: data.user.userId || data.user.id || data.user._id,
        role: String(data.user.role || '').toUpperCase()
      };
      if (verifiedTokenCache.size > 500) {
        verifiedTokenCache.clear();
      }
      verifiedTokenCache.set(cacheKey, {
        user: normalizedUser,
        expiresAt: Date.now() + VERIFIED_CACHE_TTL_MS
      });
      return normalizedUser;
    }
  } catch (err) {
    console.warn('[delivery authMiddleware] ⚠️ Fallback auth-service verify lỗi:', err.message);
  } finally {
    clearTimeout(timeoutId);
  }
  return null;
}

const verifyToken = async (req, res, next) => {
  const token = extractToken(req);
  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Không tìm thấy Token xác thực. Vui lòng đăng nhập.'
    });
  }
  let decoded = verifyJwtToken(token);
  if (!decoded) {
    decoded = await verifyViaAuthService(token);
  }
  if (!decoded) {
    return res.status(401).json({
      success: false,
      message: 'Token không hợp lệ hoặc đã hết hạn.'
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
