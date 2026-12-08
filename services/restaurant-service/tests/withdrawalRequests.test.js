const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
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
jest.mock('../src/models/WithdrawalRequest');
jest.mock('../src/models/Voucher');
jest.mock('../src/models/Review');
jest.mock('../src/rabbitmq', () => ({
  connectRabbitMQ: jest.fn().mockResolvedValue({}),
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn().mockResolvedValue({})
}));
jest.mock('../src/utils/realtimeHub', () => {
  const actual = jest.requireActual('../src/utils/realtimeHub');
  return {
    ...actual,
    emitStoreUpdate: jest.fn(actual.emitStoreUpdate),
    broadcastAdminEvent: jest.fn(actual.broadcastAdminEvent)
  };
});

const Restaurant = require('../src/models/Restaurant');
const WithdrawalRequest = require('../src/models/WithdrawalRequest');
const { broadcastAdminEvent } = require('../src/utils/realtimeHub');
const app = require('../app');

describe('Merchant Withdrawal Request & Admin Panel Management', () => {
  const adminToken = jwt.sign({ userId: 'admin_wd_1', role: 'ADMIN', email: 'admin@foodfast.vn' }, JWT_SECRET);
  const merchantToken = jwt.sign(
    { userId: 'owner_wd_1', role: 'USER', name: 'Nguyễn Văn Chủ', email: 'chuquan@foodfast.vn', phone: '0901234567' },
    JWT_SECRET
  );
  const customerToken = jwt.sign({ userId: 'cust_wd_1', role: 'CUSTOMER', email: 'khach@foodfast.vn' }, JWT_SECRET);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('Chủ cửa hàng rút tiền tự động tạo WithdrawalRequest kèm thông tin chủ quán và gửi SSE tới Admin', async () => {
    const pinHash = bcrypt.hashSync('123456', 4);
    const mockStore = {
      _id: '65f900000000000000000001',
      name: 'Quán Cơm Tấm Sài Gòn',
      city: 'TP. Hồ Chí Minh',
      phone: '0901234567',
      repEmail: 'chuquan@foodfast.vn',
      representativeName: 'Nguyễn Văn Chủ',
      ownerId: 'owner_wd_1',
      wallet: {
        availableBalance: 800000,
        pendingBalance: 0,
        walletPinHash: pinHash,
        failedPinAttempts: 0,
        bankAccount: {
          bankCode: 'VCB',
          bankName: 'Vietcombank',
          accountNumber: '0123456789',
          accountHolder: 'NGUYEN VAN CHU',
          branch: 'Q1'
        }
      },
      payouts: [],
      walletTransactions: [],
      notifications: [],
      save: jest.fn().mockResolvedValue(true)
    };

    Restaurant.findOne.mockResolvedValue(mockStore);
    WithdrawalRequest.create.mockImplementation(async (doc) => ({ _id: 'wd_doc_1', ...doc }));

    const res = await request(app)
      .post('/api/v1/stores/my-store/wallet')
      .set('Authorization', `Bearer ${merchantToken}`)
      .send({
        action: 'withdraw',
        amount: 300000,
        pin: '123456',
        note: 'Rút doanh thu cuối tuần'
      });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockStore.wallet.availableBalance).toBe(500000);
    expect(WithdrawalRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        storeName: 'Quán Cơm Tấm Sài Gòn',
        requesterName: 'Nguyễn Văn Chủ',
        requesterEmail: 'chuquan@foodfast.vn',
        requesterPhone: '0901234567',
        amount: 300000,
        note: 'Rút doanh thu cuối tuần',
        status: 'PENDING'
      })
    );
    expect(broadcastAdminEvent).toHaveBeenCalledWith(
      'withdrawal.created',
      expect.objectContaining({
        storeName: 'Quán Cơm Tấm Sài Gòn'
      })
    );
  });

  it('Chặn user thường (403) và cho phép Admin lọc danh sách yêu cầu rút tiền theo status/từ khóa/ngày/số tiền', async () => {
    const blockedRes = await request(app)
      .get('/api/v1/restaurants/admin/withdrawals')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(blockedRes.statusCode).toBe(403);

    const mockRows = [
      {
        _id: 'wd_1',
        code: 'WD-111222',
        storeName: 'Quán Phở A',
        requesterName: 'Lê Minh',
        amount: 500000,
        status: 'PENDING',
        requestedAt: new Date('2026-12-08T05:00:00Z')
      }
    ];

    WithdrawalRequest.countDocuments.mockResolvedValue(1);
    WithdrawalRequest.find
      .mockReturnValueOnce({
        sort: jest.fn().mockReturnValue({
          skip: jest.fn().mockReturnValue({
            limit: jest.fn().mockReturnValue({
              lean: jest.fn().mockResolvedValue(mockRows)
            })
          })
        })
      })
      .mockReturnValueOnce({
        select: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([
            { status: 'PENDING', amount: 500000 },
            { status: 'SUCCESS', amount: 250000 }
          ])
        })
      });

    const res = await request(app)
      .get('/api/v1/restaurants/admin/withdrawals')
      .query({
        status: 'PENDING',
        search: 'WD-111222',
        fromDate: '2026-12-01',
        toDate: '2026-12-08',
        minAmount: '200000',
        maxAmount: '1000000',
        page: 1,
        limit: 10
      })
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.total).toBe(1);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.summary).toEqual(
      expect.objectContaining({
        totalCount: 2,
        pendingCount: 1,
        pendingAmount: 500000,
        successCount: 1,
        successAmount: 250000
      })
    );

    const appliedFilter = WithdrawalRequest.countDocuments.mock.calls[0][0];
    expect(appliedFilter.status).toBe('PENDING');
    expect(appliedFilter.amount).toEqual({ $gte: 200000, $lte: 1000000 });
    expect(appliedFilter.requestedAt.$gte).toBeInstanceOf(Date);
    expect(appliedFilter.requestedAt.$lte).toBeInstanceOf(Date);
  });

  it('Admin từ chối yêu cầu rút tiền hoàn trả lại đúng số dư khả dụng và đồng bộ sổ cái quán', async () => {
    const mockDoc = {
      _id: 'wd_rej_1',
      requestId: 'WD_REJ_1',
      code: 'WD-998877',
      restaurantId: '65f900000000000000000002',
      storeName: 'Bún Bò Huế',
      amount: 400000,
      status: 'PENDING'
    };

    const mockStore = {
      _id: '65f900000000000000000002',
      name: 'Bún Bò Huế',
      ownerId: 'owner_wd_2',
      wallet: { availableBalance: 100000, pendingBalance: 0 },
      payouts: [{ id: 'WD_REJ_1', code: 'WD-998877', amount: 400000, status: 'PENDING' }],
      walletTransactions: [{ id: 'WD_REJ_1', code: 'WD-998877', type: 'WITHDRAWAL', amount: -400000, status: 'PENDING' }],
      notifications: [],
      save: jest.fn().mockResolvedValue(true)
    };

    WithdrawalRequest.findById.mockResolvedValue(mockDoc);
    WithdrawalRequest.findOneAndUpdate.mockResolvedValue({ ...mockDoc, status: 'REJECTED', adminNote: 'Sai STK' });
    Restaurant.findById.mockResolvedValue(mockStore);

    const res = await request(app)
      .patch('/api/v1/restaurants/admin/withdrawals/wd_rej_1/status')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'REJECTED', adminNote: 'Sai STK' });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(mockStore.wallet.availableBalance).toBe(500000);
    expect(mockStore.payouts[0].status).toBe('REJECTED');
    expect(mockStore.walletTransactions[0].type).toBe('ADJUSTMENT');
    expect(mockStore.walletTransactions[0].amount).toBe(400000);
    expect(mockStore.notifications[0].type).toBe('WALLET');
  });

  it('Admin xóa 1 yêu cầu PENDING (có hoàn tiền) và xóa hàng loạt nhiều yêu cầu', async () => {
    const pendingDoc = {
      _id: 'wd_del_1',
      requestId: 'WD_DEL_1',
      code: 'WD-555111',
      restaurantId: '65f900000000000000000003',
      storeName: 'Trà Sữa Mây',
      amount: 200000,
      status: 'PENDING'
    };
    const mockStore = {
      _id: '65f900000000000000000003',
      name: 'Trà Sữa Mây',
      ownerId: 'owner_wd_3',
      wallet: { availableBalance: 50000, pendingBalance: 0 },
      payouts: [{ id: 'WD_DEL_1', code: 'WD-555111', amount: 200000, status: 'PENDING' }],
      walletTransactions: [{ id: 'WD_DEL_1', code: 'WD-555111', type: 'WITHDRAWAL', amount: -200000, status: 'PENDING' }],
      notifications: [],
      save: jest.fn().mockResolvedValue(true)
    };

    WithdrawalRequest.findById.mockResolvedValue(pendingDoc);
    Restaurant.findById.mockResolvedValue(mockStore);
    WithdrawalRequest.deleteOne.mockResolvedValue({ deletedCount: 1 });

    const delRes = await request(app)
      .delete('/api/v1/restaurants/admin/withdrawals/wd_del_1')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(delRes.statusCode).toBe(200);
    expect(delRes.body.refunded).toBe(true);
    expect(mockStore.wallet.availableBalance).toBe(250000);
    expect(mockStore.payouts).toHaveLength(0);
    expect(WithdrawalRequest.deleteOne).toHaveBeenCalledWith({ _id: 'wd_del_1' });

    // Bulk delete 1 SUCCESS record (không hoàn tiền thêm)
    const successDoc = {
      _id: 'wd_del_2',
      requestId: 'WD_DEL_2',
      code: 'WD-666222',
      restaurantId: '65f900000000000000000003',
      storeName: 'Trà Sữa Mây',
      amount: 300000,
      status: 'SUCCESS'
    };
    WithdrawalRequest.find.mockResolvedValue([successDoc]);
    WithdrawalRequest.deleteMany.mockResolvedValue({ deletedCount: 1 });

    const bulkRes = await request(app)
      .post('/api/v1/restaurants/admin/withdrawals/bulk-delete')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ids: ['wd_del_2'], refundIfPending: true });

    expect(bulkRes.statusCode).toBe(200);
    expect(bulkRes.body.deletedCount).toBe(1);
    expect(bulkRes.body.refundedCount).toBe(0);
    expect(mockStore.wallet.availableBalance).toBe(250000);
  });
});
