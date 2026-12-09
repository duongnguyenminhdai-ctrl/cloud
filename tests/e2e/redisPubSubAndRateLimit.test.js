const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const ROOT = path.resolve(__dirname, '../..');
const RESTAURANT_REDIS_PATH = path.join(ROOT, 'services/restaurant-service/src/config/redis.js');
const RESTAURANT_HUB_PATH = path.join(ROOT, 'services/restaurant-service/src/utils/realtimeHub.js');
const RESTAURANT_AI_CTRL_PATH = path.join(ROOT, 'services/restaurant-service/src/controllers/aiAssistantController.js');
const ORDER_REDIS_PATH = path.join(ROOT, 'services/order-service/src/config/redis.js');
const ORDER_HUB_PATH = path.join(ROOT, 'services/order-service/src/utils/realtimeHub.js');

function createFakeSseConnection() {
  const req = new EventEmitter();
  const events = [];
  let pendingEvent = null;

  const res = new EventEmitter();
  res.writableEnded = false;
  res.destroyed = false;
  res.headers = null;
  res.writeHead = jest.fn((statusCode, headers) => {
    res.statusCode = statusCode;
    res.headers = headers;
  });
  res.flushHeaders = jest.fn();
  res.flush = jest.fn();
  res.write = jest.fn((chunk) => {
    const text = String(chunk || '');
    for (const line of text.split('\n')) {
      if (line.startsWith('event: ')) {
        pendingEvent = line.slice('event: '.length).trim();
      } else if (line.startsWith('data: ')) {
        const rawJson = line.slice('data: '.length).trim();
        try {
          events.push({ event: pendingEvent, data: JSON.parse(rawJson) });
        } catch {
          events.push({ event: pendingEvent, data: rawJson });
        }
        pendingEvent = null;
      }
    }
    return true;
  });

  const close = () => {
    res.writableEnded = true;
    req.emit('close');
    res.emit('close');
  };

  return { req, res, events, close };
}

function createInMemoryPubSubBus() {
  const channelSubscribers = new Map();

  return {
    createRedisMock() {
      return {
        isRedisReady: () => true,
        publishPubSub: jest.fn(async (channel, payload) => {
          const handlers = channelSubscribers.get(channel);
          if (!handlers || handlers.size === 0) return true;
          const cloned = JSON.parse(JSON.stringify(payload));
          // Giống Redis Pub/Sub thật: phát tới TẤT CẢ subscriber kể cả chính replica phát tin
          // để kiểm chứng cơ chế lọc chống trùng lặp theo origin === INSTANCE_ID
          for (const handler of Array.from(handlers)) {
            handler(cloned);
          }
          return true;
        }),
        subscribePubSub: jest.fn(async (channel, handler) => {
          if (!channelSubscribers.has(channel)) {
            channelSubscribers.set(channel, new Set());
          }
          channelSubscribers.get(channel).add(handler);
          return true;
        }),
        closePubSub: jest.fn(async () => {})
      };
    }
  };
}

function createMockExpressRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

function extractYamlResourceBlock(yamlText, logicalId) {
  const lines = yamlText.split(/\r?\n/);
  const startIdx = lines.findIndex((l) => l === `  ${logicalId}:`);
  if (startIdx === -1) return '';
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (/^  [A-Za-z0-9]+:\s*$/.test(lines[i]) || /^[A-Za-z0-9]+:\s*$/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }
  return lines.slice(startIdx, endIdx).join('\n');
}

