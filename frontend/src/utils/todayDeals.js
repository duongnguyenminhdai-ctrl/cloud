import { getAvailableMenuItems } from './storeFiltering';

export const PENDING_DEAL_VOUCHER_KEY = 'foodfast_pending_deal_voucher';
const PENDING_DEAL_TTL_MS = 30 * 60 * 1000;
const SPECIAL_GATED_CODES = new Set(['GIAM30K']);
const PERSONAL_THANKYOU_REGEX = /^THANKYOU-/i;

function toValidDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function isPublicFeaturedVoucher(voucher, now = new Date()) {
  if (!voucher || voucher.is_active === false) return false;
  const code = String(voucher.code || '').trim().toUpperCase();
  if (!code) return false;

  // Loại mã cá nhân (chỉ gắn riêng cho 1 user) và mã yêu cầu điều kiện đặc biệt (điểm danh 25 ngày / tri ân 5 sao)
  if (voucher.user_id) return false;
  if (SPECIAL_GATED_CODES.has(code)) return false;
  if (PERSONAL_THANKYOU_REGEX.test(code)) return false;

  const refNow = now instanceof Date ? now : new Date(now);
  const startDate = toValidDate(voucher.start_date);
  if (startDate && startDate > refNow) return false;

  const endDate = toValidDate(voucher.end_date);
  if (endDate && endDate < refNow) return false;

  const usageLimit = Number(voucher.usage_limit);
  const usedCount = Number(voucher.used_count || 0);
  if (Number.isFinite(usageLimit) && usageLimit > 0 && usedCount >= usageLimit) {
    return false;
  }

  return true;
}

export function estimateVoucherScore(voucher) {
  if (!voucher) return 0;
  const value = Math.max(0, Number(voucher.discount_value) || 0);
  if (voucher.discount_type === 'PERCENTAGE') {
    const estimatedOn100k = Math.round((Math.min(100, value) / 100) * 100000);
    const maxCap = Number(voucher.max_discount_amount);
    if (Number.isFinite(maxCap) && maxCap > 0) {
      return Math.min(estimatedOn100k, maxCap);
    }
    return estimatedOn100k;
  }
  return value;
}

export function isShippingVoucher(voucher) {
  if (!voucher) return false;
  const applyTo = String(voucher.apply_to || voucher.voucherApplyTo || '').trim().toUpperCase();
  if (applyTo === 'SHIPPING') return true;
  if (applyTo === 'ORDER' || applyTo === 'FOOD') return false;
  const discountType = String(voucher.discount_type || '').trim().toUpperCase();
  if (discountType === 'FREE_SHIPPING') return true;
  const code = String(voucher.code || voucher.voucher_code || voucher.voucherCode || '').trim().toUpperCase();
  const issuerType = String(voucher.issuer_type || voucher.voucherIssuerType || '').trim().toUpperCase();
  if (issuerType !== 'STORE' && discountType !== 'PERCENTAGE' && /^FREESHIP/i.test(code)) {
    return true;
  }
  return false;
}

export function formatVoucherDealLabel(voucher) {
  if (!voucher) return 'Ưu đãi';
  const value = Number(voucher.discount_value) || 0;
  const formattedAmount = value >= 1000 ? `${Math.round(value / 1000)}k` : `${value}đ`;
  const code = String(voucher.code || '').toUpperCase();
  const title = String(voucher.title || '').toLowerCase();

  if (voucher.discount_type === 'PERCENTAGE') {
    return `Giảm ${value}%`;
  }
  if (isShippingVoucher(voucher) || code.includes('FREESHIP') || title.includes('freeship') || title.includes('miễn phí giao')) {
    return `Freeship ${formattedAmount}`;
  }
  return `Giảm ${formattedAmount}`;
}

function getTimestamp(value) {
  const d = toValidDate(value);
  return d ? d.getTime() : 0;
}

function compareVouchersBestFirst(a, b) {
  const scoreDiff = estimateVoucherScore(b) - estimateVoucherScore(a);
  if (scoreDiff !== 0) return scoreDiff;
  return getTimestamp(b?.createdAt) - getTimestamp(a?.createdAt);
}

/**
 * Xây dựng danh sách "Ưu đãi hôm nay" chuẩn dữ liệu thật:
 * - Loại bỏ voucher hết lượt, chưa mở, hết hạn, mã cá nhân (THANKYOU-*) và mã điểm danh (GIAM30K).
 * - Ưu tiên quán đang mở cửa & có món đang bán.
 * - Ưu tiên 1: Voucher công khai của Quán ("Mã quán"), mỗi quán chọn mã hấp dẫn nhất.
 * - Ưu tiên 2: Quán đánh giá cao / bán chạy kèm Voucher công khai của Sàn ("Mã sàn").
 */
