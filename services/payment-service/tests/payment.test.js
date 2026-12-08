const request = require('supertest');
const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
function signTestJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload })).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

// Mocking RabbitMQ, Payment Model và VNPay Service
jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn(),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

jest.mock('../src/models/Payment', () => ({
  findOneAndUpdate: jest.fn().mockResolvedValue({
    _id: 'pay_mock_123456',
    orderId: 'order_vnpay_123',
    amount: 150000,
    status: 'SUCCESS',
    paymentMethod: 'VNPAY',
    transactionId: 'VNP_TXN_99999'
  }),
  findOne: jest.fn(),
  find: jest.fn()
}));

jest.mock('../src/services/vnpayService', () => ({
  createVNPayUrl: jest.fn().mockReturnValue(
    'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html?vnp_Amount=15000000&vnp_TxnRef=order_vnpay_123&vnp_SecureHash=mock_hash_512'
  ),
  verifyVNPayReturn: jest.fn()
}));

const { publishEvent, DEFAULT_EXCHANGE } = require('../src/rabbitmq');
const Payment = require('../src/models/Payment');
const { createVNPayUrl, verifyVNPayReturn } = require('../src/services/vnpayService');
const app = require('../app');

describe('Payment Service - Unit Tests (Jest + Supertest)', () => {
  const custToken = signTestJwt({ userId: 'cust_vnpay_1', role: 'CUSTOMER' });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ---------------------------------------------------------------------------
  // 1. Test POST /api/v1/payments/create-vnpay-url
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/payments/create-vnpay-url', () => {
    it('Từ chối 401 khi không có token xác thực', async () => {
      const res = await request(app)
        .post('/api/v1/payments/create-vnpay-url')
        .send({ orderId: 'order_vnpay_123', amount: 150000 });
      expect(res.statusCode).toBe(401);
    });

    it('Sinh URL thanh toán VNPay hợp lệ (200)', async () => {
      const res = await request(app)
        .post('/api/v1/payments/create-vnpay-url')
        .set('Authorization', `Bearer ${custToken}`)
        .send({
          orderId: 'order_vnpay_123',
          amount: 150000,
          orderInfo: 'Thanh toan don hang'
        });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.paymentUrl).toContain('sandbox.vnpayment.vn');
      expect(res.body.orderId).toBe('order_vnpay_123');
      expect(res.body.amount).toBe(150000);
      expect(createVNPayUrl).toHaveBeenCalled();
      expect(Payment.findOneAndUpdate).toHaveBeenCalledWith(
        { orderId: 'order_vnpay_123' },
        expect.objectContaining({
          status: 'PENDING',
          paymentMethod: 'VNPAY'
        }),
        expect.anything()
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Test GET /api/v1/payments/vnpay-return
  // ---------------------------------------------------------------------------
  describe('GET /api/v1/payments/vnpay-return', () => {
    it('Xác thực chữ ký HMAC-SHA512 hợp lệ với mã 00 -> Cập nhật SUCCESS và bắn event payment.success vào RabbitMQ', async () => {
      verifyVNPayReturn.mockReturnValue({
        isValid: true,
        orderId: 'order_vnpay_123',
        amount: 150000,
        responseCode: '00',
        transactionNo: 'VNP_TXN_99999',
        rawParams: { vnp_ResponseCode: '00' }
      });

      const res = await request(app)
        .get('/api/v1/payments/vnpay-return')
        .query({
          vnp_Amount: '15000000',
          vnp_ResponseCode: '00',
          vnp_TxnRef: 'order_vnpay_123',
          vnp_SecureHash: 'valid_hmac_hash'
        });

      // Endpoint redirect 302 về trang frontend
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toContain('/orders/order_vnpay_123?payment=success');

      // Kiểm tra Payment được cập nhật sang SUCCESS
      expect(Payment.findOneAndUpdate).toHaveBeenCalledWith(
        { orderId: 'order_vnpay_123' },
        expect.objectContaining({
          status: 'SUCCESS',
          paymentMethod: 'VNPAY',
          transactionId: 'VNP_TXN_99999'
        }),
        expect.anything()
      );

      // Kiểm tra event payment.success và order.paid được bắn qua RabbitMQ
      expect(publishEvent).toHaveBeenCalledWith(
        DEFAULT_EXCHANGE,
        'payment.success',
        expect.objectContaining({
          orderId: 'order_vnpay_123',
          status: 'SUCCESS',
          paymentMethod: 'VNPAY'
        })
      );
      expect(publishEvent).toHaveBeenCalledWith(
        DEFAULT_EXCHANGE,
        'order.paid',
        expect.objectContaining({
          orderId: 'order_vnpay_123',
          status: 'SUCCESS',
          paymentMethod: 'VNPAY'
        })
      );
    });
  });

  describe('Live Session Revocation Protection', () => {
    const originalFetch = global.fetch;
    const originalEnforce = process.env.ENFORCE_LIVE_AUTH_VERIFY;

    afterEach(() => {
      global.fetch = originalFetch;
      if (originalEnforce === undefined) {
        delete process.env.ENFORCE_LIVE_AUTH_VERIFY;
      } else {
        process.env.ENFORCE_LIVE_AUTH_VERIFY = originalEnforce;
      }
    });

    it('Chặn POST /api/v1/payments/create-vnpay-url với 403 ACCOUNT_DELETED khi auth-service thu hồi phiên', async () => {
      process.env.ENFORCE_LIVE_AUTH_VERIFY = 'true';
      const revokedToken = signTestJwt({ userId: 'deleted_vnpay_user_1', role: 'CUSTOMER' });

      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 403,
        json: async () => ({
          success: false,
          code: 'ACCOUNT_DELETED',
          message: 'Tài khoản của bạn đã bị xóa.'
        })
      });

      const res = await request(app)
        .post('/api/v1/payments/create-vnpay-url')
        .set('Authorization', `Bearer ${revokedToken}`)
        .send({
          orderId: 'order_blocked_1',
          amount: 120000
        });

      expect(res.statusCode).toBe(403);
      expect(res.body.code).toBe('ACCOUNT_DELETED');
      expect(createVNPayUrl).not.toHaveBeenCalled();
    });

    it('Fail-closed trả 503 AUTH_SERVICE_UNAVAILABLE khi auth-service tạm gián đoạn lúc tạo URL thanh toán', async () => {
      process.env.ENFORCE_LIVE_AUTH_VERIFY = 'true';
      const testToken = signTestJwt({ userId: 'unreachable_vnpay_user_2', role: 'CUSTOMER' });

      global.fetch = jest.fn().mockRejectedValue(new Error('network timeout'));

      const res = await request(app)
        .post('/api/v1/payments/create-vnpay-url')
        .set('Authorization', `Bearer ${testToken}`)
        .send({
          orderId: 'order_blocked_2',
          amount: 150000
        });

      expect(res.statusCode).toBe(503);
      expect(res.body.code).toBe('AUTH_SERVICE_UNAVAILABLE');
      expect(createVNPayUrl).not.toHaveBeenCalled();
    });
  });

  describe('Order Cancelled Payment Worker Sync', () => {
    it('Chuyển Payment sang REFUNDED khi order.cancelled đã hoàn VNPay thành FoodFast Xu', async () => {
      const { handleOrderCancelledPayment } = require('../src/workers/paymentEventWorker');
      Payment.findOneAndUpdate.mockResolvedValue({ orderId: 'ord_cancel_1', status: 'REFUNDED' });

      const result = await handleOrderCancelledPayment({
        orderId: 'ord_cancel_1',
        paymentStatus: 'REFUNDED',
        vnpayRefundedToCoins: true
      });

      expect(result).toEqual({ status: 'REFUNDED' });
      expect(Payment.findOneAndUpdate).toHaveBeenCalledWith(
        { orderId: 'ord_cancel_1', status: { $in: ['SUCCESS', 'REFUND_PENDING'] } },
        { $set: { status: 'REFUNDED' } },
        { new: true }
      );
    });
  });
});

