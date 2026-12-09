const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const orderRoutes = require('./src/routes/orderRoutes');
const { sanitizeNoSql, securityHeaders } = require('./src/middlewares/securityMiddleware');
const { correlationMiddleware } = require('./src/utils/correlation');

const app = express();
app.set('trust proxy', 1);
const SERVICE_NAME = 'order-service';

// Security Headers, CORS & Distributed Tracing
app.use(securityHeaders);
app.use(cors({ exposedHeaders: ['X-Correlation-Id'] }));
app.use(correlationMiddleware(SERVICE_NAME));
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use(sanitizeNoSql);

// Health Check Endpoint
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'UP',
    service: SERVICE_NAME
  });
});

// API Endpoints: Quản lý Đơn hàng
app.use('/api/v1/orders', orderRoutes);
app.use('/api/orders', orderRoutes);
app.use('/orders', orderRoutes);

app.get('/', (req, res) => {
  res.status(200).json({ status: "Order service root ok", service: SERVICE_NAME });
});

app.use((err, req, res, next) => {
  if (!err) return next();
  if (err.type === 'entity.too.large' || err.status === 413) {
    return res.status(413).json({
      success: false,
      message: 'Dữ liệu đơn hàng vượt quá kích thước cho phép. Vui lòng thử lại.'
    });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      success: false,
      message: 'Dữ liệu gửi lên không đúng định dạng JSON.'
    });
  }
  return res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Lỗi máy chủ Order Service.'
  });
});

module.exports = app;

