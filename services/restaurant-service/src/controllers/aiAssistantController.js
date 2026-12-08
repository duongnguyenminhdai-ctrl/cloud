const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Restaurant = require('../models/Restaurant');
const Voucher = require('../models/Voucher');
const {
  sanitizeHistory,
  buildSystemInstruction,
  executeGeminiChat,
  mapGeminiErrorResponse,
  extractGeminiReplyText
} = require('../utils/geminiClient');

const KNOWLEDGE_PATH = path.resolve(__dirname, '../config/foodfastKnowledge.md');

let cachedKnowledge = null;
function loadFoodFastKnowledge() {
  if (cachedKnowledge) return cachedKnowledge;
  try {
    cachedKnowledge = fs.readFileSync(KNOWLEDGE_PATH, 'utf8');
  } catch (err) {
    console.warn('[AI Assistant] Không đọc được foodfastKnowledge.md:', err.message);
    cachedKnowledge =
      'FoodFast là nền tảng đặt đồ ăn trực tuyến. Chỉ tư vấn các món ăn, quán ăn và tính năng trong FoodFast.';
  }
  return cachedKnowledge;
}

// Rate limit đơn giản theo IP trong bộ nhớ (bảo vệ quota Gemini API)
const rateBuckets = new Map();
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 25;

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, bucket] of rateBuckets.entries()) {
    if (now - bucket.windowStart > RATE_WINDOW_MS * 2) {
      rateBuckets.delete(ip);
    }
  }
}, RATE_WINDOW_MS * 5);
if (typeof cleanupTimer.unref === 'function') {
  cleanupTimer.unref();
}

function isRateLimited(ip) {
  const key = ip || 'unknown';
  const now = Date.now();
  const current = rateBuckets.get(key);
  if (!current || now - current.windowStart > RATE_WINDOW_MS) {
    rateBuckets.set(key, { windowStart: now, count: 1 });
    return false;
  }
  current.count += 1;
  return current.count > RATE_MAX_REQUESTS;
}

/**
 * Truy vấn dữ liệu thật (quán đang mở, thực đơn, voucher khả dụng) từ MongoDB để Grounding cho Gemini.
 */
async function buildLiveContextSnapshot() {
  if (!mongoose.connection || mongoose.connection.readyState !== 1) {
    return {
      storesSummary: 'Hiện chưa kết nối được danh sách quán trực tiếp từ database.',
      vouchersSummary: 'Các mã hệ thống tiêu biểu: FREESHIP50, FOODFAST10, QUANNGON20.'
    };
  }

  try {
    const [stores, vouchers] = await Promise.all([
      Restaurant.find({
        status: 'ACTIVE',
        'operatingStatus.isOpen': { $ne: false }
      })
        .select('_id name address rating review_count menuItems operatingStatus')
        .sort({ rating: -1, review_count: -1 })
        .limit(15)
        .lean(),
      Voucher.find({
        is_active: true,
        user_id: null,
        valid_to: { $gte: new Date() }
      })
        .select('code title discount_type discount_value max_discount min_order_value issuer_type store_id')
        .limit(10)
        .lean()
    ]);

    const storesSummary =
      stores.length === 0
        ? 'Hiện chưa có quán nào đang mở cửa.'
        : stores
            .map((s) => {
              const menuPreview = Array.isArray(s.menuItems)
                ? s.menuItems
                    .filter((m) => m && m.isAvailable !== false)
                    .slice(0, 6)
                    .map((m) => `${m.name} (${Number(m.price || 0).toLocaleString('vi-VN')}đ)`)
                    .join(', ')
                : '';
              const busyFlag = s.operatingStatus?.isBusy ? ' [Đang bận tạm ngưng]' : '';
              return `- [${s.name}](/restaurants/${s._id})${busyFlag} | Địa chỉ: ${s.address || 'Chưa cập nhật'} | Đánh giá: ${Number(s.rating || 5).toFixed(1)}★ | Món nổi bật: ${menuPreview || 'Đang cập nhật thực đơn'}`;
            })
            .join('\n');

    const vouchersSummary =
      vouchers.length === 0
        ? 'FREESHIP50, FOODFAST10, QUANNGON20 (xem thêm tại trang Thanh toán).'
        : vouchers
            .map((v) => {
              const scope = v.issuer_type === 'STORE' ? 'Voucher Quán' : 'Voucher Sàn FoodFast';
              const minOrder = v.min_order_value
                ? `đơn từ ${Number(v.min_order_value).toLocaleString('vi-VN')}đ`
                : 'mọi đơn';
              return `- Mã \`${v.code}\` (${scope}): ${v.title || ''} (${minOrder})`;
            })
            .join('\n');

    return { storesSummary, vouchersSummary };
  } catch (err) {
    console.warn('[AI Assistant] Lỗi tải snapshot dữ liệu quán:', err.message);
    return {
      storesSummary: 'Không thể tải danh sách quán lúc này.',
      vouchersSummary: 'Các mã hệ thống tiêu biểu: FREESHIP50, FOODFAST10, QUANNGON20.'
    };
  }
}

