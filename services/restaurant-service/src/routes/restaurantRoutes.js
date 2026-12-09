const express = require('express');
const router = express.Router();
const restaurantController = require('../controllers/restaurantController');
const voucherController = require('../controllers/voucherController');
const recommendationController = require('../controllers/recommendationController');
const reviewController = require('../controllers/reviewController');
const uploadController = require('../controllers/uploadController');
const aiAssistantController = require('../controllers/aiAssistantController');
const withdrawalController = require('../controllers/withdrawalController');
const rouletteRoutes = require('./rouletteRoutes');
const { verifyToken, optionalAuth, requireAdmin, verifyInternalService } = require('../middlewares/authMiddleware');

// 0. Cloudinary Media Upload API (Bắt buộc đăng nhập)
router.post(
  ['/upload', '/stores/upload', '/restaurants/upload', '/api/v1/upload', '/api/v1/restaurants/upload'],
  verifyToken,
  uploadController.uploadImage
);

// -----------------------------------------------------------------------------
// 1. Cửa hàng của tôi (My Store & Onboarding)
// Chú ý: Các route tĩnh này PHẢI đặt trước các route có dynamic param /:id
// -----------------------------------------------------------------------------
router.get(
  ['/my-status', '/me/store-status', '/users/me/store-status', '/api/v1/users/me/store-status', '/stores/my-status', '/api/v1/stores/my-status'],
  verifyToken,
  restaurantController.getStoreStatus
);

router.post(
  ['/register', '/stores/register', '/api/v1/stores/register'],
  verifyToken,
  restaurantController.registerStore
);

router.get(
  ['/my-store', '/stores/my-store', '/api/v1/stores/my-store'],
  verifyToken,
  restaurantController.getMyStore
);

router.put(
  ['/my-store', '/stores/my-store', '/api/v1/stores/my-store'],
  verifyToken,
  restaurantController.updateMyStore
);

router.post(
  ['/my-store/menu', '/stores/my-store/menu', '/api/v1/stores/my-store/menu'],
  verifyToken,
  restaurantController.addMenuItem
);

router.put(
  ['/my-store/menu/:itemId', '/stores/my-store/menu/:itemId', '/api/v1/stores/my-store/menu/:itemId'],
  verifyToken,
  restaurantController.updateMenuItem
);

router.delete(
  ['/my-store/menu/:itemId', '/stores/my-store/menu/:itemId', '/api/v1/stores/my-store/menu/:itemId'],
  verifyToken,
  restaurantController.deleteMenuItem
);

// 1.1 Toggle nhanh Còn món / Hết món (Module 2)
router.put(
  ['/my-store/menu/:itemId/toggle-availability', '/stores/my-store/menu/:itemId/toggle-availability'],
  verifyToken,
  restaurantController.toggleMenuItemAvailability
);

// 1.2 Quản lý Trạng thái hoạt động, Chế độ Quán Bận & Lịch mở cửa (Module 3)
router.put(
  ['/my-store/operations', '/stores/my-store/operations'],
  verifyToken,
  restaurantController.updateStoreOperations
);

// 1.3 Quản lý Danh mục món & Thứ tự danh mục (Module 2)
router.put(
  ['/my-store/categories', '/stores/my-store/categories'],
  verifyToken,
  restaurantController.manageCategories
);

// 1.4 Quản lý Nhóm Topping & Tùy chọn độc lập của Quán (Module 2)
router.put(
  ['/my-store/toppings', '/stores/my-store/toppings'],
  verifyToken,
  restaurantController.manageToppingGroups
);

// 1.5 Quản lý Ví đối tác, Rút tiền thủ công & PIN bảo mật (Module 5)
router.post(
  ['/my-store/wallet', '/stores/my-store/wallet'],
  verifyToken,
  restaurantController.manageWallet
);
router.get(
  ['/my-store/wallet', '/stores/my-store/wallet'],
  verifyToken,
  restaurantController.manageWallet
);

