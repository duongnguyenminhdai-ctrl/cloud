const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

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
  if (req.query && req.query.token) {
    return req.query.token;
  }
  return null;
}

async function checkLiveUserRevocation(decoded) {
  if (!mongoose.connection || mongoose.connection.readyState !== 1 || !decoded?.userId) {
    return { ok: true };
  }
  try {
    const authDb = mongoose.connection.useDb('auth_db');
    const usersCol = authDb.collection('users');
    const queryId = mongoose.isValidObjectId(decoded.userId)
      ? new mongoose.Types.ObjectId(decoded.userId)
      : decoded.userId;
    const dbUser = await usersCol.findOne(
      { _id: queryId },
      { projection: { isActive: 1, tokenVersion: 1 } }
    );
    if (!dbUser) {
      return { ok: false, status: 401, message: 'Tài khoản không tồn tại hoặc đã bị xóa.' };
    }
    if (dbUser.isActive === false) {
      return { ok: false, status: 403, message: 'Tài khoản đã bị vô hiệu hóa.' };
    }
    if (
      decoded.tokenVersion !== undefined &&
      Number(decoded.tokenVersion) !== Number(dbUser.tokenVersion || 0)
    ) {
      return { ok: false, status: 401, message: 'Phiên đăng nhập đã bị thu hồi. Vui lòng đăng nhập lại.' };
    }
  } catch {
    // Fallback an toàn nếu useDb không khả dụng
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
      message: 'Cấu hình xác thực JWT_SECRET chưa sẵn sàng trên máy chủ.'
    });
  }

  const token = extractToken(req);

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'Không tìm thấy Token xác thực. Vui lòng đăng nhập.'
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const liveCheck = await checkLiveUserRevocation(decoded);
    if (!liveCheck.ok) {
      return res.status(liveCheck.status).json({
        success: false,
        message: liveCheck.message
      });
    }
    req.user = decoded; // { userId, role, email, name, ... }
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      message: 'Token không hợp lệ hoặc đã hết hạn: ' + error.message
    });
  }
};

/**
 * Middleware xác thực tùy chọn: nếu có Bearer JWT hợp lệ thì gắn req.user, không có thì tiếp tục
 */
const optionalAuth = async (req, res, next) => {
  const token = extractToken(req);
  if (!token || !JWT_SECRET) {
    return next();
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const liveCheck = await checkLiveUserRevocation(decoded);
    if (liveCheck.ok) {
      req.user = decoded;
    }
  } catch {
    // Bỏ qua token không hợp lệ trên route public
  }
  next();
};

/**
 * Middleware chỉ cho phép Quản trị viên (ADMIN) truy cập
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

module.exports = {
  verifyToken,
  optionalAuth,
  requireAdmin,
  JWT_SECRET
};

