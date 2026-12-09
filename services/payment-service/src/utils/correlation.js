const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

const CORRELATION_HEADER = 'x-correlation-id';
const SAFE_CORRELATION_ID_RE = /^[a-zA-Z0-9._:-]{6,64}$/;

const correlationStore = new AsyncLocalStorage();

function sanitizeCorrelationId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return SAFE_CORRELATION_ID_RE.test(trimmed) ? trimmed : null;
}

function generateCorrelationId() {
  if (typeof crypto.randomUUID === 'function') {
    return `ff-${crypto.randomUUID()}`;
  }
  return `ff-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
}

function resolveCorrelationId(raw) {
  return sanitizeCorrelationId(raw) || generateCorrelationId();
}

function getCorrelationId() {
  return correlationStore.getStore()?.correlationId || null;
}

function runWithCorrelationId(rawId, fn) {
  const correlationId = resolveCorrelationId(rawId);
  return correlationStore.run({ correlationId }, fn);
}

function getCorrelationHeaders(baseHeaders = {}) {
  const cid = getCorrelationId();
  if (!cid) return { ...baseHeaders };
  return {
    ...baseHeaders,
    [CORRELATION_HEADER]: cid
  };
}

function correlationMiddleware(serviceName = 'service') {
  return (req, res, next) => {
    const incoming = req.headers[CORRELATION_HEADER] || req.headers['x-request-id'];
    const correlationId = resolveCorrelationId(incoming);
    const startTime = Date.now();

    req.correlationId = correlationId;
    res.setHeader('X-Correlation-Id', correlationId);

    res.on('finish', () => {
      const reqPath = req.originalUrl || req.url || '/';
      if (reqPath === '/health') return;
      if (process.env.NODE_ENV === 'test' && process.env.LOG_HTTP_TRACES !== 'true') return;
      const durationMs = Date.now() - startTime;
      console.log(
        `[trace] service=${serviceName} cid=${correlationId} method=${req.method} path=${reqPath} status=${res.statusCode} durationMs=${durationMs}`
      );
    });

    return correlationStore.run({ correlationId }, () => next());
  };
}

module.exports = {
  CORRELATION_HEADER,
  SAFE_CORRELATION_ID_RE,
  sanitizeCorrelationId,
  generateCorrelationId,
  resolveCorrelationId,
  getCorrelationId,
  runWithCorrelationId,
  getCorrelationHeaders,
  correlationMiddleware
};

