const request = require('supertest');

// 1. Mocking triệt để Models, Redis, Mailer và Fetch trước khi nạp app
jest.mock('../src/models/User');
jest.mock('../src/utils/redis');
jest.mock('../src/utils/mailer');
jest.mock('../src/utils/sessionHub', () => {
  const actual = jest.requireActual('../src/utils/sessionHub');
  return {
    ...actual,
    emitSessionRevoked: jest.fn((...args) => actual.emitSessionRevoked(...args))
  };
});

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

  // ---------------------------------------------------------------------------
  // g. Đăng nhập Google lần đầu: gửi thông báo chuông 1 lần duy nhất & thiết lập mật khẩu
  // ---------------------------------------------------------------------------
  describe('Google first-login bell notification & first-time password setup', () => {
    const jwt = require('jsonwebtoken');
    const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
    const originalFetch = global.fetch;

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('Đăng nhập Google lần đầu tạo tài khoản mới -> gửi thông báo chuông 1 lần & trả hasPassword=false', async () => {
      const fetchCalls = [];
      global.fetch = jest.fn(async (url, opts) => {
        fetchCalls.push({ url: String(url), opts });
        if (String(url).includes('oauth2.googleapis.com/tokeninfo')) {
          return {
            ok: true,
            json: async () => ({
              aud: '706124961536-m0cegjnn45imfdo5ejpcseaafkdnjg8m.apps.googleusercontent.com',
              sub: 'google_first_time_sub',
              email: 'firstgoogle@gmail.com',
              email_verified: true,
              name: 'Google First User',
              picture: 'https://lh3.googleusercontent.com/first.png'
            })
          };
        }
        return {
          ok: true,
          status: 201,
          json: async () => ({ success: true, deduplicated: false })
        };
      });

      User.findOne.mockResolvedValue(null);
      User.create.mockResolvedValue({
        _id: 'google_new_id_1',
        name: 'Google First User',
        email: 'firstgoogle@gmail.com',
        googleId: 'google_first_time_sub',
        avatar: 'https://lh3.googleusercontent.com/first.png',
        authProvider: 'GOOGLE',
        hasPassword: false,
        googlePasswordPromptSent: true,
        role: 'CUSTOMER'
      });

      const res = await request(app)
        .post('/api/v1/auth/google')
        .send({ credential: 'mock_first_google_token' });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.user.authProvider).toBe('GOOGLE');
      expect(res.body.user.hasPassword).toBe(false);

      const notifCall = fetchCalls.find((c) => c.url.includes('/api/v1/notifications/internal/system'));
      expect(notifCall).toBeDefined();
      const body = JSON.parse(notifCall.opts.body);
      expect(body.userId).toBe('google_new_id_1');
      expect(body.content).toContain('Bạn có thể thiết lập mật khẩu và đăng nhập bằng email và mật khẩu thay vì Google');
      expect(body.actionUrl).toBe('/profile?tab=password');
      expect(body.dedupeKey).toBe('google_first_login_password_prompt:google_new_id_1');
    });

    it('Đăng nhập Google lần thứ 2 (tài khoản đã tồn tại) -> KHÔNG gửi lại thông báo chuông', async () => {
      const fetchCalls = [];
      global.fetch = jest.fn(async (url, opts) => {
        fetchCalls.push({ url: String(url), opts });
        return {
          ok: true,
          json: async () => ({
            aud: '706124961536-m0cegjnn45imfdo5ejpcseaafkdnjg8m.apps.googleusercontent.com',
            sub: 'google_existing_sub',
            email: 'repeatgoogle@gmail.com',
            email_verified: true,
            name: 'Google Repeat User',
            picture: 'https://lh3.googleusercontent.com/repeat.png'
          })
        };
      });

      User.findOne.mockResolvedValue({
        _id: 'google_existing_id_2',
        name: 'Google Repeat User',
        email: 'repeatgoogle@gmail.com',
        googleId: 'google_existing_sub',
        avatar: 'https://lh3.googleusercontent.com/repeat.png',
        authProvider: 'GOOGLE',
        hasPassword: false,
        googlePasswordPromptSent: true,
        isActive: true,
        role: 'CUSTOMER',
        save: jest.fn().mockResolvedValue(true)
      });

      const res = await request(app)
        .post('/api/v1/auth/google')
        .send({ credential: 'mock_repeat_google_token' });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      const notifCall = fetchCalls.find((c) => c.url.includes('/api/v1/notifications/internal/system'));
      expect(notifCall).toBeUndefined();
    });

    it('PUT /api/v1/auth/change-password: Tài khoản Google chưa có mật khẩu nhập bất kỳ mật khẩu hiện tại nào đều tạo được mật khẩu mới & trả hasPassword=true', async () => {
      const mockGoogleUser = {
        _id: 'google_setup_pwd_1',
        name: 'Google User',
        email: 'setuppwd@gmail.com',
        googleId: 'google_sub_setup',
        authProvider: 'GOOGLE',
        password: '',
        hasPassword: false,
        role: 'CUSTOMER',
        tokenVersion: 0,
        save: jest.fn().mockResolvedValue(true)
      };

      User.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockResolvedValue(mockGoogleUser)
      });

      const token = jwt.sign({ userId: 'google_setup_pwd_1', role: 'CUSTOMER' }, JWT_SECRET);
      const res = await request(app)
        .put('/api/v1/auth/change-password')
        .set('Authorization', `Bearer ${token}`)
        .send({
          oldPassword: 'any_random_string',
          newPassword: 'MyNewPassword123'
        });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.token).toBeDefined();
      expect(res.body.user.hasPassword).toBe(true);
      expect(mockGoogleUser.password).toBe('MyNewPassword123');
      expect(mockGoogleUser.hasPassword).toBe(true);
      expect(mockGoogleUser.save).toHaveBeenCalled();
    });
  });

  describe('Session Revocation Codes & SSE Hub', () => {
    const mongoose = require('mongoose');
    const jwt = require('jsonwebtoken');
    const { EventEmitter } = require('events');
    const { JWT_SECRET } = require('../src/middlewares/authMiddleware');
    const sessionHub = require('../src/utils/sessionHub');
    const originalReadyStateDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');

    afterEach(() => {
      if (originalReadyStateDesc) {
        Object.defineProperty(mongoose.connection, 'readyState', originalReadyStateDesc);
      } else {
        delete mongoose.connection.readyState;
      }
    });

    const mockLeanUserLookup = (doc) => {
      User.findById = jest.fn().mockReturnValue({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue(doc)
        })
      });
    };

    it('GET /api/v1/auth/verify trả đúng mã ACCOUNT_NOT_FOUND, ACCOUNT_DELETED, ACCOUNT_LOCKED, SESSION_REVOKED khi DB active', async () => {
      Object.defineProperty(mongoose.connection, 'readyState', {
        value: 1,
        configurable: true,
        writable: true
      });
      const userToken = jwt.sign(
        { userId: 'revoked_target_1', role: 'CUSTOMER', tokenVersion: 0 },
        JWT_SECRET
      );

      mockLeanUserLookup(null);
      const notFoundRes = await request(app)
        .get('/api/v1/auth/verify')
        .set('Authorization', `Bearer ${userToken}`);
      expect(notFoundRes.statusCode).toBe(401);
      expect(notFoundRes.body.code).toBe('ACCOUNT_NOT_FOUND');

      mockLeanUserLookup({
        _id: 'revoked_target_1',
        role: 'CUSTOMER',
        isActive: false,
        deletedAt: new Date(),
        tokenVersion: 1
      });
      const deletedRes = await request(app)
        .get('/api/v1/auth/verify')
        .set('Authorization', `Bearer ${userToken}`);
      expect(deletedRes.statusCode).toBe(403);
      expect(deletedRes.body.code).toBe('ACCOUNT_DELETED');

      mockLeanUserLookup({
        _id: 'revoked_target_1',
        role: 'CUSTOMER',
        isActive: false,
        deletedAt: null,
        lockIsPermanent: true,
        lockReason: 'Vi phạm quy định',
        tokenVersion: 1
      });
      const lockedRes = await request(app)
        .get('/api/v1/auth/verify')
        .set('Authorization', `Bearer ${userToken}`);
      expect(lockedRes.statusCode).toBe(403);
      expect(lockedRes.body.code).toBe('ACCOUNT_LOCKED');

      mockLeanUserLookup({
        _id: 'revoked_target_1',
        role: 'CUSTOMER',
        isActive: true,
        deletedAt: null,
        tokenVersion: 2
      });
      const revokedRes = await request(app)
        .get('/api/v1/auth/verify')
        .set('Authorization', `Bearer ${userToken}`);
      expect(revokedRes.statusCode).toBe(401);
      expect(revokedRes.body.code).toBe('SESSION_REVOKED');
    });

    it('adminDeleteUser và adminLockUser phát SSE session.revoked qua sessionHub tới phiên đang mở', async () => {
      const adminToken = jwt.sign(
        { userId: 'admin_sse_1', role: 'ADMIN', email: 'admin@foodfast.vn' },
        JWT_SECRET
      );

      const createMockStreamPair = () => {
        const reqEmitter = new EventEmitter();
        const chunks = [];
        const resMock = new EventEmitter();
        Object.assign(resMock, {
          statusCode: 200,
          headers: {},
          writeHead: jest.fn(),
          setHeader: jest.fn((k, v) => {
            resMock.headers[k] = v;
          }),
          flushHeaders: jest.fn(),
          write: jest.fn((chunk) => chunks.push(String(chunk))),
          end: jest.fn()
        });
        return { reqEmitter, resMock, chunks };
      };

      // 1. Test soft delete -> SSE ACCOUNT_DELETED
      const subDel = createMockStreamPair();
      sessionHub.subscribeSessionStream(subDel.reqEmitter, subDel.resMock, '65f444444444444444444444', 'tok_user_del');

      const mockTargetDel = {
        _id: '65f444444444444444444444',
        name: 'User Xóa',
        email: 'del@foodfast.vn',
        role: 'CUSTOMER',
        isActive: true,
        tokenVersion: 0,
        save: jest.fn().mockResolvedValue(true)
      };
      User.findById = jest.fn().mockResolvedValue(mockTargetDel);
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, affectedCount: 0, affectedStoreIds: [], affectedStoreNames: [] })
      });

      const delRes = await request(app)
        .delete('/api/v1/auth/admin/users/65f444444444444444444444')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(delRes.statusCode).toBe(200);
      expect(sessionHub.emitSessionRevoked).toHaveBeenCalledWith(
        '65f444444444444444444444',
        expect.objectContaining({ code: 'ACCOUNT_DELETED' })
      );
      expect(subDel.chunks.join('')).toContain('event: session.revoked');
      expect(subDel.chunks.join('')).toContain('ACCOUNT_DELETED');
      await new Promise((r) => setTimeout(r, 70));
      expect(subDel.resMock.end).toHaveBeenCalled();
      subDel.reqEmitter.emit('close');

      // 2. Test lock user -> SSE ACCOUNT_LOCKED
      const subLock = createMockStreamPair();
      sessionHub.subscribeSessionStream(subLock.reqEmitter, subLock.resMock, '65f555555555555555555555', 'tok_user_lock');

      const mockTargetLock = {
        _id: '65f555555555555555555555',
        name: 'User Khóa',
        email: 'lock@foodfast.vn',
        role: 'CUSTOMER',
        isActive: true,
        tokenVersion: 0,
        save: jest.fn().mockResolvedValue(true)
      };
      User.findById = jest.fn().mockResolvedValue(mockTargetLock);

      const lockRes = await request(app)
        .post('/api/v1/auth/admin/users/65f555555555555555555555/lock')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ isPermanent: true, reason: 'Khóa test SSE' });

      expect(lockRes.statusCode).toBe(200);
      expect(sessionHub.emitSessionRevoked).toHaveBeenCalledWith(
        '65f555555555555555555555',
        expect.objectContaining({ code: 'ACCOUNT_LOCKED' })
      );
      expect(subLock.chunks.join('')).toContain('event: session.revoked');
      expect(subLock.chunks.join('')).toContain('ACCOUNT_LOCKED');
      await new Promise((r) => setTimeout(r, 70));
      expect(subLock.resMock.end).toHaveBeenCalled();
      subLock.reqEmitter.emit('close');
    });
  });
});
