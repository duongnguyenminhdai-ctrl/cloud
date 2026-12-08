import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Search,
  ChevronRight,
  ChevronDown,
  ShoppingBag,
  Clock,
  CheckCircle2,
  XCircle,
  Truck,
  RotateCcw,
  Star,
  Tag,
  Trash2,
  Plus,
  Minus,
  UtensilsCrossed,
  User,
  FileText,
  Coins,
  Check,
  Ticket,
  Copy,
  BadgePercent,
  Store,
  CreditCard,
  Percent,
  Camera,
  Upload,
  X
} from 'lucide-react';
import { useCart } from '../context/CartContext';
import { useAuth } from '../context/AuthContext';
import { orderApi, voucherApi, reviewApi, authApi, restaurantApi } from '../api/client';
import {
  getOrderDishImage,
  enrichOrderWithDishImages,
  isMissingOrGenericDishImage,
  syncOrderImagesFromMenu
} from '../utils/menuImageSync';
import { formatCartItemOptionsList } from '../utils/dishCustomization';
import { compressReviewImage } from '../utils/imageHelpers';
import Pagination, { paginateList } from '../components/Pagination';
import { subscribeRealtimeStream, publishRealtimeSignal } from '../utils/realtimeSync';

export default function OrdersPage({ initialTab }) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isAuthenticated, updateUserProfile } = useAuth();

  // Danh sách đơn hàng đã gửi đánh giá (chống trùng lặp trên giao diện)
  const [reviewedOrderIds, setReviewedOrderIds] = useState(() => {
    try {
      const saved = localStorage.getItem('foodfast_reviewed_orders');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });
  const {
    cartItems,
    cartGroups,
    currentRestaurant,
    addToCart,
    updateQuantity,
    updateVariantQuantity,
    removeFromCart,
    clearRestaurantCart,
    clearCart,
    subtotal,
    totalItems
  } = useCart();

  // Định danh tài khoản người dùng đang đăng nhập
  const currentUserId = user?.id || user?.userId || user?._id;
  const currentUserEmail = user?.email;
  const userOrderKey = (currentUserId || currentUserEmail) ? `my_orders_${currentUserId || currentUserEmail}` : null;

  // Tab hiện tại: 'active' (Đang đến) | 'deals' (Đơn đã mua) | 'history' (Lịch sử) | 'reviews' (Đánh giá) | 'vouchers' (Voucher) | 'cart' (Đơn nháp/Giỏ hàng)
  const tabFromQuery = searchParams.get('tab') || initialTab || 'history';
  const [activeTab, setActiveTab] = useState(tabFromQuery);

  // Cập nhật URL khi đổi tab
  const handleTabChange = (tabId) => {
    setActiveTab(tabId);
    setSearchParams({ tab: tabId });
  };

  // Trạng thái tìm kiếm
  const [isSearching, setIsSearching] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Bộ lọc của tab Lịch sử (Image 1 & 2)
  const [selectedService, setSelectedService] = useState('ALL'); // 'ALL' | 'FOOD' | 'MART'
  const [selectedStatus, setSelectedStatus] = useState('ALL'); // 'ALL' | 'COMPLETED' | 'CANCELLED'
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);

  // Khoảng ngày lọc (Mặc định 3 tháng gần nhất như trong ảnh: 10/08/26 - 08/11/26)
  const [dateRange, setDateRange] = useState({
    startDate: '10/08/26',
    endDate: '08/11/26',
    applied: false
  });

  // Calendar Picker State (Image 2)
  const [tempDateRange, setTempDateRange] = useState({
    startDay: 10,
    startMonth: 8,
    startYear: 2026,
    endDay: 8,
    endMonth: 11,
    endYear: 2026
  });

  // Đơn hàng từ Backend + LocalStorage
  const [orders, setOrders] = useState([]);
  const [loadingOrders, setLoadingOrders] = useState(true);

  // Đánh giá sao và nhận xu
  const [reviewOrderModal, setReviewOrderModal] = useState(null);
  const [ratingScore, setRatingScore] = useState(5);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewedSuccess, setReviewedSuccess] = useState(false);
  const [reviewImages, setReviewImages] = useState([]);
  const [uploadingReviewImg, setUploadingReviewImg] = useState(false);
  const reviewFileInputRef = useRef(null);

  const handleReviewImageUpload = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    if (reviewImages.length + files.length > 5) {
      alert('Tối đa 5 hình ảnh cho mỗi đánh giá.');
      return;
    }
    try {
      setUploadingReviewImg(true);
      const newImages = [];
      for (const file of files) {
        const compressed = await compressReviewImage(file);
        newImages.push(compressed);
      }
      setReviewImages((prev) => [...prev, ...newImages]);
    } catch (err) {
      alert('Không thể xử lý ảnh: ' + err.message);
    } finally {
      setUploadingReviewImg(false);
      if (reviewFileInputRef.current) reviewFileInputRef.current.value = '';
    }
  };

  const handleRemoveReviewImage = (idx) => {
    setReviewImages((prev) => prev.filter((_, i) => i !== idx));
  };

  // Voucher State (Mục Voucher chuẩn FoodFast 100% Database thật)
  const [voucherCategory, setVoucherCategory] = useState('ALL'); // 'ALL' | 'FREESHIP' | 'DISCOUNT' | 'STORE'
  const [inputVoucherCode, setInputVoucherCode] = useState('');
  const [voucherMsg, setVoucherMsg] = useState(null);
  const [copiedCode, setCopiedCode] = useState(null);
  const [serverVouchers, setServerVouchers] = useState([]);
  const [userSavedVouchers, setUserSavedVouchers] = useState([]);
  const [vouchersLoading, setVouchersLoading] = useState(false);

  const [cancellingOrder, setCancellingOrder] = useState(null);
  const [cancelReason, setCancelReason] = useState('Đặt nhầm món / Thay đổi ý định');
  const [cancellingLoading, setCancellingLoading] = useState(false);

  const handleCustomerCancel = async () => {
    if (!cancellingOrder) return;
    setCancellingLoading(true);
    try {
      const res = await orderApi.updateStatus(cancellingOrder._id, {
        status: 'CANCELLED',
        cancelReason: cancelReason || 'Khách hàng hủy đơn'
      });
      if (res.data?.success) {
        const updatedOrder = res.data.data || { ...cancellingOrder, status: 'CANCELLED', cancelReason };
        if (userOrderKey) {
          try {
            const local = JSON.parse(localStorage.getItem(userOrderKey) || '[]');
            const updated = local.map((o) =>
              o._id === cancellingOrder._id ? { ...o, ...updatedOrder } : o
            );
            localStorage.setItem(userOrderKey, JSON.stringify(updated));
          } catch {}
        }
        if (
          typeof updateUserProfile === 'function' &&
          (Number(cancellingOrder.coinDiscount) > 0 || updatedOrder.vnpayRefundedToCoins || res.data?.newCoinsBalance !== undefined)
        ) {
          if (res.data?.newCoinsBalance !== undefined && res.data?.newCoinsBalance !== null) {
            updateUserProfile({ coins: res.data.newCoinsBalance });
          } else {
            try {
              const meRes = await authApi.getMe();
              if (meRes.data?.success && meRes.data?.data?.coins !== undefined) {
                updateUserProfile({ coins: meRes.data.data.coins });
              }
            } catch {}
          }
        }
        publishRealtimeSignal('order', { type: 'order.updated', orderId: cancellingOrder._id, status: 'CANCELLED' });
        setCancellingOrder(null);
        fetchOrders({ silent: true });
      }
    } catch (err) {
      alert('Không thể hủy đơn: ' + (err.response?.data?.message || err.message));
    } finally {
      setCancellingLoading(false);
    }
  };

  // Tải danh sách đơn hàng từ Backend (Order Service) & đồng bộ LocalStorage
  const fetchOrders = async ({ silent = false } = {}) => {
    // Nếu chưa đăng nhập: Tuyệt đối không hiển thị đơn của người khác và làm rỗng danh sách
    if (!isAuthenticated || (!currentUserId && !currentUserEmail)) {
      setOrders([]);
      setLoadingOrders(false);
      return;
    }

    if (!silent) setLoadingOrders(true);
    let allOrders = [];

    // 1. Lấy từ LocalStorage theo userOrderKey (KHÔNG tự ý đổi trạng thái PENDING/PREPARING sang DELIVERED)
    try {
      // Dọn dẹp key dùng chung cũ nếu còn sót
      localStorage.removeItem('my_orders');

      if (userOrderKey) {
        const local = JSON.parse(localStorage.getItem(userOrderKey) || '[]');
        if (Array.isArray(local)) {
          const enrichedLocal = local.map((o) => enrichOrderWithDishImages(o));
          if (JSON.stringify(enrichedLocal) !== JSON.stringify(local)) {
            localStorage.setItem(userOrderKey, JSON.stringify(enrichedLocal));
          }
          allOrders = [...enrichedLocal];
        }
      }
    } catch (e) {
      // ignore
    }

    // 3. Lấy từ Order Service qua API được lọc riêng theo customerId
    try {
      const res = await orderApi.getAll({ customerId: currentUserId });
      if (res.data?.success && Array.isArray(res.data.data)) {
        // Lọc kỹ lại chỉ giữ đơn của tài khoản đang đăng nhập
        const apiOrders = res.data.data.filter((ao) => {
          const matchId = currentUserId && (
            ao.customerId === currentUserId ||
            ao.userId === currentUserId ||
            ao.user === currentUserId ||
            ao.user?._id === currentUserId ||
            ao.user?.id === currentUserId
          );
          const matchEmail = currentUserEmail && (
            ao.customerEmail === currentUserEmail ||
            ao.email === currentUserEmail ||
            ao.user?.email === currentUserEmail
          );
          return matchId || matchEmail;
        });

        const apiMap = new Map(apiOrders.map((o) => [o._id, o]));

        // Đồng bộ trạng thái từ server vào các đơn local
        allOrders = allOrders.map((lo) => {
          if (apiMap.has(lo._id)) {
            const serverOrder = apiMap.get(lo._id);
            return { ...lo, ...serverOrder };
          }
          return lo;
        });

        // Bổ sung các đơn từ server chưa có ở local
        const localIds = new Set(allOrders.map((o) => o._id));
        for (const ao of apiOrders) {
          if (!localIds.has(ao._id)) {
            allOrders.push(ao);
          }
        }
      }
    } catch (err) {
      console.warn('Không thể tải đơn hàng từ server:', err.message);
    }

    // Đồng bộ ảnh món ăn thật từ thực đơn quán cho các đơn hàng bị thiếu ảnh
    const missingRestaurantIds = [
      ...new Set(
        allOrders
          .filter(
            (o) =>
              o?.restaurantId &&
              Array.isArray(o.items) &&
              o.items.some((it) => isMissingOrGenericDishImage(it))
          )
          .map((o) => String(o.restaurantId))
      )
    ];

    if (missingRestaurantIds.length > 0) {
      const storeMenuMap = new Map();
      await Promise.all(
        missingRestaurantIds.slice(0, 15).map(async (rid) => {
          try {
            const storeRes = await restaurantApi.getById(rid);
            if (storeRes.data?.success && storeRes.data?.data) {
              storeMenuMap.set(rid, storeRes.data.data);
            }
          } catch {}
        })
      );
      allOrders = allOrders.map((o) => {
        const storeData = o?.restaurantId ? storeMenuMap.get(String(o.restaurantId)) : null;
        return storeData ? syncOrderImagesFromMenu(o, storeData.menuItems || [], storeData.image || '') : o;
      });
    }

    // Đồng bộ hình ảnh món ăn chuẩn từ thực đơn cho toàn bộ đơn hàng
    allOrders = allOrders.map((o) => enrichOrderWithDishImages(o));

    // Sắp xếp đơn mới nhất lên đầu
    allOrders.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    setOrders(allOrders);
    if (!silent) setLoadingOrders(false);
  };

  // Hoàn tất tất cả đơn hàng đang đến hiện tại
  const handleCompleteAllActiveOrders = async () => {
    try {
      if (orderApi.cleanupStale && String(user?.role || '').toUpperCase() === 'ADMIN') {
        await orderApi.cleanupStale();
      }
    } catch (e) {}

    if (userOrderKey) {
      try {
        const local = JSON.parse(localStorage.getItem(userOrderKey) || '[]');
        const updated = local.map((o) => ({
          ...o,
          status: 'DELIVERED',
          driver_info: o.driver_info || {
            name: 'Trần Văn Vận Chuyển (Đối tác Cloud)',
            vehicle: 'Honda Wave Alpha • 59-X1 888.88',
            phone: '0908 123 456'
          }
        }));
        localStorage.setItem(userOrderKey, JSON.stringify(updated));
      } catch (e) {}
    }

    fetchOrders({ silent: true });
    publishRealtimeSignal('order', { type: 'order.completed_all' });
  };

  // Hoàn tất 1 đơn hàng cụ thể
  const handleCompleteSingleOrder = async (orderId) => {
    if (userOrderKey) {
      try {
        const local = JSON.parse(localStorage.getItem(userOrderKey) || '[]');
        const updated = local.map((o) =>
          o._id === orderId
            ? {
                ...o,
                status: 'DELIVERED',
                driver_info: o.driver_info || {
                  name: 'Trần Văn Vận Chuyển (Đối tác Cloud)',
                  vehicle: 'Honda Wave Alpha • 59-X1 888.88',
                  phone: '0908 123 456'
                }
              }
            : o
        );
        localStorage.setItem(userOrderKey, JSON.stringify(updated));
      } catch (e) {}
    }
    fetchOrders({ silent: true });
    publishRealtimeSignal('order', { type: 'order.completed', orderId });
  };

  // Tải danh sách voucher thực tế 100% từ cơ sở dữ liệu MongoDB Atlas
  const fetchVouchers = async () => {
    if (!isAuthenticated) {
      setServerVouchers([]);
      return;
    }
    try {
      setVouchersLoading(true);
      const res = await voucherApi.getAvailable({ all: true });
      const list = res.data?.data || res.data || [];
      if (Array.isArray(list)) {
        const formatted = list.map((v) => {
          const isFreeship = v.code.includes('FREESHIP') || (v.discount_type === 'FIXED_AMOUNT' && v.discount_value >= 15000);
          const isStore = v.issuer_type === 'STORE';
          let badge = 'Toàn Sàn';
          let type = 'DISCOUNT';

          if (isFreeship) {
            badge = 'Freeship Extra';
            type = 'FREESHIP';
          } else if (isStore) {
            badge = v.code.startsWith('THANKYOU') ? 'Tri Ân 5 Sao' : (v.code.startsWith('SORRY') ? 'Đền Bù' : 'Quán Đối Tác');
            type = 'STORE';
          }

          let discountTitle = '';
          if (v.discount_type === 'PERCENTAGE') {
            discountTitle = `Giảm ${v.discount_value}%${v.max_discount_amount ? ` Tối Đa ${(v.max_discount_amount || 0).toLocaleString('vi-VN')}đ` : ''}`;
          } else {
            discountTitle = `Giảm ${(v.discount_value || 0).toLocaleString('vi-VN')}đ${isFreeship ? ' Phí Vận Chuyển' : ' Mọi Đơn Hàng'}`;
          }

          return {
            _id: v._id,
            code: v.code,
            type,
            badge,
            title: v.title || discountTitle,
            condition: v.min_order_value ? `Áp dụng đơn từ ${v.min_order_value.toLocaleString('vi-VN')}đ` : 'Áp dụng cho mọi giá trị đơn',
            expiry: v.end_date ? `HSD: ${new Date(v.end_date).toLocaleDateString('vi-VN')}` : 'HSD: 31/12/2026',
            usedPercent: Math.min(100, Math.round(((v.used_count || 0) / (v.usage_limit || 100)) * 100)),
            issuer: v.issuer_type || 'PLATFORM',
            is_active: v.is_active
          };
        });
        setServerVouchers(formatted);
      }
    } catch (err) {
      console.warn('Lỗi tải voucher từ server:', err.message);
    } finally {
      setVouchersLoading(false);
    }
  };

  useEffect(() => {
    fetchOrders();
    fetchVouchers();

    if (!isAuthenticated) return;
    const unsubscribe = subscribeRealtimeStream({
      service: 'order',
      path: '/orders/stream',
      params: { customerId: currentUserId },
      events: ['order.created', 'order.updated'],
      broadcastChannels: ['order', 'voucher', 'review'],
      fallbackIntervalMs: 4000,
      onPoll: async () => {
        await Promise.all([
          fetchOrders({ silent: true }),
          fetchVouchers()
        ]);
      }
    });
    return () => unsubscribe();
  }, [isAuthenticated, user]);

  // Phân loại đơn: Đang đến (Active) vs Lịch sử (Completed / Cancelled)
  const activeOrders = useMemo(() => {
    return orders.filter(
      (o) =>
        o.status === 'PENDING' ||
        o.status === 'CONFIRMED' ||
        o.status === 'FINDING_DRIVER' ||
        o.status === 'DRIVER_ASSIGNED' ||
        o.status === 'DELIVERING'
    );
  }, [orders]);

  const historyOrders = useMemo(() => {
    return orders.filter((o) => {
      // Lọc theo trạng thái
      if (selectedStatus === 'COMPLETED' && o.status !== 'DELIVERED') return false;
      if (selectedStatus === 'CANCELLED' && o.status !== 'CANCELLED') return false;

      // Lọc theo từ khóa tìm kiếm
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchStore = (o.restaurantName || '').toLowerCase().includes(q);
        const matchItems = o.items?.some((it) => (it.name || '').toLowerCase().includes(q));
        if (!matchStore && !matchItems) return false;
      }

      // Mặc định hiển thị các đơn đã giao thành công hoặc hủy
      const isPast = o.status === 'DELIVERED' || o.status === 'CANCELLED';
      return isPast;
    });
  }, [orders, selectedStatus, searchQuery]);

  // Đơn chờ đánh giá (Áp dụng thời hạn 7 ngày và loại bỏ đơn đã đánh giá)
  const reviewableOrders = useMemo(() => {
    const now = Date.now();
    return orders
      .filter((o) => o.status === 'DELIVERED')
      .map((o) => {
        const orderTime = new Date(o.createdAt || o.updatedAt || now).getTime();
        const diffMs = now - orderTime;
        const isExpired = diffMs > (7 * 24 * 60 * 60 * 1000);
        const daysLeft = Math.max(0, Math.ceil((7 * 24 * 60 * 60 * 1000 - diffMs) / (1000 * 60 * 60 * 24)));
        const isReviewed = reviewedOrderIds.includes(String(o._id));
        return {
          ...o,
          isExpired,
          daysLeft,
          isReviewed
        };
      })
      .filter((o) => !o.isReviewed);
  }, [orders, reviewedOrderIds]);

  // Toàn bộ danh sách voucher tổng hợp từ cơ sở dữ liệu thật (Chỉ hiển thị khi đã đăng nhập)
  const allVouchers = useMemo(() => {
    if (!isAuthenticated) return [];
    const serverCodes = new Set(serverVouchers.map((v) => v.code));
    const extraUser = userSavedVouchers.filter((uv) => !serverCodes.has(uv.code));
    const combined = [...serverVouchers, ...extraUser];
    if (voucherCategory === 'ALL') return combined;
    return combined.filter((v) => v.type === voucherCategory);
  }, [serverVouchers, userSavedVouchers, voucherCategory, isAuthenticated]);

  // Các trạng thái phân trang cho các Tab trong OrdersPage
  const [activePage, setActivePage] = useState(1);
  const ACTIVE_PAGE_SIZE = 5;

  const [historyPage, setHistoryPage] = useState(1);
  const HISTORY_PAGE_SIZE = 5;

  const [dealsPage, setDealsPage] = useState(1);
  const DEALS_PAGE_SIZE = 5;

  const [voucherPage, setVoucherPage] = useState(1);
  const VOUCHER_PAGE_SIZE = 6;

  const [reviewsPage, setReviewsPage] = useState(1);
  const REVIEWS_PAGE_SIZE = 5;

  const [cartPage, setCartPage] = useState(1);
  const CART_PAGE_SIZE = 6;

  // Reset trang khi đổi bộ lọc
  useEffect(() => {
    setHistoryPage(1);
  }, [selectedService, selectedStatus, searchQuery]);

  useEffect(() => {
    setVoucherPage(1);
  }, [voucherCategory]);

  const paginatedActiveOrders = useMemo(
    () => paginateList(activeOrders, activePage, ACTIVE_PAGE_SIZE),
    [activeOrders, activePage]
  );

  const paginatedCartItems = useMemo(
    () => paginateList(cartItems, cartPage, CART_PAGE_SIZE),
    [cartItems, cartPage]
  );

  const paginatedHistoryOrders = useMemo(() => {
    const start = (historyPage - 1) * HISTORY_PAGE_SIZE;
    return historyOrders.slice(start, start + HISTORY_PAGE_SIZE);
  }, [historyOrders, historyPage]);

  const paginatedDealsOrders = useMemo(() => {
    const start = (dealsPage - 1) * DEALS_PAGE_SIZE;
    return orders.slice(start, start + DEALS_PAGE_SIZE);
  }, [orders, dealsPage]);

  const paginatedVouchers = useMemo(() => {
    const start = (voucherPage - 1) * VOUCHER_PAGE_SIZE;
    return allVouchers.slice(start, start + VOUCHER_PAGE_SIZE);
  }, [allVouchers, voucherPage]);

  const paginatedReviews = useMemo(() => {
    const start = (reviewsPage - 1) * REVIEWS_PAGE_SIZE;
    return reviewableOrders.slice(start, start + REVIEWS_PAGE_SIZE);
  }, [reviewableOrders, reviewsPage]);

  // Sao chép mã voucher vào clipboard
  const handleCopyCode = (code) => {
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(code);
    }
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 2500);
  };

  // Lưu / kiểm tra mã voucher người dùng nhập
  const handleSaveVoucher = async () => {
    if (!inputVoucherCode.trim()) return;
    const clean = inputVoucherCode.trim().toUpperCase();

    // Kiểm tra xem đã có trong ví chưa
    const exists = allVouchers.some((v) => v.code === clean);
    if (exists) {
      setVoucherMsg({ type: 'info', text: `Mã [${clean}] đã có sẵn trong ví voucher của bạn!` });
      setInputVoucherCode('');
      setTimeout(() => setVoucherMsg(null), 3000);
      return;
    }

    try {
      const res = await voucherApi.apply({ voucher_code: clean, cart_total: 100000 });
      if (res.data?.success) {
        const vData = res.data.data;
        const newV = {
          code: clean,
          type: 'DISCOUNT',
          badge: 'Đã lưu',
          title: `Giảm ${Number(vData?.discount_amount || 20000).toLocaleString('vi-VN')}đ`,
          condition: 'Đã thêm thành công vào ví',
          expiry: 'HSD: 30 ngày',
          usedPercent: 0,
          issuer: 'USER'
        };
        setUserSavedVouchers((prev) => [newV, ...prev]);
        setVoucherMsg({ type: 'success', text: `Đã lưu mã [${clean}] vào ví voucher thành công!` });
      } else {
        setVoucherMsg({ type: 'error', text: res.data?.message || 'Mã giảm giá không hợp lệ hoặc đã hết hạn.' });
      }
    } catch (err) {
      setVoucherMsg({ type: 'error', text: err.response?.data?.message || `Mã [${clean}] không tồn tại trên hệ thống hoặc đã hết hạn.` });
    }

    setInputVoucherCode('');
    setTimeout(() => setVoucherMsg(null), 3500);
  };

  // Áp dụng bộ lọc lịch
  const handleApplyCalendar = () => {
    setDateRange({
      startDate: `${String(tempDateRange.startDay).padStart(2, '0')}/${String(tempDateRange.startMonth).padStart(2, '0')}/26`,
      endDate: `${String(tempDateRange.endDay).padStart(2, '0')}/${String(tempDateRange.endMonth).padStart(2, '0')}/26`,
      applied: true
    });
    setIsCalendarOpen(false);
  };

  // Xóa bộ lọc lịch
  const handleClearCalendar = () => {
    setDateRange({
      startDate: '10/08/26',
      endDate: '08/11/26',
      applied: false
    });
    setIsCalendarOpen(false);
  };

  // Đặt lại đơn hàng (Re-order): xác thực quán còn tồn tại & thêm lại các món vào giỏ
  const handleReorder = async (order) => {
    if (!order?.items?.length) return;
    if (!order.restaurantId) {
      alert('Không xác định được cửa hàng của đơn này để đặt lại.');
      return;
    }
    try {
      const storeRes = await restaurantApi.getById(order.restaurantId);
      const liveStore = storeRes?.data?.data;
      if (!storeRes?.data?.success || !liveStore) {
        alert('Cửa hàng này hiện không còn tồn tại trên hệ thống.');
        return;
      }
      if (liveStore.status === 'BANNED' || liveStore.isActive === false) {
        alert('Cửa hàng hiện đang tạm ngưng hoạt động nên không thể đặt lại.');
        return;
      }
      for (const item of order.items) {
        addToCart(
          {
            ...item,
            _id: item.menuItemId || item._id,
            menuItemId: item.menuItemId || item._id,
            quantity: Math.max(1, Number(item.quantity) || 1)
          },
          liveStore
        );
      }
      navigate(`/checkout?store=${encodeURIComponent(liveStore._id)}`);
    } catch (err) {
      if (err?.response?.status === 404) {
        alert('Không tìm thấy cửa hàng này trên hệ thống (có thể quán đã ngừng hoạt động hoặc bị xóa).');
      } else {
        alert(err?.response?.data?.message || 'Không thể kiểm tra cửa hàng để đặt lại lúc này.');
      }
    }
  };

  // Gửi đánh giá quán thật lên hệ thống & cập nhật Realtime
  const handleSendReview = async () => {
    if (reviewOrderModal?.restaurantId) {
      try {
        const firstItem = reviewOrderModal.items?.[0] || {};
        const optionsStr = firstItem.options || (firstItem.size ? `Size ${firstItem.size}` : '') || (reviewOrderModal.items?.length > 1 ? `và ${reviewOrderModal.items.length - 1} món khác` : 'Khẩu phần chuẩn');
        const res = await reviewApi.create({
          order_id: reviewOrderModal._id,
          store_id: reviewOrderModal.restaurantId,
          rating: Number(ratingScore) || 5,
          comment: (reviewComment || '').trim() || 'Món ăn ngon, giao hàng nhanh!',
          userName: user?.name || 'Khách hàng FoodFast',
          userAvatar: user?.avatar || '',
          criteria: {
            taste: Number(ratingScore) >= 4 ? 'Tuyệt vời' : Number(ratingScore) === 3 ? 'Tạm ổn' : 'Chưa hợp khẩu vị',
            packaging: Number(ratingScore) >= 4 ? 'Cẩn thận, sạch sẽ' : 'Bình thường',
            deliverySpeed: Number(ratingScore) >= 4 ? 'Giao siêu tốc' : 'Đúng giờ'
          },
          purchasedItem: {
            name: firstItem.name || reviewOrderModal.restaurantName || 'Món ăn đặc sản',
            image: firstItem.image || '',
            options: optionsStr
          },
          images: reviewImages
        });

        // Đánh dấu đơn đã đánh giá
        const nextReviewed = [...reviewedOrderIds, String(reviewOrderModal._id)];
        setReviewedOrderIds(nextReviewed);
        try {
          localStorage.setItem('foodfast_reviewed_orders', JSON.stringify(nextReviewed));
        } catch {}

        // Cập nhật số xu vào tài khoản
        if (res.data?.newCoinsBalance !== undefined) {
          updateUserProfile({ coins: res.data.newCoinsBalance });
        } else if (user) {
          updateUserProfile({ coins: (user.coins || 0) + 1000 });
        }

        publishRealtimeSignal('review', {
          storeId: reviewOrderModal.restaurantId,
          orderId: reviewOrderModal._id,
          rating: Number(ratingScore) || 5
        });
      } catch {
        const nextReviewed = [...reviewedOrderIds, String(reviewOrderModal._id)];
        setReviewedOrderIds(nextReviewed);
        try {
          localStorage.setItem('foodfast_reviewed_orders', JSON.stringify(nextReviewed));
        } catch {}
      }
    }
    setReviewedSuccess(true);
    setTimeout(() => {
      setReviewedSuccess(false);
      setReviewComment('');
      setReviewImages([]);
      setReviewOrderModal(null);
    }, 1800);
  };

  // Danh sách các Tabs chuẩn FoodFast: Đang đến | Đơn đã mua | Lịch sử | Đánh giá | Voucher | Đơn nháp
  // Chỉ hiển thị số lượng badge khi đã đăng nhập
  const TABS = [
    { id: 'active', label: 'Đang đến', count: isAuthenticated ? activeOrders.length : 0 },
    { id: 'deals', label: 'Đơn đã mua', count: isAuthenticated ? orders.length : 0 },
    { id: 'history', label: 'Lịch sử' },
    { id: 'reviews', label: 'Đánh giá', count: isAuthenticated ? reviewableOrders.length : 0 },
    { id: 'vouchers', label: 'Voucher', count: isAuthenticated ? allVouchers.length : 0 },
    { id: 'cart', label: 'Đơn nháp', count: isAuthenticated ? totalItems : 0 }
  ];

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden pb-20 md:pb-12 text-[#2b2721] dark:text-[#ede6d8] transition-colors">
      {/* Khung chính tối đa 640px để tạo chuẩn màn hình ứng dụng FoodFast */}
      <div className="w-full max-w-2xl mx-auto sketch-panel min-h-screen my-0 sm:my-4 sm:rounded-3xl shadow-md flex flex-col min-w-0 overflow-hidden">
        
        {/* =================================================================== */}
        {/* 1. TOP HEADER CHUẨN FOODFAST */}
        {/* =================================================================== */}
        <header className="sticky top-0 z-40 bg-[#f7f4ee]/95 dark:bg-[#1c1916]/95 backdrop-blur-md border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] px-4 py-3 sm:py-3.5 flex items-center justify-between sm:rounded-t-3xl transition-colors">
          <div className="flex items-center gap-3">
            <button
              onClick={() => navigate('/')}
              className="p-1 -ml-1 text-[#2b2721] dark:text-[#ede6d8] hover:text-[#9a6a3e] dark:hover:text-[#f5c542] rounded-full transition-colors cursor-pointer"
              title="Quay lại"
            >
              <ArrowLeft className="w-5 h-5 sm:w-6 sm:h-6 stroke-[2.2]" />
            </button>
            <h1 className="sketch-title text-xl sm:text-2xl font-bold text-[#2b2721] dark:text-[#ede6d8] tracking-tight">
              Đơn hàng
            </h1>
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={() => setIsSearching(!isSearching)}
              className="p-2 text-[#2b2721] dark:text-[#ede6d8] hover:text-[#9a6a3e] dark:hover:text-[#f5c542] rounded-full transition-colors cursor-pointer"
              title="Tìm kiếm đơn hàng"
            >
              <Search className="w-5 h-5 stroke-[2.2]" />
            </button>
          </div>
        </header>

        {/* Thanh tìm kiếm khi nhấn vào icon Search */}
        {isSearching && (
          <div className="p-3 bg-[#f2ece1] dark:bg-[#231e19] border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] animate-fadeIn transition-colors">
            <div className="relative flex items-center bg-[#fffdfa] dark:bg-[#1a1714] rounded-xl border border-[rgba(43,39,33,0.18)] dark:border-[rgba(240,234,224,0.18)] px-3 py-1.5 focus-within:border-[#9a6a3e] dark:focus-within:border-[#f5c542] transition-colors">
              <Search className="w-4 h-4 text-[#2b2721]/40 dark:text-[#ede6d8]/40 mr-2 shrink-0" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm theo tên quán ăn hoặc tên món..."
                className="w-full text-xs sm:text-sm text-[#2b2721] dark:text-[#ede6d8] placeholder-[#2b2721]/40 dark:placeholder-[#ede6d8]/40 focus:outline-none bg-transparent"
                autoFocus
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="text-xs text-[#2b2721]/40 hover:text-[#2b2721] dark:text-[#ede6d8]/40 dark:hover:text-[#ede6d8] font-bold px-1"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        )}

        {/* =================================================================== */}
        {/* 2. TABS BAR CHUẨN FOODFAST: Đang đến | Đơn đã mua | Lịch sử | Đánh giá | Voucher | Đơn nháp */}
        {/* =================================================================== */}
        <div className="border-b border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] bg-[#f7f4ee]/95 dark:bg-[#1c1916]/95 sticky top-[49px] sm:top-[53px] z-30 transition-colors w-full min-w-0 overflow-hidden">
          <div className="flex items-center px-4 overflow-x-auto no-scrollbar gap-4 sm:gap-5 text-xs sm:text-sm w-full">
            {TABS.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => handleTabChange(tab.id)}
                  className={`py-3 relative font-bold whitespace-nowrap transition-colors flex items-center gap-1 cursor-pointer ${
                    isActive
                      ? 'text-[#9a6a3e] dark:text-[#f5c542] after:absolute after:bottom-0 after:left-0 after:right-0 after:h-[2.5px] after:bg-[#9a6a3e] dark:after:bg-[#f5c542]'
                      : 'text-[#2b2721]/60 dark:text-[#ede6d8]/60 hover:text-[#2b2721] dark:hover:text-[#ede6d8] font-medium'
                  }`}
                >
                  <span>{tab.label}</span>
                  {tab.count > 0 && (
                    <span
                      className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                        isActive ? 'bg-[#9a6a3e] text-white' : 'bg-[#f2ece1] dark:bg-[#2b2520] text-[#845831] dark:text-[#f5c542]'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* =================================================================== */}
        {/* 3. BANNER NHẬN 1.000 XU (FoodFast Coins Banner) */}
        {/* =================================================================== */}
        <div className="px-4 pt-3 pb-1">
          <div
            onClick={() => {
              if (!isAuthenticated) {
                navigate('/login?redirect=/orders?tab=reviews');
              } else {
                handleTabChange('reviews');
              }
            }}
            className="bg-[#FFF9E6] dark:bg-[#26211c] border border-[#FFE8B3] dark:border-[rgba(154,106,62,0.3)] rounded-xl px-3.5 py-2.5 flex items-center justify-between cursor-pointer hover:bg-[#FFF3D1] dark:hover:bg-[#302a24] transition-colors shadow-xs"
          >
            <div className="flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-amber-400 dark:bg-amber-500 text-amber-950 font-black text-[11px] flex items-center justify-center border border-amber-500 shadow-xs">
                F
              </span>
              <span className="text-xs sm:text-sm font-semibold text-gray-800 dark:text-[#ede6d8]">
                Đánh giá đơn hàng, nhận ngay 1.000 Xu FoodFast
              </span>
            </div>
            <ChevronRight className="w-4 h-4 text-gray-400 dark:text-stone-500" />
          </div>
        </div>

        {/* =================================================================== */}
        {/* NỘI DUNG CHÍNH (CHƯA ĐĂNG NHẬP VS ĐÃ ĐĂNG NHẬP) */}
        {/* =================================================================== */}
        {!isAuthenticated ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center my-auto min-h-[460px]">
            <div className="w-20 h-20 bg-orange-50 dark:bg-orange-950/40 rounded-full flex items-center justify-center mb-4 text-[#EE4D2D]">
              <User className="w-10 h-10 stroke-[1.8]" />
            </div>
            <h3 className="text-lg font-bold text-gray-900 dark:text-[#ede6d8] mb-2">Bạn chưa đăng nhập</h3>
            <p className="text-sm text-gray-500 dark:text-stone-400 max-w-sm mb-6 leading-relaxed">
              Vui lòng đăng nhập hoặc tạo tài khoản để theo dõi đơn hàng thời gian thực, quản lý voucher ưu đãi và xem lịch sử mua sắm của bạn trên FoodFast.
            </p>
            <div className="flex flex-col sm:flex-row gap-3 w-full max-w-xs">
              <Link
                to={`/login?redirect=/orders${activeTab ? `?tab=${activeTab}` : ''}`}
                className="flex-1 py-2.5 px-4 bg-[#EE4D2D] hover:bg-[#d73211] text-white font-bold rounded-xl text-center text-sm shadow-md shadow-orange-500/20 transition-all"
              >
                Đăng nhập ngay
              </Link>
              <Link
                to={`/register?redirect=/orders${activeTab ? `?tab=${activeTab}` : ''}`}
                className="flex-1 py-2.5 px-4 bg-white dark:bg-[#26211c] border border-gray-300 dark:border-stone-700 hover:border-[#EE4D2D] hover:text-[#EE4D2D] text-gray-700 dark:text-[#ede6d8] font-semibold rounded-xl text-center text-sm transition-colors"
              >
                Đăng ký
              </Link>
            </div>
          </div>
        ) : (
          <>
        {/* =================================================================== */}
        {/* 4. TAB NỘI DUNG: ĐANG ĐẾN (Đơn hàng đang xử lý & giao) */}
        {/* =================================================================== */}
        {activeTab === 'active' && (
          <div className="flex-1 p-4 space-y-3">
            {activeOrders.length === 0 ? (
              <div className="text-center py-16 space-y-3 my-auto">
                <Truck className="w-12 h-12 text-gray-300 dark:text-stone-600 mx-auto" />
                <p className="text-sm font-bold text-gray-800 dark:text-[#ede6d8]">Không có đơn hàng nào đang đến</p>
                <p className="text-xs text-gray-500 dark:text-stone-400">Món ăn của bạn sẽ hiển thị tiến độ trực tiếp tại đây khi đặt hàng.</p>
                <Link
                  to="/"
                  className="inline-block px-5 py-2 rounded-xl bg-[#EE4D2D] text-white text-xs font-bold shadow-md shadow-red-500/20"
                >
                  Đặt món ngay
                </Link>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between pb-1 px-1">
                  <span className="text-xs text-gray-500 font-medium">
                    Đang có {activeOrders.length} đơn hàng đang thực hiện
                  </span>
                  {String(user?.role || '').toUpperCase() === 'ADMIN' && (
                    <button
                      onClick={handleCompleteAllActiveOrders}
                      className="text-[11px] font-bold text-emerald-600 hover:text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 rounded-lg flex items-center gap-1 transition-colors cursor-pointer border border-emerald-200"
                      title="Cập nhật tất cả đơn đang đến sang Đã giao thành công"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Hoàn tất các đơn này</span>
                    </button>
                  )}
                </div>

                {paginatedActiveOrders.items.map((ord) => {
                  const statusLabelMap = {
                    PENDING:
                      ord.paymentMethod === 'VNPAY' && ord.paymentStatus === 'UNPAID'
                        ? 'Chờ thanh toán VNPay'
                        : 'Chờ quán xác nhận',
                    CONFIRMED: 'Quán đã xác nhận',
                    PREPARING: 'Quán đang chuẩn bị món',
                    READY: 'Đã nấu xong • Đang tìm tài xế',
                    FINDING_DRIVER: 'Đang tìm tài xế',
                    DRIVER_ASSIGNED: 'Tài xế đang đến quán lấy món',
                    PICKED_UP: 'Tài xế đang giao hàng',
                    DELIVERING: 'Tài xế đang giao hàng'
                  };
                  const activeStatusLabel = statusLabelMap[ord.status] || 'Đang xử lý đơn hàng';
                  const canCustomerCancel = ord.status === 'PENDING';

                  return (
                  <div
                    key={ord._id}
                    className="p-4 bg-white dark:bg-[#1f1b18] rounded-2xl border border-orange-200 dark:border-orange-900/40 shadow-sm space-y-3 hover:border-orange-300 dark:hover:border-orange-800/60 transition-all"
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-16 h-16 rounded-xl bg-gray-100 dark:bg-stone-800 overflow-hidden shrink-0 border border-orange-100 dark:border-orange-950 shadow-xs">
                        <img
                          src={getOrderDishImage(ord)}
                          alt={ord.items?.[0]?.name || ord.restaurantName || 'Món ăn'}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-orange-600 dark:text-orange-400 flex items-center gap-1.5">
                            <Truck className="w-4 h-4 shrink-0" /> {activeStatusLabel}
                          </span>
                          <span className="text-xs font-extrabold text-gray-900 dark:text-[#ede6d8] shrink-0">
                            {(ord.totalPrice || 0).toLocaleString('vi-VN')} đ
                          </span>
                        </div>
                        <p className="text-xs text-gray-800 dark:text-[#ede6d8] line-clamp-1 font-semibold">
                          {ord.items?.map((it) => `${it.quantity}x ${it.name}`).join(', ') || 'Món ăn ngon'}
                        </p>
                        <p className="text-[11px] text-gray-400 dark:text-stone-400">
                          {ord.restaurantName || 'Quán đối tác FoodFast'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 pt-1 border-t border-gray-50 dark:border-stone-800">
                      <Link
                        to={`/orders/${ord._id}`}
                        className="flex-1 py-2 bg-orange-50 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-950/60 text-orange-600 dark:text-orange-400 font-bold text-xs text-center rounded-xl transition-colors"
                      >
                        Xem tiến độ trực tiếp (Live Tracking) →
                      </Link>
                      {canCustomerCancel && (
                        <button
                          onClick={() => {
                            setCancellingOrder(ord);
                            setCancelReason('Đặt nhầm món / Thay đổi ý định');
                          }}
                          className="px-3 py-2 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-600 dark:text-rose-400 font-bold text-xs rounded-xl transition-colors shrink-0 flex items-center gap-1 border border-rose-200 dark:border-rose-800/60 cursor-pointer"
                          title="Hủy đơn khi quán chưa xác nhận"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>Hủy đơn</span>
                        </button>
                      )}
                    </div>
                  </div>
                  );
                })}

                <Pagination
                  currentPage={paginatedActiveOrders.page}
                  totalPages={paginatedActiveOrders.totalPages}
                  totalItems={paginatedActiveOrders.totalItems}
                  pageSize={paginatedActiveOrders.pageSize}
                  itemLabel="đơn đang giao"
                  theme="light"
                  onPageChange={(p) => setActivePage(p)}
                  className="mt-2"
                />
              </div>
            )}
          </div>
        )}

        {/* =================================================================== */}
        {/* 5. TAB NỘI DUNG: ĐƠN ĐÃ MUA */}
        {/* =================================================================== */}
        {activeTab === 'deals' && (
          <div className="flex-1 p-4 space-y-3">
            {orders.length === 0 ? (
              <div className="text-center py-16 space-y-3 my-auto">
                <ShoppingBag className="w-12 h-12 text-gray-300 dark:text-stone-600 mx-auto" />
                <p className="text-sm font-bold text-gray-800 dark:text-[#ede6d8]">Bạn chưa có đơn đã mua nào</p>
                <p className="text-xs text-gray-500 dark:text-stone-400">Các món ăn và đơn bạn đã đặt sẽ được lưu trữ đầy đủ tại đây.</p>
                <Link
                  to="/"
                  className="inline-block px-5 py-2.5 rounded-xl bg-[#EE4D2D] text-white text-xs font-bold shadow-md shadow-red-500/20"
                >
                  Khám phá món ngon ngay
                </Link>
              </div>
            ) : (
              <>
                <div className="space-y-3">
                  {paginatedDealsOrders.map((ord) => {
                const isDelivered = ord.status === 'DELIVERED' || ord.status === 'COMPLETED';
                const isDelivering = ['CONFIRMED', 'PREPARING', 'READY', 'FINDING_DRIVER', 'DRIVER_ASSIGNED', 'DELIVERING'].includes(ord.status);
                const isCancelled = ord.status === 'CANCELLED';

                return (
                  <div
                    key={ord._id}
                    className="p-4 bg-white dark:bg-[#1f1b18] rounded-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.1)] shadow-sm space-y-3 hover:shadow-md transition-shadow"
                  >
                    {/* Quán & Trạng thái đơn */}
                    <div className="flex items-center justify-between border-b border-gray-50 dark:border-stone-800 pb-2.5">
                      <div className="flex items-center gap-1.5 font-bold text-sm text-gray-900 dark:text-[#ede6d8] truncate">
                        <span>{ord.restaurantName || 'Quán ăn ngon'}</span>
                        <ChevronRight className="w-4 h-4 text-gray-400 dark:text-stone-500 shrink-0" />
                      </div>
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                          isDelivered
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60'
                            : isDelivering
                            ? 'bg-orange-50 dark:bg-orange-950/40 text-orange-600 dark:text-orange-400 border border-orange-200 dark:border-orange-800/60'
                            : isCancelled
                            ? 'bg-gray-100 dark:bg-stone-800 text-gray-600 dark:text-stone-400'
                            : 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400 border border-blue-200 dark:border-blue-800/60'
                        }`}
                      >
                        {isDelivered
                          ? 'Đã giao thành công'
                          : isDelivering
                          ? 'Đang giao hàng'
                          : isCancelled
                          ? 'Đã hủy đơn'
                          : 'Đã xác nhận'}
                      </span>
                    </div>

                    {/* Chi tiết món & Hình ảnh */}
                    <div className="flex items-start gap-3">
                      <div className="w-16 h-16 rounded-xl bg-gray-100 dark:bg-stone-800 overflow-hidden shrink-0 border border-gray-100 dark:border-stone-800 shadow-xs">
                        <img
                          src={getOrderDishImage(ord)}
                          alt={ord.items?.[0]?.name || ord.restaurantName || 'Món ăn'}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1 space-y-1 text-xs">
                        <div className="flex items-center justify-between text-gray-400 dark:text-stone-500 text-[11px]">
                          <span>Mã đơn: #{(ord._id || '').slice(-8).toUpperCase()}</span>
                          <span>{new Date(ord.createdAt || Date.now()).toLocaleDateString('vi-VN')}</span>
                        </div>
                        <p className="text-gray-800 dark:text-[#ede6d8] font-semibold line-clamp-2">
                          {ord.items?.map((it) => `${it.quantity}x ${it.name}`).join(', ') || '1x Món ngon đặc biệt'}
                        </p>
                        <div className="flex items-center justify-between pt-0.5">
                          <span className="text-[11px] text-gray-500 dark:text-stone-400 font-medium">
                            {ord.paymentMethod === 'VNPAY'
                              ? ord.status === 'CANCELLED' && (ord.vnpayRefundedToCoins || ord.paymentStatus === 'REFUNDED') && Number(ord.vnpayRefundCoinsAmount || ord.totalPrice) > 0
                                ? `🪙 Hoàn ${Number(ord.vnpayRefundCoinsAmount || ord.totalPrice).toLocaleString('vi-VN')} Xu FoodFast (từ VNPay)`
                                : ord.paymentStatus === 'REFUND_PENDING'
                                ? '⏳ Đang xử lý hoàn tiền VNPay'
                                : ord.paymentStatus === 'PAID'
                                ? '💳 Đã thanh toán (VNPay)'
                                : ord.paymentStatus === 'FAILED'
                                ? '❌ Thanh toán VNPay thất bại'
                                : '💳 VNPay (Chờ thanh toán)'
                              : '💵 Thanh toán khi nhận (COD)'}
                          </span>
                          <span className="font-black text-sm text-[#EE4D2D]">
                            {(ord.totalPrice || 0).toLocaleString('vi-VN')} đ
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Các nút tương tác: Đặt lại & Xem chi tiết */}
                    <div className="flex items-center justify-end gap-2 pt-1 border-t border-gray-50 dark:border-stone-800">
                      {isDelivered && (
                        <button
                          onClick={() => setReviewOrderModal(ord)}
                          className="px-3 py-1.5 rounded-lg border border-orange-500 text-orange-600 dark:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-950/40 text-xs font-bold transition-colors cursor-pointer flex items-center gap-1"
                        >
                          <Star className="w-3.5 h-3.5 fill-orange-500 text-orange-500" />
                          <span>Đánh giá</span>
                        </button>
                      )}

                      <Link
                        to={`/orders/${ord._id}`}
                        className="px-3 py-1.5 rounded-lg bg-gray-100 dark:bg-stone-800 hover:bg-gray-200 dark:hover:bg-stone-700 text-gray-700 dark:text-[#ede6d8] text-xs font-bold transition-colors"
                      >
                        Xem tiến độ
                      </Link>

                      <button
                        onClick={() => handleReorder(ord)}
                        className="px-4 py-1.5 rounded-lg bg-[#EE4D2D] hover:bg-[#d73f21] text-white text-xs font-bold transition-colors cursor-pointer shadow-xs"
                      >
                        Đặt lại
                      </button>
                    </div>
                  </div>
                );
              })}
                </div>

                <Pagination
                  currentPage={dealsPage}
                  totalPages={Math.ceil(orders.length / DEALS_PAGE_SIZE) || 1}
                  totalItems={orders.length}
                  pageSize={DEALS_PAGE_SIZE}
                  itemLabel="đơn đã mua"
                  theme="light"
                  onPageChange={(p) => setDealsPage(p)}
                  className="mt-3"
                />
              </>
            )}
          </div>
        )}

        {/* =================================================================== */}
        {/* 6. TAB NỘI DUNG: LỊCH SỬ */}
        {/* =================================================================== */}
        {activeTab === 'history' && (
          <div className="flex-1 flex flex-col">
            {/* Hàng 3 Bộ lọc: Dịch vụ ∨ | Trạng thái ∨ | 10/08/26 - 08/11/26 ∨ */}
            <div className="px-4 py-2.5 border-b border-gray-100 dark:border-[rgba(240,234,224,0.1)] flex items-center justify-between gap-2 text-xs text-gray-700 dark:text-[#ede6d8] bg-white dark:bg-[#1f1b18] relative transition-colors">
              {/* Lọc Dịch vụ */}
              <div className="relative">
                <select
                  value={selectedService}
                  onChange={(e) => setSelectedService(e.target.value)}
                  className="appearance-none bg-transparent hover:text-gray-900 dark:hover:text-white pr-5 font-semibold cursor-pointer focus:outline-none"
                >
                  <option value="ALL" className="dark:bg-[#1f1b18] dark:text-[#ede6d8]">Dịch vụ ∨</option>
                  <option value="FOOD" className="dark:bg-[#1f1b18] dark:text-[#ede6d8]">Đồ ăn & Thức uống</option>
                  <option value="MART" className="dark:bg-[#1f1b18] dark:text-[#ede6d8]">FoodFast Mart</option>
                </select>
              </div>

              {/* Lọc Trạng thái */}
              <div className="relative">
                <select
                  value={selectedStatus}
                  onChange={(e) => setSelectedStatus(e.target.value)}
                  className="appearance-none bg-transparent hover:text-gray-900 dark:hover:text-white pr-5 font-semibold cursor-pointer focus:outline-none"
                >
                  <option value="ALL" className="dark:bg-[#1f1b18] dark:text-[#ede6d8]">Trạng thái ∨</option>
                  <option value="COMPLETED" className="dark:bg-[#1f1b18] dark:text-[#ede6d8]">Đã hoàn tất</option>
                  <option value="CANCELLED" className="dark:bg-[#1f1b18] dark:text-[#ede6d8]">Đã hủy</option>
                </select>
              </div>

              {/* Lọc Ngày tháng (Nhấn vào mở Calendar Picker) */}
              <button
                type="button"
                onClick={() => setIsCalendarOpen(!isCalendarOpen)}
                className={`font-semibold flex items-center gap-1 cursor-pointer transition-colors ${
                  isCalendarOpen || dateRange.applied ? 'text-[#EE4D2D]' : 'hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                <span>
                  {dateRange.startDate} - {dateRange.endDate}
                </span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isCalendarOpen ? 'rotate-180' : ''}`} />
              </button>
            </div>

            {/* Bộ chọn lịch thời gian */}
            {isCalendarOpen && (
              <div className="bg-white dark:bg-[#1f1b18] border-b border-gray-200 dark:border-[rgba(240,234,224,0.12)] p-4 space-y-5 animate-fadeIn shadow-inner transition-colors">
                {/* Tháng Chín 2026 */}
                <div className="space-y-2">
                  <h4 className="text-center text-xs sm:text-sm font-semibold text-gray-700 dark:text-[#ede6d8]">
                    Tháng Chín 2026
                  </h4>
                  <div className="grid grid-cols-7 text-center text-[11px] text-gray-400 dark:text-stone-500 font-medium">
                    <span>CN</span>
                    <span>T2</span>
                    <span>T3</span>
                    <span>T4</span>
                    <span>T5</span>
                    <span>T6</span>
                    <span>T7</span>
                  </div>
                  <div className="grid grid-cols-7 text-center text-xs font-semibold gap-y-2">
                    <span className="text-gray-300 dark:text-stone-700"></span>
                    <span className="text-gray-300 dark:text-stone-700"></span>
                    {[...Array(30)].map((_, i) => {
                      const day = i + 1;
                      const isSelected = day >= 10;
                      return (
                        <button
                          key={day}
                          onClick={() => setTempDateRange((prev) => ({ ...prev, startDay: day, startMonth: 9 }))}
                          className={`py-1.5 rounded-lg transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-red-50 dark:bg-red-950/50 text-[#EE4D2D] font-bold'
                              : 'text-gray-700 dark:text-[#ede6d8] hover:bg-gray-100 dark:hover:bg-stone-800'
                          }`}
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Tháng Mười 2026 */}
                <div className="space-y-2 pt-2 border-t border-gray-100 dark:border-stone-800">
                  <h4 className="text-center text-xs sm:text-sm font-semibold text-gray-700 dark:text-[#ede6d8]">
                    Tháng Mười 2026
                  </h4>
                  <div className="grid grid-cols-7 text-center text-[11px] text-gray-400 dark:text-stone-500 font-medium">
                    <span>CN</span>
                    <span>T2</span>
                    <span>T3</span>
                    <span>T4</span>
                    <span>T5</span>
                    <span>T6</span>
                    <span>T7</span>
                  </div>
                  <div className="grid grid-cols-7 text-center text-xs font-semibold gap-y-2">
                    <span className="text-gray-300 dark:text-stone-700"></span>
                    <span className="text-gray-300 dark:text-stone-700"></span>
                    <span className="text-gray-300 dark:text-stone-700"></span>
                    <span className="text-gray-300 dark:text-stone-700"></span>
                    {[...Array(31)].map((_, i) => {
                      const day = i + 1;
                      const isSelected = day <= 31;
                      return (
                        <button
                          key={day}
                          onClick={() => setTempDateRange((prev) => ({ ...prev, endDay: day, endMonth: 10 }))}
                          className={`py-1.5 rounded-lg transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-red-50 dark:bg-red-950/50 text-[#EE4D2D] font-bold'
                              : 'text-gray-700 dark:text-[#ede6d8] hover:bg-gray-100 dark:hover:bg-stone-800'
                          }`}
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Hai nút hành động: Xóa & Chọn */}
                <div className="flex items-center gap-3 pt-3 border-t border-gray-100 dark:border-stone-800">
                  <button
                    onClick={handleClearCalendar}
                    className="flex-1 py-2.5 rounded-xl border border-[#EE4D2D] text-[#EE4D2D] font-bold text-xs sm:text-sm hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer"
                  >
                    Xóa
                  </button>
                  <button
                    onClick={handleApplyCalendar}
                    className="flex-1 py-2.5 rounded-xl bg-[#EE4D2D] hover:bg-[#d73f21] text-white font-bold text-xs sm:text-sm shadow-md shadow-red-500/20 transition-all cursor-pointer"
                  >
                    Chọn
                  </button>
                </div>
              </div>
            )}

            {/* Danh sách đơn hàng lịch sử hoặc EMPTY STATE CHUẨN FOODFAST */}
            {historyOrders.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-4 my-auto min-h-[360px]">
                {/* Illustration Sổ ghi chép màu cam kèm bút chì đỏ */}
                <div className="relative w-28 h-32 mx-auto drop-shadow-sm">
                  <svg viewBox="0 0 100 120" className="w-full h-full">
                    <path d="M35 12 C35 8, 65 8, 65 12 L65 18 L35 18 Z" fill="#F97316" />
                    <rect x="15" y="16" width="70" height="96" rx="8" fill="#FFFBF5" stroke="#F97316" strokeWidth="4" />
                    <circle cx="28" cy="38" r="3" fill="#EF4444" />
                    <line x1="37" y1="38" x2="72" y2="38" stroke="#FDBA74" strokeWidth="3" strokeLinecap="round" />
                    
                    <circle cx="28" cy="52" r="3" fill="#EF4444" />
                    <line x1="37" y1="52" x2="72" y2="52" stroke="#FDBA74" strokeWidth="3" strokeLinecap="round" />

                    <circle cx="28" cy="66" r="3" fill="#EF4444" />
                    <line x1="37" y1="66" x2="72" y2="66" stroke="#FDBA74" strokeWidth="3" strokeLinecap="round" />

                    <circle cx="28" cy="80" r="3" fill="#EF4444" />
                    <line x1="37" y1="80" x2="72" y2="80" stroke="#FDBA74" strokeWidth="3" strokeLinecap="round" />

                    <g transform="rotate(-38 72 65)">
                      <rect x="63" y="32" width="11" height="38" rx="2" fill="#EF4444" />
                      <polygon points="63,70 74,70 68.5,82" fill="#FDBA74" />
                      <polygon points="66,77 71,77 68.5,82" fill="#334155" />
                    </g>
                  </svg>
                </div>

                {/* Đoạn văn bản chuẩn FoodFast */}
                <div className="space-y-2 max-w-sm">
                  <h3 className="text-sm sm:text-base font-bold text-gray-800 dark:text-[#ede6d8] leading-snug">
                    Cùng FoodFast tạo thật nhiều kỷ niệm ăn uống tưng bừng bạn nhé!
                  </h3>
                  <p className="text-xs text-gray-500 dark:text-stone-400 leading-relaxed">
                    Bạn sẽ nhìn thấy các món đã đặt tại đây để có thể thưởng thức lại món yêu thích bất cứ lúc nào!
                  </p>
                </div>

                <Link
                  to="/"
                  className="mt-2 px-6 py-2.5 rounded-xl bg-[#EE4D2D] hover:bg-[#d73f21] text-white text-xs sm:text-sm font-bold shadow-md shadow-red-500/20 transition-all cursor-pointer"
                >
                  Khám phá món ngon ngay
                </Link>
              </div>
            ) : (
              <div className="p-4 space-y-3">
                <div className="divide-y divide-gray-100 dark:divide-stone-800">
                  {paginatedHistoryOrders.map((ord) => (
                    <div key={ord._id} className="pt-3 first:pt-0 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-1.5 font-bold text-sm text-gray-900 dark:text-[#ede6d8]">
                          <span>{ord.restaurantName || 'Quán ăn ngon'}</span>
                          <ChevronRight className="w-4 h-4 text-gray-400 dark:text-stone-500" />
                        </div>
                        <span className="text-xs font-semibold px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800/60">
                          Đã giao thành công
                        </span>
                      </div>

                      <div className="flex items-start gap-3">
                        <div className="w-16 h-16 rounded-xl bg-gray-100 dark:bg-stone-800 overflow-hidden shrink-0 border border-gray-100 dark:border-stone-800 shadow-xs">
                          <img
                            src={getOrderDishImage(ord)}
                            alt={ord.items?.[0]?.name || ord.restaurantName || 'Món ăn'}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-1 text-xs">
                          <p className="text-gray-500 dark:text-stone-400">
                            {new Date(ord.createdAt || Date.now()).toLocaleString('vi-VN')}
                          </p>
                          <p className="text-gray-700 dark:text-[#ede6d8] line-clamp-1 font-medium">
                            {ord.items?.map((it) => `${it.quantity}x ${it.name}`).join(', ') || '1x Món ăn ngon'}
                          </p>
                          <p className="font-extrabold text-sm text-gray-900 dark:text-[#ede6d8]">
                            {(ord.totalPrice || 0).toLocaleString('vi-VN')} đ
                          </p>
                        </div>
                      </div>

                      {/* Nút Đặt lại & Đánh giá */}
                      <div className="flex items-center justify-end gap-2 pt-1">
                        <button
                          onClick={() => setReviewOrderModal(ord)}
                          className="px-3.5 py-1.5 rounded-lg border border-orange-500 text-orange-600 dark:text-orange-400 hover:bg-orange-50 dark:hover:bg-orange-950/40 text-xs font-bold transition-colors cursor-pointer"
                        >
                          Đánh giá
                        </button>
                        <button
                          onClick={() => handleReorder(ord)}
                          className="px-4 py-1.5 rounded-lg bg-[#EE4D2D] hover:bg-[#d73f21] text-white text-xs font-bold transition-colors cursor-pointer shadow-xs"
                        >
                          Đặt lại
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Phân trang tab Lịch sử */}
                <Pagination
                  currentPage={historyPage}
                  totalPages={Math.ceil(historyOrders.length / HISTORY_PAGE_SIZE) || 1}
                  totalItems={historyOrders.length}
                  pageSize={HISTORY_PAGE_SIZE}
                  itemLabel="đơn lịch sử"
                  theme="light"
                  onPageChange={(p) => setHistoryPage(p)}
                  className="mt-3"
                />
              </div>
            )}
          </div>
        )}

        {/* =================================================================== */}
        {/* 7. TAB NỘI DUNG: ĐÁNH GIÁ (Nhận 1.000 xu Shopee Style) */}
        {/* =================================================================== */}
        {activeTab === 'reviews' && (
          <div className="flex-1 p-4 space-y-3">
            <div className="p-3.5 bg-gradient-to-r from-amber-50 to-orange-50 dark:from-[#26211c] dark:to-[#2b2520] rounded-2xl border border-amber-200/80 dark:border-[rgba(154,106,62,0.3)] flex items-center gap-2.5 transition-colors">
              <Coins className="w-5 h-5 text-amber-500 shrink-0" />
              <p className="text-xs text-amber-900 dark:text-[#ede6d8] font-medium">
                Mỗi đánh giá đơn hàng kèm nhận xét sẽ nhận ngay <strong>1.000 Xu FoodFast</strong> tích lũy (Áp dụng cho đơn giao thành công trong vòng 7 ngày).
              </p>
            </div>

            {reviewableOrders.length === 0 ? (
              <div className="text-center py-12 text-gray-500 dark:text-stone-400 text-xs space-y-2">
                <Star className="w-8 h-8 text-gray-300 dark:text-stone-600 mx-auto" />
                <p>Bạn chưa có đơn hàng nào cần đánh giá.</p>
              </div>
            ) : (
              <>
                <div className="space-y-3">
                  {paginatedReviews.map((ord) => (
                    <div key={ord._id} className="p-3.5 bg-white dark:bg-[#1f1b18] rounded-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.1)] shadow-sm space-y-2.5 transition-colors">
                      <div className="flex items-start gap-3">
                        <div className="w-14 h-14 rounded-xl bg-gray-100 dark:bg-stone-800 overflow-hidden shrink-0 border border-gray-100 dark:border-stone-800 shadow-xs">
                          <img
                            src={getOrderDishImage(ord)}
                            alt={ord.items?.[0]?.name || ord.restaurantName || 'Món ăn'}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center justify-between">
                            <p className="text-xs font-bold text-gray-900 dark:text-[#ede6d8]">{ord.restaurantName || 'Quán ăn'}</p>
                            <span className="text-[10px] text-gray-400 dark:text-stone-500">
                              {new Date(ord.createdAt || Date.now()).toLocaleDateString('vi-VN')}
                            </span>
                          </div>
                          <p className="text-[11px] text-gray-600 dark:text-stone-400 line-clamp-1 font-medium">
                            {ord.items?.map((it) => `${it.quantity}x ${it.name}`).join(', ') || '1x Món ngon đặc biệt'}
                          </p>
                        </div>
                      </div>

                      {ord.isExpired ? (
                        <button
                          disabled
                          className="w-full py-2 rounded-xl bg-gray-100 dark:bg-stone-800 text-gray-400 dark:text-stone-500 font-bold text-xs flex items-center justify-center gap-1.5 cursor-not-allowed"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          <span>Đã hết hạn đánh giá (quá 7 ngày)</span>
                        </button>
                      ) : (
                        <button
                          onClick={() => setReviewOrderModal(ord)}
                          className="w-full py-2 rounded-xl bg-orange-50 dark:bg-orange-950/40 hover:bg-orange-100 dark:hover:bg-orange-950/60 text-orange-600 dark:text-orange-400 font-bold text-xs transition-colors flex items-center justify-center gap-1.5 border border-orange-200/80 dark:border-orange-800/60"
                        >
                          <Star className="w-3.5 h-3.5 fill-orange-500 text-orange-500" />
                          <span>Viết đánh giá nhận 1.000 Xu (Còn {ord.daysLeft} ngày)</span>
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <Pagination
                  currentPage={reviewsPage}
                  totalPages={Math.ceil(reviewableOrders.length / REVIEWS_PAGE_SIZE) || 1}
                  totalItems={reviewableOrders.length}
                  pageSize={REVIEWS_PAGE_SIZE}
                  itemLabel="đơn chờ đánh giá"
                  theme="light"
                  onPageChange={(p) => setReviewsPage(p)}
                  className="mt-3"
                />
              </>
            )}
          </div>
        )}

        {/* =================================================================== */}
        {/* 8. TAB NỘI DUNG MỚI: VOUCHER (Ví Voucher & Kho Mã Giảm Giá FoodFast) */}
        {/* =================================================================== */}
        {activeTab === 'vouchers' && (
          <div className="flex-1 p-4 space-y-4">
            {/* Header Kho Voucher */}
            <div className="bg-gradient-to-r from-[#EE4D2D] to-orange-500 rounded-2xl p-4 text-white shadow-md shadow-red-500/20 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Ticket className="w-6 h-6" />
                  <h3 className="font-extrabold text-sm sm:text-base">Ví Voucher FoodFast</h3>
                </div>
                <span className="text-xs font-bold bg-white/20 px-2.5 py-0.5 rounded-full backdrop-blur-xs">
                  {allVouchers.length} mã khả dụng
                </span>
              </div>
              <p className="text-xs text-orange-100 leading-relaxed">
                Áp dụng mã tại bước thanh toán để nhận ngay ưu đãi freeship và giảm giá món!
              </p>

              {/* Ô nhập mã Voucher */}
              <div className="flex items-center gap-2 bg-white dark:bg-[#1a1714] rounded-xl p-1 shadow-sm border border-transparent dark:border-[rgba(240,234,224,0.12)]">
                <input
                  type="text"
                  value={inputVoucherCode}
                  onChange={(e) => setInputVoucherCode(e.target.value.toUpperCase())}
                  placeholder="Nhập mã voucher (VD: FREESHIP50...)"
                  className="w-full px-3 py-1.5 text-xs text-gray-800 dark:text-[#ede6d8] bg-transparent focus:outline-none uppercase font-bold tracking-wider placeholder:normal-case placeholder:font-normal placeholder:tracking-normal"
                />
                <button
                  onClick={handleSaveVoucher}
                  disabled={!inputVoucherCode.trim()}
                  className="px-4 py-2 rounded-lg bg-[#EE4D2D] hover:bg-[#d73f21] disabled:bg-gray-300 dark:disabled:bg-stone-700 text-white font-bold text-xs transition-colors shrink-0 shadow-xs cursor-pointer"
                >
                  Lưu mã
                </button>
              </div>
            </div>

            {/* Thông báo kết quả lưu mã */}
            {voucherMsg && (
              <div
                className={`p-3 rounded-xl text-xs font-semibold flex items-center gap-2 animate-fadeIn ${
                  voucherMsg.type === 'success'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60'
                    : voucherMsg.type === 'info'
                    ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-800 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60'
                    : 'bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300 border border-red-200 dark:border-red-800/60'
                }`}
              >
                {voucherMsg.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Tag className="w-4 h-4 shrink-0" />
                )}
                <span>{voucherMsg.text}</span>
              </div>
            )}

            {/* Category Filter Pills: Tất cả | Freeship | Giảm giá món | Quán đối tác */}
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 text-xs font-bold">
              {[
                { id: 'ALL', label: 'Tất cả' },
                { id: 'FREESHIP', label: 'Freeship' },
                { id: 'DISCOUNT', label: 'Giảm giá món' },
                { id: 'STORE', label: 'Quán đối tác' }
              ].map((cat) => (
                <button
                  key={cat.id}
                  onClick={() => setVoucherCategory(cat.id)}
                  className={`px-3 py-1.5 rounded-full transition-all whitespace-nowrap cursor-pointer ${
                    voucherCategory === cat.id
                      ? 'bg-[#EE4D2D] text-white shadow-xs'
                      : 'bg-gray-100 dark:bg-stone-800 text-gray-700 dark:text-[#ede6d8] hover:bg-gray-200 dark:hover:bg-stone-700'
                  }`}
                >
                  {cat.label}
                </button>
              ))}
            </div>

            {/* Danh sách thẻ Voucher (Chuẩn Style Coupon FoodFast 100% Real Database) */}
            {vouchersLoading ? (
              <div className="py-12 text-center text-gray-400 dark:text-stone-500 bg-white dark:bg-[#1f1b18] rounded-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.1)]">
                <RotateCcw className="w-6 h-6 animate-spin mx-auto mb-2 text-[#EE4D2D]" />
                Đang đồng bộ ví voucher từ hệ thống...
              </div>
            ) : paginatedVouchers.length === 0 ? (
              <div className="py-12 text-center text-gray-400 dark:text-stone-500 bg-white dark:bg-[#1f1b18] rounded-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.1)]">
                <Tag className="w-8 h-8 mx-auto mb-2 text-gray-300 dark:text-stone-600" />
                Không có mã giảm giá nào trong danh mục này.
              </div>
            ) : (
              <div className="space-y-3">
                {paginatedVouchers.map((voucher) => {
                  const isFreeship = voucher.type === 'FREESHIP';
                  const isStore = voucher.type === 'STORE';
                  const isCopied = copiedCode === voucher.code;

                  return (
                    <div
                      key={voucher.code}
                      className="relative bg-white dark:bg-[#1f1b18] rounded-2xl border border-gray-200 dark:border-[rgba(240,234,224,0.1)] shadow-sm overflow-hidden flex items-stretch hover:border-orange-300 dark:hover:border-orange-800/60 transition-all group"
                    >
                      {/* Phần Coupon Left Badge */}
                      <div
                        className={`w-24 sm:w-28 p-3 flex flex-col items-center justify-center text-center text-white shrink-0 relative border-r border-dashed border-gray-300 dark:border-stone-700 ${
                          isFreeship
                            ? 'bg-gradient-to-br from-emerald-500 to-teal-600'
                            : isStore
                            ? 'bg-gradient-to-br from-red-500 to-rose-600'
                            : 'bg-gradient-to-br from-[#EE4D2D] to-orange-500'
                        }`}
                      >
                        {isFreeship ? (
                          <Truck className="w-7 h-7 mb-1" />
                        ) : isStore ? (
                          <Store className="w-7 h-7 mb-1" />
                        ) : (
                          <BadgePercent className="w-7 h-7 mb-1" />
                        )}
                        <span className="text-[11px] font-black tracking-wide uppercase leading-tight">
                          {voucher.badge}
                        </span>

                        {/* Nốt khuyết vé coupon ở viền trên & dưới */}
                        <div className="absolute -top-2 -right-2 w-4 h-4 bg-[#ece7dc] dark:bg-[#161412] rounded-full border border-gray-200/80 dark:border-stone-800 z-10" />
                        <div className="absolute -bottom-2 -right-2 w-4 h-4 bg-[#ece7dc] dark:bg-[#161412] rounded-full border border-gray-200/80 dark:border-stone-800 z-10" />
                      </div>

                      {/* Phần nội dung chi tiết bên phải */}
                      <div className="flex-1 p-3.5 flex flex-col justify-between space-y-2 min-w-0">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-mono font-extrabold text-[#EE4D2D] bg-orange-50 dark:bg-orange-950/40 px-2 py-0.5 rounded-md border border-orange-200 dark:border-orange-900/60">
                              {voucher.code}
                            </span>
                            <span className="text-[10px] text-gray-400 dark:text-stone-500 font-medium">{voucher.expiry}</span>
                          </div>
                          <h4 className="text-xs sm:text-sm font-bold text-gray-900 dark:text-[#ede6d8] leading-snug">
                            {voucher.title}
                          </h4>
                          <p className="text-[11px] text-gray-500 dark:text-stone-400 font-medium line-clamp-1">
                            {voucher.condition}
                          </p>
                        </div>

                        {/* Thanh phần trăm sử dụng & Nút Sao chép / Dùng ngay */}
                        <div className="pt-1 flex items-center justify-between gap-2 border-t border-gray-50 dark:border-stone-800">
                          <div className="space-y-1 flex-1 max-w-[120px]">
                            <div className="w-full bg-gray-100 dark:bg-stone-800 rounded-full h-1.5 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  isFreeship ? 'bg-emerald-500' : 'bg-[#EE4D2D]'
                                }`}
                                style={{ width: `${voucher.usedPercent || 10}%` }}
                              />
                            </div>
                            <span className="text-[10px] text-gray-400 dark:text-stone-500 block">
                              Đã dùng {voucher.usedPercent || 0}%
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() => handleCopyCode(voucher.code)}
                              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                                isCopied
                                  ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300'
                                  : 'bg-gray-100 dark:bg-stone-800 hover:bg-gray-200 dark:hover:bg-stone-700 text-gray-700 dark:text-[#ede6d8]'
                              }`}
                              title="Sao chép mã"
                            >
                              {isCopied ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                  <span>Đã chép</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>Chép mã</span>
                                </>
                              )}
                            </button>

                            <Link
                              to="/"
                              className="px-3 py-1.5 rounded-lg bg-[#EE4D2D] hover:bg-[#d73f21] text-white text-[11px] font-bold shadow-xs transition-colors"
                            >
                              Dùng ngay
                            </Link>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Phân trang tab Voucher */}
            <Pagination
              currentPage={voucherPage}
              totalPages={Math.ceil(allVouchers.length / VOUCHER_PAGE_SIZE) || 1}
              totalItems={allVouchers.length}
              pageSize={VOUCHER_PAGE_SIZE}
              itemLabel="mã voucher"
              theme="light"
              onPageChange={(p) => setVoucherPage(p)}
              className="mt-3"
            />

            {/* Mẹo sử dụng voucher */}
            <div className="p-3 bg-amber-50/70 dark:bg-[#26211c] rounded-xl border border-amber-200/70 dark:border-[rgba(154,106,62,0.3)] text-[11px] text-amber-900 dark:text-[#ede6d8] space-y-1 transition-colors">
              <p className="font-bold flex items-center gap-1 text-amber-950 dark:text-amber-400">
                <Coins className="w-3.5 h-3.5 text-amber-600 fill-amber-500" /> Mẹo tiết kiệm cùng FoodFast:
              </p>
              <p className="text-amber-800 dark:text-stone-300 leading-relaxed">
                Bạn có thể sao chép mã hoặc chọn trực tiếp tại màn hình <strong>Thanh toán</strong> để giảm trừ ngay vào tổng đơn. Hệ thống hỗ trợ hoàn trả mã khi hủy đơn!
              </p>
            </div>
          </div>
        )}

        {/* =================================================================== */}
        {/* 9. TAB NỘI DUNG: ĐƠN NHÁP / GIỎ HÀNG */}
        {/* =================================================================== */}
        {activeTab === 'cart' && (
          <div className="flex-1 p-4 space-y-4">
            {cartItems.length === 0 ? (
              <div className="text-center py-16 space-y-4 my-auto">
                <div className="w-16 h-16 rounded-full bg-orange-50 dark:bg-orange-950/40 text-orange-600 dark:text-orange-400 flex items-center justify-center mx-auto">
                  <ShoppingBag className="w-8 h-8" />
                </div>
                <div className="space-y-1">
                  <p className="text-base font-bold text-gray-900 dark:text-[#ede6d8]">Chưa có món nào trong đơn nháp</p>
                  <p className="text-xs text-gray-500 dark:text-stone-400">
                    Hãy dạo quanh một vòng và chọn những món ăn khoái khẩu của bạn nhé!
                  </p>
                </div>
                <Link
                  to="/"
                  className="inline-block px-5 py-2.5 rounded-xl bg-[#EE4D2D] text-white text-xs font-bold shadow-md shadow-red-500/20"
                >
                  Khám phá món ngon
                </Link>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Banner tổng quan khi giỏ có nhiều quán */}
                {cartGroups.length > 1 && (
                  <div className="p-3 bg-orange-50/80 dark:bg-orange-950/40 rounded-2xl border border-orange-200/80 dark:border-orange-900/60 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <ShoppingBag className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0" />
                      <span className="text-xs font-bold text-gray-900 dark:text-[#ede6d8] truncate">
                        Đang chọn {cartGroups.length} quán ({totalItems} món)
                      </span>
                    </div>
                    <button
                      onClick={clearCart}
                      className="text-xs text-red-600 dark:text-red-400 hover:underline shrink-0 font-semibold cursor-pointer"
                    >
                      Xóa tất cả
                    </button>
                  </div>
                )}

                {/* Danh sách nhóm món theo từng quán */}
                <div className="space-y-4">
                  {cartGroups.map((group) => (
                    <div
                      key={group.restaurantId}
                      className="bg-white dark:bg-[#1f1b18] rounded-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.1)] shadow-sm overflow-hidden transition-colors"
                    >
                      <div className="px-3.5 py-2.5 bg-orange-50/60 dark:bg-orange-950/30 border-b border-orange-100 dark:border-stone-800 flex items-center justify-between gap-2">
                        <Link
                          to={`/restaurants/${group.restaurantId}`}
                          className="flex items-center gap-2 min-w-0 flex-1 hover:opacity-80"
                        >
                          <UtensilsCrossed className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0" />
                          <span className="text-xs sm:text-sm font-bold text-gray-900 dark:text-[#ede6d8] truncate">
                            {group.restaurant.name}
                          </span>
                        </Link>
                        <button
                          onClick={() => clearRestaurantCart(group.restaurantId)}
                          className="text-xs text-red-600 dark:text-red-400 hover:underline shrink-0 font-semibold cursor-pointer"
                        >
                          Xóa quán
                        </button>
                      </div>

                      <div className="divide-y divide-gray-100 dark:divide-stone-800 p-3 space-y-3">
                        {group.items.map((item) => {
                          const itemKey = item.cartItemId || item.menuItemId || item._id;
                          const optionTexts = formatCartItemOptionsList(item);
                          const qty = Number(item.quantity) || 1;

                          return (
                            <div key={itemKey} className="pt-3 first:pt-0 flex items-start justify-between gap-3">
                              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                                {item.image && (
                                  <img
                                    src={item.image}
                                    alt={item.name}
                                    className="w-12 h-12 rounded-lg object-cover shrink-0 mt-0.5 border border-gray-100 dark:border-stone-800"
                                  />
                                )}
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <p className="text-xs sm:text-sm font-bold text-gray-900 dark:text-[#ede6d8] leading-snug">{item.name}</p>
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
                                  <p className="text-xs text-[#d93d1e] dark:text-[#ff7854] font-extrabold pt-0.5">
                                    {(item.price || 0).toLocaleString('vi-VN')} đ
                                  </p>
                                </div>
                              </div>

                              {/* Bộ đếm số lượng */}
                              <div className="flex items-center gap-2 shrink-0 pt-1">
                                <button
                                  onClick={() => updateVariantQuantity(itemKey, -1)}
                                  className="w-6 h-6 rounded-lg bg-gray-100 dark:bg-stone-800 hover:bg-gray-200 dark:hover:bg-stone-700 flex items-center justify-center text-gray-700 dark:text-[#ede6d8] cursor-pointer"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <span className="text-xs font-bold text-gray-900 dark:text-[#ede6d8] w-5 text-center">
                                  {qty}
                                </span>
                                <button
                                  onClick={() => updateVariantQuantity(itemKey, 1)}
                                  className="w-6 h-6 rounded-lg bg-orange-100 dark:bg-orange-950/60 hover:bg-orange-200 dark:hover:bg-orange-900/80 flex items-center justify-center text-orange-700 dark:text-orange-400 cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {cartGroups.length > 1 && (
                        <div className="px-3.5 py-2.5 bg-gray-50/70 dark:bg-[#191512] border-t border-gray-100 dark:border-stone-800 flex items-center justify-between gap-2">
                          <span className="text-xs text-gray-600 dark:text-stone-400">
                            Tạm tính ({group.totalItems} món):{' '}
                            <strong className="text-gray-900 dark:text-[#ede6d8]">{group.subtotal.toLocaleString('vi-VN')} đ</strong>
                          </span>
                          <Link
                            to={`/checkout?store=${encodeURIComponent(group.restaurantId)}`}
                            className="text-xs font-bold text-[#c73517] dark:text-orange-300 hover:underline shrink-0"
                          >
                            Đặt riêng quán này →
                          </Link>
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Tổng tiền & Nút Đặt hàng */}
                <div className="p-4 bg-white dark:bg-[#1f1b18] rounded-2xl border border-gray-100 dark:border-[rgba(240,234,224,0.1)] shadow-sm space-y-3">
                  <div className="flex items-center justify-between text-xs text-gray-600 dark:text-stone-400">
                    <span>Tạm tính ({totalItems} món{cartGroups.length > 1 ? ` • ${cartGroups.length} quán` : ''}):</span>
                    <span className="font-bold text-gray-900 dark:text-[#ede6d8]">{subtotal.toLocaleString('vi-VN')} đ</span>
                  </div>
                  <div className="flex items-center justify-between text-xs text-gray-500 dark:text-stone-400">
                    <span>Phí giao hàng:</span>
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">
                      {cartGroups.length > 1 ? 'Tính theo từng quán tại Thanh toán' : 'Tính theo khoảng cách tại Thanh toán'}
                    </span>
                  </div>

                  <Link
                    to="/checkout"
                    className="w-full py-3 rounded-xl bg-[#EE4D2D] hover:bg-[#d73f21] text-white font-extrabold text-sm text-center block shadow-lg shadow-red-500/25 transition-all"
                  >
                    {cartGroups.length > 1 ? `Thanh toán tất cả (${cartGroups.length} quán)` : 'Tiến hành thanh toán'}
                  </Link>
                </div>
              </div>
            )}
          </div>
        )}
          </>
        )}

      </div>

      {/* ===================================================================== */}
      {/* 11. MODAL ĐÁNH GIÁ QUÁN ĂN (Nhận 1.000 Xu Shopee Style) */}
      {/* ===================================================================== */}
      {reviewOrderModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fadeIn">
          <div className="bg-white dark:bg-[#1c1916] rounded-3xl p-5 sm:p-6 w-full max-w-md max-h-[90vh] overflow-y-auto space-y-4 shadow-2xl border border-transparent dark:border-[rgba(240,234,224,0.14)] text-gray-900 dark:text-[#ede6d8] transition-colors">
            <div className="text-center space-y-1">
              <h3 className="font-bold text-base text-gray-900 dark:text-[#ede6d8]">
                Đánh giá đơn hàng & Nhận 1.000 Xu
              </h3>
              <p className="text-xs text-gray-500 dark:text-stone-400">
                {reviewOrderModal.restaurantName || 'Quán ăn'}
              </p>
            </div>

            {reviewedSuccess ? (
              <div className="py-6 text-center space-y-2 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="w-12 h-12 mx-auto animate-bounce" />
                <p className="font-extrabold text-sm">Đã nhận 1.000 Xu FoodFast!</p>
                <p className="text-xs text-gray-500 dark:text-stone-400">Xu đã được cộng vào tài khoản của bạn để trừ tiền cho đơn hàng tiếp theo.</p>
              </div>
            ) : (
              <>
                {/* 5 Sao chọn điểm */}
                <div className="flex items-center justify-center gap-2 py-2">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      onClick={() => setRatingScore(star)}
                      className="p-1 hover:scale-110 transition-transform cursor-pointer"
                    >
                      <Star
                        className={`w-7 h-7 ${
                          star <= ratingScore ? 'fill-[#EE4D2D] text-[#EE4D2D]' : 'fill-gray-200 dark:fill-stone-700 text-gray-200 dark:text-stone-700'
                        }`}
                      />
                    </button>
                  ))}
                </div>

                <textarea
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                  placeholder="Món ăn ngon, giao nhanh, đóng gói cẩn thận..."
                  className="w-full h-20 p-3 text-xs border border-gray-200 dark:border-stone-700 bg-transparent dark:bg-[#151210] text-gray-800 dark:text-[#ede6d8] rounded-xl focus:outline-none focus:border-[#EE4D2D]"
                />

                {/* Tải lên hình ảnh món ăn thực tế (Tối đa 5 ảnh) */}
                <div className="space-y-1.5 text-left">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-gray-700 dark:text-[#ede6d8] flex items-center gap-1">
                      <Camera className="w-3.5 h-3.5 text-[#EE4D2D]" />
                      Ảnh chụp món ăn ({reviewImages.length}/5)
                    </span>
                    <span className="text-[11px] text-gray-400 dark:text-stone-500">JPG, PNG</span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {reviewImages.map((img, idx) => (
                      <div key={idx} className="relative w-14 h-14 rounded-xl overflow-hidden border border-gray-200 dark:border-stone-700 shadow-2xs group">
                        <img src={img} alt="review upload" className="w-full h-full object-cover" />
                        <button
                          type="button"
                          onClick={() => handleRemoveReviewImage(idx)}
                          className="absolute top-1 right-1 w-4 h-4 rounded-full bg-black/60 text-white flex items-center justify-center hover:bg-red-600 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ))}

                    {reviewImages.length < 5 && (
                      <button
                        type="button"
                        onClick={() => reviewFileInputRef.current?.click()}
                        disabled={uploadingReviewImg}
                        className="w-14 h-14 rounded-xl border-2 border-dashed border-gray-300 dark:border-stone-700 hover:border-[#EE4D2D] hover:bg-orange-50/30 flex flex-col items-center justify-center text-gray-400 dark:text-stone-500 hover:text-[#EE4D2D] cursor-pointer transition"
                      >
                        {uploadingReviewImg ? (
                          <div className="w-4 h-4 border-2 border-[#EE4D2D] border-t-transparent rounded-full animate-spin" />
                        ) : (
                          <>
                            <Upload className="w-3.5 h-3.5" />
                            <span className="text-[9px] font-bold mt-0.5">Thêm ảnh</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                  <input
                    ref={reviewFileInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={handleReviewImageUpload}
                  />
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setReviewOrderModal(null);
                      setReviewImages([]);
                    }}
                    className="flex-1 py-2.5 rounded-xl bg-gray-100 dark:bg-stone-800 hover:bg-gray-200 dark:hover:bg-stone-700 text-gray-700 dark:text-[#ede6d8] text-xs font-bold cursor-pointer"
                  >
                    Hủy
                  </button>
                  <button
                    onClick={handleSendReview}
                    className="flex-1 py-2.5 rounded-xl bg-[#EE4D2D] hover:bg-[#d73f21] text-white text-xs font-bold shadow-md shadow-red-500/20 cursor-pointer"
                  >
                    Gửi đánh giá (+1.000 xu)
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Modal Hủy đơn hàng (Khách hàng chỉ hủy khi PENDING) */}
      {cancellingOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white dark:bg-[#1f1b18] rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-gray-100 dark:border-stone-700">
            <div className="flex items-center justify-between border-b border-gray-100 dark:border-stone-800 pb-3">
              <h3 className="font-bold text-gray-900 dark:text-[#ede6d8] text-base">
                Hủy đơn #{cancellingOrder._id?.slice(-6).toUpperCase()}
              </h3>
              <button onClick={() => setCancellingOrder(null)} className="text-gray-400 hover:text-gray-600 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-gray-500 dark:text-stone-400 leading-relaxed">
              {cancellingOrder.paymentMethod === 'VNPAY' && cancellingOrder.paymentStatus === 'PAID' && Number(cancellingOrder.totalPrice) > 0
                ? `Đơn đã thanh toán ${Number(cancellingOrder.totalPrice).toLocaleString('vi-VN')}đ qua VNPay: hệ thống sẽ hoàn 100% thành ${Number(cancellingOrder.totalPrice).toLocaleString('vi-VN')} Xu FoodFast (1 VNĐ = 1 Xu) vào ví của bạn.`
                : 'Chọn lý do hủy đơn (nếu đã dùng Xu, hệ thống sẽ hoàn trả tự động):'}
            </p>
            <div className="space-y-2">
              {[
                'Đặt nhầm món / Thay đổi ý định',
                'Đổi địa chỉ hoặc SĐT nhận hàng',
                'Chờ quán xác nhận quá lâu'
              ].map((reason) => (
                <button
                  key={reason}
                  type="button"
                  onClick={() => setCancelReason(reason)}
                  className={`w-full text-left px-3 py-2 rounded-xl border text-xs font-semibold cursor-pointer ${
                    cancelReason === reason
                      ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-500 text-rose-700 dark:text-rose-300'
                      : 'bg-gray-50 dark:bg-stone-800 border-gray-200 dark:border-stone-700 text-gray-700 dark:text-stone-300'
                  }`}
                >
                  {reason}
                </button>
              ))}
              <input
                type="text"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="Nhập lý do khác..."
                className="w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-xs text-gray-800 dark:text-[#ede6d8] focus:outline-none focus:border-rose-500"
              />
            </div>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCancellingOrder(null)}
                className="flex-1 py-2.5 rounded-xl bg-gray-100 dark:bg-stone-800 text-gray-700 dark:text-[#ede6d8] text-xs font-bold cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={cancellingLoading}
                onClick={handleCustomerCancel}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {cancellingLoading ? 'Đang hủy...' : 'Xác nhận hủy đơn'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

