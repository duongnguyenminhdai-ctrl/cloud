const Order = require('../models/Order');
const mongoose = require('mongoose');
const { publishEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');
const { subscribe, emitOrderEvent } = require('../utils/realtimeHub');

const ALLOWED_PAYMENT_METHODS = new Set(['VNPAY', 'COD']);
const MIN_SHIPPING_FEE = 16000;

/**
 * Hoàn lại 1 lượt sử dụng voucher nguyên tử khi đơn hủy hoặc thanh toán thất bại
 */
async function releaseOrderVoucherIfNeeded(order) {
  if (!order || !order.voucherCode || !order.voucherRedeemed || order.voucherReleased) {
    return false;
  }
  const cleanCode = String(order.voucherCode).trim().toUpperCase();
  if (!cleanCode || !mongoose.connection || mongoose.connection.readyState !== 1) {
    return false;
  }
  try {
    let claimed = true;
    if (order._id && typeof Order.findOneAndUpdate === 'function') {
      const claimDoc = await Order.findOneAndUpdate(
        { _id: order._id, voucherReleased: { $ne: true } },
        { $set: { voucherReleased: true } },
        { new: true }
      );
      claimed = Boolean(claimDoc);
    }
    if (!claimed) return false;
    order.voucherReleased = true;
    const restDb = mongoose.connection.useDb('restaurant_db');
    await restDb.collection('vouchers').updateOne(
      { code: cleanCode, used_count: { $gt: 0 } },
      { $inc: { used_count: -1 } }
    );
    return true;
  } catch (err) {
    console.warn('[orderController] ⚠️ Không thể hoàn lượt voucher:', err.message);
    return false;
  }
}

/**
 * Kiểm tra userId có phải Chủ quán (ownerId) của cửa hàng không
 */
async function isStoreOwnerOrActiveStaff(userId, restaurantId) {
  if (!userId || !restaurantId) return false;
  try {
    if (!mongoose.connection || mongoose.connection.readyState !== 1) return false;
    const restDb = mongoose.connection.useDb('restaurant_db');
    const restaurantsCol = restDb.collection('restaurants');
    const idFilters = [{ _id: String(restaurantId) }];
    if (mongoose.isValidObjectId(restaurantId)) {
      idFilters.push({ _id: new mongoose.Types.ObjectId(String(restaurantId)) });
    }
    const uid = String(userId).trim();
    const matchedStore = await restaurantsCol.findOne({
      $and: [
        { $or: idFilters },
        { ownerId: uid }
      ]
    });
    return Boolean(matchedStore);
  } catch {
    return false;
  }
}

/**
 * Hàm helper kiểm tra độ tương đồng tên món ăn (cho ưu đãi vòng quay Roulette)
 */
function nameSimilarityMatch(nameA, nameB) {
  if (!nameA || !nameB) return false;

  const STOP_WORDS = new Set([
    'và', 'với', 'có', 'của', 'cho', 'các', 'một', 'món', 'ăn', 'uống',
    'đặc', 'biệt', 'số', 'thêm', 'không', 'bao', 'gồm', 'size', 'phần',
    'combo', 'set', 'mix', 'the', 'and', 'with', 'or', 'in', 'of', 'a', 'an',
    'trúng', 'thưởng', 'quay'
  ]);

  const normalize = (str) => String(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^\w\s\u0300-\u036f]/g, ' ')
    .normalize('NFC')
    .split(/\s+/)
    .filter(w => w.length >= 2 && !STOP_WORDS.has(w));

  const wordsA = normalize(nameA);
  const wordsB = normalize(nameB);

  const setA = new Set(wordsA);
  for (const word of wordsB) {
    if (setA.has(word)) return true;
  }

  for (const wA of wordsA) {
    for (const wB of wordsB) {
      if (wA.length >= 3 && wB.length >= 3 && (wA.includes(wB) || wB.includes(wA))) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Tra cứu thông tin phiên quay Roulette từ restaurant-service hoặc trực tiếp từ MongoDB Atlas
 */
async function fetchRouletteSession(sessionId) {
  if (!sessionId) return null;
  const restaurantUrl = process.env.RESTAURANT_SERVICE_URL || 'http://localhost:3001';
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch(`${restaurantUrl}/api/v1/restaurants/roulette/session/${sessionId}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (resp.ok) {
      const data = await resp.json();
      if (data && data.success && data.data) {
        return data.data;
      }
    }
  } catch (err) {
    // Timeout hoặc network error, tiến hành fallback MongoDB
  }

  // Fallback sang MongoDB cluster trực tiếp nếu đang kết nối
  try {
    const mongoose = require('mongoose');
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      const restDb = mongoose.connection.useDb('restaurant_db');
      const sessionsCol = restDb.collection('roulettesessions');
      const doc = await sessionsCol.findOne({ sessionId: String(sessionId) });
      if (doc) return doc;
    }
  } catch (dbErr) {
    // Không truy cập được fallback
  }

  return null;
}

/**
 * Đánh dấu tiêu thụ phiên quay Roulette sau khi đơn hàng được tạo thành công
 */
async function consumeRouletteSession(sessionId, { orderId, userId, menuItemId, orderItemName }) {
  if (!sessionId) return false;
  const restaurantUrl = process.env.RESTAURANT_SERVICE_URL || 'http://localhost:3001';
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch(`${restaurantUrl}/api/v1/restaurants/roulette/session/${sessionId}/consume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        orderId: orderId ? String(orderId) : null,
        userId: userId ? String(userId) : null,
        menuItemId: menuItemId ? String(menuItemId) : null,
        orderItemName: orderItemName ? String(orderItemName) : null
      }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (resp.ok) {
      return true;
    }
  } catch (err) {
    // Network fallback
  }

  try {
    const mongoose = require('mongoose');
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      const restDb = mongoose.connection.useDb('restaurant_db');
      const sessionsCol = restDb.collection('roulettesessions');
      await sessionsCol.updateOne(
        { sessionId: String(sessionId), isUsed: false },
        {
          $set: {
            isUsed: true,
            usedAt: new Date(),
            orderId: orderId ? String(orderId) : null
          }
        }
      );
      return true;
    }
  } catch (dbErr) {
    // silent
  }

  return false;
}

/**
 * Cộng Xu FoodFast cho người dùng qua MongoDB auth_db hoặc API Auth Service
 */
async function creditUserCoins(userId, amount = 2000, reason = 'ROULETTE_DOUBLE_COINS', orderId = null) {
  if (!userId || amount <= 0) return null;

  // 1. Direct MongoDB update across databases on the same Atlas cluster
  try {
    const mongoose = require('mongoose');
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      const authDb = mongoose.connection.useDb('auth_db');
      const usersCol = authDb.collection('users');
      const query = mongoose.isValidObjectId(userId) ? { _id: new mongoose.Types.ObjectId(userId) } : { _id: String(userId) };
      const updated = await usersCol.findOneAndUpdate(
        query,
        { $inc: { coins: amount } },
        { returnDocument: 'after' }
      );
      if (updated && (updated.value?.coins !== undefined || updated.coins !== undefined)) {
        return updated.value?.coins ?? updated.coins;
      }
    }
  } catch (dbErr) {
    console.warn('[orderController] ⚠️ Lỗi cộng xu trực tiếp qua auth_db:', dbErr.message);
  }

  // 2. HTTP fallback via Auth Service API (gửi Internal Service Key)
  try {
    const authUrl = process.env.AUTH_SERVICE_URL || 'http://localhost:3005';
    const internalKey =
      process.env.INTERNAL_SERVICE_SECRET ||
      process.env.JWT_SECRET ||
      (process.env.NODE_ENV === 'test' ? 'internal_test_secret_key' : '');
    const resp = await fetch(`${authUrl}/api/v1/auth/coins/reward`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(internalKey ? { 'x-internal-service-key': internalKey } : {})
      },
      body: JSON.stringify({
        userId: String(userId),
        amount,
        reason,
        orderId: orderId ? String(orderId) : null
      })
    });
    if (resp.ok) {
      const data = await resp.json();
      return data?.coins;
    }
  } catch (httpErr) {
    console.warn('[orderController] ⚠️ Lỗi gọi API Auth Service cộng xu:', httpErr.message);
  }

  return null;
}

