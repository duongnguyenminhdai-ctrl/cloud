import React from 'react';
import { useNavigate } from 'react-router-dom';
import { X, Plus, Minus, ShoppingBag, Trash2 } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { formatCartItemOptionsList } from '../utils/dishCustomization';
import { getDishImageByName } from '../utils/menuImageSync';

export default function CartDrawerModal({ isOpen, onClose }) {
  const navigate = useNavigate();
  const {
    cartItems,
    currentRestaurant,
    totalItems,
    totalPrice,
    updateVariantQuantity,
    clearCart
  } = useCart();

  if (!isOpen) return null;

  const handleClearAll = () => {
    if (cartItems.length === 0) return;
    if (window.confirm('Bạn có chắc muốn xóa tất cả món trong giỏ hàng?')) {
      clearCart();
      onClose();
    }
  };

  const handleProceedCheckout = () => {
    onClose();
    navigate('/checkout');
  };

  return (
    <div
      className="fixed inset-0 z-[9999] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white dark:bg-[#1e1b18] text-[#2b2721] dark:text-[#ede6d8] rounded-t-3xl sm:rounded-3xl max-h-[88vh] flex flex-col shadow-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.12)] overflow-hidden animate-slideUp"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header theo mẫu Shopee: Xóa tất cả | Giỏ hàng | X */}
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-gray-100 dark:border-[rgba(240,234,224,0.1)]">
          <button
            type="button"
            onClick={handleClearAll}
            disabled={cartItems.length === 0}
            className="text-xs font-bold text-[#EE4D2D] hover:underline disabled:opacity-30 cursor-pointer flex items-center gap-1"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Xóa tất cả</span>
          </button>

          <div className="text-center">
            <h3 className="font-extrabold text-sm sm:text-base text-gray-900 dark:text-[#ede6d8]">
              Giỏ hàng
            </h3>
            {currentRestaurant?.name && (
              <p className="text-[11px] text-gray-400 dark:text-[#ede6d8]/50 truncate max-w-[190px]">
                {currentRestaurant.name}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-gray-100 dark:hover:bg-[#342b23] text-gray-500 dark:text-[#ede6d8]/70 cursor-pointer"
            title="Đóng"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Danh sách các món đã chọn kèm chi tiết Topping */}
        <div className="flex-1 overflow-y-auto px-4 py-3 divide-y divide-gray-100 dark:divide-[rgba(240,234,224,0.08)]">
          {cartItems.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <ShoppingBag className="w-10 h-10 text-gray-300 dark:text-stone-600 mx-auto" />
              <p className="text-sm font-bold text-gray-700 dark:text-[#ede6d8]">Giỏ hàng đang trống</p>
              <p className="text-xs text-gray-400 dark:text-[#ede6d8]/50">
                Hãy chọn món ăn và topping yêu thích từ thực đơn của quán nhé!
              </p>
            </div>
          ) : (
            cartItems.map((item, idx) => {
              const keyId = item.cartItemId || item.menuItemId || item._id || `${item.name}_${idx}`;
              const qty = Number(item.quantity) || 1;
              const unitPrice = Number(item.price) || 0;
              const basePrice = Number(item.basePrice ?? item.price) || 0;
              const optionLines = formatCartItemOptionsList(item);
              const imgUrl = item.image || item.imageUrl || getDishImageByName(item.name);

              return (
                <div key={keyId} className="py-3.5 first:pt-1 flex items-start gap-3">
                  <img
                    src={imgUrl}
                    alt={item.name}
                    onError={(e) => {
                      e.currentTarget.onerror = null;
                      e.currentTarget.src = getDishImageByName(item.name);
                    }}
                    className="w-16 h-16 rounded-xl object-cover shrink-0 border border-gray-100 dark:border-[rgba(240,234,224,0.12)]"
                  />

                  <div className="flex-1 min-w-0 space-y-1">
                    <h4 className="font-bold text-sm text-gray-900 dark:text-[#ede6d8] leading-snug">
                      {item.name}
                    </h4>

                    {optionLines.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {optionLines.map((optText, oIdx) => (
                          <span
                            key={oIdx}
                            className="inline-block text-[11px] px-2 py-0.5 rounded-md bg-orange-50/90 dark:bg-orange-950/40 text-orange-800 dark:text-orange-200 border border-orange-200/70 dark:border-orange-800/40 font-medium"
                          >
                            {optText}
                          </span>
                        ))}
                      </div>
                    )}

                    {item.note && (
                      <p className="text-[11px] text-gray-500 dark:text-[#ede6d8]/60 italic">
                        Ghi chú: {item.note}
                      </p>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1.5">
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-black text-sm text-[#EE4D2D]">
                          {(unitPrice * qty).toLocaleString('vi-VN')}đ
                        </span>
                        {unitPrice !== basePrice && basePrice > 0 && (
                          <span className="text-[11px] text-gray-400">
                            ({unitPrice.toLocaleString('vi-VN')}đ/phần)
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => updateVariantQuantity(keyId, -1)}
                          className="w-7 h-7 rounded-md border border-gray-300 dark:border-stone-600 text-gray-700 dark:text-[#ede6d8] hover:border-[#EE4D2D] hover:text-[#EE4D2D] flex items-center justify-center cursor-pointer transition-colors"
                          title={qty === 1 ? 'Xóa khỏi giỏ' : 'Giảm số lượng'}
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-5 text-center text-xs font-extrabold text-gray-900 dark:text-[#ede6d8]">
                          {qty}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateVariantQuantity(keyId, 1)}
                          className="w-7 h-7 rounded-md bg-[#EE4D2D] hover:bg-[#d73211] text-white flex items-center justify-center cursor-pointer transition-colors"
                          title="Tăng số lượng"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {cartItems.length > 0 && (
          <div className="px-4 py-2 bg-gray-50 dark:bg-[#25201a] border-t border-gray-100 dark:border-[rgba(240,234,224,0.08)]">
            <p className="text-[11px] text-gray-400 dark:text-[#ede6d8]/50">
              Giá món đã bao gồm thuế, nhưng chưa bao gồm phí giao hàng và các phí khác.
            </p>
          </div>
        )}

        {/* Footer bar theo mẫu ShopeeFood: Icon giỏ + Tổng tiền + Nút Tiếp tục */}
        {cartItems.length > 0 && (
          <div className="p-3.5 sm:p-4 border-t border-gray-100 dark:border-[rgba(240,234,224,0.1)] bg-white dark:bg-[#1e1b18] flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="relative p-2 rounded-xl bg-orange-50 dark:bg-orange-950/40 text-[#EE4D2D] shrink-0">
                <ShoppingBag className="w-5 h-5" />
                <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 bg-[#EE4D2D] text-white text-[11px] font-bold rounded-full flex items-center justify-center">
                  {totalItems}
                </span>
              </div>
              <div className="min-w-0">
                <p className="text-[11px] text-gray-400 dark:text-[#ede6d8]/55 truncate">
                  Tổng ({totalItems} món)
                </p>
                <p className="text-base sm:text-lg font-black text-[#EE4D2D] truncate">
                  {totalPrice.toLocaleString('vi-VN')}đ
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleProceedCheckout}
              className="px-6 py-3 rounded-xl bg-[#EE4D2D] hover:bg-[#d73211] text-white font-extrabold text-sm shadow-lg shadow-orange-500/25 cursor-pointer transition-all shrink-0"
            >
              Tiếp tục
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
