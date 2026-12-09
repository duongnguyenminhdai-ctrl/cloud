import React, { useState, useEffect } from 'react';
import { X, Ticket, Truck, Store, BadgePercent, CheckCircle2 } from 'lucide-react';
import Pagination, { paginateList } from './Pagination';
import { isShippingVoucher } from '../utils/todayDeals';

export default function VoucherPickerModal({
  isOpen,
  onClose,
  vouchers = [],
  currentAppliedCode,
  currentTotal = 0,
  onSelectVoucher
}) {
  const [activeCategory, setActiveCategory] = useState('ALL');
  const [voucherPage, setVoucherPage] = useState(1);
  const PAGE_SIZE = 5;

  useEffect(() => {
    setVoucherPage(1);
  }, [activeCategory, isOpen]);

  if (!isOpen) return null;

  const normalizedVouchers = (Array.isArray(vouchers) ? vouchers : []).map((v) => {
    const isStore = v.issuer_type === 'STORE' || v.type === 'STORE';
    const isFreeship = v.type === 'FREESHIP' || (!isStore && isShippingVoucher(v));
    const categoryKey = isStore ? 'STORE' : isFreeship ? 'FREESHIP' : 'DISCOUNT';
    const badge = v.badge || (isStore ? 'Quán Tài Trợ' : isFreeship ? 'Freeship' : 'Voucher Sàn');
    const minOrder = Number(v.min_order_value || 0);
    const condition =
      v.condition ||
      (minOrder > 0
        ? `Áp dụng đơn từ ${minOrder.toLocaleString('vi-VN')}đ`
        : 'Áp dụng cho mọi đơn hàng');
    const expiry =
      v.expiry ||
      (v.end_date ? `HSD: ${new Date(v.end_date).toLocaleDateString('vi-VN')}` : 'Hiệu lực dài hạn');

    return {
      ...v,
      _categoryKey: categoryKey,
      _isStore: isStore,
      _isFreeship: isFreeship,
      _badge: badge,
      _condition: condition,
      _expiry: expiry,
      _minOrder: minOrder,
      _eligible: currentTotal >= minOrder
    };
  });

  const filteredVouchers = normalizedVouchers.filter((v) => {
    if (activeCategory === 'ALL') return true;
    return v._categoryKey === activeCategory;
  });

  const paginatedVouchers = paginateList(filteredVouchers, voucherPage, PAGE_SIZE);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#1e1a16] border border-gray-100 dark:border-[rgba(240,234,224,0.14)] w-full max-w-lg rounded-t-3xl sm:rounded-3xl max-h-[85vh] flex flex-col shadow-2xl overflow-hidden animate-slideUp text-[#2b2721] dark:text-[#ede6d8]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 border-b border-gray-100 dark:border-[rgba(240,234,224,0.12)] flex items-center justify-between bg-gradient-to-r from-orange-50 to-amber-50 dark:from-[#26201a] dark:to-[#1e1a16]">
          <div className="flex items-center gap-2">
            <div className="p-2 bg-[#EE4D2D] text-white rounded-xl shadow-sm">
              <Ticket className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-extrabold text-gray-900 dark:text-[#ede6d8] text-sm sm:text-base">
                Chọn Voucher FoodFast
              </h3>
              <p className="text-xs text-gray-500 dark:text-[#ede6d8]/65">
                Áp dụng mã ưu đãi của Sàn hoặc mã riêng của Quán
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full hover:bg-white dark:hover:bg-[#2a241e] text-gray-400 dark:text-[#ede6d8]/60 hover:text-gray-600 dark:hover:text-[#ede6d8] transition-colors cursor-pointer"
          >
            <X className="w-5 h-5 stroke-[2.2]" />
          </button>
        </div>

        {/* Filter Category Pills */}
        <div className="flex items-center gap-2 p-3 border-b border-gray-100 dark:border-[rgba(240,234,224,0.1)] overflow-x-auto no-scrollbar text-xs font-bold">
          {[
            { id: 'ALL', label: `Tất cả (${normalizedVouchers.length})` },
            { id: 'STORE', label: 'Voucher Quán' },
            { id: 'FREESHIP', label: 'Freeship' },
            { id: 'DISCOUNT', label: 'Voucher Sàn' }
          ].map((cat) => (
            <button
              key={cat.id}
              onClick={() => setActiveCategory(cat.id)}
              className={`px-3 py-1.5 rounded-full transition-all whitespace-nowrap cursor-pointer ${
                activeCategory === cat.id
                  ? 'bg-[#EE4D2D] text-white shadow-xs'
                  : 'bg-gray-100 dark:bg-[#2a241e] text-gray-700 dark:text-[#ede6d8]/80 hover:bg-gray-200 dark:hover:bg-[#352d25]'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* Danh sách Voucher */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {filteredVouchers.length === 0 ? (
            <div className="py-12 text-center text-gray-400 dark:text-[#ede6d8]/50 text-xs">
              Không có mã giảm giá nào thuộc danh mục này.
            </div>
          ) : (
            paginatedVouchers.items.map((voucher) => {
              const isSelected = (currentAppliedCode || '').toUpperCase() === (voucher.code || '').toUpperCase();

              return (
                <div
                  key={voucher._id || voucher.code}
                  className={`relative bg-white dark:bg-[#24201b] rounded-2xl border transition-all flex items-stretch overflow-hidden group shadow-xs ${
                    isSelected
                      ? 'border-[#EE4D2D] ring-2 ring-orange-500/20 bg-orange-50/20 dark:bg-orange-950/30'
                      : !voucher._eligible
                      ? 'border-gray-200 dark:border-[rgba(240,234,224,0.1)] opacity-70'
                      : 'border-gray-200 dark:border-[rgba(240,234,224,0.14)] hover:border-orange-300 dark:hover:border-orange-500/60'
                  }`}
                >
                  {/* Left Badge */}
                  <div
                    className={`w-24 sm:w-28 p-3 flex flex-col items-center justify-center text-center text-white shrink-0 relative border-r border-dashed border-gray-200 dark:border-[rgba(240,234,224,0.2)] ${
                      voucher._isFreeship
                        ? 'bg-gradient-to-br from-emerald-500 to-teal-600'
                        : voucher._isStore
                        ? 'bg-gradient-to-br from-amber-500 to-orange-600'
                        : 'bg-gradient-to-br from-[#EE4D2D] to-orange-500'
                    }`}
                  >
                    {voucher._isFreeship ? (
                      <Truck className="w-6 h-6 mb-1" />
                    ) : voucher._isStore ? (
                      <Store className="w-6 h-6 mb-1" />
                    ) : (
                      <BadgePercent className="w-6 h-6 mb-1" />
                    )}
                    <span className="text-[10px] font-black tracking-wide uppercase leading-tight">
                      {voucher._badge}
                    </span>

                    {/* Vết cắt tròn */}
                    <div className="absolute -top-2 -right-2 w-4 h-4 bg-white dark:bg-[#1e1a16] rounded-full border border-gray-200 dark:border-[rgba(240,234,224,0.16)] z-10" />
                    <div className="absolute -bottom-2 -right-2 w-4 h-4 bg-white dark:bg-[#1e1a16] rounded-full border border-gray-200 dark:border-[rgba(240,234,224,0.16)] z-10" />
                  </div>

                  {/* Right Content */}
                  <div className="flex-1 p-3.5 flex items-center justify-between gap-3 min-w-0">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-xs font-black text-gray-900 dark:text-[#ede6d8] bg-gray-100 dark:bg-[#1a1714] px-1.5 py-0.5 rounded">
                          {voucher.code}
                        </span>
                        {voucher._isStore ? (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                            Ưu đãi của Quán
                          </span>
                        ) : (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300">
                            Tài trợ FoodFast
                          </span>
                        )}
                      </div>
                      <p className="font-bold text-xs sm:text-sm text-gray-900 dark:text-[#ede6d8] line-clamp-1">
                        {voucher.title}
                      </p>
                      <p className="text-[11px] text-gray-500 dark:text-[#ede6d8]/65 line-clamp-1">
                        {voucher._condition}
                      </p>
                      <p className="text-[10px] text-gray-400 dark:text-[#ede6d8]/50">
                        {voucher._expiry}
                        {!voucher._eligible && (
                          <span className="text-red-500 dark:text-red-400 font-semibold ml-2">
                            (Mua thêm {(voucher._minOrder - currentTotal).toLocaleString('vi-VN')}đ)
                          </span>
                        )}
                      </p>
                    </div>

                    {/* Button Áp dụng */}
                    <button
                      type="button"
                      onClick={() => {
                        onSelectVoucher(voucher);
                        onClose();
                      }}
                      disabled={isSelected || !voucher._eligible}
                      className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all shrink-0 cursor-pointer ${
                        isSelected
                          ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-700/50 flex items-center gap-1'
                          : !voucher._eligible
                          ? 'bg-gray-100 dark:bg-[#1a1714] text-gray-400 dark:text-[#ede6d8]/35 cursor-not-allowed'
                          : 'bg-[#EE4D2D] hover:bg-[#d73211] text-white shadow-xs active:scale-95'
                      }`}
                    >
                      {isSelected ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                          <span>Đang dùng</span>
                        </>
                      ) : (
                        'Áp dụng'
                      )}
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {filteredVouchers.length > 0 && (
          <div className="px-4 py-2 border-t border-gray-100 dark:border-[rgba(240,234,224,0.12)] bg-gray-50/70 dark:bg-[#1a1714]">
            <Pagination
              currentPage={paginatedVouchers.page}
              totalPages={paginatedVouchers.totalPages}
              totalItems={paginatedVouchers.totalItems}
              pageSize={paginatedVouchers.pageSize}
              itemLabel="voucher"
              className="border-t-0 pt-1"
              onPageChange={(p) => setVoucherPage(p)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
