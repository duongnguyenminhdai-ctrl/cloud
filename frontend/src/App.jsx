import React, { useEffect, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import { AuthProvider } from './context/AuthContext';
import { CartProvider } from './context/CartContext';
import { LocationProvider } from './context/LocationContext';
import Navbar from './components/Navbar';
import BottomNavigation from './components/BottomNavigation';
import FoodFastAssistant from './components/FoodFastAssistant';
import { RouteErrorBoundary, lazyWithRetry } from './components/RouteErrorBoundary';
import { installVitePreloadErrorHandler } from './utils/chunkLoadRecovery';
import Home from './pages/Home';
import IntroPage from './pages/IntroPage';

installVitePreloadErrorHandler();

// Lazy-load các trang thứ cấp & quản trị nặng kèm tự phục hồi khi rolling deploy đổi chunk hash
const RestaurantDetail = lazyWithRetry(() => import('./pages/RestaurantDetail'));
const Login = lazyWithRetry(() => import('./pages/Login'));
const Register = lazyWithRetry(() => import('./pages/Register'));
const ForgotPassword = lazyWithRetry(() => import('./pages/ForgotPassword'));
const Checkout = lazyWithRetry(() => import('./pages/Checkout'));
const OrderTracking = lazyWithRetry(() => import('./pages/OrderTracking'));
const OrdersPage = lazyWithRetry(() => import('./pages/OrdersPage'));
const ProfilePage = lazyWithRetry(() => import('./pages/ProfilePage'));
const MerchantRegister = lazyWithRetry(() => import('./pages/MerchantRegister'));
const MerchantStatus = lazyWithRetry(() => import('./pages/MerchantStatus'));
const MerchantDashboard = lazyWithRetry(() => import('./pages/MerchantDashboard'));
const AdminDashboard = lazyWithRetry(() => import('./pages/AdminDashboard'));
const AdminLogin = lazyWithRetry(() => import('./pages/AdminLogin'));
const GroupOrderPage = lazyWithRetry(() => import('./pages/GroupOrderPage'));

const INTRO_BYPASS_PREFIXES = [
  '/intro',
  '/orders',
  '/group-order',
  '/checkout',
  '/cart',
  '/login',
  '/register',
  '/forgot-password',
  '/profile',
  '/admin',
  '/merchant',
  '/store'
];

export function shouldBypassIntroGatekeeper(pathname = '') {
  return INTRO_BYPASS_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

function RouteLoadingFallback() {
  return (
    <div className="flex-1 flex items-center justify-center py-20">
      <div className="w-9 h-9 rounded-full border-3 border-[#EE4D2D]/25 border-t-[#EE4D2D] animate-spin" />
    </div>
  );
}

// Bộ kiểm soát Intro Gatekeeper:
// Giữ trải nghiệm trang mở đầu cho Trang Chủ (/), nhưng không chặn các luồng giao dịch, callback OAuth/VNPay & quản trị.
function IntroGatekeeper({ children }) {
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    if (shouldBypassIntroGatekeeper(location.pathname)) return;
    try {
      const navEntries = performance.getEntriesByType('navigation');
      if (navEntries.length > 0 && navEntries[0].type === 'navigate') {
        const fromButton = sessionStorage.getItem('foodfast_intro_button_clicked');
        if (!fromButton) {
          sessionStorage.removeItem('foodfast_intro_passed');
        } else {
          sessionStorage.removeItem('foodfast_intro_button_clicked');
        }
      }
    } catch { }
  }, []);

  useEffect(() => {
    if (shouldBypassIntroGatekeeper(location.pathname)) {
      sessionStorage.setItem('foodfast_intro_passed', 'true');
      return;
    }

    const introPassed = sessionStorage.getItem('foodfast_intro_passed');
    if (introPassed !== 'true') {
      const fullUrl = location.pathname + location.search + location.hash;
      if (fullUrl && fullUrl !== '/') {
        sessionStorage.setItem('foodfast_pending_url', fullUrl);
      }
      navigate('/intro', { replace: true });
    }
  }, [location.pathname, location.search, navigate]);

  return children;
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    if (pathname !== '/') {
      window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    }
  }, [pathname]);
  return null;
}

