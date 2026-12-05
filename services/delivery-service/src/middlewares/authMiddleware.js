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

function verifyJwtToken(token, secret = resolveJwtSecret()) {
  try {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, signatureB64] = parts;
    const expectedSig = crypto
      .createHmac('sha256', secret)
      .update(`${headerB64}.${payloadB64}`)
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

const verifyToken = (req, res, next) => {
  let token = null;
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  } else if (req.headers['x-access-token']) {
    token = req.headers['x-access-token'];
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Không tìm thấy Token xác thực. Vui lòng đăng nhập.'
    });
  }

  const decoded = verifyJwtToken(token);
  if (!decoded) {
    return res.status(401).json({
      success: false,
      message: 'Token không hợp lệ hoặc đã hết hạn.'
    });
  }

  req.user = decoded;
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

function buildInternalServiceHeaders(extra = {}) {
  const headers = { ...extra, 'x-internal-token': signInternalServiceToken() };
  const secret = String(process.env.INTERNAL_API_SECRET || process.env.INTERNAL_SERVICE_SECRET || '').trim();
  if (secret) {
    headers['x-internal-secret'] = secret;
  }
  return headers;
}

const verifyDriverOrInternal = (req, res, next) => {
  const configuredSecret = String(process.env.INTERNAL_API_SECRET || process.env.INTERNAL_SERVICE_SECRET || '').trim();
  const providedSecret = req.headers['x-internal-secret'] ? String(req.headers['x-internal-secret']).trim() : '';

  if (configuredSecret && providedSecret) {
    const a = Buffer.from(configuredSecret, 'utf-8');
    const b = Buffer.from(providedSecret, 'utf-8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      req.isInternal = true;
      req.user = { userId: 'internal_service', role: 'INTERNAL' };
      return next();
    }
  }

  const internalToken = req.headers['x-internal-token'] ? String(req.headers['x-internal-token']).trim() : '';
  if (internalToken) {
    const decoded = verifyJwtToken(internalToken, resolveJwtSecret());
    if (decoded && decoded.role === 'INTERNAL' && decoded.iss === 'foodfast-internal') {
      req.isInternal = true;
      req.user = decoded;
      return next();
    }
  }

  return verifyToken(req, res, () => {
    const allowedRoles = ['DRIVER', 'ADMIN'];
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Quyền truy cập bị từ chối. Chỉ dành cho Tài xế (DRIVER) hoặc Quản trị viên (ADMIN).'
      });
    }
    next();
  });
};

module.exports = {
  verifyToken,
  verifyDriverOrInternal,
  verifyJwtToken,
  signInternalServiceToken,
  buildInternalServiceHeaders,
  resolveJwtSecret,
  JWT_SECRET
};
