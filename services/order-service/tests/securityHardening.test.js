const request = require('supertest');
const crypto = require('crypto');

jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn(),
  connectRabbitMQ: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

let mockOrders = [];

jest.mock('../src/models/Order', () => {
  const MockOrder = jest.fn().mockImplementation(function (data) {
    Object.assign(this, {
      _id: `ord_sec_${mockOrders.length + 1}`,
      status: 'PENDING',
      createdAt: new Date(),
      ...data
    });
    this.save = jest.fn().mockImplementation(async () => {
      const idx = mockOrders.findIndex((o) => String(o._id) === String(this._id));
      if (idx >= 0) mockOrders[idx] = this;
      else mockOrders.push(this);
      return this;
    });
    return this;
  });

  MockOrder.findById = jest.fn().mockImplementation(async (id) => {
    return mockOrders.find((o) => String(o._id) === String(id)) || null;
  });

  MockOrder.find = jest.fn().mockImplementation(() => ({
    sort: () => ({
      skip: () => ({
        limit: async () => mockOrders
      })
    })
  }));

  MockOrder.updateMany = jest.fn().mockResolvedValue({ modifiedCount: 0 });
  return MockOrder;
});

const Order = require('../src/models/Order');
const app = require('../app');

function signToken(userId, role = 'CUSTOMER') {
  const secret = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ userId, role, exp: Math.floor(Date.now() / 1000) + 3600 })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${sig}`;
}

describe('Order Service - Step 1 Security Hardening Suite', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    mockOrders = [];
    process.env.INTERNAL_API_SECRET = 'internal_order_secret_999';
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('Chặn 401 khi gọi PUT /api/v1/orders/:id/status, PUT /:id/modify, GET /orders, POST /orders không có token', async () => {
    const putStatus = await request(app).put('/api/v1/orders/ord_1/status').send({ status: 'DELIVERED' });
    expect(putStatus.statusCode).toBe(401);

    const putModify = await request(app).put('/api/v1/orders/ord_1/modify').send({ reason: 'hack' });
    expect(putModify.statusCode).toBe(401);

    const getList = await request(app).get('/api/v1/orders');
    expect(getList.statusCode).toBe(401);

    const postOrder = await request(app).post('/api/v1/orders').send({
      restaurantId: 'rest_1',
      customerId: 'cust_1',
      items: [{ name: 'Phở', price: 50000, quantity: 1 }]
    });
    expect(postOrder.statusCode).toBe(401);
  });

  it('Chặn IDOR trên GET /api/v1/orders: tài khoản CUSTOMER không thể truyền ?customerId=victim để xem đơn người khác', async () => {
    const attackerToken = signToken('cust_attacker', 'CUSTOMER');

    const res = await request(app)
      .get('/api/v1/orders?customerId=cust_victim')
      .set('Authorization', `Bearer ${attackerToken}`);

    expect(res.statusCode).toBe(200);
    expect(Order.find).toHaveBeenCalledWith(expect.objectContaining({ customerId: 'cust_attacker' }));
  });

  it('Chống sửa giá món ăn & tổng tiền (Price Tampering): tự động tính lại theo giá gốc thực đơn từ restaurant-service', async () => {
    const custToken = signToken('cust_honest_id', 'CUSTOMER');

    global.fetch = jest.fn().mockImplementation(async (url) => {
      if (String(url).includes('/api/v1/restaurants/rest_pho_01')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            data: {
              _id: 'rest_pho_01',
              name: 'Phở Gia Truyền',
              menuItems: [{ _id: 'dish_pho_1', name: 'Phở Bò Đặc Biệt', price: 65000 }]
            }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    });

    const res = await request(app)
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${custToken}`)
      .send({
        restaurantId: 'rest_pho_01',
        customerId: 'spoofed_other_customer',
        items: [{ menuItemId: 'dish_pho_1', name: 'Phở Bò Đặc Biệt', price: 1, quantity: 2 }],
        shippingFee: 16000,
        totalPrice: 1
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.data.customerId).toBe('cust_honest_id');
    expect(res.body.data.items[0].price).toBe(65000);
    expect(res.body.data.originalTotal).toBe(130000);
    expect(res.body.data.totalPrice).toBe(146000);
  });
});
