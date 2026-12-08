const request = require('supertest');

// 1. Mocking triệt để Models, Redis, Mailer và Fetch trước khi nạp app
jest.mock('../src/models/User');
jest.mock('../src/utils/redis');
jest.mock('../src/utils/mailer');

const User = require('../src/models/User');
const { getOTP, deleteOTP, saveOTP, checkAndSetRateLimit } = require('../src/utils/redis');
const app = require('../app');

describe('Auth Service - Unit Tests (Jest + Supertest)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.REQUIRE_PHONE_VERIFICATION = 'false';
  });

  // ---------------------------------------------------------------------------
  // a. Test POST /api/v1/auth/register
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/auth/register', () => {
    it('Đăng ký thành công trả về 201 kèm JWT token', async () => {
      // Mock OTP hợp lệ trong Redis
      getOTP.mockResolvedValue('123456');
      deleteOTP.mockResolvedValue(true);

      // Mock chưa có email trong hệ thống
      User.findOne.mockResolvedValue(null);
      User.create.mockResolvedValue({
        _id: '65f1234567890abcdef12345',
        name: 'Nguyễn Văn Test',
        email: 'testuser@example.com',
        role: 'CUSTOMER'
      });

      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Nguyễn Văn Test',
          email: 'testuser@example.com',
          password: 'password123',
          role: 'CUSTOMER',
          otp: '123456'
        });

      expect(res.statusCode).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.token).toBeDefined();
      expect(res.body.user.email).toBe('testuser@example.com');
      expect(deleteOTP).toHaveBeenCalledWith('REGISTER', 'testuser@example.com');
    });

    it('Từ chối khi trùng email trả về 400', async () => {
      getOTP.mockResolvedValue('123456');

      // Giả lập email đã tồn tại
      User.findOne.mockResolvedValue({
        _id: 'existing_id',
        email: 'testuser@example.com'
      });

      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          name: 'Nguyễn Văn Test',
          email: 'testuser@example.com',
          password: 'password123',
          otp: '123456'
        });

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/đã được sử dụng/i);
    });
  });

  // ---------------------------------------------------------------------------
  // b. Test POST /api/v1/auth/login
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/auth/login', () => {
    it('Đăng nhập thành công trả về 200 kèm JWT token khi đúng mật khẩu', async () => {
      const mockUser = {
        _id: '65f1234567890abcdef12345',
        name: 'Nguyễn Văn Test',
        email: 'testuser@example.com',
        role: 'CUSTOMER',
        matchPassword: jest.fn().mockResolvedValue(true)
      };

      User.findOne.mockResolvedValue(mockUser);

      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: 'testuser@example.com',
          password: 'password123'
        });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.token).toBeDefined();
      expect(res.body.user.name).toBe('Nguyễn Văn Test');
      expect(mockUser.matchPassword).toHaveBeenCalledWith('password123');
    });

    it('Từ chối khi sai mật khẩu trả về 401', async () => {
      const mockUser = {
        _id: '65f1234567890abcdef12345',
        email: 'testuser@example.com',
        matchPassword: jest.fn().mockResolvedValue(false)
      };

      User.findOne.mockResolvedValue(mockUser);

      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: 'testuser@example.com',
          password: 'wrong_password'
        });

      expect(res.statusCode).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/không chính xác/i);
    });
  });

  // ---------------------------------------------------------------------------
  // c. Test POST /api/v1/auth/otp/verify
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/auth/otp/verify', () => {
    it('Xác thực mã OTP 6 số thành công từ Redis mock trả về 200', async () => {
      getOTP.mockResolvedValue('654321');

      const res = await request(app)
        .post('/api/v1/auth/otp/verify')
        .send({
          email: 'testuser@example.com',
          otp: '654321',
          type: 'REGISTER'
        });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toMatch(/thành công/i);
    });
  });

  // ---------------------------------------------------------------------------
  // d. Test POST /api/v1/auth/google
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/auth/google', () => {
    it('Trả về JWT hợp lệ khi Google IdToken được verify thành công (200)', async () => {
      // Mock Google Tokeninfo API response
      const originalFetch = global.fetch;
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          aud: '706124961536-m0cegjnn45imfdo5ejpcseaafkdnjg8m.apps.googleusercontent.com',
          sub: 'google_user_id_9999',
          email: 'googleuser@gmail.com',
          name: 'Google User Tester',
          picture: 'https://lh3.googleusercontent.com/avatar.png'
        })
      });

      User.findOne.mockResolvedValue(null);
      User.create.mockResolvedValue({
        _id: 'google_mongo_user_123',
        name: 'Google User Tester',
        email: 'googleuser@gmail.com',
        googleId: 'google_user_id_9999',
        role: 'CUSTOMER',
        avatar: 'https://lh3.googleusercontent.com/avatar.png'
      });

      const res = await request(app)
        .post('/api/v1/auth/google')
        .send({
          credential: 'mock_google_id_token_xyz'
        });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.token).toBeDefined();
      expect(res.body.user.email).toBe('googleuser@gmail.com');

      // Khôi phục fetch gốc
      global.fetch = originalFetch;
    });
  });

  // ---------------------------------------------------------------------------
  // d. Test PUT /api/v1/auth/profile (Cập nhật ảnh đại diện)
  // ---------------------------------------------------------------------------
  describe('PUT /api/v1/auth/profile - Avatar Update', () => {
    const jwt = require('jsonwebtoken');
    const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';

    it('Cập nhật ảnh đại diện dạng base64 JPEG thành công', async () => {
      const mockUser = {
        _id: 'user_avatar_123',
        name: 'Dương Nguyễn',
        email: 'avatar@foodfast.vn',
        role: 'USER',
        avatar: '',
        phone: '0969535231',
        phoneVerified: true,
        save: jest.fn().mockResolvedValue(true)
      };
      User.findById.mockResolvedValue(mockUser);

      const token = jwt.sign({ userId: 'user_avatar_123', role: 'USER' }, JWT_SECRET);
      const sampleDataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBD';

      const res = await request(app)
        .put('/api/v1/auth/profile')
        .set('Authorization', `Bearer ${token}`)
        .send({ avatar: sampleDataUrl });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.avatar).toBe(sampleDataUrl);
      expect(mockUser.save).toHaveBeenCalled();
    });

    it('Xóa ảnh đại diện (gửi chuỗi rỗng) thành công', async () => {
      const mockUser = {
        _id: 'user_avatar_123',
        name: 'Dương Nguyễn',
        email: 'avatar@foodfast.vn',
        role: 'USER',
        avatar: 'https://example.com/old.jpg',
        save: jest.fn().mockResolvedValue(true)
      };
      User.findById.mockResolvedValue(mockUser);

      const token = jwt.sign({ userId: 'user_avatar_123', role: 'USER' }, JWT_SECRET);
      const res = await request(app)
        .put('/api/v1/auth/profile')
        .set('Authorization', `Bearer ${token}`)
        .send({ avatar: '' });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.avatar).toBe('');
    });

    it('Từ chối ảnh đại diện định dạng không hợp lệ (javascript: / text)', async () => {
      const mockUser = {
        _id: 'user_avatar_123',
        name: 'Dương Nguyễn',
        email: 'avatar@foodfast.vn',
        role: 'USER',
        avatar: '',
        save: jest.fn().mockResolvedValue(true)
      };
      User.findById.mockResolvedValue(mockUser);

      const token = jwt.sign({ userId: 'user_avatar_123', role: 'USER' }, JWT_SECRET);
      const res = await request(app)
        .put('/api/v1/auth/profile')
        .set('Authorization', `Bearer ${token}`)
        .send({ avatar: 'javascript:alert(1)' });

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(mockUser.save).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // f. Test Admin Delete User Cascade & User <-> Store Sync
  // ---------------------------------------------------------------------------
  describe('Admin User <-> Restaurant Sync & Cascade Delete', () => {
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('DELETE /api/v1/auth/admin/users/:id?permanent=true gọi Internal HTTP API sang restaurant-service để xóa vĩnh viễn nhà hàng liên kết', async () => {
      const jwt = require('jsonwebtoken');
      const { JWT_SECRET } = require('../src/middlewares/authMiddleware');

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          deletedCount: 1,
          deletedStoreIds: ['65f999999999999999999991'],
          deletedStoreNames: ['Quán Chè Liên Kết']
        })
      });

      User.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            _id: 'admin_master_1',
            role: 'ADMIN',
            isActive: true,
            tokenVersion: 0
          })
        })
      });
      User.findByIdAndDelete = jest.fn().mockResolvedValue({
        _id: '65f111111111111111111111',
        email: 'owner@foodfast.vn'
      });

      const adminToken = jwt.sign({ userId: 'admin_master_1', role: 'ADMIN' }, JWT_SECRET);
      const res = await request(app)
        .delete('/api/v1/auth/admin/users/65f111111111111111111111?permanent=true')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.permanent).toBe(true);
      expect(res.body.deletedStoreCount).toBe(1);
      expect(res.body.deletedStoreIds).toEqual(['65f999999999999999999991']);
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/stores/internal/by-owner/65f111111111111111111111'),
        expect.objectContaining({ method: 'DELETE' })
      );
    });

    it('DELETE mềm giữ tài khoản 7 ngày chờ khôi phục, POST restore khôi phục lại tài khoản & cửa hàng', async () => {
      const jwt = require('jsonwebtoken');
      const { JWT_SECRET } = require('../src/middlewares/authMiddleware');
      const adminToken = jwt.sign({ userId: 'admin_master_1', role: 'ADMIN', email: 'admin@foodfast.vn' }, JWT_SECRET);

      const mockUserDoc = {
        _id: '65f222222222222222222222',
        name: 'Người Dùng Nhầm',
        email: 'softdel@foodfast.vn',
        role: 'USER',
        isActive: true,
        tokenVersion: 0,
        deletedAt: null,
        purgeAt: null,
        save: jest.fn().mockResolvedValue(true)
      };

      User.findById = jest.fn().mockResolvedValue(mockUserDoc);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          affectedCount: 1,
          affectedStoreIds: ['store_soft_1'],
          affectedStoreNames: ['Quán Tạm Ẩn']
        })
      });

      const delRes = await request(app)
        .delete('/api/v1/auth/admin/users/65f222222222222222222222')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(delRes.statusCode).toBe(200);
      expect(delRes.body.permanent).toBe(false);
      expect(mockUserDoc.deletedAt).toBeTruthy();
      expect(mockUserDoc.purgeAt).toBeTruthy();
      expect(mockUserDoc.isActive).toBe(false);
      expect(mockUserDoc.tokenVersion).toBe(1);
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/stores/internal/suspend-by-owner/65f222222222222222222222'),
        expect.objectContaining({ method: 'POST', body: expect.stringContaining('"suspend":true') })
      );

      const restoreRes = await request(app)
        .post('/api/v1/auth/admin/users/65f222222222222222222222/restore')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(restoreRes.statusCode).toBe(200);
      expect(mockUserDoc.deletedAt).toBeNull();
      expect(mockUserDoc.purgeAt).toBeNull();
      expect(mockUserDoc.isActive).toBe(true);
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/stores/internal/suspend-by-owner/65f222222222222222222222'),
        expect.objectContaining({ method: 'POST', body: expect.stringContaining('"suspend":false') })
      );
    });

    it('POST /lock khóa tài khoản theo tháng/năm/vô thời hạn kèm lý do & comment, POST /unlock mở khóa thành công', async () => {
      const jwt = require('jsonwebtoken');
      const { JWT_SECRET } = require('../src/middlewares/authMiddleware');
      const adminToken = jwt.sign({ userId: 'admin_master_1', role: 'ADMIN', email: 'admin@foodfast.vn' }, JWT_SECRET);

      const mockUserDoc = {
        _id: '65f333333333333333333333',
        email: 'spam@foodfast.vn',
        isActive: true,
        tokenVersion: 0,
        save: jest.fn().mockResolvedValue(true)
      };
      User.findById = jest.fn().mockResolvedValue(mockUserDoc);

      const lockRes = await request(app)
        .post('/api/v1/auth/admin/users/65f333333333333333333333/lock')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          durationUnit: 'months',
          durationValue: 2,
          reason: 'Spam đơn hàng / Boom hàng nhiều lần',
          comment: 'Khách bom 4 đơn COD liên tiếp trong tuần'
        });

      expect(lockRes.statusCode).toBe(200);
      expect(lockRes.body.data.isActive).toBe(false);
      expect(lockRes.body.data.lockDurationLabel).toBe('2 tháng');
      expect(lockRes.body.data.lockReason).toBe('Spam đơn hàng / Boom hàng nhiều lần');
      expect(lockRes.body.data.lockComment).toBe('Khách bom 4 đơn COD liên tiếp trong tuần');
      expect(mockUserDoc.tokenVersion).toBe(1);

      const unlockRes = await request(app)
        .post('/api/v1/auth/admin/users/65f333333333333333333333/unlock')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(unlockRes.statusCode).toBe(200);
      expect(mockUserDoc.isActive).toBe(true);
      expect(mockUserDoc.lockedUntil).toBeNull();
      expect(mockUserDoc.lockReason).toBe('');
    });

    it('GET /api/v1/auth/admin/users trả về linkedStore đồng bộ qua Internal HTTP API từ restaurant-service', async () => {
      const jwt = require('jsonwebtoken');
      const { JWT_SECRET } = require('../src/middlewares/authMiddleware');

      User.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            _id: 'admin_master_1',
            role: 'ADMIN',
            isActive: true,
            tokenVersion: 0
          })
        })
      });
      User.find = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          sort: jest.fn().mockReturnValue({
            skip: jest.fn().mockReturnValue({
              limit: jest.fn().mockResolvedValue([
                {
                  _id: 'user_sync_1',
                  name: 'Chủ Quán A',
                  email: 'ownerA@foodfast.vn',
                  role: 'USER',
                  has_store: false
                }
              ])
            })
          })
        })
      });
      User.countDocuments = jest.fn().mockResolvedValue(1);
      User.updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          stores: [
            {
              _id: 'store_sync_1',
              name: 'Quán Cơm A',
              status: 'ACTIVE',
              ownerId: 'user_sync_1',
              phone: '0901234567',
              city: 'TP. Hồ Chí Minh'
            }
          ]
        })
      });

      const adminToken = jwt.sign({ userId: 'admin_master_1', role: 'ADMIN' }, JWT_SECRET);
      const res = await request(app)
        .get('/api/v1/auth/admin/users')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.statusCode).toBe(200);
      expect(res.body.data[0].has_store).toBe(true);
      expect(res.body.data[0].linkedStore).toEqual(
        expect.objectContaining({
          _id: 'store_sync_1',
          name: 'Quán Cơm A',
          status: 'ACTIVE'
        })
      );
    });
  });
});