function AppContent() {
  const location = useLocation();
  const isIntro = location.pathname === '/intro';
  const isAuthPage = ['/login', '/register', '/forgot-password', '/admin/login'].includes(location.pathname);

  return (
    <IntroGatekeeper>
      <ScrollToTop />
      <div
        className={`min-h-screen flex flex-col font-sans relative w-full max-w-full overflow-x-hidden ${isAuthPage
          ? 'bg-transparent'
          : 'bg-[var(--app-bg,#ece7dc)] dark:bg-[#161412] text-[#2b2721] dark:text-[#ede6d8]'
          }`}
      >
        {/* Lớp nền Wash màu nước nghệ thuật Sổ Tay Ký Họa áp dụng toàn hệ thống (trừ các trang Auth) */}
        {!isAuthPage && !isIntro && (
          <>
            <div
              className="fixed inset-0 pointer-events-none z-0 opacity-45 dark:opacity-20 dark:brightness-50 bg-cover bg-top transition-opacity duration-300"
              style={{ backgroundImage: 'url("/landing-pages/meng-to-sketchbook/bg-wash.jpg")' }}
              aria-hidden="true"
            />
            <div
              className="fixed inset-0 pointer-events-none z-0 bg-gradient-to-b from-[#ece7dc]/30 via-[#ece7dc]/70 to-[#ece7dc] dark:from-[#161412]/40 dark:via-[#161412]/80 dark:to-[#161412] opacity-90 transition-colors duration-300"
              aria-hidden="true"
            />
          </>
        )}

        {!isIntro && <Navbar />}
        <main className={`flex-1 flex flex-col w-full max-w-full min-w-0 overflow-x-hidden ${!isAuthPage && !isIntro ? 'relative z-10 pb-16 md:pb-0' : ''}`}>
          <RouteErrorBoundary resetKey={location.pathname}>
          <Suspense fallback={<RouteLoadingFallback />}>
          <Routes>
            {/* Trang Intro mở đầu */}
            <Route path="/intro" element={<IntroPage />} />

            {/* Khách hàng */}
            <Route path="/" element={<Home />} />
            <Route path="/restaurants/:id" element={<RestaurantDetail />} />
            <Route path="/group-order/:roomCode" element={<GroupOrderPage />} />
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/checkout" element={<Checkout />} />
            <Route path="/orders" element={<OrdersPage />} />
            <Route path="/cart" element={<OrdersPage initialTab="cart" />} />
            <Route path="/orders/:orderId" element={<OrderTracking />} />
            <Route path="/profile" element={<ProfilePage />} />

            {/* Sổ Tay Ký Họa Ẩm Thực FoodFast giờ đây chính là Trang Chủ (Home) */}
            <Route path="/sketchbook" element={<Navigate to="/" replace />} />
            <Route path="/ky-hoa" element={<Navigate to="/" replace />} />

            {/* Cửa hàng của tôi (My Store & Seller Onboarding) */}
            <Route path="/merchant/register" element={<MerchantRegister />} />
            <Route path="/store/onboarding" element={<MerchantRegister />} />
            <Route path="/merchant/status" element={<MerchantStatus />} />
            <Route path="/merchant/dashboard" element={<MerchantDashboard />} />

            {/* Quản trị viên (Admin Portal) */}
            <Route path="/admin" element={<AdminDashboard />} />
            <Route path="/admin/login" element={<AdminLogin />} />

            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          </Suspense>
          </RouteErrorBoundary>
        </main>

        {/* Footer Sổ Tay Ký Họa FoodFast đồng bộ toàn hệ thống */}
        {!isAuthPage && !isIntro && (
          <footer className="relative z-10 border-t border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.12)] bg-[#f7f4ee]/90 dark:bg-[#1c1916]/95 backdrop-blur-xs py-8 mt-auto text-[#2b2721] dark:text-[#ede6d8]">
            <div className="max-w-5xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-4 text-center sm:text-left">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-full overflow-hidden shrink-0 drop-shadow-xs">
                  <img
                    src="/foodfast-logo.png"
                    alt="FoodFast Logo"
                    className="w-full h-full object-contain"
                  />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-serif text-xl font-bold tracking-tight text-[#2b2721] dark:text-[#ede6d8]">
                      FoodFast
                    </span>
                    <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-full bg-[#f2ece1] dark:bg-[#2b2520] text-[#9a6a3e] dark:text-[#e5b887] border border-[rgba(154,106,62,0.2)] dark:border-[rgba(181,129,76,0.3)]">
                      Sổ tay mỹ vị
                    </span>
                  </div>
                  <p className="text-xs text-[#2b2721]/65 dark:text-[#ede6d8]/65 font-serif italic mt-0.5">
                    Hương vị truyền thống & ngàn món ngon giao nhanh siêu tốc
                  </p>
                </div>
              </div>
              <div className="text-xs text-[#2b2721]/55 dark:text-[#ede6d8]/55 space-y-1 sm:text-right">
                <p>© 2026 FoodFast. Nền tảng ẩm thực & ký họa mỹ vị Việt Nam.</p>
                <p className="text-[11px] font-mono text-[#9a6a3e] dark:text-[#e5b887]">Mỹ vị Việt Nam — Giao nhanh tận cửa</p>
              </div>
            </div>
          </footer>
        )}
        {/* Thanh Điều Hướng Đáy Màn Hình Cho Mobile (Bottom Navigation Bar - Ẩn tại Checkout để nhường chỗ cho nút Đặt Hàng cố định) */}
        {!isIntro && !isAuthPage && location.pathname !== '/checkout' && <BottomNavigation />}
        {/* Trợ lý AI FoodFast ở góc phải dưới (Ẩn tại /intro) */}
        {!isIntro && <FoodFastAssistant />}
      </div>
    </IntroGatekeeper>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <LocationProvider>
            <CartProvider>
              <AppContent />
            </CartProvider>
          </LocationProvider>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}
