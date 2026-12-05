const mongoose = require('mongoose');
const Order = require('../models/Order');
const { consumeEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');
const { emitOrderEvent } = require('../utils/realtimeHub');
const { refundOrderBenefitsIfNeeded } = require('../controllers/orderController');

const SERVICE_NAME = 'order-service';

/**
 * Bảng trạng thái nguồn hợp lệ cho từng sự kiện RabbitMQ (State Machine Guard)
 * Tuyệt đối KHÔNG cho phép ghi đè đơn đã ở trạng thái kết thúc (DELIVERED, COMPLETED, CANCELLED)
 * hoặc kéo lùi tiến trình đơn hàng khi message đến trễ / lặp lại.
 */
const ALLOWED_EVENT_TRANSITIONS = {
  'payment.success': {
    targetStatus: 'CONFIRMED',
    allowedFrom: ['PENDING']
  },
  'order.paid': {
    targetStatus: 'FINDING_DRIVER',
    allowedFrom: ['PENDING', 'CONFIRMED']
  },
  'delivery.created': {
    targetStatus: 'FINDING_DRIVER',
    allowedFrom: ['PENDING', 'CONFIRMED']
  },
  'delivery.driver_assigned': {
    targetStatus: 'DRIVER_ASSIGNED',
    allowedFrom: ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'FINDING_DRIVER']
  },
  'delivery.delivering': {
    targetStatus: 'DELIVERING',
    allowedFrom: ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'FINDING_DRIVER', 'DRIVER_ASSIGNED']
  },
  'order.completed': {
    targetStatus: 'DELIVERED',
    allowedFrom: ['CONFIRMED', 'PREPARING', 'READY', 'FINDING_DRIVER', 'DRIVER_ASSIGNED', 'DELIVERING']
  },
  'payment.failed': {
    targetStatus: 'CANCELLED',
    allowedFrom: ['PENDING']
  }
};

function isAcceptableOrderId(orderId) {
  if (!orderId) return false;
  if (mongoose.connection && mongoose.connection.readyState === 1) {
    return mongoose.isValidObjectId(orderId);
  }
  return mongoose.isValidObjectId(orderId) || typeof orderId === 'string';
}

async function applyTransitionByEvent(routingKey, orderId, extraFields = {}) {
  const rule = ALLOWED_EVENT_TRANSITIONS[routingKey];
  if (!rule || !isAcceptableOrderId(orderId)) return null;

  const cleanId = String(orderId).trim();
  const updatePayload = {
    $set: {
      status: rule.targetStatus,
      ...extraFields
    }
  };

  let updated = null;
  if (typeof Order.findOneAndUpdate === 'function') {
    updated = await Order.findOneAndUpdate(
      { _id: cleanId, status: { $in: rule.allowedFrom } },
      updatePayload,
      { new: true }
    );
  } else {
    const existing = await Order.findById(cleanId);
    if (existing && rule.allowedFrom.includes(existing.status)) {
      Object.assign(existing, { status: rule.targetStatus, ...extraFields });
      if (typeof existing.save === 'function') await existing.save();
      updated = existing;
    }
  }

  if (updated) {
    emitOrderEvent('order.updated', updated);
  }
  return updated;
}

/**
 * Đăng ký toàn bộ 7 RabbitMQ Consumers điều phối vòng đời đơn hàng
 */
