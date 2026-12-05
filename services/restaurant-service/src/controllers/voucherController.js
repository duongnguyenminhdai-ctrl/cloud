const mongoose = require('mongoose');
const Voucher = require('../models/Voucher');
const Restaurant = require('../models/Restaurant');
const { client, decrQuota, incrQuota, setQuota } = require('../../redis');
const { broadcastAdminEvent, emitStoreUpdate } = require('../utils/realtimeHub');
const { uploadToCloudinary } = require('../utils/cloudinary');
const authMiddleware = require('../middlewares/authMiddleware');

function emitVoucherUpdate(action, voucher, store = null) {
  const storeId = voucher?.store_id ? String(voucher.store_id) : (store?._id ? String(store._id) : null);
  broadcastAdminEvent('voucher.updated', { action, code: voucher?.code, storeId });
  if (storeId) {
    emitStoreUpdate({
      store,
      storeId,
      event: 'voucher.updated',
      includePublic: true,
      extra: { action, code: voucher?.code }
    });
  }
}

/**
 * 1. Khởi tạo sẵn một số mã Voucher mẫu (Seed Data)
 */
async function seedDefaultVouchers() {
  try {
    const count = await Voucher.countDocuments();
    if (count === 0) {
      const defaultVouchers = [
        {
          code: 'FREESHIP50',
          title: 'Freeship 15.000đ cho đơn từ 50.000đ',
          issuer_type: 'PLATFORM',
          discount_type: 'FIXED_AMOUNT',
          discount_value: 15000,
          min_order_value: 50000,
          usage_limit: 500,
          used_count: 0,
          is_active: true
        },
        {
          code: 'QUANNGON20',
          title: 'Giảm 20% tối đa 40.000đ cho đơn từ 60.000đ',
          issuer_type: 'PLATFORM',
          discount_type: 'PERCENTAGE',
          discount_value: 20,
          max_discount_amount: 40000,
          min_order_value: 60000,
          usage_limit: 200,
          used_count: 0,
          is_active: true
        },
        {
          code: 'FOODFAST10',
          title: 'Giảm 10.000đ cho mọi đơn hàng',
          issuer_type: 'PLATFORM',
          discount_type: 'FIXED_AMOUNT',
          discount_value: 10000,
          min_order_value: 0,
          usage_limit: 1000,
          used_count: 0,
          is_active: true
        },
        {
          code: 'FREESHIP50K',
          title: 'Đại Tiệc FoodFast - Giảm 50%',
          issuer_type: 'PLATFORM',
          discount_type: 'PERCENTAGE',
          discount_value: 50,
          max_discount_amount: 50000,
          min_order_value: 0,
          usage_limit: 1000,
          used_count: 0,
          is_active: true,
          is_banner: true,
          banner_image: '/popups/foodfast-promo.jpg',
          banner_title: 'Đại Tiệc FoodFast - Giảm 50%',
          banner_description: 'Áp dụng cho tất cả quán ăn đối tác tại TP. Hồ Chí Minh & toàn quốc. Giảm tối đa 50.000đ cho đơn hàng đầu tiên!',
          banner_order: 1
        },
        {
          code: 'GIAM30K',
          title: 'Voucher Điểm Danh 25 Ngày - Giảm 30.000đ',
          issuer_type: 'PLATFORM',
          discount_type: 'FIXED_AMOUNT',
          discount_value: 30000,
          min_order_value: 0,
          usage_limit: 10000,
          used_count: 0,
          is_active: true
        }
      ];

      for (const v of defaultVouchers) {
        await Voucher.create(v);
        await setQuota(`voucher:quota:${v.code}`, v.usage_limit);
      }
      console.log('[Voucher] 🎫 Đã khởi tạo các voucher mẫu mặc định (kèm GIAM30K điểm danh) vào Database & Redis!');
    } else {
      // Đảm bảo voucher GIAM30K luôn tồn tại trên hệ thống
      const existsGiam30k = await Voucher.findOne({ code: 'GIAM30K' });
      if (!existsGiam30k) {
        await Voucher.create({
          code: 'GIAM30K',
          title: 'Voucher Điểm Danh 25 Ngày - Giảm 30.000đ',
          issuer_type: 'PLATFORM',
          discount_type: 'FIXED_AMOUNT',
          discount_value: 30000,
          min_order_value: 0,
          usage_limit: 10000,
          used_count: 0,
          is_active: true
        });
        await setQuota('voucher:quota:GIAM30K', 10000);
      }
    }
  } catch (err) {
    console.warn('[Voucher] Lỗi seed voucher:', err.message);
  }
}

seedDefaultVouchers().catch(() => {});

/**
 * Helper kiểm tra điều kiện áp dụng & tính số tiền chiết khấu Voucher (Dùng chung cho Preview & Redeem)
 */
