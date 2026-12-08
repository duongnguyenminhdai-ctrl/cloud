import React, { useEffect, useState } from 'react';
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
          const currentStatus = delivery?.status || orderRes.data?.data?.status;
          if (currentStatus) {
            local[idx].status = currentStatus;
            localStorage.setItem(userOrderKey, JSON.stringify(local));
          }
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

        // Đồng bộ lại số dư Xu nếu đơn có dùng Xu
        if (Number(order.coinDiscount) > 0 && typeof updateUserProfile === 'function') {
          try {
            const meRes = await authApi.getMe();
            if (meRes.data?.success && meRes.data?.data?.coins !== undefined) {
              updateUserProfile({ coins: meRes.data.data.coins });
            }
          } catch {}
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
        <div className="h-40 bg-gray-200 rounded-3xl" />
        <div className="h-64 bg-gray-100 rounded-3xl" />
      </div>
    );
  }

  if (error || !order) {
    return (
      <div className="max-w-md mx-auto px-4 py-16 text-center space-y-4">
        <AlertCircle className="w-12 h-12 text-red-500 mx-auto" />
        <h2 className="text-xl font-bold text-gray-900 dark:text-[#ede6d8]">{error || 'Không tìm thấy đơn hàng'}</h2>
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
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-orange-600 bg-orange-50 rounded-xl hover:bg-orange-100 transition-colors"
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
      <div className="flex items-center justify-between">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-sm font-semibold text-gray-500 hover:text-orange-600 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" /> Về trang chủ
        </Link>
        <div className="flex items-center gap-2 text-xs font-medium text-emerald-600 bg-emerald-50 px-3 py-1 rounded-full border border-emerald-200">
          <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
          <span>Realtime Polling (3s)</span>
        </div>
      </div>

      {/* VNPay Payment Success Alert */}
      {paymentQueryStatus === 'success' && (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-start gap-3 shadow-sm">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="font-extrabold text-sm text-emerald-900">
              🎉 Thanh toán VNPay Sandbox thành công!
            </p>
            <p className="text-xs text-emerald-700 leading-relaxed">
              Giao dịch của bạn đã được cổng thanh toán VNPay xác thực{txnRef ? ` (Mã giao dịch: #${txnRef})` : ''}. Hệ thống đã gửi đơn tới quán ăn và đang kết nối tài xế giao hàng!
            </p>
          </div>
        </div>
      )}

      {/* Cancelled Order Alert */}
      {isCancelled && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 flex items-start gap-3 shadow-sm">
          <XCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <p className="font-extrabold text-sm text-rose-900">
              {order.cancelledBy === 'MERCHANT'
                ? 'Đơn hàng đã bị Quán từ chối / hủy'
                : order.cancelledBy === 'ADMIN'
                ? 'Đơn hàng đã được Quản trị viên hủy'
                : 'Đơn hàng đã được hủy'}
            </p>
            {order.cancelReason && (
              <p className="text-rose-800">
                Lý do: <span className="font-semibold">{order.cancelReason}</span>
              </p>
            )}
            {Number(order.coinDiscount) > 0 && order.coinsRefunded && (
              <p className="text-emerald-700 font-semibold">
                • Đã hoàn lại {Number(order.coinDiscount).toLocaleString('vi-VN')} Xu FoodFast vào ví của bạn.
              </p>
            )}
            {order.paymentStatus === 'REFUND_PENDING' && (
              <p className="text-amber-700 font-semibold">
                • Khoản thanh toán VNPay đang được xử lý hoàn trả cho bạn.
              </p>
            )}
          </div>
        </div>
      )}

      {/* VNPay Payment Failed / Unpaid Alert */}
      {!isCancelled && ((order?.paymentMethod === 'VNPAY' && !isVnpayPaid && order?.paymentStatus === 'UNPAID') || paymentQueryStatus === 'failed' || payment?.status === 'FAILED') && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm">
          <div className="flex items-start gap-3">
            <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <p className="font-extrabold text-sm text-amber-900">
                Giao dịch VNPay chưa hoàn tất {vnpCode ? `(Mã phản hồi: ${vnpCode})` : ''}
              </p>
              <p className="text-xs text-amber-700 leading-relaxed">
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
      <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-gray-100 pb-5">
          <div className="space-y-1">
            <span className="text-xs font-bold text-orange-600 uppercase tracking-wider">
              Theo dõi đơn hàng trực tuyến
            </span>
            <h1 className="text-xl sm:text-2xl font-black text-gray-900 break-all">
              Mã đơn: #{orderId}
            </h1>
            <p className="text-xs text-gray-400">
              Đặt lúc: {new Date(order.createdAt || Date.now()).toLocaleString('vi-VN')}
            </p>
          </div>

          <div className="text-left sm:text-right shrink-0 space-y-2">
            <div>
              <p className="text-xs text-gray-400 font-medium">Tổng thanh toán</p>
              <p className="text-2xl font-black text-orange-600">
                {Number(order.totalPrice || 0).toLocaleString('vi-VN')} đ
              </p>
            </div>
            {order?.status === 'PENDING' && (
              <button
                onClick={() => setShowCancelModal(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 text-xs font-bold transition-colors cursor-pointer"
              >
                <XCircle className="w-3.5 h-3.5" /> Hủy đơn hàng
              </button>
            )}
            {['CONFIRMED', 'PREPARING'].includes(order?.status) && (
              <span className="inline-block text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700 border border-amber-200">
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
                        : 'bg-gray-100 text-gray-400'
                    } ${isCurrent ? 'ring-4 ring-orange-500/20 scale-105' : ''}`}
                  >
                    <Icon className="w-5 h-5" />
                  </div>
                  <div>
                    <p
                      className={`text-[11px] sm:text-xs font-bold leading-tight ${
                        isPassed ? 'text-gray-900' : 'text-gray-400'
                      }`}
                    >
                      {s.label}
                    </p>
                    <p className="hidden sm:block text-[10px] text-gray-400 mt-0.5">{s.desc}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Driver & Delivery Information */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm space-y-4">
        <h2 className="font-bold text-gray-900 text-base flex items-center gap-2">
          <Bike className="w-5 h-5 text-orange-600" />
          Thông tin Chế biến & Vận chuyển
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
          {/* Cột 1: Thông tin tài xế */}
          <div className="p-4 rounded-2xl bg-gray-50 space-y-1.5">
            <div className="flex items-center justify-between">
              <p className="text-xs text-gray-400 font-medium">Trạng thái tài xế</p>
              <span
                className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  isCancelled
                    ? 'bg-rose-100 text-rose-700'
                    : delivery?.status === 'DELIVERED' || delivery?.status === 'COMPLETED' || order?.status === 'DELIVERED' || order?.status === 'COMPLETED'
                    ? 'bg-emerald-100 text-emerald-700'
                    : delivery?.status === 'DELIVERING' || delivery?.status === 'PICKED_UP' || order?.status === 'DELIVERING'
                    ? 'bg-blue-100 text-blue-700'
                    : delivery?.status === 'DRIVER_ASSIGNED' || order?.status === 'DRIVER_ASSIGNED'
                    ? 'bg-amber-100 text-amber-700'
                    : activeStep >= 4
                    ? 'bg-orange-100 text-orange-700'
                    : 'bg-gray-200 text-gray-700'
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

            <p className="font-extrabold text-gray-900 text-base">
              {order?.driver_info?.name ||
                delivery?.driverInfo?.name ||
                delivery?.driverName ||
                (isCancelled
                  ? 'Đơn đã hủy'
                  : activeStep >= 4
                  ? 'Đang tìm tài xế nhận đơn...'
                  : 'Chưa gọi tài xế (chờ quán nấu xong)')}
            </p>
            <p className="text-xs text-emerald-600 font-medium">
              {order?.driver_info?.vehicle ||
                delivery?.driverInfo?.vehicle ||
                (activeStep >= 4 ? 'Thông tin xe sẽ hiển thị khi tài xế nhận cuốc' : 'Tài xế sẽ được điều phối ngay sau khi quán báo hoàn tất món')}
            </p>
            <p className="text-xs text-gray-500 flex items-center gap-1">
              <Phone className="w-3.5 h-3.5 text-gray-400" />
              <span>
                {order?.driver_info?.phone ||
                  delivery?.driverInfo?.phone ||
                  (activeStep >= 3 ? '0908 123 456' : '09xx xxx xxx')}
              </span>
            </p>
          </div>

          {/* Cột 2: Trạng thái thanh toán chuẩn xác COD vs VNPay */}
          <div className="p-4 rounded-2xl bg-gray-50 space-y-1.5 flex flex-col justify-between">
            <div>
              <p className="text-xs text-gray-400 font-medium">Trạng thái thanh toán</p>
              {isCod ? (
                <div className="space-y-0.5 pt-0.5">
                  <p className="font-extrabold text-amber-700 text-sm sm:text-base flex items-center gap-1.5">
                    <Banknote className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>
                      {delivery?.status === 'DELIVERED' || order?.status === 'DELIVERED'
                        ? 'ĐÃ THANH TOÁN (TIỀN MẶT COD)'
                        : 'THANH TOÁN KHI NHẬN HÀNG'}
                    </span>
                  </p>
                  <p className="text-xs text-gray-500 leading-snug">
                    {delivery?.status === 'DELIVERED' || delivery?.status === 'COMPLETED' || order?.status === 'DELIVERED' || order?.status === 'COMPLETED'
                      ? 'Đơn hàng đã hoàn tất giao hàng và thu tiền mặt.'
                      : `Khách hàng sẽ thanh toán ${Number(order?.totalPrice || 0).toLocaleString('vi-VN')} đ cho tài xế khi nhận món.`}
                  </p>
                </div>
              ) : isVnpayPaid ? (
                <div className="space-y-0.5 pt-0.5">
                  <p className="font-extrabold text-emerald-700 text-sm sm:text-base flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>ĐÃ THANH TOÁN THÀNH CÔNG</span>
                  </p>
                  <p className="text-xs text-gray-500 leading-snug">
                    Xác nhận thanh toán qua VNPay Sandbox{txnRef ? ` (Mã: #${txnRef})` : ''}.
                  </p>
                </div>
              ) : (
                <div className="space-y-0.5 pt-0.5">
                  <p className="font-extrabold text-amber-600 text-sm sm:text-base flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-amber-500 shrink-0" />
                    <span>CHỜ THANH TOÁN VNPAY</span>
                  </p>
                  <p className="text-xs text-gray-500 leading-snug">
                    Chưa nhận được xác nhận từ VNPay. Vui lòng hoàn tất thanh toán.
                  </p>
                </div>
              )}
            </div>

            <p className="text-[11px] text-gray-400 border-t border-gray-100 pt-1">
              Mã giao dịch: {payment?.transactionId || txnRef || (isCod ? `COD-${orderId.slice(-6)}` : 'TXN-PENDING')}
            </p>
          </div>
        </div>

        {/* Ghi chú cho tài xế giao hàng nếu có */}
        {order?.driverNote && (
          <div className="p-3.5 rounded-2xl bg-orange-50/80 border border-orange-200/60 flex items-start gap-2.5 text-xs text-orange-950 animate-fadeIn">
            <Bike className="w-4 h-4 text-orange-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <span className="font-bold text-orange-900">Ghi chú cho tài xế: </span>
              <span className="italic text-orange-800">"{order.driverNote}"</span>
            </div>
          </div>
        )}
      </div>

      {/* Ordered Items List */}
      <div className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm space-y-3">
        <h2 className="font-bold text-gray-900 text-base">Chi tiết các món ăn</h2>
        <div className="divide-y divide-gray-100">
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
                    className="w-12 h-12 rounded-xl object-cover shrink-0 border border-gray-100 shadow-xs mt-0.5"
                  />
                  <div className="space-y-0.5 min-w-0">
                    <p className="font-semibold text-gray-800 text-xs sm:text-sm">
                      <span className="font-bold text-orange-600 mr-1.5">{item.quantity}x</span>
                      {item.name}
                    </p>
                    {optionTexts.length > 0 && (
                      <p className="text-[11px] text-gray-500">
                        {optionTexts.join(' • ')}
                      </p>
                    )}
                    {item.note && (
                      <p className="text-[11px] text-amber-700 italic">
                        Ghi chú quán: {item.note}
                      </p>
                    )}
                  </div>
                </div>
                <span className="font-bold text-gray-900 shrink-0 pl-3">
                  {(Number(item.price) * Number(item.quantity)).toLocaleString('vi-VN')} đ
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Event Stream Log Explainer */}
      <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200/80 text-xs text-amber-900 space-y-2">
        <div className="flex items-center gap-1.5 font-bold">
          <Zap className="w-4 h-4 text-amber-600" />
          <span>Kiến trúc Event-Driven Microservices hoạt động ngầm:</span>
        </div>
        <ul className="list-disc pl-5 space-y-1 text-amber-800">
          <li><strong>Order & Payment</strong>: Đơn COD hoặc VNPay đã thanh toán được đưa vào hàng đợi <code className="bg-white/80 px-1 rounded font-mono">Đơn mới</code> của Quán.</li>
          <li><strong>Merchant Kitchen</strong>: Quán xác nhận làm món (<code className="bg-white/80 px-1 rounded font-mono">PREPARING</code>) → báo nấu xong sẽ phát <code className="bg-white/80 px-1 rounded font-mono">order.ready</code>.</li>
          <li><strong>Delivery Service</strong>: Nhận <code className="bg-white/80 px-1 rounded font-mono">order.ready</code> mới mở tìm tài xế (<code className="bg-white/80 px-1 rounded font-mono">FINDING_DRIVER</code>) để giao hàng & quyết toán ví.</li>
        </ul>
      </div>

      {/* Modal chọn lý do hủy đơn cho Khách hàng */}
      {showCancelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 space-y-4 shadow-2xl border border-gray-100">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <h3 className="font-extrabold text-gray-900 text-base">Xác nhận hủy đơn hàng</h3>
              <button onClick={() => setShowCancelModal(false)} className="text-gray-400 hover:text-gray-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-gray-600">
              Quán chưa tiếp nhận làm món cho đơn này. Vui lòng chọn lý do hủy:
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
                      ? 'bg-rose-50 border-rose-500 text-rose-700'
                      : 'bg-gray-50 border-gray-200 text-gray-700 hover:bg-gray-100'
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
                className="w-full px-3.5 py-2.5 rounded-xl border border-gray-200 text-xs focus:outline-none focus:border-rose-500"
              />
            </div>
            <div className="flex items-center gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCancelModal(false)}
                className="flex-1 py-2.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold cursor-pointer"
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

