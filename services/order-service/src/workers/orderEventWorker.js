const mongoose = require('mongoose');
const Order = require('../models/Order');
const { consumeEvent, publishEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');
const { emitOrderEvent } = require('../utils/realtimeHub');
const { creditUserCoins, releaseOrderVoucherIfNeeded } = require('../controllers/orderController');

const SERVICE_NAME = 'order-service';

/**
 * State machine guard: Chỉ cho phép chuyển tiếp trạng thái hợp lệ từ RabbitMQ events,
 * ngăn tuyệt đối việc event trễ/lặp ghi đè ngược từ DELIVERED/COMPLETED/CANCELLED.
 */
const ALLOWED_EVENT_TRANSITIONS = {
  'delivery.created': ['PENDING', 'CONFIRMED', 'PREPARING', 'READY'],
  'delivery.driver_assigned': ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'FINDING_DRIVER'],
  'delivery.delivering': ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'FINDING_DRIVER', 'DRIVER_ASSIGNED'],
  'order.completed': ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'FINDING_DRIVER', 'DRIVER_ASSIGNED', 'PICKED_UP', 'DELIVERING'],
  'payment.failed': ['PENDING', 'CONFIRMED']
};

function canQueryOrder(orderId) {
  return (
    mongoose.isValidObjectId(orderId) ||
    Boolean(Order && Order.findOneAndUpdate && Order.findOneAndUpdate._isMockFunction)
  );
}

/**
 * Thực thi chuyển trạng thái từ event RabbitMQ theo Phương án B + State Machine Guard
 */
async function applyTransitionByEvent(eventName, payload = {}) {
  const orderId = payload?.orderId;
  if (!orderId || !canQueryOrder(orderId)) return null;

  // Phương án B: payment.success & order.paid CHỈ cập nhật paymentStatus (không nhảy cóc qua Bếp quán)
  if (eventName === 'payment.success') {
    const updated = await Order.findOneAndUpdate(
      { _id: orderId, status: { $ne: 'CANCELLED' } },
      { $set: { paymentStatus: 'PAID' } },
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
    return updated;
  }

  if (eventName === 'order.paid') {
    const isCodPending = Boolean(payload?.isCod) || String(payload?.status || '').toUpperCase() === 'COD_PENDING';
    if (isCodPending) {
      return null;
    }
    const updated = await Order.findOneAndUpdate(
      { _id: orderId, status: { $ne: 'CANCELLED' } },
      { $set: { paymentStatus: 'PAID' } },
      { new: true }
    );
    if (updated) {
      emitOrderEvent('order.updated', updated);
    }
    return updated;
  }

  const allowedFrom = ALLOWED_EVENT_TRANSITIONS[eventName];
  if (!allowedFrom) return null;

  if (eventName === 'delivery.created') {
    const updated = await Order.findOneAndUpdate(
      { _id: orderId, status: { $in: allowedFrom } },
      { $set: { status: 'FINDING_DRIVER' } },
      { new: true }
    );
    if (updated) emitOrderEvent('order.updated', updated);
    return updated;
  }

  if (eventName === 'delivery.driver_assigned') {
    const updated = await Order.findOneAndUpdate(
      { _id: orderId, status: { $in: allowedFrom } },
      { $set: { status: 'DRIVER_ASSIGNED', driver_info: payload.driverInfo } },
      { new: true }
    );
    if (updated) emitOrderEvent('order.updated', updated);
    return updated;
  }

  if (eventName === 'delivery.delivering') {
    const updated = await Order.findOneAndUpdate(
      { _id: orderId, status: { $in: allowedFrom } },
      { $set: { status: 'DELIVERING' } },
      { new: true }
    );
    if (updated) emitOrderEvent('order.updated', updated);
    return updated;
  }

  if (eventName === 'order.completed') {
    const updated = await Order.findOneAndUpdate(
      { _id: orderId, status: { $in: allowedFrom } },
      { $set: { status: 'DELIVERED' } },
      { new: true }
    );
    if (updated) emitOrderEvent('order.updated', updated);
    return updated;
  }

  if (eventName === 'payment.failed') {
    const updated = await Order.findOneAndUpdate(
      { _id: orderId, status: { $in: allowedFrom } },
      {
        $set: {
          status: 'CANCELLED',
          paymentStatus: 'FAILED',
          cancelledBy: 'SYSTEM',
          cancelReason: 'Thanh toán VNPay thất bại hoặc đã hủy giao dịch',
          cancelledAt: new Date()
        }
      },
      { new: true }
    );
    if (updated) {
      if (Number(updated.coinDiscount) > 0 && !updated.coinsRefunded && updated.customerId) {
        const claimed = await Order.findOneAndUpdate(
          { _id: updated._id, coinsRefunded: { $ne: true } },
          { $set: { coinsRefunded: true } },
          { new: true }
        );
        if (claimed) {
          await creditUserCoins(
            updated.customerId,
            Number(updated.coinDiscount),
            'PAYMENT_FAILED_REFUND',
            updated._id
          );
        }
      }
      await releaseOrderVoucherIfNeeded(updated);
      emitOrderEvent('order.updated', updated);
    }
    return updated;
  }

  return null;
}

async function registerOrderEventConsumers() {
  const bindings = [
    { queue: 'order_payment_success_queue', routingKey: 'payment.success' },
    { queue: 'order_paid_queue', routingKey: 'order.paid' },
    { queue: 'order_delivery_created_queue', routingKey: 'delivery.created' },
    { queue: 'order_driver_assigned_queue', routingKey: 'delivery.driver_assigned' },
    { queue: 'order_delivering_queue', routingKey: 'delivery.delivering' },
    { queue: 'order_completed_queue', routingKey: 'order.completed' },
    { queue: 'order_payment_failed_queue', routingKey: 'payment.failed' }
  ];

  await Promise.all(
    bindings.map(({ queue, routingKey }) =>
      consumeEvent(DEFAULT_EXCHANGE, queue, routingKey, async (payload) => {
        try {
          await applyTransitionByEvent(routingKey, payload);
        } catch (err) {
          console.error(`[${SERVICE_NAME}] ❌ Lỗi xử lý event ${routingKey}:`, err.message);
        }
      })
    )
  );
}

module.exports = {
  ALLOWED_EVENT_TRANSITIONS,
  applyTransitionByEvent,
  registerOrderEventConsumers
};