async function evaluateVoucherEligibility(voucher, { total, store_id, currentUserId, authHeader }) {
  if (!voucher.is_active) {
    return { status: 400, message: 'Mã giảm giá này hiện đang tạm khóa hoặc đã ngưng hoạt động.' };
  }

  const now = new Date();
  if (voucher.start_date && now < new Date(voucher.start_date)) {
    return { status: 400, message: 'Mã giảm giá này chưa đến ngày kích hoạt.' };
  }

  if (voucher.end_date && now > new Date(voucher.end_date)) {
    return { status: 400, message: 'Mã giảm giá này đã hết hạn sử dụng.' };
  }

  // Kiểm tra quyền sở hữu đối với voucher cá nhân đích danh (SORRY- / THANKYOU-)
  if (voucher.user_id) {
    if (!currentUserId || String(voucher.user_id) !== String(currentUserId)) {
      return {
        status: 403,
        message: 'Mã giảm giá này được tặng riêng cho tài khoản khác, bạn không có quyền sử dụng.'
      };
    }
  }

  if (voucher.min_order_value && total < voucher.min_order_value) {
    return {
      status: 400,
      message: `Đơn hàng tối thiểu phải từ ${voucher.min_order_value.toLocaleString('vi-VN')} đ để áp dụng mã này.`
    };
  }

  if (voucher.issuer_type === 'STORE' && voucher.store_id) {
    if (!store_id || voucher.store_id.toString() !== store_id.toString()) {
      return { status: 400, message: 'Mã giảm giá này chỉ áp dụng cho quán ăn phát hành.' };
    }
  }

  if (voucher.code === 'GIAM30K') {
    let isEligible = false;
    if (currentUserId && typeof fetch === 'function') {
      try {
        const isCloudProd = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL || process.env.NODE_ENV === 'production');
        const authUrl = (process.env.AUTH_SERVICE_URL || (isCloudProd ? 'https://food-delivery-auth-service-mcmn.onrender.com' : 'http://localhost:3005')).replace(/\/+$/, '');
        const headers = typeof authMiddleware.buildInternalServiceHeaders === 'function'
          ? authMiddleware.buildInternalServiceHeaders({ Accept: 'application/json' })
          : { Accept: 'application/json' };
        const secret = String(process.env.INTERNAL_API_SECRET || process.env.INTERNAL_SERVICE_SECRET || '').trim();
        if (secret) headers['x-internal-secret'] = secret;
        if (authHeader) {
          headers.Authorization = authHeader;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), process.env.NODE_ENV === 'test' ? 3500 : 25000);
        const verifyRes = await fetch(
          `${authUrl}/api/v1/auth/checkin/verify-giam30k-eligibility?userId=${encodeURIComponent(String(currentUserId))}`,
          { headers, signal: controller.signal }
        );
        clearTimeout(timer);
        if (verifyRes.ok) {
          const payload = await verifyRes.json();
          isEligible = Boolean(payload?.eligible);
        }
      } catch (authErr) {
        console.warn('[Voucher] Lỗi xác thực GIAM30K qua auth-service:', authErr.message);
      }
    }

    if (!isEligible) {
      return {
        status: 403,
        message: 'Mã giảm giá GIAM30K là phần thưởng độc quyền từ tính năng Điểm Danh 25 Ngày. Bạn cần điểm danh đủ 25 ngày trong tháng để mở khóa mã này!'
      };
    }
  }

  let discountAmount = 0;
  if (voucher.discount_type === 'PERCENTAGE') {
    discountAmount = Math.round((total * voucher.discount_value) / 100);
    if (voucher.max_discount_amount && discountAmount > voucher.max_discount_amount) {
      discountAmount = voucher.max_discount_amount;
    }
  } else if (voucher.discount_type === 'FIXED_AMOUNT') {
    discountAmount = voucher.discount_value;
  }

  discountAmount = Math.min(discountAmount, total);
  const finalTotal = Math.max(0, total - discountAmount);

  return {
    ok: true,
    discountAmount,
    finalTotal
  };
}

/**
 * 2.0 POST /api/v1/vouchers/preview
 * Kiểm tra điều kiện & tính nhẩm số tiền giảm tại màn Checkout mà KHÔNG làm mất lượt dùng
 */
exports.previewVoucher = async (req, res) => {
  try {
    const { voucher_code, cart_total, store_id } = req.body;
    if (!voucher_code) {
      return res.status(400).json({ success: false, message: 'Vui lòng cung cấp mã voucher (voucher_code)' });
    }

    const total = Math.max(0, Number(cart_total) || 0);
    const cleanCode = voucher_code.trim().toUpperCase();
    const voucher = await Voucher.findOne({ code: cleanCode });
    if (!voucher) {
      return res.status(404).json({
        success: false,
        message: `Mã giảm giá "${cleanCode}" không tồn tại trên hệ thống.`
      });
    }

    const currentUserId = req.isInternal
      ? (req.body?.user_id || req.user?.userId || req.user?.id)
      : (req.user?.userId || req.user?.id);

    const check = await evaluateVoucherEligibility(voucher, {
      total,
      store_id,
      currentUserId,
      authHeader: req.headers.authorization
    });
    if (!check.ok) {
      return res.status(check.status).json({ success: false, message: check.message });
    }

    if ((voucher.used_count || 0) >= (voucher.usage_limit || 0)) {
      return res.status(400).json({
        success: false,
        message: `Mã giảm giá "${cleanCode}" đã hết lượt sử dụng!`
      });
    }

    return res.status(200).json({
      success: true,
      preview: true,
      message: `Mã [${voucher.code}] hợp lệ! Giảm dự kiến ${check.discountAmount.toLocaleString('vi-VN')} đ.`,
      data: {
        voucher_code: voucher.code,
        title: voucher.title,
        issuer_type: voucher.issuer_type,
        store_id: voucher.store_id || null,
        discount_type: voucher.discount_type,
        discount_value: voucher.discount_value,
        max_discount_amount: voucher.max_discount_amount || null,
        min_order_value: voucher.min_order_value || 0,
        discount_amount: check.discountAmount,
        original_total: total,
        final_total: check.finalTotal
      }
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi kiểm tra mã giảm giá: ' + error.message
    });
  }
};

