const crypto = require('crypto');
const { GOOGLE_ENDPOINT_ALLOWLIST_RE } = require('../services/restaurant-service/src/utils/geminiClient');

function isAuthorizedProxySecret(req, expectedSecret) {
  const provided = String(req.headers['x-proxy-secret'] || '').trim();
  if (!provided || !expectedSecret) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedSecret, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Relay HTTP an toàn đặt tại vùng Mỹ (iad1) giúp Render Singapore chuyển tiếp cuộc gọi Gemini API khi IP gốc bị chặn vùng.
 */
module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
  }

  const expectedSecret = String(
    process.env.GEMINI_PROXY_SECRET || process.env.INTERNAL_SERVICE_SECRET || ''
  ).trim();
  if (!expectedSecret) {
    return res.status(503).json({
      success: false,
      message: 'GEMINI_PROXY_SECRET chưa được cấu hình trên máy chủ relay.'
    });
  }

  if (!isAuthorizedProxySecret(req, expectedSecret)) {
    return res.status(403).json({
      success: false,
      message: 'Truy cập relay không hợp lệ.'
    });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      body = {};
    }
  }
  body = body && typeof body === 'object' ? body : {};

  const endpoint = String(body.endpoint || '').trim();
  const method = String(body.method || 'POST').toUpperCase();
  const apiKey = String(body.apiKey || '').trim();
  const payload = body.payload;

  if (!GOOGLE_ENDPOINT_ALLOWLIST_RE.test(endpoint) || !['GET', 'POST'].includes(method) || !apiKey) {
    return res.status(400).json({
      success: false,
      message: 'Endpoint hoặc tham số relay Gemini không hợp lệ.'
    });
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 24000);
  try {
    const fetchOpts = {
      method,
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal
    };
    if (method !== 'GET' && payload !== undefined && payload !== null) {
      fetchOpts.headers['Content-Type'] = 'application/json';
      fetchOpts.body = typeof payload === 'string' ? payload : JSON.stringify(payload);
    }

    const upstream = await fetch(endpoint, fetchOpts);
    const data = await upstream.json().catch(() => null);
    return res.status(200).json({
      ok: upstream.ok,
      status: upstream.status,
      region: process.env.VERCEL_REGION || 'iad1',
      data
    });
  } catch (err) {
    const isTimeout = err.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      ok: false,
      status: isTimeout ? 504 : 502,
      message: 'Không thể kết nối tới Google Gemini API từ relay.'
    });
  } finally {
    clearTimeout(timeoutId);
  }
};
