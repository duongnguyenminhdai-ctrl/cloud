const express = require('express');
const router = express.Router();
const deliveryController = require('../controllers/deliveryController');
const { verifyDriverOrInternal } = require('../middlewares/authMiddleware');

// 1. Tiến trình giao hàng theo order_id (Khách hàng theo dõi realtime)
router.get(['/track/:order_id', '/deliveries/track/:order_id'], deliveryController.trackDelivery);
router.get(['/order/:orderId', '/deliveries/order/:orderId'], deliveryController.getDeliveryByOrderId);

// 2. Khung API RESTful cho Tài xế (Driver API Endpoints - Yêu cầu quyền DRIVER / ADMIN)
router.patch(['/:id/accept', '/deliveries/:id/accept'], verifyDriverOrInternal, deliveryController.acceptDelivery);
router.patch(['/:id/pick-up', '/deliveries/:id/pick-up'], verifyDriverOrInternal, deliveryController.pickUpDelivery);
router.patch(['/:id/complete', '/deliveries/:id/complete'], verifyDriverOrInternal, deliveryController.completeDelivery);
router.patch(['/:id/location', '/deliveries/:id/location'], verifyDriverOrInternal, deliveryController.updateLocation);

// 3. Tính phí giao hàng linh hoạt (Dynamic Surge Pricing theo giờ & thời tiết)
router.get(['/shipping-fee', '/deliveries/shipping-fee'], deliveryController.getShippingFee);
router.post(['/shipping-fee', '/deliveries/shipping-fee'], deliveryController.getShippingFee);

// 4. Quản lý danh sách & Cập nhật trạng thái (Yêu cầu quyền DRIVER / ADMIN)
router.get(['/', '/deliveries'], verifyDriverOrInternal, deliveryController.getAllDeliveries);
router.put(['/order/:orderId/status', '/deliveries/order/:orderId/status'], verifyDriverOrInternal, deliveryController.updateDeliveryStatus);

module.exports = router;
