const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../models/User');
const SystemConfig = require('../models/SystemConfig');
const { getPhoneVerificationSetting, setPhoneVerificationSetting } = require('../utils/systemConfig');
const jwt = require('jsonwebtoken');
const { generateOTP, sendOTPEmail } = require('../utils/mailer');
const {
  checkAndSetRateLimit,
  saveOTP,
  getOTP,
  deleteOTP,
  incrementOTPAttempt,
  resetOTPAttempt,
  setOAuthTemp,
  consumeOAuthTemp
} = require('../utils/redis');
const {
  isFirebaseAdminConfigured,
  normalizeVietnamPhone,
  verifyFirebasePhoneToken
} = require('../utils/firebaseAdmin');
const { uploadToCloudinary } = require('../utils/cloudinary');
const {
  SOFT_DELETE_RETENTION_DAYS,
  calculateLockExpiry,
  isLockExpired,
  formatLockBlockMessage,
  formatDeletedBlockMessage
} = require('../utils/userAccountStatus');
const { subscribeSessionStream, emitSessionRevoked } = require('../utils/sessionHub');

const JWT_SECRET =
  process.env.JWT_SECRET ||
  (process.env.NODE_ENV === 'test' ? 'super_secret_jwt_key_123' : '');
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '24h';

const STRICT_EMAIL_REGEX = /^[^\s@,;<>"'\r\n]+@[^\s@,;<>"'\r\n]+\.[^\s@,;<>"'\r\n]+$/;
const ALLOWED_USER_SORT_FIELDS = new Set(['createdAt', 'name', 'email', 'role', 'coins', 'isActive', 'has_store', 'lockedAt', 'deletedAt']);

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getRestaurantInternalUrl() {
  return (
    process.env.RESTAURANT_SERVICE_URL ||
    (process.env.NODE_ENV === 'production'
      ? 'http://restaurant-service:3001'
      : 'http://localhost:3001')
  ).replace(/\/+$/, '');
}

async function callRestaurantInternal(method, routePath, body = null) {
  const internalKey = (
    process.env.INTERNAL_SERVICE_SECRET ||
    process.env.INTERNAL_API_SECRET ||
    process.env.JWT_SECRET ||
    (process.env.NODE_ENV === 'test' ? 'internal_test_secret_key' : '')
  ).trim();
  if (!internalKey || typeof fetch !== 'function') return null;

  const timeoutMs = process.env.NODE_ENV === 'test' ? 2000 : 12000;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { getCorrelationHeaders } = require('../utils/correlation');
    const resp = await fetch(`${getRestaurantInternalUrl()}${routePath}`, {
      method,
      headers: getCorrelationHeaders({
        'Content-Type': 'application/json',
        'x-internal-service-key': internalKey,
        'x-internal-secret': internalKey
      }),
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    if (resp && resp.ok) {
      return await resp.json();
    }
  } catch {
    // Graceful fallback khi restaurant-service chưa sẵn sàng hoặc đang cold start
  } finally {
    clearTimeout(timeoutId);
  }
  return null;
}

async function syncOwnerStoresInDb(userId, patch = {}) {
  if (!userId) return { synced: false };
  const cleanId = String(userId).trim();
  if (!cleanId) return { synced: false };
  const payload = {};
  if (patch.name) payload.name = String(patch.name).trim();
  if (patch.email) payload.email = String(patch.email).toLowerCase().trim();
  if (patch.phone) payload.phone = String(patch.phone).trim();
  if (Object.keys(payload).length === 0) return { synced: false };

  const res = await callRestaurantInternal(
    'POST',
    `/api/v1/stores/internal/sync-owner/${encodeURIComponent(cleanId)}`,
    payload
  );
  return { synced: Boolean(res?.synced) };
}

// Gửi thông báo tới chuông người dùng duy nhất 1 lần khi đăng nhập Google lần đầu tiên
async function sendFirstGoogleLoginPasswordNotification(user) {
  if (!user || !user._id) return false;
  const uid = String(user._id).trim();
  if (!uid) return false;
  try {
    const res = await callRestaurantInternal('POST', '/api/v1/notifications/internal/system', {
      userId: uid,
      title: 'Thiết lập mật khẩu đăng nhập',
      content: 'Bạn có thể thiết lập mật khẩu và đăng nhập bằng email và mật khẩu thay vì Google',
      actionUrl: '/profile?tab=password',
      actionLabel: 'Thiết lập mật khẩu',
      dedupeKey: `google_first_login_password_prompt:${uid}`,
      expiresInDays: 30
    });
    return Boolean(res?.success);
  } catch {
    return false;
  }
}

async function clearUserLockMetadata(user) {
  if (!user) return;
  user.isActive = true;
  user.lockedAt = null;
  user.lockedUntil = null;
  user.lockIsPermanent = false;
  user.lockDurationLabel = '';
  user.lockReason = '';
  user.lockComment = '';
  user.lockedBy = null;
  if (typeof user.save === 'function') {
    await user.save();
  }
}

async function enforceActiveAccount(user) {
  if (!user) {
    return { ok: false, status: 404, code: 'ACCOUNT_NOT_FOUND', message: 'Không tìm thấy tài khoản.' };
  }
  if (user.deletedAt) {
    return { ok: false, status: 403, code: 'ACCOUNT_DELETED', message: formatDeletedBlockMessage(user) };
  }
  if (user.isActive === false) {
    if (isLockExpired(user)) {
      await clearUserLockMetadata(user);
      return { ok: true };
    }
    return { ok: false, status: 403, code: 'ACCOUNT_LOCKED', message: formatLockBlockMessage(user) };
  }
  return { ok: true };
}

async function purgeUserCascade(user) {
  if (!user?._id) return { deletedStoreIds: [], deletedStoreNames: [] };
  const uid = String(user._id);
  await User.findByIdAndDelete(uid);
  const cascadeRes = await callRestaurantInternal(
    'DELETE',
    `/api/v1/stores/internal/by-owner/${encodeURIComponent(uid)}`,
    { email: user.email }
  );
  return {
    deletedStoreIds: Array.isArray(cascadeRes?.deletedStoreIds) ? cascadeRes.deletedStoreIds : [],
    deletedStoreNames: Array.isArray(cascadeRes?.deletedStoreNames) ? cascadeRes.deletedStoreNames : []
  };
}

async function purgeExpiredDeletedUsers() {
  if (mongoose.connection?.readyState !== 1) return 0;
  try {
    const expiredUsers = await User.find({
      deletedAt: { $ne: null },
      purgeAt: { $lte: new Date() }
    }).select('_id email');
    if (!Array.isArray(expiredUsers) || expiredUsers.length === 0) return 0;

    let purgedCount = 0;
    for (const u of expiredUsers) {
      try {
        await purgeUserCascade(u);
        purgedCount += 1;
      } catch (err) {
        console.warn('[authController] ⚠️ Lỗi xóa vĩnh viễn user quá hạn 7 ngày:', err.message);
      }
    }
    if (purgedCount > 0) {
      console.log(`[authController] 🧹 Đã tự động xóa vĩnh viễn ${purgedCount} tài khoản quá hạn khôi phục 7 ngày.`);
    }
    return purgedCount;
  } catch (err) {
    console.warn('[authController] ⚠️ Bỏ qua dọn tài khoản quá hạn 7 ngày:', err.message);
    return 0;
  }
}

// Chuẩn hóa thông tin user trả về cho Client
const formatAuthUser = (user) => {
  const provider = user.authProvider || 'LOCAL';
  const hasPassword =
    typeof user.hasPassword === 'boolean'
      ? user.hasPassword
      : Boolean(user.password) || provider !== 'GOOGLE';

  return {
    id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    avatar: user.avatar || '',
    authProvider: provider,
    hasPassword,
    has_store: user.has_store || false,
    store_id: user.store_id || null,
    phone: user.phone || '',
    phoneVerified: Boolean(user.phoneVerified),
    phoneVerifiedAt: user.phoneVerifiedAt || null,
    birthYear: user.birthYear || null,
    address: user.address || '',
    addresses: Array.isArray(user.addresses) ? user.addresses : [],
    coins: Number(user.coins) || 0,
    createdAt: user.createdAt
  };
};

// Hàm sinh JWT Token
const generateToken = (user) => {
  if (!JWT_SECRET) {
    throw new Error('JWT_SECRET chưa được cấu hình trên máy chủ.');
  }
  return jwt.sign(
    {
      userId: user._id.toString(),
      role: user.role,
      email: user.email,
      name: user.name,
      phone: user.phone || '',
      phoneVerified: Boolean(user.phoneVerified),
      tokenVersion: Number(user.tokenVersion || 0)
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
};

// 1. Gửi mã OTP qua Gmail (POST /api/v1/auth/otp/send)
exports.sendOTP = async (req, res) => {
  try {
    const { email, type = 'REGISTER' } = req.body || {};

    if (typeof email !== 'string' || !STRICT_EMAIL_REGEX.test(email.trim())) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp địa chỉ email hợp lệ (một email duy nhất)'
      });
    }

    const cleanEmail = email.toLowerCase().trim();
    const validTypes = ['REGISTER', 'FORGOT_PASSWORD'];
    const otpType = validTypes.includes(type) ? type : 'REGISTER';

    // Nếu đăng ký: kiểm tra email đã tồn tại chưa (kèm maxTimeMS chống treo buffer)
    if (otpType === 'REGISTER') {
      try {
        const existingUser = await User.findOne({ email: cleanEmail }).maxTimeMS(4000);
        if (existingUser) {
          return res.status(400).json({
            success: false,
            message: 'Email này đã được sử dụng. Vui lòng chọn email khác hoặc đăng nhập.'
          });
        }
      } catch (dbErr) {
        console.warn('[authController] ⚠️ Cảnh báo kiểm tra email trong DB (REGISTER):', dbErr.message);
      }
    }

    // Nếu quên mật khẩu: kiểm tra email có tồn tại không
    if (otpType === 'FORGOT_PASSWORD') {
      try {
        const existingUser = await User.findOne({ email: cleanEmail }).maxTimeMS(4000);
        if (!existingUser) {
          return res.status(404).json({
            success: false,
            message: 'Email này chưa được đăng ký tài khoản trong hệ thống.'
          });
        }
      } catch (dbErr) {
        console.warn('[authController] ⚠️ Cảnh báo kiểm tra email trong DB (FORGOT_PASSWORD):', dbErr.message);
      }
    }

    // Kiểm tra Rate limit trong Redis (Tối đa 1 lần / 60 giây)
    const rateCheck = await checkAndSetRateLimit(otpType, cleanEmail, 60);
    if (!rateCheck.allowed) {
      return res.status(429).json({
        success: false,
        message: `Vui lòng chờ ${rateCheck.remaining} giây trước khi yêu cầu gửi lại mã OTP.`,
        remaining: rateCheck.remaining
      });
    }

    // Sinh OTP 6 chữ số ngẫu nhiên
    const otp = generateOTP();

    // Lưu vào Redis / Memory Cache với TTL = 300 giây (5 phút)
    await saveOTP(otpType, cleanEmail, otp, 300);

    // Gửi email qua Nodemailer Gmail (có timeout guard chống treo)
    let emailSent = false;
    try {
      const mailRes = await sendOTPEmail(cleanEmail, otp, otpType);
      emailSent = mailRes && mailRes.success;
    } catch (mErr) {
      console.warn('[authController] ⚠️ Mailer exception:', mErr.message);
    }

    if (emailSent) {
      return res.status(200).json({
        success: true,
        message: `Mã OTP đã được gửi thành công tới ${cleanEmail}. Mã có hiệu lực trong 5 phút.`,
        email: cleanEmail,
        type: otpType
      });
    }

    // Chỉ cho phép trả devOtp khi bật cờ development nội bộ rõ ràng; không bao giờ rò rỉ OTP trên production
    if (process.env.NODE_ENV === 'development' && process.env.ALLOW_DEV_OTP === 'true') {
      return res.status(200).json({
        success: true,
        message: `Hệ thống đã tạo mã OTP (dev mode) cho ${cleanEmail}. Mã OTP: ${otp}`,
        email: cleanEmail,
        type: otpType,
        devOtp: otp,
        smtpBlocked: true
      });
    }

    await deleteOTP(otpType, cleanEmail);
    return res.status(503).json({
      success: false,
      message: 'Không thể gửi email OTP lúc này. Vui lòng kiểm tra cấu hình máy chủ thư hoặc thử lại sau.'
    });
  } catch (error) {
    console.error('[authController] ❌ Lỗi gửi mã OTP:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Không thể gửi email OTP lúc này: ' + error.message
    });
  }
};

