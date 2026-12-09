const { createClient } = require('redis');

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const isTLS = REDIS_URL.startsWith('rediss://');

function maskUrl(url) {
  try {
    const u = new URL(url);
    if (u.password) u.password = '******';
    return u.toString();
  } catch {
    return url.replace(/:([^:@]+)@/, ':******@');
  }
}

// Cấu hình client hỗ trợ cả Redis thông thường và Upstash Cloud Redis (rediss:// TLS)
const clientOptions = {
  url: REDIS_URL,
  socket: {
    reconnectStrategy: (retries) => {
      // Tự động retry sau tối đa 5 giây khi rớt mạng
      return Math.min(retries * 500, 5000);
    }
  }
};

// Kích hoạt cấu hình TLS nếu dùng giao thức rediss:// của Upstash
if (isTLS) {
  clientOptions.socket.tls = true;
}

const client = createClient(clientOptions);

// Lắng nghe các sự kiện và KHÔNG BAO GIỜ để lỗi làm crash ứng dụng
client.on('error', (err) => {
  console.warn(`[Redis Cache] ⚠️ Cảnh báo kết nối (${maskUrl(REDIS_URL)}):`, err.message);
  console.warn(`[Redis Cache] ℹ️ Hệ thống tự động kích hoạt chế độ Fallback: Truy vấn trực tiếp từ MongoDB Atlas.`);
});

client.on('connect', () => {
  console.log(`[Redis Cache] 🔌 Đang kết nối tới ${isTLS ? 'Upstash Redis (TLS)' : 'Redis'}: ${maskUrl(REDIS_URL)}...`);
});

client.on('ready', () => {
  console.log(`[Redis Cache] ✅ Đã kết nối thành công tới Redis Cache!`);
});

let isConnecting = false;
async function connectRedis() {
  if (client.isOpen || isConnecting) return;
  isConnecting = true;
  try {
    await client.connect();
    isConnecting = false;
  } catch (err) {
    isConnecting = false;
    console.warn(`[Redis Cache] ⚠️ Không thể kết nối Redis lúc khởi động (${err.message}). Tự động fallback về MongoDB Atlas.`);
  }
}

// Khởi chạy kết nối Redis trong background (bỏ qua khi chạy unit/E2E test để tránh treo socket)
if (process.env.NODE_ENV !== 'test') {
  connectRedis().catch(() => {});
}

function isRedisReady() {
  if (!client) return false;
  return client.isReady !== undefined ? Boolean(client.isReady) : Boolean(client.isOpen);
}

/**
 * Đọc dữ liệu từ Redis Cache theo Key (Fallback về null nếu lỗi)
 */
async function getCache(key) {
  try {
    if (!isRedisReady()) return null;
    const data = await client.get(key);
    return data ? JSON.parse(data) : null;
  } catch (err) {
    console.warn(`[Redis Cache] ⚠️ Lỗi đọc cache key "${key}":`, err.message);
    return null; // Tự động fallback về query database
  }
}

/**
 * Ghi dữ liệu vào Redis Cache kèm thời gian TTL (mặc định 3600s = 1 giờ)
 */
async function setCache(key, value, ttlSeconds = 3600) {
  try {
    if (!isRedisReady()) return false;
    await client.set(key, JSON.stringify(value), { EX: ttlSeconds });
    return true;
  } catch (err) {
    console.warn(`[Redis Cache] ⚠️ Lỗi ghi cache key "${key}":`, err.message);
    return false;
  }
}

/**
 * Xóa một hoặc nhiều keys trong Redis Cache
 */
async function deleteCache(...keys) {
  try {
    if (!isRedisReady() || keys.length === 0) return 0;
    const validKeys = keys.filter(Boolean);
    if (validKeys.length === 0) return 0;
    return await client.del(validKeys);
  } catch (err) {
    console.warn(`[Redis Cache] ⚠️ Lỗi xóa cache:`, err.message);
    return 0;
  }
}

/**
 * Invalidate Cache: Tự động xóa cache danh sách & cache chi tiết quán ăn
 */
