const request = require('supertest');
const crypto = require('crypto');

jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn().mockResolvedValue(true),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

const mockWaitDelivery = {
  _id: 'del_auto_1',
  orderId: 'ord_auto_1',
  order_id: 'ord_auto_1',
  status: 'FINDING_DRIVER',
  updatedAt: new Date()
};

jest.mock('../src/models/Delivery', () => {
  const MockDelivery = jest.fn().mockImplementation(function (data = {}) {
    Object.assign(this, { _id: 'del_new_auto', status: 'FINDING_DRIVER', ...data });
    this.save = jest.fn().mockResolvedValue(this);
    return this;
  });
  MockDelivery.find = jest.fn().mockImplementation(() => ({
    limit: jest.fn().mockResolvedValue([mockWaitDelivery])
  }));
  MockDelivery.findOne = jest.fn().mockImplementation(async (filter) => {
    const conds = filter?.$or || [];
    const hit = conds.some((c) => c.orderId === 'ord_auto_1' || c.order_id === 'ord_auto_1');
    return hit ? mockWaitDelivery : null;
  });
  MockDelivery.findById = jest.fn().mockResolvedValue(null);
  MockDelivery.findOneAndUpdate = jest.fn().mockResolvedValue(mockWaitDelivery);
  return MockDelivery;
});

const app = require('../app');
const { clearAutoSimulationCache } = require('../src/utils/autoSimulationConfig');
const { handleOrderReady, cancelDeliverySimulation } = require('../src/workers/deliveryWorker');

function signJwt(payload, secret = process.env.JWT_SECRET || 'super_secret_jwt_key_123') {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

describe('Delivery Service - Auto Simulation Toggle & Auth Verification', () => {
  const adminToken = signJwt({ userId: 'admin_1', role: 'ADMIN' });
  const custToken = signJwt({ userId: 'cust_1', role: 'CUSTOMER' });

  beforeEach(() => {
    jest.clearAllMocks();
    clearAutoSimulationCache();
    delete process.env.ENABLE_DELIVERY_SIMULATION;
  });

  afterEach(() => {
    cancelDeliverySimulation('ord_auto_1');
    cancelDeliverySimulation('ord_new_auto');
  });

  it('Chặn 401 khi không có token/token sai và chặn 403 khi CUSTOMER gọi API auto-simulation', async () => {
    const noTok = await request(app).get('/api/v1/deliveries/auto-simulation');
    expect(noTok.statusCode).toBe(401);

    const badTok = await request(app)
      .get('/api/v1/deliveries/auto-simulation')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(badTok.statusCode).toBe(401);

    const forbidden = await request(app)
      .put('/api/v1/deliveries/auto-simulation')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ enabled: true });
    expect(forbidden.statusCode).toBe(403);
  });

  it('ADMIN bật/tắt Tài xế tự động thành công, tự kích hoạt mô phỏng cho đơn FINDING_DRIVER đang chờ và đơn mới', async () => {
    const initialRes = await request(app)
      .get('/api/v1/deliveries/auto-simulation')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(initialRes.statusCode).toBe(200);
    expect(initialRes.body.enabled).toBe(false);

    // Bật Tài xế tự động -> kích hoạt mô phỏng cho đơn FINDING_DRIVER đang chờ
    jest.useFakeTimers();
    try {
      const onRes = await request(app)
        .put('/api/v1/deliveries/auto-simulation')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ enabled: true });
      expect(onRes.statusCode).toBe(200);
      expect(onRes.body.enabled).toBe(true);
      expect(onRes.body.triggeredCount).toBe(1);

      // Đơn mới order.ready tự nhận cấu hình autoSim = true
      const created = await handleOrderReady({
        orderId: 'ord_new_auto',
        restaurantName: 'Quán Test',
        deliveryAddress: 'Q1'
      });
      expect(created).toBeTruthy();

      // Tắt lại Tài xế tự động
      const offRes = await request(app)
        .put('/api/v1/deliveries/auto-simulation')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ enabled: false });
      expect(offRes.statusCode).toBe(200);
      expect(offRes.body.enabled).toBe(false);
    } finally {
      jest.clearAllTimers();
      jest.useRealTimers();
    }
  });
});
