/**
 * ==============================================================================
 * CROSS-SERVICE SECURITY, STATE MACHINE & DISCOUNT INTEGRITY E2E SUITE
 *
 * Khác biệt hoàn toàn với các test mock rời rạc:
 * 1. Khởi chạy thật cả 5 Express apps (auth, restaurant, order, payment, delivery)
 *    trên cổng HTTP ephemeral (127.0.0.1:0) — toàn bộ lệnh fetch() nội bộ giữa
 *    các service chạy qua TCP/HTTP thật và đi qua đầy đủ middleware bảo mật.
 * 2. Nối chung một In-Memory RabbitMQ Event Bus thực thi bất đồng bộ toàn bộ
 *    publishEvent <-> consumeEvent giữa các microservice workers.
 * 3. Kho dữ liệu RAM mô phỏng đúng ngữ nghĩa nguyên tử (atomic filter: $gte, $lt,
 *    $in, $nin, $inc, $set) để bắt lỗi Race Condition và State Regression.
 * ==============================================================================
 */

const http = require('http');
const EventEmitter = require('events');
const request = require('supertest');
const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
const INTERNAL_SECRET = process.env.INTERNAL_API_SECRET || 'cross_service_internal_secret_2026';

process.env.JWT_SECRET = JWT_SECRET;
process.env.INTERNAL_API_SECRET = INTERNAL_SECRET;
process.env.ENABLE_DELIVERY_SIMULATION = 'false';

// ==============================================================================
// 1. SHARED EVENT BUS (Thay thế RabbitMQ Broker thật giữa 5 Services)
// ==============================================================================
const mqEmitter = new EventEmitter();
mqEmitter.setMaxListeners(100);

function createMqMock(defaultExchange = 'food_order_topic') {
  return {
    DEFAULT_EXCHANGE: defaultExchange,
    connectRabbitMQ: jest.fn().mockResolvedValue(true),
    publishEvent: jest.fn(async (exchange, routingKey, data) => {
      const ex = exchange || defaultExchange;
      const payloadClone = JSON.parse(JSON.stringify(data));
      const msgMeta = { fields: { exchange: ex, routingKey } };
      const listeners = [
        ...mqEmitter.listeners(`${ex}:${routingKey}`),
        ...(ex !== defaultExchange ? mqEmitter.listeners(`${defaultExchange}:${routingKey}`) : [])
      ];
      for (const handler of listeners) {
        await handler(payloadClone, msgMeta);
      }
      return true;
    }),
    consumeEvent: jest.fn(async (exchange, _queue, routingKey, callback) => {
      const ex = exchange || defaultExchange;
      mqEmitter.on(`${ex}:${routingKey}`, callback);
      return {};
    })
  };
}

const orderMq = createMqMock('food_order_topic');
const paymentMq = createMqMock('food_order_topic');
const deliveryMq = createMqMock('food_order_topic');
const restaurantMq = createMqMock('foodfast_events');

jest.doMock('../../services/order-service/src/rabbitmq', () => orderMq);
jest.doMock('../../services/payment-service/src/rabbitmq', () => paymentMq);
jest.doMock('../../services/delivery-service/src/rabbitmq', () => deliveryMq);
jest.doMock('../../services/restaurant-service/src/rabbitmq', () => restaurantMq);

// ==============================================================================
// 2. ATOMIC IN-MEMORY REDIS & MONGOOSE ADAPTERS
// ==============================================================================
const redisStore = new Map();

jest.doMock('../../services/restaurant-service/redis', () => ({
  client: {
    isOpen: true,
    exists: jest.fn(async (key) => (redisStore.has(key) ? 1 : 0)),
    del: jest.fn(async (key) => redisStore.delete(key))
  },
  getCache: jest.fn(async () => null),
  setCache: jest.fn(async () => true),
  deleteCache: jest.fn(async () => true),
  invalidateRestaurantCache: jest.fn(async () => true),
  setQuota: jest.fn(async (key, val) => {
    redisStore.set(key, Number(val));
    return true;
  }),
  decrQuota: jest.fn(async (key) => {
    const cur = redisStore.has(key) ? Number(redisStore.get(key)) : 0;
    const next = cur - 1;
    redisStore.set(key, next);
    return next;
  }),
  incrQuota: jest.fn(async (key) => {
    const cur = redisStore.has(key) ? Number(redisStore.get(key)) : 0;
    const next = cur + 1;
    redisStore.set(key, next);
    return next;
  }),
  TTL: 3600
}));

