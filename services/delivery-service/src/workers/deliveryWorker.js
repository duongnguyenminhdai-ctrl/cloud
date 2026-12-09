const mongoose = require('mongoose');
const Delivery = require('../models/Delivery');
const { publishEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');
const {
  acceptDeliveryJob,
  pickUpDeliveryJob,
  completeDeliveryJob,
  updateOrderDirectly,
  findDeliveryByAnyId,
  DEFAULT_SIMULATED_DRIVER
} = require('../services/deliveryStateMachine');
const { getAutoDeliverySimulation } = require('../utils/autoSimulationConfig');

// Lưu giữ danh sách timer đang chạy theo orderId để có thể hủy ngay nếu đơn bị Hủy hoặc Tài xế nhận thủ công
const activeSimTimers = new Map();
// Chống race-condition khi 2 event song song (order.ready / order.paid / payment.success) cùng tới 1 lúc
const inFlightOrderIds = new Set();

function registerSimTimer(orderId, timerId) {
  if (!orderId || !timerId) return;
  const key = String(orderId);
  const existing = activeSimTimers.get(key) || [];
  existing.push(timerId);
  activeSimTimers.set(key, existing);
}

function cancelDeliverySimulation(orderId) {
  if (!orderId) return;
  const key = String(orderId).trim();
  const timers = activeSimTimers.get(key);
  if (Array.isArray(timers)) {
    timers.forEach((t) => clearTimeout(t));
    activeSimTimers.delete(key);
  }
}

// Danh sách tài xế đối tác giả lập
const SIMULATED_DRIVERS = [
  DEFAULT_SIMULATED_DRIVER,
  {
    name: 'Nguyễn Thành Tốc Độ (Đối tác Cloud)',
    vehicle: 'Yamaha Sirius • 59-P2 678.90',
    phone: '0912 345 678'
  },
  {
    name: 'Lê Hoàng Giao Nhanh (Đối tác Cloud)',
    vehicle: 'Honda AirBlade • 59-K1 999.99',
    phone: '0987 654 321'
  }
];

/**
 * Giả lập quy trình điều phối và cập nhật trạng thái giao hàng (Delivery Worker Simulation)
 * Bước 1 (0s): FINDING_DRIVER ("Tìm tài xế")
 * Nếu ENABLE_DELIVERY_SIMULATION === 'true':
 *   Bước 2 (sau 3s): Gán tài xế DRIVER_ASSIGNED
 *   Bước 3 (sau 7s tiếp theo): DELIVERING ("Đang giao hàng")
 *   Bước 4 (sau 10s tiếp theo): COMPLETED ("Hoàn tất giao hàng") -> Bắn event delivery.completed & order.completed
 * Nếu ENABLE_DELIVERY_SIMULATION === 'false':
 *   Dừng lại ở FINDING_DRIVER, chờ tài xế gọi Driver REST APIs (accept -> pick-up -> complete)
 */
async function startDeliverySimulation(orderId, options = {}) {
  const cleanOrderId = (orderId || '').toString().trim();
  if (!cleanOrderId) return null;

  if (inFlightOrderIds.has(cleanOrderId)) {
    console.log(`[delivery-service] ⏳ Bỏ qua event song song đang xử lý cho đơn [${cleanOrderId}].`);
    return null;
  }
  inFlightOrderIds.add(cleanOrderId);

  try {
    const step2Delay = options.step2Delay !== undefined ? options.step2Delay : 3000;  // Sau 3 giây
    const step3Delay = options.step3Delay !== undefined ? options.step3Delay : 7000;  // Sau 7 giây tiếp theo
    const step4Delay = options.step4Delay !== undefined ? options.step4Delay : 10000; // Sau 10 giây tiếp theo

    console.log(`[delivery-service] 🚀 Khởi tạo bản ghi giao hàng cho đơn [${cleanOrderId}]...`);

    // Idempotency guard: Tránh tạo trùng bản ghi Delivery khi nhận event trùng lặp
    if (typeof Delivery.findOne === 'function') {
      const existingDelivery = await Delivery.findOne({ $or: [{ orderId: cleanOrderId }, { order_id: cleanOrderId }] });
      if (existingDelivery && existingDelivery._id) {
        console.log(`[delivery-service] ⏭️ Đã tồn tại chuyến giao cho đơn [${cleanOrderId}], bỏ qua event trùng lặp.`);
        return existingDelivery;
      }
    }

    // =========================================================================
    // BƯỚC 1: Nhận sự kiện (0s) -> FINDING_DRIVER ("Tìm tài xế")
    // =========================================================================
    const delivery = new Delivery({
      orderId: cleanOrderId,
      order_id: cleanOrderId,
      driverName: null,
      driverInfo: null,
      status: 'FINDING_DRIVER',
      pickup_address: options.pickup_address || {
        address: 'Cửa hàng đối tác FoodFast',
        lat: 10.7769,
        lng: 106.7009
      },
      dropoff_address: options.dropoff_address || {
        address: 'Địa chỉ nhận hàng',
        lat: 10.7769,
        lng: 106.7009
      },
      current_location: options.pickup_address || {
        lat: 10.7769,
        lng: 106.7009
      },
      updatedAt: new Date(),
      updated_at: new Date()
    });

    const savedDelivery = await delivery.save();
    await updateOrderDirectly(cleanOrderId, 'FINDING_DRIVER');

    try {
      await publishEvent(DEFAULT_EXCHANGE, 'delivery.created', {
        deliveryId: savedDelivery._id ? savedDelivery._id.toString() : `DEL-${Date.now()}`,
        orderId: cleanOrderId,
        status: 'FINDING_DRIVER',
        updatedAt: savedDelivery.updated_at || savedDelivery.updatedAt || new Date()
      });
    } catch (mqErr) {
      console.warn(`[delivery-service] ⚠️ Chưa thể phát delivery.created:`, mqErr.message);
    }

    console.log(`[delivery-service] 📦 [Bước 1 - 0s] Đơn [${cleanOrderId}] trạng thái: FINDING_DRIVER`);

    // Kiểm tra cờ cấu hình chuyển đổi chế độ Simulation Toggle
    const isSimulationEnabled =
      options.enableSimulation !== undefined
        ? options.enableSimulation
        : (process.env.ENABLE_DELIVERY_SIMULATION === undefined ||
           String(process.env.ENABLE_DELIVERY_SIMULATION).toLowerCase() === 'true');

    if (!isSimulationEnabled) {
      console.log(`[delivery-service] ⏸️ Chế độ mô phỏng TẮT (ENABLE_DELIVERY_SIMULATION=false). Đơn [${cleanOrderId}] dừng ở FINDING_DRIVER, chờ tài xế nhận cuốc qua Driver API.`);
      return savedDelivery;
    }

    // =========================================================================
    // BƯỚC 2: Gán tài xế giả lập (sau 3 giây) -> DRIVER_ASSIGNED
    // =========================================================================
    scheduleRemainingSimulationSteps(cleanOrderId, options, step2Delay, step3Delay, step4Delay);

    return savedDelivery;
  } finally {
    inFlightOrderIds.delete(cleanOrderId);
  }
}

function scheduleRemainingSimulationSteps(cleanOrderId, options = {}, step2Delay = 3000, step3Delay = 7000, step4Delay = 10000) {
  cancelDeliverySimulation(cleanOrderId);

  const t2 = setTimeout(async () => {
    try {
      const selectedDriver = options.driver || SIMULATED_DRIVERS[0];
      console.log(`[delivery-service] 🛵 [Bước 2] Gán tài xế [${selectedDriver.name}] cho đơn [${cleanOrderId}]`);

      await acceptDeliveryJob(cleanOrderId, selectedDriver);

      const t3 = setTimeout(async () => {
        try {
          console.log(`[delivery-service] ⚡ [Bước 3] Tài xế đang giao đơn [${cleanOrderId}]`);
          await pickUpDeliveryJob(cleanOrderId);

          const t4 = setTimeout(async () => {
            try {
              console.log(`[delivery-service] 🎉 [Bước 4] Đã hoàn tất giao hàng đơn [${cleanOrderId}]!`);
              const completeStatus = options.completeStatus || 'DELIVERED';
              await completeDeliveryJob(cleanOrderId, { status: completeStatus });
            } catch (err4) {
              console.error(`[delivery-service] ❌ Lỗi Bước 4 (COMPLETED):`, err4.message);
            } finally {
              activeSimTimers.delete(String(cleanOrderId));
            }
          }, step4Delay);
          if (typeof t4.unref === 'function') t4.unref();
          registerSimTimer(cleanOrderId, t4);
        } catch (err3) {
          console.error(`[delivery-service] ❌ Lỗi Bước 3 (DELIVERING):`, err3.message);
        }
      }, step3Delay);
      if (typeof t3.unref === 'function') t3.unref();
      registerSimTimer(cleanOrderId, t3);
    } catch (err2) {
      console.error(`[delivery-service] ❌ Lỗi Bước 2 (DRIVER_ASSIGNED):`, err2.message);
    }
  }, step2Delay);
  if (typeof t2.unref === 'function') t2.unref();
  registerSimTimer(cleanOrderId, t2);
}

/**
 * Kích hoạt mô phỏng tài xế theo yêu cầu (Phương án B - Admin/Driver bấm "Mô phỏng giao hàng")
 */
async function triggerSimulationForExistingDelivery(idOrOrderId, options = {}) {
  const cleanId = (idOrOrderId || '').toString().trim();
  let delivery = await findDeliveryByAnyId(cleanId);

  if (!delivery) {
    // Trường hợp đơn ở trạng thái FINDING_DRIVER nhưng chưa có bản ghi delivery (vd: đơn cũ hoặc RabbitMQ vừa reconnect)
    const created = await startDeliverySimulation(cleanId, { enableSimulation: false });
    delivery = created;
  }

  const resolvedOrderId = String(delivery.orderId || delivery.order_id || cleanId);
  if (['COMPLETED', 'DELIVERED', 'CANCELLED'].includes(delivery.status)) {
    await updateOrderDirectly(resolvedOrderId, delivery.status, delivery.driverInfo || null);
    const err = new Error(`Chuyến giao hàng đang ở trạng thái ${delivery.status}, không thể mô phỏng tiếp.`);
    err.statusCode = 409;
    throw err;
  }

  if (delivery.status === 'FINDING_DRIVER' || delivery.status === 'PENDING') {
    scheduleRemainingSimulationSteps(
      resolvedOrderId,
      options,
      options.step2Delay ?? 2000,
      options.step3Delay ?? 4000,
      options.step4Delay ?? 5000
    );
    return { delivery, scheduled: true, mode: 'FULL_FROM_FINDING' };
  }

  if (delivery.status === 'DRIVER_ASSIGNED') {
    cancelDeliverySimulation(resolvedOrderId);
    const t3 = setTimeout(async () => {
      try {
        await pickUpDeliveryJob(resolvedOrderId);
        const t4 = setTimeout(async () => {
          try {
            await completeDeliveryJob(resolvedOrderId, { status: options.completeStatus || 'DELIVERED' });
          } finally {
            activeSimTimers.delete(resolvedOrderId);
          }
        }, options.step4Delay ?? 5000);
        if (typeof t4.unref === 'function') t4.unref();
        registerSimTimer(resolvedOrderId, t4);
      } catch (e) {
        console.error('[delivery-service] Lỗi mô phỏng từ DRIVER_ASSIGNED:', e.message);
      }
    }, options.step3Delay ?? 3000);
    if (typeof t3.unref === 'function') t3.unref();
    registerSimTimer(resolvedOrderId, t3);
    return { delivery, scheduled: true, mode: 'FROM_ASSIGNED' };
  }

  if (delivery.status === 'PICKED_UP' || delivery.status === 'DELIVERING') {
    cancelDeliverySimulation(resolvedOrderId);
    const t4 = setTimeout(async () => {
      try {
        await completeDeliveryJob(resolvedOrderId, { status: options.completeStatus || 'DELIVERED' });
      } finally {
        activeSimTimers.delete(resolvedOrderId);
      }
    }, options.step4Delay ?? 4000);
    if (typeof t4.unref === 'function') t4.unref();
    registerSimTimer(resolvedOrderId, t4);
    return { delivery, scheduled: true, mode: 'FROM_DELIVERING' };
  }

  return { delivery, scheduled: false };
}

/**
 * Handler chính của Phương án B: Chỉ kích hoạt giao vận KHI Chủ quán báo đã nấu xong (order.ready)
 */
async function handleOrderReady(orderData = {}) {
  try {
    const orderId = orderData.orderId || orderData.order_id || orderData._id;
    if (!orderId) return null;

    const autoSimAfterReady = await getAutoDeliverySimulation();

    console.log(
      `[delivery-service] 🍳 Nhận sự kiện order.ready cho đơn [${orderId}] -> Mở tìm tài xế (autoSim=${autoSimAfterReady})`
    );

    return await startDeliverySimulation(orderId, {
      enableSimulation: autoSimAfterReady,
      pickup_address: {
        address: orderData.restaurantName || 'Cửa hàng đối tác FoodFast',
        lat: 10.7769,
        lng: 106.7009
      },
      dropoff_address: {
        address: orderData.deliveryAddress || 'Địa chỉ nhận hàng',
        lat: 10.7769,
        lng: 106.7009
      }
    });
  } catch (err) {
    console.error('[delivery-service] ❌ Lỗi xử lý order.ready:', err.message);
    throw err;
  }
}

/**
 * Handler khi nhận event order.cancelled -> Dừng mô phỏng & đóng chuyến Delivery nếu chưa lấy món
 */
async function handleOrderCancelled(cancelData = {}) {
  try {
    const orderId = cancelData.orderId || cancelData.order_id || cancelData._id;
    if (!orderId) return null;
    const cleanOrderId = String(orderId).trim();
    cancelDeliverySimulation(cleanOrderId);

    const existing = await findDeliveryByAnyId(cleanOrderId);
    if (existing && ['PENDING', 'FINDING_DRIVER', 'DRIVER_ASSIGNED'].includes(existing.status)) {
      const updated = await Delivery.findOneAndUpdate(
        { _id: existing._id, status: { $in: ['PENDING', 'FINDING_DRIVER', 'DRIVER_ASSIGNED'] } },
        { $set: { status: 'CANCELLED', updatedAt: new Date(), updated_at: new Date() } },
        { new: true }
      );
      console.log(`[delivery-service] 🛑 Đã hủy chuyến giao cho đơn [${cleanOrderId}] do đơn bị hủy.`);
      return updated;
    }
    return existing;
  } catch (err) {
    console.error('[delivery-service] ❌ Lỗi xử lý order.cancelled:', err.message);
    return null;
  }
}

/**
 * Handler tương thích ngược (chỉ dùng cho unit test legacy)
 */
async function handleOrderPaid(eventData) {
  try {
    const orderId = eventData.orderId || eventData.order_id || eventData._id;
    console.log(`[delivery-service] 🔔 Nhận sự kiện order.paid: Đơn [${orderId}] kích hoạt quy trình giao hàng!`);
    return await startDeliverySimulation(orderId);
  } catch (err) {
    console.error(`[delivery-service] ❌ Lỗi xử lý order.paid:`, err.message);
    throw err;
  }
}

async function handlePaymentSuccess(paymentData) {
  return await handleOrderPaid(paymentData);
}

async function triggerAutoSimulationForPendingDeliveries() {
  const triggeredIds = [];
  const seenIds = new Set();

  if (typeof Delivery.find === 'function') {
    const activeDeliveries = await Delivery.find({
      status: { $in: ['PENDING', 'FINDING_DRIVER', 'DRIVER_ASSIGNED', 'PICKED_UP', 'DELIVERING'] }
    }).limit(50);

    for (const del of activeDeliveries) {
      const oid = String(del.orderId || del.order_id || del._id);
      if (!oid || seenIds.has(oid)) continue;
      seenIds.add(oid);
      try {
        await triggerSimulationForExistingDelivery(oid);
        triggeredIds.push(oid);
      } catch (err) {
        console.warn(`[delivery-service] ⚠️ Không thể auto-sim đơn [${oid}]:`, err.message);
      }
    }
  }

  if (process.env.NODE_ENV !== 'test' || (mongoose.connection && mongoose.connection.readyState === 1)) {
    const ordCtrl = new AbortController();
    const ordTimer = setTimeout(() => ordCtrl.abort(), process.env.NODE_ENV === 'test' ? 1500 : 8000);
    try {
      const orderUrl = String(
        process.env.ORDER_SERVICE_URL ||
          (process.env.NODE_ENV === 'production'
            ? 'http://order-service:3002'
            : 'http://localhost:3002')
      ).replace(/\/+$/, '');
      const internalKey = String(
        process.env.INTERNAL_SERVICE_SECRET ||
          process.env.INTERNAL_API_SECRET ||
          process.env.JWT_SECRET ||
          (process.env.NODE_ENV === 'test' ? 'internal_test_secret_key' : '')
      ).trim();

      const { getCorrelationHeaders } = require('../utils/correlation');
      const resp = await fetch(`${orderUrl}/api/v1/orders/internal/ready-queue?limit=50`, {
        method: 'GET',
        headers: getCorrelationHeaders({
          'Content-Type': 'application/json',
          ...(internalKey ? { 'x-internal-service-key': internalKey, 'x-internal-secret': internalKey } : {})
        }),
        signal: ordTimer ? ordCtrl.signal : undefined
      });
      if (resp && resp.ok) {
        const json = await resp.json();
        const readyOrders = Array.isArray(json?.data) ? json.data : [];
        for (const ord of readyOrders) {
          const oid = String(ord._id);
          if (!oid || seenIds.has(oid)) continue;
          seenIds.add(oid);
          try {
            await triggerSimulationForExistingDelivery(oid);
            triggeredIds.push(oid);
          } catch (err) {
            console.warn(`[delivery-service] ⚠️ Không thể auto-sim order-service [${oid}]:`, err.message);
          }
        }
      }
    } catch (err) {
      console.warn('[delivery-service] ⚠️ Không thể quét hàng đợi order-service:', err.message);
    } finally {
      clearTimeout(ordTimer);
    }
  }

  return triggeredIds;
}

module.exports = {
  handleOrderReady,
  handleOrderCancelled,
  handleOrderPaid,
  handlePaymentSuccess,
  startDeliverySimulation,
  triggerSimulationForExistingDelivery,
  triggerAutoSimulationForPendingDeliveries,
  cancelDeliverySimulation,
  updateOrderDirectly,
  SIMULATED_DRIVERS
};
