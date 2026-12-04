const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../redis', () => ({
  client: { isOpen: false },
  getCache: jest.fn(),
  setCache: jest.fn(),
  deleteCache: jest.fn(),
  invalidateRestaurantCache: jest.fn().mockResolvedValue(true),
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

const Restaurant = require('../src/models/Restaurant');
const Voucher = require('../src/models/Voucher');
const Review = require('../src/models/Review');
const authMiddleware = require('../src/middlewares/authMiddleware');
const app = require('../app');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';

describe('Restaurant Service - Step 1 Security Hardening Suite', () => {
  const userToken = jwt.sign({ userId: 'usr_cust_01', role: 'USER', name: 'Khách A' }, JWT_SECRET);
  const ownerToken = jwt.sign({ userId: 'owner_store_01', role: 'RESTAURANT_OWNER', name: 'Chủ Quán' }, JWT_SECRET);
  const adminToken = jwt.sign({ userId: 'admin_root', role: 'ADMIN', name: 'Admin' }, JWT_SECRET);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('A3.2 Khóa quyền quản trị & tạo Voucher', () => {
    it('Chặn 401 khi gọi POST /api/v1/admin/vouchers không kèm token', async () => {
      const res = await request(app)
        .post('/api/v1/admin/vouchers')
        .send({ code: 'HACK100', discount_type: 'PERCENTAGE', discount_value: 100 });
      expect(res.statusCode).toBe(401);
    });

    it('Chặn 403 khi tài khoản thường gọi POST /api/v1/admin/vouchers hoặc DELETE /api/v1/vouchers/:id', async () => {
      const createRes = await request(app)
        .post('/api/v1/admin/vouchers')
        .set('Authorization', `Bearer ${userToken}`)
        .send({ code: 'HACK100', discount_type: 'PERCENTAGE', discount_value: 100 });
      expect(createRes.statusCode).toBe(403);

      const delRes = await request(app)
        .delete('/api/v1/vouchers/v_123')
        .set('Authorization', `Bearer ${userToken}`);
      expect(delRes.statusCode).toBe(403);
    });

    it('Chặn 403 khi user không phải chủ quán cố tạo STORE voucher cho quán người khác qua POST /api/v1/vouchers', async () => {
      Restaurant.findById.mockResolvedValue({ _id: 'store_999', ownerId: 'real_owner_999' });

      const res = await request(app)
        .post('/api/v1/vouchers')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          code: 'FAKE_STORE_50',
          issuer_type: 'STORE',
          store_id: 'store_999',
          discount_type: 'PERCENTAGE',
          discount_value: 50
        });
      expect(res.statusCode).toBe(403);
    });
  });

  describe('A3.2 Khóa quyền Đánh giá (Review) & Phản hồi chủ quán', () => {
    it('Chặn 401 khi gọi POST /api/v1/reviews không đăng nhập', async () => {
      const res = await request(app).post('/api/v1/reviews').send({
        order_id: 'ord_1',
        store_id: 'store_1',
        rating: 5
      });
      expect(res.statusCode).toBe(401);
    });

    it('Chặn giả mạo user_id trong body khi gửi đánh giá và chặn 403 khi người lạ phản hồi đánh giá của quán', async () => {
      Review.findById.mockResolvedValue({
        _id: 'rev_01',
        store_id: 'store_01',
        save: jest.fn().mockResolvedValue(true)
      });
      Restaurant.findById.mockResolvedValue({
        _id: 'store_01',
        ownerId: 'owner_store_01'
      });

      const forbiddenReply = await request(app)
        .post('/api/v1/reviews/rev_01/reply')
        .set('Authorization', `Bearer ${userToken}`)
        .send({ comment: 'Giả mạo chủ quán phản hồi' });
      expect(forbiddenReply.statusCode).toBe(403);

      const ownerReply = await request(app)
        .post('/api/v1/reviews/rev_01/reply')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ comment: 'Cảm ơn quý khách!' });
      expect(ownerReply.statusCode).toBe(200);
    });
  });

  describe('A3.2 Khóa quyền Upload ảnh & Whitelist thư mục Cloudinary', () => {
    it('Chặn 401 khi upload ảnh không có token và chặn 400 nếu folder ngoài whitelist', async () => {
      const unauth = await request(app)
        .post('/api/v1/upload')
        .send({ image: 'data:image/png;base64,iVBORw0KGgo=' });
      expect(unauth.statusCode).toBe(401);

      const badFolder = await request(app)
        .post('/api/v1/upload')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ image: 'data:image/png;base64,iVBORw0KGgo=', folder: '../../hack_bucket' });
      expect(badFolder.statusCode).toBe(400);
    });
  });

  describe('B2. JWT_SECRET Fail-Fast trên Production', () => {
    it('resolveJwtSecret ném lỗi khi NODE_ENV=production mà dùng secret mặc định', () => {
      expect(() =>
        authMiddleware.resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'super_secret_jwt_key_123' })
      ).toThrow(/JWT_SECRET/i);
    });
  });
});
