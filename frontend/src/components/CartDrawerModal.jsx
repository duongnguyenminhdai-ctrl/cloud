import React from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { X, Plus, Minus, ShoppingBag, Store, Trash2, ArrowRight } from 'lucide-react';
import { useCart } from '../context/CartContext';
import { formatCartItemOptionsList } from '../utils/dishCustomization';

export default function CartDrawerModal({ isOpen, onClose }) {
  const navigate = useNavigate();
  const {
    cartItems,
    cartGroups,
    totalPrice,
    totalItems,
    updateVariantQuantity,
    clearRestaurantCart,
    clearCart,
  } = useCart();

  if (!isOpen) return null;

  const handleClearAll = () => {
    if (cartItems.length === 0) return;
    if (window.confirm('Bạn có chắc muốn xóa toàn bộ món khỏi giỏ hàng không?')) {
      clearCart();
      onClose();
    }
  };

  const handleCheckoutAll = () => {
    onClose();
    navigate('/checkout');
  };

  const handleCheckoutStore = (restaurantId) => {
    onClose();
    navigate(`/checkout?store=${encodeURIComponent(restaurantId)}`);
  };

  const modalContent = (
    <div
      className="fixed inset-0 z-[99998] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-[2px] animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative w-full sm:max-w-lg bg-[#fffdfa] dark:bg-[#1b1815] rounded-t-3xl sm:rounded-3xl shadow-2xl border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] flex flex-col max-h-[88vh] sm:max-h-[85vh] overflow-hidden animate-slide-up">
        {/* Header Drawer chuẩn FoodFast */}
        <div className="shrink-0 px-4 py-3.5 border-b border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.1)] flex items-center justify-between bg-[#fffdfa] dark:bg-[#1b1815]">
          <button
            type="button"
            onClick={handleClearAll}
            disabled={cartItems.length === 0}
            className="text-xs font-bold text-[#d93d1e] dark:text-orange-400 hover:text-[#b93216] dark:hover:text-orange-300 disabled:opacity-40 cursor-pointer px-1.5 py-1 rounded-lg hover:bg-orange-50 dark:hover:bg-orange-950/35 transition-colors"
          >
            Xóa tất cả
          </button>

          <div className="text-center min-w-0 px-2">
            <h3 className="font-bold text-base text-gray-900 dark:text-[#ede6d8]">
              Giỏ hàng {totalItems > 0 ? `(${totalItems})` : ''}
            </h3>
            {cartGroups.length > 0 && (
              <p className="text-[11px] text-gray-500 dark:text-stone-400 truncate max-w-[230px] mx-auto">
                {cartGroups.length === 1
                  ? cartGroups[0].restaurant.name
                  : `Đang chọn ${cartGroups.length} quán cùng lúc`}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng giỏ hàng"
            className="w-8 h-8 rounded-full bg-gray-100 dark:bg-stone-800 text-gray-500 dark:text-stone-300 hover:bg-gray-200 dark:hover:bg-stone-700 flex items-center justify-center cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4 bg-gray-50/50 dark:bg-[#161311]">
          {cartGroups.length === 0 ? (
            <div className="py-12 text-center space-y-3">
              <div className="w-16 h-16 rounded-full bg-orange-50 dark:bg-orange-950/30 text-orange-500 mx-auto flex items-center justify-center">
                <ShoppingBag className="w-8 h-8" />
              </div>
              <p className="text-sm font-bold text-gray-700 dark:text-[#ede6d8]">Giỏ hàng của bạn đang trống</p>
              <p className="text-xs text-gray-500 dark:text-stone-400">
                Bạn có thể thêm món từ nhiều quán cùng lúc để đặt đơn tiện lợi hơn!
              </p>
            </div>
          ) : (
            <>
              {cartGroups.map((group) => (
                <div
                  key={group.restaurantId}
                  className="bg-white dark:bg-[#1f1b18] rounded-2xl border border-gray-100 dark:border-stone-800 shadow-xs overflow-hidden"
                >
                  {/* Header từng quán */}
                  <div className="px-3.5 py-2.5 bg-orange-50/60 dark:bg-orange-950/20 border-b border-orange-100/80 dark:border-stone-800 flex items-center justify-between gap-2">
                    <Link
                      to={`/restaurants/${group.restaurantId}`}
                      onClick={onClose}
                      className="flex items-center gap-2 min-w-0 flex-1 group"
                    >
                      <div className="w-6 h-6 rounded-lg bg-orange-500/15 text-orange-600 dark:text-orange-400 flex items-center justify-center shrink-0">
                        <Store className="w-3.5 h-3.5" />
                      </div>
                      <span className="text-xs sm:text-sm font-extrabold text-gray-900 dark:text-[#ede6d8] truncate group-hover:text-orange-600 dark:group-hover:text-orange-400 transition-colors">
                        {group.restaurant.name}
                      </span>
                    </Link>

                    <button
                      type="button"
                      onClick={() => clearRestaurantCart(group.restaurantId)}
                      title="Xóa tất cả món của quán này"
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-gray-500 hover:text-red-600 dark:text-stone-400 dark:hover:text-red-400 px-2 py-1 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/30 transition-colors shrink-0 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Xóa quán</span>
                    </button>
                  </div>

                  {/* Danh sách món của quán */}
                  <div className="px-3.5 divide-y divide-gray-100 dark:divide-stone-800">
                    {group.items.map((item) => {
                      const itemKey = item.cartItemId || item._id;
                      const optionTexts = formatCartItemOptionsList(item);
                      const qty = Number(item.quantity) || 1;

                      return (
                        <div key={itemKey} className="py-3 flex items-start justify-between gap-3">
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            {item.image && (
                              <img
                                src={item.image}
                                alt={item.name}
                                className="w-12 h-12 rounded-xl object-cover shrink-0 border border-gray-100 dark:border-stone-800"
                              />
                            )}
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <p className="text-xs sm:text-sm font-bold text-gray-900 dark:text-[#ede6d8] leading-snug">
                                {item.name}
                              </p>
                              {optionTexts.length > 0 && (
                                <p className="text-[11px] text-gray-500 dark:text-stone-400 line-clamp-2">
                                  {optionTexts.join(' • ')}
                                </p>
                              )}
                              {item.note && (
                                <p className="text-[11px] text-amber-700 dark:text-amber-400 italic">
                                  Ghi chú: {item.note}
                                </p>
                              )}
                              <p className="text-xs sm:text-sm font-extrabold text-[#d93d1e] dark:text-[#ff7854] pt-0.5">
                                {((Number(item.price) || 0) * qty).toLocaleString('vi-VN')}đ
                              </p>
                            </div>
                          </div>

                          {/* Bộ đếm số lượng */}
                          <div className="flex items-center gap-2 shrink-0 pt-1">
                            <button
                              type="button"
                              onClick={() => updateVariantQuantity(itemKey, -1)}
                              className="w-7 h-7 rounded-lg border border-gray-200 dark:border-stone-700 bg-white dark:bg-stone-800 hover:bg-gray-100 dark:hover:bg-stone-700 flex items-center justify-center text-gray-700 dark:text-[#ede6d8] cursor-pointer"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <span className="text-xs font-extrabold text-gray-900 dark:text-[#ede6d8] w-5 text-center">
                              {qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => updateVariantQuantity(itemKey, 1)}
                              className="w-7 h-7 rounded-lg bg-[#EE4D2D] hover:bg-[#d93d1e] text-white flex items-center justify-center cursor-pointer shadow-xs"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Footer riêng của từng quán khi giỏ có nhiều quán */}
                  {cartGroups.length > 1 && (
                    <div className="px-3.5 py-2.5 bg-gray-50/70 dark:bg-[#191512] border-t border-gray-100 dark:border-stone-800 flex items-center justify-between gap-2">
                      <div className="text-xs text-gray-600 dark:text-stone-400">
                        Tạm tính ({group.totalItems} món):{' '}
                        <span className="font-extrabold text-gray-900 dark:text-[#ede6d8]">
                          {group.subtotal.toLocaleString('vi-VN')}đ
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCheckoutStore(group.restaurantId)}
                        className="inline-flex items-center gap-1 text-[11px] font-bold text-[#c73517] dark:text-orange-300 hover:text-[#a82b12] dark:hover:text-orange-200 bg-orange-50 hover:bg-orange-100 dark:bg-orange-500/20 dark:hover:bg-orange-500/30 border border-orange-200/80 dark:border-orange-500/35 px-2.5 py-1.5 rounded-lg transition-colors cursor-pointer"
                      >
                        <span>Đặt riêng quán này</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  )}
                </div>
              ))}

              <p className="text-[11px] text-gray-500 dark:text-stone-400 leading-relaxed px-1">
                Giá món đã bao gồm thuế, nhưng chưa bao gồm phí giao hàng và các phí khác.{' '}
                {cartGroups.length > 1 && 'Mỗi quán sẽ được tạo thành 1 đơn hàng riêng biệt để bếp chế biến và tài xế giao song song.'}
              </p>
            </>
          )}
        </div>

        {/* Footer Sticky */}
        {cartItems.length > 0 && (
          <div className="shrink-0 px-4 py-3.5 border-t border-gray-100 dark:border-stone-800 bg-white dark:bg-[#1b1815] flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="relative w-10 h-10 rounded-xl bg-orange-50 dark:bg-orange-950/40 flex items-center justify-center text-[#EE4D2D] shrink-0">
                <ShoppingBag className="w-5 h-5" />
                <span className="absolute -top-1.5 -right-1.5 min-w-[20px] h-5 px-1 rounded-full bg-[#EE4D2D] text-white text-[10px] font-extrabold flex items-center justify-center border-2 border-white dark:border-[#1b1815]">
                  {totalItems}
                </span>
              </div>
              <div className="min-w-0">
                <p className="text-[11px] text-gray-500 dark:text-stone-400 truncate">
                  {cartGroups.length > 1 ? `Tổng ${cartGroups.length} quán` : 'Tạm tính'}
                </p>
                <p className="text-base sm:text-lg font-extrabold text-[#d93d1e] dark:text-[#ff7854] leading-tight">
                  {totalPrice.toLocaleString('vi-VN')}đ
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleCheckoutAll}
              className="px-5 py-2.5 rounded-xl bg-[#EE4D2D] hover:bg-[#d93d1e] text-white font-bold text-sm shadow-md shadow-orange-500/20 active:scale-[0.98] transition-all cursor-pointer shrink-0"
            >
              {cartGroups.length > 1 ? `Đặt ${cartGroups.length} quán` : 'Tiếp tục'}
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
