// Bộ lọc quán ăn dựa trên thực đơn món ăn thực tế đang mở bán (available menuItems)

export const FOODFAST_CATEGORIES = [
  { id: 'All', label: 'Tất cả' },
  { id: 'Cơm hộp', label: 'Cơm' },
  { id: 'Mì phở', label: 'Bún Mì Phở' },
  { id: 'Đồ uống', label: 'Trà Sữa & Đồ uống' },
  { id: 'Pizza', label: 'Pizza' },
  { id: 'Burger', label: 'Burger' },
  { id: 'Fast Food', label: 'Fast Food' },
  { id: 'Gà rán', label: 'Gà Rán' },
  { id: 'Bánh mì', label: 'Bánh Mì' },
  { id: 'BBQ Nướng', label: 'BBQ Nướng' },
  { id: 'Món lẩu', label: 'Món lẩu' },
  { id: 'Sushi', label: 'Sushi' },
  { id: 'Đồ chay', label: 'Đồ chay' },
  { id: 'Tráng miệng', label: 'Tráng miệng' }
];

export const FOODFAST_TOP_CATEGORIES = [
  { id: 'all', name: 'Tất cả', icon: '/icons/nice-shop.png', keyword: '' },
  { id: 'deal', name: 'Hot Deal', icon: '/icons/flash-deals.png', keyword: 'giảm|deal|khuyến mãi' },
  { id: 'rice', name: 'Cơm Trưa', icon: '/icons/rice.png', keyword: 'cơm' },
  { id: 'bun_pho', name: 'Bún Mì Phở', icon: '/icons/bun-pho.png', keyword: 'bún|phở|mì|hủ tiếu' },
  { id: 'milk_tea', name: 'Trà Sữa', icon: '/icons/sweet-food.png', keyword: 'trà sữa|milk tea|boba' },
  { id: 'fastfood', name: 'Fast Food', icon: '/icons/fastfood.png', keyword: 'burger|pizza|gà rán|fast food|khoai tây' },
  { id: 'bbq', name: 'BBQ Nướng', icon: '/icons/bbq.png', keyword: 'bbq|nướng' },
  { id: 'pizza', name: 'Pizza', icon: '/icons/Pizza.png', keyword: 'pizza' },
  { id: 'burger', name: 'Burger', icon: '/icons/burger.png', keyword: 'burger|hamburger' },
  { id: 'fried_chicken', name: 'Gà Rán', icon: '/icons/fried-chicken.png', keyword: 'gà rán|gà giòn|gà chiên|gà sốt' },
  { id: 'korean', name: 'Món Hàn', icon: '/icons/korean-food.png', keyword: 'hàn quốc|kimchi|tokbokki|kimbap' },
  { id: 'steak', name: 'Bít Tết', icon: '/icons/Steak.png', keyword: 'bít tết|steak|bò né' },
  { id: 'healthy', name: 'Sống Khỏe', icon: '/icons/salad.png', keyword: 'salad|healthy|eat clean' },
  { id: 'points', name: 'Tích Điểm', icon: '/icons/points.png', keyword: '' },
  { id: 'freeship', name: 'Freeship 0Đ', icon: '/icons/moi-moi.png', keyword: '' },
  { id: 'deal_0d', name: 'Deal 0Đ', icon: '/icons/tomato.png', keyword: '' },
  { id: 'afternoon', name: 'Ăn Chiều', icon: '/icons/chowmein.png', keyword: 'ăn vặt|bánh tráng|xiên que' },
  { id: 'sandwich', name: 'Bánh Mì', icon: '/icons/Sub-sandiwch.png', keyword: 'bánh mì|sandwich' },
  { id: 'veg', name: 'Món Chay', icon: '/icons/vegetable.png', keyword: 'chay' },
  { id: 'combos', name: 'Combo Hot', icon: '/icons/elipse.png', keyword: 'combo' }
];