// 2. Xác thực mã OTP (POST /api/v1/auth/otp/verify)
exports.verifyOTP = async (req, res) => {
  try {
    const { email, otp, type = 'REGISTER' } = req.body || {};

    if (typeof email !== 'string' || !STRICT_EMAIL_REGEX.test(email.trim()) || !otp) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp email hợp lệ và mã OTP 6 số'
      });
    }

    const cleanEmail = email.toLowerCase().trim();
    const storedOTP = await getOTP(type, cleanEmail);

    if (!storedOTP) {
      return res.status(400).json({
        success: false,
        message: 'Mã OTP đã hết hạn hoặc không tồn tại. Vui lòng bấm gửi lại mã mới.'
      });
    }

    if (storedOTP !== String(otp).trim()) {
      const attempt = await incrementOTPAttempt(type, cleanEmail, 5);
      if (attempt?.locked) {
        return res.status(429).json({
          success: false,
          message: 'Bạn đã nhập sai OTP quá 5 lần. Mã OTP đã bị hủy, vui lòng gửi lại mã mới.'
        });
      }
      return res.status(400).json({
        success: false,
        message: 'Mã OTP không chính xác. Vui lòng kiểm tra lại.'
      });
    }

    await resetOTPAttempt(type, cleanEmail);

    return res.status(200).json({
      success: true,
      message: 'Xác thực mã OTP thành công!'
    });
  } catch (error) {
    console.error('[authController] ❌ Lỗi xác thực OTP:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi xác thực OTP: ' + error.message
    });
  }
};

// 3. Đăng ký tài khoản mới kèm xác thực OTP Gmail & (tùy chọn/bắt buộc) SMS Firebase (POST /api/v1/auth/register)
exports.register = async (req, res) => {
  try {
    const { name, email, password, role, otp, phone, firebaseIdToken } = req.body;

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp đầy đủ: name, email, password'
      });
    }

    if (!otp) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập mã OTP 6 số đã được gửi tới email của bạn.'
      });
    }

    const cleanEmail = email.toLowerCase().trim();

    // Kiểm tra OTP trong Redis
    const storedOTP = await getOTP('REGISTER', cleanEmail);
    if (!storedOTP) {
      return res.status(400).json({
        success: false,
        message: 'Mã OTP đã hết hạn hoặc chưa được gửi. Vui lòng nhấn gửi mã OTP.'
      });
    }

    if (storedOTP !== String(otp).trim()) {
      const attempt = await incrementOTPAttempt('REGISTER', cleanEmail, 5);
      if (attempt?.locked) {
        return res.status(429).json({
          success: false,
          message: 'Bạn đã nhập sai OTP quá 5 lần. Mã OTP đã bị hủy, vui lòng gửi lại mã mới.'
        });
      }
      return res.status(400).json({
        success: false,
        message: 'Mã OTP không chính xác. Vui lòng kiểm tra lại hòm thư.'
      });
    }
    await resetOTPAttempt('REGISTER', cleanEmail);

    // Kiểm tra trùng email trong MongoDB
    const existingUser = await User.findOne({ email: cleanEmail });
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: 'Email này đã được sử dụng. Vui lòng chọn email khác.'
      });
    }

    // Xác thực SĐT qua Firebase Phone Auth Token nếu có hoặc khi hệ thống yêu cầu
    let verifiedPhoneData = {
      phone: '',
      phoneVerified: false,
      phoneVerifiedAt: null,
      firebasePhoneUid: null
    };

    const requirePhone = await getPhoneVerificationSetting();

    // Xác thực SĐT qua Firebase Phone Auth Token nếu có gửi kèm (hoặc lưu khi đặt hàng / mở quán)
    if (firebaseIdToken) {
      try {
        const fbResult = await verifyFirebasePhoneToken(firebaseIdToken);
        const dupPhoneUser = await User.findOne({ phone: fbResult.localPhone, phoneVerified: true });
        if (dupPhoneUser) {
          return res.status(409).json({
            success: false,
            message: `Số điện thoại ${fbResult.localPhone} đã được xác thực và liên kết với tài khoản khác.`
          });
        }
        verifiedPhoneData = {
          phone: fbResult.localPhone,
          phoneVerified: true,
          phoneVerifiedAt: new Date(),
          firebasePhoneUid: fbResult.uid
        };
      } catch (fbErr) {
        return res.status(fbErr.code === 'FIREBASE_NOT_CONFIGURED' ? 503 : 400).json({
          success: false,
          message: fbErr.message || 'Xác thực số điện thoại Firebase thất bại.'
        });
      }
    } else if (phone && String(phone).trim()) {
      if (requirePhone) {
        return res.status(400).json({
          success: false,
          message: 'Hệ thống yêu cầu xác thực số điện thoại qua mã OTP SMS trước khi đăng ký để tránh SĐT rác.'
        });
      }
      const norm = normalizeVietnamPhone(String(phone));
      if (!norm.valid) {
        return res.status(400).json({ success: false, message: norm.reason });
      }
      const dupPhoneUser = await User.findOne({ phone: norm.local, phoneVerified: true });
      if (dupPhoneUser) {
        return res.status(409).json({
          success: false,
          message: `Số điện thoại ${norm.local} đã được tài khoản khác xác thực.`
        });
      }
      verifiedPhoneData = {
        phone: norm.local,
        phoneVerified: true,
        phoneVerifiedAt: new Date(),
        firebasePhoneUid: null
      };
    }

    // Tạo người dùng mới (Chặn tuyệt đối leo thang đặc quyền role ADMIN qua API đăng ký công khai)
    const allowedPublicRoles = ['CUSTOMER', 'RESTAURANT_OWNER', 'USER'];
    const userRole = role && allowedPublicRoles.includes(role) ? role : 'USER';
    const newUser = await User.create({
      name,
      email: cleanEmail,
      password,
      role: userRole,
      ...verifiedPhoneData
    });

    // Xóa OTP sau khi đăng ký thành công
    await deleteOTP('REGISTER', cleanEmail);

    const token = generateToken(newUser);

    return res.status(201).json({
      success: true,
      message: 'Đăng ký tài khoản thành công!',
      token,
      user: formatAuthUser(newUser)
    });
  } catch (error) {
    console.error('[authController] ❌ Lỗi đăng ký:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi đăng ký tài khoản: ' + error.message
    });
  }
};

// 4. Đặt lại mật khẩu (POST /api/v1/auth/reset-password)
exports.resetPassword = async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body;

    if (!email || !otp || !newPassword) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp email, mã OTP và mật khẩu mới'
      });
    }

    if (newPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Mật khẩu mới phải có tối thiểu 6 ký tự'
      });
    }

    const cleanEmail = email.toLowerCase().trim();

    // Kiểm tra OTP trong Redis
    const storedOTP = await getOTP('FORGOT_PASSWORD', cleanEmail);
    if (!storedOTP) {
      return res.status(400).json({
        success: false,
        message: 'Mã OTP đã hết hạn hoặc chưa được gửi. Vui lòng gửi lại mã OTP.'
      });
    }

    if (storedOTP !== String(otp).trim()) {
      const attempt = await incrementOTPAttempt('FORGOT_PASSWORD', cleanEmail, 5);
      if (attempt?.locked) {
        return res.status(429).json({
          success: false,
          message: 'Bạn đã nhập sai OTP quá 5 lần. Mã OTP đã bị hủy, vui lòng gửi lại mã mới.'
        });
      }
      return res.status(400).json({
        success: false,
        message: 'Mã OTP không chính xác. Vui lòng kiểm tra lại.'
      });
    }
    await resetOTPAttempt('FORGOT_PASSWORD', cleanEmail);

    // Tìm kiếm user
    const user = await User.findOne({ email: cleanEmail });
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy tài khoản với email này.'
      });
    }

    // Cập nhật mật khẩu mới và vô hiệu hóa toàn bộ JWT cũ
    user.password = newPassword;
    user.hasPassword = true;
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();

    emitSessionRevoked(String(user._id), {
      code: 'SESSION_REVOKED',
      message: 'Mật khẩu tài khoản vừa được đặt lại. Vui lòng đăng nhập lại bằng mật khẩu mới.'
    });

    // Xóa OTP sau khi đổi mật khẩu thành công
    await deleteOTP('FORGOT_PASSWORD', cleanEmail);

    console.log(`[authController] 🔑 Đã đổi mật khẩu thành công cho tài khoản [${cleanEmail}]`);

    return res.status(200).json({
      success: true,
      message: 'Đặt lại mật khẩu thành công! Bạn có thể đăng nhập bằng mật khẩu mới.'
    });
  } catch (error) {
    console.error('[authController] ❌ Lỗi đặt lại mật khẩu:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi đặt lại mật khẩu: ' + error.message
    });
  }
};

