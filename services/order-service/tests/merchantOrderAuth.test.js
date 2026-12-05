const request = require('supertest');
const mongoose = require('mongoose');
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

describe('Order Status & Modify Authorization for Store Owners Only', () => {
  const storeId = '65f000111222333444555666';
  const ownerId = 'owner_user_1';
  const outsiderId = 'customer_user_3';

  const ownerToken = signTestJwt({ userId: ownerId, role: 'CUSTOMER' });
  const outsiderToken = signTestJwt({ userId: outsiderId, role: 'USER' });

  const mockRestaurantFindOne = jest.fn();
  const mockUserFindOneAndUpdate = jest.fn().mockResolvedValue({ value: { coins: 5000 } });

  beforeEach(() => {
    jest.clearAllMocks();
    mongoose.connection.readyState = 1;
    mongoose.connection.useDb = jest.fn().mockReturnValue({
      collection: jest.fn((name) => {
        if (name === 'users') {
          return { findOneAndUpdate: mockUserFindOneAndUpdate };
        }
        return { findOne: mockRestaurantFindOne };
      })
    });
  });

  afterAll(() => {
    mongoose.connection.readyState = 0;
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
    mockRestaurantFindOne.mockImplementation((query) => {
      const andList = query?.$and || [];
      const hasOwnerMatch = andList.some((c) => c && c.ownerId === ownerId);
      return Promise.resolve(hasOwnerMatch ? { _id: storeId, ownerId } : null);
    });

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
    mockRestaurantFindOne.mockResolvedValue(null);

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
    mockRestaurantFindOne.mockResolvedValue({ _id: storeId, ownerId });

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
    mockRestaurantFindOne.mockResolvedValue({ _id: storeId, ownerId });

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

  it('Khách hàng hủy đơn khi PENDING được hoàn Xu và phát order.cancelled; bị chặn 400 nếu quán đã PREPARING', async () => {
    const pendingOrder = {
      _id: 'ord_cancel_cust_1',
      restaurantId: storeId,
      customerId: outsiderId,
      status: 'PENDING',
      paymentMethod: 'VNPAY',
      paymentStatus: 'PAID',
      coinDiscount: 2000,
      coinsRefunded: false,
      items: [{ name: 'Bún Bò', price: 50000, quantity: 1 }],
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(pendingOrder);
    mockRestaurantFindOne.mockResolvedValue(null);

    const okRes = await request(app)
      .put('/api/v1/orders/ord_cancel_cust_1/status')
      .set('Authorization', `Bearer ${outsiderToken}`)
      .send({ status: 'CANCELLED', cancelReason: 'Đặt nhầm món' });

    expect(okRes.statusCode).toBe(200);
    expect(pendingOrder.status).toBe('CANCELLED');
    expect(pendingOrder.cancelledBy).toBe('CUSTOMER');
    expect(pendingOrder.paymentStatus).toBe('REFUND_PENDING');
    expect(pendingOrder.coinsRefunded).toBe(true);
    expect(mockUserFindOneAndUpdate).toHaveBeenCalledWith(
      expect.any(Object),
      { $inc: { coins: 2000 } },
      expect.any(Object)
    );
    expect(publishEvent).toHaveBeenCalledWith(
      DEFAULT_EXCHANGE,
      'order.cancelled',
      expect.objectContaining({ orderId: 'ord_cancel_cust_1', cancelledBy: 'CUSTOMER' })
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
    mockRestaurantFindOne.mockResolvedValue({ _id: storeId, ownerId });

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
});
