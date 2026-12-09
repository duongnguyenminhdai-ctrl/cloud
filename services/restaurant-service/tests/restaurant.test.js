const request = require('supertest');

// Mock Redis và Models
jest.mock('../src/config/redis', () => ({
  client: { isOpen: true, exists: jest.fn().mockResolvedValue(true) },
  getCache: jest.fn(),
  setCache: jest.fn(),
  deleteCache: jest.fn(),
  invalidateRestaurantCache: jest.fn(),
  decrQuota: jest.fn(),
  incrQuota: jest.fn(),
  setQuota: jest.fn(),
  TTL: 3600
}));

jest.mock('../src/models/Restaurant');
jest.mock('../src/models/Voucher');
jest.mock('../src/models/Review');
jest.mock('../src/models/CustomerNotification');
jest.mock('../src/rabbitmq', () => ({
  connectRabbitMQ: jest.fn().mockResolvedValue({}),
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn().mockResolvedValue({})
}));

const { getCache, setCache, deleteCache, invalidateRestaurantCache, decrQuota, incrQuota } = require('../src/config/redis');
const Restaurant = require('../src/models/Restaurant');
const Voucher = require('../src/models/Voucher');
const Review = require('../src/models/Review');
const { publishEvent } = require('../src/rabbitmq');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../src/middlewares/authMiddleware');
const app = require('../app');