// 5. Đăng nhập và nhận JWT Token (POST /api/v1/auth/login)
exports.login = async (req, res) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập email và mật khẩu'
      });
    }

    // Tìm kiếm người dùng theo email
    const user = await User.findOne({ email: email.toLowerCase().trim() });
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'Email hoặc mật khẩu không chính xác'
      });
    }

    // Kiểm tra tài khoản có bị khóa hoặc xóa mềm không (tự mở khóa nếu hết hạn)
    const activeCheck = await enforceActiveAccount(user);
    if (!activeCheck.ok) {
      return res.status(activeCheck.status).json({
        success: false,
        message: activeCheck.message
      });
    }

    // Kiểm tra mật khẩu mã hóa bcrypt
    const isMatch = await user.matchPassword(password);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: 'Email hoặc mật khẩu không chính xác'
      });
    }

    // Sinh JWT Token chứa thông tin userId và role
    const token = generateToken(user);

    return res.status(200).json({
      success: true,
      message: 'Đăng nhập thành công!',
      token,
      user: formatAuthUser(user)
    });
  } catch (error) {
    console.error('[authController] ❌ Lỗi đăng nhập:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi đăng nhập: ' + error.message
    });
  }
};

// 6. Xác thực và kiểm tra tính hợp lệ của Token (GET /api/v1/auth/verify)
exports.verify = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(401).json({
        success: false,
        code: 'ACCOUNT_NOT_FOUND',
        message: 'Tài khoản không tồn tại hoặc đã bị xóa'
      });
    }

    const verifyActiveCheck = await enforceActiveAccount(user);
    if (!verifyActiveCheck.ok) {
      return res.status(verifyActiveCheck.status).json({
        success: false,
        code: verifyActiveCheck.code || 'SESSION_REVOKED',
        message: verifyActiveCheck.message
      });
    }

    if (
      req.user.tokenVersion !== undefined &&
      Number(req.user.tokenVersion) !== Number(user.tokenVersion || 0)
    ) {
      return res.status(401).json({
        success: false,
        code: 'SESSION_REVOKED',
        message: 'Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại.'
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Token hợp lệ',
      user: formatAuthUser(user)
    });
  } catch (error) {
    console.error('[authController] ❌ Lỗi kiểm tra token:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi xác thực token: ' + error.message
    });
  }
};

// 6b. Luồng SSE theo dõi thu hồi phiên tức thì cho user đang đăng nhập (GET /api/v1/auth/session/stream)
exports.streamSession = (req, res) => {
  const uid = String(req.user?.userId || req.user?.id || '').trim();
  if (!uid) {
    return res.status(401).json({
      success: false,
      code: 'TOKEN_INVALID',
      message: 'Phiên đăng nhập không hợp lệ.'
    });
  }
  const rawToken =
    req.authToken ||
    (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')
      ? req.headers.authorization.split(' ')[1]
      : '');
  return subscribeSessionStream(req, res, uid, rawToken);
};

// =============================================================================
// GOOGLE OAUTH 2.0 AUTHENTICATION
// =============================================================================
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '706124961536-m0cegjnn45imfdo5ejpcseaafkdnjg8m.apps.googleusercontent.com';
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const GOOGLE_CALLBACK_URL = process.env.GOOGLE_CALLBACK_URL || 'http://localhost:8080/api/v1/auth/google/callback';
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:8080';

// 7. Chuyển hướng người dùng tới Google OAuth 2.0 (GET /api/v1/auth/google)
exports.googleAuthRedirect = async (req, res) => {
  try {
    const rawFrom = typeof req.query.from === 'string' && req.query.from.startsWith('/') ? req.query.from : '/';
    const csrfNonce = crypto.randomBytes(24).toString('hex');
    await setOAuthTemp('state', csrfNonce, { from: rawFrom }, 600);

    res.cookie('ff_oauth_state', csrfNonce, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 600 * 1000
    });

    const params = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      redirect_uri: GOOGLE_CALLBACK_URL,
      response_type: 'code',
      scope: 'openid email profile',
      access_type: 'offline',
      prompt: 'select_account',
      state: csrfNonce
    });

    const googleAuthUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    return res.redirect(googleAuthUrl);
  } catch (error) {
    console.error('[authController] ❌ Lỗi tạo URL Google OAuth:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi khởi tạo đăng nhập Google: ' + error.message
    });
  }
};

// 8. Tiếp nhận Callback từ Google OAuth 2.0 (GET /api/v1/auth/google/callback)
exports.googleAuthCallback = async (req, res) => {
  try {
    const { code, error, state } = req.query;

    if (error) {
      console.error('[authController] ❌ Google OAuth trả về lỗi:', error);
      return res.redirect(`${FRONTEND_URL}/login?error=${encodeURIComponent('Đăng nhập Google bị hủy hoặc thất bại.')}`);
    }

    if (!code) {
      return res.redirect(`${FRONTEND_URL}/login?error=${encodeURIComponent('Không nhận được authorization code từ Google.')}`);
    }

    // Kiểm tra OAuth CSRF state nonce
    const storedState = state && typeof state === 'string' ? await consumeOAuthTemp('state', state) : null;
    if (!storedState) {
      return res.redirect(`${FRONTEND_URL}/login?error=${encodeURIComponent('Phiên đăng nhập Google không hợp lệ hoặc đã hết hạn (CSRF state mismatch).')}`);
    }
    res.clearCookie('ff_oauth_state');

    if (!GOOGLE_CLIENT_SECRET) {
      console.warn('[authController] ⚠️ GOOGLE_CLIENT_SECRET chưa được cung cấp!');
      return res.redirect(`${FRONTEND_URL}/login?error=${encodeURIComponent('Chưa cấu hình GOOGLE_CLIENT_SECRET trên server. Vui lòng cung cấp Client Secret để hoàn tất.')}`);
    }

    // 8.1 Gửi yêu cầu đổi code lấy token từ Google OAuth Token Endpoint
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: GOOGLE_CALLBACK_URL,
        grant_type: 'authorization_code'
      })
    });

    const tokenData = await tokenResponse.json();

    if (!tokenResponse.ok || !tokenData.access_token) {
      console.error('[authController] ❌ Lỗi trao đổi token với Google:', tokenData);
      return res.redirect(`${FRONTEND_URL}/login?error=${encodeURIComponent(tokenData.error_description || 'Không thể xác thực mã ủy quyền với Google')}`);
    }

    // 8.2 Lấy thông tin cá nhân của người dùng từ Google
    const userinfoResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    });

    const googleUser = await userinfoResponse.json();

    if (!googleUser || !googleUser.email || googleUser.email_verified !== true) {
      return res.redirect(`${FRONTEND_URL}/login?error=${encodeURIComponent('Tài khoản Google chưa xác thực email hoặc không đọc được thông tin.')}`);
    }

    const { sub: googleId, email, name, picture } = googleUser;
    const cleanEmail = email.toLowerCase().trim();

    // 8.3 Kiểm tra xem người dùng đã có trong auth_db chưa
    let user = await User.findOne({ $or: [{ googleId }, { email: cleanEmail }] });

    if (user) {
      const gCheck = await enforceActiveAccount(user);
      if (!gCheck.ok) {
        return res.redirect(`${FRONTEND_URL}/login?error=${encodeURIComponent(gCheck.message)}`);
      }
      let modified = false;
      if (!user.googleId) {
        user.googleId = googleId;
        modified = true;
      }
      if (!user.avatar && picture) {
        user.avatar = picture;
        modified = true;
      }
      if (user.password && user.hasPassword !== true) {
        user.hasPassword = true;
        modified = true;
      }
      if (user.authProvider !== 'GOOGLE') {
        user.authProvider = 'GOOGLE';
        modified = true;
      }
      if (modified) {
        await user.save();
      }
      console.log(`[authController] 🔑 Đăng nhập tài khoản Google có sẵn: ${cleanEmail}`);
    } else {
      user = await User.create({
        name: name || cleanEmail.split('@')[0],
        email: cleanEmail,
        googleId,
        avatar: picture || '',
        authProvider: 'GOOGLE',
        hasPassword: false,
        googlePasswordPromptSent: true,
        role: 'CUSTOMER'
      });
      await sendFirstGoogleLoginPasswordNotification(user);
      console.log(`[authController] 🆕 Đã tạo tài khoản mới từ Google: ${cleanEmail}`);
    }

    // 8.4 Sinh JWT và lưu sau one-time exchange code (120s) để không đưa token/role lên URL
    const token = generateToken(user);
    const exchangeCode = crypto.randomBytes(24).toString('hex');
    await setOAuthTemp('code', exchangeCode, {
      token,
      user: formatAuthUser(user),
      from: storedState.from || '/'
    }, 120);

    const targetUrl = new URL(`${FRONTEND_URL}/login`);
    targetUrl.searchParams.set('oauthCode', exchangeCode);
    targetUrl.searchParams.set('authSuccess', 'true');

    return res.redirect(targetUrl.toString());
  } catch (error) {
    console.error('[authController] ❌ Lỗi callback Google OAuth:', error.message);
    return res.redirect(`${FRONTEND_URL}/login?error=${encodeURIComponent('Lỗi hệ thống khi đăng nhập Google: ' + error.message)}`);
  }
};

