const Order = require('../models/Order');
const { publishEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');
const { subscribe, emitOrderEvent } = require('../utils/realtimeHub');
const { calculateMerchantSettlement } = require('../utils/settlementEngine');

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
  } catch {}
  return null;
}

/**
 * Đánh dấu tiêu thụ phiên quay Roulette qua API restaurant-service (không dùng useDb chéo)
 */
async function consumeRouletteSession(sessionId, { orderId, userId, menuItemId, orderItemName }) {
  if (!sessionId || typeof fetch !== 'function') return false;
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
  } catch {}
  return false;
}

/**
 * Cộng Xu FoodFast cho người dùng qua API nội bộ Auth Service (x-internal-secret, không dùng useDb chéo)
 */
async function creditUserCoins(userId, amount = 2000, reason = 'ROULETTE_DOUBLE_COINS', orderId = null) {
  if (!userId || amount <= 0 || typeof fetch !== 'function') return null;

  try {
    const authUrl = process.env.AUTH_SERVICE_URL || 'http://localhost:3005';
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.INTERNAL_API_SECRET) {
      headers['x-internal-secret'] = process.env.INTERNAL_API_SECRET;
    }
    const resp = await fetch(`${authUrl}/api/v1/auth/coins/reward`, {
      method: 'POST',
      headers,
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

/**
 * Truy vấn thông tin quán và thực đơn gốc từ restaurant-service để chống sửa giá (Price Tampering) & kiểm tra chủ quán
 */
async function fetchStoreDetails(restaurantId) {
  if (!restaurantId || typeof fetch !== 'function') return null;
  const restaurantUrl = process.env.RESTAURANT_SERVICE_URL || 'http://localhost:3001';
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 3000);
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
      rouletteSessionId,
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

    // Vòng quay gợi ý món chỉ mang tính giải trí — không áp dụng kiểm tra session hay thưởng x2 Xu vào đơn hàng
    const coinBonusMultiplier = 1;
    const validatedRouletteSession = null;
    const rouletteMenuItemId = null;

    // Đối chiếu bảng giá gốc từ restaurant-service (nếu kết nối được) để chống Price Tampering
    const storeData = await fetchStoreDetails(restaurantId);
    const storeMenu = Array.isArray(storeData?.menuItems)
      ? storeData.menuItems
      : Array.isArray(storeData?.menu)
      ? storeData.menu
      : null;

    const sanitizedItems = items.map((item) => {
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
          const baseMenuPrice = Number(matchedDish.price);
          verifiedUnitPrice = Math.max(baseMenuPrice, verifiedUnitPrice);
        }
      }
      return {
        ...item,
        price: verifiedUnitPrice,
        quantity: Number(item.quantity) || 1
      };
    });

    const grossItemsTotal = sanitizedItems.reduce(
      (sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 1),
      0
    );

    const resolvedShippingFee = shippingFee !== undefined ? Math.max(0, Number(shippingFee) || 0) : 16000;
    const totalVoucherDisc = Math.max(0, Number(voucherDiscount) || 0);
    const validCoinDiscount = Math.max(0, Number(coinDiscount) || 0);

    // Luôn tính tổng tiền ở phía Server dựa trên giá món thực tế + phí ship - giảm giá hợp lệ
    const resolvedOriginalTotal = grossItemsTotal;
    const serverPayableTotal = Math.max(
      0,
      grossItemsTotal - totalVoucherDisc - validCoinDiscount + (shippingFee !== undefined ? resolvedShippingFee : 0)
    );
    const calculatedTotal =
      shippingFee === undefined && totalPrice !== undefined
        ? Math.max(serverPayableTotal, Number(totalPrice) || 0)
        : serverPayableTotal;
    const resolvedIssuerType =
      voucherIssuerType === 'STORE' || voucherIssuerType === 'PLATFORM'
        ? voucherIssuerType
        : totalVoucherDisc > 0
        ? 'PLATFORM'
        : null;

    const resolvedStoreDiscount =
      resolvedIssuerType === 'STORE'
        ? Math.min(resolvedOriginalTotal, Math.max(0, Number(storeVoucherDiscount ?? totalVoucherDisc) || 0))
        : 0;
    const resolvedPlatformDiscount =
      resolvedIssuerType === 'PLATFORM'
        ? Math.max(0, Number(platformVoucherDiscount ?? totalVoucherDisc) || 0)
        : 0;

    // Tính snapshot quyết toán Single Source of Truth ngay tại thời điểm tạo đơn
    const settlementSnapshot = calculateMerchantSettlement(
      {
        items: sanitizedItems,
        originalTotal: resolvedOriginalTotal,
        totalPrice: calculatedTotal,
        voucherCode: voucherCode || null,
        voucherIssuerType: resolvedIssuerType,
        voucherDiscount: totalVoucherDisc,
        storeVoucherDiscount: resolvedStoreDiscount,
        platformVoucherDiscount: resolvedPlatformDiscount
      },
      storeData || {}
    );

    // Tạo đơn hàng trạng thái PENDING
    const newOrder = new Order({
      restaurantId,
      customerId: resolvedCustomerId,
      restaurantName: storeData?.name || restaurantName || null,
      restaurantImage: storeData?.image || restaurantImage || null,
      items: sanitizedItems,
      totalPrice: calculatedTotal,
      originalTotal: resolvedOriginalTotal,
      status: 'PENDING',
      paymentMethod: paymentMethod || 'VNPAY',
      driverNote: driverNote || '',
      coinDiscount: validCoinDiscount,
      voucherDiscount: totalVoucherDisc,
      voucherCode: voucherCode || null,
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
      isGroupOrder: Boolean(isGroupOrder),
      groupOrderRoomCode: groupOrderRoomCode || null,
      groupOrderInfo: groupOrderInfo || null
    });

    const savedOrder = await newOrder.save();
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
  const result = await Order.updateMany(
    {
      status: 'PENDING',
      paymentMethod: 'VNPAY',
      createdAt: { $lt: threshold }
    },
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
    if (req.user) {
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
      }
    }

    if (status) order.status = status;
    if (note) order.driverNote = (order.driverNote ? order.driverNote + ' | ' : '') + note;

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
    const callerId = String(req.user?.userId || req.user?.id || '');
    const isBuyerOnly =
      (callerRole === 'CUSTOMER' || callerRole === 'USER') &&
      String(order.customerId || '') === callerId;

    if (isBuyerOnly) {
      return res.status(403).json({
        success: false,
        message: 'Chỉ cửa hàng hoặc quản trị viên mới được phép chỉnh sửa món trong đơn hàng.'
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

      order.items = items;
      const newItemsTotal = items.reduce((sum, it) => sum + (Number(it.price) || 0) * (Number(it.quantity) || 1), 0);
      order.originalTotal = newItemsTotal;
      const discount = (order.coinDiscount || 0) + (order.voucherDiscount || 0);
      const shipping = order.shippingFee || 16000;
      order.totalPrice = Math.max(0, newItemsTotal - discount + shipping);
      order.settlement = calculateMerchantSettlement(order);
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
