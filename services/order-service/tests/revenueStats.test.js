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

jest.mock('../src/models/Order', () => {
  const MockOrder = jest.fn();
  MockOrder.find = jest.fn();
  MockOrder.findById = jest.fn();
  return MockOrder;
});

const Order = require('../src/models/Order');
const app = require('../app');

describe('Merchant Revenue Statistics (Day / Month / Year & Date Range)', () => {
  const originalFetch = global.fetch;
  const ownerToken = signTestJwt({ userId: 'owner_rev_1', role: 'USER' });
  const strangerToken = signTestJwt({ userId: 'stranger_rev_9', role: 'CUSTOMER' });
  const adminToken = signTestJwt({ userId: 'admin_rev_1', role: 'ADMIN' });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  const setupStoreInternalFetch = ({ isOwner = true } = {}) => {
    global.fetch = jest.fn(async (url) => {
      if (String(url).includes('/api/v1/stores/internal/owner-check')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, isOwner })
        };
      }
      if (String(url).includes('/api/v1/stores/internal/rest_rev_1')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { _id: 'rest_rev_1', commissionRate: 0.25, merchantType: 'HOUSEHOLD' }
          })
        };
      }
      return { ok: false, status: 404, json: async () => ({ success: false }) };
    });
  };

  it('Chặn tài khoản không phải chủ quán xem doanh thu (403)', async () => {
    setupStoreInternalFetch({ isOwner: false });

    const res = await request(app)
      .get('/api/v1/orders/restaurant/rest_rev_1/revenue-stats')
      .set('Authorization', `Bearer ${strangerToken}`);

    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
  });

  it('Thống kê đúng doanh thu theo Ngày trong khoảng lịch đã chọn, loại đơn hủy & VNPay chưa thanh toán', async () => {
    setupStoreInternalFetch({ isOwner: true });

    const sampleOrders = [
      // Ngày 2026-12-01 (giờ VN): Giá gốc 100k, Voucher Quán 20k -> taxable 80k -> CK 20k (25%) - Thuế 1.2k (1.5%) = 58.800đ
      {
        _id: 'ord_day_1',
        restaurantId: 'rest_rev_1',
        status: 'DELIVERED',
        originalTotal: 100000,
        voucherIssuerType: 'STORE',
        storeVoucherDiscount: 20000,
        createdAt: new Date('2026-12-01T08:00:00+07:00')
      },
      // Ngày 2026-12-02 (giờ VN): Giá gốc 200k, không voucher -> CK 50k - Thuế 3k = 147.000đ
      {
        _id: 'ord_day_2',
        restaurantId: 'rest_rev_1',
        status: 'COMPLETED',
        originalTotal: 200000,
        createdAt: new Date('2026-12-02T14:00:00+07:00')
      },
      // Ngày 2026-12-02 nhưng đã CANCELLED -> không cộng doanh thu, đếm vào cancelledCount
      {
        _id: 'ord_day_cancel',
        restaurantId: 'rest_rev_1',
        status: 'CANCELLED',
        originalTotal: 300000,
        createdAt: new Date('2026-12-02T16:00:00+07:00')
      },
      // Ngày 2026-11-15 (ngoài khoảng lịch 01/12..03/12 nhưng cùng năm 2026)
      {
        _id: 'ord_nov_1',
        restaurantId: 'rest_rev_1',
        status: 'DELIVERED',
        originalTotal: 100000,
        createdAt: new Date('2026-11-15T10:00:00+07:00')
      }
    ];

    Order.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue(sampleOrders)
    });

    const res = await request(app)
      .get('/api/v1/orders/restaurant/rest_rev_1/revenue-stats')
      .query({ groupBy: 'day', startDate: '2026-12-01', endDate: '2026-12-03' })
      .set('Authorization', `Bearer ${ownerToken}`);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    const { periods, series } = res.body.data;

    expect(periods.selectedRange.orderCount).toBe(2);
    expect(periods.selectedRange.cancelledCount).toBe(1);
    expect(periods.selectedRange.grossRevenue).toBe(300000);
    expect(periods.selectedRange.storeVoucherDiscount).toBe(20000);
    expect(periods.selectedRange.platformCommission).toBe(70000);
    expect(periods.selectedRange.withholdingTax).toBe(4200);
    expect(periods.selectedRange.netRevenue).toBe(205800);

    // Chuỗi 3 ngày liên tục: 2026-12-01, 2026-12-02, 2026-12-03
    expect(series).toHaveLength(3);
    expect(series[0]).toEqual(
      expect.objectContaining({
        key: '2026-12-01',
        label: '01/12/2026',
        orderCount: 1,
        netRevenue: 58800
      })
    );
    expect(series[1]).toEqual(
      expect.objectContaining({
        key: '2026-12-02',
        label: '02/12/2026',
        orderCount: 1,
        cancelledCount: 1,
        netRevenue: 147000
      })
    );
    expect(series[2]).toEqual(
      expect.objectContaining({
        key: '2026-12-03',
        orderCount: 0,
        netRevenue: 0
      })
    );
  });

  it('Gom nhóm chính xác theo Tháng và theo Năm khi chọn lịch dài ngày', async () => {
    setupStoreInternalFetch({ isOwner: true });

    const sampleOrders = [
      {
        _id: 'ord_2025',
        restaurantId: 'rest_rev_1',
        status: 'DELIVERED',
        originalTotal: 100000,
        createdAt: new Date('2025-12-20T12:00:00+07:00')
      },
      {
        _id: 'ord_2026_11',
        restaurantId: 'rest_rev_1',
        status: 'DELIVERED',
        originalTotal: 200000,
        createdAt: new Date('2026-11-10T12:00:00+07:00')
      },
      {
        _id: 'ord_2026_12',
        restaurantId: 'rest_rev_1',
        status: 'DELIVERED',
        originalTotal: 100000,
        createdAt: new Date('2026-12-05T12:00:00+07:00')
      }
    ];

    Order.find.mockReturnValue({
      lean: jest.fn().mockResolvedValue(sampleOrders)
    });

    const monthRes = await request(app)
      .get('/api/v1/orders/restaurant/rest_rev_1/revenue-stats')
      .query({ groupBy: 'month', startDate: '2026-11-01', endDate: '2026-12-31' })
      .set('Authorization', `Bearer ${ownerToken}`);

    expect(monthRes.statusCode).toBe(200);
    expect(monthRes.body.data.series).toHaveLength(2);
    expect(monthRes.body.data.series[0]).toEqual(
      expect.objectContaining({ key: '2026-11', orderCount: 1, grossRevenue: 200000 })
    );
    expect(monthRes.body.data.series[1]).toEqual(
      expect.objectContaining({ key: '2026-12', orderCount: 1, grossRevenue: 100000 })
    );

    const yearRes = await request(app)
      .get('/api/v1/orders/restaurant/rest_rev_1/revenue-stats')
      .query({ groupBy: 'year', startDate: '2025-01-01', endDate: '2026-12-31' })
      .set('Authorization', `Bearer ${adminToken}`);

    expect(yearRes.statusCode).toBe(200);
    expect(yearRes.body.data.series).toHaveLength(2);
    expect(yearRes.body.data.series[0]).toEqual(
      expect.objectContaining({ key: '2025', orderCount: 1, grossRevenue: 100000 })
    );
    expect(yearRes.body.data.series[1]).toEqual(
      expect.objectContaining({ key: '2026', orderCount: 2, grossRevenue: 300000 })
    );
  });
});
