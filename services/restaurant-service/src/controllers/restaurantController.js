const Restaurant = require('../models/Restaurant');
const CustomerNotification = require('../models/CustomerNotification');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { getCache, setCache, deleteCache, invalidateRestaurantCache, TTL } = require('../../redis');
const { calculateMerchantSettlement } = require('../utils/settlementEngine');
const { subscribe, emitStoreUpdate, emitUserEvent, broadcastAdminEvent, broadcastPublicEvent } = require('../utils/realtimeHub');
const { JWT_SECRET, resolveJwtSecret } = require('../middlewares/authMiddleware');
const { uploadToCloudinary } = require('../utils/cloudinary');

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

function getAuthenticatedUserId(req) {
  return String(req.user?.userId || req.user?.id || req.user?._id || '').trim();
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
        const safeCached = sanitizeStoreForClient(cachedData);
        console.log(`[restaurantController] ⚡ [Cache Hit] Lấy danh sách ${safeCached.length} quán ăn từ Redis [${CACHE_KEY}]`);
        return res.status(200).json({
          success: true,
          source: 'cache',
          count: safeCached.length,
          city: city || 'all',
          data: safeCached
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
    const safeRestaurants = sanitizeStoreForClient(restaurants);

    // 1.3 Lưu vào Redis Cache với TTL = 3600 giây (1 tiếng)
    await setCache(CACHE_KEY, safeRestaurants, TTL);

    return res.status(200).json({
      success: true,
      source: 'database',
      count: safeRestaurants.length,
      city: city || 'all',
      data: safeRestaurants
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
    const CACHE_KEY = `menu:${id}`;

    // 2.1 Kiểm tra Cache trong Redis
    const cachedRestaurant = await getCache(CACHE_KEY);
    if (cachedRestaurant) {
      console.log(`[restaurantController] ⚡ [Cache Hit] Lấy chi tiết quán & menu [${id}] từ Redis`);
      return res.status(200).json({
        success: true,
        source: 'cache',
        data: sanitizeStoreForClient(cachedRestaurant)
      });
    }

    // 2.2 Cache Miss: Truy vấn từ MongoDB Atlas
    console.log(`[restaurantController] 🔍 [Cache Miss] Truy vấn quán [${id}] từ MongoDB Atlas...`);
    const restaurant = await Restaurant.findById(id);

    if (!restaurant) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy nhà hàng với ID: ${id}`
      });
    }

    const safeRestaurant = sanitizeStoreForClient(restaurant);
    // 2.3 Lưu vào Redis Cache với TTL = 3600s
    await setCache(CACHE_KEY, safeRestaurant, TTL);

    return res.status(200).json({
      success: true,
      source: 'database',
      data: safeRestaurant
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
    const { name, address, phone, rating, menuItems, latitude, longitude, prep_time } = req.body;

    if (!name || !address || !phone) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp đầy đủ: name, address, phone'
      });
    }

    const newRestaurant = new Restaurant({
      name,
      address,
      phone,
      rating: rating || 5.0,
      latitude: latitude !== undefined ? Number(latitude) : 10.7769,
      longitude: longitude !== undefined ? Number(longitude) : 106.7009,
      prep_time: prep_time !== undefined ? Number(prep_time) : 15,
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

// 4. Cập nhật thông tin quán ăn / menu (PUT) + Tự động xóa cache (Chống IDOR & Mass Assignment)
exports.updateRestaurant = async (req, res) => {
  try {
    const { id } = req.params;
    const existingStore = await Restaurant.findById(id);
    if (!existingStore) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy nhà hàng với ID: ${id}`
      });
    }

    const isAdmin = req.user?.role === 'ADMIN';
    const callerId = String(req.user?.userId || req.user?.id || '');
    if (!isAdmin && String(existingStore.ownerId || '') !== callerId) {
      return res.status(403).json({
        success: false,
        message: 'Quyền truy cập bị từ chối: Chỉ chủ quán hoặc Quản trị viên mới được cập nhật cửa hàng này.'
      });
    }

    const rawBody = req.body && typeof req.body === 'object' ? { ...req.body } : {};
    const PROTECTED_FIELDS = [
      '_id',
      'ownerId',
      'wallet',
      'walletTransactions',
      'payouts',
      'commissionRate',
      'rating',
      'review_count',
      'completed_orders',
      'status',
      'isBanned',
      'banReason',
      'banExpiresAt',
      'notifications'
    ];
    if (!isAdmin) {
      for (const field of PROTECTED_FIELDS) {
        delete rawBody[field];
      }
    }

    const updatedRestaurant = await Restaurant.findByIdAndUpdate(id, { $set: rawBody }, { new: true });
    if (!updatedRestaurant) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy nhà hàng với ID: ${id}`
      });
    }

    await invalidateRestaurantCache(id);
    emitStoreUpdate({ store: updatedRestaurant, event: 'store.updated', includePublic: true });

    return res.status(200).json({
      success: true,
      message: 'Cập nhật nhà hàng thành công! Đã invalidate cache Redis.',
      data: updatedRestaurant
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

    // Chỉ chọn các trường cần thiết, bỏ qua mảng menuItems và giao dịch nặng
    let store = await Restaurant.findOne({ ownerId: userId })
      .select('_id status name ownerId phone city')
      .lean();

    let userRoleInStore = 'OWNER';

    // Nếu không sở hữu quán, kiểm tra xem có phải nhân viên đang hoạt động (ACTIVE) của quán nào không
    if (!store) {
      const staffStore = await Restaurant.findOne({
        staff: { $elemMatch: { userId: userId, status: 'ACTIVE' } }
      })
        .select('_id status name ownerId phone city staff')
        .lean();

      if (staffStore) {
        store = staffStore;
        const matchingStaff = (staffStore.staff || []).find(
          (s) => s.userId === userId && s.status === 'ACTIVE'
        );
        userRoleInStore = matchingStaff ? matchingStaff.role : 'STAFF';
      }
    }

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
      growthPackage,
      packagePrice,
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
        const activeSecret = typeof resolveJwtSecret === 'function' ? resolveJwtSecret() : JWT_SECRET;
        const decodedProof = jwt.verify(storePhoneProofToken, activeSecret);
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

    if (!isStorePhoneVerified && process.env.REQUIRE_PHONE_VERIFICATION === 'true') {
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
      citizenIdPlace: citizenIdPlace || '',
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
      cuisineTypes: cuisineTypes || ['Món Việt'],
      featuredDishes: featuredDishes || [],
      parkingFee: parkingFee || 'Miễn phí',
      menuImages: menuImages || [],
      growthPackage: growthPackage || 'FREE',
      packagePrice: packagePrice || 0,
      paymentStatus: (packagePrice > 0) ? 'PAID' : 'FREE',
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

// 7. Lấy thông tin quán của người dùng hiện tại (Hỗ trợ cả Chủ quán & Nhân viên được duyệt)
exports.getMyStore = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    let store = await Restaurant.findOne({ ownerId: userId });
    let userRoleInStore = 'OWNER';

    if (!store) {
      // Tìm xem có phải nhân viên ACTIVE của quán nào không
      store = await Restaurant.findOne({
        staff: { $elemMatch: { userId: userId, status: 'ACTIVE' } }
      });
      if (store) {
        const staffObj = (store.staff || []).find(
          (s) => s.userId === userId && s.status === 'ACTIVE'
        );
        userRoleInStore = staffObj ? staffObj.role : 'STAFF';
      }
    }

    if (!store) {
      return res.status(404).json({
        success: false,
        message: 'Bạn chưa có cửa hàng nào hoặc chưa được phân quyền vào cửa hàng.'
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

    return res.status(200).json({
      success: true,
      data: sanitizeStoreForClient(store),
      userRoleInStore,
      isOwner: userRoleInStore === 'OWNER'
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy thông tin quán: ' + error.message });
  }
};

// 8. Cập nhật thông tin quán của người dùng hiện tại
exports.updateMyStore = async (req, res) => {
  try {
    const userId = req.user.userId;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng của bạn.' });
    }

    if (req.body.image && typeof req.body.image === 'string' && req.body.image.startsWith('data:image/')) {
      try {
        const up = await uploadToCloudinary(req.body.image, { folder: 'foodfast/stores' });
        req.body.image = up.secure_url;
      } catch (err) {
        console.warn('[Store] Upload store image to Cloudinary failed:', err.message);
      }
    }
    if (req.body.coverImage && typeof req.body.coverImage === 'string' && req.body.coverImage.startsWith('data:image/')) {
      try {
        const up = await uploadToCloudinary(req.body.coverImage, { folder: 'foodfast/stores' });
        req.body.coverImage = up.secure_url;
      } catch (err) {
        console.warn('[Store] Upload store cover to Cloudinary failed:', err.message);
      }
    }

    const allowedUpdates = [
      'name', 'phone', 'address', 'image', 'coverImage',
      'latitude', 'longitude', 'prep_time',
      'operatingHours', 'parkingFee', 'serviceTypes', 'cuisineTypes', 'featuredDishes'
    ];
    allowedUpdates.forEach((field) => {
      if (req.body[field] !== undefined) {
        store[field] = req.body[field];
      }
    });

    const updated = await store.save();
    await invalidateRestaurantCache(updated._id.toString());
    emitStoreUpdate({ store: updated, event: 'store.updated', includePublic: true });

    return res.status(200).json({
      success: true,
      message: 'Cập nhật thông tin cửa hàng thành công!',
      data: updated
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi cập nhật quán: ' + error.message });
  }
};

// 9. Thêm món ăn vào thực đơn quán của tôi (kèm cấu hình kích cỡ & tùy chọn do quán thiết lập)
exports.addMenuItem = async (req, res) => {
  try {
    const userId = req.user.userId;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng của bạn.' });
    }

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
    const userId = req.user.userId;
    const { itemId } = req.params;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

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
    const userId = req.user.userId;
    const { itemId } = req.params;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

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
exports.adminGetRestaurants = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.max(1, parseInt(req.query.limit) || 10);
    const skip = (page - 1) * limit;

    const { search, status, sortBy = 'createdAt', sortOrder = 'desc' } = req.query;

    const query = {};
    if (search) {
      query.$or = [
        { name: { $regex: search, $options: 'i' } },
        { address: { $regex: search, $options: 'i' } },
        { phone: { $regex: search, $options: 'i' } },
        { representativeName: { $regex: search, $options: 'i' } },
        { repEmail: { $regex: search, $options: 'i' } }
      ];
    }
    if (status && status !== 'ALL') {
      query.status = status;
    }

    const sort = {};
    sort[sortBy] = sortOrder === 'asc' ? 1 : -1;

    const [stores, total] = await Promise.all([
      Restaurant.find(query).sort(sort).skip(skip).limit(limit),
      Restaurant.countDocuments(query)
    ]);

    return res.status(200).json({
      success: true,
      data: stores,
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
    const ownerId = getAuthenticatedUserId(req);
    const store = await Restaurant.findOne({ ownerId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng của bạn.' });
    }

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
    const ownerId = getAuthenticatedUserId(req);
    const store = await Restaurant.findOne({ ownerId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng của bạn.' });
    }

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
    const ownerId = getAuthenticatedUserId(req);
    const channels = ownerId ? [`merchant:${ownerId}`] : [];
    const store = ownerId ? await Restaurant.findOne({ ownerId }).select('_id') : null;
    if (store && store._id) {
      channels.push(`store:${store._id.toString()}`);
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
  const userId = req.query?.userId ? String(req.query.userId) : (req.user?.userId || req.user?.id || null);
  const channels = ['public'];
  if (storeId) channels.push(`store:${storeId}`);
  if (userId) channels.push(`user:${userId}`);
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
    emitStoreUpdate({ store, storeId: id, event: 'store.deleted', includePublic: true });

    return res.status(200).json({
      success: true,
      message: `Đã xóa quán [${store.name}] thành công!`
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa quán: ' + error.message });
  }
};

// -----------------------------------------------------------------------------
// CÁC HÀM PHỤC VỤ VẬN HÀNH ĐỐI TÁC CHỦ QUÁN (FOODFAST PARTNER SPEC)
// -----------------------------------------------------------------------------

// 16. Bật/Tắt nhanh trạng thái Còn món / Hết món (1-Touch Availability Toggle)
exports.toggleMenuItemAvailability = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { itemId } = req.params;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }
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
    const userId = req.user.userId;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }
    const { operatingStatus, weeklySchedule, specialSchedules } = req.body;
    if (operatingStatus) {
      store.operatingStatus = {
        ...(store.operatingStatus || {}),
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

// 18. Quản lý Danh mục món & Thứ tự danh mục (Module 2)
exports.manageCategories = async (req, res) => {
  try {
    const userId = req.user.userId;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }
    const { categories } = req.body;
    if (categories && Array.isArray(categories)) {
      store.categories = categories;
      await store.save();
      await invalidateRestaurantCache(store._id.toString());
      emitStoreUpdate({ store, event: 'store.menu_updated', includePublic: true });
    }
    return res.status(200).json({
      success: true,
      message: 'Cập nhật danh mục thực đơn thành công!',
      data: store.categories
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 19. Quản lý Nhóm Topping & Tùy chọn độc lập của Quán (Module 2)
exports.manageToppingGroups = async (req, res) => {
  try {
    const userId = req.user.userId;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }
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

// 20. Quản lý Nhân viên của Quán (Module 4 - Người dùng thật & Xác nhận gia nhập)

async function lookupUserByPhoneViaAuth(localPhone) {
  const isCloudProd = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL || process.env.NODE_ENV === 'production');
  const authUrl = (process.env.AUTH_SERVICE_URL || (isCloudProd ? 'https://food-delivery-auth-service-mcmn.onrender.com' : 'http://localhost:3005')).replace(/\/+$/, '');
  const authMw = require('../middlewares/authMiddleware');
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), process.env.NODE_ENV === 'test' ? 3500 : 25000);
  try {
    const headers = typeof authMw.buildInternalServiceHeaders === 'function'
      ? authMw.buildInternalServiceHeaders({ Accept: 'application/json' })
      : { Accept: 'application/json' };
    const secret = String(process.env.INTERNAL_API_SECRET || process.env.INTERNAL_SERVICE_SECRET || '').trim();
    if (secret) {
      headers['x-internal-secret'] = secret;
    }
    const resp = await fetch(
      `${authUrl}/api/v1/auth/internal/users/by-phone?phone=${encodeURIComponent(localPhone)}`,
      { headers, signal: controller.signal }
    );
    clearTimeout(timeoutId);
    if (resp.status === 404) {
      return { notFound: true, user: null };
    }
    if (!resp.ok) {
      return { error: `Auth Service phản hồi HTTP ${resp.status}`, statusCode: 503 };
    }
    const payload = await resp.json();
    if (!payload?.success || !payload?.data) {
      return { notFound: true, user: null };
    }
    return { notFound: false, user: payload.data };
  } catch (err) {
    clearTimeout(timeoutId);
    return { error: 'Không thể kết nối Auth Service để tra cứu tài khoản: ' + err.message, statusCode: 503 };
  }
}

// 20.1 Tra cứu thông tin người dùng thật theo Số Điện Thoại trước khi gửi lời mời (GET /my-store/staff/lookup)
exports.lookupStaffUser = async (req, res) => {
  try {
    const rawPhone = String(req.query.phone || '').trim();
    const norm = normalizeVietnamPhone(rawPhone);
    if (!norm.valid) {
      return res.status(400).json({ success: false, message: norm.reason });
    }

    const lookup = await lookupUserByPhoneViaAuth(norm.local);
    if (lookup.error) {
      return res.status(lookup.statusCode || 503).json({ success: false, message: lookup.error });
    }
    if (lookup.notFound || !lookup.user) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy tài khoản người dùng với số điện thoại ${norm.local}. Vui lòng yêu cầu nhân viên đăng ký tài khoản FoodFast trước.`
      });
    }

    const userDoc = lookup.user;
    return res.status(200).json({
      success: true,
      data: {
        userId: String(userDoc.userId || userDoc._id),
        name: userDoc.name || 'Người dùng',
        phone: userDoc.phone,
        email: userDoc.email || '',
        avatar: userDoc.avatar || '',
        phoneVerified: !!userDoc.phoneVerified
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi tra cứu người dùng: ' + error.message });
  }
};

// 20.2 Gửi lời mời làm nhân viên tới người dùng thật sở hữu SĐT (POST /my-store/staff/invite)
exports.inviteStaff = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    const { phone, role = 'STAFF', scope = 'ALL' } = req.body;
    const norm = normalizeVietnamPhone(String(phone || ''));
    if (!norm.valid) {
      return res.status(400).json({ success: false, message: norm.reason });
    }

    const lookup = await lookupUserByPhoneViaAuth(norm.local);
    if (lookup.error) {
      return res.status(lookup.statusCode || 503).json({ success: false, message: lookup.error });
    }
    const targetUser = lookup.user;

    if (lookup.notFound || !targetUser) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy tài khoản người dùng với số điện thoại ${norm.local}. Vui lòng yêu cầu nhân viên đăng ký tài khoản FoodFast trước.`
      });
    }

    const targetUserIdStr = String(targetUser.userId || targetUser._id);
    if (targetUserIdStr === store.ownerId.toString()) {
      return res.status(400).json({
        success: false,
        message: 'Bạn là chủ cửa hàng, không thể tự gửi lời mời làm nhân viên cho chính mình.'
      });
    }

    if (!Array.isArray(store.staff)) {
      store.staff = [];
    }

    // Dọn dẹp các nhân viên ảo không có userId
    store.staff = store.staff.filter((s) => s.userId && !s.userId.startsWith('staff_'));

    // Kiểm tra xem đã có bản ghi nhân viên chưa
    const existingIndex = store.staff.findIndex(
      (s) => (s.userId && s.userId.toString() === targetUserIdStr) || s.phone === norm.local
    );

    if (existingIndex !== -1) {
      const existing = store.staff[existingIndex];
      if (existing.status === 'ACTIVE') {
        return res.status(400).json({
          success: false,
          message: `Người dùng ${targetUser.name} (${norm.local}) đã là nhân viên đang hoạt động của quán.`
        });
      }
      if (existing.status === 'PENDING') {
        return res.status(400).json({
          success: false,
          message: `Lời mời làm việc đã được gửi tới ${targetUser.name} (${norm.local}) và đang chờ người dùng phản hồi.`
        });
      }
      // Nếu là REJECTED thì xóa bản ghi cũ để gửi lại lời mời mới
      store.staff.splice(existingIndex, 1);
    }

    const invitationId = `staff_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
    const newStaffItem = {
      id: invitationId,
      userId: targetUserIdStr,
      name: targetUser.name || 'Người dùng',
      phone: targetUser.phone,
      email: targetUser.email || '',
      avatar: targetUser.avatar || '',
      role: role || 'STAFF',
      scope: scope || 'ALL',
      status: 'PENDING',
      invitedAt: new Date(),
      respondedAt: null
    };

    store.staff.push(newStaffItem);
    await store.save();

    // Tạo thông báo chuông cho nhân viên được mời
    const roleLabels = {
      MANAGER: 'Quản lý (Manager)',
      CASHIER: 'Thu ngân (Cashier)',
      CHEF: 'Bếp (Chef)',
      STAFF: 'Nhân viên (Staff)'
    };
    const roleText = roleLabels[role] || 'Nhân viên';

    try {
      await CustomerNotification.create({
        userId: targetUserIdStr,
        orderId: `staff_invitation_${invitationId}`,
        storeId: store._id,
        storeName: store.name,
        storeImage: store.image || '',
        type: 'STAFF_INVITATION',
        staffRole: role,
        staffId: invitationId,
        title: `Lời mời làm việc tại quán ${store.name}`,
        content: `Quán "${store.name}" vừa gửi lời mời bạn tham gia đội ngũ nhân viên với vị trí [${roleText}]. Hãy xác nhận để gia nhập quán nhé!`,
        rewardCoins: 0,
        isRead: false,
        isCompleted: false,
        expiresAt: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
      });

      emitUserEvent(targetUserIdStr, 'notification.created', {
        type: 'STAFF_INVITATION',
        storeId: store._id.toString(),
        storeName: store.name,
        role: roleText
      });
    } catch (notifErr) {
      console.warn('[Staff] Lỗi tạo thông báo chuông cho nhân viên:', notifErr.message);
    }

    emitStoreUpdate({ store, event: 'store.staff_updated' });

    return res.status(200).json({
      success: true,
      message: `Đã gửi lời mời làm ${roleText} tới ${targetUser.name} (${norm.local}) thành công! Đang chờ nhân viên phản hồi chấp nhận.`,
      data: store.staff
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi gửi lời mời nhân viên: ' + error.message });
  }
};

// 20.3 Người dùng phản hồi Lời mời làm nhân viên: Chấp nhận (ACCEPT) hoặc Từ chối (REJECT) (POST /staff/respond-invitation)
exports.respondStaffInvitation = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const { storeId, staffId, action } = req.body;

    if (!storeId || !action || !['ACCEPT', 'REJECT'].includes(action)) {
      return res.status(400).json({
        success: false,
        message: 'Dữ liệu không hợp lệ. action phải là ACCEPT hoặc REJECT.'
      });
    }

    const store = await Restaurant.findById(storeId);
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    if (!Array.isArray(store.staff)) {
      store.staff = [];
    }

    // Tìm bản ghi nhân viên khớp với user hiện tại
    const staffIndex = store.staff.findIndex(
      (s) =>
        (staffId && s.id === staffId && s.userId === userId) ||
        (!staffId && s.userId === userId && s.status === 'PENDING')
    );

    if (staffIndex === -1) {
      return res.status(404).json({
        success: false,
        message: 'Không tìm thấy lời mời làm việc tương ứng với tài khoản của bạn.'
      });
    }

    const staffItem = store.staff[staffIndex];
    if (action === 'ACCEPT') {
      staffItem.status = 'ACTIVE';
      staffItem.respondedAt = new Date();

      if (!Array.isArray(store.notifications)) store.notifications = [];
      store.notifications.unshift({
        id: `notif_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
        type: 'SYSTEM',
        title: 'Nhân viên mới đã đồng ý gia nhập!',
        content: `Người dùng ${staffItem.name} (${staffItem.phone}) đã chấp nhận lời mời làm [${staffItem.role === 'MANAGER' ? 'Quản lý' : 'Nhân viên'}] của quán.`,
        isRead: false,
        createdAt: new Date()
      });

      await store.save();

      // Cập nhật CustomerNotification
      await CustomerNotification.updateMany(
        { userId, storeId: store._id, type: 'STAFF_INVITATION' },
        { isCompleted: true, isRead: true }
      ).catch(() => {});

      emitStoreUpdate({ store, event: 'store.staff_updated' });

      return res.status(200).json({
        success: true,
        message: `Bạn đã chấp nhận lời mời và chính thức trở thành nhân viên quán "${store.name}"!`,
        data: staffItem
      });
    } else {
      // REJECT: Xóa bản ghi staff khỏi quán
      const staffName = staffItem.name;
      const staffPhone = staffItem.phone;
      store.staff.splice(staffIndex, 1);

      if (!Array.isArray(store.notifications)) store.notifications = [];
      store.notifications.unshift({
        id: `notif_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
        type: 'SYSTEM',
        title: 'Lời mời làm việc bị từ chối',
        content: `Người dùng ${staffName} (${staffPhone}) đã từ chối lời mời làm nhân viên của quán.`,
        isRead: false,
        createdAt: new Date()
      });

      await store.save();

      await CustomerNotification.updateMany(
        { userId, storeId: store._id, type: 'STAFF_INVITATION' },
        { isCompleted: true, isRead: true }
      ).catch(() => {});

      emitStoreUpdate({ store, event: 'store.staff_updated' });

      return res.status(200).json({
        success: true,
        message: `Bạn đã từ chối lời mời làm việc tại quán "${store.name}".`
      });
    }
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi phản hồi lời mời: ' + error.message });
  }
};

