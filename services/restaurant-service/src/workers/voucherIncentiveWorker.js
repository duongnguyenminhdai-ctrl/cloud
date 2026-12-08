const { consumeEvent } = require('../rabbitmq');
const Voucher = require('../models/Voucher');
const CustomerNotification = require('../models/CustomerNotification');
const Restaurant = require('../models/Restaurant');
const { setQuota } = require('../config/redis');
const { emitStoreUpdate, broadcastAdminEvent, emitUserEvent } = require('../utils/realtimeHub');

/**
 * Worker tự động tặng Voucher khi có Review (Event-Driven qua RabbitMQ)
 * Queue: q.voucher_incentive
 * Routing Key: review.submitted
 * Exchange: foodfast_events (kèm fallback food_order_topic)
 */
async function startVoucherIncentiveWorker() {
  console.log('[Voucher Worker] 🚀 Đang khởi động Voucher Incentive Worker lắng nghe [review.submitted]...');

  const crypto = require('crypto');

  const handleReviewEvent = async (data) => {
    try {
      const { user_id, store_id, rating, review_id } = data;
      const numRating = Number(rating);

      console.log(`[Voucher Worker] 🔔 Nhận sự kiện review.submitted: Đánh giá ${numRating} sao từ user [${user_id}] cho quán [${store_id}]`);

      // Idempotency guard: Nếu sự kiện có review_id và đã phát voucher rồi thì bỏ qua
      const dedupCodePrefix = review_id ? String(review_id).replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase() : null;
      if (review_id && typeof Voucher.findOne === 'function') {
        const already = await Voucher.findOne({
          user_id: user_id || null,
          code: { $in: [`SORRY-${dedupCodePrefix}`, `THANKYOU-${dedupCodePrefix}`] }
        });
        if (already) {
          return;
        }
      }

      const randomSuffix = dedupCodePrefix || crypto.randomBytes(3).toString('hex').toUpperCase();

      // Trường hợp 1: rating <= 2 (Đánh giá thấp / Không hài lòng) -> Tặng voucher SORRY-XXXXXX giảm 20%
      if (numRating <= 2) {
        const voucherCode = `SORRY-${randomSuffix}`;
        const newVoucher = new Voucher({
          code: voucherCode,
          title: 'FoodFast & Quán chân thành xin lỗi - Giảm 20% cho đơn tiếp theo',
          issuer_type: 'STORE',
          store_id: store_id || null,
          user_id: user_id || null,
          discount_type: 'PERCENTAGE',
          discount_value: 20,
          max_discount_amount: 50000,
          min_order_value: 0,
          usage_limit: 1,
          used_count: 0,
          is_active: true
        });

        await newVoucher.save();
        await setQuota(`voucher:quota:${voucherCode}`, 1);
        emitStoreUpdate({ storeId: store_id ? String(store_id) : null, event: 'voucher.updated', extra: { code: voucherCode } });
        console.log(`[Voucher Worker] 🎁 ĐÃ TẶNG VOUCHER ĐỀN BÙ [${voucherCode}] giảm 20% cho user [${user_id}]`);
      }
      // Trường hợp 2: rating === 5 (Đánh giá 5 sao khen ngợi) -> Tặng voucher THANKYOU-XXXXXX giảm 10%
      else if (numRating === 5) {
        const voucherCode = `THANKYOU-${randomSuffix}`;
        const newVoucher = new Voucher({
          code: voucherCode,
          title: 'Tri ân đánh giá 5 sao - Giảm 10% cho đơn kế tiếp',
          issuer_type: 'STORE',
          store_id: store_id || null,
          user_id: user_id || null,
          discount_type: 'PERCENTAGE',
          discount_value: 10,
          max_discount_amount: 30000,
          min_order_value: 0,
          usage_limit: 1,
          used_count: 0,
          is_active: true
        });

        await newVoucher.save();
        await setQuota(`voucher:quota:${voucherCode}`, 1);
        emitStoreUpdate({ storeId: store_id ? String(store_id) : null, event: 'voucher.updated', extra: { code: voucherCode } });
        console.log(`[Voucher Worker] 🌟 ĐÃ TẶNG VOUCHER TRI ÂN [${voucherCode}] giảm 10% cho user [${user_id}]`);
      }
    } catch (err) {
      console.error('[Voucher Worker] ❌ Lỗi xử lý tặng voucher tự động:', err.message);
    }
  };

  // Đăng ký consumer lắng nghe hàng đợi q.voucher_incentive
  try {
    await consumeEvent('foodfast_events', 'q.voucher_incentive', 'review.submitted', handleReviewEvent);
  } catch (err) {
    console.warn('[Voucher Worker] Fallback sang exchange mặc định:', err.message);
    await consumeEvent(undefined, 'q.voucher_incentive', 'review.submitted', handleReviewEvent);
  }
}