// Helper khớp điều kiện truy vấn kiểu MongoDB ($gte, $lt, $in, $nin, $ne, $or, $and)
function matchesFilter(doc, filter = {}) {
  if (!filter || typeof filter !== 'object') return true;
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '$or' && Array.isArray(cond)) {
      if (!cond.some((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (key === '$and' && Array.isArray(cond)) {
      if (!cond.every((sub) => matchesFilter(doc, sub))) return false;
      continue;
    }
    if (key === '$expr' && cond && cond.$lt) {
      const [leftField, rightField] = cond.$lt;
      const lVal = String(leftField).startsWith('$') ? doc[leftField.slice(1)] : leftField;
      const rVal = String(rightField).startsWith('$') ? doc[rightField.slice(1)] : rightField;
      if (!(Number(lVal) < Number(rVal))) return false;
      continue;
    }
    const val = doc[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
      if ('$gte' in cond && !(val >= cond.$gte)) return false;
      if ('$gt' in cond && !(val > cond.$gt)) return false;
      if ('$lte' in cond && !(val <= cond.$lte)) return false;
      if ('$lt' in cond && !(val < cond.$lt)) return false;
      if ('$ne' in cond && String(val) === String(cond.$ne)) return false;
      if ('$in' in cond && !cond.$in.map(String).includes(String(val))) return false;
      if ('$nin' in cond && cond.$nin.map(String).includes(String(val))) return false;
    } else if (cond === null) {
      if (val !== null && val !== undefined) return false;
    } else if (String(val) !== String(cond)) {
      return false;
    }
  }
  return true;
}

function applyUpdate(doc, update = {}) {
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

function makeChainable(items) {
  const arr = Array.isArray(items) ? [...items] : items;
  const chain = {
    select: () => chain,
    sort: () => chain,
    skip: () => chain,
    limit: () => chain,
    populate: () => chain,
    lean: async () => arr,
    then: (resolve, reject) => Promise.resolve(arr).then(resolve, reject)
  };
  return chain;
}

const db = {
  users: [],
  restaurants: [],
  vouchers: [],
  reviews: [],
  notifications: [],
  orders: [],
  groupOrders: [],
  payments: [],
  deliveries: []
};

let seqCounter = 1;
function nextObjectIdHex() {
  const hex = (seqCounter++).toString(16).padStart(24, '0');
  return hex;
}

function buildCollectionModel(storeKey, defaultsFn = () => ({})) {
  const Model = jest.fn().mockImplementation(function (data = {}) {
    Object.assign(
      this,
      {
        _id: data._id || nextObjectIdHex(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...defaultsFn()
      },
      data
    );
    this.toObject = () => JSON.parse(JSON.stringify(this));
    this.save = async () => {
      this.updatedAt = new Date();
      if (Array.isArray(this.members)) {
        this.members.forEach((m) => {
          if (!m._id) m._id = nextObjectIdHex();
        });
      }
      if (Array.isArray(this.items)) {
        this.items.forEach((it) => {
          if (!it._id) it._id = nextObjectIdHex();
        });
      }
      const list = db[storeKey];
      const idx = list.findIndex((d) => String(d._id) === String(this._id));
      if (idx >= 0) list[idx] = this;
      else list.push(this);
      return this;
    };
    return this;
  });

  Model.create = jest.fn(async (data) => {
    const inst = new Model(data);
    return inst.save();
  });
  Model.findById = jest.fn((id) => {
    const found = db[storeKey].find((d) => String(d._id) === String(id)) || null;
    return makeChainable(found);
  });
  Model.findOne = jest.fn((filter = {}) => {
    const found = db[storeKey].find((d) => matchesFilter(d, filter)) || null;
    return makeChainable(found);
  });
  Model.find = jest.fn((filter = {}) => {
    const found = db[storeKey].filter((d) => matchesFilter(d, filter));
    return makeChainable(found);
  });
  Model.countDocuments = jest.fn(async (filter = {}) => {
    return db[storeKey].filter((d) => matchesFilter(d, filter)).length;
  });
  Model.updateOne = jest.fn(async (filter, update) => {
    const found = db[storeKey].find((d) => matchesFilter(d, filter));
    if (!found) return { matchedCount: 0, modifiedCount: 0 };
    applyUpdate(found, update);
    return { matchedCount: 1, modifiedCount: 1 };
  });
  Model.updateMany = jest.fn(async (filter, update) => {
    const matches = db[storeKey].filter((d) => matchesFilter(d, filter));
    matches.forEach((doc) => applyUpdate(doc, update));
    return { matchedCount: matches.length, modifiedCount: matches.length };
  });
  Model.findOneAndUpdate = jest.fn(async (filter, update, opts = {}) => {
    let found = db[storeKey].find((d) => matchesFilter(d, filter));
    if (!found && opts.upsert) {
      const seed = {};
      for (const [k, v] of Object.entries(filter || {})) {
        if (!k.startsWith('$') && (typeof v !== 'object' || v === null)) seed[k] = v;
      }
      found = new Model(seed);
      db[storeKey].push(found);
    }
    if (!found) return null;
    applyUpdate(found, update);
    return found;
  });
  Model.findByIdAndUpdate = jest.fn(async (id, update, opts = {}) => {
    return Model.findOneAndUpdate({ _id: id }, update, opts);
  });
  Model.findByIdAndDelete = jest.fn(async (id) => {
    const idx = db[storeKey].findIndex((d) => String(d._id) === String(id));
    if (idx === -1) return null;
    const [removed] = db[storeKey].splice(idx, 1);
    return removed;
  });

  return Model;
}

jest.doMock('../../services/auth-service/src/models/User', () =>
  buildCollectionModel('users', () => ({ coins: 0, role: 'CUSTOMER', isActive: true, addresses: [] }))
);
jest.doMock('../../services/restaurant-service/src/models/Restaurant', () =>
  buildCollectionModel('restaurants', () => ({ rating: 5, review_count: 0, commissionRate: 0.25, merchantType: 'HOUSEHOLD', menuItems: [] }))
);
jest.doMock('../../services/restaurant-service/src/models/Voucher', () =>
  buildCollectionModel('vouchers', () => ({
    issuer_type: 'PLATFORM',
    discount_type: 'FIXED_AMOUNT',
    discount_value: 10000,
    min_order_value: 0,
    usage_limit: 100,
    used_count: 0,
    is_active: true,
    user_id: null
  }))
);
jest.doMock('../../services/restaurant-service/src/models/Review', () =>
  buildCollectionModel('reviews', () => ({ likes: 0, likedUsers: [] }))
);
jest.doMock('../../services/restaurant-service/src/models/CustomerNotification', () =>
  buildCollectionModel('notifications', () => ({ isRead: false, isCompleted: false }))
);
jest.doMock('../../services/order-service/src/models/Order', () =>
  buildCollectionModel('orders', () => ({
    status: 'PENDING',
    paymentMethod: 'VNPAY',
    shippingFee: 16000,
    coinDiscount: 0,
    voucherDiscount: 0,
    storeVoucherDiscount: 0,
    platformVoucherDiscount: 0,
    benefitsRefunded: false
  }))
);
jest.doMock('../../services/order-service/src/models/GroupOrder', () =>
  buildCollectionModel('groupOrders', () => ({
    status: 'OPEN',
    members: [],
    items: [],
    shippingFee: 16000
  }))
);
jest.doMock('../../services/payment-service/src/models/Payment', () =>
  buildCollectionModel('payments', () => ({ status: 'PENDING' }))
);

const mockVerifyVNPayReturn = jest.fn();
jest.doMock('../../services/payment-service/src/services/vnpayService', () => {
  const actual = jest.requireActual('../../services/payment-service/src/services/vnpayService');
  return {
    ...actual,
    verifyVNPayReturn: (...args) => mockVerifyVNPayReturn(...args)
  };
});
jest.doMock('../../services/delivery-service/src/models/Delivery', () =>
  buildCollectionModel('deliveries', () => ({ status: 'FINDING_DRIVER' }))
);

// ==============================================================================
// 3. LOAD REAL EXPRESS APPS & WORKERS
// ==============================================================================
const authApp = require('../../services/auth-service/app');
const restaurantApp = require('../../services/restaurant-service/app');
const orderApp = require('../../services/order-service/app');
const paymentApp = require('../../services/payment-service/app');
const deliveryApp = require('../../services/delivery-service/app');
const orderRealtimeHub = require('../../services/order-service/src/utils/realtimeHub');
const { expireStalePendingOrders } = require('../../services/order-service/src/controllers/orderController');

let orderEventWorker = null;
try {
  orderEventWorker = require('../../services/order-service/src/workers/orderEventWorker');
} catch {}

let paymentEventWorker = null;
try {
  paymentEventWorker = require('../../services/payment-service/src/workers/paymentEventWorker');
} catch {}

let deliveryEventWorker = null;
try {
  deliveryEventWorker = require('../../services/delivery-service/src/workers/deliveryWorker');
} catch {}

function signToken(userId, role = 'CUSTOMER', name = 'Khách Test') {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      userId,
      role,
      name,
      email: `${userId}@foodfast.vn`,
      exp: Math.floor(Date.now() / 1000) + 3600
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

function startServer(app) {
  return new Promise((resolve) => {
    const srv = http.createServer(app);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      resolve({ server: srv, url: `http://127.0.0.1:${port}` });
    });
  });
}

describe('Cross-Service Business Logic, Security & RabbitMQ State Machine Hardening Suite', () => {
  const servers = [];
  const storeAId = '65f000000000000000000101';
  const storeBId = '65f000000000000000000102';
  const ownerAId = '65f000000000000000000201';
  const ownerBId = '65f000000000000000000202';
  const buyerId = '65f000000000000000000301';
  const attackerId = '65f000000000000000000302';

  beforeAll(async () => {
    const authSrv = await startServer(authApp);
    const restSrv = await startServer(restaurantApp);
    const orderSrv = await startServer(orderApp);
    const paySrv = await startServer(paymentApp);
    const delivSrv = await startServer(deliveryApp);

    servers.push(authSrv.server, restSrv.server, orderSrv.server, paySrv.server, delivSrv.server);

    process.env.AUTH_SERVICE_URL = authSrv.url;
    process.env.RESTAURANT_SERVICE_URL = restSrv.url;
    process.env.ORDER_SERVICE_URL = orderSrv.url;
    process.env.PAYMENT_SERVICE_URL = paySrv.url;
    process.env.DELIVERY_SERVICE_URL = delivSrv.url;
  });

  afterAll(async () => {
    await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  });

  beforeEach(() => {
    mqEmitter.removeAllListeners();
    redisStore.clear();
    for (const k of Object.keys(db)) db[k] = [];

    // Seed Users
    const User = require('../../services/auth-service/src/models/User');
    db.users.push(
      new User({ _id: buyerId, name: 'Khách Thật', email: 'buyer@foodfast.vn', role: 'CUSTOMER', coins: 1500 }),
      new User({ _id: attackerId, name: 'Kẻ Gian', email: 'attacker@foodfast.vn', role: 'CUSTOMER', coins: 0 }),
      new User({ _id: ownerAId, name: 'Chủ Quán A', email: 'ownera@foodfast.vn', role: 'RESTAURANT_OWNER', coins: 0 }),
      new User({ _id: ownerBId, name: 'Chủ Quán B', email: 'ownerb@foodfast.vn', role: 'RESTAURANT_OWNER', coins: 0 })
    );

    // Seed Stores
    const Restaurant = require('../../services/restaurant-service/src/models/Restaurant');
    db.restaurants.push(
      new Restaurant({
        _id: storeAId,
        name: 'Cơm Tấm Quán A',
        ownerId: ownerAId,
        merchantType: 'HOUSEHOLD',
        commissionRate: 0.25,
        menuItems: [{ _id: 'dish_com_suon', menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000 }]
      }),
      new Restaurant({
        _id: storeBId,
        name: 'Phở Bò Quán B',
        ownerId: ownerBId,
        merchantType: 'HOUSEHOLD',
        commissionRate: 0.25,
        menuItems: [{ _id: 'dish_pho_bo', menuItemId: 'dish_pho_bo', name: 'Phở Bò Tái', price: 70000 }]
      })
    );

    // Seed Vouchers
    const Voucher = require('../../services/restaurant-service/src/models/Voucher');
    db.vouchers.push(
      new Voucher({
        _id: '65f000000000000000000401',
        code: 'QUANA20K',
        title: 'Quán A giảm 20k đơn từ 100k',
        issuer_type: 'STORE',
        store_id: storeAId,
        discount_type: 'FIXED_AMOUNT',
        discount_value: 20000,
        min_order_value: 100000,
        usage_limit: 1,
        used_count: 0,
        is_active: true
      }),
      new Voucher({
        _id: '65f000000000000000000402',
        code: 'SORRY-VIPBUYER',
        title: 'Voucher đền bù riêng cho Buyer',
        issuer_type: 'STORE',
        store_id: storeAId,
        user_id: buyerId,
        discount_type: 'PERCENTAGE',
        discount_value: 20,
        max_discount_amount: 50000,
        min_order_value: 0,
        usage_limit: 1,
        used_count: 0,
        is_active: true
      }),
      new Voucher({
        _id: '65f000000000000000000403',
        code: 'SANFULL100K',
        title: 'Sàn tài trợ 100k',
        issuer_type: 'PLATFORM',
        discount_type: 'FIXED_AMOUNT',
        discount_value: 100000,
        min_order_value: 0,
        usage_limit: 5,
        used_count: 0,
        is_active: true
      })
    );
    redisStore.set('voucher:quota:QUANA20K', 1);
    redisStore.set('voucher:quota:SORRY-VIPBUYER', 1);
    redisStore.set('voucher:quota:SANFULL100K', 5);
  });

  // ----------------------------------------------------------------------------
  // CS-1: Chống giả mạo giảm giá & phí ship từ phía Client
  // ----------------------------------------------------------------------------
  it('CS-1: Chặn giả mạo coinDiscount khi không đủ Xu, phớt lờ voucherDiscount không kèm mã hợp lệ và ép phí ship >= 16.000đ', async () => {
    const attackerToken = signToken(attackerId, 'CUSTOMER', 'Kẻ Gian');

    // 1.1: Attacker có 0 Xu nhưng gửi coinDiscount: 50.000đ -> Bắt buộc bị chặn 400
    const coinFraudRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 2 }],
        coinDiscount: 50000,
        shippingFee: 16000,
        paymentMethod: 'COD'
      });
    expect(coinFraudRes.statusCode).toBe(400);

    // 1.2: Attacker gửi voucherDiscount = 100.000đ, storeVoucherDiscount = 100.000đ (không có voucherCode) và shippingFee = 0
    const discountTamperRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 2 }],
        voucherDiscount: 100000,
        storeVoucherDiscount: 100000,
        voucherIssuerType: 'STORE',
        shippingFee: 0,
        totalPrice: 0,
        paymentMethod: 'COD'
      });

    expect(discountTamperRes.statusCode).toBe(201);
    expect(discountTamperRes.body.data.voucherDiscount).toBe(0);
    expect(discountTamperRes.body.data.storeVoucherDiscount).toBe(0);
    expect(discountTamperRes.body.data.shippingFee).toBe(16000);
    // Giá gốc 120.000đ + ship 16.000đ = 136.000đ, doanh thu tính phí quán giữ nguyên 120.000đ
    expect(discountTamperRes.body.data.totalPrice).toBe(136000);
    expect(discountTamperRes.body.data.settlement.taxableRevenue).toBe(120000);
  });

  // ----------------------------------------------------------------------------
  // CS-2: Preview Voucher không mất lượt + Trừ nguyên tử Voucher & Xu phía Server
  // ----------------------------------------------------------------------------
  it('CS-2: Preview voucher không làm mất lượt; đặt đơn xác thực chéo & trừ nguyên tử cả Voucher lẫn Xu (chống Race Condition)', async () => {
    const buyerToken = signToken(buyerId, 'CUSTOMER', 'Khách Thật');

    // 2.1: Khách bấm áp mã trên Checkout (Preview) 3 lần liên tiếp -> KHÔNG mất lượt dùng
    for (let i = 0; i < 3; i++) {
      const previewRes = await request(restaurantApp)
        .post('/api/v1/vouchers/preview')
        .set('Authorization', `Bearer ${buyerToken}`)
        .send({
          voucher_code: 'QUANA20K',
          cart_total: 120000,
          store_id: storeAId
        });
      expect(previewRes.statusCode).toBe(200);
      expect(previewRes.body.data.discount_amount).toBe(20000);
    }
    expect(db.vouchers.find((v) => v.code === 'QUANA20K').used_count).toBe(0);
    expect(redisStore.get('voucher:quota:QUANA20K')).toBe(1);

    // 2.2: Đặt đơn thật (kể cả client sửa bậy voucherDiscount = 999999, server vẫn lấy đúng 20.000đ từ restaurant-service)
    const orderRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 2 }],
        voucherCode: 'QUANA20K',
        voucherDiscount: 999999,
        coinDiscount: 1000,
        shippingFee: 16000,
        paymentMethod: 'COD'
      });

    expect(orderRes.statusCode).toBe(201);
    expect(orderRes.body.data.voucherDiscount).toBe(20000);
    expect(orderRes.body.data.storeVoucherDiscount).toBe(20000);
    expect(orderRes.body.data.coinDiscount).toBe(1000);
    // 120.000 - 20.000 (voucher quán) - 1.000 (xu) + 16.000 (ship) = 115.000đ
    expect(orderRes.body.data.totalPrice).toBe(115000);
    expect(db.vouchers.find((v) => v.code === 'QUANA20K').used_count).toBe(1);
    expect(db.users.find((u) => u._id === buyerId).coins).toBe(500);

    // 2.3: Cố dùng lại mã QUANA20K (usage_limit = 1) ở đơn thứ 2 -> Bị chặn 400
    const secondVoucherAttempt = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 2 }],
        voucherCode: 'QUANA20K',
        shippingFee: 16000,
        paymentMethod: 'COD'
      });
    expect(secondVoucherAttempt.statusCode).toBe(400);

    // 2.4: Bắn 2 đơn song song cùng đòi trừ hết 500 Xu còn lại -> Chỉ 1 đơn thành công, số dư Xu không bao giờ âm
    const [race1, race2] = await Promise.all([
      request(orderApp)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${buyerToken}`)
        .send({
          restaurantId: storeAId,
          items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 1 }],
          coinDiscount: 500,
          shippingFee: 16000,
          paymentMethod: 'COD'
        }),
      request(orderApp)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${buyerToken}`)
        .send({
          restaurantId: storeAId,
          items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 1 }],
          coinDiscount: 500,
          shippingFee: 16000,
          paymentMethod: 'COD'
        })
    ]);

    const statuses = [race1.statusCode, race2.statusCode].sort();
    expect(statuses).toEqual([201, 400]);
    expect(db.users.find((u) => u._id === buyerId).coins).toBe(0);
  });

  // ----------------------------------------------------------------------------
  // CS-3: Khóa quyền sở hữu đối với Voucher cá nhân (SORRY- / THANKYOU-)
  // ----------------------------------------------------------------------------
  it('CS-3: Voucher đích danh (user_id) ẩn khỏi người lạ và chặn 403 nếu tài khoản khác cố áp dụng hoặc đặt đơn', async () => {
    const attackerToken = signToken(attackerId, 'CUSTOMER', 'Kẻ Gian');
    const buyerToken = signToken(buyerId, 'CUSTOMER', 'Khách Thật');

    // Người lạ xem danh sách voucher -> không thấy SORRY-VIPBUYER
    const listAttacker = await request(restaurantApp)
      .get(`/api/v1/vouchers?store_id=${storeAId}`)
      .set('Authorization', `Bearer ${attackerToken}`);
    expect(listAttacker.body.data.some((v) => v.code === 'SORRY-VIPBUYER')).toBe(false);

    // Chủ sở hữu xem danh sách voucher -> thấy SORRY-VIPBUYER
    const listBuyer = await request(restaurantApp)
      .get(`/api/v1/vouchers?store_id=${storeAId}`)
      .set('Authorization', `Bearer ${buyerToken}`);
    expect(listBuyer.body.data.some((v) => v.code === 'SORRY-VIPBUYER')).toBe(true);

    // Người lạ cố đặt đơn dùng mã SORRY-VIPBUYER -> Bị chặn 403
    const stealRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 1 }],
        voucherCode: 'SORRY-VIPBUYER',
        shippingFee: 16000,
        paymentMethod: 'COD'
      });
    expect(stealRes.statusCode).toBe(403);
  });

  // ----------------------------------------------------------------------------
  // CS-4: Hoàn trả Xu & Lượt Voucher khi đơn hủy (CANCELLED / payment.failed / quá hạn 15p)
  // ----------------------------------------------------------------------------
  it('CS-4: Tự động hoàn lại đúng số Xu và lượt Voucher (idempotent) khi đơn VNPay thất bại, khách hủy hoặc quá hạn 15 phút', async () => {
    expect(orderEventWorker?.registerOrderEventConsumers).toEqual(expect.any(Function));
    await orderEventWorker.registerOrderEventConsumers();

    const buyerToken = signToken(buyerId, 'CUSTOMER', 'Khách Thật');

    // Đặt đơn VNPay dùng QUANA20K + 1.000 Xu
    const createRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 2 }],
        voucherCode: 'QUANA20K',
        coinDiscount: 1000,
        shippingFee: 16000,
        paymentMethod: 'VNPAY'
      });
    expect(createRes.statusCode).toBe(201);
    const orderId = String(createRes.body.data._id);

    expect(db.users.find((u) => u._id === buyerId).coins).toBe(500);
    expect(db.vouchers.find((v) => v.code === 'QUANA20K').used_count).toBe(1);

    // Giả lập sự kiện payment.failed bắn tới 2 lần (kiểm tra tính idempotent)
    await paymentMq.publishEvent('food_order_topic', 'payment.failed', { orderId, reason: 'User cancelled VNPay' });
    await paymentMq.publishEvent('food_order_topic', 'payment.failed', { orderId, reason: 'Duplicate webhook' });

    const cancelledOrder = db.orders.find((o) => String(o._id) === orderId);
    expect(cancelledOrder.status).toBe('CANCELLED');
    // Xu hoàn về đúng 1.500 (không bị cộng đúp thành 2.500!) và lượt voucher về 0
    expect(db.users.find((u) => u._id === buyerId).coins).toBe(1500);
    expect(db.vouchers.find((v) => v.code === 'QUANA20K').used_count).toBe(0);
    expect(redisStore.get('voucher:quota:QUANA20K')).toBe(1);

    // Kiểm tra thêm luồng expireStalePendingOrders (đơn VNPay treo > 15 phút) cũng hoàn Xu
    const staleRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 2 }],
        coinDiscount: 600,
        shippingFee: 16000,
        paymentMethod: 'VNPAY'
      });
    const staleOrder = db.orders.find((o) => String(o._id) === String(staleRes.body.data._id));
    staleOrder.createdAt = new Date(Date.now() - 20 * 60 * 1000);
    expect(db.users.find((u) => u._id === buyerId).coins).toBe(900);

    await expireStalePendingOrders();
    expect(staleOrder.status).toBe('CANCELLED');
    expect(db.users.find((u) => u._id === buyerId).coins).toBe(1500);
  });

  // ----------------------------------------------------------------------------
  // CS-5: Whitelist paymentMethod (chặn MOCK bypass) & xử lý êm đơn 0đ
  // ----------------------------------------------------------------------------
  it('CS-5: Chặn 400 với paymentMethod lạ (chống bypass thanh toán MOCK) và tự xác nhận đơn 0đ hợp lệ không kẹt ở VNPay', async () => {
    expect(orderEventWorker?.registerOrderEventConsumers).toEqual(expect.any(Function));
    expect(paymentEventWorker?.registerPaymentEventConsumers).toEqual(expect.any(Function));
    await orderEventWorker.registerOrderEventConsumers();
    await paymentEventWorker.registerPaymentEventConsumers();

    const buyerToken = signToken(buyerId, 'CUSTOMER', 'Khách Thật');

    // 5.1: Gửi paymentMethod = 'MOCK' hoặc 'FREE_BYPASS' -> Bị từ chối 400
    const mockBypass = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 1 }],
        paymentMethod: 'MOCK'
      });
    expect(mockBypass.statusCode).toBe(400);

    // 5.2: Đơn 60k + ship 16k = 76k, dùng voucher sàn SANFULL100K (-60k tiền món) + 1.500 Xu...
    // Nếu tổng tiền thanh toán thực tế = 0đ (VD dùng thêm xu đủ trả luôn phí ship hoặc voucher + xu phủ hết)
    db.users.find((u) => u._id === buyerId).coins = 20000;
    const zeroPayRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 1 }],
        voucherCode: 'SANFULL100K',
        coinDiscount: 16000,
        shippingFee: 16000,
        paymentMethod: 'VNPAY'
      });

    expect(zeroPayRes.statusCode).toBe(201);
    expect(zeroPayRes.body.data.totalPrice).toBe(0);
    const savedZeroOrder = db.orders.find((o) => String(o._id) === String(zeroPayRes.body.data._id));
    expect(['CONFIRMED', 'FINDING_DRIVER']).toContain(savedZeroOrder.status);
  });

  // ----------------------------------------------------------------------------
  // CS-6: 7 RabbitMQ Consumers + State Machine Guard + SSE + Chống đúp vận đơn COD
  // ----------------------------------------------------------------------------
  it('CS-6: Chuỗi sự kiện RabbitMQ cập nhật đúng tiến trình, phát SSE realtime, không tạo đúp vận đơn COD và chặn ghi đè lùi trạng thái', async () => {
    expect(orderEventWorker?.registerOrderEventConsumers).toEqual(expect.any(Function));
    expect(paymentEventWorker?.registerPaymentEventConsumers).toEqual(expect.any(Function));
    expect(deliveryEventWorker?.registerDeliveryEventConsumers).toEqual(expect.any(Function));

    await orderEventWorker.registerOrderEventConsumers();
    await paymentEventWorker.registerPaymentEventConsumers();
    await deliveryEventWorker.registerDeliveryEventConsumers();

    const buyerToken = signToken(buyerId, 'CUSTOMER', 'Khách Thật');

    // Theo dõi SSE stream của khách hàng
    const sseReq = new EventEmitter();
    const sseRes = new EventEmitter();
    const sseChunks = [];
    sseRes.writeHead = jest.fn();
    sseRes.flushHeaders = jest.fn();
    sseRes.write = jest.fn((chunk) => sseChunks.push(chunk));
    sseRes.writableEnded = false;
    sseRes.destroyed = false;
    orderRealtimeHub.subscribe(sseReq, sseRes, { customerId: buyerId });

    // Đặt đơn COD -> Tự động qua paymentWorker -> deliveryWorker -> orderEventWorker
    const codRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 1 }],
        shippingFee: 16000,
        paymentMethod: 'COD'
      });
    expect(codRes.statusCode).toBe(201);
    const orderId = String(codRes.body.data._id);

    // Chỉ được phép tạo ĐÚNG 1 bản ghi Delivery cho đơn COD này!
    expect(db.deliveries.filter((d) => String(d.orderId) === orderId)).toHaveLength(1);
    expect(db.orders.find((o) => String(o._id) === orderId).status).toBe('FINDING_DRIVER');

    // Tài xế nhận đơn -> Đang giao -> Hoàn tất
    await deliveryMq.publishEvent('food_order_topic', 'delivery.driver_assigned', {
      orderId,
      driverInfo: { name: 'Tài Xế Test', phone: '0909111222', vehicle: '59-A1 123.45' }
    });
    expect(db.orders.find((o) => String(o._id) === orderId).status).toBe('DRIVER_ASSIGNED');

    // Sự kiện đến trễ (delivery.created / order.paid) KHÔNG được kéo lùi DRIVER_ASSIGNED về FINDING_DRIVER
    await deliveryMq.publishEvent('food_order_topic', 'delivery.created', { orderId });
    await paymentMq.publishEvent('food_order_topic', 'order.paid', { orderId });
    expect(db.orders.find((o) => String(o._id) === orderId).status).toBe('DRIVER_ASSIGNED');

    await deliveryMq.publishEvent('food_order_topic', 'delivery.delivering', { orderId });
    expect(db.orders.find((o) => String(o._id) === orderId).status).toBe('DELIVERING');

    await deliveryMq.publishEvent('food_order_topic', 'order.completed', { orderId });
    expect(db.orders.find((o) => String(o._id) === orderId).status).toBe('DELIVERED');

    // Sau khi đã DELIVERED, sự kiện payment.failed hoặc payment.success đến muộn KHÔNG được ghi đè!
    await paymentMq.publishEvent('food_order_topic', 'payment.failed', { orderId });
    await paymentMq.publishEvent('food_order_topic', 'payment.success', { orderId });
    expect(db.orders.find((o) => String(o._id) === orderId).status).toBe('DELIVERED');

    // Kiểm tra SSE đã phát đầy đủ cập nhật từ RabbitMQ consumers
    const sseOutput = sseChunks.join('');
    expect(sseOutput).toContain('DRIVER_ASSIGNED');
    expect(sseOutput).toContain('DELIVERING');
    expect(sseOutput).toContain('DELIVERED');
    sseReq.emit('close');
  });

  // ----------------------------------------------------------------------------
  // CS-7: Xác minh quyền Review nhận 1.000 Xu, Khóa quyền Chủ quán chéo & Group Checkout
  // ----------------------------------------------------------------------------
  it('CS-7: Chặn bịa/mượn đơn để đánh giá farm 1.000 Xu, chặn Chủ quán B can thiệp đơn Quán A, và xác thực giá/settlement cho Group Checkout', async () => {
    const buyerToken = signToken(buyerId, 'CUSTOMER', 'Khách Thật');
    const attackerToken = signToken(attackerId, 'CUSTOMER', 'Kẻ Gian');
    const ownerBToken = signToken(ownerBId, 'RESTAURANT_OWNER', 'Chủ Quán B');
    const driverToken = signToken('65f000000000000000000999', 'DRIVER', 'Tài Xế');

    // 7.1: Kẻ gian bịa mã đơn hàng không tồn tại để farm 1.000 Xu -> Bị chặn 400/404, 0 Xu cộng thêm
    const fakeReview = await request(restaurantApp)
      .post('/api/v1/reviews')
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({
        order_id: '65f999999999999999999999',
        store_id: storeAId,
        rating: 5,
        comment: 'Review ảo kiếm xu'
      });
    expect([400, 404]).toContain(fakeReview.statusCode);
    expect(db.users.find((u) => u._id === attackerId).coins).toBe(0);

    // 7.2: Khách thật tạo đơn tại Quán A (đang PENDING)
    const orderRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 1 }],
        shippingFee: 16000,
        paymentMethod: 'COD'
      });
    const orderId = String(orderRes.body.data._id);

    // Chủ quán B cố tình chuyển trạng thái hoặc sửa món trong đơn của Quán A -> Bị chặn 403!
    const crossStoreStatus = await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${ownerBToken}`)
      .send({ status: 'CANCELLED' });
    expect(crossStoreStatus.statusCode).toBe(403);

    const crossStoreModify = await request(orderApp)
      .put(`/api/v1/orders/${orderId}/modify`)
      .set('Authorization', `Bearer ${ownerBToken}`)
      .send({ items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 1000, quantity: 1 }] });
    expect(crossStoreModify.statusCode).toBe(403);

    // Đơn chưa DELIVERED mà khách đã đòi gửi đánh giá -> Bị chặn 400
    const prematureReview = await request(restaurantApp)
      .post('/api/v1/reviews')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ order_id: orderId, store_id: storeAId, rating: 5, comment: 'Chưa giao đã khen' });
    expect(prematureReview.statusCode).toBe(400);

    // Tài xế giao xong -> DELIVERED
    await request(orderApp)
      .put(`/api/v1/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'DELIVERED' });

    // Kẻ gian lấy orderId thật đã DELIVERED của Buyer để đánh giá cướp Xu -> Bị chặn 403
    const hijackReview = await request(restaurantApp)
      .post('/api/v1/reviews')
      .set('Authorization', `Bearer ${attackerToken}`)
      .send({ order_id: orderId, store_id: storeAId, rating: 1, comment: 'Dìm quán' });
    expect(hijackReview.statusCode).toBe(403);

    // Chính chủ Buyer đánh giá sau khi DELIVERED -> Thành công 201 & cộng đúng 1.000 Xu (1500 -> 2500)
    const validReview = await request(restaurantApp)
      .post('/api/v1/reviews')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ order_id: orderId, store_id: storeAId, rating: 5, comment: 'Cơm sườn siêu ngon!' });
    expect(validReview.statusCode).toBe(201);
    expect(db.users.find((u) => u._id === buyerId).coins).toBe(2500);

    // 7.3: Group Order Checkout cũng chống sửa giá 1đ và đính kèm settlement snapshot
    const roomRes = await request(orderApp)
      .post('/api/v1/orders/group-order/create')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ restaurantId: storeAId, shippingFee: 16000 });
    const roomCode = roomRes.body.data.roomCode;

    await request(orderApp)
      .post(`/api/v1/orders/group-order/${roomCode}/items`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 1, quantity: 2 });

    const groupCheckout = await request(orderApp)
      .post(`/api/v1/orders/group-order/${roomCode}/checkout`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ paymentMethod: 'COD', coinDiscount: 500 });

    expect(groupCheckout.statusCode).toBe(201);
    // Giá món bị sửa thành 1đ phải được server kéo lại đúng 60.000đ x 2 = 120.000đ + 16.000đ - 500 Xu = 135.500đ
    expect(groupCheckout.body.order.originalTotal).toBe(120000);
    expect(groupCheckout.body.order.totalPrice).toBe(135500);
    expect(groupCheckout.body.order.settlement).toBeDefined();
    expect(db.users.find((u) => u._id === buyerId).coins).toBe(2000);
  });

  // ----------------------------------------------------------------------------
  // CS-8: Tương thích 100% bản Live Web (Render + Vercel) ngay cả khi thiếu INTERNAL_API_SECRET
  // ----------------------------------------------------------------------------
  it('CS-8: Khi trên Render chưa khai báo INTERNAL_API_SECRET (chỉ có JWT_SECRET dùng chung), luồng đặt đơn Voucher+Xu & Đánh giá vẫn chạy trơn tru nhưng kẻ gian ngoài luồng vẫn bị chặn 401/403', async () => {
    const savedInternalSecret = process.env.INTERNAL_API_SECRET;
    delete process.env.INTERNAL_API_SECRET;
    delete process.env.INTERNAL_SERVICE_SECRET;

    try {
      const buyerToken = signToken(buyerId, 'CUSTOMER', 'Khách Live Web');
      const driverToken = signToken('65f000000000000000000999', 'DRIVER', 'Tài Xế Live');

      // 8.1: Kẻ gian gọi thẳng vào endpoint nội bộ vẫn bị chặn tuyệt đối (401 / 403)
      const directRedeemUnauth = await request(restaurantApp)
        .post('/api/v1/vouchers/internal/redeem')
        .send({ voucher_code: 'QUANA20K', cart_total: 120000, store_id: storeAId });
      expect(directRedeemUnauth.statusCode).toBe(401);

      const directRewardAsCustomer = await request(authApp)
        .post('/api/v1/auth/coins/reward')
        .set('Authorization', `Bearer ${buyerToken}`)
        .send({ userId: buyerId, amount: 99999 });
      expect(directRewardAsCustomer.statusCode).toBe(403);

      // 8.2: Khách trên web thật đặt đơn dùng Voucher + Xu -> các service tự ký x-internal-token qua JWT_SECRET
      const orderRes = await request(orderApp)
        .post('/api/v1/orders')
        .set('Authorization', `Bearer ${buyerToken}`)
        .send({
          restaurantId: storeAId,
          items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 2 }],
          voucherCode: 'QUANA20K',
          coinDiscount: 500,
          shippingFee: 16000,
          paymentMethod: 'COD'
        });
      expect(orderRes.statusCode).toBe(201);
      expect(orderRes.body.data.voucherDiscount).toBe(20000);
      expect(orderRes.body.data.coinDiscount).toBe(500);
      expect(orderRes.body.data.totalPrice).toBe(115500);
      expect(db.users.find((u) => u._id === buyerId).coins).toBe(1000);

      // 8.3: Giao hàng hoàn tất -> Khách gửi đánh giá nhận +1.000 Xu thành công
      const orderId = String(orderRes.body.data._id);
      await request(orderApp)
        .put(`/api/v1/orders/${orderId}/status`)
        .set('Authorization', `Bearer ${driverToken}`)
        .send({ status: 'DELIVERED' });

      const reviewRes = await request(restaurantApp)
        .post('/api/v1/reviews')
        .set('Authorization', `Bearer ${buyerToken}`)
        .send({ order_id: orderId, store_id: storeAId, rating: 5, comment: 'Chạy mượt trên Render!' });
      expect(reviewRes.statusCode).toBe(201);
      expect(db.users.find((u) => u._id === buyerId).coins).toBe(2000);
    } finally {
      process.env.INTERNAL_API_SECRET = savedInternalSecret;
    }
  });

  // ----------------------------------------------------------------------------
  // CS-9: Chống bơm tiền giả sync-settlements, khóa POST/PUT restaurants & bảo mật PIN Ví
  // ----------------------------------------------------------------------------
  it('CS-9: Chặn unauth/mass-assignment trên /restaurants, chống giả mạo sync-settlements từ body, băm ẩn mã PIN và khóa sau 5 lần nhập sai', async () => {
    const ownerAToken = signToken(ownerAId, 'RESTAURANT_OWNER', 'Chủ Quán A');
    const ownerBToken = signToken(ownerBId, 'RESTAURANT_OWNER', 'Chủ Quán B');
    const buyerToken = signToken(buyerId, 'CUSTOMER', 'Khách Thật');
    const driverToken = signToken('65f000000000000000000999', 'DRIVER', 'Tài Xế');

    // 9.1: Chặn 401 khi gọi POST /api/v1/restaurants hoặc PUT /api/v1/restaurants/:id không có token
    const unauthCreate = await request(restaurantApp)
      .post('/api/v1/restaurants')
      .send({ name: 'Quán Lậu', address: '123 Đường Ảo', phone: '0909123123' });
    expect(unauthCreate.statusCode).toBe(401);

    const unauthUpdate = await request(restaurantApp)
      .put(`/api/v1/restaurants/${storeAId}`)
      .send({ wallet: { availableBalance: 99999999 } });
    expect(unauthUpdate.statusCode).toBe(401);

    // Chủ quán B cố sửa quán A -> 403; Chủ quán A cố truyền wallet/rating qua PUT /:id -> bị lọc sạch (không đổi số dư ví)
    const crossOwnerUpdate = await request(restaurantApp)
      .put(`/api/v1/restaurants/${storeAId}`)
      .set('Authorization', `Bearer ${ownerBToken}`)
      .send({ name: 'Bị Chiếm Quyền' });
    expect(crossOwnerUpdate.statusCode).toBe(403);

    await request(restaurantApp)
      .put(`/api/v1/restaurants/${storeAId}`)
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({ name: 'Cơm Tấm Quán A Chính Chủ', wallet: { availableBalance: 88888888 }, rating: 5.0 });
    expect(db.restaurants.find((r) => r._id === storeAId).wallet?.availableBalance || 0).toBe(0);

    // 9.2: Chủ quán A gửi JSON đơn hàng giả vào sync-settlements -> Server phớt lờ body, kéo đơn thật từ order-service (0đ)
    const fakeSync = await request(restaurantApp)
      .post('/api/v1/stores/my-store/sync-settlements')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({
        completedOrders: [{ _id: '65ffakeorder000000000001', restaurantId: storeAId, originalTotal: 5000000, status: 'DELIVERED' }],
        reviewStats: { count: 500, avgRating: 5.0 }
      });
    expect(fakeSync.statusCode).toBe(200);
    expect(fakeSync.body.settledNewCount).toBe(0);
    expect(db.restaurants.find((r) => r._id === storeAId).wallet.availableBalance).toBe(0);

    // Khi có đơn thật DELIVERED (200.000đ tiền món -> Quán Hộ KD nhận 200k - 25% - 1.5% = 147.000đ)
    const realOrd = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 100000, quantity: 2 }],
        shippingFee: 16000,
        paymentMethod: 'COD'
      });
    await request(orderApp)
      .put(`/api/v1/orders/${realOrd.body.data._id}/status`)
      .set('Authorization', `Bearer ${driverToken}`)
      .send({ status: 'DELIVERED' });

    const realSync = await request(restaurantApp)
      .post('/api/v1/stores/my-store/sync-settlements')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({});
    expect(realSync.statusCode).toBe(200);
    expect(realSync.body.settledNewCount).toBe(1);
    expect(db.restaurants.find((r) => r._id === storeAId).wallet.availableBalance).toBe(147000);

    // 9.3: Thiết lập mã PIN -> băm SHA-256 (không lưu chữ rõ '654321'), không lộ trong GET /wallet, khóa 429 sau 5 lần sai
    const setPinRes = await request(restaurantApp)
      .post('/api/v1/stores/my-store/wallet')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({ action: 'set_pin', newPin: '654321' });
    expect(setPinRes.statusCode).toBe(200);
    expect(db.restaurants.find((r) => r._id === storeAId).wallet.walletPinHash).not.toBe('654321');

    const getWalletRes = await request(restaurantApp)
      .get('/api/v1/stores/my-store/wallet')
      .set('Authorization', `Bearer ${ownerAToken}`);
    expect(getWalletRes.body.data.wallet.walletPinHash).toBeUndefined();
    expect(getWalletRes.body.data.wallet.hasPin).toBe(true);

    for (let attempt = 1; attempt <= 5; attempt++) {
      await request(restaurantApp)
        .post('/api/v1/stores/my-store/wallet')
        .set('Authorization', `Bearer ${ownerAToken}`)
        .send({ action: 'withdraw', amount: 100000, pin: '000000' });
    }

    // Lần thứ 6: kể cả nhập ĐÚNG mã PIN '654321' ngay lúc đang bị khóa tạm thời vẫn bị chặn 429!
    const lockedWithdraw = await request(restaurantApp)
      .post('/api/v1/stores/my-store/wallet')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({ action: 'withdraw', amount: 100000, pin: '654321' });
    expect(lockedWithdraw.statusCode).toBe(429);
    expect(db.restaurants.find((r) => r._id === storeAId).wallet.availableBalance).toBe(147000);
  });

  // ----------------------------------------------------------------------------
  // CS-10: Chống Replay vnpay-return khi F5 trang kết quả thanh toán
  // ----------------------------------------------------------------------------
  it('CS-10: Khách F5 lại URL callback vnpay-return đã SUCCESS vẫn redirect mượt nhưng KHÔNG bắn trùng event RabbitMQ', async () => {
    const Payment = require('../../services/payment-service/src/models/Payment');
    const orderId = '65f000000000000000000888';
    await Payment.create({
      orderId,
      amount: 136000,
      status: 'PENDING',
      paymentMethod: 'VNPAY',
      transactionId: 'VNP-INIT-888'
    });

    mockVerifyVNPayReturn.mockReturnValue({
      isValid: true,
      orderId,
      amount: 136000,
      responseCode: '00',
      transactionNo: 'VNP_REAL_TXN_01',
      rawParams: { vnp_ResponseCode: '00' }
    });

    paymentMq.publishEvent.mockClear();

    // Lần 1: Chuyển sang SUCCESS và bắn đúng 1 cặp sự kiện (payment.success + order.paid)
    const firstReturn = await request(paymentApp).get('/api/v1/payments/vnpay-return?vnp_TxnRef=' + orderId);
    expect(firstReturn.statusCode).toBe(302);
    expect(paymentMq.publishEvent).toHaveBeenCalledTimes(2);

    // Lần 2 (F5 trình duyệt): Redirect 302 bình thường nhưng KHÔNG bắn lặp sự kiện lần nữa
    const replayReturn = await request(paymentApp).get('/api/v1/payments/vnpay-return?vnp_TxnRef=' + orderId);
    expect(replayReturn.statusCode).toBe(302);
    expect(paymentMq.publishEvent).toHaveBeenCalledTimes(2);
  });

  // ----------------------------------------------------------------------------
  // CS-11: Pre-Commit Audit — Chặn mạo danh Host Group Order, đơn 0đ Group/COD, ẩn PIN public & IDOR đơn lẻ
  // ----------------------------------------------------------------------------
  it('CS-11: Chặn mạo danh hostId không token ở Group Order, đẩy đơn 0đ Group/COD sang FINDING_DRIVER, tính đủ ship khi bỏ trống shippingFee, ẩn walletPinHash public và chặn IDOR GET /orders/:id', async () => {
    await orderEventWorker.registerOrderEventConsumers();
    await paymentEventWorker.registerPaymentEventConsumers();
    await deliveryEventWorker.registerDeliveryEventConsumers();

    const buyerToken = signToken(buyerId, 'CUSTOMER', 'Khách Thật');
    const attackerToken = signToken(attackerId, 'CUSTOMER', 'Kẻ Gian');
    const ownerAToken = signToken(ownerAId, 'RESTAURANT_OWNER', 'Chủ Quán A');

    // 11.1: Tạo phòng Group Order bằng tài khoản thật -> Kẻ lạ không có JWT giả mạo hostId trong body phải bị chặn 401
    const roomRes = await request(orderApp)
      .post('/api/v1/orders/group-order/create')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ restaurantId: storeAId, restaurantName: 'Cơm Tấm Quán A', shippingFee: 16000 });
    expect(roomRes.statusCode).toBe(201);
    const roomCode = roomRes.body.data.roomCode;

    await request(orderApp)
      .post(`/api/v1/orders/group-order/${roomCode}/items`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 1 });

    const spoofLock = await request(orderApp)
      .post(`/api/v1/orders/group-order/${roomCode}/lock`)
      .send({ hostId: buyerId, status: 'LOCKED' });
    expect(spoofLock.statusCode).toBe(401);

    const spoofCheckout = await request(orderApp)
      .post(`/api/v1/orders/group-order/${roomCode}/checkout`)
      .send({
        hostId: buyerId,
        voucherCode: 'SORRY-VIPBUYER',
        coinDiscount: 1000,
        paymentMethod: 'COD'
      });
    expect(spoofCheckout.statusCode).toBe(401);
    expect(db.users.find((u) => u._id === buyerId).coins).toBe(1500);
    expect(db.vouchers.find((v) => v.code === 'SORRY-VIPBUYER').used_count).toBe(0);

    // 11.2: Host thật chốt đơn nhóm 0đ (SANFULL100K + 16.000 Xu) -> phát order.paid -> tự động lên FINDING_DRIVER
    db.users.find((u) => u._id === buyerId).coins = 40000;
    const realGroupCheckout = await request(orderApp)
      .post(`/api/v1/orders/group-order/${roomCode}/checkout`)
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        voucherCode: 'SANFULL100K',
        coinDiscount: 16000,
        paymentMethod: 'VNPAY'
      });
    expect(realGroupCheckout.statusCode).toBe(201);
    expect(realGroupCheckout.body.order.totalPrice).toBe(0);
    const savedGroupOrd = db.orders.find((o) => String(o._id) === String(realGroupCheckout.body.order._id));
    expect(savedGroupOrd.status).toBe('FINDING_DRIVER');

    // Đơn lẻ 0đ chọn COD cũng phải lên FINDING_DRIVER, không bị kẹt ở PENDING
    const zeroCodRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 1 }],
        voucherCode: 'SANFULL100K',
        coinDiscount: 16000,
        shippingFee: 16000,
        paymentMethod: 'COD'
      });
    expect(zeroCodRes.statusCode).toBe(201);
    expect(zeroCodRes.body.data.totalPrice).toBe(0);
    const savedZeroCod = db.orders.find((o) => String(o._id) === String(zeroCodRes.body.data._id));
    expect(savedZeroCod.status).toBe('FINDING_DRIVER');

    // 11.3: Cố tình bỏ trống hoàn toàn trường shippingFee -> Server vẫn cộng đủ 16.000đ phí ship vào totalPrice
    const omitShipRes = await request(orderApp)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${buyerToken}`)
      .send({
        restaurantId: storeAId,
        items: [{ menuItemId: 'dish_com_suon', name: 'Cơm Sườn Bì Chả', price: 60000, quantity: 1 }],
        paymentMethod: 'COD'
      });
    expect(omitShipRes.statusCode).toBe(201);
    expect(omitShipRes.body.data.shippingFee).toBe(16000);
    expect(omitShipRes.body.data.totalPrice).toBe(76000);

    // 11.4: Kẻ gian dùng tài khoản khác gọi GET /api/v1/orders/:id của khách -> Chặn IDOR 403
    const idorOrderRes = await request(orderApp)
      .get(`/api/v1/orders/${omitShipRes.body.data._id}`)
      .set('Authorization', `Bearer ${attackerToken}`);
    expect(idorOrderRes.statusCode).toBe(403);

    // 11.5: Chủ quán đặt PIN ví -> API public GET /restaurants/:id và GET /restaurants không được lộ walletPinHash
    await request(restaurantApp)
      .post('/api/v1/stores/my-store/wallet')
      .set('Authorization', `Bearer ${ownerAToken}`)
      .send({ action: 'set_pin', newPin: '888999' });

    const pubDetail = await request(restaurantApp).get(`/api/v1/restaurants/${storeAId}`);
    expect(pubDetail.statusCode).toBe(200);
    expect(pubDetail.body.data.wallet?.walletPinHash).toBeUndefined();
    expect(pubDetail.body.data.wallet?.hasPin).toBe(true);

    const pubList = await request(restaurantApp).get('/api/v1/restaurants?refresh=true');
    expect(pubList.statusCode).toBe(200);
    const listedStoreA = pubList.body.data.find((s) => String(s._id) === storeAId);
    expect(listedStoreA.wallet?.walletPinHash).toBeUndefined();
  });
});
