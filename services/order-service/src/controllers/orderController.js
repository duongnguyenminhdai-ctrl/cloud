const Order = require('../models/Order');
const { publishEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');
const { subscribe, emitOrderEvent } = require('../utils/realtimeHub');
const { calculateMerchantSettlement } = require('../utils/settlementEngine');
const { buildInternalServiceHeaders } = require('../middlewares/authMiddleware');

function isCloudProduction() {
  return Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL || process.env.NODE_ENV === 'production');
}

function getRestaurantServiceUrl() {
  if (process.env.RESTAURANT_SERVICE_URL) return process.env.RESTAURANT_SERVICE_URL.replace(/\/+$/, '');
  return isCloudProduction()
    ? 'https://food-delivery-restaurant-service-cdna.onrender.com'
    : 'http://localhost:3001';
}

function getAuthServiceUrl() {
  if (process.env.AUTH_SERVICE_URL) return process.env.AUTH_SERVICE_URL.replace(/\/+$/, '');
  return isCloudProduction()
    ? 'https://food-delivery-auth-service-mcmn.onrender.com'
    : 'http://localhost:3005';
}

function getInternalTimeoutMs() {
  return process.env.NODE_ENV === 'test' ? 3500 : 25000;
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
 * Tra cứu thông tin phiên quay Roulette qua API restaurant-service (không dùng useDb chéo)
 */
async function fetchRouletteSession(sessionId) {
  if (!sessionId || typeof fetch !== 'function') return null;
  const restaurantUrl = getRestaurantServiceUrl();
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), getInternalTimeoutMs());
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
  } catch {}
  return null;
}

/**
 * Đánh dấu tiêu thụ phiên quay Roulette qua API restaurant-service (không dùng useDb chéo)
 */
async function consumeRouletteSession(sessionId, { orderId, userId, menuItemId, orderItemName }) {
  if (!sessionId || typeof fetch !== 'function') return false;
  const restaurantUrl = getRestaurantServiceUrl();
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), getInternalTimeoutMs());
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
  } catch {}
  return false;
}

/**
 * Cộng Xu FoodFast cho người dùng qua API nội bộ Auth Service (x-internal-secret, không dùng useDb chéo)
 */
async function creditUserCoins(userId, amount = 2000, reason = 'ROULETTE_DOUBLE_COINS', orderId = null) {
  if (!userId || amount <= 0 || typeof fetch !== 'function') return null;

  try {
    const authUrl = getAuthServiceUrl();
    const headers = buildInternalServiceHeaders({ 'Content-Type': 'application/json' });
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), getInternalTimeoutMs());
    const resp = await fetch(`${authUrl}/api/v1/auth/coins/reward`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        userId: String(userId),
        amount,
        reason,
        orderId: orderId ? String(orderId) : null
      }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);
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

/**
 * Truy vấn thông tin quán và thực đơn gốc từ restaurant-service để chống sửa giá (Price Tampering) & kiểm tra chủ quán
 */
