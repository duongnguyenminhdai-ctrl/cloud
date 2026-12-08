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
const { deleteCache, invalidateRestaurantCache } = require('../src/config/redis');
const app = require('../app');

function makeStore(overrides = {}) {
  const store = {
    _id: 'store_edit_test_1',
    ownerId: 'owner_edit_1',
    name: 'Quán Cơm Tấm Cũ - Q1',
    brandName: 'Quán Cơm Tấm Cũ',
    specialtyDish: 'Cơm tấm',
    areaStreet: 'Quận 1',
    description: '',
    status: 'ACTIVE',
    phone: '0901234567',
    repPhone: '0901234567',
    repAltPhone: '',
    repEmail: 'owner@foodfast.vn',
    phoneVerified: true,
    address: '12 Nguyễn Huệ, Quận 1, TP. Hồ Chí Minh',
    streetAddress: '12 Nguyễn Huệ',
    ward: 'Phường Bến Nghé',
    district: 'Quận 1',
    city: 'TP. Hồ Chí Minh',
    city_code: 'hcm',
    city_name: 'TP. Hồ Chí Minh',
    address_detail: '12 Nguyễn Huệ',
    latitude: 10.7769,
    longitude: 106.7009,
    premisesType: 'STOREFRONT',
    pickupNote: '',
    parkingFee: 'Miễn phí',
    prep_time: 15,
    delivery_time_buffer: 10,
    min_order_value: 20000,
    cuisineTypes: ['Món Việt', 'Cơm tấm'],
    serviceTypes: ['Quán ăn'],
    featuredDishes: ['Sườn bì chả'],
    merchantType: 'HOUSEHOLD',
    commissionRate: 0.25,
    profileChangeLogs: [],
    notifications: [],
    wallet: { availableBalance: 250000, pendingBalance: 0, walletPinHash: '' },
    ...overrides
  };
  store.save = jest.fn().mockResolvedValue(store);
  store.toObject = () => ({ ...store });
  return store;
}