describe('Redis Pub/Sub SSE Backplane & Distributed AI Rate Limit (Multi-Replica E2E)', () => {
  afterEach(() => {
    delete process.env.ENABLE_AI_RATE_LIMIT_IN_TEST;
    delete process.env.REDIS_PUBSUB_PREFIX;
    jest.dontMock(RESTAURANT_REDIS_PATH);
    jest.dontMock(ORDER_REDIS_PATH);
    jest.restoreAllMocks();
  });

  test('1. Restaurant Service: Task B (0 client) phát sự kiện qua Redis Pub/Sub sang Task A (1 client) đúng 1 lần và không dội ngược', async () => {
    const bus = createInMemoryPubSubBus();
    let hubA;
    let hubB;

    jest.isolateModules(() => {
      jest.doMock(RESTAURANT_REDIS_PATH, () => bus.createRedisMock());
      hubA = require(RESTAURANT_HUB_PATH);
    });

    jest.isolateModules(() => {
      jest.doMock(RESTAURANT_REDIS_PATH, () => bus.createRedisMock());
      hubB = require(RESTAURANT_HUB_PATH);
    });

    expect(hubA.INSTANCE_ID).not.toBe(hubB.INSTANCE_ID);

    hubA.initRedisPubSub();
    hubB.initRedisPubSub();
    await new Promise(setImmediate);

    const connA = createFakeSseConnection();
    hubA.subscribe(connA.req, connA.res, ['merchant:owner_1', 'store:store_1']);
    expect(hubA.getActiveClientCount()).toBe(1);
    expect(hubB.getActiveClientCount()).toBe(0);

    // Task B không có SSE client cục bộ nhưng vẫn phải publish lên Redis Pub/Sub
    hubB.emitStoreUpdate({
      ownerId: 'owner_1',
      storeId: 'store_1',
      event: 'notification.created',
      notification: { title: 'Đơn hàng mới #FF-901' }
    });
    await new Promise(setImmediate);

    const notifEventsA = connA.events.filter((e) => e.event === 'notification.created');
    expect(notifEventsA).toHaveLength(1);
    expect(notifEventsA[0].data.storeId).toBe('store_1');
    expect(notifEventsA[0].data.notification.title).toBe('Đơn hàng mới #FF-901');

    // Gắn thêm client trên Task B rồi phát lại từ Task B:
    // - Client trên Task B chỉ nhận ĐÚNG 1 lần (local), bỏ qua bản echo từ Pub/Sub
    // - Client trên Task A nhận thêm ĐÚNG 1 lần (remote)
    const connB = createFakeSseConnection();
    hubB.subscribe(connB.req, connB.res, ['merchant:owner_1']);
    hubB.emitStoreUpdate({
      ownerId: 'owner_1',
      storeId: 'store_1',
      event: 'voucher.updated',
      includePublic: false
    });
    await new Promise(setImmediate);

    expect(connB.events.filter((e) => e.event === 'voucher.updated')).toHaveLength(1);
    expect(connA.events.filter((e) => e.event === 'voucher.updated')).toHaveLength(1);

    connA.close();
    connB.close();
  });

  test('2. Order Service: Task B (0 client) đồng bộ Order SSE và Group Order SSE sang Task A đúng 1 lần, tách bạch theo orderId/roomCode', async () => {
    const bus = createInMemoryPubSubBus();
    let orderHubA;
    let orderHubB;

    jest.isolateModules(() => {
      jest.doMock(ORDER_REDIS_PATH, () => bus.createRedisMock());
      orderHubA = require(ORDER_HUB_PATH);
    });

    jest.isolateModules(() => {
      jest.doMock(ORDER_REDIS_PATH, () => bus.createRedisMock());
      orderHubB = require(ORDER_HUB_PATH);
    });

    expect(orderHubA.INSTANCE_ID).not.toBe(orderHubB.INSTANCE_ID);

    orderHubA.initRedisPubSub();
    orderHubB.initRedisPubSub();
    await new Promise(setImmediate);

    const customerConnA = createFakeSseConnection();
    const groupConnA = createFakeSseConnection();
    orderHubA.subscribe(customerConnA.req, customerConnA.res, { orderId: 'ord_500', customerId: 'cust_500' });
    orderHubA.subscribe(groupConnA.req, groupConnA.res, { roomCode: 'TEAM88' });

    // Task B xử lý cập nhật đơn & phòng đặt nhóm khi local có 0 client
    orderHubB.emitOrderEvent('order.updated', {
      _id: 'ord_500',
      customerId: 'cust_500',
      restaurantId: 'rest_500',
      status: 'PREPARING'
    });
    orderHubB.emitGroupOrderEvent('team88', 'group.item_added', {
      itemName: 'Trà Sữa Trân Châu',
      participant: 'Minh'
    });
    await new Promise(setImmediate);

    const orderUpdatesA = customerConnA.events.filter((e) => e.event === 'order.updated');
    expect(orderUpdatesA).toHaveLength(1);
    expect(orderUpdatesA[0].data.orderId).toBe('ord_500');
    expect(orderUpdatesA[0].data.status).toBe('PREPARING');
    expect(customerConnA.events.filter((e) => e.event === 'group.item_added')).toHaveLength(0);

    const groupUpdatesA = groupConnA.events.filter((e) => e.event === 'group.item_added');
    expect(groupUpdatesA).toHaveLength(1);
    expect(groupUpdatesA[0].data.roomCode).toBe('TEAM88');
    expect(groupUpdatesA[0].data.itemName).toBe('Trà Sữa Trân Châu');
    expect(groupConnA.events.filter((e) => e.event === 'order.updated')).toHaveLength(0);

    // Chống trùng lặp origin khi chính Task B cũng có client đang nối
    const customerConnB = createFakeSseConnection();
    orderHubB.subscribe(customerConnB.req, customerConnB.res, { orderId: 'ord_500' });
    orderHubB.emitOrderEvent('order.updated', {
      _id: 'ord_500',
      customerId: 'cust_500',
      restaurantId: 'rest_500',
      status: 'FINDING_DRIVER'
    });
    await new Promise(setImmediate);

    expect(customerConnB.events.filter((e) => e.event === 'order.updated')).toHaveLength(1);
    expect(customerConnA.events.filter((e) => e.event === 'order.updated')).toHaveLength(2);

    customerConnA.close();
    groupConnA.close();
    customerConnB.close();
  });

  test('3. Distributed AI Rate Limit: 2 replicas chia sẻ chung hạn mức 15 req/phút trên Redis (req thứ 16 trả 429) và tự fallback về RAM khi Redis offline', async () => {
    process.env.ENABLE_AI_RATE_LIMIT_IN_TEST = 'true';

    let redisOnline = true;
    const sharedCounters = new Map();

    const makeDistributedRedisMock = () => ({
      isRedisReady: () => redisOnline,
      incrementRateLimit: jest.fn(async (bucketKey) => {
        if (!redisOnline) return null;
        const nextCount = (sharedCounters.get(bucketKey) || 0) + 1;
        sharedCounters.set(bucketKey, nextCount);
        return { count: nextCount, source: 'redis' };
      }),
      publishPubSub: jest.fn(async () => true),
      subscribePubSub: jest.fn(async () => true)
    });

    let aiCtrlA;
    let aiCtrlB;

    jest.isolateModules(() => {
      jest.doMock(RESTAURANT_REDIS_PATH, () => makeDistributedRedisMock());
      aiCtrlA = require(RESTAURANT_AI_CTRL_PATH);
    });

    jest.isolateModules(() => {
      jest.doMock(RESTAURANT_REDIS_PATH, () => makeDistributedRedisMock());
      aiCtrlB = require(RESTAURANT_AI_CTRL_PATH);
    });

    // 8 request vào Replica A + 7 request vào Replica B từ cùng 1 IP => tổng 15 đều qua cửa rate limit (trả 400 do message rỗng, không gọi Gemini)
    for (let i = 0; i < 8; i += 1) {
      const res = createMockExpressRes();
      await aiCtrlA.chatWithAssistant({ ip: '203.0.113.10', body: { message: '' } }, res);
      expect(res.statusCode).toBe(400);
    }

    for (let i = 0; i < 7; i += 1) {
      const res = createMockExpressRes();
      await aiCtrlB.chatWithAssistant({ ip: '203.0.113.10', body: { message: '' } }, res);
      expect(res.statusCode).toBe(400);
    }

    // Request thứ 16 vào Replica A bị chặn 429 ngay lập tức (dù Replica A mới xử lý 8 req trước đó)
    const blockedResA = createMockExpressRes();
    await aiCtrlA.chatWithAssistant({ ip: '203.0.113.10', body: { message: 'Gợi ý món ngon' } }, blockedResA);
    expect(blockedResA.statusCode).toBe(429);
    expect(blockedResA.body.success).toBe(false);

    // Request thứ 17 vào Replica B cũng bị chặn 429
    const blockedResB = createMockExpressRes();
    await aiCtrlB.chatWithAssistant({ ip: '203.0.113.10', body: { message: 'Gợi ý món ngon' } }, blockedResB);
    expect(blockedResB.statusCode).toBe(429);

    // IP khác không bị ảnh hưởng
    const otherIpRes = createMockExpressRes();
    await aiCtrlA.chatWithAssistant({ ip: '203.0.113.99', body: { message: '' } }, otherIpRes);
    expect(otherIpRes.statusCode).toBe(400);

    // Graceful Fallback về RAM khi Redis offline (incrementRateLimit trả về null)
    redisOnline = false;
    aiCtrlA._resetRateBucketsForTest();
    for (let i = 0; i < 15; i += 1) {
      const res = createMockExpressRes();
      await aiCtrlA.chatWithAssistant({ ip: '198.51.100.7', body: { message: '' } }, res);
      expect(res.statusCode).toBe(400);
    }
    const ramBlockedRes = createMockExpressRes();
    await aiCtrlA.chatWithAssistant({ ip: '198.51.100.7', body: { message: 'Test fallback RAM' } }, ramBlockedRes);
    expect(ramBlockedRes.statusCode).toBe(429);
  });

  test('4. Hạ tầng AWS ECS, Docker Compose & Cô lập dịch vụ: tiêm đủ REDIS_URL cho order-service và 0 import chéo', () => {
    const ecsYaml = fs.readFileSync(path.join(ROOT, 'aws/02-ecs-services.yaml'), 'utf8');
    const orderTd = extractYamlResourceBlock(ecsYaml, 'OrderTaskDefinition');
    expect(orderTd).toContain('Name: REDIS_URL');
    expect(orderTd).toContain('parameter/${ParameterPrefix}/REDIS_URL');

    const composeYaml = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
    const orderComposeMatch = composeYaml.match(/order-service:[\s\S]*?(?=\n  # =|$)/);
    expect(orderComposeMatch).not.toBeNull();
    expect(orderComposeMatch[0]).toContain('REDIS_URL:');
    expect(orderComposeMatch[0]).toContain('redis:');

    const orderPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'services/order-service/package.json'), 'utf8'));
    expect(orderPkg.dependencies.redis).toBeTruthy();

    const orderRedisSrc = fs.readFileSync(ORDER_REDIS_PATH, 'utf8');
    const restRedisSrc = fs.readFileSync(RESTAURANT_REDIS_PATH, 'utf8');
    expect(orderRedisSrc).not.toMatch(/useDb\s*\(/);
    expect(orderRedisSrc).not.toMatch(/restaurant-service|auth-service|payment-service|delivery-service/);
    expect(restRedisSrc).not.toMatch(/useDb\s*\(/);
    expect(restRedisSrc).not.toMatch(/order-service|auth-service|payment-service|delivery-service/);

    // Kiểm tra chuẩn hóa tiền tố kênh theo môi trường (tách aws / local) trên cả 2 service
    process.env.REDIS_PUBSUB_PREFIX = 'AWS';
    const restRedis = jest.requireActual(RESTAURANT_REDIS_PATH);
    const orderRedis = jest.requireActual(ORDER_REDIS_PATH);
    expect(restRedis.resolveRedisKeyPrefix()).toBe('aws');
    expect(orderRedis.resolveRedisKeyPrefix()).toBe('aws');
  });
});
