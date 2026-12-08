const express = require('express');
const router = express.Router();
const orderController = require('../controllers/orderController');
const groupOrderController = require('../controllers/groupOrderController');
const { verifyToken, optionalAuth, requireAdmin, verifyInternalService } = require('../middlewares/authMiddleware');

// Health check công khai (hỗ trợ làm ấm Render container qua Gateway /api/v1/orders/health)
router.get(['/health', '/orders/health'], (req, res) => {
  res.status(200).json({ status: 'UP', service: 'order-service' });
});

// Định tuyến SSE Stream (yêu cầu JWT xác thực)
router.get(['/stream', '/orders/stream'], verifyToken, orderController.streamOrders);

// Group Order Routes (hỗ trợ cả /group-order/* và /group/*, và cả prefix /orders/group-order/*)
router.post(['/group-order/create', '/group/create', '/orders/group-order/create', '/orders/group/create'], verifyToken, groupOrderController.createGroupRoom);
router.get(['/group-order/:roomCode/stream', '/group/:roomCode/stream', '/orders/group-order/:roomCode/stream', '/orders/group/:roomCode/stream'], verifyToken, groupOrderController.streamGroupRoom);
router.get(['/group-order/:roomCode', '/group/:roomCode', '/orders/group-order/:roomCode', '/orders/group/:roomCode'], optionalAuth, groupOrderController.getGroupRoom);
router.post(['/group-order/:roomCode/join', '/group/:roomCode/join', '/orders/group-order/:roomCode/join', '/orders/group/:roomCode/join'], verifyToken, groupOrderController.joinGroupRoom);
router.post(['/group-order/:roomCode/items', '/group/:roomCode/items', '/orders/group-order/:roomCode/items', '/orders/group/:roomCode/items'], verifyToken, groupOrderController.addGroupItem);
router.delete(['/group-order/:roomCode/items/:itemId', '/group/:roomCode/items/:itemId', '/orders/group-order/:roomCode/items/:itemId', '/orders/group/:roomCode/items/:itemId'], verifyToken, groupOrderController.removeGroupItem);
router.post(['/group-order/:roomCode/lock', '/group/:roomCode/lock', '/orders/group-order/:roomCode/lock', '/orders/group/:roomCode/lock'], verifyToken, groupOrderController.lockGroupRoom);
router.post(['/group-order/:roomCode/checkout', '/group/:roomCode/checkout', '/orders/group-order/:roomCode/checkout', '/orders/group/:roomCode/checkout'], verifyToken, groupOrderController.checkoutGroupRoom);

// Internal Service-to-Service Routes (Database-per-Service - Đặt TRƯỚC /:id)
router.get(['/internal/ready-queue', '/orders/internal/ready-queue'], verifyInternalService, orderController.internalGetReadyQueue);
router.get(['/internal/by-store/:restaurantId', '/orders/internal/by-store/:restaurantId'], verifyInternalService, orderController.internalGetOrdersByStore);
router.patch(['/internal/:id/sync-delivery-status', '/orders/internal/:id/sync-delivery-status'], verifyInternalService, orderController.internalSyncDeliveryStatus);
router.patch(['/internal/:id/sync-payment-status', '/orders/internal/:id/sync-payment-status'], verifyInternalService, orderController.internalSyncPaymentStatus);
router.get(['/internal/:id', '/orders/internal/:id'], verifyInternalService, orderController.internalGetOrderById);

// Order Management Routes
router.get(
  ['/restaurant/:restaurantId/revenue-stats', '/orders/restaurant/:restaurantId/revenue-stats'],
  verifyToken,
  orderController.getRestaurantRevenueStats
);
router.post(['/', '/orders'], verifyToken, orderController.createOrder);
router.get(['/', '/orders'], verifyToken, orderController.getAllOrders);
router.post(['/cleanup-stale', '/orders/cleanup-stale'], verifyToken, requireAdmin, orderController.cleanupStaleOrders);
router.put(['/:id/status', '/orders/:id/status'], verifyToken, orderController.updateOrderStatus);
router.put(['/:id/modify', '/orders/:id/modify'], verifyToken, orderController.modifyOrderItems);
router.get(['/:id', '/orders/:id'], verifyToken, orderController.getOrderById);

module.exports = router;
