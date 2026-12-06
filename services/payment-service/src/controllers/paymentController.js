const mongoose = require('mongoose');
const Payment = require('../models/Payment');
const { createVNPayUrl, verifyVNPayReturn } = require('../services/vnpayService');
const { publishEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');

async function canAccessOrderPayment(user, orderId) {
  const userId = user && (user.userId || user.id || user._id);
  const role = String(user?.role || user?.userRole || '').toUpperCase();
  if (!userId) return { allowed: false, status: 401, message: 'Vui lòng đăng nhập' };
  if (role === 'ADMIN') return { allowed: true };

  if (mongoose.connection && mongoose.connection.readyState === 1) {
    const orderDb = mongoose.connection.useDb('order_db');
    const ordersCol = orderDb.collection('orders');
    const orderFilters = [{ _id: String(orderId) }];
    if (mongoose.isValidObjectId(orderId)) {
      orderFilters.push({ _id: new mongoose.Types.ObjectId(String(orderId)) });
    }
    const order = await ordersCol.findOne({ $or: orderFilters });
    if (!order) {
      return { allowed: false, status: 404, message: `Không tìm thấy đơn hàng: ${orderId}` };
    }
    if (String(order.customerId) === String(userId)) {
      return { allowed: true, order };
    }
    if (order.restaurantId) {
      const restDb = mongoose.connection.useDb('restaurant_db');
      const restFilters = [{ _id: String(order.restaurantId) }];
      if (mongoose.isValidObjectId(order.restaurantId)) {
        restFilters.push({ _id: new mongoose.Types.ObjectId(String(order.restaurantId)) });
      }
      const uid = String(userId).trim();
      const matchedStore = await restDb.collection('restaurants').findOne({
        $and: [
          { $or: restFilters },
          { $or: [{ ownerId: uid }, { staff: { $elemMatch: { userId: uid, status: 'ACTIVE' } } }] }
        ]
      });
      if (matchedStore) return { allowed: true, order };
    }
    return { allowed: false, status: 403, message: 'Bạn không có quyền truy cập giao dịch của đơn hàng này' };
  }

  return { allowed: true };
}

// 1. Lấy danh sách lịch sử thanh toán (GET /payments - Admin Only + Phân trang)
exports.getAllPayments = async (req, res) => {
  try {
    const limit = Math.min(Math.max(1, Number(req.query?.limit) || 50), 100);
    const page = Math.max(1, Number(req.query?.page) || 1);
    const skip = (page - 1) * limit;

    const query = Payment.find().sort({ createdAt: -1 });
    const payments = typeof query.skip === 'function' ? await query.skip(skip).limit(limit) : await query;
    return res.status(200).json({
      success: true,
      page,
      limit,
      count: payments.length,
      data: payments
    });
  } catch (error) {
    console.error('[paymentController] ❌ Lỗi lấy danh sách thanh toán:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi lấy lịch sử thanh toán: ' + error.message
    });
  }
};

// 2. Lấy thông tin thanh toán theo orderId (GET /payments/order/:orderId)
exports.getPaymentByOrderId = async (req, res) => {
  try {
    const { orderId } = req.params;
    const access = await canAccessOrderPayment(req.user, orderId);
    if (!access.allowed) {
      return res.status(access.status).json({ success: false, message: access.message });
    }

    const payment = await Payment.findOne({ orderId: String(orderId) });

    if (!payment) {
      return res.status(404).json({
        success: false,
        message: `Chưa có giao dịch thanh toán cho đơn hàng: ${orderId}`
      });
    }

    return res.status(200).json({
      success: true,
      data: payment
    });
  } catch (error) {
    console.error('[paymentController] ❌ Lỗi lấy giao dịch:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi lấy giao dịch thanh toán: ' + error.message
    });
  }
};

