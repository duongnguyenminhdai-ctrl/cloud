const express = require('express');
const router = express.Router();
const deliveryController = require('../controllers/deliveryController');
const { verifyToken, requireAdmin, requireDriverOrAdmin } = require('../middlewares/authMiddleware');

// 0. Cấu hình chế độ Tài xế tự động mô phỏng giao hàng (Admin Only)
router.get(['/auto-simulation', '/deliveries/auto-simulation'], verifyToken, requireAdmin, deliveryController.getAutoSimulationStatus);
router.put(['/auto-simulation', '/deliveries/auto-simulation'], verifyToken, requireAdmin, deliveryController.toggleAutoSimulation);

// 1. Tiến trình giao hàng theo order_id (Yêu cầu đăng nhập + kiểm tra sở hữu đơn)
router.get(['/track/:order_id', '/deliveries/track/:order_id'], verifyToken, deliveryController.trackDelivery);
router.get(['/order/:orderId', '/deliveries/order/:orderId'], verifyToken, deliveryController.getDeliveryByOrderId);

// 2. Khung API RESTful cho Tài xế (Chỉ DRIVER hoặc ADMIN)
router.patch(['/:id/accept', '/deliveries/:id/accept'], verifyToken, requireDriverOrAdmin, deliveryController.acceptDelivery);
router.patch(['/:id/pick-up', '/deliveries/:id/pick-up'], verifyToken, requireDriverOrAdmin, deliveryController.pickUpDelivery);
router.patch(['/:id/complete', '/deliveries/:id/complete'], verifyToken, requireDriverOrAdmin, deliveryController.completeDelivery);
router.patch(['/:id/location', '/deliveries/:id/location'], verifyToken, requireDriverOrAdmin, deliveryController.updateLocation);
router.post(['/:id/simulate', '/deliveries/:id/simulate'], verifyToken, requireDriverOrAdmin, deliveryController.simulateDelivery);

// 3. Tính phí giao hàng linh hoạt (Public preview cước giao hàng)
router.get(['/shipping-fee', '/deliveries/shipping-fee'], deliveryController.getShippingFee);
router.post(['/shipping-fee', '/deliveries/shipping-fee'], deliveryController.getShippingFee);

// 4. Quản lý danh sách (Admin Only), Xóa vận đơn kẹt (Admin Only) & Cập nhật cũ (DRIVER/ADMIN)
router.get(['/', '/deliveries'], verifyToken, requireAdmin, deliveryController.getAllDeliveries);
router.delete(['/:id', '/deliveries/:id'], verifyToken, requireAdmin, deliveryController.deleteDelivery);
router.put(['/order/:orderId/status', '/deliveries/order/:orderId/status'], verifyToken, requireDriverOrAdmin, deliveryController.updateDeliveryStatus);

module.exports = router;