/**
 * Vòng quay gợi ý món hiện chỉ mang tính chất giải trí, không áp dụng x2 Xu vào đơn hàng.
 * Hàm này luôn trả về false và giữ nguyên export để tương thích ngược nếu được gọi.
 */
async function rewardRouletteCoinsIfEligible() {
  return false;
}

exports.streamOrders = async (req, res) => {
  const userId = req.user && (req.user.userId || req.user.id || req.user._id);
  const userRole = String(req.user?.role || req.user?.userRole || '').toUpperCase();
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Vui lòng đăng nhập để mở luồng theo dõi đơn hàng' });
  }

  const reqCustomerId = req.query?.customerId ? String(req.query.customerId) : null;
  const reqRestaurantId = req.query?.restaurantId ? String(req.query.restaurantId) : null;
  const reqOrderId = req.query?.orderId ? String(req.query.orderId) : null;

  if (userRole === 'ADMIN') {
    return subscribe(req, res, {
      customerId: reqCustomerId,
      restaurantId: reqRestaurantId,
      orderId: reqOrderId,
      isAdmin: !reqCustomerId && !reqRestaurantId && !reqOrderId
    });
  }

  if (reqRestaurantId) {
    const isStoreMember = await isStoreOwnerOrActiveStaff(userId, reqRestaurantId);
    if (!isStoreMember) {
      return res.status(403).json({ success: false, message: 'Bạn không có quyền theo dõi đơn hàng của quán này' });
    }
    return subscribe(req, res, { restaurantId: reqRestaurantId, orderId: reqOrderId });
  }

  if (reqOrderId) {
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      if (!mongoose.isValidObjectId(reqOrderId)) {
        return res.status(400).json({ success: false, message: 'Mã đơn hàng không hợp lệ' });
      }
      const order = await Order.findById(reqOrderId);
      if (!order) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
      }
      const isCustomerOwner = order.customerId && String(order.customerId) === String(userId);
      const isStoreMember = await isStoreOwnerOrActiveStaff(userId, order.restaurantId);
      if (!isCustomerOwner && !isStoreMember) {
        return res.status(403).json({ success: false, message: 'Bạn không có quyền theo dõi đơn hàng này' });
      }
    }
    return subscribe(req, res, { orderId: reqOrderId, customerId: String(userId) });
  }

  return subscribe(req, res, {
    customerId: String(userId)
  });
};

