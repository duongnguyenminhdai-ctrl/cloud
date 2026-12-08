jest.mock('../src/rabbitmq', () => ({
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn().mockResolvedValue(true),
  DEFAULT_EXCHANGE: 'food_order_topic'
}));

jest.mock('../src/models/Payment', () => ({
  findOne: jest.fn().mockResolvedValue(null),
  findOneAndUpdate: jest.fn().mockResolvedValue({ status: 'PENDING' })
}));

const Payment = require('../src/models/Payment');
const { publishEvent } = require('../src/rabbitmq');
const { handleOrderCreatedPayment } = require('../src/workers/paymentEventWorker');

describe('Payment Service - paymentEventWorker Hardening', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('Tự xác nhận SUCCESS cho đơn 0đ hợp lệ và PENDING cho VNPAY', async () => {
    const zeroRes = await handleOrderCreatedPayment({
      orderId: 'ord_zero_pay_1',
      totalPrice: 0,
      paymentMethod: 'VNPAY'
    });
    expect(zeroRes.status).toBe('SUCCESS');
    expect(Payment.findOneAndUpdate).toHaveBeenCalled();

    const vnpRes = await handleOrderCreatedPayment({
      orderId: 'ord_vnp_pay_2',
      totalPrice: 80000,
      paymentMethod: 'VNPAY'
    });
    expect(vnpRes.status).toBe('PENDING');
  });

  it('Phát order.paid COD_PENDING cho đơn COD và từ chối (payment.failed) với phương thức lạ MOCK', async () => {
    const codRes = await handleOrderCreatedPayment({
      orderId: 'ord_cod_pay_3',
      totalPrice: 65000,
      paymentMethod: 'COD'
    });
    expect(codRes.status).toBe('COD_PENDING');
    expect(publishEvent).toHaveBeenCalledWith(
      'food_order_topic',
      'order.paid',
      expect.objectContaining({ orderId: 'ord_cod_pay_3', paymentMethod: 'COD', isCod: true })
    );

    const mockRes = await handleOrderCreatedPayment({
      orderId: 'ord_hack_mock_4',
      totalPrice: 65000,
      paymentMethod: 'MOCK'
    });
    expect(mockRes.status).toBe('FAILED');
    expect(publishEvent).toHaveBeenCalledWith(
      'food_order_topic',
      'payment.failed',
      expect.objectContaining({ orderId: 'ord_hack_mock_4', status: 'FAILED' })
    );
  });
});