/**
 * 2. POST /api/v1/vouchers/apply & /api/v1/vouchers/internal/redeem
 * Áp dụng & trừ lượt mã giảm giá kèm Concurrency Control nguyên tử qua Redis DECR/INCR & MongoDB
 */
exports.applyVoucher = async (req, res) => {
  try {
    const { voucher_code, cart_total, store_id, preview, dry_run } = req.body;
    if (preview === true || dry_run === true) {
      return exports.previewVoucher(req, res);
    }

    if (!voucher_code) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp mã voucher (voucher_code)'
      });
    }

    const total = Math.max(0, Number(cart_total) || 0);
    const cleanCode = voucher_code.trim().toUpperCase();

    const voucher = await Voucher.findOne({ code: cleanCode });
    if (!voucher) {
      return res.status(404).json({
        success: false,
        message: `Mã giảm giá "${cleanCode}" không tồn tại trên hệ thống.`
      });
    }

    // Chống giả mạo user_id từ bên ngoài: chỉ tin req.body.user_id khi gọi nội bộ x-internal-secret
    const currentUserId = req.isInternal
      ? (req.body?.user_id || req.user?.userId || req.user?.id)
      : (req.user?.userId || req.user?.id);

    const check = await evaluateVoucherEligibility(voucher, {
      total,
      store_id,
      currentUserId,
      authHeader: req.headers.authorization
    });
    if (!check.ok) {
      return res.status(check.status).json({
        success: false,
        message: check.message
      });
    }

    // Kiểm tra số lượng còn lại bằng Redis (Concurrency Control / Race Condition Prevention)
    const redisQuotaKey = `voucher:quota:${voucher.code}`;
    let decrementedRedis = false;

    if (client && client.isOpen) {
      const exists = typeof client.exists === 'function' ? await client.exists(redisQuotaKey) : 1;
      if (!exists) {
        const initialQuota = Math.max(0, voucher.usage_limit - voucher.used_count);
        await setQuota(redisQuotaKey, initialQuota);
      }

      const remaining = await decrQuota(redisQuotaKey);
      if (remaining !== null && remaining < 0) {
        await incrQuota(redisQuotaKey);
        return res.status(400).json({
          success: false,
          message: `Mã giảm giá "${cleanCode}" đã hết lượt sử dụng!`
        });
      }
      decrementedRedis = remaining !== null;
    } else if (voucher.used_count >= voucher.usage_limit) {
      return res.status(400).json({
        success: false,
        message: `Mã giảm giá "${cleanCode}" đã hết lượt sử dụng!`
      });
    }

    // Cập nhật nguyên tử số lượt dùng trong MongoDB (chặn vượt usage_limit khi đua song song)
    const updRes = await Voucher.updateOne(
      { _id: voucher._id, used_count: { $lt: voucher.usage_limit } },
      { $inc: { used_count: 1 } }
    );
    if (updRes && updRes.modifiedCount === 0) {
      if (decrementedRedis) {
        await incrQuota(redisQuotaKey);
      }
      return res.status(400).json({
        success: false,
        message: `Mã giảm giá "${cleanCode}" đã hết lượt sử dụng!`
      });
    }

    emitVoucherUpdate('applied', voucher);

    return res.status(200).json({
      success: true,
      message: `Áp dụng mã [${voucher.code}] thành công! Bạn được giảm ${check.discountAmount.toLocaleString('vi-VN')} đ.`,
      data: {
        voucher_code: voucher.code,
        title: voucher.title,
        issuer_type: voucher.issuer_type,
        store_id: voucher.store_id || null,
        discount_type: voucher.discount_type,
        discount_value: voucher.discount_value,
        discount_amount: check.discountAmount,
        original_total: total,
        final_total: check.finalTotal
      }
    });
  } catch (error) {
    console.error('[Voucher] ❌ Lỗi áp dụng voucher:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi máy chủ khi áp dụng mã giảm giá: ' + error.message
    });
  }
};

exports.internalRedeemVoucher = exports.applyVoucher;

/**
 * 2.05 POST /api/v1/vouchers/internal/release
 * Hoàn trả lại 1 lượt sử dụng Voucher khi đơn hàng bị hủy hoặc lỗi thanh toán
 */
