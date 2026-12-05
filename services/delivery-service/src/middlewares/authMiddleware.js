const crypto = require('crypto');

const JWT_SECRET =
  process.env.JWT_SECRET ||
  (process.env.NODE_ENV === 'test' ? 'super_secret_jwt_key_123' : '');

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

const verifyToken = (req, res, next) => {
  const token = extractToken(req);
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
