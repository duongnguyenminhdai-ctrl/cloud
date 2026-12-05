const request = require('supertest');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../src/middlewares/authMiddleware');

jest.mock('../src/config/redis', () => ({
  client: { isOpen: false },
  getCache: jest.fn(),
  setCache: jest.fn(),
  deleteCache: jest.fn(),
  invalidateRestaurantCache: jest.fn().mockResolvedValue(true),
  decrQuota: jest.fn(),
  incrQuota: jest.fn(),
  setQuota: jest.fn(),
  TTL: 3600
}));

jest.mock('../src/models/Restaurant');
jest.mock('../src/models/Voucher');
jest.mock('../src/models/Review');
jest.mock('../src/rabbitmq', () => ({
  connectRabbitMQ: jest.fn().mockResolvedValue({}),
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn().mockResolvedValue({})
}));

const Restaurant = require('../src/models/Restaurant');
const app = require('../app');

describe('Real Wallet Ledger, Order Settlement Sync & Admin Grant API', () => {
  const adminToken = jwt.sign({ userId: 'admin_1', role: 'ADMIN', email: 'admin@foodfast.vn' }, JWT_SECRET);
  const merchantToken = jwt.sign({ userId: 'owner_1', role: 'USER', email: 'dfood@gmail.com' }, JWT_SECRET);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('POST /api/v1/restaurants/admin/:id/grant-wallet - Dọn số ảo cũ 1.368.922đ và tặng đúng +500.000đ tiền thật', async () => {
    const mockStore = {
      _id: 'store_001',
      name: 'DFOOD - Chè Thái & Trà Sữa',
      merchantType: 'HOUSEHOLD',
      wallet: { availableBalance: 1368922, pendingBalance: 327850 },
      walletTransactions: [],
      payouts: [],
      notifications: [],
      save: jest.fn().mockResolvedValue(true)
    };
    Restaurant.findById.mockResolvedValue(mockStore);

    const res = await request(app)
      .post('/api/v1/restaurants/admin/store_001/grant-wallet')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        amount: 500000,
        reason: 'Cấp ngân sách test chức năng Ví & Voucher Hộ Kinh Doanh'
      });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    // Đã xóa số ảo cũ 1.368.922đ -> số dư mới chính xác là 500.000đ
    expect(mockStore.wallet.availableBalance).toBe(500000);
    expect(mockStore.wallet.pendingBalance).toBe(0);
    expect(mockStore.walletTransactions).toHaveLength(1);
    expect(mockStore.walletTransactions[0].type).toBe('ADMIN_GRANT');
    expect(mockStore.walletTransactions[0].amount).toBe(500000);
    expect(mockStore.notifications).toHaveLength(1);
    expect(mockStore.notifications[0].type).toBe('WALLET');
  });

  it('POST /api/v1/stores/my-store/sync-settlements - Quyết toán đơn thật theo công thức Hộ KD và chống cộng trùng', async () => {
    const mockStore = {
      _id: 'store_001',
      ownerId: 'owner_1',
      name: 'DFOOD',
      merchantType: 'HOUSEHOLD',
      commissionRate: 0.25,
      completed_orders: 25, // số ảo cũ
      wallet: { availableBalance: 1368922, pendingBalance: 327850 },
      walletTransactions: [],
      payouts: [],
      save: jest.fn().mockResolvedValue(true)
    };
    Restaurant.findOne.mockResolvedValue(mockStore);

    const realCompletedOrder = {
      _id: '65f999000111222333444555',
      restaurantId: 'store_001',
      originalTotal: 100000,
      voucherCode: 'QUANGIAM20',
      voucherIssuerType: 'STORE',
      storeVoucherDiscount: 20000,
      status: 'DELIVERED',
      createdAt: new Date().toISOString()
    };

    // Lần sync 1: cộng đúng 58.800đ (80k - 25% CK - 1.5% Thuế HKD)
    const res1 = await request(app)
      .post('/api/v1/stores/my-store/sync-settlements')
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ completedOrders: [realCompletedOrder], pendingOrders: [] });

    expect(res1.statusCode).toBe(200);
    expect(res1.body.settledNewCount).toBe(1);
    expect(mockStore.wallet.availableBalance).toBe(58800);
    expect(mockStore.completed_orders).toBe(1);
    expect(mockStore.walletTransactions).toHaveLength(1);

    // Lần sync 2 cùng đơn đó: Idempotent -> KHÔNG cộng trùng
    const res2 = await request(app)
      .post('/api/v1/stores/my-store/sync-settlements')
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ completedOrders: [realCompletedOrder], pendingOrders: [] });

    expect(res2.statusCode).toBe(200);
    expect(res2.body.settledNewCount).toBe(0);
    expect(mockStore.wallet.availableBalance).toBe(58800);
    expect(mockStore.walletTransactions).toHaveLength(1);
  });

  it('POST /api/v1/stores/my-store/wallet - Thiết lập PIN & Đổi ngân hàng thụ hưởng bắt buộc xác minh đúng SĐT chủ quán', async () => {
    const mockStore = {
      _id: 'store_001',
      ownerId: 'owner_1',
      name: 'DFOOD',
      phone: '0969535231',
      repPhone: '0969535231',
      bankName: 'Vietcombank',
      bankAccountNumber: '1033618225',
      bankAccountHolder: 'DUONG NGUYEN',
      wallet: {
        availableBalance: 500000,
        pendingBalance: 0,
        walletPinHash: '',
        failedPinAttempts: 0,
        pinLockedUntil: null,
        bankAccount: {
          bankName: 'Vietcombank',
          accountNumber: '1033618225',
          accountHolder: 'DUONG NGUYEN',
          branch: ''
        }
      },
      walletTransactions: [],
      payouts: [],
      save: jest.fn().mockResolvedValue(true)
    };
    Restaurant.findOne.mockResolvedValue(mockStore);

    // 1. Tạo PIN lần đầu KHÔNG có phoneProofToken -> 400
    const noPhonePinRes = await request(app)
      .post('/api/v1/stores/my-store/wallet')
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ action: 'set_pin', newPin: '654321', confirmPin: '654321' });
    expect(noPhonePinRes.statusCode).toBe(400);

    // 2. Dùng SĐT khác không khớp SĐT chủ quán -> 403
    const wrongPhoneToken = jwt.sign(
      { type: 'WALLET_PHONE_PROOF', userId: 'owner_1', phone: '0911111111' },
      JWT_SECRET,
      { expiresIn: '15m' }
    );
    const wrongPhoneRes = await request(app)
      .post('/api/v1/stores/my-store/wallet')
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({
        action: 'update_bank',
        phoneProofToken: wrongPhoneToken,
        bankAccount: {
          bankCode: 'NCB',
          bankName: 'NCB',
          accountNumber: '9704198526191432198',
          accountHolder: 'NGUYEN VAN A'
        }
      });
    expect(wrongPhoneRes.statusCode).toBe(403);

    // 3. Dùng đúng phoneProofToken của chủ quán -> Thiết lập PIN & Đổi ngân hàng VNPay thành công
    const validPhoneToken = jwt.sign(
      { type: 'WALLET_PHONE_PROOF', userId: 'owner_1', phone: '0969535231' },
      JWT_SECRET,
      { expiresIn: '15m' }
    );
    const setPinRes = await request(app)
      .post('/api/v1/stores/my-store/wallet')
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({ action: 'set_pin', newPin: '654321', confirmPin: '654321', phoneProofToken: validPhoneToken });

    expect(setPinRes.statusCode).toBe(200);
    expect(setPinRes.body.data.wallet.hasPin).toBe(true);
    expect(setPinRes.body.data.wallet.walletPinHash).toBeUndefined();

    const updateBankRes = await request(app)
      .post('/api/v1/stores/my-store/wallet')
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({
        action: 'update_bank',
        phoneProofToken: validPhoneToken,
        bankAccount: {
          bankCode: 'NCB',
          bankName: 'NCB',
          accountNumber: '9704198526191432198',
          accountHolder: 'nguyen van a',
          branch: 'Thu Duc'
        }
      });

    expect(updateBankRes.statusCode).toBe(200);
    expect(updateBankRes.body.data.bankAccount.bankCode).toBe('NCB');
    expect(updateBankRes.body.data.bankAccount.accountHolder).toBe('NGUYEN VAN A');
    expect(mockStore.bankName).toBe('NCB');
    expect(mockStore.bankAccountNumber).toBe('9704198526191432198');

    // 4. GET /stores/my-store trả hasPin: true và không lộ walletPinHash
    const myStoreRes = await request(app)
      .get('/api/v1/stores/my-store')
      .set('Authorization', `Bearer ${merchantToken}`);
    expect(myStoreRes.statusCode).toBe(200);
    expect(myStoreRes.body.data.wallet.hasPin).toBe(true);
    expect(myStoreRes.body.data.wallet.walletPinHash).toBeUndefined();
  });
});
