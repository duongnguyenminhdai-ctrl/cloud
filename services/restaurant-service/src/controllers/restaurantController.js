const bcrypt = require('bcryptjs');
const Restaurant = require('../models/Restaurant');
const CustomerNotification = require('../models/CustomerNotification');
const WithdrawalRequest = require('../models/WithdrawalRequest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { getCache, setCache, deleteCache, invalidateRestaurantCache, TTL } = require('../config/redis');
const { calculateMerchantSettlement } = require('../utils/settlementEngine');
const { subscribe, emitStoreUpdate, emitUserEvent, broadcastAdminEvent, broadcastPublicEvent } = require('../utils/realtimeHub');
const { JWT_SECRET } = require('../middlewares/authMiddleware');
const { uploadToCloudinary, isCloudinaryConfigured } = require('../utils/cloudinary');

const ALLOWED_STORE_SORT_FIELDS = new Set(['createdAt', 'name', 'status', 'rating', 'completed_orders', 'review_count']);
const STORE_IMAGE_BASE64_REGEX = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const STORE_IMAGE_URL_REGEX = /^https?:\/\/\S+$/i;
const MAX_STORE_IMAGE_BASE64_LENGTH = 7_000_000;
const MAX_STORE_IMAGE_FALLBACK_LENGTH = 2_500_000;

const ALLOWED_PREMISES_TYPES = new Set(['STOREFRONT', 'ALLEY', 'MALL_KIOSK', 'CLOUD_KITCHEN', 'HOME_KITCHEN']);
const STORE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeStringTagList(rawVal, maxItems = 15, maxLen = 40) {
  const rawArr = Array.isArray(rawVal)
    ? rawVal
    : typeof rawVal === 'string'
    ? rawVal.split(',')
    : [];
  const seen = new Set();
  const result = [];
  for (const item of rawArr) {
    const clean = String(item || '').trim().slice(0, maxLen);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= maxItems) break;
  }
  return result;
}

async function checkStorePhoneVerificationRequirement() {
  let requirePhoneVerification = process.env.REQUIRE_PHONE_VERIFICATION !== 'false';
  if (process.env.NODE_ENV !== 'test' || (mongoose.connection && mongoose.connection.readyState === 1)) {
    const cfgController = new AbortController();
    const cfgTimeout = setTimeout(() => cfgController.abort(), 4500);
    try {
      const cfgResp = await fetch(`${getAuthServiceUrl()}/api/v1/auth/internal/config/phone-verification`, {
        method: 'GET',
        headers: getInternalServiceHeaders(),
        signal: cfgController.signal
      });
      if (cfgResp.ok) {
        const cfgData = await cfgResp.json();
        if (typeof cfgData?.requirePhoneVerification === 'boolean') {
          requirePhoneVerification = cfgData.requirePhoneVerification;
        }
      }
    } catch {} finally {
      clearTimeout(cfgTimeout);
    }
  }
  return requirePhoneVerification;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
function sanitizeWallet(wallet) {
  if (!wallet) return wallet;
  const w = typeof wallet.toObject === 'function' ? wallet.toObject() : { ...wallet };
  const hasPin = Boolean(w.walletPinHash);
  delete w.walletPinHash;
  return { ...w, hasPin };
}

/**
 * Chuẩn hóa, kiểm tra định dạng an toàn và upload ảnh cửa hàng (avatar / ảnh bìa) lên Cloudinary khi khả dụng
 */
async function resolveStoreImageInput(rawValue, { folder = 'foodfast/stores', label = 'Ảnh cửa hàng' } = {}) {
  if (rawValue === undefined) {
    return { provided: false, ok: true, value: undefined };
  }

  const unwrapped =
    typeof rawValue === 'string'
      ? rawValue.trim()
      : rawValue && typeof rawValue === 'object'
      ? String(rawValue.url || rawValue.secure_url || '').trim()
      : null;

  if (unwrapped === null) {
    return { provided: true, ok: false, status: 400, message: `${label} không đúng định dạng đường dẫn hoặc ảnh hợp lệ.` };
  }
  if (!unwrapped) {
    return { provided: true, ok: true, value: '' };
  }

  if (STORE_IMAGE_URL_REGEX.test(unwrapped)) {
    return { provided: true, ok: true, value: unwrapped };
  }

  if (!STORE_IMAGE_BASE64_REGEX.test(unwrapped)) {
    return {
      provided: true,
      ok: false,
      status: 400,
      message: `${label} không hợp lệ. Chỉ chấp nhận ảnh PNG, JPEG, WebP, GIF hoặc đường dẫn http(s)://.`
    };
  }

  if (unwrapped.length > MAX_STORE_IMAGE_BASE64_LENGTH) {
    return {
      provided: true,
      ok: false,
      status: 413,
      message: `Dung lượng ${label.toLowerCase()} vượt quá giới hạn cho phép (tối đa 5MB).`
    };
  }

  if (isCloudinaryConfigured()) {
    try {
      const up = await uploadToCloudinary(unwrapped, { folder, resource_type: 'image' });
      if (up?.secure_url) {
        return { provided: true, ok: true, value: up.secure_url };
      }
    } catch (err) {
      console.warn(`[Store] Upload ${label} lên Cloudinary thất bại, dùng ảnh nén fallback:`, err.message);
    }
  }

  if (unwrapped.length > MAX_STORE_IMAGE_FALLBACK_LENGTH) {
    return {
      provided: true,
      ok: false,
      status: 413,
      message: `Dung lượng ${label.toLowerCase()} quá lớn, vui lòng chọn ảnh nhẹ hơn.`
    };
  }

  return { provided: true, ok: true, value: unwrapped };
}
const {
  ALL_STORE_ROLES,
  MANAGER_ROLES,
  OWNER_ONLY_ROLES,
  getAuthenticatedUserId,
  findStoreByUserAccess,
  requireStoreAccess
} = require('../utils/storeAccess');

function normalizeVietnamPhone(rawPhone) {
  if (!rawPhone || typeof rawPhone !== 'string') {
    return { valid: false, local: '', reason: 'Số điện thoại không được để trống.' };
  }
  let cleaned = rawPhone.replace(/[\s().-]/g, '').trim();
  if (cleaned.startsWith('+84')) {
    cleaned = '0' + cleaned.slice(3);
  } else if (cleaned.startsWith('84') && cleaned.length === 11) {
    cleaned = '0' + cleaned.slice(2);
  }
  if (!/^0(3|5|7|8|9)\d{8}$/.test(cleaned)) {
    return {
      valid: false,
      local: cleaned,
      reason: 'Số điện thoại phải là số di động Việt Nam hợp lệ gồm 10 chữ số (đầu 03, 05, 07, 08 hoặc 09).'
    };
  }
  return { valid: true, local: cleaned, reason: '' };
}

function getAuthServiceUrl() {
  return String(
    process.env.AUTH_SERVICE_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'http://auth-service:3005'
        : 'http://localhost:3005')
  ).replace(/\/+$/, '');
}

function getOrderServiceUrl() {
  return String(
    process.env.ORDER_SERVICE_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'http://order-service:3002'
        : 'http://localhost:3002')
  ).replace(/\/+$/, '');
}

const { getCorrelationHeaders } = require('../utils/correlation');

function getInternalServiceHeaders() {
  const internalKey = String(
    process.env.INTERNAL_SERVICE_SECRET ||
      process.env.INTERNAL_API_SECRET ||
      process.env.JWT_SECRET ||
      (process.env.NODE_ENV === 'test' ? 'internal_test_secret_key' : '')
  ).trim();
  return getCorrelationHeaders({
    'Content-Type': 'application/json',
    ...(internalKey ? { 'x-internal-service-key': internalKey, 'x-internal-secret': internalKey } : {})
  });
}

/**
 * Đồng bộ ngược thông tin cửa hàng (has_store, phone...) sang auth-service qua Internal HTTP API (Zero useDb)
 */
async function syncAuthUserStoreState(userId, patch = {}, { onlySetPhoneIfEmpty = false } = {}) {
  if (!userId || typeof fetch !== 'function') return;
  const uid = String(userId).trim();
  if (!uid) return;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), process.env.NODE_ENV === 'test' ? 2000 : 10000);
  try {
    await fetch(`${getAuthServiceUrl()}/api/v1/auth/internal/users/${encodeURIComponent(uid)}/store-sync`, {
      method: 'POST',
      headers: getInternalServiceHeaders(),
      body: JSON.stringify({ patch, onlySetPhoneIfEmpty }),
      signal: controller.signal
    });
  } catch (syncErr) {
    console.warn('[RestaurantSync] Lỗi đồng bộ user qua auth-service:', syncErr.message);
  } finally {
    clearTimeout(timeoutId);
  }
}

