const request = require('supertest');
const crypto = require('crypto');
const mongoose = require('mongoose');

jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn(),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

let mockOrders = [];

jest.mock('../src/models/Order', () => {
  const MockOrder = jest.fn().mockImplementation(function (data) {
    Object.assign(this, {
      _id: `ord_s2_${mockOrders.length + 1}`,
      status: 'PENDING',
      settlement: null,
      createdAt: new Date(),
      ...data
    });
    this.save = jest.fn().mockImplementation(async () => {
      const idx = mockOrders.findIndex((o) => String(o._id) === String(this._id));
      if (idx >= 0) mockOrders[idx] = this;
      else mockOrders.push(this);
      return this;
    });
    return this;
  });

  MockOrder.findById = jest.fn().mockImplementation(async (id) => {
    return mockOrders.find((o) => String(o._id) === String(id)) || null;
  });

  MockOrder.find = jest.fn().mockImplementation(() => ({
    sort: () => ({
      skip: () => ({
        limit: async () => mockOrders
      })
    })
  }));

  MockOrder.updateMany = jest.fn().mockResolvedValue({ modifiedCount: 2 });
  return MockOrder;
});

const Order = require('../src/models/Order');
const orderController = require('../src/controllers/orderController');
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

describe('Order Service - Step 2 Architecture & Lifecycle Suite', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    mockOrders = [];
    process.env.INTERNAL_API_SECRET = 'internal_step2_secret';
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('GET /orders/:id & GET /orders KHÔNG tự ý biến đơn PENDING quá 45 giây thành DELIVERED', async () => {
    const custToken = signToken('cust_wait_vnpay', 'CUSTOMER');
    const twoMinutesAgo = new Date(Date.now() - 120 * 1000);

    const pendingOrder = new Order({
      _id: 'ord_pending_vnpay_120s',
      customerId: 'cust_wait_vnpay',
      restaurantId: 'rest_01',
      items: [{ name: 'Bún Chả', price: 50000, quantity: 1 }],
      totalPrice: 66000,
      paymentMethod: 'VNPAY',
      status: 'PENDING',
      createdAt: twoMinutesAgo
    });
    await pendingOrder.save();
    Order.updateMany.mockClear();

    const detailRes = await request(app)
      .get('/api/v1/orders/ord_pending_vnpay_120s')
      .set('Authorization', `Bearer ${custToken}`);

    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.body.data.status).toBe('PENDING');
    expect(detailRes.body.data.driver_info?.name).toBeFalsy();

    const listRes = await request(app)
      .get('/api/v1/orders')
      .set('Authorization', `Bearer ${custToken}`);

    expect(listRes.statusCode).toBe(200);
    expect(Order.updateMany).not.toHaveBeenCalled();
  });

  it('POST /orders/cleanup-stale chỉ hủy (CANCELLED) các đơn VNPay PENDING treo quá 15 phút, tuyệt đối không gán DELIVERED', async () => {
    const adminToken = signToken('admin_01', 'ADMIN');

    const res = await request(app)
      .post('/api/v1/orders/cleanup-stale')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.statusCode).toBe(200);
    expect(Order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'PENDING',
        paymentMethod: 'VNPAY'
      }),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'CANCELLED' })
      })
    );
  });

  it('POST /orders tự động tính và lưu snapshot settlement vào bản ghi Order (Single Source of Truth)', async () => {
    const custToken = signToken('cust_settle_01', 'CUSTOMER');

    global.fetch = jest.fn().mockImplementation(async (url) => {
      if (String(url).includes('/api/v1/vouchers/internal/redeem')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              voucher_code: 'QUANGIAM20',
              issuer_type: 'STORE',
              discount_type: 'FIXED_AMOUNT',
              discount_value: 20000,
              discount_amount: 20000
            }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const res = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        restaurantId: 'rest_settle_01',
        items: [{ name: 'Cơm Tấm Sườn', price: 100000, quantity: 1 }],
        voucherCode: 'QUANGIAM20',
        shippingFee: 16000
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.data.settlement).toBeDefined();
    expect(res.body.data.settlement.taxableRevenue).toBe(80000);
    expect(res.body.data.settlement.netMerchant).toBe(58800);
  });

  it('creditUserCoins không gọi mongoose.connection.useDb chéo sang auth_db', async () => {
    const useDbSpy = jest.spyOn(mongoose.connection, 'useDb');
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, coins: 3000 })
    });

    const coins = await orderController.creditUserCoins('usr_1', 1000, 'TEST', 'ord_1');
    expect(coins).toBe(3000);
    expect(useDbSpy).not.toHaveBeenCalled();
    useDbSpy.mockRestore();
  });
});
