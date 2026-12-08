import React, { useEffect, useState, useRef } from 'react';
import { useParams, useSearchParams, Link } from 'react-router-dom';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  Bike,
  PackageCheck,
  RefreshCw,
  ArrowLeft,
  AlertCircle,
  MapPin,
  Zap,
  ExternalLink,
  Banknote,
  Phone,
  UtensilsCrossed,
  XCircle,
  X
} from 'lucide-react';
import { orderApi, deliveryApi, paymentApi, authApi, restaurantApi } from '../api/client';
import { useAuth } from '../context/AuthContext';
import {
  getDishImageByName,
  isMissingOrGenericDishImage,
  resolveOrderItemImage,
  syncOrderImagesFromMenu
} from '../utils/menuImageSync';
import { formatCartItemOptionsList } from '../utils/dishCustomization';
import { subscribeRealtimeStream, publishRealtimeSignal } from '../utils/realtimeSync';

const CUSTOMER_CANCEL_REASONS = [
  'Đặt nhầm món / số lượng',
  'Đổi địa chỉ hoặc số điện thoại nhận hàng',
  'Thay đổi ý định, không đặt nữa',
  'Chờ quán xác nhận quá lâu'
];

export default function OrderTracking() {
  const { user, updateUserProfile } = useAuth();
  const { orderId } = useParams();
  const [searchParams] = useSearchParams();
  const paymentQueryStatus = searchParams.get('payment');
  const txnRef = searchParams.get('txnRef');
  const vnpCode = searchParams.get('code');

  const [order, setOrder] = useState(null);
  const [storeMenuItems, setStoreMenuItems] = useState([]);
  const [delivery, setDelivery] = useState(null);
  const [payment, setPayment] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [retryLoading, setRetryLoading] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState(CUSTOMER_CANCEL_REASONS[0]);
  const [customCancelReason, setCustomCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(new Date());
  const syncedCancelCoinsRef = useRef(false);

  const fetchTrackingData = async (showLoading = false) => {
    if (showLoading) setLoading(true);
    try {
      // 1. Lấy thông tin đơn hàng từ Order Service
      const orderRes = await orderApi.getById(orderId);
      if (orderRes.data?.success && orderRes.data?.data) {
        let fetchedOrder = orderRes.data.data;
        const needsMenuImageSync =
          fetchedOrder.restaurantId &&
          Array.isArray(fetchedOrder.items) &&
          fetchedOrder.items.some((it) => isMissingOrGenericDishImage(it));

        if (needsMenuImageSync) {
          try {
            const storeRes = await restaurantApi.getById(fetchedOrder.restaurantId);
            const storeData = storeRes.data?.data;
            if (storeData && Array.isArray(storeData.menuItems)) {
              setStoreMenuItems(storeData.menuItems);
              fetchedOrder = syncOrderImagesFromMenu(fetchedOrder, storeData.menuItems, storeData.image);
            }
          } catch {}
        }
        setOrder(fetchedOrder);
        if (
          fetchedOrder.status === 'CANCELLED' &&
          (fetchedOrder.vnpayRefundedToCoins || fetchedOrder.coinsRefunded) &&
          !syncedCancelCoinsRef.current &&
          typeof updateUserProfile === 'function'
        ) {
          syncedCancelCoinsRef.current = true;
          authApi.getMe()
            .then((meRes) => {
              if (meRes.data?.success && meRes.data?.data?.coins !== undefined) {
                updateUserProfile({ coins: meRes.data.data.coins });
              }
            })
            .catch(() => {});
        }
      }

      // 2. Lấy thông tin chuyến giao hàng từ Delivery Service
      try {
        const deliveryRes = await deliveryApi.getByOrderId(orderId);
        if (deliveryRes.data?.success && deliveryRes.data?.data) {
          setDelivery(deliveryRes.data.data);
        }
      } catch (e) {
        // Delivery có thể chưa sinh nếu payment chưa xong
      }

      // 3. Lấy thông tin thanh toán từ Payment Service
      try {
        const paymentRes = await paymentApi.getByOrderId(orderId);
        if (paymentRes.data?.success && paymentRes.data?.data) {
          setPayment(paymentRes.data.data);
        }
      } catch (e) {
        // Payment đang xử lý
      }

      // Cập nhật trạng thái vào LocalStorage riêng để đồng bộ trang Lịch sử đơn hàng FoodFast
      try {
        const currentUserId = (user?.id || user?.userId || user?._id || '').toString();
        const currentUserEmail = (user?.email || '').toString().toLowerCase();
        const userOrderKey = currentUserId || currentUserEmail ? `my_orders_${currentUserId || currentUserEmail}` : 'my_orders';

        const local = JSON.parse(localStorage.getItem(userOrderKey) || '[]');
        const idx = local.findIndex((o) => o._id === orderId);
        if (idx !== -1) {
          const latestOrd = orderRes.data?.data;
          const currentStatus = delivery?.status || latestOrd?.status;
          if (currentStatus) {
            local[idx].status = currentStatus;
          }
          if (latestOrd?.paymentStatus) local[idx].paymentStatus = latestOrd.paymentStatus;
          if (latestOrd?.vnpayRefundedToCoins !== undefined) local[idx].vnpayRefundedToCoins = latestOrd.vnpayRefundedToCoins;
          if (latestOrd?.vnpayRefundCoinsAmount !== undefined) local[idx].vnpayRefundCoinsAmount = latestOrd.vnpayRefundCoinsAmount;
          localStorage.setItem(userOrderKey, JSON.stringify(local));
        }
      } catch (e) {}

      setError(null);
      setNeedsLogin(false);
      setLastUpdated(new Date());
    } catch (err) {
      console.error('Lỗi khi polling trạng thái đơn:', err);
      const status = err?.response?.status;
      if (showLoading) {
        if (status === 401 || (!localStorage.getItem('token') && status === 403)) {
          setNeedsLogin(true);
          setError('Vui lòng đăng nhập tài khoản đã đặt hàng để xem tiến trình đơn hàng này.');
        } else {
          setError('Không thể tìm thấy thông tin đơn hàng này.');
        }
      }
    } finally {
      if (showLoading) setLoading(false);
    }
  };

  // Khởi tạo và thiết lập Realtime SSE + Polling định kỳ mỗi 3 giây
  useEffect(() => {
    fetchTrackingData(true);

    const unsubscribe = subscribeRealtimeStream({
      service: 'order',
      path: '/orders/stream',
      params: { orderId },
      events: ['order.created', 'order.updated'],
      broadcastChannels: ['order'],
      fallbackIntervalMs: 3000,
      onPoll: () => fetchTrackingData(false)
    });

    return () => unsubscribe();
  }, [orderId]);

  const isCod = order?.paymentMethod === 'COD';
  const isVnpayPaid =
    order?.paymentStatus === 'PAID' ||
    order?.paymentStatus === 'REFUND_PENDING' ||
    order?.paymentStatus === 'REFUNDED' ||
    payment?.status === 'SUCCESS' ||
    paymentQueryStatus === 'success';
  const isCancelled = order?.status === 'CANCELLED';

  // Xác định bước tiến trình thực tế 1..6 (Khách -> Thanh toán -> Chờ quán -> Quán nấu -> Tài xế -> Đang giao -> Đã giao)
  const getActiveStep = () => {
    if (!order) return 1;
    if (order?.status === 'CANCELLED') return 0;

    const deliveryStatus = delivery?.status;
    const orderStatus = order?.status;

    if (deliveryStatus === 'DELIVERED' || deliveryStatus === 'COMPLETED' || orderStatus === 'DELIVERED' || orderStatus === 'COMPLETED') return 6;
    if (deliveryStatus === 'DELIVERING' || deliveryStatus === 'PICKED_UP' || orderStatus === 'DELIVERING' || orderStatus === 'PICKED_UP') return 5;
    if (deliveryStatus === 'DRIVER_ASSIGNED' || orderStatus === 'DRIVER_ASSIGNED') return 4;
    if (deliveryStatus === 'FINDING_DRIVER' || orderStatus === 'FINDING_DRIVER' || orderStatus === 'READY') return 4;
    if (orderStatus === 'CONFIRMED' || orderStatus === 'PREPARING') return 3;
    if (isCod || isVnpayPaid) return 2;
    return 1;
  };

  const activeStep = getActiveStep();

  const steps = [
    {
      step: 1,
      label: isCod ? 'Thanh toán COD' : 'Thanh toán VNPay',
      desc: isCod ? 'Trả khi nhận hàng' : (isVnpayPaid ? 'Đã thanh toán' : 'Chờ thanh toán'),
      icon: isCod ? Banknote : CreditCard
    },
    {
      step: 2,
      label: 'Chờ quán nhận',
      desc: order?.status === 'PENDING' ? 'Đợi chủ quán duyệt' : 'Quán đã tiếp nhận',
      icon: Clock
    },
    {
      step: 3,
      label: 'Quán làm món',
      desc: ['CONFIRMED', 'PREPARING'].includes(order?.status) ? 'Đang chế biến' : (activeStep > 3 ? 'Đã nấu xong' : 'Chờ chế biến'),
      icon: UtensilsCrossed
    },
    {
      step: 4,
      label: (delivery?.status === 'DRIVER_ASSIGNED' || order?.status === 'DRIVER_ASSIGNED') ? 'Đã có tài xế' : 'Tìm tài xế',
      desc: 'Điều phối giao vận',
      icon: Bike
    },
    { step: 5, label: 'Đang giao hàng', desc: 'Lộ trình đường bộ', icon: Bike },
    { step: 6, label: 'Đã giao', desc: 'Hoàn tất', icon: PackageCheck },
  ];

  const handleCustomerCancelOrder = async () => {
    if (!order || order.status !== 'PENDING') return;
    const finalReason = customCancelReason.trim() || cancelReason || 'Khách hàng hủy đơn';
    setCancelling(true);
    try {
      const res = await orderApi.updateStatus(order._id || orderId, {
        status: 'CANCELLED',
        cancelReason: finalReason
      });
      if (res.data?.success) {
        const updatedOrder = res.data.data || { ...order, status: 'CANCELLED', cancelReason: finalReason, cancelledBy: 'CUSTOMER' };
        setOrder(updatedOrder);
        setShowCancelModal(false);
        publishRealtimeSignal('order', { type: 'order.updated', orderId: order._id || orderId, status: 'CANCELLED' });

        // Đồng bộ lại số dư Xu nếu đơn có dùng Xu hoặc vừa hoàn tiền VNPay sang FoodFast Xu
        if (
          typeof updateUserProfile === 'function' &&
          (Number(order.coinDiscount) > 0 || updatedOrder.vnpayRefundedToCoins || res.data?.newCoinsBalance !== undefined)
        ) {
          if (res.data?.newCoinsBalance !== undefined && res.data?.newCoinsBalance !== null) {
            syncedCancelCoinsRef.current = true;
            updateUserProfile({ coins: res.data.newCoinsBalance });
          } else {
            try {
              const meRes = await authApi.getMe();
              if (meRes.data?.success && meRes.data?.data?.coins !== undefined) {
                syncedCancelCoinsRef.current = true;
                updateUserProfile({ coins: meRes.data.data.coins });
              }
            } catch {}
          }
        }
      }
    } catch (e) {
      alert('Không thể hủy đơn hàng: ' + (e.response?.data?.message || e.message));
    } finally {
      setCancelling(false);
    }
  };

  const handleRetryVNPay = async () => {
    if (!order) return;
    setRetryLoading(true);
    try {
      const res = await paymentApi.createVNPayUrl({
        orderId: order._id || orderId,
        amount: order.totalPrice,
        orderInfo: `Thanh toan don hang ${order._id || orderId} tai FoodFast`
      });
      if (res.data?.success && res.data?.paymentUrl) {
        window.location.href = res.data.paymentUrl;
      }
    } catch (e) {
      alert('Không thể tạo lại liên kết VNPay: ' + (e.response?.data?.message || e.message));
    } finally {
      setRetryLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-12 space-y-6 animate-pulse">
        <div className="h-40 bg-gray-200 dark:bg-[#26211c] rounded-3xl" />
        <div className="h-64 bg-gray-100 dark:bg-[#1e1a16] rounded-3xl" />
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center space-y-4">
        <AlertCircle className="w-12 h-12 text-red-500 dark:text-red-400 mx-auto" />
        <h2 className="text-xl font-bold text-[#2b2721] dark:text-[#ede6d8]">{error || 'Không tìm thấy đơn hàng'}</h2>
        <div className="flex flex-wrap items-center justify-center gap-3">
          {needsLogin && (
            <Link
              to="/login"
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-[#EE4D2D] rounded-xl hover:bg-[#d84325] transition-colors"
            >
              Đăng nhập ngay
            </Link>
          )}
          <Link
            to="/"
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-orange-600 dark:text-orange-300 bg-orange-50 dark:bg-orange-950/40 border border-orange-200/70 dark:border-orange-500/30 rounded-xl hover:bg-orange-100 dark:hover:bg-orange-900/50 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" /> Về trang chủ
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto px-4 py-6 pb-20 space-y-6">
      {/* Back button & Polling Badge */}
      <div className="flex items-center justify-between gap-2">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-sm font-semibold text-[#2b2721]/65 dark:text-[#ede6d8]/70 hover:text-[#9a6a3e] dark:hover:text-[#e5b887] transition-colors"
        >
          <ArrowLeft className="w-4 h-4" /> Về trang chủ
        </Link>
        <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/55 px-3 py-1 rounded-full border border-emerald-200 dark:border-emerald-700/50">
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
          <span>Realtime Polling (3s)</span>
        </div>
      </div>

      {/* VNPay Payment Success Alert */}
      {paymentQueryStatus === 'success' && (
        <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/45 border border-emerald-200 dark:border-emerald-700/50 text-emerald-800 dark:text-emerald-100 flex items-start gap-3 shadow-sm">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-extrabold text-sm text-emerald-900 dark:text-emerald-200">
              Thanh toán VNPay Sandbox thành công!
            </p>
            <p className="text-xs text-emerald-700 dark:text-emerald-300/90 leading-relaxed">
              Giao dịch của bạn đã được cổng thanh toán VNPay xác thực{txnRef ? ` (Mã giao dịch: #${txnRef})` : ''}. Hệ thống đã gửi đơn tới quán ăn và đang kết nối tài xế giao hàng!
            </p>
          </div>
        </div>
      )}

      {/* Cancelled Order Alert */}
      {isCancelled && (
        <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-700/50 text-rose-900 dark:text-rose-100 flex items-start gap-3 shadow-sm">
          <XCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <p className="font-extrabold text-sm text-rose-900 dark:text-rose-200">
              {order.cancelledBy === 'MERCHANT'
                ? 'Đơn hàng đã bị Quán từ chối / hủy'
                : order.cancelledBy === 'ADMIN'
                ? 'Đơn hàng đã được Quản trị viên hủy'
                : 'Đơn hàng đã được hủy'}
            </p>
            {order.cancelReason && (
              <p className="text-rose-800 dark:text-rose-200/85">
                Lý do: <span className="font-semibold">{order.cancelReason}</span>
              </p>
            )}
            {Number(order.coinDiscount) > 0 && order.coinsRefunded && (
              <p className="text-emerald-700 dark:text-emerald-300 font-semibold">
                • Đã hoàn lại {Number(order.coinDiscount).toLocaleString('vi-VN')} Xu FoodFast đã dùng vào ví của bạn.
              </p>
            )}
            {(order.vnpayRefundedToCoins || (order.paymentMethod === 'VNPAY' && order.paymentStatus === 'REFUNDED' && Number(order.totalPrice) > 0)) && (
              <p className="text-emerald-700 dark:text-emerald-300 font-semibold">
                • Đã quy đổi {Number(order.vnpayRefundCoinsAmount || order.totalPrice).toLocaleString('vi-VN')}đ thanh toán VNPay thành {Number(order.vnpayRefundCoinsAmount || order.totalPrice).toLocaleString('vi-VN')} Xu FoodFast (1 VNĐ = 1 Xu) vào ví của bạn.
              </p>
            )}
            {order.paymentStatus === 'REFUND_PENDING' && (
              <p className="text-amber-700 dark:text-amber-300 font-semibold">
                • Khoản thanh toán VNPay đang được xử lý hoàn trả cho bạn.
              </p>
            )}
          </div>
        </div>
      )}

      {/* VNPay Payment Failed / Unpaid Alert */}
      {!isCancelled && ((order?.paymentMethod === 'VNPAY' && !isVnpayPaid && order?.paymentStatus === 'UNPAID') || paymentQueryStatus === 'failed' || payment?.status === 'FAILED') && (
        <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-700/50 text-amber-900 dark:text-amber-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-extrabold text-sm text-amber-900 dark:text-amber-200">
                Giao dịch VNPay chưa hoàn tất {vnpCode ? `(Mã phản hồi: ${vnpCode})` : ''}
              </p>
              <p className="text-xs text-amber-700 dark:text-amber-200/80 leading-relaxed">
                Đơn hàng đang ở trạng thái chờ thanh toán (chưa gửi vào bếp của quán). Bạn có thể thanh toán qua VNPay hoặc hủy đơn bên dưới.
              </p>
            </div>
          </div>
          <button
            onClick={handleRetryVNPay}
            disabled={retryLoading}
            className="px-4 py-2 text-xs font-bold bg-gradient-to-r from-orange-600 to-amber-600 hover:from-orange-700 hover:to-amber-700 text-white rounded-xl shadow-md transition-all shrink-0 flex items-center justify-center gap-1.5 cursor-pointer"
          >
            {retryLoading ? 'Đang tạo link...' : 'Thanh toán lại qua VNPay'} <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Status Header Card */}
      <div className="sketch-panel rounded-3xl p-6 sm:p-8 shadow-sm space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.1)] pb-5">
          <div className="space-y-1">
            <span className="text-xs font-bold text-orange-600 dark:text-orange-400 uppercase tracking-wider">
              Theo dõi đơn hàng trực tuyến
            </span>
            <h1 className="text-xl sm:text-2xl font-black text-[#2b2721] dark:text-[#ede6d8] break-all">
              Mã đơn: #{orderId}
            </h1>
            <p className="text-xs text-[#2b2721]/55 dark:text-[#ede6d8]/55">
              Đặt lúc: {new Date(order.createdAt || Date.now()).toLocaleString('vi-VN')}
            </p>
          </div>

          <div className="text-left sm:text-right shrink-0 space-y-2">
            <div>
              <p className="text-xs text-[#2b2721]/55 dark:text-[#ede6d8]/55 font-medium">Tổng thanh toán</p>
              <p className="text-2xl font-black text-[#EE4D2D] dark:text-orange-400">
                {Number(order.totalPrice || 0).toLocaleString('vi-VN')} đ
              </p>
            </div>
            {order?.status === 'PENDING' && (
              <button
                onClick={() => setShowCancelModal(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/45 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-700/50 text-xs font-bold transition-colors cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" /> Hủy đơn hàng
              </button>
            )}
            {['CONFIRMED', 'PREPARING'].includes(order?.status) && (
              <span className="inline-block text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-950/45 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-700/50">
                Quán đang làm món — không thể tự hủy
              </span>
            )}
          </div>
        </div>

        {/* Visual Stepper */}
        <div className="py-2">
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 relative">
            {steps.map((s) => {
              const Icon = s.icon;
              const isPassed = !isCancelled && activeStep >= s.step;
              const isCurrent = !isCancelled && activeStep === s.step;

              return (
                <div key={s.step} className="flex flex-col items-center text-center space-y-2">
                  <div
                    className={`w-10 h-10 sm:w-12 sm:h-12 rounded-2xl flex items-center justify-center transition-all ${
                      isPassed
                        ? 'bg-gradient-to-tr from-orange-600 to-amber-500 text-white shadow-md shadow-orange-500/20'
                        : 'bg-[#f2ece1] dark:bg-[#2a241e] text-[#2b2721]/40 dark:text-[#ede6d8]/40 border border-[rgba(43,39,33,0.08)] dark:border-[rgba(240,234,224,0.08)]'
                    } ${isCurrent ? 'ring-4 ring-orange-500/20 dark:ring-orange-400/25 scale-105' : ''}`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <div>
                    <p
                      className={`text-[11px] sm:text-xs font-bold leading-tight ${
                        isPassed ? 'text-[#2b2721] dark:text-[#ede6d8]' : 'text-[#2b2721]/45 dark:text-[#ede6d8]/45'
                      }`}
                    >
                      {s.label}
                    </p>
                    <p className="hidden sm:block text-[10px] text-[#2b2721]/50 dark:text-[#ede6d8]/50 mt-0.5">{s.desc}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Driver & Delivery Information */}
      <div className="sketch-panel rounded-3xl p-6 shadow-sm space-y-4">
        <h2 className="font-bold text-[#2b2721] dark:text-[#ede6d8] text-base flex items-center gap-2">
          <Bike className="w-5 h-5 text-orange-600 dark:text-orange-400" />
          Thông tin Chế biến &amp; Vận chuyển
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          {/* Cột 1: Thông tin tài xế */}
          <div className="sketch-subcard p-4 rounded-2xl border space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs text-[#2b2721]/55 dark:text-[#ede6d8]/55 font-medium">Trạng thái tài xế</p>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  isCancelled
                    ? 'bg-rose-100 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                    : delivery?.status === 'DELIVERED' || delivery?.status === 'COMPLETED' || order?.status === 'DELIVERED' || order?.status === 'COMPLETED'
                    ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                    : delivery?.status === 'DELIVERING' || delivery?.status === 'PICKED_UP' || order?.status === 'DELIVERING'
                    ? 'bg-blue-100 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                    : delivery?.status === 'DRIVER_ASSIGNED' || order?.status === 'DRIVER_ASSIGNED'
                    ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300'
                    : activeStep >= 4
                    ? 'bg-orange-100 dark:bg-orange-950/60 text-orange-700 dark:text-orange-300'
                    : 'bg-[#ebe4d7] dark:bg-[#352d26] text-[#2b2721]/80 dark:text-[#ede6d8]/80'
                }`}
              >
                {isCancelled
                  ? 'Đã hủy đơn'
                  : delivery?.status === 'DELIVERED' || delivery?.status === 'COMPLETED' || order?.status === 'DELIVERED' || order?.status === 'COMPLETED'
                  ? 'Đã giao thành công'
                  : delivery?.status === 'DELIVERING' || delivery?.status === 'PICKED_UP' || order?.status === 'DELIVERING'
                  ? 'Đang giao hàng'
                  : delivery?.status === 'DRIVER_ASSIGNED' || order?.status === 'DRIVER_ASSIGNED'
                  ? 'Đã gán tài xế'
                  : activeStep >= 4
                  ? 'Đang tìm tài xế...'
                  : order?.status === 'PREPARING' || order?.status === 'CONFIRMED'
                  ? 'Quán đang làm món'
                  : 'Chờ quán nhận đơn'}
              </span>
            </div>

            <p className="font-extrabold text-[#2b2721] dark:text-[#ede6d8] text-base">
              {order?.driver_info?.name ||
                delivery?.driverInfo?.name ||
                delivery?.driverName ||
                (isCancelled
                  ? 'Đơn đã hủy'
                  : activeStep >= 4
                  ? 'Đang tìm tài xế nhận đơn...'
                  : 'Chưa gọi tài xế (chờ quán nấu xong)')}
            </p>
            <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
              {order?.driver_info?.vehicle ||
                delivery?.driverInfo?.vehicle ||
                (activeStep >= 4 ? 'Thông tin xe sẽ hiển thị khi tài xế nhận cuốc' : 'Tài xế sẽ được điều phối ngay sau khi quán báo hoàn tất món')}
            </p>
            <p className="text-xs text-[#2b2721]/65 dark:text-[#ede6d8]/65 flex items-center gap-1">
              <Phone className="w-3.5 h-3.5 text-[#2b2721]/45 dark:text-[#ede6d8]/45" />
              <span>
                {order?.driver_info?.phone ||
                  delivery?.driverInfo?.phone ||
                  (activeStep >= 3 ? '0908 123 456' : '09xx xxx xxx')}
              </span>
            </p>
          </div>

          {/* Cột 2: Trạng thái thanh toán chuẩn xác COD vs VNPay */}
          <div className="sketch-subcard p-4 rounded-2xl border space-y-1.5 flex flex-col justify-between">
            <div>
              <p className="text-xs text-[#2b2721]/55 dark:text-[#ede6d8]/55 font-medium">Trạng thái thanh toán</p>
              {isCod ? (
                <div className="space-y-0.5 pt-0.5">
                  <p className="font-extrabold text-amber-700 dark:text-amber-300 text-sm sm:text-base flex items-center gap-1.5">
                    <Banknote className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>
                      {delivery?.status === 'DELIVERED' || order?.status === 'DELIVERED'
                        ? 'ĐÃ THANH TOÁN (TIỀN MẶT COD)'
                        : 'THANH TOÁN KHI NHẬN HÀNG'}
                    </span>
                  </p>
                  <p className="text-xs text-[#2b2721]/65 dark:text-[#ede6d8]/65 leading-snug">
                    {delivery?.status === 'DELIVERED' || delivery?.status === 'COMPLETED' || order?.status === 'DELIVERED' || order?.status === 'COMPLETED'
                      ? 'Đơn hàng đã hoàn tất giao hàng và thu tiền mặt.'
                      : `Khách hàng sẽ thanh toán ${Number(order?.totalPrice || 0).toLocaleString('vi-VN')} đ cho tài xế khi nhận món.`}
                  </p>
                </div>
              ) : isVnpayPaid ? (
                <div className="space-y-0.5 pt-0.5">
                  <p className="font-extrabold text-emerald-700 dark:text-emerald-300 text-sm sm:text-base flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    <span>
                      {order?.paymentStatus === 'REFUNDED'
                        ? 'ĐÃ HOÀN TIỀN THÀNH XU FOODFAST'
                        : order?.paymentStatus === 'REFUND_PENDING'
                        ? 'ĐANG XỬ LÝ HOÀN TIỀN'
                        : 'ĐÃ THANH TOÁN THÀNH CÔNG'}
                    </span>
                  </p>
                  <p className="text-xs text-[#2b2721]/65 dark:text-[#ede6d8]/65 leading-snug">
                    Xác nhận thanh toán qua VNPay Sandbox{txnRef ? ` (Mã: #${txnRef})` : ''}.
                  </p>
                </div>
              ) : (
                <div className="space-y-0.5 pt-0.5">
                  <p className="font-extrabold text-amber-600 dark:text-amber-400 text-sm sm:text-base flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-amber-500 dark:text-amber-400 shrink-0" />
                    <span>CHỜ THANH TOÁN VNPAY</span>
                  </p>
                  <p className="text-xs text-[#2b2721]/65 dark:text-[#ede6d8]/65 leading-snug">
                    Chưa nhận được xác nhận từ VNPay. Vui lòng hoàn tất thanh toán.
                  </p>
                </div>
              )}
            </div>

            <p className="text-[11px] text-[#2b2721]/50 dark:text-[#ede6d8]/50 border-t border-[rgba(43,39,33,0.08)] dark:border-[rgba(240,234,224,0.08)] pt-1.5">
              Mã giao dịch: {payment?.transactionId || txnRef || (isCod ? `COD-${orderId.slice(-6)}` : 'TXN-PENDING')}
            </p>
          </div>
        </div>

        {/* Ghi chú cho tài xế giao hàng nếu có */}
        {order?.driverNote && (
          <div className="p-3.5 rounded-2xl bg-orange-50/80 dark:bg-orange-950/35 border border-orange-200/70 dark:border-orange-700/40 flex items-start gap-2.5 text-xs text-orange-950 dark:text-orange-100 animate-fadeIn">
            <Bike className="w-4 h-4 text-orange-600 dark:text-orange-400 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <span className="font-bold text-orange-900 dark:text-orange-200">Ghi chú cho tài xế: </span>
              <span className="italic text-orange-800 dark:text-orange-200/85">"{order.driverNote}"</span>
            </div>
          </div>
        )}
      </div>

      {/* Ordered Items List */}
      <div className="sketch-panel rounded-3xl p-6 shadow-sm space-y-3">
        <h2 className="font-bold text-[#2b2721] dark:text-[#ede6d8] text-base">Chi tiết các món ăn</h2>
        <div className="divide-y divide-[rgba(43,39,33,0.08)] dark:divide-[rgba(240,234,224,0.08)]">
          {order.items?.map((item, idx) => {
            const optionTexts = formatCartItemOptionsList(item);

            return (
              <div key={idx} className="py-3 flex items-start justify-between text-sm">
                <div className="flex items-start gap-3 min-w-0">
                  <img
                    src={resolveOrderItemImage(item, storeMenuItems)}
                    alt={item.name}
                    onError={(e) => {
                      e.currentTarget.onerror = null;
                      e.currentTarget.src = getDishImageByName(item.name);
                    }}
                    className="w-12 h-12 rounded-xl object-cover shrink-0 border border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.12)] shadow-xs mt-0.5"
                  />
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-semibold text-[#2b2721] dark:text-[#ede6d8] text-xs sm:text-sm">
                      <span className="font-bold text-orange-600 dark:text-orange-400 mr-1.5">{item.quantity}x</span>
                      {item.name}
                    </p>
                    {optionTexts.length > 0 && (
                      <p className="text-[11px] text-[#2b2721]/60 dark:text-[#ede6d8]/60">
                        {optionTexts.join(' • ')}
                      </p>
                    )}
                    {item.note && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300 italic">
                        Ghi chú quán: {item.note}
                      </p>
                    )}
                  </div>
                </div>
                <span className="font-bold text-[#2b2721] dark:text-[#ede6d8] shrink-0 pl-3">
                  {(Number(item.price) * Number(item.quantity)).toLocaleString('vi-VN')} đ
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Event Stream Log Explainer */}
      <div className="p-4 rounded-2xl bg-amber-50/80 dark:bg-[#231e19] border border-amber-200/80 dark:border-amber-500/25 text-xs text-amber-900 dark:text-[#ede6d8]/85 space-y-2">
        <div className="flex items-center gap-1.5 font-bold text-amber-900 dark:text-amber-300">
          <Zap className="w-4 h-4 text-amber-600 dark:text-amber-400" />
          <span>Kiến trúc Event-Driven Microservices hoạt động ngầm:</span>
        </div>
        <ul className="list-disc pl-5 space-y-1.5 text-amber-800 dark:text-[#ede6d8]/75">
          <li><strong>Order &amp; Payment</strong>: Đơn COD hoặc VNPay đã thanh toán được đưa vào hàng đợi <code className="bg-white/90 dark:bg-[#312a22] text-[#845831] dark:text-amber-300 border border-amber-200/60 dark:border-amber-500/25 px-1.5 py-0.5 rounded font-mono">Đơn mới</code> của Quán.</li>
          <li><strong>Merchant Kitchen</strong>: Quán xác nhận làm món (<code className="bg-white/90 dark:bg-[#312a22] text-[#845831] dark:text-amber-300 border border-amber-200/60 dark:border-amber-500/25 px-1.5 py-0.5 rounded font-mono">PREPARING</code>) → báo nấu xong sẽ phát <code className="bg-white/90 dark:bg-[#312a22] text-[#845831] dark:text-amber-300 border border-amber-200/60 dark:border-amber-500/25 px-1.5 py-0.5 rounded font-mono">order.ready</code>.</li>
          <li><strong>Delivery Service</strong>: Nhận <code className="bg-white/90 dark:bg-[#312a22] text-[#845831] dark:text-amber-300 border border-amber-200/60 dark:border-amber-500/25 px-1.5 py-0.5 rounded font-mono">order.ready</code> mới mở tìm tài xế (<code className="bg-white/90 dark:bg-[#312a22] text-[#845831] dark:text-amber-300 border border-amber-200/60 dark:border-amber-500/25 px-1.5 py-0.5 rounded font-mono">FINDING_DRIVER</code>) để giao hàng &amp; quyết toán ví.</li>
        </ul>
      </div>

      {/* Modal chọn lý do hủy đơn cho Khách hàng */}
      {showCancelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs">
          <div className="bg-[#fffdfa] dark:bg-[#1e1b18] rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-[rgba(43,39,33,0.14)] dark:border-[rgba(240,234,224,0.14)] text-[#2b2721] dark:text-[#ede6d8]">
            <div className="flex items-center justify-between border-b border-[rgba(43,39,33,0.1)] dark:border-[rgba(240,234,224,0.1)] pb-3">
              <h3 className="font-extrabold text-[#2b2721] dark:text-[#ede6d8] text-base">Xác nhận hủy đơn hàng</h3>
              <button onClick={() => setShowCancelModal(false)} className="text-[#2b2721]/50 dark:text-[#ede6d8]/50 hover:text-[#2b2721] dark:hover:text-[#ede6d8] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-[#2b2721]/75 dark:text-[#ede6d8]/75 leading-relaxed">
              Quán chưa tiếp nhận làm món cho đơn này.
              {isVnpayPaid && Number(order?.totalPrice) > 0
                ? ` Số tiền ${Number(order.totalPrice).toLocaleString('vi-VN')}đ đã thanh toán qua VNPay sẽ được hoàn 100% thành ${Number(order.totalPrice).toLocaleString('vi-VN')} Xu FoodFast (1 VNĐ = 1 Xu) vào ví của bạn.`
                : ' Vui lòng chọn lý do hủy:'}
            </p>
            <div className="space-y-2">
              {CUSTOMER_CANCEL_REASONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => {
                    setCancelReason(r);
                    setCustomCancelReason('');
                  }}
                  className={`w-full text-left px-3.5 py-2.5 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                    cancelReason === r && !customCancelReason.trim()
                      ? 'bg-rose-50 dark:bg-rose-950/45 border-rose-500 text-rose-700 dark:text-rose-300'
                      : 'bg-[#f7f4ee] dark:bg-[#26211c] border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] text-[#2b2721]/85 dark:text-[#ede6d8]/85 hover:bg-[#f0ebe1] dark:hover:bg-[#2f2923]'
                  }`}
                >
                  {r}
                </button>
              ))}
              <input
                type="text"
                value={customCancelReason}
                onChange={(e) => setCustomCancelReason(e.target.value)}
                placeholder="Hoặc nhập lý do khác..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-[rgba(43,39,33,0.15)] dark:border-[rgba(240,234,224,0.15)] bg-white dark:bg-[#171411] text-xs text-[#2b2721] dark:text-[#ede6d8] placeholder:text-[#2b2721]/40 dark:placeholder:text-[#ede6d8]/40 focus:outline-none focus:border-rose-500"
              />
            </div>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                className="flex-1 py-2.5 rounded-xl bg-[#f2ece1] dark:bg-[#2a241e] hover:bg-[#e8dfcf] dark:hover:bg-[#352d26] text-[#2b2721] dark:text-[#ede6d8] text-xs font-bold cursor-pointer"
              >
                Quay lại
              </button>
              <button
                type="button"
                disabled={cancelling}
                onClick={handleCustomerCancelOrder}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-md disabled:opacity-50 cursor-pointer"
              >
                {cancelling ? 'Đang hủy...' : 'Xác nhận hủy đơn'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

