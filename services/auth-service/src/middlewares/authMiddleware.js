const jwt = require('jsonwebtoken');
const crypto = require('crypto');

const INSECURE_DEFAULT_JWT_SECRET = 'super_secret_jwt_key_123';

function resolveJwtSecret(env = process.env) {
  const secret = env?.JWT_SECRET ? String(env.JWT_SECRET).trim() : '';
  if (env?.NODE_ENV === 'production') {
    if (!secret || secret === INSECURE_DEFAULT_JWT_SECRET) {
      throw new Error('FATAL: JWT_SECRET phải được cấu hình bằng chuỗi bí mật mạnh trên môi trường production.');
    }
    return secret;
  }
  return secret || INSECURE_DEFAULT_JWT_SECRET;
}

const JWT_SECRET = resolveJwtSecret();

/**
 * Middleware xác thực tính hợp lệ của JWT Token từ Header Authorization
 */
const verifyToken = (req, res, next) => {
  let token = null;

  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  } else if (req.headers['x-access-token']) {
    token = req.headers['x-access-token'];
  } else if (req.query && req.query.token) {
    token = req.query.token;
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Không tìm thấy Token xác thực. Vui lòng đính kèm Bearer Token vào header Authorization.'
    });
  }

  try {
    const decoded = jwt.verify(token, resolveJwtSecret());
    req.user = decoded; // { userId, role, email, iat, exp }
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: 'Token không hợp lệ hoặc đã hết hạn: ' + error.message
    });
  }
};

/**
 * Middleware phân quyền người dùng theo Role
 */
const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: `Quyền truy cập bị từ chối. Yêu cầu một trong các vai trò: ${roles.join(', ')}`
      });
    }
    next();
  };
};

/**
 * Middleware phân quyền chỉ dành riêng cho Admin
 */
const requireAdmin = (req, res, next) => {
  if (!req.user || req.user.role !== 'ADMIN') {
    return res.status(403).json({
      success: false,
      message: 'Quyền truy cập bị từ chối. Chỉ dành riêng cho Quản trị viên (ADMIN).'
    });
  }
  next();
};

function signInternalServiceToken(secret = resolveJwtSecret()) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      userId: 'internal_service',
      role: 'INTERNAL',
      iss: 'foodfast-internal',
      exp: Math.floor(Date.now() / 1000) + 60
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

function isVerifiedInternalRequest(req) {
  const configuredSecret = String(process.env.INTERNAL_API_SECRET || process.env.INTERNAL_SERVICE_SECRET || '').trim();
  const providedSecret = req.headers['x-internal-secret'] ? String(req.headers['x-internal-secret']).trim() : '';

  if (configuredSecret && providedSecret) {
    const a = Buffer.from(configuredSecret, 'utf-8');
    const b = Buffer.from(providedSecret, 'utf-8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return true;
    }
  }

  const internalToken = req.headers['x-internal-token'] ? String(req.headers['x-internal-token']).trim() : '';
  if (internalToken) {
    try {
      const decoded = jwt.verify(internalToken, resolveJwtSecret());
      if (decoded && decoded.role === 'INTERNAL' && decoded.iss === 'foodfast-internal') {
        return true;
      }
    } catch {}
  }

  return false;
}

/**
 * Middleware chỉ cho phép gọi nội bộ giữa các Microservices (x-internal-secret / x-internal-token) hoặc tài khoản ADMIN
 */
const verifyInternalOrAdmin = (req, res, next) => {
  if (isVerifiedInternalRequest(req)) {
    req.isInternal = true;
    req.user = { userId: 'internal_service', role: 'INTERNAL' };
    return next();
  }

  return verifyToken(req, res, () => requireAdmin(req, res, next));
};

/**
 * Middleware cho phép gọi nội bộ (x-internal-secret / x-internal-token) hoặc người dùng có Bearer JWT hợp lệ
 */
const verifyTokenOrInternal = (req, res, next) => {
  if (isVerifiedInternalRequest(req)) {
    req.isInternal = true;
    req.user = { userId: 'internal_service', role: 'INTERNAL' };
    return next();
  }

  return verifyToken(req, res, next);
};

module.exports = {
  verifyToken,
  authorize,
  requireAdmin,
  verifyInternalOrAdmin,
  verifyTokenOrInternal,
  signInternalServiceToken,
  resolveJwtSecret,
  JWT_SECRET
};

