const amqp = require('amqplib');
const crypto = require('crypto');
const {
  CORRELATION_HEADER,
  getCorrelationId,
  resolveCorrelationId,
  runWithCorrelationId
} = require('./utils/correlation');

function getAmqpHmacSecret() {
  return process.env.INTERNAL_SERVICE_SECRET || process.env.JWT_SECRET || '';
}

function signAmqpPayload(rawString) {
  const secret = getAmqpHmacSecret();
  if (!secret) return null;
  return crypto.createHmac('sha256', secret).update(rawString, 'utf8').digest('hex');
}

function verifyAmqpPayload(rawString, receivedSig) {
  const secret = getAmqpHmacSecret();
  if (!secret) return true;
  if (!receivedSig) {
    return process.env.RABBITMQ_STRICT_HMAC !== 'true';
  }
  try {
    const expected = crypto.createHmac('sha256', secret).update(rawString, 'utf8').digest('hex');
    const a = Buffer.from(String(receivedSig), 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

const DEFAULT_EXCHANGE = 'food_order_topic';
const DEFAULT_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';

function getRabbitPrefix() {
  return String(process.env.RABBITMQ_PREFIX || '').trim().replace(/\.+$/, '');
}

function resolveExchangeName(exchange = DEFAULT_EXCHANGE) {
  const base = String(exchange || DEFAULT_EXCHANGE).trim();
  const prefix = getRabbitPrefix();
  if (!prefix || base.startsWith(`${prefix}.`)) return base;
  return `${prefix}.${base}`;
}

function resolveQueueName(queueName = '') {
  const base = String(queueName || '').trim();
  const prefix = getRabbitPrefix();
  if (!prefix || !base || base.startsWith(`${prefix}.`)) return base;
  return `${prefix}.${base}`;
}

let connection = null;
let channel = null;
let isConnecting = false;
let currentUrl = DEFAULT_URL;
let reconnectTimer = null;

// Danh sách lưu trữ các consumer đã đăng ký để tự động bind lại khi reconnect
const registeredConsumers = [];

/**
 * Che giấu thông tin mật khẩu trong URL khi log ra console
 */
function maskUrl(url) {
  try {
    const u = new URL(url);
    if (u.password) u.password = '******';
    return u.toString();
  } catch {
    return url.replace(/:([^:@]+)@/, ':******@');
  }
}

/**
 * 1. Kết nối RabbitMQ / CloudAMQP với hỗ trợ amqps:// (TLS/SSL) và auto-reconnect
 * @param {string} url - Chuỗi kết nối RabbitMQ AMQP / AMQPS
 * @returns {Promise<{connection: any, channel: any}>}
 */
async function connectRabbitMQ(url = DEFAULT_URL) {
  if (connection && channel) {
    return { connection, channel };
  }

  if (isConnecting) {
    // Đang trong tiến trình kết nối, chờ kết nối xong
    return new Promise((resolve) => {
      const checkInterval = setInterval(() => {
        if (connection && channel) {
          clearInterval(checkInterval);
          resolve({ connection, channel });
        }
      }, 500);
    });
  }

  currentUrl = url || process.env.RABBITMQ_URL || DEFAULT_URL;
  isConnecting = true;

  try {
    const isCloudAMQPS = currentUrl.startsWith('amqps://');
    console.log(`[RabbitMQ] ⏳ Đang kết nối tới ${isCloudAMQPS ? 'CloudAMQP (TLS amqps)' : 'RabbitMQ'}: ${maskUrl(currentUrl)}...`);

    // Tùy chọn kết nối tối ưu cho CloudAMQP (heartbeat 60s giữ kết nối qua NAT/Load Balancer)
    const connectOptions = {
      heartbeat: 60,
      clientProperties: {
        connection_name: `food-delivery-service-${process.pid}`
      }
    };

    connection = await amqp.connect(currentUrl, connectOptions);

    connection.on('error', (err) => {
      console.error('[RabbitMQ] ⚠️ Lỗi kết nối (Connection Error):', err.message);
    });

    connection.on('close', () => {
      console.warn('[RabbitMQ] 🔌 Mất kết nối tới RabbitMQ/CloudAMQP! Sẽ tự động kết nối lại sau 5 giây...');
      connection = null;
      channel = null;
      isConnecting = false;

      if (!reconnectTimer && process.env.NODE_ENV !== 'test') {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          connectRabbitMQ(currentUrl).catch(() => {});
        }, 5000);
      }
    });

    channel = await connection.createChannel();
    channel.prefetch(1); // Fair dispatch: mỗi consumer chỉ xử lý 1 message tại một thời điểm

    channel.on('error', (err) => {
      console.error('[RabbitMQ] ⚠️ Lỗi kênh (Channel Error):', err.message);
    });

    channel.on('close', () => {
      console.warn('[RabbitMQ] ⚠️ Channel bị đóng.');
      channel = null;
    });

    console.log('[RabbitMQ] ✅ Kết nối thành công tới Message Broker & đã khởi tạo Channel!');
    isConnecting = false;

    // Tự động khôi phục lại các consumer đã đăng ký trước đó
    for (const consumer of registeredConsumers) {
      await setupConsumer(consumer);
    }

    return { connection, channel };
  } catch (error) {
    console.error(`[RabbitMQ] ❌ Kết nối thất bại (${maskUrl(currentUrl)}): ${error.message}. Đang thử lại sau 5 giây...`);
    connection = null;
    channel = null;
    isConnecting = false;

    if (!reconnectTimer && process.env.NODE_ENV !== 'test') {
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        connectRabbitMQ(currentUrl).catch(() => {});
      }, 5000);
    }

    return { connection: null, channel: null };
  }
}

