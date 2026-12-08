import axios from 'axios';

// 1. Cấu hình Base URL thông minh:
// Ưu tiên đường dẫn tương đối (Relative Path) để tận dụng Vercel Reverse Proxy / API Gateway,
// giúp che giấu hoàn toàn 5 domain backend Render và loại bỏ triệt để lỗi CORS.
const getBaseUrl = () => {
  // Nếu có biến môi trường VITE_API_BASE_URL (ví dụ: '/api/v1' hoặc '')
  if (import.meta.env.VITE_API_BASE_URL !== undefined && import.meta.env.VITE_API_BASE_URL !== '') {
    return import.meta.env.VITE_API_BASE_URL;
  }
  // Mặc định: đường dẫn tương đối chuẩn cho API Gateway trên Vercel / Nginx
  return '/api/v1';
};

const API_BASE_URL = getBaseUrl();

// Cấu hình URL dịch vụ riêng lẻ khi muốn gọi trực tiếp (mặc định để trống để đi qua Vercel Gateway)
const AUTH_SERVICE_URL = import.meta.env.VITE_AUTH_SERVICE_URL;
const RESTAURANT_SERVICE_URL = import.meta.env.VITE_RESTAURANT_SERVICE_URL;
const ORDER_SERVICE_URL = import.meta.env.VITE_ORDER_SERVICE_URL;
const DELIVERY_SERVICE_URL = import.meta.env.VITE_DELIVERY_SERVICE_URL;
const PAYMENT_SERVICE_URL = import.meta.env.VITE_PAYMENT_SERVICE_URL;

const isLocalhost = typeof window !== 'undefined' && 
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
  // Tăng timeout lên 60s để đáp ứng Render Free Tier khi cold start (khởi động sau khi ngủ)
  timeout: 60000,
});

// 2. Tự động đính kèm Token JWT nếu người dùng đã đăng nhập
apiClient.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

export const SESSION_REVOCATION_CODES = new Set([
  'ACCOUNT_DELETED',
  'ACCOUNT_LOCKED',
  'ACCOUNT_NOT_FOUND',
  'SESSION_REVOKED',
]);

const PUBLIC_AUTH_ENDPOINT_REGEX =
  /\/auth\/(login|register|forgot-password|reset-password|send-otp|verify-otp|google(\/exchange)?|firebase-phone)(\/|\?|$)|\/auth\/admin\/login(\?|$)/i;

const CHANGE_PASSWORD_ENDPOINT_REGEX = /\/auth\/(admin\/)?change-password(\?|$)/i;

export const dispatchSessionRevokedIfNeeded = ({ status, code, message, url = '' } = {}) => {
  if (typeof window === 'undefined') return false;
  const savedToken = localStorage.getItem('token');
  if (!savedToken) return false;

  const normalizedUrl = String(url || '');
  const isExplicitRevocation = Boolean(code && SESSION_REVOCATION_CODES.has(code));
  const isPublicAuthRequest = PUBLIC_AUTH_ENDPOINT_REGEX.test(normalizedUrl);
  const isChangePasswordWrongOld =
    CHANGE_PASSWORD_ENDPOINT_REGEX.test(normalizedUrl) &&
    code !== 'TOKEN_INVALID' &&
    !isExplicitRevocation;

  const isAuthenticated401 =
    status === 401 &&
    !isPublicAuthRequest &&
    !isChangePasswordWrongOld &&
    code !== 'TOKEN_MISSING';

  if (isExplicitRevocation || isAuthenticated401) {
    window.dispatchEvent(
      new CustomEvent('foodfast:session-revoked', {
        detail: {
          status: status || 401,
          code: code || 'SESSION_REVOKED',
          message:
            message ||
            'Phiên đăng nhập đã hết hiệu lực hoặc tài khoản đã bị cập nhật. Vui lòng đăng nhập lại.',
        },
      })
    );
    return true;
  }
  return false;
};

// 2b. Tự động phát hiện phiên bị thu hồi (xóa/khóa tài khoản, đổi mật khẩu/role) để đá về trang đăng nhập
apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const data = error?.response?.data || {};
    const url = error?.config?.url || '';
    if (status === 401 || status === 403) {
      dispatchSessionRevokedIfNeeded({
        status,
        code: data.code,
        message: data.message,
        url,
      });
    }
    return Promise.reject(error);
  }
);

// Helper tạo URL linh hoạt:
// Mặc định luôn ưu tiên đi qua Vercel Reverse Proxy / API Gateway tập trung (/api/v1/...)
// để che giấu hoàn toàn 5 domain backend Render và triệt tiêu lỗi CORS.
// Chỉ dùng direct URL khi cấu hình rõ ràng VITE_FORCE_DIRECT_URL === 'true'.
const buildUrl = (directServiceUrl, fallbackPath) => {
  if (import.meta.env.VITE_FORCE_DIRECT_URL === 'true' && directServiceUrl) {
    const cleanUrl = directServiceUrl.replace(/\/+$/, '');
    return `${cleanUrl}${fallbackPath}`;
  }
  return fallbackPath;
};

