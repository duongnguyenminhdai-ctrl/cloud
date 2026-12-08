jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

jest.mock('../src/services/deliveryStateMachine', () => ({
  acceptDeliveryJob: jest.fn(),
  pickUpDeliveryJob: jest.fn(),
  completeDeliveryJob: jest.fn(),
  updateOrderDirectly: jest.fn().mockResolvedValue(true),
  findDeliveryByAnyId: jest.fn().mockResolvedValue(null),
  DEFAULT_SIMULATED_DRIVER: { name: 'Driver Test', vehicle: 'Wave', phone: '0900000000' }
}));

const Delivery = require('../src/models/Delivery');
const { handleOrderReady } = require('../src/workers/deliveryWorker');

describe('Delivery Service - inFlightOrderIds Race Condition Deduplication', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('Chống tạo đúp bản ghi Delivery khi 2 event order.ready cho cùng 1 orderId đến đồng thời', async () => {
    let savedCount = 0;
    jest.spyOn(Delivery, 'findOne').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 25));
      return savedCount > 0 ? { _id: 'del_existing_1', status: 'FINDING_DRIVER' } : null;
    });
    jest.spyOn(Delivery.prototype, 'save').mockImplementation(async function () {
      savedCount += 1;
      this._id = `del_${savedCount}`;
      return this;
    });

    const [first, second] = await Promise.all([
      handleOrderReady({ orderId: 'ord_concurrent_01', restaurantName: 'Quán A', deliveryAddress: 'Q1' }),
      handleOrderReady({ orderId: 'ord_concurrent_01', restaurantName: 'Quán A', deliveryAddress: 'Q1' })
    ]);

    expect(savedCount).toBe(1);
    expect(first).toBeTruthy();
    expect(second).toBeNull();
  });
});
