const REDIS_URL = process.env.REDIS_URL || '';
const isTLS = REDIS_URL.startsWith('rediss://');

function maskUrl(url) {
  try {
    const u = new URL(url);
    if (u.password) u.password = '******';
    return u.toString();
  } catch {
    return String(url || '').replace(/:([^:@]+)@/, ':******@');
  }
}

function resolveRedisKeyPrefix() {
  const raw = String(process.env.REDIS_PUBSUB_PREFIX || process.env.RABBITMQ_PREFIX || 'local')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  return raw || 'local';
}

function isPubSubEnabled() {
  if (!REDIS_URL) return false;
  if (String(process.env.ENABLE_REDIS_PUBSUB || '').trim().toLowerCase() === 'false') {
    return false;
  }
  if (process.env.NODE_ENV === 'test' && process.env.ENABLE_REDIS_PUBSUB_IN_TEST !== 'true') {
    return false;
  }
  return true;
}

let client = null;
function getOrCreateClient() {
  if (client) return client;
  if (!REDIS_URL || !isPubSubEnabled()) return null;
  const { createClient } = require('redis');
  const clientOptions = {
    url: REDIS_URL,
    socket: {
      reconnectStrategy: (retries) => Math.min(retries * 500, 5000),
      ...(isTLS ? { tls: true } : {})
    }
  };
  client = createClient(clientOptions);
  client.on('error', (err) => {
    console.warn(`[Order Redis] ⚠️ Cảnh báo kết nối (${maskUrl(REDIS_URL)}):`, err.message);
  });
  client.on('ready', () => {
    console.log(`[Order Redis] ✅ Đã kết nối Redis Pub/Sub (${isTLS ? 'TLS' : 'TCP'}) thành công!`);
  });
  return client;
}

let isConnecting = false;
async function connectRedis() {
  const activeClient = getOrCreateClient();
  if (!activeClient || !isPubSubEnabled()) return false;
  if (activeClient.isOpen || isConnecting) return true;
  isConnecting = true;
  try {
    await activeClient.connect();
    isConnecting = false;
    return true;
  } catch (err) {
    isConnecting = false;
    console.warn(`[Order Redis] ⚠️ Không thể kết nối Redis (${err.message}). Dùng chế độ SSE cục bộ.`);
    return false;
  }
}

if (process.env.NODE_ENV !== 'test' && REDIS_URL) {
  connectRedis().catch(() => {});
}

function isRedisReady() {
  if (!client) return false;
  return client.isReady !== undefined ? Boolean(client.isReady) : Boolean(client.isOpen);
}

let subscriberClient = null;
let subscriberConnectingPromise = null;

async function ensureSubscriberClient() {
  const activeClient = getOrCreateClient();
  if (!isPubSubEnabled() || !activeClient || typeof activeClient.duplicate !== 'function') return null;
  if (subscriberClient && (subscriberClient.isReady || subscriberClient.isOpen)) {
    return subscriberClient;
  }
  if (subscriberConnectingPromise) return subscriberConnectingPromise;

  subscriberConnectingPromise = (async () => {
    try {
      const sub = activeClient.duplicate();
      sub.on('error', (err) => {
        console.warn('[Order Redis Pub/Sub] ⚠️ Lỗi subscriber:', err.message);
      });
      await sub.connect();
      subscriberClient = sub;
      console.log(`[Order Redis Pub/Sub] ✅ Đã mở subscriber (prefix: ${resolveRedisKeyPrefix()})`);
      return subscriberClient;
    } catch (err) {
      console.warn(`[Order Redis Pub/Sub] ⚠️ Không thể mở subscriber (${err.message}). Fallback SSE cục bộ.`);
      subscriberClient = null;
      return null;
    } finally {
      subscriberConnectingPromise = null;
    }
  })();

  return subscriberConnectingPromise;
}

async function publishPubSub(channel, payload) {
  try {
    if (!isPubSubEnabled() || !isRedisReady() || !channel) return false;
    const fullChannel = `foodfast:${resolveRedisKeyPrefix()}:${channel}`;
    const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
    await client.publish(fullChannel, serialized);
    return true;
  } catch (err) {
    console.warn(`[Order Redis Pub/Sub] ⚠️ Lỗi publish kênh "${channel}":`, err.message);
    return false;
  }
}

async function subscribePubSub(channel, handler) {
  if (!isPubSubEnabled() || !channel || typeof handler !== 'function') return false;
  const fullChannel = `foodfast:${resolveRedisKeyPrefix()}:${channel}`;
  const sub = await ensureSubscriberClient();
  if (!sub || typeof sub.subscribe !== 'function') return false;

  try {
    await sub.subscribe(fullChannel, (rawMessage) => {
      try {
        const parsed = typeof rawMessage === 'string' ? JSON.parse(rawMessage) : rawMessage;
        handler(parsed);
      } catch (parseErr) {
        console.warn(`[Order Redis Pub/Sub] ⚠️ Bỏ qua message lỗi JSON trên kênh "${fullChannel}":`, parseErr.message);
      }
    });
    return true;
  } catch (err) {
    console.warn(`[Order Redis Pub/Sub] ⚠️ Lỗi subscribe kênh "${fullChannel}":`, err.message);
    return false;
  }
}

async function closePubSub() {
  if (subscriberClient) {
    try {
      await subscriberClient.quit();
    } catch {}
    subscriberClient = null;
  }
}

module.exports = {
  get client() {
    return client;
  },
  isRedisReady,
  connectRedis,
  resolveRedisKeyPrefix,
  publishPubSub,
  subscribePubSub,
  closePubSub
};