exports.internalReleaseVoucher = async (req, res) => {
  try {
    const rawCode = req.body?.voucher_code || req.body?.voucherCode || req.body?.code;
    if (!rawCode) {
      return res.status(400).json({ success: false, message: 'Thiếu mã voucher cần hoàn lượt' });
    }
    const cleanCode = String(rawCode).trim().toUpperCase();
    const voucher = await Voucher.findOne({ code: cleanCode });
    if (!voucher) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy voucher' });
    }

    const upd = await Voucher.updateOne(
      { _id: voucher._id, used_count: { $gt: 0 } },
      { $inc: { used_count: -1 } }
    );

    if ((!upd || upd.modifiedCount > 0) && client && client.isOpen) {
      const redisKey = `voucher:quota:${cleanCode}`;
      const hasQuotaKey = typeof client.exists === 'function' ? await client.exists(redisKey) : 1;
      if (hasQuotaKey) {
        await incrQuota(redisKey);
      }
    }

    emitVoucherUpdate('released', voucher);
    return res.status(200).json({
      success: true,
      message: `Đã hoàn trả lượt sử dụng cho mã [${cleanCode}]`
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi hoàn trả lượt voucher: ' + error.message
    });
  }
};

/**
 * 2.1 GET /api/v1/vouchers/banners
 * Lấy danh sách Voucher Banner Popup đang hoạt động hiển thị ngoài trang chủ (Shopee Flash Sale Style)
 */
exports.getBannerVouchers = async (req, res) => {
  try {
    const now = new Date();
    const banners = await Voucher.find({
      is_banner: true,
      is_active: true,
      $or: [{ end_date: null }, { end_date: { $gte: now } }]
    }).sort({ banner_order: 1, createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: banners.length,
      data: banners
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi lấy danh sách voucher banner: ' + error.message
    });
  }
};

/**
 * 3. GET /api/v1/vouchers
 * Lấy danh sách voucher khả dụng (Gồm Voucher Sàn PLATFORM & Voucher Quán STORE nếu truyền store_id)
 */
exports.getVouchers = async (req, res) => {
  try {
    const { store_id, all, scope } = req.query;
    const now = new Date();
    const validStoreObjectId = store_id && mongoose.Types.ObjectId.isValid(store_id) ? store_id : null;

    let issuerCondition;
    if (all === 'true' || scope === 'all' || !validStoreObjectId) {
      // Khi xem ví voucher chung hoặc kho voucher toàn sàn
      issuerCondition = { $or: [{ issuer_type: 'PLATFORM' }, { issuer_type: 'STORE' }] };
    } else {
      // Khi xem tại 1 quán cụ thể trong giỏ hàng/thanh toán
      issuerCondition = { $or: [{ issuer_type: 'PLATFORM' }, { issuer_type: 'STORE', store_id: validStoreObjectId }] };
    }

    const query = {
      is_active: true,
      $and: [
        { $or: [{ end_date: null }, { end_date: { $gte: now } }] },
        issuerCondition
      ]
    };

    const rawVouchers = await Voucher.find(query).sort({ issuer_type: -1, discount_value: -1, createdAt: -1 });
    const callerId = req.user?.userId || req.user?.id || null;
    const vouchers = (Array.isArray(rawVouchers) ? rawVouchers : []).filter(
      (v) => !v.user_id || (callerId && String(v.user_id) === String(callerId))
    );

    return res.status(200).json({
      success: true,
      count: vouchers.length,
      data: vouchers
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi lấy danh sách voucher: ' + error.message
    });
  }
};

/**
 * 4. POST /api/v1/vouchers (Admin hoặc Quán tạo mới mã)
 */
