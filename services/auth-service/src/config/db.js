const mongoose = require('mongoose');
const path = require('path');
const dns = require('dns');

try {
  dns.setServers(['8.8.8.8', '1.1.1.1']);
} catch {}

require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
require('dotenv').config({ path: path.resolve(__dirname, '../../../../.env') });

const SERVICE_NAME = 'auth-service';

const connectDB = async () => {
  const mongoUri =
    process.env.MONGO_URI_AUTH ||
    process.env.MONGO_URI ||
    'mongodb://127.0.0.1:27017/auth_db';

  try {
    const conn = await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 15000,
      socketTimeoutMS: 45000
    });
    console.log(`[${SERVICE_NAME}] ✅ Đã kết nối thành công tới MongoDB (Database: ${conn.connection.name})`);
    return conn;
  } catch (error) {
    console.error(`[${SERVICE_NAME}] ❌ Lỗi kết nối MongoDB: ${error.message}`);
    const retryTimer = setTimeout(connectDB, 5000);
    if (retryTimer && typeof retryTimer.unref === 'function') retryTimer.unref();
    return null;
  }
};

module.exports = connectDB;
