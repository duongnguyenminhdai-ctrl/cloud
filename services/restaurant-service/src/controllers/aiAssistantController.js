const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const Restaurant = require('../models/Restaurant');
const Voucher = require('../models/Voucher');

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

const COMPETITOR_PATTERNS = [
  /shopee\s*food/gi,
  /shopee\s*partner/gi,
  /grab\s*food/gi,
  /be\s*food/gi,
  /baemin/gi,
  /loship/gi,
  /go\s*food/gi
];

/**
 * Hậu kiểm đầu ra: tuyệt đối không để lọt tên nền tảng đối thủ bên thứ ba.
 */
function sanitizeAssistantReply(text) {
  let clean = String(text || '').trim();
  if (!clean) {
    return 'Xin lỗi, mình chưa hiểu rõ câu hỏi của bạn. Bạn có thể hỏi về quy trình đặt hàng, phí giao hàng, voucher hoặc gợi ý quán ngon trên FoodFast nhé!';
  }
  for (const pattern of COMPETITOR_PATTERNS) {
    clean = clean.replace(pattern, 'FoodFast');
  }
  return clean;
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

function buildSystemInstruction(knowledge, liveSnapshot, currentPath) {
  return [
    knowledge,
    '',
    '---',
    '## 7. DỮ LIỆU THỰC TẾ ĐANG HOẠT ĐỘNG TRÊN FOODFAST (CẬP NHẬT TỨC THÌ)',
    liveSnapshot.storesSummary,
    '',
    '### Mã giảm giá đang mở:',
    liveSnapshot.vouchersSummary,
    '',
    `Trang người dùng đang xem hiện tại: ${currentPath || '/'}`,
    '',
    'LƯU Ý TRẢ LỜI:',
    '- Trả lời trực tiếp bằng tiếng Việt dễ hiểu, mạch lạc, độ dài vừa phải.',
    '- Khi gợi ý quán ăn, chỉ gợi ý quán có trong mục 7 và luôn gắn link `[Tên quán](/restaurants/<id>)` chính xác để khách bấm vào đặt ngay.',
    '- Tuyệt đối không nhắc tên bất kỳ nền tảng đặt đồ ăn nào khác ngoài FoodFast.'
  ].join('\n');
}

function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .slice(-8)
    .filter((item) => item && typeof item.text === 'string' && item.text.trim())
    .map((item) => ({
      role: item.role === 'model' || item.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: item.text.trim().slice(0, 1000) }]
    }));
}

