const request = require('supertest');
const crypto = require('crypto');

jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn(),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

jest.mock('../src/models/Delivery', () => ({
  findOne: jest.fn(),
  findById: jest.fn(),
  find: jest.fn(),
  findOneAndUpdate: jest.fn()
}));

const Delivery = require('../src/models/Delivery');
const app = require('../app');

function signToken(userId, role = 'CUSTOMER') {
  const secret = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ userId, role, exp: Math.floor(Date.now() / 1000) + 3600 })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

describe('Delivery Service - Step 1 Security Hardening Suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('Chặn 401 khi gọi các API điều phối tài xế (accept, pick-up, complete, location, GET /deliveries) không có token', async () => {
    const resAccept = await request(app).patch('/api/v1/deliveries/ord_1/accept').send({});
    expect(resAccept.statusCode).toBe(401);

    const resComplete = await request(app).patch('/api/v1/deliveries/ord_1/complete');
    expect(resComplete.statusCode).toBe(401);

    const resList = await request(app).get('/api/v1/deliveries');
    expect(resList.statusCode).toBe(401);
  });

  it('Chặn 403 khi tài khoản CUSTOMER tự ý bấm hoàn tất giao hàng (PATCH /:id/complete)', async () => {
    const custToken = signToken('cust_01', 'CUSTOMER');
    const res = await request(app)
      .patch('/api/v1/deliveries/ord_1/complete')
      .set('Authorization', `Bearer ${custToken}`);

    expect(res.statusCode).toBe(403);
    expect(Delivery.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('Cho phép tài khoản role DRIVER hoàn tất chuyến giao hàng (200)', async () => {
    Delivery.findOneAndUpdate.mockResolvedValue({
      _id: 'del_01',
      orderId: 'ord_1',
      status: 'COMPLETED'
    });

    const driverToken = signToken('drv_01', 'DRIVER');
    const res = await request(app)
      .patch('/api/v1/deliveries/ord_1/complete')
      .set('Authorization', `Bearer ${driverToken}`);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
  });
});