// 1.7 Quản lý Voucher khuyến mãi riêng của Quán (Module 6 - Tự tạo & giảm trừ thuế Hộ KD)
router.get(
  ['/my-store/vouchers', '/stores/my-store/vouchers'],
  verifyToken,
  voucherController.merchantGetVouchers
);
router.post(
  ['/my-store/vouchers', '/stores/my-store/vouchers'],
  verifyToken,
  voucherController.merchantCreateVoucher
);
router.put(
  ['/my-store/vouchers/:voucherId', '/stores/my-store/vouchers/:voucherId'],
  verifyToken,
  voucherController.merchantUpdateVoucher
);
router.patch(
  ['/my-store/vouchers/:voucherId/toggle', '/stores/my-store/vouchers/:voucherId/toggle'],
  verifyToken,
  voucherController.merchantToggleVoucher
);
router.delete(
  ['/my-store/vouchers/:voucherId', '/stores/my-store/vouchers/:voucherId'],
  verifyToken,
  voucherController.merchantDeleteVoucher
);

// 1.8 Đồng bộ quyết toán đơn thật & doanh thu ví thật (Real Cash & Order Sync)
router.post(
  ['/my-store/sync-settlements', '/stores/my-store/sync-settlements'],
  verifyToken,
  restaurantController.syncMyStoreSettlements
);

// Nội bộ: Đồng bộ & Xóa nhà hàng / Tra cứu quán liên dịch vụ (Zero useDb)
router.delete(
  ['/internal/by-owner/:ownerId', '/stores/internal/by-owner/:ownerId', '/api/v1/stores/internal/by-owner/:ownerId'],
  verifyInternalService,
  restaurantController.internalDeleteStoresByOwner
);
router.post(
  ['/internal/suspend-by-owner/:ownerId', '/stores/internal/suspend-by-owner/:ownerId', '/api/v1/stores/internal/suspend-by-owner/:ownerId'],
  verifyInternalService,
  restaurantController.internalSuspendStoresByOwner
);
router.post(
  ['/internal/sync-owner/:ownerId', '/stores/internal/sync-owner/:ownerId', '/api/v1/stores/internal/sync-owner/:ownerId'],
  verifyInternalService,
  restaurantController.internalSyncOwnerDetails
);
router.get(
  ['/internal/owner-check', '/stores/internal/owner-check', '/api/v1/stores/internal/owner-check'],
  verifyInternalService,
  restaurantController.internalCheckStoreOwner
);
router.post(
  ['/internal/by-owners', '/stores/internal/by-owners', '/api/v1/stores/internal/by-owners'],
  verifyInternalService,
  restaurantController.internalGetStoresByOwners
);
router.get(
  ['/internal/:id', '/stores/internal/:id', '/api/v1/stores/internal/:id'],
  verifyInternalService,
  restaurantController.internalGetStoreById
);

// -----------------------------------------------------------------------------
// 2. Quản trị viên (Admin Store Management & Approval)
// -----------------------------------------------------------------------------
router.get(
  ['/admin/list', '/restaurants/admin/list', '/api/v1/restaurants/admin/list'],
  verifyToken,
  requireAdmin,
  restaurantController.adminGetRestaurants
);

router.put(
  ['/admin/:id/approve', '/restaurants/admin/:id/approve', '/api/v1/restaurants/admin/:id/approve'],
  verifyToken,
  requireAdmin,
  restaurantController.adminApproveRestaurant
);

router.put(
  ['/admin/:id/reject', '/restaurants/admin/:id/reject', '/api/v1/restaurants/admin/:id/reject'],
  verifyToken,
  requireAdmin,
  restaurantController.adminRejectRestaurant
);

// Khóa quán có thời hạn / Tạm ngưng hoạt động
router.put(
  ['/admin/:id/ban', '/restaurants/admin/:id/ban', '/api/v1/restaurants/admin/:id/ban'],
  verifyToken,
  requireAdmin,
  restaurantController.adminBanRestaurant
);