function buildEndpointForProvider(provider, modelName) {
  const encodedModel = encodeURIComponent(modelName);
  if (provider === 'vertex-v1') {
    return `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodedModel}:generateContent`;
  }
  if (provider === 'vertex-v1beta1') {
    return `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/${encodedModel}:generateContent`;
  }
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodedModel}:generateContent`;
}

async function callGeminiOnce(endpoint, apiKey, requestPayload) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 22000);
  try {
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: requestPayload,
      signal: controller.signal
    });
    const data = await resp.json().catch(() => null);
    return { resp, data };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function discoverStudioModel(apiKey) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8000);
  try {
    const resp = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      method: 'GET',
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal
    });
    if (!resp.ok) return null;
    const data = await resp.json().catch(() => null);
    const models = Array.isArray(data?.models) ? data.models : [];
    const usable = models
      .filter(
        (m) =>
          typeof m?.name === 'string' &&
          Array.isArray(m?.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent')
      )
      .map((m) => m.name.replace(/^models\//, ''));

    const preferred =
      usable.find((name) => /gemini.*flash-lite/i.test(name) && !/embedding|tts|image/i.test(name)) ||
      usable.find((name) => /gemini.*flash/i.test(name) && !/embedding|tts|image/i.test(name)) ||
      usable.find((name) => /gemini/i.test(name) && !/embedding|tts|image/i.test(name));

    return preferred || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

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

    const isVertexExpressKey = apiKey.startsWith('AQ.');
    const primaryModel = String(process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
    const candidateModels = Array.from(
      new Set(
        (isVertexExpressKey
          ? [primaryModel, 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-3.5-flash-lite']
          : [primaryModel, 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash']
        ).filter(Boolean)
      )
    );
    const providerOrder = isVertexExpressKey
      ? ['vertex-v1', 'vertex-v1beta1', 'studio']
      : ['studio'];

    const requestPayload = JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemInstructionText }]
      },
      contents,
      generationConfig: {
        temperature: 0.3,
        topP: 0.9,
        maxOutputTokens: 900
      }
    });

    let geminiResp = null;
    let geminiData = null;
    let activeModel = primaryModel;
    let activeProvider = providerOrder[0];

    outerLoop: for (let pIdx = 0; pIdx < providerOrder.length; pIdx += 1) {
      activeProvider = providerOrder[pIdx];

      for (let idx = 0; idx < candidateModels.length; idx += 1) {
        activeModel = candidateModels[idx];
        const endpoint = buildEndpointForProvider(activeProvider, activeModel);

        try {
          let result = await callGeminiOnce(endpoint, apiKey, requestPayload);
          if (result.resp && result.resp.status === 503 && process.env.NODE_ENV !== 'test') {
            await new Promise((r) => setTimeout(r, 800));
            result = await callGeminiOnce(endpoint, apiKey, requestPayload);
          }
          geminiResp = result.resp;
          geminiData = result.data;
        } catch (fetchErr) {
          const isTimeout = fetchErr.name === 'AbortError';
          return res.status(504).json({
            success: false,
            message: isTimeout
              ? 'Trợ lý FoodFast đang xử lý hơi lâu, bạn vui lòng bấm gửi lại giúp mình nhé.'
              : 'Không thể kết nối tới dịch vụ AI lúc này. Vui lòng thử lại sau.'
          });
        }

        if (geminiResp && geminiResp.ok) break outerLoop;

        const upstreamStatus = geminiResp?.status || 502;
        console.warn(
          `[AI Assistant] Gemini API lỗi HTTP (${activeProvider}/${activeModel}):`,
          upstreamStatus,
          geminiData?.error?.message || ''
        );

        // Nếu model không tồn tại (404) hoặc tạm quá tải (503) -> thử model kế tiếp
        if ((upstreamStatus === 404 || upstreamStatus === 503) && idx < candidateModels.length - 1) {
          continue;
        }
        // Nếu key AQ. bị từ chối ở provider hiện tại -> chuyển sang provider tiếp theo trong providerOrder
        if (isVertexExpressKey && pIdx < providerOrder.length - 1 && (upstreamStatus === 400 || upstreamStatus === 401 || upstreamStatus === 403 || upstreamStatus === 404)) {
          continue outerLoop;
        }
        break;
      }
    }

    // Nếu mọi model tĩnh đều trả 404 trên AI Studio -> tự động hỏi ListModels lấy model hợp lệ của key đó
    if (geminiResp && geminiResp.status === 404 && !isVertexExpressKey) {
      const discoveredModel = await discoverStudioModel(apiKey);
      if (discoveredModel && !candidateModels.includes(discoveredModel)) {
        activeModel = discoveredModel;
        activeProvider = 'studio';
        try {
          const result = await callGeminiOnce(
            buildEndpointForProvider('studio', discoveredModel),
            apiKey,
            requestPayload
          );
          geminiResp = result.resp;
          geminiData = result.data;
        } catch {}
      }
    }

    if (!geminiResp || !geminiResp.ok) {
      const upstreamStatus = geminiResp?.status || 502;
      const errReason = geminiData?.error?.details?.[0]?.reason || geminiData?.error?.status || '';
      const errMsg = String(geminiData?.error?.message || '');

      if (upstreamStatus === 429) {
        return res.status(429).json({
          success: false,
          errorCode: 'GEMINI_HTTP_429',
          message: 'Trợ lý đang nhận nhiều lượt hỏi cùng lúc, bạn thử lại sau vài giây nhé!'
        });
      }
      if (
        upstreamStatus === 401 ||
        upstreamStatus === 403 ||
        errReason === 'API_KEY_INVALID' ||
        /API key not valid/i.test(errMsg)
      ) {
        return res.status(502).json({
          success: false,
          errorCode: `GEMINI_HTTP_${upstreamStatus}`,
          message: 'Khóa GEMINI_API_KEY trên máy chủ chưa hợp lệ hoặc chưa bật quyền Gemini API.'
        });
      }
      if (/location is not supported/i.test(errMsg)) {
        return res.status(502).json({
          success: false,
          errorCode: 'GEMINI_REGION_UNSUPPORTED',
          message: 'Khu vực máy chủ hiện chưa được hỗ trợ gọi trực tiếp Gemini API.'
        });
      }
      if (upstreamStatus === 404) {
        return res.status(502).json({
          success: false,
          errorCode: 'GEMINI_MODEL_404',
          message: `Model AI (${activeModel}) chưa khả dụng cho API key hiện tại. Vui lòng kiểm tra lại GEMINI_MODEL trên máy chủ.`
        });
      }
      return res.status(502).json({
        success: false,
        errorCode: `GEMINI_HTTP_${upstreamStatus}`,
        message: 'Trợ lý AI tạm thời bận, bạn vui lòng thử lại sau ít giây nhé.'
      });
    }

    const parts = geminiData?.candidates?.[0]?.content?.parts || [];
    const rawReply = parts
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .join('')
      .trim();

    const safeReply = sanitizeAssistantReply(rawReply);

    return res.status(200).json({
      success: true,
      data: {
        reply: safeReply,
        model: activeModel,
        provider: activeProvider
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