async function fetchStoreDetails(restaurantId) {
  if (!restaurantId || typeof fetch !== 'function') return null;
  const restaurantUrl = getRestaurantServiceUrl();
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), getInternalTimeoutMs());
    const resp = await fetch(`${restaurantUrl}/api/v1/restaurants/${encodeURIComponent(String(restaurantId))}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (resp && resp.ok) {
      const payload = await resp.json();
      return payload?.data || null;
    }
  } catch {}
  return null;
}

const VALID_PAYMENT_METHODS = ['VNPAY', 'COD'];
const MIN_BASE_SHIPPING_FEE = 16000;

/**
 * Đối chiếu danh sách món ăn với thực đơn gốc từ restaurant-service để chống sửa giá (Price Tampering)
 */
function sanitizeMenuItemsAgainstStore(items, storeData) {
  const storeMenu = Array.isArray(storeData?.menuItems)
    ? storeData.menuItems
    : Array.isArray(storeData?.menu)
    ? storeData.menu
    : null;

  return (items || []).map((item) => {
    let verifiedUnitPrice = Number(item.price) || 0;
    if (storeMenu && storeMenu.length > 0) {
      const itemIdStr = String(item.menuItemId || item._id || '');
      const itemNameLower = String(item.name || '').trim().toLowerCase();
      const matchedDish = storeMenu.find(
        (m) =>
          (itemIdStr && String(m._id || m.menuItemId || '') === itemIdStr) ||
          (itemNameLower && String(m.name || '').trim().toLowerCase() === itemNameLower)
      );
      if (matchedDish && Number(matchedDish.price) >= 0) {
        const sizeExtra = Math.max(0, Number(item.selectedSize?.price) || 0);
        const toppingsExtra = Array.isArray(item.selectedToppings)
          ? item.selectedToppings.reduce((s, t) => s + Math.max(0, Number(t?.price) || 0), 0)
          : 0;
        const baseMenuPrice = Number(matchedDish.price) + sizeExtra + toppingsExtra;
        verifiedUnitPrice = Math.max(baseMenuPrice, verifiedUnitPrice);
      }
    }
    return {
      ...item,
      price: verifiedUnitPrice,
      quantity: Number(item.quantity) || 1
    };
  });
}

/**
 * Xác thực & trừ nguyên tử lượt Voucher qua API nội bộ restaurant-service (Fail-Closed)
 */
async function redeemVoucherInternal({ voucherCode, cartTotal, storeId, userId, authHeader }) {
  if (!voucherCode || typeof fetch !== 'function') {
    return { ok: false, status: 503, message: 'Dịch vụ xác thực mã giảm giá hiện không khả dụng.' };
  }
  const restaurantUrl = getRestaurantServiceUrl();
  try {
    const headers = buildInternalServiceHeaders({ 'Content-Type': 'application/json' });
    if (authHeader) {
      headers.Authorization = authHeader;
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), getInternalTimeoutMs());
    const resp = await fetch(`${restaurantUrl}/api/v1/vouchers/internal/redeem`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        voucher_code: String(voucherCode).trim().toUpperCase(),
        cart_total: Number(cartTotal) || 0,
        store_id: storeId ? String(storeId) : null,
        user_id: userId ? String(userId) : null
      }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    const payload = await resp.json().catch(() => ({}));
    if (resp.ok && payload?.success && payload?.data) {
      return { ok: true, data: payload.data };
    }
    return {
      ok: false,
      status: resp.status >= 400 && resp.status < 600 ? resp.status : 400,
      message: payload?.message || 'Mã giảm giá không hợp lệ hoặc không thể áp dụng.'
    };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      message: 'Không thể kết nối dịch vụ kiểm tra mã giảm giá: ' + err.message
    };
  }
}

/**
 * Hoàn trả lại 1 lượt Voucher qua API nội bộ restaurant-service khi hủy đơn / lỗi tạo đơn
 */
async function releaseVoucherInternal(voucherCode) {
  if (!voucherCode || typeof fetch !== 'function') return false;
  const restaurantUrl = getRestaurantServiceUrl();
  try {
    const headers = buildInternalServiceHeaders({ 'Content-Type': 'application/json' });
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), getInternalTimeoutMs());
    const resp = await fetch(`${restaurantUrl}/api/v1/vouchers/internal/release`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ voucher_code: String(voucherCode).trim().toUpperCase() }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    return Boolean(resp && resp.ok);
  } catch {
    return false;
  }
}

/**
 * Trừ nguyên tử số Xu tích lũy của khách qua API nội bộ auth-service (Fail-Closed)
 */
async function deductCoinsInternal({ userId, amount, orderId = null }) {
  const cleanAmount = Math.floor(Number(amount) || 0);
  if (!userId || cleanAmount <= 0 || typeof fetch !== 'function') {
    return { ok: false, status: 400, message: 'Yêu cầu trừ Xu không hợp lệ.' };
  }
  const authUrl = getAuthServiceUrl();
  try {
    const headers = buildInternalServiceHeaders({ 'Content-Type': 'application/json' });
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), getInternalTimeoutMs());
    const resp = await fetch(`${authUrl}/api/v1/auth/coins/internal/deduct`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        userId: String(userId),
        amount: cleanAmount,
        orderId: orderId ? String(orderId) : null
      }),
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    const payload = await resp.json().catch(() => ({}));
    if (resp.ok && payload?.success) {
      return {
        ok: true,
        deductedAmount: Number(payload.deductedAmount) || cleanAmount,
        coins: payload.coins
      };
    }
    return {
      ok: false,
      status: resp.status >= 400 && resp.status < 600 ? resp.status : 400,
      message: payload?.message || 'Số dư Xu không đủ hoặc không thể trừ Xu.'
    };
  } catch (err) {
    return {
      ok: false,
      status: 503,
      message: 'Không thể kết nối Auth Service để kiểm tra số dư Xu: ' + err.message
    };
  }
}

/**
 * Hoàn trả idempotent cả Xu lẫn lượt Voucher khi đơn hàng chuyển sang CANCELLED
 */
async function refundOrderBenefitsIfNeeded(orderDoc, reason = 'ORDER_CANCELLED') {
  if (!orderDoc) return false;
  const coinsToRefund = Math.max(0, Math.floor(Number(orderDoc.coinDiscount) || 0));
  const vCode = orderDoc.voucherCode ? String(orderDoc.voucherCode).trim().toUpperCase() : null;
  if (coinsToRefund <= 0 && !vCode) return false;
  if (orderDoc.benefitsRefunded === true) return false;

  let claimed = false;
  if (typeof Order.findOneAndUpdate === 'function' && orderDoc._id) {
    const locked = await Order.findOneAndUpdate(
      { _id: orderDoc._id, benefitsRefunded: { $ne: true } },
      { $set: { benefitsRefunded: true } },
      { new: true }
    );
    if (locked) {
      claimed = true;
      orderDoc.benefitsRefunded = true;
    }
  } else {
    orderDoc.benefitsRefunded = true;
    claimed = true;
  }

  if (!claimed) return false;

  if (coinsToRefund > 0 && orderDoc.customerId) {
    await creditUserCoins(orderDoc.customerId, coinsToRefund, reason, orderDoc._id);
  }
  if (vCode) {
    await releaseVoucherInternal(vCode);
  }
  return true;
}

function isUserManagingStore(storeData, user) {
  if (!user) return false;
  const uid = String(user.userId || user.id || '');
  if (!uid) return false;
  if (user.role === 'ADMIN' || user.role === 'INTERNAL') return true;
  if (storeData) {
    if (String(storeData.ownerId || '') === uid) return true;
    if (Array.isArray(storeData.staff) && storeData.staff.some((s) => String(s.userId || '') === uid && s.status === 'ACTIVE')) {
      return true;
    }
    return false;
  }
  return user.role === 'RESTAURANT_OWNER' || (user.store_id && String(user.store_id) === String(storeData?._id || ''));
}

exports.streamOrders = (req, res) => {
  return subscribe(req, res, {
    customerId: req.query?.customerId,
    restaurantId: req.query?.restaurantId,
    orderId: req.query?.orderId
  });
};

// 1. Tạo đơn hàng mới (POST /orders)
exports.createOrder = async (req, res) => {
  try {
    const {
      restaurantId,
      customerId,
      items,
      totalPrice,
      paymentMethod,
      restaurantName,
      restaurantImage,
      driverNote,
      coinDiscount,
      voucherCode,
      shippingFee,
      isGroupOrder,
      groupOrderRoomCode,
      groupOrderInfo
    } = req.body;

    const callerId = req.user ? String(req.user.userId || req.user.id || '') : '';
    const isAdminOrInternal = req.user && (req.user.role === 'ADMIN' || req.user.role === 'INTERNAL');
    const resolvedCustomerId = isAdminOrInternal && customerId ? String(customerId) : callerId;

    if (!restaurantId || !resolvedCustomerId || !items || !Array.isArray(items) || items.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp đầy đủ: restaurantId, customerId và danh sách items'
      });
    }

    const rawPaymentMethod = paymentMethod ? String(paymentMethod).trim().toUpperCase() : 'VNPAY';
    if (!VALID_PAYMENT_METHODS.includes(rawPaymentMethod)) {
      return res.status(400).json({
        success: false,
        message: `Phương thức thanh toán không hợp lệ (${paymentMethod}). Chỉ hỗ trợ VNPAY hoặc COD.`
      });
    }

    if (coinDiscount !== undefined && (isNaN(Number(coinDiscount)) || Number(coinDiscount) < 0)) {
      return res.status(400).json({
        success: false,
        message: 'Số Xu giảm giá không hợp lệ.'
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

    const coinBonusMultiplier = 1;
    const rouletteMenuItemId = null;

    // Đối chiếu bảng giá gốc từ restaurant-service để chống Price Tampering
    const storeData = await fetchStoreDetails(restaurantId);
    const sanitizedItems = sanitizeMenuItemsAgainstStore(items, storeData);

    const grossItemsTotal = sanitizedItems.reduce(
      (sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 1),
      0
    );

    // Chống ép phí giao hàng về 0đ từ phía client (tối thiểu 16.000đ theo pricingEngine)
    const resolvedShippingFee =
      shippingFee !== undefined ? Math.max(MIN_BASE_SHIPPING_FEE, Number(shippingFee) || 0) : MIN_BASE_SHIPPING_FEE;

    // 1. Xác thực & trừ nguyên tử lượt Voucher từ restaurant-service (TUYỆT ĐỐI không tin voucherDiscount từ client)
    const cleanVoucherCode = voucherCode ? String(voucherCode).trim().toUpperCase() : null;
    let totalVoucherDisc = 0;
    let resolvedIssuerType = null;
    let resolvedStoreDiscount = 0;
    let resolvedPlatformDiscount = 0;

    if (cleanVoucherCode) {
      const voucherRes = await redeemVoucherInternal({
        voucherCode: cleanVoucherCode,
        cartTotal: grossItemsTotal,
        storeId: restaurantId,
        userId: resolvedCustomerId,
        authHeader: req.headers.authorization
      });
      if (!voucherRes.ok) {
        return res.status(voucherRes.status || 400).json({
          success: false,
          message: voucherRes.message
        });
      }
      totalVoucherDisc = Math.min(grossItemsTotal, Math.max(0, Number(voucherRes.data.discount_amount) || 0));
      resolvedIssuerType = voucherRes.data.issuer_type === 'STORE' ? 'STORE' : 'PLATFORM';
      resolvedStoreDiscount = resolvedIssuerType === 'STORE' ? totalVoucherDisc : 0;
      resolvedPlatformDiscount = resolvedIssuerType === 'PLATFORM' ? totalVoucherDisc : 0;
    }

    // 2. Xác thực & trừ nguyên tử Xu từ auth-service (nếu khách chọn dùng Xu)
    const requestedCoins = Math.max(0, Math.floor(Number(coinDiscount) || 0));
    let validCoinDiscount = 0;
    if (requestedCoins > 0) {
      const coinRes = await deductCoinsInternal({
        userId: resolvedCustomerId,
        amount: requestedCoins
      });
      if (!coinRes.ok) {
        if (cleanVoucherCode) {
          await releaseVoucherInternal(cleanVoucherCode);
        }
        return res.status(coinRes.status || 400).json({
          success: false,
          message: coinRes.message
        });
      }
      const maxPayableBeforeCoins = Math.max(
        0,
        grossItemsTotal - totalVoucherDisc + resolvedShippingFee
      );
      validCoinDiscount = Math.min(coinRes.deductedAmount, maxPayableBeforeCoins);
      // Nếu khách truyền lố số xu vượt quá tổng đơn cần trả, hoàn lại phần dư ngay lập tức
      if (coinRes.deductedAmount > validCoinDiscount) {
        await creditUserCoins(
          resolvedCustomerId,
          coinRes.deductedAmount - validCoinDiscount,
          'EXCESS_COIN_ADJUSTMENT'
        );
      }
    }

    // 3. Tính tổng tiền thanh toán 100% ở phía Server
    const resolvedOriginalTotal = grossItemsTotal;
    const serverPayableTotal = Math.max(
      0,
      grossItemsTotal - totalVoucherDisc - validCoinDiscount + resolvedShippingFee
    );
    const calculatedTotal = serverPayableTotal;

    // Tính snapshot quyết toán Single Source of Truth ngay tại thời điểm tạo đơn
    const settlementSnapshot = calculateMerchantSettlement(
      {
        items: sanitizedItems,
        originalTotal: resolvedOriginalTotal,
        totalPrice: calculatedTotal,
        voucherCode: cleanVoucherCode,
        voucherIssuerType: resolvedIssuerType,
        voucherDiscount: totalVoucherDisc,
        storeVoucherDiscount: resolvedStoreDiscount,
        platformVoucherDiscount: resolvedPlatformDiscount
      },
      storeData || {}
    );

    // Nếu đơn thanh toán 0đ hợp lệ (được phủ kín bởi Voucher + Xu), xác nhận và phát order.paid ngay cho cả VNPAY lẫn COD
    const isZeroPayableConfirmed = calculatedTotal === 0;
    const initialStatus = isZeroPayableConfirmed ? 'CONFIRMED' : 'PENDING';

    const newOrder = new Order({
      restaurantId,
      customerId: resolvedCustomerId,
      restaurantName: storeData?.name || restaurantName || null,
      restaurantImage: storeData?.image || restaurantImage || null,
      items: sanitizedItems,
      totalPrice: calculatedTotal,
      originalTotal: resolvedOriginalTotal,
      status: initialStatus,
      paymentMethod: rawPaymentMethod,
      driverNote: driverNote || '',
      coinDiscount: validCoinDiscount,
      voucherDiscount: totalVoucherDisc,
      voucherCode: cleanVoucherCode,
      voucherIssuerType: resolvedIssuerType,
      storeVoucherDiscount: resolvedStoreDiscount,
      platformVoucherDiscount: resolvedPlatformDiscount,
      shippingFee: resolvedShippingFee,
      settlement: settlementSnapshot,
      rouletteSessionId: null,
      coinBonusMultiplier,
      rouletteMenuItemId,
      coinsRewarded: false,
      coinsRewardAmount: 0,
      benefitsRefunded: false,
      isGroupOrder: Boolean(isGroupOrder),
      groupOrderRoomCode: groupOrderRoomCode || null,
      groupOrderInfo: groupOrderInfo || null
    });

    let savedOrder;
    try {
      savedOrder = await newOrder.save();
    } catch (saveErr) {
      if (cleanVoucherCode) await releaseVoucherInternal(cleanVoucherCode);
      if (validCoinDiscount > 0) await creditUserCoins(resolvedCustomerId, validCoinDiscount, 'ORDER_SAVE_ROLLBACK');
      throw saveErr;
    }

    emitOrderEvent('order.created', savedOrder);
    console.log(`[orderController] 📝 Đã lưu đơn hàng vào MongoDB: ${savedOrder._id} (Phương thức: ${savedOrder.paymentMethod})`);

    // Bắn event 'order.created' qua RabbitMQ Topic Exchange
    const eventPayload = {
      orderId: savedOrder._id.toString(),
      restaurantId: savedOrder.restaurantId,
      customerId: savedOrder.customerId,
      items: savedOrder.items,
      totalPrice: savedOrder.totalPrice,
      originalTotal: savedOrder.originalTotal,
      voucherCode: savedOrder.voucherCode,
      voucherIssuerType: savedOrder.voucherIssuerType,
      storeVoucherDiscount: savedOrder.storeVoucherDiscount,
      platformVoucherDiscount: savedOrder.platformVoucherDiscount,
      status: savedOrder.status,
      paymentMethod: savedOrder.paymentMethod,
      coinBonusMultiplier: savedOrder.coinBonusMultiplier,
      rouletteSessionId: savedOrder.rouletteSessionId,
      isGroupOrder: savedOrder.isGroupOrder,
      groupOrderRoomCode: savedOrder.groupOrderRoomCode,
      createdAt: savedOrder.createdAt
    };

    try {
      await publishEvent(DEFAULT_EXCHANGE, 'order.created', eventPayload);
      if (isZeroPayableConfirmed) {
        await publishEvent(DEFAULT_EXCHANGE, 'order.paid', {
          orderId: savedOrder._id.toString(),
          amount: 0,
          paymentMethod: savedOrder.paymentMethod,
          status: 'SUCCESS',
          isZeroPayable: true,
          paidAt: new Date().toISOString()
        });
      }
    } catch (eventError) {
      console.warn('[orderController] ⚠️ Lưu ý: Chưa thể bắn event RabbitMQ lúc này:', eventError.message);
    }

    return res.status(201).json({
      success: true,
      message: 'Đơn hàng được tạo thành công với trạng thái PENDING và đã phát sự kiện order.created!',
      data: savedOrder
    });
  } catch (error) {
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
    const order = await Order.findById(id);

    if (!order) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy đơn hàng với ID: ${id}`
      });
    }

    const callerRole = req.user?.role || req.user?.userRole || 'USER';
    const callerId = String(req.user?.userId || req.user?.id || '');
    if (
      !req.isInternal &&
      ['CUSTOMER', 'USER'].includes(callerRole) &&
      order.customerId &&
      !order.isGroupOrder &&
      callerId &&
      String(order.customerId) !== callerId
    ) {
      return res.status(403).json({
        success: false,
        message: 'Quyền truy cập bị từ chối: Bạn không thể xem đơn hàng của người khác.'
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

// 3. Lấy danh sách tất cả đơn hàng (GET /orders - Không gây side-effect lên DB)
exports.getAllOrders = async (req, res) => {
  try {
    const filter = {};
    const callerRole = req.user?.role || req.user?.userRole || 'USER';
    const callerId = String(req.user?.userId || req.user?.id || '');

    if (callerRole === 'ADMIN' || callerRole === 'DRIVER' || callerRole === 'INTERNAL') {
      if (req.query.customerId) filter.customerId = req.query.customerId;
      if (req.query.restaurantId) filter.restaurantId = req.query.restaurantId;
    } else if (req.query.restaurantId) {
      const storeData = await fetchStoreDetails(req.query.restaurantId);
      const managesStore =
        isUserManagingStore(storeData, req.user) ||
        (!storeData && (callerRole === 'RESTAURANT_OWNER' || String(req.user?.store_id || '') === String(req.query.restaurantId)));
      if (!managesStore) {
        return res.status(403).json({
          success: false,
          message: 'Quyền truy cập bị từ chối: Bạn không phải chủ quán hoặc nhân viên của cửa hàng này.'
        });
      }
      filter.restaurantId = req.query.restaurantId;
    } else {
      // Chống IDOR: Khách hàng chỉ được truy vấn danh sách đơn của chính mình
      filter.customerId = callerId;
    }

    if (req.query.status) {
      filter.status = req.query.status;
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

/**
 * Hủy các đơn thanh toán VNPay bị bỏ dở quá hạn (mặc định 15 phút) sang CANCELLED
 */
async function expireStalePendingOrders(maxAgeMs = 15 * 60 * 1000) {
  const threshold = new Date(Date.now() - maxAgeMs);
  const staleFilter = {
    status: 'PENDING',
    paymentMethod: 'VNPAY',
    createdAt: { $lt: threshold }
  };

  if (typeof Order.find === 'function') {
    try {
      const staleDocs = await Order.find(staleFilter);
      if (Array.isArray(staleDocs) && staleDocs.length > 0) {
        for (const doc of staleDocs) {
          await refundOrderBenefitsIfNeeded(doc, 'STALE_VNPAY_TIMEOUT');
        }
      }
    } catch {}
  }

  const result = await Order.updateMany(
    staleFilter,
    {
      $set: {
        status: 'CANCELLED',
        cancelReason: 'Quá thời hạn thanh toán VNPay (15 phút)'
      }
    }
  );
  if (result?.modifiedCount > 0) {
    emitOrderEvent('order.updated', { status: 'CANCELLED', modifiedCount: result.modifiedCount });
  }
  return result?.modifiedCount || 0;
}

// 4. Endpoint xử lý hủy đơn VNPay quá hạn thanh toán (POST /orders/cleanup-stale - Chỉ ADMIN)
exports.cleanupStaleOrders = async (req, res) => {
  try {
    if (!req.user || req.user.role !== 'ADMIN') {
      return res.status(403).json({
        success: false,
        message: 'Chỉ Quản trị viên (ADMIN) mới có quyền dọn dẹp đơn hàng toàn hệ thống.'
      });
    }
    const modifiedCount = await expireStalePendingOrders();

    console.log(`[orderController] 🧹 Đã hủy ${modifiedCount} đơn hàng VNPay quá hạn thanh toán (CANCELLED)`);
    return res.status(200).json({
      success: true,
      message: `Đã hủy ${modifiedCount} đơn hàng VNPay quá hạn thanh toán.`,
      modifiedCount
    });
  } catch (error) {
    console.error('[orderController] ❌ Lỗi dọn dẹp đơn quá hạn:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi khi dọn dẹp đơn hàng quá hạn: ' + error.message
    });
  }
};

// 5. Cập nhật trạng thái đơn hàng (CONFIRMED, PREPARING, READY, CANCELLED, DELIVERED, COMPLETED)
exports.updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, note } = req.body;
    const order = await Order.findById(id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
    }

    // Bảo mật STRIDE (Tampering): Whitelist các trạng thái hợp lệ
    const validStatuses = [
      'PENDING', 'CONFIRMED', 'PREPARING', 'READY',
      'FINDING_DRIVER', 'DRIVER_ASSIGNED', 'DELIVERING',
      'DELIVERED', 'COMPLETED', 'CANCELLED'
    ];
    if (status && !validStatuses.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Trạng thái không hợp lệ: ${status}`
      });
    }

    // Bảo mật STRIDE (Elevation of Privilege): Kiểm tra quyền nếu có token định danh
    if (req.user && !req.isInternal) {
      const userRole = req.user.role || req.user.userRole;
      const userId = req.user.userId || req.user.id;
      // Khách hàng thông thường chỉ có thể hủy đơn (CANCELLED) khi đơn đang ở PENDING
      if (userRole === 'CUSTOMER' || userRole === 'USER') {
        if (order.customerId && String(order.customerId) !== String(userId)) {
          return res.status(403).json({
            success: false,
            message: 'Bạn không có quyền can thiệp vào đơn hàng của người khác!'
          });
        }
        if (status !== 'CANCELLED') {
          return res.status(403).json({
            success: false,
            message: 'Khách hàng chỉ được phép hủy đơn hàng!'
          });
        }
        if (order.status !== 'PENDING') {
          return res.status(400).json({
            success: false,
            message: 'Đơn hàng đã được quán xác nhận hoặc đang chuẩn bị, không thể tự hủy!'
          });
        }
      } else if (!['ADMIN', 'DRIVER', 'INTERNAL'].includes(userRole)) {
        // Chủ quán / Nhân viên chỉ được phép thao tác trên đơn hàng thuộc đúng cửa hàng của mình
        const storeData = order.restaurantId ? await fetchStoreDetails(order.restaurantId) : null;
        if (storeData && !isUserManagingStore(storeData, req.user)) {
          return res.status(403).json({
            success: false,
            message: 'Quyền truy cập bị từ chối: Bạn không phải chủ quán hoặc nhân viên của cửa hàng này!'
          });
        }
      }
    }

    const previousStatus = order.status;
    if (status) order.status = status;
    if (note) order.driverNote = (order.driverNote ? order.driverNote + ' | ' : '') + note;

    if (order.status === 'CANCELLED' && previousStatus !== 'CANCELLED') {
      await refundOrderBenefitsIfNeeded(order, 'ORDER_CANCELLED');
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
        coinBonusMultiplier: order.coinBonusMultiplier,
        rewardCoins: order.coinsRewardAmount || (order.coinBonusMultiplier > 1 ? 2000 : 1000)
      })).catch(() => {});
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
    const order = await Order.findById(id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng' });
    }

    const callerRole = req.user?.role || req.user?.userRole || 'USER';
    if (callerRole === 'CUSTOMER' || callerRole === 'USER') {
      return res.status(403).json({
        success: false,
        message: 'Chỉ cửa hàng hoặc quản trị viên mới được phép chỉnh sửa món trong đơn hàng.'
      });
    }

    const storeData = order.restaurantId ? await fetchStoreDetails(order.restaurantId) : null;
    if (!['ADMIN', 'INTERNAL'].includes(callerRole) && storeData && !isUserManagingStore(storeData, req.user)) {
      return res.status(403).json({
        success: false,
        message: 'Quyền truy cập bị từ chối: Bạn không phải chủ quán hoặc nhân viên của cửa hàng này.'
      });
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

      const verifiedItems = sanitizeMenuItemsAgainstStore(items, storeData);
      order.items = verifiedItems;
      const newItemsTotal = verifiedItems.reduce((sum, it) => sum + (Number(it.price) || 0) * (Number(it.quantity) || 1), 0);
      order.originalTotal = newItemsTotal;
      const discount = (order.coinDiscount || 0) + (order.voucherDiscount || 0);
      const shipping = order.shippingFee || 16000;
      order.totalPrice = Math.max(0, newItemsTotal - discount + shipping);
      order.settlement = calculateMerchantSettlement(order, storeData || {});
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
exports.expireStalePendingOrders = expireStalePendingOrders;
exports.fetchStoreDetails = fetchStoreDetails;
exports.sanitizeMenuItemsAgainstStore = sanitizeMenuItemsAgainstStore;
exports.redeemVoucherInternal = redeemVoucherInternal;
exports.releaseVoucherInternal = releaseVoucherInternal;
exports.deductCoinsInternal = deductCoinsInternal;
exports.refundOrderBenefitsIfNeeded = refundOrderBenefitsIfNeeded;
exports.VALID_PAYMENT_METHODS = VALID_PAYMENT_METHODS;
exports.MIN_BASE_SHIPPING_FEE = MIN_BASE_SHIPPING_FEE;
