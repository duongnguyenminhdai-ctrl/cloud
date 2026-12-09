const mongoose = require('mongoose');
const Delivery = require('../models/Delivery');
const {
  findDeliveryByAnyId,
  buildDeliveryIdQuery,
  acceptDeliveryJob,
  pickUpDeliveryJob,
  completeDeliveryJob,
  updateDeliveryLocation,
  updateOrderDirectly,
  VALID_TRANSITIONS
} = require('../services/deliveryStateMachine');
const { calculateShippingFee } = require('../utils/pricingEngine');
const {
  cancelDeliverySimulation,
  triggerSimulationForExistingDelivery,
  triggerAutoSimulationForPendingDeliveries
} = require('../workers/deliveryWorker');
const {
  getAutoDeliverySimulation,
  setAutoDeliverySimulation
} = require('../utils/autoSimulationConfig');

function getOrderServiceUrl() {
  return String(
    process.env.ORDER_SERVICE_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'http://order-service:3002'
        : 'http://localhost:3002')
  ).replace(/\/+$/, '');
}

function getRestaurantServiceUrl() {
  return String(
    process.env.RESTAURANT_SERVICE_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'http://restaurant-service:3001'
        : 'http://localhost:3001')
  ).replace(/\/+$/, '');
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

async function canTrackOrderDelivery(user, orderId, delivery) {
  const userId = user && (user.userId || user.id || user._id);
  const role = String(user?.role || user?.userRole || '').toUpperCase();
  if (!userId) return { allowed: false, status: 401, message: 'Vui lòng đăng nhập để theo dõi giao hàng' };
  if (role === 'ADMIN') return { allowed: true };
  if (role === 'DRIVER' && (!delivery?.driver_id || String(delivery.driver_id) === String(userId))) {
    return { allowed: true };
  }

  if (process.env.NODE_ENV !== 'test' || (mongoose.connection && mongoose.connection.readyState === 1)) {
    const ordCtrl = new AbortController();
    const ordTimer = setTimeout(() => ordCtrl.abort(), 10000);
    let order = null;
    try {
      const ordResp = await fetch(
        `${getOrderServiceUrl()}/api/v1/orders/internal/${encodeURIComponent(String(orderId))}`,
        { method: 'GET', headers: getInternalHeaders(), signal: ordCtrl.signal }
      );
      if (ordResp.ok) {
        const ordJson = await ordResp.json();
        order = ordJson?.data || null;
      }
    } catch {} finally {
      clearTimeout(ordTimer);
    }

    if (order) {
      if (String(order.customerId) === String(userId)) {
        return { allowed: true };
      }
      if (order.restaurantId) {
        const restCtrl = new AbortController();
        const restTimer = setTimeout(() => restCtrl.abort(), 8000);
        try {
          const restResp = await fetch(
            `${getRestaurantServiceUrl()}/api/v1/stores/internal/owner-check?restaurantId=${encodeURIComponent(
              String(order.restaurantId)
            )}&userId=${encodeURIComponent(String(userId))}`,
            { method: 'GET', headers: getInternalHeaders(), signal: restCtrl.signal }
          );
          if (restResp.ok) {
            const restJson = await restResp.json();
            if (restJson?.isOwner) return { allowed: true };
          }
        } catch {} finally {
          clearTimeout(restTimer);
        }
      }
    }
    return { allowed: false, status: 403, message: 'Bạn không có quyền theo dõi lộ trình đơn hàng này' };
  }

  return { allowed: true };
}

/**
 * 1. Theo dõi tiến trình giao hàng theo order_id (GET /api/v1/deliveries/track/:order_id)
 * Hỗ trợ polling / realtime cho màn hình Order Tracking của khách hàng
 */
exports.trackDelivery = async (req, res) => {
  try {
    const orderId = req.params.order_id || req.params.orderId;
    const delivery = await findDeliveryByAnyId(orderId);

    if (!delivery) {
      return res.status(404).json({
        success: false,
        message: `Chưa có thông tin chuyến giao hàng cho đơn hàng: ${orderId}`
      });
    }

    const access = await canTrackOrderDelivery(req.user, orderId, delivery);
    if (!access.allowed) {
      return res.status(access.status).json({
        success: false,
        message: access.message
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Lấy thông tin tiến trình giao hàng thành công',
      data: delivery
    });
  } catch (error) {
    console.error('[deliveryController] ❌ Lỗi tra cứu tiến trình giao hàng:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi tra cứu lộ trình: ' + error.message
    });
  }
};