// Mở khóa quán / Bỏ cấm
router.put(
  ['/admin/:id/unban', '/restaurants/admin/:id/unban', '/api/v1/restaurants/admin/:id/unban'],
  verifyToken,
  requireAdmin,
  restaurantController.adminUnbanRestaurant
);

// Gửi cảnh báo vi phạm tới chủ quán
router.post(
  ['/admin/:id/warn', '/restaurants/admin/:id/warn', '/api/v1/restaurants/admin/:id/warn'],
  verifyToken,
  requireAdmin,
  restaurantController.adminWarnRestaurant
);

// Tặng tiền / Cấp số dư Ví đối tác cho quán (Admin Wallet Grant)
router.post(
  ['/admin/:id/grant-wallet', '/restaurants/admin/:id/grant-wallet', '/api/v1/restaurants/admin/:id/grant-wallet'],
  verifyToken,
  requireAdmin,
  restaurantController.adminGrantWallet
);

// Chủ quán nhận danh sách thông báo & cảnh báo + Đánh dấu đã đọc + SSE Realtime
router.get(
  ['/my-store/stream', '/stores/my-store/stream', '/api/v1/stores/my-store/stream'],
  verifyToken,
  restaurantController.streamMyStore
);

router.get(
  ['/my-store/notifications', '/stores/my-store/notifications', '/api/v1/stores/my-store/notifications'],
  verifyToken,
  restaurantController.getStoreNotifications
);

router.put(
  ['/my-store/notifications/read', '/stores/my-store/notifications/read', '/api/v1/stores/my-store/notifications/read'],
  verifyToken,
  restaurantController.markStoreNotificationsRead
);

router.get(
  ['/admin/stream', '/restaurants/admin/stream', '/api/v1/restaurants/admin/stream'],
  verifyToken,
  requireAdmin,
  restaurantController.streamAdmin
);

router.get(
  ['/stream', '/restaurants/stream', '/api/v1/restaurants/stream'],
  optionalAuth,
  restaurantController.streamPublicStores
);

// Quản trị Yêu cầu rút tiền từ Chủ cửa hàng (Admin Withdrawal Requests)
router.get(
  ['/admin/withdrawals', '/restaurants/admin/withdrawals', '/api/v1/restaurants/admin/withdrawals'],
  verifyToken,
  requireAdmin,
  withdrawalController.adminGetWithdrawalRequests
);
router.post(
  ['/admin/withdrawals/bulk-delete', '/restaurants/admin/withdrawals/bulk-delete', '/api/v1/restaurants/admin/withdrawals/bulk-delete'],
  verifyToken,
  requireAdmin,
  withdrawalController.adminBulkDeleteWithdrawals
);
router.patch(
  ['/admin/withdrawals/:id/status', '/restaurants/admin/withdrawals/:id/status', '/api/v1/restaurants/admin/withdrawals/:id/status'],
  verifyToken,
  requireAdmin,
  withdrawalController.adminUpdateWithdrawalStatus
);
router.delete(
  ['/admin/withdrawals/:id', '/restaurants/admin/withdrawals/:id', '/api/v1/restaurants/admin/withdrawals/:id'],
  verifyToken,
  requireAdmin,
  withdrawalController.adminDeleteWithdrawalRequest
);

router.delete(
  ['/admin/:id', '/restaurants/admin/:id', '/api/v1/restaurants/admin/:id'],
  verifyToken,
  requireAdmin,
  restaurantController.adminDeleteRestaurant
);

// -----------------------------------------------------------------------------
// 3. Đề xuất quán ăn thông minh (Smart Recommendation & Redis Cache)
// Đặt TRƯỚC route dynamic /:id để không bị Express nuốt route
// -----------------------------------------------------------------------------
router.get(
  ['/recommended', '/stores/recommended', '/api/v1/stores/recommended', '/restaurants/recommended', '/api/v1/restaurants/recommended'],
  recommendationController.getRecommendedStores
);

