const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const paymentRoutes = require('./src/routes/paymentRoutes');
const { sanitizeNoSql, securityHeaders } = require('./src/middlewares/securityMiddleware');
const { correlationMiddleware } = require('./src/utils/correlation');

const app = express();
app.set('trust proxy', 1);
const SERVICE_NAME = 'payment-service';

// Middleware
app.use(cors({ exposedHeaders: ['X-Correlation-Id'] }));
app.use(securityHeaders);
app.use(correlationMiddleware(SERVICE_NAME));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(sanitizeNoSql);

// Health Check Endpoint
app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'UP',
    service: SERVICE_NAME
  });
});

// API Endpoints: Lịch sử & Chi tiết Giao dịch
app.use('/api/v1/payments', paymentRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/payments', paymentRoutes);

app.get('/', (req, res) => {
  res.status(200).json({ status: "Payment service root ok", service: SERVICE_NAME });
});

module.exports = app;