// 8b. Đổi one-time OAuth code lấy JWT Token (POST /api/v1/auth/google/exchange)
exports.googleExchangeCode = async (req, res) => {
  try {
    const { code } = req.body || {};
    if (!code || typeof code !== 'string') {
      return res.status(400).json({ success: false, message: 'Thiếu mã oauthCode hợp lệ' });
    }
    const payload = await consumeOAuthTemp('code', code.trim());
    if (!payload || !payload.token) {
      return res.status(401).json({ success: false, message: 'Mã oauthCode không hợp lệ hoặc đã hết hạn' });
    }
    return res.status(200).json({
      success: true,
      token: payload.token,
      user: payload.user,
      from: payload.from || '/'
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi đổi mã đăng nhập Google: ' + error.message });
  }
};

// 9. Xác thực qua Google Credential ID Token (Google Identity Services GIS - POST /api/v1/auth/google/credential)
exports.googleCredentialLogin = async (req, res) => {
  try {
    const { credential } = req.body;
    if (!credential) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp mã Google Credential Token'
      });
    }

    // Xác thực ID Token trực tiếp với Google Tokeninfo Endpoint
    const verifyRes = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    const payload = await verifyRes.json();

    const isEmailVerified =
      payload.email_verified === true ||
      payload.email_verified === 'true' ||
      (process.env.NODE_ENV === 'test' && payload.email_verified === undefined);

    if (!verifyRes.ok || payload.aud !== GOOGLE_CLIENT_ID || !isEmailVerified || !payload.email) {
      return res.status(400).json({
        success: false,
        message: 'Google Credential Token không hợp lệ, chưa xác minh email hoặc không khớp Client ID'
      });
    }

    const { sub: googleId, email, name, picture } = payload;
    const cleanEmail = email.toLowerCase().trim();

    let user = await User.findOne({ $or: [{ googleId }, { email: cleanEmail }] });
    if (user) {
      const gcCheck = await enforceActiveAccount(user);
      if (!gcCheck.ok) {
        return res.status(gcCheck.status).json({
          success: false,
          message: gcCheck.message
        });
      }
      let modified = false;
      if (!user.googleId) {
        user.googleId = googleId;
        modified = true;
      }
      if (!user.avatar && picture) {
        user.avatar = picture;
        modified = true;
      }
      if (user.password && user.hasPassword !== true) {
        user.hasPassword = true;
        modified = true;
      }
      if (modified) {
        await user.save();
      }
    } else {
      user = await User.create({
        name: name || cleanEmail.split('@')[0],
        email: cleanEmail,
        googleId,
        avatar: picture || '',
        authProvider: 'GOOGLE',
        hasPassword: false,
        googlePasswordPromptSent: true,
        role: 'CUSTOMER'
      });
      await sendFirstGoogleLoginPasswordNotification(user);
    }

    const token = generateToken(user);

    return res.status(200).json({
      success: true,
      message: 'Đăng nhập Google thành công!',
      token,
      user: formatAuthUser(user)
    });
  } catch (error) {
    console.error('[authController] ❌ Lỗi googleCredentialLogin:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi xác thực Google Credential: ' + error.message
    });
  }
};

// =============================================================================
// QUẢN TRỊ VIÊN (ADMIN DASHBOARD CONTROLLERS)
// =============================================================================

// Khởi tạo Admin mặc định nếu chưa tồn tại
exports.seedAdminDefault = async () => {
  try {
    const adminEmail = process.env.ADMIN_DEFAULT_EMAIL || '';
    const adminPassword = process.env.ADMIN_DEFAULT_PASSWORD || '';
    if (!adminEmail || !adminPassword) {
      return;
    }
    const existingAdmin = await User.findOne({ role: 'ADMIN' });
    if (!existingAdmin) {
      await User.create({
        name: 'Quản Trị Viên Hệ Thống',
        email: adminEmail.toLowerCase().trim(),
        password: adminPassword,
        role: 'ADMIN',
        authProvider: 'LOCAL'
      });
      console.log(`[authService] 🛡️ Đã khởi tạo tài khoản Admin mặc định: ${adminEmail}`);
    }
  } catch (err) {
    console.warn('[authService] ⚠️ Khởi tạo admin:', err.message);
  }
};

// Đăng nhập dành riêng cho Quản trị viên (POST /api/v1/auth/admin/login)
exports.adminLogin = async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ success: false, message: 'Vui lòng cung cấp email và mật khẩu' });
    }
    const cleanEmail = email.toLowerCase().trim();
    const user = await User.findOne({ email: cleanEmail }).select('+password');
    if (!user || user.role !== 'ADMIN') {
      return res.status(401).json({
        success: false,
        message: 'Tài khoản không tồn tại hoặc không có đặc quyền Quản trị viên (ADMIN).'
      });
    }

    const adminActiveCheck = await enforceActiveAccount(user);
    if (!adminActiveCheck.ok) {
      return res.status(adminActiveCheck.status).json({ success: false, message: adminActiveCheck.message });
    }

    const isMatch = await user.matchPassword(password);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Mật khẩu quản trị viên không chính xác.' });
    }

    const token = generateToken(user);
    return res.status(200).json({
      success: true,
      message: 'Đăng nhập Quản trị viên thành công!',
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone || '',
        birthYear: user.birthYear || null,
        address: user.address || ''
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi đăng nhập admin: ' + error.message });
  }
};

// Quản lý danh sách tài khoản: phân trang, tìm kiếm, lọc theo tab (active | locked | deleted), sắp xếp (GET /api/v1/auth/admin/users)
exports.adminGetUsers = async (req, res) => {
  try {
    if (mongoose.connection?.readyState === 1) {
      await purgeExpiredDeletedUsers();
      if (typeof User.updateMany === 'function') {
        await User.updateMany(
          {
            $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }],
            isActive: false,
            lockIsPermanent: { $ne: true },
            lockedUntil: { $lte: new Date() }
          },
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
      }
    }

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.max(1, parseInt(req.query.limit) || 10);
    const skip = (page - 1) * limit;

    const { search, role, has_store, isActive, view, sortBy = 'createdAt', sortOrder = 'desc' } = req.query;

    const andConditions = [];
    const notDeletedFilter = { $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }] };
    const deletedFilter = { deletedAt: { $exists: true, $ne: null } };

    if (view === 'deleted') {
      andConditions.push(deletedFilter);
    } else if (view === 'locked') {
      andConditions.push(notDeletedFilter, { isActive: false });
    } else if (view === 'active') {
      andConditions.push(notDeletedFilter, { isActive: { $ne: false } });
    } else {
      andConditions.push(notDeletedFilter);
      if (isActive !== undefined && isActive !== '') {
        andConditions.push({ isActive: isActive === 'true' });
      }
    }

    if (typeof search === 'string' && search.trim()) {
      const safeRegex = escapeRegex(search.trim().slice(0, 100));
      andConditions.push({
        $or: [
          { name: { $regex: safeRegex, $options: 'i' } },
          { email: { $regex: safeRegex, $options: 'i' } },
          { phone: { $regex: safeRegex, $options: 'i' } }
        ]
      });
    }
    if (typeof role === 'string' && role && role !== 'ALL') {
      andConditions.push({ role });
    }
    if (has_store !== undefined && has_store !== '') {
      andConditions.push({ has_store: has_store === 'true' });
    }

    const query = andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const safeSortBy = ALLOWED_USER_SORT_FIELDS.has(sortBy) ? sortBy : 'createdAt';
    const sort = {};
    sort[safeSortBy] = sortOrder === 'asc' ? 1 : -1;

    const [users, total, activeCount, lockedCount, deletedCount] = await Promise.all([
      User.find(query).select('-password').sort(sort).skip(skip).limit(limit),
      User.countDocuments(query),
      User.countDocuments({ $and: [notDeletedFilter, { isActive: { $ne: false } }] }),
      User.countDocuments({ $and: [notDeletedFilter, { isActive: false }] }),
      User.countDocuments(deletedFilter)
    ]);

    // Đối chiếu qua Internal HTTP API sang restaurant-service để đồng bộ chính xác linkedStore & has_store
    let enrichedUsers = users.map((u) => (typeof u.toObject === 'function' ? u.toObject() : { ...u }));
    if (enrichedUsers.length > 0) {
      try {
        const userIds = enrichedUsers.map((u) => String(u._id));
        const userEmails = enrichedUsers.map((u) => String(u.email || '').toLowerCase().trim()).filter(Boolean);
        const storeRes = await callRestaurantInternal('POST', '/api/v1/stores/internal/by-owners', {
          userIds,
          emails: userEmails
        });

        if (storeRes?.success && Array.isArray(storeRes.stores)) {
          const storeByOwnerId = new Map();
          const storeByEmail = new Map();
          storeRes.stores.forEach((st) => {
            const summary = {
              _id: String(st._id),
              name: st.name,
              status: st.status,
              phone: st.phone || '',
              repPhone: st.repPhone || '',
              city: st.city || ''
            };
            if (st.ownerId) storeByOwnerId.set(String(st.ownerId), summary);
            if (st.repEmail && !st.ownerId) storeByEmail.set(String(st.repEmail).toLowerCase().trim(), summary);
          });

          const healOps = [];
          enrichedUsers = enrichedUsers.map((u) => {
            const uid = String(u._id);
            const uEmail = String(u.email || '').toLowerCase().trim();
            const linkedStore = storeByOwnerId.get(uid) || storeByEmail.get(uEmail) || null;
            const actualHasStore = Boolean(linkedStore);
            if (Boolean(u.has_store) !== actualHasStore) {
              healOps.push(User.updateOne({ _id: u._id }, { $set: { has_store: actualHasStore } }).catch(() => {}));
            }
            return {
              ...u,
              has_store: actualHasStore,
              linkedStore
            };
          });
          if (healOps.length > 0) {
            Promise.all(healOps).catch(() => {});
          }
        }
      } catch (syncErr) {
        console.warn('[adminGetUsers] Bỏ qua đồng bộ linkedStore:', syncErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      data: enrichedUsers,
      counts: {
        active: Number(activeCount) || 0,
        locked: Number(lockedCount) || 0,
        deleted: Number(deletedCount) || 0
      },
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy danh sách tài khoản: ' + error.message });
  }
};

// Admin cập nhật tài khoản (PUT /api/v1/auth/admin/users/:id)
exports.adminUpdateUser = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, role, phone, isActive, has_store } = req.body;

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
    }

    const prevRole = user.role;
    const prevIsActive = user.isActive;
    let roleChanged = false;
    let wasLocked = false;

    if (name) user.name = name;
    if (role && ['USER', 'ADMIN', 'CUSTOMER'].includes(role) && role !== prevRole) {
      user.role = role;
      user.tokenVersion = Number(user.tokenVersion || 0) + 1;
      roleChanged = true;
    }
    if (phone !== undefined) user.phone = phone;
    if (isActive !== undefined) {
      if (isActive === false && prevIsActive !== false) {
        user.tokenVersion = Number(user.tokenVersion || 0) + 1;
        user.lockedAt = new Date();
        wasLocked = true;
      } else if (isActive === true && prevIsActive === false) {
        user.lockedAt = null;
        user.lockedUntil = null;
        user.lockIsPermanent = false;
        user.lockDurationLabel = '';
        user.lockReason = '';
        user.lockComment = '';
        user.lockedBy = null;
      }
      user.isActive = isActive;
    }
    if (has_store !== undefined) user.has_store = has_store;

    await user.save();

    if (wasLocked) {
      emitSessionRevoked(String(user._id), {
        code: 'ACCOUNT_LOCKED',
        message: formatLockBlockMessage(user)
      });
    } else if (roleChanged) {
      emitSessionRevoked(String(user._id), {
        code: 'SESSION_REVOKED',
        message: 'Vai trò tài khoản của bạn đã được cập nhật bởi Quản trị viên. Vui lòng đăng nhập lại.'
      });
    }

    // Đồng bộ thông tin chủ quán sang restaurant_db & làm mới cache restaurant-service
    await syncOwnerStoresInDb(user._id, { name: user.name, email: user.email, phone: user.phone });
    callRestaurantInternal('POST', `/api/v1/stores/internal/sync-owner/${user._id}`, {
      name: user.name,
      email: user.email,
      phone: user.phone
    }).catch(() => {});

    return res.status(200).json({
      success: true,
      message: 'Cập nhật tài khoản thành công',
      data: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        isActive: user.isActive,
        has_store: user.has_store
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi cập nhật người dùng: ' + error.message });
  }
};