// -----------------------------------------------------------------------------
// 1. Auth Service Endpoints (Port 3005 Local Fallback)
// -----------------------------------------------------------------------------
export const authApi = {
  sendOTP: async ({ email, type = 'REGISTER' }) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/otp/send'), { email, type });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/otp/send', { email, type });
        } catch {}
      }
      throw err;
    }
  },
  verifyOTP: async ({ email, otp, type = 'REGISTER' }) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/otp/verify'), { email, otp, type });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/otp/verify', { email, otp, type });
        } catch {}
      }
      throw err;
    }
  },
  resetPassword: async ({ email, otp, newPassword }) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/reset-password'), { email, otp, newPassword });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/reset-password', { email, otp, newPassword });
        } catch {}
      }
      throw err;
    }
  },
  login: async (credentials) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/login'), credentials);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/login', credentials);
        } catch {}
      }
      throw err;
    }
  },
  register: async (userData) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/register'), userData);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/register', userData);
        } catch {}
      }
      throw err;
    }
  },
  verify: async () => {
    try {
      return await apiClient.get(buildUrl(AUTH_SERVICE_URL, '/auth/verify'));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.get('http://localhost:3005/api/v1/auth/verify', {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch (fallbackErr) {
          if (fallbackErr?.response) {
            dispatchSessionRevokedIfNeeded({
              status: fallbackErr.response.status,
              code: fallbackErr.response.data?.code,
              message: fallbackErr.response.data?.message,
              url: '/auth/verify',
            });
            throw fallbackErr;
          }
        }
      }
      throw err;
    }
  },
  getGoogleAuthUrl: () => {
    if (import.meta.env.VITE_FORCE_DIRECT_URL === 'true' && AUTH_SERVICE_URL) {
      return `${AUTH_SERVICE_URL.replace(/\/+$/, '')}/auth/google`;
    }
    return '/api/v1/auth/google';
  },
  loginWithGoogleCredential: async (credential) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/google/credential'), { credential });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/google/credential', { credential });
        } catch {}
      }
      throw err;
    }
  },
  exchangeGoogleCode: async (code) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/google/exchange'), { code });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/google/exchange', { code });
        } catch {}
      }
      throw err;
    }
  },
  getProfile: async () => {
    try {
      return await apiClient.get(buildUrl(AUTH_SERVICE_URL, '/auth/profile'));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.get('http://localhost:3005/api/v1/auth/profile', {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  updateProfile: async (profileData) => {
    try {
      return await apiClient.put(buildUrl(AUTH_SERVICE_URL, '/auth/profile'), profileData);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.put('http://localhost:3005/api/v1/auth/profile', profileData, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  changePassword: async ({ oldPassword, newPassword }) => {
    try {
      return await apiClient.put(buildUrl(AUTH_SERVICE_URL, '/auth/change-password'), { oldPassword, newPassword });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.put('http://localhost:3005/api/v1/auth/change-password', { oldPassword, newPassword }, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  getCoinsBalance: async () => {
    try {
      return await apiClient.get(buildUrl(AUTH_SERVICE_URL, '/auth/coins/balance'));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.get('http://localhost:3005/api/v1/auth/coins/balance', {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  deductCoins: async ({ amount, orderId }) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/coins/deduct'), { amount, orderId });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/coins/deduct', { amount, orderId }, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  getPhoneConfigStatus: async () => {
    try {
      return await apiClient.get(buildUrl(AUTH_SERVICE_URL, '/auth/phone/config-status'));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        try {
          return await axios.get('http://localhost:3005/api/v1/auth/phone/config-status');
        } catch {}
      }
      throw err;
    }
  },
  checkPhoneAvailable: async ({ phone, purpose }) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/phone/check-available'), { phone, purpose });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/phone/check-available', { phone, purpose }, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  verifyFirebasePhone: async ({ idToken, purpose = 'PROFILE', phone }) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/phone/verify-firebase'), { idToken, purpose, phone });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/phone/verify-firebase', { idToken, purpose, phone }, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  // Quản lý Sổ địa chỉ nhận hàng (Multi-address & Default picker)
  getAddresses: async () => {
    try {
      return await apiClient.get(buildUrl(AUTH_SERVICE_URL, '/auth/addresses'));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.get('http://localhost:3005/api/v1/auth/addresses', {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  addAddress: async (addressData) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/addresses'), addressData);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/addresses', addressData, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  updateAddress: async (id, addressData) => {
    try {
      return await apiClient.put(buildUrl(AUTH_SERVICE_URL, `/auth/addresses/${id}`), addressData);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.put(`http://localhost:3005/api/v1/auth/addresses/${id}`, addressData, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  setDefaultAddress: async (id) => {
    try {
      return await apiClient.patch(buildUrl(AUTH_SERVICE_URL, `/auth/addresses/${id}/default`));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.patch(`http://localhost:3005/api/v1/auth/addresses/${id}/default`, {}, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  deleteAddress: async (id) => {
    try {
      return await apiClient.delete(buildUrl(AUTH_SERVICE_URL, `/auth/addresses/${id}`));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.delete(`http://localhost:3005/api/v1/auth/addresses/${id}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
};

// -----------------------------------------------------------------------------
// 2. Restaurant Service Endpoints (Port 3001 Local Fallback)
// -----------------------------------------------------------------------------
export const restaurantApi = {
  getAll: async (params = {}) => {
    try {
      return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants'), { params });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          console.warn('[Restaurant API] Gateway không phản hồi, tự động fallback sang port 3001...');
          return await axios.get('http://localhost:3001/api/v1/restaurants', { params });
        } catch {}
      }
      throw err;
    }
  },
  getById: async (id) => {
    try {
      return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/${id}`));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          return await axios.get(`http://localhost:3001/api/v1/restaurants/${id}`);
        } catch {}
      }
      throw err;
    }
  },
  toggleLike: async (id, userId) => {
    try {
      return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/${id}/like`), { userId });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          return await axios.post(`http://localhost:3001/api/v1/restaurants/${id}/like`, { userId });
        } catch {}
      }
      throw err;
    }
  },
  getFavorites: async (userId) => {
    try {
      return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants/favorites'), { params: { userId } });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          return await axios.get('http://localhost:3001/api/v1/restaurants/favorites', { params: { userId } });
        } catch {}
      }
      throw err;
    }
  },
};

// -----------------------------------------------------------------------------
// 3. Order Service Endpoints (Port 3002 Local Fallback)
// -----------------------------------------------------------------------------
export const orderApi = {
  warmup: async () => {
    try {
      await apiClient.get(buildUrl(ORDER_SERVICE_URL, '/orders/health'), { timeout: 65000 });
    } catch {}
  },
  create: async (orderData) => {
    const attemptCreate = async () =>
      await apiClient.post(buildUrl(ORDER_SERVICE_URL, '/orders'), orderData);

    try {
      return await attemptCreate();
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !ORDER_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post('http://localhost:3002/api/v1/orders', orderData, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch (fallbackErr) {
          if (fallbackErr?.response) {
            dispatchSessionRevokedIfNeeded({
              status: fallbackErr.response.status,
              code: fallbackErr.response.data?.code,
              message: fallbackErr.response.data?.message,
              url: '/orders',
            });
            throw fallbackErr;
          }
        }
      }

      const status = err.response?.status;
      const isColdStartOrTransient =
        status === 502 ||
        status === 503 ||
        status === 504 ||
        err.code === 'ECONNABORTED' ||
        err.code === 'ERR_NETWORK';

      if (isColdStartOrTransient) {
        await new Promise((r) => setTimeout(r, 2000));
        return await attemptCreate();
      }
      throw err;
    }
  },
  getById: async (id) => {
    try {
      return await apiClient.get(buildUrl(ORDER_SERVICE_URL, `/orders/${id}`));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !ORDER_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.get(`http://localhost:3002/api/v1/orders/${id}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  getAll: (params = {}) =>
    apiClient.get(buildUrl(ORDER_SERVICE_URL, '/orders'), { params }),
  updateStatus: async (orderId, statusData) => {
    return await apiClient.put(buildUrl(ORDER_SERVICE_URL, `/orders/${orderId}/status`), statusData);
  },
  modifyItems: async (orderId, modifyData) => {
    return await apiClient.put(buildUrl(ORDER_SERVICE_URL, `/orders/${orderId}/modify`), modifyData);
  },
  cleanupStale: async () => {
    return await apiClient.post(buildUrl(ORDER_SERVICE_URL, '/orders/cleanup-stale'));
  },
  getRestaurantRevenueStats: async (restaurantId, params = {}) => {
    try {
      return await apiClient.get(
        buildUrl(ORDER_SERVICE_URL, `/orders/restaurant/${restaurantId}/revenue-stats`),
        { params }
      );
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !ORDER_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.get(
            `http://localhost:3002/api/v1/orders/restaurant/${restaurantId}/revenue-stats`,
            {
              params,
              headers: token ? { Authorization: `Bearer ${token}` } : {}
            }
          );
        } catch (fallbackErr) {
          if (fallbackErr?.response) {
            dispatchSessionRevokedIfNeeded({
              status: fallbackErr.response.status,
              code: fallbackErr.response.data?.code,
              message: fallbackErr.response.data?.message,
              url: `/orders/restaurant/${restaurantId}/revenue-stats`,
            });
            throw fallbackErr;
          }
        }
      }
      throw err;
    }
  },
};

// -----------------------------------------------------------------------------
// 4. Delivery Service Endpoints (Port 3004 Local Fallback & Driver Role API)
// -----------------------------------------------------------------------------
export const deliveryApi = {
  // Khách hàng theo dõi lộ trình thời gian thực
  trackOrder: async (orderId) => {
    try {
      return await apiClient.get(buildUrl(DELIVERY_SERVICE_URL, `/deliveries/track/${orderId}`));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !DELIVERY_SERVICE_URL) {
        try {
          return await axios.get(`http://localhost:3004/api/v1/deliveries/track/${orderId}`);
        } catch {}
      }
      throw err;
    }
  },
  getByOrderId: async (orderId) => {
    try {
      return await apiClient.get(buildUrl(DELIVERY_SERVICE_URL, `/deliveries/track/${orderId}`));
    } catch (err) {
      try {
        return await apiClient.get(buildUrl(DELIVERY_SERVICE_URL, `/deliveries/order/${orderId}`));
      } catch (innerErr) {
        if (isLocalhost && (innerErr.code === 'ERR_NETWORK' || !innerErr.response) && !DELIVERY_SERVICE_URL) {
          try {
            return await axios.get(`http://localhost:3004/api/v1/deliveries/track/${orderId}`);
          } catch {
            return await axios.get(`http://localhost:3004/api/v1/deliveries/order/${orderId}`);
          }
        }
        throw innerErr;
      }
    }
  },
  // Tài xế nhận đơn (PATCH /api/v1/deliveries/:id/accept)
  acceptDelivery: async (id, driverData = {}) => {
    return await apiClient.patch(buildUrl(DELIVERY_SERVICE_URL, `/deliveries/${id}/accept`), driverData);
  },
  // Tài xế xác nhận lấy món (PATCH /api/v1/deliveries/:id/pick-up)
  pickUpDelivery: async (id) => {
    return await apiClient.patch(buildUrl(DELIVERY_SERVICE_URL, `/deliveries/${id}/pick-up`));
  },
  // Tài xế hoàn tất giao hàng (PATCH /api/v1/deliveries/:id/complete)
  completeDelivery: async (id) => {
    return await apiClient.patch(buildUrl(DELIVERY_SERVICE_URL, `/deliveries/${id}/complete`));
  },
  // Tài xế cập nhật tọa độ GPS thời gian thực (PATCH /api/v1/deliveries/:id/location)
  updateLocation: async (id, { lat, lng }) => {
    return await apiClient.patch(buildUrl(DELIVERY_SERVICE_URL, `/deliveries/${id}/location`), { lat, lng });
  },
  // Kích hoạt mô phỏng tài xế tự giao cho 1 đơn đang chờ (POST /api/v1/deliveries/:id/simulate)
  simulateDelivery: async (id, options = {}) => {
    return await apiClient.post(buildUrl(DELIVERY_SERVICE_URL, `/deliveries/${id}/simulate`), options);
  },
  // Xóa / Dọn vận đơn bị kẹt hoặc đơn cũ (DELETE /api/v1/deliveries/:id - Admin Only)
  deleteDelivery: async (id) => {
    return await apiClient.delete(buildUrl(DELIVERY_SERVICE_URL, `/deliveries/${id}`));
  },
  // Đọc / Bật-Tắt chế độ Tài xế tự động mô phỏng toàn cục (GET/PUT /api/v1/deliveries/auto-simulation)
  getAutoSimulation: async () => {
    return await apiClient.get(buildUrl(DELIVERY_SERVICE_URL, '/deliveries/auto-simulation'));
  },
  setAutoSimulation: async (enabled) => {
    return await apiClient.put(buildUrl(DELIVERY_SERVICE_URL, '/deliveries/auto-simulation'), { enabled: Boolean(enabled) });
  },
  // Lấy toàn bộ danh sách vận đơn (hỗ trợ phân trang & lọc status)
  getAll: async (params = {}) => {
    return await apiClient.get(buildUrl(DELIVERY_SERVICE_URL, '/deliveries'), { params });
  },
  // Tính cước phí giao hàng động (Dynamic Surge Pricing theo giờ & thời tiết)
  getShippingFee: async ({ distanceKm, lat, lng, mockParams = {} }) => {
    try {
      const params = {
        distanceKm,
        lat,
        lng,
        ...mockParams
      };
      return await apiClient.get(buildUrl(DELIVERY_SERVICE_URL, '/deliveries/shipping-fee'), { params });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !DELIVERY_SERVICE_URL) {
        try {
          return await axios.get('http://localhost:3004/api/v1/deliveries/shipping-fee', {
            params: { distanceKm, lat, lng, ...mockParams }
          });
        } catch {}
      }
      throw err;
    }
  }
};

// -----------------------------------------------------------------------------
// 5. Payment Service Endpoints (Port 3003 Local Fallback)
// -----------------------------------------------------------------------------
export const paymentApi = {
  warmup: async () => {
    try {
      await apiClient.get(buildUrl(PAYMENT_SERVICE_URL, '/payments/health'), { timeout: 65000 });
    } catch {}
  },
  createVNPayUrl: async ({ orderId, amount, orderInfo, bankCode }) => {
    try {
      return await apiClient.post(buildUrl(PAYMENT_SERVICE_URL, '/payments/create-vnpay-url'), {
        orderId,
        amount,
        orderInfo,
        bankCode
      });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !PAYMENT_SERVICE_URL) {
        try {
          const token = localStorage.getItem('token');
          return await axios.post(
            'http://localhost:3003/api/v1/payments/create-vnpay-url',
            {
              orderId,
              amount,
              orderInfo,
              bankCode
            },
            {
              headers: token ? { Authorization: `Bearer ${token}` } : {}
            }
          );
        } catch {}
      }
      throw err;
    }
  },
  getByOrderId: async (orderId) => {
    try {
      return await apiClient.get(buildUrl(PAYMENT_SERVICE_URL, `/payments/order/${orderId}`));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !PAYMENT_SERVICE_URL) {
        try {
          return await axios.get(`http://localhost:3003/api/v1/payments/order/${orderId}`);
        } catch {}
      }
      throw err;
    }
  },
};

// -----------------------------------------------------------------------------
// 6. Store & Merchant Onboarding Endpoints (My Store)
// -----------------------------------------------------------------------------
export const storeApi = {
  getMyStatus: async () => {
    try {
      return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-status'));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          const token = localStorage.getItem('token');
          return await axios.get('http://localhost:3001/api/v1/stores/my-status', {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  register: async (storeData) => {
    try {
      return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/stores/register'), storeData);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          const token = localStorage.getItem('token');
          return await axios.post('http://localhost:3001/api/v1/stores/register', storeData, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  getMyStore: async () => {
    return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store'));
  },
  updateMyStore: async (storeData) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store'), storeData);
  },
  addMenuItem: async (itemData) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/menu'), itemData);
  },
  updateMenuItem: async (itemId, itemData) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/stores/my-store/menu/${itemId}`), itemData);
  },
  deleteMenuItem: async (itemId) => {
    return await apiClient.delete(buildUrl(RESTAURANT_SERVICE_URL, `/stores/my-store/menu/${itemId}`));
  },
  toggleItemAvailability: async (itemId) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/stores/my-store/menu/${itemId}/toggle-availability`));
  },
  updateOperations: async (opData) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/operations'), opData);
  },
  updateCategories: async (catData) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/categories'), catData);
  },
  updateToppingGroups: async (tgData) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/toppings'), tgData);
  },
  manageWallet: async (walletData) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/wallet'), walletData);
  },
  getWallet: async () => {
    return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/wallet'));
  },
  getNotifications: async () => {
    return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/notifications'));
  },
  markNotificationsRead: async (notificationIds = null) => {
    return await apiClient.put(
      buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/notifications/read'),
      notificationIds ? { notificationIds } : {}
    );
  },
  // Quản lý Voucher riêng của Quán (Merchant Self-Service)
  getVouchers: async () => {
    return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/vouchers'));
  },
  createVoucher: async (data) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/vouchers'), data);
  },
  updateVoucher: async (voucherId, data) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/stores/my-store/vouchers/${voucherId}`), data);
  },
  toggleVoucher: async (voucherId) => {
    return await apiClient.patch(buildUrl(RESTAURANT_SERVICE_URL, `/stores/my-store/vouchers/${voucherId}/toggle`));
  },
  deleteVoucher: async (voucherId) => {
    return await apiClient.delete(buildUrl(RESTAURANT_SERVICE_URL, `/stores/my-store/vouchers/${voucherId}`));
  },
  syncSettlements: async (payload) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/stores/my-store/sync-settlements'), payload);
  }
};

// -----------------------------------------------------------------------------
// 7. Voucher Service Endpoints (FoodFast Style & Redis Concurrency Control)
// -----------------------------------------------------------------------------
export const voucherApi = {
  // 7. Voucher Preview (không trừ lượt dùng trước khi đặt hàng) & Apply
  preview: async ({ voucher_code, cart_total, store_id }) => {
    try {
      return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/vouchers/preview'), {
        voucher_code,
        cart_total,
        store_id
      });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          const token = localStorage.getItem('token');
          return await axios.post(
            'http://localhost:3001/api/v1/vouchers/preview',
            { voucher_code, cart_total, store_id },
            { headers: token ? { Authorization: `Bearer ${token}` } : {} }
          );
        } catch {}
      }
      throw err;
    }
  },
  apply: async ({ voucher_code, cart_total, store_id }) => {
    try {
      return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/vouchers/apply'), {
        voucher_code,
        cart_total,
        store_id
      });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          return await axios.post('http://localhost:3001/api/v1/vouchers/apply', {
            voucher_code,
            cart_total,
            store_id
          });
        } catch {}
      }
      throw err;
    }
  },
  getAvailable: async ({ store_id } = {}) => {
    try {
      const res = await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/vouchers'), {
        params: { store_id }
      });
      if (typeof res.data === 'string' && res.data.includes('<!DOCTYPE')) {
        throw new Error('Proxy HTML response');
      }
      return res;
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          return await axios.get('http://localhost:3001/api/v1/vouchers', { params: { store_id } });
        } catch {}
      }
      try {
        return await axios.get('https://food-delivery-restaurant-service-cdna.onrender.com/api/v1/vouchers', {
          params: { store_id }
        });
      } catch {}
      throw err;
    }
  },
  getBanners: async () => {
    try {
      const res = await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/vouchers/banners'));
      if (typeof res.data === 'string' && res.data.includes('<!DOCTYPE')) {
        throw new Error('Proxy HTML response');
      }
      return res;
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          return await axios.get('http://localhost:3001/api/v1/vouchers/banners');
        } catch {}
      }
      try {
        return await axios.get('https://food-delivery-restaurant-service-cdna.onrender.com/api/v1/vouchers/banners');
      } catch {}
      throw err;
    }
  },
  create: async (voucherData) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/vouchers'), voucherData);
  }
};

// -----------------------------------------------------------------------------
// 8. Smart Recommendation API (Ranking Score & Geo-Grid Redis Cache)
// -----------------------------------------------------------------------------
export const recommendationApi = {
  getRecommended: async ({ user_lat, user_lng, city, city_code } = {}) => {
    return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/stores/recommended'), {
      params: { user_lat, user_lng, city: city || city_code, city_code: city_code || city }
    });
  }
};

// -----------------------------------------------------------------------------
// 9. Review Service & Event-Driven Incentive Endpoints
// -----------------------------------------------------------------------------
export const reviewApi = {
  create: async (reviewData) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/reviews'), reviewData);
  },
  getByStore: async (storeId, params = {}) => {
    const query = new URLSearchParams(params).toString();
    const url = `/reviews/store/${storeId}${query ? `?${query}` : ''}`;
    return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, url));
  },
  toggleLike: async (reviewId) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, `/reviews/${reviewId}/like`));
  },
  reply: async (reviewId, comment) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, `/reviews/${reviewId}/reply`), { comment });
  }
};

// -----------------------------------------------------------------------------
// 9.1 Thông báo Chuông Khách Hàng (Customer Notifications & Shopee Reviews)
// -----------------------------------------------------------------------------
export const notificationApi = {
  getMyNotifications: async () => {
    return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/notifications/my-notifications'));
  },
  markAsRead: async (id = 'all') => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/notifications/${id}/read`));
  },
  deleteNotification: async (id) => {
    return await apiClient.delete(buildUrl(RESTAURANT_SERVICE_URL, `/notifications/${id}`));
  }
};

// -----------------------------------------------------------------------------
// 9.2 Cloudinary Media Upload API (Tải ảnh trực tiếp lên CDN & Giữ MongoDB siêu nhẹ)
// -----------------------------------------------------------------------------
export const uploadApi = {
  uploadImage: async (image, folder = 'foodfast') => {
    try {
      return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/upload'), { image, folder });
    } catch (err) {
      if (err.response?.status === 404 || !err.response) {
        return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants/upload'), { image, folder });
      }
      throw err;
    }
  }
};

// -----------------------------------------------------------------------------
// 10. Admin Management Endpoints
// -----------------------------------------------------------------------------
export const adminApi = {
  login: async ({ email, password }) => {
    return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/admin/login'), { email, password });
  },
  getUsers: async (params = {}) => {
    return await apiClient.get(buildUrl(AUTH_SERVICE_URL, '/auth/admin/users'), { params });
  },
  createUser: async (userData) => {
    return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/admin/users'), userData);
  },
  updateUser: async (id, userData) => {
    return await apiClient.put(buildUrl(AUTH_SERVICE_URL, `/auth/admin/users/${id}`), userData);
  },
  deleteUser: async (id, { permanent = false } = {}) => {
    return await apiClient.delete(buildUrl(AUTH_SERVICE_URL, `/auth/admin/users/${id}`), {
      params: permanent ? { permanent: 'true' } : undefined
    });
  },
  restoreUser: async (id) => {
    return await apiClient.post(buildUrl(AUTH_SERVICE_URL, `/auth/admin/users/${id}/restore`));
  },
  lockUser: async (id, payload) => {
    return await apiClient.post(buildUrl(AUTH_SERVICE_URL, `/auth/admin/users/${id}/lock`), payload);
  },
  unlockUser: async (id) => {
    return await apiClient.post(buildUrl(AUTH_SERVICE_URL, `/auth/admin/users/${id}/unlock`));
  },
  changePassword: async ({ oldPassword, newPassword }) => {
    return await apiClient.put(buildUrl(AUTH_SERVICE_URL, '/auth/admin/change-password'), { oldPassword, newPassword });
  },
  getRestaurants: async (params = {}) => {
    return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants/admin/list'), { params });
  },
  approveRestaurant: async (id) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/admin/${id}/approve`));
  },
  rejectRestaurant: async (id, reason) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/admin/${id}/reject`), { reason });
  },
  banRestaurant: async (id, { durationDays, banUntil, reason }) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/admin/${id}/ban`), { durationDays, banUntil, reason });
  },
  unbanRestaurant: async (id) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/admin/${id}/unban`));
  },
  warnRestaurant: async (id, { title, content }) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/admin/${id}/warn`), { title, content });
  },
  grantWallet: async (id, { amount, reason, targetBalance }) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/admin/${id}/grant-wallet`), {
      amount,
      reason,
      targetBalance
    });
  },
  createRestaurant: async (restaurantData) => {
    return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants'), restaurantData);
  },
  updateRestaurant: async (id, restaurantData) => {
    return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/${id}`), restaurantData);
  },
  deleteRestaurant: async (id) => {
    return await apiClient.delete(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/admin/${id}`));
  },
  // Quản lý Yêu cầu rút tiền từ Chủ cửa hàng (Admin Withdrawal Requests)
  getWithdrawals: async (params = {}) => {
    try {
      return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants/admin/withdrawals'), { params });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.get('http://localhost:3001/api/v1/restaurants/admin/withdrawals', {
            params,
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  updateWithdrawalStatus: async (id, payload) => {
    return await apiClient.patch(
      buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/admin/withdrawals/${id}/status`),
      payload
    );
  },
  deleteWithdrawal: async (id, params = {}) => {
    return await apiClient.delete(
      buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/admin/withdrawals/${id}`),
      { params }
    );
  },
  bulkDeleteWithdrawals: async (payload) => {
    return await apiClient.post(
      buildUrl(RESTAURANT_SERVICE_URL, '/restaurants/admin/withdrawals/bulk-delete'),
      payload
    );
  },
  // Quản trị mã giảm giá (Admin Voucher Management)
  getVouchers: async (params = {}) => {
    try {
      const res = await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/admin/vouchers'), { params });
      if (typeof res.data === 'string' && res.data.includes('<!DOCTYPE')) {
        throw new Error('Proxy HTML response');
      }
      return res;
    } catch (err) {
      try {
        const altRes = await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/vouchers/admin'), { params });
        if (typeof altRes.data !== 'string' || !altRes.data.includes('<!DOCTYPE')) {
          return altRes;
        }
      } catch {}
      if (isLocalhost && !RESTAURANT_SERVICE_URL) {
        try {
          return await axios.get('http://localhost:3001/api/v1/admin/vouchers', { params });
        } catch {}
      }
      try {
        const token = localStorage.getItem('token');
        return await axios.get('https://food-delivery-restaurant-service-cdna.onrender.com/api/v1/admin/vouchers', {
          params,
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
      } catch {}
      throw err;
    }
  },
  createVoucher: async (voucherData) => {
    try {
      return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/admin/vouchers'), voucherData);
    } catch (err) {
      try {
        return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/vouchers/admin'), voucherData);
      } catch {}
      if (isLocalhost && !RESTAURANT_SERVICE_URL) {
        try {
          const token = localStorage.getItem('token');
          return await axios.post('http://localhost:3001/api/v1/admin/vouchers', voucherData, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      try {
        const token = localStorage.getItem('token');
        return await axios.post('https://food-delivery-restaurant-service-cdna.onrender.com/api/v1/admin/vouchers', voucherData, {
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
      } catch {}
      throw err;
    }
  },
  updateVoucher: async (id, voucherData) => {
    try {
      return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/admin/vouchers/${id}`), voucherData);
    } catch (err) {
      try {
        return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, `/vouchers/admin/${id}`), voucherData);
      } catch {}
      if (isLocalhost && !RESTAURANT_SERVICE_URL) {
        try {
          const token = localStorage.getItem('token');
          return await axios.put(`http://localhost:3001/api/v1/admin/vouchers/${id}`, voucherData, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      try {
        const token = localStorage.getItem('token');
        return await axios.put(`https://food-delivery-restaurant-service-cdna.onrender.com/api/v1/admin/vouchers/${id}`, voucherData, {
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
      } catch {}
      throw err;
    }
  },
  toggleVoucher: async (id) => {
    try {
      return await apiClient.patch(buildUrl(RESTAURANT_SERVICE_URL, `/admin/vouchers/${id}/toggle`));
    } catch (err) {
      try {
        return await apiClient.patch(buildUrl(RESTAURANT_SERVICE_URL, `/vouchers/admin/${id}/toggle`));
      } catch {}
      if (isLocalhost && !RESTAURANT_SERVICE_URL) {
        try {
          const token = localStorage.getItem('token');
          return await axios.patch(`http://localhost:3001/api/v1/admin/vouchers/${id}/toggle`, {}, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      try {
        const token = localStorage.getItem('token');
        return await axios.patch(`https://food-delivery-restaurant-service-cdna.onrender.com/api/v1/admin/vouchers/${id}/toggle`, {}, {
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
      } catch {}
      throw err;
    }
  },
  deleteVoucher: async (id) => {
    try {
      return await apiClient.delete(buildUrl(RESTAURANT_SERVICE_URL, `/admin/vouchers/${id}`));
    } catch (err) {
      try {
        return await apiClient.delete(buildUrl(RESTAURANT_SERVICE_URL, `/vouchers/admin/${id}`));
      } catch {}
      if (isLocalhost && !RESTAURANT_SERVICE_URL) {
        try {
          const token = localStorage.getItem('token');
          return await axios.delete(`http://localhost:3001/api/v1/admin/vouchers/${id}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      try {
        const token = localStorage.getItem('token');
        return await axios.delete(`https://food-delivery-restaurant-service-cdna.onrender.com/api/v1/admin/vouchers/${id}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {}
        });
      } catch {}
      throw err;
    }
  },
  // Cấu hình xác minh số điện thoại hệ thống (Admin System Settings)
  getPhoneVerificationConfig: async () => {
    return await apiClient.get(buildUrl(AUTH_SERVICE_URL, '/auth/admin/config/phone-verification'));
  },
  updatePhoneVerificationConfig: async (data) => {
    return await apiClient.put(buildUrl(AUTH_SERVICE_URL, '/auth/admin/config/phone-verification'), data);
  }
};

// Helper tạo URL cho Server-Sent Events (SSE Realtime Stream)
export const buildStreamUrl = (service, path, queryParams = {}) => {
  const serviceMap = {
    auth: AUTH_SERVICE_URL,
    restaurant: RESTAURANT_SERVICE_URL,
    order: ORDER_SERVICE_URL,
    delivery: DELIVERY_SERVICE_URL,
    payment: PAYMENT_SERVICE_URL
  };
  const directServiceUrl = serviceMap[service];
  let baseUrl = '';

  if (import.meta.env.VITE_FORCE_DIRECT_URL === 'true' && directServiceUrl) {
    baseUrl = directServiceUrl.replace(/\/+$/, '');
  } else {
    baseUrl = API_BASE_URL.replace(/\/+$/, '');
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${baseUrl}${normalizedPath}`, typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000');

  Object.entries(queryParams || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') {
      url.searchParams.set(k, String(v));
    }
  });

  return url.toString();
};

export const checkInApi = {
  getCheckInStatus: async () => {
    try {
      return await apiClient.get(buildUrl(AUTH_SERVICE_URL, '/auth/checkin/status'));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.get('http://localhost:3005/api/v1/auth/checkin/status', {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  claimDaily: async () => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/checkin/claim-daily'), {});
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/checkin/claim-daily', {}, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  claimMilestone: async (milestone) => {
    try {
      return await apiClient.post(buildUrl(AUTH_SERVICE_URL, '/auth/checkin/claim-milestone'), { milestone });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !AUTH_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post('http://localhost:3005/api/v1/auth/checkin/claim-milestone', { milestone }, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  }
};

// -----------------------------------------------------------------------------
// 14. Decision Roulette API ("Hôm nay ăn gì?" - Milestone 1 & 3)
// -----------------------------------------------------------------------------
export const rouletteApi = {
  spin: async ({ budget = 'all', vegetarianOnly = false, mood = 'all' } = {}) => {
    try {
      return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants/roulette/spin'), { budget, vegetarianOnly, mood });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          return await axios.post('http://localhost:3001/api/v1/restaurants/roulette/spin', { budget, vegetarianOnly, mood });
        } catch {}
      }
      throw err;
    }
  },
  getStatus: async () => {
    try {
      return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants/roulette/status'));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.get('http://localhost:3001/api/v1/restaurants/roulette/status', {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  getSession: async (sessionId) => {
    try {
      return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, `/restaurants/roulette/session/${sessionId}`));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          return await axios.get(`http://localhost:3001/api/v1/restaurants/roulette/session/${sessionId}`);
        } catch {}
      }
      throw err;
    }
  },
  getConfig: async () => {
    try {
      return await apiClient.get(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants/roulette/config'));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        try {
          return await axios.get('http://localhost:3001/api/v1/restaurants/roulette/config');
        } catch {}
      }
      throw err;
    }
  },
  updateConfig: async (items) => {
    try {
      return await apiClient.put(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants/roulette/config'), { items });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.put('http://localhost:3001/api/v1/restaurants/roulette/config', { items }, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  }
};

// -----------------------------------------------------------------------------
// 15. Group Order API ("Lập kèo ăn trưa" - Milestone 2 & 3)
// -----------------------------------------------------------------------------
export const groupOrderApi = {
  createRoom: async ({ restaurantId, restaurantName, restaurantImage, hostName, deliveryAddress, note } = {}) => {
    const payload = { restaurantId, restaurantName, restaurantImage, hostName, deliveryAddress, note };
    try {
      return await apiClient.post(buildUrl(ORDER_SERVICE_URL, '/orders/group-order/create'), payload);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !ORDER_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post('http://localhost:3002/api/v1/orders/group-order/create', payload, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  getRoom: async (roomCode) => {
    try {
      return await apiClient.get(buildUrl(ORDER_SERVICE_URL, `/orders/group-order/${roomCode}`));
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !ORDER_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.get(`http://localhost:3002/api/v1/orders/group-order/${roomCode}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  joinRoom: async (roomCode, { displayName, userId, avatar } = {}) => {
    const payload = { displayName, userId, avatar };
    try {
      return await apiClient.post(buildUrl(ORDER_SERVICE_URL, `/orders/group-order/${roomCode}/join`), payload);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !ORDER_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post(`http://localhost:3002/api/v1/orders/group-order/${roomCode}/join`, payload, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  addItem: async (roomCode, itemData) => {
    try {
      return await apiClient.post(buildUrl(ORDER_SERVICE_URL, `/orders/group-order/${roomCode}/items`), itemData);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !ORDER_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post(`http://localhost:3002/api/v1/orders/group-order/${roomCode}/items`, itemData, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  removeItem: async (roomCode, itemId, memberId) => {
    try {
      return await apiClient.delete(buildUrl(ORDER_SERVICE_URL, `/orders/group-order/${roomCode}/items/${itemId}`), {
        data: { memberId }
      });
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !ORDER_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.delete(`http://localhost:3002/api/v1/orders/group-order/${roomCode}/items/${itemId}`, {
            data: { memberId },
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  lockRoom: async (roomCode, { hostId, unlock } = {}) => {
    const payload = { hostId, unlock };
    try {
      return await apiClient.post(buildUrl(ORDER_SERVICE_URL, `/orders/group-order/${roomCode}/lock`), payload);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !ORDER_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post(`http://localhost:3002/api/v1/orders/group-order/${roomCode}/lock`, payload, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  },
  checkout: async (roomCode, payload) => {
    try {
      return await apiClient.post(buildUrl(ORDER_SERVICE_URL, `/orders/group-order/${roomCode}/checkout`), payload);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !ORDER_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post(`http://localhost:3002/api/v1/orders/group-order/${roomCode}/checkout`, payload, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch (fallbackErr) {
          if (fallbackErr?.response) {
            dispatchSessionRevokedIfNeeded({
              status: fallbackErr.response.status,
              code: fallbackErr.response.data?.code,
              message: fallbackErr.response.data?.message,
              url: `/orders/group-order/${roomCode}/checkout`,
            });
            throw fallbackErr;
          }
        }
      }
      throw err;
    }
  }
};

export const assistantApi = {
  chat: async ({ message, history = [], currentPath = '/' }) => {
    const payload = { message, history, currentPath };
    try {
      return await apiClient.post(buildUrl(RESTAURANT_SERVICE_URL, '/restaurants/ai/chat'), payload);
    } catch (err) {
      if (isLocalhost && (err.code === 'ERR_NETWORK' || !err.response) && !RESTAURANT_SERVICE_URL) {
        const token = localStorage.getItem('token');
        try {
          return await axios.post('http://localhost:3001/api/v1/restaurants/ai/chat', payload, {
            headers: token ? { Authorization: `Bearer ${token}` } : {}
          });
        } catch {}
      }
      throw err;
    }
  }
};

export default apiClient;
