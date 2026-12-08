const CustomerNotification = require('../models/CustomerNotification');
const { emitUserEvent } = require('../utils/realtimeHub');

/**
 * 1. GET /api/v1/notifications/my-notifications (hoặc /api/v1/customer-notifications)
 * Lấy danh sách thông báo chuông còn hiệu lực (chưa quá 7 ngày và chưa hoàn tất đánh giá)
 */
exports.getMyNotifications = async (req, res) => {
  try {
    const userId = req.user && (req.user.userId || req.user.id);
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Yêu cầu đăng nhập để xem thông báo' });
    }

    const now = new Date();
    // Chỉ lấy thông báo còn trong thời hạn 7 ngày và chưa hoàn thành đánh giá
    const filter = {
      userId: String(userId),
      expiresAt: { $gt: now },
      isCompleted: false
    };

    const notifications = await CustomerNotification.find(filter)
      .sort({ createdAt: -1 })
      .limit(30);

    const unreadCount = await CustomerNotification.countDocuments({
      ...filter,
      isRead: false
    });

    return res.status(200).json({
      success: true,
      count: notifications.length,
      unreadCount,
      data: notifications
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi tải danh sách thông báo: ' + error.message
    });
  }
};

/**
 * 2. PUT /api/v1/notifications/:id/read (hoặc /api/v1/notifications/read-all)
 * Đánh dấu thông báo đã đọc
 */
exports.markAsRead = async (req, res) => {
  try {
    const userId = req.user && (req.user.userId || req.user.id);
    const { id } = req.params;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Yêu cầu đăng nhập' });
    }

    if (id === 'all' || req.path.includes('read-all')) {
      await CustomerNotification.updateMany(
        { userId: String(userId), isRead: false },
        { $set: { isRead: true } }
      );
      return res.status(200).json({
        success: true,
        message: 'Đã đánh dấu đã đọc tất cả thông báo'
      });
    }

    const notif = await CustomerNotification.findOneAndUpdate(
      { _id: id, userId: String(userId) },
      { $set: { isRead: true } },
      { new: true }
    );

    if (!notif) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy thông báo' });
    }

    return res.status(200).json({
      success: true,
      message: 'Đã đánh dấu đã đọc thông báo',
      data: notif
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi cập nhật trạng thái thông báo: ' + error.message
    });
  }
};

/**
 * 3. DELETE /api/v1/notifications/:id
 * Xóa thông báo khỏi danh sách chuông của người dùng
 */
exports.deleteNotification = async (req, res) => {
  try {
    const userId = req.user && (req.user.userId || req.user.id);
    const { id } = req.params;

    if (!userId) {
      return res.status(401).json({ success: false, message: 'Yêu cầu đăng nhập' });
    }

    const deleted = await CustomerNotification.findOneAndDelete({
      _id: id,
      userId: String(userId)
    });

    if (!deleted) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy thông báo để xóa' });
    }

    return res.status(200).json({
      success: true,
      message: 'Đã xóa thông báo thành công'
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi xóa thông báo: ' + error.message
    });
  }
};

/**
 * 4. POST /api/v1/notifications/internal/system (Internal HTTP API giữa các microservices)
 * Tạo thông báo hệ thống tới chuông người dùng (hỗ trợ dedupeKey chống gửi trùng lặp) + bắn SSE realtime
 */
exports.internalCreateSystemNotification = async (req, res) => {
  try {
    const {
      userId,
      title,
      content,
      actionUrl = '',
      actionLabel = '',
      dedupeKey = '',
      expiresInDays = 30
    } = req.body || {};

    const cleanUserId = String(userId || '').trim();
    const cleanContent = String(content || '').trim();
    if (!cleanUserId || !cleanContent) {
      return res.status(400).json({
        success: false,
        message: 'Thiếu userId hoặc nội dung thông báo'
      });
    }

    const cleanDedupeKey = String(dedupeKey || '').trim();
    if (cleanDedupeKey) {
      const existing = await CustomerNotification.findOne({
        userId: cleanUserId,
        dedupeKey: cleanDedupeKey
      });
      if (existing) {
        return res.status(200).json({
          success: true,
          deduplicated: true,
          data: existing
        });
      }
    }

    const safeDays = Math.min(90, Math.max(1, Number(expiresInDays) || 30));
    const created = await CustomerNotification.create({
      userId: cleanUserId,
      orderId: '',
      storeId: null,
      storeName: 'FoodFast',
      type: 'SYSTEM',
      title: String(title || 'Thông báo từ FoodFast').trim(),
      content: cleanContent,
      actionUrl: String(actionUrl || '').trim(),
      actionLabel: String(actionLabel || '').trim(),
      dedupeKey: cleanDedupeKey,
      rewardCoins: 0,
      isRead: false,
      isCompleted: false,
      expiresAt: new Date(Date.now() + safeDays * 24 * 60 * 60 * 1000)
    });

    emitUserEvent(cleanUserId, 'notification.created', {
      notification: created
    });

    return res.status(201).json({
      success: true,
      deduplicated: false,
      data: created
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Lỗi tạo thông báo hệ thống: ' + error.message
    });
  }
};