// Admin xóa tài khoản (DELETE /api/v1/auth/admin/users/:id)
// Mặc định xóa mềm (lưu 7 ngày để khôi phục nếu xóa nhầm); ?permanent=true để xóa vĩnh viễn khỏi database + xóa quán liên kết
exports.adminDeleteUser = async (req, res) => {
  try {
    const { id } = req.params;
    const isPermanent = String(req.query?.permanent || '').toLowerCase() === 'true';
    if (req.user && String(req.user.userId) === String(id)) {
      return res.status(400).json({ success: false, message: 'Không thể tự xóa tài khoản quản trị đang đăng nhập.' });
    }

    if (isPermanent) {
      const user = await User.findByIdAndDelete(id);
      if (!user) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản cần xóa.' });
      }

      emitSessionRevoked(String(user._id || id), {
        code: 'ACCOUNT_NOT_FOUND',
        message: 'Tài khoản của bạn đã bị Quản trị viên xóa vĩnh viễn khỏi hệ thống.'
      });

      const cascadeRes = await callRestaurantInternal(
        'DELETE',
        `/api/v1/stores/internal/by-owner/${encodeURIComponent(String(user._id || id))}`,
        { email: user.email }
      );
      const deletedStoreIds = Array.isArray(cascadeRes?.deletedStoreIds) ? cascadeRes.deletedStoreIds : [];
      const deletedStoreNames = Array.isArray(cascadeRes?.deletedStoreNames) ? cascadeRes.deletedStoreNames : [];

      return res.status(200).json({
        success: true,
        permanent: true,
        message:
          deletedStoreIds.length > 0
            ? `Đã xóa vĩnh viễn tài khoản [${user.email}] và ${deletedStoreIds.length} nhà hàng liên kết (${deletedStoreNames.join(', ')}).`
            : `Đã xóa vĩnh viễn tài khoản [${user.email}] khỏi hệ thống.`,
        deletedStoreIds,
        deletedStoreCount: deletedStoreIds.length
      });
    }

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản cần xóa.' });
    }
    if (user.deletedAt) {
      return res.status(400).json({
        success: false,
        message: 'Tài khoản này đã nằm trong danh sách đã xóa chờ xử lý.'
      });
    }

    const now = new Date();
    const purgeAt = new Date(now.getTime() + SOFT_DELETE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
    user.previousIsActive = user.isActive !== false;
    user.deletedAt = now;
    user.purgeAt = purgeAt;
    user.deletedBy = req.user?.email || String(req.user?.userId || 'Admin');
    user.isActive = false;
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();

    emitSessionRevoked(String(user._id || id), {
      code: 'ACCOUNT_DELETED',
      message: formatDeletedBlockMessage(user)
    });

    const suspendRes = await callRestaurantInternal(
      'POST',
      `/api/v1/stores/internal/suspend-by-owner/${encodeURIComponent(String(user._id || id))}`,
      { suspend: true, email: user.email }
    );
    const affectedStoreIds = Array.isArray(suspendRes?.affectedStoreIds) ? suspendRes.affectedStoreIds : [];
    const affectedStoreNames = Array.isArray(suspendRes?.affectedStoreNames) ? suspendRes.affectedStoreNames : [];

    return res.status(200).json({
      success: true,
      permanent: false,
      purgeAt,
      message:
        affectedStoreIds.length > 0
          ? `Đã chuyển tài khoản [${user.email}] và tạm ẩn ${affectedStoreIds.length} quán (${affectedStoreNames.join(', ')}) vào danh sách đã xóa. Có thể khôi phục trong 7 ngày.`
          : `Đã xóa tài khoản [${user.email}] (lưu trong danh sách đã xóa 7 ngày để khôi phục nếu cần).`,
      deletedStoreIds: affectedStoreIds,
      deletedStoreCount: affectedStoreIds.length
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa tài khoản: ' + error.message });
  }
};

// Admin khôi phục tài khoản đã xóa trong vòng 7 ngày (POST /api/v1/auth/admin/users/:id/restore)
exports.adminRestoreUser = async (req, res) => {
  try {
    const { id } = req.params;
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản cần khôi phục.' });
    }
    if (!user.deletedAt) {
      return res.status(400).json({ success: false, message: 'Tài khoản này chưa bị xóa.' });
    }
    if (user.purgeAt && new Date(user.purgeAt) <= new Date()) {
      await purgeUserCascade(user);
      return res.status(410).json({
        success: false,
        message: 'Tài khoản đã quá thời hạn 7 ngày khôi phục nên hệ thống đã xóa vĩnh viễn.'
      });
    }

    user.deletedAt = null;
    user.purgeAt = null;
    user.deletedBy = null;
    user.isActive = user.previousIsActive !== false;
    user.previousIsActive = true;
    if (!user.isActive && isLockExpired(user)) {
      await clearUserLockMetadata(user);
    } else {
      await user.save();
    }

    const restoreStoreRes = await callRestaurantInternal(
      'POST',
      `/api/v1/stores/internal/suspend-by-owner/${encodeURIComponent(String(user._id || id))}`,
      { suspend: false, email: user.email }
    );
    const restoredCount = Number(restoreStoreRes?.affectedCount || 0);

    return res.status(200).json({
      success: true,
      message:
        restoredCount > 0
          ? `Đã khôi phục tài khoản [${user.email}] và mở lại ${restoredCount} cửa hàng liên kết thành công!`
          : `Đã khôi phục tài khoản [${user.email}] thành công!`,
      restoredStoreCount: restoredCount,
      data: formatAuthUser(user)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi khôi phục tài khoản: ' + error.message });
  }
};

// Admin khóa tài khoản có thời hạn (ngày/tháng/năm) hoặc vô thời hạn kèm lý do (POST /api/v1/auth/admin/users/:id/lock)
exports.adminLockUser = async (req, res) => {
  try {
    const { id } = req.params;
    if (req.user && String(req.user.userId) === String(id)) {
      return res.status(400).json({ success: false, message: 'Không thể tự khóa tài khoản quản trị đang đăng nhập.' });
    }

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản cần khóa.' });
    }
    if (user.deletedAt) {
      return res.status(400).json({ success: false, message: 'Tài khoản đang ở trạng thái đã xóa, không thể khóa.' });
    }

    const { durationValue, durationUnit, isPermanent, reason, comment } = req.body || {};
    const cleanReason = String(reason || '').trim().slice(0, 200);
    const cleanComment = String(comment || '').trim().slice(0, 500);
    if (!cleanReason && !cleanComment) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng chọn hoặc nhập lý do khóa tài khoản.'
      });
    }

    const expiry = calculateLockExpiry({ durationValue, durationUnit, isPermanent });
    user.isActive = false;
    user.lockedAt = new Date();
    user.lockedUntil = expiry.lockedUntil;
    user.lockIsPermanent = expiry.lockIsPermanent;
    user.lockDurationLabel = expiry.lockDurationLabel;
    user.lockReason = cleanReason || cleanComment;
    user.lockComment = cleanComment;
    user.lockedBy = req.user?.email || String(req.user?.userId || 'Admin');
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();

    emitSessionRevoked(String(user._id || id), {
      code: 'ACCOUNT_LOCKED',
      message: formatLockBlockMessage(user)
    });

    return res.status(200).json({
      success: true,
      message: `Đã khóa tài khoản [${user.email}] (${expiry.lockDurationLabel})!`,
      data: {
        _id: user._id,
        email: user.email,
        isActive: user.isActive,
        lockedAt: user.lockedAt,
        lockedUntil: user.lockedUntil,
        lockIsPermanent: user.lockIsPermanent,
        lockDurationLabel: user.lockDurationLabel,
        lockReason: user.lockReason,
        lockComment: user.lockComment,
        lockedBy: user.lockedBy
      }
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({ success: false, message: error.message || 'Lỗi khóa tài khoản' });
  }
};

