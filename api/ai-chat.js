const fs = require('fs');
const path = require('path');
const {
  PROMPT_INJECTION_REFUSAL_REPLY,
  detectPromptInjection,
  sanitizeCurrentPath,
  sanitizeCatalogText,
  sanitizeHistory,
  buildSystemInstruction,
  executeGeminiChat,
  mapGeminiErrorResponse,
  extractGeminiReplyText
} = require('../services/restaurant-service/src/utils/geminiClient');

const DEFAULT_RENDER_RESTAURANT_URL = 'https://food-delivery-restaurant-service-cdna.onrender.com';
const KNOWLEDGE_PATH = path.resolve(
  __dirname,
  '../services/restaurant-service/src/config/foodfastKnowledge.md'
);

let cachedKnowledgeText = null;
function getLocalKnowledgeFallback() {
  if (cachedKnowledgeText) return cachedKnowledgeText;
  try {
    cachedKnowledgeText = fs.readFileSync(KNOWLEDGE_PATH, 'utf8');
  } catch {
    cachedKnowledgeText =
      'FoodFast là nền tảng đặt đồ ăn trực tuyến. Chỉ tư vấn các món ăn, quán ăn và tính năng trong FoodFast.';
  }
  return cachedKnowledgeText;
}

let cachedContext = null;
let cachedContextAt = 0;
const CONTEXT_TTL_MS = 30 * 1000;

async function fetchJsonWithTimeout(url, opts = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...opts, signal: controller.signal });
    const data = await resp.json().catch(() => null);
    return { resp, data };
  } finally {
    clearTimeout(timeoutId);
  }
}

function buildSnapshotFromLists(stores = [], vouchers = []) {
  const openStores = (Array.isArray(stores) ? stores : [])
    .filter((s) => s && (!s.status || s.status === 'ACTIVE') && s.operatingStatus?.isOpen !== false)
    .sort((a, b) => (Number(b.rating || 0) - Number(a.rating || 0)) || (Number(b.review_count || 0) - Number(a.review_count || 0)))
    .slice(0, 15);

  const storesSummary =
    openStores.length === 0
      ? 'Hiện chưa có quán nào đang mở cửa.'
      : openStores
          .map((s) => {
            const safeStoreName = sanitizeCatalogText(s.name, 90) || 'Quán ăn FoodFast';
            const safeAddress = sanitizeCatalogText(s.address, 120) || 'Chưa cập nhật';
            const menuPreview = Array.isArray(s.menuItems)
              ? s.menuItems
                  .filter((m) => m && m.isAvailable !== false)
                  .slice(0, 6)
                  .map(
                    (m) =>
                      `${sanitizeCatalogText(m.name, 70)} (${Number(m.price || 0).toLocaleString('vi-VN')}đ)`
                  )
                  .join(', ')
              : '';
            const busyFlag = s.operatingStatus?.isBusy ? ' [Đang bận tạm ngưng]' : '';
            const ratingLabel = Number(s.rating || 0) > 0 ? `${Number(s.rating).toFixed(1)}★` : 'Mới mở';
            return `- [${safeStoreName}](/restaurants/${s._id})${busyFlag} | Địa chỉ: ${safeAddress} | Đánh giá: ${ratingLabel} | Món nổi bật: ${menuPreview || 'Đang cập nhật thực đơn'}`;
          })
          .join('\n');

  const activeVouchers = (Array.isArray(vouchers) ? vouchers : []).slice(0, 10);
  const vouchersSummary =
    activeVouchers.length === 0
      ? 'FREESHIP50, FOODFAST10, QUANNGON20 (xem thêm tại trang Thanh toán).'
      : activeVouchers
          .map((v) => {
            const scope = v.issuer_type === 'STORE' ? 'Voucher Quán' : 'Voucher Sàn FoodFast';
            const safeCode = sanitizeCatalogText(v.code, 40).toUpperCase();
            const safeTitle = sanitizeCatalogText(v.title, 100);
            const minOrder = v.min_order_value
              ? `đơn từ ${Number(v.min_order_value).toLocaleString('vi-VN')}đ`
              : 'mọi đơn';
            return `- Mã \`${safeCode}\` (${scope}): ${safeTitle} (${minOrder})`;
          })
          .join('\n');

  return { storesSummary, vouchersSummary };
}

