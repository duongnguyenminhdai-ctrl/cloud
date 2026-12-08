const request = require('supertest');
const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
function signTestJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload })).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

// 1. Mocking RabbitMQ và Model Delivery
jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn(),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

const mockDeliveryInstance = {
  _id: 'del_mock_123456789',
  orderId: 'order_test_999',
  driverName: null,
  status: 'FINDING_DRIVER',
  updatedAt: new Date('2026-11-04T00:00:00.000Z'),
  save: jest.fn().mockResolvedValue({
    _id: 'del_mock_123456789',
    orderId: 'order_test_999',
    driverName: null,
    status: 'FINDING_DRIVER',
    updatedAt: new Date('2026-11-04T00:00:00.000Z')
  })
};

jest.mock('../src/models/Delivery', () => {
  const MockDelivery = jest.fn().mockImplementation(() => mockDeliveryInstance);
  MockDelivery.findOne = jest.fn();
  MockDelivery.find = jest.fn();
  MockDelivery.findOneAndUpdate = jest.fn();
  return MockDelivery;
});

const { publishEvent, DEFAULT_EXCHANGE } = require('../src/rabbitmq');
const Delivery = require('../src/models/Delivery');
const { handlePaymentSuccess, handleOrderReady, handleOrderCancelled } = require('../src/workers/deliveryWorker');
const app = require('../app');

describe('Delivery Service - Unit Tests (Jest + Supertest)', () => {
  const custToken = signTestJwt({ userId: 'cust_deliv_1', role: 'CUSTOMER' });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ---------------------------------------------------------------------------
  // 1. Test GET /api/v1/deliveries/order/:orderId
  // ---------------------------------------------------------------------------
  describe('GET /api/v1/deliveries/order/:orderId', () => {
    it('Trả về thông tin tài xế và trạng thái giao hàng FINDING_DRIVER / DELIVERING (200)', async () => {
      Delivery.findOne.mockReturnValue({
        sort: jest.fn().mockResolvedValue({
          _id: 'del_mock_123456789',
          orderId: 'order_test_999',
          driverName: 'Nguyễn Văn Tài Xế',
          status: 'DELIVERING'
        })
      });

      const res = await request(app)
        .get('/api/v1/deliveries/order/order_test_999')
        .set('Authorization', `Bearer ${custToken}`);

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.orderId).toBe('order_test_999');
      expect(res.body.data.driverName).toBe('Nguyễn Văn Tài Xế');
      expect(res.body.data.status).toBe('DELIVERING');
      expect(Delivery.findOne).toHaveBeenCalledWith({ orderId: 'order_test_999' });
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Test Giả lập nhận tin nhắn RabbitMQ payment.success
  // ---------------------------------------------------------------------------
  describe('Worker RabbitMQ payment.success', () => {
    it('Đảm bảo hàm tự động khởi tạo đơn giao hàng mới trong delivery_db được kích hoạt', async () => {
      const incomingMessage = {
        orderId: 'order_test_999',
        amount: 250000,
        status: 'SUCCESS'
      };

      const result = await handlePaymentSuccess(incomingMessage);

      // Kiểm tra việc tạo instance Delivery và gọi save()
      expect(Delivery).toHaveBeenCalled();
      expect(mockDeliveryInstance.save).toHaveBeenCalledTimes(1);
      expect(result.status).toBe('FINDING_DRIVER');
      expect(result.orderId).toBe('order_test_999');

      // Kiểm tra event delivery.created được phát đi
      expect(publishEvent).toHaveBeenCalledTimes(1);
      expect(publishEvent).toHaveBeenCalledWith(
        DEFAULT_EXCHANGE,
        'delivery.created',
        expect.objectContaining({
          deliveryId: 'del_mock_123456789',
          orderId: 'order_test_999',
          status: 'FINDING_DRIVER'
        })
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Phương án B: Chỉ tạo Delivery khi nhận order.ready & đóng khi order.cancelled
  // ---------------------------------------------------------------------------
  describe('Phương án B - handleOrderReady & handleOrderCancelled & POST /simulate', () => {
    it('handleOrderReady tạo Delivery ở FINDING_DRIVER và chờ điều phối khi ENABLE_DELIVERY_SIMULATION != true', async () => {
      const prevSim = process.env.ENABLE_DELIVERY_SIMULATION;
      delete process.env.ENABLE_DELIVERY_SIMULATION;
      Delivery.findOne.mockResolvedValue(null);

      try {
        const res = await handleOrderReady({
          orderId: 'order_ready_777',
          restaurantName: 'Quán Phở',
          deliveryAddress: '99 Nguyễn Huệ'
        });

        expect(Delivery).toHaveBeenCalled();
        expect(mockDeliveryInstance.save).toHaveBeenCalledTimes(1);
        expect(res.status).toBe('FINDING_DRIVER');
      } finally {
        if (prevSim !== undefined) process.env.ENABLE_DELIVERY_SIMULATION = prevSim;
      }
    });

    it('handleOrderCancelled cập nhật chuyến FINDING_DRIVER sang CANCELLED', async () => {
      Delivery.findOne.mockResolvedValue({ _id: 'del_cancel_1', orderId: 'ord_c_1', status: 'FINDING_DRIVER' });
      Delivery.findOneAndUpdate.mockResolvedValue({ _id: 'del_cancel_1', orderId: 'ord_c_1', status: 'CANCELLED' });

      const updated = await handleOrderCancelled({ orderId: 'ord_c_1' });
      expect(Delivery.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'del_cancel_1', status: { $in: ['PENDING', 'FINDING_DRIVER', 'DRIVER_ASSIGNED'] } },
        expect.objectContaining({ $set: expect.objectContaining({ status: 'CANCELLED' }) }),
        { new: true }
      );
      expect(updated.status).toBe('CANCELLED');
    });

    it('POST /api/v1/deliveries/:id/simulate chặn CUSTOMER (403) và cho phép ADMIN (200)', async () => {
      const adminToken = signTestJwt({ userId: 'admin_1', role: 'ADMIN' });
      Delivery.findOne.mockResolvedValue({
        _id: 'del_sim_btn',
        orderId: 'ord_sim_btn',
        status: 'FINDING_DRIVER'
      });

      const forbiddenRes = await request(app)
        .post('/api/v1/deliveries/ord_sim_btn/simulate')
        .set('Authorization', `Bearer ${custToken}`)
        .send({});
      expect(forbiddenRes.statusCode).toBe(403);

      const okRes = await request(app)
        .post('/api/v1/deliveries/ord_sim_btn/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ step2Delay: 50000, step3Delay: 50000, step4Delay: 50000 });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.body.success).toBe(true);
    });
  });
});

