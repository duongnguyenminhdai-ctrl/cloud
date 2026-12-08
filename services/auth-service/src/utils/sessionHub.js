const crypto = require('crypto');

/**
 * Realtime Session Revocation Hub cho Auth Service
 * Quản lý các kết nối SSE `/api/v1/auth/session/stream` theo userId
 * để đẩy sự kiện `session.revoked` tức thì (< 1s) khi tài khoản bị xóa, khóa hoặc đổi mật khẩu.
 */
const sessionStreamsByUser = new Map(); // Map<userId, Set<{ id, res, tokenHash }>>

function hashToken(token) {
  if (!token || typeof token !== 'string') return '';
  return crypto.createHash('sha256').update(token).digest('hex');
}

function writeSseEvent(res, eventName, payload) {
  if (!res || res.writableEnded || res.destroyed) return false;
  try {
    const serialized = JSON.stringify({
      ...(payload && typeof payload === 'object' ? payload : { data: payload }),
      serverTime: Date.now()
    });
    res.write(`event: ${eventName}\n`);
    res.write(`data: ${serialized}\n\n`);
    if (typeof res.flush === 'function') {
      res.flush();
    }
    return true;
  } catch {
    return false;
  }
}

function removeClient(userId, client) {
  const uid = String(userId || '').trim();
  if (!uid || !client) return;
  const set = sessionStreamsByUser.get(uid);
  if (!set) return;
  set.delete(client);
  if (set.size === 0) {
    sessionStreamsByUser.delete(uid);
  }
}

/**
 * Mở luồng SSE theo dõi trạng thái phiên đăng nhập cho người dùng hiện tại
 */
function subscribeSessionStream(req, res, userId, rawToken = '') {
  const uid = String(userId || '').trim();
  if (!uid) return null;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });

  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const client = {
    id: `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    res,
    tokenHash: hashToken(rawToken)
  };

  if (!sessionStreamsByUser.has(uid)) {
    sessionStreamsByUser.set(uid, new Set());
  }
  sessionStreamsByUser.get(uid).add(client);

  writeSseEvent(res, 'connected', {
    userId: uid,
    clientId: client.id
  });

  // Giữ kết nối qua Proxy (Nginx / Render / Vercel) bằng heartbeat mỗi 25s
  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(heartbeat);
      removeClient(uid, client);
      return;
    }
    try {
      res.write(`: ping ${Date.now()}\n\n`);
      if (typeof res.flush === 'function') {
        res.flush();
      }
    } catch {
      clearInterval(heartbeat);
      removeClient(uid, client);
    }
  }, 25000);

  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  const cleanup = () => {
    clearInterval(heartbeat);
    removeClient(uid, client);
  };
  client.cleanup = cleanup;

  req.on('close', cleanup);
  res.on('close', cleanup);
  return client;
}

/**
 * Đẩy sự kiện thu hồi phiên tức thì tới các tab đang mở của user bị xóa/khóa/đổi mật khẩu
 */
function emitSessionRevoked(
  userId,
  {
    code = 'SESSION_REVOKED',
    message = 'Phiên đăng nhập đã bị thu hồi. Vui lòng đăng nhập lại.',
    excludeToken = ''
  } = {}
) {
  const uid = String(userId || '').trim();
  if (!uid) return 0;
  const clients = sessionStreamsByUser.get(uid);
  if (!clients || clients.size === 0) return 0;

  const excludeHash = excludeToken ? hashToken(excludeToken) : '';
  let delivered = 0;

  for (const client of Array.from(clients)) {
    if (excludeHash && client.tokenHash && client.tokenHash === excludeHash) {
      continue;
    }

    const ok = writeSseEvent(client.res, 'session.revoked', {
      code,
      message
    });
    if (ok) {
      delivered += 1;
    }
    if (typeof client.cleanup === 'function') {
      client.cleanup();
    } else {
      removeClient(uid, client);
    }
    try {
      const targetRes = client.res;
      if (targetRes && !targetRes.writableEnded && !targetRes.destroyed) {
        const endTimer = setTimeout(() => {
          try {
            if (!targetRes.writableEnded && !targetRes.destroyed) {
              targetRes.end();
            }
          } catch {}
        }, 40);
        if (typeof endTimer.unref === 'function') {
          endTimer.unref();
        }
      }
    } catch {}
  }

  return delivered;
}

function getActiveSessionStreamCount(userId = null) {
  if (userId) {
    return sessionStreamsByUser.get(String(userId).trim())?.size || 0;
  }
  let total = 0;
  for (const set of sessionStreamsByUser.values()) {
    total += set.size;
  }
  return total;
}

module.exports = {
  subscribeSessionStream,
  emitSessionRevoked,
  getActiveSessionStreamCount,
  hashToken
};
