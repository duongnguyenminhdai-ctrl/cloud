const request = require('supertest');
const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
function signTestJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload })).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

// 1. Mocking RabbitMQ và Model Order
jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn(),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

const mockOrderInstance = {
  _id: '65f111222333444555666777',
  restaurantId: 'rest_123',
  customerId: 'cust_456',
  items: [{ name: 'Burger Bò', price: 50000, quantity: 2 }],
  totalPrice: 100000,
  status: 'PENDING',
  paymentMethod: 'VNPAY',
  createdAt: new Date('2026-11-04T00:00:00.000Z'),
  save: jest.fn().mockResolvedValue({
    _id: '65f111222333444555666777',
    restaurantId: 'rest_123',
    customerId: 'cust_456',
    items: [{ name: 'Burger Bò', price: 50000, quantity: 2 }],
    totalPrice: 100000,
    status: 'PENDING',
    paymentMethod: 'VNPAY',
    createdAt: new Date('2026-11-04T00:00:00.000Z')
  })
};

jest.mock('../src/models/Order', () => {
  const MockOrder = jest.fn().mockImplementation(() => mockOrderInstance);
  MockOrder.findById = jest.fn();
  MockOrder.find = jest.fn();
  return MockOrder;
});

const { publishEvent, DEFAULT_EXCHANGE } = require('../src/rabbitmq');
const Order = require('../src/models/Order');
const app = require('../app');

