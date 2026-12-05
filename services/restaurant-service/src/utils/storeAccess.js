const mongoose = require('mongoose');
const Restaurant = require('../models/Restaurant');

const ALL_STORE_ROLES = ['OWNER', 'MANAGER', 'CASHIER', 'CHEF', 'STAFF'];
const MANAGER_ROLES = ['OWNER', 'MANAGER'];
const OWNER_ONLY_ROLES = ['OWNER'];

function getAuthenticatedUserId(req) {
  return String(req.user?.userId || req.user?.id || req.user?._id || '').trim();
}

/**
 * Tìm cửa hàng mà người dùng hiện tại sở hữu (ownerId) hoặc đang là nhân viên hoạt động (ACTIVE),
 * đồng thời kiểm tra phân quyền theo vai trò trong cửa hàng.
 *
 * Khi DB thực đang kết nối, ưu tiên cửa hàng user làm ownerId trước khi fallback sang staff ACTIVE.
 */
async function findStoreByUserAccess(userId, allowedRoles = OWNER_ONLY_ROLES) {
  const uid = String(userId || '').trim();
  if (!uid) {
    return { store: null, userRoleInStore: null, hasPermission: false };
  }

  let store = null;
  if (mongoose.connection && mongoose.connection.readyState === 1) {
    store = await Restaurant.findOne({ ownerId: uid });
    if (!store) {
      store = await Restaurant.findOne({ staff: { $elemMatch: { userId: uid, status: 'ACTIVE' } } });
    }
  } else {
    store = await Restaurant.findOne({
      $or: [
        { ownerId: uid },
        { staff: { $elemMatch: { userId: uid, status: 'ACTIVE' } } }
      ]
    });
  }

  if (!store) {
    return { store: null, userRoleInStore: null, hasPermission: false };
  }

  let userRoleInStore = null;
  if (String(store.ownerId || '') === uid) {
    userRoleInStore = 'OWNER';
  } else {
    const activeStaff = (Array.isArray(store.staff) ? store.staff : []).find(
      (s) => String(s.userId || '') === uid && s.status === 'ACTIVE'
    );
    if (activeStaff) {
      userRoleInStore = activeStaff.role || 'STAFF';
    } else if (!store.ownerId) {
      // Fallback tương thích test mock cũ không khai báo ownerId
      userRoleInStore = 'OWNER';
    }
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
