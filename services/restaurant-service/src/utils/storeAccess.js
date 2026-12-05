const Restaurant = require('../models/Restaurant');

const OWNER_ONLY_ROLES = ['OWNER'];
const ALL_STORE_ROLES = OWNER_ONLY_ROLES;
const MANAGER_ROLES = OWNER_ONLY_ROLES;

function getAuthenticatedUserId(req) {
  return String(req.user?.userId || req.user?.id || req.user?._id || '').trim();
}

/**
 * Tìm cửa hàng mà người dùng hiện tại sở hữu (ownerId) — Chỉ quản lý theo role Chủ quán (OWNER).
 */
async function findStoreByUserAccess(userId, allowedRoles = OWNER_ONLY_ROLES) {
  const uid = String(userId || '').trim();
  if (!uid) {
    return { store: null, userRoleInStore: null, hasPermission: false };
  }

  const store = await Restaurant.findOne({ ownerId: uid });
  if (!store) {
    return { store: null, userRoleInStore: null, hasPermission: false };
  }

  let userRoleInStore = null;
  if (String(store.ownerId || '') === uid || !store.ownerId) {
    userRoleInStore = 'OWNER';
  }

  const hasPermission = Boolean(userRoleInStore && allowedRoles.includes(userRoleInStore));
  return { store, userRoleInStore, hasPermission };
}

/**
 * Helper Express trả về 404/403 chuẩn hóa khi truy cập endpoint quản trị cửa hàng.
 * Trả về `null` nếu đã gửi HTTP response lỗi.
 */
async function requireStoreAccess(req, res, allowedRoles = OWNER_ONLY_ROLES) {
  const userId = getAuthenticatedUserId(req);
  const { store, userRoleInStore, hasPermission } = await findStoreByUserAccess(userId, allowedRoles);
  if (!store) {
    res.status(404).json({ success: false, message: 'Không tìm thấy cửa hàng của bạn.' });
    return null;
  }
  if (!hasPermission) {
    res.status(403).json({
      success: false,
      message: `Tài khoản với vai trò [${userRoleInStore}] không có quyền thực hiện thao tác này.`
    });
    return null;
  }
  return { store, userId, userRoleInStore };
}

module.exports = {
  ALL_STORE_ROLES,
  MANAGER_ROLES,
  OWNER_ONLY_ROLES,
  getAuthenticatedUserId,
  findStoreByUserAccess,
  requireStoreAccess
};
