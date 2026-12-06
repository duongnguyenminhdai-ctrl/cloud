const Voucher = require('../src/models/Voucher');
const voucherController = require('../src/controllers/voucherController');

jest.mock('../redis', () => ({
  getQuota: jest.fn().mockResolvedValue(null),
  setQuota: jest.fn().mockResolvedValue(true),
  decrQuota: jest.fn().mockResolvedValue(4),
  incrQuota: jest.fn().mockResolvedValue(5)
}));

const redisHelper = require('../redis');

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

describe('Restaurant Service - Voucher Preview, Internal Redeem/Release & Isolation', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
  });

  it('previewVoucher tính đúng giảm giá & min_order_value nhưng KHÔNG trừ quota', async () => {
    const findOneSpy = jest.spyOn(Voucher, 'findOne').mockResolvedValue({
      code: 'GIAM20K',
      discount_type: 'FIXED_AMOUNT',
      discount_value: 20000,
      min_order_value: 50000,
      usage_limit: 10,
      used_count: 3,
      issuer_type: 'PLATFORM',
      is_active: true
    });
    const updateSpy = jest.spyOn(Voucher, 'findOneAndUpdate');

    const req = {
      body: { voucher_code: 'giam20k', cart_total: 100000, store_id: 'rest_01' },
      user: { userId: 'usr_1' }
    };
    const res = createMockRes();
    await voucherController.previewVoucher(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.preview).toBe(true);
    expect(res.body.data.discount_amount).toBe(20000);
    expect(res.body.data.min_order_value).toBe(50000);
    expect(findOneSpy).toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();
    expect(redisHelper.decrQuota).not.toHaveBeenCalled();
  });

  it('internalRedeemVoucher & internalReleaseVoucher tăng/hoàn lượt nguyên tử đúng quy định', async () => {
    jest.spyOn(Voucher, 'findOne').mockResolvedValue({
      _id: 'vch_1',
      code: 'QUAN10',
      discount_type: 'PERCENTAGE',
      discount_value: 10,
      max_discount_amount: 30000,
      min_order_value: 0,
      usage_limit: 5,
      used_count: 1,
      issuer_type: 'STORE',
      store_id: 'rest_01',
      is_active: true
    });
    jest.spyOn(Voucher, 'findOneAndUpdate').mockResolvedValue({
      _id: 'vch_1',
      code: 'QUAN10',
      used_count: 2
    });
    jest.spyOn(Voucher, 'updateOne').mockResolvedValue({ modifiedCount: 1 });

    const redeemReq = {
      isInternalService: true,
      body: { voucher_code: 'QUAN10', cart_total: 100000, store_id: 'rest_01', userId: 'usr_1' }
    };
    const redeemRes = createMockRes();
    await voucherController.internalRedeemVoucher(redeemReq, redeemRes);
    expect(redeemRes.statusCode).toBe(200);
    expect(redeemRes.body.data.discount_amount).toBe(10000);

    const releaseReq = { isInternalService: true, body: { voucher_code: 'QUAN10' } };
    const releaseRes = createMockRes();
    await voucherController.internalReleaseVoucher(releaseReq, releaseRes);
    expect(releaseRes.statusCode).toBe(200);
    expect(releaseRes.body.success).toBe(true);
    expect(Voucher.updateOne).toHaveBeenCalledWith(
      { _id: 'vch_1', used_count: { $gt: 0 } },
      { $inc: { used_count: -1 } }
    );
  });

  it('previewVoucher chặn 403 nếu tài khoản khác cố dùng voucher cá nhân (user_id)', async () => {
    jest.spyOn(Voucher, 'findOne').mockResolvedValue({
      code: 'VIPONLY',
      discount_type: 'FIXED_AMOUNT',
      discount_value: 30000,
      min_order_value: 0,
      user_id: 'usr_owner_vip',
      is_active: true
    });

    const req = {
      body: { voucher_code: 'VIPONLY', cart_total: 100000 },
      user: { userId: 'usr_stranger' }
    };
    const res = createMockRes();
    await voucherController.previewVoucher(req, res);

    expect(res.statusCode).toBe(403);
    expect(res.body.success).toBe(false);
  });
});