// 1. Tạo đơn hàng mới (POST /orders)
exports.createOrder = async (req, res) => {
  let deductedCoins = 0;
  let coinUserQuery = null;
  let redeemedVoucher = null;
  try {
    const {
      restaurantId,
      items,
      totalPrice,
      originalTotal,
      paymentMethod,
      restaurantName,
      restaurantImage,
      driverNote,
      coinDiscount,
      voucherDiscount,
      voucherCode,
      voucherIssuerType,
      storeVoucherDiscount,
      platformVoucherDiscount,
      shippingFee,
      deliveryAddress,
      isGroupOrder,
      groupOrderRoomCode,
      groupOrderInfo,
      clientRequestId
    } = req.body;

    const resolvedCustomerId = req.user && (req.user.userId || req.user.id || req.user._id);
    if (!resolvedCustomerId) {
      return res.status(401).json({
        success: false,
        message: 'Vui lòng đăng nhập để đặt đơn hàng'
      });
    }

    const normalizedClientReqId =
      typeof clientRequestId === 'string' && clientRequestId.trim()
        ? clientRequestId.trim().slice(0, 128)
        : null;
    if (normalizedClientReqId && mongoose.connection && mongoose.connection.readyState === 1) {
      const existingOrder = await Order.findOne({
        customerId: String(resolvedCustomerId),
        clientRequestId: normalizedClientReqId
      });
      if (existingOrder) {
        return res.status(200).json({
          success: true,
          message: 'Đơn hàng đã được tạo trước đó.',
          data: existingOrder
        });
      }
    }

    if (!restaurantId || !items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp đầy đủ: restaurantId và danh sách items'
      });
    }

    // Bảo mật STRIDE (Tampering): Kiểm tra giá tiền và số lượng từng món ăn không được âm
    for (const item of items) {
      const price = Number(item.price);
      const qty = Number(item.quantity);
      if (isNaN(price) || price < 0 || isNaN(qty) || qty < 1 || !Number.isInteger(qty)) {
        return res.status(400).json({
          success: false,
          message: 'Dữ liệu món ăn không hợp lệ: Số lượng phải là số nguyên dương (>= 1) và giá tiền không được âm.'
        });
      }
    }

    const normalizedPayMethod = String(paymentMethod || 'VNPAY').trim().toUpperCase() || 'VNPAY';
    if (!ALLOWED_PAYMENT_METHODS.has(normalizedPayMethod)) {
      return res.status(400).json({
        success: false,
        message: 'Phương thức thanh toán không hợp lệ. Chỉ chấp nhận VNPAY hoặc COD.'
      });
    }
    if (
      shippingFee !== undefined &&
      shippingFee !== null &&
      (isNaN(Number(shippingFee)) || Number(shippingFee) < 0)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Phí giao hàng không được âm.'
      });
    }

    // Vòng quay gợi ý món chỉ mang tính giải trí — không áp dụng kiểm tra session hay thưởng x2 Xu vào đơn hàng
    const coinBonusMultiplier = 1;
    const rouletteMenuItemId = null;

    let verifiedItems = items;
    let resolvedShippingFee = Math.max(MIN_SHIPPING_FEE, Number(shippingFee) || MIN_SHIPPING_FEE);
    let resolvedCoinDiscount = Math.max(0, Math.round(Number(coinDiscount) || 0));
    let totalVoucherDisc = Math.max(0, Number(voucherDiscount) || 0);
    let resolvedIssuerType =
      voucherIssuerType === 'STORE' || voucherIssuerType === 'PLATFORM'
        ? voucherIssuerType
        : totalVoucherDisc > 0
        ? 'PLATFORM'
        : null;
    let resolvedStoreDiscount =
      resolvedIssuerType === 'STORE'
        ? Math.max(0, Number(storeVoucherDiscount ?? totalVoucherDisc) || 0)
        : 0;
    let resolvedPlatformDiscount =
      resolvedIssuerType === 'PLATFORM'
        ? Math.max(0, Number(platformVoucherDiscount ?? totalVoucherDisc) || 0)
        : 0;

    let grossItemsTotal = items.reduce(
      (sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 1),
      0
    );
    let calculatedTotal = totalPrice !== undefined ? Math.max(0, Number(totalPrice)) : grossItemsTotal;
    let resolvedOriginalTotal = originalTotal !== undefined ? Math.max(0, Number(originalTotal)) : grossItemsTotal;

    // Khi kết nối MongoDB trực tiếp: xác thực giá món, voucher và trừ Xu nguyên tử tại server
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      const restDb = mongoose.connection.useDb('restaurant_db');
      const restaurantsCol = restDb.collection('restaurants');
      const idFilters = [{ _id: String(restaurantId) }];
      if (mongoose.isValidObjectId(restaurantId)) {
        idFilters.push({ _id: new mongoose.Types.ObjectId(String(restaurantId)) });
      }
      const storeDoc = await restaurantsCol.findOne({ $or: idFilters });
      if (!storeDoc) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng hợp lệ' });
      }
      if (storeDoc.status === 'BANNED' || storeDoc.isActive === false || storeDoc.operatingStatus?.isOpen === false) {
        return res.status(400).json({ success: false, message: 'Quán hiện đang đóng cửa hoặc tạm ngưng nhận đơn.' });
      }
      if (
        storeDoc.operatingStatus?.isBusy &&
        (!storeDoc.operatingStatus.busyUntil || new Date(storeDoc.operatingStatus.busyUntil) > new Date())
      ) {
        return res.status(400).json({ success: false, message: 'Quán đang bận tạm ngưng nhận đơn lúc này.' });
      }

      const menuList = Array.isArray(storeDoc.menuItems) ? storeDoc.menuItems : [];
      verifiedItems = items.map((item) => {
        const matchedMenu = menuList.find(
          (m) =>
            (item.menuItemId && String(m._id) === String(item.menuItemId)) ||
            (item.name && m.name && String(m.name).trim() === String(item.name).trim())
        );
        if (!matchedMenu) return item;
        const baseMenuPrice = Math.max(0, Number(matchedMenu.price) || 0);
        const hasOptions =
          (Array.isArray(item.options) && item.options.length > 0) ||
          Boolean(item.selectedSize) ||
          (Array.isArray(item.toppings) && item.toppings.length > 0);
        const safePrice = hasOptions
          ? Math.max(baseMenuPrice, Number(item.price) || 0)
          : baseMenuPrice;
        return { ...item, price: safePrice };
      });

      grossItemsTotal = verifiedItems.reduce(
        (sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 1),
        0
      );
      resolvedOriginalTotal = grossItemsTotal;

      // Xác thực Voucher từ DB nếu có voucherCode
      totalVoucherDisc = 0;
      resolvedIssuerType = null;
      resolvedStoreDiscount = 0;
      resolvedPlatformDiscount = 0;

      if (voucherCode) {
        const cleanVoucherCode = String(voucherCode).trim().toUpperCase();
        const vouchersCol = restDb.collection('vouchers');
        const voucherDoc = await vouchersCol.findOne({
          code: cleanVoucherCode,
          is_active: { $ne: false }
        });
        if (!voucherDoc) {
          return res.status(400).json({
            success: false,
            message: 'Mã giảm giá không tồn tại hoặc đã bị vô hiệu hóa.'
          });
        }

        const now = new Date();
        const withinWindow =
          (!voucherDoc.start_date || new Date(voucherDoc.start_date) <= now) &&
          (!voucherDoc.end_date || new Date(voucherDoc.end_date) >= now);
        const ownerOk =
          !voucherDoc.user_id || String(voucherDoc.user_id) === String(resolvedCustomerId);
        const storeOk =
          voucherDoc.issuer_type !== 'STORE' ||
          !voucherDoc.store_id ||
          String(voucherDoc.store_id) === String(restaurantId);
        const minOk = grossItemsTotal >= (Number(voucherDoc.min_order_value) || 0);
        const limitOk =
          voucherDoc.usage_limit === undefined ||
          voucherDoc.usage_limit === null ||
          (Number(voucherDoc.used_count) || 0) < Number(voucherDoc.usage_limit);

        if (!withinWindow) {
          return res.status(400).json({ success: false, message: 'Mã giảm giá chưa đến hạn hoặc đã hết hạn.' });
        }
        if (!ownerOk) {
          return res.status(403).json({ success: false, message: 'Bạn không thể sử dụng voucher cá nhân của người khác.' });
        }
        if (!storeOk) {
          return res.status(400).json({ success: false, message: 'Mã giảm giá này chỉ áp dụng cho quán khác.' });
        }
        if (!minOk) {
          return res.status(400).json({
            success: false,
            message: `Đơn hàng chưa đạt giá trị tối thiểu ${(Number(voucherDoc.min_order_value) || 0).toLocaleString('vi-VN')}đ cho mã này.`
          });
        }
        if (!limitOk) {
          return res.status(400).json({ success: false, message: 'Mã giảm giá đã hết lượt sử dụng.' });
        }

        const claimedVoucher = await vouchersCol.findOneAndUpdate(
          {
            _id: voucherDoc._id,
            is_active: { $ne: false },
            $or: [
              { usage_limit: null },
              { usage_limit: { $exists: false } },
              { $expr: { $lt: [{ $ifNull: ['$used_count', 0] }, '$usage_limit'] } }
            ]
          },
          { $inc: { used_count: 1 } },
          { returnDocument: 'after' }
        );
        const okVoucher = claimedVoucher && (claimedVoucher.value || claimedVoucher._id);
        if (!okVoucher) {
          return res.status(400).json({ success: false, message: 'Mã giảm giá vừa hết lượt sử dụng.' });
        }
        redeemedVoucher = { col: vouchersCol, _id: voucherDoc._id };

        if (voucherDoc.discount_type === 'PERCENTAGE') {
          const rawDisc = Math.round((grossItemsTotal * (Number(voucherDoc.discount_value) || 0)) / 100);
          totalVoucherDisc = voucherDoc.max_discount_amount
            ? Math.min(rawDisc, Number(voucherDoc.max_discount_amount))
            : rawDisc;
        } else {
          totalVoucherDisc = Math.min(grossItemsTotal, Math.max(0, Number(voucherDoc.discount_value) || 0));
        }
        resolvedIssuerType = voucherDoc.issuer_type === 'STORE' ? 'STORE' : 'PLATFORM';
        if (resolvedIssuerType === 'STORE') {
          resolvedStoreDiscount = Math.min(grossItemsTotal, totalVoucherDisc);
        } else {
          resolvedPlatformDiscount = Math.min(grossItemsTotal, totalVoucherDisc);
        }
      }

      if (resolvedCoinDiscount > 0) {
        const authDb = mongoose.connection.useDb('auth_db');
        const usersCol = authDb.collection('users');
        coinUserQuery = mongoose.isValidObjectId(resolvedCustomerId)
          ? { _id: new mongoose.Types.ObjectId(String(resolvedCustomerId)) }
          : { _id: String(resolvedCustomerId) };
        const deductedUser = await usersCol.findOneAndUpdate(
          { ...coinUserQuery, coins: { $gte: resolvedCoinDiscount } },
          { $inc: { coins: -resolvedCoinDiscount } },
          { returnDocument: 'after' }
        );
        const okDoc = deductedUser && (deductedUser.value || deductedUser._id);
        if (!okDoc) {
          return res.status(400).json({
            success: false,
            message: 'Số dư Xu FoodFast không đủ để áp dụng giảm giá cho đơn hàng này.'
          });
        }
        deductedCoins = resolvedCoinDiscount;
      }

      calculatedTotal = Math.max(0, grossItemsTotal + resolvedShippingFee - resolvedCoinDiscount - totalVoucherDisc);
    } else {
      resolvedStoreDiscount =
        resolvedIssuerType === 'STORE'
          ? Math.min(resolvedOriginalTotal, resolvedStoreDiscount)
          : 0;
    }

    // Tạo đơn hàng trạng thái PENDING (tách riêng paymentStatus: COD, PAID cho đơn 0đ, hoặc UNPAID cho VNPay)
    const initialPaymentStatus =
      normalizedPayMethod === 'COD'
        ? 'COD'
        : calculatedTotal === 0
        ? 'PAID'
        : 'UNPAID';

    const newOrder = new Order({
      restaurantId,
      customerId: String(resolvedCustomerId),
      restaurantName: restaurantName || null,
      restaurantImage: restaurantImage || null,
      items: verifiedItems,
      totalPrice: calculatedTotal,
      originalTotal: resolvedOriginalTotal,
      status: 'PENDING',
      paymentMethod: normalizedPayMethod,
      paymentStatus: initialPaymentStatus,
      deliveryAddress: typeof deliveryAddress === 'string' ? deliveryAddress.trim() : '',
      driverNote: driverNote || '',
      coinDiscount: resolvedCoinDiscount,
      voucherDiscount: totalVoucherDisc,
      voucherCode: voucherCode ? String(voucherCode).trim().toUpperCase() : null,
      voucherRedeemed: Boolean(redeemedVoucher),
      voucherReleased: false,
      voucherIssuerType: resolvedIssuerType,
      storeVoucherDiscount: resolvedStoreDiscount,
      platformVoucherDiscount: resolvedPlatformDiscount,
      shippingFee: resolvedShippingFee,
      rouletteSessionId: null,
      coinBonusMultiplier,
      rouletteMenuItemId,
      coinsRewarded: false,
      coinsRewardAmount: 0,
      isGroupOrder: Boolean(isGroupOrder),
      groupOrderRoomCode: groupOrderRoomCode || null,
      groupOrderInfo: groupOrderInfo || null,
      clientRequestId: normalizedClientReqId
    });

    const savedOrder = await newOrder.save();
    deductedCoins = 0; // Đã lưu đơn thành công -> không rollback Xu
    redeemedVoucher = null; // Đã lưu đơn thành công -> không rollback lượt voucher
    emitOrderEvent('order.created', savedOrder);
    console.log(`[orderController] 📝 Đã lưu đơn hàng vào MongoDB: ${savedOrder._id} (Phương thức: ${savedOrder.paymentMethod})`);

    // Bắn event 'order.created' qua RabbitMQ Topic Exchange (lược bỏ base64 data URI để tối ưu message)
    const lightweightItems = (savedOrder.items || []).map((it) => ({
      ...it,
      image: typeof it?.image === 'string' && !it.image.startsWith('data:') ? it.image : null
    }));
    const eventPayload = {
      orderId: savedOrder._id.toString(),
      restaurantId: savedOrder.restaurantId,
      customerId: savedOrder.customerId,
      items: lightweightItems,
      totalPrice: savedOrder.totalPrice,
      originalTotal: savedOrder.originalTotal,
      voucherCode: savedOrder.voucherCode,
      voucherIssuerType: savedOrder.voucherIssuerType,
      storeVoucherDiscount: savedOrder.storeVoucherDiscount,
      platformVoucherDiscount: savedOrder.platformVoucherDiscount,
      status: savedOrder.status,
      paymentMethod: savedOrder.paymentMethod,
      paymentStatus: savedOrder.paymentStatus,
      deliveryAddress: savedOrder.deliveryAddress || '',
      coinBonusMultiplier: savedOrder.coinBonusMultiplier,
      rouletteSessionId: savedOrder.rouletteSessionId,
      isGroupOrder: savedOrder.isGroupOrder,
      groupOrderRoomCode: savedOrder.groupOrderRoomCode,
      createdAt: savedOrder.createdAt
    };

    try {
      await publishEvent(DEFAULT_EXCHANGE, 'order.created', eventPayload);
    } catch (eventError) {
      console.warn('[orderController] ⚠️ Lưu ý: Chưa thể bắn event RabbitMQ lúc này:', eventError.message);
    }

    return res.status(201).json({
      success: true,
      message: 'Đơn hàng được tạo thành công với trạng thái PENDING và đã phát sự kiện order.created!',
      data: savedOrder
    });
  } catch (error) {
    if (deductedCoins > 0 && coinUserQuery && mongoose.connection && mongoose.connection.readyState === 1) {
      try {
        await mongoose.connection.useDb('auth_db').collection('users').updateOne(
          coinUserQuery,
          { $inc: { coins: deductedCoins } }
        );
      } catch {}
    }
    if (redeemedVoucher && redeemedVoucher.col && redeemedVoucher._id) {
      try {
        await redeemedVoucher.col.updateOne(
          { _id: redeemedVoucher._id, used_count: { $gt: 0 } },
          { $inc: { used_count: -1 } }
        );
      } catch {}
    }
    console.error('[orderController] ❌ Lỗi tạo đơn hàng:', error.message);
    return res.status(400).json({
      success: false,
      message: 'Lỗi khi tạo đơn hàng: ' + error.message
    });
  }
};

