const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../src/models/User');
jest.mock('../src/models/SystemConfig');
jest.mock('../src/utils/redis');
jest.mock('../src/utils/mailer', () => {
  const actual = jest.requireActual('../src/utils/mailer');
  return {
    ...actual,
    sendOTPEmail: jest.fn()
  };
});

const User = require('../src/models/User');
const {
  checkAndSetRateLimit,
  saveOTP,
  getOTP,
  deleteOTP
} = require('../src/utils/redis');
const { sendOTPEmail, generateOTP } = require('../src/utils/mailer');
const { resolveJwtSecret } = require('../src/middlewares/authMiddleware');
const app = require('../app');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';

describe('Auth Service - Step 1 Security Hardening Suite', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.ALLOW_DEV_OTP;
    process.env.INTERNAL_API_SECRET = 'internal_secret_test_key_999';

    checkAndSetRateLimit.mockResolvedValue({ allowed: true, remaining: 0 });
    saveOTP.mockResolvedValue(true);
    deleteOTP.mockResolvedValue(true);
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('A1. Chặn rò rỉ devOtp khi gửi mail thất bại', () => {
    it('Trả về 503, xóa OTP trong cache và KHÔNG trả về devOtp khi ALLOW_DEV_OTP không bật', async () => {
      User.findOne.mockReturnValue({
        maxTimeMS: jest.fn().mockResolvedValue({ _id: 'u1', email: 'victim@foodfast.vn' })
      });
      sendOTPEmail.mockResolvedValue({ success: false, error: 'SMTP_TIMEOUT' });

      const res = await request(app)
        .post('/api/v1/auth/otp/send')
        .send({ email: 'victim@foodfast.vn', type: 'FORGOT_PASSWORD' });

      expect(res.statusCode).toBe(503);
      expect(res.body.success).toBe(false);
      expect(res.body.devOtp).toBeUndefined();
      expect(JSON.stringify(res.body)).not.toMatch(/\b\d{6}\b/);
      expect(deleteOTP).toHaveBeenCalledWith('FORGOT_PASSWORD', 'victim@foodfast.vn');
    });

    it('generateOTP sinh chuỗi 6 chữ số hợp lệ bằng CSPRNG', () => {
      const otp = generateOTP();
      expect(otp).toMatch(/^\d{6}$/);
    });
  });

  describe('A1.2 Chống vét cạn (Brute-force) mã OTP', () => {
    it('Hủy mã OTP và chặn sau 5 lần nhập sai liên tiếp', async () => {
      getOTP.mockResolvedValue('888999');

      for (let i = 1; i <= 4; i++) {
        const res = await request(app)
          .post('/api/v1/auth/otp/verify')
          .send({ email: 'brute@foodfast.vn', otp: '000000', type: 'FORGOT_PASSWORD' });
        expect(res.statusCode).toBe(400);
      }

      const fifthRes = await request(app)
        .post('/api/v1/auth/otp/verify')
        .send({ email: 'brute@foodfast.vn', otp: '000000', type: 'FORGOT_PASSWORD' });

      expect(fifthRes.statusCode).toBe(429);
      expect(deleteOTP).toHaveBeenCalledWith('FORGOT_PASSWORD', 'brute@foodfast.vn');
    });
  });

  describe('A3.1 Khóa API cộng Xu (/coins/reward) & chống IDOR trừ Xu (/coins/deduct)', () => {
    it('Từ chối 401 khi gọi POST /api/v1/auth/coins/reward không có token và không có x-internal-secret', async () => {
      const res = await request(app)
        .post('/api/v1/auth/coins/reward')
        .send({ userId: 'victim_01', amount: 999999 });

      expect(res.statusCode).toBe(401);
      expect(User.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('Từ chối 403 khi tài khoản CUSTOMER tự gọi POST /api/v1/auth/coins/reward', async () => {
      const custToken = jwt.sign({ userId: 'attacker_01', role: 'CUSTOMER' }, JWT_SECRET);
      const res = await request(app)
        .post('/api/v1/auth/coins/reward')
        .set('Authorization', `Bearer ${custToken}`)
        .send({ userId: 'attacker_01', amount: 50000 });

      expect(res.statusCode).toBe(403);
      expect(User.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('Cho phép cộng Xu khi gửi đúng header x-internal-secret từ service nội bộ', async () => {
      User.findByIdAndUpdate.mockResolvedValue({ _id: 'cust_01', coins: 2000 });

      const res = await request(app)
        .post('/api/v1/auth/coins/reward')
        .set('x-internal-secret', 'internal_secret_test_key_999')
        .send({ userId: 'cust_01', amount: 1000, reason: 'REVIEW_REWARD' });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.coins).toBe(2000);
    });

    it('Chặn IDOR 403 khi User A truyền req.body.userId của User B vào POST /api/v1/auth/coins/deduct', async () => {
      const attackerToken = jwt.sign({ userId: 'attacker_01', role: 'CUSTOMER' }, JWT_SECRET);

      const res = await request(app)
        .post('/api/v1/auth/coins/deduct')
        .set('Authorization', `Bearer ${attackerToken}`)
        .send({ userId: 'victim_02', amount: 1000 });

      expect(res.statusCode).toBe(403);
      expect(User.findById).not.toHaveBeenCalled();
    });
  });

  describe('B2. JWT_SECRET Fail-Fast trên Production', () => {
    it('Ném lỗi ngay nếu NODE_ENV=production mà thiếu JWT_SECRET hoặc dùng chuỗi mặc định yếu', () => {
      expect(() => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: '' })).toThrow(/JWT_SECRET/i);
      expect(() =>
        resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'super_secret_jwt_key_123' })
      ).toThrow(/JWT_SECRET/i);
      expect(
        resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'strong_prod_secret_key_2026_xyz' })
      ).toBe('strong_prod_secret_key_2026_xyz');
    });
  });
});
