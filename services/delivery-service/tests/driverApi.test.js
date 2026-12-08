const request = require('supertest');
const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
function signTestJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload })).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

// Mock Models và RabbitMQ
jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn(),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

const mockDeliveryDoc = {
  _id: '65f1234567890abcdef12345',
  order_id: 'order_test_driver_777',
  orderId: 'order_test_driver_777',
  status: 'FINDING_DRIVER',
  driver_name: null,
  driver_phone: null,
  driver_vehicle: null,
  current_location: { lat: 10.7769, lng: 106.7009 },
  created_at: new Date(),
  updated_at: new Date(),
  save: jest.fn().mockResolvedValue(this)
};

jest.mock('../src/models/Delivery', () => {
  const MockDelivery = jest.fn().mockImplementation(() => ({
    _id: '65f1234567890abcdef12345',
    order_id: 'order_test_driver_777',
    orderId: 'order_test_driver_777',
    status: 'FINDING_DRIVER',
    save: jest.fn().mockResolvedValue({
      _id: '65f1234567890abcdef12345',
      order_id: 'order_test_driver_777',
      orderId: 'order_test_driver_777',
      status: 'FINDING_DRIVER'
    })
  }));
  MockDelivery.findOne = jest.fn();
  MockDelivery.findById = jest.fn();
  MockDelivery.find = jest.fn();
  MockDelivery.findOneAndUpdate = jest.fn();
  MockDelivery.deleteMany = jest.fn();
  return MockDelivery;
});

const app = require('../app');
const Delivery = require('../src/models/Delivery');
const { publishEvent, DEFAULT_EXCHANGE } = require('../src/rabbitmq');
const { startDeliverySimulation } = require('../src/workers/deliveryWorker');

