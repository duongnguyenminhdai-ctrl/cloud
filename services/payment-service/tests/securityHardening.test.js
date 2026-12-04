const request = require('supertest');
const crypto = require('crypto');

jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn(),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

jest.mock('../src/models/Payment', () => ({
  findOneAndUpdate: jest.fn(),
  findOne: jest.fn(),
  find: jest.fn()
}));

jest.mock('../src/services/vnpayService', () => ({
  createVNPayUrl: jest.fn().mockReturnValue('https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?mock=1'),
  verifyVNPayReturn: jest.fn()
}));

const Payment = require('../src/models/Payment');
const { publishEvent } = require('../src/rabbitmq');
const { verifyVNPayReturn } = require('../src/services/vnpayService');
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

describe('Payment Service - Step 1 Security Hardening Suite', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.INTERNAL_API_SECRET = 'internal_pay_secret_999';
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('Chặn 401/403 trên GET /api/v1/payments (chỉ ADMIN mới được xem toàn bộ giao dịch)', async () => {
    const unauth = await request(app).get('/api/v1/payments');
    expect(unauth.statusCode).toBe(401);

    const custToken = signToken('cust_1', 'CUSTOMER');
    const forbidden = await request(app)
      .get('/api/v1/payments')
      .set('Authorization', `Bearer ${custToken}`);
    expect(forbidden.statusCode).toBe(403);
  });

  it('Chặn 401 khi tạo link VNPay không có token và chặn 400 khi sửa amount nhỏ hơn tổng tiền thực của đơn hàng', async () => {
    const unauth = await request(app)
      .post('/api/v1/payments/create-vnpay-url')
      .send({ orderId: 'ord_500k', amount: 10000 });
    expect(unauth.statusCode).toBe(401);

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: { _id: 'ord_500k', customerId: 'cust_1', totalPrice: 500000 }
      })
    });

    const custToken = signToken('cust_1', 'CUSTOMER');
    const tampered = await request(app)
      .post('/api/v1/payments/create-vnpay-url')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ orderId: 'ord_500k', amount: 10000 });

    expect(tampered.statusCode).toBe(400);
    expect(Payment.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('Chặn callback vnpay-return nếu số tiền trả về không khớp với bản ghi Payment PENDING trong DB', async () => {
    Payment.findOne.mockResolvedValue({
      _id: 'pay_01',
      orderId: 'ord_500k',
      amount: 500000,
      status: 'PENDING'
    });
    verifyVNPayReturn.mockReturnValue({
      isValid: true,
      orderId: 'ord_500k',
      amount: 10000,
      responseCode: '00',
      transactionNo: 'VNP_999'
    });

    const res = await request(app).get('/api/v1/payments/vnpay-return?vnp_ResponseCode=00');
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain('payment=failed');
    expect(res.headers.location).toContain('amount_mismatch');
    expect(publishEvent).not.toHaveBeenCalled();
  });
});
