const express = require('express');
const router = express.Router();
const voucherController = require('../controllers/voucherController');
const { verifyToken, requireAdmin } = require('../middlewares/authMiddleware');

// 1. Áp dụng mã giảm giá (POST /api/v1/vouchers/apply)
router.post(['/apply', '/vouchers/apply'], voucherController.applyVoucher);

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
router.get(['/', '/vouchers'], (req, res, next) => {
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