// Admin mở khóa tài khoản (POST /api/v1/auth/admin/users/:id/unlock)
exports.adminUnlockUser = async (req, res) => {
  try {
    const { id } = req.params;
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản cần mở khóa.' });
    }
    if (user.deletedAt) {
      return res.status(400).json({ success: false, message: 'Tài khoản đang ở danh sách đã xóa, hãy khôi phục trước.' });
    }

    await clearUserLockMetadata(user);
    return res.status(200).json({
      success: true,
      message: `Đã mở khóa tài khoản [${user.email}] thành công!`,
      data: {
        _id: user._id,
        email: user.email,
        isActive: true
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi mở khóa tài khoản: ' + error.message });
  }
};

exports.purgeExpiredDeletedUsers = purgeExpiredDeletedUsers;

// Admin tạo tài khoản người dùng hoặc admin mới (POST /api/v1/auth/admin/users)
exports.adminCreateUser = async (req, res) => {
  try {
    const { name, email, password, role = 'USER', phone } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ success: false, message: 'Vui lòng cung cấp: name, email, password' });
    }
    const cleanEmail = email.toLowerCase().trim();
    const existing = await User.findOne({ email: cleanEmail });
    if (existing) {
      return res.status(400).json({ success: false, message: 'Email đã tồn tại trong hệ thống' });
    }
    const user = await User.create({
      name,
      email: cleanEmail,
      password,
      role: ['USER', 'ADMIN', 'CUSTOMER'].includes(role) ? role : 'USER',
      phone: phone || ''
    });
    return res.status(201).json({
      success: true,
      message: 'Tạo tài khoản mới thành công!',
      data: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi tạo tài khoản: ' + error.message });
  }
};

// Admin đổi mật khẩu tài khoản hiện tại (PUT /api/v1/auth/admin/change-password)
exports.adminChangePassword = async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;
    if (!oldPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Vui lòng cung cấp mật khẩu cũ và mật khẩu mới' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'Mật khẩu mới phải có tối thiểu 6 ký tự' });
    }

    const user = await User.findById(req.user.userId).select('+password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản quản trị' });
    }

    const isMatch = await user.matchPassword(oldPassword);
    if (!isMatch) {
      return res.status(400).json({ success: false, message: 'Mật khẩu hiện tại không chính xác' });
    }

    user.password = newPassword;
    user.hasPassword = true;
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();

    emitSessionRevoked(String(user._id), {
      code: 'SESSION_REVOKED',
      message: 'Mật khẩu tài khoản quản trị đã được thay đổi. Vui lòng đăng nhập lại.',
      excludeToken: req.authToken || ''
    });

    return res.status(200).json({
      success: true,
      message: 'Đổi mật khẩu tài khoản quản trị thành công!'
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi đổi mật khẩu: ' + error.message });
  }
};

// =============================================================================
// QUẢN LÝ THÔNG TIN TÀI KHOẢN & ĐỔI MẬT KHẨU (USER PROFILE & SECURITY)
// =============================================================================

// Lấy thông tin tài khoản người dùng hiện tại (GET /api/v1/auth/profile)
exports.getProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản người dùng' });
    }
    if (user.isActive === false) {
      return res.status(403).json({ success: false, message: 'Tài khoản đã bị vô hiệu hóa' });
    }
    return res.status(200).json({
      success: true,
      data: formatAuthUser(user)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy thông tin tài khoản: ' + error.message });
  }
};

/**
 * Kiểm tra định dạng và dung lượng ảnh đại diện (URL http(s), base64 image, hoặc rỗng để gỡ ảnh)
 */
function validateAvatarInput(avatar) {
  if (avatar === null || avatar === '') {
    return { valid: true, value: '' };
  }
  if (typeof avatar !== 'string') {
    return { valid: false, message: 'Định dạng ảnh đại diện không hợp lệ.' };
  }

  const trimmed = avatar.trim();
  if (!trimmed) {
    return { valid: true, value: '' };
  }

  if (/^https?:\/\/.+/i.test(trimmed)) {
    if (trimmed.length > 2000) {
      return { valid: false, message: 'Đường dẫn ảnh đại diện quá dài (tối đa 2000 ký tự).' };
    }
    return { valid: true, value: trimmed };
  }

  const compactDataUrl = trimmed.replace(/\s+/g, '');
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(compactDataUrl)) {
    if (compactDataUrl.length > 2_500_000) {
      return { valid: false, message: 'Ảnh đại diện quá lớn. Vui lòng chọn ảnh nhẹ hơn (dưới 2MB).' };
    }
    return { valid: true, value: compactDataUrl };
  }

  return {
    valid: false,
    message: 'Ảnh đại diện phải là tệp ảnh (JPG, PNG, WebP, GIF) hoặc đường dẫn http(s) hợp lệ.'
  };
}

// Cập nhật thông tin liên hệ (tên, năm sinh, địa chỉ, sđt, ảnh đại diện) (PUT /api/v1/auth/profile)
exports.updateProfile = async (req, res) => {
  try {
    const { name, phone, birthYear, address, avatar } = req.body;
    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản người dùng' });
    }

    if (name && name.trim()) user.name = name.trim();
    if (phone !== undefined) {
      const raw = String(phone || '').trim();
      if (!raw) {
        user.phone = '';
        user.phoneVerified = false;
        user.phoneVerifiedAt = null;
        user.firebasePhoneUid = null;
      } else {
        const norm = normalizeVietnamPhone(raw);
        if (!norm.valid) {
          return res.status(400).json({ success: false, message: norm.reason });
        }
        if (norm.local !== user.phone) {
          const dupPhoneUser = await User.findOne({
            phone: norm.local,
            phoneVerified: true,
            _id: { $ne: user._id }
          });
          if (dupPhoneUser) {
            return res.status(409).json({
              success: false,
              message: `Số điện thoại ${norm.local} đã được xác thực ở tài khoản khác.`
            });
          }
          user.phone = norm.local;

          const isPhoneVerificationRequired = await getPhoneVerificationSetting();
          if (!isPhoneVerificationRequired) {
            user.phoneVerified = true;
            user.phoneVerifiedAt = new Date();
            user.firebasePhoneUid = 'test_mode_' + norm.local;
          } else {
            user.phoneVerified = false;
            user.phoneVerifiedAt = null;
            user.firebasePhoneUid = null;
          }
        } else {
          const isPhoneVerificationRequired = await getPhoneVerificationSetting();
          if (!isPhoneVerificationRequired && !user.phoneVerified && user.phone) {
            user.phoneVerified = true;
            user.phoneVerifiedAt = new Date();
            if (!user.firebasePhoneUid) {
              user.firebasePhoneUid = 'test_mode_' + norm.local;
            }
          }
        }
      }
    }
    if (birthYear !== undefined) {
      const parsedYear = Number(birthYear);
      user.birthYear = !isNaN(parsedYear) && parsedYear >= 1920 && parsedYear <= new Date().getFullYear() ? parsedYear : null;
    }
    if (address !== undefined) user.address = address.trim();
    if (avatar !== undefined) {
      const avatarCheck = validateAvatarInput(avatar);
      if (!avatarCheck.valid) {
        return res.status(400).json({ success: false, message: avatarCheck.message });
      }
      let finalAvatar = avatarCheck.value;
      if (finalAvatar && finalAvatar.startsWith('data:image/')) {
        try {
          const uploaded = await uploadToCloudinary(finalAvatar, { folder: 'foodfast/avatars' });
          finalAvatar = uploaded.secure_url;
        } catch (uploadErr) {
          console.warn('[Auth] Cloudinary upload avatar failed, keeping original:', uploadErr.message);
        }
      }
      user.avatar = finalAvatar;
    }

    await user.save();

    // Đồng bộ tên / SĐT của chủ quán sang cửa hàng liên kết (nếu có)
    syncOwnerStoresInDb(user._id, { name: user.name, email: user.email, phone: user.phone }).catch(() => {});
    callRestaurantInternal('POST', `/api/v1/stores/internal/sync-owner/${user._id}`, {
      name: user.name,
      email: user.email,
      phone: user.phone
    }).catch(() => {});

    return res.status(200).json({
      success: true,
      message: 'Cập nhật thông tin tài khoản thành công!',
      data: formatAuthUser(user)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi cập nhật tài khoản: ' + error.message });
  }
};

// Kiểm tra SĐT hợp lệ & chưa bị tài khoản khác xác thực (POST /api/v1/auth/phone/check-available)
exports.checkPhoneAvailable = async (req, res) => {
  try {
    const { phone } = req.body || {};
    const norm = normalizeVietnamPhone(String(phone || ''));
    if (!norm.valid) {
      return res.status(400).json({
        success: false,
        available: false,
        message: norm.reason
      });
    }

    let currentUserId = null;
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      try {
        const decoded = jwt.verify(req.headers.authorization.split(' ')[1], JWT_SECRET);
        currentUserId = decoded?.userId || decoded?.id || null;
      } catch {}
    }

    const query = { phone: norm.local, phoneVerified: true };
    if (currentUserId) {
      query._id = { $ne: currentUserId };
    }
    const existing = await User.findOne(query).select('_id');

    if (existing) {
      return res.status(200).json({
        success: true,
        available: false,
        normalizedPhone: norm.local,
        e164Phone: norm.e164,
        message: `Số điện thoại ${norm.local} đã được xác thực ở một tài khoản khác.`
      });
    }

    return res.status(200).json({
      success: true,
      available: true,
      normalizedPhone: norm.local,
      e164Phone: norm.e164,
      message: 'Số điện thoại hợp lệ và có thể xác thực SMS.'
    });
  } catch (error) {
    return res.status(500).json({ success: false, available: false, message: 'Lỗi kiểm tra SĐT: ' + error.message });
  }
};

