const request = require('supertest');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../src/middlewares/authMiddleware');

jest.mock('../src/config/redis', () => ({
  client: { isOpen: false },
  getCache: jest.fn(),
  setCache: jest.fn(),
  deleteCache: jest.fn().mockResolvedValue(true),
  invalidateRestaurantCache: jest.fn().mockResolvedValue(true),
  decrQuota: jest.fn(),
  incrQuota: jest.fn(),
  setQuota: jest.fn(),
  TTL: 3600
}));

jest.mock('../src/models/Restaurant');
jest.mock('../src/models/Voucher');
jest.mock('../src/models/Review');
jest.mock('../src/models/CustomerNotification', () => ({
  create: jest.fn().mockResolvedValue({}),
  updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 })
}));
jest.mock('../src/rabbitmq', () => ({
  connectRabbitMQ: jest.fn().mockResolvedValue({}),
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn().mockResolvedValue({})
}));

const Restaurant = require('../src/models/Restaurant');
const Voucher = require('../src/models/Voucher');
const app = require('../app');

function makeOwnerStore() {
  const menuItems = [
    { _id: 'item_1', name: 'Phở Bò', price: 55000, isAvailable: true }
  ];
  menuItems.id = (id) => menuItems.find((m) => String(m._id) === String(id));
  menuItems.pull = jest.fn();

  return {
    _id: 'store_owner_only_test',
    ownerId: 'owner_user_1',
    name: 'Quán Phở Chủ Quán',
    status: 'ACTIVE',
    merchantType: 'HOUSEHOLD',
    commissionRate: 0.25,
    categories: [{ id: 'cat_main', name: 'Món chính', order: 1 }],
    menuItems,
    notifications: [],
    wallet: { availableBalance: 500000, pendingBalance: 0, walletPinHash: '' },
    walletTransactions: [],
    payouts: [],
    save: jest.fn().mockResolvedValue(true)
  };
}

describe('Owner-Only Store Management (Staff Feature Removed)', () => {
  const ownerToken = jwt.sign({ userId: 'owner_user_1', role: 'CUSTOMER', email: 'owner@foodfast.vn' }, JWT_SECRET);
  const nonOwnerToken = jwt.sign({ userId: 'other_user_2', role: 'CUSTOMER', email: 'other@foodfast.vn' }, JWT_SECRET);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('Chủ quán (OWNER) có toàn quyền thêm món, bật/tắt hết món và tạo voucher quán', async () => {
    const store = makeOwnerStore();
    Restaurant.findOne.mockImplementation((query) =>
      Promise.resolve(query && query.ownerId === 'owner_user_1' ? store : null)
    );
    Voucher.findOne.mockResolvedValue(null);
    Voucher.create.mockResolvedValue({
      _id: 'v_store_1',
      code: 'QUANOWNER10',
      store_id: store._id,
      issuer_type: 'STORE',
      is_active: true
    });

    const toggleRes = await request(app)
      .put('/api/v1/stores/my-store/menu/item_1/toggle-availability')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(toggleRes.statusCode).toBe(200);
    expect(toggleRes.body.isAvailable).toBe(false);

    const addMenuRes = await request(app)
      .post('/api/v1/stores/my-store/menu')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Bún Bò Huế', price: 60000 });
    expect(addMenuRes.statusCode).toBe(201);

    const createVoucherRes = await request(app)
      .post('/api/v1/stores/my-store/vouchers')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        code: 'QUANOWNER10',
        title: 'Giảm 10k',
        discount_type: 'FIXED_AMOUNT',
        discount_value: 10000
      });
    expect(createVoucherRes.statusCode).toBe(201);
  });

  it('Tài khoản khác không phải Chủ quán bị từ chối 404 khi truy cập /my-store và thao tác quản lý', async () => {
    const store = makeOwnerStore();
    Restaurant.findOne.mockImplementation((query) =>
      Promise.resolve(query && query.ownerId === 'owner_user_1' ? store : null)
    );

    const myStoreRes = await request(app)
      .get('/api/v1/stores/my-store')
      .set('Authorization', `Bearer ${nonOwnerToken}`);
    expect(myStoreRes.statusCode).toBe(404);

    const addMenuRes = await request(app)
      .post('/api/v1/stores/my-store/menu')
      .set('Authorization', `Bearer ${nonOwnerToken}`)
      .send({ name: 'Món Trái Phép', price: 30000 });
    expect(addMenuRes.statusCode).toBe(404);
  });

  it('Các endpoint quản lý nhân viên đã được gỡ bỏ hoàn toàn', async () => {
    const lookupRes = await request(app)
      .get('/api/v1/stores/my-store/staff/lookup?phone=0969535231')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(lookupRes.statusCode).toBe(404);

    const inviteRes = await request(app)
      .post('/api/v1/stores/my-store/staff/invite')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ phone: '0969535231', role: 'STAFF' });
    expect(inviteRes.statusCode).toBe(404);
  });
});
