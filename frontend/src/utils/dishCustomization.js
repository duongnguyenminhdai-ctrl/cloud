/**
 * Bộ quy tắc cấu hình Tùy biến món ăn (Dish Customization) chuẩn FoodFast:
 * DO CHÍNH NGƯỜI BÁN (MERCHANT / CHỦ CỬA HÀNG) THIẾT LẬP VÀ QUY ĐỊNH.
 */

/**
 * Kết hợp các nhóm topping gắn trực tiếp trên món với danh sách nhóm topping của quán
 * thông qua mảng `linkedToppingGroupIds`.
 */
export const resolveDishToppingGroups = (dish, storeToppingGroups = []) => {
  if (!dish) return [];
  const resolved = [];
  const seenKeys = new Set();

  const pushGroup = (tg) => {
    if (!tg || !tg.name || !String(tg.name).trim()) return;
    const key = String(tg.id || tg._id || tg.name).trim().toLowerCase();
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    resolved.push(tg);
  };

  if (Array.isArray(dish.toppingGroups)) {
    dish.toppingGroups.forEach(pushGroup);
  }

  const linkedIds = Array.isArray(dish.linkedToppingGroupIds) ? dish.linkedToppingGroupIds : [];
  if (linkedIds.length > 0 && Array.isArray(storeToppingGroups) && storeToppingGroups.length > 0) {
    const storeGroupMap = new Map();
    storeToppingGroups.forEach((tg) => {
      if (!tg) return;
      const gid = tg.id || tg._id;
      if (gid) storeGroupMap.set(String(gid), tg);
    });

    linkedIds.forEach((rawId) => {
      const matched = storeGroupMap.get(String(rawId));
      if (matched) pushGroup(matched);
    });
  }

  return resolved;
};

/**
 * Lấy cấu hình tùy biến của món ăn dựa trên dữ liệu quán thiết lập
 * @param {object} dish - Món ăn
 * @param {Array} [storeToppingGroups=[]] - Danh sách nhóm topping cấp quán để giải linkedToppingGroupIds
 * @returns {object|null} Cấu hình tùy biến
 */