async function invalidateRestaurantCache(restaurantId = null, ...cityCodes) {
  const baseKeys = [
    'restaurants:all',
    'restaurants:city:all',
    'restaurants:city:hcm',
    'restaurants:city:hn',
    'restaurants:city:dn',
    'restaurants:city:ct',
    'restaurants:city:hp',
    'restaurants:city:bd',
    'restaurants:city:binhduong'
  ];
  cityCodes
    .map((c) => String(c || '').toLowerCase().trim())
    .filter(Boolean)
    .forEach((code) => baseKeys.push(`restaurants:city:${code}`));
  const keysToDelete = [...baseKeys];
  if (restaurantId) {
    keysToDelete.push(`menu:${restaurantId}`);
  }

  // Quét tìm tất cả các key restaurants:* và recommended_stores:* trong Redis
  if (isRedisReady()) {
    try {
      const cityKeys = await client.keys('restaurants:*');
      if (cityKeys && cityKeys.length > 0) {
        keysToDelete.push(...cityKeys);
      }
      const recKeys = await client.keys('recommended_stores:*');
      if (recKeys && recKeys.length > 0) {
        keysToDelete.push(...recKeys);
      }
    } catch (e) {
      console.warn('[Redis Cache] ⚠️ Lỗi quét keys pattern:', e.message);
    }
  }

  const uniqueKeys = Array.from(new Set(keysToDelete));
  const count = await deleteCache(...uniqueKeys);
  console.log(`[Redis Cache] 🧹 Invalidate Cache: Đã xóa ${count} keys [${uniqueKeys.join(', ')}]`);
}

/**
 * Thao tác nguyên tử DECR để trừ quota voucher (Chống Race Condition)
 */
async function decrQuota(key) {
  try {
    if (!isRedisReady()) return null;
    return await client.decr(key);
  } catch (err) {
    console.warn(`[Redis Cache] ⚠️ Lỗi decr key "${key}":`, err.message);
    return null;
  }
}

/**
 * Thao tác nguyên tử INCR để hoàn lại quota voucher khi rollback
 */
async function incrQuota(key) {
  try {
    if (!isRedisReady()) return null;
    return await client.incr(key);
  } catch (err) {
    console.warn(`[Redis Cache] ⚠️ Lỗi incr key "${key}":`, err.message);
    return null;
  }
}

/**
 * Đặt quota ban đầu cho voucher
 */
async function setQuota(key, value, ttlSeconds = 86400) {
  try {
    if (!isRedisReady()) return false;
    await client.set(key, value.toString(), { EX: ttlSeconds });
    return true;
  } catch (err) {
    console.warn(`[Redis Cache] ⚠️ Lỗi set quota key "${key}":`, err.message);
    return false;
  }
}

function resolveRedisKeyPrefix() {
  const raw = String(process.env.REDIS_PUBSUB_PREFIX || process.env.RABBITMQ_PREFIX || 'local')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  return raw || 'local';
}

/**
 * Distributed Fixed-Window Rate Limit trên Redis (INCR + PEXPIRE).
 * Trả về { count, source: 'redis' } hoặc null để caller tự fallback sang RAM cục bộ.
 */
async function incrementRateLimit(bucketKey, windowMs = 60000) {
  let fullKey = null;
  let incrementedFirst = false;
  try {
    if (!isRedisReady() || !bucketKey) return null;
    fullKey = `foodfast:${resolveRedisKeyPrefix()}:rl:${bucketKey}`;
    const count = await client.incr(fullKey);
    if (count === 1) {
      incrementedFirst = true;
      if (typeof client.pExpire === 'function') {
        await client.pExpire(fullKey, windowMs);
      } else if (typeof client.expire === 'function') {
        await client.expire(fullKey, Math.max(1, Math.ceil(windowMs / 1000)));
      }
    }
    return { count: Number(count), source: 'redis' };
  } catch (err) {
    if (incrementedFirst && fullKey && typeof client.del === 'function') {
      client.del(fullKey).catch(() => {});
    }
    console.warn(`[Redis RateLimit] ⚠️ Fallback RAM do lỗi Redis (${bucketKey}):`, err.message);
    return null;
  }
}

