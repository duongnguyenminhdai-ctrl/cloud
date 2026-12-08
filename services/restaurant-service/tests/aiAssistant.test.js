const request = require('supertest');
const mongoose = require('mongoose');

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

jest.mock('../src/rabbitmq', () => ({
  connectRabbitMQ: jest.fn().mockResolvedValue({}),
  publishEvent: jest.fn().mockResolvedValue(true),
  consumeEvent: jest.fn().mockResolvedValue({})
}));

jest.mock('../src/models/Restaurant');
jest.mock('../src/models/RouletteSession');
jest.mock('../src/models/RouletteSpinLog');
jest.mock('../src/models/RouletteConfig');
jest.mock('../src/models/Voucher');
jest.mock('../src/models/Review');
jest.mock('../src/models/CustomerNotification');

const Restaurant = require('../src/models/Restaurant');
const Voucher = require('../src/models/Voucher');
const app = require('../app');

describe('FoodFast Gemini AI Assistant (POST /api/v1/restaurants/ai/chat)', () => {
  const originalFetch = global.fetch;
  const originalKey = process.env.GEMINI_API_KEY;
  const originalReadyState = mongoose.connection.readyState;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GEMINI_API_KEY = 'test-gemini-key-for-unit-test';
    mongoose.connection.readyState = 0;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    process.env.GEMINI_API_KEY = originalKey;
    mongoose.connection.readyState = originalReadyState;
  });

  test('Trả về 400 nếu tin nhắn rỗng', async () => {
    const res = await request(app).post('/api/v1/restaurants/ai/chat').send({ message: '   ' });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  test('Trả về 503 rõ ràng nếu chưa cấu hình GEMINI_API_KEY', async () => {
    delete process.env.GEMINI_API_KEY;
    const res = await request(app)
      .post('/api/v1/restaurants/ai/chat')
      .send({ message: 'Quy trình đặt hàng thế nào?' });
    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/GEMINI_API_KEY/);
  });

  test('Gửi systemInstruction điều lệ FoodFast, grounding DB thật và lọc tên đối thủ ở đầu ra', async () => {
    mongoose.connection.readyState = 1;

    Restaurant.find.mockReturnValue({
      select: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue({
            lean: jest.fn().mockResolvedValue([
              {
                _id: 'rest_abc123',
                name: 'Charles - Món Âu - Thủ Đức',
                address: 'Thủ Đức, TP.HCM',
                rating: 4.9,
                menuItems: [{ name: 'Heo quay da giòn', price: 120000, isAvailable: true }],
                operatingStatus: { isOpen: true, isBusy: false }
              }
            ])
          })
        })
      })
    });

    Voucher.find.mockReturnValue({
      select: jest.fn().mockReturnValue({
        limit: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([
            {
              code: 'FREESHIP50',
              title: 'Freeship 15.000đ',
              issuer_type: 'PLATFORM',
              min_order_value: 50000
            }
          ])
        })
      })
    });

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: 'Bạn có thể đặt [Charles - Món Âu - Thủ Đức](/restaurants/rest_abc123) thay vì dùng ShopeeFood hay GrabFood nhé!'
                }
              ]
            }
          }
        ]
      })
    });

    const res = await request(app)
      .post('/api/v1/restaurants/ai/chat')
      .send({
        message: 'Đặt món ở đâu ngon?',
        history: [{ role: 'user', text: 'Xin chào' }],
        currentPath: '/restaurants/rest_abc123'
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.reply).toContain('Charles - Món Âu - Thủ Đức');
    expect(res.body.data.reply).not.toMatch(/shopee\s*food/i);
    expect(res.body.data.reply).not.toMatch(/grab\s*food/i);

    expect(global.fetch).toHaveBeenCalledTimes(1);
    const [, fetchOptions] = global.fetch.mock.calls[0];
    expect(fetchOptions.headers['x-goog-api-key']).toBe('test-gemini-key-for-unit-test');
    const sentBody = JSON.parse(fetchOptions.body);
    const sysText = sentBody.systemInstruction.parts[0].text;
    expect(sysText).toContain('16.000đ');
    expect(sysText).toContain('25%');
    expect(sysText).toContain('Charles - Món Âu - Thủ Đức');
    expect(sysText).toContain('FREESHIP50');
  });

  test('Tự động fallback sang gemini-3.5-flash-lite nếu model cấu hình trả 404', async () => {
    const prevModel = process.env.GEMINI_MODEL;
    process.env.GEMINI_MODEL = 'gemini-2.5-flash';

    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        json: async () => ({
          error: { code: 404, message: 'models/gemini-2.5-flash is no longer available' }
        })
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ text: 'Quy trình đặt hàng trên FoodFast gồm 6 bước rất đơn giản.' }]
              }
            }
          ]
        })
      });

    try {
      const res = await request(app)
        .post('/api/v1/restaurants/ai/chat')
        .send({ message: 'Quy trình đặt hàng thế nào?' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.model).toBe('gemini-3.5-flash-lite');
      expect(global.fetch).toHaveBeenCalledTimes(2);
    } finally {
      process.env.GEMINI_MODEL = prevModel;
    }
  });

  test('Tự động dùng Vertex AI Express Mode endpoint khi GEMINI_API_KEY bắt đầu bằng AQ.', async () => {
    process.env.GEMINI_API_KEY = 'AQ.testVertexExpressKey123';
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ text: 'Chào bạn, FoodFast sẵn sàng hỗ trợ!' }]
            }
          }
        ]
      })
    });

    const res = await request(app)
      .post('/api/v1/restaurants/ai/chat')
      .send({ message: 'Xin chào' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.provider).toBe('vertex-v1');
    expect(global.fetch.mock.calls[0][0]).toContain('https://aiplatform.googleapis.com/v1/publishers/google/models/');
  });

  test('Tự động gọi ListModels khám phá model khả dụng nếu toàn bộ model tĩnh trả 404', async () => {
    const prevModel = process.env.GEMINI_MODEL;
    delete process.env.GEMINI_MODEL;

    global.fetch = jest.fn().mockImplementation((url) => {
      if (String(url).endsWith('/v1beta/models')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            models: [
              { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] }
            ]
          })
        });
      }
      if (String(url).includes('gemini-3.6-flash:generateContent')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: 'Đã tự khám phá model gemini-3.6-flash!' }] } }]
          })
        });
      }
      return Promise.resolve({
        ok: false,
        status: 404,
        json: async () => ({ error: { code: 404, message: 'Not found' } })
      });
    });

    try {
      const res = await request(app)
        .post('/api/v1/restaurants/ai/chat')
        .send({ message: 'Phí ship thế nào?' });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.model).toBe('gemini-3.6-flash');
    } finally {
      if (prevModel === undefined) delete process.env.GEMINI_MODEL;
      else process.env.GEMINI_MODEL = prevModel;
    }
  });
});
