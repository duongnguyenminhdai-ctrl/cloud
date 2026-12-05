const app = require('./app');
const mongoose = require('mongoose');
const connectDB = require('./db');
const { connectRabbitMQ, consumeEvent, publishEvent, DEFAULT_EXCHANGE } = require('./src/rabbitmq');
const Order = require('./src/models/Order');
const { emitOrderEvent } = require('./src/utils/realtimeHub');
const { creditUserCoins } = require('./src/controllers/orderController');

const PORT = process.env.PORT || 3002;
const SERVICE_NAME = 'order-service';

// 1. Kết nối MongoDB Atlas (order_db)
connectDB().then(async () => {
  if (process.env.ENABLE_DEV_AUTO_COMPLETE === 'true') {
    try {
      const threshold = new Date(Date.now() - 45 * 1000);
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
      if (result.modifiedCount > 0) {
        console.log(`[order-service] 🧹 Khởi động: Đã tự động cập nhật ${result.modifiedCount} đơn hàng cũ sang DELIVERED`);
      }
    } catch (err) {
      console.warn('[order-service] Lỗi khởi động dọn đơn cũ:', err.message);
    }
  }
});

// 2. Kết nối RabbitMQ và khởi tạo consumer cập nhật trạng thái đơn hàng
connectRabbitMQ().then(() => {
  // Lắng nghe sự kiện payment.success từ payment-service (CHỈ đánh dấu PAID, giữ nguyên PENDING để Quán tự xác nhận)
  consumeEvent(
    DEFAULT_EXCHANGE,
    'order_payment_success_queue',
    'payment.success',
    async (paymentData) => {
      try {
        const orderId = paymentData.orderId;
        console.log(`[${SERVICE_NAME}] 💰 Nhận event payment.success cho đơn: ${orderId}`);
        if (mongoose.isValidObjectId(orderId)) {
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
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi cập nhật thanh toán đơn:`, err.message);
      }
    }
  );

  // Lắng nghe sự kiện order.paid từ payment-service (CHỈ xác nhận paymentStatus: PAID, KHÔNG nhảy cóc sang FINDING_DRIVER)
  consumeEvent(
    DEFAULT_EXCHANGE,
    'order_paid_queue',
    'order.paid',
    async (orderData) => {
      try {
        const orderId = orderData.orderId;
        console.log(`[${SERVICE_NAME}] 💰 Nhận event order.paid cho đơn: ${orderId}`);
        if (mongoose.isValidObjectId(orderId)) {
          const updated = await Order.findOneAndUpdate(
            { _id: orderId, status: { $ne: 'CANCELLED' } },
            { $set: { paymentStatus: 'PAID' } },
            { new: true }
          );
          if (updated) {
            emitOrderEvent('order.updated', updated);
          }
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi cập nhật trạng thái thanh toán (order.paid):`, err.message);
      }
    }
  );

  // Lắng nghe sự kiện delivery.driver_assigned từ delivery-service
  consumeEvent(
    DEFAULT_EXCHANGE,
    'order_driver_assigned_queue',
    'delivery.driver_assigned',
    async (deliveryData) => {
      try {
        const orderId = deliveryData.orderId;
        console.log(`[${SERVICE_NAME}] 🛵 Nhận event delivery.driver_assigned cho đơn: ${orderId}`);
        if (mongoose.isValidObjectId(orderId)) {
          await Order.findOneAndUpdate(
            { _id: orderId, status: { $in: ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'FINDING_DRIVER'] } },
            {
              $set: {
                status: 'DRIVER_ASSIGNED',
                driver_info: deliveryData.driverInfo
              }
            },
            { new: true }
          );
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi cập nhật driver_assigned:`, err.message);
      }
    }
  );

  // Lắng nghe sự kiện delivery.delivering từ delivery-service
  consumeEvent(
    DEFAULT_EXCHANGE,
    'order_delivering_queue',
    'delivery.delivering',
    async (deliveryData) => {
      try {
        const orderId = deliveryData.orderId;
        console.log(`[${SERVICE_NAME}] ⚡ Nhận event delivery.delivering cho đơn: ${orderId}`);
        if (mongoose.isValidObjectId(orderId)) {
          await Order.findOneAndUpdate(
            { _id: orderId, status: { $in: ['PENDING', 'CONFIRMED', 'PREPARING', 'READY', 'FINDING_DRIVER', 'DRIVER_ASSIGNED'] } },
            { $set: { status: 'DELIVERING' } },
            { new: true }
          );
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi cập nhật delivering:`, err.message);
      }
    }
  );

  // Lắng nghe sự kiện order.completed từ delivery-service
  consumeEvent(
    DEFAULT_EXCHANGE,
    'order_completed_queue',
    'order.completed',
    async (completedData) => {
      try {
        const orderId = completedData.orderId;
        console.log(`[${SERVICE_NAME}] 🎉 Nhận event order.completed cho đơn: ${orderId}`);
        if (mongoose.isValidObjectId(orderId)) {
          await Order.findOneAndUpdate(
            { _id: orderId, status: { $nin: ['DELIVERED', 'COMPLETED', 'CANCELLED'] } },
            { $set: { status: 'DELIVERED' } },
            { new: true }
          );
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi cập nhật completed:`, err.message);
      }
    }
  );

  // Lắng nghe sự kiện payment.failed
  consumeEvent(
    DEFAULT_EXCHANGE,
    'order_payment_failed_queue',
    'payment.failed',
    async (failedData) => {
      try {
        const orderId = failedData.orderId;
        console.log(`[${SERVICE_NAME}] ❌ Nhận event payment.failed cho đơn: ${orderId}`);
        if (mongoose.isValidObjectId(orderId)) {
          const updated = await Order.findOneAndUpdate(
            { _id: orderId, status: { $in: ['PENDING', 'CONFIRMED'] } },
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
                await creditUserCoins(updated.customerId, Number(updated.coinDiscount), 'PAYMENT_FAILED_REFUND', updated._id);
              }
            }
            emitOrderEvent('order.updated', updated);
          }
        }
      } catch (err) {
        console.error(`[${SERVICE_NAME}] ❌ Lỗi cập nhật đơn CANCELLED:`, err.message);
      }
    }
  );
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[${new Date().toISOString()}] ${SERVICE_NAME} đang chạy tại cổng ${PORT}`);
});