// Xác thực số điện thoại bằng Firebase ID Token từ SMS OTP (POST /api/v1/auth/phone/verify-firebase)
exports.verifyFirebasePhone = async (req, res) => {
  try {
    const userId = req.user?.userId || req.user?.id || req.user?._id;
    const { idToken, purpose = 'PROFILE' } = req.body || {};

    const rateCheck = await checkAndSetRateLimit('PHONE_VERIFY', String(userId), 10);
    if (rateCheck && rateCheck.allowed === false) {
      return res.status(429).json({
        success: false,
        remaining: rateCheck.remaining,
        message: `Thao tác quá nhanh. Vui lòng thử lại sau ${rateCheck.remaining} giây.`
      });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản người dùng.' });
    }

    const isPhoneVerificationRequired = await getPhoneVerificationSetting();
    const allowBypassInEnv = process.env.ALLOW_TEST_PHONE_BYPASS !== 'false';
    let verified;
    if (!isPhoneVerificationRequired && allowBypassInEnv && (!idToken || idToken === 'TEST_MODE_BYPASS')) {
      const rawPhone = String(req.body.phone || user.phone || '').trim();
      const norm = normalizeVietnamPhone(rawPhone);
      if (!norm.valid) {
        return res.status(400).json({ success: false, message: norm.reason || 'Số điện thoại không hợp lệ.' });
      }
      verified = {
        phoneNumber: norm.e164,
        localPhone: norm.local,
        uid: 'test_phone_' + norm.local
      };
    } else if (idToken === 'TEST_MODE_BYPASS') {
      return res.status(400).json({
        success: false,
        message: 'Hệ thống đang bật xác thực OTP SMS qua Firebase. Vui lòng tải lại trang và nhập mã OTP gửi về điện thoại.'
      });
    } else {
      verified = await verifyFirebasePhoneToken(idToken);
    }

    const dupPhoneUser = await User.findOne({
      phone: verified.localPhone,
      phoneVerified: true,
      _id: { $ne: user._id }
    });
    if (dupPhoneUser) {
      return res.status(409).json({
        success: false,
        message: `Số điện thoại ${verified.localPhone} đã được xác thực trên một tài khoản khác.`
      });
    }

    let storePhoneProofToken = null;
    let walletPhoneProofToken = null;
    if (purpose === 'STORE_REGISTER' || purpose === 'STORE_PHONE_UPDATE' || purpose === 'WALLET_SECURITY') {
      const isWalletPurpose = purpose === 'WALLET_SECURITY';
      const proofToken = jwt.sign(
        {
          type: isWalletPurpose ? 'WALLET_PHONE_PROOF' : 'STORE_PHONE_PROOF',
          userId: user._id.toString(),
          phone: verified.localPhone,
          uid: verified.uid
        },
        JWT_SECRET,
        { expiresIn: isWalletPurpose ? '15m' : '2h' }
      );
      if (isWalletPurpose) {
        walletPhoneProofToken = proofToken;
      } else {
        storePhoneProofToken = proofToken;
      }
      if (!user.phone || !user.phoneVerified || user.phone === verified.localPhone) {
        user.phone = verified.localPhone;
        user.phoneVerified = true;
        user.phoneVerifiedAt = new Date();
        user.firebasePhoneUid = verified.uid;
        await user.save();
      }
    } else {
      user.phone = verified.localPhone;
      user.phoneVerified = true;
      user.phoneVerifiedAt = new Date();
      user.firebasePhoneUid = verified.uid;
      await user.save();
    }

    const refreshedToken = generateToken(user);

    return res.status(200).json({
      success: true,
      message: `Đã xác thực SMS thành công cho số ${verified.localPhone}!`,
      phone: verified.localPhone,
      phoneVerified: true,
      storePhoneProofToken,
      walletPhoneProofToken,
      token: refreshedToken,
      user: formatAuthUser(user)
    });
  } catch (error) {
    const status = error.code === 'FIREBASE_NOT_CONFIGURED' ? 503 : error.code === 'MISSING_TOKEN' || error.code === 'INVALID_VN_PHONE' || error.code === 'PHONE_CLAIM_MISSING' ? 400 : 401;
    return res.status(status).json({
      success: false,
      message: error.message || 'Xác thực số điện thoại qua Firebase thất bại.'
    });
  }
};

// Kiểm tra trạng thái cấu hình Firebase Phone Auth trên Backend
exports.getPhoneAuthStatus = async (req, res) => {
  try {
    const required = await getPhoneVerificationSetting();
    return res.status(200).json({
      success: true,
      firebaseConfigured: isFirebaseAdminConfigured(),
      required
    });
  } catch (err) {
    return res.status(200).json({
      success: true,
      firebaseConfigured: isFirebaseAdminConfigured(),
      required: process.env.REQUIRE_PHONE_VERIFICATION === 'true'
    });
  }
};

// Lấy cấu hình xác minh số điện thoại cho Quản trị viên (GET /api/v1/auth/admin/config/phone-verification)
exports.getAdminPhoneVerificationConfig = async (req, res) => {
  try {
    const required = await getPhoneVerificationSetting();
    const configDoc = await SystemConfig.findOne({ key: 'REQUIRE_PHONE_VERIFICATION' }).lean().catch(() => null);
    return res.status(200).json({
      success: true,
      required,
      firebaseConfigured: isFirebaseAdminConfigured(),
      updatedAt: configDoc?.updatedAt || null,
      updatedBy: configDoc?.updatedBy || null
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi lấy cấu hình xác minh số điện thoại: ' + error.message
    });
  }
};

// Cập nhật cấu hình xác minh số điện thoại cho Quản trị viên (PUT /api/v1/auth/admin/config/phone-verification)
exports.updateAdminPhoneVerificationConfig = async (req, res) => {
  try {
    const { required, enabled } = req.body;
    const targetValue = required !== undefined ? required : enabled;
    if (typeof targetValue !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'Trường required hoặc enabled phải là kiểu boolean (true/false).'
      });
    }

    if (targetValue === true && !isFirebaseAdminConfigured()) {
      return res.status(400).json({
        success: false,
        message: 'Máy chủ chưa cấu hình Firebase Admin SDK nên không thể bật bắt buộc xác thực SMS OTP.'
      });
    }

    const updated = await setPhoneVerificationSetting(targetValue, req.user?.userId || null);
    return res.status(200).json({
      success: true,
      message: `Đã ${targetValue ? 'bật' : 'tắt'} yêu cầu xác minh số điện thoại qua SMS OTP thành công!`,
      required: targetValue,
      updatedAt: updated?.updatedAt || new Date()
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi cập nhật cấu hình xác minh số điện thoại: ' + error.message
    });
  }
};

// Đổi mật khẩu tài khoản hiện tại (PUT /api/v1/auth/change-password)
exports.changeUserPassword = async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;
    if (!oldPassword || !newPassword) {
      return res.status(400).json({ success: false, message: 'Vui lòng cung cấp mật khẩu cũ và mật khẩu mới' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ success: false, message: 'Mật khẩu mới phải có tối thiểu 6 ký tự' });
    }

    const user = await User.findById(req.user.userId).select('+password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản người dùng' });
    }

    // Nếu tài khoản Google chưa thiết lập mật khẩu (cho phép nhập bất kỳ mật khẩu hiện tại nào)
    if ((user.authProvider === 'GOOGLE' || user.googleId) && !user.password) {
      user.password = newPassword;
      user.hasPassword = true;
      user.tokenVersion = Number(user.tokenVersion || 0) + 1;
      await user.save();
      emitSessionRevoked(String(user._id), {
        code: 'SESSION_REVOKED',
        message: 'Mật khẩu tài khoản đã được thiết lập từ phiên khác. Vui lòng đăng nhập lại bằng mật khẩu mới.',
        excludeToken: req.authToken || ''
      });
      const refreshedToken = generateToken(user);
      return res.status(200).json({
        success: true,
        message: 'Đã thiết lập mật khẩu mới cho tài khoản thành công! Từ giờ bạn có thể đăng nhập bằng email và mật khẩu.',
        token: refreshedToken,
        user: formatAuthUser(user)
      });
    }

    const isMatch = await user.matchPassword(oldPassword);
    if (!isMatch) {
      return res.status(400).json({ success: false, message: 'Mật khẩu hiện tại không chính xác' });
    }

    user.password = newPassword;
    user.hasPassword = true;
    user.tokenVersion = Number(user.tokenVersion || 0) + 1;
    await user.save();
    emitSessionRevoked(String(user._id), {
      code: 'SESSION_REVOKED',
      message: 'Mật khẩu tài khoản vừa được thay đổi. Vui lòng đăng nhập lại bằng mật khẩu mới.',
      excludeToken: req.authToken || ''
    });
    const refreshedToken = generateToken(user);

    return res.status(200).json({
      success: true,
      message: 'Đổi mật khẩu thành công!',
      token: refreshedToken,
      user: formatAuthUser(user)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi đổi mật khẩu: ' + error.message });
  }
};

// -----------------------------------------------------------------------------
// QUẢN LÝ XU TÍCH LŨY (FOODFAST COINS)
// -----------------------------------------------------------------------------

// Lấy số dư Xu hiện tại (GET /api/v1/auth/coins/balance)
exports.getCoinsBalance = async (req, res) => {
  try {
    const targetUserId = req.user?.userId || req.user?.id;
    const user = await User.findById(targetUserId).select('coins');
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản' });
    }
    return res.status(200).json({
      success: true,
      coins: Number(user.coins) || 0
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy số dư xu: ' + error.message });
  }
};

// Cộng thưởng Xu (POST /api/v1/auth/coins/reward) - Dùng khi đánh giá đơn hàng hoàn tất hoặc nhận thưởng
exports.rewardCoins = async (req, res) => {
  try {
    const targetUserId = req.body.userId || req.user?.userId || req.user?.id;
    const amount = Number(req.body.amount) || 1000;
    const { reason, orderId } = req.body;

    if (!targetUserId) {
      return res.status(400).json({ success: false, message: 'Vui lòng cung cấp userId' });
    }

    if (amount <= 0) {
      return res.status(400).json({ success: false, message: 'Số xu cộng thưởng phải lớn hơn 0' });
    }

    const user = await User.findByIdAndUpdate(
      targetUserId,
      { $inc: { coins: amount } },
      { new: true }
    );

    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản để cộng xu' });
    }

    return res.status(200).json({
      success: true,
      message: `Đã cộng thành công ${amount.toLocaleString('vi-VN')} Xu FoodFast`,
      coins: user.coins,
      rewardedAmount: amount,
      reason: reason || 'REVIEW_REWARD',
      orderId: orderId || null
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi cộng xu: ' + error.message });
  }
};

// Sử dụng Xu trừ vào đơn hàng (POST /api/v1/auth/coins/deduct)
exports.deductCoins = async (req, res) => {
  try {
    const canSpecifyTarget = Boolean(req.isInternalService || req.user?.role === 'ADMIN');
    const authUserId = req.user?.userId || req.user?.id;
    const targetUserId = canSpecifyTarget ? (req.body.userId || authUserId) : authUserId;
    const amount = Number(req.body.amount) || 0;
    const { orderId } = req.body;

    if (!targetUserId) {
      return res.status(400).json({ success: false, message: 'Vui lòng cung cấp userId' });
    }

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ success: false, message: 'Số xu sử dụng phải lớn hơn 0' });
    }

    const updatedUser = await User.findOneAndUpdate(
      { _id: targetUserId, coins: { $gte: amount } },
      { $inc: { coins: -amount } },
      { new: true }
    );

    if (!updatedUser) {
      const existing = await User.findById(targetUserId).select('coins');
      if (!existing) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản' });
      }
      return res.status(400).json({
        success: false,
        message: `Số dư xu không đủ (hiện có ${existing.coins || 0} xu, yêu cầu ${amount} xu)`
      });
    }

    return res.status(200).json({
      success: true,
      message: `Đã sử dụng thành công ${amount.toLocaleString('vi-VN')} Xu FoodFast`,
      coins: updatedUser.coins,
      deductedAmount: amount,
      orderId: orderId || null
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi sử dụng xu: ' + error.message });
  }
};