async function loadGroundingContext(backendUrl) {
  if (cachedContext && Date.now() - cachedContextAt < CONTEXT_TTL_MS) {
    return cachedContext;
  }

  try {
    const internalSecret = String(process.env.INTERNAL_SERVICE_SECRET || process.env.JWT_SECRET || '').trim();
    const ctxHeaders = internalSecret ? { 'x-internal-service-key': internalSecret } : {};
    const { resp, data } = await fetchJsonWithTimeout(
      `${backendUrl}/api/v1/restaurants/ai/context`,
      { headers: ctxHeaders },
      6000
    );
    if (resp.ok && data?.success && data?.data?.knowledge) {
      cachedContext = data.data;
      cachedContextAt = Date.now();
      return cachedContext;
    }
  } catch {}

  const knowledge = getLocalKnowledgeFallback();
  try {
    const [restRes, voucherRes] = await Promise.all([
      fetchJsonWithTimeout(`${backendUrl}/api/v1/restaurants`, {}, 7000).catch(() => null),
      fetchJsonWithTimeout(`${backendUrl}/api/v1/vouchers`, {}, 7000).catch(() => null)
    ]);
    const stores = restRes?.data?.data || [];
    const vouchers = voucherRes?.data?.data || [];
    const liveSnapshot = buildSnapshotFromLists(stores, vouchers);
    cachedContext = { knowledge, liveSnapshot };
    cachedContextAt = Date.now();
    return cachedContext;
  } catch {
    return {
      knowledge,
      liveSnapshot: {
        storesSummary: 'Không thể tải danh sách quán lúc này.',
        vouchersSummary: 'Các mã hệ thống tiêu biểu: FREESHIP50, FOODFAST10, QUANNGON20.'
      }
    };
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' });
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

  const backendUrl = String(process.env.RESTAURANT_SERVICE_URL || DEFAULT_RENDER_RESTAURANT_URL).replace(/\/+$/, '');
  const apiKey = String(process.env.GEMINI_API_KEY || '')
    .trim()
    .replace(/^['"]|['"]$/g, '');

  const rawMessage = typeof body.message === 'string' ? body.message.trim() : '';
  if (!rawMessage) {
    return res.status(400).json({
      success: false,
      message: 'Vui lòng nhập nội dung câu hỏi cho Trợ lý FoodFast.'
    });
  }
  if (rawMessage.length > 1000) {
    return res.status(400).json({
      success: false,
      message: 'Câu hỏi quá dài (tối đa 1.000 ký tự). Vui lòng rút gọn lại nhé.'
    });
  }

  const injectionCheck = detectPromptInjection(rawMessage);
  if (injectionCheck.blocked) {
    return res.status(200).json({
      success: true,
      data: {
        reply: PROMPT_INJECTION_REFUSAL_REPLY,
        model: 'foodfast-guardrail',
        provider: 'guardrail',
        blocked: true,
        blockReason: injectionCheck.reason
      }
    });
  }

  // Nếu Vercel chưa cấu hình GEMINI_API_KEY riêng -> chuyển tiếp về Render backend như luồng tiêu chuẩn
  if (!apiKey) {
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (req.headers.authorization) {
        headers.Authorization = req.headers.authorization;
      }
      const { resp, data } = await fetchJsonWithTimeout(
        `${backendUrl}/api/v1/restaurants/ai/chat`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            message: rawMessage,
            history: Array.isArray(body.history) ? body.history : [],
            currentPath: typeof body.currentPath === 'string' ? body.currentPath : '/'
          })
        },
        28000
      );
      return res.status(resp.status).json(
        data || { success: false, message: 'Không nhận được phản hồi từ máy chủ AI.' }
      );
    } catch (err) {
      const isTimeout = err.name === 'AbortError';
      return res.status(504).json({
        success: false,
        message: isTimeout
          ? 'Trợ lý FoodFast đang xử lý hơi lâu, bạn vui lòng bấm gửi lại giúp mình nhé.'
          : 'Không thể kết nối tới máy chủ trợ lý AI lúc này.'
      });
    }
  }

  // Chạy trực tiếp trên Vercel Serverless Function tại vùng Mỹ (iad1) với dữ liệu thật từ Render
  try {
    const context = await loadGroundingContext(backendUrl);
    const currentPath = sanitizeCurrentPath(body.currentPath);
    const systemInstructionText = buildSystemInstruction(
      context.knowledge,
      context.liveSnapshot,
      currentPath
    );
    const historyContents = sanitizeHistory(body.history);
    const contents = [...historyContents, { role: 'user', parts: [{ text: rawMessage }] }];

    const result = await executeGeminiChat({
      apiKey,
      preferredModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
      systemInstructionText,
      contents,
      enableRetryDelay: true
    });

    if (!result.resp || !result.resp.ok) {
      const mapped = mapGeminiErrorResponse(result.resp, result.data, result.activeModel);
      return res.status(mapped.status).json(mapped.body);
    }

    const safeReply = extractGeminiReplyText(result.data);
    return res.status(200).json({
      success: true,
      data: {
        reply: safeReply,
        model: result.activeModel,
        provider: `${result.activeProvider}+vercel-${process.env.VERCEL_REGION || 'iad1'}`
      }
    });
  } catch (err) {
    const isTimeout = err.name === 'AbortError';
    return res.status(isTimeout ? 504 : 500).json({
      success: false,
      message: isTimeout
        ? 'Trợ lý FoodFast đang xử lý hơi lâu, bạn vui lòng bấm gửi lại giúp mình nhé.'
        : 'Có lỗi xảy ra khi trò chuyện với Trợ lý FoodFast.'
    });
  }
};
