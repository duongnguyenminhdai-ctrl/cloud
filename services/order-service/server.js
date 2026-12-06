const app = require('./app');
const connectDB = require('./db');
const { connectRabbitMQ } = require('./src/rabbitmq');
const Order = require('./src/models/Order');
const { registerOrderEventConsumers } = require('./src/workers/orderEventWorker');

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
        console.log(`[${SERVICE_NAME}] 🧹 Khởi động: Đã tự động cập nhật ${result.modifiedCount} đơn hàng cũ sang DELIVERED`);
      }
    } catch (err) {
      console.warn(`[${SERVICE_NAME}] Lỗi khởi động dọn đơn cũ:`, err.message);
    }
  }
});

// 2. Kết nối RabbitMQ và khởi tạo consumer theo State Machine Worker
connectRabbitMQ().then(() => {
  registerOrderEventConsumers();
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[${new Date().toISOString()}] ${SERVICE_NAME} đang chạy tại cổng ${PORT}`);
});