// 20.4 Xóa quyền nhân viên hoặc Hủy lời mời đang chờ (DELETE /my-store/staff/:staffId)
exports.deleteStaff = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    const { staffId } = req.params;
    if (!Array.isArray(store.staff)) store.staff = [];

    const prevLen = store.staff.length;
    store.staff = store.staff.filter((s) => s.id !== staffId && String(s._id) !== staffId);

    if (store.staff.length === prevLen) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy nhân viên cần xóa.' });
    }

    await store.save();
    emitStoreUpdate({ store, event: 'store.staff_updated' });

    return res.status(200).json({
      success: true,
      message: 'Đã xóa tài khoản nhân viên / Hủy lời mời thành công!',
      data: store.staff
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa nhân viên: ' + error.message });
  }
};

// 20.5 Lấy danh sách lời mời làm việc gửi tới tài khoản người dùng hiện tại (GET /staff/my-invitations)
exports.getMyStaffInvitations = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Chưa đăng nhập.' });
    }

    const stores = await Restaurant.find({
      'staff.userId': userId,
      'staff.status': 'PENDING'
    }).select('_id name image address phone staff').lean();

    const invitations = [];
    stores.forEach((st) => {
      (st.staff || []).forEach((item) => {
        if (item.userId === userId && item.status === 'PENDING') {
          invitations.push({
            invitationId: item.id || String(item._id),
            storeId: st._id,
            storeName: st.name,
            storeImage: st.image || '',
            storeAddress: st.address || '',
            role: item.role,
            invitedAt: item.invitedAt || item.createdAt
          });
        }
      });
    });

    return res.status(200).json({
      success: true,
      count: invitations.length,
      data: invitations
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi lấy danh sách lời mời: ' + error.message });
  }
};

