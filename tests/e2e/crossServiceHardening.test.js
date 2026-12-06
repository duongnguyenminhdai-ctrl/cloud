/**
 * ==============================================================================
 * CROSS-SERVICE HARDENING, PHƯƠNG ÁN B & STATE MACHINE E2E TEST SUITE
 *
 * Kiểm chứng toàn diện luồng phối hợp giữa 4 Express Apps + Workers trên main:
 * - Preview voucher không trừ quota; đặt đơn trừ nguyên tử Voucher + Xu
 * - Voucher cá nhân (user_id) cô lập khỏi người lạ (ẩn GET + chặn 403)
 * - PaymentMethod whitelist (chặn MOCK), sàn phí ship >= 16.000đ, đơn 0đ tự PAID
 * - Hủy đơn hoàn Xu & hoàn lượt Voucher nguyên tử (idempotent), khóa hủy từ PREPARING
 * - Phương án B qua RabbitMQ Event Bus: payment.success/order.paid GIỮ PENDING cho Bếp;
 *   chỉ order.ready kích hoạt Delivery (chống race via inFlightOrderIds);
 *   chặn Event State Machine ghi đè ngược DELIVERED/CANCELLED; VNPay F5 replay guard.
 * ==============================================================================
 */

const path = require('path');
const fs = require('fs');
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
const mqBus = new EventEmitter();
mqBus.setMaxListeners(100);

function makeMqMock(defaultExchange = 'food_order_topic') {
  return {
    DEFAULT_EXCHANGE: defaultExchange,
    connectRabbitMQ: jest.fn().mockResolvedValue(true),
    publishEvent: jest.fn(async (exchange, routingKey, payload) => {
      const ex = exchange || defaultExchange;
      const cloned = JSON.parse(JSON.stringify(payload));
      const listeners = [
        ...mqBus.listeners(`${ex}:${routingKey}`),
        ...(ex !== defaultExchange ? mqBus.listeners(`${defaultExchange}:${routingKey}`) : [])
      ];
      for (const fn of listeners) {
        await fn(cloned, { fields: { exchange: ex, routingKey } });
      }
      return true;
    }),
    consumeEvent: jest.fn(async (exchange, _queue, routingKey, handler) => {
      const ex = exchange || defaultExchange;
      mqBus.on(`${ex}:${routingKey}`, handler);
      return {};
    })
  };
}

const orderMq = makeMqMock('food_order_topic');
const paymentMq = makeMqMock('food_order_topic');
const deliveryMq = makeMqMock('food_order_topic');
const restaurantMq = makeMqMock('foodfast_events');

jest.doMock('../../services/order-service/src/rabbitmq', () => orderMq);
jest.doMock('../../services/payment-service/src/rabbitmq', () => paymentMq);
jest.doMock('../../services/delivery-service/src/rabbitmq', () => deliveryMq);
jest.doMock('../../services/restaurant-service/src/rabbitmq', () => restaurantMq);

// Mock Redis (non-blocking in-memory quota tracker)
const quotaStore = new Map();
const redisMockFactory = () => ({
  client: { isOpen: false },
  getCache: jest.fn().mockResolvedValue(null),
  setCache: jest.fn().mockResolvedValue(true),
  deleteCache: jest.fn().mockResolvedValue(true),
  invalidateRestaurantCache: jest.fn().mockResolvedValue(true),
  setQuota: jest.fn(async (k, v) => {
    quotaStore.set(k, Number(v));
    return true;
  }),
  getQuota: jest.fn(async (k) => (quotaStore.has(k) ? quotaStore.get(k) : null)),
  decrQuota: jest.fn(async (k) => {
    const next = (quotaStore.has(k) ? quotaStore.get(k) : 0) - 1;
    quotaStore.set(k, next);
    return next;
  }),
  incrQuota: jest.fn(async (k) => {
    const next = (quotaStore.has(k) ? quotaStore.get(k) : 0) + 1;
    quotaStore.set(k, next);
    return next;
  }),
  TTL: 3600
});
jest.doMock('../../services/restaurant-service/redis', redisMockFactory);
jest.doMock('../../services/restaurant-service/src/config/redis', redisMockFactory);

