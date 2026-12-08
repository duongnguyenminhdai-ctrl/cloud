import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { authApi, dispatchSessionRevokedIfNeeded, SESSION_REVOCATION_CODES } from '../api/client';
import { shouldForceLogoutOnVerifyError } from '../utils/chunkLoadRecovery';
import { subscribeRealtimeStream } from '../utils/realtimeSync';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(() => {
    try {
      const savedUser = localStorage.getItem('user');
      return savedUser ? JSON.parse(savedUser) : null;
    } catch {
      return null;
    }
  });
  const [token, setToken] = useState(() => localStorage.getItem('token') || null);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();
  const userRef = useRef(user);
  const forcedLogoutRef = useRef(false);

  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const clearSessionStorageAndState = useCallback(() => {
    const activeUser = userRef.current;
    const currentUserId = activeUser?.id || activeUser?.userId || activeUser?._id || activeUser?.email;
    setToken(null);
    setUser(null);
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem('cart_items');
    localStorage.removeItem('cart_restaurant');
    localStorage.removeItem('my_orders');
    localStorage.removeItem('foodfast_user_location');
    if (currentUserId) {
      localStorage.removeItem(`cart_items_${currentUserId}`);
      localStorage.removeItem(`cart_restaurant_${currentUserId}`);
      localStorage.removeItem(`my_orders_${currentUserId}`);
      localStorage.removeItem(`foodfast_user_location_${currentUserId}`);
    }
    try {
      Object.keys(localStorage).forEach((key) => {
        if (
          key.startsWith('foodfast_') ||
          key.startsWith('user_coins_') ||
          key.startsWith('cart_') ||
          key.startsWith('my_orders')
        ) {
          localStorage.removeItem(key);
        }
      });
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.clear();
      }
    } catch {}
    // Phát event thông báo đăng xuất toàn cục để LocationContext và các trang reset về địa chỉ mặc định
    window.dispatchEvent(new Event('foodfast:logout'));
  }, []);

  const logout = useCallback(() => {
    forcedLogoutRef.current = false;
    clearSessionStorageAndState();
  }, [clearSessionStorageAndState]);

  const forceLogout = useCallback(
    ({ message, code } = {}) => {
      if (forcedLogoutRef.current && !localStorage.getItem('token')) {
        return;
      }
      forcedLogoutRef.current = true;

      let prevUserRole = userRef.current?.role;
      if (!prevUserRole) {
        try {
          const savedUser = JSON.parse(localStorage.getItem('user') || 'null');
          prevUserRole = savedUser?.role;
        } catch {}
      }
      const isAdminSession =
        prevUserRole === 'ADMIN' ||
        (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin'));

      clearSessionStorageAndState();

      const finalMessage =
        message ||
        (code === 'ACCOUNT_LOCKED'
          ? 'Tài khoản của bạn đã bị khóa bởi Quản trị viên.'
          : code === 'ACCOUNT_DELETED' || code === 'ACCOUNT_NOT_FOUND'
            ? 'Tài khoản của bạn đã bị xóa hoặc không còn tồn tại.'
            : 'Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại.');

      // Ghi foodfast_auth_notice sau sessionStorage.clear() để trang Login hiển thị lý do thu hồi
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(
            'foodfast_auth_notice',
            JSON.stringify({
              code: code || 'SESSION_REVOKED',
              message: finalMessage,
              at: Date.now(),
            })
          );
        }
      } catch {}

      const targetRoute = isAdminSession ? '/admin/login' : '/login';
      if (typeof window !== 'undefined' && window.location.pathname !== targetRoute) {
        navigate(targetRoute, { replace: true });
      }
    },
    [clearSessionStorageAndState, navigate]
  );

  // Kiểm tra token khi khởi động ứng dụng
  useEffect(() => {
    const verifySavedToken = async () => {
      const savedToken = localStorage.getItem('token');
      if (savedToken) {
        try {
          const res = await authApi.verify();
          if (res.data?.success && res.data?.user) {
            setUser(res.data.user);
            localStorage.setItem('user', JSON.stringify(res.data.user));
          }
        } catch (err) {
          const status = err?.response?.status;
          const data = err?.response?.data || {};
          if (shouldForceLogoutOnVerifyError({ status, code: data?.code })) {
            forceLogout({
              message: data?.message,
              code: data?.code,
            });
          } else {
            console.warn('[AuthContext] Tạm giữ phiên đăng nhập cục bộ do lỗi kết nối/máy chủ tạm thời khi verify:', status || err?.message);
          }
        }
      }
      setLoading(false);
    };

    verifySavedToken();
  }, [forceLogout, logout]);

  // Lắng nghe sự kiện thu hồi phiên từ Axios interceptor / fallback
  useEffect(() => {
    const handleSessionRevoked = (event) => {
      const detail = event?.detail || {};
      forceLogout({
        message: detail.message,
        code: detail.code,
      });
    };
    window.addEventListener('foodfast:session-revoked', handleSessionRevoked);
    return () => window.removeEventListener('foodfast:session-revoked', handleSessionRevoked);
  }, [forceLogout]);

  // Luồng SSE thu hồi phiên realtime + watchdog 30s + kiểm tra khi quay lại tab/focus
  useEffect(() => {
    if (!token || loading) return undefined;

    const verifyActiveSession = async () => {
      try {
        const res = await authApi.verify();
        if (res?.data?.success && res?.data?.user) {
          setUser((prev) => {
            const nextUser = { ...prev, ...res.data.user };
            try {
              localStorage.setItem('user', JSON.stringify(nextUser));
            } catch {}
            return nextUser;
          });
        }
      } catch (err) {
        const status = err?.response?.status;
        const data = err?.response?.data || {};
        if (status === 401 || (status === 403 && SESSION_REVOCATION_CODES.has(data.code))) {
          dispatchSessionRevokedIfNeeded({
            status,
            code: data.code,
            message: data.message,
            url: '/auth/verify',
          });
        }
      }
    };

    const unsubscribe = subscribeRealtimeStream({
      service: 'auth',
      path: '/auth/session/stream',
      events: ['session.revoked'],
      fallbackIntervalMs: 30000,
      broadcastChannels: ['__session_revoked__'],
      enabled: Boolean(token),
      onEvent: (eventName, payload) => {
        if (eventName !== 'session.revoked') return;
        forceLogout({
          message: payload?.message,
          code: payload?.code || 'SESSION_REVOKED',
        });
      },
      onAuthError: (errInfo) => {
        if (
          errInfo?.status === 401 ||
          (errInfo?.code && SESSION_REVOCATION_CODES.has(errInfo.code))
        ) {
          forceLogout({
            message: errInfo?.message,
            code: errInfo?.code || 'SESSION_REVOKED',
          });
        }
      },
      onPoll: async (reason) => {
        if (reason !== 'init') {
          await verifyActiveSession();
        }
      },
    });

    return () => {
      unsubscribe();
    };
  }, [token, loading, forceLogout]);

  const login = async (email, password) => {
    try {
      const res = await authApi.login({ email, password });
      if (res.data?.success) {
        const { token: newToken, user: newUser } = res.data;
        forcedLogoutRef.current = false;
        setToken(newToken);
        setUser(newUser);
        localStorage.setItem('token', newToken);
        localStorage.setItem('user', JSON.stringify(newUser));
        return { success: true, user: newUser };
      }
      return { success: false, message: res.data?.message || 'Đăng nhập thất bại' };
    } catch (error) {
      const message = error.response?.data?.message || error.message || 'Lỗi kết nối máy chủ';
      return { success: false, message };
    }
  };

  const register = async (userData) => {
    try {
      const res = await authApi.register(userData);
      if (res.data?.success) {
        const { token: newToken, user: newUser } = res.data;
        forcedLogoutRef.current = false;
        setToken(newToken);
        setUser(newUser);
        localStorage.setItem('token', newToken);
        localStorage.setItem('user', JSON.stringify(newUser));
        return { success: true, user: newUser };
      }
      return { success: false, message: res.data?.message || 'Đăng ký thất bại' };
    } catch (error) {
      const message = error.response?.data?.message || error.message || 'Lỗi đăng ký tài khoản';
      return { success: false, message };
    }
  };

  const loginWithToken = useCallback((newToken, newUser) => {
    forcedLogoutRef.current = false;
    setToken(newToken);
    setUser(newUser);
    localStorage.setItem('token', newToken);
    localStorage.setItem('user', JSON.stringify(newUser));
  }, []);

  const updateUserProfile = (updatedData) => {
    setUser((prev) => {
      const nextUser = { ...prev, ...updatedData };
      localStorage.setItem('user', JSON.stringify(nextUser));
      return nextUser;
    });
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isAuthenticated: !!token,
        loading,
        login,
        loginWithToken,
        register,
        updateUserProfile,
        logout,
        forceLogout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth phải được sử dụng bên trong AuthProvider');
  }
  return context;
};