function buildNotification({ type = 'INFO', title, content, meta = {} }) {
  return {
    id: `notif_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    type,
    title,
    content,
    createdAt: new Date(),
    isRead: false,
    meta
  };
}

function normalizeStoreNotifications(notifications = []) {
  return [...(Array.isArray(notifications) ? notifications : [])]
    .map((n) => {
      const obj = n && typeof n.toObject === 'function' ? n.toObject() : { ...n };
      return {
        ...obj,
        id: String(obj.id || obj._id || ''),
        isRead: Boolean(obj.isRead)
      };
    })
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
}

async function applyAutoUnbanIfExpired(store) {
  if (!store) return false;
  if (store.status === 'BANNED' && store.banInfo?.banUntil && new Date() >= new Date(store.banInfo.banUntil)) {
    store.status = 'ACTIVE';
    if (!store.banInfo) store.banInfo = {};
    store.banInfo.isBanned = false;
    store.banInfo.unbannedAt = new Date();
    if (!Array.isArray(store.notifications)) store.notifications = [];
    const notif = buildNotification({
      type: 'UNBAN',
      title: `Thông báo: Hết hạn tạm khóa quán [${store.name}]`,
      content: `Lệnh tạm khóa đối với cửa hàng của bạn đã kết thúc vào lúc ${new Date(store.banInfo.banUntil).toLocaleString('vi-VN')}. Quán đã được tự động kích hoạt mở lại hoạt động bình thường!`
    });
    store.notifications.unshift(notif);
    await store.save();
    await invalidateRestaurantCache(store._id.toString());
    emitStoreUpdate({ store, event: 'store.unbanned', notification: notif, includePublic: true });
    return true;
  }
  return false;
}

// 1. Lấy danh sách tất cả nhà hàng (kèm lọc theo Tỉnh/Thành phố & Cache Redis)
exports.getAllRestaurants = async (req, res) => {
  try {
    const city = (req.query.city || req.query.city_code || '').toLowerCase().trim();
    const isForceRefresh = req.query.refresh === 'true' || req.query.nocache === 'true';
    const CACHE_KEY = city ? `restaurants:city:${city}` : 'restaurants:all';

    // 1.1 Kiểm tra dữ liệu trong Redis Cache trước (Bỏ qua nếu force refresh)
    if (!isForceRefresh) {
      const cachedData = await getCache(CACHE_KEY);
      if (cachedData) {
        console.log(`[restaurantController] ⚡ [Cache Hit] Lấy danh sách ${cachedData.length} quán ăn từ Redis [${CACHE_KEY}]`);
        return res.status(200).json({
          success: true,
          source: 'cache',
          count: cachedData.length,
          city: city || 'all',
          data: cachedData
        });
      }
    }

    // 1.2 Cache Miss / Force Refresh: Truy vấn từ MongoDB Atlas
    console.log(`[restaurantController] 🔍 [${isForceRefresh ? 'Force Refresh' : 'Cache Miss'}] Truy vấn danh sách quán từ MongoDB Atlas (City: ${city || 'all'})...`);
    
    const query = {
      $and: [
        { $or: [{ status: 'ACTIVE' }, { status: { $exists: false } }] }
      ]
    };

    if (city) {
      query.$and.push({
        $or: [
          { city_code: city },
          // Cho các store cũ tạo trước khi có city_code hoặc đăng ký bằng tên thành phố
          ...(city === 'hcm' ? [{ city_code: { $exists: false } }, { city: /Hồ Chí Minh|HCM|Thủ Đức/i }] : []),
          ...(city === 'hn' ? [{ city: /Hà Nội|Ha Noi/i }] : []),
          ...(city === 'dn' ? [{ city: /Đà Nẵng|Da Nang/i }] : [])
        ]
      });
    }

    const restaurants = await Restaurant.find(query).sort({ createdAt: -1 });

    // 1.3 Lưu vào Redis Cache với TTL = 3600 giây (1 tiếng)
    await setCache(CACHE_KEY, restaurants, TTL);

    return res.status(200).json({
      success: true,
      source: 'database',
      count: restaurants.length,
      city: city || 'all',
      data: restaurants
    });
  } catch (error) {
    console.error('[restaurantController] ❌ Lỗi lấy danh sách quán:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi lấy danh sách nhà hàng: ' + error.message
    });
  }
};

// 2. Lấy thông tin chi tiết một nhà hàng và menu theo ID (kèm Cache Redis 'menu:<id>')
exports.getRestaurantById = async (req, res) => {
  try {
    const { id } = req.params;
    const bypassCache = req.query.refresh === 'true';
    const CACHE_KEY = `menu:${id}`;

    // 2.1 Kiểm tra Cache trong Redis (cho phép bỏ qua khi có ?refresh=true)
    const cachedRestaurant = bypassCache ? null : await getCache(CACHE_KEY);
    if (cachedRestaurant) {
      console.log(`[restaurantController] ⚡ [Cache Hit] Lấy chi tiết quán & menu [${id}] từ Redis`);
      return res.status(200).json({
        success: true,
        source: 'cache',
        data: cachedRestaurant
      });
    }

    // 2.2 Cache Miss: Truy vấn từ MongoDB Atlas
    if (!mongoose.isValidObjectId(id)) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy nhà hàng với ID: ${id}`
      });
    }
    console.log(`[restaurantController] 🔍 [Cache Miss] Truy vấn quán [${id}] từ MongoDB Atlas...`);
    const restaurant = await Restaurant.findById(id);

    if (!restaurant) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy nhà hàng với ID: ${id}`
      });
    }

    // 2.3 Lưu vào Redis Cache với TTL = 3600s
    await setCache(CACHE_KEY, restaurant, TTL);

    return res.status(200).json({
      success: true,
      source: 'database',
      data: restaurant
    });
  } catch (error) {
    console.error('[restaurantController] ❌ Lỗi lấy chi tiết quán:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi lấy chi tiết nhà hàng: ' + error.message
    });
  }
};

// 3. Tạo mới nhà hàng kèm thực đơn (menuItems) + Tự động xóa cache (Cache Invalidation)
exports.createRestaurant = async (req, res) => {
  try {
    const { name, address, phone, rating, menuItems, latitude, longitude, prep_time, image, coverImage, status } = req.body;

    if (!name || !address || !phone) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp đầy đủ: name, address, phone'
      });
    }

    const imageCheck = await resolveStoreImageInput(image, { folder: 'foodfast/stores', label: 'Ảnh đại diện quán' });
    if (!imageCheck.ok) {
      return res.status(imageCheck.status).json({ success: false, message: imageCheck.message });
    }
    const coverCheck = await resolveStoreImageInput(coverImage, { folder: 'foodfast/stores', label: 'Ảnh bìa quán' });
    if (!coverCheck.ok) {
      return res.status(coverCheck.status).json({ success: false, message: coverCheck.message });
    }

    const newRestaurant = new Restaurant({
      name,
      address,
      phone,
      rating: rating || 5.0,
      latitude: latitude !== undefined ? Number(latitude) : 10.7769,
      longitude: longitude !== undefined ? Number(longitude) : 106.7009,
      prep_time: prep_time !== undefined ? Number(prep_time) : 15,
      image: imageCheck.provided ? imageCheck.value : '',
      coverImage: coverCheck.provided ? coverCheck.value : '',
      ...(status ? { status } : {}),
      menuItems: menuItems || []
    });

    const savedRestaurant = await newRestaurant.save();

    // Cache Invalidation: Xóa cache danh sách để người dùng thấy quán mới
    await invalidateRestaurantCache(savedRestaurant._id.toString());
    emitStoreUpdate({ store: savedRestaurant, event: 'store.created', includePublic: true });

    return res.status(201).json({
      success: true,
      message: 'Tạo nhà hàng thành công! Đã tự động cập nhật cache.',
      data: savedRestaurant
    });
  } catch (error) {
    console.error('[restaurantController] ❌ Lỗi tạo nhà hàng:', error.message);
    return res.status(400).json({
      success: false,
      message: 'Không thể tạo nhà hàng: ' + error.message
    });
  }
};

// 4. Cập nhật thông tin quán ăn / menu (PUT) + Tự động xóa cache (ADMIN only, chặn mass assignment)
exports.updateRestaurant = async (req, res) => {
  try {
    const { id } = req.params;
    const rawBody = req.body && typeof req.body === 'object' ? { ...req.body } : {};
    delete rawBody.wallet;
    delete rawBody.walletTransactions;
    delete rawBody.payouts;
    delete rawBody.staff;
    delete rawBody.ownerId;
    delete rawBody.commissionRate;

    if (rawBody.image !== undefined) {
      const imageCheck = await resolveStoreImageInput(rawBody.image, { folder: 'foodfast/stores', label: 'Ảnh đại diện quán' });
      if (!imageCheck.ok) {
        return res.status(imageCheck.status).json({ success: false, message: imageCheck.message });
      }
      rawBody.image = imageCheck.value;
    }
    if (rawBody.coverImage !== undefined) {
      const coverCheck = await resolveStoreImageInput(rawBody.coverImage, { folder: 'foodfast/stores', label: 'Ảnh bìa quán' });
      if (!coverCheck.ok) {
        return res.status(coverCheck.status).json({ success: false, message: coverCheck.message });
      }
      rawBody.coverImage = coverCheck.value;
    }

    const updatedRestaurant = await Restaurant.findByIdAndUpdate(id, rawBody, { new: true });
    if (!updatedRestaurant) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy nhà hàng với ID: ${id}`
      });
    }

    // Cache Invalidation: Xóa cả cache danh sách, trạng thái quán và cache menu của quán này
    if (updatedRestaurant.ownerId) {
      await deleteCache(`store_status:${updatedRestaurant.ownerId}`);
    }
    await invalidateRestaurantCache(id);
    emitStoreUpdate({ store: updatedRestaurant, event: 'store.updated', includePublic: true });

    const storeObj = typeof updatedRestaurant.toObject === 'function' ? updatedRestaurant.toObject() : { ...updatedRestaurant };
    if (storeObj.wallet) {
      storeObj.wallet = sanitizeWallet(storeObj.wallet);
    }

    return res.status(200).json({
      success: true,
      message: 'Cập nhật nhà hàng thành công! Đã invalidate cache Redis.',
      data: storeObj
    });
  } catch (error) {
    console.error('[restaurantController] ❌ Lỗi cập nhật quán:', error.message);
    return res.status(400).json({
      success: false,
      message: 'Không thể cập nhật nhà hàng: ' + error.message
    });
  }
};

// =============================================================================
// CỬA HÀNG CỦA TÔI (MY STORE & SELLER ONBOARDING)
// =============================================================================

// 5. Kiểm tra trạng thái cửa hàng của người dùng hiện tại (kèm Redis Cache siêu tốc)
exports.getStoreStatus = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Chưa xác thực người dùng.' });
    }

    const cacheKey = `store_status:${userId}`;
    const cached = await getCache(cacheKey);
    if (cached) {
      return res.status(200).json(cached);
    }

    // Chỉ chọn các trường cần thiết, bỏ qua mảng menuItems và giao dịch nặng (Chỉ quản lý theo role Chủ quán)
    const store = await Restaurant.findOne({ ownerId: userId })
      .select('_id status name ownerId phone city image')
      .lean();

    const userRoleInStore = 'OWNER';

    if (!store) {
      const notFoundData = {
        success: true,
        has_store: false,
        store_status: 'NOT_REGISTERED',
        store_id: null,
        store: null
      };
      await setCache(cacheKey, notFoundData, 120);
      return res.status(200).json(notFoundData);
    }

    const responseData = {
      success: true,
      has_store: true,
      store_status: store.status,
      store_id: store._id.toString(),
      user_role_in_store: userRoleInStore,
      store
    };
    await setCache(cacheKey, responseData, 300);
    return res.status(200).json(responseData);
  } catch (error) {
    console.error('[restaurantController] ❌ Lỗi kiểm tra trạng thái quán:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi kiểm tra trạng thái cửa hàng: ' + error.message
    });
  }
};

// 6. Đăng ký cửa hàng người bán mới (FoodFast Onboarding Process)
exports.registerStore = async (req, res) => {
  try {
    const userId = req.user.userId;
    const userRole = req.user.role;

    // Quản trị viên (ADMIN) không cần mở cửa hàng, chuyên tâm quản trị hệ thống
    if (userRole === 'ADMIN') {
      return res.status(403).json({
        success: false,
        message: 'Tài khoản Quản trị viên (ADMIN) không được phép mở cửa hàng. Vui lòng chuyên tâm quản lý hệ thống.'
      });
    }

    // Kiểm tra xem người dùng đã từng đăng ký store chưa
    const existingStore = await Restaurant.findOne({ ownerId: userId });
    if (existingStore) {
      return res.status(400).json({
        success: false,
        message: 'Bạn đã gửi hồ sơ đăng ký cửa hàng trước đó. Trạng thái hiện tại: ' + existingStore.status,
        store: existingStore
      });
    }

    const {
      name,
      brandName,
      specialtyDish,
      areaStreet,
      city,
      district,
      ward,
      streetAddress,
      phone,
      address,
      merchantType,
      representativeName,
      repEmail,
      repPhone,
      repAltPhone,
      citizenId,
      citizenIdDate,
      citizenIdPlace,
      citizenIdFront,
      citizenIdBack,
      householdName,
      householdTaxCode,
      householdBusinessLicense,
      companyName,
      companyTaxCode,
      companyBusinessLicense,
      powerOfAttorney,
      isLegalRepresentative,
      businessLicenseImage,
      taxCode,
      taxImage,
      relatedDocuments,
      bankName,
      bankAccountNumber,
      bankAccountHolder,
      bankBranch,
      operatingHours,
      serviceTypes,
      cuisineTypes,
      featuredDishes,
      parkingFee,
      menuImages,
      image,
      coverImage,
      latitude,
      longitude,
      prep_time,
      storePhoneProofToken
    } = req.body;

    // Xác thực bằng chứng SĐT SMS nếu quán gửi storePhoneProofToken từ auth-service
    let verifiedStorePhone = '';
    let isStorePhoneVerified = false;
    if (storePhoneProofToken) {
      try {
        const decodedProof = jwt.verify(storePhoneProofToken, JWT_SECRET);
        if (
          decodedProof &&
          decodedProof.type === 'STORE_PHONE_PROOF' &&
          String(decodedProof.userId) === String(userId)
        ) {
          verifiedStorePhone = decodedProof.phone || '';
          isStorePhoneVerified = true;
        }
      } catch (proofErr) {
        return res.status(400).json({
          success: false,
          message: 'Mã xác thực số điện thoại quán đã hết hạn hoặc không hợp lệ. Vui lòng xác thực SMS lại.'
        });
      }
    } else if (req.user?.phoneVerified && req.user?.phone) {
      const requestedPhone = String(phone || repPhone || '').replace(/[\s().-]/g, '').replace(/^\+84/, '0');
      const userVerifiedPhone = String(req.user.phone).replace(/[\s().-]/g, '').replace(/^\+84/, '0');
      if (!requestedPhone || requestedPhone === userVerifiedPhone) {
        verifiedStorePhone = userVerifiedPhone;
        isStorePhoneVerified = true;
      }
    }

    const requirePhoneVerification = await checkStorePhoneVerificationRequirement();

    if (!isStorePhoneVerified && requirePhoneVerification) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng xác thực số điện thoại liên hệ của quán qua mã OTP SMS trước khi gửi hồ sơ.'
      });
    }

    // Tạo tên quán đầy đủ theo format chuẩn FoodFast
    let fullStoreName = name;
    if (!fullStoreName && brandName) {
      const parts = [brandName, specialtyDish, areaStreet].filter(Boolean);
      fullStoreName = parts.join(' - ');
    }
    if (!fullStoreName) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp tên cửa hàng / quán ăn.'
      });
    }

    // Tạo địa chỉ đầy đủ
    let fullAddress = address;
    if (!fullAddress && (streetAddress || district || city)) {
      const addrParts = [streetAddress, ward, district, city].filter(Boolean);
      fullAddress = addrParts.join(', ');
    }
    if (!fullAddress) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp địa chỉ cửa hàng.'
      });
    }

    const normalizedCitizenIdPlace = String(citizenIdPlace || '').trim();
    if (!normalizedCitizenIdPlace) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng nhập nơi cấp CMND / CCCD / Hộ chiếu.'
      });
    }

    const newStore = new Restaurant({
      ownerId: userId,
      name: fullStoreName,
      brandName: brandName || fullStoreName,
      specialtyDish: specialtyDish || '',
      areaStreet: areaStreet || '',
      city: city || req.body.city_name || 'TP. Hồ Chí Minh',
      city_code: (req.body.city_code || req.body.cityCode || 'hcm').toLowerCase().trim(),
      city_name: req.body.city_name || req.body.cityName || city || 'TP. Hồ Chí Minh',
      district: district || '',
      ward: ward || '',
      streetAddress: streetAddress || '',
      address_detail: req.body.address_detail || streetAddress || '',
      address: fullAddress,
      phone: verifiedStorePhone || phone || repPhone || '',
      phoneVerified: isStorePhoneVerified,
      status: 'PENDING',
      image: image || citizenIdFront || 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?auto=format&fit=crop&w=800&q=80',
      coverImage: coverImage || 'https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=1200&q=80',
      merchantType: merchantType || 'INDIVIDUAL',
      representativeName: representativeName || req.user.name || '',
      repEmail: repEmail || req.user.email || '',
      repPhone: repPhone || phone || '',
      repAltPhone: repAltPhone || '',
      citizenId: citizenId || '',
      citizenIdDate: citizenIdDate || '',
      citizenIdPlace: normalizedCitizenIdPlace,
      citizenIdFront: citizenIdFront || '',
      citizenIdBack: citizenIdBack || '',
      householdName: householdName || '',
      householdTaxCode: householdTaxCode || '',
      householdBusinessLicense: householdBusinessLicense || '',
      companyName: companyName || '',
      companyTaxCode: companyTaxCode || '',
      companyBusinessLicense: companyBusinessLicense || '',
      powerOfAttorney: powerOfAttorney || '',
      isLegalRepresentative: isLegalRepresentative !== false,
      businessLicenseImage: businessLicenseImage || '',
      taxCode: taxCode || '',
      taxImage: taxImage || '',
      relatedDocuments: relatedDocuments || [],
      bankName: bankName || '',
      bankAccountNumber: bankAccountNumber || '',
      bankAccountHolder: bankAccountHolder || representativeName || req.user.name || '',
      bankBranch: bankBranch || '',
      operatingHours: operatingHours || undefined,
      serviceTypes: serviceTypes || ['Quán ăn'],
      cuisineTypes: (() => {
        const list = Array.isArray(cuisineTypes)
          ? cuisineTypes.map((c) => String(c).trim()).filter(Boolean)
          : typeof cuisineTypes === 'string'
          ? cuisineTypes.split(',').map((c) => c.trim()).filter(Boolean)
          : [];
        return list.length > 0 ? list : ['Món Việt'];
      })(),
      featuredDishes: featuredDishes || [],
      parkingFee: parkingFee || 'Miễn phí',
      menuImages: menuImages || [],
      growthPackage: 'FREE',
      packagePrice: 0,
      paymentStatus: 'FREE',
      latitude: latitude !== undefined ? Number(latitude) : 10.7769,
      longitude: longitude !== undefined ? Number(longitude) : 106.7009,
      prep_time: prep_time !== undefined ? Number(prep_time) : 15,
      rating: 0,
      completed_orders: 0,
      review_count: 0,
      categories: [
        { id: 'cat_main', name: 'Món chính', order: 1 },
        { id: 'cat_drink', name: 'Đồ uống & Trà sữa', order: 2 },
        { id: 'cat_snack', name: 'Đồ ăn vặt', order: 3 }
      ],
      wallet: {
        availableBalance: 0,
        pendingBalance: 0,
        walletPinHash: '',
        failedPinAttempts: 0,
        pinLockedUntil: null,
        bankAccount: {
          bankName: bankName || '',
          accountNumber: bankAccountNumber || '',
          accountHolder: bankAccountHolder || representativeName || req.user.name || '',
          branch: bankBranch || ''
        }
      },
      walletTransactions: [],
      payouts: []
    });

    const savedStore = await newStore.save();
    await syncAuthUserStoreState(
      userId,
      {
        has_store: true,
        ...(savedStore.phone ? { phone: savedStore.phone } : {})
      },
      { onlySetPhoneIfEmpty: true }
    );
    await deleteCache(`store_status:${userId}`);
    await invalidateRestaurantCache(savedStore._id.toString());
    emitStoreUpdate({ store: savedStore, event: 'store.registered', includePublic: false });

    return res.status(201).json({
      success: true,
      message: 'Gửi hồ sơ đăng ký quán thành công! Hồ sơ đang được Quản trị viên xét duyệt.',
      data: savedStore
    });
  } catch (error) {
    console.error('[restaurantController] ❌ Lỗi đăng ký cửa hàng:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi đăng ký cửa hàng: ' + error.message
    });
  }
};

