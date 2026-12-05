const Payment = require('../models/Payment');
const { createVNPayUrl, verifyVNPayReturn } = require('../services/vnpayService');
const { publishEvent, DEFAULT_EXCHANGE } = require('../rabbitmq');
const { buildInternalServiceHeaders } = require('../middlewares/authMiddleware');

async function fetchOrderForVerification(orderId) {
  if (!orderId || typeof fetch !== 'function') return null;
  const isCloudProd = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL || process.env.NODE_ENV === 'production');
  const orderServiceUrl = (process.env.ORDER_SERVICE_URL || (isCloudProd ? 'https://food-delivery-order-service-4yzg.onrender.com' : 'http://localhost:3002')).replace(/\/+$/, '');
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), process.env.NODE_ENV === 'test' ? 3500 : 25000);
    const headers = typeof buildInternalServiceHeaders === 'function'
      ? buildInternalServiceHeaders({ Accept: 'application/json' })
      : { Accept: 'application/json' };
    const resp = await fetch(`${orderServiceUrl}/api/v1/orders/${encodeURIComponent(String(orderId))}`, {
      headers,
      signal: controller.signal
    });
    clearTimeout(timeoutId);
    if (resp && resp.ok) {
      const payload = await resp.json();
      return payload?.data || null;
    }
  } catch {}
  return null;
}

