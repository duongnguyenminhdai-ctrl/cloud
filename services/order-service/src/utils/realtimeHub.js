/**
 * Realtime SSE Hub cho Order Service (hỗ trợ đa replica qua Redis Pub/Sub + fallback RAM cục bộ)
 * Cho phép Khách hàng, Chủ quán và Admin theo dõi trạng thái đơn hàng & phòng đặt nhóm tức thì không cần F5.
 */

const crypto = require('crypto');
const redisConfig = require('../config/redis');
const { getCorrelationId } = require('./correlation');

const INSTANCE_ID = `order-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
const PUBSUB_CHANNEL = 'sse:order';
const clients = new Set();
let pubSubInitialized = false;

function subscribe(req, res, filters = {}) {
  if (!pubSubInitialized && process.env.NODE_ENV !== 'test') {
    initRedisPubSub();
  }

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
    id: `ord_sse_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    res,
    customerId: filters.customerId ? String(filters.customerId) : null,
    restaurantId: filters.restaurantId ? String(filters.restaurantId) : null,
    orderId: filters.orderId ? String(filters.orderId) : null,
    roomCode: filters.roomCode ? String(filters.roomCode).toUpperCase() : null,
    isAdmin: Boolean(filters.isAdmin)
  };
  clients.add(client);

  const sendRaw = (eventName, payload) => {
    if (!res || res.writableEnded || res.destroyed) return false;
    try {
      res.write(`event: ${eventName}\n`);
      res.write(`data: ${JSON.stringify({ ...payload, serverTime: Date.now() })}\n\n`);
      if (typeof res.flush === 'function') res.flush();
      return true;
    } catch {
      return false;
    }
  };

  sendRaw('connected', { clientId: client.id });

  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(heartbeat);
      clients.delete(client);
      return;
    }
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      clearInterval(heartbeat);
      clients.delete(client);
    }
  }, 25000);

  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  const cleanup = () => {
    clearInterval(heartbeat);
    clients.delete(client);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
  return client;
}

function deliverOrderEventLocal(eventName, payload) {
  if (clients.size === 0 || !payload) return 0;

  const { orderId, customerId, restaurantId } = payload;

  let delivered = 0;
  for (const client of Array.from(clients)) {
    const matchOrder = client.orderId && orderId && client.orderId === orderId;
    const matchCustomer = client.customerId && customerId && client.customerId === customerId;
    const matchRestaurant = client.restaurantId && restaurantId && client.restaurantId === restaurantId;
    const isWildcard = Boolean(client.isAdmin) && !client.orderId && !client.customerId && !client.restaurantId;

    if (!isWildcard && !matchOrder && !matchCustomer && !matchRestaurant) {
      continue;
    }

    if (!client.res || client.res.writableEnded || client.res.destroyed) {
      clients.delete(client);
      continue;
    }

    try {
      client.res.write(`event: ${eventName}\n`);
      client.res.write(`data: ${JSON.stringify({ ...payload, serverTime: Date.now() })}\n\n`);
      if (typeof client.res.flush === 'function') client.res.flush();
      delivered += 1;
    } catch {
      clients.delete(client);
    }
  }

  return delivered;
}

function deliverGroupOrderEventLocal(roomCode, eventName, payload) {
  if (clients.size === 0 || !roomCode || !payload) return 0;
  const upperCode = String(roomCode).toUpperCase();

  let delivered = 0;
  for (const client of Array.from(clients)) {
    // Chỉ gửi tới client đã đăng ký đúng roomCode của phòng đặt nhóm
    if (!client.roomCode || client.roomCode !== upperCode) {
      continue;
    }

    if (!client.res || client.res.writableEnded || client.res.destroyed) {
      clients.delete(client);
      continue;
    }

    try {
      client.res.write(`event: ${eventName}\n`);
      client.res.write(`data: ${JSON.stringify({ ...payload, serverTime: Date.now() })}\n\n`);
      if (typeof client.res.flush === 'function') client.res.flush();
      delivered += 1;
    } catch {
      clients.delete(client);
    }
  }

  return delivered;
}

function handleRemotePubSubMessage(message) {
  if (!message || typeof message !== 'object') return 0;
  if (message.origin === INSTANCE_ID) return 0;
  if (message.kind === 'order' && message.eventName && message.payload) {
    return deliverOrderEventLocal(message.eventName, message.payload);
  }
  if (message.kind === 'group_order' && message.roomCode && message.eventName && message.payload) {
    return deliverGroupOrderEventLocal(message.roomCode, message.eventName, message.payload);
  }
  return 0;
}

function initRedisPubSub() {
  if (pubSubInitialized) return;
  if (typeof redisConfig.subscribePubSub !== 'function') return;
  pubSubInitialized = true;
  Promise.resolve(redisConfig.subscribePubSub(PUBSUB_CHANNEL, handleRemotePubSubMessage))
    .then((ok) => {
      if (ok === false) pubSubInitialized = false;
    })
    .catch(() => {
      pubSubInitialized = false;
    });
}

if (process.env.NODE_ENV !== 'test') {
  initRedisPubSub();
}

function emitOrderEvent(eventName, order = {}, { skipRemotePublish = false } = {}) {
  if (!order) return 0;

  const orderId = order._id ? String(order._id) : (order.orderId ? String(order.orderId) : null);
  const customerId = order.customerId ? String(order.customerId) : null;
  const restaurantId = order.restaurantId ? String(order.restaurantId) : null;

  const payload = {
    type: eventName,
    orderId,
    customerId,
    restaurantId,
    status: order.status,
    updatedAt: order.updatedAt || new Date()
  };

  if (!skipRemotePublish && typeof redisConfig.publishPubSub === 'function') {
    Promise.resolve(
      redisConfig.publishPubSub(PUBSUB_CHANNEL, {
        origin: INSTANCE_ID,
        cid: getCorrelationId(),
        kind: 'order',
        eventName,
        payload
      })
    ).catch(() => {});
  }

  return deliverOrderEventLocal(eventName, payload);
}

function emitGroupOrderEvent(roomCode, eventName, data = {}, { skipRemotePublish = false } = {}) {
  if (!roomCode) return 0;
  const upperCode = String(roomCode).toUpperCase();
  const payload = {
    type: eventName,
    roomCode: upperCode,
    ...data,
    updatedAt: new Date()
  };

  if (!skipRemotePublish && typeof redisConfig.publishPubSub === 'function') {
    Promise.resolve(
      redisConfig.publishPubSub(PUBSUB_CHANNEL, {
        origin: INSTANCE_ID,
        cid: getCorrelationId(),
        kind: 'group_order',
        roomCode: upperCode,
        eventName,
        payload
      })
    ).catch(() => {});
  }

  return deliverGroupOrderEventLocal(upperCode, eventName, payload);
}

module.exports = {
  INSTANCE_ID,
  PUBSUB_CHANNEL,
  subscribe,
  deliverOrderEventLocal,
  deliverGroupOrderEventLocal,
  handleRemotePubSubMessage,
  initRedisPubSub,
  emitOrderEvent,
  emitGroupOrderEvent
};