describe('Driver API Endpoints & Evolutionary Architecture Tests', () => {
  const custToken = signTestJwt({ userId: 'cust_driver_test_1', role: 'CUSTOMER' });
  const driverToken = signTestJwt({ userId: '65f999999999999999999999', role: 'DRIVER' });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ---------------------------------------------------------------------------
  // 1. GET /api/v1/deliveries/track/:order_id
  // ---------------------------------------------------------------------------
  describe('GET /api/v1/deliveries/track/:order_id', () => {
    it('Khách hàng theo dõi realtime tiến trình giao hàng thành công (200)', async () => {
      Delivery.findOne.mockResolvedValue({
        _id: '65f1234567890abcdef12345',
        order_id: 'order_test_driver_777',
        orderId: 'order_test_driver_777',
        status: 'DRIVER_ASSIGNED',
        driver_name: 'Trần Văn Vận Chuyển (Đối tác Cloud)',
        current_location: { lat: 10.7769, lng: 106.7009 }
      });

      const res = await request(app)
        .get('/api/v1/deliveries/track/order_test_driver_777')
        .set('Authorization', `Bearer ${custToken}`);

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.orderId).toBe('order_test_driver_777');
      expect(res.body.data.status).toBe('DRIVER_ASSIGNED');
    });

    it('Báo lỗi 404 nếu không tìm thấy thông tin chuyến giao', async () => {
      Delivery.findOne.mockResolvedValue(null);

      const res = await request(app)
        .get('/api/v1/deliveries/track/order_not_found')
        .set('Authorization', `Bearer ${custToken}`);

      expect(res.statusCode).toBe(404);
      expect(res.body.success).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. PATCH /api/v1/deliveries/:id/accept (Tài xế nhận cuốc)
  // ---------------------------------------------------------------------------
  describe('PATCH /api/v1/deliveries/:id/accept', () => {
    it('Chặn 401/403 nếu khách hàng thường hoặc chưa đăng nhập gọi API tài xế', async () => {
      const unauth = await request(app).patch('/api/v1/deliveries/order_test_driver_777/accept');
      expect(unauth.statusCode).toBe(401);

      const forbidden = await request(app)
        .patch('/api/v1/deliveries/order_test_driver_777/accept')
        .set('Authorization', `Bearer ${custToken}`);
      expect(forbidden.statusCode).toBe(403);
    });

    it('Tài xế nhận cuốc: chuyển FINDING_DRIVER sang DRIVER_ASSIGNED và phát event RabbitMQ (200)', async () => {
      Delivery.findOneAndUpdate.mockResolvedValue({
        _id: '65f1234567890abcdef12345',
        order_id: 'order_test_driver_777',
        orderId: 'order_test_driver_777',
        status: 'DRIVER_ASSIGNED',
        driver_name: 'Nguyễn Văn Tài Xế Thực',
        driver_phone: '0933 888 999',
        driver_vehicle: 'Exciter • 59-X1 999.99'
      });

      const res = await request(app)
        .patch('/api/v1/deliveries/order_test_driver_777/accept')
        .set('Authorization', `Bearer ${driverToken}`)
        .send({
          driver_name: 'Nguyễn Văn Tài Xế Thực',
          driver_phone: '0933 888 999',
          driver_vehicle: 'Exciter • 59-X1 999.99'
        });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('DRIVER_ASSIGNED');
      expect(Delivery.findOneAndUpdate).toHaveBeenCalled();
      expect(publishEvent).toHaveBeenCalledWith(
        DEFAULT_EXCHANGE,
        'delivery.driver_assigned',
        expect.objectContaining({
          orderId: 'order_test_driver_777',
          status: 'DRIVER_ASSIGNED'
        })
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 3. PATCH /api/v1/deliveries/:id/pick-up (Tài xế lấy món)
  // ---------------------------------------------------------------------------
  describe('PATCH /api/v1/deliveries/:id/pick-up', () => {
    it('Xác nhận đã lấy món: chuyển trạng thái sang DELIVERING (200)', async () => {
      Delivery.findOneAndUpdate.mockResolvedValue({
        _id: '65f1234567890abcdef12345',
        order_id: 'order_test_driver_777',
        orderId: 'order_test_driver_777',
        status: 'DELIVERING'
      });

      const res = await request(app)
        .patch('/api/v1/deliveries/order_test_driver_777/pick-up')
        .set('Authorization', `Bearer ${driverToken}`);

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('DELIVERING');
      expect(publishEvent).toHaveBeenCalledWith(
        DEFAULT_EXCHANGE,
        'delivery.delivering',
        expect.objectContaining({
          orderId: 'order_test_driver_777',
          status: 'DELIVERING'
        })
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 4. PATCH /api/v1/deliveries/:id/complete (Tài xế hoàn tất đơn hàng)
  // ---------------------------------------------------------------------------
  describe('PATCH /api/v1/deliveries/:id/complete', () => {
    it('Xác nhận giao thành công: chuyển sang COMPLETED và bắn sự kiện delivery.completed (200)', async () => {
      Delivery.findOneAndUpdate.mockResolvedValue({
        _id: '65f1234567890abcdef12345',
        order_id: 'order_test_driver_777',
        orderId: 'order_test_driver_777',
        status: 'COMPLETED'
      });

      const res = await request(app)
        .patch('/api/v1/deliveries/order_test_driver_777/complete')
        .set('Authorization', `Bearer ${driverToken}`);

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.status).toBe('COMPLETED');
      expect(publishEvent).toHaveBeenCalledWith(
        DEFAULT_EXCHANGE,
        'delivery.completed',
        expect.objectContaining({
          orderId: 'order_test_driver_777',
          status: 'COMPLETED'
        })
      );
      expect(publishEvent).toHaveBeenCalledWith(
        DEFAULT_EXCHANGE,
        'order.completed',
        expect.objectContaining({
          orderId: 'order_test_driver_777',
          status: 'DELIVERED'
        })
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 5. PATCH /api/v1/deliveries/:id/location (Cập nhật tọa độ GPS)
  // ---------------------------------------------------------------------------
  describe('PATCH /api/v1/deliveries/:id/location', () => {
    it('Cập nhật tọa độ GPS thời gian thực (lat, lng) thành công (200)', async () => {
      Delivery.findOneAndUpdate.mockResolvedValue({
        _id: '65f1234567890abcdef12345',
        order_id: 'order_test_driver_777',
        current_location: { lat: 10.7788, lng: 106.7022 }
      });

      const res = await request(app)
        .patch('/api/v1/deliveries/order_test_driver_777/location')
        .set('Authorization', `Bearer ${driverToken}`)
        .send({ lat: 10.7788, lng: 106.7022 });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.current_location).toEqual({ lat: 10.7788, lng: 106.7022 });
    });

    it('Báo lỗi 400 nếu truyền tọa độ không hợp lệ', async () => {
      const res = await request(app)
        .patch('/api/v1/deliveries/order_test_driver_777/location')
        .set('Authorization', `Bearer ${driverToken}`)
        .send({ lat: 'khong_phai_so', lng: 106.7022 });

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // 6. Simulation Toggle: ENABLE_DELIVERY_SIMULATION=false
  // ---------------------------------------------------------------------------
  describe('Simulation Toggle: ENABLE_DELIVERY_SIMULATION=false', () => {
    it('Đơn hàng dừng lại ở FINDING_DRIVER và không chạy timer khi simulation bị tắt', async () => {
      jest.useFakeTimers();

      const savedDoc = await startDeliverySimulation('order_manual_driver_999', {
        enableSimulation: false
      });

      expect(savedDoc.status).toBe('FINDING_DRIVER');

      // Chạy qua 30 giây thời gian giả lập
      await jest.advanceTimersByTimeAsync(30000);

      // Vì simulation bị tắt, findOneAndUpdate không được gọi cho bước gán tài xế tự động
      expect(Delivery.findOneAndUpdate).not.toHaveBeenCalled();

      jest.useRealTimers();
    });
  });

  // ---------------------------------------------------------------------------
  // 7. Admin Delete & Auto-Heal Stuck Delivery (DELETE /api/v1/deliveries/:id)
  // ---------------------------------------------------------------------------
  describe('Admin Delete & Auto-Heal Stuck Delivery', () => {
    const adminToken = signTestJwt({ userId: 'admin_delivery_1', role: 'ADMIN' });
    const nativeFetch = global.fetch;

    afterEach(() => {
      global.fetch = nativeFetch;
    });

    it('Chặn 403 nếu tài khoản không phải ADMIN khi xóa vận đơn', async () => {
      const res = await request(app)
        .delete('/api/v1/deliveries/order_stuck_001')
        .set('Authorization', `Bearer ${driverToken}`);

      expect(res.statusCode).toBe(403);
    });

    it('Admin xóa vận đơn bị kẹt DELIVERED và tự đồng bộ order-service về DELIVERED', async () => {
      const originalFetch = global.fetch;
      global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
      Delivery.findOne.mockResolvedValue({
        _id: 'del_stuck_1',
        orderId: 'order_stuck_001',
        status: 'DELIVERED',
        driverInfo: { name: 'Trần Văn Vận Chuyển (Đối tác Cloud)' }
      });
      Delivery.deleteMany.mockResolvedValue({ deletedCount: 1 });

      const res = await request(app)
        .delete('/api/v1/deliveries/order_stuck_001')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.deletedCount).toBe(1);
      expect(res.body.syncedOrderStatus).toBe('DELIVERED');
      expect(Delivery.deleteMany).toHaveBeenCalled();
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/orders/internal/order_stuck_001/sync-delivery-status'),
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('"DELIVERED"')
        })
      );
      global.fetch = originalFetch;
    });

    it('Nhận cuốc gặp đơn đã DELIVERED sẽ trả 409 đồng thời tự đồng bộ lại order-service', async () => {
      const originalFetch = global.fetch;
      global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
      Delivery.findOne.mockResolvedValue({
        _id: 'del_stuck_2',
        orderId: 'order_stuck_002',
        status: 'DELIVERED',
        driverInfo: { name: 'Tài xế Test' }
      });

      const res = await request(app)
        .patch('/api/v1/deliveries/order_stuck_002/accept')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});

      expect(res.statusCode).toBe(409);
      expect(res.body.message).toContain('DELIVERED');
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/orders/internal/order_stuck_002/sync-delivery-status'),
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('"DELIVERED"')
        })
      );
      global.fetch = originalFetch;
    });
  });
});

