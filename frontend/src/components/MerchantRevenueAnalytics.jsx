import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Calendar,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  BarChart3,
  TrendingUp,
  RefreshCw,
  ShoppingBag,
  Coins,
  Filter
} from 'lucide-react';
import { orderApi } from '../api/client';
import Pagination, { paginateList } from './Pagination';

const formatVND = (amount) =>
  new Intl.NumberFormat('vi-VN').format(Math.round(Number(amount) || 0)) + ' đ';

const formatCompactVND = (amount) => {
  const num = Number(amount) || 0;
  if (num >= 1_000_000_000) return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')} tỷ`;
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')} tr`;
  if (num >= 1_000) return `${Math.round(num / 1_000)}k`;
  return String(Math.round(num));
};

const pad2 = (n) => String(n).padStart(2, '0');

const toVnYmd = (dateObj = new Date()) => {
  const shifted = new Date(dateObj.getTime() + 7 * 60 * 60 * 1000);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
};

const formatDisplayDate = (ymd) => {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return '---';
  const [y, m, d] = ymd.split('-');
  return `${d}/${m}/${y}`;
};

const shiftYearMonth = (year, month, delta) => {
  const idx = year * 12 + (month - 1) + delta;
  return {
    year: Math.floor(idx / 12),
    month: ((idx % 12) + 12) % 12 + 1
  };
};

const buildMonthGrid = (year, month) => {
  // Tuần bắt đầu từ Thứ 2 (T2=0 .. CN=6)
  const firstDayJs = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const leadingBlanks = (firstDayJs + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells = [];
  for (let i = 0; i < leadingBlanks; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      day: d,
      ymd: `${year}-${pad2(month)}-${pad2(d)}`
    });
  }
  return cells;
};

const WEEKDAY_HEADERS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