describe('Restaurant Service - Unit Tests (Jest + Supertest)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const mockRestaurants = [
    {
      _id: '65f9876543210fedcba54321',
      name: 'Cơm Tấm Sài Gòn',
      address: '123 Nguyễn Tri Phương, Q5',
      phone: '0901234567',
      rating: 4.8,
      latitude: 10.7769,
      longitude: 106.7009,
      completed_orders: 50,
      menuItems: [{ name: 'Sườn Bì Chả', price: 45000 }]
    }
  ];

  // ---------------------------------------------------------------------------
  // 1. Test GET /api/v1/restaurants
  // ---------------------------------------------------------------------------
  describe('GET /api/v1/restaurants', () => {
    it('Cache Hit: Trả về 200 từ Redis Cache mà không truy vấn MongoDB', async () => {
      getCache.mockResolvedValue(mockRestaurants);

      const res = await request(app).get('/api/v1/restaurants');

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.source).toBe('cache');
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].name).toBe('Cơm Tấm Sài Gòn');
      expect(Restaurant.find).not.toHaveBeenCalled();
    });

    it('Cache Miss: Truy vấn MongoDB và lưu cache vào Redis, trả về 200', async () => {
      getCache.mockResolvedValue(null);
      Restaurant.find.mockReturnValue({
        sort: jest.fn().mockResolvedValue(mockRestaurants)
      });
      setCache.mockResolvedValue(true);

      const res = await request(app).get('/api/v1/restaurants');

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.source).toBe('database');
      expect(res.body.data).toHaveLength(1);
      expect(Restaurant.find).toHaveBeenCalled();
      expect(setCache).toHaveBeenCalledWith('restaurants:all', mockRestaurants, 3600);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Test GET /api/v1/restaurants/:id
  // ---------------------------------------------------------------------------
  describe('GET /api/v1/restaurants/:id', () => {
    it('Trả về 200 kèm menu khi tìm thấy nhà hàng', async () => {
      getCache.mockResolvedValue(null);
      Restaurant.findById.mockResolvedValue(mockRestaurants[0]);
      setCache.mockResolvedValue(true);

      const res = await request(app).get('/api/v1/restaurants/65f9876543210fedcba54321');

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.name).toBe('Cơm Tấm Sài Gòn');
      expect(res.body.data.menuItems).toHaveLength(1);
      expect(setCache).toHaveBeenCalledWith('menu:65f9876543210fedcba54321', mockRestaurants[0], 3600);
    });

    it('Trả về 404 khi ID nhà hàng không tồn tại', async () => {
      getCache.mockResolvedValue(null);
      Restaurant.findById.mockResolvedValue(null);

      const res = await request(app).get('/api/v1/restaurants/000000000000000000000000');

      expect(res.statusCode).toBe(404);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/không tìm thấy/i);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Test POST /api/v1/vouchers/apply (Concurrency Control với Redis)
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/vouchers/apply', () => {
    const mockVoucher = {
      _id: '65f111222333444555666777',
      code: 'FREESHIP50',
      is_active: true,
      min_order_value: 50000,
      discount_type: 'FIXED_AMOUNT',
      discount_value: 15000,
      usage_limit: 100,
      used_count: 5
    };

    it('Áp dụng mã thành công khi thỏa điều kiện và trừ quota nguyên tử qua Redis', async () => {
      Voucher.findOne.mockResolvedValue(mockVoucher);
      decrQuota.mockResolvedValue(94); // Còn 94 lượt
      Voucher.updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });

      const res = await request(app).post('/api/v1/vouchers/apply').send({
        voucher_code: 'FREESHIP50',
        cart_total: 100000,
        shipping_fee: 24000
      });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.apply_to).toBe('SHIPPING');
      expect(res.body.data.discount_amount).toBe(15000);
      expect(res.body.data.shipping_discount).toBe(15000);
      expect(res.body.data.food_discount).toBe(0);
      expect(res.body.data.final_total).toBe(100000);
      expect(decrQuota).toHaveBeenCalledWith('voucher:quota:FREESHIP50');
    });

    it('Từ chối và rollback quota khi voucher hết lượt dùng (decr < 0)', async () => {
      Voucher.findOne.mockResolvedValue(mockVoucher);
      decrQuota.mockResolvedValue(-1); // Hết lượt

      const res = await request(app).post('/api/v1/vouchers/apply').send({
        voucher_code: 'FREESHIP50',
        cart_total: 100000
      });

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/hết lượt sử dụng/i);
      expect(incrQuota).toHaveBeenCalledWith('voucher:quota:FREESHIP50');
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Test GET /api/v1/stores/recommended (Thuật toán Ranking & Redis Cache)
  // ---------------------------------------------------------------------------
  describe('GET /api/v1/stores/recommended', () => {
    it('Cache Hit: Trả về kết quả ngay từ Redis kèm header X-Cache: HIT', async () => {
      getCache.mockResolvedValue(mockRestaurants);

      const res = await request(app).get('/api/v1/stores/recommended?user_lat=10.7769&user_lng=106.7009');

      expect(res.statusCode).toBe(200);
      expect(res.header['x-cache']).toBe('HIT');
      expect(res.body.source).toBe('cache');
      expect(Restaurant.find).not.toHaveBeenCalled();
    });

    it('Cache Miss: Tính điểm Ranking Score, lưu Redis TTL 300s và trả X-Cache: MISS', async () => {
      getCache.mockResolvedValue(null);
      Restaurant.find.mockReturnValue({
        lean: jest.fn().mockResolvedValue(mockRestaurants)
      });
      setCache.mockResolvedValue(true);

      const res = await request(app).get('/api/v1/stores/recommended?user_lat=10.7769&user_lng=106.7009');

      expect(res.statusCode).toBe(200);
      expect(res.header['x-cache']).toBe('MISS');
      expect(res.body.source).toBe('database');
      expect(res.body.data[0].recommendation_score).toBeGreaterThan(0);
      expect(setCache).toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Test POST /api/v1/reviews (Event-Driven RabbitMQ)
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/reviews', () => {
    it('Lưu đánh giá thành công và bắn sự kiện review.submitted lên RabbitMQ', async () => {
      Review.findOne.mockResolvedValue(null);
      const mockSavedReview = {
        _id: '65f999888777666555444333',
        order_id: 'ord_123456',
        user_id: 'user_001',
        store_id: '65f9876543210fedcba54321',
        rating: 5,
        comment: 'Món ăn rất ngon, giao nhanh!'
      };
      Review.prototype.save = jest.fn().mockResolvedValue(mockSavedReview);
      Review.find = jest.fn().mockResolvedValue([{ rating: 5 }]);
      Restaurant.findByIdAndUpdate = jest.fn().mockResolvedValue({});

      const reviewToken = jwt.sign({ userId: 'user_001', role: 'CUSTOMER', name: 'Tester Review' }, JWT_SECRET);

      const unauthRes = await request(app).post('/api/v1/reviews').send({
        order_id: 'ord_123456',
        store_id: '65f9876543210fedcba54321',
        rating: 5
      });
      expect(unauthRes.statusCode).toBe(401);

      const res = await request(app)
        .post('/api/v1/reviews')
        .set('Authorization', `Bearer ${reviewToken}`)
        .send({
          order_id: 'ord_123456',
          store_id: '65f9876543210fedcba54321',
          user_id: 'user_001',
          rating: 5,
          comment: 'Món ăn rất ngon, giao nhanh!'
        });

      expect(res.statusCode).toBe(201);
      expect(res.body.success).toBe(true);
      expect(publishEvent).toHaveBeenCalledWith(
        'foodfast_events',
        'review.submitted',
        expect.objectContaining({
          order_id: 'ord_123456',
          rating: 5
        })
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Test POST /api/v1/upload (Cloudinary Fallback khi chưa có api_key)
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/upload', () => {
    it('Fallback 200 trả ảnh nén Data URI khi thiếu cấu hình Cloudinary trên server', async () => {
      const prevCloud = process.env.CLOUDINARY_CLOUD_NAME;
      const prevKey = process.env.CLOUDINARY_API_KEY;
      const prevSecret = process.env.CLOUDINARY_API_SECRET;
      delete process.env.CLOUDINARY_CLOUD_NAME;
      delete process.env.CLOUDINARY_API_KEY;
      delete process.env.CLOUDINARY_API_SECRET;

      try {
        const token = jwt.sign({ userId: 'merchant_1', role: 'MERCHANT' }, JWT_SECRET);
        const sampleDataUri = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/';
        const res = await request(app)
          .post('/api/v1/upload')
          .set('Authorization', `Bearer ${token}`)
          .send({ image: sampleDataUri, folder: 'foodfast/dishes' });

        expect(res.statusCode).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.fallback).toBe(true);
        expect(res.body.data.url).toBe(sampleDataUri);
      } finally {
        if (prevCloud !== undefined) process.env.CLOUDINARY_CLOUD_NAME = prevCloud;
        if (prevKey !== undefined) process.env.CLOUDINARY_API_KEY = prevKey;
        if (prevSecret !== undefined) process.env.CLOUDINARY_API_SECRET = prevSecret;
      }
    });

    it('Từ chối 400 nếu dữ liệu ảnh không phải Base64 ảnh hợp lệ hoặc Cloudinary URL', async () => {
      const token = jwt.sign({ userId: 'merchant_1', role: 'MERCHANT' }, JWT_SECRET);
      const res = await request(app)
        .post('/api/v1/upload')
        .set('Authorization', `Bearer ${token}`)
        .send({ image: 'https://evil.example.com/payload.svg' });

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // 6. Test Internal User <-> Store Sync & Delete Cascade
  // ---------------------------------------------------------------------------
  describe('Internal User <-> Store Sync Endpoints', () => {
    it('DELETE /api/v1/stores/internal/by-owner/:ownerId chặn 401 khi thiếu key nội bộ và xóa quán + cache khi có key', async () => {
      const { INTERNAL_SERVICE_SECRET } = require('../src/middlewares/authMiddleware');
      const unauthRes = await request(app).delete('/api/v1/stores/internal/by-owner/user_del_1').send({});
      expect(unauthRes.statusCode).toBe(401);

      Restaurant.find = jest.fn().mockReturnValue({
        select: jest.fn().mockResolvedValue([
          { _id: 'store_orphan_1', name: 'Quán Xóa Theo TK', ownerId: 'user_del_1' }
        ])
      });
      Restaurant.deleteMany = jest.fn().mockResolvedValue({ deletedCount: 1 });

      const okRes = await request(app)
        .delete('/api/v1/stores/internal/by-owner/user_del_1')
        .set('x-internal-service-key', INTERNAL_SERVICE_SECRET)
        .send({ email: 'deleted@foodfast.vn' });

      expect(okRes.statusCode).toBe(200);
      expect(okRes.body.success).toBe(true);
      expect(okRes.body.deletedCount).toBe(1);
      expect(Restaurant.deleteMany).toHaveBeenCalledWith({
        _id: { $in: ['store_orphan_1'] }
      });
    });

    it('POST /api/v1/stores/internal/sync-owner/:ownerId đồng bộ tên & SĐT chủ quán', async () => {
      const { INTERNAL_SERVICE_SECRET } = require('../src/middlewares/authMiddleware');
      const mockStore = {
        _id: 'store_sync_owner_1',
        ownerId: 'owner_sync_1',
        representativeName: 'Tên Cũ',
        repEmail: 'old@foodfast.vn',
        repPhone: '',
        phone: '',
        save: jest.fn().mockResolvedValue(true)
      };
      Restaurant.findOne = jest.fn().mockResolvedValue(mockStore);

      const res = await request(app)
        .post('/api/v1/stores/internal/sync-owner/owner_sync_1')
        .set('x-internal-service-key', INTERNAL_SERVICE_SECRET)
        .send({ name: 'Tên Mới', email: 'new@foodfast.vn', phone: '0909123456' });

      expect(res.statusCode).toBe(200);
      expect(res.body.synced).toBe(true);
      expect(mockStore.representativeName).toBe('Tên Mới');
      expect(mockStore.repEmail).toBe('new@foodfast.vn');
      expect(mockStore.repPhone).toBe('0909123456');
      expect(mockStore.phone).toBe('0909123456');
      expect(mockStore.save).toHaveBeenCalled();
    });

    it('POST /api/v1/stores/internal/suspend-by-owner/:ownerId tạm ẩn và khôi phục quán theo xóa mềm user', async () => {
      const { INTERNAL_SERVICE_SECRET } = require('../src/middlewares/authMiddleware');
      const mockStore = {
        _id: 'store_susp_1',
        name: 'Quán Chờ Khôi Phục',
        ownerId: 'owner_susp_1',
        status: 'ACTIVE',
        ownerDeletedSuspended: false,
        previousStatusBeforeOwnerDelete: '',
        save: jest.fn().mockResolvedValue(true)
      };
      Restaurant.find = jest.fn().mockResolvedValue([mockStore]);

      const suspRes = await request(app)
        .post('/api/v1/stores/internal/suspend-by-owner/owner_susp_1')
        .set('x-internal-service-key', INTERNAL_SERVICE_SECRET)
        .send({ suspend: true, email: 'owner@foodfast.vn' });

      expect(suspRes.statusCode).toBe(200);
      expect(suspRes.body.affectedCount).toBe(1);
      expect(mockStore.status).toBe('LOCKED');
      expect(mockStore.ownerDeletedSuspended).toBe(true);
      expect(mockStore.previousStatusBeforeOwnerDelete).toBe('ACTIVE');

      const restoreRes = await request(app)
        .post('/api/v1/stores/internal/suspend-by-owner/owner_susp_1')
        .set('x-internal-service-key', INTERNAL_SERVICE_SECRET)
        .send({ suspend: false, email: 'owner@foodfast.vn' });

      expect(restoreRes.statusCode).toBe(200);
      expect(restoreRes.body.affectedCount).toBe(1);
      expect(mockStore.status).toBe('ACTIVE');
      expect(mockStore.ownerDeletedSuspended).toBe(false);
    });
  });

  // 7. Test Quản lý Danh mục món (Thêm / Sửa / Xóa / Sắp xếp)
  describe('PUT /api/v1/restaurants/my-store/categories', () => {
    it('Chủ quán thêm/sửa/xóa danh mục và tự động chuyển món mồ côi sang danh mục đầu tiên', async () => {
      const jwt = require('jsonwebtoken');
      const { JWT_SECRET } = require('../src/middlewares/authMiddleware');
      const ownerToken = jwt.sign({ userId: 'owner_cat_1', role: 'USER' }, JWT_SECRET);

      const mockStore = {
        _id: 'store_cat_1',
        ownerId: 'owner_cat_1',
        categories: [
          { id: 'cat_main', name: 'Món chính', order: 1 },
          { id: 'cat_snack', name: 'Đồ ăn vặt', order: 2 }
        ],
        menuItems: [
          { _id: 'm1', name: 'Cơm sườn', categoryId: 'cat_main' },
          { _id: 'm2', name: 'Khoai tây lắc', categoryId: 'cat_snack' }
        ],
        save: jest.fn().mockResolvedValue(true)
      };
      Restaurant.findOne = jest.fn().mockResolvedValue(mockStore);

      // Xóa cat_snack, giữ & đổi tên cat_main, thêm cat_combo
      const res = await request(app)
        .put('/api/v1/restaurants/my-store/categories')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({
          categories: [
            { id: 'cat_main', name: 'Món đặc sản', order: 1 },
            { id: 'cat_combo', name: 'Combo tiết kiệm', order: 2 }
          ]
        });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toHaveLength(2);
      expect(res.body.data[0].name).toBe('Món đặc sản');
      expect(res.body.data[1].name).toBe('Combo tiết kiệm');
      // Món m2 từng thuộc cat_snack (đã xóa) tự chuyển sang danh mục đầu tiên (cat_main)
      expect(mockStore.menuItems[1].categoryId).toBe('cat_main');
      expect(mockStore.save).toHaveBeenCalled();
    });

    it('Từ chối 400 nếu xóa sạch toàn bộ danh mục không còn nhóm nào', async () => {
      const jwt = require('jsonwebtoken');
      const { JWT_SECRET } = require('../src/middlewares/authMiddleware');
      const ownerToken = jwt.sign({ userId: 'owner_cat_1', role: 'USER' }, JWT_SECRET);

      Restaurant.findOne = jest.fn().mockResolvedValue({
        _id: 'store_cat_1',
        ownerId: 'owner_cat_1',
        categories: [{ id: 'cat_main', name: 'Món chính', order: 1 }],
        menuItems: []
      });

      const res = await request(app)
        .put('/api/v1/restaurants/my-store/categories')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ categories: [] });

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // 8. Test POST /api/v1/restaurants/register (Ràng buộc bắt buộc nơi cấp CCCD)
  // ---------------------------------------------------------------------------
  describe('POST /api/v1/restaurants/register', () => {
    it('Từ chối 400 nếu bỏ trống trường nơi cấp CCCD (citizenIdPlace)', async () => {
      const userToken = jwt.sign(
        { userId: 'user_reg_1', role: 'USER', phone: '0901234567', phoneVerified: true },
        JWT_SECRET
      );
      Restaurant.findOne = jest.fn().mockResolvedValue(null);

      const res = await request(app)
        .post('/api/v1/restaurants/register')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          name: 'Quán Phở Test',
          address: '123 Lê Lợi, Q1, TP. Hồ Chí Minh',
          phone: '0901234567',
          citizenId: '082096010945',
          citizenIdPlace: '   '
        });

      expect(res.statusCode).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.message).toMatch(/nơi cấp/i);
    });

    it('Chấp nhận 201 và lưu citizenIdPlace đã trim khi điền đầy đủ nơi cấp CCCD', async () => {
      const userToken = jwt.sign(
        { userId: 'user_reg_2', role: 'USER', phone: '0901234567', phoneVerified: true },
        JWT_SECRET
      );
      Restaurant.findOne = jest.fn().mockResolvedValue(null);

      let savedPayload = null;
      Restaurant.mockImplementation((data) => {
        savedPayload = data;
        const doc = {
          ...data,
          _id: '65f9876543210fedcba99999'
        };
        doc.save = jest.fn().mockResolvedValue(doc);
        return doc;
      });

      const res = await request(app)
        .post('/api/v1/restaurants/register')
        .set('Authorization', `Bearer ${userToken}`)
        .send({
          name: 'Quán Phở Test 2',
          address: '456 Nguyễn Huệ, Q1, TP. Hồ Chí Minh',
          phone: '0901234567',
          citizenId: '082096010945',
          citizenIdPlace: '  Cục CS QLHC về TTXH  '
        });

      expect(res.statusCode).toBe(201);
      expect(res.body.success).toBe(true);
      expect(savedPayload.citizenIdPlace).toBe('Cục CS QLHC về TTXH');
    });
  });

  // ---------------------------------------------------------------------------
  // 9. Test PUT /api/v1/stores/my-store (Đổi / Gỡ ảnh đại diện quán & bảo mật)
  // ---------------------------------------------------------------------------
  describe('PUT /api/v1/stores/my-store', () => {
    it('Cho phép chủ quán cập nhật ảnh đại diện URL hợp lệ, xóa cache và không lộ walletPinHash', async () => {
      const ownerToken = jwt.sign({ userId: 'owner_avatar_1', role: 'USER' }, JWT_SECRET);
      const mockStore = {
        _id: '65f9876543210fedcba11111',
        ownerId: 'owner_avatar_1',
        name: 'Bún Bò Huế',
        image: '',
        status: 'ACTIVE',
        wallet: {
          availableBalance: 250000,
          walletPinHash: '$2a$10$secret_hash_should_not_leak'
        }
      };
      mockStore.save = jest.fn().mockResolvedValue(mockStore);
      mockStore.toObject = jest.fn().mockImplementation(() => ({
        _id: mockStore._id,
        ownerId: mockStore.ownerId,
        name: mockStore.name,
        image: mockStore.image,
        status: mockStore.status,
        wallet: { ...mockStore.wallet }
      }));
      Restaurant.findOne = jest.fn().mockResolvedValue(mockStore);

      const nextUrl = 'https://res.cloudinary.com/foodfast/image/upload/v1/foodfast/stores/bunbo.jpg';
      const res = await request(app)
        .put('/api/v1/stores/my-store')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ image: `  ${nextUrl}  ` });

      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
      expect(mockStore.image).toBe(nextUrl);
      expect(res.body.data.image).toBe(nextUrl);
      expect(res.body.data.wallet.hasPin).toBe(true);
      expect(res.body.data.wallet.walletPinHash).toBeUndefined();
      expect(deleteCache).toHaveBeenCalledWith('store_status:owner_avatar_1');
      expect(invalidateRestaurantCache).toHaveBeenCalledWith('65f9876543210fedcba11111');
    });

    it('Cho phép cập nhật ảnh đại diện dạng base64 Data URI hợp lệ và gỡ ảnh về rỗng', async () => {
      const ownerToken = jwt.sign({ userId: 'owner_avatar_2', role: 'USER' }, JWT_SECRET);
      const mockStore = {
        _id: '65f9876543210fedcba22222',
        ownerId: 'owner_avatar_2',
        name: 'Trà Sữa Sài Gòn',
        image: 'https://example.com/old.jpg'
      };
      mockStore.save = jest.fn().mockResolvedValue(mockStore);
      mockStore.toObject = jest.fn().mockImplementation(() => ({
        _id: mockStore._id,
        ownerId: mockStore.ownerId,
        name: mockStore.name,
        image: mockStore.image
      }));
      Restaurant.findOne = jest.fn().mockResolvedValue(mockStore);

      const sampleDataUri = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/';
      const uploadRes = await request(app)
        .put('/api/v1/stores/my-store')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ image: sampleDataUri });

      expect(uploadRes.statusCode).toBe(200);
      expect(uploadRes.body.data.image).toBe(sampleDataUri);

      const removeRes = await request(app)
        .put('/api/v1/stores/my-store')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ image: '' });

      expect(removeRes.statusCode).toBe(200);
      expect(removeRes.body.data.image).toBe('');
    });

    it('Từ chối 400 nếu URL hoặc định dạng ảnh đại diện không hợp lệ (chống XSS / SVG)', async () => {
      const ownerToken = jwt.sign({ userId: 'owner_avatar_3', role: 'USER' }, JWT_SECRET);
      const mockStore = {
        _id: '65f9876543210fedcba33333',
        ownerId: 'owner_avatar_3',
        name: 'Quán Chè Ngon',
        image: 'https://example.com/safe.jpg',
        save: jest.fn()
      };
      Restaurant.findOne = jest.fn().mockResolvedValue(mockStore);

      const xssRes = await request(app)
        .put('/api/v1/stores/my-store')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ image: 'javascript:alert(1)' });

      expect(xssRes.statusCode).toBe(400);
      expect(xssRes.body.success).toBe(false);
      expect(mockStore.save).not.toHaveBeenCalled();

      const svgRes = await request(app)
        .put('/api/v1/stores/my-store')
        .set('Authorization', `Bearer ${ownerToken}`)
        .send({ image: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' });

      expect(svgRes.statusCode).toBe(400);
      expect(svgRes.body.success).toBe(false);
      expect(mockStore.save).not.toHaveBeenCalled();
    });
  });
});