describe('Merchant Store Profile, Location, Premises & Phone Re-Verification (PUT /api/v1/stores/my-store)', () => {
  const ownerToken = jwt.sign({ userId: 'owner_edit_1', role: 'CUSTOMER', email: 'owner@foodfast.vn' }, JWT_SECRET);
  const originalRequirePhoneEnv = process.env.REQUIRE_PHONE_VERIFICATION;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.REQUIRE_PHONE_VERIFICATION = 'true';
  });

  afterAll(() => {
    process.env.REQUIRE_PHONE_VERIFICATION = originalRequirePhoneEnv;
  });

  it('Cập nhật thành công tên quán, vị trí (TP mới + tọa độ), mặt bằng kinh doanh, thời gian giao dự kiến & đơn tối thiểu mà không cần xác thực lại nếu giữ nguyên SĐT', async () => {
    const store = makeStore();
    Restaurant.findOne.mockResolvedValue(store);

    const res = await request(app)
      .put('/api/v1/stores/my-store')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Cơm Tấm Thủ Đức Mới',
        brandName: 'Cơm Tấm Thủ Đức Mới',
        specialtyDish: 'Sườn Nướng Mật Ong',
        areaStreet: 'Võ Văn Ngân',
        description: 'Nướng than hoa trực tiếp, đóng hộp giấy giữ nhiệt sạch sẽ.',
        phone: '0901234567',
        city_code: 'binhduong',
        city: 'Bình Dương',
        city_name: 'Bình Dương',
        district: 'TP. Dĩ An',
        ward: 'Phường Đông Hòa',
        streetAddress: '88 Đường GS1',
        address: '88 Đường GS1, Phường Đông Hòa, TP. Dĩ An, Bình Dương',
        latitude: 10.8925,
        longitude: 106.7842,
        premisesType: 'ALLEY',
        pickupNote: 'Quán đầu hẻm 88, shipper dừng trước cổng màu cam.',
        parkingFee: 'Miễn phí',
        prep_time: 22,
        delivery_time_buffer: 15,
        min_order_value: 0,
        cuisineTypes: ['Cơm tấm', 'Đồ ăn'],
        serviceTypes: ['Cơm văn phòng', 'Giao hàng tiêu chuẩn'],
        featuredDishes: ['Sườn nướng mật ong', 'Trứng ốp la']
      });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(store.name).toBe('Cơm Tấm Thủ Đức Mới');
    expect(store.city_code).toBe('binhduong');
    expect(store.latitude).toBe(10.8925);
    expect(store.longitude).toBe(106.7842);
    expect(store.premisesType).toBe('ALLEY');
    expect(store.pickupNote).toContain('hẻm 88');
    expect(store.prep_time).toBe(22);
    expect(store.delivery_time_buffer).toBe(15);
    expect(store.min_order_value).toBe(0);
    expect(store.profileChangeLogs.length).toBe(1);
    expect(invalidateRestaurantCache).toHaveBeenCalledWith('store_edit_test_1');
    expect(deleteCache).toHaveBeenCalledWith('store_status:owner_edit_1');
    expect(deleteCache).toHaveBeenCalledWith('restaurants:city:hcm', 'restaurants:city:binhduong');
  });

  it('Chặn đổi sang số điện thoại mới nếu chưa gửi kèm storePhoneProofToken xác thực lại OTP', async () => {
    const store = makeStore();
    Restaurant.findOne.mockImplementation(async (query) => {
      if (query?.ownerId === 'owner_edit_1') return store;
      return null;
    });

    const res = await request(app)
      .put('/api/v1/stores/my-store')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        phone: '0987654321'
      });

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/xác thực lại OTP/i);
    expect(store.phone).toBe('0901234567');
  });

  it('Từ chối nếu storePhoneProofToken bị giả mạo / sai SĐT hoặc sai chủ quán', async () => {
    const store = makeStore();
    Restaurant.findOne.mockImplementation(async (query) => {
      if (query?.ownerId === 'owner_edit_1') return store;
      return null;
    });

    const mismatchedPhoneProof = jwt.sign(
      { type: 'STORE_PHONE_PROOF', userId: 'owner_edit_1', phone: '0911111111' },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    const res = await request(app)
      .put('/api/v1/stores/my-store')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        phone: '0987654321',
        storePhoneProofToken: mismatchedPhoneProof
      });

    expect(res.statusCode).toBe(400);
    expect(res.body.success).toBe(false);
    expect(store.phone).toBe('0901234567');
  });

  it('Cho phép đổi số điện thoại quán khi cung cấp storePhoneProofToken hợp lệ và không trùng quán khác', async () => {
    const store = makeStore();
    Restaurant.findOne.mockImplementation(async (query) => {
      if (query?.ownerId === 'owner_edit_1') return store;
      return null;
    });

    const validProof = jwt.sign(
      { type: 'STORE_PHONE_PROOF', userId: 'owner_edit_1', phone: '0987654321', uid: 'fb_uid_987' },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    const res = await request(app)
      .put('/api/v1/stores/my-store')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        phone: '0987654321',
        storePhoneProofToken: validProof,
        syncRepPhone: true
      });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(store.phone).toBe('0987654321');
    expect(store.repPhone).toBe('0987654321');
    expect(store.phoneVerified).toBe(true);
  });

  it('Trả về 409 Conflict nếu số điện thoại mới đã được một cửa hàng khác xác thực', async () => {
    const store = makeStore();
    Restaurant.findOne.mockImplementation(async (query) => {
      if (query?.ownerId === 'owner_edit_1') return store;
      if (query?.phone === '0988888888') {
        return { _id: 'other_store_999', ownerId: 'other_owner_999', phone: '0988888888', phoneVerified: true };
      }
      return null;
    });

    const validProof = jwt.sign(
      { type: 'STORE_PHONE_PROOF', userId: 'owner_edit_1', phone: '0988888888' },
      JWT_SECRET,
      { expiresIn: '1h' }
    );

    const res = await request(app)
      .put('/api/v1/stores/my-store')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        phone: '0988888888',
        storePhoneProofToken: validProof
      });

    expect(res.statusCode).toBe(409);
    expect(res.body.success).toBe(false);
    expect(store.phone).toBe('0901234567');
  });

  it('Chặn cửa hàng đang BANNED chỉnh sửa thông tin và chặn mass-assignment các trường nhạy cảm', async () => {
    const bannedStore = makeStore({ status: 'BANNED' });
    Restaurant.findOne.mockResolvedValue(bannedStore);

    const bannedRes = await request(app)
      .put('/api/v1/stores/my-store')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ name: 'Quán Né Ban' });

    expect(bannedRes.statusCode).toBe(403);

    const activeStore = makeStore();
    Restaurant.findOne.mockResolvedValue(activeStore);
    const massAssignRes = await request(app)
      .put('/api/v1/stores/my-store')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        name: 'Quán An Toàn',
        merchantType: 'ENTERPRISE',
        commissionRate: 0.01,
        status: 'ACTIVE',
        wallet: { availableBalance: 999999999 }
      });

    expect(massAssignRes.statusCode).toBe(200);
    expect(activeStore.merchantType).toBe('HOUSEHOLD');
    expect(activeStore.commissionRate).toBe(0.25);
    expect(activeStore.wallet.availableBalance).toBe(250000);
  });
});
