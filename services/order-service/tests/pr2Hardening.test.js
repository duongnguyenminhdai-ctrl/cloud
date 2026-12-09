const request = require('supertest');
const crypto = require('crypto');

jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn().mockResolvedValue(true),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

let mockOrders = [];

jest.mock('../src/models/Order', () => {
  const MockOrder = jest.fn().mockImplementation(function (data) {
    Object.assign(this, {
      _id: `507f1f77bcf86cd7994390${String(mockOrders.length + 10).padStart(2, '0')}`,
      status: 'PENDING',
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

  MockOrder.findOne = jest.fn().mockResolvedValue(null);
  MockOrder.findById = jest.fn().mockImplementation(async (id) => {
    return mockOrders.find((o) => String(o._id) === String(id)) || null;
  });
  MockOrder.findOneAndUpdate = jest.fn().mockImplementation(async (filter, update) => {
    const idx = mockOrders.findIndex((o) => {
      if (filter._id && String(o._id) !== String(filter._id)) return false;
      if (filter.status && typeof filter.status === 'object') {
        if (filter.status.$in && !filter.status.$in.includes(o.status)) return false;
        if (filter.status.$nin && filter.status.$nin.includes(o.status)) return false;
        if (filter.status.$ne !== undefined && o.status === filter.status.$ne) return false;
      }
      if (filter.coinsRefunded && filter.coinsRefunded.$ne !== undefined && o.coinsRefunded === filter.coinsRefunded.$ne) {
        return false;
      }
      if (filter.voucherReleased && filter.voucherReleased.$ne !== undefined && o.voucherReleased === filter.voucherReleased.$ne) {
        return false;
      }
      return true;
    });
    if (idx < 0) return null;
    if (update && update.$set) {
      Object.assign(mockOrders[idx], update.$set);
    }
    return mockOrders[idx];
  });
  return MockOrder;
});

const Order = require('../src/models/Order');
const { applyTransitionByEvent } = require('../src/workers/orderEventWorker');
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

describe('Order Service - PR #2 Hardening & Phương án B State Machine', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockOrders = [];
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
  });

  it('POST /orders chặn 400 nếu paymentMethod không nằm trong whitelist VNPAY/COD (chống MOCK bypass)', async () => {
    const token = signToken('cust_whitelist_01', 'CUSTOMER');
    const res = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({
        restaurantId: 'rest_01',
        items: [{ name: 'Phở Bò', price: 50000, quantity: 1 }],
        paymentMethod: 'MOCK'
      });

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('POST /orders chặn 400 nếu shippingFee âm và tự đặt paymentStatus=PAID cho đơn VNPAY 0đ (vẫn giữ PENDING bếp)', async () => {
    const token = signToken('cust_zero_01', 'CUSTOMER');

    const badShipRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({
        restaurantId: 'rest_01',
        items: [{ name: 'Phở Bò', price: 50000, quantity: 1 }],
        shippingFee: -5000,
        paymentMethod: 'VNPAY'
      });
    expect(badShipRes.statusCode).toBe(400);

    const zeroRes = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .send({
        restaurantId: 'rest_01',
        items: [{ name: 'Phở Bò', price: 50000, quantity: 1 }],
        totalPrice: 0,
        paymentMethod: 'VNPAY'
      });
    expect(zeroRes.statusCode).toBe(201);
    expect(zeroRes.body.data.status).toBe('PENDING');
    expect(zeroRes.body.data.paymentStatus).toBe('PAID');
  });

  it('orderEventWorker giữ nguyên status=PENDING khi nhận payment.success/order.paid (Phương án B) và chặn ghi đè lùi DELIVERED/CANCELLED', async () => {
    const orderId = '507f1f77bcf86cd799439099';
    const order = new Order({
      _id: orderId,
      customerId: 'cust_sm_01',
      restaurantId: 'rest_sm_01',
      status: 'PENDING',
      paymentMethod: 'VNPAY',
      paymentStatus: 'UNPAID'
    });
    await order.save();

    // 1. payment.success chỉ đánh dấu PAID, KHÔNG nhảy cóc sang FINDING_DRIVER
    const afterPaid = await applyTransitionByEvent('payment.success', { orderId });
    expect(afterPaid.paymentStatus).toBe('PAID');
    expect(afterPaid.status).toBe('PENDING');

    // 2. COD order.paid (isCod=true) không tự gán paymentStatus='PAID'
    order.paymentMethod = 'COD';
    order.paymentStatus = 'COD';
    await applyTransitionByEvent('order.paid', { orderId, isCod: true, status: 'COD_PENDING' });
    expect(order.paymentStatus).toBe('COD');

    // 3. Cho phép chuyển tiến bình thường khi bếp hoàn tất -> DELIVERED -> chặn regression về DELIVERING/driver_assigned
    order.status = 'FINDING_DRIVER';
    const assigned = await applyTransitionByEvent('delivery.driver_assigned', {
      orderId,
      driverInfo: { name: 'Tài xế Test' }
    });
    expect(assigned.status).toBe('DRIVER_ASSIGNED');

    const completed = await applyTransitionByEvent('order.completed', { orderId });
    expect(completed.status).toBe('DELIVERED');

    const regressed = await applyTransitionByEvent('delivery.delivering', { orderId });
    expect(regressed).toBeNull();
    expect(order.status).toBe('DELIVERED');

    const lateFailed = await applyTransitionByEvent('payment.failed', { orderId });
    expect(lateFailed).toBeNull();
    expect(order.status).toBe('DELIVERED');
  });

  it('POST /orders trừ đúng FREESHIP50 (-15k) vào phí ship (24k -> 9k), giữ nguyên trần 70k Xu cho món 70k và không ảnh hưởng quyết toán quán', async () => {
    const mongoose = require('mongoose');
    const prevReadyState = mongoose.connection.readyState;
    const prevFetch = global.fetch;

    Object.defineProperty(mongoose.connection, 'readyState', { value: 1, configurable: true });
    let capturedRedeemBody = null;
    let capturedCoinsBody = null;

    global.fetch = jest.fn(async (url, opts = {}) => {
      const target = String(url);
      if (target.includes('/api/v1/stores/internal/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              _id: 'rest_ship_01',
              name: 'DFOOD',
              status: 'ACTIVE',
              isActive: true,
              operatingStatus: { isOpen: true, isBusy: false },
              menuItems: [{ _id: 'dish_1', name: 'burger', price: 70000 }]
            }
          })
        };
      }
      if (target.includes('/api/v1/vouchers/internal/redeem')) {
        capturedRedeemBody = JSON.parse(opts.body || '{}');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              voucher_code: 'FREESHIP50',
              issuer_type: 'PLATFORM',
              discount_type: 'FREE_SHIPPING',
              apply_to: 'SHIPPING',
              is_shipping_voucher: true,
              discount_amount: 15000,
              shipping_discount: 15000,
              food_discount: 0
            }
          })
        };
      }
      if (target.includes('/api/v1/auth/internal/coins/deduct')) {
        capturedCoinsBody = JSON.parse(opts.body || '{}');
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, coins: 77000 })
        };
      }
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    });

    try {
      const token = signToken('cust_freeship_01', 'CUSTOMER');
      const res = await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${token}`)
        .send({
          restaurantId: 'rest_ship_01',
          restaurantName: 'DFOOD',
          items: [{ menuItemId: 'dish_1', name: 'burger', price: 70000, quantity: 1 }],
          shippingFee: 24000,
          voucherCode: 'FREESHIP50',
          coinDiscount: 70000,
          paymentMethod: 'VNPAY'
        });

      expect(res.statusCode).toBe(201);
      expect(capturedRedeemBody.shipping_fee).toBe(24000);
      expect(capturedCoinsBody.amount).toBe(70000);
      expect(res.body.data.voucherApplyTo).toBe('SHIPPING');
      expect(res.body.data.shippingFee).toBe(24000);
      expect(res.body.data.shippingDiscount).toBe(15000);
      expect(res.body.data.coinDiscount).toBe(70000);
      expect(res.body.data.storeVoucherDiscount).toBe(0);
      expect(res.body.data.totalPrice).toBe(9000);
    } finally {
      Object.defineProperty(mongoose.connection, 'readyState', { value: prevReadyState, configurable: true });
      global.fetch = prevFetch;
    }
  });
});
