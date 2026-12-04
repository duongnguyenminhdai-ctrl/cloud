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
  find: jest.fn()
}));

const Order = require('../src/models/Order');
const app = require('../app');

describe('Order Status & Modify Authorization for Owners & Active Staff', () => {
  const storeId = '65f000111222333444555666';
  const ownerId = 'owner_user_1';
  const staffId = 'staff_user_2';
  const outsiderId = 'customer_user_3';

  const ownerToken = signTestJwt({ userId: ownerId, role: 'CUSTOMER' });
  const staffToken = signTestJwt({ userId: staffId, role: 'USER' });
  const outsiderToken = signTestJwt({ userId: outsiderId, role: 'CUSTOMER' });

  const mockRestaurantFindOne = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mongoose.connection.readyState = 1;
    mongoose.connection.useDb = jest.fn().mockReturnValue({
      collection: jest.fn().mockReturnValue({
        findOne: mockRestaurantFindOne
      })
    });
  });

  afterAll(() => {
    mongoose.connection.readyState = 0;
  });

  it('Chủ quán và nhân viên ACTIVE (dù JWT mang role CUSTOMER/USER) vẫn cập nhật đơn sang PREPARING và FINDING_DRIVER thành công', async () => {
    const orderDoc = {
      _id: 'ord_test_1',
      restaurantId: storeId,
      customerId: 'buyer_99',
      status: 'PENDING',
      items: [{ name: 'Cơm Tấm', price: 50000, quantity: 1 }],
      save: jest.fn().mockResolvedValue(true)
    };
    Order.findById.mockResolvedValue(orderDoc);
    mockRestaurantFindOne.mockResolvedValue({ _id: storeId, ownerId, staff: [{ userId: staffId, status: 'ACTIVE' }] });

    const resPrep = await request(app)
      .put('/api/v1/orders/ord_test_1/status')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ status: 'PREPARING' });
    expect(resPrep.statusCode).toBe(200);
    expect(orderDoc.status).toBe('PREPARING');

    const resFindDriver = await request(app)
      .put('/api/v1/orders/ord_test_1/status')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({ status: 'FINDING_DRIVER' });
    expect(resFindDriver.statusCode).toBe(200);
    expect(orderDoc.status).toBe('FINDING_DRIVER');
  });

  it('Khách lạ (không phải chủ quán/nhân viên) bị chặn 403 khi đổi trạng thái hoặc sửa món đơn hàng', async () => {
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

  it('Nhân viên ACTIVE của quán có thể sửa món đơn hàng khi hết món (PUT /orders/:id/modify)', async () => {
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
    mockRestaurantFindOne.mockResolvedValue({ _id: storeId, staff: [{ userId: staffId, status: 'ACTIVE' }] });

    const resModify = await request(app)
      .put('/api/v1/orders/ord_test_3/modify')
      .set('Authorization', `Bearer ${staffToken}`)
      .send({
        items: [{ name: 'Cơm Tấm', price: 50000, quantity: 1 }],
        reason: 'Hết Trà Đá'
      });

    expect(resModify.statusCode).toBe(200);
    expect(orderDoc.isModifiedByMerchant).toBe(true);
    expect(orderDoc.totalPrice).toBe(65000);
  });
});