exports.createVoucher = async (req, res) => {
  try {
    const {
      code,
      title,
      issuer_type,
      store_id,
      discount_type,
      discount_value,
      max_discount_amount,
      min_order_value,
      usage_limit,
      end_date
    } = req.body;

    if (!code || !discount_type || discount_value === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp đầy đủ: code, discount_type, discount_value'
      });
    }

    const isAdmin = req.user && req.user.role === 'ADMIN';
    let resolvedIssuerType = issuer_type || 'PLATFORM';
    let resolvedStoreId = store_id || null;

    if (!isAdmin) {
      if (!store_id) {
        return res.status(403).json({
          success: false,
          message: 'Chỉ Quản trị viên (ADMIN) mới được phép tạo Voucher toàn sàn (PLATFORM).'
        });
      }
      const targetStore = await Restaurant.findById(store_id);
      const callerId = String(req.user?.userId || req.user?.id || '');
      if (!targetStore || String(targetStore.ownerId) !== callerId) {
        return res.status(403).json({
          success: false,
          message: 'Bạn không có quyền tạo mã giảm giá cho cửa hàng này.'
        });
      }
      resolvedIssuerType = 'STORE';
      resolvedStoreId = targetStore._id;
    }

    const cleanCode = code.trim().toUpperCase();
    const existing = await Voucher.findOne({ code: cleanCode });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Mã voucher [${cleanCode}] đã tồn tại!`
      });
    }

    const newVoucher = new Voucher({
      code: cleanCode,
      title: title || `Giảm ${discount_value}${discount_type === 'PERCENTAGE' ? '%' : 'đ'}`,
      issuer_type: resolvedIssuerType,
      store_id: resolvedStoreId,
      city_code: (req.body.city_code || 'ALL').toLowerCase().trim(),
      discount_type,
      discount_value: Number(discount_value),
      max_discount_amount: max_discount_amount ? Number(max_discount_amount) : null,
      min_order_value: min_order_value ? Number(min_order_value) : 0,
      usage_limit: usage_limit ? Number(usage_limit) : 100,
      used_count: 0,
      start_date: req.body.start_date ? new Date(req.body.start_date) : Date.now(),
      end_date: end_date ? new Date(end_date) : null,
      is_active: req.body.is_active !== false,
      is_banner: Boolean(req.body.is_banner),
      banner_image: req.body.banner_image || '',
      banner_title: req.body.banner_title || '',
      banner_description: req.body.banner_description || '',
      banner_order: Number(req.body.banner_order) || 0
    });

    const saved = await newVoucher.save();
    await setQuota(`voucher:quota:${cleanCode}`, saved.usage_limit);

    return res.status(201).json({
      success: true,
      message: 'Tạo mã voucher thành công!',
      data: saved
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi tạo voucher: ' + error.message
    });
  }
};

/**
 * =============================================================================
 * ADMIN VOUCHER MANAGEMENT CONTROLLERS
 * =============================================================================
 */

// 5. GET /api/v1/admin/vouchers - Lấy danh sách Voucher toàn hệ thống
exports.adminGetVouchers = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.max(1, parseInt(req.query.limit) || 10);
    const skip = (page - 1) * limit;

    const {
      search,
      issuer_type,
      is_active,
      city_code,
      sortBy = 'createdAt',
      sortOrder = 'desc'
    } = req.query;

    const query = {};

    if (search && search.trim()) {
      const cleanSearch = search.trim();
      query.$or = [
        { code: { $regex: cleanSearch, $options: 'i' } },
        { title: { $regex: cleanSearch, $options: 'i' } }
      ];
    }

    if (issuer_type === 'BANNER') {
      query.is_banner = true;
    } else if (issuer_type && issuer_type !== 'ALL') {
      query.issuer_type = issuer_type;
    }

    if (req.query.is_banner !== undefined && req.query.is_banner !== 'ALL') {
      query.is_banner = req.query.is_banner === 'true' || req.query.is_banner === true;
    }

    if (is_active !== undefined && is_active !== 'ALL') {
      query.is_active = is_active === 'true' || is_active === true;
    }

    if (city_code && city_code !== 'ALL') {
      query.$or = [{ city_code: city_code.toLowerCase().trim() }, { city_code: 'ALL' }];
    }

    const sort = {};
    sort[sortBy] = sortOrder === 'asc' ? 1 : -1;

    const [vouchers, total] = await Promise.all([
      Voucher.find(query)
        .populate('store_id', 'name address phone city city_code image')
        .sort(sort)
        .skip(skip)
        .limit(limit),
      Voucher.countDocuments(query)
    ]);

    return res.status(200).json({
      success: true,
      count: vouchers.length,
      data: vouchers,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit) || 1
      }
    });
  } catch (error) {
    console.error('[voucherController] ❌ Lỗi lấy danh sách voucher admin:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi lấy danh sách voucher: ' + error.message
    });
  }
};

// 6. POST /api/v1/admin/vouchers - Admin tạo Voucher mới & Đồng bộ Redis
exports.adminCreateVoucher = async (req, res) => {
  try {
    const {
      code,
      title,
      issuer_type = 'PLATFORM',
      store_id,
      discount_type,
      discount_value,
      max_discount_amount,
      min_order_value = 0,
      usage_limit = 500,
      city_code = 'ALL',
      start_date,
      end_date,
      is_active = true
    } = req.body;

    if (!code || !code.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp mã voucher (code)'
      });
    }

    if (!discount_type || !['PERCENTAGE', 'FIXED_AMOUNT'].includes(discount_type)) {
      return res.status(400).json({
        success: false,
        message: 'Loại giảm giá không hợp lệ (PERCENTAGE hoặc FIXED_AMOUNT)'
      });
    }

    const numValue = Number(discount_value);
    if (isNaN(numValue) || numValue <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Giá trị giảm giá phải lớn hơn 0'
      });
    }

    if (discount_type === 'PERCENTAGE' && numValue > 100) {
      return res.status(400).json({
        success: false,
        message: 'Giảm giá phần trăm không được vượt quá 100%'
      });
    }

    const cleanCode = code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    const existing = await Voucher.findOne({ code: cleanCode });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Mã voucher [${cleanCode}] đã tồn tại trong hệ thống. Vui lòng chọn mã khác.`
      });
    }

    const numLimit = Math.max(1, parseInt(usage_limit) || 100);

    let finalBannerImage = req.body.banner_image || '';
    if (finalBannerImage && finalBannerImage.startsWith('data:image/')) {
      try {
        const uploaded = await uploadToCloudinary(finalBannerImage, { folder: 'foodfast/vouchers' });
        finalBannerImage = uploaded.secure_url;
      } catch (err) {
        console.warn('[Voucher] Cloudinary upload banner failed, keeping original:', err.message);
      }
    }

    const newVoucher = new Voucher({
      code: cleanCode,
      title: title && title.trim() ? title.trim() : `Mã giảm ${numValue}${discount_type === 'PERCENTAGE' ? '%' : 'đ'}`,
      issuer_type: issuer_type === 'STORE' ? 'STORE' : 'PLATFORM',
      store_id: issuer_type === 'STORE' ? (store_id || null) : null,
      discount_type,
      discount_value: numValue,
      max_discount_amount: (discount_type === 'PERCENTAGE' && max_discount_amount) ? Number(max_discount_amount) : null,
      min_order_value: min_order_value ? Math.max(0, Number(min_order_value)) : 0,
      usage_limit: numLimit,
      used_count: 0,
      city_code: (city_code || 'ALL').toLowerCase().trim(),
      start_date: start_date ? new Date(start_date) : new Date(),
      end_date: end_date ? new Date(end_date) : null,
      is_active: is_active !== false,
      is_banner: Boolean(req.body.is_banner),
      banner_image: finalBannerImage,
      banner_title: req.body.banner_title || '',
      banner_description: req.body.banner_description || '',
      banner_order: Number(req.body.banner_order) || 0
    });

    const saved = await newVoucher.save();

    // Đồng bộ ngay lập tức với Redis để chống Race Condition
    await setQuota(`voucher:quota:${cleanCode}`, numLimit);
    console.log(`[voucherController] ⚡ Đã tạo voucher [${cleanCode}] và đồng bộ quota Redis [voucher:quota:${cleanCode} = ${numLimit}]`);
    emitVoucherUpdate('created', saved);

    return res.status(201).json({
      success: true,
      message: `Tạo voucher [${cleanCode}] thành công và đã đồng bộ với Redis!`,
      data: saved
    });
  } catch (error) {
    console.error('[voucherController] ❌ Lỗi tạo voucher admin:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi tạo voucher: ' + error.message
    });
  }
};