let subscriberClient = null;
let subscriberConnectingPromise = null;
const subscribedChannelHandlers = new Map();

function isPubSubEnabled() {
  if (String(process.env.ENABLE_REDIS_PUBSUB || '').trim().toLowerCase() === 'false') {
    return false;
  }
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_REDIS_PUBSUB_IN_TEST !== 'true') {
    return false;
  }
  return true;
}

async function ensureSubscriberClient() {
  if (!isPubSubEnabled()) return null;
  if (subscriberClient && (subscriberClient.isReady || subscriberClient.isOpen)) {
    return subscriberClient;
  }
  if (subscriberConnectingPromise) {
    return subscriberConnectingPromise;
  }
  if (!client || typeof client.duplicate !== 'function') return null;

  subscriberConnectingPromise = (async () => {
    try {
      const sub = client.duplicate();
      sub.on('error', (err) => {
        console.warn(`[Redis Pub/Sub] ⚠️ Cảnh báo kết nối subscriber:`, err.message);
      });
      await sub.connect();
      subscriberClient = sub;
      console.log(`[Redis Pub/Sub] ✅ Đã kết nối subscriber thành công (prefix: ${resolveRedisKeyPrefix()})`);
      return subscriberClient;
    } catch (err) {
      console.warn(`[Redis Pub/Sub] ⚠️ Không thể mở subscriber (${err.message}). Dùng chế độ SSE cục bộ.`);
      subscriberClient = null;
      return null;
    } finally {
      subscriberConnectingPromise = null;
    }
  })();

  return subscriberConnectingPromise;
}

/**
 * Phát sự kiện đồng bộ SSE lên kênh Redis Pub/Sub cho các replica khác
 */
async function publishPubSub(channel, payload) {
  try {
    if (!isPubSubEnabled() || !isRedisReady() || !channel) return false;
    const fullChannel = `foodfast:${resolveRedisKeyPrefix()}:${channel}`;
    const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
    await client.publish(fullChannel, serialized);
    return true;
  } catch (err) {
    console.warn(`[Redis Pub/Sub] ⚠️ Lỗi publish kênh "${channel}":`, err.message);
    return false;
  }
}

/**
 * Đăng ký lắng nghe kênh Redis Pub/Sub (tự cô lập bằng duplicate connection)
 */
async function subscribePubSub(channel, handler) {
  if (!isPubSubEnabled() || !channel || typeof handler !== 'function') return false;
  const fullChannel = `foodfast:${resolveRedisKeyPrefix()}:${channel}`;
  subscribedChannelHandlers.set(fullChannel, handler);

  const sub = await ensureSubscriberClient();
  if (!sub || typeof sub.subscribe !== 'function') return false;

  try {
    await sub.subscribe(fullChannel, (rawMessage) => {
      try {
        const parsed = typeof rawMessage === 'string' ? JSON.parse(rawMessage) : rawMessage;
        handler(parsed);
      } catch (parseErr) {
        console.warn(`[Redis Pub/Sub] ⚠️ Bỏ qua message lỗi JSON trên kênh "${fullChannel}":`, parseErr.message);
      }
    });
    return true;
  } catch (err) {
    console.warn(`[Redis Pub/Sub] ⚠️ Lỗi subscribe kênh "${fullChannel}":`, err.message);
    return false;
  }
}

async function closePubSub() {
  subscribedChannelHandlers.clear();
  if (subscriberClient) {
    try {
      await subscriberClient.quit();
    } catch {}
    subscriberClient = null;
  }
}

module.exports = {
  client,
  isRedisReady,
  connectRedis,
  getCache,
  setCache,
  deleteCache,
  invalidateRestaurantCache,
  decrQuota,
  incrQuota,
  setQuota,
  resolveRedisKeyPrefix,
  incrementRateLimit,
  publishPubSub,
  subscribePubSub,
  closePubSub,
  TTL: 3600
};