/**
 * Lấy channel hiện tại hoặc kích hoạt kết nối nếu chưa có
 */
async function getChannel() {
  if (!channel) {
    await connectRabbitMQ(currentUrl);
  }
  if (!channel) {
    throw new Error('[RabbitMQ] Chưa thể lấy Channel do chưa kết nối được tới server.');
  }
  return channel;
}

/**
 * 2. Bắn (publish) sự kiện lên RabbitMQ Exchange (Topic)
 * @param {string} exchange - Tên exchange (mặc định: food_order_topic)
 * @param {string} routingKey - Routing key của sự kiện (ví dụ: order.created)
 * @param {object} data - Dữ liệu sự kiện
 * @returns {Promise<boolean>}
 */
async function publishEvent(exchange = DEFAULT_EXCHANGE, routingKey, data) {
  try {
    const ch = await getChannel();
    const resolvedExchange = resolveExchangeName(exchange);

    // Khởi tạo exchange dạng topic, bền vững (durable: true)
    await ch.assertExchange(resolvedExchange, 'topic', { durable: true });

    const rawString = JSON.stringify(data);
    const payload = Buffer.from(rawString);
    const sig = signAmqpPayload(rawString);
    const correlationId = getCorrelationId() || resolveCorrelationId(data?.correlationId);
    const headers = {
      ...(sig ? { 'x-foodfast-sig': sig } : {}),
      [CORRELATION_HEADER]: correlationId
    };
    const published = ch.publish(resolvedExchange, routingKey, payload, {
      persistent: true, // Tin nhắn lưu trên disk phòng khi broker restart
      contentType: 'application/json',
      timestamp: Date.now(),
      correlationId,
      headers
    });

    console.log(`[RabbitMQ] [cid=${correlationId}] 📤 Đã bắn sự kiện [${routingKey}] lên exchange [${resolvedExchange}]:`, data);
    return published;
  } catch (error) {
    console.error(`[RabbitMQ] ❌ Lỗi khi bắn sự kiện [${routingKey}]:`, error.message);
    throw error;
  }
}

/**
 * Thiết lập lắng nghe message trong queue
 */
