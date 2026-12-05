const express = require('express');
const router = express.Router();
const voucherController = require('../controllers/voucherController');
const { verifyToken, requireAdmin, optionalAuth, verifyInternalOrAdmin } = require('../middlewares/authMiddleware');

const safeOptionalAuth = optionalAuth || ((_req, _res, next) => next());
const safeInternalOrAdmin =
  verifyInternalOrAdmin || ((req, res, next) => verifyToken(req, res, () => requireAdmin(req, res, next)));

// 1. Xem trước mã giảm giá không làm mất lượt (POST /api/v1/vouchers/preview)
router.post(['/preview', '/vouchers/preview'], safeOptionalAuth, voucherController.previewVoucher);

// 1.05 Áp dụng mã giảm giá trực tiếp (POST /api/v1/vouchers/apply)
router.post(['/apply', '/vouchers/apply'], safeOptionalAuth, voucherController.applyVoucher);

// 1.06 API Nội bộ chốt & hoàn trả lượt Voucher từ Order Service (x-internal-secret)
router.post(['/internal/redeem', '/vouchers/internal/redeem'], safeInternalOrAdmin, voucherController.internalRedeemVoucher);
router.post(['/internal/release', '/vouchers/internal/release'], safeInternalOrAdmin, voucherController.internalReleaseVoucher);

// 1.1 Lấy danh sách Voucher Banner Popup trang chủ (GET /api/v1/vouchers/banners)
router.get(['/banners', '/vouchers/banners'], voucherController.getBannerVouchers);

// 2. Admin Voucher Management Routes (bắt buộc xác thực quyền ADMIN)
router.get(['/admin', '/admin/list'], verifyToken, requireAdmin, voucherController.adminGetVouchers);
router.post(['/admin', '/admin/create'], verifyToken, requireAdmin, voucherController.adminCreateVoucher);
router.put('/admin/:id', verifyToken, requireAdmin, voucherController.adminUpdateVoucher);
router.patch('/admin/:id/toggle', verifyToken, requireAdmin, voucherController.adminToggleVoucher);
router.put('/admin/:id/toggle', verifyToken, requireAdmin, voucherController.adminToggleVoucher);
router.delete('/admin/:id', verifyToken, requireAdmin, voucherController.adminDeleteVoucher);

// 3. Xử lý linh hoạt khi router được mount tại /api/v1/admin/vouchers hoặc /vouchers
router.get(['/', '/vouchers'], safeOptionalAuth, (req, res, next) => {
  if (req.baseUrl && req.baseUrl.includes('admin')) {
    return verifyToken(req, res, () => requireAdmin(req, res, () => voucherController.adminGetVouchers(req, res, next)));
  }
  return voucherController.getVouchers(req, res, next);
});

router.post(['/', '/vouchers'], verifyToken, (req, res, next) => {
  if (req.baseUrl && req.baseUrl.includes('admin')) {
    return requireAdmin(req, res, () => voucherController.adminCreateVoucher(req, res, next));
  }
  return voucherController.createVoucher(req, res, next);
});

router.put('/:id', verifyToken, requireAdmin, voucherController.adminUpdateVoucher);
router.patch('/:id/toggle', verifyToken, requireAdmin, voucherController.adminToggleVoucher);
router.put('/:id/toggle', verifyToken, requireAdmin, voucherController.adminToggleVoucher);
router.delete('/:id', verifyToken, requireAdmin, voucherController.adminDeleteVoucher);

module.exports = router;

