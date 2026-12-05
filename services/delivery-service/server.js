const app = require('./app');
const connectDB = require('./src/config/db');
const { connectRabbitMQ } = require('./src/rabbitmq');
const { registerDeliveryEventConsumers } = require('./src/workers/deliveryWorker');

const PORT = process.env.PORT || 3004;
const SERVICE_NAME = 'delivery-service';

// 1. Kết nối MongoDB Atlas (delivery_db)
connectDB();

// 2. Khởi tạo RabbitMQ và Worker tự động điều phối giao hàng (chống tạo đúp vận đơn)
connectRabbitMQ().then(() => {
  console.log(`[${SERVICE_NAME}] 🛵 Worker đang lắng nghe các sự kiện điều phối giao hàng...`);
  return registerDeliveryEventConsumers();
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[${new Date().toISOString()}] ${SERVICE_NAME} đang chạy tại cổng ${PORT}`);
});