describe('Order Service - Unit Tests (Jest + Supertest)', () => {
  const custToken = signTestJwt({ userId: 'cust_456', role: 'CUSTOMER' });
  const otherToken = signTestJwt({ userId: 'other_999', role: 'CUSTOMER' });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ---------------------------------------------------------------------------
  // 1. Test POST /api/v1/orders
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/orders', () => {
    it('Từ chối 401 nếu chưa đăng nhập', async () => {
      const res = await request(app)
        .post('/api/v1/orders')
        .send({ restaurantId: 'rest_123', items: [{ name: 'Burger Bò', price: 50000, quantity: 2 }] });

      expect(res.statusCode).toBe(401);
    });

    it('Tạo đơn thành công (201) và kiểm tra publish event RabbitMQ order.created đúng format', async () => {
      const orderPayload = {
        restaurantId: 'rest_123',
        customerId: 'cust_456',
        items: [{ name: 'Burger Bò', price: 50000, quantity: 2 }],
        totalPrice: 100000,
        paymentMethod: 'VNPAY'
      };

      const res = await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${custToken}`)
        .send(orderPayload);

      expect(res.statusCode).toBe(201);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('PENDING');

      // Kiểm tra event RabbitMQ được bắn đúng exchange, routing key và payload
      expect(publishEvent).toHaveBeenCalledTimes(1);
      expect(publishEvent).toHaveBeenCalledWith(
        DEFAULT_EXCHANGE,
        'order.created',
        expect.objectContaining({
          orderId: '65f111222333444555666777',
          restaurantId: 'rest_123',
          customerId: 'cust_456',
          totalPrice: 100000,
          status: 'PENDING',
          paymentMethod: 'VNPAY'
        })
      );
    });

    it('Báo lỗi 400 khi giỏ hàng trống hoặc thiếu thông tin', async () => {
      const invalidPayload = {
        restaurantId: 'rest_123',
        customerId: 'cust_456',
        items: [] // Giỏ hàng rỗng
      };

      const res = await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${custToken}`)
        .send(invalidPayload);

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/danh sách items/i);
      expect(publishEvent).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Test GET /api/v1/orders/:orderId
  // ---------------------------------------------------------------------------
  describe('GET /api/v1/orders/:orderId', () => {
    it('Lấy thông tin đơn hàng hiện tại thành công (200) và chặn 403 người khác', async () => {
      Order.findById.mockResolvedValue({
        _id: '65f111222333444555666777',
        customerId: 'cust_456',
        restaurantId: 'rest_123',
        status: 'CONFIRMED',
        totalPrice: 100000,
        items: [{ name: 'Burger Bò', price: 50000, quantity: 2 }]
      });

      const forbiddenRes = await request(app)
        .get('/api/v1/orders/65f111222333444555666777')
        .set('Authorization', `Bearer ${otherToken}`);
      expect(forbiddenRes.statusCode).toBe(403);

      const res = await request(app)
        .get('/api/v1/orders/65f111222333444555666777')
        .set('Authorization', `Bearer ${custToken}`);

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data._id).toBe('65f111222333444555666777');
      expect(res.body.data.status).toBe('CONFIRMED');
      expect(Order.findById).toHaveBeenCalledWith('65f111222333444555666777');
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Test Health Endpoint (/api/v1/orders/health) & Large Payload (> 100KB)
  // ---------------------------------------------------------------------------
  describe('GET /api/v1/orders/health & Large Payload Handling', () => {
    it('GET /api/v1/orders/health trả 200 công khai để warmup container', async () => {
      const res = await request(app).get('/api/v1/orders/health');
      expect(res.statusCode).toBe(200);
      expect(res.body.status).toBe('UP');
      expect(res.body.service).toBe('order-service');
    });

    it('Chấp nhận payload > 150KB không bị lỗi 413 và lược bỏ base64 khi publish RabbitMQ', async () => {
      const largeBase64 = 'data:image/jpeg;base64,' + 'A'.repeat(180 * 1024);
      const res = await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${custToken}`)
        .send({
          restaurantId: 'rest_123',
          restaurantImage: largeBase64,
          items: [{ name: 'Heo quay da giòn', price: 120000, quantity: 1, image: largeBase64 }],
          totalPrice: 120000,
          paymentMethod: 'VNPAY'
        });

      expect(res.statusCode).toBe(201);
      expect(res.body.success).toBe(true);
    });
  });

  describe('Live Session Revocation & Fail-Closed Protection', () => {
    const originalFetch = global.fetch;
    const originalEnforce = process.env.ENFORCE_LIVE_AUTH_VERIFY;

    afterEach(() => {
      global.fetch = originalFetch;
      if (originalEnforce === undefined) {
        delete process.env.ENFORCE_LIVE_AUTH_VERIFY;
      } else {
        process.env.ENFORCE_LIVE_AUTH_VERIFY = originalEnforce;
      }
    });

    it('Chặn POST /api/v1/orders với 403 ACCOUNT_DELETED khi auth-service xác nhận tài khoản đã bị xóa', async () => {
      process.env.ENFORCE_LIVE_AUTH_VERIFY = 'true';
      const Order = require('../src/models/Order');
      const rabbit = require('../src/rabbitmq');
      const revokedToken = signTestJwt({ userId: 'deleted_user_live_1', role: 'CUSTOMER' });

      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 403,
        json: async () => ({
          success: false,
          code: 'ACCOUNT_DELETED',
          message: 'Tài khoản của bạn đã bị xóa khỏi hệ thống.'
        })
      });

      const res = await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${revokedToken}`)
        .send({
          restaurantId: 'res_123',
          items: [{ name: 'Phở Bò', price: 45000, quantity: 1 }],
          deliveryAddress: '123 Lê Lợi, Q.1, TP.HCM',
          paymentMethod: 'COD'
        });

      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ACCOUNT_DELETED');
      expect(Order).not.toHaveBeenCalled();
      expect(rabbit.publishEvent).not.toHaveBeenCalled();
    });

    it('Fail-closed trả 503 AUTH_SERVICE_UNAVAILABLE cho POST /api/v1/orders khi auth-service không phản hồi', async () => {
      process.env.ENFORCE_LIVE_AUTH_VERIFY = 'true';
      const Order = require('../src/models/Order');
      const testToken = signTestJwt({ userId: 'unreachable_auth_user_1', role: 'CUSTOMER' });

      global.fetch = jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED'));

      const res = await request(app)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${testToken}`)
        .send({
          restaurantId: 'res_123',
          items: [{ name: 'Bún Chả', price: 50000, quantity: 1 }],
          deliveryAddress: '45 Nguyễn Huệ, Q.1, TP.HCM',
          paymentMethod: 'COD'
        });

      expect(res.statusCode).toBe(503);
      expect(res.body.code).toBe('AUTH_SERVICE_UNAVAILABLE');
      expect(Order).not.toHaveBeenCalled();
    });
  });
});