export default function MerchantRevenueAnalytics({ store, refreshTrigger = 0 }) {
  const todayYmd = useMemo(() => toVnYmd(new Date()), []);
  const currentYear = Number(todayYmd.slice(0, 4));
  const currentMonth = Number(todayYmd.slice(5, 7));

  const [groupBy, setGroupBy] = useState('day'); // 'day' | 'month' | 'year'
  const [startDate, setStartDate] = useState(() =>
    toVnYmd(new Date(Date.now() - 13 * 24 * 60 * 60 * 1000))
  );
  const [endDate, setEndDate] = useState(() => toVnYmd(new Date()));

  const [chartMetric, setChartMetric] = useState('netRevenue'); // 'netRevenue' | 'grossRevenue' | 'orderCount'
  const [hoveredBucket, setHoveredBucket] = useState(null);

  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // State cho Lịch chọn khoảng thời gian tương tác
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [viewBase, setViewBase] = useState(() =>
    shiftYearMonth(currentYear, currentMonth, -1)
  );
  const [draftStart, setDraftStart] = useState('');
  const [draftEnd, setDraftEnd] = useState('');
  const [hoverYmd, setHoverYmd] = useState('');
  const calendarRef = useRef(null);

  // Phân trang bảng chi tiết doanh thu
  const [tablePage, setTablePage] = useState(1);
  const [tableLimit, setTableLimit] = useState(7);

  const storeId = store?._id;

  const fetchRevenueStats = useCallback(
    async ({ silent = false } = {}) => {
      if (!storeId) return;
      if (!silent) setLoading(true);
      setErrorMsg('');
      try {
        const res = await orderApi.getRestaurantRevenueStats(storeId, {
          groupBy,
          startDate,
          endDate
        });
        if (res.data?.success && res.data?.data) {
          setStats(res.data.data);
        }
      } catch (err) {
        if (!silent) {
          setErrorMsg(
            err.response?.data?.message || err.message || 'Không thể tải thống kê doanh thu quán.'
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [storeId, groupBy, startDate, endDate]
  );

  useEffect(() => {
    fetchRevenueStats();
  }, [fetchRevenueStats]);

  useEffect(() => {
    if (refreshTrigger > 0) {
      fetchRevenueStats({ silent: true });
    }
  }, [refreshTrigger, fetchRevenueStats]);

  useEffect(() => {
    setTablePage(1);
  }, [groupBy, startDate, endDate]);

  // Đóng popover lịch khi click ra ngoài
  useEffect(() => {
    if (!calendarOpen) return;
    const handleOutside = (e) => {
      if (calendarRef.current && !calendarRef.current.contains(e.target)) {
        setCalendarOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [calendarOpen]);

  const openCalendarPopover = () => {
    setDraftStart(startDate);
    setDraftEnd(endDate);
    setHoverYmd('');
    const targetYm = endDate && /^\d{4}-\d{2}-\d{2}$/.test(endDate) ? endDate : todayYmd;
    const y = Number(targetYm.slice(0, 4));
    const m = Number(targetYm.slice(5, 7));
    setViewBase(shiftYearMonth(y, m, -1));
    setCalendarOpen((prev) => !prev);
  };

  const handleGroupByChange = (nextGroup) => {
    setGroupBy(nextGroup);
    if (nextGroup === 'day') {
      setStartDate(toVnYmd(new Date(Date.now() - 13 * 24 * 60 * 60 * 1000)));
      setEndDate(todayYmd);
    } else if (nextGroup === 'month') {
      setStartDate(`${currentYear}-01-01`);
      setEndDate(todayYmd);
    } else {
      setStartDate(`${Math.max(2023, currentYear - 2)}-01-01`);
      setEndDate(todayYmd);
    }
  };

  const applyQuickPreset = (presetId) => {
    const now = new Date();
    const todayStr = toVnYmd(now);
    let nextStart = todayStr;
    let nextEnd = todayStr;

    if (presetId === 'today') {
      nextStart = todayStr;
      nextEnd = todayStr;
      setGroupBy('day');
    } else if (presetId === '7d') {
      nextStart = toVnYmd(new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000));
      setGroupBy('day');
    } else if (presetId === '14d') {
      nextStart = toVnYmd(new Date(now.getTime() - 13 * 24 * 60 * 60 * 1000));
      setGroupBy('day');
    } else if (presetId === '30d') {
      nextStart = toVnYmd(new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000));
      setGroupBy('day');
    } else if (presetId === 'thisMonth') {
      nextStart = `${currentYear}-${pad2(currentMonth)}-01`;
      setGroupBy('day');
    } else if (presetId === 'lastMonth') {
      const prev = shiftYearMonth(currentYear, currentMonth, -1);
      const lastDay = new Date(Date.UTC(prev.year, prev.month, 0)).getUTCDate();
      nextStart = `${prev.year}-${pad2(prev.month)}-01`;
      nextEnd = `${prev.year}-${pad2(prev.month)}-${pad2(lastDay)}`;
      setGroupBy('day');
    } else if (presetId === 'thisYear') {
      nextStart = `${currentYear}-01-01`;
      setGroupBy('month');
    }

    setStartDate(nextStart);
    setEndDate(nextEnd);
    setDraftStart(nextStart);
    setDraftEnd(nextEnd);
    setCalendarOpen(false);
  };

  const handleCalendarDayClick = (ymd) => {
    if (ymd > todayYmd) return;
    if (!draftStart || (draftStart && draftEnd)) {
      setDraftStart(ymd);
      setDraftEnd('');
      setHoverYmd(ymd);
    } else {
      const s = ymd < draftStart ? ymd : draftStart;
      const e = ymd < draftStart ? draftStart : ymd;
      setDraftStart(s);
      setDraftEnd(e);
      setStartDate(s);
      setEndDate(e);
      setHoverYmd('');
      setCalendarOpen(false);
    }
  };

  const rightMonth = shiftYearMonth(viewBase.year, viewBase.month, 1);

  const previewRange = useMemo(() => {
    const anchor = draftStart;
    if (!anchor) return { s: startDate, e: endDate };
    if (draftEnd) return { s: anchor, e: draftEnd };
    const edge = hoverYmd && hoverYmd <= todayYmd ? hoverYmd : anchor;
    return edge < anchor ? { s: edge, e: anchor } : { s: anchor, e: edge };
  }, [draftStart, draftEnd, hoverYmd, startDate, endDate, todayYmd]);

  const series = useMemo(() => (Array.isArray(stats?.series) ? stats.series : []), [stats]);
  const periods = stats?.periods || {};
  const todayStats = periods.today || { netRevenue: 0, grossRevenue: 0, orderCount: 0 };
  const monthStats = periods.thisMonth || { netRevenue: 0, grossRevenue: 0, orderCount: 0 };
  const yearStats = periods.thisYear || { netRevenue: 0, grossRevenue: 0, orderCount: 0 };
  const selectedStats = periods.selectedRange || {
    netRevenue: 0,
    grossRevenue: 0,
    storeVoucherDiscount: 0,
    platformCommission: 0,
    withholdingTax: 0,
    orderCount: 0,
    pendingCount: 0,
    cancelledCount: 0,
    avgOrderNetRevenue: 0
  };

  const maxChartVal = useMemo(() => {
    const vals = series.map((item) => Number(item?.[chartMetric]) || 0);
    return Math.max(1, ...vals);
  }, [series, chartMetric]);

  // Bảng hiển thị mới nhất lên trên cho dễ theo dõi
  const reversedSeries = useMemo(() => [...series].reverse(), [series]);
  const pagedRows = useMemo(
    () => paginateList(reversedSeries, tablePage, tableLimit),
    [reversedSeries, tablePage, tableLimit]
  );

  const renderMonthCalendar = ({ year, month }) => {
    const cells = buildMonthGrid(year, month);
    return (
      <div className="w-[260px] space-y-2">
        <div className="text-center text-xs font-extrabold text-[#2b2721] dark:text-[#ede6d8]">
          Tháng {pad2(month)}/{year}
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-bold text-[#7d7165] dark:text-slate-400">
          {WEEKDAY_HEADERS.map((wd) => (
            <div key={wd} className="py-1">
              {wd}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1 text-center text-xs">
          {cells.map((cell, idx) => {
            if (!cell) return <div key={`empty-${idx}`} className="h-8" />;
            const isFuture = cell.ymd > todayYmd;
            const isEdge = cell.ymd === previewRange.s || cell.ymd === previewRange.e;
            const inBetween = cell.ymd > previewRange.s && cell.ymd < previewRange.e;
            const isToday = cell.ymd === todayYmd;

            return (
              <button
                key={cell.ymd}
                type="button"
                disabled={isFuture}
                onMouseEnter={() => {
                  if (draftStart && !draftEnd && !isFuture) setHoverYmd(cell.ymd);
                }}
                onClick={() => handleCalendarDayClick(cell.ymd)}
                className={`h-8 rounded-lg font-semibold transition-all relative ${
                  isFuture
                    ? 'opacity-25 cursor-not-allowed text-[#7d7165] dark:text-slate-600'
                    : isEdge
                      ? 'bg-orange-600 text-white font-extrabold shadow-sm cursor-pointer'
                      : inBetween
                        ? 'bg-orange-100 dark:bg-orange-500/25 text-orange-900 dark:text-orange-200 cursor-pointer'
                        : 'hover:bg-[#f2ece1] dark:hover:bg-[#302922] text-[#2b2721] dark:text-[#ede6d8] cursor-pointer'
                } ${isToday && !isEdge ? 'ring-1 ring-orange-500/60 font-bold' : ''}`}
              >
                {cell.day}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="bg-[#fffdfa] dark:bg-[#1e1b18] rounded-2xl p-5 border border-[rgba(154,106,62,0.22)] dark:border-[rgba(240,234,224,0.12)] space-y-5 shadow-xs transition-colors">
      {/* Header + Điều khiển Ngày / Tháng / Năm + Lịch khoảng thời gian */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 border-b border-[rgba(154,106,62,0.15)] dark:border-[rgba(240,234,224,0.12)] pb-4">
        <div>
          <h3 className="font-bold text-[#2b2721] dark:text-[#ede6d8] text-base flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-orange-600 dark:text-orange-400" />
            <span>Thống kê Doanh thu Quán (Theo Ngày / Tháng / Năm)</span>
          </h3>
          <p className="text-xs text-[#7d7165] dark:text-[#ede6d8]/65 mt-0.5">
            Số liệu tính 100% từ đơn hàng hoàn tất thực tế, tự động đồng bộ chiết khấu sàn &amp; thuế khấu trừ hộ.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Chọn chế độ Ngày / Tháng / Năm */}
          <div className="inline-flex p-1 rounded-xl bg-[#f2ece1] dark:bg-[#24201b] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)]">
            {[
              { id: 'day', label: 'Theo Ngày' },
              { id: 'month', label: 'Theo Tháng' },
              { id: 'year', label: 'Theo Năm' }
            ].map((mode) => (
              <button
                key={mode.id}
                type="button"
                onClick={() => handleGroupByChange(mode.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                  groupBy === mode.id
                    ? 'bg-orange-600 text-white shadow-sm'
                    : 'text-[#2b2721]/75 dark:text-[#ede6d8]/75 hover:text-[#2b2721] dark:hover:text-white'
                }`}
              >
                {mode.label}
              </button>
            ))}
          </div>

          {/* Bộ Lịch chọn khoảng thời gian trực quan + 2 input ngày */}
          <div className="relative flex flex-wrap items-center gap-1.5" ref={calendarRef}>
            <button
              type="button"
              onClick={openCalendarPopover}
              className="px-3.5 py-2 rounded-xl bg-[#fffdfa] dark:bg-[#24201b] hover:bg-[#f8f3ea] dark:hover:bg-[#302922] border border-orange-500/40 text-xs font-bold text-[#2b2721] dark:text-[#ede6d8] flex items-center gap-2 cursor-pointer transition-colors shadow-2xs"
            >
              <CalendarDays className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0" />
              <span>
                {formatDisplayDate(startDate)} → {formatDisplayDate(endDate)}
              </span>
            </button>

            <div className="hidden sm:flex items-center gap-1 text-xs">
              <input
                type="date"
                max={todayYmd}
                value={startDate}
                aria-label="Từ ngày"
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  setStartDate(val <= endDate ? val : endDate);
                  if (val > endDate) setEndDate(val);
                }}
                className="px-2.5 py-1.5 rounded-xl bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] text-xs text-[#2b2721] dark:text-[#ede6d8]"
              />
              <span className="text-[#7d7165] dark:text-[#ede6d8]/50">-</span>
              <input
                type="date"
                max={todayYmd}
                value={endDate}
                aria-label="Đến ngày"
                onChange={(e) => {
                  const val = e.target.value;
                  if (!val) return;
                  setEndDate(val >= startDate ? val : startDate);
                  if (val < startDate) setStartDate(val);
                }}
                className="px-2.5 py-1.5 rounded-xl bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] text-xs text-[#2b2721] dark:text-[#ede6d8]"
              />
            </div>

            <button
              type="button"
              onClick={() => fetchRevenueStats()}
              title="Làm mới số liệu doanh thu"
              className="p-2 rounded-xl bg-[#f2ece1] dark:bg-[#24201b] hover:bg-[#e7decb] dark:hover:bg-[#302922] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.14)] text-[#2b2721] dark:text-[#ede6d8] cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>

            {/* Popover Lịch 2 tháng + Chọn nhanh */}
            {calendarOpen && (
              <div className="absolute right-0 top-full mt-2 z-50 w-[min(94vw,720px)] rounded-3xl bg-[#fffdfa] dark:bg-[#1e1b18] border border-[rgba(43,39,33,0.2)] dark:border-[rgba(240,234,224,0.18)] shadow-2xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-col md:flex-row gap-4">
                  {/* Cột chọn nhanh */}
                  <div className="md:w-36 shrink-0 flex flex-row md:flex-col flex-wrap gap-1.5 border-b md:border-b-0 md:border-r border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] pb-3 md:pb-0 md:pr-3">
                    <p className="w-full text-[11px] font-bold uppercase tracking-wider text-[#7d7165] dark:text-[#ede6d8]/60 mb-0.5 flex items-center gap-1">
                      <Filter className="w-3 h-3" /> Chọn nhanh
                    </p>
                    {[
                      { id: 'today', label: 'Hôm nay' },
                      { id: '7d', label: '7 ngày qua' },
                      { id: '14d', label: '14 ngày qua' },
                      { id: '30d', label: '30 ngày qua' },
                      { id: 'thisMonth', label: 'Tháng này' },
                      { id: 'lastMonth', label: 'Tháng trước' },
                      { id: 'thisYear', label: 'Năm nay' }
                    ].map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => applyQuickPreset(preset.id)}
                        className="px-2.5 py-1.5 rounded-lg text-left text-xs font-semibold bg-[#f8f4ec] dark:bg-[#24201b] hover:bg-orange-600 dark:hover:bg-orange-600 text-[#2b2721] dark:text-[#ede6d8] hover:text-white cursor-pointer transition-colors"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  {/* Khu vực 2 lưới lịch tháng */}
                  <div className="flex-1 space-y-3">
                    <div className="flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => setViewBase((prev) => shiftYearMonth(prev.year, prev.month, -1))}
                        className="p-1.5 rounded-lg bg-[#f2ece1] dark:bg-[#2a241e] hover:bg-orange-600 hover:text-white text-[#2b2721] dark:text-[#ede6d8] cursor-pointer"
                        title="Tháng trước"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <span className="text-[11px] font-semibold text-[#7d7165] dark:text-[#ede6d8]/75">
                        {draftStart && !draftEnd
                          ? `Đã chọn bắt đầu: ${formatDisplayDate(draftStart)} — Bấm tiếp ngày kết thúc`
                          : `Khoảng đang chọn: ${formatDisplayDate(previewRange.s)} → ${formatDisplayDate(previewRange.e)}`}
                      </span>
                      <button
                        type="button"
                        onClick={() => setViewBase((prev) => shiftYearMonth(prev.year, prev.month, 1))}
                        className="p-1.5 rounded-lg bg-[#f2ece1] dark:bg-[#2a241e] hover:bg-orange-600 hover:text-white text-[#2b2721] dark:text-[#ede6d8] cursor-pointer"
                        title="Tháng sau"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </div>

                    <div className="flex flex-col md:flex-row items-center md:items-start justify-center gap-5">
                      {renderMonthCalendar(viewBase)}
                      <div className="hidden md:block">
                        {renderMonthCalendar(rightMonth)}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Hàng nút chọn nhanh ngoài lịch */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-bold text-[#7d7165] dark:text-[#ede6d8]/65 mr-1 flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
            Mốc nhanh:
          </span>
          {[
            { id: 'today', label: 'Hôm nay' },
            { id: '7d', label: '7 ngày' },
            { id: '30d', label: '30 ngày' },
            { id: 'thisMonth', label: 'Tháng này' },
            { id: 'lastMonth', label: 'Tháng trước' },
            { id: 'thisYear', label: 'Năm nay' }
          ].map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => applyQuickPreset(preset.id)}
              className="px-2.5 py-1 rounded-lg bg-[#f2ece1] dark:bg-[#24201b] hover:bg-orange-600 dark:hover:bg-orange-600 text-[#2b2721] dark:text-[#ede6d8] hover:text-white font-semibold text-[11px] cursor-pointer transition-colors"
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="inline-flex p-0.5 rounded-xl bg-[#f2ece1] dark:bg-[#24201b] border border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] text-[11px]">
          {[
            { id: 'netRevenue', label: 'Thực nhận ví' },
            { id: 'grossRevenue', label: 'Giá bán gốc' },
            { id: 'orderCount', label: 'Số đơn' }
          ].map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setChartMetric(m.id)}
              className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer transition-colors ${
                chartMetric === m.id
                  ? 'bg-[#fffdfa] dark:bg-[#1e1b18] text-orange-700 dark:text-orange-400 shadow-2xs'
                  : 'text-[#7d7165] dark:text-[#ede6d8]/70 hover:text-[#2b2721] dark:hover:text-white'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>

      {/* 4 Thẻ KPI: Hôm nay, Tháng này, Năm nay, Khoảng lịch đang chọn */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 rounded-2xl bg-[#fbf8f2] dark:bg-[#24201b] border border-[rgba(154,106,62,0.18)] dark:border-[rgba(240,234,224,0.12)] space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#7d7165] dark:text-[#ede6d8]/65">
            Doanh thu Hôm nay
          </p>
          <p className="text-xl font-black text-emerald-700 dark:text-emerald-400">
            {formatVND(todayStats.netRevenue)}
          </p>
          <p className="text-[11px] text-[#7d7165] dark:text-[#ede6d8]/65">
            Giá gốc: {formatVND(todayStats.grossRevenue)} • <strong>{todayStats.orderCount} đơn</strong>
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-[#fbf8f2] dark:bg-[#24201b] border border-[rgba(154,106,62,0.18)] dark:border-[rgba(240,234,224,0.12)] space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#7d7165] dark:text-[#ede6d8]/65">
            Doanh thu Tháng {pad2(currentMonth)}/{currentYear}
          </p>
          <p className="text-xl font-black text-sky-700 dark:text-sky-400">
            {formatVND(monthStats.netRevenue)}
          </p>
          <p className="text-[11px] text-[#7d7165] dark:text-[#ede6d8]/65">
            Giá gốc: {formatVND(monthStats.grossRevenue)} • <strong>{monthStats.orderCount} đơn</strong>
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-[#fbf8f2] dark:bg-[#24201b] border border-[rgba(154,106,62,0.18)] dark:border-[rgba(240,234,224,0.12)] space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#7d7165] dark:text-[#ede6d8]/65">
            Doanh thu Năm {currentYear}
          </p>
          <p className="text-xl font-black text-amber-700 dark:text-amber-400">
            {formatVND(yearStats.netRevenue)}
          </p>
          <p className="text-[11px] text-[#7d7165] dark:text-[#ede6d8]/65">
            Giá gốc: {formatVND(yearStats.grossRevenue)} • <strong>{yearStats.orderCount} đơn</strong>
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-gradient-to-br from-orange-50 to-amber-50/70 dark:from-orange-950/40 dark:to-amber-950/20 border border-orange-400/50 space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-orange-800 dark:text-orange-300 flex items-center gap-1">
            <TrendingUp className="w-3.5 h-3.5" />
            <span>Khoảng lịch đã chọn</span>
          </p>
          <p className="text-xl font-black text-orange-700 dark:text-orange-300">
            {formatVND(selectedStats.netRevenue)}
          </p>
          <p className="text-[11px] text-[#5c5044] dark:text-[#ede6d8]/75">
            {selectedStats.orderCount} đơn thành công • TB{' '}
            <strong>{formatVND(selectedStats.avgOrderNetRevenue)}/đơn</strong>
          </p>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/35 border border-rose-300 dark:border-rose-500/40 text-xs text-rose-800 dark:text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* Biểu đồ cột tương tác */}
      <div className="p-4 rounded-2xl bg-[#fbf8f2] dark:bg-[#161412] border border-[rgba(154,106,62,0.16)] dark:border-[rgba(240,234,224,0.1)] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-[#2b2721] dark:text-[#ede6d8] flex items-center gap-1.5">
            {chartMetric === 'orderCount' ? (
              <ShoppingBag className="w-4 h-4 text-orange-600 dark:text-orange-400" />
            ) : (
              <Coins className="w-4 h-4 text-orange-600 dark:text-orange-400" />
            )}
            <span>
              Biểu đồ {chartMetric === 'netRevenue' ? 'Doanh thu thực nhận' : chartMetric === 'grossRevenue' ? 'Doanh thu bán gốc' : 'Số đơn hoàn tất'}{' '}
              ({formatDisplayDate(startDate)} → {formatDisplayDate(endDate)})
            </span>
          </span>

          {hoveredBucket && (
            <span className="px-2.5 py-1 rounded-lg bg-[#fffdfa] dark:bg-[#24201b] border border-orange-500/40 text-[11px] font-semibold text-[#2b2721] dark:text-[#ede6d8]">
              <strong>{hoveredBucket.label}:</strong> {hoveredBucket.orderCount} đơn • Gốc{' '}
              {formatVND(hoveredBucket.grossRevenue)} • Thực nhận{' '}
              <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                {formatVND(hoveredBucket.netRevenue)}
              </span>
            </span>
          )}
        </div>

        {series.length === 0 ? (
          <div className="h-44 flex items-center justify-center text-xs text-[#7d7165] dark:text-[#ede6d8]/60">
            Chưa có dữ liệu đơn hàng trong khoảng thời gian đã chọn.
          </div>
        ) : (
          <div className="overflow-x-auto pb-1">
            <div className="min-w-[520px] h-52 flex items-end gap-1.5 pt-6 px-2 border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)]">
              {series.map((item) => {
                const rawVal = Number(item?.[chartMetric]) || 0;
                const pct = rawVal > 0 ? Math.max(6, Math.round((rawVal / maxChartVal) * 100)) : 2;
                const shortLabel =
                  groupBy === 'day'
                    ? item.label.slice(0, 5)
                    : groupBy === 'month'
                      ? item.key.slice(5) + '/' + item.key.slice(2, 4)
                      : item.key;

                return (
                  <div
                    key={item.key}
                    onMouseEnter={() => setHoveredBucket(item)}
                    onMouseLeave={() => setHoveredBucket(null)}
                    className="flex-1 min-w-[26px] max-w-[64px] h-full flex flex-col items-center justify-end group cursor-pointer"
                  >
                    <span className="text-[9px] font-bold text-[#7d7165] dark:text-[#ede6d8]/75 mb-1 opacity-85 group-hover:opacity-100 whitespace-nowrap">
                      {rawVal > 0
                        ? chartMetric === 'orderCount'
                          ? `${rawVal}`
                          : formatCompactVND(rawVal)
                        : ''}
                    </span>
                    <div
                      style={{ height: `${pct}%` }}
                      className={`w-full max-w-[34px] rounded-t-lg transition-all ${
                        rawVal > 0
                          ? chartMetric === 'netRevenue'
                            ? 'bg-gradient-to-t from-emerald-600 to-emerald-400 group-hover:from-orange-600 group-hover:to-amber-400'
                            : chartMetric === 'grossRevenue'
                              ? 'bg-gradient-to-t from-orange-600 to-amber-400 group-hover:brightness-110'
                              : 'bg-gradient-to-t from-sky-600 to-sky-400 group-hover:brightness-110'
                          : 'bg-[#e8e0d2] dark:bg-[#2a241e]'
                      }`}
                    />
                    <span className="text-[10px] font-semibold text-[#7d7165] dark:text-[#ede6d8]/65 mt-1.5 whitespace-nowrap">
                      {shortLabel}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Bảng chi tiết theo Ngày / Tháng / Năm */}
      <div className="space-y-3">
        <div className="rounded-2xl border border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-[#f2ece1] dark:bg-[#24201b] text-[#2b2721]/80 dark:text-[#ede6d8]/80 font-bold uppercase tracking-wider border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)]">
                <tr>
                  <th className="py-3 px-4">
                    {groupBy === 'day' ? 'Ngày' : groupBy === 'month' ? 'Tháng' : 'Năm'}
                  </th>
                  <th className="py-3 px-3 text-center">Đơn thành công</th>
                  <th className="py-3 px-3 text-right">Doanh thu bán gốc</th>
                  <th className="py-3 px-3 text-right">Voucher Quán</th>
                  <th className="py-3 px-3 text-right">Chiết khấu &amp; Thuế</th>
                  <th className="py-3 px-4 text-right">Thực nhận về Ví</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(43,39,33,0.08)] dark:divide-[rgba(240,234,224,0.08)] bg-[#fffdfa] dark:bg-[#1a1714]">
                {pagedRows.items.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-[#7d7165] dark:text-[#ede6d8]/60">
                      Không có bản ghi doanh thu trong khoảng thời gian đã chọn.
                    </td>
                  </tr>
                ) : (
                  pagedRows.items.map((row) => (
                    <tr
                      key={row.key}
                      className="hover:bg-[#f8f4ec] dark:hover:bg-[#24201b] transition-colors"
                    >
                      <td className="py-3 px-4 font-bold text-[#2b2721] dark:text-[#ede6d8] whitespace-nowrap">
                        {row.label}
                      </td>
                      <td className="py-3 px-3 text-center font-semibold text-[#2b2721] dark:text-[#ede6d8]">
                        {row.orderCount}
                      </td>
                      <td className="py-3 px-3 text-right text-[#2b2721] dark:text-[#ede6d8]">
                        {formatVND(row.grossRevenue)}
                      </td>
                      <td className="py-3 px-3 text-right text-amber-700 dark:text-amber-400">
                        {row.storeVoucherDiscount > 0 ? `-${formatVND(row.storeVoucherDiscount)}` : '0 đ'}
                      </td>
                      <td className="py-3 px-3 text-right text-rose-600 dark:text-rose-400">
                        {row.platformCommission + row.withholdingTax > 0
                          ? `-${formatVND(row.platformCommission + row.withholdingTax)}`
                          : '0 đ'}
                      </td>
                      <td className="py-3 px-4 text-right font-black text-emerald-700 dark:text-emerald-400">
                        {formatVND(row.netRevenue)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {series.length > 0 && (
                <tfoot className="bg-[#f8f4ec] dark:bg-[#24201b] border-t border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.14)] font-extrabold text-[#2b2721] dark:text-[#ede6d8]">
                  <tr>
                    <td className="py-3 px-4">Tổng khoảng đã chọn</td>
                    <td className="py-3 px-3 text-center">{selectedStats.orderCount}</td>
                    <td className="py-3 px-3 text-right">{formatVND(selectedStats.grossRevenue)}</td>
                    <td className="py-3 px-3 text-right text-amber-700 dark:text-amber-400">
                      -{formatVND(selectedStats.storeVoucherDiscount)}
                    </td>
                    <td className="py-3 px-3 text-right text-rose-600 dark:text-rose-400">
                      -{formatVND((selectedStats.platformCommission || 0) + (selectedStats.withholdingTax || 0))}
                    </td>
                    <td className="py-3 px-4 text-right text-emerald-700 dark:text-emerald-400">
                      {formatVND(selectedStats.netRevenue)}
                    </td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>

        <Pagination
          currentPage={pagedRows.page}
          totalPages={pagedRows.totalPages}
          totalItems={pagedRows.totalItems}
          pageSize={pagedRows.pageSize}
          pageSizeOptions={[7, 15, 31]}
          onPageSizeChange={(lim) => {
            setTableLimit(lim);
            setTablePage(1);
          }}
          itemLabel={groupBy === 'day' ? 'ngày' : groupBy === 'month' ? 'tháng' : 'năm'}
          onPageChange={(p) => setTablePage(p)}
        />
      </div>
    </div>
  );
}