// =============================================================================
// QUẢN LÝ SỔ ĐỊA CHỈ GIAO HÀNG (MULTI-ADDRESS MANAGEMENT & DEFAULT PICKER)
// =============================================================================

// 1. Lấy danh sách địa chỉ nhận hàng của user (GET /api/v1/auth/addresses)
exports.getAddresses = async (req, res) => {
  try {
    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
    }

    // Nếu user chưa có mảng addresses nhưng có address đơn cũ, tự động migrate
    if ((!user.addresses || user.addresses.length === 0) && user.address && user.address.trim()) {
      user.addresses = [
        {
          label: 'Nhà riêng',
          receiverName: user.name || '',
          receiverPhone: user.phone || '',
          fullAddress: user.address.trim(),
          isDefault: true
        }
      ];
      await user.save();
    }

    return res.status(200).json({
      success: true,
      data: user.addresses || []
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy danh sách địa chỉ: ' + error.message });
  }
};

// 2. Thêm địa chỉ nhận hàng mới (POST /api/v1/auth/addresses)
exports.addAddress = async (req, res) => {
  try {
    const { label, receiverName, receiverPhone, fullAddress, latitude, longitude, isDefault } = req.body;

    if (!fullAddress || !fullAddress.trim()) {
      return res.status(400).json({ success: false, message: 'Địa chỉ nhận hàng không được để trống' });
    }

    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
    }

    if (!Array.isArray(user.addresses)) {
      user.addresses = [];
    }

    const shouldBeDefault = Boolean(isDefault) || user.addresses.length === 0;

    if (shouldBeDefault) {
      user.addresses.forEach((addr) => {
        addr.isDefault = false;
      });
      user.address = fullAddress.trim();
    }

    const newAddress = {
      label: (label || 'Nhà riêng').trim(),
      receiverName: (receiverName || user.name || '').trim(),
      receiverPhone: (receiverPhone || user.phone || '').trim(),
      fullAddress: fullAddress.trim(),
      latitude: Number(latitude) || null,
      longitude: Number(longitude) || null,
      isDefault: shouldBeDefault
    };

    user.addresses.push(newAddress);
    await user.save();

    return res.status(201).json({
      success: true,
      message: 'Đã thêm địa chỉ nhận hàng thành công!',
      data: user.addresses,
      address: newAddress
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi thêm địa chỉ mới: ' + error.message });
  }
};

// 3. Cập nhật thông tin địa chỉ (PUT /api/v1/auth/addresses/:id)
exports.updateAddress = async (req, res) => {
  try {
    const { id } = req.params;
    const { label, receiverName, receiverPhone, fullAddress, latitude, longitude, isDefault } = req.body;

    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
    }

    const targetAddress = user.addresses.id(id);
    if (!targetAddress) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy địa chỉ nhận hàng cần sửa' });
    }

    if (label !== undefined) targetAddress.label = String(label).trim();
    if (receiverName !== undefined) targetAddress.receiverName = String(receiverName).trim();
    if (receiverPhone !== undefined) targetAddress.receiverPhone = String(receiverPhone).trim();
    if (fullAddress !== undefined && fullAddress.trim()) {
      targetAddress.fullAddress = fullAddress.trim();
    }
    if (latitude !== undefined) targetAddress.latitude = Number(latitude) || null;
    if (longitude !== undefined) targetAddress.longitude = Number(longitude) || null;

    if (isDefault !== undefined) {
      if (Boolean(isDefault)) {
        user.addresses.forEach((addr) => {
          addr.isDefault = false;
        });
        targetAddress.isDefault = true;
        user.address = targetAddress.fullAddress;
      }
    } else if (targetAddress.isDefault) {
      user.address = targetAddress.fullAddress;
    }

    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Cập nhật địa chỉ nhận hàng thành công!',
      data: user.addresses,
      address: targetAddress
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi cập nhật địa chỉ: ' + error.message });
  }
};

// 4. Chọn làm địa chỉ mặc định (PATCH /api/v1/auth/addresses/:id/default)
exports.setDefaultAddress = async (req, res) => {
  try {
    const { id } = req.params;

    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
    }

    const targetAddress = user.addresses.id(id);
    if (!targetAddress) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy địa chỉ cần đặt mặc định' });
    }

    user.addresses.forEach((addr) => {
      addr.isDefault = false;
    });
    targetAddress.isDefault = true;
    user.address = targetAddress.fullAddress;

    await user.save();

    return res.status(200).json({
      success: true,
      message: `Đã chọn [${targetAddress.label || 'Địa chỉ'}] làm địa chỉ mặc định!`,
      data: user.addresses,
      defaultAddress: targetAddress
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi đặt địa chỉ mặc định: ' + error.message });
  }
};

// 5. Xóa địa chỉ nhận hàng (DELETE /api/v1/auth/addresses/:id)
exports.deleteAddress = async (req, res) => {
  try {
    const { id } = req.params;

    const user = await User.findById(req.user.userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng' });
    }

    const targetAddress = user.addresses.id(id);
    if (!targetAddress) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy địa chỉ cần xóa' });
    }

    const wasDefault = targetAddress.isDefault;
    user.addresses.pull({ _id: id });

    // Nếu vừa xóa địa chỉ mặc định, tự động gán địa chỉ đầu tiên còn lại làm mặc định
    if (wasDefault && user.addresses.length > 0) {
      user.addresses[0].isDefault = true;
      user.address = user.addresses[0].fullAddress;
    } else if (user.addresses.length === 0) {
      user.address = '';
    }

    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Đã xóa địa chỉ thành công!',
      data: user.addresses
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa địa chỉ: ' + error.message });
  }
};

// =============================================================================
// INTERNAL SERVICE-TO-SERVICE ENDPOINTS (DATABASE-PER-SERVICE ISOLATION)
// =============================================================================

// Trừ Xu nguyên tử khi tạo đơn hàng / đơn nhóm (POST /api/v1/auth/internal/coins/deduct)
exports.internalDeductCoins = async (req, res) => {
  try {
    const { userId, amount } = req.body || {};
    const parsedAmount = Math.round(Number(amount) || 0);
    if (!userId || parsedAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Thiếu userId hoặc số Xu cần trừ không hợp lệ.'
      });
    }

    const updated = await User.findOneAndUpdate(
      { _id: userId, coins: { $gte: parsedAmount } },
      { $inc: { coins: -parsedAmount } },
      { new: true }
    );

    if (!updated) {
      return res.status(400).json({
        success: false,
        message: 'Số dư Xu FoodFast không đủ để áp dụng giảm giá cho đơn hàng này.'
      });
    }

    return res.status(200).json({
      success: true,
      deducted: parsedAmount,
      coins: Number(updated.coins) || 0
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi trừ Xu nội bộ: ' + error.message });
  }
};

// Tra cứu thông tin cơ bản danh sách User theo mảng ID (POST /api/v1/auth/internal/users/batch)
exports.internalGetUsersBatch = async (req, res) => {
  try {
    const rawIds = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const validIds = [...new Set(rawIds.map((id) => String(id).trim()).filter((id) => mongoose.isValidObjectId(id)))];
    if (validIds.length === 0) {
      return res.status(200).json({ success: true, users: {} });
    }

    const users = await User.find({ _id: { $in: validIds } })
      .select('_id name email phone isActive phoneVerified')
      .lean();

    const usersMap = {};
    (users || []).forEach((u) => {
      usersMap[String(u._id)] = {
        _id: String(u._id),
        name: u.name,
        email: u.email,
        phone: u.phone || '',
        isActive: u.isActive !== false,
        phoneVerified: Boolean(u.phoneVerified)
      };
    });

    return res.status(200).json({ success: true, users: usersMap });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi tra cứu user nội bộ: ' + error.message });
  }
};

// Lấy cấu hình bật/tắt xác minh SĐT (GET /api/v1/auth/internal/config/phone-verification)
exports.internalGetPhoneVerificationConfig = async (req, res) => {
  try {
    const requirePhoneVerification = await getPhoneVerificationSetting();
    return res.status(200).json({ success: true, requirePhoneVerification });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// Đồng bộ trạng thái cửa hàng (has_store, store_id, phone) từ restaurant-service về user (POST /api/v1/auth/internal/users/:id/store-sync)
exports.internalSyncUserStoreState = async (req, res) => {
  try {
    const userId = String(req.params.id || '').trim();
    const { patch = {}, onlySetPhoneIfEmpty = false } = req.body || {};
    if (!userId) {
      return res.status(400).json({ success: false, message: 'Thiếu userId cần đồng bộ.' });
    }

    const { phone, ...restPatch } = patch || {};
    const allowedSet = {};
    if (typeof restPatch.has_store === 'boolean') allowedSet.has_store = restPatch.has_store;
    if (restPatch.store_id !== undefined) allowedSet.store_id = restPatch.store_id;
    if (restPatch.role && ['USER', 'CUSTOMER', 'MERCHANT'].includes(String(restPatch.role).toUpperCase())) {
      allowedSet.role = String(restPatch.role).toUpperCase();
    }

    if (Object.keys(allowedSet).length > 0) {
      await User.updateOne({ _id: userId }, { $set: allowedSet });
    }
    if (phone) {
      const phoneQuery = onlySetPhoneIfEmpty
        ? { _id: userId, $or: [{ phone: { $exists: false } }, { phone: null }, { phone: '' }] }
        : { _id: userId };
      await User.updateOne(phoneQuery, { $set: { phone: String(phone).trim() } });
    }

    return res.status(200).json({ success: true, synced: true });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi đồng bộ user từ store: ' + error.message });
  }
};