// 3. Tạo URL thanh toán VNPay Sandbox (POST /payments/create-vnpay-url)
exports.createVNPayPaymentUrl = async (req, res) => {
  try {
    const { orderId, amount, orderInfo, bankCode } = req.body;
    const userId = req.user && (req.user.userId || req.user.id || req.user._id);
    const userRole = String(req.user?.role || req.user?.userRole || '').toUpperCase();
    if (!userId) {
      return res.status(401).json({ success: false, message: 'Vui lòng đăng nhập để tạo link thanh toán' });
    }

    if (!orderId) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp orderId hợp lệ'
      });
    }

    let resolvedAmount = Number(amount);

    if (mongoose.connection && mongoose.connection.readyState === 1) {
      const orderDb = mongoose.connection.useDb('order_db');
      const orderFilters = [{ _id: String(orderId) }];
      if (mongoose.isValidObjectId(orderId)) {
        orderFilters.push({ _id: new mongoose.Types.ObjectId(String(orderId)) });
      }
      const order = await orderDb.collection('orders').findOne({ $or: orderFilters });
      if (!order) {
        return res.status(404).json({ success: false, message: 'Không tìm thấy đơn hàng cần thanh toán' });
      }
      if (userRole !== 'ADMIN' && String(order.customerId) !== String(userId)) {
        return res.status(403).json({ success: false, message: 'Bạn không có quyền thanh toán hộ đơn hàng của người khác' });
      }
      if (['CANCELLED', 'DELIVERED', 'COMPLETED'].includes(order.status)) {
        return res.status(400).json({ success: false, message: 'Đơn hàng đã kết thúc hoặc bị hủy, không thể tạo giao dịch mới' });
      }
      const existingPay = await Payment.findOne({ orderId: String(orderId) });
      if (existingPay && existingPay.status === 'SUCCESS') {
        return res.status(409).json({ success: false, message: 'Đơn hàng này đã được thanh toán thành công trước đó' });
      }
      // Lấy đúng tổng tiền từ DB đơn hàng, không tin tưởng amount phía client
      resolvedAmount = Number(order.totalPrice);
    } else if (amount === undefined || amount === null || Number.isNaN(resolvedAmount) || resolvedAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp orderId và số tiền amount hợp lệ (> 0)'
      });
    }

    if (Number.isNaN(resolvedAmount) || resolvedAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Số tiền thanh toán phải lớn hơn 0'
      });
    }

    // Tạo VNPay payment URL
    const paymentUrl = createVNPayUrl(req, {
      orderId,
      amount: resolvedAmount,
      orderInfo: orderInfo || `Thanh toan don hang ${orderId}`,
      bankCode
    });

    // Tạo hoặc cập nhật bản ghi Payment trạng thái PENDING
    await Payment.findOneAndUpdate(
      { orderId: orderId.toString() },
      {
        orderId: orderId.toString(),
        amount: resolvedAmount,
        status: 'PENDING',
        paymentMethod: 'VNPAY',
        transactionId: `VNP-${Date.now()}`
      },
      { upsert: true, new: true }
    );

    console.log(`[paymentController] 🔗 Đã tạo VNPay URL cho đơn hàng [${orderId}]`);

    return res.status(200).json({
      success: true,
      message: 'Tạo URL thanh toán VNPay thành công',
      paymentUrl,
      orderId,
      amount: resolvedAmount
    });
  } catch (error) {
    console.error('[paymentController] ❌ Lỗi tạo link thanh toán VNPay:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Lỗi server khi tạo link thanh toán VNPay: ' + error.message
    });
  }
};

