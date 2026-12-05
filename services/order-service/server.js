const app = require('./app');
const connectDB = require('./src/config/db');
const { connectRabbitMQ } = require('./src/rabbitmq');
const { expireStalePendingOrders } = require('./src/controllers/orderController');
const { registerOrderEventConsumers } = require('./src/workers/orderEventWorker');

const PORT = process.env.PORT || 3002;
const SERVICE_NAME = 'order-service';

// 1. Kết nối MongoDB Atlas (order_db) & chạy worker dọn đơn VNPay quá hạn 15 phút
connectDB().then(async () => {
  try {
    await expireStalePendingOrders();
  } catch (err) {
    console.warn('[order-service] Lỗi khởi động kiểm tra đơn VNPay quá hạn:', err.message);
  }

  const expireTimer = setInterval(() => {
    expireStalePendingOrders().catch(() => {});
  }, 5 * 60 * 1000);
  if (expireTimer && typeof expireTimer.unref === 'function') {
    expireTimer.unref();
  }
});

// 2. Kết nối RabbitMQ và khởi tạo 7 consumers điều phối vòng đời đơn hàng (có State Machine Guard & SSE)
connectRabbitMQ().then(() => {
  return registerOrderEventConsumers();
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[${new Date().toISOString()}] ${SERVICE_NAME} đang chạy tại cổng ${PORT}`);
});
