const request = require('supertest');
const crypto = require('crypto');

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';

function signTestJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn(),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

jest.mock('../src/models/Order', () => ({
  findById: jest.fn(),
  find: jest.fn(),
  findOneAndUpdate: jest.fn().mockResolvedValue({ _id: 'ord_refund_ok', coinsRefunded: true })
}));

const { publishEvent, DEFAULT_EXCHANGE } = require('../src/rabbitmq');
const Order = require('../src/models/Order');
const app = require('../app');

describe('Order Status & Modify Authorization for Store Owners Only (HTTP Internal API)', () => {
  const storeId = '65f000111222333444555666';
  const ownerId = 'owner_user_1';
  const outsiderId = 'customer_user_3';

  const ownerToken = signTestJwt({ userId: ownerId, role: 'CUSTOMER' });
  const outsiderToken = signTestJwt({ userId: outsiderId, role: 'USER' });

  const originalFetch = global.fetch;
  let mockIsStoreOwner = false;

  beforeEach(() => {
    jest.clearAllMocks();
    mockIsStoreOwner = false;
    global.fetch = jest.fn(async (url) => {
      const urlStr = String(url);
      if (urlStr.includes('/api/v1/stores/internal/owner-check')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            isOwner: mockIsStoreOwner && urlStr.includes(`userId=${encodeURIComponent(ownerId)}`)
          })
        };
      }
      if (urlStr.includes('/api/v1/auth/coins/reward')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, coins: 5000 })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('Chủ quán (dù JWT mang role CUSTOMER/USER) cập nhật đơn sang PREPARING và FINDING_DRIVER thành công', async () => {
    const orderDoc = {
      _id: 'ord_test_1',
      restaurantId: storeId,
      customerId: 'buyer_99',
      status: 'PENDING',
      items: [{ name: 'Cơm Tấm', price: 50000, quantity: 1 }],
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(orderDoc);
    mockIsStoreOwner = true;

    const resPrep = await request(app)
      .put('/api/v1/orders/ord_test_1/status')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'PREPARING' });
    expect(resPrep.statusCode).toBe(200);
    expect(orderDoc.status).toBe('PREPARING');

    const resFindDriver = await request(app)
      .put('/api/v1/orders/ord_test_1/status')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'FINDING_DRIVER' });
    expect(resFindDriver.statusCode).toBe(200);
    expect(orderDoc.status).toBe('FINDING_DRIVER');
  });

  it('Tài khoản khác (không phải chủ quán) bị chặn 403 khi đổi trạng thái hoặc sửa món đơn hàng', async () => {
    const orderDoc = {
      _id: 'ord_test_2',
      restaurantId: storeId,
      customerId: 'buyer_99',
      status: 'PENDING',
      items: [{ name: 'Cơm Tấm', price: 50000, quantity: 1 }],
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(orderDoc);
    mockIsStoreOwner = false;

    const resStatus = await request(app)
      .put('/api/v1/orders/ord_test_2/status')
      .set('Authorization', `Bearer ${outsiderToken}`)
      .send({ status: 'PREPARING' });
    expect(resStatus.statusCode).toBe(403);

    const resModify = await request(app)
      .put('/api/v1/orders/ord_test_2/modify')
      .set('Authorization', `Bearer ${outsiderToken}`)
      .send({ items: [{ name: 'Cơm Tấm', price: 40000, quantity: 1 }], reason: 'Sửa lén' });
    expect(resModify.statusCode).toBe(403);
  });

  it('Chủ quán có thể sửa món đơn hàng khi hết món (PUT /orders/:id/modify)', async () => {
    const orderDoc = {
      _id: 'ord_test_3',
      restaurantId: storeId,
      customerId: 'buyer_99',
      status: 'PENDING',
      isModifiedByMerchant: false,
      coinDiscount: 0,
      voucherDiscount: 0,
      shippingFee: 15000,
      items: [
        { name: 'Cơm Tấm', price: 50000, quantity: 1 },
        { name: 'Trà Đá', price: 5000, quantity: 1 }
      ],
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(orderDoc);
    mockIsStoreOwner = true;

    const resModify = await request(app)
      .put('/api/v1/orders/ord_test_3/modify')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        items: [{ name: 'Cơm Tấm', price: 50000, quantity: 1 }],
        reason: 'Hết Trà Đá'
      });

    expect(resModify.statusCode).toBe(200);
    expect(orderDoc.isModifiedByMerchant).toBe(true);
    expect(orderDoc.totalPrice).toBe(65000);
  });

  it('Quán bấm Đã nấu xong (FINDING_DRIVER) phát sự kiện order.ready sang Delivery Service', async () => {
    const orderDoc = {
      _id: 'ord_ready_1',
      restaurantId: storeId,
      restaurantName: 'Quán Test',
      customerId: 'buyer_99',
      status: 'PREPARING',
      paymentMethod: 'COD',
      paymentStatus: 'COD',
      deliveryAddress: '123 Lê Lợi',
      items: [{ name: 'Cơm Tấm', price: 50000, quantity: 1 }],
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(orderDoc);
    mockIsStoreOwner = true;

    const res = await request(app)
      .put('/api/v1/orders/ord_ready_1/status')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'FINDING_DRIVER' });

    expect(res.statusCode).toBe(200);
    expect(publishEvent).toHaveBeenCalledWith(
      DEFAULT_EXCHANGE,
      'order.ready',
      expect.objectContaining({
        orderId: 'ord_ready_1',
        restaurantId: storeId,
        deliveryAddress: '123 Lê Lợi'
      })
    );
  });

  it('Khách hàng hủy đơn khi PENDING được hoàn Xu + quy đổi tiền VNPay đã thanh toán sang Xu qua auth-service và phát order.cancelled; bị chặn 400 nếu quán đã PREPARING', async () => {
    const pendingOrder = {
      _id: 'ord_cancel_cust_1',
      restaurantId: storeId,
      customerId: outsiderId,
      status: 'PENDING',
      paymentMethod: 'VNPAY',
      paymentStatus: 'PAID',
      coinDiscount: 2000,
      totalPrice: 48000,
      coinsRefunded: false,
      vnpayRefundedToCoins: false,
      items: [{ name: 'Bún Bò', price: 50000, quantity: 1 }],
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(pendingOrder);
    mockIsStoreOwner = false;

    const okRes = await request(app)
      .put('/api/v1/orders/ord_cancel_cust_1/status')
      .set('Authorization', `Bearer ${outsiderToken}`)
      .send({ status: 'CANCELLED', cancelReason: 'Đặt nhầm món' });

    expect(okRes.statusCode).toBe(200);
    expect(pendingOrder.status).toBe('CANCELLED');
    expect(pendingOrder.cancelledBy).toBe('CUSTOMER');
    expect(pendingOrder.paymentStatus).toBe('REFUNDED');
    expect(pendingOrder.coinsRefunded).toBe(true);
    expect(pendingOrder.vnpayRefundedToCoins).toBe(true);
    expect(pendingOrder.vnpayRefundCoinsAmount).toBe(48000);
    expect(okRes.body.refundedCoinsTotal).toBe(50000);

    const coinRewardCalls = global.fetch.mock.calls.filter(([u]) =>
      String(u).includes('/api/v1/auth/coins/reward')
    );
    expect(coinRewardCalls).toHaveLength(2);
    expect(JSON.parse(coinRewardCalls[0][1].body)).toEqual(
      expect.objectContaining({ userId: outsiderId, amount: 2000, reason: 'ORDER_CANCEL_REFUND' })
    );
    expect(JSON.parse(coinRewardCalls[1][1].body)).toEqual(
      expect.objectContaining({ userId: outsiderId, amount: 48000, reason: 'VNPAY_CANCEL_TO_COINS' })
    );

    expect(publishEvent).toHaveBeenCalledWith(
      DEFAULT_EXCHANGE,
      'order.cancelled',
      expect.objectContaining({
        orderId: 'ord_cancel_cust_1',
        cancelledBy: 'CUSTOMER',
        paymentStatus: 'REFUNDED',
        vnpayRefundedToCoins: true,
        vnpayRefundCoinsAmount: 48000
      })
    );

    const preparingOrder = {
      _id: 'ord_cancel_cust_2',
      restaurantId: storeId,
      customerId: outsiderId,
      status: 'PREPARING',
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(preparingOrder);
    const blockedRes = await request(app)
      .put('/api/v1/orders/ord_cancel_cust_2/status')
      .set('Authorization', `Bearer ${outsiderToken}`)
      .send({ status: 'CANCELLED' });

    expect(blockedRes.statusCode).toBe(400);
  });

  it('Chủ quán từ chối đơn PENDING/PREPARING thành công, nhưng bị chặn 400 nếu tài xế đang DELIVERING', async () => {
    const newOrder = {
      _id: 'ord_cancel_merch_1',
      restaurantId: storeId,
      customerId: 'buyer_99',
      status: 'PENDING',
      paymentMethod: 'COD',
      paymentStatus: 'COD',
      coinDiscount: 0,
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(newOrder);
    mockIsStoreOwner = true;

    const resMerchantCancel = await request(app)
      .put('/api/v1/orders/ord_cancel_merch_1/status')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'CANCELLED', cancelReason: 'Quán hết nguyên liệu' });

    expect(resMerchantCancel.statusCode).toBe(200);
    expect(newOrder.status).toBe('CANCELLED');
    expect(newOrder.cancelledBy).toBe('MERCHANT');
    expect(newOrder.cancelReason).toBe('Quán hết nguyên liệu');

    const deliveringOrder = {
      _id: 'ord_cancel_merch_2',
      restaurantId: storeId,
      customerId: 'buyer_99',
      status: 'DELIVERING',
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(deliveringOrder);
    const blockedMerchant = await request(app)
      .put('/api/v1/orders/ord_cancel_merch_2/status')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'CANCELLED' });

    expect(blockedMerchant.statusCode).toBe(400);
  });

  it('Chủ quán hủy đơn VNPay đã PAID quy đổi 100% thành Xu; giữ REFUND_PENDING nếu auth-service lỗi mạng', async () => {
    const vnpayOrder = {
      _id: 'ord_cancel_merch_vnpay_1',
      restaurantId: storeId,
      customerId: 'buyer_vnpay_1',
      status: 'PREPARING',
      paymentMethod: 'VNPAY',
      paymentStatus: 'PAID',
      coinDiscount: 0,
      totalPrice: 66000,
      vnpayRefundedToCoins: false,
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(vnpayOrder);
    mockIsStoreOwner = true;

    const okRes = await request(app)
      .put('/api/v1/orders/ord_cancel_merch_vnpay_1/status')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'CANCELLED', cancelReason: 'Hết món đặc biệt' });

    expect(okRes.statusCode).toBe(200);
    expect(vnpayOrder.paymentStatus).toBe('REFUNDED');
    expect(vnpayOrder.vnpayRefundedToCoins).toBe(true);
    expect(vnpayOrder.vnpayRefundCoinsAmount).toBe(66000);
    expect(okRes.body.refundedCoinsTotal).toBe(66000);

    // Fail-safe khi auth-service trả lỗi: không đánh dấu REFUNDED ảo mà giữ REFUND_PENDING
    const failedAuthOrder = {
      _id: 'ord_cancel_vnpay_fail_1',
      restaurantId: storeId,
      customerId: 'buyer_vnpay_2',
      status: 'PENDING',
      paymentMethod: 'VNPAY',
      paymentStatus: 'PAID',
      coinDiscount: 0,
      totalPrice: 75000,
      vnpayRefundedToCoins: false,
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(failedAuthOrder);
    global.fetch = jest.fn(async (url) => {
      if (String(url).includes('/api/v1/stores/internal/owner-check')) {
        return { ok: true, status: 200, json: async () => ({ success: true, isOwner: true }) };
      }
      return { ok: false, status: 500, json: async () => ({ success: false }) };
    });

    const failRes = await request(app)
      .put('/api/v1/orders/ord_cancel_vnpay_fail_1/status')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'CANCELLED', cancelReason: 'Sự cố bếp' });

    expect(failRes.statusCode).toBe(200);
    expect(failedAuthOrder.paymentStatus).toBe('REFUND_PENDING');
    expect(failedAuthOrder.vnpayRefundedToCoins).toBe(false);
    expect(failedAuthOrder.vnpayRefundCoinsAmount).toBe(0);
  });
});
