const { createClient } = require('redis');

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const isTLS = REDIS_URL.startsWith('rediss://');

function maskRedisUrl(url) {
  const raw = String(url || '');
  try {
    const u = new URL(raw);
    if (u.password) u.password = '******';
    return u.toString();
  } catch {
    return raw.replace(/:([^:@]+)@/, ':******@');
  }
}

const clientOptions = {
  url: REDIS_URL,
  socket: {
    reconnectStrategy: (retries) => Math.min(retries * 500, 5000)
  }
};

if (isTLS) {
  clientOptions.socket.tls = true;
}

const client = createClient(clientOptions);

client.on('error', (err) => {
  console.warn(`[Auth Redis] ⚠️ Cảnh báo kết nối Redis (${maskRedisUrl(REDIS_URL)}): ${err.message}. Tự động fallback sang Memory Cache.`);
});

client.on('connect', () => {
  console.log(`[Auth Redis] 🔌 Đang kết nối tới ${isTLS ? 'Upstash Redis (TLS)' : 'Redis'}: ${maskRedisUrl(REDIS_URL)}...`);
});

client.on('ready', () => {
  console.log(`[Auth Redis] ✅ Đã kết nối thành công tới Redis!`);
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
    console.warn(`[Auth Redis] ⚠️ Không thể kết nối Redis lúc khởi động: ${err.message}. Kích hoạt Fallback RAM.`);
  }
}

if (process.env.NODE_ENV !== 'test') {
  connectRedis().catch(() => {});
}

// Bộ nhớ đệm Memory Fallback phòng khi Redis gặp sự cố
const memoryCache = new Map();

function isRedisReady() {
  if (!client) return false;
  return client.isReady !== undefined ? Boolean(client.isReady) : Boolean(client.isOpen);
}

/**
 * Kiểm tra Rate limit gửi OTP (Tối đa 1 lần / 60 giây)
 */
async function checkAndSetRateLimit(type, email, windowSeconds = 60) {
  const key = `ratelimit:otp:${type}:${email.toLowerCase().trim()}`;
  try {
    if (isRedisReady()) {
      const exists = await client.get(key);
      if (exists) {
        const ttl = await client.ttl(key);
        return { allowed: false, remaining: ttl > 0 ? ttl : windowSeconds };
      }
      await client.set(key, '1', { EX: windowSeconds });
      return { allowed: true };
    }
  } catch (err) {
    console.warn('[Auth Redis] ⚠️ Lỗi rate limit Redis, chuyển sang memory:', err.message);
  }

  // Memory Fallback
  const mem = memoryCache.get(key);
  const now = Date.now();
  if (mem && mem.expireAt > now) {
    const remaining = Math.ceil((mem.expireAt - now) / 1000);
    return { allowed: false, remaining };
  }
  memoryCache.set(key, { value: '1', expireAt: now + windowSeconds * 1000 });
  return { allowed: true };
}

/**
 * Lưu mã OTP vào Redis (Key: otp:<type>:<email>, TTL: 300s = 5 phút)
 */
async function saveOTP(type, email, otp, ttlSeconds = 300) {
  const key = `otp:${type}:${email.toLowerCase().trim()}`;
  try {
    if (isRedisReady()) {
      await client.set(key, otp.toString(), { EX: ttlSeconds });
      return true;
    }
  } catch (err) {
    console.warn('[Auth Redis] ⚠️ Lỗi lưu OTP Redis:', err.message);
  }

  // Memory Fallback
  const expireAt = Date.now() + ttlSeconds * 1000;
  memoryCache.set(key, { value: otp.toString(), expireAt });
  return true;
}

/**
 * Lấy mã OTP từ Redis
 */
async function getOTP(type, email) {
  const key = `otp:${type}:${email.toLowerCase().trim()}`;
  try {
    if (isRedisReady()) {
      return await client.get(key);
    }
  } catch (err) {
    console.warn('[Auth Redis] ⚠️ Lỗi đọc OTP Redis:', err.message);
  }

  // Memory Fallback
  const mem = memoryCache.get(key);
  if (mem && mem.expireAt > Date.now()) {
    return mem.value;
  }
  return null;
}

/**
 * Xóa mã OTP sau khi xác thực thành công
 */
async function deleteOTP(type, email) {
  const key = `otp:${type}:${email.toLowerCase().trim()}`;
  try {
    if (isRedisReady()) {
      await client.del(key);
    }
  } catch (err) {
    console.warn('[Auth Redis] ⚠️ Lỗi xóa OTP Redis:', err.message);
  }
  memoryCache.delete(key);
}

/**
 * Đếm số lần nhập sai OTP; tự xóa OTP và chặn nếu vượt ngưỡng maxAttempts
 */
async function incrementOTPAttempt(type, email, maxAttempts = 5, ttlSeconds = 300) {
  const key = `otp_attempts:${type}:${email.toLowerCase().trim()}`;
  let attempts = 0;
  try {
    if (isRedisReady()) {
      attempts = await client.incr(key);
      if (attempts === 1) await client.expire(key, ttlSeconds);
    } else {
      const now = Date.now();
      const mem = memoryCache.get(key);
      const count = mem && mem.expireAt > now ? Number(mem.value || 0) + 1 : 1;
      memoryCache.set(key, { value: String(count), expireAt: mem && mem.expireAt > now ? mem.expireAt : now + ttlSeconds * 1000 });
      attempts = count;
    }
  } catch (err) {
    const now = Date.now();
    const mem = memoryCache.get(key);
    attempts = mem && mem.expireAt > now ? Number(mem.value || 0) + 1 : 1;
    memoryCache.set(key, { value: String(attempts), expireAt: now + ttlSeconds * 1000 });
  }

  if (attempts >= maxAttempts) {
    await deleteOTP(type, email);
    try {
      if (isRedisReady()) await client.del(key);
    } catch {}
    memoryCache.delete(key);
    return { locked: true, attempts };
  }
  return { locked: false, attempts, remainingAttempts: Math.max(0, maxAttempts - attempts) };
}

async function resetOTPAttempt(type, email) {
  const key = `otp_attempts:${type}:${email.toLowerCase().trim()}`;
  try {
    if (isRedisReady()) await client.del(key);
  } catch {}
  memoryCache.delete(key);
}

/**
 * Lưu state/code tạm thời cho OAuth 2.0 (CSRF state & one-time exchange code)
 */
async function setOAuthTemp(prefix, id, payload, ttlSeconds = 300) {
  const key = `oauth:${prefix}:${id}`;
  const serialized = JSON.stringify(payload);
  try {
    if (isRedisReady()) {
      await client.set(key, serialized, { EX: ttlSeconds });
      return true;
    }
  } catch {}
  memoryCache.set(key, { value: serialized, expireAt: Date.now() + ttlSeconds * 1000 });
  return true;
}

async function consumeOAuthTemp(prefix, id) {
  const key = `oauth:${prefix}:${id}`;
  try {
    if (isRedisReady()) {
      const raw = await client.get(key);
      if (raw) {
        await client.del(key);
        return JSON.parse(raw);
      }
    }
  } catch {}
  const mem = memoryCache.get(key);
  memoryCache.delete(key);
  if (mem && mem.expireAt > Date.now()) {
    try {
      return JSON.parse(mem.value);
    } catch {}
  }
  return null;
}

module.exports = {
  client,
  connectRedis,
  maskRedisUrl,
  checkAndSetRateLimit,
  saveOTP,
  getOTP,
  deleteOTP,
  incrementOTPAttempt,
  resetOTPAttempt,
  setOAuthTemp,
  consumeOAuthTemp
};