export const getDishCustomizationConfig = (dish, storeToppingGroups = []) => {
  if (!dish) return null;

  const cust = dish.customization;
  const rawOptionGroups = Array.isArray(cust?.optionGroups)
    ? cust.optionGroups
    : Array.isArray(dish.optionGroups)
    ? dish.optionGroups
    : [];
  const rawSizes = Array.isArray(cust?.sizes) ? cust.sizes : [];
  const rawToppings = Array.isArray(cust?.toppings) ? cust.toppings : [];

  const normalizedGroups = [];

  // 1. Chuyển đổi các optionGroups gắn sẵn trên món
  rawOptionGroups.forEach((og, idx) => {
    if (!og || !og.name?.trim()) return;

    const groupId = og.id || og._id || `group_${idx}`;
    const groupName = og.name.trim();
    const layout = og.layout === 'HORIZONTAL' ? 'HORIZONTAL' : 'VERTICAL';
    const required = og.required === true;
    const multiple = og.multiple === true;
    const maxChoices = og.maxChoices !== undefined ? Math.max(1, Number(og.maxChoices) || 1) : multiple ? 99 : 1;
    const minChoices = required ? Math.max(1, Number(og.minChoices) || 1) : 0;

    let choices = [];
    if (Array.isArray(og.choices) && og.choices.length > 0) {
      choices = og.choices
        .filter((c) => c && c.name?.trim() && c.isAvailable !== false)
        .map((c, cIdx) => ({
          id: c.id || c._id || `${groupId}_choice_${cIdx}`,
          name: c.name.trim(),
          price: Math.max(0, Number(c.price ?? c.extraPrice ?? 0)),
          isDefault: Boolean(c.isDefault || (required && !multiple && cIdx === 0))
        }));
    } else if (Array.isArray(og.options) && og.options.length > 0) {
      choices = og.options
        .filter((opt) => typeof opt === 'string' && opt.trim())
        .map((opt, cIdx) => ({
          id: `${groupId}_choice_${cIdx}`,
          name: opt.trim(),
          price: 0,
          isDefault: opt.trim() === og.defaultOption || (required && !multiple && cIdx === 0)
        }));
    }

    if (choices.length > 0) {
      normalizedGroups.push({
        id: groupId,
        name: groupName,
        layout,
        required,
        multiple,
        minChoices,
        maxChoices,
        choices
      });
    }
  });

  // 2. Chuyển đổi từ linkedToppingGroupIds & toppingGroups của quán
  const linkedGroups = resolveDishToppingGroups(dish, storeToppingGroups);
  linkedGroups.forEach((tg, idx) => {
    if (!tg || !tg.name?.trim()) return;
    const groupId = tg.id || tg._id || `tg_${idx}`;
    if (normalizedGroups.some((g) => g.name.toLowerCase() === tg.name.trim().toLowerCase())) return;

    const layout = tg.layout === 'HORIZONTAL' ? 'HORIZONTAL' : 'VERTICAL';
    const required = Boolean(tg.isRequired);
    const parsedMax = tg.maxChoices !== undefined && tg.maxChoices !== null ? Math.max(1, Number(tg.maxChoices) || 1) : 1;
    const multiple = parsedMax > 1;
    const minChoices = required ? Math.max(1, Number(tg.minChoices) || 1) : 0;

    const choices = (tg.toppings || [])
      .filter((t) => t && t.name?.trim() && t.isAvailable !== false)
      .map((t, cIdx) => ({
        id: t.id || t._id || `${groupId}_${cIdx}`,
        name: t.name.trim(),
        price: Math.max(0, Number(t.extraPrice ?? t.price ?? 0)),
        isDefault: Boolean(t.isDefault || (required && !multiple && cIdx === 0))
      }));

    if (choices.length > 0) {
      normalizedGroups.push({
        id: groupId,
        name: tg.name.trim(),
        layout,
        required,
        multiple,
        minChoices,
        maxChoices: parsedMax,
        choices
      });
    }
  });

  // 3. Tương thích ngược: rawSizes > 1
  const hasSizeGroup = normalizedGroups.some(
    (g) => g.name.toLowerCase().includes('size') || g.name.toLowerCase().includes('kích cỡ')
  );
  if (!hasSizeGroup && rawSizes.length > 1) {
    normalizedGroups.unshift({
      id: 'group_sizes_legacy',
      name: 'Kích cỡ (Size)',
      layout: 'VERTICAL',
      required: true,
      multiple: false,
      minChoices: 1,
      maxChoices: 1,
      choices: rawSizes.map((s, idx) => ({
        id: s.id || s._id || `size_${idx}`,
        name: s.name,
        price: Number(s.price || s.priceBonus || 0),
        isDefault: Boolean(s.isDefault || idx === 0)
      }))
    });
  }

  // 4. Tương thích ngược: rawToppings > 0
  const hasToppingGroup = normalizedGroups.some((g) => g.name.toLowerCase().includes('topping'));
  if (!hasToppingGroup && rawToppings.length > 0) {
    normalizedGroups.push({
      id: 'group_toppings_legacy',
      name: 'Topping gọi thêm',
      layout: 'VERTICAL',
      required: false,
      multiple: true,
      minChoices: 0,
      maxChoices: rawToppings.length,
      choices: rawToppings.map((t, idx) => ({
        id: t.id || t._id || `top_${idx}`,
        name: t.name,
        price: Number(t.price || t.extraPrice || 0),
        isDefault: false
      }))
    });
  }

  return {
    type: normalizedGroups.length > 0 ? 'MERCHANT_CUSTOM' : 'SINGLE_SIZE',
    optionGroups: normalizedGroups,
    sizes: normalizedGroups.find((g) => g.name.toLowerCase().includes('size'))?.choices || [],
    toppings: normalizedGroups.filter((g) => g.multiple || g.name.toLowerCase().includes('topping')).flatMap((g) => g.choices),
    allowNotes: cust?.allowNotes !== false,
    notePlaceholder: cust?.notePlaceholder || 'Ghi chú cho quán (không hành, ít cay, để riêng nước chấm...)'
  };
};

/**
 * Kiểm tra xem một món ăn có ít nhất 1 nhóm topping / tùy chọn hợp lệ do quán thiết lập hay không.
 * Nếu không có -> bấm nút thêm sẽ đưa ngay vào giỏ hàng.
 */
export const hasDishCustomization = (dish, storeToppingGroups = []) => {
  if (!dish) return false;
  const config = getDishCustomizationConfig(dish, storeToppingGroups);
  if (!config) return false;
  return Array.isArray(config.optionGroups) && config.optionGroups.length > 0;
};

/**
 * Định dạng danh sách Size, Topping, Đường/Đá đã chọn thành các dòng chữ rõ ràng
 */
export const formatCartItemOptionsList = (item) => {
  if (!item) return [];

  if (Array.isArray(item.selectedOptionsSummary) && item.selectedOptionsSummary.length > 0) {
    return item.selectedOptionsSummary.map((opt) =>
      opt.price > 0
        ? `${opt.choiceName} (+${Number(opt.price).toLocaleString('vi-VN')}đ)`
        : opt.choiceName
    );
  }

  const lines = [];
  if (item.selectedSize?.name) {
    lines.push(
      item.selectedSize.price > 0
        ? `${item.selectedSize.name} (+${Number(item.selectedSize.price).toLocaleString('vi-VN')}đ)`
        : item.selectedSize.name
    );
  }
  if (item.options && typeof item.options === 'object' && !Array.isArray(item.options)) {
    Object.values(item.options).forEach((val) => {
      if (val && typeof val === 'string') lines.push(val);
    });
  }
  if (Array.isArray(item.selectedToppings) && item.selectedToppings.length > 0) {
    item.selectedToppings.forEach((t) => {
      const p = Number(t?.price ?? t?.extraPrice ?? 0);
      lines.push(p > 0 ? `${t.name} (+${p.toLocaleString('vi-VN')}đ)` : t.name);
    });
  }

  return lines;
};