// 7. Lấy thông tin quán của người dùng hiện tại (Chỉ theo vai trò Chủ quán OWNER)
exports.getMyStore = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const store = await Restaurant.findOne({ ownerId: userId });
    const userRoleInStore = 'OWNER';

    if (!store) {
      return res.status(404).json({
        success: false,
        message: 'Bạn chưa có cửa hàng nào.'
      });
    }

    // Tự động kiểm tra hết hạn lệnh khóa quán
    await applyAutoUnbanIfExpired(store);

    // Tự động khởi tạo danh mục mặc định nếu quán chưa có danh mục
    if (!store.categories || store.categories.length === 0) {
      store.categories = [
        { id: 'cat_main', name: 'Món chính', order: 1 },
        { id: 'cat_drink', name: 'Đồ uống & Trà sữa', order: 2 },
        { id: 'cat_snack', name: 'Đồ ăn vặt', order: 3 }
      ];
      try {
        await store.save();
      } catch (saveErr) {
        console.warn('[getMyStore] Auto-saving default categories failed:', saveErr.message);
      }
    }

    const storeObj = typeof store.toObject === 'function' ? store.toObject() : { ...store };
    if (storeObj.wallet) {
      storeObj.wallet = sanitizeWallet(storeObj.wallet);
    }

    return res.status(200).json({
      success: true,
      data: storeObj,
      userRoleInStore,
      isOwner: userRoleInStore === 'OWNER'
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy thông tin quán: ' + error.message });
  }
};

// 8. Cập nhật thông tin quán của người dùng hiện tại (Tên, SĐT xác minh lại, Vị trí, Mặt bằng, ETA...)
exports.updateMyStore = async (req, res) => {
  try {
    const access = await requireStoreAccess(req, res, MANAGER_ROLES);
    if (!access) return;
    const { store, userId } = access;

    if (store.status === 'BANNED' || store.status === 'LOCKED') {
      return res.status(403).json({
        success: false,
        message: 'Cửa hàng đang bị tạm khóa nên không thể chỉnh sửa thông tin hiển thị.'
      });
    }

    const nextPayload = { ...(req.body && typeof req.body === 'object' ? req.body : {}) };
    const oldCityCode = String(store.city_code || 'hcm').toLowerCase().trim();
    const changedFields = [];
    const changedLabels = new Set();

    const markChanged = (field, label) => {
      if (!changedFields.includes(field)) changedFields.push(field);
      if (label) changedLabels.add(label);
    };

    if (nextPayload.image !== undefined) {
      const imageCheck = await resolveStoreImageInput(nextPayload.image, { folder: 'foodfast/stores', label: 'Ảnh đại diện quán' });
      if (!imageCheck.ok) {
        return res.status(imageCheck.status).json({ success: false, message: imageCheck.message });
      }
      if (imageCheck.value !== store.image) {
        store.image = imageCheck.value;
        markChanged('image', 'Ảnh đại diện quán');
      }
    }
    if (nextPayload.coverImage !== undefined) {
      const coverCheck = await resolveStoreImageInput(nextPayload.coverImage, { folder: 'foodfast/stores', label: 'Ảnh bìa quán' });
      if (!coverCheck.ok) {
        return res.status(coverCheck.status).json({ success: false, message: coverCheck.message });
      }
      if (coverCheck.value !== store.coverImage) {
        store.coverImage = coverCheck.value;
        markChanged('coverImage', 'Ảnh bìa & mặt bằng quán');
      }
    }

    // 8.1 Tên quán & nhận diện hiển thị
    if (nextPayload.name !== undefined) {
      const cleanName = String(nextPayload.name || '').trim();
      if (cleanName.length < 2 || cleanName.length > 120) {
        return res.status(400).json({
          success: false,
          message: 'Tên quán hiển thị phải có từ 2 đến 120 ký tự.'
        });
      }
      if (cleanName !== store.name) {
        store.name = cleanName;
        markChanged('name', 'Tên quán');
      }
    }
    if (nextPayload.brandName !== undefined) {
      const val = String(nextPayload.brandName || '').trim().slice(0, 80);
      if (val !== (store.brandName || '')) {
        store.brandName = val;
        markChanged('brandName', 'Tên quán');
      }
    }
    if (nextPayload.specialtyDish !== undefined) {
      const val = String(nextPayload.specialtyDish || '').trim().slice(0, 80);
      if (val !== (store.specialtyDish || '')) {
        store.specialtyDish = val;
        markChanged('specialtyDish', 'Món đặc trưng');
      }
    }
    if (nextPayload.areaStreet !== undefined) {
      const val = String(nextPayload.areaStreet || '').trim().slice(0, 80);
      if (val !== (store.areaStreet || '')) {
        store.areaStreet = val;
        markChanged('areaStreet', 'Khu vực hiển thị');
      }
    }
    if (nextPayload.description !== undefined) {
      const val = String(nextPayload.description || '').trim().slice(0, 500);
      if (val !== (store.description || '')) {
        store.description = val;
        markChanged('description', 'Giới thiệu quán');
      }
    }

    // 8.2 Số điện thoại hotline quán (bắt buộc xác minh lại khi thay đổi số mới)
    if (nextPayload.phone !== undefined) {
      const normPhone = normalizeVietnamPhone(String(nextPayload.phone || ''));
      if (!normPhone.valid) {
        return res.status(400).json({ success: false, message: normPhone.reason });
      }
      const oldNorm = normalizeVietnamPhone(String(store.phone || '')).local || String(store.phone || '').trim();
      const isPhoneChanged = normPhone.local !== oldNorm;

      if (isPhoneChanged) {
        const dupStore = await Restaurant.findOne({
          _id: { $ne: store._id },
          ownerId: { $ne: store.ownerId },
          phone: normPhone.local,
          phoneVerified: true
        });
        if (
          dupStore &&
          String(dupStore._id) !== String(store._id) &&
          String(dupStore.ownerId || '') !== String(store.ownerId || '')
        ) {
          return res.status(409).json({
            success: false,
            message: `Số điện thoại ${normPhone.local} đã được liên kết với một cửa hàng khác trên hệ thống.`
          });
        }
      }

      if (nextPayload.storePhoneProofToken) {
        let decodedProof = null;
        try {
          decodedProof = jwt.verify(String(nextPayload.storePhoneProofToken), JWT_SECRET);
        } catch {
          return res.status(400).json({
            success: false,
            message: 'Mã xác thực số điện thoại quán đã hết hạn hoặc không hợp lệ. Vui lòng xác thực SMS lại.'
          });
        }
        const proofPhoneNorm = normalizeVietnamPhone(String(decodedProof?.phone || '')).local;
        if (
          !decodedProof ||
          decodedProof.type !== 'STORE_PHONE_PROOF' ||
          String(decodedProof.userId) !== String(userId) ||
          proofPhoneNorm !== normPhone.local
        ) {
          return res.status(400).json({
            success: false,
            message: 'Mã xác thực số điện thoại không khớp với tài khoản hoặc số điện thoại mới.'
          });
        }
        store.phoneVerified = true;
      } else if (isPhoneChanged) {
        const requirePhoneVerification = await checkStorePhoneVerificationRequirement();
        if (requirePhoneVerification) {
          return res.status(400).json({
            success: false,
            message: 'Số điện thoại quán đã thay đổi — vui lòng xác thực lại OTP trước khi lưu.'
          });
        }
        store.phoneVerified = false;
      }

      if (isPhoneChanged) {
        store.phone = normPhone.local;
        const oldRepNorm = normalizeVietnamPhone(String(store.repPhone || '')).local;
        if (nextPayload.syncRepPhone === true || !store.repPhone || oldRepNorm === oldNorm) {
          store.repPhone = normPhone.local;
        }
        markChanged('phone', 'Số điện thoại liên hệ');
      } else if (nextPayload.storePhoneProofToken) {
        markChanged('phoneVerified', 'Xác thực số điện thoại');
      }
    }

    if (nextPayload.repAltPhone !== undefined) {
      const rawAlt = String(nextPayload.repAltPhone || '').trim();
      if (!rawAlt) {
        if (store.repAltPhone) {
          store.repAltPhone = '';
          markChanged('repAltPhone', 'Số điện thoại dự phòng');
        }
      } else {
        const normAlt = normalizeVietnamPhone(rawAlt);
        if (!normAlt.valid) {
          return res.status(400).json({
            success: false,
            message: `Số điện thoại dự phòng không hợp lệ: ${normAlt.reason}`
          });
        }
        if (normAlt.local !== (store.repAltPhone || '')) {
          store.repAltPhone = normAlt.local;
          markChanged('repAltPhone', 'Số điện thoại dự phòng');
        }
      }
    }

    if (nextPayload.repEmail !== undefined) {
      const cleanEmail = String(nextPayload.repEmail || '').trim().toLowerCase();
      if (cleanEmail && !STORE_EMAIL_REGEX.test(cleanEmail)) {
        return res.status(400).json({
          success: false,
          message: 'Email liên hệ quán không đúng định dạng.'
        });
      }
      if (cleanEmail !== String(store.repEmail || '').toLowerCase()) {
        store.repEmail = cleanEmail;
        markChanged('repEmail', 'Email liên hệ');
      }
    }

    // 8.3 Vị trí, địa chỉ & tọa độ bản đồ (ảnh hưởng OSRM + bộ lọc Thành phố/Quận)
    if (nextPayload.city_code !== undefined || nextPayload.cityCode !== undefined) {
      const nextCityCode = String(nextPayload.city_code ?? nextPayload.cityCode ?? '').toLowerCase().trim();
      if (nextCityCode && nextCityCode !== (store.city_code || '')) {
        store.city_code = nextCityCode;
        markChanged('city_code', 'Vị trí & Địa chỉ');
      }
    }
    if (nextPayload.city_name !== undefined || nextPayload.city !== undefined) {
      const nextCityName = String(nextPayload.city_name ?? nextPayload.city ?? '').trim().slice(0, 80);
      if (nextCityName) {
        if (nextCityName !== (store.city || '') || nextCityName !== (store.city_name || '')) {
          store.city = nextCityName;
          store.city_name = nextCityName;
          markChanged('city', 'Vị trí & Địa chỉ');
        }
      }
    }
    if (nextPayload.district !== undefined) {
      const val = String(nextPayload.district || '').trim().slice(0, 80);
      if (val !== (store.district || '')) {
        store.district = val;
        markChanged('district', 'Vị trí & Địa chỉ');
      }
    }
    if (nextPayload.ward !== undefined) {
      const val = String(nextPayload.ward || '').trim().slice(0, 80);
      if (val !== (store.ward || '')) {
        store.ward = val;
        markChanged('ward', 'Vị trí & Địa chỉ');
      }
    }
    if (nextPayload.streetAddress !== undefined) {
      const val = String(nextPayload.streetAddress || '').trim().slice(0, 150);
      if (val !== (store.streetAddress || '')) {
        store.streetAddress = val;
        store.address_detail = val;
        markChanged('streetAddress', 'Vị trí & Địa chỉ');
      }
    } else if (nextPayload.address_detail !== undefined) {
      const val = String(nextPayload.address_detail || '').trim().slice(0, 150);
      if (val !== (store.address_detail || '')) {
        store.address_detail = val;
        markChanged('address_detail', 'Vị trí & Địa chỉ');
      }
    }
    if (nextPayload.address !== undefined) {
      const cleanAddress = String(nextPayload.address || '').trim().slice(0, 260);
      if (cleanAddress.length < 4) {
        return res.status(400).json({
          success: false,
          message: 'Địa chỉ hiển thị của quán phải có ít nhất 4 ký tự.'
        });
      }
      if (cleanAddress !== store.address) {
        store.address = cleanAddress;
        markChanged('address', 'Vị trí & Địa chỉ');
      }
    }
    if (nextPayload.latitude !== undefined) {
      const lat = Number(nextPayload.latitude);
      if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
        return res.status(400).json({ success: false, message: 'Vĩ độ (latitude) không hợp lệ.' });
      }
      if (lat !== store.latitude) {
        store.latitude = lat;
        markChanged('latitude', 'Tọa độ bản đồ');
      }
    }
    if (nextPayload.longitude !== undefined) {
      const lng = Number(nextPayload.longitude);
      if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
        return res.status(400).json({ success: false, message: 'Kinh độ (longitude) không hợp lệ.' });
      }
      if (lng !== store.longitude) {
        store.longitude = lng;
        markChanged('longitude', 'Tọa độ bản đồ');
      }
    }

    // 8.4 Mặt bằng kinh doanh & tiện ích nhận hàng
    if (nextPayload.premisesType !== undefined) {
      const pType = String(nextPayload.premisesType || '').trim().toUpperCase();
      if (!ALLOWED_PREMISES_TYPES.has(pType)) {
        return res.status(400).json({
          success: false,
          message: 'Loại mặt bằng kinh doanh không hợp lệ.'
        });
      }
      if (pType !== (store.premisesType || 'STOREFRONT')) {
        store.premisesType = pType;
        markChanged('premisesType', 'Mặt bằng kinh doanh');
      }
    }
    if (nextPayload.pickupNote !== undefined) {
      const val = String(nextPayload.pickupNote || '').trim().slice(0, 250);
      if (val !== (store.pickupNote || '')) {
        store.pickupNote = val;
        markChanged('pickupNote', 'Chỉ dẫn mặt bằng / nhận đơn');
      }
    }
    if (nextPayload.parkingFee !== undefined) {
      const val = String(nextPayload.parkingFee || '').trim().slice(0, 60) || 'Miễn phí';
      if (val !== (store.parkingFee || '')) {
        store.parkingFee = val;
        markChanged('parkingFee', 'Phí gửi xe');
      }
    }

    // 8.5 Thời gian chuẩn bị & Biên độ giao hàng dự kiến + Đơn tối thiểu
    if (nextPayload.prep_time !== undefined) {
      const prep = Math.round(Number(nextPayload.prep_time));
      if (!Number.isFinite(prep) || prep < 5 || prep > 90) {
        return res.status(400).json({
          success: false,
          message: 'Thời gian chuẩn bị món (prep_time) phải từ 5 đến 90 phút.'
        });
      }
      if (prep !== store.prep_time) {
        store.prep_time = prep;
        markChanged('prep_time', 'Thời gian chuẩn bị & giao dự kiến');
      }
    }
    if (nextPayload.delivery_time_buffer !== undefined) {
      const buf = Math.round(Number(nextPayload.delivery_time_buffer));
      if (!Number.isFinite(buf) || buf < 5 || buf > 30) {
        return res.status(400).json({
          success: false,
          message: 'Biên độ giao hàng dự kiến phải từ 5 đến 30 phút.'
        });
      }
      if (buf !== (store.delivery_time_buffer ?? 10)) {
        store.delivery_time_buffer = buf;
        markChanged('delivery_time_buffer', 'Thời gian chuẩn bị & giao dự kiến');
      }
    }
    if (nextPayload.min_order_value !== undefined) {
      const minOrd = Math.round(Number(nextPayload.min_order_value));
      if (!Number.isFinite(minOrd) || minOrd < 0 || minOrd > 5000000) {
        return res.status(400).json({
          success: false,
          message: 'Giá trị đơn tối thiểu không hợp lệ (từ 0đ đến 5.000.000đ).'
        });
      }
      if (minOrd !== (store.min_order_value ?? 20000)) {
        store.min_order_value = minOrd;
        markChanged('min_order_value', 'Đơn hàng tối thiểu');
      }
    }

    // 8.6 Thẻ phân loại hiển thị & Giờ hoạt động
    if (nextPayload.cuisineTypes !== undefined) {
      const tags = normalizeStringTagList(nextPayload.cuisineTypes, 15, 40);
      if (tags.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Vui lòng chọn hoặc nhập ít nhất 1 loại ẩm thực.'
        });
      }
      store.cuisineTypes = tags;
      markChanged('cuisineTypes', 'Danh mục ẩm thực');
    }
    if (nextPayload.serviceTypes !== undefined) {
      const tags = normalizeStringTagList(nextPayload.serviceTypes, 10, 40);
      store.serviceTypes = tags.length > 0 ? tags : ['Quán ăn'];
      markChanged('serviceTypes', 'Loại hình dịch vụ');
    }
    if (nextPayload.featuredDishes !== undefined) {
      store.featuredDishes = normalizeStringTagList(nextPayload.featuredDishes, 10, 40);
      markChanged('featuredDishes', 'Món đặc trưng');
    }
    if (nextPayload.operatingHours !== undefined && nextPayload.operatingHours && typeof nextPayload.operatingHours === 'object') {
      store.operatingHours = nextPayload.operatingHours;
      markChanged('operatingHours', 'Giờ mở cửa');
    }

    if (changedLabels.size > 0) {
      const existingLogs = Array.isArray(store.profileChangeLogs) ? store.profileChangeLogs : [];
      const newLog = {
        changedAt: new Date(),
        changedBy: String(req.user?.name || req.user?.email || userId),
        fields: changedFields,
        summary: `Cập nhật ${Array.from(changedLabels).join(', ')}`
      };
      store.profileChangeLogs = [newLog, ...existingLogs].slice(0, 20);
    }

    await store.save();
    const updated = store;
    const newCityCode = String(updated.city_code || '').toLowerCase().trim();
    if (updated.ownerId) {
      await deleteCache(`store_status:${updated.ownerId}`);
    }
    if (newCityCode && oldCityCode && newCityCode !== oldCityCode) {
      await deleteCache(`restaurants:city:${oldCityCode}`, `restaurants:city:${newCityCode}`);
    }
    await invalidateRestaurantCache(updated._id.toString());
    emitStoreUpdate({
      store: updated,
      event: 'store.updated',
      includePublic: true,
      extra: { changedFields }
    });

    const storeObj = typeof updated.toObject === 'function' ? updated.toObject() : { ...updated };
    if (storeObj.wallet) {
      storeObj.wallet = sanitizeWallet(storeObj.wallet);
    }

    return res.status(200).json({
      success: true,
      message:
        changedLabels.size > 0
          ? `Đã cập nhật: ${Array.from(changedLabels).join(', ')}!`
          : 'Không có thay đổi mới nào cần cập nhật.',
      changedFields,
      data: storeObj
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi cập nhật quán: ' + error.message });
  }
};

