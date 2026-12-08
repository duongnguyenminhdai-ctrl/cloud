jest.mock('../src/config/redis', () => ({
  setQuota: jest.fn().mockResolvedValue(true)
}));

jest.mock('../src/models/Voucher');
jest.mock('../src/models/CustomerNotification', () => ({
  findOne: jest.fn().mockResolvedValue(null),
  create: jest.fn().mockImplementation(async (doc) => ({ _id: 'notif_cancel_1', ...doc }))
}));
jest.mock('../src/models/Restaurant', () => ({
  findById: jest.fn()
}));
jest.mock('../src/utils/realtimeHub', () => ({
  emitStoreUpdate: jest.fn(),
  broadcastAdminEvent: jest.fn(),
  emitUserEvent: jest.fn()
}));
jest.mock('../src/rabbitmq', () => ({
  consumeEvent: jest.fn()
}));

const { setQuota } = require('../src/config/redis');
const Voucher = require('../src/models/Voucher');
const CustomerNotification = require('../src/models/CustomerNotification');
const { emitUserEvent } = require('../src/utils/realtimeHub');
const { consumeEvent } = require('../src/rabbitmq');
const { startVoucherIncentiveWorker, startRealtimeOrderRelayWorker } = require('../src/workers/voucherIncentiveWorker');

describe('Voucher Incentive Worker - Event-Driven RabbitMQ Consumer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('Tự động tạo voucher SORRY-XXXXXX giảm 20% khi rating <= 2', async () => {
    let capturedCallback = null;
    consumeEvent.mockImplementation((exchange, queue, key, callback) => {
      capturedCallback = callback;
    });

    await startVoucherIncentiveWorker();

    expect(consumeEvent).toHaveBeenCalledWith(
      'foodfast_events',
      'q.voucher_incentive',
      'review.submitted',
      expect.any(Function)
    );

    // Kích hoạt callback với rating = 1
    const mockSave = jest.fn().mockResolvedValue(true);
    Voucher.mockImplementation((data) => ({
      ...data,
      save: mockSave
    }));

    await capturedCallback({
      user_id: 'user_sad_01',
      store_id: 'store_001',
      rating: 1
    });

    expect(mockSave).toHaveBeenCalled();
    expect(setQuota).toHaveBeenCalledWith(expect.stringMatching(/^voucher:quota:SORRY-/), 1);
  });

  it('Tự động tạo voucher THANKYOU-XXXXXX giảm 10% khi rating === 5', async () => {
    let capturedCallback = null;
    consumeEvent.mockImplementation((exchange, queue, key, callback) => {
      capturedCallback = callback;
    });

    await startVoucherIncentiveWorker();

    const mockSave = jest.fn().mockResolvedValue(true);
    Voucher.mockImplementation((data) => ({
      ...data,
      save: mockSave
    }));

    await capturedCallback({
      user_id: 'user_happy_01',
      store_id: 'store_001',
      rating: 5
    });

    expect(mockSave).toHaveBeenCalled();
    expect(setQuota).toHaveBeenCalledWith(expect.stringMatching(/^voucher:quota:THANKYOU-/), 1);
  });

  it('Relay Worker phát coins.updated và thông báo hoàn Xu VNPay khi nhận order.cancelled', async () => {
    const callbacks = {};
    consumeEvent.mockImplementation((exchange, queue, key, callback) => {
      callbacks[key] = callback;
    });

    await startRealtimeOrderRelayWorker();
    expect(callbacks['order.cancelled']).toEqual(expect.any(Function));

    await callbacks['order.cancelled'](
      {
        orderId: 'ord_vnpay_cancel_99',
        restaurantId: 'store_99',
        restaurantName: 'Bún Bò Huế',
        customerId: 'cust_99',
        status: 'CANCELLED',
        cancelledBy: 'CUSTOMER',
        paymentMethod: 'VNPAY',
        paymentStatus: 'REFUNDED',
        vnpayRefundedToCoins: true,
        vnpayRefundCoinsAmount: 66000,
        newCoinsBalance: 86000,
        refundedCoinsTotal: 66000
      },
      { fields: { routingKey: 'order.cancelled' } }
    );

    expect(emitUserEvent).toHaveBeenCalledWith(
      'cust_99',
      'coins.updated',
      expect.objectContaining({
        newCoinsBalance: 86000,
        refundedCoinsTotal: 66000,
        orderId: 'ord_vnpay_cancel_99'
      })
    );
    expect(CustomerNotification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'cust_99',
        orderId: 'ord_vnpay_cancel_99',
        type: 'COINS_REWARD',
        rewardCoins: 66000
      })
    );
  });
});

