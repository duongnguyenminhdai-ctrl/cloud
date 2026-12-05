const express = require('express');
const router = express.Router();
const paymentController = require('../controllers/paymentController');
const { verifyToken, requireAdmin } = require('../middlewares/authMiddleware');

// Health check công khai (hỗ trợ làm ấm Render container qua Gateway /api/v1/payments/health)
router.get(['/health', '/payments/health', '/api/payments/health', '/api/v1/payments/health'], (req, res) => {
  res.status(200).json({ status: 'UP', service: 'payment-service' });
});

// 1. Tạo link thanh toán VNPay Sandbox (Bắt buộc đăng nhập)
router.post(
  ['/create-vnpay-url', '/payments/create-vnpay-url', '/api/payments/create-vnpay-url', '/api/v1/payments/create-vnpay-url'],
  verifyToken,
  paymentController.createVNPayPaymentUrl
);

// 2. Nhận kết quả điều hướng (Redirect Return URL) từ VNPay (Public callback xác thực qua HMAC-SHA512)
router.get(
  ['/vnpay-return', '/payments/vnpay-return', '/api/payments/vnpay-return', '/api/v1/payments/vnpay-return'],
  paymentController.vnpayReturn
);

// 3. Tra cứu lịch sử thanh toán toàn hệ thống (Admin Only + Phân trang)
router.get(['/', '/payments', '/api/payments', '/api/v1/payments'], verifyToken, requireAdmin, paymentController.getAllPayments);

// 4. Tra cứu thanh toán theo orderId (Yêu cầu đăng nhập + sở hữu/Admin)
router.get(
  ['/order/:orderId', '/payments/order/:orderId', '/api/payments/order/:orderId', '/api/v1/payments/order/:orderId'],
  verifyToken,
  paymentController.getPaymentByOrderId
);

module.exports = router;