// 4. Hứng kết quả redirect từ VNPay (GET /payments/vnpay-return)
exports.vnpayReturn = async (req, res) => {
  try {
    console.log('[paymentController] 🔄 Nhận redirect từ VNPay Return URL');

    const {
      isValid,
      orderId,
      amount,
      responseCode,
      transactionNo,
      rawParams
    } = verifyVNPayReturn(req.query);

    // Xác định frontend URL để redirect
    let frontendUrl = process.env.FRONTEND_URL || 'http://localhost:8080';
    if (req.headers.host && req.headers.host.includes(':3000')) {
      frontendUrl = 'http://localhost:3000';
    }
    const safeOrderId = encodeURIComponent(String(orderId || 'unknown'));
    const safeTxnNo = encodeURIComponent(String(transactionNo || ''));
    const safeCode = encodeURIComponent(String(responseCode || '99'));

    if (!isValid || !orderId) {
      console.error('[paymentController] ❌ Sai chữ ký bảo mật (Checksum Failed)!');
      return res.redirect(`${frontendUrl}/orders/${safeOrderId}?payment=failed&reason=checksum_failed`);
    }

    const existingPayment = await Payment.findOne({ orderId: orderId.toString() });

    // vnp_ResponseCode === '00' là Thành công
    if (responseCode === '00') {
      // Idempotency guard: Nếu giao dịch đã SUCCESS trước đó thì không bắn lại RabbitMQ event
      if (existingPayment && existingPayment.status === 'SUCCESS') {
        const existingTxn = encodeURIComponent(String(existingPayment.transactionId || transactionNo || ''));
        return res.redirect(`${frontendUrl}/orders/${safeOrderId}?payment=success&txnRef=${existingTxn}`);
      }

      // Amount integrity guard: Không cho phép thanh toán thiếu so với số tiền đã tạo trong Payment
      if (
        existingPayment &&
        existingPayment.amount !== undefined &&
        Math.abs(Number(existingPayment.amount) - Number(amount)) > 1
      ) {
        console.error(`[paymentController] ❌ Sai lệch số tiền VNPay cho đơn [${orderId}]: expected=${existingPayment.amount}, got=${amount}`);
        return res.redirect(`${frontendUrl}/orders/${safeOrderId}?payment=failed&reason=amount_mismatch`);
      }

      console.log(`[paymentController] ✅ VNPay thanh toán THÀNH CÔNG cho đơn [${orderId}]! Mã GD VNPay: ${transactionNo}`);

      // Cập nhật bản ghi Payment sang SUCCESS
      const updatedPayment = await Payment.findOneAndUpdate(
        { orderId: orderId.toString() },
        {
          orderId: orderId.toString(),
          amount: Number(amount),
          status: 'SUCCESS',
          paymentMethod: 'VNPAY',
          transactionId: transactionNo || `VNP-${Date.now()}`,
          vnpayData: rawParams
        },
        { upsert: true, new: true }
      );

      // Bắn event payment.success và order.paid vào RabbitMQ
      try {
        const paymentSuccessData = {
          paymentId: updatedPayment._id ? updatedPayment._id.toString() : (transactionNo || updatedPayment.transactionId),
          orderId: updatedPayment.orderId,
          amount: updatedPayment.amount,
          paymentMethod: 'VNPAY',
          status: 'SUCCESS',
          transactionId: updatedPayment.transactionId,
          paidAt: new Date().toISOString()
        };
        await publishEvent(DEFAULT_EXCHANGE, 'payment.success', paymentSuccessData);
        await publishEvent(DEFAULT_EXCHANGE, 'order.paid', paymentSuccessData);
        console.log(`[paymentController] 📢 Đã phát sự kiện payment.success & order.paid cho đơn [${orderId}]`);
      } catch (mqErr) {
        console.warn(`[paymentController] ⚠️ Chưa thể phát sự kiện payment.success:`, mqErr.message);
      }

      // Chuyển hướng trình duyệt về màn hình theo dõi đơn hàng
      return res.redirect(`${frontendUrl}/orders/${safeOrderId}?payment=success&txnRef=${safeTxnNo}`);
    } else {
      // Idempotency guard: Nếu đơn đã SUCCESS trước đó, tuyệt đối không ghi đè lùi về FAILED
      if (existingPayment && existingPayment.status === 'SUCCESS') {
        const existingTxn = encodeURIComponent(String(existingPayment.transactionId || transactionNo || ''));
        return res.redirect(`${frontendUrl}/orders/${safeOrderId}?payment=success&txnRef=${existingTxn}`);
      }
      // Chống Replay khi F5 callback thất bại: không phát lại event payment.failed nhiều lần
      if (existingPayment && existingPayment.status === 'FAILED') {
        return res.redirect(`${frontendUrl}/orders/${safeOrderId}?payment=failed&code=${safeCode}`);
      }

      console.warn(`[paymentController] ⚠️ VNPay thanh toán THẤT BẠI cho đơn [${orderId}]! Mã lỗi: ${responseCode}`);

      await Payment.findOneAndUpdate(
        { orderId: orderId.toString() },
        {
          orderId: orderId.toString(),
          amount: Number(amount),
          status: 'FAILED',
          paymentMethod: 'VNPAY',
          transactionId: transactionNo || `VNP-${Date.now()}`,
          vnpayData: rawParams
        },
        { upsert: true, new: true }
      );

      // Bắn event payment.failed vào RabbitMQ
      try {
        await publishEvent(DEFAULT_EXCHANGE, 'payment.failed', {
          orderId: orderId.toString(),
          status: 'FAILED',
          reason: `VNPay response code: ${responseCode}`
        });
      } catch (mqErr) {
        console.warn(`[paymentController] ⚠️ Chưa thể phát sự kiện payment.failed:`, mqErr.message);
      }

      return res.redirect(`${frontendUrl}/orders/${safeOrderId}?payment=failed&code=${safeCode}`);
    }
  } catch (error) {
    console.error('[paymentController] ❌ Lỗi xử lý VNPay return:', error.message);
    return res.status(500).send('Lỗi máy chủ khi xử lý phản hồi từ VNPay.');
  }
};