// 1. Lấy danh sách lịch sử thanh toán (GET /payments - Chỉ ADMIN, có phân trang)
exports.getAllPayments = async (req, res) => {
  try {
    const limit = Math.min(Math.max(1, Number(req.query.limit) || 50), 100);
    const page = Math.max(1, Number(req.query.page) || 1);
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
    const payment = await Payment.findOne({ orderId });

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

    if (!orderId || amount === undefined || amount === null) {
      return res.status(400).json({
        success: false,
        message: 'Vui lòng cung cấp orderId và số tiền amount hợp lệ'
      });
    }

    const requestedAmount = Number(amount);
    if (isNaN(requestedAmount) || requestedAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Số tiền thanh toán phải lớn hơn 0'
      });
    }

    // Đối chiếu tổng tiền đơn hàng thực tế từ order-service để chống sửa số tiền (Amount Tampering)
    const verifiedOrder = await fetchOrderForVerification(orderId);
    let authoritativeAmount = requestedAmount;
    if (verifiedOrder) {
      const callerId = String(req.user?.userId || req.user?.id || '');
      if (
        req.user?.role !== 'ADMIN' &&
        verifiedOrder.customerId &&
        callerId &&
        String(verifiedOrder.customerId) !== callerId
      ) {
        return res.status(403).json({
          success: false,
          message: 'Bạn không có quyền khởi tạo thanh toán cho đơn hàng của người khác.'
        });
      }

      const orderTotal = Number(verifiedOrder.totalPrice);
      if (!isNaN(orderTotal) && orderTotal > 0 && requestedAmount !== orderTotal) {
        return res.status(400).json({
          success: false,
          message: `Số tiền thanh toán (${requestedAmount}đ) không khớp với tổng tiền đơn hàng thực tế (${orderTotal}đ).`
        });
      }
      if (!isNaN(orderTotal) && orderTotal > 0) {
        authoritativeAmount = orderTotal;
      }
    }

    // Tạo VNPay payment URL
    const paymentUrl = createVNPayUrl(req, {
      orderId,
      amount: authoritativeAmount,
      orderInfo: orderInfo || `Thanh toan don hang ${orderId}`,
      bankCode
    });

    // Tạo hoặc cập nhật bản ghi Payment trạng thái PENDING
    await Payment.findOneAndUpdate(
      { orderId: orderId.toString() },
      {
        orderId: orderId.toString(),
        amount: authoritativeAmount,
        status: 'PENDING',
        paymentMethod: 'VNPAY',
        transactionId: `VNP-${Date.now()}`
      },
      { upsert: true, new: true }
    );

    console.log(`[paymentController] 🔗 Đã tạo VNPay URL cho đơn hàng [${orderId}]: ${paymentUrl}`);

    return res.status(200).json({
      success: true,
      message: 'Tạo URL thanh toán VNPay thành công',
      paymentUrl,
      orderId,
      amount: authoritativeAmount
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
    console.log('[paymentController] 🔄 Nhận redirect từ VNPay Return URL:', req.query);

    const {
      isValid,
      orderId,
      amount,
      responseCode,
      transactionNo,
      rawParams
    } = verifyVNPayReturn(req.query);

    // Xác định frontend URL để redirect (hỗ trợ cả Render/Vercel proxy lẫn Local Gateway)
    let frontendUrl = process.env.FRONTEND_URL ? String(process.env.FRONTEND_URL).replace(/\/+$/, '') : '';
    if (!frontendUrl) {
      const fwdHost = req.headers['x-forwarded-host'] ? String(req.headers['x-forwarded-host']).split(',')[0].trim() : '';
      if (fwdHost && !fwdHost.endsWith('.onrender.com')) {
        const fwdProto = req.headers['x-forwarded-proto'] ? String(req.headers['x-forwarded-proto']).split(',')[0].trim() : 'https';
        frontendUrl = `${fwdProto}://${fwdHost}`;
      } else if (req.headers.host && req.headers.host.includes(':3000')) {
        frontendUrl = 'http://localhost:3000';
      } else {
        frontendUrl = 'http://localhost:8080';
      }
    }

    if (!isValid) {
      console.error('[paymentController] ❌ Sai chữ ký bảo mật (Checksum Failed)!');
      return res.redirect(`${frontendUrl}/orders/${orderId || 'unknown'}?payment=failed&reason=checksum_failed`);
    }

    // Đối chiếu số tiền từ VNPay callback với bản ghi Payment PENDING trong DB
    const existingPayment = await Payment.findOne({ orderId: orderId.toString() });
    if (
      existingPayment &&
      Number(existingPayment.amount) > 0 &&
      Number(amount) !== Number(existingPayment.amount)
    ) {
      console.error(
        `[paymentController] ❌ Sai lệch số tiền thanh toán đơn [${orderId}]: DB=${existingPayment.amount}, VNPay=${amount}`
      );
      return res.redirect(`${frontendUrl}/orders/${orderId}?payment=failed&reason=amount_mismatch`);
    }

    // vnp_ResponseCode === '00' là Thành công
    if (responseCode === '00') {
      // Chống Replay khi khách hàng F5 lại trang vnpay-return: nếu đã SUCCESS trước đó thì redirect luôn, không bắn lặp event RabbitMQ
      if (existingPayment && existingPayment.status === 'SUCCESS') {
        const prevTxn = existingPayment.transactionId || transactionNo;
        return res.redirect(`${frontendUrl}/orders/${orderId}?payment=success&txnRef=${prevTxn}`);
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
      return res.redirect(`${frontendUrl}/orders/${orderId}?payment=success&txnRef=${transactionNo}`);
    } else {
      // Nếu đơn đã thanh toán SUCCESS trước đó, tuyệt đối không cho callback lỗi ghi đè lùi về FAILED
      if (existingPayment && existingPayment.status === 'SUCCESS') {
        return res.redirect(`${frontendUrl}/orders/${orderId}?payment=success&txnRef=${existingPayment.transactionId || ''}`);
      }
      if (existingPayment && existingPayment.status === 'FAILED') {
        return res.redirect(`${frontendUrl}/orders/${orderId}?payment=failed&code=${responseCode}`);
      }

      console.warn(`[paymentController] ⚠️ VNPay thanh toán THẤT BẠI cho đơn [${orderId}]! Mã lỗi: ${responseCode}`);

      // Cập nhật bản ghi Payment sang FAILED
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

      return res.redirect(`${frontendUrl}/orders/${orderId}?payment=failed&code=${responseCode}`);
    }
  } catch (error) {
    console.error('[paymentController] ❌ Lỗi xử lý VNPay return:', error.message);
    return res.status(500).send('Lỗi máy chủ khi xử lý phản hồi từ VNPay: ' + error.message);
  }
};
