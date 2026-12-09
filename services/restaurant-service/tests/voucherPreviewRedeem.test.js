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

  it('getVouchers lọc bỏ voucher đã hết lượt (used_count >= usage_limit) và kiểm tra start_date <= now trong query', async () => {
    let capturedQuery = null;
    jest.spyOn(Voucher, 'find').mockImplementation((query) => {
      capturedQuery = query;
      return {
        sort: jest.fn().mockResolvedValue([
          { code: 'ACTIVE10', issuer_type: 'PLATFORM', usage_limit: 100, used_count: 10, is_active: true },
          { code: 'SOLDOUT', issuer_type: 'STORE', usage_limit: 5, used_count: 5, is_active: true },
          { code: 'UNLIMITED', issuer_type: 'PLATFORM', usage_limit: 0, used_count: 99, is_active: true }
        ])
      };
    });

    const req = { query: { all: 'true' }, user: null };
    const res = createMockRes();
    await voucherController.getVouchers(req, res);

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.map((v) => v.code)).toEqual(['ACTIVE10', 'UNLIMITED']);
    expect(res.body.count).toBe(2);
    // Đảm bảo query Mongo kiểm tra cả start_date lẫn end_date
    const andClauses = capturedQuery?.$and || [];
    const hasStartDateCheck = andClauses.some((clause) =>
      Array.isArray(clause.$or) && clause.$or.some((item) => Object.prototype.hasOwnProperty.call(item, 'start_date'))
    );
    const hasEndDateCheck = andClauses.some((clause) =>
      Array.isArray(clause.$or) && clause.$or.some((item) => Object.prototype.hasOwnProperty.call(item, 'end_date'))
    );
    expect(hasStartDateCheck).toBe(true);
    expect(hasEndDateCheck).toBe(true);
  });

  it('createVoucher cho mã PLATFORM phát sự kiện SSE voucher.updated lên kênh public và admin', async () => {
    const EventEmitter = require('events');
    const realtimeHub = require('../src/utils/realtimeHub');

    const createSseClient = (channels) => {
      const sseReq = new EventEmitter();
      const chunks = [];
      const sseRes = new EventEmitter();
      sseRes.writableEnded = false;
      sseRes.destroyed = false;
      sseRes.writeHead = jest.fn();
      sseRes.write = jest.fn((chunk) => chunks.push(String(chunk)));
      realtimeHub.subscribe(sseReq, sseRes, channels);
      return { sseReq, chunks };
    };

    const publicClient = createSseClient(['public']);
    const adminClient = createSseClient(['admin']);

    try {
      jest.spyOn(Voucher, 'findOne').mockResolvedValue(null);
      jest.spyOn(Voucher.prototype, 'save').mockImplementation(function () {
        return Promise.resolve(this);
      });

      const req = {
        body: {
          code: 'SUMMER25',
          title: 'Giảm 25k',
          issuer_type: 'PLATFORM',
          discount_type: 'FIXED_AMOUNT',
          discount_value: 25000,
          usage_limit: 100
        },
        user: { userId: 'admin_1', role: 'ADMIN' }
      };
      const res = createMockRes();
      await voucherController.createVoucher(req, res);

      expect(res.statusCode).toBe(201);
      const publicLog = publicClient.chunks.join('');
      const adminLog = adminClient.chunks.join('');
      expect(publicLog).toContain('event: voucher.updated');
      expect(publicLog).toContain('"code":"SUMMER25"');
      expect(adminLog).toContain('event: voucher.updated');
      expect(adminLog).toContain('"code":"SUMMER25"');
    } finally {
      publicClient.sseReq.emit('close');
      adminClient.sseReq.emit('close');
    }
  });

  it('previewVoucher tách đúng voucher giảm phí ship (FREESHIP50 & FREE_SHIPPING), chặn trần theo shipping_fee và giữ nguyên FREESHIP50K giảm món', async () => {
    // 1. Mã FREESHIP50 kiểu cũ trong DB (FIXED_AMOUNT 15k) -> tự nhận diện SHIPPING, trừ vào phí ship 24k, không trừ tiền món 70k
    jest.spyOn(Voucher, 'findOne').mockResolvedValueOnce({
      code: 'FREESHIP50',
      title: 'Freeship 15.000đ cho đơn từ 50.000đ',
      issuer_type: 'PLATFORM',
      discount_type: 'FIXED_AMOUNT',
      discount_value: 15000,
      min_order_value: 50000,
      usage_limit: 500,
      used_count: 10,
      is_active: true
    });
    const res1 = createMockRes();
    await voucherController.previewVoucher(
      { body: { voucher_code: 'FREESHIP50', cart_total: 70000, shipping_fee: 24000 }, user: { userId: 'u1' } },
      res1
    );
    expect(res1.statusCode).toBe(200);
    expect(res1.body.data.apply_to).toBe('SHIPPING');
    expect(res1.body.data.is_shipping_voucher).toBe(true);
    expect(res1.body.data.shipping_discount).toBe(15000);
    expect(res1.body.data.food_discount).toBe(0);
    expect(res1.body.data.final_total).toBe(70000);

    // 2. Mã FREE_SHIPPING 20k áp cho đơn có phí ship 16k -> chỉ giảm tối đa đúng 16k phí ship
    jest.spyOn(Voucher, 'findOne').mockResolvedValueOnce({
      code: 'SHIP0D',
      title: 'Miễn phí giao tối đa 20.000đ',
      issuer_type: 'PLATFORM',
      discount_type: 'FREE_SHIPPING',
      apply_to: 'SHIPPING',
      discount_value: 20000,
      min_order_value: 0,
      usage_limit: 100,
      used_count: 0,
      is_active: true
    });
    const res2 = createMockRes();
    await voucherController.previewVoucher(
      { body: { voucher_code: 'SHIP0D', cart_total: 70000, shipping_fee: 16000 }, user: { userId: 'u1' } },
      res2
    );
    expect(res2.statusCode).toBe(200);
    expect(res2.body.data.apply_to).toBe('SHIPPING');
    expect(res2.body.data.shipping_discount).toBe(16000);
    expect(res2.body.data.discount_amount).toBe(16000);

    // 3. Mã FREESHIP50K (PERCENTAGE 50% tối đa 50k) vẫn là voucher giảm tiền món ăn (ORDER)
    jest.spyOn(Voucher, 'findOne').mockResolvedValueOnce({
      code: 'FREESHIP50K',
      title: 'Đại Tiệc FoodFast - Giảm 50%',
      issuer_type: 'PLATFORM',
      discount_type: 'PERCENTAGE',
      discount_value: 50,
      max_discount_amount: 50000,
      min_order_value: 0,
      usage_limit: 1000,
      used_count: 0,
      is_active: true
    });
    const res3 = createMockRes();
    await voucherController.previewVoucher(
      { body: { voucher_code: 'FREESHIP50K', cart_total: 70000, shipping_fee: 24000 }, user: { userId: 'u1' } },
      res3
    );
    expect(res3.statusCode).toBe(200);
    expect(res3.body.data.apply_to).toBe('ORDER');
    expect(res3.body.data.is_shipping_voucher).toBe(false);
    expect(res3.body.data.food_discount).toBe(35000);
    expect(res3.body.data.shipping_discount).toBe(0);
    expect(res3.body.data.final_total).toBe(35000);
  });
});