// Bí danh tương thích ngược
exports.getDeliveryByOrderId = exports.trackDelivery;

/**
 * 2. Endpoint tài xế nhận cuốc (PATCH /api/v1/deliveries/:id/accept)
 * Đổi trạng thái từ FINDING_DRIVER sang DRIVER_ASSIGNED
 */
exports.acceptDelivery = async (req, res) => {
  try {
    const id = req.params.id;
    const driverPayload = {
      ...(req.body || {}),
      userId: req.user?.userId || req.user?.id || req.user?._id
    };
    const updated = await acceptDeliveryJob(id, driverPayload);
    cancelDeliverySimulation(updated?.orderId || id);

    return res.status(200).json({
      success: true,
      message: 'Tài xế nhận cuốc thành công',
      data: updated
    });
  } catch (error) {
    const status = error.statusCode || 400;
    return res.status(status).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * 3. Endpoint xác nhận đã lấy món (PATCH /api/v1/deliveries/:id/pick-up)
 * Đổi trạng thái sang DELIVERING
 */
exports.pickUpDelivery = async (req, res) => {
  try {
    const id = req.params.id;
    const updated = await pickUpDeliveryJob(id, {
      userId: req.user?.userId || req.user?.id,
      role: req.user?.role || req.user?.userRole
    });
    cancelDeliverySimulation(updated?.orderId || id);

    return res.status(200).json({
      success: true,
      message: 'Xác nhận đã lấy món, bắt đầu giao hàng',
      data: updated
    });
  } catch (error) {
    const status = error.statusCode || 400;
    return res.status(status).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * 4. Endpoint xác nhận giao hàng thành công (PATCH /api/v1/deliveries/:id/complete)
 * Đổi trạng thái sang COMPLETED, đồng thời bắn sự kiện delivery.completed và order.completed
 */
exports.completeDelivery = async (req, res) => {
  try {
    const id = req.params.id;
    const updated = await completeDeliveryJob(id, {
      driverContext: {
        userId: req.user?.userId || req.user?.id,
        role: req.user?.role || req.user?.userRole
      }
    });
    cancelDeliverySimulation(updated?.orderId || id);

    return res.status(200).json({
      success: true,
      message: 'Xác nhận giao hàng thành công',
      data: updated
    });
  } catch (error) {
    const status = error.statusCode || 400;
    return res.status(status).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * 5. Cập nhật tọa độ GPS tài xế thời gian thực (PATCH /api/v1/deliveries/:id/location)
 * Nhận body: { lat, lng }
 */
exports.updateLocation = async (req, res) => {
  try {
    const id = req.params.id;
    const { lat, lng } = req.body || {};

    if (lat === undefined || lng === undefined) {
      return res.status(400).json({
        success: false,
        message: 'Thiếu thông tin tọa độ: vui lòng truyền lat và lng.'
      });
    }

    const updated = await updateDeliveryLocation(id, lat, lng, {
      userId: req.user?.userId || req.user?.id,
      role: req.user?.role || req.user?.userRole
    });

    return res.status(200).json({
      success: true,
      message: 'Cập nhật tọa độ GPS thời gian thực thành công',
      data: {
        current_location: updated.current_location,
        delivery: updated
      }
    });
  } catch (error) {
    const status = error.statusCode || 400;
    return res.status(status).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * 5b. Kích hoạt mô phỏng Tài xế tự động cho 1 đơn đang chờ/đang giao (Phương án B: POST /api/v1/deliveries/:id/simulate)
 */
exports.simulateDelivery = async (req, res) => {
  try {
    const id = req.params.id;
    const result = await triggerSimulationForExistingDelivery(id, req.body || {});
    return res.status(200).json({
      success: true,
      message: 'Đã bật mô phỏng tài xế giao hàng tự động cho đơn này (~11 giây).',
      data: result.delivery,
      mode: result.mode
    });
  } catch (error) {
    const status = error.statusCode || 400;
    return res.status(status).json({
      success: false,
      message: error.message
    });
  }
};

/**
 * 5c. Đọc cấu hình Tài xế tự động (GET /api/v1/deliveries/auto-simulation)
 */
exports.getAutoSimulationStatus = async (req, res) => {
  try {
    const enabled = await getAutoDeliverySimulation();
    return res.status(200).json({
      success: true,
      enabled
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi đọc cấu hình tài xế tự động: ' + error.message
    });
  }
};

/**
 * 5d. Bật/Tắt chế độ Tài xế tự động mô phỏng nhận đơn & giao hàng (PUT /api/v1/deliveries/auto-simulation)
 */
exports.toggleAutoSimulation = async (req, res) => {
  try {
    const { enabled } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng truyền trường boolean enabled (true/false).'
      });
    }

    const saved = await setAutoDeliverySimulation(enabled);
    let triggeredIds = [];
    if (saved) {
      triggeredIds = await triggerAutoSimulationForPendingDeliveries();
    }

    return res.status(200).json({
      success: true,
      enabled: saved,
      triggeredCount: triggeredIds.length,
      message: saved
        ? `Đã BẬT Tài xế tự động! Đã kích hoạt mô phỏng cho ${triggeredIds.length} đơn đang chờ.`
        : 'Đã TẮT Tài xế tự động. Các đơn mới sẽ chờ Admin/Tài xế thao tác thủ công.'
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi cập nhật cấu hình tài xế tự động: ' + error.message
    });
  }
};

/**
 * 6. Lấy danh sách tất cả các chuyến giao hàng (GET /api/v1/deliveries - Admin Only + Phân trang)
 */
exports.getAllDeliveries = async (req, res) => {
  try {
    const limit = Math.min(Math.max(1, Number(req.query?.limit) || 50), 100);
    const page = Math.max(1, Number(req.query?.page) || 1);
    const skip = (page - 1) * limit;

    const filter = {};
    if (req.query?.status) {
      const statuses = String(req.query.status)
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      if (statuses.length === 1) {
        filter.status = statuses[0];
      } else if (statuses.length > 1) {
        filter.status = { $in: statuses };
      }
    }

    const query = Delivery.find(filter).sort({ created_at: -1, createdAt: -1 });
    const deliveries = typeof query.skip === 'function' ? await query.skip(skip).limit(limit) : await query;
    const total = typeof Delivery.countDocuments === 'function' ? await Delivery.countDocuments(filter) : deliveries.length;
    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      count: deliveries.length,
      data: deliveries
    });
  } catch (error) {
    console.error('[deliveryController] ❌ Lỗi lấy danh sách giao hàng:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi lấy danh sách giao hàng: ' + error.message
    });
  }
};

/**
 * 7. Cập nhật trạng thái giao hàng cũ (PUT /api/v1/deliveries/order/:orderId/status)
 */
exports.updateDeliveryStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    const { status, driverName } = req.body;

    if (status && !Object.prototype.hasOwnProperty.call(VALID_TRANSITIONS, status)) {
      return res.status(400).json({
        success: false,
        message: `Trạng thái giao hàng không hợp lệ: ${status}`
      });
    }

    const existing = await Delivery.findOne({ $or: [{ order_id: orderId }, { orderId }] });
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: `Không tìm thấy chuyến giao hàng cho đơn: ${orderId}`
      });
    }

    if (status && existing.status && status !== existing.status) {
      const allowedNext = VALID_TRANSITIONS[existing.status] || [];
      if (!allowedNext.includes(status)) {
        return res.status(409).json({
          success: false,
          message: `Không thể chuyển trạng thái giao hàng từ ${existing.status} sang ${status}`
        });
      }
    }

    const updateFields = { updated_at: new Date(), updatedAt: new Date() };
    if (status) updateFields.status = status;
    if (driverName) {
      updateFields.driver_name = driverName;
      updateFields.driverName = driverName;
    }

    const updatedDelivery = await Delivery.findOneAndUpdate(
      { _id: existing._id, status: existing.status },
      updateFields,
      { new: true, runValidators: true }
    );

    return res.status(200).json({
      success: true,
      message: 'Cập nhật trạng thái giao hàng thành công!',
      data: updatedDelivery || existing
    });
  } catch (error) {
    return res.status(400).json({
      success: false,
      message: 'Lỗi cập nhật: ' + error.message
    });
  }
};

