/**
 * ==============================================================================
 * CROSS-SERVICE ZERO-useDb, PHƯƠNG ÁN B & STATE MACHINE E2E TEST SUITE
 *
 * Khởi chạy thật cả 5 Express Apps (auth, restaurant, order, payment, delivery)
 * trên cổng HTTP ephemeral (127.0.0.1:0) + In-Memory RabbitMQ Event Bus.
 * Mọi tương tác giữa các service (trừ Xu, trừ lượt Voucher, kiểm tra Menu/Owner,
 * đồng bộ Delivery -> Order) đều chạy qua HTTP Internal APIs thật (KHÔNG useDb).
 * ==============================================================================
 */

const path = require('path');
const fs = require('fs');
const http = require('http');
const EventEmitter = require('events');
const request = require('supertest');
const crypto = require('crypto');
const qs = require('qs');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
const INTERNAL_SECRET = process.env.INTERNAL_SERVICE_SECRET || 'cross_service_internal_secret_2026';

process.env.JWT_SECRET = JWT_SECRET;
process.env.INTERNAL_SERVICE_SECRET = INTERNAL_SECRET;
process.env.INTERNAL_API_SECRET = INTERNAL_SECRET;
process.env.VNP_HASH_SECRET = 'vnp_test_hash_secret_foodfast';
process.env.VNP_TMN_CODE = 'FOODFAST01';
process.env.ENABLE_DELIVERY_SIMULATION = 'false';

// Shared In-Memory RabbitMQ Event Bus
const mockMqBus = new EventEmitter();
mockMqBus.setMaxListeners(100);

function makeMqMock(defaultExchange = 'food_order_topic') {
  return {
    DEFAULT_EXCHANGE: defaultExchange,
    connectRabbitMQ: jest.fn().mockResolvedValue(true),
    publishEvent: jest.fn(async (exchange, routingKey, payload) => {
      const ex = exchange || defaultExchange;
      const cloned = JSON.parse(JSON.stringify(payload));
      const listeners = [
        ...mockMqBus.listeners(`${ex}:${routingKey}`),
        ...(ex !== defaultExchange ? mockMqBus.listeners(`${defaultExchange}:${routingKey}`) : [])
      ];
      for (const fn of listeners) {
        await fn(cloned, { fields: { exchange: ex, routingKey } });
      }
      return true;
    }),
    consumeEvent: jest.fn(async (exchange, _queue, routingKey, handler) => {
      const ex = exchange || defaultExchange;
      mockMqBus.on(`${ex}:${routingKey}`, handler);
      return {};
    })
  };
}

const mockOrderMq = makeMqMock('food_order_topic');
const mockPaymentMq = makeMqMock('food_order_topic');
const mockDeliveryMq = makeMqMock('food_order_topic');
const mockRestaurantMq = makeMqMock('foodfast_events');

jest.doMock('../../services/order-service/src/rabbitmq', () => mockOrderMq);
jest.doMock('../../services/payment-service/src/rabbitmq', () => mockPaymentMq);
jest.doMock('../../services/delivery-service/src/rabbitmq', () => mockDeliveryMq);
jest.doMock('../../services/restaurant-service/src/rabbitmq', () => mockRestaurantMq);

const mockQuotaStore = new Map();
const mockRedisFactory = () => ({
  client: { isOpen: false },
  getCache: jest.fn().mockResolvedValue(null),
  setCache: jest.fn().mockResolvedValue(true),
  deleteCache: jest.fn().mockResolvedValue(true),
  invalidateRestaurantCache: jest.fn().mockResolvedValue(true),
  setQuota: jest.fn(async (k, v) => {
    mockQuotaStore.set(k, Number(v));
    return true;
  }),
  getQuota: jest.fn(async (k) => (mockQuotaStore.has(k) ? mockQuotaStore.get(k) : null)),
  decrQuota: jest.fn(async (k) => {
    const next = (mockQuotaStore.has(k) ? mockQuotaStore.get(k) : 0) - 1;
    mockQuotaStore.set(k, next);
    return next;
  }),
  incrQuota: jest.fn(async (k) => {
    const next = (mockQuotaStore.has(k) ? mockQuotaStore.get(k) : 0) + 1;
    mockQuotaStore.set(k, next);
    return next;
  }),
  TTL: 3600
});
jest.doMock('../../services/restaurant-service/redis', mockRedisFactory);
jest.doMock('../../services/restaurant-service/src/config/redis', mockRedisFactory);

