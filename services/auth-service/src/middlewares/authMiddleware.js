const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const {
  isLockExpired,
  formatLockBlockMessage,
  formatDeletedBlockMessage
} = require('../utils/userAccountStatus');

const JWT_SECRET =
  process.env.JWT_SECRET ||
  (process.env.NODE_ENV === 'test' ? 'super_secret_jwt_key_123' : '');

const INTERNAL_SERVICE_SECRET =
  process.env.INTERNAL_SERVICE_SECRET ||
  process.env.INTERNAL_API_SECRET ||
  process.env.JWT_SECRET ||
  (process.env.NODE_ENV === 'test' ? 'internal_test_secret_key' : '');

function safeCompareSecret(provided, expected) {
  if (!provided || !expected || typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Middleware xác thực tính hợp lệ của JWT Token từ Header Authorization
 */
const verifyToken = async (req, res, next) => {
  if (!JWT_SECRET) {
    return res.status(500).json({
      success: false,
      code: 'SERVER_CONFIG_ERROR',
      message: 'Cấu hình xác thực JWT_SECRET chưa sẵn sàng trên máy chủ.'
    });
  }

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
      code: 'TOKEN_MISSING',
      message: 'Không tìm thấy Token xác thực. Vui lòng đính kèm Bearer Token vào header Authorization.'
    });
  }

  try {
    const decoded = jwt.verify(token, JWT_SECRET);

    // Kiểm tra trạng thái hoạt động, xóa mềm và tokenVersion khi kết nối DB thực đang hoạt động
    if (mongoose.connection && mongoose.connection.readyState === 1 && decoded?.userId) {
      const dbUser = await User.findById(decoded.userId)
        .select('isActive tokenVersion role deletedAt purgeAt lockedUntil lockIsPermanent lockReason lockComment')
        .lean();
      if (!dbUser) {
        return res.status(401).json({
          success: false,
          code: 'ACCOUNT_NOT_FOUND',
          message: 'Tài khoản không tồn tại hoặc đã bị xóa.'
        });
      }
      if (dbUser.deletedAt) {
        return res.status(403).json({
          success: false,
          code: 'ACCOUNT_DELETED',
          message: formatDeletedBlockMessage(dbUser)
        });
      }
      if (dbUser.isActive === false) {
        if (isLockExpired(dbUser)) {
          await User.updateOne(
            { _id: dbUser._id },
            {
              $set: {
                isActive: true,
                lockedAt: null,
                lockedUntil: null,
                lockIsPermanent: false,
                lockDurationLabel: '',
                lockReason: '',
                lockComment: '',
                lockedBy: null
              }
            }
          ).catch(() => {});
        } else {
          return res.status(403).json({
            success: false,
            code: 'ACCOUNT_LOCKED',
            message: formatLockBlockMessage(dbUser)
          });
        }
      }
      if (
        decoded.tokenVersion !== undefined &&
        Number(decoded.tokenVersion) !== Number(dbUser.tokenVersion || 0)
      ) {
        return res.status(401).json({
          success: false,
          code: 'SESSION_REVOKED',
          message: 'Phiên đăng nhập đã bị thu hồi. Vui lòng đăng nhập lại.'
        });
      }
    }

    req.authToken = token;
    req.user = decoded; // { userId, role, email, tokenVersion, iat, exp }
    next();
  } catch (error) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_INVALID',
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

/**
 * Cho phép cuộc gọi nội bộ giữa các microservice (x-internal-service-key) hoặc ADMIN JWT
 */
const verifyInternalServiceOrAdmin = (req, res, next) => {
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

/**
 * Cho phép cuộc gọi nội bộ (x-internal-service-key) hoặc JWT người dùng đã xác thực
 */
const verifyInternalServiceOrToken = (req, res, next) => {
  const serviceKey = req.headers['x-internal-service-key'];
  if (safeCompareSecret(serviceKey, INTERNAL_SERVICE_SECRET)) {
    req.isInternalService = true;
    return next();
  }
  return verifyToken(req, res, next);
};

module.exports = {
  verifyToken,
  authorize,
  requireAdmin,
  verifyInternalServiceOrAdmin,
  verifyInternalServiceOrToken,
  JWT_SECRET,
  INTERNAL_SERVICE_SECRET
};