function getProxySettings() {
  const proxyUrl = String(process.env.GEMINI_PROXY_URL || process.env.GOOGLE_SCRIPT_WEBHOOK_URL || '').trim();
  const proxySecret = String(
    process.env.GEMINI_PROXY_SECRET ||
      process.env.GOOGLE_SCRIPT_SECRET ||
      process.env.INTERNAL_SERVICE_SECRET ||
      ''
  ).trim();
  const forceProxy = String(process.env.GEMINI_FORCE_PROXY || '').trim().toLowerCase() === 'true';
  return { proxyUrl, proxySecret, forceProxy };
}

/**
 * GET /api/v1/restaurants/ai/context
 * Cung cấp dữ liệu điều lệ FoodFast & snapshot quán/voucher thật (không lộ bí mật) cho Vercel AI Function ở vùng Mỹ (iad1)
 */
exports.getAssistantContext = async (req, res) => {
  try {
    const [knowledge, liveSnapshot] = await Promise.all([
      Promise.resolve(loadFoodFastKnowledge()),
      buildLiveContextSnapshot()
    ]);

    return res.status(200).json({
      success: true,
      data: {
        knowledge,
        liveSnapshot
      }
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Không thể tải ngữ cảnh trợ lý FoodFast: ' + error.message
    });
  }
};

/**
 * POST /api/v1/restaurants/ai/chat
 * Trợ lý ảo Gemini riêng cho hệ thống FoodFast
 */
exports.chatWithAssistant = async (req, res) => {
  try {
    if (process.env.NODE_ENV !== 'test' && isRateLimited(req.ip)) {
      return res.status(429).json({
        success: false,
        message: 'Bạn đang gửi quá nhiều câu hỏi liên tiếp. Vui lòng đợi khoảng 1 phút rồi hỏi tiếp nhé!'
      });
    }

    const rawMessage = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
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

    const apiKey = String(process.env.GEMINI_API_KEY || '')
      .trim()
      .replace(/^['"]|['"]$/g, '');
    if (!apiKey) {
      return res.status(503).json({
        success: false,
        message: 'Trợ lý AI FoodFast chưa được cấu hình GEMINI_API_KEY trên máy chủ. Vui lòng thêm biến môi trường GEMINI_API_KEY để kích hoạt.'
      });
    }

    const knowledge = loadFoodFastKnowledge();
    const liveSnapshot = await buildLiveContextSnapshot();
    const currentPath =
      typeof req.body?.currentPath === 'string' ? req.body.currentPath.slice(0, 120) : '/';
    const systemInstructionText = buildSystemInstruction(knowledge, liveSnapshot, currentPath);

    const historyContents = sanitizeHistory(req.body?.history);
    const contents = [
      ...historyContents,
      { role: 'user', parts: [{ text: rawMessage }] }
    ];

    const { proxyUrl, proxySecret, forceProxy } = getProxySettings();

    let result;
    try {
      result = await executeGeminiChat({
        apiKey,
        preferredModel: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
        systemInstructionText,
        contents,
        forceProxy,
        proxyUrl,
        proxySecret,
        enableRetryDelay: process.env.NODE_ENV !== 'test'
      });
    } catch (fetchErr) {
      const isTimeout = fetchErr.name === 'AbortError';
      return res.status(504).json({
        success: false,
        message: isTimeout
          ? 'Trợ lý FoodFast đang xử lý hơi lâu, bạn vui lòng bấm gửi lại giúp mình nhé.'
          : 'Không thể kết nối tới dịch vụ AI lúc này. Vui lòng thử lại sau.'
      });
    }

    const { resp: geminiResp, data: geminiData, activeModel, activeProvider, usedProxy } = result;

    if (!geminiResp || !geminiResp.ok) {
      const mapped = mapGeminiErrorResponse(geminiResp, geminiData, activeModel);
      return res.status(mapped.status).json(mapped.body);
    }

    const safeReply = extractGeminiReplyText(geminiData);

    return res.status(200).json({
      success: true,
      data: {
        reply: safeReply,
        model: activeModel,
        provider: usedProxy ? `${activeProvider}+proxy` : activeProvider
      }
    });
  } catch (error) {
    console.error('[AI Assistant] Lỗi xử lý chat:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Có lỗi xảy ra khi trò chuyện với Trợ lý FoodFast.'
    });
  }
};
