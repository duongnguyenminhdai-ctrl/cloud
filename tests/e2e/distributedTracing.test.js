const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.resolve(__dirname, '../..');

function requestApp(app, { method = 'GET', url = '/health', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: url,
          method,
          headers: { Connection: 'close', ...headers }
        },
        (res) => {
          let raw = '';
          res.on('data', (chunk) => {
            raw += chunk;
          });
          res.on('end', () => {
            server.close(() => {
              resolve({ status: res.statusCode, headers: res.headers, body: raw });
            });
          });
        }
      );
      req.on('error', (err) => {
        server.close(() => reject(err));
      });
      req.end();
    });
  });
}

describe('Distributed Tracing (X-Correlation-Id xuyên suốt 5 Microservices + RabbitMQ + Gateway + Frontend)', () => {
  const services = [
    'auth-service',
    'restaurant-service',
    'order-service',
    'payment-service',
    'delivery-service'
  ];

  test('Cả 5 microservices đều echo X-Correlation-Id hợp lệ, tự sinh ff-... khi thiếu, loại bỏ header độc hại và expose qua CORS', async () => {
    for (const svc of services) {
      const app = require(path.join(ROOT, 'services', svc, 'app'));
      const customId = `ff-trace-${svc}-2026`;

      // 1. Echo đúng X-Correlation-Id truyền từ caller + expose CORS header
      const resCustom = await requestApp(app, {
        url: '/health',
        headers: {
          Origin: 'https://lmh.id.vn',
          'X-Correlation-Id': customId
        }
      });
      expect(resCustom.status).toBe(200);
      expect(resCustom.headers['x-correlation-id']).toBe(customId);
      expect(String(resCustom.headers['access-control-expose-headers'] || '').toLowerCase()).toContain(
        'x-correlation-id'
      );

      // 2. Tự sinh mã ff-... nếu không có header gửi lên
      const resAuto = await requestApp(app, { url: '/health' });
      expect(resAuto.status).toBe(200);
      expect(resAuto.headers['x-correlation-id']).toMatch(/^ff-[a-zA-Z0-9-]{8,}$/);

      // 3. Từ chối giá trị chứa ký tự lạ/injection và thay bằng mã sinh mới an toàn
      const resSanitized = await requestApp(app, {
        url: '/health',
        headers: { 'X-Correlation-Id': 'bad id <script>alert(1)</script>' }
      });
      expect(resSanitized.status).toBe(200);
      expect(resSanitized.headers['x-correlation-id']).toMatch(/^ff-[a-zA-Z0-9-]{8,}$/);
      expect(resSanitized.headers['x-correlation-id']).not.toContain('<script>');
    }
  }, 30000);

  test('AsyncLocalStorage lan truyền X-Correlation-Id từ HTTP -> Internal HTTP fetch và từ RabbitMQ publishEvent -> consumeEvent -> downstream HTTP', async () => {
    const orderCorr = require(path.join(ROOT, 'services/order-service/src/utils/correlation'));
    const delivCorr = require(path.join(ROOT, 'services/delivery-service/src/utils/correlation'));

    const traceId = 'ff-e2e-trace-99887766';

    // 1. Kiểm tra getCorrelationHeaders bên trong AsyncLocalStorage context
    await orderCorr.runWithCorrelationId(traceId, async () => {
      const headers = orderCorr.getCorrelationHeaders({ 'Content-Type': 'application/json' });
      expect(headers['x-correlation-id']).toBe(traceId);
    });
    expect(orderCorr.getCorrelationId()).toBeNull();

    // 2. Mô phỏng end-to-end RabbitMQ: order-service publishEvent trong ngữ cảnh traceId -> delivery-service consumeEvent nhận lại đúng traceId và gọi downstream HTTP
    jest.resetModules();
    const publishedMessages = [];
    let registeredConsumerFn = null;

    const mockChannel = {
      prefetch: jest.fn(),
      on: jest.fn(),
      assertExchange: jest.fn().mockResolvedValue({}),
      assertQueue: jest.fn().mockResolvedValue({ queue: 'delivery_order_ready_queue' }),
      bindQueue: jest.fn().mockResolvedValue({}),
      publish: jest.fn((exchange, routingKey, content, options) => {
        publishedMessages.push({ exchange, routingKey, content, properties: options });
        return true;
      }),
      consume: jest.fn(async (_q, onMsg) => {
        registeredConsumerFn = onMsg;
      }),
      ack: jest.fn(),
      nack: jest.fn()
    };
    const mockConn = {
      on: jest.fn(),
      createChannel: jest.fn().mockResolvedValue(mockChannel)
    };

    const orderAmqpPath = require.resolve('amqplib', {
      paths: [path.join(ROOT, 'services/order-service')]
    });
    const deliveryAmqpPath = require.resolve('amqplib', {
      paths: [path.join(ROOT, 'services/delivery-service')]
    });
    const orderAmqp = require(orderAmqpPath);
    const deliveryAmqp = require(deliveryAmqpPath);
    const spyOrderConnect = jest.spyOn(orderAmqp, 'connect').mockResolvedValue(mockConn);
    const spyDeliveryConnect = jest.spyOn(deliveryAmqp, 'connect').mockResolvedValue(mockConn);

    const orderRabbit = require(path.join(ROOT, 'services/order-service/src/rabbitmq'));
    const orderCorrelationFresh = require(path.join(ROOT, 'services/order-service/src/utils/correlation'));
    const deliveryRabbit = require(path.join(ROOT, 'services/delivery-service/src/rabbitmq'));
    const deliveryCorrelationFresh = require(path.join(ROOT, 'services/delivery-service/src/utils/correlation'));

    try {
      await orderRabbit.connectRabbitMQ('amqp://mock');
      await deliveryRabbit.connectRabbitMQ('amqp://mock');

      await orderCorrelationFresh.runWithCorrelationId(traceId, async () => {
        await orderRabbit.publishEvent('food_order_topic', 'order.ready', {
          orderId: 'ord_trace_01',
          status: 'FINDING_DRIVER'
        });
      });

      expect(publishedMessages).toHaveLength(1);
      const amqpMsg = publishedMessages[0];
      expect(amqpMsg.properties.correlationId).toBe(traceId);
      expect(amqpMsg.properties.headers['x-correlation-id']).toBe(traceId);

      // Đăng ký consumer trên delivery-service và phát lại đúng message vừa publish
      let observedConsumerCid = null;
      let observedDownstreamHeaders = null;
      await deliveryRabbit.consumeEvent(
        'food_order_topic',
        'delivery_order_ready_queue',
        'order.ready',
        async () => {
          observedConsumerCid = deliveryCorrelationFresh.getCorrelationId();
          observedDownstreamHeaders = deliveryCorrelationFresh.getCorrelationHeaders({
            'x-internal-service-key': 'secret'
          });
        }
      );

      expect(typeof registeredConsumerFn).toBe('function');
      await registeredConsumerFn(amqpMsg);

      expect(observedConsumerCid).toBe(traceId);
      expect(observedDownstreamHeaders['x-correlation-id']).toBe(traceId);
      expect(mockChannel.ack).toHaveBeenCalledWith(amqpMsg);

      // Đảm bảo delivCorr không rò rỉ context ra ngoài sau khi consumer xử lý xong
      expect(delivCorr.getCorrelationId()).toBeNull();
    } finally {
      spyOrderConnect.mockRestore();
      spyDeliveryConnect.mockRestore();
    }
  }, 20000);

  test('Frontend client.js, Gateway nginx.conf hỗ trợ đầy đủ X-Correlation-Id và giữ nguyên 0 cross-service imports', () => {
    const clientJs = fs.readFileSync(path.join(ROOT, 'frontend/src/api/client.js'), 'utf8');
    expect(clientJs).toContain('X-Correlation-Id');
    expect(clientJs).toContain('createWebCorrelationId');

    const gatewayConf = fs.readFileSync(path.join(ROOT, 'gateway/nginx.conf'), 'utf8');
    expect(gatewayConf).toContain('X-Correlation-Id');
    expect(gatewayConf).toContain('cid="$http_x_correlation_id"');

    for (const svc of services) {
      expect(fs.existsSync(path.join(ROOT, 'services', svc, 'src/utils/correlation.js'))).toBe(true);
    }
  });
});