// Shared In-Memory Store + Atomic Filter/Update Simulator
const memDb = {
  users: [],
  restaurants: [],
  vouchers: [],
  orders: [],
  payments: [],
  deliveries: []
};

let hexCounter = 1;
function genOid() {
  return `507f1f77bcf86cd79943${String(hexCounter++).padStart(4, '0')}`;
}

function matchCond(doc, filter = {}) {
  if (!filter || typeof filter !== 'object') return true;
  for (const [k, cond] of Object.entries(filter)) {
    if (k === '$or' && Array.isArray(cond)) {
      if (!cond.some((sub) => matchCond(doc, sub))) return false;
      continue;
    }
    if (k === '$and' && Array.isArray(cond)) {
      if (!cond.every((sub) => matchCond(doc, sub))) return false;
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

function applyMongoUpdate(doc, update = {}, isInsert = false) {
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

function createColAdapter(key) {
  const arr = () => memDb[key];
  return {
    find: (filter = {}) => ({
      sort: () => ({
        toArray: async () => arr().filter((d) => matchCond(d, filter))
      }),
      toArray: async () => arr().filter((d) => matchCond(d, filter))
    }),
    findOne: async (filter = {}) => arr().find((d) => matchCond(d, filter)) || null,
    findOneAndUpdate: async (filter = {}, update = {}, opts = {}) => {
      const idx = arr().findIndex((d) => matchCond(d, filter));
      if (idx < 0) {
        if (opts.upsert) {
          const newDoc = applyMongoUpdate({ _id: genOid(), createdAt: new Date() }, update, true);
          arr().push(newDoc);
          return { value: newDoc, ...newDoc };
        }
        return null;
      }
      applyMongoUpdate(arr()[idx], update, false);
      return { value: arr()[idx], ...arr()[idx] };
    },
    updateOne: async (filter = {}, update = {}) => {
      const idx = arr().findIndex((d) => matchCond(d, filter));
      if (idx < 0) return { matchedCount: 0, modifiedCount: 0 };
      applyMongoUpdate(arr()[idx], update, false);
      return { matchedCount: 1, modifiedCount: 1 };
    }
  };
}

function buildModelMock(key, defaults = {}) {
  const Model = jest.fn().mockImplementation(function (data = {}) {
    Object.assign(
      this,
      {
        _id: data._id || genOid(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...defaults
      },
      data
    );
    this.save = jest.fn().mockImplementation(async () => {
      this.updatedAt = new Date();
      const idx = memDb[key].findIndex((d) => String(d._id) === String(this._id));
      if (idx >= 0) memDb[key][idx] = this;
      else memDb[key].push(this);
      return this;
    });
    return this;
  });

  const wrapChain = (items) => {
    const c = {
      sort: () => c,
      skip: () => c,
      limit: () => c,
      lean: async () => items,
      then: (res, rej) => Promise.resolve(items).then(res, rej)
    };
    return c;
  };

  Model.find = jest.fn((filter = {}) => wrapChain(memDb[key].filter((d) => matchCond(d, filter))));
  Model.findById = jest.fn(async (id) => memDb[key].find((d) => String(d._id) === String(id)) || null);
  Model.findOne = jest.fn(async (filter = {}) => memDb[key].find((d) => matchCond(d, filter)) || null);
  Model.countDocuments = jest.fn(async (filter = {}) => memDb[key].filter((d) => matchCond(d, filter)).length);
  Model.updateOne = jest.fn(async (filter = {}, update = {}) => {
    const idx = memDb[key].findIndex((d) => matchCond(d, filter));
    if (idx < 0) return { matchedCount: 0, modifiedCount: 0 };
    applyMongoUpdate(memDb[key][idx], update, false);
    return { matchedCount: 1, modifiedCount: 1 };
  });
  Model.findOneAndUpdate = jest.fn(async (filter = {}, update = {}, opts = {}) => {
    const idx = memDb[key].findIndex((d) => matchCond(d, filter));
    if (idx < 0) {
      if (opts.upsert) {
        const doc = new Model(applyMongoUpdate({ _id: genOid(), ...defaults }, update, true));
        memDb[key].push(doc);
        return doc;
      }
      return null;
    }
    applyMongoUpdate(memDb[key][idx], update, false);
    return memDb[key][idx];
  });
  return Model;
}

jest.doMock('../../services/order-service/src/models/Order', () =>
  buildModelMock('orders', { status: 'PENDING', paymentStatus: 'UNPAID', coinDiscount: 0, voucherDiscount: 0 })
);
jest.doMock('../../services/restaurant-service/src/models/Voucher', () =>
  buildModelMock('vouchers', { used_count: 0, is_active: true })
);
jest.doMock('../../services/payment-service/src/models/Payment', () =>
  buildModelMock('payments', { status: 'PENDING' })
);
jest.doMock('../../services/delivery-service/src/models/Delivery', () =>
  buildModelMock('deliveries', { status: 'FINDING_DRIVER' })
);

// Patch per-service Mongoose connection.useDb() so all direct atlas fast-paths hit memDb
function patchServiceMongoose(serviceDir) {
  const mPath = require.resolve('mongoose', { paths: [path.resolve(__dirname, '../../services', serviceDir)] });
  const m = require(mPath);
  Object.defineProperty(m.connection, 'readyState', { get: () => 1, configurable: true });
  m.connection.useDb = (dbName) => ({
    collection: (colName) => {
      if (dbName === 'auth_db' && colName === 'users') return createColAdapter('users');
      if (dbName === 'restaurant_db' && colName === 'restaurants') return createColAdapter('restaurants');
      if (dbName === 'restaurant_db' && colName === 'vouchers') return createColAdapter('vouchers');
      if (dbName === 'order_db' && colName === 'orders') return createColAdapter('orders');
      return createColAdapter(colName);
    }
  });
}

const orderApp = require('../../services/order-service/app');
const restaurantApp = require('../../services/restaurant-service/app');
const paymentApp = require('../../services/payment-service/app');

const { registerOrderEventConsumers } = require('../../services/order-service/src/workers/orderEventWorker');
const { registerPaymentEventConsumers } = require('../../services/payment-service/src/workers/paymentEventWorker');
const deliveryWorker = require('../../services/delivery-service/src/workers/deliveryWorker');

patchServiceMongoose('order-service');
patchServiceMongoose('restaurant-service');
patchServiceMongoose('payment-service');
patchServiceMongoose('delivery-service');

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

describe('Cross-Service Security, Phương án B & State Machine Hardening E2E', () => {
  const custAId = '507f1f77bcf86cd799430001';
  const custBId = '507f1f77bcf86cd799430002';
  const merchantId = '507f1f77bcf86cd799430003';
  const restId = '507f1f77bcf86cd799430010';
  const driverId = '507f1f77bcf86cd799430004';

  const tokenA = signJwt(custAId, 'CUSTOMER');
  const tokenB = signJwt(custBId, 'CUSTOMER');
  const merchantToken = signJwt(merchantId, 'MERCHANT');
  const driverToken = signJwt(driverId, 'DRIVER');

  beforeAll(async () => {
    await registerOrderEventConsumers();
    await registerPaymentEventConsumers();
    // Theo Phương án B: chỉ order.ready mới kích hoạt deliveryWorker, order.cancelled đóng chuyến
    await deliveryMq.consumeEvent('food_order_topic', 'del_ready_e2e', 'order.ready', deliveryWorker.handleOrderReady);
    await deliveryMq.consumeEvent('food_order_topic', 'del_cancel_e2e', 'order.cancelled', deliveryWorker.handleOrderCancelled);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    quotaStore.clear();
    memDb.users = [
      { _id: custAId, name: 'Khách A', role: 'CUSTOMER', coins: 20000 },
      { _id: custBId, name: 'Khách B', role: 'CUSTOMER', coins: 2000 }
    ];
    memDb.restaurants = [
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
    memDb.vouchers = [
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
        title: 'Giảm sâu 66k',
        discount_type: 'FIXED_AMOUNT',
        discount_value: 66000,
        min_order_value: 50000,
        usage_limit: 5,
        used_count: 0,
        issuer_type: 'PLATFORM',
        is_active: true
      }
    ];
    memDb.orders = [];
    memDb.payments = [];
    memDb.deliveries = [];
  });

  it('CS-1: Preview không trừ lượt; chặn MOCK paymentMethod, âm/ép sàn ship >= 16.000đ, Xu thiếu và voucher cá nhân người lạ', async () => {
    // 1. Preview không tiêu hao quota
    const prevRes = await request(restaurantApp)
      .post('/api/v1/vouchers/preview')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ voucher_code: 'SALE20', cart_total: 50000, store_id: restId });
    expect(prevRes.statusCode).toBe(200);
    expect(prevRes.body.data.discount_amount).toBe(20000);
    expect(memDb.vouchers[0].used_count).toBe(0);

    // 2. Khách A không thấy voucher cá nhân VIPBONLY trong danh sách public
    const listA = await request(restaurantApp)
      .get('/api/v1/vouchers')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(listA.statusCode).toBe(200);
    expect(listA.body.data.map((v) => v.code)).not.toContain('VIPBONLY');

    // 3. Khách A cố dùng VIPBONLY khi preview hoặc đặt đơn -> 403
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

    // 4. Chặn paymentMethod lạ & phí ship âm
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

    // 5. Ép sàn phí ship >= 16.000đ & hoàn voucher nếu trừ Xu thất bại (atomic)
    const insufficientCoinsRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        coinDiscount: 99000,
        shippingFee: 1000
      });
    expect(insufficientCoinsRes.statusCode).toBe(400);

    // 6. Đặt đơn hợp lệ: gửi ship 5.000đ + giá bịa 1.000đ -> Server tính chuẩn 50k + 16k = 66k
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

  it('CS-2: Hủy đơn PENDING hoàn nguyên tử Xu & lượt Voucher (idempotent), khóa hủy khi Quán nhận PREPARING', async () => {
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
    expect(memDb.vouchers[0].used_count).toBe(1);
    expect(memDb.users[0].coins).toBe(19000);

    // Khách hủy khi đơn vẫn đang PENDING
    const cancelRes = await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'CANCELLED', cancelReason: 'Đổi ý' });
    expect(cancelRes.statusCode).toBe(200);
    expect(cancelRes.body.data.status).toBe('CANCELLED');
    expect(cancelRes.body.data.coinsRefunded).toBe(true);
    expect(cancelRes.body.data.voucherReleased).toBe(true);
    expect(memDb.users[0].coins).toBe(20000);
    expect(memDb.vouchers[0].used_count).toBe(0);

    // Hủy lặp lần 2 -> 400, không hoàn Xu/Voucher 2 lần
    const dupCancelRes = await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ status: 'CANCELLED' });
    expect(dupCancelRes.statusCode).toBe(400);
    expect(memDb.users[0].coins).toBe(20000);
    expect(memDb.vouchers[0].used_count).toBe(0);

    // Tạo đơn mới -> Chủ quán xác nhận PREPARING -> Khách bị khóa hủy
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

  it('CS-3: Phương án B + Đơn 0đ PAID vẫn PENDING Bếp + Chống race inFlightOrderIds + State Regression Guard + VNPay Replay Guard', async () => {
    // 1. Đơn VNPAY 0đ (50k món + 16k ship - 50k voucher FREESHIP66 - 16k Xu = 0đ) -> paymentStatus: PAID nhưng status: PENDING (Bếp duyệt)
    const zeroOrderRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        restaurantId: restId,
        items: [{ menuItemId: 'dish_01', name: 'Bún Chả Hà Nội', price: 50000, quantity: 1 }],
        voucherCode: 'FREESHIP66',
        coinDiscount: 16000,
        shippingFee: 16000,
        paymentMethod: 'VNPAY'
      });
    expect(zeroOrderRes.statusCode).toBe(201);
    expect(zeroOrderRes.body.data.totalPrice).toBe(0);
    expect(zeroOrderRes.body.data.paymentStatus).toBe('PAID');
    expect(zeroOrderRes.body.data.status).toBe('PENDING');
    expect(memDb.payments[0]?.status).toBe('SUCCESS');

    // 2. Đơn VNPAY 66k bình thường -> payment.success giữ nguyên PENDING (Phương án B)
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

    // VNPay callback thành công lần 1
    const okQuery = signVnpayQuery({
      vnp_TxnRef: orderId,
      vnp_Amount: 66000 * 100,
      vnp_ResponseCode: '00',
      vnp_TransactionNo: 'VNP_TXN_999'
    });
    const vnpRes1 = await request(paymentApp).get('/api/v1/payments/vnpay-return').query(okQuery);
    expect(vnpRes1.statusCode).toBe(302);
    expect(vnpRes1.headers.location).toContain('payment=success');

    // Kiểm tra Order: đã PAID nhưng vẫn PENDING cho Quán, chưa tạo Delivery!
    const afterPaidOrder = memDb.orders.find((o) => String(o._id) === orderId);
    expect(afterPaidOrder.paymentStatus).toBe('PAID');
    expect(afterPaidOrder.status).toBe('PENDING');
    expect(memDb.deliveries.length).toBe(0);

    // F5 replay cùng URL callback VNPay -> vẫn redirect success nhưng KHÔNG phát trùng payment.success
    const publishCallsBefore = paymentMq.publishEvent.mock.calls.filter((c) => c[1] === 'payment.success').length;
    const vnpResReplay = await request(paymentApp).get('/api/v1/payments/vnpay-return').query(okQuery);
    expect(vnpResReplay.statusCode).toBe(302);
    const publishCallsAfter = paymentMq.publishEvent.mock.calls.filter((c) => c[1] === 'payment.success').length;
    expect(publishCallsAfter).toBe(publishCallsBefore);

    // 3. Quán nấu xong -> bấm FINDING_DRIVER -> order.ready tạo 1 bản ghi Delivery (dedup nếu gọi song song)
    await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ status: 'PREPARING' });

    await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ status: 'FINDING_DRIVER' });

    // Gọi song song handleOrderReady lần nữa -> không tạo đúp Delivery
    await Promise.all([
      deliveryWorker.handleOrderReady({ orderId, restaurantName: 'Bếp Ngon', deliveryAddress: 'Q1' }),
      deliveryWorker.handleOrderReady({ orderId, restaurantName: 'Bếp Ngon', deliveryAddress: 'Q1' })
    ]);
    const matchingDeliveries = memDb.deliveries.filter((d) => String(d.orderId) === orderId);
    expect(matchingDeliveries.length).toBe(1);

    // 4. Hoàn tất giao -> DELIVERED -> event trễ không thể ghi đè ngược
    await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'DELIVERED' });
    expect(afterPaidOrder.status).toBe('DELIVERED');

    await orderMq.publishEvent('food_order_topic', 'delivery.delivering', { orderId });
    await orderMq.publishEvent('food_order_topic', 'payment.failed', { orderId });
    expect(afterPaidOrder.status).toBe('DELIVERED');
  });

  it('CS-4: Frontend App.jsx deep-link Intro bypass phủ đầy đủ /orders, /checkout, /admin, /merchant, /profile', () => {
    const appSrc = fs.readFileSync(path.resolve(__dirname, '../../frontend/src/App.jsx'), 'utf8');
    expect(appSrc).toContain('shouldBypassIntroGatekeeper');
    for (const prefix of ['/orders', '/checkout', '/admin', '/merchant', '/profile', '/group-order', '/login', '/register']) {
      expect(appSrc).toContain(`'${prefix}'`);
    }
  });
});