export const FOODFAST_TO_TOP_CAT_MAP = {
  All: 'all',
  'Đồ uống': 'all',
  'Đồ chay': 'veg',
  'Cơm hộp': 'rice',
  'Mì phở': 'bun_pho',
  Pizza: 'pizza',
  Burger: 'burger',
  'Fast Food': 'fastfood',
  'Gà rán': 'fried_chicken',
  'Bánh mì': 'sandwich',
  'BBQ Nướng': 'bbq',
  'Món lẩu': 'all',
  'Đồ ăn': 'all',
  Sushi: 'all',
  'Bánh kem': 'all',
  'Tráng miệng': 'all'
};

export const TOP_CAT_TO_FOODFAST_MAP = {
  all: 'All',
  deal: 'All',
  milk_tea: 'All',
  veg: 'Đồ chay',
  rice: 'Cơm hộp',
  bun_pho: 'Mì phở',
  burger: 'Burger',
  pizza: 'Pizza',
  fastfood: 'Fast Food',
  fried_chicken: 'Gà rán',
  sandwich: 'Bánh mì',
  bbq: 'BBQ Nướng',
  korean: 'All',
  steak: 'All',
  healthy: 'All',
  points: 'All',
  freeship: 'All',
  deal_0d: 'All',
  afternoon: 'All',
  combos: 'All'
};

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasUnicodeTerm(text, term) {
  if (!text || !term) return false;
  const pattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${escapeRegExp(term.toLowerCase())}(?:$|[^\\p{L}\\p{N}])`,
    'iu'
  );
  return pattern.test(text);
}

function hasAnyUnicodeTerm(text, terms) {
  return terms.some((t) => hasUnicodeTerm(text, t));
}

export function getAvailableMenuItems(store) {
  if (!store || !Array.isArray(store.menuItems)) return [];
  return store.menuItems.filter(
    (item) => item && item.isAvailable !== false && String(item.name || '').trim().length > 0
  );
}

function getDishSearchText(item) {
  return String(item?.name || '').trim().toLowerCase();
}

function isBeverageDish(dishName) {
  return hasAnyUnicodeTerm(dishName, [
    'trà sữa', 'milk tea', 'hồng trà sữa', 'lục trà sữa', 'ô long sữa', 'oolong sữa',
    'sữa tươi trân châu', 'boba', 'cà phê', 'cafe', 'coffee', 'bạc xỉu',
    'trà đào', 'trà vải', 'trà sen', 'trà hoa hồng', 'trà đá', 'trà hoa', 'trà chanh',
    'trà tắc', 'trà trái cây', 'trà xanh', 'hồng trà', 'lục trà', 'matcha', 'latte',
    'macchiato', 'đá xay', 'sinh tố', 'smoothie', 'nước ép', 'juice', 'nước ngọt',
    'coca', 'coca-cola', 'pepsi', '7up', 'sprite', 'sting', 'soda', 'nước mía',
    'nước sâm', 'sữa chua uống', 'yaourt', 'đồ uống', 'thức uống', 'trà'
  ]);
}

function isMilkTeaDish(dishName) {
  return hasAnyUnicodeTerm(dishName, [
    'trà sữa', 'milk tea', 'hồng trà sữa', 'lục trà sữa', 'ô long sữa',
    'oolong sữa', 'sữa tươi trân châu', 'trân châu đường đen', 'boba', 'matcha latte'
  ]);
}

function isRiceDish(dishName) {
  return hasAnyUnicodeTerm(dishName, ['cơm', 'cơm tấm', 'cơm gà', 'cơm sườn', 'cơm chiên', 'xôi', 'bento', 'rice']);
}

function isNoodleDish(dishName) {
  if (hasAnyUnicodeTerm(dishName, ['bún', 'phở', 'hủ tiếu', 'hủ tíu', 'miến', 'bánh canh', 'ramen', 'udon', 'noodle', 'mì quảng', 'mì ý', 'mì xào', 'mì cay', 'mì trộn', 'mì vằn thắn', 'mì bò', 'mì gà', 'mì vịt', 'mì tôm'])) {
    return true;
  }
  const withoutBanhMi = dishName.replace(/(?:^|[^\p{L}\p{N}])bánh\s+m[iìyỳ](?=$|[^\p{L}\p{N}])/giu, ' ').trim();
  return hasUnicodeTerm(withoutBanhMi, 'mì');
}

function isPizzaDish(dishName) {
  return hasAnyUnicodeTerm(dishName, ['pizza']);
}

function isBurgerDish(dishName) {
  return hasAnyUnicodeTerm(dishName, ['burger', 'hamburger', 'cheeseburger']);
}

function isFriedChickenDish(dishName) {
  return hasAnyUnicodeTerm(dishName, [
    'gà rán', 'gà giòn', 'gà chiên', 'gà viên', 'gà sốt', 'cánh gà rán',
    'đùi gà rán', 'gà cay', 'popcorn chicken', 'chicken nugget', 'gà không xương'
  ]);
}

function isFastFoodDish(dishName) {
  return (
    isBurgerDish(dishName) ||
    isPizzaDish(dishName) ||
    isFriedChickenDish(dishName) ||
    hasAnyUnicodeTerm(dishName, ['fast food', 'fastfood', 'khoai tây chiên', 'hotdog', 'hot dog', 'gà rán', 'nugget'])
  );
}

function isSandwichDish(dishName) {
  return hasAnyUnicodeTerm(dishName, ['bánh mì', 'bánh mỳ', 'sandwich', 'sandwiches']);
}

function isBbqDish(dishName) {
  if (isRiceDish(dishName) || /(?:^|[^\p{L}\p{N}])bánh(?=$|[^\p{L}\p{N}])/iu.test(dishName)) {
    return hasAnyUnicodeTerm(dishName, ['bbq', 'xông khói']);
  }
  return hasAnyUnicodeTerm(dishName, [
    'bbq', 'thịt nướng', 'bò nướng', 'heo nướng', 'ba chỉ nướng', 'sườn nướng',
    'hải sản nướng', 'lẩu nướng', 'xiên nướng', 'bạch tuộc nướng', 'nầm nướng',
    'gà nướng', 'nướng than', 'nướng hàn quốc', 'đồ nướng', 'món nướng'
  ]);
}

function isHotpotDish(dishName) {
  return hasAnyUnicodeTerm(dishName, ['lẩu', 'hotpot', 'lẩu thái', 'lẩu bò', 'lẩu gà', 'lẩu nấm', 'lẩu tokbokki']);
}

function isSushiDish(dishName) {
  return hasAnyUnicodeTerm(dishName, ['sushi', 'sashimi', 'maki', 'nigiri', 'tempura', 'cá hồi', 'udon', 'takoyaki', 'okonomiyaki']);
}

function isKoreanDish(dishName) {
  return hasAnyUnicodeTerm(dishName, [
    'hàn quốc', 'kimchi', 'kim chi', 'tokbokki', 'tteokbokki', 'topokki',
    'kimbap', 'bibimbap', 'bulgogi', 'mì cay', 'cơm trộn hàn', 'gà sốt hàn'
  ]);
}

function isSteakDish(dishName) {
  return hasAnyUnicodeTerm(dishName, ['bít tết', 'bit tet', 'steak', 'beefsteak', 'bò né', 'bò bít tết']);
}

function isHealthyDish(dishName) {
  return hasAnyUnicodeTerm(dishName, ['salad', 'healthy', 'eat clean', 'ức gà', 'gạo lứt', 'poke', 'granola', 'hạt chia']);
}

function isVegetarianDish(dishName) {
  return hasAnyUnicodeTerm(dishName, ['chay', 'thanh tịnh', 'vegan', 'vegetarian', 'đậu hũ', 'lẩu nấm']);
}

function isBakeryDish(dishName) {
  return hasAnyUnicodeTerm(dishName, ['bánh kem', 'bánh sinh nhật', 'cake', 'cupcake', 'tiramisu', 'mousse', 'bánh bông lan', 'croissant', 'bánh ngọt', 'bakery']);
}

function isDessertDish(dishName) {
  return hasAnyUnicodeTerm(dishName, [
    'chè', 'kem', 'tráng miệng', 'dessert', 'flan', 'bánh flan', 'tàu hũ',
    'bingsu', 'sữa chua', 'pudding', 'rau câu', 'khúc bạch', 'bánh ngọt', 'croissant'
  ]);
}

function isAfternoonSnackDish(dishName) {
  return (
    isMilkTeaDish(dishName) ||
    isDessertDish(dishName) ||
    isSandwichDish(dishName) ||
    isFriedChickenDish(dishName) ||
    hasAnyUnicodeTerm(dishName, ['ăn vặt', 'bánh tráng', 'xiên que', 'cá viên', 'bò viên', 'khoai tây', 'khoai lang', 'nem chua', 'tokbokki'])
  );
}

function isComboDish(item) {
  const text = `${String(item?.name || '')} ${String(item?.description || '')}`.toLowerCase();
  return hasAnyUnicodeTerm(text, ['combo', 'set ăn', 'phần đôi', 'gia đình']);
}

const DISH_CATEGORY_PREDICATES = {
  // 20 Top Icons (Khám Phá Món Ngon FoodFast)
  rice: (item) => isRiceDish(getDishSearchText(item)),
  bun_pho: (item) => isNoodleDish(getDishSearchText(item)),
  milk_tea: (item) => isMilkTeaDish(getDishSearchText(item)),
  fastfood: (item) => isFastFoodDish(getDishSearchText(item)),
  bbq: (item) => isBbqDish(getDishSearchText(item)),
  pizza: (item) => isPizzaDish(getDishSearchText(item)),
  burger: (item) => isBurgerDish(getDishSearchText(item)),
  fried_chicken: (item) => isFriedChickenDish(getDishSearchText(item)),
  korean: (item) => isKoreanDish(getDishSearchText(item)),
  steak: (item) => isSteakDish(getDishSearchText(item)),
  healthy: (item) => isHealthyDish(getDishSearchText(item)),
  afternoon: (item) => isAfternoonSnackDish(getDishSearchText(item)),
  sandwich: (item) => isSandwichDish(getDishSearchText(item)),
  veg: (item) => isVegetarianDish(getDishSearchText(item)),
  combos: (item) => isComboDish(item),

  // 14 Hero Pills (FOODFAST_CATEGORIES)
  'Cơm hộp': (item) => isRiceDish(getDishSearchText(item)),
  'Mì phở': (item) => isNoodleDish(getDishSearchText(item)),
  'Đồ uống': (item) => isBeverageDish(getDishSearchText(item)),
  Pizza: (item) => isPizzaDish(getDishSearchText(item)),
  Burger: (item) => isBurgerDish(getDishSearchText(item)),
  'Fast Food': (item) => isFastFoodDish(getDishSearchText(item)),
  'Gà rán': (item) => isFriedChickenDish(getDishSearchText(item)),
  'Bánh mì': (item) => isSandwichDish(getDishSearchText(item)),
  'BBQ Nướng': (item) => isBbqDish(getDishSearchText(item)),
  'Món lẩu': (item) => isHotpotDish(getDishSearchText(item)),
  Sushi: (item) => isSushiDish(getDishSearchText(item)),
  'Đồ chay': (item) => isVegetarianDish(getDishSearchText(item)),
  'Bánh kem': (item) => isBakeryDish(getDishSearchText(item)),
  'Tráng miệng': (item) => isDessertDish(getDishSearchText(item)),
  'Đồ ăn': (item) => !isBeverageDish(getDishSearchText(item)) || isRiceDish(getDishSearchText(item)) || isNoodleDish(getDishSearchText(item))
};

function getStoreActiveVouchers(store, activeVouchers = []) {
  const storeId = String(store?._id || store?.id || '');
  const now = new Date();
  return (Array.isArray(activeVouchers) ? activeVouchers : []).filter((v) => {
    if (!v || v.is_active === false) return false;
    if (v.user_id) return false;
    if (/^THANKYOU-/i.test(String(v.code || '').trim())) return false;
    if (v.start_date && new Date(v.start_date) > now) return false;
    if (v.end_date && new Date(v.end_date) < now) return false;
    const limit = Number(v.usage_limit);
    const used = Number(v.used_count || 0);
    if (Number.isFinite(limit) && limit > 0 && used >= limit) return false;
    if (v.issuer_type === 'STORE') {
      const targetId = String(v.store_id?._id || v.store_id || '');
      return Boolean(storeId && targetId === storeId);
    }
    return false;
  });
}

function getAllActiveFreeshipVouchers(store, activeVouchers = []) {
  const storeId = String(store?._id || store?.id || '');
  const now = new Date();
  return (Array.isArray(activeVouchers) ? activeVouchers : []).filter((v) => {
    if (!v || v.is_active === false) return false;
    if (v.user_id) return false;
    if (v.start_date && new Date(v.start_date) > now) return false;
    if (v.end_date && new Date(v.end_date) < now) return false;
    const limit = Number(v.usage_limit);
    const used = Number(v.used_count || 0);
    if (Number.isFinite(limit) && limit > 0 && used >= limit) return false;
    const isFreeship =
      String(v.code || '').toUpperCase().includes('FREESHIP') ||
      String(v.title || '').toLowerCase().includes('freeship') ||
      String(v.title || '').toLowerCase().includes('miễn phí giao');
    if (!isFreeship) return false;
    if (v.issuer_type === 'STORE') {
      return String(v.store_id?._id || v.store_id || '') === storeId;
    }
    return v.issuer_type === 'PLATFORM';
  });
}

export function matchCategory(store, categoryId, { activeVouchers = [] } = {}) {
  if (!categoryId || categoryId === 'All') return true;
  const availableItems = getAvailableMenuItems(store);
  if (availableItems.length === 0) return false;
  const predicate = DISH_CATEGORY_PREDICATES[categoryId];
  if (!predicate) return true;
  return availableItems.some((item) => predicate(item, store, activeVouchers));
}

export function matchTopCategory(store, topCatId, { activeVouchers = [] } = {}) {
  if (!topCatId || topCatId === 'all') return true;
  const availableItems = getAvailableMenuItems(store);
  if (availableItems.length === 0) return false;

  if (topCatId === 'deal') {
    const storeVouchers = getStoreActiveVouchers(store, activeVouchers);
    const hasPromoBadge = Boolean(String(store?.promo || '').trim());
    const hasDealDish = availableItems.some((m) =>
      hasAnyUnicodeTerm(`${m.name || ''} ${m.description || ''}`.toLowerCase(), ['combo', 'deal', 'khuyến mãi', 'giảm', 'ưu đãi'])
    );
    return storeVouchers.length > 0 || hasPromoBadge || hasDealDish;
  }

  if (topCatId === 'freeship') {
    const freeshipVouchers = getAllActiveFreeshipVouchers(store, activeVouchers);
    const hasFreeshipPromo = String(store?.promo || '').toLowerCase().includes('freeship');
    return freeshipVouchers.length > 0 || hasFreeshipPromo;
  }

  if (topCatId === 'deal_0d') {
    const hasZeroPriceDish = availableItems.some((m) => Number(m.price) === 0);
    const storeVouchers = getStoreActiveVouchers(store, activeVouchers);
    const hasFullDiscountVoucher = storeVouchers.some(
      (v) => v.discount_type === 'PERCENTAGE' && Number(v.discount_value) >= 100
    );
    const hasZeroDealText = availableItems.some((m) => /(?:^|[^\p{L}\p{N}])0\s*[đd](?=$|[^\p{L}\p{N}])/iu.test(`${m.name || ''} ${m.description || ''}`));
    return hasZeroPriceDish || hasFullDiscountVoucher || hasZeroDealText;
  }

  if (topCatId === 'points') {
    return store?.status !== 'BANNED' && store?.status !== 'LOCKED';
  }

  const predicate = DISH_CATEGORY_PREDICATES[topCatId];
  if (!predicate) return true;
  return availableItems.some((item) => predicate(item));
}

export function matchesSearchKeyword(store, keyword) {
  const q = String(keyword || '').trim().toLowerCase();
  if (!q) return true;
  const matchName = String(store?.name || '').toLowerCase().includes(q);
  const matchAddr = String(store?.address || '').toLowerCase().includes(q);
  const availableItems = getAvailableMenuItems(store);
  const matchItems = availableItems.some((item) => String(item.name || '').toLowerCase().includes(q));
  return matchName || matchAddr || matchItems;
}
