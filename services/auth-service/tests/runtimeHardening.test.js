const request = require('supertest');
const jwt = require('jsonwebtoken');
const redisUtils = require('../src/utils/redis');
const firebaseAdmin = require('../src/utils/firebaseAdmin');
const SystemConfig = require('../src/models/SystemConfig');
const { clearConfigCache, getPhoneVerificationSetting } = require('../src/utils/systemConfig');
const app = require('../app');

describe('Auth Service Runtime Hardening & Phone Deadlock Guard', () => {
  const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
  const adminToken = jwt.sign(
    { userId: '507f1f77bcf86cd799439011', role: 'ADMIN', email: 'admin@foodfast.vn' },
    JWT_SECRET
  );
  const origFbJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const origFbProject = process.env.FIREBASE_PROJECT_ID;
  const origFbEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const origFbKey = process.env.FIREBASE_PRIVATE_KEY;

  beforeEach(() => {
    delete process.env.FIREBASE_PROJECT_ID;
    delete process.env.FIREBASE_CLIENT_EMAIL;
    delete process.env.FIREBASE_PRIVATE_KEY;
    process.env.FIREBASE_SERVICE_ACCOUNT_JSON = 'not-configured';
    if (typeof firebaseAdmin.resetFirebaseAdminStateForTests === 'function') {
      firebaseAdmin.resetFirebaseAdminStateForTests();
    }
    clearConfigCache();
  });

  afterEach(() => {
    if (origFbJson === undefined) delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    else process.env.FIREBASE_SERVICE_ACCOUNT_JSON = origFbJson;
    if (origFbProject === undefined) delete process.env.FIREBASE_PROJECT_ID;
    else process.env.FIREBASE_PROJECT_ID = origFbProject;
    if (origFbEmail === undefined) delete process.env.FIREBASE_CLIENT_EMAIL;
    else process.env.FIREBASE_CLIENT_EMAIL = origFbEmail;
    if (origFbKey === undefined) delete process.env.FIREBASE_PRIVATE_KEY;
    else process.env.FIREBASE_PRIVATE_KEY = origFbKey;

    if (typeof firebaseAdmin.resetFirebaseAdminStateForTests === 'function') {
      firebaseAdmin.resetFirebaseAdminStateForTests();
    }
    clearConfigCache();
  });

  test('maskRedisUrl ẩn hoàn toàn mật khẩu trong chuỗi kết nối rediss:// Upstash', () => {
    expect(typeof redisUtils.maskRedisUrl).toBe('function');
    const raw = 'rediss://default:secretToken123@chief-fly-247931.upstash.io:6379';
    const masked = redisUtils.maskRedisUrl(raw);
    expect(masked).not.toContain('secretToken123');
    expect(masked).toContain('******');
    expect(masked).toContain('chief-fly-247931.upstash.io:6379');
  });

  test('isFirebaseAdminConfigured bỏ qua giá trị placeholder "not-configured" mà không ghi console.error', () => {
    expect(typeof firebaseAdmin.resetFirebaseAdminStateForTests).toBe('function');
    firebaseAdmin.resetFirebaseAdminStateForTests();

    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(firebaseAdmin.isFirebaseAdminConfigured()).toBe(false);
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      errSpy.mockRestore();
    }
  });

  test('Trả về required=false kể cả khi DB lưu REQUIRE_PHONE_VERIFICATION=true nếu Firebase chưa cấu hình', async () => {
    const spy = jest.spyOn(SystemConfig, 'findOne').mockReturnValue({
      lean: jest.fn().mockResolvedValue({ key: 'REQUIRE_PHONE_VERIFICATION', value: true })
    });
    try {
      expect(await getPhoneVerificationSetting()).toBe(false);

      const res = await request(app).get('/api/v1/auth/phone/config-status');
      expect(res.statusCode).toBe(200);
      expect(res.body.firebaseConfigured).toBe(false);
      expect(res.body.required).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  test('Chặn 400 khi Admin cố bật required=true nhưng máy chủ chưa cấu hình Firebase Admin SDK', async () => {
    const res = await request(app)
      .put('/api/v1/auth/admin/config/phone-verification')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ required: true });

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/Firebase/i);
  });
});
