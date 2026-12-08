const fs = require('fs');
const path = require('path');
const http = require('http');
const request = require('supertest');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_123';
process.env.INTERNAL_SERVICE_SECRET = process.env.INTERNAL_SERVICE_SECRET || 'internal_test_secret_key';

const ROOT = path.resolve(__dirname, '../..');

describe('RabbitMQ Environment Isolation & Direct HTTP Payment->Order Sync', () => {
  const origPrefix = process.env.RABBITMQ_PREFIX;

  afterEach(() => {
    if (origPrefix === undefined) delete process.env.RABBITMQ_PREFIX;
    else process.env.RABBITMQ_PREFIX = origPrefix;
  });

  test('Cả 4 microservices rabbitmq.js đều hỗ trợ RABBITMQ_PREFIX để cô lập exchange/queue khỏi Render', () => {
    const services = ['order-service', 'payment-service', 'restaurant-service', 'delivery-service'];

    delete process.env.RABBITMQ_PREFIX;
    for (const svc of services) {
      const mq = require(`../../services/${svc}/src/rabbitmq`);
      expect(typeof mq.resolveExchangeName).toBe('function');
      expect(typeof mq.resolveQueueName).toBe('function');
      expect(mq.resolveExchangeName('food_order_topic')).toBe('food_order_topic');
      expect(mq.resolveQueueName('order_payment_success_queue')).toBe('order_payment_success_queue');
    }

    process.env.RABBITMQ_PREFIX = 'aws';
    for (const svc of services) {
      const mq = require(`../../services/${svc}/src/rabbitmq`);
      expect(mq.resolveExchangeName('food_order_topic')).toBe('aws.food_order_topic');
      expect(mq.resolveExchangeName('foodfast_events')).toBe('aws.foodfast_events');
      expect(mq.resolveExchangeName('aws.food_order_topic')).toBe('aws.food_order_topic');
      expect(mq.resolveQueueName('order_payment_success_queue')).toBe('aws.order_payment_success_queue');
      expect(mq.resolveQueueName('q.restaurant_rt_order_created')).toBe('aws.q.restaurant_rt_order_created');
    }

    const ecsYaml = fs.readFileSync(path.join(ROOT, 'aws/02-ecs-services.yaml'), 'utf8');
    const matches = ecsYaml.match(/Name:\s*RABBITMQ_PREFIX/g) || [];
    expect(matches.length).toBeGreaterThanOrEqual(4);
  });

  test('PATCH /api/v1/orders/internal/:id/sync-payment-status cập nhật ngay paymentStatus=PAID để đơn hiện lên Dashboard Chủ quán kể cả khi RabbitMQ bị nghẽn', async () => {
    const Order = require('../../services/order-service/src/models/Order');
    const orderApp = require('../../services/order-service/app');

    // Chặn gọi trái phép không có internal key
    const unauth = await request(orderApp)
      .patch('/api/v1/orders/internal/507f1f77bcf86cd799439099/sync-payment-status')
      .send({ paymentStatus: 'PAID' });
    expect(unauth.statusCode).toBe(401);

    // Mock Order.findOneAndUpdate cập nhật paymentStatus -> PAID, giữ nguyên status: PENDING (Phương án B)
    const fakeOrder = {
      _id: '507f1f77bcf86cd799439099',
      restaurantId: '6b17b0d010b88329720164f8',
      customerId: '6aef35b4fbb017f19da7c948',
      status: 'PENDING',
      paymentMethod: 'VNPAY',
      paymentStatus: 'PAID',
      totalPrice: 138000
    };
    const spy = jest.spyOn(Order, 'findOneAndUpdate').mockResolvedValue(fakeOrder);

    try {
      const okRes = await request(orderApp)
        .patch('/api/v1/orders/internal/507f1f77bcf86cd799439099/sync-payment-status')
        .set('x-internal-service-key', process.env.INTERNAL_SERVICE_SECRET)
        .send({ paymentStatus: 'PAID', transactionId: '15763175' });

      expect(okRes.statusCode).toBe(200);
      expect(okRes.body.success).toBe(true);
      expect(okRes.body.data.paymentStatus).toBe('PAID');
      expect(okRes.body.data.status).toBe('PENDING');
      expect(spy).toHaveBeenCalledWith(
        { _id: '507f1f77bcf86cd799439099', status: { $ne: 'CANCELLED' } },
        expect.objectContaining({
          $set: expect.objectContaining({ paymentStatus: 'PAID' })
        }),
        { new: true }
      );
    } finally {
      spy.mockRestore();
    }
  });

  test('paymentController.syncOrderPaymentStatusInternal gọi thẳng sang order-service internal API để đồng bộ PAID tức thì', async () => {
    const paymentController = require('../../services/payment-service/src/controllers/paymentController');
    expect(typeof paymentController.syncOrderPaymentStatusInternal).toBe('function');

    let receivedBody = null;
    let receivedKey = null;
    const srv = http.createServer((req, res) => {
      receivedKey = req.headers['x-internal-service-key'];
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        receivedBody = JSON.parse(raw || '{}');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, data: { _id: '507f1f77bcf86cd799439099', paymentStatus: 'PAID' } }));
      });
    });

    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const prevOrderUrl = process.env.ORDER_SERVICE_URL;
    process.env.ORDER_SERVICE_URL = `http://127.0.0.1:${port}`;

    try {
      const synced = await paymentController.syncOrderPaymentStatusInternal('507f1f77bcf86cd799439099', 'PAID', {
        transactionId: '15763175'
      });
      expect(synced).toBe(true);
      expect(receivedKey).toBe(process.env.INTERNAL_SERVICE_SECRET);
      expect(receivedBody).toMatchObject({
        paymentStatus: 'PAID',
        transactionId: '15763175'
      });
    } finally {
      if (prevOrderUrl === undefined) delete process.env.ORDER_SERVICE_URL;
      else process.env.ORDER_SERVICE_URL = prevOrderUrl;
      await new Promise((r) => srv.close(r));
    }
  });
});
