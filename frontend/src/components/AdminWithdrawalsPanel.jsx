import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Wallet,
  Search,
  Filter,
  Trash2,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  Eye,
  X,
  Copy,
  Check,
  Calendar,
  Landmark,
  Phone,
  Mail,
  User,
  Store,
  AlertTriangle,
  RotateCcw,
  ArrowUpDown
} from 'lucide-react';
import { adminApi } from '../api/client';
import { publishRealtimeSignal } from '../utils/realtimeSync';
import Pagination from './Pagination';

const formatVND = (amount) =>
  new Intl.NumberFormat('vi-VN').format(Math.round(Number(amount) || 0)) + ' đ';

const toVnDateString = (dateObj = new Date()) => {
  const shifted = new Date(dateObj.getTime() + 7 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export default function AdminWithdrawalsPanel({
  stores = [],
  showNotif,
  refreshTrigger = 0,
  onSummaryChange
}) {
  const [withdrawals, setWithdrawals] = useState([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [summary, setSummary] = useState({
    totalCount: 0,
    totalAmount: 0,
    pendingCount: 0,
    pendingAmount: 0,
    successCount: 0,
    successAmount: 0,
    rejectedCount: 0,
    rejectedAmount: 0
  });

  // Bộ lọc đa chiều
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [restaurantFilter, setRestaurantFilter] = useState('ALL');
  const [searchText, setSearchText] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [minAmount, setMinAmount] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [sortValue, setSortValue] = useState('requestedAt:desc');

  // Chọn nhiều để xóa hàng loạt
  const [selectedIds, setSelectedIds] = useState([]);
  const [copiedId, setCopiedId] = useState('');
  const [actionBusyId, setActionBusyId] = useState('');

  // Modals: Chi tiết, Từ chối, Xác nhận xóa (đơn hoặc hàng loạt)
  const [detailItem, setDetailItem] = useState(null);
  const [rejectTarget, setRejectTarget] = useState(null);
  const [rejectNote, setRejectNote] = useState('');
  const [approveTarget, setApproveTarget] = useState(null);
  const [approveNote, setApproveNote] = useState('');
  const [deleteDialog, setDeleteDialog] = useState(null); // { mode: 'single' | 'bulk', items: [], refundIfPending: true, adminNote: '' }

  const showNotifRef = useRef(showNotif);
  const onSummaryChangeRef = useRef(onSummaryChange);
  useEffect(() => {
    showNotifRef.current = showNotif;
    onSummaryChangeRef.current = onSummaryChange;
  }, [showNotif, onSummaryChange]);

  const fetchWithdrawals = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) setLoading(true);
      try {
        const [sortBy, sortOrder] = sortValue.split(':');
        const res = await adminApi.getWithdrawals({
          status: statusFilter,
          restaurantId: restaurantFilter !== 'ALL' ? restaurantFilter : undefined,
          search: appliedSearch || undefined,
          fromDate: fromDate || undefined,
          toDate: toDate || undefined,
          minAmount: minAmount !== '' ? minAmount : undefined,
          maxAmount: maxAmount !== '' ? maxAmount : undefined,
          sortBy,
          sortOrder,
          page,
          limit
        });
        if (res.data?.success) {
          const rows = Array.isArray(res.data.data) ? res.data.data : [];
          setWithdrawals(rows);
          setTotal(Number(res.data.total) || 0);
          if (res.data.summary) {
            setSummary(res.data.summary);
            if (typeof onSummaryChangeRef.current === 'function') {
              onSummaryChangeRef.current(res.data.summary);
            }
          }
          setSelectedIds((prev) =>
            prev.filter((id) => rows.some((row) => String(row._id) === String(id)))
          );
        }
      } catch (err) {
        if (!silent && typeof showNotifRef.current === 'function') {
          showNotifRef.current('error', err.response?.data?.message || err.message || 'Lỗi tải danh sách yêu cầu rút tiền');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [
      statusFilter,
      restaurantFilter,
      appliedSearch,
      fromDate,
      toDate,
      minAmount,
      maxAmount,
      sortValue,
      page,
      limit
    ]
  );

  useEffect(() => {
    fetchWithdrawals();
  }, [fetchWithdrawals]);

  useEffect(() => {
    if (refreshTrigger > 0) {
      fetchWithdrawals({ silent: true });
    }
  }, [refreshTrigger, fetchWithdrawals]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    setPage(1);
    setAppliedSearch(searchText.trim());
  };

  const applyQuickDatePreset = (preset) => {
    const now = new Date();
    const todayStr = toVnDateString(now);
    setPage(1);
    if (preset === 'today') {
      setFromDate(todayStr);
      setToDate(todayStr);
    } else if (preset === '7d') {
      setFromDate(toVnDateString(new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000)));
      setToDate(todayStr);
    } else if (preset === '30d') {
      setFromDate(toVnDateString(new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000)));
      setToDate(todayStr);
    } else if (preset === 'month') {
      const shifted = new Date(now.getTime() + 7 * 60 * 60 * 1000);
      const y = shifted.getUTCFullYear();
      const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
      setFromDate(`${y}-${m}-01`);
      setToDate(todayStr);
    } else {
      setFromDate('');
      setToDate('');
    }
  };

  const resetAllFilters = () => {
    setStatusFilter('ALL');
    setRestaurantFilter('ALL');
    setSearchText('');
    setAppliedSearch('');
    setFromDate('');
    setToDate('');
    setMinAmount('');
    setMaxAmount('');
    setSortValue('requestedAt:desc');
    setPage(1);
  };

  const hasActiveFilters =
    statusFilter !== 'ALL' ||
    restaurantFilter !== 'ALL' ||
    Boolean(appliedSearch) ||
    Boolean(fromDate) ||
    Boolean(toDate) ||
    minAmount !== '' ||
    maxAmount !== '';

  const toggleSelectOne = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const allVisibleSelected =
    withdrawals.length > 0 && withdrawals.every((item) => selectedIds.includes(String(item._id)));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(withdrawals.map((item) => String(item._id)));
    }
  };

  const handleCopyText = (val, tag) => {
    if (!val) return;
    navigator.clipboard?.writeText(String(val));
    setCopiedId(tag);
    setTimeout(() => setCopiedId(''), 1500);
  };

  const handleConfirmApprove = async () => {
    if (!approveTarget) return;
    setActionBusyId(approveTarget._id);
    try {
      const res = await adminApi.updateWithdrawalStatus(approveTarget._id, {
        status: 'SUCCESS',
        adminNote: approveNote.trim()
      });
      showNotif?.('success', res.data?.message || 'Đã xác nhận chuyển tiền thành công!');
      setApproveTarget(null);
      setApproveNote('');
      await fetchWithdrawals({ silent: true });
      publishRealtimeSignal('restaurant', { type: 'withdrawal.updated', id: approveTarget._id });
    } catch (err) {
      showNotif?.('error', err.response?.data?.message || err.message || 'Lỗi xác nhận chuyển tiền');
    } finally {
      setActionBusyId('');
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectTarget) return;
    setActionBusyId(rejectTarget._id);
    try {
      const res = await adminApi.updateWithdrawalStatus(rejectTarget._id, {
        status: 'REJECTED',
        adminNote: rejectNote.trim() || 'Không đạt điều kiện đối soát chuyển khoản'
      });
      showNotif?.('success', res.data?.message || 'Đã từ chối và hoàn tiền về ví quán!');
      setRejectTarget(null);
      setRejectNote('');
      await fetchWithdrawals({ silent: true });
      publishRealtimeSignal('restaurant', { type: 'withdrawal.updated', id: rejectTarget._id });
    } catch (err) {
      showNotif?.('error', err.response?.data?.message || err.message || 'Lỗi từ chối yêu cầu');
    } finally {
      setActionBusyId('');
    }
  };

  const openSingleDeleteDialog = (item) => {
    setDeleteDialog({
      mode: 'single',
      items: [item],
      refundIfPending: item.status === 'PENDING',
      adminNote: ''
    });
  };

  const openBulkDeleteDialog = () => {
    const chosen = withdrawals.filter((row) => selectedIds.includes(String(row._id)));
    if (chosen.length === 0) return;
    setDeleteDialog({
      mode: 'bulk',
      items: chosen,
      refundIfPending: chosen.some((row) => row.status === 'PENDING'),
      adminNote: ''
    });
  };

  const handleConfirmDelete = async () => {
    if (!deleteDialog || deleteDialog.items.length === 0) return;
    setActionBusyId('__delete__');
    try {
      if (deleteDialog.mode === 'single') {
        const target = deleteDialog.items[0];
        const res = await adminApi.deleteWithdrawal(target._id, {
          refundIfPending: deleteDialog.refundIfPending
        });
        showNotif?.('success', res.data?.message || `Đã xóa yêu cầu [${target.code}]`);
      } else {
        const res = await adminApi.bulkDeleteWithdrawals({
          ids: deleteDialog.items.map((i) => i._id),
          refundIfPending: deleteDialog.refundIfPending,
          adminNote: deleteDialog.adminNote
        });
        showNotif?.('success', res.data?.message || `Đã xóa ${deleteDialog.items.length} yêu cầu rút tiền`);
        setSelectedIds([]);
      }
      setDeleteDialog(null);
      await fetchWithdrawals({ silent: true });
      publishRealtimeSignal('restaurant', { type: 'withdrawal.deleted' });
    } catch (err) {
      showNotif?.('error', err.response?.data?.message || err.message || 'Lỗi xóa yêu cầu rút tiền');
    } finally {
      setActionBusyId('');
    }
  };

  const renderStatusBadge = (st) => {
    if (st === 'SUCCESS') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/40">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          Đã chuyển tiền
        </span>
      );
    }
    if (st === 'REJECTED') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-100 dark:bg-rose-500/20 text-rose-800 dark:text-rose-300 border border-rose-300 dark:border-rose-500/40">
          <XCircle className="w-3.5 h-3.5 shrink-0" />
          Đã từ chối / Hoàn tiền
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 dark:bg-amber-500/20 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-500/40">
        <Clock className="w-3.5 h-3.5 shrink-0" />
        Chờ xử lý
      </span>
    );
  };

  const pendingInDelete = (deleteDialog?.items || []).filter((i) => i.status === 'PENDING');
  const pendingRefundSum = pendingInDelete.reduce((s, i) => s + (Number(i.amount) || 0), 0);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#2b2721] dark:text-[#ede6d8] flex items-center gap-2">
            <Wallet className="w-5 h-5 text-orange-600 dark:text-orange-400" />
            <span>Quản lý Yêu cầu Rút tiền Chủ cửa hàng</span>
          </h2>
          <p className="text-xs text-[#2b2721]/65 dark:text-[#ede6d8]/65 mt-0.5">
            Theo dõi mọi lệnh rút tiền gửi từ Chủ quán, đối soát tài khoản ngân hàng thụ hưởng, xác nhận chi tiền hoặc xóa/dọn lịch sử.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {selectedIds.length > 0 && (
            <button
              type="button"
              onClick={openBulkDeleteDialog}
              className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-1.5 shadow-sm cursor-pointer transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Xóa đã chọn ({selectedIds.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => fetchWithdrawals()}
            className="px-4 py-2 rounded-xl bg-[#fffdfa] dark:bg-[#24201b] hover:bg-[#f2ece1] dark:hover:bg-[#302922] border border-[rgba(43,39,33,0.16)] dark:border-[rgba(240,234,224,0.16)] text-xs font-bold text-[#2b2721] dark:text-[#ede6d8] flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Làm mới</span>
          </button>
        </div>
      </div>

      {/* 4 Thẻ thống kê tổng quan */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => {
            setStatusFilter('ALL');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
            statusFilter === 'ALL'
              ? 'bg-[#fffdfa] dark:bg-[#24201b] border-orange-500/60 shadow-sm ring-1 ring-orange-500/20'
              : 'bg-[#fffdfa]/90 dark:bg-[#1e1b18] border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] hover:border-orange-500/40'
          }`}
        >
          <p className="text-[11px] font-bold uppercase tracking-wider text-[#2b2721]/60 dark:text-[#ede6d8]/60">
            Tất cả yêu cầu
          </p>
          <p className="text-xl font-black text-[#2b2721] dark:text-[#ede6d8] mt-1">
            {summary.totalCount} lệnh
          </p>
          <p className="text-xs font-semibold text-orange-700 dark:text-orange-400 mt-0.5">
            {formatVND(summary.totalAmount)}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('PENDING');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
            statusFilter === 'PENDING'
              ? 'bg-amber-50/90 dark:bg-amber-950/35 border-amber-500 shadow-sm ring-1 ring-amber-500/25'
              : 'bg-[#fffdfa]/90 dark:bg-[#1e1b18] border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] hover:border-amber-500/50'
          }`}
        >
          <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800 dark:text-amber-300 flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" /> Chờ xử lý
          </p>
          <p className="text-xl font-black text-[#2b2721] dark:text-[#ede6d8] mt-1">
            {summary.pendingCount} lệnh
          </p>
          <p className="text-xs font-semibold text-amber-700 dark:text-amber-400 mt-0.5">
            {formatVND(summary.pendingAmount)}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('SUCCESS');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
            statusFilter === 'SUCCESS'
              ? 'bg-emerald-50/90 dark:bg-emerald-950/35 border-emerald-500 shadow-sm ring-1 ring-emerald-500/25'
              : 'bg-[#fffdfa]/90 dark:bg-[#1e1b18] border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] hover:border-emerald-500/50'
          }`}
        >
          <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800 dark:text-emerald-300 flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Đã chuyển tiền
          </p>
          <p className="text-xl font-black text-[#2b2721] dark:text-[#ede6d8] mt-1">
            {summary.successCount} lệnh
          </p>
          <p className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
            {formatVND(summary.successAmount)}
          </p>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter('REJECTED');
            setPage(1);
          }}
          className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
            statusFilter === 'REJECTED'
              ? 'bg-rose-50/90 dark:bg-rose-950/35 border-rose-500 shadow-sm ring-1 ring-rose-500/25'
              : 'bg-[#fffdfa]/90 dark:bg-[#1e1b18] border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] hover:border-rose-500/50'
          }`}
        >
          <p className="text-[11px] font-bold uppercase tracking-wider text-rose-800 dark:text-rose-300 flex items-center gap-1">
            <XCircle className="w-3.5 h-3.5" /> Đã từ chối
          </p>
          <p className="text-xl font-black text-[#2b2721] dark:text-[#ede6d8] mt-1">
            {summary.rejectedCount} lệnh
          </p>
          <p className="text-xs font-semibold text-rose-700 dark:text-rose-400 mt-0.5">
            {formatVND(summary.rejectedAmount)}
          </p>
        </button>
      </div>

      {/* Bộ lọc đa chiều */}
      <div className="p-4 rounded-2xl bg-[#fffdfa]/95 dark:bg-[#1e1b18] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row gap-2.5">
          <form onSubmit={handleSearchSubmit} className="flex-1 flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#2b2721]/45 dark:text-[#ede6d8]/45" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Tìm mã WD, tên quán, tên/email/SĐT chủ quán, số tài khoản, ngân hàng..."
                className="w-full pl-10 pr-4 py-2 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-xs text-[#2b2721] dark:text-[#ede6d8] placeholder:text-[#2b2721]/45 dark:placeholder:text-[#ede6d8]/45 focus:outline-none focus:border-orange-500"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white text-xs font-bold cursor-pointer shrink-0 transition-colors"
            >
              Tìm kiếm
            </button>
          </form>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-xs text-[#2b2721] dark:text-[#ede6d8] focus:outline-none"
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="PENDING">Chờ xử lý (PENDING)</option>
              <option value="SUCCESS">Đã chuyển tiền (SUCCESS)</option>
              <option value="REJECTED">Đã từ chối (REJECTED)</option>
            </select>

            <select
              value={restaurantFilter}
              onChange={(e) => {
                setRestaurantFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-xs text-[#2b2721] dark:text-[#ede6d8] focus:outline-none max-w-[200px]"
            >
              <option value="ALL">Tất cả cửa hàng</option>
              {(stores || []).map((st) => (
                <option key={st._id} value={st._id}>
                  {st.name}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-1.5">
              <ArrowUpDown className="w-3.5 h-3.5 text-[#2b2721]/50 dark:text-[#ede6d8]/50 hidden sm:block" />
              <select
                value={sortValue}
                onChange={(e) => {
                  setSortValue(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-xs text-[#2b2721] dark:text-[#ede6d8] focus:outline-none"
              >
                <option value="requestedAt:desc">Mới gửi nhất</option>
                <option value="requestedAt:asc">Cũ nhất</option>
                <option value="amount:desc">Số tiền cao → thấp</option>
                <option value="amount:asc">Số tiền thấp → cao</option>
                <option value="storeName:asc">Tên quán A → Z</option>
              </select>
            </div>
          </div>
        </div>

        {/* Hàng lọc ngày + khoảng tiền + preset */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.1)] text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 font-bold text-[#2b2721]/75 dark:text-[#ede6d8]/75">
              <Calendar className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
              Khoảng ngày:
            </span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => {
                setFromDate(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-lg text-xs text-[#2b2721] dark:text-[#ede6d8]"
            />
            <span className="text-[#2b2721]/50 dark:text-[#ede6d8]/50">→</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => {
                setToDate(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-lg text-xs text-[#2b2721] dark:text-[#ede6d8]"
            />

            <div className="flex flex-wrap items-center gap-1">
              {[
                { id: 'today', label: 'Hôm nay' },
                { id: '7d', label: '7 ngày' },
                { id: '30d', label: '30 ngày' },
                { id: 'month', label: 'Tháng này' }
              ].map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => applyQuickDatePreset(p.id)}
                  className="px-2.5 py-1 rounded-lg bg-[#f2ece1] dark:bg-[#2a241e] hover:bg-orange-600 dark:hover:bg-orange-600 text-[#2b2721] dark:text-[#ede6d8] hover:text-white text-[11px] font-semibold cursor-pointer transition-colors"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 font-bold text-[#2b2721]/75 dark:text-[#ede6d8]/75">
              <Filter className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400" />
              Số tiền:
            </span>
            <input
              type="number"
              min="0"
              step="50000"
              value={minAmount}
              onChange={(e) => {
                setMinAmount(e.target.value);
                setPage(1);
              }}
              placeholder="Từ (đ)"
              className="w-28 px-2.5 py-1.5 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-lg text-xs text-[#2b2721] dark:text-[#ede6d8]"
            />
            <span className="text-[#2b2721]/50 dark:text-[#ede6d8]/50">-</span>
            <input
              type="number"
              min="0"
              step="50000"
              value={maxAmount}
              onChange={(e) => {
                setMaxAmount(e.target.value);
                setPage(1);
              }}
              placeholder="Đến (đ)"
              className="w-28 px-2.5 py-1.5 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-lg text-xs text-[#2b2721] dark:text-[#ede6d8]"
            />

            {hasActiveFilters && (
              <button
                type="button"
                onClick={resetAllFilters}
                className="px-3 py-1.5 rounded-lg bg-rose-50 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-300 dark:border-rose-500/40 text-[11px] font-bold flex items-center gap-1 cursor-pointer hover:bg-rose-600 hover:text-white transition-colors"
              >
                <RotateCcw className="w-3 h-3" />
                Xóa lọc
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Bảng danh sách yêu cầu rút tiền */}
      <div className="rounded-2xl bg-[#fffdfa]/95 dark:bg-[#1e1b18] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] overflow-hidden shadow-md">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#f2ece1] dark:bg-[#24201b] border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] text-[#2b2721]/80 dark:text-[#ede6d8]/80 font-bold uppercase tracking-wider">
              <tr>
                <th className="py-3.5 px-3 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAll}
                    aria-label="Chọn tất cả yêu cầu trong trang"
                    className="w-4 h-4 rounded accent-orange-600 cursor-pointer"
                  />
                </th>
                <th className="py-3.5 px-3">Mã &amp; Thời gian</th>
                <th className="py-3.5 px-3">Quán &amp; Chủ cửa hàng</th>
                <th className="py-3.5 px-3">Ngân hàng thụ hưởng</th>
                <th className="py-3.5 px-3 text-right">Số tiền rút</th>
                <th className="py-3.5 px-3">Trạng thái</th>
                <th className="py-3.5 px-3 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(43,39,33,0.08)] dark:divide-[rgba(240,234,224,0.08)]">
              {loading && withdrawals.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-[#2b2721]/65 dark:text-[#ede6d8]/65">
                    <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-orange-500" />
                    Đang tải danh sách yêu cầu rút tiền...
                  </td>
                </tr>
              ) : withdrawals.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-[#2b2721]/65 dark:text-[#ede6d8]/65">
                    <Wallet className="w-7 h-7 mx-auto mb-2 opacity-45" />
                    <p className="font-semibold text-[#2b2721] dark:text-[#ede6d8]">
                      Chưa có yêu cầu rút tiền nào phù hợp bộ lọc.
                    </p>
                    <p className="text-[11px] opacity-75 mt-0.5">
                      Khi chủ cửa hàng tạo lệnh rút tiền từ Ví đối tác, thông tin sẽ tự động hiển thị tại đây.
                    </p>
                  </td>
                </tr>
              ) : (
                withdrawals.map((wd) => {
                  const isChecked = selectedIds.includes(String(wd._id));
                  const isBusy = actionBusyId === wd._id;
                  const bank = wd.bankInfo || {};
                  return (
                    <tr
                      key={wd._id}
                      className={`transition-colors ${
                        isChecked
                          ? 'bg-orange-50/70 dark:bg-orange-950/20'
                          : 'hover:bg-[#f2ece1]/55 dark:hover:bg-[#2d261e]/45'
                      }`}
                    >
                      <td className="py-3.5 px-3 text-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelectOne(String(wd._id))}
                          aria-label={`Chọn yêu cầu ${wd.code}`}
                          className="w-4 h-4 rounded accent-orange-600 cursor-pointer"
                        />
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div className="font-mono font-bold text-[#2b2721] dark:text-[#ede6d8]">
                          {wd.code}
                        </div>
                        <div className="text-[11px] text-[#2b2721]/65 dark:text-[#ede6d8]/65 mt-0.5">
                          {wd.requestedAt ? new Date(wd.requestedAt).toLocaleString('vi-VN') : '---'}
                        </div>
                      </td>

                      <td className="py-3.5 px-3 min-w-[200px]">
                        <div className="font-bold text-[#2b2721] dark:text-[#ede6d8] flex items-center gap-1.5">
                          <Store className="w-3.5 h-3.5 text-orange-600 dark:text-orange-400 shrink-0" />
                          <span className="truncate max-w-[200px]">{wd.storeName || 'Quán đối tác'}</span>
                        </div>
                        <div className="text-[11px] text-[#2b2721]/75 dark:text-[#ede6d8]/75 flex items-center gap-1.5 mt-0.5">
                          <User className="w-3 h-3 shrink-0 opacity-70" />
                          <span>{wd.requesterName || 'Chủ cửa hàng'}</span>
                        </div>
                        <div className="text-[11px] text-[#2b2721]/60 dark:text-[#ede6d8]/60 flex flex-wrap gap-x-2 mt-0.5">
                          {wd.requesterPhone && (
                            <span className="inline-flex items-center gap-1 font-mono">
                              <Phone className="w-3 h-3" /> {wd.requesterPhone}
                            </span>
                          )}
                          {wd.requesterEmail && (
                            <span className="inline-flex items-center gap-1 truncate max-w-[180px]">
                              <Mail className="w-3 h-3" /> {wd.requesterEmail}
                            </span>
                          )}
                        </div>
                        {wd.note && (
                          <p className="text-[10px] italic text-amber-800 dark:text-amber-300 mt-1 line-clamp-1">
                            Ghi chú quán: {wd.note}
                          </p>
                        )}
                      </td>

                      <td className="py-3.5 px-3 min-w-[210px]">
                        <div className="font-bold text-[#2b2721] dark:text-[#ede6d8] flex items-center gap-1.5">
                          <Landmark className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
                          <span>
                            {bank.bankCode ? `[${bank.bankCode}] ` : ''}
                            {bank.bankName || 'Chưa cập nhật'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 mt-0.5 font-mono text-[11px] text-[#2b2721]/85 dark:text-[#ede6d8]/85">
                          <span>STK: <strong>{bank.accountNumber || '---'}</strong></span>
                          {bank.accountNumber && (
                            <button
                              type="button"
                              onClick={() => handleCopyText(bank.accountNumber, wd._id)}
                              title="Sao chép số tài khoản"
                              className="p-1 rounded bg-[#f2ece1] dark:bg-[#2a241e] hover:bg-orange-500 hover:text-white transition-colors cursor-pointer"
                            >
                              {copiedId === wd._id ? (
                                <Check className="w-3 h-3 text-emerald-500" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          )}
                        </div>
                        <div className="text-[11px] text-[#2b2721]/65 dark:text-[#ede6d8]/65 mt-0.5">
                          Chủ TK: <span className="uppercase font-semibold">{bank.accountHolder || '---'}</span>
                          {bank.branch ? ` • CN: ${bank.branch}` : ''}
                        </div>
                      </td>

                      <td className="py-3.5 px-3 text-right whitespace-nowrap">
                        <span className="text-sm font-black text-emerald-700 dark:text-emerald-400">
                          {formatVND(wd.amount)}
                        </span>
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div>{renderStatusBadge(wd.status)}</div>
                        {wd.processedBy && (
                          <div className="text-[10px] text-[#2b2721]/60 dark:text-[#ede6d8]/60 mt-1">
                            Xử lý: {wd.processedBy}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDetailItem(wd)}
                            title="Xem chi tiết yêu cầu"
                            className="p-2 rounded-xl bg-[#f2ece1] dark:bg-[#2a241e] hover:bg-[#e7decb] dark:hover:bg-[#352d25] text-[#2b2721] dark:text-[#ede6d8] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.14)] cursor-pointer transition-colors"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          {wd.status === 'PENDING' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setApproveTarget(wd);
                                  setApproveNote('');
                                }}
                                title="Xác nhận đã chuyển khoản"
                                className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-[11px] flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Đã chuyển</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setRejectTarget(wd);
                                  setRejectNote('');
                                }}
                                title="Từ chối và hoàn tiền về ví quán"
                                className="px-2.5 py-1.5 rounded-xl bg-amber-100 dark:bg-amber-500/20 hover:bg-amber-500 text-amber-900 dark:text-amber-300 hover:text-white border border-amber-300 dark:border-amber-500/40 font-bold text-[11px] flex items-center gap-1 cursor-pointer disabled:opacity-50 transition-colors"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>Từ chối</span>
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openSingleDeleteDialog(wd)}
                            title="Xóa yêu cầu rút tiền"
                            className="p-2 rounded-xl bg-rose-50 dark:bg-rose-500/15 hover:bg-rose-600 text-rose-700 dark:text-rose-300 hover:text-white border border-rose-200 dark:border-rose-500/35 cursor-pointer disabled:opacity-50 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Phân trang */}
      <Pagination
        currentPage={page}
        totalPages={Math.max(1, Math.ceil(total / limit))}
        totalItems={total}
        pageSize={limit}
        pageSizeOptions={[10, 20, 50]}
        onPageSizeChange={(lim) => {
          setLimit(lim);
          setPage(1);
        }}
        itemLabel="yêu cầu rút tiền"
        onPageChange={(p) => setPage(p)}
      />

      {/* Modal 1: Chi tiết yêu cầu rút tiền */}
      {detailItem && (
        <div className="fixed inset-0 z-[9998] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#fffdfa] dark:bg-[#1e1b18] border border-[rgba(43,39,33,0.16)] dark:border-[rgba(240,234,224,0.16)] rounded-3xl max-w-lg w-full p-6 space-y-4 shadow-2xl text-[#2b2721] dark:text-[#ede6d8]">
            <div className="flex items-center justify-between border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] pb-3">
              <div>
                <h3 className="font-bold text-base">Chi tiết Yêu cầu Rút tiền</h3>
                <p className="text-xs font-mono text-orange-600 dark:text-orange-400">{detailItem.code}</p>
              </div>
              <button
                type="button"
                onClick={() => setDetailItem(null)}
                className="p-1.5 rounded-xl hover:bg-[#f2ece1] dark:hover:bg-[#2a241e] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 rounded-2xl bg-[#fbf8f2] dark:bg-[#161412] border border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] flex items-center justify-between">
              <div>
                <p className="text-[11px] opacity-65">Số tiền yêu cầu rút</p>
                <p className="text-2xl font-black text-emerald-700 dark:text-emerald-400">
                  {formatVND(detailItem.amount)}
                </p>
              </div>
              {renderStatusBadge(detailItem.status)}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3.5 rounded-2xl bg-[#f8f4ec] dark:bg-[#24201b] space-y-1">
                <p className="font-bold text-[11px] uppercase opacity-65">Thông tin Quán &amp; Chủ quán</p>
                <p className="font-bold">{detailItem.storeName || '---'}</p>
                <p>Chủ quán: <strong>{detailItem.requesterName || '---'}</strong></p>
                <p>Email: {detailItem.requesterEmail || '---'}</p>
                <p>SĐT: <span className="font-mono">{detailItem.requesterPhone || detailItem.storePhone || '---'}</span></p>
              </div>
              <div className="p-3.5 rounded-2xl bg-[#f8f4ec] dark:bg-[#24201b] space-y-1">
                <p className="font-bold text-[11px] uppercase opacity-65">Tài khoản Ngân hàng</p>
                <p className="font-bold">
                  {detailItem.bankInfo?.bankCode ? `[${detailItem.bankInfo.bankCode}] ` : ''}
                  {detailItem.bankInfo?.bankName || '---'}
                </p>
                <p>STK: <strong className="font-mono">{detailItem.bankInfo?.accountNumber || '---'}</strong></p>
                <p>Chủ TK: <strong className="uppercase">{detailItem.bankInfo?.accountHolder || '---'}</strong></p>
                {detailItem.bankInfo?.branch && <p>Chi nhánh: {detailItem.bankInfo.branch}</p>}
              </div>
            </div>

            <div className="text-xs space-y-1.5 p-3.5 rounded-2xl bg-[#f8f4ec] dark:bg-[#24201b]">
              <p>
                <strong>Thời gian gửi:</strong>{' '}
                {detailItem.requestedAt ? new Date(detailItem.requestedAt).toLocaleString('vi-VN') : '---'}
              </p>
              {detailItem.note && (
                <p>
                  <strong>Ghi chú chủ quán:</strong> {detailItem.note}
                </p>
              )}
              {detailItem.processedBy && (
                <p>
                  <strong>Người xử lý:</strong> {detailItem.processedBy} lúc{' '}
                  {detailItem.processedAt ? new Date(detailItem.processedAt).toLocaleString('vi-VN') : '---'}
                </p>
              )}
              {detailItem.adminNote && (
                <p>
                  <strong>Ghi chú Admin:</strong> {detailItem.adminNote}
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDetailItem(null)}
                className="px-4 py-2 rounded-xl bg-[#f2ece1] dark:bg-[#2a241e] font-bold text-xs cursor-pointer"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 2: Xác nhận đã chuyển khoản (SUCCESS) */}
      {approveTarget && (
        <div className="fixed inset-0 z-[9998] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#fffdfa] dark:bg-[#1e1b18] border border-[rgba(43,39,33,0.16)] dark:border-[rgba(240,234,224,0.16)] rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl text-[#2b2721] dark:text-[#ede6d8]">
            <h3 className="font-bold text-base flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="w-5 h-5" />
              <span>Xác nhận đã chuyển khoản</span>
            </h3>
            <p className="text-xs leading-relaxed">
              Xác nhận đã chuyển <strong>{formatVND(approveTarget.amount)}</strong> cho quán{' '}
              <strong>{approveTarget.storeName}</strong> (Lệnh <span className="font-mono">{approveTarget.code}</span>)?
            </p>
            <div>
              <label className="block text-xs font-bold mb-1">Ghi chú / Mã tham chiếu ngân hàng (Tùy chọn):</label>
              <input
                type="text"
                value={approveNote}
                onChange={(e) => setApproveNote(e.target.value)}
                placeholder="VD: Đã chuyển khoản VCB FT240..."
                className="w-full px-3.5 py-2.5 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-xs focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setApproveTarget(null)}
                className="px-4 py-2 rounded-xl bg-[#f2ece1] dark:bg-[#2a241e] font-bold text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={Boolean(actionBusyId)}
                onClick={handleConfirmApprove}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                {actionBusyId ? 'Đang xử lý...' : 'Xác nhận hoàn tất'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 3: Từ chối & Hoàn tiền (REJECTED) */}
      {rejectTarget && (
        <div className="fixed inset-0 z-[9998] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#fffdfa] dark:bg-[#1e1b18] border border-[rgba(43,39,33,0.16)] dark:border-[rgba(240,234,224,0.16)] rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl text-[#2b2721] dark:text-[#ede6d8]">
            <h3 className="font-bold text-base flex items-center gap-2 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="w-5 h-5" />
              <span>Từ chối &amp; Hoàn tiền về Ví quán</span>
            </h3>
            <p className="text-xs leading-relaxed">
              Lệnh <span className="font-mono font-bold">{rejectTarget.code}</span> trị giá{' '}
              <strong>{formatVND(rejectTarget.amount)}</strong> sẽ chuyển sang trạng thái Từ chối và{' '}
              <strong>hoàn trả toàn bộ số tiền</strong> về Số dư khả dụng của quán{' '}
              <strong>{rejectTarget.storeName}</strong>.
            </p>
            <div>
              <label className="block text-xs font-bold mb-1">Lý do từ chối:</label>
              <textarea
                rows={3}
                value={rejectNote}
                onChange={(e) => setRejectNote(e.target.value)}
                placeholder="VD: Sai tên chủ tài khoản ngân hàng thụ hưởng..."
                className="w-full px-3.5 py-2.5 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-xs focus:outline-none focus:border-amber-500"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRejectTarget(null)}
                className="px-4 py-2 rounded-xl bg-[#f2ece1] dark:bg-[#2a241e] font-bold text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={Boolean(actionBusyId)}
                onClick={handleConfirmReject}
                className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                {actionBusyId ? 'Đang xử lý...' : 'Xác nhận Từ chối & Hoàn tiền'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal 4: Xác nhận Xóa (Đơn lẻ hoặc Hàng loạt) */}
      {deleteDialog && (
        <div className="fixed inset-0 z-[9998] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#fffdfa] dark:bg-[#1e1b18] border border-rose-300 dark:border-rose-500/40 rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl text-[#2b2721] dark:text-[#ede6d8]">
            <h3 className="font-bold text-base flex items-center gap-2 text-rose-700 dark:text-rose-400">
              <Trash2 className="w-5 h-5" />
              <span>
                {deleteDialog.mode === 'bulk'
                  ? `Xóa ${deleteDialog.items.length} yêu cầu rút tiền đã chọn`
                  : `Xóa yêu cầu rút tiền [${deleteDialog.items[0]?.code}]`}
              </span>
            </h3>
            <p className="text-xs leading-relaxed">
              Thao tác này sẽ xóa yêu cầu khỏi bảng quản lý Admin. Hành động không thể hoàn tác.
            </p>

            {pendingInDelete.length > 0 && (
              <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-500/40 text-xs space-y-2">
                <p className="font-semibold text-amber-900 dark:text-amber-200">
                  Có {pendingInDelete.length} yêu cầu đang ở trạng thái Chờ xử lý (tổng{' '}
                  <strong>{formatVND(pendingRefundSum)}</strong>).
                </p>
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={deleteDialog.refundIfPending}
                    onChange={(e) =>
                      setDeleteDialog((prev) => ({ ...prev, refundIfPending: e.target.checked }))
                    }
                    className="mt-0.5 w-4 h-4 accent-orange-600 cursor-pointer"
                  />
                  <span>Hoàn lại số dư khả dụng cho quán trước khi xóa các yêu cầu Chờ xử lý (Khuyên dùng)</span>
                </label>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteDialog(null)}
                className="px-4 py-2 rounded-xl bg-[#f2ece1] dark:bg-[#2a241e] font-bold text-xs cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={Boolean(actionBusyId)}
                onClick={handleConfirmDelete}
                className="px-5 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
              >
                {actionBusyId ? 'Đang xóa...' : 'Xác nhận Xóa'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