// 2. Lấy thông tin đơn hàng theo ID (GET /orders/:id)
exports.getOrderById = async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user && (req.user.userId || req.user.id || req.user._id);
    const userRole = String(req.user?.role || req.user?.userRole || '').toUpperCase();
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Vui lòng đăng nhập để xem đơn hàng' });
    }

    let order = null;
    try {
      order = await Order.findById(id);
    } catch (castErr) {
      if (castErr.name === 'CastError') {
        return res.status(404).json({ success: false, message: `Không tìm thấy đơn hàng với ID: ${id}` });
      }
      throw castErr;
    }

    if (!order) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy đơn hàng với ID: ${id}`
      });
    }

    const isOwner = order.customerId && String(order.customerId) === String(userId);
    const isStoreMember = await isStoreOwnerOrActiveStaff(userId, order.restaurantId);
    if (userRole !== 'ADMIN' && !isOwner && !isStoreMember) {
      return res.status(403).json({
        success: false,
        message: 'Bạn không có quyền xem đơn hàng của người khác'
      });
    }

    return res.status(200).json({
      success: true,
      data: order
    });
  } catch (error) {
    console.error('[orderController] ❌ Lỗi lấy đơn hàng:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi lấy chi tiết đơn hàng: ' + error.message
    });
  }
};

// 3. Lấy danh sách đơn hàng theo phân quyền (GET /orders)
exports.getAllOrders = async (req, res) => {
  try {
    const userId = req.user && (req.user.userId || req.user.id || req.user._id);
    const userRole = String(req.user?.role || req.user?.userRole || '').toUpperCase();
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Vui lòng đăng nhập để xem danh sách đơn hàng' });
    }

    const filter = {};
    if (userRole === 'ADMIN') {
      if (req.query.customerId) filter.customerId = String(req.query.customerId);
      if (req.query.restaurantId) filter.restaurantId = String(req.query.restaurantId);
    } else if (req.query.restaurantId) {
      const restId = String(req.query.restaurantId);
      const isStoreMember = await isStoreOwnerOrActiveStaff(userId, restId);
      if (!isStoreMember) {
        return res.status(403).json({
          success: false,
          message: 'Bạn không có quyền truy cập đơn hàng của cửa hàng này'
        });
      }
      filter.restaurantId = restId;
      // Hàng đợi bếp của Quán mặc định ẩn các đơn VNPay chưa hoàn tất thanh toán (UNPAID)
      if (req.query.includeUnpaid !== 'true') {
        filter.$nor = [{ paymentMethod: 'VNPAY', paymentStatus: 'UNPAID' }];
      }
    } else {
      filter.customerId = String(userId);
    }

    if (req.query.status) {
      filter.status = String(req.query.status);
    }

    // Bảo mật STRIDE (Denial of Service): Giới hạn số lượng bản ghi trả về tối đa 100
    const limit = Math.min(Math.max(1, Number(req.query.limit) || 50), 100);
    const page = Math.max(1, Number(req.query.page) || 1);
    const skip = (page - 1) * limit;

    const orders = await Order.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit);
    return res.status(200).json({
      success: true,
      page,
      limit,
      count: orders.length,
      data: orders
    });
  } catch (error) {
    console.error('[orderController] ❌ Lỗi lấy danh sách đơn:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi lấy danh sách đơn hàng: ' + error.message
    });
  }
};

// 4. Endpoint xử lý dọn dẹp đơn hàng cũ bị kẹt (Admin Only: POST /orders/cleanup-stale)
exports.cleanupStaleOrders = async (req, res) => {
  try {
    const userRole = String(req.user?.role || req.user?.userRole || '').toUpperCase();
    if (userRole !== 'ADMIN') {
      return res.status(403).json({
        success: false,
        message: 'Chỉ Admin mới có quyền dọn dẹp đơn hàng hệ thống.'
      });
    }
    const threshold = new Date(Date.now() - 30 * 1000);
    const result = await Order.updateMany(
      {
        status: { $in: ['PENDING', 'CONFIRMED', 'FINDING_DRIVER', 'DRIVER_ASSIGNED', 'DELIVERING'] },
        createdAt: { $lt: threshold }
      },
      {
        $set: {
          status: 'DELIVERED',
          driver_info: {
            name: 'Trần Văn Vận Chuyển (Đối tác Cloud)',
            vehicle: 'Honda Wave Alpha • 59-X1 888.88',
            phone: '0908 123 456'
          }
        }
      }
    );

    console.log(`[orderController] 🧹 Đã dọn dẹp và cập nhật ${result.modifiedCount} đơn hàng cũ sang DELIVERED`);
    if (result.modifiedCount > 0) {
      emitOrderEvent('order.updated', { status: 'DELIVERED', modifiedCount: result.modifiedCount });
    }
    return res.status(200).json({
      success: true,
      message: `Đã dọn dẹp và hoàn tất ${result.modifiedCount} đơn hàng cũ bị treo.`,
      modifiedCount: result.modifiedCount
    });
  } catch (error) {
    console.error('[orderController] ❌ Lỗi dọn dẹp đơn cũ:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi khi dọn dẹp đơn hàng cũ: ' + error.message
    });
  }
};

// 5. Cập nhật trạng thái đơn hàng (CONFIRMED, PREPARING, READY, CANCELLED, DELIVERED, COMPLETED)
exports.updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, note, cancelReason } = req.body;
    const userId = req.user && (req.user.userId || req.user.id || req.user._id);
    const userRole = String(req.user?.role || req.user?.userRole || '').toUpperCase();
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Vui lòng đăng nhập để cập nhật đơn hàng' });
    }

    let order = null;
    try {
      order = await Order.findById(id);
    } catch (castErr) {
      if (castErr.name === 'CastError') {
        return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
      }
      throw castErr;
    }
    if (!order) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
    }

    // Bảo mật STRIDE (Tampering): Whitelist các trạng thái hợp lệ
    const validStatuses = [
      'PENDING', 'CONFIRMED', 'PREPARING', 'READY',
      'FINDING_DRIVER', 'DRIVER_ASSIGNED', 'PICKED_UP', 'DELIVERING',
      'DELIVERED', 'COMPLETED', 'CANCELLED'
    ];
    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Trạng thái không hợp lệ: ${status}`
      });
    }

    let isStoreMember = false;
    // Bảo mật STRIDE (Elevation of Privilege): Kiểm tra chặt chẽ theo vai trò & sở hữu
    if (userRole === 'ADMIN') {
      // Admin có toàn quyền điều phối
    } else if (userRole === 'DRIVER') {
      if (!status || !['DRIVER_ASSIGNED', 'PICKED_UP', 'DELIVERING', 'DELIVERED'].includes(status)) {
        return res.status(403).json({
          success: false,
          message: 'Tài xế chỉ được phép cập nhật trạng thái giao vận!'
        });
      }
    } else {
      isStoreMember = await isStoreOwnerOrActiveStaff(userId, order.restaurantId);
      if (!isStoreMember) {
        if (order.customerId && String(order.customerId) !== String(userId)) {
          return res.status(403).json({
            success: false,
            message: 'Bạn không có quyền can thiệp vào đơn hàng của người khác!'
          });
        }
        if (status !== 'CANCELLED') {
          return res.status(403).json({
            success: false,
            message: 'Khách hàng chỉ được phép tự hủy đơn hàng ở trạng thái PENDING!'
          });
        }
        if (order.status !== 'PENDING') {
          return res.status(400).json({
            success: false,
            message: 'Đơn hàng đã được quán xác nhận hoặc đang chuẩn bị, không thể tự hủy!'
          });
        }
      } else if (status === 'CANCELLED') {
        if (['PICKED_UP', 'DELIVERING', 'DELIVERED', 'COMPLETED'].includes(order.status)) {
          return res.status(400).json({
            success: false,
            message: 'Đơn hàng đang giao hoặc đã hoàn tất, quán không thể tự hủy. Vui lòng liên hệ Admin!'
          });
        }
      }
    }

    if (status === 'CANCELLED' && order.status === 'CANCELLED') {
      return res.status(400).json({
        success: false,
        message: 'Đơn hàng này đã được hủy trước đó.'
      });
    }

    if (status) order.status = status;
    if (note) order.driverNote = (order.driverNote ? order.driverNote + ' | ' : '') + note;

    if (['CONFIRMED', 'PREPARING'].includes(order.status) && !order.confirmedAt) {
      order.confirmedAt = new Date();
    }
    if (['READY', 'FINDING_DRIVER'].includes(order.status) && !order.readyAt) {
      order.readyAt = new Date();
    }
    if (['DELIVERED', 'COMPLETED'].includes(order.status) && !order.deliveredAt) {
      order.deliveredAt = new Date();
    }

    if (status === 'CANCELLED') {
      const resolvedActor =
        userRole === 'ADMIN' ? 'ADMIN' : isStoreMember ? 'MERCHANT' : 'CUSTOMER';
      const defaultReason =
        resolvedActor === 'MERCHANT'
          ? 'Quán từ chối đơn / Hết món'
          : resolvedActor === 'ADMIN'
          ? 'Quản trị viên hủy đơn'
          : 'Khách hàng hủy đơn';
      const cleanCancelReason = String(cancelReason || note || defaultReason).trim().slice(0, 300);

      order.cancelledBy = resolvedActor;
      order.cancelledAt = new Date();
      order.cancelReason = cleanCancelReason;

      if (String(order.paymentMethod || '').toUpperCase() === 'VNPAY' && order.paymentStatus === 'PAID') {
        order.paymentStatus = 'REFUND_PENDING';
      } else if (order.paymentStatus === 'UNPAID') {
        order.paymentStatus = 'FAILED';
      }

      // Hoàn Xu FoodFast nguyên tử nếu khách đã dùng Xu và chưa từng hoàn trước đó
      if (Number(order.coinDiscount) > 0 && !order.coinsRefunded && order.customerId) {
        let refundedClaimed = true;
        if (mongoose.connection && mongoose.connection.readyState === 1 && typeof Order.findOneAndUpdate === 'function') {
          const claimedDoc = await Order.findOneAndUpdate(
            { _id: order._id, coinsRefunded: { $ne: true } },
            { $set: { coinsRefunded: true } },
            { new: true }
          );
          refundedClaimed = Boolean(claimedDoc);
        }
        if (refundedClaimed) {
          order.coinsRefunded = true;
          await creditUserCoins(
            order.customerId,
            Number(order.coinDiscount),
            'ORDER_CANCEL_REFUND',
            order._id
          );
        }
      }

      // Hoàn lại lượt sử dụng voucher nếu đơn từng trừ quota trước khi hủy
      await releaseOrderVoucherIfNeeded(order);
    }

    // Tự động thưởng x2 Xu khi hoàn tất giao hàng thành công (DELIVERED / COMPLETED)
    if (['DELIVERED', 'COMPLETED'].includes(order.status)) {
      await rewardRouletteCoinsIfEligible(order);
    }

    await order.save();

    emitOrderEvent('order.updated', order);
    const routingKey = ['DELIVERED', 'COMPLETED'].includes(order.status) ? 'order.completed' : 'order.status_updated';
    if (typeof publishEvent === 'function') {
      Promise.resolve(publishEvent(DEFAULT_EXCHANGE, routingKey, {
        orderId: order._id ? String(order._id) : id,
        restaurantId: order.restaurantId ? String(order.restaurantId) : null,
        customerId: order.customerId ? String(order.customerId) : null,
        status: order.status,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        cancelledBy: order.cancelledBy || null,
        cancelReason: order.cancelReason || '',
        coinBonusMultiplier: order.coinBonusMultiplier,
        rewardCoins: order.coinsRewardAmount || (order.coinBonusMultiplier > 1 ? 2000 : 1000)
      })).catch(() => {});

      // Chỉ khi Chủ quán báo nấu xong (READY / FINDING_DRIVER) mới phát order.ready để kích hoạt Delivery Service
      if (['READY', 'FINDING_DRIVER'].includes(order.status)) {
        const lightweightItems = (order.items || []).map((it) => ({
          ...it,
          image: typeof it?.image === 'string' && !it.image.startsWith('data:') ? it.image : null
        }));
        Promise.resolve(publishEvent(DEFAULT_EXCHANGE, 'order.ready', {
          orderId: order._id ? String(order._id) : id,
          restaurantId: order.restaurantId ? String(order.restaurantId) : null,
          restaurantName: order.restaurantName || null,
          customerId: order.customerId ? String(order.customerId) : null,
          items: lightweightItems,
          totalPrice: order.totalPrice,
          shippingFee: order.shippingFee,
          deliveryAddress: order.deliveryAddress || '',
          driverNote: order.driverNote || '',
          paymentMethod: order.paymentMethod,
          paymentStatus: order.paymentStatus,
          readyAt: order.readyAt || new Date()
        })).catch(() => {});
      }

      // Khi đơn bị hủy -> phát order.cancelled để Delivery Service đóng chuyến tìm tài xế nếu có
      if (order.status === 'CANCELLED') {
        Promise.resolve(publishEvent(DEFAULT_EXCHANGE, 'order.cancelled', {
          orderId: order._id ? String(order._id) : id,
          restaurantId: order.restaurantId ? String(order.restaurantId) : null,
          customerId: order.customerId ? String(order.customerId) : null,
          cancelledBy: order.cancelledBy || null,
          cancelReason: order.cancelReason || '',
          paymentStatus: order.paymentStatus || null,
          cancelledAt: order.cancelledAt || new Date()
        })).catch(() => {});
      }
    }

    return res.status(200).json({
      success: true,
      message: `Đã cập nhật trạng thái đơn hàng sang ${order.status}`,
      data: order
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 6. Chỉnh sửa đơn hàng khi hết món hoặc sai giá (theo quy trình FoodFast Partner)
exports.modifyOrderItems = async (req, res) => {
  try {
    const { id } = req.params;
    const { items, reason, note } = req.body;
    const userId = req.user && (req.user.userId || req.user.id || req.user._id);
    const userRole = String(req.user?.role || req.user?.userRole || '').toUpperCase();
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Vui lòng đăng nhập để chỉnh sửa đơn hàng' });
    }

    let order = null;
    try {
      order = await Order.findById(id);
    } catch (castErr) {
      if (castErr.name === 'CastError') {
        return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
      }
      throw castErr;
    }
    if (!order) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
    }

    if (userRole !== 'ADMIN') {
      const isStoreMember = await isStoreOwnerOrActiveStaff(userId, order.restaurantId);
      if (!isStoreMember) {
        return res.status(403).json({
          success: false,
          message: 'Chỉ chủ cửa hàng hoặc nhân viên được phân quyền mới có thể chỉnh sửa đơn hàng!'
        });
      }
    }

    if (order.isModifiedByMerchant) {
      return res.status(400).json({
        success: false,
        message: 'Đơn hàng này đã được chỉnh sửa 1 lần trước đó. Quy định chỉ cho phép chỉnh sửa tối đa 1 lần!'
      });
    }

    if (items && Array.isArray(items)) {
      // Bảo mật STRIDE (Tampering): Kiểm tra giá và số lượng món ăn khi sửa
      for (const item of items) {
        const price = Number(item.price);
        const qty = Number(item.quantity);
        if (isNaN(price) || price < 0 || isNaN(qty) || qty < 1 || !Number.isInteger(qty)) {
          return res.status(400).json({
            success: false,
            message: 'Dữ liệu món ăn không hợp lệ: Số lượng phải là số nguyên dương và giá không âm.'
          });
        }
      }

      order.items = items;
      const newItemsTotal = items.reduce((sum, it) => sum + (Number(it.price) || 0) * (Number(it.quantity) || 1), 0);
      const discount = (order.coinDiscount || 0) + (order.voucherDiscount || 0);
      const shipping = order.shippingFee || 16000;
      order.totalPrice = Math.max(0, newItemsTotal - discount + shipping);
    }

    order.isModifiedByMerchant = true;
    order.modifyReason = reason || 'Món đã hết';
    if (note) order.driverNote = (order.driverNote ? order.driverNote + ' | ' : '') + note;

    await order.save();
    emitOrderEvent('order.updated', order);
    return res.status(200).json({
      success: true,
      message: 'Chỉnh sửa đơn hàng thành công!',
      data: order
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

exports.fetchRouletteSession = fetchRouletteSession;
exports.consumeRouletteSession = consumeRouletteSession;
exports.creditUserCoins = creditUserCoins;
exports.rewardRouletteCoinsIfEligible = rewardRouletteCoinsIfEligible;
exports.releaseOrderVoucherIfNeeded = releaseOrderVoucherIfNeeded;
