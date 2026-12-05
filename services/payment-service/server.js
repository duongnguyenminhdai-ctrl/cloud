const app = require('./app');
const connectDB = require('./src/config/db');
const { connectRabbitMQ } = require('./src/rabbitmq');
const { registerPaymentEventConsumers } = require('./src/workers/paymentEventWorker');

const PORT = process.env.PORT || 3003;
const SERVICE_NAME = 'payment-service';

// 1. Kết nối MongoDB Atlas (payment_db)
connectDB();

// 2. Khởi tạo RabbitMQ và Worker xử lý sự kiện thanh toán an toàn
connectRabbitMQ().then(() => {
  console.log(`[${SERVICE_NAME}] 🎧 Worker đang lắng nghe sự kiện order.created...`);
  return registerPaymentEventConsumers();
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[${new Date().toISOString()}] ${SERVICE_NAME} đang chạy tại cổng ${PORT}`);
});