// Separate In-Memory Databases per Service (Database-per-Service)
const mockMemDb = {
  users: [],
  restaurants: [],
  vouchers: [],
  orders: [],
  payments: [],
  deliveries: []
};

let mockHexCounter = 1;
function mockGenOid() {
  return `507f1f77bcf86cd79943${String(mockHexCounter++).padStart(4, '0')}`;
}

function mockMatchCond(doc, filter = {}) {
  if (!filter || typeof filter !== 'object') return true;
  for (const [k, cond] of Object.entries(filter)) {
    if (k === '$or' && Array.isArray(cond)) {
      if (!cond.some((sub) => mockMatchCond(doc, sub))) return false;
      continue;
    }
    if (k === '$and' && Array.isArray(cond)) {
      if (!cond.every((sub) => mockMatchCond(doc, sub))) return false;
      continue;
    }
    if (k === '$expr' && cond?.$lt) {
      const [lhs, rhs] = cond.$lt;
      const getVal = (expr) => {
        if (expr && typeof expr === 'object' && expr.$ifNull) {
          const fieldName = String(expr.$ifNull[0]).slice(1);
          return doc[fieldName] !== undefined && doc[fieldName] !== null ? doc[fieldName] : expr.$ifNull[1];
        }
        return String(expr).startsWith('$') ? doc[String(expr).slice(1)] : expr;
      };
      if (!(Number(getVal(lhs)) < Number(getVal(rhs)))) return false;
      continue;
    }

    const val = doc[k];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
      if ('$gte' in cond && !(Number(val) >= Number(cond.$gte))) return false;
      if ('$gt' in cond && !(Number(val) > Number(cond.$gt))) return false;
      if ('$lte' in cond && !(Number(val) <= Number(cond.$lte))) return false;
      if ('$lt' in cond && !(Number(val) < Number(cond.$lt))) return false;
      if ('$ne' in cond && String(val) === String(cond.$ne)) return false;
      if ('$in' in cond && !cond.$in.map(String).includes(String(val))) return false;
      if ('$nin' in cond && cond.$nin.map(String).includes(String(val))) return false;
      if ('$exists' in cond && Boolean(cond.$exists) !== (val !== undefined)) return false;
    } else if (cond === null) {
      if (val !== null && val !== undefined) return false;
    } else if (String(val) !== String(cond)) {
      return false;
    }
  }
  return true;
}

function mockApplyUpdate(doc, update = {}, isInsert = false) {
  if (isInsert && update.$setOnInsert) {
    Object.assign(doc, update.$setOnInsert);
  }
  if (update.$set) {
    Object.assign(doc, update.$set);
  }
  if (update.$inc) {
    for (const [k, delta] of Object.entries(update.$inc)) {
      doc[k] = (Number(doc[k]) || 0) + Number(delta);
    }
  }
  for (const [k, v] of Object.entries(update)) {
    if (!k.startsWith('$')) doc[k] = v;
  }
  doc.updatedAt = new Date();
  return doc;
}

