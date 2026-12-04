const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');
const { verifyToken, verifyTokenOrInternal, requireAdmin } = require('../middlewares/authMiddleware');

// 1. Tạo link thanh toán VNPay Sandbox (Yêu cầu đăng nhập)
router.post(
  ['/create-vnpay-url', '/payments/create-vnpay-url', '/api/payments/create-vnpay-url', '/api/v1/payments/create-vnpay-url'],
  verifyToken,
  paymentController.createVNPayPaymentUrl
);

// 2. Nhận kết quả điều hướng (Redirect Return URL) từ VNPay (Xác thực bằng HMAC-SHA512)
router.get(
  ['/vnpay-return', '/payments/vnpay-return', '/api/payments/vnpay-return', '/api/v1/payments/vnpay-return'],
  paymentController.vnpayReturn
);

// 3. Tra cứu toàn bộ lịch sử thanh toán (Chỉ dành cho ADMIN)
router.get(['/', '/payments', '/api/payments', '/api/v1/payments'], verifyToken, requireAdmin, paymentController.getAllPayments);

// 4. Tra cứu thanh toán theo orderId (Yêu cầu đăng nhập hoặc gọi nội bộ)
router.get(
  ['/order/:orderId', '/payments/order/:orderId', '/api/payments/order/:orderId', '/api/v1/payments/order/:orderId'],
  verifyTokenOrInternal,
  paymentController.getPaymentByOrderId
);

module.exports = router;