/**
 * Worker lắng nghe các sự kiện đơn hàng từ order-service / delivery-service qua RabbitMQ
 * để phát sóng SSE Realtime ngay lập tức về Dashboard của Chủ quán & Admin.
 */
async function startRealtimeOrderRelayWorker() {
  const handleOrderRelayEvent = async (data, msg) => {
    try {
      const storeId = data?.restaurantId || data?.store_id || null;
      const orderId = data?.orderId || data?._id;
      const status = data?.status || data?.newStatus;
      const customerId = data?.customerId || data?.userId;
      const routingKey = msg?.fields?.routingKey || '';

      // Không phát chuông / làm mới bếp cho đơn VNPay chưa thanh toán (UNPAID) lúc vừa bấm Checkout
      const isUnpaidVnpayCreation =
        routingKey === 'order.created' &&
        String(data?.paymentMethod || '').toUpperCase() === 'VNPAY' &&
        String(data?.paymentStatus || 'UNPAID').toUpperCase() === 'UNPAID';

      if (!isUnpaidVnpayCreation) {
        if (storeId) {
          emitStoreUpdate({
            storeId: String(storeId),
            event: 'order.updated',
            extra: {
              orderId,
              status,
              paymentStatus: data?.paymentStatus,
              cancelledBy: data?.cancelledBy,
              cancelReason: data?.cancelReason
            }
          });
        } else {
          broadcastAdminEvent('order.updated', data);
        }
      }

      // Phát sự kiện đồng bộ số dư Xu ngay cho khách hàng nếu đơn hủy vừa hoàn/quy đổi Xu
      const isOrderCancelled =
        String(status || '').toUpperCase() === 'CANCELLED' || routingKey === 'order.cancelled';
      if (isOrderCancelled && customerId && data?.newCoinsBalance !== undefined && data?.newCoinsBalance !== null) {
        emitUserEvent(String(customerId), 'coins.updated', {
          newCoinsBalance: Number(data.newCoinsBalance),
          refundedCoinsTotal: Number(data.refundedCoinsTotal) || 0,
          orderId: orderId ? String(orderId) : null
        });
      }

      // Khi Quán / Admin hủy đơn hoặc khi Khách hủy đơn VNPay được quy đổi Xu -> gửi thông báo chuông cho Khách hàng
      const vnpayCoins = Number(data?.vnpayRefundCoinsAmount) || 0;
      const oldCoins = Number(data?.coinDiscount) || 0;
      const hasVnpayCoinsRefund = Boolean(data?.vnpayRefundedToCoins) && vnpayCoins > 0;
      const hasCoinRefund = Boolean(data?.coinsRefunded) && oldCoins > 0;
      const shouldNotifyCancel =
        isOrderCancelled &&
        orderId &&
        customerId &&
        (['MERCHANT', 'ADMIN'].includes(data?.cancelledBy) ||
          (data?.cancelledBy === 'CUSTOMER' && hasVnpayCoinsRefund));

      if (shouldNotifyCancel) {
        const cleanOrderId = String(orderId);
        const cleanCustomerId = String(customerId);
        const isMerchantOrAdmin = ['MERCHANT', 'ADMIN'].includes(data?.cancelledBy);
        const notifType = isMerchantOrAdmin ? 'SYSTEM' : 'COINS_REWARD';
        const dedupeKey = `order_cancel_notif:${cleanOrderId}:${notifType}`;
        const existingCancelNotif = await CustomerNotification.findOne({
          orderId: cleanOrderId,
          userId: cleanCustomerId,
          type: notifType
        });
        if (!existingCancelNotif) {
          let storeName = data?.restaurantName || data?.storeName || 'Quán ăn FoodFast';
          let storeImage = data?.restaurantImage || data?.storeImage || '';
          if (storeId && (!data?.restaurantName || !storeImage)) {
            try {
              const storeDoc = await Restaurant.findById(storeId).select('name image logo');
              if (storeDoc) {
                storeName = storeDoc.name || storeName;
                storeImage = storeImage || storeDoc.image || storeDoc.logo || '';
              }
            } catch {}
          }

          const fmtXu = (n) => Number(n || 0).toLocaleString('vi-VN');
          const refundParts = [];
          if (hasVnpayCoinsRefund) {
            refundParts.push(`quy đổi ${fmtXu(vnpayCoins)}đ thanh toán VNPay thành ${fmtXu(vnpayCoins)} Xu FoodFast`);
          }
          if (hasCoinRefund) {
            refundParts.push(`hoàn lại ${fmtXu(oldCoins)} Xu đã dùng`);
          }
          const refundSummary =
            refundParts.length > 0
              ? `Hệ thống đã tự động ${refundParts.join(' và ')} vào ví của bạn.`
              : String(data?.paymentStatus || '').toUpperCase() === 'REFUND_PENDING'
              ? 'Khoản thanh toán VNPay đang được hệ thống xử lý hoàn trả.'
              : '';

          const title = isMerchantOrAdmin
            ? data?.cancelledBy === 'ADMIN'
              ? `Đơn #${cleanOrderId.slice(-6)} đã được hủy`
              : `Đơn #${cleanOrderId.slice(-6)} đã bị quán từ chối`
            : `Đã hoàn ${fmtXu(vnpayCoins)} Xu từ đơn VNPay #${cleanOrderId.slice(-6)}`;

          const content = isMerchantOrAdmin
            ? `${data?.cancelledBy === 'ADMIN' ? 'Quản trị viên' : storeName} đã hủy đơn #${cleanOrderId.slice(-6)}${
                data?.cancelReason ? ` (${data.cancelReason})` : ''
              }.${refundSummary ? ` ${refundSummary}` : ''}`
            : `Bạn vừa hủy đơn #${cleanOrderId.slice(-6)} tại ${storeName}. ${refundSummary}`;

          const createdCancelNotif = await CustomerNotification.create({
            userId: cleanCustomerId,
            orderId: cleanOrderId,
            storeId: storeId || '000000000000000000000000',
            storeName,
            storeImage,
            type: notifType,
            dedupeKey,
            actionUrl: hasVnpayCoinsRefund || hasCoinRefund ? '/profile' : '',
            actionLabel: hasVnpayCoinsRefund || hasCoinRefund ? 'Xem ví Xu' : '',
            title,
            content,
            rewardCoins: (hasVnpayCoinsRefund ? vnpayCoins : 0) + (hasCoinRefund ? oldCoins : 0),
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
          });
          emitUserEvent(cleanCustomerId, 'notification.created', {
            notification: createdCancelNotif,
            orderId: cleanOrderId
          });
        }
      }

      // Khi đơn hàng giao thành công (DELIVERED / COMPLETED): Gửi thông báo mời đánh giá nhận 1.000 Xu
      const isDelivered = ['DELIVERED', 'COMPLETED'].includes(String(status).toUpperCase()) ||
        (msg && ['order.completed', 'delivery.completed'].includes(routingKey));

      if (isDelivered && orderId && customerId) {
        const cleanOrderId = String(orderId);
        const cleanCustomerId = String(customerId);

        // Kiểm tra xem đã tạo thông báo mời đánh giá cho đơn này chưa
        const existingNotif = await CustomerNotification.findOne({
          orderId: cleanOrderId,
          userId: cleanCustomerId,
          type: 'ORDER_REVIEW_PROMPT'
        });

        if (!existingNotif) {
          let storeName = data?.restaurantName || data?.storeName;
          let storeImage = data?.restaurantImage || data?.storeImage || '';

          if ((!storeName || !storeImage) && storeId) {
            try {
              const storeDoc = await Restaurant.findById(storeId).select('name image logo');
              if (storeDoc) {
                storeName = storeName || storeDoc.name;
                storeImage = storeImage || storeDoc.image || storeDoc.logo || '';
              }
            } catch {}
          }

          const createdNotif = await CustomerNotification.create({
            userId: cleanCustomerId,
            orderId: cleanOrderId,
            storeId: storeId || '000000000000000000000000',
            storeName: storeName || 'Quán ăn FoodFast',
            storeImage: storeImage || '',
            type: 'ORDER_REVIEW_PROMPT',
            title: 'Đơn hàng đã giao thành công!',
            content: `Đơn hàng #${cleanOrderId.slice(-6)} tại ${storeName || 'quán ăn'} đã hoàn tất. Hãy gửi đánh giá trong vòng 7 ngày để nhận ngay 1.000 Xu FoodFast!`,
            rewardCoins: 1000,
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
          });

          emitUserEvent(cleanCustomerId, 'notification.created', {
            notification: createdNotif,
            orderId: cleanOrderId,
            rewardCoins: 1000
          });

          console.log(`[Notification Worker] 🔔 Đã gửi thông báo mời đánh giá nhận 1.000 Xu cho khách [${cleanCustomerId}] cho đơn [${cleanOrderId}]`);
        }
      }
    } catch (relayErr) {
      console.warn('[Realtime Order Relay] Lỗi xử lý sự kiện đơn hàng:', relayErr.message);
    }
  };

  for (const routingKey of ['order.created', 'order.status_updated', 'order.completed', 'delivery.completed', 'order.cancelled']) {
    try {
      await consumeEvent(undefined, `q.restaurant_rt_${routingKey.replace(/\./g, '_')}`, routingKey, handleOrderRelayEvent);
    } catch {}
  }
}

module.exports = {
  startVoucherIncentiveWorker,
  startRealtimeOrderRelayWorker
};