function mockBuildModel(key, defaults = {}) {
  const Model = jest.fn().mockImplementation(function (data = {}) {
    Object.assign(
      this,
      {
        _id: data._id || mockGenOid(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...defaults
      },
      data
    );
    this.save = jest.fn().mockImplementation(async () => {
      this.updatedAt = new Date();
      const idx = mockMemDb[key].findIndex((d) => String(d._id) === String(this._id));
      if (idx >= 0) mockMemDb[key][idx] = this;
      else mockMemDb[key].push(this);
      return this;
    });
    return this;
  });

  const wrapItemOrList = (val) => {
    const c = {
      select: () => c,
      sort: () => c,
      skip: () => c,
      limit: () => c,
      lean: async () => val,
      then: (res, rej) => Promise.resolve(val).then(res, rej)
    };
    return c;
  };

  Model.find = jest.fn((filter = {}) => wrapItemOrList(mockMemDb[key].filter((d) => mockMatchCond(d, filter))));
  Model.findById = jest.fn((id) => wrapItemOrList(mockMemDb[key].find((d) => String(d._id) === String(id)) || null));
  Model.findOne = jest.fn((filter = {}) => wrapItemOrList(mockMemDb[key].find((d) => mockMatchCond(d, filter)) || null));
  Model.countDocuments = jest.fn(async (filter = {}) => mockMemDb[key].filter((d) => mockMatchCond(d, filter)).length);
  Model.updateOne = jest.fn(async (filter = {}, update = {}) => {
    const idx = mockMemDb[key].findIndex((d) => mockMatchCond(d, filter));
    if (idx < 0) return { matchedCount: 0, modifiedCount: 0 };
    mockApplyUpdate(mockMemDb[key][idx], update, false);
    return { matchedCount: 1, modifiedCount: 1 };
  });
  Model.findOneAndUpdate = jest.fn(async (filter = {}, update = {}, opts = {}) => {
    const idx = mockMemDb[key].findIndex((d) => mockMatchCond(d, filter));
    if (idx < 0) {
      if (opts.upsert) {
        const doc = new Model(mockApplyUpdate({ _id: mockGenOid(), ...defaults }, update, true));
        mockMemDb[key].push(doc);
        return doc;
      }
      return null;
    }
    mockApplyUpdate(mockMemDb[key][idx], update, false);
    return mockMemDb[key][idx];
  });
  Model.findByIdAndUpdate = jest.fn((id, update = {}, opts = {}) =>
    Model.findOneAndUpdate({ _id: id }, update, opts)
  );
  return Model;
}

jest.doMock('../../services/auth-service/src/models/User', () => mockBuildModel('users', { role: 'USER', coins: 0, isActive: true }));
jest.doMock('../../services/restaurant-service/src/models/Restaurant', () => mockBuildModel('restaurants', { status: 'APPROVED', isActive: true }));
jest.doMock('../../services/restaurant-service/src/models/Voucher', () => mockBuildModel('vouchers', { used_count: 0, is_active: true }));
jest.doMock('../../services/order-service/src/models/Order', () =>
  mockBuildModel('orders', { status: 'PENDING', paymentStatus: 'UNPAID', coinDiscount: 0, voucherDiscount: 0 })
);
jest.doMock('../../services/payment-service/src/models/Payment', () => mockBuildModel('payments', { status: 'PENDING' }));
jest.doMock('../../services/delivery-service/src/models/Delivery', () => mockBuildModel('deliveries', { status: 'FINDING_DRIVER' }));

const authApp = require('../../services/auth-service/app');
const restaurantApp = require('../../services/restaurant-service/app');
const orderApp = require('../../services/order-service/app');
const paymentApp = require('../../services/payment-service/app');

const { registerOrderEventConsumers } = require('../../services/order-service/src/workers/orderEventWorker');
const { registerPaymentEventConsumers } = require('../../services/payment-service/src/workers/paymentEventWorker');
const deliveryWorker = require('../../services/delivery-service/src/workers/deliveryWorker');

function signJwt(userId, role = 'CUSTOMER') {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ userId: String(userId), role, exp: Math.floor(Date.now() / 1000) + 3600 })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

function signVnpayQuery(params) {
  const sorted = {};
  Object.keys(params)
    .sort()
    .forEach((k) => {
      sorted[encodeURIComponent(k)] = encodeURIComponent(String(params[k])).replace(/%20/g, '+');
    });
  const signData = qs.stringify(sorted, { encode: false });
  const hash = crypto
    .createHmac('sha512', process.env.VNP_HASH_SECRET)
    .update(Buffer.from(signData, 'utf-8'))
    .digest('hex');
  return { ...params, vnp_SecureHash: hash };
}