async function registerOrderEventConsumers() {
  // 1. payment.success -> CONFIRMED
  await consumeEvent(
    DEFAULT_EXCHANGE,
    'order_payment_success_queue',
    'payment.success',
    async (paymentData) => {
      try {
        const orderId = paymentData?.orderId;
        const updated = await applyTransitionByEvent('payment.success', orderId);
        if (updated) {
          console.log(`[${SERVICE_NAME}] ✅ Đã cập nhật đơn ${orderId} -> CONFIRMED`);
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi xử lý payment.success:`, err.message);
      }
    }
  );

  // 2. order.paid -> FINDING_DRIVER
  await consumeEvent(
    DEFAULT_EXCHANGE,
    'order_paid_queue',
    'order.paid',
    async (orderData) => {
      try {
        const orderId = orderData?.orderId;
        const updated = await applyTransitionByEvent('order.paid', orderId);
        if (updated) {
          console.log(`[${SERVICE_NAME}] ✅ Đã cập nhật đơn ${orderId} -> FINDING_DRIVER`);
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi xử lý order.paid:`, err.message);
      }
    }
  );

  // 3. delivery.created -> FINDING_DRIVER (chỉ khi đơn còn ở PENDING/CONFIRMED)
  await consumeEvent(
    DEFAULT_EXCHANGE,
    'order_delivery_created_queue',
    'delivery.created',
    async (deliveryData) => {
      try {
        await applyTransitionByEvent('delivery.created', deliveryData?.orderId);
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi xử lý delivery.created:`, err.message);
      }
    }
  );

  // 4. delivery.driver_assigned -> DRIVER_ASSIGNED + driver_info
  await consumeEvent(
    DEFAULT_EXCHANGE,
    'order_driver_assigned_queue',
    'delivery.driver_assigned',
    async (deliveryData) => {
      try {
        const orderId = deliveryData?.orderId;
        const extra = deliveryData?.driverInfo ? { driver_info: deliveryData.driverInfo } : {};
        const updated = await applyTransitionByEvent('delivery.driver_assigned', orderId, extra);
        if (updated) {
          console.log(`[${SERVICE_NAME}] ✅ Đã cập nhật đơn ${orderId} -> DRIVER_ASSIGNED`);
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi xử lý delivery.driver_assigned:`, err.message);
      }
    }
  );

  // 5. delivery.delivering -> DELIVERING
  await consumeEvent(
    DEFAULT_EXCHANGE,
    'order_delivering_queue',
    'delivery.delivering',
    async (deliveryData) => {
      try {
        const orderId = deliveryData?.orderId;
        const updated = await applyTransitionByEvent('delivery.delivering', orderId);
        if (updated) {
          console.log(`[${SERVICE_NAME}] ✅ Đã cập nhật đơn ${orderId} -> DELIVERING`);
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi xử lý delivery.delivering:`, err.message);
      }
    }
  );

  // 6. order.completed -> DELIVERED (chống tự nuốt lặp nếu đơn đã DELIVERED/COMPLETED/CANCELLED)
  await consumeEvent(
    DEFAULT_EXCHANGE,
    'order_completed_queue',
    'order.completed',
    async (completedData) => {
      try {
        const orderId = completedData?.orderId;
        const updated = await applyTransitionByEvent('order.completed', orderId);
        if (updated) {
          console.log(`[${SERVICE_NAME}] ✅ Đã cập nhật đơn ${orderId} -> DELIVERED`);
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi xử lý order.completed:`, err.message);
      }
    }
  );

  // 7. payment.failed -> CANCELLED + Tự động hoàn trả Xu & lượt Voucher (idempotent)
  await consumeEvent(
    DEFAULT_EXCHANGE,
    'order_payment_failed_queue',
    'payment.failed',
    async (failedData) => {
      try {
        const orderId = failedData?.orderId;
        const updated = await applyTransitionByEvent('payment.failed', orderId, {
          cancelReason: failedData?.reason || 'Thanh toán thất bại'
        });
        if (updated) {
          await refundOrderBenefitsIfNeeded(updated, 'PAYMENT_FAILED');
          console.log(`[${SERVICE_NAME}] ⚠️ Đã hủy đơn ${orderId} do payment.failed và hoàn trả ưu đãi.`);
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi xử lý payment.failed:`, err.message);
      }
    }
  );
}

module.exports = {
  registerOrderEventConsumers,
  applyTransitionByEvent,
  ALLOWED_EVENT_TRANSITIONS
};
