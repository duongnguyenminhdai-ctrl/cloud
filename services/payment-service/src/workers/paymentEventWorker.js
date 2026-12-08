const mongoose = require('mongoose');
const Payment = require('../models/Payment');
const { publishEvent, consumeEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');

const SERVICE_NAME = 'payment-service';

function isPaymentDbReady() {
  return (
    (mongoose.connection && mongoose.connection.readyState === 1) ||
    Boolean(Payment && Payment.findOneAndUpdate && Payment.findOneAndUpdate._isMockFunction)
  );
}

/**
 * Xử lý sự kiện order.created trên payment-service
 * Chỉ chấp nhận VNPAY hoặc COD (chặn triệt để lỗ hổng auto-pay qua paymentMethod lạ như MOCK)
 */
async function handleOrderCreatedPayment(orderData) {
  const orderId = orderData?.orderId || orderData?._id;
  if (!orderId) return null;

  const amount = Math.max(0, Number(orderData?.totalPrice ?? orderData?.amount ?? 0) || 0);
  const method = String(orderData?.paymentMethod || 'VNPAY').trim().toUpperCase();

  // Chống trùng lặp event nếu giao dịch đã xử lý thành công hoặc đang chờ COD
  if (mongoose.connection && mongoose.connection.readyState === 1 && typeof Payment.findOne === 'function') {
    const existingPay = await Payment.findOne({ orderId: orderId.toString() });
    if (existingPay && ['SUCCESS', 'COD_PENDING'].includes(existingPay.status)) {
      return { status: existingPay.status, amount: existingPay.amount, deduplicated: true };
    }
  }

  // Trường hợp đơn 0đ hợp lệ (được phủ kín 100% bởi Voucher + Xu đã xác thực tại order-service)
  if (amount === 0) {
    const zeroTxnId = `ZERO-${Date.now()}`;
    if (isPaymentDbReady()) {
      await Payment.findOneAndUpdate(
        { orderId: orderId.toString(), status: { $ne: 'SUCCESS' } },
        {
          $setOnInsert: {
            orderId: orderId.toString(),
            amount: 0,
            paymentMethod: ['VNPAY', 'COD'].includes(method) ? method : 'VNPAY',
            status: 'SUCCESS',
            transactionId: zeroTxnId
          }
        },
        { upsert: true, new: true }
      );
    }
    return { status: 'SUCCESS', amount: 0 };
  }

  if (method === 'VNPAY') {
    if (isPaymentDbReady()) {
      await Payment.findOneAndUpdate(
        { orderId: orderId.toString(), status: { $ne: 'SUCCESS' } },
        {
          $setOnInsert: {
            orderId: orderId.toString(),
            amount,
            paymentMethod: 'VNPAY',
            status: 'PENDING',
            transactionId: `VNP-${Date.now()}`
          }
        },
        { upsert: true, new: true }
      );
    }
    return { status: 'PENDING', amount };
  }

  if (method === 'COD') {
    const codTransactionId = `COD-${Date.now()}`;
    if (isPaymentDbReady()) {
      await Payment.findOneAndUpdate(
        { orderId: orderId.toString(), status: { $ne: 'SUCCESS' } },
        {
          $setOnInsert: {
            orderId: orderId.toString(),
            amount,
            paymentMethod: 'COD',
            status: 'COD_PENDING',
            transactionId: codTransactionId
          }
        },
        { upsert: true, new: true }
      );
    }

    await publishEvent(DEFAULT_EXCHANGE, 'order.paid', {
      orderId: orderId.toString(),
      amount,
      paymentMethod: 'COD',
      status: 'COD_PENDING',
      isCod: true,
      createdAt: new Date().toISOString()
    });
    return { status: 'COD_PENDING', amount };
  }

  // Từ chối mọi phương thức thanh toán lạ (chống bypass thanh toán tự động)
  console.warn(`[${SERVICE_NAME}] ⛔ Từ chối phương thức thanh toán không hợp lệ [${method}] cho đơn [${orderId}]`);
  await publishEvent(DEFAULT_EXCHANGE, 'payment.failed', {
    orderId: orderId.toString(),
    status: 'FAILED',
    reason: `Phương thức thanh toán không được phép: ${method}`
  });
  return { status: 'FAILED', amount };
}

/**
 * Đồng bộ trạng thái giao dịch Payment khi đơn hàng bị hủy (order.cancelled)
 */
async function handleOrderCancelledPayment(cancelData) {
  const orderId = cancelData?.orderId || cancelData?._id;
  if (!orderId || !isPaymentDbReady()) return null;

  const cleanOrderId = String(orderId);
  const nextOrderPayStatus = String(cancelData?.paymentStatus || '').toUpperCase();

  if (cancelData?.vnpayRefundedToCoins || nextOrderPayStatus === 'REFUNDED') {
    await Payment.findOneAndUpdate(
      { orderId: cleanOrderId, status: { $in: ['SUCCESS', 'REFUND_PENDING'] } },
      { $set: { status: 'REFUNDED' } },
      { new: true }
    );
    return { status: 'REFUNDED' };
  }

  if (nextOrderPayStatus === 'REFUND_PENDING') {
    await Payment.findOneAndUpdate(
      { orderId: cleanOrderId, status: 'SUCCESS' },
      { $set: { status: 'REFUND_PENDING' } },
      { new: true }
    );
    return { status: 'REFUND_PENDING' };
  }

  await Payment.findOneAndUpdate(
    { orderId: cleanOrderId, status: { $in: ['PENDING', 'COD_PENDING'] } },
    { $set: { status: 'CANCELLED' } },
    { new: true }
  );
  return { status: 'CANCELLED' };
}

async function registerPaymentEventConsumers() {
  await consumeEvent(
    DEFAULT_EXCHANGE,
    'payment_order_created_queue',
    'order.created',
    async (orderData) => {
      try {
        await handleOrderCreatedPayment(orderData);
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi khi xử lý thanh toán order.created:`, err.message);
      }
    }
  );

  await consumeEvent(
    DEFAULT_EXCHANGE,
    'payment_order_cancelled_queue',
    'order.cancelled',
    async (cancelData) => {
      try {
        await handleOrderCancelledPayment(cancelData);
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi đồng bộ thanh toán order.cancelled:`, err.message);
      }
    }
  );
}

module.exports = {
  registerPaymentEventConsumers,
  handleOrderCreatedPayment,
  handleOrderCancelledPayment
};
