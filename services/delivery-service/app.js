const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });

const deliveryRoutes = require('./src/routes/deliveryRoutes');
const { sanitizeNoSql, securityHeaders } = require('./src/middlewares/securityMiddleware');

const app = express();
app.set('trust proxy', 1);
const SERVICE_NAME = 'delivery-service';

// Middleware
app.use(cors());
app.use(securityHeaders);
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

// API Endpoints: Điều phối & Theo dõi đơn giao hàng
app.use('/api/v1/deliveries', deliveryRoutes);
app.use('/api/deliveries', deliveryRoutes);
app.use('/deliveries', deliveryRoutes);

app.get('/', (req, res) => {
  res.status(200).json({ status: "Delivery service root ok", service: SERVICE_NAME });
});

module.exports = app;