export function buildTodayDeals({
  stores = [],
  vouchers = [],
  evaluateStatus = null,
  now = new Date(),
  maxItems = 9
} = {}) {
  if (!Array.isArray(stores) || stores.length === 0) return [];

  const eligibleStores = stores
    .filter((s) => {
      if (!s || s.status === 'BANNED' || s.status === 'LOCKED') return false;
      return getAvailableMenuItems(s).length > 0;
    })
    .map((s) => {
      const statusInfo = typeof evaluateStatus === 'function' ? evaluateStatus(s) : null;
      return {
        store: s,
        id: String(s._id || s.id || ''),
        isOpenNow: statusInfo ? statusInfo.isOpenNow !== false : true
      };
    })
    .filter((entry) => Boolean(entry.id));

  if (eligibleStores.length === 0) return [];

  const openStores = eligibleStores.filter((e) => e.isOpenNow);
  // Luôn ưu tiên chỉ hiện quán đang mở cửa; nếu ban đêm toàn bộ quán đều đóng thì fallback nhẹ để không trống khu vực
  const pool = openStores.length > 0 ? openStores : eligibleStores;
  const poolById = new Map(pool.map((entry) => [entry.id, entry]));

  const publicVouchers = (Array.isArray(vouchers) ? vouchers : []).filter((v) =>
    isPublicFeaturedVoucher(v, now)
  );

  // 1. Nhóm voucher STORE công khai theo từng quán, chọn mã tốt nhất cho mỗi quán
  const bestStoreVoucherMap = new Map();
  publicVouchers
    .filter((v) => v.issuer_type === 'STORE' && v.store_id)
    .forEach((v) => {
      const sid = String(v.store_id?._id || v.store_id);
      if (!poolById.has(sid)) return;
      const existing = bestStoreVoucherMap.get(sid);
      if (!existing || compareVouchersBestFirst(v, existing) < 0) {
        bestStoreVoucherMap.set(sid, v);
      }
    });

  const storeDeals = Array.from(bestStoreVoucherMap.entries())
    .map(([sid, voucher]) => {
      const { store, isOpenNow } = poolById.get(sid);
      return {
        restaurantId: store._id || store.id,
        restaurantName: store.name,
        image: store.image || store.coverImage,
        dealText: formatVoucherDealLabel(voucher),
        code: String(voucher.code || '').toUpperCase(),
        scopeLabel: 'Mã quán',
        isStoreVoucher: true,
        isOpenNow,
        voucher
      };
    })
    .sort((a, b) => compareVouchersBestFirst(a.voucher, b.voucher));

  const deals = [];
  const usedStoreIds = new Set();

  for (const deal of storeDeals) {
    if (deals.length >= maxItems) break;
    usedStoreIds.add(String(deal.restaurantId));
    deals.push(deal);
  }

  // 2. Bù các slot còn trống bằng quán nổi bật kèm mã Sàn (PLATFORM) công khai dùng được ngay
  const platformVouchers = publicVouchers
    .filter((v) => v.issuer_type === 'PLATFORM')
    .sort(compareVouchersBestFirst);

  if (deals.length < maxItems && platformVouchers.length > 0) {
    const remainingStores = pool
      .filter((entry) => !usedStoreIds.has(entry.id))
      .sort((a, b) => {
        const ratingDiff = (Number(b.store.rating) || 0) - (Number(a.store.rating) || 0);
        if (ratingDiff !== 0) return ratingDiff;
        const ordersDiff = (Number(b.store.completed_orders) || 0) - (Number(a.store.completed_orders) || 0);
        if (ordersDiff !== 0) return ordersDiff;
        return getTimestamp(b.store.createdAt) - getTimestamp(a.store.createdAt);
      });

    remainingStores.forEach((entry, idx) => {
      if (deals.length >= maxItems) return;
      const voucher = platformVouchers[idx % platformVouchers.length];
      if (!voucher) return;
      usedStoreIds.add(entry.id);
      deals.push({
        restaurantId: entry.store._id || entry.store.id,
        restaurantName: entry.store.name,
        image: entry.store.image || entry.store.coverImage,
        dealText: formatVoucherDealLabel(voucher),
        code: String(voucher.code || '').toUpperCase(),
        scopeLabel: 'Mã sàn',
        isStoreVoucher: false,
        isOpenNow: entry.isOpenNow,
        voucher
      });
    });
  }

  return deals;
}

export function savePendingDealVoucher(
  { code, restaurantId = null, issuerType = 'PLATFORM', dealText = '' } = {},
  storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  nowMs = Date.now()
) {
  const cleanCode = String(code || '').trim().toUpperCase();
  if (!cleanCode || !storage) return false;
  try {
    storage.setItem(
      PENDING_DEAL_VOUCHER_KEY,
      JSON.stringify({
        code: cleanCode,
        restaurantId: restaurantId ? String(restaurantId) : null,
        issuerType: String(issuerType || 'PLATFORM').toUpperCase(),
        dealText: String(dealText || ''),
        savedAt: nowMs
      })
    );
    return true;
  } catch {
    return false;
  }
}

export function peekPendingDealVoucher(
  storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  nowMs = Date.now()
) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(PENDING_DEAL_VOUCHER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.code) return null;
    if (parsed.savedAt && nowMs - Number(parsed.savedAt) > PENDING_DEAL_TTL_MS) {
      storage.removeItem(PENDING_DEAL_VOUCHER_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearPendingDealVoucher(
  storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null
) {
  if (!storage) return;
  try {
    storage.removeItem(PENDING_DEAL_VOUCHER_KEY);
  } catch {}
}