// 7. PUT /api/v1/admin/vouchers/:id - Cập nhật thông tin Voucher
exports.adminUpdateVoucher = async (req, res) => {
  try {
    const { id } = req.params;
    const {
      title,
      discount_type,
      discount_value,
      max_discount_amount,
      min_order_value,
      usage_limit,
      city_code,
      start_date,
      end_date,
      is_active
    } = req.body;

    const voucher = await Voucher.findById(id);
    if (!voucher) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy voucher' });
    }

    if (title !== undefined) voucher.title = title.trim();
    if (discount_type && ['PERCENTAGE', 'FIXED_AMOUNT'].includes(discount_type)) {
      voucher.discount_type = discount_type;
    }
    if (discount_value !== undefined && Number(discount_value) > 0) {
      voucher.discount_value = Number(discount_value);
    }
    if (max_discount_amount !== undefined) {
      voucher.max_discount_amount = max_discount_amount ? Number(max_discount_amount) : null;
    }
    if (min_order_value !== undefined) {
      voucher.min_order_value = Math.max(0, Number(min_order_value));
    }
    if (usage_limit !== undefined) {
      const newLimit = Math.max(1, parseInt(usage_limit) || 100);
      voucher.usage_limit = newLimit;
      const remaining = Math.max(0, newLimit - voucher.used_count);
      await setQuota(`voucher:quota:${voucher.code}`, remaining);
    }
    if (city_code !== undefined) {
      voucher.city_code = (city_code || 'ALL').toLowerCase().trim();
    }
    if (start_date !== undefined) {
      voucher.start_date = start_date ? new Date(start_date) : new Date();
    }
    if (end_date !== undefined) {
      voucher.end_date = end_date ? new Date(end_date) : null;
    }
    if (is_active !== undefined) {
      voucher.is_active = Boolean(is_active);
    }
    if (req.body.is_banner !== undefined) {
      voucher.is_banner = Boolean(req.body.is_banner);
    }
    if (req.body.banner_image !== undefined) {
      let finalBannerImage = req.body.banner_image || '';
      if (finalBannerImage && finalBannerImage.startsWith('data:image/')) {
        try {
          const uploaded = await uploadToCloudinary(finalBannerImage, { folder: 'foodfast/vouchers' });
          finalBannerImage = uploaded.secure_url;
        } catch (err) {
          console.warn('[Voucher] Cloudinary upload banner failed, keeping original:', err.message);
        }
      }
      voucher.banner_image = finalBannerImage;
    }
    if (req.body.banner_title !== undefined) {
      voucher.banner_title = req.body.banner_title || '';
    }
    if (req.body.banner_description !== undefined) {
      voucher.banner_description = req.body.banner_description || '';
    }
    if (req.body.banner_order !== undefined) {
      voucher.banner_order = Number(req.body.banner_order) || 0;
    }

    await voucher.save();
    emitVoucherUpdate('updated', voucher);

    return res.status(200).json({
      success: true,
      message: `Đã cập nhật mã voucher [${voucher.code}] thành công!`,
      data: voucher
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi cập nhật voucher: ' + error.message });
  }
};

// 8. PATCH/PUT /api/v1/admin/vouchers/:id/toggle - Bật/Tắt kích hoạt Voucher
exports.adminToggleVoucher = async (req, res) => {
  try {
    const { id } = req.params;
    const voucher = await Voucher.findById(id);
    if (!voucher) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy voucher' });
    }

    voucher.is_active = !voucher.is_active;
    await voucher.save();
    emitVoucherUpdate('toggled', voucher);

    return res.status(200).json({
      success: true,
      message: `Đã ${voucher.is_active ? 'kích hoạt' : 'tạm ngưng'} mã voucher [${voucher.code}] thành công!`,
      data: voucher
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi chuyển trạng thái voucher: ' + error.message });
  }
};

// 9. DELETE /api/v1/admin/vouchers/:id - Xóa Voucher & Dọn sạch Redis Cache
exports.adminDeleteVoucher = async (req, res) => {
  try {
    const { id } = req.params;
    const voucher = await Voucher.findById(id);
    if (!voucher) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy voucher để xóa' });
    }

    const code = voucher.code;
    await Voucher.findByIdAndDelete(id);
    emitVoucherUpdate('deleted', voucher);

    // Dọn sạch key trong Redis Cache
    if (client && client.isOpen) {
      try {
        await client.del(`voucher:quota:${code}`);
        console.log(`[voucherController] 🧹 Đã dọn dẹp Redis key [voucher:quota:${code}]`);
      } catch (redisErr) {
        console.warn(`[voucherController] Lỗi xóa key Redis [voucher:quota:${code}]:`, redisErr.message);
      }
    }

    return res.status(200).json({
      success: true,
      message: `Đã xóa mã voucher [${code}] và dọn sạch Redis Cache thành công!`
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa voucher: ' + error.message });
  }
};

/**
 * =============================================================================
 * MERCHANT SELF-SERVICE VOUCHER MANAGEMENT CONTROLLERS (CHO HỘ KINH DOANH / QUÁN)
 * Quy tắc FoodFast Partner:
 * - Không thu phí khởi tạo, không giam tiền trước khi khách chưa đặt đơn thành công.
 * - Mã tạo mặc định issuer_type = 'STORE', gắn với store_id của quán.
 * - Khi có đơn thành công áp mã, tiền giảm sẽ trừ trực tiếp vào doanh thu tính thuế & chiết khấu của đơn đó.
 * =============================================================================
 */

// 10. GET /api/v1/stores/my-store/vouchers - Lấy danh sách voucher riêng của Quán
exports.merchantGetVouchers = async (req, res) => {
  try {
    const userId = req.user.userId;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng của bạn.' });
    }

    const vouchers = await Voucher.find({
      store_id: store._id,
      issuer_type: 'STORE'
    }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: vouchers.length,
      data: vouchers,
      storeMeta: {
        storeId: store._id,
        storeName: store.name,
        merchantType: store.merchantType || 'HOUSEHOLD',
        commissionRate: store.commissionRate ?? 0.25
      }
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi tải danh sách voucher của quán: ' + error.message
    });
  }
};

// 11. POST /api/v1/stores/my-store/vouchers - Chủ quán tự tạo Voucher khuyến mãi (0đ phí khởi tạo)
exports.merchantCreateVoucher = async (req, res) => {
  try {
    const userId = req.user.userId;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng của bạn.' });
    }

    const {
      code,
      title,
      discount_type,
      discount_value,
      max_discount_amount,
      min_order_value = 0,
      usage_limit = 100,
      start_date,
      end_date,
      is_active = true
    } = req.body;

    if (!code || !code.trim()) {
      return res.status(400).json({ success: false, message: 'Vui lòng nhập mã voucher!' });
    }
    if (!discount_type || !['PERCENTAGE', 'FIXED_AMOUNT'].includes(discount_type)) {
      return res.status(400).json({ success: false, message: 'Loại giảm giá phải là PERCENTAGE hoặc FIXED_AMOUNT.' });
    }

    const numValue = Number(discount_value);
    if (isNaN(numValue) || numValue <= 0) {
      return res.status(400).json({ success: false, message: 'Giá trị giảm phải lớn hơn 0.' });
    }
    if (discount_type === 'PERCENTAGE' && numValue > 100) {
      return res.status(400).json({ success: false, message: 'Phần trăm giảm không được vượt quá 100%.' });
    }

    const cleanCode = code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!cleanCode) {
      return res.status(400).json({ success: false, message: 'Mã voucher chỉ được chứa chữ cái không dấu, số, _ hoặc -.' });
    }

    const existing = await Voucher.findOne({ code: cleanCode });
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Mã voucher [${cleanCode}] đã tồn tại trên hệ thống. Vui lòng chọn mã khác.`
      });
    }

    const numLimit = Math.max(1, parseInt(usage_limit) || 100);

    const newVoucher = new Voucher({
      code: cleanCode,
      title:
        title && title.trim()
          ? title.trim()
          : `Ưu đãi quán ${store.name}: Giảm ${numValue}${discount_type === 'PERCENTAGE' ? '%' : 'đ'}`,
      issuer_type: 'STORE',
      store_id: store._id,
      city_code: store.city_code || 'all',
      discount_type,
      discount_value: numValue,
      max_discount_amount:
        discount_type === 'PERCENTAGE' && max_discount_amount ? Number(max_discount_amount) : null,
      min_order_value: Math.max(0, Number(min_order_value) || 0),
      usage_limit: numLimit,
      used_count: 0,
      start_date: start_date ? new Date(start_date) : new Date(),
      end_date: end_date ? new Date(end_date) : null,
      is_active: is_active !== false,
      is_banner: Boolean(req.body.is_banner),
      banner_image: req.body.banner_image || '',
      banner_title: req.body.banner_title || '',
      banner_description: req.body.banner_description || '',
      banner_order: Number(req.body.banner_order) || 0
    });

    const saved = await newVoucher.save();
    await setQuota(`voucher:quota:${cleanCode}`, numLimit);
    emitVoucherUpdate('created', saved, store);

    return res.status(201).json({
      success: true,
      message: `Tạo voucher quán [${cleanCode}] thành công! Không thu phí khởi tạo – chỉ trừ doanh thu khi có đơn đặt thành công.`,
      data: saved
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi tạo voucher quán: ' + error.message
    });
  }
};

// 12. PUT /api/v1/stores/my-store/vouchers/:voucherId - Chủ quán cập nhật Voucher của mình
exports.merchantUpdateVoucher = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { voucherId } = req.params;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    const voucher = await Voucher.findOne({
      _id: voucherId,
      store_id: store._id,
      issuer_type: 'STORE'
    });
    if (!voucher) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy voucher thuộc quyền sở hữu của quán.' });
    }

    const {
      title,
      discount_type,
      discount_value,
      max_discount_amount,
      min_order_value,
      usage_limit,
      start_date,
      end_date,
      is_active
    } = req.body;

    if (title !== undefined) voucher.title = title.trim();
    if (discount_type && ['PERCENTAGE', 'FIXED_AMOUNT'].includes(discount_type)) {
      voucher.discount_type = discount_type;
    }
    if (discount_value !== undefined && Number(discount_value) > 0) {
      voucher.discount_value = Number(discount_value);
    }
    if (max_discount_amount !== undefined) {
      voucher.max_discount_amount = max_discount_amount ? Number(max_discount_amount) : null;
    }
    if (min_order_value !== undefined) {
      voucher.min_order_value = Math.max(0, Number(min_order_value));
    }
    if (usage_limit !== undefined) {
      const newLimit = Math.max(1, parseInt(usage_limit) || 100);
      voucher.usage_limit = newLimit;
      const remaining = Math.max(0, newLimit - voucher.used_count);
      await setQuota(`voucher:quota:${voucher.code}`, remaining);
    }
    if (start_date !== undefined) {
      voucher.start_date = start_date ? new Date(start_date) : new Date();
    }
    if (end_date !== undefined) {
      voucher.end_date = end_date ? new Date(end_date) : null;
    }
    if (is_active !== undefined) {
      voucher.is_active = Boolean(is_active);
    }
    if (req.body.is_banner !== undefined) {
      voucher.is_banner = Boolean(req.body.is_banner);
    }
    if (req.body.banner_image !== undefined) {
      let finalBannerImage = req.body.banner_image || '';
      if (finalBannerImage && finalBannerImage.startsWith('data:image/')) {
        try {
          const uploaded = await uploadToCloudinary(finalBannerImage, { folder: 'foodfast/vouchers' });
          finalBannerImage = uploaded.secure_url;
        } catch (err) {
          console.warn('[Voucher] Cloudinary upload banner failed, keeping original:', err.message);
        }
      }
      voucher.banner_image = finalBannerImage;
    }
    if (req.body.banner_title !== undefined) {
      voucher.banner_title = req.body.banner_title || '';
    }
    if (req.body.banner_description !== undefined) {
      voucher.banner_description = req.body.banner_description || '';
    }
    if (req.body.banner_order !== undefined) {
      voucher.banner_order = Number(req.body.banner_order) || 0;
    }

    await voucher.save();
    emitVoucherUpdate('updated', voucher, store);

    return res.status(200).json({
      success: true,
      message: `Đã cập nhật voucher [${voucher.code}] thành công!`,
      data: voucher
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi cập nhật voucher: ' + error.message });
  }
};

// 13. PATCH /api/v1/stores/my-store/vouchers/:voucherId/toggle - Bật/tắt voucher của quán
exports.merchantToggleVoucher = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { voucherId } = req.params;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    const voucher = await Voucher.findOne({
      _id: voucherId,
      store_id: store._id,
      issuer_type: 'STORE'
    });
    if (!voucher) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy voucher thuộc quyền sở hữu của quán.' });
    }

    voucher.is_active = !voucher.is_active;
    await voucher.save();
    emitVoucherUpdate('toggled', voucher, store);

    return res.status(200).json({
      success: true,
      message: `Đã ${voucher.is_active ? 'kích hoạt' : 'tạm ngưng'} voucher [${voucher.code}]!`,
      data: voucher
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi chuyển trạng thái voucher: ' + error.message });
  }
};

// 14. DELETE /api/v1/stores/my-store/vouchers/:voucherId - Xóa voucher của quán
exports.merchantDeleteVoucher = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { voucherId } = req.params;
    const store = await Restaurant.findOne({ ownerId: userId });
    if (!store) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng.' });
    }

    const voucher = await Voucher.findOne({
      _id: voucherId,
      store_id: store._id,
      issuer_type: 'STORE'
    });
    if (!voucher) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy voucher thuộc quyền sở hữu của quán.' });
    }

    const code = voucher.code;
    await Voucher.findByIdAndDelete(voucher._id);
    emitVoucherUpdate('deleted', voucher, store);

    if (client && client.isOpen) {
      try {
        await client.del(`voucher:quota:${code}`);
      } catch {}
    }

    return res.status(200).json({
      success: true,
      message: `Đã xóa mã voucher [${code}] thành công!`
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi xóa voucher: ' + error.message });
  }
};

