import React, { useState, useMemo } from 'react';
import { X, Plus, Minus, Check, AlertCircle } from 'lucide-react';
import { getDishCustomizationConfig } from '../utils/dishCustomization';
import { getDishImageByName } from '../utils/menuImageSync';

function DishCustomizationInner({ dish, storeToppingGroups = [], onClose, onConfirm }) {
  const config = useMemo(
    () => getDishCustomizationConfig(dish, storeToppingGroups),
    [dish, storeToppingGroups]
  );
  const dishImage = dish.image || dish.imageUrl || getDishImageByName(dish.name);
  const optionGroups = config?.optionGroups || [];

  const [selectedMap, setSelectedMap] = useState(() => {
    const init = {};
    optionGroups.forEach((group) => {
      if (group.multiple) {
        init[group.id] = group.choices.filter((c) => c.isDefault).slice(0, group.maxChoices || 99);
      } else {
        const defaultChoice =
          group.choices.find((c) => c.isDefault) || (group.required ? group.choices[0] : null);
        init[group.id] = defaultChoice || null;
      }
    });
    return init;
  });

  const [customerNote, setCustomerNote] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [expandDesc, setExpandDesc] = useState(false);
  const [validationError, setValidationError] = useState('');

  const handleChoiceClick = (group, choice) => {
    setValidationError('');
    setSelectedMap((prev) => {
      if (group.multiple) {
        const currentList = Array.isArray(prev[group.id]) ? prev[group.id] : [];
        const exists = currentList.some((c) => c.id === choice.id);
        if (exists) {
          return { ...prev, [group.id]: currentList.filter((c) => c.id !== choice.id) };
        }
        const limit = Math.max(1, Number(group.maxChoices) || 99);
        if (currentList.length >= limit) {
          if (limit === 1) {
            return { ...prev, [group.id]: [choice] };
          }
          setValidationError(`Nhóm "${group.name}" chỉ được chọn tối đa ${limit} mục.`);
          return prev;
        }
        return { ...prev, [group.id]: [...currentList, choice] };
      }

      const current = prev[group.id];
      if (!group.required && current?.id === choice.id) {
        return { ...prev, [group.id]: null };
      }
      return { ...prev, [group.id]: choice };
    });
  };

  const unitPrice = useMemo(() => {
    const base = Number(dish.price) || 0;
    let extra = 0;

    optionGroups.forEach((group) => {
      const selected = selectedMap[group.id];
      if (!selected) return;
      if (Array.isArray(selected)) {
        selected.forEach((c) => {
          extra += Number(c.price || 0);
        });
      } else if (selected && selected.price) {
        extra += Number(selected.price || 0);
      }
    });

    return base + extra;
  }, [dish.price, optionGroups, selectedMap]);

  const totalPrice = unitPrice * quantity;

  const handleAddToCart = () => {
    // Kiểm tra nhóm bắt buộc
    for (const group of optionGroups) {
      if (!group.required) continue;
      const selected = selectedMap[group.id];
      const count = Array.isArray(selected) ? selected.length : selected ? 1 : 0;
      const minNeed = Math.max(1, Number(group.minChoices) || 1);
      if (count < minNeed) {
        setValidationError(`Vui lòng chọn ít nhất ${minNeed} mục ở nhóm "${group.name}".`);
        return;
      }
    }

    const selectedOptionsSummary = [];
    const selectedToppings = [];
    const dynamicOptions = {};
    let detectedSize = null;

    optionGroups.forEach((group) => {
      const selected = selectedMap[group.id];
      if (!selected) return;
      const gLower = group.name.toLowerCase();
      const isSizeGroup = gLower.includes('size') || gLower.includes('kích cỡ');

      if (Array.isArray(selected)) {
        selected.forEach((c) => {
          selectedOptionsSummary.push({
            groupName: group.name,
            choiceName: c.name,
            price: Number(c.price || 0)
          });
          selectedToppings.push({
            id: c.id,
            name: c.name,
            price: Number(c.price || 0),
            extraPrice: Number(c.price || 0),
            groupName: group.name
          });
        });
      } else {
        selectedOptionsSummary.push({
          groupName: group.name,
          choiceName: selected.name,
          price: Number(selected.price || 0)
        });
        if (isSizeGroup) {
          detectedSize = selected;
        } else {
          if (gLower.includes('đường') || gLower.includes('ngọt')) {
            dynamicOptions.sugar = selected.name;
          } else if (gLower.includes('đá') || gLower.includes('lạnh')) {
            dynamicOptions.ice = selected.name;
          } else if (gLower.includes('cay')) {
            dynamicOptions.spice = selected.name;
          } else if (gLower.includes('sốt')) {
            dynamicOptions.sauce = selected.name;
          } else {
            dynamicOptions[group.name] = selected.name;
          }
          selectedToppings.push({
            id: selected.id,
            name: selected.name,
            price: Number(selected.price || 0),
            extraPrice: Number(selected.price || 0),
            groupName: group.name
          });
        }
      }
    });

    const signatureKey = selectedOptionsSummary
      .map((s) => `${s.groupName}:${s.choiceName}`)
      .sort()
      .join('|');

    const customizedItem = {
      ...dish,
      menuItemId: dish._id || dish.menuItemId || dish.id,
      name: dish.name,
      basePrice: Number(dish.price) || 0,
      price: unitPrice,
      quantity,
      image: dishImage,
      selectedSize: detectedSize,
      selectedToppings,
      options: dynamicOptions,
      selectedOptionsSummary,
      optionsMap: selectedMap,
      note: customerNote.trim(),
      cartItemId: `${dish._id || dish.name}_${encodeURIComponent(signatureKey)}_${encodeURIComponent(customerNote.trim())}`
    };

    onConfirm(customizedItem);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="bg-[#fffdfa] dark:bg-[#1e1b18] text-[#2b2721] dark:text-[#ede6d8] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] w-full max-w-lg rounded-t-3xl sm:rounded-3xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden animate-slideUp"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar chuẩn FoodFast */}
        <div className="flex items-center justify-center relative px-4 py-3.5 border-b border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.1)]">
          <h3 className="font-extrabold text-sm sm:text-base text-gray-900 dark:text-[#ede6d8]">
            Thêm món mới
          </h3>
          <button
            type="button"
            onClick={onClose}
            className="absolute right-3 top-1/2 -translate-y-1/2 p-1.5 rounded-full hover:bg-gray-100 dark:hover:bg-[#342b23] text-gray-500 dark:text-[#ede6d8]/70 transition-colors cursor-pointer"
            title="Đóng"
          >
            <X className="w-5 h-5 stroke-[2.2]" />
          </button>
        </div>

        {/* Header món ăn + Bộ chọn số lượng */}
        <div className="border-b border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.1)] p-4 flex gap-3.5 bg-[#fffdfa] dark:bg-[#1e1b18]">
          <img
            src={dishImage}
            alt={dish.name}
            className="w-20 h-20 sm:w-22 sm:h-22 rounded-xl object-cover shrink-0 border border-gray-200/80 dark:border-[rgba(240,234,224,0.12)] shadow-xs"
          />
          <div className="flex-1 min-w-0 flex flex-col justify-between">
            <div className="space-y-1">
              <h4 className="font-extrabold text-gray-900 dark:text-[#ede6d8] text-sm sm:text-base leading-snug line-clamp-2">
                {dish.name}
              </h4>
              {dish.description && (
                <div className="text-xs text-gray-500 dark:text-[#ede6d8]/60 leading-relaxed">
                  <span className={expandDesc ? '' : 'line-clamp-2'}>{dish.description}</span>
                  {dish.description.length > 75 && (
                    <button
                      type="button"
                      onClick={() => setExpandDesc((v) => !v)}
                      className="ml-1 text-blue-600 dark:text-blue-400 font-semibold hover:underline cursor-pointer"
                    >
                      {expandDesc ? 'Thu gọn' : 'Hiển thị thêm'}
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 pt-2">
              <p className="text-base font-black text-[#d93d1e] dark:text-[#ff7854]">
                {(Number(dish.price) || 0).toLocaleString('vi-VN')}đ
              </p>

              {/* Bộ đếm số lượng */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  disabled={quantity <= 1}
                  className="w-7 h-7 rounded-md border border-[#EE4D2D]/50 dark:border-orange-500/50 text-[#d93d1e] dark:text-orange-400 flex items-center justify-center hover:bg-orange-50 dark:hover:bg-orange-950/40 disabled:opacity-30 cursor-pointer transition-colors"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="w-6 text-center text-sm font-extrabold text-gray-900 dark:text-[#ede6d8]">
                  {quantity}
                </span>
                <button
                  type="button"
                  onClick={() => setQuantity((q) => q + 1)}
                  className="w-7 h-7 rounded-md bg-[#EE4D2D] hover:bg-[#d73211] text-white flex items-center justify-center cursor-pointer transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Nội dung các nhóm tùy chọn cuộn dọc */}
        <div className="flex-1 overflow-y-auto divide-y divide-gray-100 dark:divide-[rgba(240,234,224,0.08)]">
          {optionGroups.map((group) => {
            const isHorizontal = group.layout === 'HORIZONTAL';
            const selectedVal = selectedMap[group.id];
            const ruleLabel = group.multiple
              ? `Topping, tối đa ${group.maxChoices || group.choices.length}`
              : group.required
              ? 'Chọn 1'
              : 'Tối đa 1';

            return (
              <div key={group.id}>
                {/* Header nhóm tùy chọn */}
                <div className="px-4 py-2.5 bg-[#f4efe6] dark:bg-[#26211c] flex items-center justify-between gap-2">
                  <span className="text-xs sm:text-sm font-semibold text-[#2b2721]/85 dark:text-[#ede6d8]/85">
                    {group.name}{' '}
                    <span className="font-normal text-[#2b2721]/60 dark:text-[#ede6d8]/60">
                      ({ruleLabel})
                    </span>
                  </span>
                  {group.required && (
                    <span className="text-[10px] text-[#c73517] dark:text-orange-300 font-bold bg-orange-100/80 dark:bg-orange-500/20 px-2 py-0.5 rounded-full border border-orange-300/80 dark:border-orange-500/35 shrink-0">
                      Bắt buộc
                    </span>
                  )}
                </div>

                {isHorizontal ? (
                  <div className="p-4 flex flex-wrap gap-2">
                    {group.choices.map((choice) => {
                      const isSelected = group.multiple
                        ? Array.isArray(selectedVal) && selectedVal.some((c) => c.id === choice.id)
                        : selectedVal?.id === choice.id;

                      return (
                        <button
                          type="button"
                          key={choice.id}
                          onClick={() => handleChoiceClick(group, choice)}
                          className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                            isSelected
                              ? 'bg-[#EE4D2D] text-white border-[#EE4D2D] shadow-xs'
                              : 'bg-white dark:bg-[#25201a] hover:border-[#EE4D2D]/50 text-gray-700 dark:text-[#ede6d8]/80 border-gray-200 dark:border-[rgba(240,234,224,0.14)]'
                          }`}
                        >
                          {choice.name}
                          {choice.price > 0 && ` (+${choice.price.toLocaleString('vi-VN')}đ)`}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="divide-y divide-gray-100 dark:divide-[rgba(240,234,224,0.08)]">
                    {group.choices.map((choice) => {
                      const isSelected = group.multiple
                        ? Array.isArray(selectedVal) && selectedVal.some((c) => c.id === choice.id)
                        : selectedVal?.id === choice.id;

                      return (
                        <div
                          key={choice.id}
                          onClick={() => handleChoiceClick(group, choice)}
                          className={`px-4 py-3 flex items-center justify-between cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-orange-50/40 dark:bg-orange-950/20'
                              : 'hover:bg-gray-50 dark:hover:bg-[#25201a]'
                          }`}
                        >
                          <div className="space-y-0.5 pr-3">
                            <p className={`text-xs sm:text-sm ${isSelected ? 'font-bold text-gray-900 dark:text-[#ede6d8]' : 'font-semibold text-gray-800 dark:text-[#ede6d8]/90'}`}>
                              {choice.name}
                            </p>
                            <p className="text-xs text-gray-500 dark:text-[#ede6d8]/60">
                              {choice.price > 0 ? `+${choice.price.toLocaleString('vi-VN')}đ` : '0đ'}
                            </p>
                          </div>

                          <div
                            className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors shrink-0 ${
                              isSelected
                                ? 'border-[#EE4D2D] bg-[#EE4D2D] text-white'
                                : 'border-gray-300 dark:border-stone-600 bg-white dark:bg-[#1a1714]'
                            }`}
                          >
                            {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {/* Ghi chú cho quán */}
          {config?.allowNotes && (
            <div className="p-4 space-y-1.5">
              <label className="text-xs font-bold text-gray-700 dark:text-[#ede6d8]/80 block">
                Ghi chú cho quán (tùy chọn)
              </label>
              <textarea
                value={customerNote}
                onChange={(e) => setCustomerNote(e.target.value)}
                placeholder={config.notePlaceholder || 'Ví dụ: không hành, ớt để riêng, ít cay...'}
                maxLength={150}
                rows={2}
                className="w-full text-xs sm:text-sm p-3 border border-gray-200 dark:border-[rgba(240,234,224,0.14)] bg-gray-50/60 dark:bg-[#1a1714] text-gray-900 dark:text-[#ede6d8] focus:outline-none focus:border-[#EE4D2D] transition-colors resize-none placeholder:text-gray-400 dark:placeholder:text-[#ede6d8]/40 rounded-xl"
              />
            </div>
          )}
        </div>

        {/* Cảnh báo validation (nếu thiếu nhóm bắt buộc / quá giới hạn topping) */}
        {validationError && (
          <div className="px-4 py-2 bg-rose-50 dark:bg-rose-950/40 border-t border-rose-200 dark:border-rose-800/40 text-rose-600 dark:text-rose-300 text-xs font-semibold flex items-center gap-1.5">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{validationError}</span>
          </div>
        )}

        {/* Footer CTA nút toàn chiều ngang */}
        <div className="border-t border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.1)] p-3.5 sm:p-4 bg-[#fffdfa] dark:bg-[#1e1b18]">
          <button
            type="button"
            onClick={handleAddToCart}
            className="w-full py-3.5 px-4 bg-[#EE4D2D] hover:bg-[#d73211] text-white font-extrabold text-sm rounded-xl shadow-lg shadow-orange-500/25 flex items-center justify-center gap-2 transition-all cursor-pointer active:scale-[0.99]"
          >
            <span>Thêm vào giỏ hàng - {totalPrice.toLocaleString('vi-VN')}đ</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export default function DishCustomizationModal({ dish, storeToppingGroups = [], isOpen, onClose, onConfirm }) {
  if (!isOpen || !dish) return null;
  const modalKey = `${dish._id || dish.menuItemId || dish.name}_${storeToppingGroups.length}`;
  return (
    <DishCustomizationInner
      key={modalKey}
      dish={dish}
      storeToppingGroups={storeToppingGroups}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}
