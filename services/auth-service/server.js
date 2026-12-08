const app = require('./app');
const connectDB = require('./db');

const PORT = process.env.PORT || 3005;
const SERVICE_NAME = 'auth-service';

// Kết nối tới MongoDB Atlas (auth_db)
connectDB().then(() => {
  const { seedAdminDefault, purgeExpiredDeletedUsers } = require('./src/controllers/authController');
  seedAdminDefault();
  if (typeof purgeExpiredDeletedUsers === 'function') {
    purgeExpiredDeletedUsers().catch(() => {});
    const purgeTimer = setInterval(() => {
      purgeExpiredDeletedUsers().catch(() => {});
    }, 6 * 60 * 60 * 1000);
    if (typeof purgeTimer.unref === 'function') purgeTimer.unref();
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[${new Date().toISOString()}] ${SERVICE_NAME} đang chạy tại cổng ${PORT}`);
});