/**
 * 8. Tính phí giao hàng linh hoạt (Dynamic Surge Pricing theo giờ & thời tiết)
 * (GET / POST /api/v1/deliveries/shipping-fee)
 */
exports.getShippingFee = async (req, res) => {
  try {
    const rawDistance = req.method === 'POST' ? req.body.distanceKm : (req.query.distanceKm || req.query.distance);
    const parsedDistance = Number(rawDistance !== undefined ? rawDistance : 2.0);
    const distanceKm = !Number.isNaN(parsedDistance) && parsedDistance >= 0 ? Math.min(parsedDistance, 50) : 2.0;

    const lat = Number(req.query.lat || req.body?.lat || req.query.latitude || req.body?.latitude || 10.78);
    const lng = Number(req.query.lng || req.body?.lng || req.query.longitude || req.body?.longitude || 106.70);

    // Chỉ cho phép tham số mô phỏng khi ở môi trường dev/test hoặc bật rõ ENABLE_PRICING_MOCK=true
    const allowMockOverrides =
      process.env.NODE_ENV !== 'production' || process.env.ENABLE_PRICING_MOCK === 'true';

    const mockParams = allowMockOverrides
      ? {
          hour: req.query.mock_hour || req.body?.mock_hour || req.query.hour || req.body?.hour || req.headers['x-mock-hour'],
          simulate_rain: req.query.simulate_rain !== undefined ? req.query.simulate_rain : (req.body?.simulate_rain !== undefined ? req.body?.simulate_rain : req.headers['x-simulate-rain']),
          isRaining: req.query.isRaining !== undefined ? req.query.isRaining : req.body?.isRaining
        }
      : {};

    const feeCalculation = await calculateShippingFee({
      distanceKm,
      userCoords: { lat, lng },
      mockParams
    });

    return res.status(200).json({
      success: true,
      message: 'Tính cước phí giao hàng thành công',
      data: feeCalculation
    });
  } catch (error) {
    console.error('[deliveryController] ❌ Lỗi tính cước phí giao hàng:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi tính cước giao hàng: ' + error.message
    });
  }
};

