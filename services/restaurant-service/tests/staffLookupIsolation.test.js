const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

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
const app = require('../app');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';

describe('Restaurant Service - Staff Lookup via Auth Service HTTP (No Cross-DB useDb)', () => {
  const ownerToken = jwt.sign({ userId: 'owner_01', role: 'RESTAURANT_OWNER' }, JWT_SECRET);
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.INTERNAL_API_SECRET = 'internal_lookup_secret_999';
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('GET /api/v1/stores/my-store/staff/lookup tra cứu user qua Auth Service API mà không dùng mongoose.connection.useDb', async () => {
    const useDbSpy = jest.spyOn(mongoose.connection, 'useDb');
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          userId: 'usr_staff_88',
          name: 'Lê Thị Nhân Viên',
          phone: '0912345678',
          email: 'staff88@foodfast.vn',
          avatar: '',
          phoneVerified: true
        }
      })
    });

    const res = await request(app)
      .get('/api/v1/stores/my-store/staff/lookup?phone=0912345678')
      .set('Authorization', `Bearer ${ownerToken}`);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.userId).toBe('usr_staff_88');
    expect(useDbSpy).not.toHaveBeenCalled();
    useDbSpy.mockRestore();
  });

  it('POST /api/v1/stores/my-store/staff/invite gửi lời mời thành công qua Auth Service API mà không dùng useDb', async () => {
    const useDbSpy = jest.spyOn(mongoose.connection, 'useDb');
    Restaurant.findOne.mockResolvedValue({
      _id: 'store_01',
      name: 'Quán Ngon 01',
      ownerId: 'owner_01',
      staff: [],
      markModified: jest.fn(),
      save: jest.fn().mockResolvedValue(true)
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          userId: 'usr_staff_88',
          name: 'Lê Thị Nhân Viên',
          phone: '0912345678',
          email: 'staff88@foodfast.vn',
          avatar: '',
          phoneVerified: true
        }
      })
    });

    const res = await request(app)
      .post('/api/v1/stores/my-store/staff/invite')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ phone: '0912345678', role: 'STAFF' });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(useDbSpy).not.toHaveBeenCalled();
    useDbSpy.mockRestore();
  });
});
