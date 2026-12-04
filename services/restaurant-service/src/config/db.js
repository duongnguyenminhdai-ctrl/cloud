const mongoose = require('mongoose');
const path = require('path');
const dns = require('dns');

try {
  dns.setServers(['8.8.8.8', '1.1.1.1']);
} catch {}

require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
require('dotenv').config({ path: path.resolve(__dirname, '../../../../.env') });

const SERVICE_NAME = 'restaurant-service';

mongoose.connection.on('connected', () => {
  console.log(`[${SERVICE_NAME}] ✅ Đã kết nối thành công tới MongoDB (Database: ${mongoose.connection.name})`);
});

mongoose.connection.on('error', (err) => {
  console.error(`[${SERVICE_NAME}] ❌ Lỗi kết nối MongoDB: ${err.message}`);
});

const connectDB = async () => {
  const mongoUri =
    process.env.MONGO_URI_RESTAURANT ||
    process.env.MONGO_URI ||
    'mongodb://127.0.0.1:27017/restaurant_db';

  try {
    await mongoose.connect(mongoUri);
  } catch (error) {
    console.error(`[${SERVICE_NAME}] ❌ Khởi tạo kết nối MongoDB thất bại: ${error.message}`);
  }
};

module.exports = connectDB;
