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

const { deleteCache } = require('../src/config/redis');
const Restaurant = require('../src/models/Restaurant');
const Voucher = require('../src/models/Voucher');
const app = require('../app');

function makeMockStore() {
  const menuItems = [
    { _id: 'item_1', name: 'Phở Bò', price: 55000, isAvailable: true }
  ];
  menuItems.id = (id) => menuItems.find((m) => String(m._id) === String(id));
  menuItems.pull = jest.fn();

  return {
    _id: 'store_staff_test',
    ownerId: 'owner_user_1',
    name: 'Quán Phở Test Staff',
    status: 'ACTIVE',
    merchantType: 'HOUSEHOLD',
    commissionRate: 0.25,
    categories: [{ id: 'cat_main', name: 'Món chính', order: 1 }],
    menuItems,
    notifications: [],
    wallet: { availableBalance: 500000, pendingBalance: 0 },
    walletTransactions: [],
    payouts: [],
    staff: [
      {
        id: 'staff_rec_mgr',
        userId: 'manager_user_2',
        name: 'Quản Lý Minh',
        phone: '0911111111',
        role: 'MANAGER',
        status: 'ACTIVE'
      },
      {
        id: 'staff_rec_chef',
        userId: 'chef_user_3',
        name: 'Đầu Bếp Hùng',
        phone: '0922222222',
        role: 'CHEF',
        status: 'ACTIVE'
      },
      {
        id: 'staff_rec_pending',
        userId: 'pending_user_4',
        name: 'Nhân Viên Lan',
        phone: '0933333333',
        role: 'STAFF',
        status: 'PENDING'
      }
    ],
    save: jest.fn().mockResolvedValue(true)
  };
}

describe('Store Staff Role-Based Access & Cache Invalidation', () => {
  const ownerToken = jwt.sign({ userId: 'owner_user_1', role: 'CUSTOMER', email: 'owner@foodfast.vn' }, JWT_SECRET);
  const managerToken = jwt.sign({ userId: 'manager_user_2', role: 'CUSTOMER', email: 'mgr@foodfast.vn' }, JWT_SECRET);
  const chefToken = jwt.sign({ userId: 'chef_user_3', role: 'USER', email: 'chef@foodfast.vn' }, JWT_SECRET);
  const pendingToken = jwt.sign({ userId: 'pending_user_4', role: 'CUSTOMER', email: 'pending@foodfast.vn' }, JWT_SECRET);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('CHEF (nhân viên ACTIVE) có thể bật/tắt hết món và xem voucher quán, nhưng bị chặn 403 khi thêm món hoặc xóa nhân viên', async () => {
    const store = makeMockStore();
    Restaurant.findOne.mockResolvedValue(store);
    Voucher.find.mockReturnValue({ sort: jest.fn().mockResolvedValue([]) });

    const toggleRes = await request(app)
      .put('/api/v1/stores/my-store/menu/item_1/toggle-availability')
      .set('Authorization', `Bearer ${chefToken}`);
    expect(toggleRes.statusCode).toBe(200);
    expect(toggleRes.body.isAvailable).toBe(false);

    const voucherListRes = await request(app)
      .get('/api/v1/stores/my-store/vouchers')
      .set('Authorization', `Bearer ${chefToken}`);
    expect(voucherListRes.statusCode).toBe(200);
    expect(voucherListRes.body.success).toBe(true);

    const addMenuRes = await request(app)
      .post('/api/v1/stores/my-store/menu')
      .set('Authorization', `Bearer ${chefToken}`)
      .send({ name: 'Món Trái Phép', price: 30000 });
    expect(addMenuRes.statusCode).toBe(403);

    const delStaffRes = await request(app)
      .delete('/api/v1/stores/my-store/staff/staff_rec_mgr')
      .set('Authorization', `Bearer ${chefToken}`);
    expect(delStaffRes.statusCode).toBe(403);
  });

  it('MANAGER có thể thêm món, tạo voucher quán, nhưng bị chặn 403 khi truy cập Ví đối tác (OWNER only)', async () => {
    const store = makeMockStore();
    Restaurant.findOne.mockResolvedValue(store);
    Voucher.findOne.mockResolvedValue(null);
    Voucher.create.mockResolvedValue({
      _id: 'v_store_1',
      code: 'QUANMGR10',
      store_id: store._id,
      issuer_type: 'STORE',
      is_active: true
    });

    const addMenuRes = await request(app)
      .post('/api/v1/stores/my-store/menu')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ name: 'Bún Bò Huế', price: 60000 });
    expect(addMenuRes.statusCode).toBe(201);
    expect(store.save).toHaveBeenCalled();

    const createVoucherRes = await request(app)
      .post('/api/v1/stores/my-store/vouchers')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({
        code: 'QUANMGR10',
        title: 'Giảm 10k',
        discount_type: 'FIXED_AMOUNT',
        discount_value: 10000
      });
    expect(createVoucherRes.statusCode).toBe(201);

    const walletRes = await request(app)
      .post('/api/v1/stores/my-store/wallet')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ action: 'withdraw', amount: 100000, pin: '123456' });
    expect(walletRes.statusCode).toBe(403);
  });

  it('Đồng ý lời mời nhân viên (ACCEPT) và xóa nhân viên đều xóa Redis cache store_status:<userId>', async () => {
    const store = makeMockStore();
    Restaurant.findById.mockResolvedValue(store);
    Restaurant.findOne.mockResolvedValue(store);

    const acceptRes = await request(app)
      .post('/api/v1/stores/staff/respond-invitation')
      .set('Authorization', `Bearer ${pendingToken}`)
      .send({
        storeId: 'store_staff_test',
        staffId: 'staff_rec_pending',
        action: 'ACCEPT'
      });

    expect(acceptRes.statusCode).toBe(200);
    expect(deleteCache).toHaveBeenCalledWith('store_status:pending_user_4');

    const delRes = await request(app)
      .delete('/api/v1/stores/my-store/staff/staff_rec_chef')
      .set('Authorization', `Bearer ${ownerToken}`);

    expect(delRes.statusCode).toBe(200);
    expect(deleteCache).toHaveBeenCalledWith('store_status:chef_user_3');
  });
});