// -----------------------------------------------------------------------------
// 4. Hệ thống Voucher (FoodFast Style & Concurrency Control với Redis)
// -----------------------------------------------------------------------------
router.get(
  ['/vouchers/banners', '/api/v1/vouchers/banners', '/banners'],
  voucherController.getBannerVouchers
);
router.post(
  ['/vouchers/apply', '/api/v1/vouchers/apply', '/apply'],
  optionalAuth,
  voucherController.applyVoucher
);
router.get(
  ['/vouchers', '/api/v1/vouchers'],
  voucherController.getVouchers
);
router.post(
  ['/vouchers', '/api/v1/vouchers'],
  verifyToken,
  requireAdmin,
  voucherController.createVoucher
);

// -----------------------------------------------------------------------------
// 5. Đánh giá quán ăn & Event-Driven Tặng Voucher qua RabbitMQ (Review System)
// -----------------------------------------------------------------------------
router.post(
  ['/reviews', '/api/v1/reviews'],
  verifyToken,
  reviewController.createReview
);
router.get(
  ['/reviews/store/:storeId', '/api/v1/reviews/store/:storeId'],
  reviewController.getStoreReviews
);
router.post(
  ['/reviews/:reviewId/like', '/api/v1/reviews/:reviewId/like'],
  verifyToken,
  reviewController.toggleLikeReview
);
router.post(
  ['/reviews/:reviewId/reply', '/api/v1/reviews/:reviewId/reply'],
  verifyToken,
  reviewController.replyReview
);

// -----------------------------------------------------------------------------
// 5.1 Vòng quay chọn món nhận ưu đãi (Decision Roulette - Milestone 1)
// Đặt TRƯỚC route dynamic /:id để không bị Express nuốt route
// -----------------------------------------------------------------------------
router.use('/roulette', rouletteRoutes);
router.use('/restaurants/roulette', rouletteRoutes);
router.use('/api/v1/restaurants/roulette', rouletteRoutes);
router.use('/api/restaurants/roulette', rouletteRoutes);

// -----------------------------------------------------------------------------
// 5.2 Trợ lý AI Gemini riêng cho FoodFast
// -----------------------------------------------------------------------------
router.get(
  ['/ai/context', '/restaurants/ai/context', '/api/v1/restaurants/ai/context', '/stores/ai/context', '/api/v1/stores/ai/context'],
  verifyInternalService,
  aiAssistantController.getAssistantContext
);
router.post(
  ['/ai/chat', '/restaurants/ai/chat', '/api/v1/restaurants/ai/chat', '/stores/ai/chat', '/api/v1/stores/ai/chat'],
  optionalAuth,
  aiAssistantController.chatWithAssistant
);

// -----------------------------------------------------------------------------
// 6. Khách hàng xem danh sách và chi tiết quán ăn (Public Endpoints)
// -----------------------------------------------------------------------------
router.get(['/favorites', '/restaurants/favorites', '/api/v1/restaurants/favorites'], verifyToken, restaurantController.getFavoriteRestaurants);
router.post(['/:id/like', '/restaurants/:id/like', '/api/v1/restaurants/:id/like'], verifyToken, restaurantController.toggleRestaurantLike);

router.get(['/', '/restaurants', '/api/restaurants', '/api/v1/restaurants'], restaurantController.getAllRestaurants);
router.get(['/:id', '/restaurants/:id', '/api/restaurants/:id', '/api/v1/restaurants/:id'], restaurantController.getRestaurantById);
router.post(['/', '/restaurants', '/api/restaurants', '/api/v1/restaurants'], verifyToken, requireAdmin, restaurantController.createRestaurant);
router.put(['/:id', '/restaurants/:id', '/api/restaurants/:id', '/api/v1/restaurants/:id'], verifyToken, requireAdmin, restaurantController.updateRestaurant);

module.exports = router;