async function setupConsumer({ exchange, queueName, routingKey, callback }) {
  const resolvedExchange = resolveExchangeName(exchange);
  const resolvedQueue = resolveQueueName(queueName);
  try {
    const ch = await getChannel();

    // Đảm bảo exchange tồn tại
    await ch.assertExchange(resolvedExchange, 'topic', { durable: true });

    // Tạo queue bền vững
    const q = await ch.assertQueue(resolvedQueue, { durable: true });

    // Bind queue với exchange thông qua routingKey
    await ch.bindQueue(q.queue, resolvedExchange, routingKey);

    console.log(`[RabbitMQ] 📥 Đã đăng ký lắng nghe Queue [${resolvedQueue}] với RoutingKey [${routingKey}]`);

    // Lắng nghe và tiêu thụ message
    await ch.consume(
      q.queue,
      async (msg) => {
        if (!msg) return;

        const incomingCid =
          msg.properties?.correlationId ||
          msg.properties?.headers?.[CORRELATION_HEADER] ||
          msg.properties?.headers?.['X-Correlation-Id'];

        await runWithCorrelationId(incomingCid, async () => {
          const cid = getCorrelationId();
          try {
            const rawContent = msg.content.toString();
            const sigHeader = msg.properties?.headers?.['x-foodfast-sig'];
            if (!verifyAmqpPayload(rawContent, sigHeader)) {
              console.error(`[RabbitMQ] [cid=${cid}] 🚫 [${resolvedQueue}] Từ chối message sai chữ ký HMAC [${routingKey}]`);
              ch.nack(msg, false, false);
              return;
            }
            const parsedData = JSON.parse(rawContent);

            console.log(`[RabbitMQ] [cid=${cid}] 📩 [${resolvedQueue}] Nhận được tin nhắn [${routingKey}]:`, parsedData);

            // Gọi hàm callback xử lý nghiệp vụ trong ngữ cảnh AsyncLocalStorage mang đúng correlationId
            await callback(parsedData, msg);

            // Xác nhận xử lý thành công
            ch.ack(msg);
            console.log(`[RabbitMQ] [cid=${cid}] ✅ [${resolvedQueue}] Đã xác nhận thành công (ACK) cho [${routingKey}]`);
          } catch (handlerError) {
            console.error(`[RabbitMQ] [cid=${cid}] ❌ [${resolvedQueue}] Lỗi xử lý callback cho [${routingKey}]:`, handlerError.message);
            // Gửi NACK, không requeue để tránh lặp vô tận
            ch.nack(msg, false, false);
          }
        });
      },
      { noAck: false } // Bắt buộc gửi ACK thủ công
    );
  } catch (error) {
    console.error(`[RabbitMQ] ❌ Lỗi khi thiết lập consumer cho queue [${resolvedQueue}]:`, error.message);
  }
}

/**
 * 3. Lắng nghe (consume) sự kiện từ RabbitMQ Queue
 * @param {string} exchange - Tên exchange (mặc định: food_order_topic)
 * @param {string} queueName - Tên hàng đợi (ví dụ: payment_order_created_queue)
 * @param {string} routingKey - Routing key cần lắng nghe (hỗ trợ wildcard như order.*)
 * @param {Function} callback - Hàm xử lý dữ liệu: async (data, msg) => {}
 */
async function consumeEvent(exchange = DEFAULT_EXCHANGE, queueName, routingKey, callback) {
  const consumerConfig = {
    exchange: exchange || DEFAULT_EXCHANGE,
    queueName,
    routingKey,
    callback
  };

  registeredConsumers.push(consumerConfig);

  if (channel) {
    await setupConsumer(consumerConfig);
  } else {
    // Nếu chưa có channel, tiến hành kết nối
    connectRabbitMQ().catch(() => {});
  }
}

module.exports = {
  connectRabbitMQ,
  publishEvent,
  consumeEvent,
  resolveExchangeName,
  resolveQueueName,
  DEFAULT_EXCHANGE
};
