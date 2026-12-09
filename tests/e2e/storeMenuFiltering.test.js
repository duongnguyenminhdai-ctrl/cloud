const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '../..');

function loadStoreFilteringModule() {
  const fullPath = path.join(ROOT, 'frontend/src/utils/storeFiltering.js');
  const src = fs.readFileSync(fullPath, 'utf8');
  const cjsSrc = src
    .replace(/export\s+const\s+([A-Za-z0-9_$]+)\s*=/g, 'const $1 = exports.$1 =')
    .replace(/export\s+function\s+([A-Za-z0-9_$]+)\s*\(/g, 'const $1 = exports.$1 = function $1(');
  const sandbox = { exports: {}, module: { exports: {} }, console };
  vm.runInNewContext(cjsSrc, sandbox, { filename: fullPath });
  return sandbox.exports;
}

describe('Store Menu Filtering (Khám Phá Món Ngon & Thanh Danh Mục)', () => {
  const {
    matchTopCategory,
    matchCategory,
    matchesSearchKeyword,
    getAvailableMenuItems,
    FOODFAST_TO_TOP_CAT_MAP,
  } = loadStoreFilteringModule();

  const dfoodStoreOnlyBurger = {
    _id: '6af1a10cc69f682062139dde',
    name: 'DFOOD - Chè Thái & Trà Sữa - Thủ Đức',
    specialtyDish: 'Chè Thái & Trà Sữa',
    serviceTypes: ['Quán ăn'],
    cuisineTypes: ['Món Việt', 'Trà sữa', 'Đồ uống'],
    address: '123 Võ Văn Ngân, Thủ Đức, TP.HCM',
    menuItems: [{ name: 'burger', price: 35000, description: 'ngon', isAvailable: true }],
  };

  const phucLongStore = {
    _id: '6ae9fb5492807068da8c4014',
    name: 'Trà Sữa Phúc Long & Cà Phê',
    menuItems: [
      { name: 'Trà Sữa Ô Long Phúc Long', price: 55000, isAvailable: true },
      { name: 'Trà Đào Đá Xay Macchiato', price: 60000, isAvailable: true },
      { name: 'Cà Phê Phin Sữa Đá Đậm Đà', price: 38000, isAvailable: true },
      { name: 'Bánh Croissant Phô Mai Nướng', price: 32000, isAvailable: true },
    ],
  };

  const comTamStore = {
    _id: '6ae9fb5492807068da8c400e',
    name: 'Cơm Tấm Sài Gòn - Sườn Bì Chả',
    menuItems: [
      { name: 'Cơm Tấm Sườn Bì Chả Đặc Biệt', price: 65000, isAvailable: true },
      { name: 'Trà Đá Hoa Lài Thơm Mát', price: 5000, isAvailable: true },
    ],
  };

  const fastFoodStore = {
    _id: '6ae9fb5592807068da8c401a',
    name: 'FastFood Kitchen - Burger & Pizza',
    menuItems: [
      { name: 'Burger Bò Phô Mai Kép (Double Cheeseburger)', price: 79000, isAvailable: true },
      { name: 'Pizza Hải Sản Sốt Pesto (Size 20cm)', price: 129000, isAvailable: true },
      { name: 'Gà Rán Giòn Cay Sốt Hàn Quốc', price: 45000, isAvailable: true },
      { name: 'Coca-Cola Tươi Mát Lạnh 500ml', price: 18000, isAvailable: true },
    ],
  };

  const charlessStore = {
    _id: '6b17b0d010b88329720164f8',
    name: 'Charless - Món Âuu - Thủ Đức',
    menuItems: [{ name: 'Heo quay', price: 120000, isAvailable: true }],
  };

  test('Lọc Trà Sữa chỉ hiển thị quán thực sự có món Trà Sữa đang mở bán — loại DFOOD, Cơm Tấm, FastFood, Charless', () => {
    expect(matchTopCategory(dfoodStoreOnlyBurger, 'milk_tea')).toBe(false);
    expect(matchCategory(dfoodStoreOnlyBurger, 'Đồ uống')).toBe(false);
    expect(matchTopCategory(comTamStore, 'milk_tea')).toBe(false);
    expect(matchTopCategory(fastFoodStore, 'milk_tea')).toBe(false);
    expect(matchTopCategory(charlessStore, 'milk_tea')).toBe(false);

    expect(matchTopCategory(phucLongStore, 'milk_tea')).toBe(true);
    expect(matchCategory(phucLongStore, 'Đồ uống')).toBe(true);
  });

  test('DFOOD chỉ bán burger thì khớp Burger / Fast Food thay vì Trà Sữa', () => {
    expect(matchTopCategory(dfoodStoreOnlyBurger, 'burger')).toBe(true);
    expect(matchTopCategory(dfoodStoreOnlyBurger, 'fastfood')).toBe(true);
    expect(matchCategory(dfoodStoreOnlyBurger, 'Burger')).toBe(true);
  });

  test('Món Trà Sữa bị tạm hết (isAvailable=false) không được khớp bộ lọc Trà Sữa', () => {
    const outOfStockMilkTeaStore = {
      _id: 'store_oos',
      name: 'Quán Trà Sữa Đóng Món',
      menuItems: [
        { name: 'Trà Sữa Trân Châu', price: 35000, isAvailable: false },
        { name: 'Bánh Mì Thịt Nguội', price: 25000, isAvailable: true },
      ],
    };

    expect(getAvailableMenuItems(outOfStockMilkTeaStore)).toHaveLength(1);
    expect(matchTopCategory(outOfStockMilkTeaStore, 'milk_tea')).toBe(false);
    expect(matchTopCategory(outOfStockMilkTeaStore, 'sandwich')).toBe(true);
    expect(matchTopCategory(outOfStockMilkTeaStore, 'bun_pho')).toBe(false);
  });

  test('Thanh pill Trà Sữa & Đồ uống tách biệt với icon Trà Sữa, và Cơm Tấm có Trà Đá khớp Đồ uống nhưng không khớp Trà Sữa', () => {
    expect(FOODFAST_TO_TOP_CAT_MAP['Đồ uống']).toBe('all');
    expect(matchCategory(comTamStore, 'Đồ uống')).toBe(true);
    expect(matchCategory(fastFoodStore, 'Đồ uống')).toBe(true);
    expect(matchTopCategory(phucLongStore, 'bbq')).toBe(false);
  });

  test('Lọc Hot Deal / Freeship 0Đ / Deal 0Đ dựa trên dữ liệu thực, loại bỏ mã cá nhân/hết lượt/chưa mở', () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const ctx = {
      activeVouchers: [
        { code: 'BURGER10', issuer_type: 'STORE', store_id: dfoodStoreOnlyBurger._id, discount_type: 'PERCENTAGE', discount_value: 10, usage_limit: 50, used_count: 5, is_active: true },
        { code: 'THANKYOU-1', issuer_type: 'STORE', store_id: charlessStore._id, discount_type: 'PERCENTAGE', discount_value: 15, is_active: true },
        { code: 'VIPUSER', issuer_type: 'STORE', store_id: charlessStore._id, user_id: 'usr_99', discount_type: 'FIXED_AMOUNT', discount_value: 20000, is_active: true },
        { code: 'SOLDOUT', issuer_type: 'STORE', store_id: charlessStore._id, discount_type: 'FIXED_AMOUNT', discount_value: 25000, usage_limit: 10, used_count: 10, is_active: true },
        { code: 'FUTURE20', issuer_type: 'STORE', store_id: charlessStore._id, discount_type: 'FIXED_AMOUNT', discount_value: 20000, start_date: tomorrow, is_active: true },
        { code: 'FREESHIP50', title: 'Freeship 15k', issuer_type: 'PLATFORM', usage_limit: 500, used_count: 10, is_active: true },
      ],
    };

    expect(matchTopCategory(dfoodStoreOnlyBurger, 'deal', ctx)).toBe(true);
    expect(matchTopCategory(charlessStore, 'deal', ctx)).toBe(false);
    expect(matchTopCategory(dfoodStoreOnlyBurger, 'deal_0d', ctx)).toBe(false);
    expect(matchTopCategory({ _id: 'free', name: 'A', menuItems: [{ name: 'Nước suối 0đ', price: 0, isAvailable: true }] }, 'deal_0d', ctx)).toBe(true);
    expect(matchTopCategory(charlessStore, 'freeship', ctx)).toBe(true);
    expect(matchTopCategory(charlessStore, 'freeship', { activeVouchers: [] })).toBe(false);
    expect(
      matchTopCategory(charlessStore, 'freeship', {
        activeVouchers: [{ code: 'FREESHIP50', issuer_type: 'PLATFORM', usage_limit: 5, used_count: 5, is_active: true }],
      })
    ).toBe(false);
  });

  test('matchesSearchKeyword không khớp món đã tạm hết và không khớp tag specialtyDish cũ', () => {
    expect(matchesSearchKeyword(dfoodStoreOnlyBurger, 'Chè Thái')).toBe(true); // khớp trực tiếp tên quán DFOOD - Chè Thái...
    const staleTagStore = {
      _id: 'stale_1',
      name: 'Bếp Nhà 123',
      specialtyDish: 'Trà Sữa Kem Trứng',
      address: 'Quận 1',
      menuItems: [
        { name: 'Cơm Sườn', price: 45000, isAvailable: true },
        { name: 'Trà Sữa Kem Trứng', price: 35000, isAvailable: false },
      ],
    };
    expect(matchesSearchKeyword(staleTagStore, 'Trà Sữa')).toBe(false);
    expect(matchesSearchKeyword(staleTagStore, 'Cơm Sườn')).toBe(true);
  });
});
