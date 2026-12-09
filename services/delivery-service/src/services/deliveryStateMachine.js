const mongoose = require('mongoose');
const Delivery = require('../models/Delivery');
const { publishEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');

// Danh sách tài xế mặc định giả lập khi chưa có tài xế thật nhận cuốc
const DEFAULT_SIMULATED_DRIVER = {
  name: 'Trần Văn Vận Chuyển (Đối tác Cloud)',
  phone: '0908 123 456',
  vehicle: 'Honda Wave Alpha • 59-X1 888.88'
};

// Định nghĩa các bước chuyển trạng thái hợp lệ trong State Machine
const VALID_TRANSITIONS = {
  PENDING: ['FINDING_DRIVER', 'CANCELLED'],
  FINDING_DRIVER: ['DRIVER_ASSIGNED', 'CANCELLED'],
  DRIVER_ASSIGNED: ['PICKED_UP', 'DELIVERING', 'CANCELLED'],
  PICKED_UP: ['DELIVERING', 'CANCELLED'],
  DELIVERING: ['COMPLETED', 'DELIVERED', 'CANCELLED'],
  COMPLETED: [],
  DELIVERED: [],
  CANCELLED: []
};

function getOrderServiceUrl() {
  return String(
    process.env.ORDER_SERVICE_URL ||
      (process.env.NODE_ENV === 'production'
        ? 'http://order-service:3002'
        : 'http://localhost:3002')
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

/**
 * Cập nhật trạng thái đơn hàng qua Internal HTTP API của order-service (song song RabbitMQ events, Zero useDb)
 */
async function updateOrderDirectly(orderId, status, driverInfo = null) {
  if (!orderId || !status || typeof fetch !== 'function') return;
  if (
    process.env.NODE_ENV === 'test' &&
    !process.env.ORDER_SERVICE_URL &&
    typeof fetch.mock === 'undefined'
  ) {
    return;
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), process.env.NODE_ENV === 'test' ? 1500 : 8000);
  try {
    const resp = await fetch(
      `${getOrderServiceUrl()}/api/v1/orders/internal/${encodeURIComponent(String(orderId))}/sync-delivery-status`,
      {
        method: 'PATCH',
        headers: getInternalHeaders(),
        body: JSON.stringify({ status, ...(driverInfo ? { driverInfo } : {}) }),
        signal: controller.signal
      }
    );
    if (resp && resp.ok) {
      console.log(`[delivery-service] 🔄 [HTTP Sync] Đã đồng bộ Order [${orderId}] sang [${status}]`);
    }
  } catch (err) {
    console.warn(`[delivery-service] ⚠️ Không thể đồng bộ order-service qua HTTP:`, err.message);
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Tra cứu chuyến giao hàng theo ID bất kỳ (_id của Delivery hoặc order_id / orderId)
 */
async function findDeliveryByAnyId(idOrOrderId) {
  if (!idOrOrderId) return null;
  const cleanId = idOrOrderId.toString().trim();

  // Thử tìm theo orderId trước (ưu tiên bản ghi mới nhất nếu có nhiều bản ghi cũ)
  let queryByOrderId = Delivery.findOne({ orderId: cleanId });
  if (queryByOrderId && typeof queryByOrderId.sort === 'function') {
    queryByOrderId = queryByOrderId.sort({ created_at: -1, createdAt: -1 });
  }
  let delivery = await queryByOrderId;
  if (delivery) return delivery;

  // Thử tìm theo order_id
  let queryByLegacyId = Delivery.findOne({ order_id: cleanId });
  if (queryByLegacyId && typeof queryByLegacyId.sort === 'function') {
    queryByLegacyId = queryByLegacyId.sort({ created_at: -1, createdAt: -1 });
  }
  delivery = await queryByLegacyId;
  if (delivery) return delivery;

  // Thử tìm theo _id nếu là ObjectId hợp lệ
  if (mongoose.isValidObjectId(cleanId) && cleanId.length === 24) {
    delivery = await Delivery.findById(cleanId);
    if (delivery) return delivery;
  }

  return null;
}

function buildDeliveryIdQuery(cleanId) {
  return (mongoose.isValidObjectId(cleanId) && cleanId.length === 24)
    ? { $or: [{ _id: cleanId }, { orderId: cleanId }, { order_id: cleanId }] }
    : { orderId: cleanId };
}

function buildDriverOwnershipFilter(driverContext) {
  if (!driverContext || !driverContext.userId || String(driverContext.role || '').toUpperCase() === 'ADMIN') {
    return {};
  }
  const uid = String(driverContext.userId);
  const driverMatches = [{ driver_id: null }, { driver_id: { $exists: false } }, { driver_id: uid }];
  if (mongoose.isValidObjectId(uid)) {
    driverMatches.push({ driver_id: new mongoose.Types.ObjectId(uid) });
  }
  return { $or: driverMatches };
}

/**
 * 1. Chuyển trạng thái sang DRIVER_ASSIGNED khi tài xế nhận cuốc (PATCH /api/v1/deliveries/:id/accept)
 */
async function acceptDeliveryJob(idOrOrderId, driverData = {}) {
  const cleanId = (idOrOrderId || '').toString().trim();
  const driverName = driverData.name || driverData.driver_name || driverData.driverName || DEFAULT_SIMULATED_DRIVER.name;
  const driverPhone = driverData.phone || driverData.driver_phone || driverData.driverPhone || DEFAULT_SIMULATED_DRIVER.phone;
  const driverVehicle = driverData.vehicle || driverData.driver_vehicle || driverData.driverVehicle || DEFAULT_SIMULATED_DRIVER.vehicle;
  const rawDriverId = driverData.userId || driverData.driver_id || driverData.driverId || null;
  const driverId = rawDriverId && mongoose.isValidObjectId(String(rawDriverId))
    ? new mongoose.Types.ObjectId(String(rawDriverId))
    : null;

  const driverInfoObj = {
    name: driverName,
    vehicle: driverVehicle,
    phone: driverPhone
  };

  const existing = await findDeliveryByAnyId(cleanId);
  if (existing && existing.status && !['PENDING', 'FINDING_DRIVER'].includes(existing.status)) {
    if (['DELIVERED', 'COMPLETED', 'CANCELLED'].includes(existing.status)) {
      await updateOrderDirectly(
        String(existing.orderId || existing.order_id || cleanId),
        existing.status,
        existing.driverInfo || null
      );
    }
    const error = new Error(`Không thể nhận cuốc từ trạng thái ${existing.status}`);
    error.statusCode = 409;
    throw error;
  }

  const baseQuery = buildDeliveryIdQuery(cleanId);
  const isLiveDb = mongoose.connection && mongoose.connection.readyState === 1;
  const query = isLiveDb
    ? { $and: [baseQuery, { status: { $in: ['PENDING', 'FINDING_DRIVER'] } }] }
    : baseQuery;

  const updatePayload = {
    status: 'DRIVER_ASSIGNED',
    driver_id: driverId,
    driver_name: driverName,
    driverName: driverName,
    driver_phone: driverPhone,
    driver_vehicle: driverVehicle,
    driverInfo: driverInfoObj,
    updated_at: new Date(),
    updatedAt: new Date()
  };

  const updatedDelivery = isLiveDb
    ? await Delivery.findOneAndUpdate(query, updatePayload, { new: true })
    : await Delivery.findOneAndUpdate(query, updatePayload);

  if (!updatedDelivery) {
    if (!existing) {
      const error = new Error(`Không tìm thấy chuyến giao hàng: ${idOrOrderId}`);
      error.statusCode = 404;
      throw error;
    }
    const error = new Error(`Không thể nhận cuốc từ trạng thái ${existing.status}`);
    error.statusCode = 409;
    throw error;
  }

  // Đồng bộ order_db
  await updateOrderDirectly(cleanId, 'DRIVER_ASSIGNED', driverInfoObj);

  // Bắn sự kiện RabbitMQ
  try {
    await publishEvent(DEFAULT_EXCHANGE, 'delivery.driver_assigned', {
      orderId: cleanId,
      deliveryId: updatedDelivery._id ? updatedDelivery._id.toString() : null,
      status: 'DRIVER_ASSIGNED',
      driverInfo: driverInfoObj
    });
  } catch (mqErr) {
    console.warn(`[delivery-service] ⚠️ Chưa thể phát delivery.driver_assigned:`, mqErr.message);
  }

  return updatedDelivery;
}

/**
 * 2. Chuyển trạng thái sang DELIVERING khi tài xế lấy món (PATCH /api/v1/deliveries/:id/pick-up)
 */
async function pickUpDeliveryJob(idOrOrderId, driverContext = null) {
  const cleanId = (idOrOrderId || '').toString().trim();
  const existing = await findDeliveryByAnyId(cleanId);
  if (existing) {
    if (existing.status && existing.status !== 'DRIVER_ASSIGNED') {
      const error = new Error(`Không thể chuyển sang DELIVERING từ trạng thái ${existing.status}`);
      error.statusCode = 409;
      throw error;
    }
    if (
      driverContext?.userId &&
      String(driverContext.role || '').toUpperCase() !== 'ADMIN' &&
      existing.driver_id &&
      String(existing.driver_id) !== String(driverContext.userId)
    ) {
      const error = new Error('Bạn không phải tài xế được phân công cho chuyến giao này');
      error.statusCode = 403;
      throw error;
    }
  }

  const baseQuery = buildDeliveryIdQuery(cleanId);
  const driverFilter = buildDriverOwnershipFilter(driverContext);
  const isLiveDb = mongoose.connection && mongoose.connection.readyState === 1;
  const query = isLiveDb
    ? {
        $and: [
          baseQuery,
          { status: 'DRIVER_ASSIGNED' },
          ...(Object.keys(driverFilter).length ? [driverFilter] : [])
        ]
      }
    : baseQuery;

  const updatePayload = {
    status: 'DELIVERING',
    updated_at: new Date(),
    updatedAt: new Date()
  };

  const updatedDelivery = isLiveDb
    ? await Delivery.findOneAndUpdate(query, updatePayload, { new: true })
    : await Delivery.findOneAndUpdate(query, updatePayload);

  if (!updatedDelivery) {
    if (!existing) {
      const error = new Error(`Không tìm thấy chuyến giao hàng: ${idOrOrderId}`);
      error.statusCode = 404;
      throw error;
    }
    const error = new Error(`Không thể chuyển sang DELIVERING từ trạng thái ${existing.status} hoặc không đúng tài xế nhận cuốc`);
    error.statusCode = 409;
    throw error;
  }

  // Đồng bộ order_db
  await updateOrderDirectly(cleanId, 'DELIVERING');

  // Bắn sự kiện RabbitMQ
  try {
    await publishEvent(DEFAULT_EXCHANGE, 'delivery.delivering', {
      orderId: cleanId,
      deliveryId: updatedDelivery._id ? updatedDelivery._id.toString() : null,
      status: 'DELIVERING'
    });
  } catch (mqErr) {
    console.warn(`[delivery-service] ⚠️ Chưa thể phát delivery.delivering:`, mqErr.message);
  }

  return updatedDelivery;
}

/**
 * 3. Chuyển trạng thái sang COMPLETED khi giao hàng thành công (PATCH /api/v1/deliveries/:id/complete)
 */
async function completeDeliveryJob(idOrOrderId, options = {}) {
  const cleanId = (idOrOrderId || '').toString().trim();
  const targetStatus = options.status || 'COMPLETED';
  const existing = await findDeliveryByAnyId(cleanId);
  if (existing) {
    if (existing.status && !['DRIVER_ASSIGNED', 'PICKED_UP', 'DELIVERING'].includes(existing.status)) {
      const error = new Error(`Không thể hoàn tất đơn từ trạng thái ${existing.status}`);
      error.statusCode = 409;
      throw error;
    }
    if (
      options.driverContext?.userId &&
      String(options.driverContext.role || '').toUpperCase() !== 'ADMIN' &&
      existing.driver_id &&
      String(existing.driver_id) !== String(options.driverContext.userId)
    ) {
      const error = new Error('Bạn không phải tài xế được phân công cho chuyến giao này');
      error.statusCode = 403;
      throw error;
    }
  }

  const baseQuery = buildDeliveryIdQuery(cleanId);
  const driverFilter = buildDriverOwnershipFilter(options.driverContext);
  const isLiveDb = mongoose.connection && mongoose.connection.readyState === 1;
  const query = isLiveDb
    ? {
        $and: [
          baseQuery,
          { status: { $in: ['DRIVER_ASSIGNED', 'PICKED_UP', 'DELIVERING'] } },
          ...(Object.keys(driverFilter).length ? [driverFilter] : [])
        ]
      }
    : baseQuery;

  const updatePayload = {
    status: targetStatus,
    updated_at: new Date(),
    updatedAt: new Date()
  };

  const updatedDelivery = isLiveDb
    ? await Delivery.findOneAndUpdate(query, updatePayload, { new: true })
    : await Delivery.findOneAndUpdate(query, updatePayload);

  if (!updatedDelivery) {
    if (!existing) {
      const error = new Error(`Không tìm thấy chuyến giao hàng: ${idOrOrderId}`);
      error.statusCode = 404;
      throw error;
    }
    const error = new Error(`Không thể hoàn tất đơn từ trạng thái ${existing.status} hoặc không đúng tài xế nhận cuốc`);
    error.statusCode = 409;
    throw error;
  }

  // Đồng bộ order_db sang DELIVERED
  await updateOrderDirectly(cleanId, 'DELIVERED');

  // Bắn sự kiện delivery.completed
  try {
    await publishEvent(DEFAULT_EXCHANGE, 'delivery.completed', {
      deliveryId: updatedDelivery._id ? updatedDelivery._id.toString() : null,
      orderId: cleanId,
      status: targetStatus,
      completedAt: new Date().toISOString()
    });
    console.log(`[delivery-service] 📢 Đã phát sự kiện delivery.completed cho chuyến [${cleanId}]`);
  } catch (mqErr) {
    console.warn(`[delivery-service] ⚠️ Chưa thể phát delivery.completed:`, mqErr.message);
  }

  // Bắn sự kiện order.completed cho toàn hệ thống (kích hoạt voucher tri ân nếu có)
  try {
    await publishEvent(DEFAULT_EXCHANGE, 'order.completed', {
      orderId: cleanId,
      status: 'DELIVERED',
      completedAt: new Date().toISOString()
    });
    console.log(`[delivery-service] 📢 Đã phát sự kiện order.completed cho đơn [${cleanId}]`);
  } catch (mqErr) {
    console.warn(`[delivery-service] ⚠️ Chưa thể phát order.completed:`, mqErr.message);
  }

  return updatedDelivery;
}

/**
 * 4. Cập nhật tọa độ GPS thời gian thực (PATCH /api/v1/deliveries/:id/location)
 */
async function updateDeliveryLocation(idOrOrderId, lat, lng, driverContext = null) {
  const cleanId = (idOrOrderId || '').toString().trim();
  const numLat = Number(lat);
  const numLng = Number(lng);

  if (Number.isNaN(numLat) || Number.isNaN(numLng)) {
    const error = new Error('Tọa độ GPS (lat, lng) phải là số hợp lệ.');
    error.statusCode = 400;
    throw error;
  }

  const baseQuery = buildDeliveryIdQuery(cleanId);
  const driverFilter = buildDriverOwnershipFilter(driverContext);
  const isLiveDb = mongoose.connection && mongoose.connection.readyState === 1;
  const query = isLiveDb && Object.keys(driverFilter).length
    ? { $and: [baseQuery, driverFilter] }
    : baseQuery;

  const updatePayload = {
    current_location: {
      lat: numLat,
      lng: numLng
    },
    updated_at: new Date(),
    updatedAt: new Date()
  };

  const updatedDelivery = isLiveDb
    ? await Delivery.findOneAndUpdate(query, updatePayload, { new: true })
    : await Delivery.findOneAndUpdate(query, updatePayload);

  if (!updatedDelivery) {
    const error = new Error(`Không tìm thấy chuyến giao hàng: ${idOrOrderId}`);
    error.statusCode = 404;
    throw error;
  }

  return updatedDelivery;
}

module.exports = {
  findDeliveryByAnyId,
  buildDeliveryIdQuery,
  acceptDeliveryJob,
  pickUpDeliveryJob,
  completeDeliveryJob,
  updateDeliveryLocation,
  updateOrderDirectly,
  DEFAULT_SIMULATED_DRIVER,
  VALID_TRANSITIONS
};