// 20.6 Quản lý Nhân viên của Quán (Module 4) - Cập nhật đồng bộ & dọn sạch nhân viên ảo
exports.manageStaff = async (req, res) => {
  try {
    const userId = getAuthenticatedUserId(req);
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }
    const { staff } = req.body;
    if (staff && Array.isArray(staff)) {
      // Giữ lại các nhân viên hợp lệ (có userId thật trên hệ thống)
      store.staff = staff.filter((s) => s.userId && !s.userId.startsWith('staff_'));
      await store.save();
      emitStoreUpdate({ store, event: 'store.staff_updated' });
    } else {
      // Dọn sạch nhân viên ảo cũ không có userId thật
      if (Array.isArray(store.staff)) {
        const cleaned = store.staff.filter((s) => s.userId && !s.userId.startsWith('staff_'));
        if (cleaned.length !== store.staff.length) {
          store.staff = cleaned;
          await store.save();
        }
      }
    }
    return res.status(200).json({
      success: true,
      message: 'Cập nhật danh sách nhân viên thành công!',
      data: store.staff
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

function hashWalletPin(pin) {
  const crypto = require('crypto');
  return crypto.createHash('sha256').update(`foodfast_wallet_pin:${String(pin)}`).digest('hex');
}

function verifyWalletPin(inputPin, storedHashOrPin) {
  const crypto = require('crypto');
  const cleanInput = String(inputPin || '');
  if (!storedHashOrPin) {
    return cleanInput === '123456';
  }
  const storedStr = String(storedHashOrPin);
  if (/^[a-f0-9]{64}$/i.test(storedStr)) {
    const candidate = hashWalletPin(cleanInput);
    const a = Buffer.from(candidate, 'utf-8');
    const b = Buffer.from(storedStr, 'utf-8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return cleanInput === storedStr;
}

function sanitizeWalletForClient(walletObj = {}) {
  const raw = typeof walletObj.toObject === 'function' ? walletObj.toObject() : { ...walletObj };
  const hasPin = Boolean(raw.walletPinHash || raw.hasPin);
  delete raw.walletPinHash;
  return {
    ...raw,
    hasPin
  };
}

function sanitizeStoreForClient(store) {
  if (!store) return store;
  if (Array.isArray(store)) {
    return store.map((item) => sanitizeStoreForClient(item));
  }
  const raw = typeof store.toObject === 'function' ? store.toObject() : { ...store };
  if (raw.wallet && typeof raw.wallet === 'object') {
    raw.wallet = sanitizeWalletForClient(raw.wallet);
  }
  return raw;
}

// 21. Quản lý Ví đối tác, Rút tiền thủ công & PIN bảo mật (Module 5)
exports.manageWallet = async (req, res) => {
  try {
    const userId = req.user.userId;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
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
    } else if (
      (!store.walletTransactions || store.walletTransactions.length === 0) &&
      (!store.payouts || store.payouts.length === 0) &&
      store.wallet.availableBalance === 1368922 &&
      store.wallet.pendingBalance === 327850
    ) {
      store.wallet.availableBalance = 0;
      store.wallet.pendingBalance = 0;
      await store.save();
    }

    const { action, amount, pin, newPin, bankAccount } = req.body || {};

    if (action === 'set_pin') {
      if (!newPin || !/^\d{6}$/.test(String(newPin))) {
        return res.status(400).json({ success: false, message: 'Mã PIN bảo mật phải gồm đúng 6 chữ số.' });
      }
      store.wallet.walletPinHash = hashWalletPin(newPin);
      store.wallet.failedPinAttempts = 0;
      store.wallet.pinLockedUntil = null;
      await store.save();
      emitStoreUpdate({ store, event: 'wallet.updated' });
      return res.status(200).json({ success: true, message: 'Thiết lập mã PIN rút tiền 6 số thành công!' });
    }

    if (action === 'update_bank') {
      if (bankAccount) {
        store.wallet.bankAccount = { ...store.wallet.bankAccount, ...bankAccount };
        await store.save();
        emitStoreUpdate({ store, event: 'wallet.updated' });
      }
      return res.status(200).json({
        success: true,
        message: 'Cập nhật thông tin tài khoản ngân hàng thành công!',
        data: store.wallet.bankAccount
      });
    }

    if (action === 'withdraw') {
      if (store.wallet.pinLockedUntil && new Date(store.wallet.pinLockedUntil) > new Date()) {
        return res.status(429).json({
          success: false,
          message: 'Ví tạm khóa rút tiền 15 phút do nhập sai mã PIN quá 5 lần liên tiếp. Vui lòng thử lại sau.'
        });
      }

      const withdrawAmount = Number(amount);
      if (!withdrawAmount || withdrawAmount < 100000) {
        return res.status(400).json({ success: false, message: 'Số tiền rút tối thiểu là 100.000đ.' });
      }

      if (withdrawAmount > (store.wallet.availableBalance || 0)) {
        return res.status(400).json({ success: false, message: 'Số dư khả dụng không đủ để thực hiện yêu cầu rút tiền.' });
      }

      const isPinValid = verifyWalletPin(pin, store.wallet.walletPinHash);
      if (!isPinValid) {
        store.wallet.failedPinAttempts = (store.wallet.failedPinAttempts || 0) + 1;
        if (store.wallet.failedPinAttempts >= 5) {
          store.wallet.pinLockedUntil = new Date(Date.now() + 15 * 60 * 1000);
          await store.save();
          return res.status(429).json({
            success: false,
            message: 'Bạn đã nhập sai mã PIN 5/5 lần. Ví rút tiền đã tạm khóa trong 15 phút để bảo vệ tài sản.'
          });
        }
        await store.save();
        return res.status(400).json({
          success: false,
          message: `Mã PIN bảo mật không chính xác (Đã thử sai ${store.wallet.failedPinAttempts}/5 lần).`
        });
      }

      // Tự động nâng cấp mã PIN chữ rõ cũ sang SHA-256 nếu có
      if (store.wallet.walletPinHash && !/^[a-f0-9]{64}$/i.test(String(store.wallet.walletPinHash))) {
        store.wallet.walletPinHash = hashWalletPin(pin);
      }

      store.wallet.availableBalance -= withdrawAmount;
      store.wallet.failedPinAttempts = 0;
      store.wallet.pinLockedUntil = null;

      const payoutRecord = {
        id: 'WD_' + Date.now(),
        code: 'WD-' + Math.floor(100000 + Math.random() * 900000),
        amount: withdrawAmount,
        status: 'PENDING',
        bankInfo: store.wallet.bankAccount || {
          bankName: store.bankName,
          accountNumber: store.bankAccountNumber,
          accountHolder: store.bankAccountHolder
        },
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
        desc: `Rút tiền thủ công về ${payoutRecord.bankInfo?.bankName || 'Ngân hàng'} (${payoutRecord.bankInfo?.accountNumber || 'N/A'})`,
        status: 'PENDING',
        createdBy: userId,
        createdAt: new Date()
      });

      await store.save();
      emitStoreUpdate({ store, event: 'wallet.withdrawn' });
      return res.status(200).json({
        success: true,
        message: 'Tạo yêu cầu rút tiền thành công! Tiền sẽ được chuyển về tài khoản ngân hàng từ 2 - 4 ngày làm việc.',
        data: {
          wallet: sanitizeWalletForClient(store.wallet),
          payout: payoutRecord,
          walletTransactions: store.walletTransactions
        }
      });
    }

    // Default: Trả về thông tin ví & sổ cái giao dịch thật (Ẩn tuyệt đối walletPinHash)
    return res.status(200).json({
      success: true,
      data: {
        wallet: sanitizeWalletForClient(store.wallet),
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
    const userId = req.user?.id || req.user?.userId || req.body?.userId || req.query?.userId;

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
    const userId = req.user?.id || req.user?.userId || req.query?.userId;

    if (!userId) {
      return res.status(200).json({ success: true, count: 0, data: [] });
    }

    const favorites = await Restaurant.find({
      likes: String(userId),
      $or: [{ status: 'ACTIVE' }, { status: { $exists: false } }]
    }).sort({ updatedAt: -1 });

    return res.status(200).json({
      success: true,
      count: favorites.length,
      data: sanitizeStoreForClient(favorites)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

async function fetchStoreOrdersFromOrderService(storeId, authHeader) {
  if (!storeId || typeof fetch !== 'function') return null;
  const isCloudProd = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL || process.env.NODE_ENV === 'production');
  const orderServiceUrl = (
    process.env.ORDER_SERVICE_URL ||
    (isCloudProd ? 'https://food-delivery-order-service-4yzg.onrender.com' : 'http://localhost:3002')
  ).replace(/\/+$/, '');
  const authMw = require('../middlewares/authMiddleware');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), process.env.NODE_ENV === 'test' ? 3500 : 25000);
  try {
    const headers = typeof authMw.buildInternalServiceHeaders === 'function'
      ? authMw.buildInternalServiceHeaders({ Accept: 'application/json' })
      : { Accept: 'application/json' };
    const secret = String(process.env.INTERNAL_API_SECRET || process.env.INTERNAL_SERVICE_SECRET || '').trim();
    if (secret) headers['x-internal-secret'] = secret;
    if (authHeader) headers.Authorization = authHeader;

    const resp = await fetch(
      `${orderServiceUrl}/api/v1/orders?restaurantId=${encodeURIComponent(String(storeId))}&limit=100`,
      { headers, signal: controller.signal }
    );
    clearTimeout(timer);
    if (!resp.ok) return null;
    const payload = await resp.json().catch(() => ({}));
    return Array.isArray(payload?.data) ? payload.data : null;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

// 22. Đồng bộ doanh thu thật & quyết toán đơn hàng hoàn tất vào Ví đối tác (Idempotent & Server-Authoritative)
exports.syncMyStoreSettlements = async (req, res) => {
  try {
    const userId = req.user.userId;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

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

    // TUYỆT ĐỐI không tin completedOrders hay reviewStats từ req.body phía client — truy vấn trực tiếp từ Order Service & DB Review
    const authoritativeOrders = await fetchStoreOrdersFromOrderService(store._id, req.headers.authorization);
    if (!authoritativeOrders) {
      return res.status(503).json({
        success: false,
        message: 'Không thể kết nối Order Service để đối soát đơn hàng thực tế lúc này.'
      });
    }

    const completedOrders = authoritativeOrders.filter(
      (ord) =>
        ord &&
        String(ord.restaurantId) === String(store._id) &&
        ['DELIVERED', 'COMPLETED'].includes(String(ord.status || '').toUpperCase())
    );
    const pendingOrders = authoritativeOrders.filter(
      (ord) =>
        ord &&
        String(ord.restaurantId) === String(store._id) &&
        ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'FINDING_DRIVER', 'DRIVER_ASSIGNED', 'DELIVERING'].includes(
          String(ord.status || '').toUpperCase()
        )
    );

    let settledNewCount = 0;

    for (const ord of completedOrders) {
      if (!ord || !ord._id) continue;

      const alreadySettled = store.walletTransactions.some(
        (tx) => tx.type === 'ORDER_SETTLEMENT' && String(tx.orderId) === String(ord._id)
      );
      if (!alreadySettled) {
        const hasCustomStoreRate =
          (store?.commissionRate !== undefined && store?.commissionRate !== null && Number(store.commissionRate) !== 0.25) ||
          (store?.merchantType && store.merchantType !== 'HOUSEHOLD');
        const s =
          !hasCustomStoreRate && ord.settlement && typeof ord.settlement.netMerchant === 'number'
            ? ord.settlement
            : calculateMerchantSettlement(ord, store);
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

    const realPending = pendingOrders.reduce((sum, ord) => {
      const net =
        ord.settlement && typeof ord.settlement.netMerchant === 'number'
          ? ord.settlement.netMerchant
          : calculateMerchantSettlement(ord, store).netMerchant;
      return sum + net;
    }, 0);
    store.wallet.pendingBalance = realPending;

    try {
      const Review = require('../models/Review');
      if (typeof Review.find === 'function') {
        const dbReviews = await Review.find({ store_id: store._id });
        if (Array.isArray(dbReviews)) {
          store.review_count = dbReviews.length;
          store.rating =
            dbReviews.length > 0
              ? Number((dbReviews.reduce((acc, r) => acc + (Number(r.rating) || 0), 0) / dbReviews.length).toFixed(1))
              : 0;
        }
      }
    } catch {}

    await store.save();
    await invalidateRestaurantCache(store._id.toString());
    if (settledNewCount > 0) {
      emitStoreUpdate({ store, event: 'wallet.settled', includePublic: true, extra: { settledNewCount } });
    }

    const sanitizedStore = typeof store.toObject === 'function' ? store.toObject() : { ...store };
    if (sanitizedStore.wallet) {
      sanitizedStore.wallet = sanitizeWalletForClient(sanitizedStore.wallet);
    }

    return res.status(200).json({
      success: true,
      settledNewCount,
      data: sanitizedStore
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
      data: sanitizeStoreForClient(store)
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi tặng tiền cho quán: ' + error.message });
  }
};