/**
 * 9. Xóa / Dọn dẹp vận đơn bị kẹt hoặc đơn test cũ (DELETE /api/v1/deliveries/:id - Admin Only)
 * Xóa bản ghi trong delivery_db và đồng bộ trạng thái đơn bên order_db để không bị treo hàng chờ
 */
exports.deleteDelivery = async (req, res) => {
  try {
    const cleanId = String(req.params.id || '').trim();
    if (!cleanId) {
      return res.status(400).json({ success: false, message: 'Thiếu ID vận đơn cần xóa.' });
    }

    const existing = await findDeliveryByAnyId(cleanId);
    const resolvedOrderId = String(existing?.orderId || existing?.order_id || cleanId);

    cancelDeliverySimulation(cleanId);
    cancelDeliverySimulation(resolvedOrderId);

    let deletedCount = 0;
    if (typeof Delivery.deleteMany === 'function') {
      const delQuery = buildDeliveryIdQuery(resolvedOrderId);
      const resDel = await Delivery.deleteMany(delQuery);
      deletedCount += Number(resDel?.deletedCount || 0);
      if (cleanId !== resolvedOrderId) {
        const resDelById = await Delivery.deleteMany(buildDeliveryIdQuery(cleanId));
        deletedCount += Number(resDelById?.deletedCount || 0);
      }
    } else if (existing?._id && typeof Delivery.findByIdAndDelete === 'function') {
      await Delivery.findByIdAndDelete(existing._id);
      deletedCount = 1;
    }

    // Đồng bộ order_db: nếu Delivery trước đó đã DELIVERED/COMPLETED thì chốt DELIVERED, ngược lại CANCELLED
    const targetOrderStatus =
      existing && ['DELIVERED', 'COMPLETED'].includes(existing.status) ? 'DELIVERED' : 'CANCELLED';
    await updateOrderDirectly(resolvedOrderId, targetOrderStatus, existing?.driverInfo || null);

    return res.status(200).json({
      success: true,
      deletedCount,
      syncedOrderStatus: targetOrderStatus,
      message:
        deletedCount > 0
          ? `Đã xóa vận đơn và đồng bộ đơn #${resolvedOrderId.slice(-8).toUpperCase()} (${targetOrderStatus}).`
          : `Đã đồng bộ dọn đơn kẹt #${resolvedOrderId.slice(-8).toUpperCase()} (${targetOrderStatus}).`
    });
  } catch (error) {
    console.error('[deliveryController] ❌ Lỗi xóa vận đơn:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi khi xóa vận đơn: ' + error.message
    });
  }
};

