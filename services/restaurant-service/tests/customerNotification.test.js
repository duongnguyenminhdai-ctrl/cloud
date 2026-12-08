const request = require('supertest');

jest.mock('../src/config/redis', () => ({
  client: { isOpen: true, exists: jest.fn().mockResolvedValue(true) },
  getCache: jest.fn(),
  setCache: jest.fn(),
  deleteCache: jest.fn(),
  invalidateRestaurantCache: jest.fn(),
  decrQuota: jest.fn(),
  incrQuota: jest.fn(),
  setQuota: jest.fn(),
  TTL: 3600
}));

jest.mock('../src/models/Restaurant');
jest.mock('../src/models/Voucher');
jest.mock('../src/models/Review');
jest.mock('../src/models/CustomerNotification');
jest.mock('../src/rabbitmq', () => ({
  connectRabbitMQ: jest.fn().mockResolvedValue({}),
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn().mockResolvedValue({})
}));

// Mock verifyToken middleware
jest.mock('../src/middlewares/authMiddleware', () => ({
  verifyToken: (req, res, next) => {
    req.user = { userId: 'user_123', name: 'Nguyễn Văn Test', role: 'USER' };
    next();
  },
  optionalAuth: (req, res, next) => next(),
  requireAdmin: (req, res, next) => next(),
  verifyInternalService: (req, res, next) => next()
}));

const CustomerNotification = require('../src/models/CustomerNotification');
const app = require('../app');

describe('Customer Notification Service - Unit Tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('GET /api/v1/notifications/my-notifications: Lấy danh sách thông báo chuông còn hiệu lực', async () => {
    const mockNotifications = [
      {
        _id: 'notif_001',
        userId: 'user_123',
        orderId: 'ord_999',
        storeName: 'Cơm Tấm Sài Gòn',
        title: 'Đơn hàng đã giao thành công!',
        content: 'Đánh giá nhận 1.000 Xu',
        rewardCoins: 1000,
        isRead: false,
        isCompleted: false,
        expiresAt: new Date(Date.now() + 6 * 24 * 60 * 60 * 1000)
      }
    ];

    CustomerNotification.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        limit: jest.fn().mockResolvedValue(mockNotifications)
      })
    });
    CustomerNotification.countDocuments.mockResolvedValue(1);

    const res = await request(app).get('/api/v1/notifications/my-notifications');

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.count).toBe(1);
    expect(res.body.unreadCount).toBe(1);
    expect(res.body.data[0].orderId).toBe('ord_999');
  });

  it('PUT /api/v1/notifications/read-all: Đánh dấu tất cả thông báo là đã đọc', async () => {
    CustomerNotification.updateMany.mockResolvedValue({ modifiedCount: 2 });

    const res = await request(app).put('/api/v1/notifications/read-all');

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(CustomerNotification.updateMany).toHaveBeenCalled();
  });

  it('POST /api/v1/notifications/internal/system: Tạo thông báo hệ thống Google đăng nhập lần đầu và chống gửi trùng theo dedupeKey', async () => {
    CustomerNotification.findOne.mockResolvedValueOnce(null);
    CustomerNotification.create.mockResolvedValueOnce({
      _id: 'notif_sys_google_1',
      userId: 'google_user_1',
      type: 'SYSTEM',
      title: 'Thiết lập mật khẩu đăng nhập',
      content: 'Bạn có thể thiết lập mật khẩu và đăng nhập bằng email và mật khẩu thay vì Google',
      actionUrl: '/profile?tab=password',
      actionLabel: 'Thiết lập mật khẩu',
      dedupeKey: 'google_first_login_password_prompt:google_user_1',
      isRead: false
    });

    const firstRes = await request(app)
      .post('/api/v1/notifications/internal/system')
      .send({
        userId: 'google_user_1',
        title: 'Thiết lập mật khẩu đăng nhập',
        content: 'Bạn có thể thiết lập mật khẩu và đăng nhập bằng email và mật khẩu thay vì Google',
        actionUrl: '/profile?tab=password',
        actionLabel: 'Thiết lập mật khẩu',
        dedupeKey: 'google_first_login_password_prompt:google_user_1'
      });

    expect(firstRes.statusCode).toBe(201);
    expect(firstRes.body.success).toBe(true);
    expect(firstRes.body.deduplicated).toBe(false);
    expect(CustomerNotification.create).toHaveBeenCalledTimes(1);

    // Lần thứ 2 cùng dedupeKey -> trả 200 deduplicated=true và không tạo bản ghi thứ 2
    CustomerNotification.findOne.mockResolvedValueOnce({
      _id: 'notif_sys_google_1',
      userId: 'google_user_1',
      dedupeKey: 'google_first_login_password_prompt:google_user_1'
    });

    const secondRes = await request(app)
      .post('/api/v1/notifications/internal/system')
      .send({
        userId: 'google_user_1',
        title: 'Thiết lập mật khẩu đăng nhập',
        content: 'Bạn có thể thiết lập mật khẩu và đăng nhập bằng email và mật khẩu thay vì Google',
        dedupeKey: 'google_first_login_password_prompt:google_user_1'
      });

    expect(secondRes.statusCode).toBe(200);
    expect(secondRes.body.success).toBe(true);
    expect(secondRes.body.deduplicated).toBe(true);
    expect(CustomerNotification.create).toHaveBeenCalledTimes(1);
  });
});