// 9. Thêm món ăn vào thực đơn quán của tôi (kèm cấu hình kích cỡ & tùy chọn do quán thiết lập)
exports.addMenuItem = async (req, res) => {
  try {
    const access = await requireStoreAccess(req, res, MANAGER_ROLES);
    if (!access) return;
    const { store } = access;

    const { name, price, description, image, customization, categoryId, sellingHours, linkedToppingGroupIds } = req.body;
    if (!name || price === undefined) {
      return res.status(400).json({ success: false, message: 'Tên món và giá món không được để trống.' });
    }

    const formattedCustomization = customization || {
      hasCustomization: false,
      sizes: [],
      optionGroups: [],
      toppings: [],
      allowNotes: true,
      notePlaceholder: 'Ghi chú cho quán (không hành, ít cay...)'
    };

    let finalDishImage = (typeof image === 'string' ? image : (image?.url || image?.secure_url)) || '';
    if (finalDishImage && typeof finalDishImage === 'string' && finalDishImage.startsWith('data:image/')) {
      try {
        const up = await uploadToCloudinary(finalDishImage, { folder: 'foodfast/dishes' });
        finalDishImage = up.secure_url;
      } catch (err) {
        console.warn('[Menu] Upload dish image to Cloudinary failed:', err.message);
      }
    }

    store.menuItems.push({
      name,
      price: Number(price),
      description: description || '',
      image: finalDishImage,
      isAvailable: true,
      categoryId: categoryId || '',
      sellingHours: sellingHours || { isAllDay: true, customDays: [], shifts: [] },
      linkedToppingGroupIds: linkedToppingGroupIds || [],
      customization: formattedCustomization
    });

    await store.save();
    await invalidateRestaurantCache(store._id.toString());
    emitStoreUpdate({ store, event: 'store.menu_updated', includePublic: true });

    return res.status(201).json({
      success: true,
      message: 'Thêm món mới thành công!',
      data: store.menuItems
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi thêm món: ' + error.message });
  }
};

// 10. Sửa món ăn trong thực đơn quán (cập nhật thông tin, kích cỡ, topping do quán quy định)
exports.updateMenuItem = async (req, res) => {
  try {
    const { itemId } = req.params;
    const access = await requireStoreAccess(req, res, MANAGER_ROLES);
    if (!access) return;
    const { store } = access;

    const item = store.menuItems.id(itemId);
    if (!item) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy món ăn.' });
    }

    const { name, price, description, image, isAvailable, customization, categoryId, sellingHours, linkedToppingGroupIds } = req.body;
    if (name) item.name = name;
    if (price !== undefined) item.price = Number(price);
    if (description !== undefined) item.description = description;
    if (image !== undefined) {
      let finalDishImage = (typeof image === 'string' ? image : (image?.url || image?.secure_url)) || '';
      if (finalDishImage && typeof finalDishImage === 'string' && finalDishImage.startsWith('data:image/')) {
        try {
          const up = await uploadToCloudinary(finalDishImage, { folder: 'foodfast/dishes' });
          finalDishImage = up.secure_url;
        } catch (err) {
          console.warn('[Menu] Upload dish image to Cloudinary failed:', err.message);
        }
      }
      item.image = finalDishImage;
    }
    if (isAvailable !== undefined) item.isAvailable = isAvailable;
    if (customization !== undefined) item.customization = customization;
    if (categoryId !== undefined) item.categoryId = categoryId;
    if (sellingHours !== undefined) item.sellingHours = sellingHours;
    if (linkedToppingGroupIds !== undefined) item.linkedToppingGroupIds = linkedToppingGroupIds;

    await store.save();
    await invalidateRestaurantCache(store._id.toString());
    emitStoreUpdate({ store, event: 'store.menu_updated', includePublic: true });

    return res.status(200).json({
      success: true,
      message: 'Cập nhật món ăn thành công!',
      data: item
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi sửa món: ' + error.message });
  }
};

// 11. Xóa món ăn khỏi thực đơn quán
exports.deleteMenuItem = async (req, res) => {
  try {
    const { itemId } = req.params;
    const access = await requireStoreAccess(req, res, MANAGER_ROLES);
    if (!access) return;
    const { store } = access;

    store.menuItems.pull({ _id: itemId });
    await store.save();
    await invalidateRestaurantCache(store._id.toString());
    emitStoreUpdate({ store, event: 'store.menu_updated', includePublic: true });

    return res.status(200).json({
      success: true,
      message: 'Đã xóa món ăn khỏi thực đơn!'
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa món: ' + error.message });
  }
};

// =============================================================================
// QUẢN TRỊ VIÊN - QUẢN LÝ QUÁN & PHÊ DUYỆT (ADMIN STORE MANAGEMENT)
// =============================================================================

// 12. Admin lấy danh sách quán: phân trang, tìm kiếm, lọc theo status, sắp xếp
// Tự động dọn quán mồ côi (có ownerId nhưng user trong auth_db đã bị xóa) & đính kèm ownerInfo
exports.adminGetRestaurants = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.max(1, parseInt(req.query.limit) || 10);
    const skip = (page - 1) * limit;

    const { search, status, sortBy = 'createdAt', sortOrder = 'desc' } = req.query;

    const query = {};
    if (typeof search === 'string' && search.trim()) {
      const safeSearch = escapeRegex(search.trim().slice(0, 100));
      query.$or = [
        { name: { $regex: safeSearch, $options: 'i' } },
        { address: { $regex: safeSearch, $options: 'i' } },
        { phone: { $regex: safeSearch, $options: 'i' } },
        { representativeName: { $regex: safeSearch, $options: 'i' } },
        { repEmail: { $regex: safeSearch, $options: 'i' } }
      ];
    }
    if (typeof status === 'string' && status && status !== 'ALL') {
      query.status = status;
    }

    const safeSortBy = ALLOWED_STORE_SORT_FIELDS.has(sortBy) ? sortBy : 'createdAt';
    const sort = {};
    sort[safeSortBy] = sortOrder === 'asc' ? 1 : -1;

    // Đồng bộ dọn dẹp quán mồ côi & gắn thông tin chủ quán qua Internal API auth-service (Zero useDb)
    const ownerInfoMap = new Map();
    if (process.env.NODE_ENV !== 'test' || (mongoose.connection && mongoose.connection.readyState === 1)) {
      const authController = new AbortController();
      const authTimeout = setTimeout(() => authController.abort(), 8000);
      try {
        const storesWithOwner = await Restaurant.find({
          ownerId: { $exists: true, $nin: [null, ''] }
        })
          .select('_id ownerId')
          .lean();

        const rawOwnerIds = [...new Set(storesWithOwner.map((s) => String(s.ownerId).trim()).filter(Boolean))];
        if (rawOwnerIds.length > 0) {
          const usersResp = await fetch(`${getAuthServiceUrl()}/api/v1/auth/internal/users/batch`, {
            method: 'POST',
            headers: getInternalServiceHeaders(),
            body: JSON.stringify({ ids: rawOwnerIds }),
            signal: authTimeout.signal
          });
          if (usersResp.ok) {
            const usersJson = await usersResp.json();
            if (usersJson?.success && usersJson?.users && typeof usersJson.users === 'object') {
              Object.entries(usersJson.users).forEach(([uid, u]) => {
                ownerInfoMap.set(String(uid), u);
              });

              const orphanStores = storesWithOwner.filter((s) => !ownerInfoMap.has(String(s.ownerId).trim()));
              if (orphanStores.length > 0) {
                const orphanIds = orphanStores.map((s) => s._id);
                await Restaurant.deleteMany({ _id: { $in: orphanIds } });
                await Promise.all(
                  orphanStores.map(async (os) => {
                    await invalidateRestaurantCache(String(os._id));
                    if (os.ownerId) await deleteCache(`store_status:${os.ownerId}`);
                  })
                );
                emitStoreUpdate({ event: 'store.deleted', includePublic: true, extra: { deletedIds: orphanIds.map(String) } });
              }
            }
          }
        }
      } catch (syncErr) {
        console.warn('[adminGetRestaurants] Bỏ qua đồng bộ owner auth-service:', syncErr.message);
      } finally {
        clearTimeout(authTimeout);
      }
    }

    const [stores, total] = await Promise.all([
      Restaurant.find(query).sort(sort).skip(skip).limit(limit),
      Restaurant.countDocuments(query)
    ]);

    const enrichedStores = stores.map((st) => {
      const obj = typeof st.toObject === 'function' ? st.toObject() : { ...st };
      const ownerIdStr = obj.ownerId ? String(obj.ownerId).trim() : '';
      if (ownerIdStr && ownerInfoMap.has(ownerIdStr)) {
        obj.ownerInfo = ownerInfoMap.get(ownerIdStr);
      }
      return obj;
    });

    return res.status(200).json({
      success: true,
      data: enrichedStores,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy danh sách quán admin: ' + error.message });
  }
};

// 13. Admin phê duyệt quán (status -> ACTIVE)
exports.adminApproveRestaurant = async (req, res) => {
  try {
    const { id } = req.params;
    const store = await Restaurant.findById(id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    store.status = 'ACTIVE';
    store.rejectedReason = '';
    store.reviewedAt = new Date();
    store.reviewedBy = (req.user && req.user.email) ? req.user.email : 'Admin';

    if (!Array.isArray(store.notifications)) {
      store.notifications = [];
    }
    const approvalNotif = buildNotification({
      type: 'SYSTEM',
      title: `Hồ sơ quán [${store.name}] đã được phê duyệt!`,
      content: `Chúc mừng đối tác! Quản trị viên FoodFast đã duyệt hồ sơ quán [${store.name}]. Gian hàng của bạn hiện đã sẵn sàng mở cửa đón đơn trên nền tảng.`,
      meta: { approvedBy: store.reviewedBy }
    });
    store.notifications.unshift(approvalNotif);

    await store.save();
    if (store.ownerId) await deleteCache(`store_status:${store.ownerId}`);
    await invalidateRestaurantCache(id);
    emitStoreUpdate({ store, event: 'store.approved', notification: approvalNotif, includePublic: true });

    return res.status(200).json({
      success: true,
      message: `Đã phê duyệt quán [${store.name}] thành công! Quán đã sẵn sàng nhận đơn.`,
      data: store
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi duyệt quán: ' + error.message });
  }
};

// 14. Admin từ chối duyệt quán (status -> REJECTED)
exports.adminRejectRestaurant = async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const store = await Restaurant.findById(id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    store.status = 'REJECTED';
    store.rejectedReason = reason || 'Thông tin giấy tờ hoặc địa chỉ quán chưa đầy đủ, vui lòng bổ sung.';
    store.reviewedAt = new Date();
    store.reviewedBy = (req.user && req.user.email) ? req.user.email : 'Admin';

    if (!Array.isArray(store.notifications)) {
      store.notifications = [];
    }
    const rejectNotif = buildNotification({
      type: 'WARNING',
      title: `Hồ sơ quán [${store.name}] cần bổ sung thông tin`,
      content: `Lý do từ chối từ Quản trị viên FoodFast: ${store.rejectedReason}. Vui lòng cập nhật lại hồ sơ để được xét duyệt lại.`,
      meta: { reviewedBy: store.reviewedBy, reason: store.rejectedReason }
    });
    store.notifications.unshift(rejectNotif);

    await store.save();
    if (store.ownerId) await deleteCache(`store_status:${store.ownerId}`);
    await invalidateRestaurantCache(id);
    emitStoreUpdate({ store, event: 'store.rejected', notification: rejectNotif, includePublic: true });

    return res.status(200).json({
      success: true,
      message: `Đã từ chối duyệt quán [${store.name}].`,
      data: store
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi từ chối duyệt quán: ' + error.message });
  }
};

// 14.1. Admin Khóa quán / Tạm ngưng hoạt động có thời hạn
exports.adminBanRestaurant = async (req, res) => {
  try {
    const { id } = req.params;
    const { durationDays, banUntil, reason } = req.body;

    const store = await Restaurant.findById(id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    let days = Number(durationDays) || 0;
    let untilDate = banUntil ? new Date(banUntil) : null;

    if (!untilDate && days > 0) {
      untilDate = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    } else if (untilDate && days <= 0) {
      days = Math.max(1, Math.round((untilDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000)));
    } else if (!untilDate && days <= 0) {
      days = 7;
      untilDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    }

    const banReasonText = reason && reason.trim() ? reason.trim() : 'Vi phạm quy định và chính sách hoạt động của nền tảng';

    store.status = 'BANNED';
    store.banInfo = {
      isBanned: true,
      bannedAt: new Date(),
      banUntil: untilDate,
      banDurationDays: days,
      banReason: banReasonText,
      bannedBy: (req.user && req.user.email) ? req.user.email : 'Admin'
    };

    if (!Array.isArray(store.notifications)) {
      store.notifications = [];
    }

    const untilDateStr = untilDate ? untilDate.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : 'Khi có quyết định mới';

    const banNotification = buildNotification({
      type: 'BAN',
      title: `Thông báo: Cửa hàng [${store.name}] đã bị tạm khóa hoạt động`,
      content: `Cửa hàng của bạn đã bị tạm khóa trong vòng ${days} ngày. Thời hạn khóa đến: ${untilDateStr}. Lý do: ${banReasonText}. Vui lòng liên hệ bộ phận hỗ trợ đối tác nếu cần giải trình và mở cấm.`,
      meta: { days, banUntil: untilDate, reason: banReasonText }
    });
    store.notifications.unshift(banNotification);

    await store.save();
    if (store.ownerId) await deleteCache(`store_status:${store.ownerId}`);
    await invalidateRestaurantCache(id);
    emitStoreUpdate({ store, event: 'store.banned', notification: banNotification, includePublic: true });

    return res.status(200).json({
      success: true,
      message: `Đã khóa quán [${store.name}] trong ${days} ngày (đến ${untilDateStr}). Thông báo đã được gửi tới chủ quán.`,
      data: store
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi khóa quán: ' + error.message });
  }
};

// 14.2. Admin Mở khóa quán / Bỏ cấm trước hạn
exports.adminUnbanRestaurant = async (req, res) => {
  try {
    const { id } = req.params;
    const store = await Restaurant.findById(id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    store.status = 'ACTIVE';
    if (!store.banInfo) {
      store.banInfo = {};
    }
    store.banInfo.isBanned = false;
    store.banInfo.unbannedAt = new Date();

    if (!Array.isArray(store.notifications)) {
      store.notifications = [];
    }

    const nowStr = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
    const unbanNotification = buildNotification({
      type: 'UNBAN',
      title: `Thông báo: Cửa hàng [${store.name}] đã được mở khóa hoạt động`,
      content: `Quản trị viên đã dỡ bỏ lệnh khóa đối với cửa hàng của bạn vào lúc ${nowStr}. Cửa hàng hiện đã có thể tiếp tục mở cửa bán hàng và tiếp nhận đơn bình thường.`
    });
    store.notifications.unshift(unbanNotification);

    await store.save();
    if (store.ownerId) await deleteCache(`store_status:${store.ownerId}`);
    await invalidateRestaurantCache(id);
    emitStoreUpdate({ store, event: 'store.unbanned', notification: unbanNotification, includePublic: true });

    return res.status(200).json({
      success: true,
      message: `Đã mở khóa hoạt động cho quán [${store.name}]. Thông báo mở cấm đã được gửi tới chủ quán.`,
      data: store
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi mở khóa quán: ' + error.message });
  }
};

// 14.3. Admin Gửi cảnh báo tới chủ quán
exports.adminWarnRestaurant = async (req, res) => {
  try {
    const { id } = req.params;
    const { title, content } = req.body;

    const store = await Restaurant.findById(id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    if (!content || !content.trim()) {
      return res.status(400).json({ success: false, message: 'Nội dung cảnh báo không được để trống.' });
    }

    const warnTitle = title && title.trim() ? title.trim() : 'Cảnh báo vi phạm từ Quản trị viên FoodFast';

    if (!Array.isArray(store.notifications)) {
      store.notifications = [];
    }

    const warnNotification = buildNotification({
      type: 'WARNING',
      title: warnTitle,
      content: content.trim(),
      meta: { warnedBy: (req.user && req.user.email) ? req.user.email : 'Admin' }
    });
    store.notifications.unshift(warnNotification);

    await store.save();
    if (store.ownerId) await deleteCache(`store_status:${store.ownerId}`);
    await invalidateRestaurantCache(id);
    emitStoreUpdate({ store, event: 'notification.created', notification: warnNotification, includePublic: false });

    return res.status(200).json({
      success: true,
      message: `Đã gửi cảnh báo thành công tới chủ quán [${store.name}]!`,
      data: store
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi gửi cảnh báo: ' + error.message });
  }
};

// 14.4. Chủ quán lấy danh sách thông báo & cảnh báo
exports.getStoreNotifications = async (req, res) => {
  try {
    const access = await requireStoreAccess(req, res, ALL_STORE_ROLES);
    if (!access) return;
    const { store } = access;

    await applyAutoUnbanIfExpired(store);
    const normalized = normalizeStoreNotifications(store.notifications);
    const unreadCount = normalized.filter((n) => !n.isRead).length;

    return res.status(200).json({
      success: true,
      unreadCount,
      data: normalized
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy thông báo quán: ' + error.message });
  }
};

// 14.5. Chủ quán đánh dấu đã đọc thông báo
exports.markStoreNotificationsRead = async (req, res) => {
  try {
    const access = await requireStoreAccess(req, res, ALL_STORE_ROLES);
    if (!access) return;
    const { store } = access;

    const targetIds = Array.isArray(req.body?.notificationIds)
      ? req.body.notificationIds.map((x) => String(x))
      : null;

    if (!Array.isArray(store.notifications)) {
      store.notifications = [];
    }

    let modified = false;
    store.notifications.forEach((n) => {
      const nid = String(n.id || n._id || '');
      if (!targetIds || targetIds.includes(nid)) {
        if (!n.isRead) {
          n.isRead = true;
          modified = true;
        }
      }
    });

    if (modified) {
      store.markModified('notifications');
      await store.save();
    }

    const normalized = normalizeStoreNotifications(store.notifications);
    const unreadCount = normalized.filter((n) => !n.isRead).length;
    emitStoreUpdate({ store, event: 'notifications.read', extra: { unreadCount } });

    return res.status(200).json({
      success: true,
      unreadCount,
      data: normalized
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi cập nhật trạng thái đọc thông báo: ' + error.message });
  }
};

// 14.6. Kênh SSE Realtime cho Chủ quán, Admin và Khách hàng Public
exports.streamMyStore = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const channels = userId ? [`merchant:${userId}`] : [];
    const { store } = userId ? await findStoreByUserAccess(userId, ALL_STORE_ROLES) : { store: null };
    if (store && store._id) {
      channels.push(`store:${store._id.toString()}`);
      if (store.ownerId && String(store.ownerId) !== userId) {
        channels.push(`merchant:${store.ownerId}`);
      }
    }
    return subscribe(req, res, channels);
  } catch {
    return subscribe(req, res, []);
  }
};

exports.streamAdmin = (req, res) => {
  return subscribe(req, res, ['admin']);
};

exports.streamPublicStores = (req, res) => {
  const storeId = req.query?.storeId ? String(req.query.storeId) : null;
  const authUserId = req.user?.userId || req.user?.id || null;
  const channels = ['public'];
  if (storeId) channels.push(`store_public:${storeId}`);
  if (authUserId) channels.push(`user:${authUserId}`);
  return subscribe(req, res, channels);
};

// 15. Admin xóa quán
exports.adminDeleteRestaurant = async (req, res) => {
  try {
    const { id } = req.params;
    const store = await Restaurant.findByIdAndDelete(id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng cần xóa.' });
    }

    await invalidateRestaurantCache(id);
    if (store.ownerId) {
      await deleteCache(`store_status:${store.ownerId}`);
      const remaining = await Restaurant.countDocuments({ ownerId: String(store.ownerId) });
      if (remaining === 0) {
        await syncAuthUserStoreState(store.ownerId, { has_store: false });
      }
    }
    emitStoreUpdate({ store, storeId: id, event: 'store.deleted', includePublic: true });

    return res.status(200).json({
      success: true,
      message: `Đã xóa quán [${store.name}] thành công!`
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa quán: ' + error.message });
  }
};

// 15.1. Internal: Xóa tất cả nhà hàng của 1 tài khoản & làm sạch Redis Cache khi User bị Admin xóa
exports.internalDeleteStoresByOwner = async (req, res) => {
  try {
    const cleanOwnerId = String(req.params.ownerId || '').trim();
    const { email, deletedStoreIds = [] } = req.body || {};
    if (!cleanOwnerId) {
      return res.status(400).json({ success: false, message: 'Thiếu ownerId' });
    }

    const orFilters = [{ ownerId: cleanOwnerId }];
    if (email && typeof email === 'string') {
      orFilters.push({
        repEmail: email.toLowerCase().trim(),
        ownerId: { $in: [null, '', cleanOwnerId] }
      });
    }

    const matchingStores = await Restaurant.find({ $or: orFilters }).select('_id name ownerId');
    const foundIds = matchingStores.map((s) => String(s._id));
    const foundNames = matchingStores.map((s) => s.name).filter(Boolean);
    if (foundIds.length > 0) {
      await Restaurant.deleteMany({ _id: { $in: foundIds } });
    }

    const allAffectedIds = [...new Set([...foundIds, ...(Array.isArray(deletedStoreIds) ? deletedStoreIds.map(String) : [])])];
    await deleteCache(`store_status:${cleanOwnerId}`);
    for (const sid of allAffectedIds) {
      await invalidateRestaurantCache(sid);
      emitStoreUpdate({ storeId: sid, event: 'store.deleted', includePublic: true, extra: { ownerId: cleanOwnerId } });
    }
    if (allAffectedIds.length === 0) {
      await invalidateRestaurantCache('all');
    }

    return res.status(200).json({
      success: true,
      deletedCount: allAffectedIds.length,
      deletedStoreIds: allAffectedIds,
      deletedStoreNames: foundNames
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa quán theo tài khoản: ' + error.message });
  }
};

// 15.1b. Internal: Tạm ẩn/mở lại nhà hàng khi tài khoản chủ quán bị xóa mềm (chờ 7 ngày) hoặc được khôi phục
exports.internalSuspendStoresByOwner = async (req, res) => {
  try {
    const cleanOwnerId = String(req.params.ownerId || '').trim();
    const { suspend = true, email } = req.body || {};
    if (!cleanOwnerId) {
      return res.status(400).json({ success: false, message: 'Thiếu ownerId' });
    }

    const orFilters = [{ ownerId: cleanOwnerId }];
    if (email && typeof email === 'string') {
      orFilters.push({
        repEmail: email.toLowerCase().trim(),
        ownerId: { $in: [null, '', cleanOwnerId] }
      });
    }

    const matchingStores = await Restaurant.find({ $or: orFilters });
    const affectedIds = [];
    const affectedNames = [];

    for (const st of matchingStores) {
      if (suspend) {
        if (!st.ownerDeletedSuspended) {
          st.previousStatusBeforeOwnerDelete = st.status || 'ACTIVE';
          st.ownerDeletedSuspended = true;
          st.status = 'LOCKED';
          await st.save();
          affectedIds.push(String(st._id));
          if (st.name) affectedNames.push(st.name);
        }
      } else if (st.ownerDeletedSuspended) {
        st.status = st.previousStatusBeforeOwnerDelete || 'ACTIVE';
        st.ownerDeletedSuspended = false;
        st.previousStatusBeforeOwnerDelete = '';
        await st.save();
        affectedIds.push(String(st._id));
        if (st.name) affectedNames.push(st.name);
      }
    }

    await deleteCache(`store_status:${cleanOwnerId}`);
    for (const sid of affectedIds) {
      await invalidateRestaurantCache(sid);
      emitStoreUpdate({
        storeId: sid,
        event: suspend ? 'store.deleted' : 'store.updated',
        includePublic: true,
        extra: { ownerId: cleanOwnerId }
      });
    }

    return res.status(200).json({
      success: true,
      affectedCount: affectedIds.length,
      affectedStoreIds: affectedIds,
      affectedStoreNames: affectedNames
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi tạm khóa/khôi phục quán theo tài khoản: ' + error.message });
  }
};

// 15.2. Internal: Đồng bộ thông tin Chủ quán (name, phone, email) & xóa cache khi User cập nhật
exports.internalSyncOwnerDetails = async (req, res) => {
  try {
    const cleanOwnerId = String(req.params.ownerId || '').trim();
    const { name, email, phone } = req.body || {};
    if (!cleanOwnerId) {
      return res.status(400).json({ success: false, message: 'Thiếu ownerId' });
    }

    const store = await Restaurant.findOne({ ownerId: cleanOwnerId });
    if (!store) {
      await deleteCache(`store_status:${cleanOwnerId}`);
      return res.status(200).json({ success: true, synced: false });
    }

    let changed = false;
    if (name && typeof name === 'string' && name.trim()) {
      store.representativeName = name.trim();
      changed = true;
    }
    if (email && typeof email === 'string' && email.trim()) {
      store.repEmail = email.toLowerCase().trim();
      changed = true;
    }
    if (phone && typeof phone === 'string' && phone.trim()) {
      store.repPhone = phone.trim();
      if (!store.phone) store.phone = phone.trim();
      changed = true;
    }

    if (changed) {
      await store.save();
    }
    await deleteCache(`store_status:${cleanOwnerId}`);
    await invalidateRestaurantCache(String(store._id));
    emitStoreUpdate({ store, event: 'store.updated', includePublic: false });

    return res.status(200).json({
      success: true,
      synced: true,
      storeId: String(store._id)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi đồng bộ thông tin chủ quán: ' + error.message });
  }
};

// -----------------------------------------------------------------------------
// CÁC HÀM PHỤC VỤ VẬN HÀNH ĐỐI TÁC CHỦ QUÁN (FOODFAST PARTNER SPEC)
// -----------------------------------------------------------------------------

// 16. Bật/Tắt nhanh trạng thái Còn món / Hết món (1-Touch Availability Toggle)
exports.toggleMenuItemAvailability = async (req, res) => {
  try {
    const { itemId } = req.params;
    const access = await requireStoreAccess(req, res, ALL_STORE_ROLES);
    if (!access) return;
    const { store } = access;
    const item = store.menuItems.id(itemId);
    if (!item) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy món ăn.' });
    }
    item.isAvailable = !item.isAvailable;
    await store.save();
    await invalidateRestaurantCache(store._id.toString());
    emitStoreUpdate({
      store,
      event: 'store.menu_updated',
      includePublic: true,
      extra: { itemId: String(itemId), isAvailable: item.isAvailable }
    });
    return res.status(200).json({
      success: true,
      message: `Món [${item.name}] đã chuyển sang: ${item.isAvailable ? 'Còn món' : 'Hết món'}`,
      isAvailable: item.isAvailable,
      data: item
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 17. Cập nhật Trạng thái hoạt động, Chế độ Quán Bận & Lịch hoạt động (Module 3)
exports.updateStoreOperations = async (req, res) => {
  try {
    const access = await requireStoreAccess(req, res, MANAGER_ROLES);
    if (!access) return;
    const { store } = access;
    const { operatingStatus, weeklySchedule, specialSchedules } = req.body;
    if (operatingStatus) {
      const currentOp =
        store.operatingStatus && typeof store.operatingStatus.toObject === 'function'
          ? store.operatingStatus.toObject()
          : store.operatingStatus || {};
      store.operatingStatus = {
        ...currentOp,
        ...operatingStatus
      };
    }
    if (weeklySchedule) {
      store.weeklySchedule = weeklySchedule;
    }
    if (specialSchedules) {
      store.specialSchedules = specialSchedules;
    }
    await store.save();
    await invalidateRestaurantCache(store._id.toString());
    emitStoreUpdate({
      store,
      event: 'store.operations_updated',
      includePublic: true,
      extra: { operatingStatus: store.operatingStatus }
    });
    return res.status(200).json({
      success: true,
      message: 'Cập nhật trạng thái và lịch hoạt động quán thành công!',
      data: {
        operatingStatus: store.operatingStatus,
        weeklySchedule: store.weeklySchedule,
        specialSchedules: store.specialSchedules
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 18. Quản lý Danh mục món (Thêm, Sửa, Xóa, Sắp xếp thứ tự danh mục - Module 2)
exports.manageCategories = async (req, res) => {
  try {
    const access = await requireStoreAccess(req, res, MANAGER_ROLES);
    if (!access) return;
    const { store } = access;
    const { categories } = req.body || {};
    if (!Array.isArray(categories)) {
      return res.status(400).json({ success: false, message: 'Danh sách danh mục không hợp lệ.' });
    }

    const seenIds = new Set();
    const normalizedCategories = [];
    categories.forEach((rawCat, idx) => {
      if (!rawCat || typeof rawCat !== 'object') return;
      const cleanName = String(rawCat.name || '').trim().slice(0, 80);
      if (!cleanName) return;
      let cleanId = String(rawCat.id || rawCat._id || `cat_${Date.now()}_${idx}`).trim();
      if (!cleanId || seenIds.has(cleanId)) {
        cleanId = `cat_${Date.now()}_${idx}`;
      }
      seenIds.add(cleanId);
      normalizedCategories.push({
        id: cleanId,
        name: cleanName,
        order: normalizedCategories.length + 1
      });
    });

    if (normalizedCategories.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Cửa hàng cần giữ lại ít nhất 1 danh mục món ăn.'
      });
    }

    const validIds = new Set(normalizedCategories.map((c) => c.id));
    const fallbackCatId = normalizedCategories[0].id;
    if (Array.isArray(store.menuItems)) {
      store.menuItems.forEach((item) => {
        if (!item) return;
        const itemCatId = item.categoryId ? String(item.categoryId) : '';
        if (!itemCatId || !validIds.has(itemCatId)) {
          item.categoryId = fallbackCatId;
        }
      });
    }

    store.categories = normalizedCategories;
    await store.save();
    await invalidateRestaurantCache(store._id.toString());
    emitStoreUpdate({ store, event: 'store.menu_updated', includePublic: true });

    return res.status(200).json({
      success: true,
      message: 'Cập nhật danh mục thực đơn thành công!',
      data: store.categories,
      menuItems: store.menuItems || []
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 19. Quản lý Nhóm Topping & Tùy chọn độc lập của Quán (Module 2)
exports.manageToppingGroups = async (req, res) => {
  try {
    const access = await requireStoreAccess(req, res, MANAGER_ROLES);
    if (!access) return;
    const { store } = access;
    const { toppingGroups } = req.body;
    if (toppingGroups && Array.isArray(toppingGroups)) {
      store.toppingGroups = toppingGroups;
      await store.save();
      await invalidateRestaurantCache(store._id.toString());
      emitStoreUpdate({ store, event: 'store.menu_updated', includePublic: true });
    }
    return res.status(200).json({
      success: true,
      message: 'Cập nhật nhóm topping thành công!',
      data: store.toppingGroups
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 20. Quản lý Ví đối tác, Rút tiền thủ công & PIN bảo mật (Module 5)
exports.manageWallet = async (req, res) => {
  try {
    const access = await requireStoreAccess(req, res, OWNER_ONLY_ROLES);
    if (!access) return;
    const { store, userId } = access;

    if (!store.wallet) {
      store.wallet = {
        availableBalance: 0,
        pendingBalance: 0,
        walletPinHash: '',
        failedPinAttempts: 0,
        pinLockedUntil: null,
        bankAccount: {
          bankName: store.bankName || '',
          accountNumber: store.bankAccountNumber || '',
          accountHolder: store.bankAccountHolder || store.representativeName || '',
          branch: store.bankBranch || ''
        }
      };
    } else if (
      (!store.walletTransactions || store.walletTransactions.length === 0) &&
      (!store.payouts || store.payouts.length === 0) &&
      store.wallet.availableBalance === 1368922 &&
      store.wallet.pendingBalance === 327850
    ) {
      // Dọn dẹp số dư giả lập cũ không có giao dịch thật
      store.wallet.availableBalance = 0;
      store.wallet.pendingBalance = 0;
      await store.save();
    }

    const { action, amount, pin, oldPin, newPin, confirmPin, bankAccount, phoneProofToken, note } = req.body || {};

    const verifyWalletPin = async (enteredPin, storedPin) => {
      if (!enteredPin || !storedPin) return false;
      if (String(storedPin).startsWith('$2')) {
        return await bcrypt.compare(String(enteredPin), String(storedPin));
      }
      return String(enteredPin) === String(storedPin);
    };

    const verifyWalletPhoneProof = () => {
      if (!phoneProofToken || typeof phoneProofToken !== 'string') {
        return {
          ok: false,
          status: 400,
          message: 'Vui lòng xác minh số điện thoại chủ quán trước khi thực hiện thao tác bảo mật này.'
        };
      }
      let decoded;
      try {
        decoded = jwt.verify(phoneProofToken, JWT_SECRET);
      } catch {
        return {
          ok: false,
          status: 401,
          message: 'Phiên xác minh số điện thoại đã hết hạn hoặc không hợp lệ. Vui lòng xác minh lại.'
        };
      }
      if (
        !decoded ||
        !['WALLET_PHONE_PROOF', 'STORE_PHONE_PROOF'].includes(decoded.type) ||
        String(decoded.userId) !== String(userId)
      ) {
        return {
          ok: false,
          status: 403,
          message: 'Mã xác minh số điện thoại không khớp với tài khoản chủ quán hiện tại.'
        };
      }
      const tokenPhoneNorm = normalizeVietnamPhone(String(decoded.phone || ''));
      if (!tokenPhoneNorm.valid) {
        return {
          ok: false,
          status: 400,
          message: 'Số điện thoại trong phiên xác minh không hợp lệ.'
        };
      }
      const registeredPhones = [
        store.phone,
        store.repPhone,
        req.user?.phoneVerified ? req.user?.phone : ''
      ]
        .map((p) => normalizeVietnamPhone(String(p || '')).local)
        .filter(Boolean);

      if (registeredPhones.length > 0 && !registeredPhones.includes(tokenPhoneNorm.local)) {
        return {
          ok: false,
          status: 403,
          message: 'Vui lòng xác minh bằng đúng số điện thoại chủ quán hoặc người đại diện đã đăng ký.'
        };
      }
      return { ok: true, phone: tokenPhoneNorm.local };
    };

    if (action === 'set_pin') {
      const hasExistingPin = Boolean(store.wallet.walletPinHash);
      const usingPhoneProof = Boolean(phoneProofToken);

      if (store.wallet.pinLockedUntil && new Date(store.wallet.pinLockedUntil) > new Date() && !usingPhoneProof) {
        return res.status(423).json({
          success: false,
          message: 'Ví đang tạm khóa PIN do nhập sai nhiều lần. Vui lòng dùng xác minh SĐT để đặt lại PIN hoặc thử lại sau.'
        });
      }
      if (!newPin || !/^\d{6}$/.test(String(newPin))) {
        return res.status(400).json({ success: false, message: 'Mã PIN bảo mật phải gồm đúng 6 chữ số.' });
      }
      if (confirmPin !== undefined && String(confirmPin) !== String(newPin)) {
        return res.status(400).json({ success: false, message: 'Mã PIN xác nhận không khớp với mã PIN mới.' });
      }

      if (!hasExistingPin || usingPhoneProof) {
        const phoneCheck = verifyWalletPhoneProof();
        if (!phoneCheck.ok) {
          return res.status(phoneCheck.status).json({ success: false, message: phoneCheck.message });
        }
      } else {
        const currentOk = await verifyWalletPin(oldPin || pin, store.wallet.walletPinHash);
        if (!currentOk) {
          store.wallet.failedPinAttempts = (store.wallet.failedPinAttempts || 0) + 1;
          if (store.wallet.failedPinAttempts >= 5) {
            store.wallet.pinLockedUntil = new Date(Date.now() + 15 * 60 * 1000);
          }
          await store.save();
          return res.status(store.wallet.failedPinAttempts >= 5 ? 423 : 400).json({
            success: false,
            message:
              store.wallet.failedPinAttempts >= 5
                ? 'Đã nhập sai mã PIN hiện tại 5 lần. Ví tạm khóa 15 phút để bảo vệ tài khoản.'
                : 'Mã PIN hiện tại không chính xác. Vui lòng kiểm tra lại hoặc chọn Quên mã PIN.'
          });
        }
      }

      store.wallet.walletPinHash = await bcrypt.hash(String(newPin), 10);
      store.wallet.failedPinAttempts = 0;
      store.wallet.pinLockedUntil = null;
      await store.save();
      emitStoreUpdate({ store, event: 'wallet.updated' });
      return res.status(200).json({
        success: true,
        message: hasExistingPin
          ? 'Cập nhật mã PIN rút tiền 6 số thành công!'
          : 'Thiết lập mã PIN rút tiền 6 số thành công!',
        data: {
          wallet: sanitizeWallet(store.wallet)
        }
      });
    }

    if (action === 'update_bank') {
      const phoneCheck = verifyWalletPhoneProof();
      if (!phoneCheck.ok) {
        return res.status(phoneCheck.status).json({ success: false, message: phoneCheck.message });
      }
      if (!bankAccount || typeof bankAccount !== 'object') {
        return res.status(400).json({ success: false, message: 'Vui lòng cung cấp thông tin tài khoản ngân hàng thụ hưởng.' });
      }
      const nextBankCode = String(bankAccount.bankCode || '').trim().toUpperCase().slice(0, 20);
      const nextBankName = String(bankAccount.bankName || '').trim();
      const nextAccountNumber = String(bankAccount.accountNumber || '').replace(/[\s-]/g, '').trim();
      const nextAccountHolder = String(bankAccount.accountHolder || '').trim().toUpperCase();
      const nextBranch = String(bankAccount.branch || '').trim();

      if (!nextBankName) {
        return res.status(400).json({ success: false, message: 'Vui lòng chọn ngân hàng thụ hưởng.' });
      }
      if (!/^[A-Za-z0-9]{6,25}$/.test(nextAccountNumber)) {
        return res.status(400).json({
          success: false,
          message: 'Số tài khoản ngân hàng phải gồm 6 - 25 ký tự chữ hoặc số hợp lệ.'
        });
      }
      if (nextAccountHolder.length < 2) {
        return res.status(400).json({
          success: false,
          message: 'Vui lòng nhập đầy đủ tên chủ tài khoản ngân hàng thụ hưởng.'
        });
      }

      store.wallet.bankAccount = {
        bankCode: nextBankCode,
        bankName: nextBankName,
        accountNumber: nextAccountNumber,
        accountHolder: nextAccountHolder,
        branch: nextBranch,
        updatedAt: new Date()
      };
      store.bankName = nextBankName;
      store.bankAccountNumber = nextAccountNumber;
      store.bankAccountHolder = nextAccountHolder;
      store.bankBranch = nextBranch;

      await store.save();
      await invalidateRestaurantCache(store._id.toString());
      emitStoreUpdate({ store, event: 'wallet.updated' });
      return res.status(200).json({
        success: true,
        message: 'Cập nhật tài khoản ngân hàng thụ hưởng thành công!',
        data: {
          bankAccount: store.wallet.bankAccount,
          wallet: sanitizeWallet(store.wallet)
        }
      });
    }

    if (action === 'withdraw') {
      if (store.wallet.pinLockedUntil && new Date(store.wallet.pinLockedUntil) > new Date()) {
        return res.status(423).json({
          success: false,
          message: 'Chức năng rút tiền tạm khóa 15 phút do nhập sai mã PIN quá 5 lần.'
        });
      }

      const activeBankNumber = store.wallet?.bankAccount?.accountNumber || store.bankAccountNumber;
      const activeBankName = store.wallet?.bankAccount?.bankName || store.bankName;
      if (!activeBankName || !activeBankNumber) {
        return res.status(400).json({
          success: false,
          message: 'Vui lòng cập nhật tài khoản ngân hàng thụ hưởng trước khi rút tiền.'
        });
      }

      const withdrawAmount = Number(amount);
      if (!withdrawAmount || withdrawAmount < 100000) {
        return res.status(400).json({ success: false, message: 'Số tiền rút tối thiểu là 100.000đ.' });
      }

      if (withdrawAmount > (store.wallet.availableBalance || 0)) {
        return res.status(400).json({ success: false, message: 'Số dư khả dụng không đủ để thực hiện yêu cầu rút tiền.' });
      }

      if (!store.wallet.walletPinHash) {
        return res.status(400).json({
          success: false,
          message: 'Vui lòng thiết lập mã PIN bảo mật 6 chữ số trước khi thực hiện rút tiền.'
        });
      }

      const isPinValid = await verifyWalletPin(pin, store.wallet.walletPinHash);
      if (!isPinValid) {
        store.wallet.failedPinAttempts = (store.wallet.failedPinAttempts || 0) + 1;
        if (store.wallet.failedPinAttempts >= 5) {
          store.wallet.pinLockedUntil = new Date(Date.now() + 15 * 60 * 1000);
        }
        await store.save();
        return res.status(store.wallet.failedPinAttempts >= 5 ? 423 : 400).json({
          success: false,
          message:
            store.wallet.failedPinAttempts >= 5
              ? 'Đã nhập sai mã PIN 5 lần. Ví tạm khóa 15 phút để bảo vệ tài khoản.'
              : `Mã PIN bảo mật không chính xác (Đã thử sai ${store.wallet.failedPinAttempts}/5 lần).`
        });
      }

      // Trừ tiền khỏi Số dư khả dụng
      store.wallet.availableBalance -= withdrawAmount;
      store.wallet.failedPinAttempts = 0;
      store.wallet.pinLockedUntil = null;

      const cleanNote = String(note || '').trim().slice(0, 300);
      const bankSnapshot = store.wallet.bankAccount
        ? {
            bankCode: store.wallet.bankAccount.bankCode || '',
            bankName: store.wallet.bankAccount.bankName || store.bankName || '',
            accountNumber: store.wallet.bankAccount.accountNumber || store.bankAccountNumber || '',
            accountHolder:
              store.wallet.bankAccount.accountHolder ||
              store.bankAccountHolder ||
              store.representativeName ||
              '',
            branch: store.wallet.bankAccount.branch || store.bankBranch || ''
          }
        : {
            bankCode: '',
            bankName: store.bankName || '',
            accountNumber: store.bankAccountNumber || '',
            accountHolder: store.bankAccountHolder || store.representativeName || '',
            branch: store.bankBranch || ''
          };

      const requesterName = req.user?.name || store.representativeName || bankSnapshot.accountHolder || 'Chủ cửa hàng';
      const requesterEmail = req.user?.email || store.repEmail || '';
      const requesterPhone = req.user?.phone || store.repPhone || store.phone || '';

      const payoutRecord = {
        id: 'WD_' + Date.now(),
        code: 'WD-' + Math.floor(100000 + Math.random() * 900000),
        amount: withdrawAmount,
        status: 'PENDING',
        bankInfo: bankSnapshot,
        note: cleanNote,
        requesterName,
        requesterEmail,
        requesterPhone,
        requestedAt: new Date()
      };

      if (!store.payouts) store.payouts = [];
      store.payouts.unshift(payoutRecord);

      if (!store.walletTransactions) store.walletTransactions = [];
      store.walletTransactions.unshift({
        id: payoutRecord.id,
        code: payoutRecord.code,
        type: 'WITHDRAWAL',
        amount: -withdrawAmount,
        desc: `Rút tiền thủ công về ${bankSnapshot.bankName || 'Ngân hàng'} (${bankSnapshot.accountNumber || 'N/A'})${
          cleanNote ? ` • ${cleanNote}` : ''
        }`,
        status: 'PENDING',
        createdBy: requesterEmail || userId || 'OWNER',
        createdAt: new Date()
      });

      await store.save();

      let savedWithdrawalRequest = null;
      const canPersistWithdrawalDoc =
        process.env.NODE_ENV !== 'test' ||
        (mongoose.connection && mongoose.connection.readyState === 1) ||
        Boolean(WithdrawalRequest?.create?.mock);

      if (canPersistWithdrawalDoc && typeof WithdrawalRequest.create === 'function') {
        try {
          savedWithdrawalRequest = await WithdrawalRequest.create({
            requestId: payoutRecord.id,
            code: payoutRecord.code,
            restaurantId: store._id,
            storeName: store.name || 'Quán đối tác',
            storeCity: store.city || '',
            storePhone: store.phone || store.repPhone || '',
            ownerId: String(store.ownerId || userId || ''),
            requesterUserId: String(userId || ''),
            requesterName,
            requesterEmail,
            requesterPhone,
            amount: withdrawAmount,
            bankInfo: bankSnapshot,
            note: cleanNote,
            status: 'PENDING',
            requestedAt: payoutRecord.requestedAt
          });
        } catch (wdErr) {
          console.warn('[manageWallet] ⚠️ Không thể tạo WithdrawalRequest:', wdErr.message);
        }
      }

      emitStoreUpdate({
        store,
        event: 'wallet.withdrawn',
        includePublic: false,
        extra: { withdrawalRequest: savedWithdrawalRequest || payoutRecord }
      });
      broadcastAdminEvent('withdrawal.created', {
        storeId: String(store._id),
        storeName: store.name,
        withdrawalRequest: savedWithdrawalRequest || payoutRecord
      });

      return res.status(200).json({
        success: true,
        message: 'Tạo yêu cầu rút tiền thành công! Thông tin đã được gửi tới Quản trị viên FoodFast để xử lý chuyển khoản trong 2 - 4 ngày làm việc.',
        data: {
          wallet: sanitizeWallet(store.wallet),
          payout: payoutRecord,
          withdrawalRequest: savedWithdrawalRequest || payoutRecord,
          walletTransactions: store.walletTransactions
        }
      });
    }

    // Default: Trả về thông tin ví & sổ cái giao dịch thật (ẩn walletPinHash)
    return res.status(200).json({
      success: true,
      data: {
        wallet: sanitizeWallet(store.wallet),
        payouts: store.payouts || [],
        walletTransactions: store.walletTransactions || []
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// =============================================================================
// QUÁN YÊU THÍCH (FOODFAST WISHLIST / LIKE SYSTEM)
// =============================================================================

// 20. Like / Dislike (Thả tim / Bỏ tim) quán ăn
exports.toggleRestaurantLike = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user?.id || req.user?.userId;

    if (!userId) {
      return res.status(401).json({
        success: false,
        message: 'Vui lòng đăng nhập để lưu quán vào danh sách yêu thích!'
      });
    }

    const restaurant = await Restaurant.findById(id);
    if (!restaurant) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy quán ăn!' });
    }

    if (!restaurant.likes) restaurant.likes = [];
    const index = restaurant.likes.indexOf(String(userId));
    let isLiked = false;

    if (index > -1) {
      restaurant.likes.splice(index, 1);
      isLiked = false;
    } else {
      restaurant.likes.push(String(userId));
      isLiked = true;
    }

    restaurant.likeCount = restaurant.likes.length;
    await restaurant.save();

    // Làm mới cache quán
    invalidateRestaurantCache(restaurant._id, restaurant.city_code);

    return res.status(200).json({
      success: true,
      isLiked,
      likeCount: restaurant.likeCount,
      message: isLiked ? `Đã thêm "${restaurant.name}" vào danh sách yêu thích!` : `Đã bỏ lưu quán "${restaurant.name}".`
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 21. Lấy danh sách các quán đã thả tim của khách hàng
exports.getFavoriteRestaurants = async (req, res) => {
  try {
    const userId = req.user?.id || req.user?.userId;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Vui lòng đăng nhập.' });
    }

    const favorites = await Restaurant.find({
      likes: String(userId),
      $or: [{ status: 'ACTIVE' }, { status: { $exists: false } }]
    }).sort({ updatedAt: -1 });

    return res.status(200).json({
      success: true,
      count: favorites.length,
      data: favorites
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 22. Đồng bộ doanh thu thật & quyết toán đơn hàng hoàn tất vào Ví đối tác (Idempotent)
exports.syncMyStoreSettlements = async (req, res) => {
  try {
    const access = await requireStoreAccess(req, res, ALL_STORE_ROLES);
    if (!access) return;
    const { store } = access;

    if (!store.wallet) {
      store.wallet = { availableBalance: 0, pendingBalance: 0, walletPinHash: '', failedPinAttempts: 0 };
    }
    if (!store.walletTransactions) store.walletTransactions = [];
    if (!store.payouts) store.payouts = [];

    // Dọn dẹp số dư ảo mặc định cũ nếu chưa có giao dịch thật nào
    if (
      store.walletTransactions.length === 0 &&
      store.payouts.length === 0 &&
      store.wallet.availableBalance === 1368922
    ) {
      store.wallet.availableBalance = 0;
      store.wallet.pendingBalance = 0;
    }

    let completedOrders = [];
    let pendingOrders = [];
    let reviewStats = null;

    if (process.env.NODE_ENV !== 'test' || (mongoose.connection && mongoose.connection.readyState === 1)) {
      const storeIdStr = String(store._id);
      const ordController = new AbortController();
      const ordTimeout = setTimeout(() => ordController.abort(), 12000);
      try {
        const ordResp = await fetch(
          `${getOrderServiceUrl()}/api/v1/orders/internal/by-store/${encodeURIComponent(storeIdStr)}`,
          {
            method: 'GET',
            headers: getInternalServiceHeaders(),
            signal: ordController.signal
          }
        );
        if (!ordResp.ok) {
          return res.status(503).json({ success: false, message: 'Không thể lấy dữ liệu đơn hàng từ Order Service.' });
        }
        const ordData = await ordResp.json();
        completedOrders = Array.isArray(ordData?.completedOrders) ? ordData.completedOrders : [];
        pendingOrders = Array.isArray(ordData?.pendingOrders) ? ordData.pendingOrders : [];
      } catch (fetchErr) {
        if (process.env.NODE_ENV === 'test') {
          completedOrders = Array.isArray(req.body?.completedOrders) ? req.body.completedOrders : [];
          pendingOrders = Array.isArray(req.body?.pendingOrders) ? req.body.pendingOrders : [];
          reviewStats = req.body?.reviewStats || null;
        } else {
          return res.status(503).json({ success: false, message: 'Order Service tạm thời chưa phản hồi để đồng bộ ví.' });
        }
      } finally {
        clearTimeout(ordTimeout);
      }
    } else if (process.env.NODE_ENV === 'test') {
      completedOrders = Array.isArray(req.body?.completedOrders) ? req.body.completedOrders : [];
      pendingOrders = Array.isArray(req.body?.pendingOrders) ? req.body.pendingOrders : [];
      reviewStats = req.body?.reviewStats || null;
    } else {
      return res.status(503).json({ success: false, message: 'Chưa kết nối cơ sở dữ liệu đơn hàng.' });
    }

    let settledNewCount = 0;

    if (Array.isArray(completedOrders)) {
      for (const ord of completedOrders) {
        if (!ord || !ord._id) continue;
        if (String(ord.restaurantId) !== String(store._id)) continue;

        const alreadySettled = store.walletTransactions.some(
          (tx) => tx.type === 'ORDER_SETTLEMENT' && String(tx.orderId) === String(ord._id)
        );
        if (!alreadySettled) {
          const s = calculateMerchantSettlement(ord, store);
          store.wallet.availableBalance = (store.wallet.availableBalance || 0) + s.netMerchant;
          store.walletTransactions.unshift({
            id: 'TX_ORD_' + String(ord._id).slice(-8),
            code: 'ORD-' + String(ord._id).slice(-6).toUpperCase(),
            type: 'ORDER_SETTLEMENT',
            amount: s.netMerchant,
            grossAmount: s.grossFoodTotal,
            storeVoucherDiscount: s.storeVoucherDiscount,
            platformVoucherDiscount: s.platformVoucherDiscount,
            commission: s.platformCommission,
            withholdingTax: s.withholdingTax,
            orderId: String(ord._id),
            desc: `Quyết toán đơn #${String(ord._id).slice(-6).toUpperCase()}${
              s.storeVoucherDiscount > 0 ? ` (Đã trừ Voucher Quán ${s.voucherCode || ''})` : ''
            }${s.isTaxWithheld ? ' • Đã khấu trừ thuế Hộ KD 1.5%' : ''}`,
            status: 'SUCCESS',
            createdBy: 'SYSTEM',
            createdAt: ord.updatedAt ? new Date(ord.updatedAt) : new Date(ord.createdAt || Date.now())
          });
          settledNewCount += 1;
        }
      }
      store.completed_orders = completedOrders.length;
    }

    if (Array.isArray(pendingOrders)) {
      const realPending = pendingOrders.reduce((sum, ord) => {
        if (String(ord.restaurantId) !== String(store._id)) return sum;
        return sum + calculateMerchantSettlement(ord, store).netMerchant;
      }, 0);
      store.wallet.pendingBalance = realPending;
    }

    if (reviewStats && typeof reviewStats.count === 'number') {
      store.review_count = reviewStats.count;
      store.rating = reviewStats.count > 0 ? Number(reviewStats.avgRating || 0) : 0;
    }

    await store.save();
    await invalidateRestaurantCache(store._id.toString());
    if (settledNewCount > 0) {
      emitStoreUpdate({ store, event: 'wallet.settled', includePublic: false, extra: { settledNewCount } });
    }

    return res.status(200).json({
      success: true,
      settledNewCount,
      data: store
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi đồng bộ quyết toán ví: ' + error.message });
  }
};

// 23. Admin Tặng tiền / Cấp số dư Ví đối tác cho Quán (Để thưởng hoặc cấp quỹ test Voucher / Rút tiền)
exports.adminGrantWallet = async (req, res) => {
  try {
    const { id } = req.params;
    const { amount, reason, targetBalance = 'available' } = req.body;

    const grantAmount = Number(amount);
    if (isNaN(grantAmount) || grantAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Số tiền tặng cho quán phải lớn hơn 0 đ.'
      });
    }

    const store = await Restaurant.findById(id);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy quán ăn.' });
    }

    if (!store.wallet) {
      store.wallet = {
        availableBalance: 0,
        pendingBalance: 0,
        walletPinHash: '',
        failedPinAttempts: 0,
        pinLockedUntil: null,
        bankAccount: {
          bankName: store.bankName || '',
          accountNumber: store.bankAccountNumber || '',
          accountHolder: store.bankAccountHolder || store.representativeName || '',
          branch: store.bankBranch || ''
        }
      };
    }
    if (!store.walletTransactions) store.walletTransactions = [];
    if (!store.payouts) store.payouts = [];
    if (!store.notifications) store.notifications = [];

    // Dọn số dư ảo cũ nếu trước đó là số mặc định chưa từng có giao dịch
    if (
      store.walletTransactions.length === 0 &&
      store.payouts.length === 0 &&
      store.wallet.availableBalance === 1368922
    ) {
      store.wallet.availableBalance = 0;
      store.wallet.pendingBalance = 0;
    }

    const isPendingTarget = targetBalance === 'pending';
    if (isPendingTarget) {
      store.wallet.pendingBalance = (store.wallet.pendingBalance || 0) + grantAmount;
    } else {
      store.wallet.availableBalance = (store.wallet.availableBalance || 0) + grantAmount;
    }

    const adminEmail = req.user?.email || 'Admin';
    const txReason = (reason && reason.trim()) || 'Admin FoodFast tặng tiền / cấp ngân sách kiểm thử cho quán';
    const txCode = 'GRANT-' + Math.floor(100000 + Math.random() * 900000);

    store.walletTransactions.unshift({
      id: 'TX_GRANT_' + Date.now(),
      code: txCode,
      type: 'ADMIN_GRANT',
      amount: grantAmount,
      desc: txReason,
      status: 'SUCCESS',
      createdBy: adminEmail,
      createdAt: new Date()
    });

    const grantNotification = buildNotification({
      type: 'WALLET',
      title: `Quán nhận +${grantAmount.toLocaleString('vi-VN')} đ vào Ví đối tác từ Admin`,
      content: `Quản trị viên FoodFast (${adminEmail}) đã chuyển +${grantAmount.toLocaleString('vi-VN')} đ vào ${
        isPendingTarget ? 'Số dư chờ xử lý' : 'Số dư khả dụng'
      } của quán.\nLý do: ${txReason}\nMã giao dịch: ${txCode}`,
      meta: { code: txCode, amount: grantAmount, targetBalance }
    });
    store.notifications.unshift(grantNotification);

    await store.save();
    await invalidateRestaurantCache(store._id.toString());
    emitStoreUpdate({ store, event: 'wallet.granted', notification: grantNotification, includePublic: false });

    return res.status(200).json({
      success: true,
      message: `Đã tặng +${grantAmount.toLocaleString('vi-VN')} đ vào Ví của quán [${store.name}] thành công!`,
      data: store
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi tặng tiền cho quán: ' + error.message });
  }
};

// =============================================================================
// INTERNAL SERVICE-TO-SERVICE ENDPOINTS CHO RESTAURANT SERVICE (ZERO useDb)
// =============================================================================

// 16.1 Internal: Lấy thông tin chi tiết & menu của 1 quán (GET /api/v1/stores/internal/:id)
exports.internalGetStoreById = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ success: false, message: 'Thiếu ID cửa hàng' });
    let store = null;
    try {
      store = await Restaurant.findById(id).lean();
    } catch (castErr) {
      if (castErr.name === 'CastError') return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng' });
      throw castErr;
    }
    if (!store) return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng' });
    return res.status(200).json({ success: true, data: store });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 16.2 Internal: Kiểm tra userId có phải Chủ quán của restaurantId (GET /api/v1/stores/internal/owner-check)
exports.internalCheckStoreOwner = async (req, res) => {
  try {
    const restaurantId = String(req.query?.restaurantId || '').trim();
    const userId = String(req.query?.userId || '').trim();
    if (!restaurantId || !userId) {
      return res.status(200).json({ success: true, isOwner: false });
    }
    let matched = null;
    try {
      matched = await Restaurant.findOne({ _id: restaurantId, ownerId: userId }).select('_id ownerId').lean();
    } catch (castErr) {
      if (castErr.name === 'CastError') matched = null;
      else throw castErr;
    }
    return res.status(200).json({ success: true, isOwner: Boolean(matched) });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 16.3 Internal: Tra cứu danh sách quán theo danh sách ownerId / email (POST /api/v1/stores/internal/by-owners)
exports.internalGetStoresByOwners = async (req, res) => {
  try {
    const userIds = Array.isArray(req.body?.userIds)
      ? req.body.userIds.map((id) => String(id).trim()).filter(Boolean)
      : [];
    const emails = Array.isArray(req.body?.emails)
      ? req.body.emails.map((e) => String(e).toLowerCase().trim()).filter(Boolean)
      : [];
    if (userIds.length === 0 && emails.length === 0) {
      return res.status(200).json({ success: true, stores: [] });
    }

    const orFilters = [];
    if (userIds.length > 0) orFilters.push({ ownerId: { $in: userIds } });
    if (emails.length > 0) orFilters.push({ repEmail: { $in: emails }, ownerId: { $in: [null, ''] } });

    const stores = await Restaurant.find({ $or: orFilters })
      .select('_id name status phone repPhone repEmail ownerId city')
      .lean();

    return res.status(200).json({ success: true, stores: stores || [] });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
