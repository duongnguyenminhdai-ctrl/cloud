import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import {
  ShieldCheck, Users, Store, Key, LogOut, Search, Filter,
  Trash2, Edit, CheckCircle2, XCircle, Clock, Plus, ChevronLeft, RotateCcw,
  ChevronRight, RefreshCw, AlertCircle, Save, X, Eye, EyeOff, Lock,
  Building, User, CreditCard, TrendingUp, FileText, Check, ExternalLink,
  ZoomIn, MapPin, Phone, Mail, FileCheck, Calendar, Info,
  Unlock, AlertTriangle, Bell, Send, Ban, Ticket, Tag, Percent, DollarSign, ToggleLeft, ToggleRight,
  Gift, Wallet, Flame, Upload, Image as ImageIcon, Loader2, Package, Zap, Bike
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { adminApi, uploadApi, rouletteApi, deliveryApi, orderApi } from '../api/client';
import { subscribeRealtimeStream, publishRealtimeSignal } from '../utils/realtimeSync';
import { compressAvatarFile, compressReviewImage } from '../utils/imageHelpers';
import UserProfileModal from '../components/UserProfileModal';
import UserAvatar from '../components/UserAvatar';
import Pagination from '../components/Pagination';
import AdminWithdrawalsPanel from '../components/AdminWithdrawalsPanel';
import { TOP_CITIES } from '../constants/vietnamLocations';

const DAY_LABELS = {
  mon: 'Thứ 2',
  tue: 'Thứ 3',
  wed: 'Thứ 4',
  thu: 'Thứ 5',
  fri: 'Thứ 6',
  sat: 'Thứ 7',
  sun: 'Chủ nhật',
};

const formatVND = (amount) => {
  return new Intl.NumberFormat('vi-VN').format(Math.round(amount || 0)) + ' đ';
};

const REVIEW_STEPS = [
  { id: 1, title: 'Thông tin cơ bản', shortTitle: '1. Cơ bản', desc: 'Tên & Địa chỉ quán' },
  { id: 2, title: 'Người đại diện & Pháp lý', shortTitle: '2. Đại diện & Pháp lý', desc: 'CCCD & Giấy phép KD' },
  { id: 3, title: 'Thông tin ngân hàng', shortTitle: '3. Ngân hàng', desc: 'Tài khoản nhận tiền' },
  { id: 4, title: 'Chi tiết quán & Giờ mở', shortTitle: '4. Chi tiết quán', desc: 'Lịch 7 ngày & Ảnh quán' },
  { id: 5, title: 'Tổng quan & Xét duyệt', shortTitle: '5. Tổng quan & Duyệt', desc: 'Kiểm tra & Quyết định' },
];

export default function AdminDashboard() {
  const { user, isAuthenticated, logout } = useAuth();
  const { isDark } = useTheme();
  const navigate = useNavigate();

  // Active Admin Tabs: 'approvals' | 'stores' | 'users' | 'security'
  const [activeTab, setActiveTab] = useState('approvals');

  // Kiểm tra quyền Admin
  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/admin/login');
      return;
    }
    if (user?.role !== 'ADMIN') {
      alert('Bạn không có quyền truy cập trang Quản trị viên!');
      navigate('/');
    }
  }, [isAuthenticated, user, navigate]);

  // Alert Notification
  const [notification, setNotification] = useState({ type: '', msg: '' });
  const notifTimerRef = useRef(null);
  const showNotif = useCallback((type, msg) => {
    setNotification({ type, msg });
    if (notifTimerRef.current) clearTimeout(notifTimerRef.current);
    notifTimerRef.current = setTimeout(() => setNotification({ type: '', msg: '' }), 4000);
  }, []);

  // =========================================================================
  // TAB 1 & 2: QUẢN LÝ QUÁN & PHÊ DUYỆT (STORES & APPROVALS)
  // =========================================================================
  const [stores, setStores] = useState([]);
  const [storeTotal, setStoreTotal] = useState(0);
  const [storePage, setStorePage] = useState(1);
  const [storeLimit, setStoreLimit] = useState(6);
  const [storeSearch, setStoreSearch] = useState('');
  const [storeStatusFilter, setStoreStatusFilter] = useState('ALL');
  const [storeSortBy, setStoreSortBy] = useState('createdAt');
  const [storeSortOrder, setStoreSortOrder] = useState('desc');
  const [storesLoading, setStoresLoading] = useState(false);

  // Modal Chi Tiết / Duyệt Quán (Xem toàn bộ 5 mục như lúc đăng ký)
  const [selectedStore, setSelectedStore] = useState(null);
  const [adminReviewStep, setAdminReviewStep] = useState(1);
  const [previewImage, setPreviewImage] = useState(null);
  const [rejectReason, setRejectReason] = useState('');
  const [showRejectModal, setShowRejectModal] = useState(false);

  // Modal Khóa Quán (Ban Store có thời hạn & tính toán ngày kết thúc)
  const [showBanModal, setShowBanModal] = useState(false);
  const [banTargetStore, setBanTargetStore] = useState(null);
  const [banDurationDays, setBanDurationDays] = useState(7);
  const [banUntilDate, setBanUntilDate] = useState(() => {
    const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 16);
  });
  const [banReason, setBanReason] = useState('');
  const [banningStore, setBanningStore] = useState(false);

  // Modal Gửi Cảnh Báo (Warn Store)
  const [showWarnModal, setShowWarnModal] = useState(false);
  const [warnTargetStore, setWarnTargetStore] = useState(null);
  const [warnTitle, setWarnTitle] = useState('Cảnh báo vi phạm từ Quản trị viên FoodFast');
  const [warnContent, setWarnContent] = useState('');
  const [warningStore, setWarningStore] = useState(false);

  // Đếm realtime số hồ sơ đang chờ duyệt trên badge Tab 1
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);

  // Đếm realtime số yêu cầu rút tiền đang chờ xử lý + tick đồng bộ SSE
  const [pendingWithdrawalsCount, setPendingWithdrawalsCount] = useState(0);
  const [withdrawalRefreshTick, setWithdrawalRefreshTick] = useState(0);
  const handleWithdrawalSummaryChange = useCallback((sum) => {
    setPendingWithdrawalsCount(Number(sum?.pendingCount) || 0);
  }, []);

  // Modal Tặng tiền / Cấp số dư Ví cho Quán (Admin Grant Wallet)
  const [showGrantModal, setShowGrantModal] = useState(false);
  const [grantStore, setGrantStore] = useState(null);
  const [grantAmount, setGrantAmount] = useState(500000);
  const [grantTarget, setGrantTarget] = useState('available'); // 'available' | 'pending'
  const [grantReason, setGrantReason] = useState('Admin FoodFast tặng ngân sách kiểm thử tính năng Ví, Rút tiền & Voucher Hộ KD');
  const [grantingWallet, setGrantingWallet] = useState(false);

  // ── STATE: Quản lý Hòm Quay (Admin Roulette Config) ────────────────────────
  const [rouletteConfig, setRouletteConfig] = useState([]);
  const [isLoadingRoulette, setIsLoadingRoulette] = useState(false);
  const [isSavingRoulette, setIsSavingRoulette] = useState(false);
  const [rouletteMsg, setRouletteMsg] = useState({ type: '', text: '' });
  const [editingRouletteItem, setEditingRouletteItem] = useState(null); // null | item object
  const [showRouletteItemModal, setShowRouletteItemModal] = useState(false);
  const RARITY_OPTIONS = [
    { value: 'COMMON', label: 'Phổ biến (<35k)', color: '#4b69ff' },
    { value: 'RARE', label: 'Hiếm (35k-70k)', color: '#8847ff' },
    { value: 'LEGENDARY', label: 'Huyền thoại (>70k)', color: '#ffd700' }
  ];
  const DEFAULT_ROULETTE_ITEMS = [
    { name: 'Bánh Mì Thịt Nướng', description: 'Bánh mì giòn nhân thịt nướng thơm', image: 'https://images.unsplash.com/photo-1549611016-3a70d82b5040?w=400&auto=format&fit=crop', priceRange: '25.000đ - 35.000đ', rarity: 'COMMON', isActive: true },
    { name: 'Trà Sữa Trân Châu', description: 'Trà sữa trân châu ấm dẻo thơm ngon', image: 'https://images.unsplash.com/photo-1556679343-c7306c1976bc?w=400&auto=format&fit=crop', priceRange: '30.000đ - 45.000đ', rarity: 'COMMON', isActive: true },
    { name: 'Cơm Tấm Sườn Bì Chả', description: 'Cơm tấm sườn bì chả trứng ốp la', image: 'https://images.unsplash.com/photo-1544025162-d76694265947?w=400&auto=format&fit=crop', priceRange: '45.000đ - 65.000đ', rarity: 'RARE', isActive: true },
    { name: 'Phở Bò Tái Nạm Gầu', description: 'Phở bò truyền thống nước dùng đậm đà', image: 'https://images.unsplash.com/photo-1582878826629-29b7ad1cdc43?w=400&auto=format&fit=crop', priceRange: '55.000đ - 70.000đ', rarity: 'RARE', isActive: true },
    { name: 'Pizza Hải Sản', description: 'Pizza hải sản phong cách Ý thượng hạng', image: 'https://images.unsplash.com/photo-1513104890138-7c749659a591?w=400&auto=format&fit=crop', priceRange: '79.000đ - 129.000đ', rarity: 'LEGENDARY', isActive: true },
    { name: 'Gà Rán Giòn Cay', description: 'Gà rán giòn ướp sốt cay Hàn Quốc', image: 'https://images.unsplash.com/photo-1626082927389-6cd097cdc6ec?w=400&auto=format&fit=crop', priceRange: '55.000đ - 85.000đ', rarity: 'RARE', isActive: true },
    { name: 'Mì Ramen Tonkotsu', description: 'Mì Ramen Nhật nước dùng xương hầm đậm vị', image: 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?w=400&auto=format&fit=crop', priceRange: '65.000đ - 95.000đ', rarity: 'RARE', isActive: true },
    { name: 'Lẩu Thái Hải Sản', description: 'Lẩu Thái chua cay hải sản tươi sống', image: 'https://images.unsplash.com/photo-1547496502-affa22d38842?w=400&auto=format&fit=crop', priceRange: '89.000đ - 150.000đ', rarity: 'LEGENDARY', isActive: true },
  ];

  // Modal Thêm / Sửa Quán (Admin CRUD)
  const [showStoreEditModal, setShowStoreEditModal] = useState(false);
  const [editingStoreId, setEditingStoreId] = useState(null);
  const [uploadingStoreImage, setUploadingStoreImage] = useState(false);
  const storeImageFileInputRef = useRef(null);
  const [storeFormData, setStoreFormData] = useState({
    name: '',
    address: '',
    phone: '',
    rating: 5.0,
    image: '',
    status: 'ACTIVE',
  });

  // Tải danh sách cấu hình món trong Hòm Quay
  const fetchRouletteConfig = async () => {
    setIsLoadingRoulette(true);
    try {
      const res = await rouletteApi.getConfig();
      const items = res?.data?.data?.items || [];
      if (items.length > 0) {
        setRouletteConfig(items);
      } else {
        setRouletteConfig(DEFAULT_ROULETTE_ITEMS);
      }
    } catch {
      setRouletteConfig(DEFAULT_ROULETTE_ITEMS);
    } finally {
      setIsLoadingRoulette(false);
    }
  };

  // State quản lý tab Điều phối Giao hàng
  const [deliveries, setDeliveries] = useState([]);
  const [adminOrdersMap, setAdminOrdersMap] = useState({});
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const [deliveryStatusFilter, setDeliveryStatusFilter] = useState('ACTIVE');
  const [deliveryPage, setDeliveryPage] = useState(1);
  const [deliveryActionLoadingId, setDeliveryActionLoadingId] = useState(null);
  const [autoDeliverySim, setAutoDeliverySim] = useState(false);
  const [togglingAutoDelivery, setTogglingAutoDelivery] = useState(false);
  const DELIVERY_PAGE_SIZE = 8;

  const fetchDeliveries = async ({ silent = false } = {}) => {
    if (!silent) setDeliveriesLoading(true);
    try {
      let delError = null;
      const [delRes, ordRes, autoRes] = await Promise.all([
        deliveryApi.getAll({ limit: 100 }).catch((e) => {
          delError = e;
          return { data: { data: [] } };
        }),
        orderApi.getAll({ limit: 100 }).catch(() => ({ data: { data: [] } })),
        deliveryApi.getAutoSimulation().catch(() => null)
      ]);
      if (delError && !silent && [401, 403].includes(delError.response?.status)) {
        showNotif('error', delError.response?.data?.message || 'Lỗi xác thực với dịch vụ Giao hàng.');
      }
      if (autoRes?.data?.success && typeof autoRes.data.enabled === 'boolean') {
        setAutoDeliverySim(autoRes.data.enabled);
      }
      const delList = Array.isArray(delRes.data?.data) ? delRes.data.data : [];
      const ordList = Array.isArray(ordRes.data?.data) ? ordRes.data.data : [];
      const ordMap = {};
      ordList.forEach((o) => {
        if (o?._id) ordMap[String(o._id)] = o;
      });
      setAdminOrdersMap(ordMap);
      setDeliveries(delList);
    } catch (err) {
      showNotif('error', 'Không thể tải danh sách điều phối: ' + (err.response?.data?.message || err.message));
    } finally {
      if (!silent) setDeliveriesLoading(false);
    }
  };

  const handleToggleAutoDelivery = async () => {
    setTogglingAutoDelivery(true);
    try {
      const nextState = !autoDeliverySim;
      const res = await deliveryApi.setAutoSimulation(nextState);
      if (res.data?.success) {
        setAutoDeliverySim(Boolean(res.data.enabled));
        showNotif(
          'success',
          res.data.message ||
            (res.data.enabled
              ? 'Đã BẬT Tài xế tự động mô phỏng nhận đơn & giao hàng!'
              : 'Đã TẮT Tài xế tự động.')
        );
        await fetchDeliveries({ silent: true });
      }
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Không thể bật/tắt Tài xế tự động');
    } finally {
      setTogglingAutoDelivery(false);
    }
  };

  const handleDispatchDeliveryAction = async (deliveryOrOrderId, actionType) => {
    setDeliveryActionLoadingId(deliveryOrOrderId);
    try {
      if (actionType === 'accept') {
        await deliveryApi.acceptDelivery(deliveryOrOrderId, {
          driverName: 'Nguyễn Thành Tốc Độ (Điều phối FoodFast)',
          phone: '0908 123 456',
          vehicle: 'Honda AirBlade • 59-K1 999.99'
        });
        showNotif('success', 'Đã gán tài xế nhận đơn thành công!');
      } else if (actionType === 'pickup') {
        await deliveryApi.pickUpDelivery(deliveryOrOrderId);
        showNotif('success', 'Tài xế đã lấy món và bắt đầu giao hàng!');
      } else if (actionType === 'complete') {
        await deliveryApi.completeDelivery(deliveryOrOrderId);
        showNotif('success', 'Đơn hàng đã giao thành công & kích hoạt quyết toán ví!');
      } else if (actionType === 'simulate') {
        await deliveryApi.simulateDelivery(deliveryOrOrderId);
        showNotif('success', 'Đã kích hoạt mô phỏng Tài xế tự giao (~11 giây)! Trạng thái sẽ tự nhảy lần lượt.');
      } else if (actionType === 'cancel') {
        try {
          await orderApi.updateStatus(deliveryOrOrderId, {
            status: 'CANCELLED',
            cancelReason: 'Quản trị viên hủy đơn điều phối'
          });
          showNotif('success', 'Đã hủy đơn hàng và đồng bộ trạng thái.');
        } catch (cancelErr) {
          const msg = cancelErr.response?.data?.message || '';
          if ([400, 404, 409].includes(cancelErr.response?.status) || msg.includes('đã được hủy')) {
            const delRes = await deliveryApi.deleteDelivery(deliveryOrOrderId);
            showNotif('success', delRes.data?.message || 'Đã đồng bộ và gỡ đơn bị kẹt khỏi hàng chờ.');
          } else {
            throw cancelErr;
          }
        }
      } else if (actionType === 'delete') {
        const delRes = await deliveryApi.deleteDelivery(deliveryOrOrderId);
        showNotif('success', delRes.data?.message || 'Đã xóa vận đơn và đồng bộ hàng chờ.');
      }
      publishRealtimeSignal('order', { type: 'order.updated', orderId: deliveryOrOrderId });
      await fetchDeliveries({ silent: true });
    } catch (err) {
      if (err.response?.status === 409) {
        await fetchDeliveries({ silent: true });
      }
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi thao tác điều phối');
    } finally {
      setDeliveryActionLoadingId(null);
    }
  };

  useEffect(() => {
    if (activeTab === 'roulette') {
      fetchRouletteConfig();
    } else if (activeTab === 'deliveries') {
      fetchDeliveries();
    } else if (activeTab === 'withdrawals') {
      if (!stores || stores.length === 0) {
        fetchStores({ silent: true });
      }
      setWithdrawalRefreshTick((t) => t + 1);
    }
  }, [activeTab]);

  const handleSaveRouletteConfig = async (newItems) => {
    setIsSavingRoulette(true);
    setRouletteMsg({ type: '', text: '' });
    try {
      const itemsToSave = newItems || rouletteConfig;
      const res = await rouletteApi.updateConfig(itemsToSave);
      setRouletteConfig(res.data?.data?.items || itemsToSave);
      showNotif('success', 'Đã lưu danh sách món trong hòm quay thành công!');
      setRouletteMsg({ type: 'success', text: 'Đã lưu cấu hình hòm lên hệ thống thành công!' });
    } catch (err) {
      const msg = err.response?.data?.message || err.message || 'Lỗi lưu cấu hình hòm';
      showNotif('error', msg);
      setRouletteMsg({ type: 'error', text: msg });
    } finally {
      setIsSavingRoulette(false);
    }
  };

  const handleToggleRouletteItem = (index) => {
    const updated = [...rouletteConfig];
    updated[index].isActive = !updated[index].isActive;
    setRouletteConfig(updated);
  };

  const handleDeleteRouletteItem = (index) => {
    if (rouletteConfig.length <= 3) {
      showNotif('error', 'Hòm quay cần tối thiểu 3 món ăn để hoạt động chuẩn!');
      return;
    }
    const updated = rouletteConfig.filter((_, idx) => idx !== index);
    setRouletteConfig(updated);
  };

  const handleResetRouletteDefaults = () => {
    if (window.confirm('Khôi phục danh sách 8 món mẫu chuẩn FoodFast cho hòm quay?')) {
      setRouletteConfig(DEFAULT_ROULETTE_ITEMS);
      handleSaveRouletteConfig(DEFAULT_ROULETTE_ITEMS);
    }
  };

  const handleSaveItemModal = (e) => {
    e.preventDefault();
    if (!editingRouletteItem.name?.trim()) {
      alert('Vui lòng nhập tên món ăn!');
      return;
    }
    if (editingRouletteItem.index !== undefined && editingRouletteItem.index >= 0) {
      const updated = [...rouletteConfig];
      updated[editingRouletteItem.index] = {
        name: editingRouletteItem.name.trim(),
        description: editingRouletteItem.description || '',
        image: editingRouletteItem.image || '',
        priceRange: editingRouletteItem.priceRange || '',
        rarity: editingRouletteItem.rarity || 'COMMON',
        isActive: editingRouletteItem.isActive !== false
      };
      setRouletteConfig(updated);
    } else {
      const newItem = {
        name: editingRouletteItem.name.trim(),
        description: editingRouletteItem.description || '',
        image: editingRouletteItem.image || 'https://images.unsplash.com/photo-1546833999-b9f581a1996d?w=400&auto=format&fit=crop',
        priceRange: editingRouletteItem.priceRange || '35.000đ - 65.000đ',
        rarity: editingRouletteItem.rarity || 'COMMON',
        isActive: true
      };
      setRouletteConfig([...rouletteConfig, newItem]);
    }
    setShowRouletteItemModal(false);
    setEditingRouletteItem(null);
  };

  const fetchPendingCount = async () => {
    try {
      const res = await adminApi.getRestaurants({ page: 1, limit: 1, status: 'PENDING' });
      if (res.data?.success && res.data?.pagination) {
        setPendingApprovalsCount(res.data.pagination.total || 0);
      }
      const wdRes = await adminApi.getWithdrawals({ status: 'PENDING', page: 1, limit: 1 });
      if (wdRes.data?.success && wdRes.data?.summary) {
        setPendingWithdrawalsCount(Number(wdRes.data.summary.pendingCount) || 0);
      }
    } catch { }
  };

  const fetchStores = async ({ silent = false } = {}) => {
    if (!silent) setStoresLoading(true);
    try {
      const params = {
        page: storePage,
        limit: storeLimit,
        search: storeSearch || undefined,
        status: activeTab === 'approvals' ? 'PENDING' : (storeStatusFilter !== 'ALL' ? storeStatusFilter : undefined),
        sortBy: storeSortBy,
        sortOrder: storeSortOrder,
      };
      const res = await adminApi.getRestaurants(params);
      if (res.data?.success) {
        setStores(res.data.data);
        setStoreTotal(res.data.pagination.total);
        if (activeTab === 'approvals') {
          setPendingApprovalsCount(res.data.pagination.total || 0);
        }
      }
    } catch (err) {
      if (!silent) {
        showNotif('error', err.response?.data?.message || err.message || 'Lỗi tải danh sách quán');
      }
    } finally {
      if (!silent) setStoresLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'approvals' || activeTab === 'stores') {
      fetchStores();
    }
    fetchPendingCount();
  }, [activeTab, storePage, storeLimit, storeStatusFilter, storeSortBy, storeSortOrder]);

  const handleSearchStores = (e) => {
    e.preventDefault();
    setStorePage(1);
    fetchStores();
  };

  const handleApproveStore = async (id) => {
    try {
      const res = await adminApi.approveRestaurant(id);
      showNotif('success', res.data?.message || 'Đã phê duyệt quán thành công!');
      setSelectedStore(null);
      fetchStores({ silent: true });
      fetchPendingCount();
      publishRealtimeSignal('restaurant', { type: 'store.approved', storeId: id });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi duyệt quán');
    }
  };

  const handleRejectStore = async () => {
    if (!selectedStore) return;
    const rejectedId = selectedStore._id;
    try {
      const res = await adminApi.rejectRestaurant(rejectedId, rejectReason);
      showNotif('success', res.data?.message || 'Đã từ chối đơn đăng ký quán');
      setShowRejectModal(false);
      setSelectedStore(null);
      setRejectReason('');
      fetchStores({ silent: true });
      fetchPendingCount();
      publishRealtimeSignal('restaurant', { type: 'store.rejected', storeId: rejectedId });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi từ chối quán');
    }
  };

  // Mở modal Khóa quán có thời hạn
  const handleOpenBanModal = (store) => {
    const targetStore = store || selectedStore;
    if (!targetStore) return;
    setBanTargetStore(targetStore);
    const defaultDays = 7;
    setBanDurationDays(defaultDays);
    const until = new Date(Date.now() + defaultDays * 24 * 60 * 60 * 1000);
    setBanUntilDate(until.toISOString().slice(0, 16));
    setBanReason('');
    setShowBanModal(true);
  };

  // Thay đổi số ngày cấm -> tự động tính toán ngày kết thúc
  const handleDurationDaysChange = (days) => {
    const dNum = Math.max(1, Number(days) || 1);
    setBanDurationDays(dNum);
    const until = new Date(Date.now() + dNum * 24 * 60 * 60 * 1000);
    setBanUntilDate(until.toISOString().slice(0, 16));
  };

  // Thay đổi ngày giờ kết thúc cụ thể -> tự động tính toán số ngày
  const handleBanUntilDateChange = (dateStr) => {
    setBanUntilDate(dateStr);
    if (dateStr) {
      const until = new Date(dateStr);
      const diffMs = until.getTime() - Date.now();
      const diffDays = Math.max(1, Math.round(diffMs / (24 * 60 * 60 * 1000)));
      setBanDurationDays(diffDays);
    }
  };

  // Xác nhận khóa quán và gửi thông báo tới chủ quán
  const handleConfirmBanStore = async () => {
    const target = banTargetStore || selectedStore;
    if (!target) return;
    if (!banReason.trim()) {
      showNotif('error', 'Vui lòng nhập lý do khóa quán để gửi thông báo cho chủ quán.');
      return;
    }
    setBanningStore(true);
    try {
      const res = await adminApi.banRestaurant(target._id, {
        durationDays: banDurationDays,
        banUntil: banUntilDate ? new Date(banUntilDate).toISOString() : undefined,
        reason: banReason.trim()
      });
      showNotif('success', res.data?.message || `Đã khóa quán [${target.name}] thành công! Thông báo đã gửi tới chủ quán.`);
      setShowBanModal(false);
      setBanTargetStore(null);
      const updatedStore = res.data?.data || {
        ...target,
        status: 'BANNED',
        banInfo: {
          isBanned: true,
          banDurationDays,
          banUntil: banUntilDate,
          banReason: banReason.trim(),
          bannedAt: new Date()
        }
      };
      if (selectedStore && selectedStore._id === target._id) {
        setSelectedStore(updatedStore);
      }
      fetchStores({ silent: true });
      publishRealtimeSignal('restaurant', { type: 'store.banned', storeId: target._id });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi khóa quán');
    } finally {
      setBanningStore(false);
    }
  };

  // Mở khóa quán / Bỏ cấm ngay
  const handleUnbanStore = async (id) => {
    if (!window.confirm('Bạn có chắc chắn muốn dỡ bỏ lệnh khóa và cho phép quán này mở bán trở lại?')) return;
    try {
      const res = await adminApi.unbanRestaurant(id);
      showNotif('success', res.data?.message || 'Đã mở khóa quán thành công! Thông báo mở cấm đã gửi tới chủ quán.');
      if (selectedStore && selectedStore._id === id) {
        setSelectedStore(res.data?.data || { ...selectedStore, status: 'ACTIVE', banInfo: { isBanned: false } });
      }
      fetchStores({ silent: true });
      publishRealtimeSignal('restaurant', { type: 'store.unbanned', storeId: id });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi mở khóa quán');
    }
  };

  // Mở modal Gửi cảnh báo
  const handleOpenWarnModal = (store) => {
    const target = store || selectedStore;
    if (!target) return;
    setWarnTargetStore(target);
    setWarnTitle(`Cảnh báo vi phạm tới quán ${target.name}`);
    setWarnContent('');
    setShowWarnModal(true);
  };

  // Xác nhận gửi cảnh báo tới chủ quán
  const handleConfirmWarnStore = async () => {
    const target = warnTargetStore || selectedStore;
    if (!target) return;
    if (!warnContent.trim()) {
      showNotif('error', 'Vui lòng nhập nội dung cảnh báo gửi tới chủ quán.');
      return;
    }
    setWarningStore(true);
    try {
      const res = await adminApi.warnRestaurant(target._id, {
        title: warnTitle.trim(),
        content: warnContent.trim()
      });
      showNotif('success', res.data?.message || 'Đã gửi thông báo cảnh báo thành công tới chủ quán!');
      if (selectedStore && selectedStore._id === target._id && res.data?.data) {
        setSelectedStore(res.data.data);
      }
      setShowWarnModal(false);
      setWarnTargetStore(null);
      fetchStores({ silent: true });
      publishRealtimeSignal('restaurant', { type: 'notification.created', storeId: target._id });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi gửi cảnh báo');
    } finally {
      setWarningStore(false);
    }
  };

  // Mở Modal Tặng tiền / Cấp số dư Ví đối tác cho Quán
  const handleOpenGrantModal = (store) => {
    const target = store || selectedStore;
    if (!target) return;
    setGrantStore(target);
    setGrantAmount(500000);
    setGrantTarget('available');
    setGrantReason('Admin FoodFast tặng ngân sách kiểm thử tính năng Ví, Rút tiền & Voucher Hộ KD');
    setShowGrantModal(true);
  };

  const handleConfirmGrantWallet = async (e) => {
    e.preventDefault();
    if (!grantStore) return;
    const amountNum = Number(grantAmount);
    if (isNaN(amountNum) || amountNum <= 0) {
      showNotif('error', 'Số tiền tặng phải lớn hơn 0 đ!');
      return;
    }
    setGrantingWallet(true);
    try {
      const res = await adminApi.grantWallet(grantStore._id, {
        amount: amountNum,
        reason: grantReason.trim(),
        targetBalance: grantTarget
      });
      showNotif('success', res.data?.message || `Đã tặng +${formatVND(amountNum)} cho quán [${grantStore.name}]!`);
      if (selectedStore && selectedStore._id === grantStore._id && res.data?.data) {
        setSelectedStore(res.data.data);
      }
      setShowGrantModal(false);
      fetchStores({ silent: true });
      publishRealtimeSignal('restaurant', { type: 'wallet.granted', storeId: grantStore._id });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi tặng tiền vào ví quán');
    } finally {
      setGrantingWallet(false);
    }
  };

  const handleDeleteStore = async (id, name) => {
    if (!window.confirm(`Bạn có chắc chắn muốn xóa vĩnh viễn quán [${name}] khỏi hệ thống?`)) return;
    try {
      await adminApi.deleteRestaurant(id);
      showNotif('success', `Đã xóa quán [${name}] thành công!`);
      fetchStores({ silent: true });
      fetchUsers({ silent: true });
      fetchPendingCount();
      publishRealtimeSignal('restaurant', { type: 'store.deleted', storeId: id });
      publishRealtimeSignal('admin', { type: 'user.updated' });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi xóa quán');
    }
  };

  const handleOpenCreateStore = () => {
    setEditingStoreId(null);
    setStoreFormData({
      name: '',
      address: '',
      phone: '',
      rating: 5.0,
      image: 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?auto=format&fit=crop&w=600&q=80',
      status: 'ACTIVE',
    });
    setShowStoreEditModal(true);
  };

  const handleOpenEditStore = (st) => {
    setEditingStoreId(st._id);
    setStoreFormData({
      name: st.name,
      address: st.address,
      phone: st.phone || '',
      rating: st.rating || 5.0,
      image: st.image || '',
      status: st.status || 'ACTIVE',
    });
    setShowStoreEditModal(true);
  };

  const handleAdminStoreImageUpload = async (e) => {
    const file = e.target.files?.[0];
    if (storeImageFileInputRef.current) storeImageFileInputRef.current.value = '';
    if (!file) return;

    let compressed = null;
    try {
      setUploadingStoreImage(true);
      compressed = await compressAvatarFile(file, { maxSize: 800, quality: 0.85 });
      setStoreFormData((prev) => ({ ...prev, image: compressed }));
      const res = await uploadApi.uploadImage(compressed, 'foodfast/stores');
      const cdnUrl = res.data?.data?.url || res.data?.url || res.data?.data?.secure_url;
      if (cdnUrl) {
        setStoreFormData((prev) => ({ ...prev, image: cdnUrl }));
        showNotif('success', res.data?.fallback ? 'Đã nén và chọn ảnh đại diện quán!' : 'Đã tải ảnh đại diện quán lên Cloudinary CDN!');
      }
    } catch (err) {
      if (compressed) {
        setStoreFormData((prev) => ({ ...prev, image: compressed }));
        showNotif('success', 'Đã giữ ảnh nén trực tiếp cho quán.');
      } else {
        showNotif('error', err.response?.data?.message || err.message || 'Lỗi tải ảnh đại diện quán');
      }
    } finally {
      setUploadingStoreImage(false);
    }
  };

  const handleSaveStore = async (e) => {
    e.preventDefault();
    try {
      if (editingStoreId) {
        const res = await adminApi.updateRestaurant(editingStoreId, storeFormData);
        if (selectedStore && selectedStore._id === editingStoreId && res.data?.data) {
          setSelectedStore(res.data.data);
        }
        showNotif('success', 'Cập nhật thông tin quán thành công!');
      } else {
        await adminApi.createRestaurant(storeFormData);
        showNotif('success', 'Thêm quán mới thành công!');
      }
      setShowStoreEditModal(false);
      fetchStores({ silent: true });
      fetchPendingCount();
      publishRealtimeSignal('restaurant', { type: editingStoreId ? 'store.updated' : 'store.created', storeId: editingStoreId });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi lưu thông tin quán');
    }
  };

  // =========================================================================
  // TAB 3: QUẢN LÝ DANH SÁCH TÀI KHOẢN (USERS MANAGEMENT)
  // =========================================================================
  const [users, setUsers] = useState([]);
  const [userTotal, setUserTotal] = useState(0);
  const [userCounts, setUserCounts] = useState({ active: 0, locked: 0, deleted: 0 });
  const [userViewTab, setUserViewTab] = useState('active'); // 'active' | 'locked' | 'deleted'
  const [userPage, setUserPage] = useState(1);
  const [userLimit, setUserLimit] = useState(5);
  const [userSearch, setUserSearch] = useState('');
  const [userRoleFilter, setUserRoleFilter] = useState('ALL');
  const [userSortBy, setUserSortBy] = useState('createdAt');
  const [userSortOrder, setUserSortOrder] = useState('desc');
  const [usersLoading, setUsersLoading] = useState(false);

  // Ref lưu filter mới nhất và bộ đếm tuần tự request để triệt tiêu race-condition & stale closure khi đổi tab hoặc polling 5s
  const usersFetchSeqRef = useRef(0);
  const usersFilterRef = useRef({
    page: 1,
    limit: 5,
    view: 'active',
    search: '',
    role: 'ALL',
    sortBy: 'createdAt',
    sortOrder: 'desc'
  });
  usersFilterRef.current = {
    page: userPage,
    limit: userLimit,
    view: userViewTab,
    search: userSearch,
    role: userRoleFilter,
    sortBy: userSortBy,
    sortOrder: userSortOrder
  };

  // Modal Khóa tài khoản (ngày / tháng / năm / vô thời hạn + lý do & comment)
  const [showLockUserModal, setShowLockUserModal] = useState(false);
  const [lockTargetUser, setLockTargetUser] = useState(null);
  const [lockDurationUnit, setLockDurationUnit] = useState('days'); // 'days' | 'months' | 'years' | 'permanent'
  const [lockDurationValue, setLockDurationValue] = useState(7);
  const [lockReason, setLockReason] = useState('');
  const [lockComment, setLockComment] = useState('');
  const [lockingUser, setLockingUser] = useState(false);

  // Cấu hình kiểm soát xác minh số điện thoại qua SMS OTP (Firebase Phone Auth)
  const [phoneVerifConfig, setPhoneVerifConfig] = useState({ required: true, loading: false });
  const [togglingPhoneVerif, setTogglingPhoneVerif] = useState(false);

  const fetchPhoneVerificationConfig = async () => {
    try {
      setPhoneVerifConfig((prev) => ({ ...prev, loading: true }));
      const res = await adminApi.getPhoneVerificationConfig();
      if (res.data?.success) {
        setPhoneVerifConfig({ required: Boolean(res.data.required), loading: false });
      }
    } catch (err) {
      console.warn('Lỗi tải cấu hình xác minh SĐT:', err);
      setPhoneVerifConfig((prev) => ({ ...prev, loading: false }));
    }
  };

  const handleTogglePhoneVerification = async () => {
    const nextVal = !phoneVerifConfig.required;
    setTogglingPhoneVerif(true);
    try {
      const res = await adminApi.updatePhoneVerificationConfig({ required: nextVal });
      if (res.data?.success) {
        setPhoneVerifConfig({ required: nextVal, loading: false });
        showNotif('success', res.data.message || `Đã ${nextVal ? 'bật' : 'tắt'} xác thực SĐT SMS OTP thành công!`);
        publishRealtimeSignal('admin', { type: 'config.phone_verification.updated', required: nextVal });
      }
    } catch (err) {
      showNotif('error', err.response?.data?.message || 'Không thể cập nhật cấu hình xác minh SĐT');
    } finally {
      setTogglingPhoneVerif(false);
    }
  };

  // Modal Thêm / Sửa User
  const [showUserModal, setShowUserModal] = useState(false);
  const [editingUserId, setEditingUserId] = useState(null);
  const [userForm, setUserForm] = useState({
    name: '',
    email: '',
    password: '',
    role: 'USER',
    phone: '',
    isActive: true,
  });

  const fetchUsers = async ({ silent = false, ...overrides } = {}) => {
    const seq = ++usersFetchSeqRef.current;
    const latest = { ...usersFilterRef.current, ...overrides };
    if (!silent) setUsersLoading(true);
    try {
      const params = {
        page: latest.page,
        limit: latest.limit,
        view: latest.view,
        search: latest.search?.trim() ? latest.search.trim() : undefined,
        role: latest.role !== 'ALL' ? latest.role : undefined,
        sortBy: latest.sortBy,
        sortOrder: latest.sortOrder,
      };
      const res = await adminApi.getUsers(params);
      // Bỏ qua response cũ nếu Admin đã bấm đổi tab / đổi bộ lọc mới hơn
      if (seq !== usersFetchSeqRef.current) return;
      if (res.data?.success) {
        const list = Array.isArray(res.data.data) ? res.data.data : [];
        const total = Number(res.data.pagination?.total ?? list.length) || 0;
        const totalPages = Math.max(1, Math.ceil(total / Math.max(1, latest.limit)));

        // Nếu vừa xóa/khóa dòng cuối của trang > 1, tự lùi về trang hợp lệ gần nhất
        if (list.length === 0 && total > 0 && latest.page > totalPages) {
          setUserPage(totalPages);
          return;
        }

        setUsers(list);
        setUserTotal(total);
        if (res.data.counts) {
          setUserCounts({
            active: Number(res.data.counts.active) || 0,
            locked: Number(res.data.counts.locked) || 0,
            deleted: Number(res.data.counts.deleted) || 0
          });
        }
      }
    } catch (err) {
      if (seq !== usersFetchSeqRef.current) return;
      if (!silent) {
        showNotif('error', err.response?.data?.message || err.message || 'Lỗi tải danh sách tài khoản');
      }
    } finally {
      if (seq === usersFetchSeqRef.current) {
        setUsersLoading(false);
      }
    }
  };

  const handleSwitchUserViewTab = (nextView) => {
    if (nextView === userViewTab) {
      fetchUsers();
      return;
    }
    // Hủy mọi request cũ đang bay & xóa sạch bảng cũ ngay lập tức để không bao giờ nháy nhầm dữ liệu tab khác
    usersFetchSeqRef.current += 1;
    usersFilterRef.current = {
      ...usersFilterRef.current,
      view: nextView,
      page: 1
    };
    setUsers([]);
    setUserTotal(0);
    setUsersLoading(true);
    setUserViewTab(nextView);
    setUserPage(1);
  };

  useEffect(() => {
    if (activeTab === 'users') {
      fetchUsers();
      fetchPhoneVerificationConfig();
      if (!stores || stores.length === 0) {
        fetchStores({ silent: true });
      }
    }
  }, [activeTab, userPage, userLimit, userViewTab, userRoleFilter, userSortBy, userSortOrder]);

  const handleSearchUsers = (e) => {
    e.preventDefault();
    usersFilterRef.current = { ...usersFilterRef.current, page: 1, search: userSearch };
    setUserPage(1);
    fetchUsers({ page: 1, search: userSearch });
  };

  const computeLockPreviewDate = (unit, val) => {
    if (unit === 'permanent') return null;
    const num = Math.max(1, parseInt(val, 10) || 1);
    const d = new Date();
    if (unit === 'days') d.setDate(d.getDate() + num);
    else if (unit === 'months') d.setMonth(d.getMonth() + num);
    else if (unit === 'years') d.setFullYear(d.getFullYear() + num);
    return d;
  };

  const formatPurgeCountdown = (purgeAt) => {
    if (!purgeAt) return 'Còn tối đa 7 ngày';
    const diffMs = new Date(purgeAt).getTime() - Date.now();
    if (diffMs <= 0) return 'Đang chờ dọn vĩnh viễn';
    const totalHours = Math.floor(diffMs / (1000 * 60 * 60));
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    if (days > 0) return `Còn ${days} ngày ${hours} giờ`;
    const mins = Math.max(1, Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60)));
    return hours > 0 ? `Còn ${hours} giờ ${mins} phút` : `Còn ${mins} phút`;
  };

  const handleOpenLockUserModal = (u) => {
    if (u._id === user?.id) {
      alert('Bạn không thể tự khóa tài khoản Admin đang đăng nhập!');
      return;
    }
    setLockTargetUser(u);
    setLockDurationUnit('days');
    setLockDurationValue(7);
    setLockReason('');
    setLockComment('');
    setShowLockUserModal(true);
  };

  const handleConfirmLockUser = async (e) => {
    e.preventDefault();
    if (!lockTargetUser) return;
    if (!lockReason.trim() && !lockComment.trim()) {
      alert('Vui lòng chọn hoặc nhập lý do khóa tài khoản!');
      return;
    }
    if (lockDurationUnit !== 'permanent' && (!Number(lockDurationValue) || Number(lockDurationValue) < 1)) {
      alert('Thời lượng khóa phải lớn hơn hoặc bằng 1!');
      return;
    }

    setLockingUser(true);
    try {
      const res = await adminApi.lockUser(lockTargetUser._id, {
        durationUnit: lockDurationUnit,
        durationValue: lockDurationUnit === 'permanent' ? null : Number(lockDurationValue),
        isPermanent: lockDurationUnit === 'permanent',
        reason: lockReason.trim() || lockComment.trim(),
        comment: lockComment.trim()
      });
      showNotif('success', res.data?.message || `Đã khóa tài khoản [${lockTargetUser.email}] thành công!`);
      setShowLockUserModal(false);
      setLockTargetUser(null);
      await fetchUsers({ silent: true });
      publishRealtimeSignal('admin', { type: 'user.updated', userId: lockTargetUser._id });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi khóa tài khoản');
    } finally {
      setLockingUser(false);
    }
  };

  const handleUnlockUser = async (u) => {
    try {
      const res = await adminApi.unlockUser(u._id);
      showNotif('success', res.data?.message || `Đã mở khóa tài khoản [${u.email}] thành công!`);
      await fetchUsers({ silent: true });
      publishRealtimeSignal('admin', { type: 'user.updated', userId: u._id });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi mở khóa tài khoản');
    }
  };

  const handleRestoreUser = async (u) => {
    try {
      const res = await adminApi.restoreUser(u._id);
      showNotif('success', res.data?.message || `Đã khôi phục tài khoản [${u.email}] thành công!`);
      await Promise.all([
        fetchUsers({ silent: true }),
        fetchStores({ silent: true }),
        fetchPendingCount()
      ]);
      publishRealtimeSignal('admin', { type: 'user.updated', userId: u._id });
      publishRealtimeSignal('restaurant', { type: 'store.updated' });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi khôi phục tài khoản');
    }
  };

  const handleDeleteUser = async (id, email, linkedStoreName = '', { permanent = false } = {}) => {
    if (id === user?.id) {
      alert('Bạn không thể tự xóa tài khoản Admin đang đăng nhập!');
      return;
    }
    const confirmMsg = permanent
      ? `Xóa VĨNH VIỄN tài khoản [${email}]${linkedStoreName ? ` và quán [${linkedStoreName}]` : ''} khỏi database?\n\n⚠️ Hành động này KHÔNG thể khôi phục!`
      : `Chuyển tài khoản [${email}]${linkedStoreName ? ` (và tạm ẩn quán [${linkedStoreName}])` : ''} vào danh sách Đã xóa?\n\n⏳ Bạn có thể khôi phục trong vòng 7 ngày. Sau 7 ngày hệ thống sẽ tự động xóa vĩnh viễn khỏi database.`;

    if (!window.confirm(confirmMsg)) return;
    try {
      const res = await adminApi.deleteUser(id, { permanent });
      showNotif('success', res.data?.message || `Đã xóa tài khoản [${email}] thành công!`);
      await Promise.all([
        fetchUsers({ silent: true }),
        fetchStores({ silent: true }),
        fetchPendingCount()
      ]);
      publishRealtimeSignal('admin', { type: 'user.deleted', userId: id });
      publishRealtimeSignal('restaurant', { type: 'store.deleted', ownerId: id });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi xóa tài khoản');
    }
  };

  const handleOpenCreateUser = () => {
    setEditingUserId(null);
    setUserForm({
      name: '',
      email: '',
      password: '',
      role: 'USER',
      phone: '',
      isActive: true,
      linkedStore: null,
      linkedPhone: '',
    });
    setShowUserModal(true);
  };

  const handleOpenEditUser = (u) => {
    setEditingUserId(u._id);
    // Ưu tiên linkedStore đồng bộ từ backend, fallback tìm trong mảng stores đang tải
    const linkedStore =
      u.linkedStore ||
      (stores || []).find(
        (st) =>
          String(st.ownerId) === String(u._id) ||
          (st.repEmail && st.repEmail.toLowerCase().trim() === (u.email || '').toLowerCase().trim())
      );
    const storePhone = linkedStore?.phone || linkedStore?.repPhone || '';
    const initialPhone = u.phone || storePhone || '';

    setUserForm({
      name: u.name,
      email: u.email,
      password: '',
      role: u.role || 'USER',
      phone: initialPhone,
      isActive: u.isActive !== false,
      linkedStore: linkedStore || null,
      linkedPhone: storePhone,
    });
    setShowUserModal(true);
  };

  const handleSaveUser = async (e) => {
    e.preventDefault();
    try {
      if (editingUserId) {
        await adminApi.updateUser(editingUserId, {
          name: userForm.name,
          role: userForm.role,
          phone: userForm.phone,
          isActive: userForm.isActive,
        });
        showNotif('success', 'Cập nhật tài khoản thành công!');
      } else {
        await adminApi.createUser(userForm);
        showNotif('success', 'Tạo tài khoản mới thành công!');
      }
      setShowUserModal(false);
      fetchUsers({ silent: true });
      fetchStores({ silent: true });
      publishRealtimeSignal('admin', { type: 'user.saved' });
      publishRealtimeSignal('restaurant', { type: 'store.updated' });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi lưu tài khoản');
    }
  };

  // =========================================================================
  // TAB 4: QUẢN LÝ VOUCHER & MÃ GIẢM GIÁ (ADMIN VOUCHER MANAGEMENT PORTAL)
  // =========================================================================
  const [vouchers, setVouchers] = useState([]);
  const [vouchersLoading, setVouchersLoading] = useState(false);
  const [voucherTotal, setVoucherTotal] = useState(0);
  const [voucherPage, setVoucherPage] = useState(1);
  const [voucherLimit, setVoucherLimit] = useState(6);
  const [voucherSearch, setVoucherSearch] = useState('');
  const [voucherIssuerFilter, setVoucherIssuerFilter] = useState('ALL'); // 'ALL' | 'PLATFORM' | 'STORE'
  const [voucherStatusFilter, setVoucherStatusFilter] = useState('ALL'); // 'ALL' | 'ACTIVE' | 'DISABLED'
  const [voucherCityFilter, setVoucherCityFilter] = useState('ALL');
  const [voucherSortBy, setVoucherSortBy] = useState('createdAt');
  const [voucherSortOrder, setVoucherSortOrder] = useState('desc');

  // Modal Thêm / Sửa Voucher Sàn Mới
  const [showVoucherModal, setShowVoucherModal] = useState(false);
  const [editingVoucherId, setEditingVoucherId] = useState(null);
  const [submittingVoucher, setSubmittingVoucher] = useState(false);
  const [voucherForm, setVoucherForm] = useState({
    code: '',
    title: '',
    issuer_type: 'PLATFORM',
    store_id: '',
    discount_type: 'PERCENTAGE', // 'PERCENTAGE' | 'FIXED_AMOUNT'
    discount_value: '',
    max_discount_amount: '',
    min_order_value: 0,
    usage_limit: 500,
    city_code: 'ALL',
    start_date: '',
    end_date: '',
    is_active: true,
    is_banner: false,
    banner_image: '',
    banner_title: '',
    banner_description: '',
    banner_order: 1
  });

  const fetchVouchers = async ({ silent = false } = {}) => {
    if (!silent) setVouchersLoading(true);
    try {
      const params = {
        page: voucherPage,
        limit: voucherLimit,
        search: voucherSearch || undefined,
        issuer_type: voucherIssuerFilter !== 'ALL' ? voucherIssuerFilter : undefined,
        is_active: voucherStatusFilter === 'ACTIVE' ? 'true' : (voucherStatusFilter === 'DISABLED' ? 'false' : undefined),
        city_code: voucherCityFilter !== 'ALL' ? voucherCityFilter : undefined,
        sortBy: voucherSortBy,
        sortOrder: voucherSortOrder
      };
      const res = await adminApi.getVouchers(params);
      if (res.data?.success && Array.isArray(res.data?.data)) {
        setVouchers(res.data.data);
        setVoucherTotal(res.data.pagination?.total ?? res.data.data.length);
      } else if (Array.isArray(res.data)) {
        setVouchers(res.data);
        setVoucherTotal(res.data.length);
      } else if (Array.isArray(res.data?.data)) {
        setVouchers(res.data.data);
        setVoucherTotal(res.data.data.length);
      } else {
        setVouchers([]);
        setVoucherTotal(0);
      }
    } catch (err) {
      if (!silent) {
        showNotif('error', err.response?.data?.message || err.message || 'Lỗi tải danh sách mã giảm giá');
      }
    } finally {
      if (!silent) setVouchersLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'vouchers') {
      fetchVouchers();
      if (!stores || stores.length === 0) {
        fetchStores({ silent: true });
      }
    }
  }, [activeTab, voucherPage, voucherLimit, voucherIssuerFilter, voucherStatusFilter, voucherCityFilter, voucherSortBy, voucherSortOrder]);

  // Đồng bộ Realtime toàn bộ Admin Portal (SSE + Cross-tab + Silent polling 5s)
  useEffect(() => {
    if (!isAuthenticated || user?.role !== 'ADMIN') return;
    const unsubscribe = subscribeRealtimeStream({
      service: 'restaurant',
      path: '/restaurants/admin/stream',
      events: [
        'store.registered', 'store.approved', 'store.rejected', 'store.banned',
        'store.unbanned', 'notification.created', 'wallet.granted', 'wallet.withdrawn',
        'wallet.settled', 'withdrawal.created', 'withdrawal.updated', 'withdrawal.deleted',
        'store.updated', 'store.operations_updated', 'store.menu_updated',
        'voucher.updated', 'review.created', 'order.updated', 'store.deleted'
      ],
      broadcastChannels: ['restaurant', 'admin', 'voucher', 'review', 'order'],
      fallbackIntervalMs: 5000,
      onEvent: (evtName) => {
        if (['withdrawal.created', 'withdrawal.updated', 'withdrawal.deleted', 'wallet.withdrawn'].includes(evtName)) {
          setWithdrawalRefreshTick((t) => t + 1);
        }
      },
      onPoll: async () => {
        await fetchPendingCount();
        if (activeTab === 'approvals' || activeTab === 'stores') {
          await fetchStores({ silent: true });
        } else if (activeTab === 'users') {
          await fetchUsers({ silent: true });
        } else if (activeTab === 'vouchers') {
          await fetchVouchers({ silent: true });
        } else if (activeTab === 'deliveries') {
          await fetchDeliveries({ silent: true });
        } else if (activeTab === 'withdrawals') {
          setWithdrawalRefreshTick((t) => t + 1);
        }
      }
    });
    return () => unsubscribe();
  }, [isAuthenticated, user?.role, activeTab, storePage, storeLimit, storeSearch, storeStatusFilter, storeSortBy, storeSortOrder, userViewTab, userPage, userLimit, userSearch, userRoleFilter, userSortBy, userSortOrder, voucherPage, voucherLimit, voucherSearch, voucherIssuerFilter, voucherStatusFilter, voucherCityFilter, voucherSortBy, voucherSortOrder]);

  const handleSearchVouchers = (e) => {
    e.preventDefault();
    setVoucherPage(1);
    fetchVouchers();
  };

  const handleToggleVoucher = async (id) => {
    try {
      const res = await adminApi.toggleVoucher(id);
      showNotif('success', res.data?.message || 'Đã chuyển đổi trạng thái voucher thành công!');
      fetchVouchers({ silent: true });
      publishRealtimeSignal('voucher', { type: 'voucher.toggled', id });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi chuyển trạng thái voucher');
    }
  };

  const handleDeleteVoucher = async (id, code) => {
    if (!window.confirm(`Bạn có chắc chắn muốn xóa vĩnh viễn voucher [${code}]? Quota trong Redis Cache cũng sẽ bị xóa bỏ.`)) return;
    try {
      const res = await adminApi.deleteVoucher(id);
      showNotif('success', res.data?.message || `Đã xóa voucher [${code}] thành công!`);
      fetchVouchers({ silent: true });
      publishRealtimeSignal('voucher', { type: 'voucher.deleted', code });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi xóa voucher');
    }
  };

  const handleBannerImageUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    let compressed = null;
    try {
      compressed = await compressReviewImage(file);
      // Hiển thị ngay ảnh preview cho Admin
      setVoucherForm((prev) => ({ ...prev, banner_image: compressed }));
      showNotif('info', 'Đang xử lý ảnh banner...');

      // Upload lên Cloudinary (hoặc giữ ảnh nén fallback nếu CDN chưa cấu hình)
      const res = await uploadApi.uploadImage(compressed, 'foodfast/vouchers');
      const cdnUrl = res.data?.data?.url || res.data?.url;
      if (cdnUrl) {
        setVoucherForm((prev) => ({ ...prev, banner_image: cdnUrl }));
        showNotif('success', res.data?.fallback ? 'Đã nén và chọn ảnh banner thành công!' : 'Đã lưu trữ ảnh lên Cloudinary CDN thành công!');
      }
    } catch (err) {
      if (compressed) {
        setVoucherForm((prev) => ({ ...prev, banner_image: compressed }));
        showNotif('success', 'Đã giữ ảnh nén trực tiếp cho banner.');
      } else {
        showNotif('error', err.message || 'Lỗi xử lý ảnh banner');
      }
    }
  };

  const handleOpenCreateVoucher = () => {
    setEditingVoucherId(null);
    const now = new Date();
    const oneMonthLater = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    setVoucherForm({
      code: '',
      title: '',
      issuer_type: 'PLATFORM',
      store_id: '',
      discount_type: 'PERCENTAGE',
      discount_value: '',
      max_discount_amount: '',
      min_order_value: 0,
      usage_limit: 500,
      city_code: 'ALL',
      start_date: now.toISOString().slice(0, 16),
      end_date: oneMonthLater.toISOString().slice(0, 16),
      is_active: true,
      is_banner: false,
      banner_image: '',
      banner_title: '',
      banner_description: '',
      banner_order: 1
    });
    setShowVoucherModal(true);
  };

  const handleOpenEditVoucher = (v) => {
    setEditingVoucherId(v._id);
    setVoucherForm({
      code: v.code,
      title: v.title || '',
      issuer_type: v.issuer_type || 'PLATFORM',
      store_id: v.store_id?._id || v.store_id || '',
      discount_type: v.discount_type || 'PERCENTAGE',
      discount_value: v.discount_value,
      max_discount_amount: v.max_discount_amount || '',
      min_order_value: v.min_order_value || 0,
      usage_limit: v.usage_limit || 100,
      city_code: v.city_code || 'ALL',
      start_date: v.start_date ? new Date(v.start_date).toISOString().slice(0, 16) : '',
      end_date: v.end_date ? new Date(v.end_date).toISOString().slice(0, 16) : '',
      is_active: v.is_active !== false,
      is_banner: Boolean(v.is_banner),
      banner_image: v.banner_image || '',
      banner_title: v.banner_title || '',
      banner_description: v.banner_description || '',
      banner_order: v.banner_order || 1
    });
    setShowVoucherModal(true);
  };

  const handleSaveVoucher = async (e) => {
    e.preventDefault();
    if (!voucherForm.code.trim()) {
      showNotif('error', 'Vui lòng nhập mã voucher!');
      return;
    }
    if (!voucherForm.discount_value || Number(voucherForm.discount_value) <= 0) {
      showNotif('error', 'Vui lòng nhập giá trị giảm hợp lệ (> 0)!');
      return;
    }
    setSubmittingVoucher(true);
    try {
      const payload = {
        ...voucherForm,
        code: voucherForm.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, ''),
        discount_value: Number(voucherForm.discount_value),
        apply_to: voucherForm.discount_type === 'FREE_SHIPPING' ? 'SHIPPING' : 'ORDER',
        max_discount_amount: voucherForm.discount_type === 'PERCENTAGE' && voucherForm.max_discount_amount ? Number(voucherForm.max_discount_amount) : null,
        min_order_value: Math.max(0, Number(voucherForm.min_order_value) || 0),
        usage_limit: Math.max(1, Number(voucherForm.usage_limit) || 100),
        start_date: voucherForm.start_date ? new Date(voucherForm.start_date).toISOString() : new Date().toISOString(),
        end_date: voucherForm.end_date ? new Date(voucherForm.end_date).toISOString() : null,
        is_banner: Boolean(voucherForm.is_banner),
        banner_image: voucherForm.banner_image || '',
        banner_title: voucherForm.banner_title || '',
        banner_description: voucherForm.banner_description || '',
        banner_order: Number(voucherForm.banner_order) || 1
      };

      if (editingVoucherId) {
        const res = await adminApi.updateVoucher(editingVoucherId, payload);
        showNotif('success', res.data?.message || `Đã cập nhật mã voucher [${payload.code}] thành công!`);
      } else {
        const res = await adminApi.createVoucher(payload);
        showNotif('success', res.data?.message || `Đã tạo voucher [${payload.code}] và đồng bộ Redis thành công!`);
      }
      setShowVoucherModal(false);
      fetchVouchers({ silent: true });
      publishRealtimeSignal('voucher', { type: 'voucher.saved', code: payload.code });
    } catch (err) {
      showNotif('error', err.response?.data?.message || err.message || 'Lỗi lưu voucher');
    } finally {
      setSubmittingVoucher(false);
    }
  };

  // =========================================================================
  // MODAL QUẢN LÝ THÔNG TIN TÀI KHOẢN (THÔNG TIN LIÊN HỆ & ĐỔI MẬT KHẨU)
  // =========================================================================
  const [showProfileModal, setShowProfileModal] = useState(false);

  return (
    <div className="min-h-screen bg-transparent text-[#2b2721] pb-16 admin-sketchbook-theme">
      {/* Main Tabs Navigation */}
      <div className="max-w-7xl mx-auto px-4 pt-6">
        {/* Toast Notification */}
        {notification.msg && (
          <div
            className={`mb-6 p-4 rounded-xl border flex items-center gap-2.5 text-sm font-semibold shadow-sm ${notification.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/85 border-emerald-300 dark:border-emerald-500/40 text-emerald-900 dark:text-emerald-300'
                : 'bg-red-50 dark:bg-red-950/85 border-red-300 dark:border-red-500/40 text-red-900 dark:text-red-300'
              }`}
          >
            {notification.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 flex-shrink-0 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <AlertCircle className="w-5 h-5 flex-shrink-0 text-red-600 dark:text-red-400" />
            )}
            <span>{notification.msg}</span>
          </div>
        )}

        {/* Tab Buttons (Tự xuống dòng gọn gàng trên mọi màn hình, tránh kẹt thanh scroll ngang) */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 p-1.5 rounded-2xl bg-slate-800 border border-slate-700 mb-6">
          <button
            type="button"
            onClick={() => setActiveTab('approvals')}
            className={`no-ripple no-motion shrink-0 px-3.5 sm:px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${activeTab === 'approvals'
                ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
              }`}
          >
            <Clock className="w-4 h-4 shrink-0" />
            <span>Duyệt hồ sơ quán ({pendingApprovalsCount})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('stores')}
            className={`no-ripple no-motion shrink-0 px-3.5 sm:px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${activeTab === 'stores'
                ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
              }`}
          >
            <Store className="w-4 h-4 shrink-0" />
            <span>Danh sách các quán</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('users')}
            className={`no-ripple no-motion shrink-0 px-3.5 sm:px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${activeTab === 'users'
                ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
              }`}
          >
            <Users className="w-4 h-4 shrink-0" />
            <span>Quản lý tài khoản</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('vouchers')}
            className={`no-ripple no-motion shrink-0 px-3.5 sm:px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${activeTab === 'vouchers'
                ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
              }`}
          >
            <Ticket className="w-4 h-4 shrink-0" />
            <span>Quản lý Voucher</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('roulette')}
            className={`no-ripple no-motion shrink-0 px-3.5 sm:px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${activeTab === 'roulette'
                ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
              }`}
          >
            <Zap className="w-4 h-4 text-amber-300 shrink-0" />
            <span>Hòm Quay Món Ngon ({rouletteConfig.length || 0})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('deliveries')}
            className={`no-ripple no-motion shrink-0 px-3.5 sm:px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${activeTab === 'deliveries'
                ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
              }`}
          >
            <Bike className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>Điều phối Giao hàng</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('withdrawals')}
            className={`no-ripple no-motion shrink-0 px-3.5 sm:px-4 py-2 rounded-xl font-bold text-xs flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${activeTab === 'withdrawals'
                ? 'bg-gradient-to-r from-orange-500 to-amber-500 text-white shadow-md'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
              }`}
          >
            <Wallet className="w-4 h-4 text-amber-300 shrink-0" />
            <span>Yêu cầu rút tiền</span>
            {pendingWithdrawalsCount > 0 && (
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                  activeTab === 'withdrawals'
                    ? 'bg-white/25 text-white'
                    : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                }`}
              >
                {pendingWithdrawalsCount}
              </span>
            )}
          </button>
        </div>

        {/* ================================================================= */}
        {/* TAB 1: DUYỆT HỒ SƠ QUÁN (PENDING APPROVALS) */}
        {/* ================================================================= */}
        {activeTab === 'approvals' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-white">Hồ sơ quán chờ xét duyệt</h2>
                <p className="text-xs text-slate-400 mt-0.5">Kiểm tra thông tin giấy tờ, CCCD và phê duyệt quán mới mở</p>
              </div>
              <button
                onClick={fetchStores}
                className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold border border-slate-700 flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${storesLoading ? 'animate-spin' : ''}`} /> Làm mới
              </button>
            </div>

            {storesLoading ? (
              <div className="py-16 text-center text-slate-400">
                <RefreshCw className="w-8 h-8 mx-auto animate-spin text-orange-500 mb-2" />
                <p className="text-sm">Đang tải danh sách chờ duyệt...</p>
              </div>
            ) : stores.filter((s) => s.status === 'PENDING').length === 0 ? (
              <div className="py-16 text-center rounded-2xl bg-slate-800/60 border border-slate-700/60">
                <CheckCircle2 className="w-12 h-12 mx-auto text-emerald-400 mb-2" />
                <h3 className="text-base font-bold text-white">Không có hồ sơ nào đang chờ duyệt</h3>
                <p className="text-xs text-slate-400 mt-1">Tất cả các quán đăng ký mới đã được xử lý hoàn tất!</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {stores
                  .filter((s) => s.status === 'PENDING')
                  .map((st) => (
                    <div
                      key={st._id}
                      className="p-5 rounded-2xl bg-slate-800/80 border border-slate-700 hover:border-orange-500/50 transition-all flex flex-col justify-between"
                    >
                      <div className="space-y-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-3">
                            <img
                              src={st.image || 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?auto=format&fit=crop&w=150&q=80'}
                              alt={st.name}
                              className="w-14 h-14 rounded-xl object-cover border border-slate-700"
                            />
                            <div>
                              <h3 className="font-bold text-white text-base leading-snug">{st.name}</h3>
                              <p className="text-xs text-slate-400 line-clamp-1">{st.address}</p>
                              <span className="inline-block mt-1 px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-400 text-[10px] font-bold border border-amber-500/30">
                                CHỜ DUYỆT
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 p-3 rounded-xl bg-slate-900/60 border border-slate-700/40 text-xs">
                          <div>
                            <span className="text-slate-500">Đại diện:</span>{' '}
                            <strong className="text-slate-300">{st.representativeName || 'N/A'}</strong>
                          </div>
                          <div>
                            <span className="text-slate-500">SĐT:</span>{' '}
                            <strong className="text-slate-300">{st.phone || st.repPhone || 'N/A'}</strong>
                          </div>
                          <div>
                            <span className="text-slate-500">Ngân hàng:</span>{' '}
                            <strong className="text-slate-300">{st.bankName || 'N/A'}</strong>
                          </div>
                          <div>
                            <span className="text-slate-500">Danh nghĩa:</span>{' '}
                            <strong className="text-orange-400">
                              {st.merchantType === 'ENTERPRISE' ? 'Doanh nghiệp' : st.merchantType === 'HOUSEHOLD' ? 'Hộ kinh doanh' : 'Cá nhân'}
                            </strong>
                          </div>
                        </div>
                      </div>

                      <div className="mt-4 pt-3 border-t border-slate-700/60 flex items-center justify-end gap-2">
                        <button
                          onClick={() => {
                            setSelectedStore(st);
                            setAdminReviewStep(1);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-xs font-semibold text-slate-200 transition-colors flex items-center gap-1.5"
                        >
                          <FileText className="w-3.5 h-3.5 text-orange-400" /> Xem hồ sơ 5 mục
                        </button>
                        <button
                          onClick={() => {
                            setSelectedStore(st);
                            setShowRejectModal(true);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-red-300 text-xs font-semibold border border-red-500/30 transition-colors"
                        >
                          Từ chối
                        </button>
                        <button
                          onClick={() => handleApproveStore(st._id)}
                          className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md shadow-emerald-600/20 transition-all"
                        >
                          Phê duyệt ngay
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            )}

            {/* Phân trang cho Danh sách hồ sơ chờ duyệt (Tab 1) */}
            <Pagination
              currentPage={storePage}
              totalPages={Math.ceil(storeTotal / storeLimit) || 1}
              totalItems={storeTotal}
              pageSize={storeLimit}
              pageSizeOptions={[6, 12, 24]}
              onPageSizeChange={(lim) => {
                setStoreLimit(lim);
                setStorePage(1);
              }}
              itemLabel="hồ sơ"
              theme={isDark ? 'dark' : 'light'}
              onPageChange={(p) => setStorePage(p)}
              className="mt-4"
            />
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 2: QUẢN LÝ TẤT CẢ CÁC QUÁN (STORE CRUD, FILTER, SORT, PAGINATION) */}
        {/* ================================================================= */}
        {activeTab === 'stores' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-white">Quản lý danh sách các quán</h2>
                <p className="text-xs text-slate-400 mt-0.5">Tổng số {storeTotal} quán trong hệ thống</p>
              </div>
              <button
                onClick={handleOpenCreateStore}
                className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white text-xs font-bold shadow-md shadow-orange-600/20 flex items-center gap-1.5 transition-all"
              >
                <Plus className="w-4 h-4" /> Thêm quán mới
              </button>
            </div>

            {/* Filter & Search Bar */}
            <div className="p-4 rounded-2xl bg-slate-800 border border-slate-700 flex flex-col sm:flex-row items-center gap-3">
              <form onSubmit={handleSearchStores} className="flex-1 w-full flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={storeSearch}
                    onChange={(e) => setStoreSearch(e.target.value)}
                    placeholder="Tìm theo tên quán, địa chỉ, số điện thoại..."
                    className="w-full pl-10 pr-4 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-orange-500"
                  />
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-bold text-slate-200"
                >
                  Tìm kiếm
                </button>
              </form>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <select
                  value={storeStatusFilter}
                  onChange={(e) => {
                    setStoreStatusFilter(e.target.value);
                    setStorePage(1);
                  }}
                  className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-200 focus:outline-none"
                >
                  <option value="ALL">Tất cả trạng thái</option>
                  <option value="ACTIVE">Đang hoạt động (ACTIVE)</option>
                  <option value="PENDING">Chờ duyệt (PENDING)</option>
                  <option value="BANNED">Đã bị khóa (BANNED)</option>
                  <option value="REJECTED">Bị từ chối (REJECTED)</option>
                </select>

                <select
                  value={`${storeSortBy}:${storeSortOrder}`}
                  onChange={(e) => {
                    const [f, o] = e.target.value.split(':');
                    setStoreSortBy(f);
                    setStoreSortOrder(o);
                  }}
                  className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-200 focus:outline-none"
                >
                  <option value="createdAt:desc">Mới nhất</option>
                  <option value="createdAt:asc">Cũ nhất</option>
                  <option value="name:asc">Tên A-Z</option>
                  <option value="rating:desc">Đánh giá cao nhất</option>
                </select>
              </div>
            </div>

            {/* Stores Table */}
            <div className="rounded-2xl bg-slate-800 border border-slate-700 overflow-hidden shadow-lg">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/60 border-b border-slate-700 text-slate-400 font-bold uppercase tracking-wider">
                    <tr>
                      <th className="py-3 px-4">Quán ăn</th>
                      <th className="py-3 px-4">Địa chỉ & Liên hệ</th>
                      <th className="py-3 px-4">Trạng thái</th>
                      <th className="py-3 px-4">Đánh giá</th>
                      <th className="py-3 px-4 text-right">Hành động</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-700/60">
                    {stores.map((st) => (
                      <tr key={st._id} className="hover:bg-slate-700/30 transition-colors">
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-3">
                            <img
                              src={st.image || 'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?auto=format&fit=crop&w=100&q=80'}
                              alt={st.name}
                              className="w-10 h-10 rounded-xl object-cover border border-slate-700 flex-shrink-0"
                            />
                            <div>
                              <div className="font-bold text-white">{st.name}</div>
                              <div className="text-[11px] text-slate-400">
                                {st.menuItems?.length || 0} món trong thực đơn
                              </div>
                              {st.ownerInfo ? (
                                <div className="text-[10px] text-cyan-300/90 mt-0.5 flex items-center gap-1 flex-wrap">
                                  <span>Chủ quán: {st.ownerInfo.name} ({st.ownerInfo.email})</span>
                                  {st.ownerInfo.isActive === false && (
                                    <span className="px-1.5 py-0.2 rounded bg-red-500/20 text-red-300 border border-red-500/30 font-bold">
                                      TK bị khóa
                                    </span>
                                  )}
                                </div>
                              ) : st.ownerId ? (
                                <div className="text-[10px] text-slate-500 mt-0.5 font-mono">
                                  Owner ID: {String(st.ownerId).slice(-6)}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-slate-300 line-clamp-1">{st.address}</div>
                          <div className="text-[11px] text-slate-400">{st.phone || 'Chưa cập nhật SĐT'}</div>
                        </td>
                        <td className="py-3 px-4">
                          {(st.status === 'BANNED' || st.status === 'LOCKED' || st.banInfo?.isBanned) && (
                            <span className="px-2 py-0.5 rounded-full bg-red-600/30 text-red-300 font-bold border border-red-500/50 text-[10px] flex items-center gap-1 w-fit">
                              <Lock className="w-2.5 h-2.5" /> BỊ KHÓA
                            </span>
                          )}
                          {st.status === 'ACTIVE' && !st.banInfo?.isBanned && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 font-bold border border-emerald-500/30 text-[10px]">
                              ACTIVE
                            </span>
                          )}
                          {st.status === 'PENDING' && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-400 font-bold border border-amber-500/30 text-[10px]">
                              PENDING
                            </span>
                          )}
                          {st.status === 'REJECTED' && (
                            <span className="px-2 py-0.5 rounded-full bg-red-500/20 text-red-400 font-bold border border-red-500/30 text-[10px]">
                              REJECTED
                            </span>
                          )}
                          {!st.status && (
                            <span className="px-2 py-0.5 rounded-full bg-slate-500/20 text-slate-400 font-bold text-[10px]">
                              ACTIVE (Mặc định)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-amber-400 font-bold">
                            {st.review_count > 0 || st.rating > 0 ? `★ ${Number(st.rating).toFixed(1)}` : 'Chưa có ĐG'}
                          </div>
                          <div className="text-[11px] text-emerald-400 font-semibold mt-0.5 flex items-center gap-1">
                            <Wallet className="w-3 h-3" />
                            <span>
                              {formatVND(
                                !(st.walletTransactions?.length) &&
                                  !(st.payouts?.length) &&
                                  st.wallet?.availableBalance === 1368922
                                  ? 0
                                  : st.wallet?.availableBalance || 0
                              )}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <button
                              onClick={() => handleOpenGrantModal(st)}
                              className="p-1.5 rounded-lg text-emerald-400 hover:text-emerald-300 hover:bg-slate-700 transition-colors"
                              title="Tặng tiền / Cấp số dư Ví đối tác cho quán"
                            >
                              <Gift className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => {
                                setSelectedStore(st);
                                setAdminReviewStep(1);
                              }}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-400 hover:bg-slate-700 transition-colors"
                              title="Xem chi tiết hồ sơ 5 mục"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {st.status === 'ACTIVE' && !st.banInfo?.isBanned && (
                              <>
                                <button
                                  onClick={() => handleOpenWarnModal(st)}
                                  className="p-1.5 rounded-lg text-amber-400/80 hover:text-amber-300 hover:bg-slate-700 transition-colors"
                                  title="Gửi cảnh báo tới chủ quán"
                                >
                                  <AlertCircle className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={() => handleOpenBanModal(st)}
                                  className="p-1.5 rounded-lg text-red-400/80 hover:text-red-300 hover:bg-slate-700 transition-colors"
                                  title="Khóa quán có thời hạn"
                                >
                                  <Lock className="w-4 h-4" />
                                </button>
                              </>
                            )}
                            {(st.status === 'BANNED' || st.status === 'LOCKED' || st.banInfo?.isBanned) && (
                              <button
                                onClick={() => handleUnbanStore(st._id)}
                                className="p-1.5 rounded-lg text-emerald-400/80 hover:text-emerald-300 hover:bg-slate-700 transition-colors"
                                title="Mở khóa quán ngay"
                              >
                                <CheckCircle2 className="w-4 h-4" />
                              </button>
                            )}
                            <button
                              onClick={() => handleOpenEditStore(st)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-orange-400 hover:bg-slate-700"
                              title="Sửa thông tin quán"
                            >
                              <Edit className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleDeleteStore(st._id, st.name)}
                              className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-700"
                              title="Xóa quán"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Pagination cho Tab 2 (Quản lý các quán) */}
              <div className="p-4 border-t border-slate-700">
                <Pagination
                  currentPage={storePage}
                  totalPages={Math.ceil(storeTotal / storeLimit) || 1}
                  totalItems={storeTotal}
                  pageSize={storeLimit}
                  pageSizeOptions={[6, 10, 20, 50]}
                  onPageSizeChange={(lim) => {
                    setStoreLimit(lim);
                    setStorePage(1);
                  }}
                  itemLabel="quán ăn"
                  theme={isDark ? 'dark' : 'light'}
                  onPageChange={(p) => setStorePage(p)}
                />
              </div>
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 3: QUẢN LÝ DANH SÁCH TÀI KHOẢN (USER MANAGEMENT) */}
        {/* ================================================================= */}
        {activeTab === 'users' && (() => {
          // Lọc phòng vệ theo đúng trạng thái thực tế của từng tài khoản để không bao giờ hiển thị nhầm tab
          const visibleUsers = (users || []).filter((u) => {
            const isDeleted = Boolean(u.deletedAt);
            if (userViewTab === 'deleted') return isDeleted;
            if (userViewTab === 'locked') return !isDeleted && u.isActive === false;
            return !isDeleted && u.isActive !== false;
          });

          return (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-[#2b2721] dark:text-[#ede6d8]">Quản lý danh sách tài khoản</h2>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#2b2721]/70 dark:text-[#ede6d8]/70 mt-1">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    Đang hoạt động: <strong className="text-emerald-700 dark:text-emerald-400">{userCounts.active}</strong>
                  </span>
                  <span className="opacity-40">•</span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-amber-500" />
                    Đang bị khóa: <strong className="text-amber-700 dark:text-amber-400">{userCounts.locked}</strong>
                  </span>
                  <span className="opacity-40">•</span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 rounded-full bg-rose-500" />
                    Đã xóa (chờ 7 ngày): <strong className="text-rose-700 dark:text-rose-400">{userCounts.deleted}</strong>
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => fetchUsers()}
                  disabled={usersLoading}
                  className="px-3.5 py-2 rounded-xl bg-[#fffdfa] dark:bg-[#24201b] hover:bg-[#f2ece1] dark:hover:bg-[#2e2822] text-[#2b2721] dark:text-[#ede6d8] border border-[rgba(43,39,33,0.16)] dark:border-[rgba(240,234,224,0.14)] text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-60"
                  title="Tải lại danh sách tài khoản"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${usersLoading ? 'animate-spin text-orange-500' : ''}`} />
                  <span>Làm mới</span>
                </button>
                <button
                  type="button"
                  onClick={handleOpenCreateUser}
                  className="px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-white text-xs font-bold shadow-md shadow-orange-600/20 flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> Thêm tài khoản mới
                </button>
              </div>
            </div>

            {/* Cấu hình Bảo mật: Bật/Tắt xác minh số điện thoại SMS OTP */}
            <div className="p-4 sm:p-5 rounded-2xl bg-[#fffdfa]/95 dark:bg-[#1e1b18] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] shadow-xs flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div className="flex items-start gap-3.5">
                <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${phoneVerifConfig.required
                    ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400'
                    : 'bg-amber-500/10 border-amber-500/20 text-amber-700 dark:text-amber-400'
                  }`}>
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-bold text-[#2b2721] dark:text-[#ede6d8]">
                      Xác thực số điện thoại qua SMS OTP (Firebase Phone Auth)
                    </h3>
                    {phoneVerifConfig.required ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                        <CheckCircle2 className="w-3.5 h-3.5" /> ĐANG BẬT
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">
                        <AlertTriangle className="w-3.5 h-3.5" /> ĐANG TẮT — Chế độ kiểm thử
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#2b2721]/70 dark:text-[#ede6d8]/70 mt-1 max-w-2xl leading-relaxed">
                    {phoneVerifConfig.required
                      ? 'Hệ thống đang bắt buộc người dùng xác thực mã OTP gửi về SMS điện thoại khi đăng ký tài khoản mới để chống SĐT rác.'
                      : 'Chế độ kiểm thử đang bật: Người dùng có thể nhập số điện thoại và đăng ký tài khoản trực tiếp mà không cần mã OTP SMS Firebase.'}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 self-end md:self-center shrink-0 pt-2 md:pt-0">
                <span className="text-xs font-semibold text-[#2b2721]/80 dark:text-[#ede6d8]/80">
                  {phoneVerifConfig.required ? 'Bắt buộc OTP' : 'Bỏ qua OTP'}
                </span>
                <button
                  type="button"
                  disabled={togglingPhoneVerif || phoneVerifConfig.loading}
                  onClick={handleTogglePhoneVerification}
                  title={phoneVerifConfig.required ? 'Nhấn để tắt xác minh SĐT (chế độ kiểm thử)' : 'Nhấn để bật bắt buộc xác minh SĐT'}
                  aria-label="Chuyển đổi trạng thái xác minh số điện thoại"
                  className={`relative inline-flex h-7 w-14 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-[#9a6a3e]/50 ${phoneVerifConfig.required ? 'bg-[#9a6a3e]' : 'bg-[#d8cfbe] dark:bg-stone-700'
                    } ${togglingPhoneVerif || phoneVerifConfig.loading ? 'opacity-60 cursor-not-allowed' : ''}`}
                >
                  <span
                    className={`pointer-events-none flex items-center justify-center h-6 w-6 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${phoneVerifConfig.required ? 'translate-x-7' : 'translate-x-0'
                      }`}
                  >
                    {togglingPhoneVerif ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-orange-600" />
                    ) : phoneVerifConfig.required ? (
                      <Check className="w-3.5 h-3.5 text-orange-600" />
                    ) : (
                      <X className="w-3.5 h-3.5 text-slate-500" />
                    )}
                  </span>
                </button>
              </div>
            </div>

            {/* Sub-tabs: Hoạt động / Bị khóa / Đã xóa (7 ngày) */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleSwitchUserViewTab('active')}
                className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 border transition cursor-pointer ${
                  userViewTab === 'active'
                    ? 'bg-emerald-50 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 border-emerald-400 dark:border-emerald-500/50 shadow-sm'
                    : 'bg-[#fffdfa] dark:bg-[#24201b] text-[#2b2721]/75 dark:text-[#ede6d8]/75 border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] hover:border-emerald-400/70 dark:hover:border-emerald-500/40 hover:text-emerald-800 dark:hover:text-emerald-300'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>Đang hoạt động</span>
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                  userViewTab === 'active'
                    ? 'bg-emerald-600/15 dark:bg-emerald-400/20 text-emerald-900 dark:text-emerald-200'
                    : 'bg-[#f2ece1] dark:bg-stone-800 text-[#2b2721]/75 dark:text-[#ede6d8]/75'
                }`}>
                  {userCounts.active}
                </span>
              </button>
              <button
                type="button"
                onClick={() => handleSwitchUserViewTab('locked')}
                className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 border transition cursor-pointer ${
                  userViewTab === 'locked'
                    ? 'bg-amber-50 dark:bg-amber-500/20 text-amber-900 dark:text-amber-300 border-amber-400 dark:border-amber-500/50 shadow-sm'
                    : 'bg-[#fffdfa] dark:bg-[#24201b] text-[#2b2721]/75 dark:text-[#ede6d8]/75 border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] hover:border-amber-400/70 dark:hover:border-amber-500/40 hover:text-amber-900 dark:hover:text-amber-300'
                }`}
              >
                <Lock className="w-3.5 h-3.5 shrink-0" />
                <span>Tài khoản bị khóa</span>
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                  userViewTab === 'locked'
                    ? 'bg-amber-600/15 dark:bg-amber-400/20 text-amber-950 dark:text-amber-200'
                    : 'bg-[#f2ece1] dark:bg-stone-800 text-[#2b2721]/75 dark:text-[#ede6d8]/75'
                }`}>
                  {userCounts.locked}
                </span>
              </button>
              <button
                type="button"
                onClick={() => handleSwitchUserViewTab('deleted')}
                className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 border transition cursor-pointer ${
                  userViewTab === 'deleted'
                    ? 'bg-rose-50 dark:bg-rose-500/20 text-rose-800 dark:text-rose-200 border-rose-400 dark:border-rose-500/50 shadow-sm'
                    : 'bg-[#fffdfa] dark:bg-[#24201b] text-[#2b2721]/75 dark:text-[#ede6d8]/75 border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] hover:border-rose-400/70 dark:hover:border-rose-500/40 hover:text-rose-800 dark:hover:text-rose-200'
                }`}
              >
                <Trash2 className="w-3.5 h-3.5 shrink-0" />
                <span>Tài khoản đã xóa — Khôi phục 7 ngày</span>
                <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                  userViewTab === 'deleted'
                    ? 'bg-rose-600/15 dark:bg-rose-400/20 text-rose-900 dark:text-rose-100'
                    : 'bg-[#f2ece1] dark:bg-stone-800 text-[#2b2721]/75 dark:text-[#ede6d8]/75'
                }`}>
                  {userCounts.deleted}
                </span>
              </button>
            </div>

            {userViewTab === 'locked' && (
              <div className="p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-500/40 text-amber-950 dark:text-amber-200 text-xs flex items-start gap-2.5 leading-relaxed">
                <Lock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Danh sách các tài khoản đang bị tạm khóa hoặc khóa vô thời hạn. Tài khoản khóa có thời hạn sẽ <strong>tự động mở khóa</strong> khi hết hạn, hoặc Admin có thể bấm <strong>Mở khóa</strong> ngay lập tức.
                </span>
              </div>
            )}

            {userViewTab === 'deleted' && (
              <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/35 border border-rose-300 dark:border-rose-500/40 text-rose-950 dark:text-rose-200 text-xs flex items-start gap-2.5 leading-relaxed">
                <Clock className="w-4 h-4 text-rose-700 dark:text-rose-400 shrink-0 mt-0.5" />
                <span>
                  Các tài khoản trong danh sách này được giữ tối đa <strong>7 ngày</strong> để Admin khôi phục nếu lỡ xóa nhầm (kèm cửa hàng liên kết). Quá 7 ngày hệ thống sẽ tự động xóa vĩnh viễn khỏi database.
                </span>
              </div>
            )}

            {/* User Search & Filter */}
            <div className="p-4 rounded-2xl bg-[#fffdfa]/95 dark:bg-[#1e1b18] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] shadow-xs flex flex-col sm:flex-row items-center gap-3">
              <form onSubmit={handleSearchUsers} className="flex-1 w-full flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#2b2721]/45 dark:text-[#ede6d8]/45" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    placeholder="Tìm theo tên, email, số điện thoại..."
                    className="w-full pl-10 pr-4 py-2 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-xs text-[#2b2721] dark:text-[#ede6d8] placeholder:text-[#2b2721]/45 dark:placeholder:text-[#ede6d8]/45 focus:outline-none focus:border-orange-500"
                  />
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#f2ece1] dark:bg-[#2a241e] hover:bg-[#e7decb] dark:hover:bg-[#352d25] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.14)] text-xs font-bold text-[#2b2721] dark:text-[#ede6d8] transition-colors cursor-pointer shrink-0"
                >
                  Tìm kiếm
                </button>
              </form>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <select
                  value={userRoleFilter}
                  onChange={(e) => {
                    setUserRoleFilter(e.target.value);
                    setUserPage(1);
                  }}
                  className="px-3 py-2 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-xs text-[#2b2721] dark:text-[#ede6d8] focus:outline-none"
                >
                  <option value="ALL">Tất cả vai trò</option>
                  <option value="USER">USER (Người dùng / Chủ quán)</option>
                  <option value="ADMIN">ADMIN (Quản trị viên)</option>
                </select>

                <select
                  value={`${userSortBy}:${userSortOrder}`}
                  onChange={(e) => {
                    const [f, o] = e.target.value.split(':');
                    setUserSortBy(f);
                    setUserSortOrder(o);
                  }}
                  className="px-3 py-2 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-xs text-[#2b2721] dark:text-[#ede6d8] focus:outline-none"
                >
                  <option value="createdAt:desc">Mới tạo nhất</option>
                  <option value="createdAt:asc">Cũ nhất</option>
                  <option value="name:asc">Tên A-Z</option>
                  <option value="email:asc">Email A-Z</option>
                </select>
              </div>
            </div>

            {/* Users Table */}
            <div className="rounded-2xl bg-[#fffdfa]/95 dark:bg-[#1e1b18] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.12)] overflow-hidden shadow-md">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-[#f2ece1] dark:bg-[#24201b] border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] text-[#2b2721]/80 dark:text-[#ede6d8]/80 font-bold uppercase tracking-wider">
                    <tr>
                      <th className="py-3.5 px-4">Người dùng</th>
                      <th className="py-3.5 px-4">Vai trò (Role)</th>
                      <th className="py-3.5 px-4">Cửa hàng</th>
                      <th className="py-3.5 px-4">Trạng thái</th>
                      <th className="py-3.5 px-4 text-right">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[rgba(43,39,33,0.08)] dark:divide-[rgba(240,234,224,0.08)]">
                    {usersLoading && visibleUsers.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-12 text-center text-[#2b2721]/65 dark:text-[#ede6d8]/65 text-xs">
                          <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-orange-500" />
                          <span>
                            {userViewTab === 'deleted'
                              ? 'Đang tải danh sách tài khoản đã xóa...'
                              : userViewTab === 'locked'
                              ? 'Đang tải danh sách tài khoản bị khóa...'
                              : 'Đang tải danh sách tài khoản...'}
                          </span>
                        </td>
                      </tr>
                    ) : visibleUsers.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-12 text-center text-[#2b2721]/65 dark:text-[#ede6d8]/65 text-xs">
                          <div className="flex flex-col items-center justify-center gap-1.5">
                            {userViewTab === 'locked' ? (
                              <>
                                <Lock className="w-6 h-6 text-amber-600/70 dark:text-amber-400/70 mb-0.5" />
                                <p className="font-semibold text-[#2b2721] dark:text-[#ede6d8]">Hiện không có tài khoản nào đang bị khóa.</p>
                                <p className="text-[11px] opacity-75">Khi Admin khóa tài khoản, hồ sơ sẽ xuất hiện tại đây kèm thời hạn mở khóa.</p>
                              </>
                            ) : userViewTab === 'deleted' ? (
                              <>
                                <Trash2 className="w-6 h-6 text-rose-600/70 dark:text-rose-400/70 mb-0.5" />
                                <p className="font-semibold text-[#2b2721] dark:text-[#ede6d8]">Thùng rác trống — chưa có tài khoản nào bị xóa trong 7 ngày qua.</p>
                                <p className="text-[11px] opacity-75">Các tài khoản bị xóa mềm sẽ được lưu tại đây 7 ngày để khôi phục nếu cần.</p>
                              </>
                            ) : (
                              <>
                                <Users className="w-6 h-6 text-[#2b2721]/40 dark:text-[#ede6d8]/40 mb-0.5" />
                                <p className="font-semibold text-[#2b2721] dark:text-[#ede6d8]">Không tìm thấy tài khoản phù hợp.</p>
                                {(userSearch || userRoleFilter !== 'ALL') && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setUserSearch('');
                                      setUserRoleFilter('ALL');
                                      setUserPage(1);
                                      fetchUsers({ page: 1, search: '', role: 'ALL' });
                                    }}
                                    className="mt-1 px-3 py-1 rounded-lg bg-orange-50 dark:bg-orange-500/20 text-orange-700 dark:text-orange-300 border border-orange-300 dark:border-orange-500/40 text-[11px] font-bold cursor-pointer"
                                  >
                                    Xóa bộ lọc tìm kiếm
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ) : visibleUsers.map((u) => {
                      const linkedStore =
                        u.linkedStore ||
                        (stores || []).find(
                          (st) =>
                            String(st.ownerId) === String(u._id) ||
                            (st.repEmail && st.repEmail.toLowerCase().trim() === (u.email || '').toLowerCase().trim())
                        );
                      const storePhone = linkedStore?.phone || linkedStore?.repPhone || '';
                      const displayPhone = u.phone || storePhone || '';
                      const isDeletedUser = Boolean(u.deletedAt);
                      const isLockedUser = !isDeletedUser && u.isActive === false;

                      return (
                        <tr key={u._id} className="hover:bg-[#f2ece1]/55 dark:hover:bg-[#2d261e]/45 transition-colors">
                          <td className="py-3.5 px-4">
                            <div className="font-bold text-[#2b2721] dark:text-[#ede6d8]">{u.name}</div>
                            <div className="text-[11px] text-[#2b2721]/65 dark:text-[#ede6d8]/65">{u.email}</div>
                            {displayPhone ? (
                              <div className="text-[11px] text-[#2b2721]/80 dark:text-[#ede6d8]/80 flex items-center gap-1.5 mt-0.5 font-mono flex-wrap">
                                <Phone className="w-3 h-3 text-orange-600 dark:text-orange-400 shrink-0" />
                                <span className="font-semibold">{displayPhone}</span>
                                {u.phoneVerified && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 border border-emerald-300 dark:border-emerald-500/35 font-sans font-bold">
                                    ✓ SMS
                                  </span>
                                )}
                                {!u.phone && storePhone && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-orange-100 dark:bg-orange-500/20 text-orange-800 dark:text-orange-300 border border-orange-300 dark:border-orange-500/35 font-sans">
                                    SĐT Quán liên kết
                                  </span>
                                )}
                              </div>
                            ) : (
                              <div className="text-[10px] text-[#2b2721]/45 dark:text-[#ede6d8]/45 italic mt-0.5">Chưa cập nhật SĐT</div>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            {u.role === 'ADMIN' ? (
                              <span className="px-2.5 py-0.5 rounded-full bg-rose-100 dark:bg-rose-500/20 text-rose-800 dark:text-rose-300 font-bold border border-rose-300 dark:border-rose-500/40 text-[10px]">
                                ADMIN
                              </span>
                            ) : (
                              <span className="px-2.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-500/20 text-blue-800 dark:text-blue-300 font-bold border border-blue-300 dark:border-blue-500/40 text-[10px]">
                                USER
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            {linkedStore ? (
                              <div>
                                <div className="text-emerald-700 dark:text-emerald-400 font-bold flex items-center gap-1">
                                  <Store className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                  <span className="truncate max-w-[180px]">{linkedStore.name}</span>
                                </div>
                                {storePhone && (
                                  <div className="text-[10px] text-[#2b2721]/65 dark:text-[#ede6d8]/65 font-mono flex items-center gap-1 mt-0.5">
                                    <Phone className="w-2.5 h-2.5 opacity-60 shrink-0" /> {storePhone}
                                  </div>
                                )}
                              </div>
                            ) : u.has_store ? (
                              <span className="text-emerald-700 dark:text-emerald-400 font-bold">✓ Đã có quán</span>
                            ) : (
                              <span className="text-[#2b2721]/50 dark:text-[#ede6d8]/50">Chưa tạo quán</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            {isDeletedUser ? (
                              <div className="space-y-1">
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border bg-rose-100 dark:bg-rose-500/20 text-rose-800 dark:text-rose-200 border-rose-300 dark:border-rose-500/40">
                                  <Trash2 className="w-3 h-3 shrink-0" /> Đã xóa • {formatPurgeCountdown(u.purgeAt)}
                                </span>
                                {u.deletedAt && (
                                  <div className="text-[10px] text-[#2b2721]/70 dark:text-[#ede6d8]/70">
                                    Xóa lúc: {new Date(u.deletedAt).toLocaleString('vi-VN')}
                                  </div>
                                )}
                                {u.purgeAt && (
                                  <div className="text-[10px] font-medium text-rose-700 dark:text-rose-300">
                                    Xóa vĩnh viễn: {new Date(u.purgeAt).toLocaleString('vi-VN')}
                                  </div>
                                )}
                              </div>
                            ) : isLockedUser ? (
                              <div className="space-y-1 max-w-[270px]">
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border bg-amber-100 dark:bg-amber-500/20 text-amber-900 dark:text-amber-200 border-amber-300 dark:border-amber-500/40">
                                  <Lock className="w-3 h-3 shrink-0" /> Bị khóa ({u.lockIsPermanent || !u.lockedUntil ? 'Vô thời hạn' : u.lockDurationLabel || 'Có thời hạn'})
                                </span>
                                {u.lockedUntil && !u.lockIsPermanent && (
                                  <div className="text-[10px] font-medium text-amber-800 dark:text-amber-300">
                                    Mở lại lúc: {new Date(u.lockedUntil).toLocaleString('vi-VN')}
                                  </div>
                                )}
                                {(u.lockReason || u.lockComment) && (
                                  <div className="text-[10px] text-[#2b2721]/80 dark:text-[#ede6d8]/80 leading-relaxed">
                                    <span className="font-bold text-[#2b2721] dark:text-[#ede6d8]">Lý do:</span> {u.lockReason}
                                    {u.lockComment && u.lockComment !== u.lockReason && (
                                      <span className="block opacity-75 italic mt-0.5">“{u.lockComment}”</span>
                                    )}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold border bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 border-emerald-300 dark:border-emerald-500/40">
                                ● Đang hoạt động
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5 flex-wrap">
                              {isDeletedUser ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleRestoreUser(u)}
                                    className="px-2.5 py-1.5 rounded-lg bg-emerald-100 dark:bg-emerald-600/25 hover:bg-emerald-600 dark:hover:bg-emerald-600 text-emerald-900 dark:text-emerald-200 hover:text-white border border-emerald-400 dark:border-emerald-500/45 text-[11px] font-bold flex items-center gap-1 transition cursor-pointer"
                                    title="Khôi phục tài khoản & cửa hàng liên kết"
                                  >
                                    <RotateCcw className="w-3.5 h-3.5" /> Khôi phục
                                  </button>
                                  <button
                                    type="button"
                                    disabled={u._id === user?.id}
                                    onClick={() => handleDeleteUser(u._id, u.email, linkedStore?.name || '', { permanent: true })}
                                    className="px-2.5 py-1.5 rounded-lg bg-rose-100 dark:bg-rose-600/25 hover:bg-rose-600 dark:hover:bg-rose-600 text-rose-800 dark:text-rose-200 hover:text-white border border-rose-400 dark:border-rose-500/45 text-[11px] font-bold flex items-center gap-1 transition cursor-pointer disabled:opacity-25"
                                    title="Xóa vĩnh viễn khỏi database"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" /> Xóa vĩnh viễn
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleOpenEditUser(u)}
                                    className="p-1.5 rounded-lg text-[#2b2721]/70 dark:text-[#ede6d8]/70 hover:text-orange-700 dark:hover:text-orange-400 hover:bg-orange-100/80 dark:hover:bg-orange-500/15 cursor-pointer transition-colors"
                                    title="Sửa tài khoản"
                                  >
                                    <Edit className="w-4 h-4" />
                                  </button>
                                  {!isLockedUser ? (
                                    <button
                                      type="button"
                                      disabled={u._id === user?.id}
                                      onClick={() => handleOpenLockUserModal(u)}
                                      className="p-1.5 rounded-lg text-[#2b2721]/70 dark:text-[#ede6d8]/70 hover:text-amber-800 dark:hover:text-amber-300 hover:bg-amber-100/80 dark:hover:bg-amber-500/15 disabled:opacity-25 cursor-pointer transition-colors"
                                      title="Khóa tài khoản (chọn thời hạn & lý do)"
                                    >
                                      <Lock className="w-4 h-4" />
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => handleUnlockUser(u)}
                                      className="px-2.5 py-1.5 rounded-lg bg-emerald-100 dark:bg-emerald-600/25 hover:bg-emerald-600 dark:hover:bg-emerald-600 text-emerald-900 dark:text-emerald-200 hover:text-white border border-emerald-400 dark:border-emerald-500/45 text-[11px] font-bold flex items-center gap-1 transition cursor-pointer"
                                      title="Mở khóa tài khoản ngay"
                                    >
                                      <Unlock className="w-3.5 h-3.5" /> Mở khóa
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={u._id === user?.id}
                                    onClick={() => handleDeleteUser(u._id, u.email, linkedStore?.name || '')}
                                    className="p-1.5 rounded-lg text-[#2b2721]/70 dark:text-[#ede6d8]/70 hover:text-rose-700 dark:hover:text-rose-400 hover:bg-rose-100/80 dark:hover:bg-rose-500/15 disabled:opacity-25 cursor-pointer transition-colors"
                                    title="Xóa tài khoản (lưu 7 ngày để khôi phục)"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* User Pagination (Tab 3) */}
              {userTotal > 0 && (
                <div className="px-4 pb-4 border-t border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.1)]">
                  <Pagination
                    currentPage={userPage}
                    totalPages={Math.ceil(userTotal / userLimit) || 1}
                    totalItems={userTotal}
                    pageSize={userLimit}
                    pageSizeOptions={[5, 10, 20, 50]}
                    onPageSizeChange={(lim) => {
                      setUserLimit(lim);
                      setUserPage(1);
                    }}
                    itemLabel="tài khoản"
                    theme={isDark ? 'dark' : 'light'}
                    onPageChange={(p) => setUserPage(p)}
                  />
                </div>
              )}
            </div>
          </div>
          );
        })()}

        {/* ================================================================= */}
        {/* TAB 4: QUẢN LÝ VOUCHER & MÃ GIẢM GIÁ (ADMIN VOUCHER PORTAL) */}
        {/* ================================================================= */}
        {activeTab === 'vouchers' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-white flex items-center gap-2">
                  <Ticket className="w-5 h-5 text-orange-400" /> Quản lý Voucher & Khuyến mãi toàn sàn
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Tổng số {voucherTotal} mã giảm giá trên hệ thống (Bao gồm Voucher Sàn và Voucher Quán)
                </p>
              </div>
              <button
                onClick={handleOpenCreateVoucher}
                className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 hover:from-orange-600 hover:to-amber-600 text-white text-xs font-bold shadow-lg shadow-orange-500/20 flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Plus className="w-4 h-4 stroke-[3]" /> Tạo Voucher mới
              </button>
            </div>

            {/* Voucher Search & Filter */}
            <div className="p-4 rounded-2xl bg-slate-800 border border-slate-700 flex flex-col md:flex-row items-center gap-3">
              <form onSubmit={handleSearchVouchers} className="flex-1 w-full flex items-center gap-2">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={voucherSearch}
                    onChange={(e) => setVoucherSearch(e.target.value)}
                    placeholder="Tìm theo mã voucher, tiêu đề..."
                    className="w-full pl-10 pr-4 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-orange-500"
                  />
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-bold text-slate-200 transition"
                >
                  Tìm kiếm
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-2 w-full md:w-auto">
                <select
                  value={voucherIssuerFilter}
                  onChange={(e) => {
                    setVoucherIssuerFilter(e.target.value);
                    setVoucherPage(1);
                  }}
                  className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                >
                  <option value="ALL">Tất cả nguồn phát hành</option>
                  <option value="BANNER">Voucher Banner Popup (Trang chủ)</option>
                  <option value="PLATFORM">Voucher Sàn (Admin)</option>
                  <option value="STORE">Voucher Quán (Store)</option>
                </select>

                <select
                  value={voucherCityFilter}
                  onChange={(e) => {
                    setVoucherCityFilter(e.target.value);
                    setVoucherPage(1);
                  }}
                  className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                >
                  <option value="ALL">Tất cả khu vực</option>
                  {TOP_CITIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </select>

                <select
                  value={voucherStatusFilter}
                  onChange={(e) => {
                    setVoucherStatusFilter(e.target.value);
                    setVoucherPage(1);
                  }}
                  className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                >
                  <option value="ALL">Tất cả trạng thái</option>
                  <option value="ACTIVE">Đang hoạt động (ACTIVE)</option>
                  <option value="DISABLED">Đã tạm ngưng (DISABLED)</option>
                </select>

                <select
                  value={`${voucherSortBy}:${voucherSortOrder}`}
                  onChange={(e) => {
                    const [f, o] = e.target.value.split(':');
                    setVoucherSortBy(f);
                    setVoucherSortOrder(o);
                  }}
                  className="px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-200 focus:outline-none focus:border-orange-500"
                >
                  <option value="createdAt:desc">Mới tạo nhất</option>
                  <option value="createdAt:asc">Cũ nhất</option>
                  <option value="used_count:desc">Dùng nhiều nhất</option>
                  <option value="discount_value:desc">Mức giảm cao nhất</option>
                </select>
              </div>
            </div>

            {/* Vouchers Table */}
            <div className="rounded-2xl bg-slate-800 border border-slate-700 overflow-hidden shadow-lg">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-900/60 border-b border-slate-700 text-slate-400 font-bold uppercase tracking-wider">
                    <tr>
                      <th className="py-3 px-4">Mã Voucher</th>
                      <th className="py-3 px-4">Nguồn phát hành</th>
                      <th className="py-3 px-4">Loại & Mức giảm</th>
                      <th className="py-3 px-4">Phạm vi áp dụng</th>
                      <th className="py-3 px-4">Hạn mức (Quota)</th>
                      <th className="py-3 px-4">Thời hạn</th>
                      <th className="py-3 px-4">Trạng thái</th>
                      <th className="py-3 px-4 text-right">Hành động</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-700/60">
                    {vouchersLoading ? (
                      <tr>
                        <td colSpan="8" className="py-12 text-center text-slate-400">
                          <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-orange-500" />
                          Đang tải danh sách voucher...
                        </td>
                      </tr>
                    ) : vouchers.length === 0 ? (
                      <tr>
                        <td colSpan="8" className="py-12 text-center text-slate-400">
                          <Ticket className="w-8 h-8 mx-auto mb-2 text-slate-600" />
                          Không tìm thấy mã giảm giá nào phù hợp.
                        </td>
                      </tr>
                    ) : (
                      vouchers.map((v) => {
                        const isExpired = v.end_date && new Date() > new Date(v.end_date);
                        const usagePercent = Math.min(100, Math.round(((v.used_count || 0) / (v.usage_limit || 1)) * 100));

                        return (
                          <tr key={v._id} className="hover:bg-slate-700/30 transition-colors">
                            {/* Cột 1: Mã Voucher */}
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2.5">
                                {v.banner_image && (
                                  <img
                                    src={v.banner_image}
                                    alt="Banner"
                                    className="w-10 h-10 object-cover rounded-lg border border-orange-500/30 shrink-0"
                                    onError={(e) => {
                                      e.currentTarget.style.display = 'none';
                                    }}
                                  />
                                )}
                                <div className="min-w-0">
                                  <span className="font-mono font-black text-orange-400 bg-slate-900 px-2.5 py-1 rounded-lg border border-orange-500/30 text-xs tracking-wider inline-block">
                                    {v.code}
                                  </span>
                                  <div className="text-[11px] text-slate-300 font-medium mt-1 truncate max-w-[200px]" title={v.title}>
                                    {v.title || 'Mã ưu đãi FoodFast'}
                                  </div>
                                </div>
                              </div>
                            </td>

                            {/* Cột 2: Nguồn phát hành */}
                            <td className="py-3 px-4">
                              {v.is_banner ? (
                                <div className="space-y-1">
                                  <span className="px-2.5 py-0.5 rounded-full bg-orange-100 dark:bg-orange-950/60 text-orange-900 dark:text-orange-200 font-extrabold border border-orange-300 dark:border-orange-800 text-[10px] flex items-center gap-1 w-fit shadow-2xs">
                                    <Flame className="w-3 h-3 text-orange-600 fill-orange-600 animate-pulse" /> Banner Popup #{v.banner_order || 1}
                                  </span>
                                  <span className="text-[10px] text-[#2b2721]/80 dark:text-[#ede6d8]/80 block font-medium">
                                    {v.issuer_type === 'STORE' ? (v.store_id?.name || 'Voucher Quán') : 'Voucher Sàn (Admin)'}
                                  </span>
                                </div>
                              ) : v.issuer_type === 'STORE' ? (
                                <div>
                                  <span className="px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 font-extrabold border border-amber-300 dark:border-amber-800 text-[10px] flex items-center gap-1 w-fit shadow-2xs">
                                    <Store className="w-3 h-3 text-amber-700" /> Voucher Quán
                                  </span>
                                  {v.store_id?.name && (
                                    <div className="text-[10px] text-[#2b2721]/80 dark:text-[#ede6d8]/80 mt-1 truncate max-w-[150px] font-medium" title={v.store_id.name}>
                                      {v.store_id.name}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="px-2.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-950/60 text-blue-900 dark:text-blue-200 font-extrabold border border-blue-300 dark:border-blue-800 text-[10px] flex items-center gap-1 w-fit shadow-2xs">
                                  <ShieldCheck className="w-3 h-3 text-blue-700" /> Voucher Sàn (Admin)
                                </span>
                              )}
                            </td>

                            {/* Cột 3: Loại & Mức giảm */}
                            <td className="py-3 px-4">
                              {v.discount_type === 'PERCENTAGE' ? (
                                <div>
                                  <span className="font-bold text-[#2b2721] text-xs">Giảm {v.discount_value}%</span>
                                  {v.max_discount_amount && (
                                    <span className="text-[10px] text-[#2b2721]/70 block font-medium">
                                      Tối đa: {formatVND(v.max_discount_amount)}
                                    </span>
                                  )}
                                </div>
                              ) : v.discount_type === 'FREE_SHIPPING' || v.apply_to === 'SHIPPING' ? (
                                <span className="font-bold text-teal-700 text-xs">
                                  Freeship {formatVND(v.discount_value)}
                                </span>
                              ) : (
                                <span className="font-bold text-emerald-800 text-xs">
                                  Giảm {formatVND(v.discount_value)}
                                </span>
                              )}
                              <div className="text-[10px] text-[#2b2721]/60 mt-0.5">
                                Đơn tối thiểu: {v.min_order_value ? formatVND(v.min_order_value) : '0đ'}
                              </div>
                            </td>

                            {/* Cột 4: Phạm vi áp dụng */}
                            <td className="py-3 px-4">
                              {v.city_code === 'hcm' ? (
                                <span className="px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-800 text-[10px] font-extrabold shadow-2xs">
                                  TP. Hồ Chí Minh
                                </span>
                              ) : v.city_code === 'hn' ? (
                                <span className="px-2.5 py-0.5 rounded-full bg-blue-100 dark:bg-blue-950/60 text-blue-900 dark:text-blue-200 border border-blue-300 dark:border-blue-800 text-[10px] font-extrabold shadow-2xs">
                                  Hà Nội
                                </span>
                              ) : v.city_code === 'dn' ? (
                                <span className="px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-800 text-[10px] font-extrabold shadow-2xs">
                                  Đà Nẵng
                                </span>
                              ) : (
                                <span className="px-2.5 py-0.5 rounded-full bg-purple-100 dark:bg-purple-950/60 text-purple-900 dark:text-purple-200 border border-purple-300 dark:border-purple-800 text-[10px] font-extrabold shadow-2xs">
                                  Toàn sàn (Toàn quốc)
                                </span>
                              )}
                              {v.store_id?.name && (
                                <div className="text-[10px] text-[#2b2721]/80 dark:text-[#ede6d8]/80 mt-1 truncate max-w-[140px] font-medium">
                                  Chỉ quán: {v.store_id.name}
                                </div>
                              )}
                            </td>

                            {/* Cột 5: Hạn mức (Quota) */}
                            <td className="py-3 px-4 min-w-[140px]">
                              <div className="flex items-center justify-between text-[11px] font-mono">
                                <span className="text-[#2b2721] font-bold">{v.used_count || 0}</span>
                                <span className="text-[#2b2721]/60">/ {v.usage_limit || 0}</span>
                                <span className="text-[#9a6a3e] font-semibold text-[10px]">({usagePercent}%)</span>
                              </div>
                              <div className="w-full bg-[#e8decb] rounded-full h-1.5 mt-1 overflow-hidden border border-[rgba(43,39,33,0.12)]">
                                <div
                                  className={`h-1.5 rounded-full transition-all ${usagePercent >= 100
                                      ? 'bg-red-600'
                                      : usagePercent >= 80
                                        ? 'bg-amber-600'
                                        : 'bg-[#9a6a3e]'
                                    }`}
                                  style={{ width: `${usagePercent}%` }}
                                />
                              </div>
                            </td>

                            {/* Cột 6: Thời hạn */}
                            <td className="py-3 px-4 text-[11px]">
                              <div className="text-[#2b2721] font-semibold">
                                {v.start_date ? new Date(v.start_date).toLocaleDateString('vi-VN') : 'Bắt đầu'}
                              </div>
                              <div className="text-[#2b2721]/60 text-[10px]">
                                Đến: {v.end_date ? new Date(v.end_date).toLocaleDateString('vi-VN') : 'Vô thời hạn'}
                              </div>
                              {isExpired && (
                                <span className="text-[9px] px-1.5 py-0.2 rounded bg-red-100 text-red-800 border border-red-300 inline-block mt-0.5 font-bold">
                                  Đã hết hạn
                                </span>
                              )}
                            </td>

                            {/* Cột 7: Trạng thái (Switch Toggle) */}
                            <td className="py-3 px-4">
                              <button
                                onClick={() => handleToggleVoucher(v._id)}
                                className={`px-2.5 py-1 rounded-full text-[10px] font-extrabold border transition-all flex items-center gap-1.5 ${v.is_active
                                    ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200 border-emerald-300 dark:border-emerald-800 hover:bg-emerald-200 dark:hover:bg-emerald-900'
                                    : 'bg-[#f2ece1] dark:bg-stone-800 text-[#2b2721]/70 dark:text-[#ede6d8]/70 border-[rgba(43,39,33,0.15)] dark:border-stone-700 hover:bg-[#ebdcc8]'
                                  }`}
                                title={v.is_active ? 'Bấm để tạm dừng voucher' : 'Bấm để bật kích hoạt voucher'}
                              >
                                <span className={`w-2 h-2 rounded-full ${v.is_active ? 'bg-emerald-600 dark:bg-emerald-400 animate-pulse' : 'bg-stone-400'}`} />
                                {v.is_active ? 'ACTIVE' : 'DISABLED'}
                              </button>
                            </td>

                            {/* Cột 8: Hành động */}
                            <td className="py-3 px-4 text-right">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  onClick={() => handleOpenEditVoucher(v)}
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-orange-400 hover:bg-slate-700 transition"
                                  title="Chỉnh sửa voucher"
                                >
                                  <Edit className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={() => handleDeleteVoucher(v._id, v.code)}
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-700 transition"
                                  title="Xóa voucher"
                                >
                                  <Trash2 className="w-4 h-4" />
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

              {/* Voucher Pagination (Tab 4) */}
              <div className="p-4 border-t border-slate-700">
                <Pagination
                  currentPage={voucherPage}
                  totalPages={Math.ceil(voucherTotal / voucherLimit) || 1}
                  totalItems={voucherTotal}
                  pageSize={voucherLimit}
                  pageSizeOptions={[6, 10, 20, 50]}
                  onPageSizeChange={(lim) => {
                    setVoucherLimit(lim);
                    setVoucherPage(1);
                  }}
                  itemLabel="mã giảm giá"
                  theme={isDark ? 'dark' : 'light'}
                  onPageChange={(p) => setVoucherPage(p)}
                />
              </div>
            </div>
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 5: QUẢN LÝ HÒM QUAY MÓN NGON (ADMIN ROULETTE CONFIG) */}
        {/* ================================================================= */}
        {activeTab === 'roulette' && (
          <div className="space-y-6 animate-fadeIn">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-white flex items-center gap-2">
                  <Zap className="w-5 h-5 text-amber-400" /> Quản lý Hòm Món Ngon FoodFast
                </h2>
                <p className="text-xs text-slate-400 mt-0.5">
                  Cấu hình danh sách các món tiêu biểu hiển thị trong hòm quay gợi ý món ăn vui vẻ cho người dùng (không giới hạn lượt quay).
                </p>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={handleResetRouletteDefaults}
                  className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
                >
                  <RefreshCw className="w-3.5 h-3.5" /> Khôi phục món mẫu
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingRouletteItem({
                      name: '',
                      description: '',
                      image: '',
                      priceRange: '',
                      rarity: 'COMMON',
                      isActive: true
                    });
                    setShowRouletteItemModal(true);
                  }}
                  className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 text-xs font-bold flex items-center gap-1.5 transition shadow-md"
                >
                  <Plus className="w-4 h-4" /> Thêm món vào hòm
                </button>
                <button
                  type="button"
                  disabled={isSavingRoulette}
                  onClick={() => handleSaveRouletteConfig()}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 transition shadow-md disabled:opacity-50"
                >
                  {isSavingRoulette ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Đang lưu...
                    </>
                  ) : (
                    <>
                      <Save className="w-4 h-4" /> Lưu cấu hình hòm
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Thông báo trạng thái lưu */}
            {rouletteMsg.text && (
              <div className={`p-3 rounded-xl border flex items-center gap-2 text-xs font-semibold ${
                rouletteMsg.type === 'success'
                  ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300'
                  : 'bg-red-950/40 border-red-500/40 text-red-300'
              }`}>
                {rouletteMsg.type === 'success' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                <span>{rouletteMsg.text}</span>
              </div>
            )}

            {/* Thanh thống kê nhanh */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3.5 rounded-2xl bg-slate-800/80 border border-slate-700/60">
                <span className="text-[11px] text-slate-400 font-medium">Tổng món trong hòm</span>
                <p className="text-xl font-extrabold text-white mt-1">{rouletteConfig.length} món</p>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-800/80 border border-slate-700/60">
                <span className="text-[11px] text-slate-400 font-medium">Đang kích hoạt</span>
                <p className="text-xl font-extrabold text-emerald-400 mt-1">
                  {rouletteConfig.filter(d => d.isActive !== false).length} món
                </p>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-800/80 border border-slate-700/60">
                <span className="text-[11px] text-slate-400 font-medium">Hiếm & Huyền thoại</span>
                <p className="text-xl font-extrabold text-amber-400 mt-1">
                  {rouletteConfig.filter(d => d.rarity === 'RARE' || d.rarity === 'LEGENDARY').length} món
                </p>
              </div>
              <div className="p-3.5 rounded-2xl bg-slate-800/80 border border-slate-700/60">
                <span className="text-[11px] text-slate-400 font-medium">Chế độ quay</span>
                <p className="text-xs font-bold text-amber-300 mt-1 flex items-center gap-1">
                  <Zap className="w-3.5 h-3.5" /> Giải trí — Không giới hạn lượt
                </p>
              </div>
            </div>

            {/* Lưới các món ăn trong hòm */}
            {isLoadingRoulette ? (
              <div className="p-12 text-center text-slate-400 flex flex-col items-center justify-center gap-2">
                <RefreshCw className="w-6 h-6 animate-spin text-amber-400" />
                <span>Đang tải danh sách món trong hòm...</span>
              </div>
            ) : rouletteConfig.length === 0 ? (
              <div className="p-10 text-center rounded-2xl bg-slate-800/50 border border-slate-700/60 text-slate-400">
                <p className="text-sm font-semibold">Chưa có món nào trong hòm quay.</p>
                <button
                  type="button"
                  onClick={handleResetRouletteDefaults}
                  className="mt-3 px-4 py-2 rounded-xl bg-amber-500 text-slate-950 text-xs font-bold"
                >
                  Khôi phục 8 món mẫu chuẩn
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
                {rouletteConfig.map((item, idx) => {
                  const rarityConf = RARITY_OPTIONS.find(r => r.value === item.rarity) || RARITY_OPTIONS[0];
                  return (
                    <div
                      key={idx}
                      className={`rounded-2xl border bg-slate-800/90 overflow-hidden flex flex-col justify-between transition-all ${
                        item.isActive !== false
                          ? 'border-slate-700/80 hover:border-slate-600 shadow-md'
                          : 'border-slate-800 opacity-60'
                      }`}
                      style={{ borderBottom: `4px solid ${rarityConf.color}` }}
                    >
                      <div className="p-3.5 space-y-2.5">
                        {/* Ảnh và Badge độ hiếm */}
                        <div className="relative w-full h-32 rounded-xl overflow-hidden bg-slate-900 border border-slate-700/50">
                          {item.image ? (
                            <img
                              src={item.image}
                              alt={item.name}
                              className="w-full h-full object-cover"
                              onError={(e) => {
                                e.currentTarget.src = 'https://images.unsplash.com/photo-1546833999-b9f581a1996d?w=400&auto=format&fit=crop';
                              }}
                            />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-slate-500">
                              <Package className="w-8 h-8" />
                            </div>
                          )}
                          <div className="absolute top-2 left-2">
                            <span
                              className="text-[10px] font-mono font-bold tracking-wider uppercase px-2 py-0.5 rounded shadow"
                              style={{
                                color: rarityConf.color,
                                backgroundColor: 'rgba(15, 23, 42, 0.85)',
                                border: `1px solid ${rarityConf.color}60`
                              }}
                            >
                              {rarityConf.label.split(' ')[0]}
                            </span>
                          </div>
                          <div className="absolute top-2 right-2">
                            <button
                              type="button"
                              onClick={() => handleToggleRouletteItem(idx)}
                              title={item.isActive !== false ? 'Bấm để tắt' : 'Bấm để bật'}
                              className={`p-1 rounded-lg backdrop-blur-md transition ${
                                item.isActive !== false
                                  ? 'bg-emerald-500/80 text-white hover:bg-emerald-600'
                                  : 'bg-slate-800/80 text-slate-400 hover:bg-slate-700'
                              }`}
                            >
                              {item.isActive !== false ? <ToggleRight className="w-4 h-4" /> : <ToggleLeft className="w-4 h-4" />}
                            </button>
                          </div>
                        </div>

                        {/* Thông tin món */}
                        <div>
                          <h4 className="font-bold text-white text-sm truncate" title={item.name}>
                            {item.name}
                          </h4>
                          <p className="text-[11px] text-slate-400 line-clamp-1 mt-0.5" title={item.description}>
                            {item.description || 'Chưa có mô tả'}
                          </p>
                          <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-700/50 text-[11px]">
                            <span className="text-slate-400">Khoảng giá:</span>
                            <strong className="text-amber-300 font-mono">{item.priceRange || 'Tùy quán'}</strong>
                          </div>
                        </div>
                      </div>

                      {/* Nút hành động */}
                      <div className="px-3.5 py-2.5 bg-slate-900/60 border-t border-slate-700/60 flex items-center justify-between">
                        <span className={`text-[10px] font-bold ${item.isActive !== false ? 'text-emerald-400' : 'text-slate-500'}`}>
                          {item.isActive !== false ? '● Đang mở hòm' : '○ Tạm ẩn'}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingRouletteItem({ ...item, index: idx });
                              setShowRouletteItemModal(true);
                            }}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition"
                            title="Sửa món này"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteRouletteItem(idx)}
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-red-950/60 text-slate-400 hover:text-red-400 transition"
                            title="Xóa khỏi hòm"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ================================================================= */}
        {/* TAB 6: ĐIỀU PHỐI GIAO HÀNG & TÀI XẾ */}
        {/* ================================================================= */}
        {activeTab === 'deliveries' && (() => {
          const mergedList = [];
          const seenOrdIds = new Set();
          deliveries.forEach((d) => {
            const key = String(d.orderId || d.order_id || d._id || '');
            if (key && !seenOrdIds.has(key)) {
              seenOrdIds.add(key);
              mergedList.push(d);
            }
          });
          Object.values(adminOrdersMap).forEach((ord) => {
            if (['READY', 'FINDING_DRIVER', 'DRIVER_ASSIGNED', 'PICKED_UP', 'DELIVERING'].includes(ord.status) && !seenOrdIds.has(String(ord._id))) {
              mergedList.unshift({
                _id: ord._id,
                orderId: ord._id,
                status: ord.status,
                dropoff_address: { address: ord.deliveryAddress || 'Địa chỉ khách hàng' },
                pickup_address: { address: ord.restaurantName || 'Quán đối tác' },
                driverInfo: ord.driver_info,
                createdAt: ord.createdAt
              });
            }
          });

          const filteredDeliveries = mergedList.filter((d) => {
            if (deliveryStatusFilter === 'ALL') return true;
            if (deliveryStatusFilter === 'ACTIVE') {
              return ['PENDING', 'FINDING_DRIVER', 'DRIVER_ASSIGNED', 'PICKED_UP', 'DELIVERING'].includes(d.status);
            }
            if (deliveryStatusFilter === 'DELIVERED') {
              return ['DELIVERED', 'COMPLETED'].includes(d.status);
            }
            return d.status === deliveryStatusFilter;
          });

          const totalDelPages = Math.max(1, Math.ceil(filteredDeliveries.length / DELIVERY_PAGE_SIZE));
          const safeDelPage = Math.min(deliveryPage, totalDelPages);
          const pagedDeliveries = filteredDeliveries.slice(
            (safeDelPage - 1) * DELIVERY_PAGE_SIZE,
            safeDelPage * DELIVERY_PAGE_SIZE
          );

          return (
            <div className="space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-bold text-white flex items-center gap-2">
                    <Bike className="w-5 h-5 text-emerald-400" />
                    Điều phối Giao hàng & Tài xế
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Các đơn chỉ xuất hiện tại đây sau khi Chủ quán nấu xong và bấm gọi tài xế. Admin có thể bấm giao từng bước hoặc bật mô phỏng tự giao ~11s.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={togglingAutoDelivery}
                    onClick={handleToggleAutoDelivery}
                    className={`px-3.5 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-60 ${
                      autoDeliverySim
                        ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500 shadow-sm'
                        : 'bg-slate-800 hover:bg-slate-700 text-amber-700 dark:text-amber-300 border-amber-500/40'
                    }`}
                    title="Khi bật: mọi đơn quán báo nấu xong và các đơn đang chờ sẽ tự động mô phỏng Tài xế nhận đơn -> đang giao -> hoàn tất"
                  >
                    {togglingAutoDelivery ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : autoDeliverySim ? (
                      <ToggleRight className="w-4 h-4" />
                    ) : (
                      <ToggleLeft className="w-4 h-4" />
                    )}
                    <span>Tài xế tự động: {autoDeliverySim ? 'ĐANG BẬT' : 'ĐANG TẮT'}</span>
                  </button>
                  <select
                    value={deliveryStatusFilter}
                    onChange={(e) => {
                      setDeliveryStatusFilter(e.target.value);
                      setDeliveryPage(1);
                    }}
                    className="px-3 py-2 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 text-xs font-semibold"
                  >
                    <option value="ACTIVE">Đang chờ & Đang giao</option>
                    <option value="FINDING_DRIVER">Đang tìm tài xế</option>
                    <option value="DRIVER_ASSIGNED">Đã có tài xế</option>
                    <option value="DELIVERING">Đang giao hàng</option>
                    <option value="DELIVERED">Đã hoàn tất</option>
                    <option value="CANCELLED">Đã hủy</option>
                    <option value="ALL">Tất cả vận đơn</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => fetchDeliveries()}
                    className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold border border-slate-700 flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${deliveriesLoading ? 'animate-spin' : ''}`} /> Làm mới
                  </button>
                </div>
              </div>

              {deliveriesLoading ? (
                <div className="py-16 text-center text-slate-400">
                  <RefreshCw className="w-8 h-8 mx-auto animate-spin text-orange-500 mb-2" />
                  <p className="text-sm">Đang tải danh sách chuyến giao hàng...</p>
                </div>
              ) : pagedDeliveries.length === 0 ? (
                <div className="py-16 text-center bg-slate-800/40 rounded-3xl border border-slate-700/60 space-y-2">
                  <Bike className="w-10 h-10 text-slate-500 mx-auto" />
                  <p className="text-sm font-bold text-slate-200">Không có vận đơn nào ở bộ lọc này</p>
                  <p className="text-xs text-slate-400">Khi chủ quán bấm "Đã nấu xong - Báo tài xế lấy món", đơn sẽ tự động xuất hiện ở đây.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {pagedDeliveries.map((del) => {
                    const oid = String(del.orderId || del.order_id || del._id);
                    const ord = adminOrdersMap[oid] || {};
                    const isBusy = deliveryActionLoadingId === oid;
                    const driverName = del.driverInfo?.name || del.driverName || ord.driver_info?.name;

                    return (
                      <div
                        key={del._id || oid}
                        className="p-4 rounded-2xl bg-slate-800/90 border border-slate-700 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                      >
                        <div className="space-y-1.5 min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-bold text-orange-400 text-xs">
                              #{oid.slice(-8).toUpperCase()}
                            </span>
                            <span
                              className={`text-[10px] font-bold px-2.5 py-0.5 rounded-full ${
                                ['DELIVERED', 'COMPLETED'].includes(del.status)
                                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                  : del.status === 'CANCELLED'
                                  ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                                  : del.status === 'FINDING_DRIVER'
                                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                                  : 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                              }`}
                            >
                              {del.status}
                            </span>
                            {ord.paymentMethod && (
                              <span className="text-[10px] px-2 py-0.5 rounded bg-slate-700 text-slate-300 font-semibold">
                                {ord.paymentMethod} • {formatVND(ord.totalPrice || 0)}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-white font-semibold truncate">
                            Quán: {ord.restaurantName || del.pickup_address?.address || 'Quán đối tác'} → Giao tới: {ord.deliveryAddress || del.dropoff_address?.address || 'Địa chỉ khách hàng'}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            Tài xế: <span className="text-slate-200 font-semibold">{driverName || 'Chưa phân công'}</span>
                            {del.createdAt ? ` • Tạo lúc ${new Date(del.createdAt).toLocaleString('vi-VN')}` : ''}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {['PENDING', 'FINDING_DRIVER'].includes(del.status) && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDispatchDeliveryAction(oid, 'accept')}
                                className="px-3 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                              >
                                Nhận cuốc (Gán tài xế)
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDispatchDeliveryAction(oid, 'simulate')}
                                className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                              >
                                <Zap className="w-3.5 h-3.5" /> Mô phỏng Tài xế (11s)
                              </button>
                            </>
                          )}
                          {del.status === 'DRIVER_ASSIGNED' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDispatchDeliveryAction(oid, 'pickup')}
                                className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                              >
                                Đã lấy món - Đang giao
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDispatchDeliveryAction(oid, 'simulate')}
                                className="px-3 py-2 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/40 text-emerald-300 border border-emerald-500/40 text-xs font-bold cursor-pointer disabled:opacity-50"
                              >
                                Chạy tiếp mô phỏng
                              </button>
                            </>
                          )}
                          {['PICKED_UP', 'DELIVERING'].includes(del.status) && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDispatchDeliveryAction(oid, 'complete')}
                              className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                            >
                              Xác nhận Đã giao hàng
                            </button>
                          )}
                          {['PENDING', 'FINDING_DRIVER', 'DRIVER_ASSIGNED'].includes(del.status) && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDispatchDeliveryAction(oid, 'cancel')}
                              className="px-3 py-2 rounded-xl bg-rose-100 dark:bg-rose-600/25 hover:bg-rose-600 dark:hover:bg-rose-600 text-rose-800 dark:text-rose-200 hover:text-white border border-rose-300 dark:border-rose-500/40 text-xs font-bold cursor-pointer disabled:opacity-50 transition-colors"
                            >
                              Hủy đơn
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDispatchDeliveryAction(oid, 'delete')}
                            title="Xóa vận đơn / Dọn đơn bị kẹt"
                            className="px-3 py-2 rounded-xl bg-[#f2ece1] dark:bg-[#2a241e] hover:bg-rose-600 dark:hover:bg-rose-600 text-[#2b2721] dark:text-[#ede6d8] hover:text-white border border-[rgba(43,39,33,0.16)] dark:border-[rgba(240,234,224,0.16)] text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50 transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Xóa
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  <Pagination
                    currentPage={safeDelPage}
                    totalPages={totalDelPages}
                    totalItems={filteredDeliveries.length}
                    pageSize={DELIVERY_PAGE_SIZE}
                    itemLabel="vận đơn"
                    theme={isDark ? 'dark' : 'light'}
                    onPageChange={(p) => setDeliveryPage(p)}
                  />
                </div>
              )}
            </div>
          );
        })()}

        {/* ================================================================= */}
        {/* TAB 7: QUẢN LÝ YÊU CẦU RÚT TIỀN TỪ CHỦ CỬA HÀNG */}
        {/* ================================================================= */}
        {activeTab === 'withdrawals' && (
          <AdminWithdrawalsPanel
            stores={stores}
            showNotif={showNotif}
            refreshTrigger={withdrawalRefreshTick}
            onSummaryChange={handleWithdrawalSummaryChange}
          />
        )}
      </div>

      {/* Modal Chi Tiết Đơn Đăng Ký Quán (Đầy đủ 5 mục theo quy trình đăng ký) */}
      {selectedStore && !showRejectModal && (
        <div className="fixed inset-0 z-[9998] bg-black/75 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5">
          <div className="bg-slate-800 rounded-2xl max-w-4xl w-full max-h-[92vh] flex flex-col border border-slate-700 text-slate-200 shadow-2xl overflow-hidden relative">

            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-slate-700/80 bg-slate-900/40 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-orange-500/10 border border-orange-500/30 flex items-center justify-center text-orange-400">
                  <Store className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-base sm:text-lg font-bold text-white">Hồ sơ đăng ký: {selectedStore.name}</h3>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${selectedStore.status === 'BANNED' || selectedStore.status === 'LOCKED' || selectedStore.banInfo?.isBanned
                        ? 'bg-red-500/20 text-red-400 border-red-500/40'
                        : selectedStore.status === 'ACTIVE'
                          ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                          : selectedStore.status === 'REJECTED'
                            ? 'bg-rose-500/20 text-rose-400 border-rose-500/30'
                            : 'bg-amber-500/20 text-amber-400 border-amber-500/30'
                      }`}>
                      {selectedStore.status === 'BANNED' || selectedStore.status === 'LOCKED' || selectedStore.banInfo?.isBanned
                        ? 'ĐÃ BỊ KHÓA (BANNED)'
                        : selectedStore.status === 'ACTIVE'
                          ? 'ACTIVE'
                          : selectedStore.status === 'REJECTED'
                            ? 'REJECTED'
                            : 'PENDING'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-400">Xem xét và đối soát từng mục theo quy trình đăng ký Đối tác FoodFast</p>
                </div>
              </div>
              <button
                onClick={() => setSelectedStore(null)}
                className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-700 transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Banner hiển thị chi tiết khi quán đang bị Khóa */}
            {(selectedStore.status === 'BANNED' || selectedStore.status === 'LOCKED' || selectedStore.banInfo?.isBanned) && (
              <div className="mx-4 sm:mx-6 mt-3 p-3.5 rounded-xl bg-red-950/60 border border-red-500/50 text-red-200 flex items-start gap-3 shadow-inner">
                <Lock className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                <div className="flex-1 text-xs space-y-1">
                  <div className="font-bold text-red-300 text-sm flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-red-400" /> Quán đang bị tạm khóa hoạt động
                    </span>
                    <span className="text-[11px] bg-red-900/80 px-2 py-0.5 rounded-full border border-red-700/60 font-semibold">
                      Thời hạn cấm: {selectedStore.banInfo?.banDurationDays || 7} ngày
                    </span>
                  </div>
                  <div>
                    <strong className="text-white">Lý do khóa:</strong> {selectedStore.banInfo?.banReason || 'Vi phạm chính sách nền tảng'}
                  </div>
                  <div className="text-[11px] text-red-300/80 flex flex-wrap gap-x-5 gap-y-1 pt-1 border-t border-red-800/40">
                    <span>
                      📅 Bắt đầu cấm: {selectedStore.banInfo?.bannedAt ? new Date(selectedStore.banInfo.bannedAt).toLocaleString('vi-VN') : 'Gần đây'}
                    </span>
                    <span>
                      🔓 Thời hạn mở cấm: {selectedStore.banInfo?.banUntil ? new Date(selectedStore.banInfo.banUntil).toLocaleString('vi-VN') : 'Chưa xác định'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Stepper Tabs Navigation (5 Mục) */}
            <div className="border-b border-slate-700/80 bg-slate-900/60 px-3 py-2 overflow-x-auto scrollbar-none flex items-center gap-1.5">
              {REVIEW_STEPS.map((step) => {
                const isActive = adminReviewStep === step.id;
                return (
                  <button
                    key={step.id}
                    onClick={() => setAdminReviewStep(step.id)}
                    className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all border ${isActive
                        ? 'bg-orange-500/20 text-orange-400 border-orange-500/40 shadow-sm'
                        : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/80 border-transparent'
                      }`}
                  >
                    <span className={`w-5 h-5 rounded-full text-[10px] font-bold flex items-center justify-center ${isActive ? 'bg-orange-500 text-white' : 'bg-slate-800 text-slate-400'
                      }`}>
                      {step.id}
                    </span>
                    <span>{step.shortTitle}</span>
                  </button>
                );
              })}
            </div>

            {/* Tab Body (Cuộn độc lập) */}
            <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5 text-xs">

              {/* ========================================================= */}
              {/* MỤC 1: THÔNG TIN CƠ BẢN & VỊ TRÍ OSRM */}
              {/* ========================================================= */}
              {adminReviewStep === 1 && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-700/80">
                    <div>
                      <h4 className="text-sm font-bold text-white flex items-center gap-1.5">
                        <Building className="w-4 h-4 text-orange-400" /> 1. Thông tin quán cơ bản & Vị trí OSRM
                      </h4>
                      <p className="text-[11px] text-slate-400 mt-0.5">Xác minh định danh quán ăn và địa chỉ giao nhận</p>
                    </div>
                    <span className="text-[11px] text-slate-400 bg-slate-900/60 px-2.5 py-1 rounded-lg border border-slate-700/60">
                      Mục 1 / 5
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-2.5">
                      <h5 className="font-bold text-orange-400 border-b border-slate-800 pb-1.5">Định danh quán</h5>
                      <div className="space-y-1.5">
                        <div><span className="text-slate-400">Tên quán hiển thị:</span> <strong className="text-white text-sm">{selectedStore.name}</strong></div>
                        <div><span className="text-slate-400">Tên thương hiệu:</span> <strong className="text-slate-200">{selectedStore.brandName || selectedStore.name}</strong></div>
                        <div><span className="text-slate-400">Món đặc trưng:</span> <strong className="text-slate-200">{selectedStore.specialtyDish || 'Chưa cập nhật'}</strong></div>
                        <div><span className="text-slate-400">Khu vực / Tuyến đường:</span> <strong className="text-slate-200">{selectedStore.areaStreet || 'Chưa cập nhật'}</strong></div>
                        <div><span className="text-slate-400">Số điện thoại quán:</span> <strong className="text-amber-300 font-mono">{selectedStore.phone || 'Chưa cập nhật'}</strong></div>
                      </div>
                    </div>

                    <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-2.5">
                      <h5 className="font-bold text-orange-400 border-b border-slate-800 pb-1.5">Địa chỉ & Tọa độ OSRM</h5>
                      <div className="space-y-1.5">
                        <div><span className="text-slate-400">Địa chỉ đầy đủ:</span> <strong className="text-white">{selectedStore.address}</strong></div>
                        <div><span className="text-slate-400">Tỉnh / Thành phố:</span> <strong className="text-slate-200">{selectedStore.city_name || selectedStore.city || 'TP. Hồ Chí Minh'}</strong></div>
                        <div><span className="text-slate-400">Quận / Huyện:</span> <strong className="text-slate-200">{selectedStore.district || 'Chưa cập nhật'}</strong></div>
                        <div><span className="text-slate-400">Phường / Xã:</span> <strong className="text-slate-200">{selectedStore.ward || 'Chưa cập nhật'}</strong></div>
                        <div><span className="text-slate-400">Số nhà / Đường chi tiết:</span> <strong className="text-slate-200">{selectedStore.streetAddress || selectedStore.address_detail || 'Chưa cập nhật'}</strong></div>
                        <div className="pt-1.5 border-t border-slate-800 flex items-center justify-between">
                          <div>
                            <span className="text-slate-400">Tọa độ GPS: </span>
                            <strong className="text-cyan-400 font-mono">{selectedStore.latitude || 10.7769}, {selectedStore.longitude || 106.7009}</strong>
                          </div>
                          <a
                            href={`https://www.google.com/maps?q=${selectedStore.latitude || 10.7769},${selectedStore.longitude || 106.7009}`}
                            target="_blank"
                            rel="noreferrer"
                            className="px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-400 border border-slate-700 text-[10px] font-bold flex items-center gap-1 transition"
                          >
                            <MapPin className="w-3 h-3" /> Xem bản đồ
                          </a>
                        </div>
                        <div><span className="text-slate-400">Thời gian chuẩn bị món:</span> <strong className="text-amber-400">{selectedStore.prep_time || 15} phút</strong></div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ========================================================= */}
              {/* MỤC 2: NGƯỜI ĐẠI DIỆN & PHÁP LÝ (CCCD, HỘ KD, DOANH NGHIỆP) */}
              {/* ========================================================= */}
              {adminReviewStep === 2 && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-700/80">
                    <div>
                      <h4 className="text-sm font-bold text-white flex items-center gap-1.5">
                        <ShieldCheck className="w-4 h-4 text-orange-400" /> 2. Người đại diện & Hồ sơ Pháp lý
                      </h4>
                      <p className="text-[11px] text-slate-400 mt-0.5">Xác thực CCCD và giấy tờ kinh doanh cá nhân / hộ kinh doanh / doanh nghiệp</p>
                    </div>
                    <span className="text-[11px] text-slate-400 bg-slate-900/60 px-2.5 py-1 rounded-lg border border-slate-700/60">
                      Mục 2 / 5
                    </span>
                  </div>

                  {/* Thông tin người đại diện */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-2.5">
                    <div className="flex items-center justify-between border-b border-slate-800 pb-1.5">
                      <h5 className="font-bold text-orange-400">Thông tin người đại diện</h5>
                      <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${selectedStore.merchantType === 'ENTERPRISE'
                          ? 'bg-blue-500/20 text-blue-300 border-blue-500/30'
                          : selectedStore.merchantType === 'HOUSEHOLD'
                            ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                            : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                        }`}>
                        Danh nghĩa: {selectedStore.merchantType === 'ENTERPRISE' ? 'Doanh nghiệp' : selectedStore.merchantType === 'HOUSEHOLD' ? 'Hộ kinh doanh' : 'Cá nhân'}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                      <div><span className="text-slate-400">Họ và tên:</span> <strong className="text-white block mt-0.5">{selectedStore.representativeName || 'Chưa cập nhật'}</strong></div>
                      <div><span className="text-slate-400">Email:</span> <strong className="text-white block mt-0.5">{selectedStore.repEmail || 'Chưa cập nhật'}</strong></div>
                      <div><span className="text-slate-400">Số điện thoại:</span> <strong className="text-white block mt-0.5 font-mono">{selectedStore.repPhone || selectedStore.phone || 'Chưa cập nhật'}</strong></div>
                      <div><span className="text-slate-400">Số điện thoại phụ:</span> <strong className="text-slate-300 block mt-0.5">{selectedStore.repAltPhone || 'Không có'}</strong></div>
                      <div><span className="text-slate-400">Số CCCD/Hộ chiếu:</span> <strong className="text-amber-300 block mt-0.5 font-mono">{selectedStore.citizenId || 'Chưa cập nhật'}</strong></div>
                      <div><span className="text-slate-400">Ngày cấp:</span> <strong className="text-slate-300 block mt-0.5">{selectedStore.citizenIdDate || 'Chưa điền'}</strong></div>
                      <div className="sm:col-span-2 md:col-span-3"><span className="text-slate-400">Nơi cấp:</span> <strong className="text-slate-300">{selectedStore.citizenIdPlace || 'Chưa điền'}</strong></div>
                    </div>
                  </div>

                  {/* Ảnh CCCD Mặt trước & Mặt sau */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-3">
                    <h5 className="font-bold text-slate-200">Ảnh chụp CMND / Căn cước công dân (Bấm để phóng to kiểm tra)</h5>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-[11px] text-slate-400 font-medium">Mặt trước CCCD</span>
                          {selectedStore.citizenIdFront && <span className="text-[10px] text-emerald-400 font-bold">✓ Đã tải lên</span>}
                        </div>
                        {selectedStore.citizenIdFront ? (
                          <div
                            onClick={() => setPreviewImage({ url: selectedStore.citizenIdFront, title: 'CCCD Mặt trước - ' + selectedStore.representativeName })}
                            className="relative aspect-[16/10] rounded-xl overflow-hidden border border-slate-700 bg-slate-950 group cursor-pointer shadow-md"
                          >
                            <img src={selectedStore.citizenIdFront} alt="CCCD trước" className="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-1.5 text-white font-bold text-xs">
                              <ZoomIn className="w-4 h-4" /> Bấm xem ảnh gốc
                            </div>
                          </div>
                        ) : (
                          <div className="aspect-[16/10] rounded-xl border border-dashed border-slate-700 bg-slate-950/40 flex items-center justify-center text-slate-500 text-xs">
                            Chưa tải lên mặt trước
                          </div>
                        )}
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-[11px] text-slate-400 font-medium">Mặt sau CCCD</span>
                          {selectedStore.citizenIdBack && <span className="text-[10px] text-emerald-400 font-bold">✓ Đã tải lên</span>}
                        </div>
                        {selectedStore.citizenIdBack ? (
                          <div
                            onClick={() => setPreviewImage({ url: selectedStore.citizenIdBack, title: 'CCCD Mặt sau - ' + selectedStore.representativeName })}
                            className="relative aspect-[16/10] rounded-xl overflow-hidden border border-slate-700 bg-slate-950 group cursor-pointer shadow-md"
                          >
                            <img src={selectedStore.citizenIdBack} alt="CCCD sau" className="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-1.5 text-white font-bold text-xs">
                              <ZoomIn className="w-4 h-4" /> Bấm xem ảnh gốc
                            </div>
                          </div>
                        ) : (
                          <div className="aspect-[16/10] rounded-xl border border-dashed border-slate-700 bg-slate-950/40 flex items-center justify-center text-slate-500 text-xs">
                            Chưa tải lên mặt sau
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Giấy tờ Hộ kinh doanh cá thể */}
                  {selectedStore.merchantType === 'HOUSEHOLD' && (
                    <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-3">
                      <div className="flex items-center justify-between border-b border-amber-500/20 pb-1.5">
                        <h5 className="font-bold text-amber-300">• Hồ sơ Hộ kinh doanh cá thể</h5>
                        <span className="text-[10px] bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded-full font-bold">HOUSEHOLD</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <div><span className="text-slate-400">Tên Hộ kinh doanh:</span> <strong className="text-amber-200">{selectedStore.householdName || 'Chưa cập nhật'}</strong></div>
                        <div><span className="text-slate-400">Mã số thuế / Mã ĐKKD:</span> <strong className="text-amber-200 font-mono">{selectedStore.householdTaxCode || 'Chưa cập nhật'}</strong></div>
                      </div>
                      <div>
                        <p className="text-[11px] text-amber-300 font-bold mb-1.5">• Giấy đăng ký Hộ kinh doanh cá thể (bản gốc):</p>
                        {selectedStore.householdBusinessLicense ? (
                          <div
                            onClick={() => setPreviewImage({ url: selectedStore.householdBusinessLicense, title: 'Giấy ĐKKD Hộ kinh doanh: ' + (selectedStore.householdName || selectedStore.name) })}
                            className="relative max-w-sm aspect-[16/10] rounded-xl overflow-hidden border border-amber-500/40 bg-slate-950 group cursor-pointer shadow-md"
                          >
                            <img src={selectedStore.householdBusinessLicense} alt="Giấy phép HKD" className="w-full h-full object-cover group-hover:scale-105 transition" />
                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-1.5 text-white font-bold text-xs">
                              <ZoomIn className="w-4 h-4" /> Bấm phóng to xem bản gốc
                            </div>
                          </div>
                        ) : (
                          <div className="p-3 rounded-lg border border-dashed border-amber-500/40 text-amber-400/80 text-center">
                            Chưa tải lên Giấy đăng ký Hộ kinh doanh cá thể
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Giấy tờ Doanh nghiệp / Công ty */}
                  {selectedStore.merchantType === 'ENTERPRISE' && (
                    <div className="p-4 rounded-xl bg-blue-500/10 border border-blue-500/30 space-y-3">
                      <div className="flex items-center justify-between border-b border-blue-500/20 pb-1.5">
                        <h5 className="font-bold text-blue-300">• Hồ sơ Doanh nghiệp / Công ty</h5>
                        <span className="text-[10px] bg-blue-500/20 text-blue-300 px-2 py-0.5 rounded-full font-bold">ENTERPRISE</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <div><span className="text-slate-400">Tên Doanh nghiệp:</span> <strong className="text-blue-200">{selectedStore.companyName || 'Chưa cập nhật'}</strong></div>
                        <div><span className="text-slate-400">Mã số thuế DN:</span> <strong className="text-blue-200 font-mono">{selectedStore.companyTaxCode || 'Chưa cập nhật'}</strong></div>
                        <div className="sm:col-span-2">
                          <span className="text-slate-400">Vai trò người ký:</span>{' '}
                          <strong className="text-blue-300">
                            {selectedStore.isLegalRepresentative ? 'Người đại diện theo pháp luật' : 'Người được ủy quyền theo văn bản'}
                          </strong>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
                        <div>
                          <p className="text-[11px] text-blue-300 font-bold mb-1.5">• Giấy phép ĐKKD công ty (hoặc chi nhánh):</p>
                          {selectedStore.companyBusinessLicense ? (
                            <div
                              onClick={() => setPreviewImage({ url: selectedStore.companyBusinessLicense, title: 'Giấy phép ĐKKD Công ty: ' + (selectedStore.companyName || selectedStore.name) })}
                              className="relative aspect-[16/10] rounded-xl overflow-hidden border border-blue-500/40 bg-slate-950 group cursor-pointer shadow-md"
                            >
                              <img src={selectedStore.companyBusinessLicense} alt="ĐKKD Công ty" className="w-full h-full object-cover group-hover:scale-105 transition" />
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-1.5 text-white font-bold text-xs">
                                <ZoomIn className="w-4 h-4" /> Bấm phóng to
                              </div>
                            </div>
                          ) : (
                            <div className="p-3 rounded-lg border border-dashed border-blue-500/40 text-blue-400/80 text-center">
                              Chưa tải lên Giấy phép ĐKKD công ty
                            </div>
                          )}
                        </div>

                        <div>
                          <p className="text-[11px] text-purple-300 font-bold mb-1.5">• Giấy ủy quyền (nếu người ký không phải ĐDPL):</p>
                          {selectedStore.powerOfAttorney ? (
                            <div
                              onClick={() => setPreviewImage({ url: selectedStore.powerOfAttorney, title: 'Giấy ủy quyền: ' + (selectedStore.companyName || selectedStore.name) })}
                              className="relative aspect-[16/10] rounded-xl overflow-hidden border border-purple-500/40 bg-slate-950 group cursor-pointer shadow-md"
                            >
                              <img src={selectedStore.powerOfAttorney} alt="Giấy ủy quyền" className="w-full h-full object-cover group-hover:scale-105 transition" />
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-1.5 text-white font-bold text-xs">
                                <ZoomIn className="w-4 h-4" /> Bấm phóng to
                              </div>
                            </div>
                          ) : (
                            <div className="p-3 rounded-lg border border-dashed border-slate-700 text-slate-500 text-center">
                              {selectedStore.isLegalRepresentative ? 'Không áp dụng (Là đại diện theo pháp luật)' : 'Chưa tải lên Giấy ủy quyền'}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ========================================================= */}
              {/* MỤC 3: THÔNG TIN NGÂN HÀNG & ĐỐI SOÁT */}
              {/* ========================================================= */}
              {adminReviewStep === 3 && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-700/80">
                    <div>
                      <h4 className="text-sm font-bold text-white flex items-center gap-1.5">
                        <CreditCard className="w-4 h-4 text-orange-400" /> 3. Thông tin ngân hàng nhận doanh thu
                      </h4>
                      <p className="text-[11px] text-slate-400 mt-0.5">Đối soát tài khoản thụ hưởng và đối chiếu tên người đại diện</p>
                    </div>
                    <span className="text-[11px] text-slate-400 bg-slate-900/60 px-2.5 py-1 rounded-lg border border-slate-700/60">
                      Mục 3 / 5
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                    <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-3">
                      <h5 className="font-bold text-orange-400 border-b border-slate-800 pb-1.5">Tài khoản thụ hưởng</h5>
                      <div className="space-y-2">
                        <div><span className="text-slate-400">Ngân hàng:</span> <strong className="text-white text-sm block">{selectedStore.bankName || 'Vietcombank'}</strong></div>
                        <div><span className="text-slate-400">Số tài khoản:</span> <strong className="text-amber-300 font-mono text-base block">{selectedStore.bankAccountNumber || 'Chưa cập nhật'}</strong></div>
                        <div><span className="text-slate-400">Chủ tài khoản:</span> <strong className="text-white block uppercase tracking-wider">{selectedStore.bankAccountHolder || 'Chưa cập nhật'}</strong></div>
                        <div><span className="text-slate-400">Chi nhánh:</span> <strong className="text-slate-300 block">{selectedStore.bankBranch || 'Mặc định / Hội sở'}</strong></div>
                      </div>
                    </div>

                    <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-3">
                      <h5 className="font-bold text-orange-400 border-b border-slate-800 pb-1.5">Đối chiếu thông tin thụ hưởng</h5>
                      {(() => {
                        const rep = (selectedStore.representativeName || '').trim().toLowerCase();
                        const holder = (selectedStore.bankAccountHolder || '').trim().toLowerCase();
                        const isMatch = rep && holder && (rep === holder || holder.includes(rep) || rep.includes(holder));
                        return (
                          <div className="space-y-3">
                            <div className={`p-3 rounded-xl border ${isMatch
                                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                                : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                              }`}>
                              <div className="flex items-center gap-2 font-bold mb-1">
                                {isMatch ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <AlertCircle className="w-4 h-4 text-amber-400" />}
                                <span>{isMatch ? 'Tên chủ tài khoản TRÙNG KHỚP' : 'Tên chủ tài khoản CÓ KHÁC BIỆT'}</span>
                              </div>
                              <p className="text-[11px] leading-relaxed">
                                {isMatch
                                  ? 'Tên chủ tài khoản khớp với tên người đại diện pháp lý đã khai báo. Thích hợp duyệt tự động chi trả.'
                                  : 'Tên người đại diện (' + (selectedStore.representativeName || 'N/A') + ') khác với tên chủ tài khoản (' + (selectedStore.bankAccountHolder || 'N/A') + '). Quản trị viên cần kiểm tra xem có giấy ủy quyền tài khoản ngân hàng hay không.'}
                              </p>
                            </div>

                            <div className="p-2.5 rounded-lg bg-slate-800/80 text-[11px] text-slate-400 space-y-1">
                              <div>• Đại diện: <strong className="text-slate-200">{selectedStore.representativeName}</strong></div>
                              <div>• Chủ TK: <strong className="text-slate-200">{selectedStore.bankAccountHolder}</strong></div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              )}

              {/* ========================================================= */}
              {/* MỤC 4: CHI TIẾT QUÁN & GIỜ MỞ (7 NGÀY, AVATAR, COVER, MENU) */}
              {/* ========================================================= */}
              {adminReviewStep === 4 && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-700/80">
                    <div>
                      <h4 className="text-sm font-bold text-white flex items-center gap-1.5">
                        <Clock className="w-4 h-4 text-orange-400" /> 4. Chi tiết quán, Hình ảnh & Lịch hoạt động 7 ngày
                      </h4>
                      <p className="text-[11px] text-slate-400 mt-0.5">Kiểm tra khung giờ mở cửa, ảnh nhận diện quán và hình ảnh thực đơn</p>
                    </div>
                    <span className="text-[11px] text-slate-400 bg-slate-900/60 px-2.5 py-1 rounded-lg border border-slate-700/60">
                      Mục 4 / 5
                    </span>
                  </div>

                  {/* Lịch hoạt động 7 ngày */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-3">
                    <h5 className="font-bold text-orange-400 border-b border-slate-800 pb-1.5 flex items-center gap-1.5">
                      <Calendar className="w-4 h-4" /> Lịch mở cửa trong tuần (Thứ 2 đến Chủ nhật)
                    </h5>
                    <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
                      {['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => {
                        const dayInfo = selectedStore.operatingHours?.[d] || { isOpen: true, openTime: '08:00', closeTime: '22:00' };
                        return (
                          <div key={d} className={`p-2.5 rounded-xl border text-center ${dayInfo.isOpen
                              ? 'bg-slate-800/80 border-slate-700 text-slate-200'
                              : 'bg-slate-950/40 border-slate-800 text-slate-500'
                            }`}>
                            <div className="font-bold text-xs text-white mb-1">{DAY_LABELS[d]}</div>
                            <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold mb-1 ${dayInfo.isOpen ? 'bg-emerald-500/20 text-emerald-400' : 'bg-red-500/20 text-red-400'
                              }`}>
                              {dayInfo.isOpen ? 'Mở cửa' : 'Đóng cửa'}
                            </span>
                            <div className="text-[10px] font-mono text-slate-300">
                              {dayInfo.isOpen ? `${dayInfo.openTime || '08:00'} - ${dayInfo.closeTime || '22:00'}` : '--:--'}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Hình ảnh nhận diện quán */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-3">
                    <h5 className="font-bold text-orange-400 border-b border-slate-800 pb-1.5">Hình ảnh nhận diện quán</h5>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-[11px] text-slate-400 font-medium">Ảnh đại diện quán (Avatar / Logo - 550x550px)</span>
                          {selectedStore.image && <span className="text-[10px] text-emerald-400 font-bold">✓ Đã tải lên</span>}
                        </div>
                        {selectedStore.image ? (
                          <div
                            onClick={() => setPreviewImage({ url: selectedStore.image, title: 'Ảnh đại diện quán: ' + selectedStore.name })}
                            className="relative aspect-square max-w-[200px] mx-auto rounded-xl overflow-hidden border border-slate-700 bg-slate-950 group cursor-pointer shadow-md"
                          >
                            <img src={selectedStore.image} alt="Avatar" className="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-1.5 text-white font-bold text-xs">
                              <ZoomIn className="w-4 h-4" /> Phóng to
                            </div>
                          </div>
                        ) : (
                          <div className="aspect-square max-w-[200px] mx-auto rounded-xl border border-dashed border-slate-700 flex items-center justify-center text-slate-500">
                            Chưa tải lên Avatar
                          </div>
                        )}
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <span className="text-[11px] text-slate-400 font-medium">Ảnh bìa quán (Cover photo - 960x550px)</span>
                          {selectedStore.coverImage && <span className="text-[10px] text-emerald-400 font-bold">✓ Đã tải lên</span>}
                        </div>
                        {selectedStore.coverImage ? (
                          <div
                            onClick={() => setPreviewImage({ url: selectedStore.coverImage, title: 'Ảnh bìa quán: ' + selectedStore.name })}
                            className="relative aspect-[16/9] rounded-xl overflow-hidden border border-slate-700 bg-slate-950 group cursor-pointer shadow-md"
                          >
                            <img src={selectedStore.coverImage} alt="Cover" className="w-full h-full object-cover group-hover:scale-105 transition duration-300" />
                            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center gap-1.5 text-white font-bold text-xs">
                              <ZoomIn className="w-4 h-4" /> Phóng to
                            </div>
                          </div>
                        ) : (
                          <div className="aspect-[16/9] rounded-xl border border-dashed border-slate-700 flex items-center justify-center text-slate-500">
                            Chưa tải lên Ảnh bìa
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Thông tin dịch vụ & Thực đơn */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-2.5">
                    <h5 className="font-bold text-orange-400 border-b border-slate-800 pb-1.5">Vận hành & Dịch vụ</h5>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div><span className="text-slate-400">Phí gửi xe:</span> <strong className="text-white block mt-0.5">{selectedStore.parkingFee || 'Miễn phí'}</strong></div>
                      <div><span className="text-slate-400">Chuẩn bị món:</span> <strong className="text-white block mt-0.5">{selectedStore.prep_time || 15} phút</strong></div>
                      <div><span className="text-slate-400">Loại hình dịch vụ:</span> <strong className="text-slate-300 block mt-0.5">{selectedStore.serviceTypes?.join(', ') || 'Quán ăn'}</strong></div>
                      <div><span className="text-slate-400">Ẩm thực:</span> <strong className="text-slate-300 block mt-0.5">{selectedStore.cuisineTypes?.join(', ') || 'Món Việt'}</strong></div>
                      <div className="col-span-2 sm:col-span-4"><span className="text-slate-400">Món đặc trưng:</span> <strong className="text-slate-200">{selectedStore.featuredDishes?.join(', ') || 'Chưa cập nhật'}</strong></div>
                    </div>

                    {selectedStore.menuImages?.length > 0 && (
                      <div className="pt-2 border-t border-slate-800">
                        <p className="text-[11px] text-slate-400 font-bold mb-2">Ảnh thực đơn đính kèm ({selectedStore.menuImages.length} ảnh):</p>
                        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
                          {selectedStore.menuImages.map((mImg, idx) => (
                            <div
                              key={idx}
                              onClick={() => setPreviewImage({ url: mImg, title: `Thực đơn ${idx + 1} - ${selectedStore.name}` })}
                              className="relative aspect-square rounded-lg overflow-hidden border border-slate-700 bg-slate-950 group cursor-pointer"
                            >
                              <img src={mImg} alt={`Menu ${idx + 1}`} className="w-full h-full object-cover group-hover:scale-105 transition" />
                              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center">
                                <ZoomIn className="w-3.5 h-3.5 text-white" />
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* ========================================================= */}
              {/* MỤC 5: TỔNG QUAN & DUYỆT HỒ SƠ */}
              {/* ========================================================= */}
              {adminReviewStep === 5 && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-700/80">
                    <div>
                      <h4 className="text-sm font-bold text-white flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" /> 5. Bảng tổng quan đối soát & Quyết định duyệt
                      </h4>
                      <p className="text-[11px] text-slate-400 mt-0.5">Kiểm tra lại toàn bộ 4 bước trước khi phê duyệt hoặc từ chối quán</p>
                    </div>
                    <span className="text-[11px] text-slate-400 bg-slate-900/60 px-2.5 py-1 rounded-lg border border-slate-700/60">
                      Mục 5 / 5
                    </span>
                  </div>

                  {/* Bảng checklist 4 mục */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 space-y-3">
                    <h5 className="font-bold text-white border-b border-slate-800 pb-2">Checklist hồ sơ mở quán</h5>
                    <div className="space-y-2.5 text-xs">
                      <div className="flex items-start gap-2.5 p-2 rounded-lg bg-slate-800/60 border border-slate-700/40">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                        <div className="flex-1">
                          <span className="font-bold text-slate-200">1. Thông tin quán & Định vị: </span>
                          <span className="text-slate-300">{selectedStore.name} — {selectedStore.address} (GPS: {selectedStore.latitude || 10.7769}, {selectedStore.longitude || 106.7009})</span>
                        </div>
                      </div>

                      <div className="flex items-start gap-2.5 p-2 rounded-lg bg-slate-800/60 border border-slate-700/40">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                        <div className="flex-1">
                          <span className="font-bold text-slate-200">2. Đại diện & Pháp lý: </span>
                          <span className="text-slate-300">
                            {selectedStore.representativeName} (CCCD: {selectedStore.citizenId || 'N/A'} • Nơi cấp: {selectedStore.citizenIdPlace || 'Chưa điền'}) — Danh nghĩa:{' '}
                            <strong className="text-orange-400">{selectedStore.merchantType === 'ENTERPRISE' ? 'Doanh nghiệp' : selectedStore.merchantType === 'HOUSEHOLD' ? 'Hộ kinh doanh' : 'Cá nhân'}</strong>
                          </span>
                        </div>
                      </div>

                      <div className="flex items-start gap-2.5 p-2 rounded-lg bg-slate-800/60 border border-slate-700/40">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                        <div className="flex-1">
                          <span className="font-bold text-slate-200">3. Ngân hàng thụ hưởng: </span>
                          <span className="text-slate-300">{selectedStore.bankName} - STK: {selectedStore.bankAccountNumber} ({selectedStore.bankAccountHolder})</span>
                        </div>
                      </div>

                      <div className="flex items-start gap-2.5 p-2 rounded-lg bg-slate-800/60 border border-slate-700/40">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                        <div className="flex-1">
                          <span className="font-bold text-slate-200">4. Vận hành & Giờ mở cửa: </span>
                          <span className="text-slate-300">Đã thiết lập khung giờ 7 ngày, ảnh đại diện & ảnh bìa quán (Đăng ký mở quán miễn phí 0đ)</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Trạng thái hiện tại & Quyết định */}
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-700/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="text-slate-400 text-xs">Trạng thái phê duyệt quán hiện tại:</div>
                      <div className="flex items-center gap-2 mt-1">
                        <span className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${selectedStore.status === 'BANNED' || selectedStore.status === 'LOCKED' || selectedStore.banInfo?.isBanned
                            ? 'bg-red-500/20 text-red-400 border-red-500/40'
                            : selectedStore.status === 'ACTIVE'
                              ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30'
                              : selectedStore.status === 'REJECTED'
                                ? 'bg-rose-500/20 text-rose-400 border-rose-500/30'
                                : 'bg-amber-500/20 text-amber-400 border-amber-500/30'
                          }`}>
                          {selectedStore.status === 'BANNED' || selectedStore.status === 'LOCKED' || selectedStore.banInfo?.isBanned
                            ? 'ĐÃ BỊ KHÓA (BANNED)'
                            : selectedStore.status === 'ACTIVE'
                              ? 'ĐÃ DUYỆT (ACTIVE)'
                              : selectedStore.status === 'REJECTED'
                                ? 'BỊ TỪ CHỐI (REJECTED)'
                                : 'CHỜ DUYỆT (PENDING)'}
                        </span>
                        {selectedStore.rejectReason && (
                          <span className="text-xs text-red-400">Lý do từ chối: {selectedStore.rejectReason}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5">
                      {/* NẾU QUÁN ĐANG ACTIVE: Tặng tiền Ví, Gửi cảnh báo & Khóa quán */}
                      {selectedStore.status === 'ACTIVE' && !selectedStore.banInfo?.isBanned && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleOpenGrantModal(selectedStore)}
                            className="px-4 py-2.5 rounded-xl bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-300 text-xs font-bold border border-emerald-500/40 transition shadow-sm flex items-center gap-1.5"
                          >
                            <Gift className="w-4 h-4 text-emerald-400" /> Tặng tiền Ví
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenWarnModal(selectedStore)}
                            className="px-4 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-xs font-bold border border-amber-500/30 transition shadow-sm flex items-center gap-1.5"
                          >
                            <AlertCircle className="w-4 h-4 text-amber-400" /> Gửi cảnh báo
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenBanModal(selectedStore)}
                            className="px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold shadow-lg shadow-red-600/30 transition flex items-center gap-1.5"
                          >
                            <Lock className="w-4 h-4" /> Khóa quán
                          </button>
                        </>
                      )}

                      {/* NẾU QUÁN ĐANG BỊ KHÓA / BANNED: Gửi cảnh báo & Mở khóa quán */}
                      {(selectedStore.status === 'BANNED' || selectedStore.status === 'LOCKED' || selectedStore.banInfo?.isBanned) && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleOpenWarnModal(selectedStore)}
                            className="px-4 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-xs font-bold border border-amber-500/30 transition shadow-sm flex items-center gap-1.5"
                          >
                            <AlertCircle className="w-4 h-4 text-amber-400" /> Gửi cảnh báo
                          </button>
                          <button
                            type="button"
                            onClick={() => handleUnbanStore(selectedStore._id)}
                            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/30 transition flex items-center gap-1.5"
                          >
                            <Unlock className="w-4 h-4" /> Mở khóa quán ngay
                          </button>
                        </>
                      )}

                      {/* NẾU QUÁN ĐANG CHỜ DUYỆT (PENDING): Hiển thị Từ chối & Duyệt mở quán */}
                      {(!selectedStore.status || selectedStore.status === 'PENDING') && (
                        <>
                          <button
                            type="button"
                            onClick={() => setShowRejectModal(true)}
                            className="px-4 py-2.5 rounded-xl bg-red-500/20 hover:bg-red-500/30 text-red-300 text-xs font-bold border border-red-500/30 transition shadow-sm"
                          >
                            Từ chối hồ sơ
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApproveStore(selectedStore._id)}
                            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/30 transition flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-4 h-4" /> Duyệt mở quán ngay
                          </button>
                        </>
                      )}

                      {/* NẾU QUÁN BỊ TỪ CHỐI (REJECTED): Có thể duyệt lại */}
                      {selectedStore.status === 'REJECTED' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleOpenWarnModal(selectedStore)}
                            className="px-4 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-xs font-bold border border-amber-500/30 transition shadow-sm flex items-center gap-1.5"
                          >
                            <AlertCircle className="w-4 h-4 text-amber-400" /> Gửi cảnh báo
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApproveStore(selectedStore._id)}
                            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/30 transition flex items-center gap-1.5"
                          >
                            <CheckCircle2 className="w-4 h-4" /> Phê duyệt lại quán
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer (Điều hướng 5 bước & Quyết định) */}
            <div className="p-4 border-t border-slate-700 bg-slate-900/60 flex flex-col sm:flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-2 w-full sm:w-auto justify-between sm:justify-start">
                <button
                  type="button"
                  disabled={adminReviewStep <= 1}
                  onClick={() => setAdminReviewStep((p) => Math.max(1, p - 1))}
                  className="px-3.5 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-semibold text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed transition flex items-center gap-1"
                >
                  <ChevronLeft className="w-4 h-4" /> Mục trước
                </button>
                <span className="text-xs text-slate-400 font-medium px-2">
                  Mục {adminReviewStep} / 5
                </span>
                <button
                  type="button"
                  disabled={adminReviewStep >= 5}
                  onClick={() => setAdminReviewStep((p) => Math.min(5, p + 1))}
                  className="px-3.5 py-2 rounded-xl bg-orange-600 hover:bg-orange-500 text-xs font-bold text-white disabled:opacity-40 disabled:cursor-not-allowed transition flex items-center gap-1 shadow-sm"
                >
                  Mục tiếp theo <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                <button
                  type="button"
                  onClick={() => setSelectedStore(null)}
                  className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-semibold text-slate-300 transition"
                >
                  Đóng
                </button>

                {/* NẾU QUÁN ĐÃ ACTIVE: Gửi cảnh báo & Khóa quán */}
                {selectedStore.status === 'ACTIVE' && !selectedStore.banInfo?.isBanned && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleOpenWarnModal(selectedStore)}
                      className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-xs font-bold border border-amber-500/30 transition flex items-center gap-1"
                    >
                      <AlertCircle className="w-3.5 h-3.5 text-amber-400" /> Gửi cảnh báo
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenBanModal(selectedStore)}
                      className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold shadow-md shadow-red-600/20 transition flex items-center gap-1"
                    >
                      <Lock className="w-3.5 h-3.5" /> Khóa quán
                    </button>
                  </>
                )}

                {/* NẾU QUÁN ĐANG BỊ KHÓA: Gửi cảnh báo & Mở khóa quán */}
                {(selectedStore.status === 'BANNED' || selectedStore.status === 'LOCKED' || selectedStore.banInfo?.isBanned) && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleOpenWarnModal(selectedStore)}
                      className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-xs font-bold border border-amber-500/30 transition flex items-center gap-1"
                    >
                      <AlertCircle className="w-3.5 h-3.5 text-amber-400" /> Gửi cảnh báo
                    </button>
                    <button
                      type="button"
                      onClick={() => handleUnbanStore(selectedStore._id)}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md shadow-emerald-600/20 transition flex items-center gap-1"
                    >
                      <Unlock className="w-3.5 h-3.5" /> Mở khóa quán
                    </button>
                  </>
                )}

                {/* NẾU QUÁN CHỜ DUYỆT (PENDING): Từ chối & Duyệt quán */}
                {(!selectedStore.status || selectedStore.status === 'PENDING') && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowRejectModal(true)}
                      className="px-4 py-2 rounded-xl bg-red-500/20 hover:bg-red-500/30 text-red-300 text-xs font-semibold border border-red-500/30 transition"
                    >
                      Từ chối
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproveStore(selectedStore._id)}
                      className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md shadow-emerald-600/20 transition flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5 stroke-[3]" /> Duyệt quán
                    </button>
                  </>
                )}

                {/* NẾU QUÁN BỊ TỪ CHỐI (REJECTED): Phê duyệt lại */}
                {selectedStore.status === 'REJECTED' && (
                  <button
                    type="button"
                    onClick={() => handleApproveStore(selectedStore._id)}
                    className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md shadow-emerald-600/20 transition flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5 stroke-[3]" /> Phê duyệt lại quán
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox Phóng to Xem Chi Tiết Ảnh Giấy Tờ */}
      {previewImage && (
        <div
          className="fixed inset-0 z-[60] bg-black/90 backdrop-blur-md flex flex-col items-center justify-center p-3 sm:p-5"
          onClick={() => setPreviewImage(null)}
        >
          <div
            className="relative max-w-4xl max-h-[92vh] w-full flex flex-col bg-slate-900 border border-slate-700 rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 bg-slate-800/90 border-b border-slate-700 text-xs">
              <span className="font-bold text-slate-200 truncate pr-4">{previewImage.title || 'Xem ảnh hồ sơ quán'}</span>
              <div className="flex items-center gap-2 flex-shrink-0">
                {previewImage.url && (
                  <a
                    href={previewImage.url}
                    target="_blank"
                    rel="noreferrer"
                    className="px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-200 font-medium flex items-center gap-1 transition"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Mở trong tab mới
                  </a>
                )}
                <button
                  onClick={() => setPreviewImage(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-700 transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>
            <div className="p-4 flex items-center justify-center overflow-auto max-h-[82vh] bg-slate-950/70">
              <img
                src={previewImage.url}
                alt={previewImage.title || 'Chi tiết ảnh'}
                className="max-h-[76vh] max-w-full object-contain rounded-lg border border-slate-800 shadow-xl"
              />
            </div>
          </div>
        </div>
      )}

      {/* Modal Từ Chối Hồ Sơ (Nhập lý do) */}
      {showRejectModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-800 rounded-2xl max-w-md w-full p-6 border border-slate-700 text-slate-200 shadow-2xl">
            <h3 className="text-base font-bold text-red-400 mb-2">Lý do từ chối hồ sơ quán</h3>
            <p className="text-xs text-slate-400 mb-4">
              Người bán sẽ nhìn thấy lý do này trên ứng dụng để chỉnh sửa và gửi lại.
            </p>

            <textarea
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="vd: Ảnh chụp CCCD bị mờ, địa chỉ kinh doanh chưa rõ số nhà..."
              rows={3}
              className="w-full p-3 bg-slate-900 border border-slate-700 rounded-xl text-xs text-slate-200 focus:outline-none focus:border-red-500 mb-4"
            />

            <div className="flex items-center justify-end gap-2">
              <button
                onClick={() => setShowRejectModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-semibold"
              >
                Hủy
              </button>
              <button
                onClick={handleRejectStore}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold"
              >
                Xác nhận từ chối
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Khóa Quán Có Thời Hạn (Ban Store - Tính toán thời gian & Gửi thông báo) */}
      {showBanModal && (banTargetStore || selectedStore) && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-800 rounded-2xl max-w-lg w-full p-6 border border-red-500/40 text-slate-200 shadow-2xl relative animate-fadeIn">
            <button
              onClick={() => {
                setShowBanModal(false);
                setBanTargetStore(null);
              }}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-red-500/20 border border-red-500/40 text-red-400 flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">Khóa hoạt động quán ăn</h3>
                <p className="text-xs text-slate-400">
                  Quán: <strong className="text-red-300">{(banTargetStore || selectedStore).name}</strong>
                </p>
              </div>
            </div>

            <div className="space-y-4 text-xs">
              {/* Chọn số ngày cấm nhanh */}
              <div>
                <label className="block font-bold text-slate-300 mb-1.5">
                  1. Chọn thời gian cấm hoạt động:
                </label>
                <div className="flex flex-wrap gap-1.5 mb-2.5">
                  {[3, 7, 14, 30, 90].map((days) => (
                    <button
                      key={days}
                      type="button"
                      onClick={() => handleDurationDaysChange(days)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition border ${banDurationDays === days
                          ? 'bg-red-600 text-white border-red-500 shadow-sm'
                          : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-700'
                        }`}
                    >
                      {days} ngày
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-400 text-[11px] mb-1">Số ngày cụ thể:</label>
                    <div className="relative">
                      <input
                        type="number"
                        min="1"
                        max="365"
                        value={banDurationDays}
                        onChange={(e) => handleDurationDaysChange(e.target.value)}
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-red-500 font-bold"
                      />
                      <span className="absolute right-3 top-2.5 text-slate-400 text-xs">ngày</span>
                    </div>
                  </div>

                  <div>
                    <label className="block text-slate-400 text-[11px] mb-1">Hoặc chọn thời hạn mở cấm:</label>
                    <input
                      type="datetime-local"
                      value={banUntilDate}
                      onChange={(e) => handleBanUntilDateChange(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-red-500 text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Bảng hiển thị thông tin tính toán thời gian cấm cho Admin thấy */}
              <div className="p-3.5 rounded-xl bg-slate-900/90 border border-red-500/30 space-y-2">
                <div className="text-[11px] font-bold text-red-300 uppercase tracking-wide flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5" /> Bảng tính thời hạn lệnh cấm
                </div>
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="p-2 rounded-lg bg-slate-800/80 border border-slate-700/60">
                    <span className="text-slate-400 block">Thời lượng bị cấm:</span>
                    <strong className="text-red-400 text-sm">{banDurationDays} ngày</strong>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-800/80 border border-slate-700/60">
                    <span className="text-slate-400 block">Bắt đầu hiệu lực:</span>
                    <strong className="text-white text-xs">Ngay bây giờ</strong>
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-red-950/40 border border-red-500/40 text-red-200">
                  <span className="text-red-300/80 block text-[10px]">Dự kiến mở khóa quán lúc:</span>
                  <strong className="text-red-200 text-xs flex items-center gap-1 mt-0.5">
                    <Clock className="w-3.5 h-3.5 text-red-400" />
                    {banUntilDate ? new Date(banUntilDate).toLocaleString('vi-VN', { dateStyle: 'full', timeStyle: 'short' }) : 'Chưa chọn'}
                  </strong>
                </div>
              </div>

              {/* Lý do khóa quán & Mẫu gợi ý */}
              <div>
                <label className="block font-bold text-slate-300 mb-1.5">
                  2. Lý do khóa quán (sẽ gửi thông báo đến chủ quán) *:
                </label>
                <div className="flex flex-wrap gap-1 mb-2">
                  {[
                    'Hủy đơn hàng của khách liên tục',
                    'Vi phạm vệ sinh an toàn thực phẩm',
                    'Gian lận khuyến mãi / voucher',
                    'Chất lượng món ăn bị phản ánh xấu',
                    'Địa chỉ & giấy tờ không đúng thực tế'
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setBanReason(preset)}
                      className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-700 text-slate-300 text-[10px] border border-slate-700 transition"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <textarea
                  value={banReason}
                  onChange={(e) => setBanReason(e.target.value)}
                  placeholder="Ghi rõ lý do quán bị khóa và hướng dẫn cần thiết để chủ quán nắm được..."
                  rows={3}
                  className="w-full p-3 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-red-500 text-xs"
                />
              </div>

              {/* Ghi chú về thông báo */}
              <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[11px] flex items-start gap-2">
                <Info className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Hệ thống sẽ chuyển trạng thái quán sang <strong>BANNED</strong>, ẩn quán trên ứng dụng khách hàng và gửi thông báo chính thức đến trung tâm thông báo của chủ quán.
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-700">
                <button
                  type="button"
                  disabled={banningStore}
                  onClick={() => setShowBanModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-semibold text-slate-200"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  disabled={banningStore}
                  onClick={handleConfirmBanStore}
                  className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs font-bold shadow-lg shadow-red-600/30 transition flex items-center gap-1.5 disabled:opacity-50"
                >
                  {banningStore ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Đang khóa quán...
                    </>
                  ) : (
                    <>
                      <Lock className="w-3.5 h-3.5" /> Xác nhận khóa quán ({banDurationDays} ngày)
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Gửi Cảnh Báo Tới Chủ Quán (Warn Store) */}
      {showWarnModal && (warnTargetStore || selectedStore) && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-800 rounded-2xl max-w-lg w-full p-6 border border-amber-500/40 text-slate-200 shadow-2xl relative animate-fadeIn">
            <button
              onClick={() => {
                setShowWarnModal(false);
                setWarnTargetStore(null);
              }}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-400 flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">Gửi thông báo cảnh báo tới chủ quán</h3>
                <p className="text-xs text-slate-400">
                  Quán: <strong className="text-amber-300">{(warnTargetStore || selectedStore).name}</strong>
                </p>
              </div>
            </div>

            <div className="space-y-4 text-xs">
              {/* Tiêu đề cảnh báo */}
              <div>
                <label className="block font-bold text-slate-300 mb-1.5">
                  1. Tiêu đề cảnh báo *:
                </label>
                <div className="flex flex-wrap gap-1 mb-2">
                  {[
                    'Cảnh báo tỷ lệ hủy đơn cao bất thường',
                    'Cảnh báo chất lượng món ăn & vệ sinh',
                    'Yêu cầu cập nhật giấy tờ kinh doanh & ATTP',
                    'Nhắc nhở tuân thủ thời gian mở quán'
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setWarnTitle(preset)}
                      className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-700 text-slate-300 text-[10px] border border-slate-700 transition"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={warnTitle}
                  onChange={(e) => setWarnTitle(e.target.value)}
                  placeholder="Nhập tiêu đề cảnh báo..."
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-amber-500 font-semibold"
                />
              </div>

              {/* Nội dung cảnh báo */}
              <div>
                <label className="block font-bold text-slate-300 mb-1.5">
                  2. Nội dung cảnh báo chi tiết *:
                </label>
                <textarea
                  value={warnContent}
                  onChange={(e) => setWarnContent(e.target.value)}
                  placeholder="Nhập chi tiết các vi phạm và yêu cầu chủ quán khắc phục trong vòng bao lâu..."
                  rows={4}
                  className="w-full p-3 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-amber-500 text-xs"
                />
              </div>

              <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[11px] flex items-start gap-2">
                <Bell className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Thông báo sẽ hiển thị trực tiếp trong hòm thư của Đối tác chủ quán và gửi tín hiệu cảnh báo trên trang Dashboard của chủ quán.
                </span>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-700">
                <button
                  type="button"
                  disabled={warningStore}
                  onClick={() => setShowWarnModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-xs font-semibold text-slate-200"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  disabled={warningStore}
                  onClick={handleConfirmWarnStore}
                  className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-lg shadow-amber-600/30 transition flex items-center gap-1.5 disabled:opacity-50"
                >
                  {warningStore ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Đang gửi...
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" /> Gửi cảnh báo ngay
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Thêm / Sửa Quán (Admin CRUD) */}
      {showStoreEditModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-800 rounded-2xl max-w-md w-full p-6 border border-slate-700 text-slate-200 shadow-2xl relative">
            <button
              onClick={() => setShowStoreEditModal(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <h3 className="text-base font-bold text-white mb-4">
              {editingStoreId ? 'Chỉnh sửa thông tin quán' : 'Thêm quán mới'}
            </h3>

            <form onSubmit={handleSaveStore} className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-300 mb-1">Tên quán ăn *</label>
                <input
                  type="text"
                  value={storeFormData.name}
                  onChange={(e) => setStoreFormData({ ...storeFormData, name: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  required
                />
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1">Địa chỉ quán *</label>
                <input
                  type="text"
                  value={storeFormData.address}
                  onChange={(e) => setStoreFormData({ ...storeFormData, address: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Số điện thoại</label>
                  <input
                    type="text"
                    value={storeFormData.phone}
                    onChange={(e) => setStoreFormData({ ...storeFormData, phone: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Đánh giá (1-5)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="1"
                    max="5"
                    value={storeFormData.rating}
                    onChange={(e) => setStoreFormData({ ...storeFormData, rating: parseFloat(e.target.value) })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <label className="block font-bold text-slate-300">Ảnh đại diện quán</label>
                <div className="flex items-center gap-3">
                  <div className="w-14 h-14 rounded-xl bg-slate-900 border border-slate-700 overflow-hidden flex items-center justify-center shrink-0">
                    {storeFormData.image ? (
                      <img src={storeFormData.image} alt="Avatar quán" className="w-full h-full object-cover" />
                    ) : (
                      <ImageIcon className="w-5 h-5 text-slate-500" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0 space-y-1.5">
                    <input
                      type="text"
                      value={storeFormData.image}
                      onChange={(e) => setStoreFormData({ ...storeFormData, image: e.target.value })}
                      placeholder="https://... hoặc tải ảnh từ máy"
                      className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        ref={storeImageFileInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/jpg,image/webp,image/gif"
                        className="hidden"
                        onChange={handleAdminStoreImageUpload}
                      />
                      <button
                        type="button"
                        disabled={uploadingStoreImage}
                        onClick={() => storeImageFileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-orange-600/20 hover:bg-orange-600/30 text-orange-300 border border-orange-500/30 font-bold text-[11px] cursor-pointer disabled:opacity-50"
                      >
                        {uploadingStoreImage ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        <span>{uploadingStoreImage ? 'Đang tải...' : 'Tải ảnh từ máy'}</span>
                      </button>
                      {storeFormData.image && (
                        <button
                          type="button"
                          disabled={uploadingStoreImage}
                          onClick={() => setStoreFormData({ ...storeFormData, image: '' })}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30 font-bold text-[11px] cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Gỡ ảnh</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1">Trạng thái</label>
                <select
                  value={storeFormData.status}
                  onChange={(e) => setStoreFormData({ ...storeFormData, status: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                >
                  <option value="ACTIVE">Đang hoạt động (ACTIVE)</option>
                  <option value="PENDING">Chờ duyệt (PENDING)</option>
                  <option value="REJECTED">Bị từ chối (REJECTED)</option>
                </select>
              </div>

              <div className="pt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowStoreEditModal(false)}
                  className="px-4 py-2 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-orange-600 hover:bg-orange-500 text-white font-bold rounded-xl"
                >
                  Lưu
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Thêm / Sửa Tài Khoản (User CRUD) */}
      {showUserModal && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-800 rounded-2xl max-w-md w-full p-6 border border-slate-700 text-slate-200 shadow-2xl relative">
            <button
              onClick={() => setShowUserModal(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <h3 className="text-base font-bold text-white mb-4">
              {editingUserId ? 'Chỉnh sửa tài khoản' : 'Tạo tài khoản mới'}
            </h3>

            <form onSubmit={handleSaveUser} className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-300 mb-1">Họ và tên *</label>
                <input
                  type="text"
                  value={userForm.name}
                  onChange={(e) => setUserForm({ ...userForm, name: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  required
                />
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1">Email *</label>
                <input
                  type="email"
                  disabled={!!editingUserId}
                  value={userForm.email}
                  onChange={(e) => setUserForm({ ...userForm, email: e.target.value })}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500 disabled:opacity-50"
                  required
                />
              </div>

              {!editingUserId && (
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Mật khẩu *</label>
                  <input
                    type="password"
                    value={userForm.password}
                    onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                    required
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Vai trò (Role)</label>
                  <select
                    value={userForm.role}
                    onChange={(e) => setUserForm({ ...userForm, role: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  >
                    <option value="USER">USER (Người dùng / Chủ quán)</option>
                    <option value="ADMIN">ADMIN (Quản trị viên)</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Số điện thoại</label>
                  <input
                    type="text"
                    value={userForm.phone}
                    onChange={(e) => setUserForm({ ...userForm, phone: e.target.value })}
                    placeholder={userForm.linkedPhone || 'Nhập số điện thoại...'}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>
              </div>

              {/* Hiển thị số điện thoại đã liên kết (từ hồ sơ đăng ký quán / đối tác) */}
              {userForm.linkedPhone && (
                <div className="p-3 rounded-xl bg-orange-500/10 border border-orange-500/30 text-orange-200 flex items-center justify-between gap-3 animate-fadeIn">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-orange-500/20 text-orange-400 flex items-center justify-center shrink-0">
                      <Phone className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <span className="text-[11px] text-slate-400 block font-medium">Số điện thoại đã liên kết:</span>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <strong className="text-white text-xs font-mono font-bold tracking-wide">{userForm.linkedPhone}</strong>
                        {userForm.linkedStore?.name && (
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-orange-300 border border-slate-700 truncate max-w-[200px]">
                            Quán: {userForm.linkedStore.name}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  {userForm.phone !== userForm.linkedPhone && (
                    <button
                      type="button"
                      onClick={() => setUserForm({ ...userForm, phone: userForm.linkedPhone })}
                      className="px-2.5 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-500 text-white font-bold text-[10px] shrink-0 transition shadow-sm"
                      title="Sử dụng số điện thoại đã liên kết này cho tài khoản"
                    >
                      Dùng số này
                    </button>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2 pt-2">
                <input
                  type="checkbox"
                  id="userActiveCheck"
                  checked={userForm.isActive}
                  onChange={(e) => setUserForm({ ...userForm, isActive: e.target.checked })}
                  className="rounded text-orange-600 focus:ring-orange-500"
                />
                <label htmlFor="userActiveCheck" className="font-bold text-slate-300 cursor-pointer">
                  Kích hoạt tài khoản (Cho phép đăng nhập)
                </label>
              </div>

              <div className="pt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowUserModal(false)}
                  className="px-4 py-2 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-orange-600 hover:bg-orange-500 text-white font-bold rounded-xl"
                >
                  Lưu
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Khóa Tài Khoản (Ngày / Tháng / Năm / Vô thời hạn + Lý do & Comment) */}
      {showLockUserModal && lockTargetUser && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmLockUser}
            className="bg-[#fffdfa] dark:bg-[#1e1b18] rounded-2xl max-w-lg w-full p-6 border border-amber-400/70 dark:border-amber-500/40 text-[#2b2721] dark:text-[#ede6d8] shadow-2xl relative animate-fadeIn space-y-4 max-h-[92vh] overflow-y-auto"
          >
            <button
              type="button"
              onClick={() => {
                setShowLockUserModal(false);
                setLockTargetUser(null);
              }}
              className="absolute top-4 right-4 p-1 rounded-lg text-[#2b2721]/60 dark:text-[#ede6d8]/60 hover:text-[#2b2721] dark:hover:text-white hover:bg-[#f2ece1] dark:hover:bg-[#2a241e] cursor-pointer transition-colors"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-500/20 border border-amber-300 dark:border-amber-500/40 text-amber-800 dark:text-amber-300 flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-base font-bold text-[#2b2721] dark:text-[#ede6d8]">Khóa tài khoản người dùng</h3>
                <p className="text-xs text-[#2b2721]/70 dark:text-[#ede6d8]/70 truncate">
                  Tài khoản: <strong className="text-amber-800 dark:text-amber-300">{lockTargetUser.name}</strong> ({lockTargetUser.email})
                </p>
              </div>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-bold text-[#2b2721] dark:text-[#ede6d8] mb-1.5">
                  1. Chọn thời hạn khóa tài khoản:
                </label>
                <div className="flex flex-wrap gap-1.5 mb-2.5">
                  {[
                    { label: '7 ngày', unit: 'days', value: 7 },
                    { label: '30 ngày', unit: 'days', value: 30 },
                    { label: '3 tháng', unit: 'months', value: 3 },
                    { label: '1 năm', unit: 'years', value: 1 },
                    { label: 'Vô thời hạn', unit: 'permanent', value: 1 }
                  ].map((preset) => {
                    const active =
                      lockDurationUnit === preset.unit &&
                      (preset.unit === 'permanent' || Number(lockDurationValue) === preset.value);
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setLockDurationUnit(preset.unit);
                          setLockDurationValue(preset.value);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer ${
                          active
                            ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                            : 'bg-[#f8f4ec] dark:bg-[#24201b] text-[#2b2721] dark:text-[#ede6d8] border-[rgba(43,39,33,0.16)] dark:border-[rgba(240,234,224,0.14)] hover:border-amber-400'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[#2b2721]/70 dark:text-[#ede6d8]/70 text-[11px] mb-1">Đơn vị thời gian:</label>
                    <select
                      value={lockDurationUnit}
                      onChange={(e) => setLockDurationUnit(e.target.value)}
                      className="w-full px-3 py-2 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-[#2b2721] dark:text-[#ede6d8] focus:outline-none focus:border-amber-500 font-semibold"
                    >
                      <option value="days">Theo Ngày</option>
                      <option value="months">Theo Tháng</option>
                      <option value="years">Theo Năm</option>
                      <option value="permanent">Vô thời hạn</option>
                    </select>
                  </div>

                  {lockDurationUnit !== 'permanent' && (
                    <div>
                      <label className="block text-[#2b2721]/70 dark:text-[#ede6d8]/70 text-[11px] mb-1">
                        Nhập số {lockDurationUnit === 'days' ? 'ngày' : lockDurationUnit === 'months' ? 'tháng' : 'năm'}:
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={lockDurationUnit === 'days' ? 3650 : lockDurationUnit === 'months' ? 120 : 100}
                        value={lockDurationValue}
                        onChange={(e) => setLockDurationValue(e.target.value)}
                        className="w-full px-3 py-2 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-[#2b2721] dark:text-[#ede6d8] focus:outline-none focus:border-amber-500 font-bold"
                      />
                    </div>
                  )}
                </div>

                <div className="mt-2.5 p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-500/35 flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-amber-900/80 dark:text-amber-200/80">Thời điểm dự kiến mở khóa:</span>
                  <strong className="text-amber-950 dark:text-amber-300 text-right">
                    {lockDurationUnit === 'permanent'
                      ? 'Vô thời hạn (tới khi Admin mở khóa)'
                      : computeLockPreviewDate(lockDurationUnit, lockDurationValue)?.toLocaleString('vi-VN', {
                          dateStyle: 'full',
                          timeStyle: 'short'
                        })}
                  </strong>
                </div>
              </div>

              <div>
                <label className="block font-bold text-[#2b2721] dark:text-[#ede6d8] mb-1.5">
                  2. Chọn hoặc nhập lý do khóa *:
                </label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {[
                    'Vi phạm điều khoản sử dụng FoodFast',
                    'Spam đơn hàng / Boom hàng nhiều lần',
                    'Gian lận mã giảm giá / Xu thưởng',
                    'Thông tin cá nhân / SĐT giả mạo',
                    'Cửa hàng vi phạm chính sách vận hành',
                    'Lý do khác'
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setLockReason(preset)}
                      className={`px-2.5 py-1 rounded-lg text-[10px] font-semibold border transition cursor-pointer ${
                        lockReason === preset
                          ? 'bg-amber-100 dark:bg-amber-600/30 text-amber-950 dark:text-amber-200 border-amber-500'
                          : 'bg-[#f8f4ec] dark:bg-[#24201b] hover:bg-[#efe8da] dark:hover:bg-[#302922] text-[#2b2721]/85 dark:text-[#ede6d8]/85 border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.14)]'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={lockReason}
                  onChange={(e) => setLockReason(e.target.value)}
                  placeholder="Nhập lý do khóa (hoặc bấm chọn gợi ý phía trên)..."
                  className="w-full px-3 py-2 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-[#2b2721] dark:text-[#ede6d8] focus:outline-none focus:border-amber-500 text-xs"
                />
              </div>

              <div>
                <label className="block font-bold text-[#2b2721] dark:text-[#ede6d8] mb-1.5">
                  3. Comment / Ghi chú chi tiết lý do khóa:
                </label>
                <textarea
                  rows={3}
                  value={lockComment}
                  onChange={(e) => setLockComment(e.target.value)}
                  placeholder="Mô tả chi tiết hành vi vi phạm, bằng chứng hoặc điều kiện mở khóa..."
                  className="w-full p-3 bg-[#fffdfa] dark:bg-[#1a1714] border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.16)] rounded-xl text-[#2b2721] dark:text-[#ede6d8] focus:outline-none focus:border-amber-500 text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)]">
              <button
                type="button"
                disabled={lockingUser}
                onClick={() => {
                  setShowLockUserModal(false);
                  setLockTargetUser(null);
                }}
                className="px-4 py-2 rounded-xl bg-[#f2ece1] dark:bg-[#2a241e] hover:bg-[#e7decb] dark:hover:bg-[#352d25] border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.14)] text-xs font-semibold text-[#2b2721] dark:text-[#ede6d8] cursor-pointer transition-colors"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={lockingUser}
                className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shadow-lg shadow-amber-600/20 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" />
                {lockingUser ? 'Đang khóa...' : 'Xác nhận khóa tài khoản'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Thêm / Sửa Voucher Sàn (Admin Voucher Modal) */}
      {showVoucherModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-slate-800 rounded-2xl max-w-2xl w-full p-6 border border-slate-700 text-slate-200 shadow-2xl relative my-8 animate-fadeIn max-h-[90vh] overflow-y-auto">
            <button
              onClick={() => setShowVoucherModal(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-5 pb-4 border-b border-slate-700">
              <div className="w-10 h-10 rounded-xl bg-orange-500/20 border border-orange-500/30 text-orange-400 flex items-center justify-center shrink-0">
                <Ticket className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">
                  {editingVoucherId ? 'Chỉnh sửa mã Voucher' : 'Tạo Voucher Sàn Mới (Admin Portal)'}
                </h3>
                <p className="text-xs text-slate-400">
                  {editingVoucherId
                    ? 'Cập nhật điều kiện và hạn mức phát hành của voucher.'
                    : 'Thiết lập mã giảm giá toàn sàn, tự động đồng bộ hạn mức với Redis Cache.'}
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveVoucher} className="space-y-4 text-xs">
              {/* Mã Voucher & Tiêu đề */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    1. Mã Voucher * <span className="text-slate-400 font-normal">(Viết hoa không dấu)</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={voucherForm.code}
                    disabled={!!editingVoucherId}
                    onChange={(e) =>
                      setVoucherForm({
                        ...voucherForm,
                        code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '')
                      })
                    }
                    placeholder="VD: FREESHIP50, HELLOHCM..."
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-orange-400 font-mono font-bold tracking-wider focus:outline-none focus:border-orange-500 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    2. Tiêu đề / Mô tả ngắn *
                  </label>
                  <input
                    type="text"
                    required
                    value={voucherForm.title}
                    onChange={(e) => setVoucherForm({ ...voucherForm, title: e.target.value })}
                    placeholder="VD: Giảm 50% phí giao hàng toàn TP.HCM"
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>
              </div>

              {/* Loại giảm giá: Phần trăm vs Số tiền vs Freeship */}
              <div>
                <label className="block font-bold text-slate-300 mb-1.5">
                  3. Loại hình giảm giá *
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setVoucherForm({ ...voucherForm, discount_type: 'PERCENTAGE' })}
                    className={`py-2 px-3 rounded-xl border flex items-center justify-center gap-1.5 font-bold transition ${voucherForm.discount_type === 'PERCENTAGE'
                        ? 'bg-orange-500/20 border-orange-500 text-orange-300 shadow-sm'
                        : 'bg-slate-900 border-slate-700 text-slate-400 hover:border-slate-600'
                      }`}
                  >
                    <Percent className="w-4 h-4 shrink-0" />
                    Giảm theo %
                  </button>
                  <button
                    type="button"
                    onClick={() => setVoucherForm({ ...voucherForm, discount_type: 'FIXED_AMOUNT' })}
                    className={`py-2 px-3 rounded-xl border flex items-center justify-center gap-1.5 font-bold transition ${voucherForm.discount_type === 'FIXED_AMOUNT'
                        ? 'bg-orange-500/20 border-orange-500 text-orange-300 shadow-sm'
                        : 'bg-slate-900 border-slate-700 text-slate-400 hover:border-slate-600'
                      }`}
                  >
                    <DollarSign className="w-4 h-4 shrink-0" />
                    Giảm tiền món (đ)
                  </button>
                  <button
                    type="button"
                    onClick={() => setVoucherForm({ ...voucherForm, discount_type: 'FREE_SHIPPING' })}
                    className={`py-2 px-3 rounded-xl border flex items-center justify-center gap-1.5 font-bold transition ${voucherForm.discount_type === 'FREE_SHIPPING'
                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300 shadow-sm'
                        : 'bg-slate-900 border-slate-700 text-slate-400 hover:border-slate-600'
                      }`}
                  >
                    <Bike className="w-4 h-4 shrink-0" />
                    Giảm phí ship (đ)
                  </button>
                </div>
              </div>

              {/* Giá trị giảm & Giảm tối đa */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    4. Mức giảm giá * {voucherForm.discount_type === 'PERCENTAGE' ? '(%)' : '(VNĐ)'}
                  </label>
                  <input
                    type="number"
                    required
                    min={1}
                    max={voucherForm.discount_type === 'PERCENTAGE' ? 100 : 100000000}
                    value={voucherForm.discount_value}
                    onChange={(e) => setVoucherForm({ ...voucherForm, discount_value: e.target.value })}
                    placeholder={voucherForm.discount_type === 'PERCENTAGE' ? 'VD: 20 (tức 20%)' : 'VD: 25000'}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500 font-semibold"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    5. Giảm tối đa (VNĐ) {voucherForm.discount_type === 'PERCENTAGE' && <span className="text-orange-400 font-normal">(* áp dụng cho %)</span>}
                  </label>
                  <input
                    type="number"
                    min={0}
                    disabled={voucherForm.discount_type !== 'PERCENTAGE'}
                    value={voucherForm.max_discount_amount}
                    onChange={(e) => setVoucherForm({ ...voucherForm, max_discount_amount: e.target.value })}
                    placeholder={voucherForm.discount_type === 'PERCENTAGE' ? 'VD: 50000 (0 nếu không giới hạn)' : 'Không áp dụng với số tiền'}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500 disabled:opacity-40"
                  />
                </div>
              </div>

              {/* Min Order & Hạn mức Quota */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    6. Đơn hàng tối thiểu (Min Order VNĐ)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={voucherForm.min_order_value}
                    onChange={(e) => setVoucherForm({ ...voucherForm, min_order_value: e.target.value })}
                    placeholder="Mặc định 0đ"
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    7. Tổng số lượng phát hành (Usage Quota) *
                  </label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={voucherForm.usage_limit}
                    onChange={(e) => setVoucherForm({ ...voucherForm, usage_limit: e.target.value })}
                    placeholder="VD: 500 lượt"
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500 font-semibold"
                  />
                  <span className="text-[10px] text-slate-400 mt-0.5 block">
                    Đồng bộ ngay với Redis key: <code className="text-orange-400">voucher:quota:&#123;code&#125;</code>
                  </span>
                </div>
              </div>

              {/* Phạm vi địa lý & Nguồn phát hành */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    8. Phạm vi áp dụng (Khu vực / Tỉnh thành)
                  </label>
                  <select
                    value={voucherForm.city_code}
                    onChange={(e) => setVoucherForm({ ...voucherForm, city_code: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  >
                    <option value="ALL">Toàn quốc (Tất cả khu vực)</option>
                    {TOP_CITIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.name} ({c.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    Nguồn phát hành
                  </label>
                  <select
                    value={voucherForm.issuer_type}
                    onChange={(e) => setVoucherForm({ ...voucherForm, issuer_type: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  >
                    <option value="PLATFORM">Voucher Sàn (PLATFORM - Admin tài trợ)</option>
                    <option value="STORE">Voucher Quán (STORE - Quán liên kết)</option>
                  </select>
                </div>
              </div>

              {/* Quán liên kết (nếu chọn STORE) */}
              {voucherForm.issuer_type === 'STORE' && (
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    Chọn Quán áp dụng voucher *:
                  </label>
                  <select
                    value={voucherForm.store_id}
                    onChange={(e) => setVoucherForm({ ...voucherForm, store_id: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                    required={voucherForm.issuer_type === 'STORE'}
                  >
                    <option value="">-- Chọn quán ăn đối tác --</option>
                    {(stores || []).map((st) => (
                      <option key={st._id} value={st._id}>
                        {st.name} ({st.city || st.address || 'Quán đối tác'})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Thời gian hiệu lực: Bắt đầu & Kết thúc */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    9. Ngày bắt đầu hiệu lực
                  </label>
                  <input
                    type="datetime-local"
                    value={voucherForm.start_date}
                    onChange={(e) => setVoucherForm({ ...voucherForm, start_date: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    10. Ngày hết hạn
                  </label>
                  <input
                    type="datetime-local"
                    value={voucherForm.end_date}
                    onChange={(e) => setVoucherForm({ ...voucherForm, end_date: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                  />
                </div>
              </div>

              {/* Kích hoạt trạng thái */}
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="voucherActiveCheck"
                  checked={voucherForm.is_active}
                  onChange={(e) => setVoucherForm({ ...voucherForm, is_active: e.target.checked })}
                  className="rounded text-orange-600 focus:ring-orange-500"
                />
                <label htmlFor="voucherActiveCheck" className="font-bold text-slate-300 cursor-pointer">
                  Kích hoạt mã Voucher này ngay sau khi lưu
                </label>
              </div>

              {/* Thiết lập Voucher Banner Popup Khuyến Mãi */}
              <div className="p-4 rounded-xl bg-orange-950/20 border border-orange-500/30 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Flame className="w-5 h-5 text-orange-400 fill-orange-400 animate-pulse" />
                    <div>
                      <span className="font-bold text-white text-xs block">
                        Hiển thị làm Voucher Banner Popup (Trang chủ)
                      </span>
                      <span className="text-[11px] text-slate-400">
                        Xuất hiện trong popup flash sale trang chủ có nút mũi tên chuyển slide và sao chép mã.
                      </span>
                    </div>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={voucherForm.is_banner}
                      onChange={(e) => setVoucherForm({ ...voucherForm, is_banner: e.target.checked })}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-slate-700 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-orange-600"></div>
                  </label>
                </div>

                {voucherForm.is_banner && (
                  <div className="pt-2 border-t border-orange-500/20 space-y-3 animate-fadeIn">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div className="md:col-span-2">
                        <label className="block font-bold text-slate-300 mb-1">
                          Tiêu đề Banner Popup (Shopee Flash Sale)
                        </label>
                        <input
                          type="text"
                          value={voucherForm.banner_title}
                          onChange={(e) => setVoucherForm({ ...voucherForm, banner_title: e.target.value })}
                          placeholder="VD: Đại Tiệc FoodFast - Giảm 50%"
                          className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-300 mb-1">
                          Thứ tự hiển thị (Order)
                        </label>
                        <input
                          type="number"
                          min="1"
                          value={voucherForm.banner_order}
                          onChange={(e) => setVoucherForm({ ...voucherForm, banner_order: Math.max(1, parseInt(e.target.value) || 1) })}
                          placeholder="1, 2, 3..."
                          className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block font-bold text-slate-300 mb-1">
                        Mô tả ngắn hiển thị trên popup
                      </label>
                      <textarea
                        rows={2}
                        value={voucherForm.banner_description}
                        onChange={(e) => setVoucherForm({ ...voucherForm, banner_description: e.target.value })}
                        placeholder="VD: Áp dụng cho tất cả quán ăn đối tác tại TP. Hồ Chí Minh & toàn quốc. Giảm tối đa 50.000đ cho đơn hàng đầu tiên!"
                        className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500 resize-none"
                      />
                    </div>

                    <div>
                      <label className="block font-bold text-slate-300 mb-1">
                        Hình ảnh Banner Popup sống động
                      </label>
                      <div className="flex flex-col sm:flex-row items-center gap-2">
                        <input
                          type="text"
                          value={voucherForm.banner_image}
                          onChange={(e) => setVoucherForm({ ...voucherForm, banner_image: e.target.value })}
                          placeholder="Nhập link ảnh hoặc tải ảnh lên bên cạnh..."
                          className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-orange-500 text-xs font-mono"
                        />
                        <div className="flex items-center gap-1.5 w-full sm:w-auto shrink-0">
                          <label className="px-3 py-2 bg-slate-700 hover:bg-slate-600 text-slate-200 font-bold rounded-xl flex items-center gap-1.5 cursor-pointer text-xs whitespace-nowrap">
                            <Upload className="w-3.5 h-3.5" /> Tải ảnh lên
                            <input
                              type="file"
                              accept="image/*"
                              onChange={handleBannerImageUpload}
                              className="hidden"
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => setVoucherForm({ ...voucherForm, banner_image: '/popups/foodfast-promo.jpg' })}
                            className="px-2.5 py-2 bg-orange-600/30 hover:bg-orange-600/50 text-orange-300 border border-orange-500/40 rounded-xl text-xs font-bold whitespace-nowrap cursor-pointer"
                            title="Sử dụng ảnh mẫu FoodFast Flash Sale"
                          >
                            Ảnh mẫu
                          </button>
                        </div>
                      </div>

                      {/* Khung xem trước ảnh banner nếu có */}
                      {voucherForm.banner_image && (
                        <div className="mt-2 relative h-36 rounded-xl overflow-hidden border border-orange-500/30 group bg-slate-900">
                          <img
                            src={voucherForm.banner_image}
                            alt="Banner Preview"
                            className="w-full h-full object-cover"
                            onError={(e) => {
                              e.currentTarget.src = '/popups/foodfast-promo.jpg';
                            }}
                          />
                          <div className="absolute top-2 left-2 bg-red-600 text-white text-[10px] font-black uppercase px-2 py-0.5 rounded-full flex items-center gap-1 shadow">
                            <Flame className="w-3 h-3 fill-white" /> HOT DEAL HÔM NAY
                          </div>
                          <button
                            type="button"
                            onClick={() => setVoucherForm({ ...voucherForm, banner_image: '' })}
                            className="absolute top-2 right-2 w-6 h-6 rounded-full bg-black/60 hover:bg-red-600 text-white flex items-center justify-center transition cursor-pointer"
                            title="Xóa ảnh banner"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Live Preview Card */}
              <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-700/80">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block mb-2">
                  Xem trước hiển thị (Live Preview)
                </span>
                <div className="flex items-center gap-3 p-3 rounded-xl bg-gradient-to-r from-orange-600/20 via-amber-600/10 to-slate-800 border border-orange-500/30">
                  <div className="w-12 h-12 rounded-xl bg-orange-500 text-white flex flex-col items-center justify-center font-bold shadow-md shrink-0">
                    <Ticket className="w-5 h-5" />
                    <span className="text-[9px] mt-0.5">VOUCHER</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-orange-400 text-sm tracking-wider">
                        {voucherForm.code || 'CODE_PREVIEW'}
                      </span>
                      <span className="text-[9px] px-1.5 py-0.5 rounded bg-blue-500/20 text-blue-300 border border-blue-500/30">
                        {voucherForm.issuer_type === 'PLATFORM' ? 'Voucher Sàn' : 'Voucher Quán'}
                      </span>
                      {voucherForm.is_banner && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-orange-500/20 text-orange-300 border border-orange-500/30 flex items-center gap-0.5">
                          <Flame className="w-2.5 h-2.5 fill-orange-400 text-orange-400" /> Banner #{voucherForm.banner_order || 1}
                        </span>
                      )}
                      {voucherForm.city_code && voucherForm.city_code !== 'ALL' && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30 uppercase">
                          {voucherForm.city_code}
                        </span>
                      )}
                    </div>
                    <div className="text-white font-bold text-xs truncate mt-0.5">
                      {voucherForm.title || (voucherForm.discount_type === 'PERCENTAGE'
                        ? `Giảm ${voucherForm.discount_value || 0}%${voucherForm.max_discount_amount ? ` tối đa ${formatVND(voucherForm.max_discount_amount)}` : ''}`
                        : voucherForm.discount_type === 'FREE_SHIPPING'
                        ? `Freeship ${formatVND(voucherForm.discount_value || 0)}`
                        : `Giảm ${formatVND(voucherForm.discount_value || 0)}`)}
                    </div>
                    <div className="text-slate-400 text-[10px] flex items-center gap-2 mt-0.5">
                      <span>Đơn tối thiểu: {formatVND(voucherForm.min_order_value || 0)}</span>
                      <span>•</span>
                      <span>Hạn mức: {voucherForm.usage_limit || 0} lượt</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Modal Buttons */}
              <div className="pt-3 flex items-center justify-end gap-2 border-t border-slate-700">
                <button
                  type="button"
                  disabled={submittingVoucher}
                  onClick={() => setShowVoucherModal(false)}
                  className="px-4 py-2 bg-slate-700 hover:bg-slate-600 rounded-xl font-semibold text-slate-200"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={submittingVoucher}
                  className="px-5 py-2 bg-orange-600 hover:bg-orange-500 text-white font-bold rounded-xl shadow-lg shadow-orange-600/30 transition flex items-center gap-2 disabled:opacity-50"
                >
                  {submittingVoucher ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Đang lưu & đồng bộ Redis...
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" /> {editingVoucherId ? 'Cập nhật Voucher' : 'Tạo Voucher Ngay'}
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Tặng tiền / Cấp số dư Ví đối tác cho Quán (Admin Grant Wallet) */}
      {showGrantModal && grantStore && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-800 rounded-2xl max-w-lg w-full p-6 border border-emerald-500/40 text-slate-200 shadow-2xl relative animate-fadeIn">
            <button
              onClick={() => setShowGrantModal(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-4 pb-3 border-b border-slate-700">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 flex items-center justify-center shrink-0">
                <Gift className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">Tặng tiền / Cấp số dư Ví đối tác</h3>
                <p className="text-xs text-slate-400">
                  Quán: <strong className="text-emerald-300">{grantStore.name}</strong> (
                  {grantStore.merchantType === 'ENTERPRISE'
                    ? 'Doanh nghiệp'
                    : grantStore.merchantType === 'INDIVIDUAL'
                      ? 'Cá nhân'
                      : 'Hộ kinh doanh'}
                  )
                </p>
              </div>
            </div>

            <form onSubmit={handleConfirmGrantWallet} className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3 p-3 rounded-xl bg-slate-900 border border-slate-700">
                <div>
                  <span className="text-slate-400 block">Số dư khả dụng hiện tại:</span>
                  <strong className="text-emerald-400 text-sm">
                    {formatVND(
                      !(grantStore.walletTransactions?.length) &&
                        !(grantStore.payouts?.length) &&
                        grantStore.wallet?.availableBalance === 1368922
                        ? 0
                        : grantStore.wallet?.availableBalance || 0
                    )}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-400 block">Số dư chờ xử lý:</span>
                  <strong className="text-amber-400 text-sm">
                    {formatVND(
                      !(grantStore.walletTransactions?.length) &&
                        !(grantStore.payouts?.length) &&
                        grantStore.wallet?.pendingBalance === 327850
                        ? 0
                        : grantStore.wallet?.pendingBalance || 0
                    )}
                  </strong>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1.5">Chọn ví nhận tiền:</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setGrantTarget('available')}
                    className={`py-2 px-3 rounded-xl border font-bold transition ${grantTarget === 'available'
                        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                        : 'bg-slate-900 border-slate-700 text-slate-400'
                      }`}
                  >
                    Số dư khả dụng (Rút ngay)
                  </button>
                  <button
                    type="button"
                    onClick={() => setGrantTarget('pending')}
                    className={`py-2 px-3 rounded-xl border font-bold transition ${grantTarget === 'pending'
                        ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                        : 'bg-slate-900 border-slate-700 text-slate-400'
                      }`}
                  >
                    Số dư chờ xử lý
                  </button>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1.5">Số tiền tặng (VNĐ) *:</label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {[100000, 200000, 500000, 1000000, 2000000].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setGrantAmount(preset)}
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold transition ${Number(grantAmount) === preset
                          ? 'bg-emerald-600 text-white border-emerald-500'
                          : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500'
                        }`}
                    >
                      +{formatVND(preset)}
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  required
                  min={1000}
                  step={1000}
                  value={grantAmount}
                  onChange={(e) => setGrantAmount(e.target.value)}
                  className="w-full px-3 py-2.5 bg-slate-900 border border-slate-700 rounded-xl text-emerald-400 font-black text-sm focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1.5">Lý do tặng tiền / Nội dung quyết toán:</label>
                <textarea
                  rows={2}
                  value={grantReason}
                  onChange={(e) => setGrantReason(e.target.value)}
                  placeholder="VD: Cấp ngân sách test chức năng Ví đối tác & Voucher..."
                  className="w-full p-2.5 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-700">
                <button
                  type="button"
                  disabled={grantingWallet}
                  onClick={() => setShowGrantModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-slate-200 font-semibold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={grantingWallet}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold shadow-lg shadow-emerald-600/30 flex items-center gap-1.5 disabled:opacity-50"
                >
                  {grantingWallet ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Đang cộng tiền...
                    </>
                  ) : (
                    <>
                      <Gift className="w-4 h-4" /> Xác nhận tặng +{formatVND(grantAmount)}
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Thêm / Chỉnh Sửa Món Trong Hòm Quay (Admin Roulette Item Modal) */}
      {showRouletteItemModal && editingRouletteItem && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-800 rounded-2xl max-w-lg w-full p-6 border border-slate-700 text-slate-200 shadow-2xl relative animate-fadeIn max-h-[92vh] overflow-y-auto">
            <button
              type="button"
              onClick={() => {
                setShowRouletteItemModal(false);
                setEditingRouletteItem(null);
              }}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-5">
              <div className="w-10 h-10 rounded-xl bg-amber-500/20 text-amber-400 border border-amber-500/30 flex items-center justify-center shrink-0">
                <Zap className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">
                  {editingRouletteItem.index !== undefined ? 'Chỉnh sửa món trong hòm' : 'Thêm món mới vào hòm'}
                </h3>
                <p className="text-xs text-slate-400">
                  Món tiêu biểu hiển thị ngẫu nhiên trong Hòm Món Ngon FoodFast
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveItemModal} className="space-y-4 text-xs">
              {/* Tên món */}
              <div>
                <label className="block font-bold text-slate-300 mb-1">
                  Tên món ăn <span className="text-red-400">*</span>:
                </label>
                <input
                  type="text"
                  required
                  value={editingRouletteItem.name || ''}
                  onChange={(e) => setEditingRouletteItem({ ...editingRouletteItem, name: e.target.value })}
                  placeholder="VD: Cơm Tấm Sườn Bì Chả, Gà Rán Giòn Cay..."
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-amber-500 font-semibold"
                />
              </div>

              {/* Mô tả */}
              <div>
                <label className="block font-bold text-slate-300 mb-1">
                  Mô tả ngắn:
                </label>
                <input
                  type="text"
                  value={editingRouletteItem.description || ''}
                  onChange={(e) => setEditingRouletteItem({ ...editingRouletteItem, description: e.target.value })}
                  placeholder="VD: Sườn nướng thơm lừng, bì dai giòn trứng ốp la"
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>

              {/* URL Ảnh */}
              <div>
                <label className="block font-bold text-slate-300 mb-1">
                  Link ảnh món ăn (URL):
                </label>
                <input
                  type="url"
                  value={editingRouletteItem.image || ''}
                  onChange={(e) => setEditingRouletteItem({ ...editingRouletteItem, image: e.target.value })}
                  placeholder="https://images.unsplash.com/..."
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-amber-500 font-mono text-[11px]"
                />
                {editingRouletteItem.image && (
                  <div className="mt-2 w-24 h-24 rounded-xl overflow-hidden border border-slate-700 bg-slate-900">
                    <img
                      src={editingRouletteItem.image}
                      alt="Preview"
                      className="w-full h-full object-cover"
                      onError={(e) => {
                        e.currentTarget.src = 'https://images.unsplash.com/photo-1546833999-b9f581a1996d?w=400&auto=format&fit=crop';
                      }}
                    />
                  </div>
                )}
              </div>

              {/* Khoảng giá tham khảo */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    Khoảng giá tham khảo:
                  </label>
                  <input
                    type="text"
                    value={editingRouletteItem.priceRange || ''}
                    onChange={(e) => setEditingRouletteItem({ ...editingRouletteItem, priceRange: e.target.value })}
                    placeholder="VD: 45.000đ - 65.000đ"
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-amber-500"
                  />
                </div>

                {/* Độ hiếm */}
                <div>
                  <label className="block font-bold text-slate-300 mb-1">
                    Phân khúc / Độ hiếm:
                  </label>
                  <select
                    value={editingRouletteItem.rarity || 'COMMON'}
                    onChange={(e) => setEditingRouletteItem({ ...editingRouletteItem, rarity: e.target.value })}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-xl text-slate-200 focus:outline-none focus:border-amber-500"
                  >
                    <option value="COMMON">Phổ biến (&lt;35k)</option>
                    <option value="RARE">Hiếm (35k - 70k)</option>
                    <option value="LEGENDARY">Huyền thoại (&gt;70k)</option>
                  </select>
                </div>
              </div>

              {/* Trạng thái hoạt động */}
              <div className="flex items-center gap-2 pt-2">
                <input
                  type="checkbox"
                  id="item_is_active"
                  checked={editingRouletteItem.isActive !== false}
                  onChange={(e) => setEditingRouletteItem({ ...editingRouletteItem, isActive: e.target.checked })}
                  className="w-4 h-4 rounded text-amber-500 bg-slate-900 border-slate-700 focus:ring-0"
                />
                <label htmlFor="item_is_active" className="text-xs text-slate-300 font-semibold cursor-pointer">
                  Kích hoạt món này ngay trong hòm quay
                </label>
              </div>

              {/* Buttons */}
              <div className="flex items-center justify-end gap-2 pt-4 border-t border-slate-700">
                <button
                  type="button"
                  onClick={() => {
                    setShowRouletteItemModal(false);
                    setEditingRouletteItem(null);
                  }}
                  className="px-4 py-2 rounded-xl bg-slate-700 hover:bg-slate-600 text-slate-200 font-semibold"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold flex items-center gap-1.5 shadow-md"
                >
                  <Check className="w-4 h-4" /> Xác nhận
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Quản lý thông tin tài khoản & Đổi mật khẩu Admin */}
      <UserProfileModal
        isOpen={showProfileModal}
        onClose={() => setShowProfileModal(false)}
        isDark={isDark}
      />
    </div>
  );
}

