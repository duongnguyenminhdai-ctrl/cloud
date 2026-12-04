const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../src/models/User');
jest.mock('../src/models/SystemConfig');
jest.mock('../src/utils/redis');
jest.mock('../src/utils/mailer');

const User = require('../src/models/User');
const app = require('../app');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';

describe('Auth Service - Internal User Lookup By Phone API', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.INTERNAL_API_SECRET = 'internal_lookup_secret_999';
  });

  it('Chặn 401/403 nếu gọi GET /api/v1/auth/internal/users/by-phone không có x-internal-secret hoặc quyền ADMIN', async () => {
    const unauth = await request(app).get('/api/v1/auth/internal/users/by-phone?phone=0969535231');
    expect(unauth.statusCode).toBe(401);

    const custToken = jwt.sign({ userId: 'u1', role: 'CUSTOMER' }, JWT_SECRET);
    const forbidden = await request(app)
      .get('/api/v1/auth/internal/users/by-phone?phone=0969535231')
      .set('Authorization', `Bearer ${custToken}`);
    expect(forbidden.statusCode).toBe(403);
  });

  it('Trả về thông tin user chuẩn hóa khi gọi nội bộ kèm x-internal-secret hợp lệ', async () => {
    User.findOne.mockResolvedValue({
      _id: 'usr_staff_01',
      name: 'Nhân Viên A',
      phone: '0969535231',
      email: 'staff@foodfast.vn',
      avatar: 'https://example.com/a.jpg',
      phoneVerified: true
    });

    const res = await request(app)
      .get('/api/v1/auth/internal/users/by-phone?phone=0969535231')
      .set('x-internal-secret', 'internal_lookup_secret_999');

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toEqual(
      expect.objectContaining({
        userId: 'usr_staff_01',
        name: 'Nhân Viên A',
        phone: '0969535231',
        phoneVerified: true
      })
    );
  });
});