function listenEphemeral(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe('Cross-Service Zero-useDb Security, Phương án B & State Machine Hardening E2E', () => {
  const custAId = '507f1f77bcf86cd799430001';
  const custBId = '507f1f77bcf86cd799430002';
  const merchantId = '507f1f77bcf86cd799430003';
  const restId = '507f1f77bcf86cd799430010';
  const driverId = '507f1f77bcf86cd799430004';

  const tokenA = signJwt(custAId, 'CUSTOMER');
  const tokenB = signJwt(custBId, 'CUSTOMER');
  const merchantToken = signJwt(merchantId, 'MERCHANT');
  const driverToken = signJwt(driverId, 'DRIVER');

  let authSrv;
  let restSrv;
  let orderSrv;
  let paySrv;

  beforeAll(async () => {
    authSrv = await listenEphemeral(authApp);
    restSrv = await listenEphemeral(restaurantApp);
    orderSrv = await listenEphemeral(orderApp);
    paySrv = await listenEphemeral(paymentApp);

    process.env.AUTH_SERVICE_URL = authSrv.url;
    process.env.RESTAURANT_SERVICE_URL = restSrv.url;
    process.env.ORDER_SERVICE_URL = orderSrv.url;
    process.env.PAYMENT_SERVICE_URL = paySrv.url;

    // Đặt readyState = 1 cho order-service để bật full cross-service path (nhưng KHÔNG gắn useDb!)
    const orderMongoose = require(require.resolve('mongoose', {
      paths: [path.resolve(__dirname, '../../services/order-service')]
    }));
    Object.defineProperty(orderMongoose.connection, 'readyState', { get: () => 1, configurable: true });
    orderMongoose.connection.useDb = () => {
      throw new Error('Zero useDb policy violated!');
    };

    await registerOrderEventConsumers();
    await registerPaymentEventConsumers();
    await mockDeliveryMq.consumeEvent('food_order_topic', 'del_ready_e2e', 'order.ready', deliveryWorker.handleOrderReady);
    await mockDeliveryMq.consumeEvent('food_order_topic', 'del_cancel_e2e', 'order.cancelled', deliveryWorker.handleOrderCancelled);
  });

  afterAll(async () => {
    await Promise.all([
      authSrv?.server && new Promise((r) => authSrv.server.close(r)),
      restSrv?.server && new Promise((r) => restSrv.server.close(r)),
      orderSrv?.server && new Promise((r) => orderSrv.server.close(r)),
      paySrv?.server && new Promise((r) => paySrv.server.close(r))
    ]);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockQuotaStore.clear();
    mockMemDb.users = [
      { _id: custAId, name: 'Khách A', role: 'CUSTOMER', coins: 20000, isActive: true },
      { _id: custBId, name: 'Khách B', role: 'CUSTOMER', coins: 2000, isActive: true }
    ];
    mockMemDb.restaurants = [
      {
        _id: restId,
        name: 'Bếp Ngon FoodFast',
        ownerId: merchantId,
        status: 'APPROVED',
        isActive: true,
        operatingStatus: { isOpen: true },
        menuItems: [
          { _id: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000 },
          { _id: 'dish_02', name: 'Trà Đào', price: 20000 }
        ]
      }
    ];
    mockMemDb.vouchers = [
      {
        _id: '507f1f77bcf86cd799430020',
        code: 'SALE20',
        title: 'Giảm 20k đơn từ 50k',
        discount_type: 'FIXED_AMOUNT',
        discount_value: 20000,
        min_order_value: 50000,
        usage_limit: 1,
        used_count: 0,
        issuer_type: 'PLATFORM',
        is_active: true
      },
      {
        _id: '507f1f77bcf86cd799430021',
        code: 'VIPBONLY',
        title: 'Ưu đãi riêng khách B',
        discount_type: 'FIXED_AMOUNT',
        discount_value: 30000,
        min_order_value: 0,
        usage_limit: 5,
        used_count: 0,
        user_id: custBId,
        issuer_type: 'PLATFORM',
        is_active: true
      },
      {
        _id: '507f1f77bcf86cd799430022',
        code: 'FREESHIP66',
        title: 'Freeship tối đa 20k đơn từ 50k',
        discount_type: 'FREE_SHIPPING',
        apply_to: 'SHIPPING',
        discount_value: 20000,
        min_order_value: 50000,
        usage_limit: 5,
        used_count: 0,
        issuer_type: 'PLATFORM',
        is_active: true
      }
    ];
    mockMemDb.orders = [];
    mockMemDb.payments = [];
    mockMemDb.deliveries = [];
  });

  it('CS-1: Zero-useDb HTTP Internal APIs — Preview không trừ lượt; chặn MOCK, âm/sàn ship >= 16k, Xu thiếu & voucher cá nhân người lạ', async () => {
    const prevRes = await request(restaurantApp)
      .post('/api/v1/vouchers/preview')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ voucher_code: 'SALE20', cart_total: 50000, store_id: restId });
    expect(prevRes.statusCode).toBe(200);
    expect(prevRes.body.data.discount_amount).toBe(20000);
    expect(mockMemDb.vouchers[0].used_count).toBe(0);

    const listA = await request(restaurantApp)
      .get('/api/v1/vouchers')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listA.statusCode).toBe(200);
    expect(listA.body.data.map((v) => v.code)).not.toContain('VIPBONLY');

    const hijackPrev = await request(restaurantApp)
      .post('/api/v1/vouchers/preview')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ voucher_code: 'VIPBONLY', cart_total: 50000 });
    expect(hijackPrev.statusCode).toBe(403);

    const hijackOrd = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        voucherCode: 'VIPBONLY'
      });
    expect(hijackOrd.statusCode).toBe(403);

    const mockMethodRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        paymentMethod: 'MOCK'
      });
    expect(mockMethodRes.statusCode).toBe(400);

    const negShipRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        shippingFee: -100
      });
    expect(negShipRes.statusCode).toBe(400);

    const insufficientCoinsRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        voucherCode: 'SALE20',
        coinDiscount: 99000,
        shippingFee: 1000
      });
    expect(insufficientCoinsRes.statusCode).toBe(400);
    // Voucher đã tự rollback qua HTTP release!
    await new Promise((r) => setTimeout(r, 40));
    expect(mockMemDb.vouchers[0].used_count).toBe(0);

    const validRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 1000, quantity: 1 }],
        shippingFee: 5000,
        paymentMethod: 'VNPAY'
      });
    expect(validRes.statusCode).toBe(201);
    expect(validRes.body.data.shippingFee).toBe(16000);
    expect(validRes.body.data.totalPrice).toBe(66000);
  });

  it('CS-2: Hủy đơn PENDING hoàn nguyên tử Xu & lượt Voucher qua HTTP Internal APIs (idempotent), khóa hủy khi PREPARING', async () => {
    const createRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        voucherCode: 'SALE20',
        coinDiscount: 1000,
        shippingFee: 16000,
        paymentMethod: 'COD'
      });
    expect(createRes.statusCode).toBe(201);
    const orderId = createRes.body.data._id;
    expect(mockMemDb.vouchers[0].used_count).toBe(1);
    expect(mockMemDb.users[0].coins).toBe(19000);

    const cancelRes = await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'CANCELLED', cancelReason: 'Đổi ý' });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.body.data.status).toBe('CANCELLED');
    expect(cancelRes.body.data.coinsRefunded).toBe(true);
    expect(cancelRes.body.data.voucherReleased).toBe(true);
    expect(mockMemDb.users[0].coins).toBe(20000);
    expect(mockMemDb.vouchers[0].used_count).toBe(0);

    const dupCancelRes = await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'CANCELLED' });
    expect(dupCancelRes.statusCode).toBe(400);
    expect(mockMemDb.users[0].coins).toBe(20000);
    expect(mockMemDb.vouchers[0].used_count).toBe(0);

    const order2Res = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        paymentMethod: 'COD'
      });
    const order2Id = order2Res.body.data._id;

    const prepRes = await request(orderApp)
      .put(`/api/v1/orders/${order2Id}/status`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ status: 'PREPARING' });
    expect(prepRes.statusCode).toBe(200);

    const lateCancelRes = await request(orderApp)
      .put(`/api/v1/orders/${order2Id}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'CANCELLED' });
    expect(lateCancelRes.statusCode).toBe(400);
  });

  it('CS-3: Phương án B + Đơn 0đ PAID (Freeship trừ ship + Xu trừ món) vẫn PENDING Bếp + Chống race inFlightOrderIds + State Regression Guard + VNPay Replay Guard', async () => {
    // Khách A dùng 50.000 Xu trả trọn món 50k + FREESHIP66 giảm trọn 16k phí ship -> đơn 0đ PAID hợp lệ
    mockMemDb.users[0].coins = 50000;
    const zeroOrderRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        voucherCode: 'FREESHIP66',
        coinDiscount: 50000,
        shippingFee: 16000,
        paymentMethod: 'VNPAY'
      });
    expect(zeroOrderRes.statusCode).toBe(201);
    expect(zeroOrderRes.body.data.voucherApplyTo).toBe('SHIPPING');
    expect(zeroOrderRes.body.data.shippingDiscount).toBe(16000);
    expect(zeroOrderRes.body.data.coinDiscount).toBe(50000);
    expect(zeroOrderRes.body.data.totalPrice).toBe(0);
    expect(zeroOrderRes.body.data.paymentStatus).toBe('PAID');
    expect(zeroOrderRes.body.data.status).toBe('PENDING');
    expect(mockMemDb.payments[0]?.status).toBe('SUCCESS');

    const normalOrderRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        shippingFee: 16000,
        paymentMethod: 'VNPAY'
      });
    const orderId = String(normalOrderRes.body.data._id);
    expect(normalOrderRes.body.data.paymentStatus).toBe('UNPAID');

    const okQuery = signVnpayQuery({
      vnp_TxnRef: orderId,
      vnp_Amount: 66000 * 100,
      vnp_ResponseCode: '00',
      vnp_TransactionNo: 'VNP_TXN_999'
    });
    const vnpRes1 = await request(paymentApp).get('/api/v1/payments/vnpay-return').query(okQuery);
    expect(vnpRes1.statusCode).toBe(302);
    expect(vnpRes1.headers.location).toContain('payment=success');

    const afterPaidOrder = mockMemDb.orders.find((o) => String(o._id) === orderId);
    expect(afterPaidOrder.paymentStatus).toBe('PAID');
    expect(afterPaidOrder.status).toBe('PENDING');
    expect(mockMemDb.deliveries.length).toBe(0);

    const publishCallsBefore = mockPaymentMq.publishEvent.mock.calls.filter((c) => c[1] === 'payment.success').length;
    const vnpResReplay = await request(paymentApp).get('/api/v1/payments/vnpay-return').query(okQuery);
    expect(vnpResReplay.statusCode).toBe(302);
    const publishCallsAfter = mockPaymentMq.publishEvent.mock.calls.filter((c) => c[1] === 'payment.success').length;
    expect(publishCallsAfter).toBe(publishCallsBefore);

    await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ status: 'PREPARING' });

    await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ status: 'FINDING_DRIVER' });

    await Promise.all([
      deliveryWorker.handleOrderReady({ orderId, restaurantName: 'Bếp Ngon', deliveryAddress: 'Q1' }),
      deliveryWorker.handleOrderReady({ orderId, restaurantName: 'Bếp Ngon', deliveryAddress: 'Q1' })
    ]);
    const matchingDeliveries = mockMemDb.deliveries.filter((d) => String(d.orderId) === orderId);
    expect(matchingDeliveries.length).toBe(1);

    await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'DELIVERED' });
    expect(afterPaidOrder.status).toBe('DELIVERED');

    await mockOrderMq.publishEvent('food_order_topic', 'delivery.delivering', { orderId });
    await mockOrderMq.publishEvent('food_order_topic', 'payment.failed', { orderId });
    expect(afterPaidOrder.status).toBe('DELIVERED');
  });

  it('CS-4: Frontend App.jsx deep-link Intro bypass phủ đầy đủ /orders, /checkout, /admin, /merchant, /profile', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../frontend/src/App.jsx'), 'utf8');
    expect(appSrc).toContain('shouldBypassIntroGatekeeper');
    for (const prefix of ['/orders', '/checkout', '/admin', '/merchant', '/profile', '/group-order', '/login', '/register']) {
      expect(appSrc).toContain(`'${prefix}'`);
    }
  });

  it('CS-5: Order Service giữ đúng giá topping khi khách chọn selectedToppings & options', async () => {
    const toppingOrderRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [
          {
            menuItemId: 'dish_01',
            name: 'Bún Chả Hà Nội',
            price: 60000,
            quantity: 1,
            selectedToppings: [{ id: 'top_1', name: 'Chả thêm', price: 10000 }],
            options: { spice: 'Ít cay' },
            selectedOptionsSummary: [
              { groupName: 'Topping gọi thêm', choiceName: 'Chả thêm', price: 10000 }
            ]
          }
        ],
        shippingFee: 16000,
        paymentMethod: 'COD'
      });

    expect(toppingOrderRes.statusCode).toBe(201);
    expect(toppingOrderRes.body.data.items[0].price).toBe(60000);
    expect(toppingOrderRes.body.data.totalPrice).toBe(76000);
  });

  it('CS-6: Hủy đơn VNPay đã thanh toán (PAID) tự quy đổi 100% thành FoodFast Xu (1 VNĐ = 1 Xu) và chống cộng trùng', async () => {
    const coinsBefore = mockMemDb.users[0].coins;

    const vnpOrderRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        shippingFee: 16000,
        paymentMethod: 'VNPAY'
      });
    expect(vnpOrderRes.statusCode).toBe(201);
    const vnpOrderId = String(vnpOrderRes.body.data._id);
    expect(vnpOrderRes.body.data.totalPrice).toBe(66000);

    const paidQuery = signVnpayQuery({
      vnp_TxnRef: vnpOrderId,
      vnp_Amount: 66000 * 100,
      vnp_ResponseCode: '00',
      vnp_TransactionNo: 'VNP_TXN_CANCEL_COINS'
    });
    const returnRes = await request(paymentApp).get('/api/v1/payments/vnpay-return').query(paidQuery);
    expect(returnRes.statusCode).toBe(302);

    const paidOrder = mockMemDb.orders.find((o) => String(o._id) === vnpOrderId);
    expect(paidOrder.paymentStatus).toBe('PAID');

    const cancelRes = await request(orderApp)
      .put(`/api/v1/orders/${vnpOrderId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'CANCELLED', cancelReason: 'Đổi ý sau thanh toán' });

    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.body.data.status).toBe('CANCELLED');
    expect(cancelRes.body.data.paymentStatus).toBe('REFUNDED');
    expect(cancelRes.body.data.vnpayRefundedToCoins).toBe(true);
    expect(cancelRes.body.data.vnpayRefundCoinsAmount).toBe(66000);
    expect(cancelRes.body.refundedCoinsTotal).toBe(66000);
    expect(mockMemDb.users[0].coins).toBe(coinsBefore + 66000);

    // Gọi hủy lại lần 2 bị chặn 400 và không cộng Xu trùng
    const dupRes = await request(orderApp)
      .put(`/api/v1/orders/${vnpOrderId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'CANCELLED' });
    expect(dupRes.statusCode).toBe(400);
    expect(mockMemDb.users[0].coins).toBe(coinsBefore + 66000);
  });

  test('Chuẩn hóa RESTAURANT_SERVICE_URL khi dư /api/v1 & trả RESTAURANT_NOT_FOUND rõ ràng nếu quán không tồn tại', async () => {
    const prevUrl = process.env.RESTAURANT_SERVICE_URL;
    try {
      // Cố tình cấu hình RESTAURANT_SERVICE_URL dư /api/v1 để kiểm tra khả năng tự chuẩn hóa origin
      process.env.RESTAURANT_SERVICE_URL = `${restSrv.url}/api/v1/`;

      const okRes = await request(orderApp)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          restaurantId: restId,
          items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
          shippingFee: 16000,
          paymentMethod: 'COD'
        });
      expect(okRes.statusCode).toBe(201);

      // Khi gửi mã quán không tồn tại / đã bị xóa -> trả 404 kèm code RESTAURANT_NOT_FOUND & restaurantId
      const missingRes = await request(orderApp)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          restaurantId: '65f999999999999999999999',
          restaurantName: 'Quán Đã Xóa',
          items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
          shippingFee: 16000,
          paymentMethod: 'COD'
        });
      expect(missingRes.statusCode).toBe(404);
      expect(missingRes.body.code).toBe('RESTAURANT_NOT_FOUND');
      expect(missingRes.body.restaurantId).toBe('65f999999999999999999999');
      expect(missingRes.body.message).toMatch(/Không tìm thấy cửa hàng hợp lệ/);
    } finally {
      process.env.RESTAURANT_SERVICE_URL = prevUrl;
    }
  });
});
