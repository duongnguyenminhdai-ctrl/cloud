const Order = require('../models/Order');
const mongoose = require('mongoose');
const { publishEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');
const { subscribe, emitOrderEvent } = require('../utils/realtimeHub');
const { calculateMerchantSettlement } = require('../utils/settlementEngine');

const ALLOWED_PAYMENT_METHODS = new Set(['VNPAY', 'COD']);
const MIN_SHIPPING_FEE = 16000;

function normalizeServiceBaseUrl(rawUrl, fallbackUrl) {
  const cleaned = String(rawUrl || fallbackUrl || '').trim();
  if (!cleaned) return '';
  try {
    const parsed = new URL(cleaned);
    return parsed.origin;
  } catch {
    return cleaned.replace(/\/api\/v1(\/.*)?$/i, '').replace(/\/+$/, '');
  }
}

function getRestaurantServiceUrl() {
  return normalizeServiceBaseUrl(
    process.env.RESTAURANT_SERVICE_URL,
    process.env.NODE_ENV === 'production'
      ? 'http://restaurant-service:3001'
      : 'http://localhost:3001'
  );
}

function getAuthServiceUrl() {
  return normalizeServiceBaseUrl(
    process.env.AUTH_SERVICE_URL,
    process.env.NODE_ENV === 'production'
      ? 'http://auth-service:3005'
      : 'http://localhost:3005'
  );
}

const { getCorrelationHeaders } = require('../utils/correlation');

function getInternalHeaders() {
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
 * Hoàn lại 1 lượt sử dụng voucher nguyên tử qua Internal HTTP API của restaurant-service (Zero useDb)
 */
async function releaseOrderVoucherIfNeeded(order) {
  if (!order || !order.voucherCode || !order.voucherRedeemed || order.voucherReleased) {
    return false;
  }
  const cleanCode = String(order.voucherCode).trim().toUpperCase();
  if (!cleanCode) return false;
  if (process.env.NODE_ENV === 'test' && (!mongoose.connection || mongoose.connection.readyState !== 1)) {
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

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    try {
      await fetch(`${getRestaurantServiceUrl()}/api/v1/vouchers/internal/release`, {
        method: 'POST',
        headers: getInternalHeaders(),
        body: JSON.stringify({ voucher_code: cleanCode }),
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeoutId);
    }
    return true;
  } catch (err) {
    console.warn('[orderController] ⚠️ Không thể hoàn lượt voucher:', err.message);
    return false;
  }
}

/**
 * Kiểm tra userId có phải Chủ quán (ownerId) của cửa hàng qua Internal HTTP API restaurant-service (Zero useDb)
 */
async function isStoreOwnerOrActiveStaff(userId, restaurantId) {
  if (!userId || !restaurantId) return false;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), process.env.NODE_ENV === 'test' ? 2000 : 10000);
  try {
    const resp = await fetch(
      `${getRestaurantServiceUrl()}/api/v1/stores/internal/owner-check?restaurantId=${encodeURIComponent(
        String(restaurantId)
      )}&userId=${encodeURIComponent(String(userId))}`,
      {
        method: 'GET',
        headers: getInternalHeaders(),
        signal: controller.signal
      }
    );
    if (!resp.ok) return false;
    const data = await resp.json();
    return Boolean(data?.isOwner);
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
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
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch(`${getRestaurantServiceUrl()}/api/v1/restaurants/roulette/session/${sessionId}`, {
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
  } catch {
    // Graceful null
  }
  return null;
}

/**
 * Đánh dấu tiêu thụ phiên quay Roulette sau khi đơn hàng được tạo thành công
 */
async function consumeRouletteSession(sessionId, { orderId, userId, menuItemId, orderItemName }) {
  if (!sessionId) return false;
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch(`${getRestaurantServiceUrl()}/api/v1/restaurants/roulette/session/${sessionId}/consume`, {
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
  } catch {
    // silent
  }
  return false;
}

/**
 * Cộng/hoàn Xu FoodFast cho người dùng qua Internal HTTP API của Auth Service (Zero useDb)
 */
async function creditUserCoins(userId, amount = 2000, reason = 'ROULETTE_DOUBLE_COINS', orderId = null) {
  if (!userId || amount <= 0) return null;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), process.env.NODE_ENV === 'test' ? 3000 : 12000);
  try {
    const resp = await fetch(`${getAuthServiceUrl()}/api/v1/auth/coins/reward`, {
      method: 'POST',
      headers: getInternalHeaders(),
      body: JSON.stringify({
        userId: String(userId),
        amount,
        reason,
        orderId: orderId ? String(orderId) : null
      }),
      signal: controller.signal
    });
    if (resp && resp.ok) {
      const data = await resp.json();
      if (data && data.success) {
        return Number(data.coins ?? 0);
      }
    }
  } catch (apiErr) {
    console.warn('[orderController] ⚠️ Chưa thể cộng Xu qua Auth Service API:', apiErr.message);
  } finally {
    clearTimeout(timeoutId);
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
  let deductedUserId = null;
  let redeemedVoucherCode = null;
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
      voucherApplyTo,
      shippingDiscount,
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
    let resolvedRestaurantImage = restaurantImage || null;
    let resolvedShippingFee = Math.max(MIN_SHIPPING_FEE, Number(shippingFee) || MIN_SHIPPING_FEE);
    let resolvedCoinDiscount = Math.max(0, Math.round(Number(coinDiscount) || 0));
    let totalVoucherDisc = Math.max(0, Number(voucherDiscount) || 0);
    let resolvedVoucherApplyTo =
      String(voucherApplyTo || '').trim().toUpperCase() === 'SHIPPING' ? 'SHIPPING' : 'ORDER';
    let resolvedShippingDiscount =
      resolvedVoucherApplyTo === 'SHIPPING'
        ? Math.min(resolvedShippingFee, Math.max(0, Number(shippingDiscount ?? totalVoucherDisc) || 0))
        : 0;
    let resolvedIssuerType =
      voucherIssuerType === 'STORE' || voucherIssuerType === 'PLATFORM'
        ? voucherIssuerType
        : totalVoucherDisc > 0
        ? 'PLATFORM'
        : null;
    let resolvedStoreDiscount =
      resolvedVoucherApplyTo !== 'SHIPPING' && resolvedIssuerType === 'STORE'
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

    // Khi kết nối live hoặc E2E liên dịch vụ: xác thực giá món, voucher và trừ Xu qua Internal HTTP APIs (Zero useDb)
    if (process.env.NODE_ENV !== 'test' || (mongoose.connection && mongoose.connection.readyState === 1)) {
      const storeCtrl = new AbortController();
      const storeTimer = setTimeout(() => storeCtrl.abort(), 12000);
      let storeDoc = null;
      const baseRestaurantUrl = getRestaurantServiceUrl();
      try {
        let storeResp = await fetch(
          `${baseRestaurantUrl}/api/v1/stores/internal/${encodeURIComponent(String(restaurantId))}`,
          { method: 'GET', headers: getInternalHeaders(), signal: storeCtrl.signal }
        );
        if (storeResp.status === 404) {
          // Thử fallback endpoint công khai phòng trường hợp sai prefix route / deploy lệch phiên bản
          const fallbackResp = await fetch(
            `${baseRestaurantUrl}/api/v1/restaurants/${encodeURIComponent(String(restaurantId))}`,
            { method: 'GET', headers: { Accept: 'application/json' }, signal: storeCtrl.signal }
          ).catch(() => null);
          if (fallbackResp && fallbackResp.ok) {
            storeResp = fallbackResp;
          }
        }
        if (storeResp.status === 404) {
          return res.status(404).json({
            success: false,
            code: 'RESTAURANT_NOT_FOUND',
            restaurantId: String(restaurantId),
            message: `Không tìm thấy cửa hàng hợp lệ${restaurantName ? ` ("${restaurantName}")` : ''}. Cửa hàng có thể đã bị xóa hoặc ngừng hoạt động — vui lòng gỡ khỏi giỏ hàng và chọn lại quán.`
          });
        }
        if (!storeResp.ok) {
          return res.status(503).json({ success: false, message: 'Không thể xác thực thông tin cửa hàng lúc này.' });
        }
        const storeJson = await storeResp.json();
        storeDoc = storeJson?.data || null;
      } catch {
        return res.status(503).json({ success: false, message: 'Dịch vụ nhà hàng tạm thời chưa phản hồi.' });
      } finally {
        clearTimeout(storeTimer);
      }

      if (!storeDoc) {
        return res.status(404).json({
          success: false,
          code: 'RESTAURANT_NOT_FOUND',
          restaurantId: String(restaurantId),
          message: `Không tìm thấy cửa hàng hợp lệ${restaurantName ? ` ("${restaurantName}")` : ''}. Cửa hàng có thể đã bị xóa hoặc ngừng hoạt động — vui lòng gỡ khỏi giỏ hàng và chọn lại quán.`
        });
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

      if (!resolvedRestaurantImage && typeof storeDoc.image === 'string' && storeDoc.image.trim()) {
        resolvedRestaurantImage = storeDoc.image.trim();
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
          (item.options && (Array.isArray(item.options) ? item.options.length > 0 : Object.keys(item.options).length > 0)) ||
          Boolean(item.selectedSize) ||
          (Array.isArray(item.selectedToppings) && item.selectedToppings.length > 0) ||
          (Array.isArray(item.selectedOptionsSummary) && item.selectedOptionsSummary.length > 0) ||
          (Array.isArray(item.toppings) && item.toppings.length > 0);
        const safePrice = hasOptions
          ? Math.max(baseMenuPrice, Number(item.price) || 0)
          : baseMenuPrice;
        const itemImg = typeof item.image === 'string' && item.image.trim() ? item.image.trim() : '';
        const itemImgAlt = typeof item.imageUrl === 'string' && item.imageUrl.trim() ? item.imageUrl.trim() : '';
        const menuImg = typeof matchedMenu.image === 'string' && matchedMenu.image.trim() ? matchedMenu.image.trim() : '';
        const resolvedImg = itemImg || itemImgAlt || menuImg || undefined;
        return { ...item, ...(resolvedImg ? { image: resolvedImg } : {}), price: safePrice };
      });

      grossItemsTotal = verifiedItems.reduce(
        (sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 1),
        0
      );
      resolvedOriginalTotal = grossItemsTotal;

      // Xác thực & trừ lượt Voucher nguyên tử qua restaurant-service Internal API
      totalVoucherDisc = 0;
      resolvedVoucherApplyTo = 'ORDER';
      resolvedShippingDiscount = 0;
      let foodVoucherDiscount = 0;
      resolvedIssuerType = null;
      resolvedStoreDiscount = 0;
      resolvedPlatformDiscount = 0;

      if (voucherCode) {
        const cleanVoucherCode = String(voucherCode).trim().toUpperCase();
        const vchCtrl = new AbortController();
        const vchTimer = setTimeout(() => vchCtrl.abort(), 12000);
        let voucherResJson = null;
        let voucherHttpStatus = 400;
        let voucherOk = false;
        try {
          const vchResp = await fetch(`${getRestaurantServiceUrl()}/api/v1/vouchers/internal/redeem`, {
            method: 'POST',
            headers: getInternalHeaders(),
            body: JSON.stringify({
              voucher_code: cleanVoucherCode,
              cart_total: grossItemsTotal,
              shipping_fee: resolvedShippingFee,
              store_id: String(restaurantId),
              userId: String(resolvedCustomerId)
            }),
            signal: vchCtrl.signal
          });
          voucherHttpStatus = vchResp.status;
          voucherOk = vchResp.ok;
          voucherResJson = await vchResp.json().catch(() => null);
        } catch {
          return res.status(503).json({ success: false, message: 'Không thể xác thực mã giảm giá với máy chủ khuyến mãi.' });
        } finally {
          clearTimeout(vchTimer);
        }

        if (!voucherOk || !voucherResJson?.success || !voucherResJson?.data) {
          return res.status(voucherHttpStatus >= 400 && voucherHttpStatus < 500 ? voucherHttpStatus : 400).json({
            success: false,
            message: voucherResJson?.message || 'Mã giảm giá không hợp lệ hoặc đã hết lượt.'
          });
        }

        redeemedVoucherCode = cleanVoucherCode;
        const vData = voucherResJson.data;
        const vApplyTo = String(vData.apply_to || '').trim().toUpperCase();
        const vDiscType = String(vData.discount_type || '').trim().toUpperCase();
        const isShippingVch =
          vApplyTo === 'SHIPPING' ||
          vData.is_shipping_voucher === true ||
          vDiscType === 'FREE_SHIPPING' ||
          (vApplyTo !== 'ORDER' && vData.issuer_type !== 'STORE' && vDiscType !== 'PERCENTAGE' && /^FREESHIP/i.test(cleanVoucherCode));

        resolvedIssuerType = vData.issuer_type === 'STORE' ? 'STORE' : 'PLATFORM';

        if (isShippingVch) {
          resolvedVoucherApplyTo = 'SHIPPING';
          resolvedShippingDiscount = Math.min(
            resolvedShippingFee,
            Math.max(0, Number(vData.shipping_discount ?? vData.discount_amount) || 0)
          );
          foodVoucherDiscount = 0;
          totalVoucherDisc = resolvedShippingDiscount;
          resolvedStoreDiscount = 0;
          resolvedPlatformDiscount = resolvedShippingDiscount;
        } else {
          resolvedVoucherApplyTo = 'ORDER';
          resolvedShippingDiscount = 0;
          foodVoucherDiscount = Math.min(grossItemsTotal, Math.max(0, Number(vData.discount_amount) || 0));
          totalVoucherDisc = foodVoucherDiscount;
          if (resolvedIssuerType === 'STORE') {
            resolvedStoreDiscount = foodVoucherDiscount;
          } else {
            resolvedPlatformDiscount = foodVoucherDiscount;
          }
        }
      }

      // Giới hạn Xu tối đa bằng tiền món ăn sau voucher giảm món (không bị ảnh hưởng bởi voucher giảm phí ship)
      const maxCoinEligibleFood = Math.max(0, grossItemsTotal - foodVoucherDiscount);
      resolvedCoinDiscount = Math.min(resolvedCoinDiscount, maxCoinEligibleFood);

      if (resolvedCoinDiscount > 0) {
        const coinCtrl = new AbortController();
        const coinTimer = setTimeout(() => coinCtrl.abort(), 12000);
        let coinOk = false;
        let coinJson = null;
        try {
          const coinResp = await fetch(`${getAuthServiceUrl()}/api/v1/auth/internal/coins/deduct`, {
            method: 'POST',
            headers: getInternalHeaders(),
            body: JSON.stringify({
              userId: String(resolvedCustomerId),
              amount: resolvedCoinDiscount
            }),
            signal: coinCtrl.signal
          });
          coinOk = coinResp.ok;
          coinJson = await coinResp.json().catch(() => null);
        } catch {
          // Rollback voucher nếu vừa claim thành công mà auth-service lỗi mạng
          if (redeemedVoucherCode) {
            fetch(`${getRestaurantServiceUrl()}/api/v1/vouchers/internal/release`, {
              method: 'POST',
              headers: getInternalHeaders(),
              body: JSON.stringify({ voucher_code: redeemedVoucherCode })
            }).catch(() => {});
            redeemedVoucherCode = null;
          }
          return res.status(503).json({ success: false, message: 'Không thể kiểm tra số dư Xu với Auth Service.' });
        } finally {
          clearTimeout(coinTimer);
        }

        if (!coinOk || !coinJson?.success) {
          if (redeemedVoucherCode) {
            fetch(`${getRestaurantServiceUrl()}/api/v1/vouchers/internal/release`, {
              method: 'POST',
              headers: getInternalHeaders(),
              body: JSON.stringify({ voucher_code: redeemedVoucherCode })
            }).catch(() => {});
            redeemedVoucherCode = null;
          }
          return res.status(400).json({
            success: false,
            message: coinJson?.message || 'Số dư Xu FoodFast không đủ để áp dụng giảm giá cho đơn hàng này.'
          });
        }
        deductedCoins = resolvedCoinDiscount;
        deductedUserId = String(resolvedCustomerId);
      }

      const netFoodTotal = Math.max(0, grossItemsTotal - foodVoucherDiscount - resolvedCoinDiscount);
      const netShippingFee = Math.max(0, resolvedShippingFee - resolvedShippingDiscount);
      calculatedTotal = netFoodTotal + netShippingFee;
    } else {
      resolvedStoreDiscount =
        resolvedVoucherApplyTo !== 'SHIPPING' && resolvedIssuerType === 'STORE'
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
      restaurantImage: resolvedRestaurantImage,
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
      voucherRedeemed: Boolean(redeemedVoucherCode),
      voucherReleased: false,
      voucherIssuerType: resolvedIssuerType,
      voucherApplyTo: resolvedVoucherApplyTo,
      storeVoucherDiscount: resolvedStoreDiscount,
      platformVoucherDiscount: resolvedPlatformDiscount,
      shippingDiscount: resolvedShippingDiscount,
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
    deductedUserId = null;
    redeemedVoucherCode = null; // Đã lưu đơn thành công -> không rollback lượt voucher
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
    if (deductedCoins > 0 && deductedUserId) {
      try {
        await creditUserCoins(deductedUserId, deductedCoins, 'ORDER_CREATE_ROLLBACK');
      } catch {}
    }
    if (redeemedVoucherCode) {
      try {
        await fetch(`${getRestaurantServiceUrl()}/api/v1/vouchers/internal/release`, {
          method: 'POST',
          headers: getInternalHeaders(),
          body: JSON.stringify({ voucher_code: redeemedVoucherCode })
        });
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

    let latestCoinsBalance = null;
    let refundedCoinsTotal = 0;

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

      // 1. Hoàn Xu FoodFast nguyên tử nếu khách đã dùng Xu lúc đặt và chưa từng hoàn trước đó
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
          const updatedBal = await creditUserCoins(
            order.customerId,
            Number(order.coinDiscount),
            'ORDER_CANCEL_REFUND',
            order._id
          );
          if (updatedBal !== null) {
            order.coinsRefunded = true;
            latestCoinsBalance = updatedBal;
            refundedCoinsTotal += Number(order.coinDiscount);
          } else if (mongoose.connection && mongoose.connection.readyState === 1 && typeof Order.findOneAndUpdate === 'function') {
            await Order.findOneAndUpdate(
              { _id: order._id },
              { $set: { coinsRefunded: false } }
            ).catch(() => {});
          }
        }
      }

      // 2. Đơn đã thanh toán VNPay (PAID): quy đổi 100% số tiền đã trả thành FoodFast Xu (1 VNĐ = 1 Xu)
      const isVnpayPaid =
        String(order.paymentMethod || '').toUpperCase() === 'VNPAY' &&
        String(order.paymentStatus || '').toUpperCase() === 'PAID';
      if (isVnpayPaid) {
        const vnpayPaidAmount = Math.max(0, Math.round(Number(order.totalPrice) || 0));
        if (vnpayPaidAmount === 0) {
          order.paymentStatus = 'REFUNDED';
        } else if (!order.vnpayRefundedToCoins && order.customerId) {
          let vnpayClaimed = true;
          if (mongoose.connection && mongoose.connection.readyState === 1 && typeof Order.findOneAndUpdate === 'function') {
            const claimedVnpay = await Order.findOneAndUpdate(
              { _id: order._id, vnpayRefundedToCoins: { $ne: true } },
              { $set: { vnpayRefundedToCoins: true, vnpayRefundCoinsAmount: vnpayPaidAmount } },
              { new: true }
            );
            vnpayClaimed = Boolean(claimedVnpay);
          }
          if (vnpayClaimed) {
            const updatedBal = await creditUserCoins(
              order.customerId,
              vnpayPaidAmount,
              'VNPAY_CANCEL_TO_COINS',
              order._id
            );
            if (updatedBal !== null) {
              order.vnpayRefundedToCoins = true;
              order.vnpayRefundCoinsAmount = vnpayPaidAmount;
              order.paymentStatus = 'REFUNDED';
              latestCoinsBalance = updatedBal;
              refundedCoinsTotal += vnpayPaidAmount;
            } else {
              order.vnpayRefundedToCoins = false;
              order.vnpayRefundCoinsAmount = 0;
              order.paymentStatus = 'REFUND_PENDING';
              if (mongoose.connection && mongoose.connection.readyState === 1 && typeof Order.findOneAndUpdate === 'function') {
                await Order.findOneAndUpdate(
                  { _id: order._id },
                  { $set: { vnpayRefundedToCoins: false, vnpayRefundCoinsAmount: 0 } }
                ).catch(() => {});
              }
            }
          }
        } else if (order.vnpayRefundedToCoins) {
          order.paymentStatus = 'REFUNDED';
        } else {
          order.paymentStatus = 'REFUND_PENDING';
        }
      } else if (order.paymentStatus === 'UNPAID') {
        order.paymentStatus = 'FAILED';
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
        restaurantName: order.restaurantName || null,
        customerId: order.customerId ? String(order.customerId) : null,
        status: order.status,
        totalPrice: Number(order.totalPrice) || 0,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        coinDiscount: Number(order.coinDiscount) || 0,
        coinsRefunded: Boolean(order.coinsRefunded),
        vnpayRefundedToCoins: Boolean(order.vnpayRefundedToCoins),
        vnpayRefundCoinsAmount: Number(order.vnpayRefundCoinsAmount) || 0,
        newCoinsBalance: latestCoinsBalance,
        refundedCoinsTotal,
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

      // Khi đơn bị hủy -> phát order.cancelled để Delivery Service đóng chuyến tìm tài xế & cập nhật Payment/Thông báo
      if (order.status === 'CANCELLED') {
        Promise.resolve(publishEvent(DEFAULT_EXCHANGE, 'order.cancelled', {
          orderId: order._id ? String(order._id) : id,
          restaurantId: order.restaurantId ? String(order.restaurantId) : null,
          restaurantName: order.restaurantName || null,
          customerId: order.customerId ? String(order.customerId) : null,
          totalPrice: Number(order.totalPrice) || 0,
          cancelledBy: order.cancelledBy || null,
          cancelReason: order.cancelReason || '',
          paymentMethod: order.paymentMethod || null,
          paymentStatus: order.paymentStatus || null,
          coinDiscount: Number(order.coinDiscount) || 0,
          coinsRefunded: Boolean(order.coinsRefunded),
          vnpayRefundedToCoins: Boolean(order.vnpayRefundedToCoins),
          vnpayRefundCoinsAmount: Number(order.vnpayRefundCoinsAmount) || 0,
          newCoinsBalance: latestCoinsBalance,
          refundedCoinsTotal,
          cancelledAt: order.cancelledAt || new Date()
        })).catch(() => {});
      }
    }

    return res.status(200).json({
      success: true,
      message: `Đã cập nhật trạng thái đơn hàng sang ${order.status}`,
      data: order,
      ...(latestCoinsBalance !== null ? { newCoinsBalance: latestCoinsBalance } : {}),
      ...(refundedCoinsTotal > 0 ? { refundedCoinsTotal } : {})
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

// =============================================================================
// INTERNAL SERVICE-TO-SERVICE ENDPOINTS CHO ORDER SERVICE (ZERO useDb)
// =============================================================================

// 7.1 Lấy chi tiết 1 đơn hàng cho Payment / Review / Delivery Service (GET /api/v1/orders/internal/:id)
exports.internalGetOrderById = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) return res.status(400).json({ success: false, message: 'Thiếu ID đơn hàng' });
    let order = null;
    try {
      const orderQuery = Order.findById(id);
      order = orderQuery && typeof orderQuery.lean === 'function'
        ? await orderQuery.lean()
        : await orderQuery;
    } catch (castErr) {
      if (castErr.name === 'CastError') return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
      throw castErr;
    }
    if (!order) return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
    return res.status(200).json({ success: true, data: order });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 7.2 Lấy danh sách đơn đã hoàn tất & đang xử lý của quán cho đối soát ví (GET /api/v1/orders/internal/by-store/:restaurantId)
exports.internalGetOrdersByStore = async (req, res) => {
  try {
    const restaurantId = String(req.params.restaurantId || '').trim();
    if (!restaurantId) return res.status(400).json({ success: false, message: 'Thiếu restaurantId' });
    const storeIdFilters = mongoose.isValidObjectId(restaurantId)
      ? [restaurantId, new mongoose.Types.ObjectId(restaurantId)]
      : [restaurantId];

    const [completedOrders, pendingOrders] = await Promise.all([
      Order.find({ restaurantId: { $in: storeIdFilters }, status: { $in: ['DELIVERED', 'COMPLETED'] } }),
      Order.find({
        restaurantId: { $in: storeIdFilters },
        status: { $nin: ['DELIVERED', 'COMPLETED', 'CANCELLED', 'FAILED'] },
        $nor: [{ paymentMethod: 'VNPAY', paymentStatus: 'UNPAID' }]
      })
    ]);

    return res.status(200).json({
      success: true,
      completedOrders: completedOrders || [],
      pendingOrders: pendingOrders || []
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 7.3 Lấy các đơn READY / FINDING_DRIVER chưa hoàn tất cho Delivery auto-simulation (GET /api/v1/orders/internal/ready-queue)
exports.internalGetReadyQueue = async (req, res) => {
  try {
    const limit = Math.min(Math.max(1, Number(req.query?.limit) || 50), 100);
    const query = Order.find({ status: { $in: ['READY', 'FINDING_DRIVER'] } });
    const orders = typeof query.limit === 'function' ? await query.limit(limit) : await query;
    return res.status(200).json({ success: true, data: orders || [] });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 7.4 Đồng bộ trạng thái giao hàng từ delivery-service về order_db (PATCH /api/v1/orders/internal/:id/sync-delivery-status)
exports.internalSyncDeliveryStatus = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const { status, driverInfo } = req.body || {};
    if (!id || !status) {
      return res.status(400).json({ success: false, message: 'Thiếu orderId hoặc status.' });
    }
    const updateSet = { status, updatedAt: new Date() };
    if (driverInfo) updateSet.driver_info = driverInfo;
    if (status === 'CANCELLED') {
      updateSet.cancelledBy = 'ADMIN';
      updateSet.cancelledAt = new Date();
      updateSet.cancelReason = req.body?.cancelReason || 'Quản trị viên hủy / dọn vận đơn điều phối';
    }
    if (['DELIVERED', 'COMPLETED'].includes(status)) {
      updateSet.deliveredAt = new Date();
    }

    const updated = await Order.findOneAndUpdate(
      { _id: id, status: { $nin: ['DELIVERED', 'COMPLETED', 'CANCELLED'] } },
      { $set: updateSet },
      { new: true }
    );
    if (updated) {
      emitOrderEvent('order.updated', updated);
    }
    return res.status(200).json({ success: true, data: updated });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// 7.5 Đồng bộ HTTP trực tiếp trạng thái thanh toán (PAID / FAILED) từ payment-service về order_db (PATCH /api/v1/orders/internal/:id/sync-payment-status)
exports.internalSyncPaymentStatus = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    const normalizedStatus = String(req.body?.paymentStatus || '').trim().toUpperCase();
    if (!id || !['PAID', 'FAILED'].includes(normalizedStatus)) {
      return res.status(400).json({ success: false, message: 'Thiếu orderId hoặc paymentStatus hợp lệ (PAID/FAILED).' });
    }

    if (normalizedStatus === 'PAID') {
      const updated = await Order.findOneAndUpdate(
        { _id: id, status: { $ne: 'CANCELLED' } },
        { $set: { paymentStatus: 'PAID', updatedAt: new Date() } },
        { new: true }
      );
      if (updated) {
        emitOrderEvent('order.updated', updated);
        await publishEvent(DEFAULT_EXCHANGE, 'order.status_updated', {
          orderId: String(updated._id),
          restaurantId: updated.restaurantId ? String(updated.restaurantId) : null,
          customerId: updated.customerId ? String(updated.customerId) : null,
          status: updated.status,
          paymentMethod: updated.paymentMethod,
          paymentStatus: updated.paymentStatus
        }).catch(() => {});
      }
      return res.status(200).json({ success: true, data: updated });
    }

    // normalizedStatus === 'FAILED': Hủy đơn PENDING/CONFIRMED chưa thanh toán và hoàn trả Xu + Voucher
    const failedOrder = await Order.findOneAndUpdate(
      {
        _id: id,
        status: { $in: ['PENDING', 'CONFIRMED'] },
        paymentStatus: { $ne: 'PAID' }
      },
      {
        $set: {
          status: 'CANCELLED',
          paymentStatus: 'FAILED',
          cancelledBy: 'SYSTEM',
          cancelReason: 'Thanh toán VNPay thất bại hoặc đã hủy giao dịch',
          cancelledAt: new Date(),
          updatedAt: new Date()
        }
      },
      { new: true }
    );
    if (failedOrder) {
      if (Number(failedOrder.coinDiscount) > 0 && !failedOrder.coinsRefunded && failedOrder.customerId) {
        const claimed = await Order.findOneAndUpdate(
          { _id: failedOrder._id, coinsRefunded: { $ne: true } },
          { $set: { coinsRefunded: true } },
          { new: true }
        );
        if (claimed) {
          await creditUserCoins(
            failedOrder.customerId,
            Number(failedOrder.coinDiscount),
            'PAYMENT_FAILED_REFUND',
            failedOrder._id
          );
        }
      }
      await releaseOrderVoucherIfNeeded(failedOrder);
      emitOrderEvent('order.updated', failedOrder);
    }
    return res.status(200).json({ success: true, data: failedOrder });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

function toVnDateParts(dateInput) {
  const d = new Date(dateInput || Date.now());
  const shifted = new Date(d.getTime() + VN_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  const pad = (n) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    dayKey: `${year}-${pad(month)}-${pad(day)}`,
    monthKey: `${year}-${pad(month)}`,
    yearKey: `${year}`
  };
}

function createEmptyRevenueBucket(key, label) {
  return {
    key,
    label,
    orderCount: 0,
    cancelledCount: 0,
    pendingCount: 0,
    grossRevenue: 0,
    storeVoucherDiscount: 0,
    platformVoucherDiscount: 0,
    taxableRevenue: 0,
    platformCommission: 0,
    withholdingTax: 0,
    packagingFee: 0,
    netRevenue: 0
  };
}

function accumulateSettlementToBucket(bucket, s) {
  bucket.orderCount += 1;
  bucket.grossRevenue += s.grossFoodTotal;
  bucket.storeVoucherDiscount += s.storeVoucherDiscount;
  bucket.platformVoucherDiscount += s.platformVoucherDiscount;
  bucket.taxableRevenue += s.taxableRevenue;
  bucket.platformCommission += s.platformCommission;
  bucket.withholdingTax += s.withholdingTax;
  bucket.packagingFee += s.packagingFee;
  bucket.netRevenue += s.netMerchant;
}

function formatBucketLabel(groupBy, key) {
  if (groupBy === 'day') {
    const [y, m, d] = key.split('-');
    return `${d}/${m}/${y}`;
  }
  if (groupBy === 'month') {
    const [y, m] = key.split('-');
    return `Tháng ${m}/${y}`;
  }
  return `Năm ${key}`;
}

async function fetchStoreConfigForSettlement(restaurantId) {
  const defaultStore = { commissionRate: 0.25, merchantType: 'HOUSEHOLD' };
  if (typeof fetch !== 'function') return defaultStore;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), process.env.NODE_ENV === 'test' ? 1500 : 5000);
  try {
    const resp = await fetch(
      `${getRestaurantServiceUrl()}/api/v1/stores/internal/${encodeURIComponent(String(restaurantId))}`,
      {
        method: 'GET',
        headers: getInternalHeaders(),
        signal: controller.signal
      }
    );
    if (!resp.ok) return defaultStore;
    const json = await resp.json();
    if (json?.success && json?.data) {
      return {
        commissionRate:
          json.data.commissionRate !== undefined && json.data.commissionRate !== null
            ? Number(json.data.commissionRate)
            : 0.25,
        merchantType: json.data.merchantType || 'HOUSEHOLD'
      };
    }
    return defaultStore;
  } catch {
    return defaultStore;
  } finally {
    clearTimeout(timeoutId);
  }
}

// 8. Thống kê doanh thu thật của Quán theo Ngày / Tháng / Năm & Khoảng thời gian (GET /api/v1/orders/restaurant/:restaurantId/revenue-stats)
exports.getRestaurantRevenueStats = async (req, res) => {
  try {
    const userId = req.user && (req.user.userId || req.user.id || req.user._id);
    const userRole = String(req.user?.role || req.user?.userRole || '').toUpperCase();
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Vui lòng đăng nhập để xem thống kê doanh thu.' });
    }

    const restaurantId = String(req.params.restaurantId || '').trim();
    if (!restaurantId) {
      return res.status(400).json({ success: false, message: 'Thiếu mã cửa hàng (restaurantId).' });
    }

    if (userRole !== 'ADMIN') {
      const isStoreMember = await isStoreOwnerOrActiveStaff(userId, restaurantId);
      if (!isStoreMember) {
        return res.status(403).json({
          success: false,
          message: 'Bạn không có quyền xem thống kê doanh thu của cửa hàng này.'
        });
      }
    }

    const rawGroupBy = String(req.query?.groupBy || 'day').trim().toLowerCase();
    const groupBy = ['day', 'month', 'year'].includes(rawGroupBy) ? rawGroupBy : 'day';

    const nowParts = toVnDateParts(new Date());
    const pad = (n) => String(n).padStart(2, '0');
    let defaultStart = nowParts.dayKey;
    if (groupBy === 'day') {
      const d14 = new Date(Date.now() - 13 * 24 * 60 * 60 * 1000);
      defaultStart = toVnDateParts(d14).dayKey;
    } else if (groupBy === 'month') {
      defaultStart = `${nowParts.year}-01-01`;
    } else {
      defaultStart = `${Math.max(2023, nowParts.year - 2)}-01-01`;
    }

    const reqStart =
      req.query?.startDate && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.startDate).trim())
        ? String(req.query.startDate).trim()
        : defaultStart;
    const reqEnd =
      req.query?.endDate && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.endDate).trim())
        ? String(req.query.endDate).trim()
        : nowParts.dayKey;

    const startDate = reqStart <= reqEnd ? reqStart : reqEnd;
    const endDate = reqStart <= reqEnd ? reqEnd : reqStart;
    const rangeStartMs = new Date(`${startDate}T00:00:00+07:00`).getTime();
    const rangeEndMs = new Date(`${endDate}T23:59:59.999+07:00`).getTime();

    const storeIdFilters = mongoose.isValidObjectId(restaurantId)
      ? [restaurantId, new mongoose.Types.ObjectId(restaurantId)]
      : [restaurantId];

    const [storeConfig, orderQueryResult] = await Promise.all([
      fetchStoreConfigForSettlement(restaurantId),
      (() => {
        const q = Order.find({
          restaurantId: { $in: storeIdFilters },
          $nor: [{ paymentMethod: 'VNPAY', paymentStatus: 'UNPAID' }]
        });
        if (q && typeof q.lean === 'function') {
          return q.lean();
        }
        return q;
      })()
    ]);

    const allOrders = Array.isArray(orderQueryResult) ? orderQueryResult : [];

    const todaySummary = createEmptyRevenueBucket(nowParts.dayKey, 'Hôm nay');
    const thisMonthSummary = createEmptyRevenueBucket(nowParts.monthKey, 'Tháng này');
    const thisYearSummary = createEmptyRevenueBucket(nowParts.yearKey, 'Năm nay');
    const rangeSummary = createEmptyRevenueBucket(`${startDate}..${endDate}`, `${startDate} - ${endDate}`);

    const bucketsMap = new Map();

    // Khởi tạo sẵn các mốc liên tục trong khoảng đã chọn để biểu đồ & bảng liền mạch
    if (groupBy === 'day') {
      const sUtc = new Date(`${startDate}T00:00:00Z`).getTime();
      const eUtc = new Date(`${endDate}T00:00:00Z`).getTime();
      const totalDays = Math.floor((eUtc - sUtc) / (24 * 60 * 60 * 1000)) + 1;
      if (totalDays > 0 && totalDays <= 93) {
        for (let i = 0; i < totalDays; i++) {
          const cur = new Date(sUtc + i * 24 * 60 * 60 * 1000);
          const key = `${cur.getUTCFullYear()}-${pad(cur.getUTCMonth() + 1)}-${pad(cur.getUTCDate())}`;
          bucketsMap.set(key, createEmptyRevenueBucket(key, formatBucketLabel('day', key)));
        }
      }
    } else if (groupBy === 'month') {
      const [sy, sm] = startDate.split('-').map(Number);
      const [ey, em] = endDate.split('-').map(Number);
      const totalMonths = (ey - sy) * 12 + (em - sm) + 1;
      if (totalMonths > 0 && totalMonths <= 36) {
        for (let i = 0; i < totalMonths; i++) {
          const y = sy + Math.floor((sm - 1 + i) / 12);
          const m = ((sm - 1 + i) % 12) + 1;
          const key = `${y}-${pad(m)}`;
          bucketsMap.set(key, createEmptyRevenueBucket(key, formatBucketLabel('month', key)));
        }
      }
    } else if (groupBy === 'year') {
      const sy = Number(startDate.slice(0, 4));
      const ey = Number(endDate.slice(0, 4));
      if (ey >= sy && ey - sy <= 20) {
        for (let y = sy; y <= ey; y++) {
          const key = String(y);
          bucketsMap.set(key, createEmptyRevenueBucket(key, formatBucketLabel('year', key)));
        }
      }
    }

    for (const ord of allOrders) {
      if (!ord) continue;
      const ordDate = new Date(ord.createdAt || ord.deliveredAt || ord.updatedAt || Date.now());
      const ordMs = ordDate.getTime();
      if (Number.isNaN(ordMs)) continue;

      const parts = toVnDateParts(ordDate);
      const isCompleted = ['DELIVERED', 'COMPLETED'].includes(ord.status);
      const isCancelled = ['CANCELLED', 'FAILED'].includes(ord.status);
      const inSelectedRange = ordMs >= rangeStartMs && ordMs <= rangeEndMs;

      if (isCompleted) {
        const s = calculateMerchantSettlement(ord, storeConfig);
        if (parts.dayKey === nowParts.dayKey) accumulateSettlementToBucket(todaySummary, s);
        if (parts.monthKey === nowParts.monthKey) accumulateSettlementToBucket(thisMonthSummary, s);
        if (parts.yearKey === nowParts.yearKey) accumulateSettlementToBucket(thisYearSummary, s);

        if (inSelectedRange) {
          accumulateSettlementToBucket(rangeSummary, s);
          const bKey =
            groupBy === 'day' ? parts.dayKey : groupBy === 'month' ? parts.monthKey : parts.yearKey;
          if (!bucketsMap.has(bKey)) {
            bucketsMap.set(bKey, createEmptyRevenueBucket(bKey, formatBucketLabel(groupBy, bKey)));
          }
          accumulateSettlementToBucket(bucketsMap.get(bKey), s);
        }
      } else if (inSelectedRange) {
        const bKey =
          groupBy === 'day' ? parts.dayKey : groupBy === 'month' ? parts.monthKey : parts.yearKey;
        if (!bucketsMap.has(bKey)) {
          bucketsMap.set(bKey, createEmptyRevenueBucket(bKey, formatBucketLabel(groupBy, bKey)));
        }
        if (isCancelled) {
          rangeSummary.cancelledCount += 1;
          bucketsMap.get(bKey).cancelledCount += 1;
        } else {
          rangeSummary.pendingCount += 1;
          bucketsMap.get(bKey).pendingCount += 1;
        }
      }
    }

    const series = Array.from(bucketsMap.values()).sort((a, b) => a.key.localeCompare(b.key));
    const avgOrderNetRevenue =
      rangeSummary.orderCount > 0 ? Math.round(rangeSummary.netRevenue / rangeSummary.orderCount) : 0;

    return res.status(200).json({
      success: true,
      data: {
        restaurantId,
        groupBy,
        startDate,
        endDate,
        storeConfig,
        periods: {
          today: todaySummary,
          thisMonth: thisMonthSummary,
          thisYear: thisYearSummary,
          selectedRange: {
            ...rangeSummary,
            avgOrderNetRevenue
          }
        },
        series
      }
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Lỗi thống kê doanh thu cửa hàng: ' + error.message });
  }
};
