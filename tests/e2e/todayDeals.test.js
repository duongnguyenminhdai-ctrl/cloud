const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');

function loadTodayDealsModule() {
  const sfPath = path.join(ROOT, 'frontend/src/utils/storeFiltering.js');
  const sfSrc = fs.readFileSync(sfPath, 'utf8')
    .replace(/export\s+const\s+([A-Za-z0-9_$]+)\s*=/g, 'const $1 = exports.$1 =')
    .replace(/export\s+function\s+([A-Za-z0-9_$]+)\s*\(/g, 'const $1 = exports.$1 = function $1(');
  const sfSandbox = { exports: {}, module: { exports: {} }, console };
  vm.runInNewContext(sfSrc, sfSandbox, { filename: sfPath });

  const tdPath = path.join(ROOT, 'frontend/src/utils/todayDeals.js');
  const tdSrc = fs.readFileSync(tdPath, 'utf8')
    .replace(/import\s+\{\s*getAvailableMenuItems\s*\}\s+from\s+['"]\.\/storeFiltering['"];?\s*/g, '')
    .replace(/export\s+const\s+([A-Za-z0-9_$]+)\s*=/g, 'const $1 = exports.$1 =')
    .replace(/export\s+function\s+([A-Za-z0-9_$]+)\s*\(/g, 'const $1 = exports.$1 = function $1(');
  const tdSandbox = {
    exports: {},
    module: { exports: {} },
    console,
    getAvailableMenuItems: sfSandbox.exports.getAvailableMenuItems,
  };
  vm.runInNewContext(tdSrc, tdSandbox, { filename: tdPath });
  return tdSandbox.exports;
}

describe('Today Deals ("Ưu đãi hôm nay") — Lọc thật, xếp hạng công bằng & lưu mã chờ Checkout', () => {
  const {
    isPublicFeaturedVoucher,
    estimateVoucherScore,
    formatVoucherDealLabel,
    buildTodayDeals,
    savePendingDealVoucher,
    peekPendingDealVoucher,
    clearPendingDealVoucher,
  } = loadTodayDealsModule();

  const fixedNow = new Date('2026-06-15T12:00:00Z');

  test('isPublicFeaturedVoucher loại GIAM30K, THANKYOU-*, user_id, hết hạn, chưa mở và hết lượt', () => {
    expect(isPublicFeaturedVoucher({ code: 'GIAM30K', is_active: true }, fixedNow)).toBe(false);
    expect(isPublicFeaturedVoucher({ code: 'THANKYOU-ABC123', is_active: true }, fixedNow)).toBe(false);
    expect(isPublicFeaturedVoucher({ code: 'VIP50', user_id: 'usr_1', is_active: true }, fixedNow)).toBe(false);
    expect(isPublicFeaturedVoucher({ code: 'INACTIVE', is_active: false }, fixedNow)).toBe(false);
    expect(isPublicFeaturedVoucher({ code: 'EXPIRED', end_date: '2026-06-14T23:59:59Z', is_active: true }, fixedNow)).toBe(false);
    expect(isPublicFeaturedVoucher({ code: 'NOTSTARTED', start_date: '2026-06-16T00:00:00Z', is_active: true }, fixedNow)).toBe(false);
    expect(isPublicFeaturedVoucher({ code: 'SOLDOUT', usage_limit: 20, used_count: 20, is_active: true }, fixedNow)).toBe(false);

    expect(
      isPublicFeaturedVoucher(
        {
          code: 'QUANNGON20',
          start_date: '2026-06-01T00:00:00Z',
          end_date: '2026-06-30T23:59:59Z',
          usage_limit: 200,
          used_count: 15,
          is_active: true,
        },
        fixedNow
      )
    ).toBe(true);
  });

  test('estimateVoucherScore quy đổi công bằng giữa % (có trần max_discount_amount) và VNĐ cố định', () => {
    const v50Cap35k = { discount_type: 'PERCENTAGE', discount_value: 50, max_discount_amount: 35000 };
    const v20NoCap = { discount_type: 'PERCENTAGE', discount_value: 20 };
    const vFixed25k = { discount_type: 'FIXED_AMOUNT', discount_value: 25000 };
    const vFixed10k = { discount_type: 'FIXED_AMOUNT', discount_value: 10000 };

    expect(estimateVoucherScore(v50Cap35k)).toBe(35000);
    expect(estimateVoucherScore(vFixed25k)).toBe(25000);
    expect(estimateVoucherScore(v20NoCap)).toBe(20000);
    expect(estimateVoucherScore(vFixed10k)).toBe(10000);
    expect(estimateVoucherScore(v50Cap35k)).toBeGreaterThan(estimateVoucherScore(vFixed25k));
    expect(estimateVoucherScore(v20NoCap)).toBeGreaterThan(estimateVoucherScore(vFixed10k));

    expect(formatVoucherDealLabel({ code: 'FREESHIP50', discount_type: 'FIXED_AMOUNT', discount_value: 15000 })).toBe('Freeship 15k');
    expect(formatVoucherDealLabel({ code: 'SHIP0D', discount_type: 'FREE_SHIPPING', discount_value: 20000 })).toBe('Freeship 20k');
    expect(formatVoucherDealLabel({ code: 'SALE25', discount_type: 'PERCENTAGE', discount_value: 25 })).toBe('Giảm 25%');
    expect(formatVoucherDealLabel({ code: 'FOODFAST10', discount_type: 'FIXED_AMOUNT', discount_value: 10000 })).toBe('Giảm 10k');
  });

  test('buildTodayDeals ưu tiên quán đang mở có Mã quán tốt nhất, bỏ qua quán đóng/cấm/trống món, rồi bù Mã sàn theo rating', () => {
    const stores = [
      {
        _id: 's_open_store_deal',
        name: 'Quán Cơm Sườn Ngon',
        rating: 4.5,
        completed_orders: 120,
        isOpenFlag: true,
        menuItems: [{ name: 'Cơm Sườn', price: 50000, isAvailable: true }],
      },
      {
        _id: 's_closed_store_deal',
        name: 'Quán Đã Đóng Cửa',
        rating: 5.0,
        completed_orders: 500,
        isOpenFlag: false,
        menuItems: [{ name: 'Phở Bò', price: 60000, isAvailable: true }],
      },
      {
        _id: 's_banned',
        name: 'Quán Bị Khóa',
        status: 'BANNED',
        rating: 5.0,
        isOpenFlag: true,
        menuItems: [{ name: 'Bánh Mì', price: 25000, isAvailable: true }],
      },
      {
        _id: 's_empty_menu',
        name: 'Quán Hết Món',
        rating: 4.9,
        isOpenFlag: true,
        menuItems: [{ name: 'Trà Sữa', price: 35000, isAvailable: false }],
      },
      {
        _id: 's_top_rated',
        name: 'Trà Sữa Đỉnh Cao',
        rating: 4.9,
        completed_orders: 900,
        isOpenFlag: true,
        menuItems: [{ name: 'Trà Sữa Ô Long', price: 55000, isAvailable: true }],
      },
      {
        _id: 's_mid_rated',
        name: 'Burger Ngon',
        rating: 4.7,
        completed_orders: 300,
        isOpenFlag: true,
        menuItems: [{ name: 'Burger Bò', price: 69000, isAvailable: true }],
      },
    ];

    const vouchers = [
      // Mã cá nhân / điểm danh / hết lượt bị loại
      { code: 'GIAM30K', issuer_type: 'PLATFORM', discount_type: 'FIXED_AMOUNT', discount_value: 30000, is_active: true },
      { code: 'THANKYOU-99', issuer_type: 'STORE', store_id: 's_mid_rated', discount_type: 'PERCENTAGE', discount_value: 50, is_active: true },
      { code: 'SOLDOUT50', issuer_type: 'STORE', store_id: 's_open_store_deal', discount_type: 'FIXED_AMOUNT', discount_value: 50000, usage_limit: 5, used_count: 5, is_active: true },
      // 2 mã STORE hợp lệ cho cùng 1 quán -> chọn mã tốt hơn (25% = 25k > 10k)
      { code: 'COM10K', issuer_type: 'STORE', store_id: 's_open_store_deal', discount_type: 'FIXED_AMOUNT', discount_value: 10000, usage_limit: 50, used_count: 1, is_active: true },
      { code: 'COM25P', issuer_type: 'STORE', store_id: 's_open_store_deal', discount_type: 'PERCENTAGE', discount_value: 25, max_discount_amount: 30000, usage_limit: 50, used_count: 1, is_active: true },
      // Mã STORE của quán đóng cửa -> bỏ qua khi còn quán đang mở
      { code: 'CLOSED40K', issuer_type: 'STORE', store_id: 's_closed_store_deal', discount_type: 'FIXED_AMOUNT', discount_value: 40000, is_active: true },
      // Mã PLATFORM công khai
      { code: 'QUANNGON20', issuer_type: 'PLATFORM', discount_type: 'PERCENTAGE', discount_value: 20, max_discount_amount: 40000, is_active: true },
      { code: 'FREESHIP50', title: 'Freeship 15k', issuer_type: 'PLATFORM', discount_type: 'FIXED_AMOUNT', discount_value: 15000, is_active: true },
    ];

    const deals = buildTodayDeals({
      stores,
      vouchers,
      evaluateStatus: (s) => ({ isOpenNow: s.isOpenFlag !== false }),
      now: fixedNow,
      maxItems: 9,
    });

    expect(deals).toHaveLength(3);
    // Slot 1 phải là quán có Mã quán tốt nhất
    expect(deals[0].restaurantId).toBe('s_open_store_deal');
    expect(deals[0].code).toBe('COM25P');
    expect(deals[0].scopeLabel).toBe('Mã quán');
    expect(deals[0].isStoreVoucher).toBe(true);

    // Slot 2 & 3 là các quán đang mở xếp theo rating kèm Mã sàn (không bao giờ lọt GIAM30K/THANKYOU/quán đóng/cấm/hết món)
    expect(deals[1].restaurantId).toBe('s_top_rated');
    expect(deals[1].code).toBe('QUANNGON20');
    expect(deals[1].scopeLabel).toBe('Mã sàn');

    expect(deals[2].restaurantId).toBe('s_mid_rated');
    expect(deals[2].code).toBe('FREESHIP50');
    expect(deals[2].dealText).toBe('Freeship 15k');
  });

  test('buildTodayDeals fallback nhẹ khi toàn bộ quán đều đang đóng (ban đêm) để khu vực không bị rỗng', () => {
    const stores = [
      {
        _id: 's_night',
        name: 'Quán Đêm',
        rating: 4.8,
        menuItems: [{ name: 'Cháo Sườn', price: 35000, isAvailable: true }],
      },
    ];
    const vouchers = [
      { code: 'FOODFAST10', issuer_type: 'PLATFORM', discount_type: 'FIXED_AMOUNT', discount_value: 10000, is_active: true },
    ];

    const deals = buildTodayDeals({
      stores,
      vouchers,
      evaluateStatus: () => ({ isOpenNow: false }),
      now: fixedNow,
    });

    expect(deals).toHaveLength(1);
    expect(deals[0].restaurantId).toBe('s_night');
    expect(deals[0].isOpenNow).toBe(false);
  });

  test('savePendingDealVoucher / peekPendingDealVoucher / clearPendingDealVoucher hoạt động đúng kèm hết hạn TTL 30 phút', () => {
    const mem = new Map();
    const mockStorage = {
      setItem: (k, v) => mem.set(k, v),
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      removeItem: (k) => mem.delete(k),
    };

    const t0 = 1_700_000_000_000;
    expect(
      savePendingDealVoucher(
        { code: 'com25p', restaurantId: 's_1', issuerType: 'STORE', dealText: 'Giảm 25%' },
        mockStorage,
        t0
      )
    ).toBe(true);

    const peeked = peekPendingDealVoucher(mockStorage, t0 + 5 * 60 * 1000);
    expect(peeked).toMatchObject({
      code: 'COM25P',
      restaurantId: 's_1',
      issuerType: 'STORE',
      dealText: 'Giảm 25%',
    });

    // Quá 30 phút -> tự hết hạn & dọn sạch
    expect(peekPendingDealVoucher(mockStorage, t0 + 31 * 60 * 1000)).toBeNull();
    expect(mem.size).toBe(0);

    // Xóa chủ động
    savePendingDealVoucher({ code: 'FOODFAST10' }, mockStorage, t0);
    clearPendingDealVoucher(mockStorage);
    expect(peekPendingDealVoucher(mockStorage, t0 + 1000)).toBeNull();
  });
});
