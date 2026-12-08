const express = require('express');
const router = express.Router();
const voucherController = require('../controllers/voucherController');
const { verifyToken, optionalAuth, requireAdmin, verifyInternalService } = require('../middlewares/authMiddleware');

// 0. Xem trước mã giảm giá không trừ lượt (POST /api/v1/vouchers/preview)
router.post(['/preview', '/vouchers/preview'], optionalAuth, voucherController.previewVoucher);

// 1. Áp dụng mã giảm giá (POST /api/v1/vouchers/apply)
router.post(['/apply', '/vouchers/apply'], optionalAuth, voucherController.applyVoucher);

// 1.05 API nội bộ trừ & hoàn trả lượt Voucher khi chốt/hủy đơn (x-internal-service-key)
router.post(['/internal/redeem', '/vouchers/internal/redeem'], verifyInternalService, voucherController.internalRedeemVoucher);
router.post(['/internal/release', '/vouchers/internal/release'], verifyInternalService, voucherController.internalReleaseVoucher);

// 1.1 Lấy danh sách Voucher Banner Popup trang chủ (GET /api/v1/vouchers/banners)
router.get(['/banners', '/vouchers/banners'], voucherController.getBannerVouchers);

// 2. Admin Voucher Management Routes (khi router được gọi qua tiền tố /vouchers)
router.get(['/admin', '/admin/list'], verifyToken, requireAdmin, voucherController.adminGetVouchers);
router.post(['/admin', '/admin/create'], verifyToken, requireAdmin, voucherController.adminCreateVoucher);
router.put('/admin/:id', verifyToken, requireAdmin, voucherController.adminUpdateVoucher);
router.patch('/admin/:id/toggle', verifyToken, requireAdmin, voucherController.adminToggleVoucher);
router.put('/admin/:id/toggle', verifyToken, requireAdmin, voucherController.adminToggleVoucher);
router.delete('/admin/:id', verifyToken, requireAdmin, voucherController.adminDeleteVoucher);

// 3. Xử lý linh hoạt khi router được mount tại /api/v1/admin/vouchers hoặc /vouchers
router.get(['/', '/vouchers'], optionalAuth, (req, res, next) => {
  if (req.baseUrl && req.baseUrl.includes('admin')) {
    return verifyToken(req, res, () => requireAdmin(req, res, () => voucherController.adminGetVouchers(req, res, next)));
  }
  return voucherController.getVouchers(req, res, next);
});

router.post(['/', '/vouchers'], verifyToken, requireAdmin, (req, res, next) => {
  if (req.baseUrl && req.baseUrl.includes('admin')) {
    return voucherController.adminCreateVoucher(req, res, next);
  }
  return voucherController.createVoucher(req, res, next);
});

router.put('/:id', verifyToken, requireAdmin, voucherController.adminUpdateVoucher);
router.patch('/:id/toggle', verifyToken, requireAdmin, voucherController.adminToggleVoucher);
router.put('/:id/toggle', verifyToken, requireAdmin, voucherController.adminToggleVoucher);
router.delete('/:id', verifyToken, requireAdmin, voucherController.adminDeleteVoucher);

module.exports = router;

