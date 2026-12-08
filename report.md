# BÁO CÁO TOÀN DIỆN KIẾN TRÚC, TÍNH NĂNG VÀ HƯỚNG DẪN KIỂM THỬ HỆ THỐNG FOODFAST (`foodorders`)

> **Mục tiêu tài liệu:** Cung cấp bức tranh toàn cảnh, chi tiết về cây thư mục mã nguồn, chức năng của từng file/thư mục, kiến trúc phân tán (Microservices), danh mục tính năng hoàn chỉnh, cơ chế vận hành các luồng nghiệp vụ cốt lõi (End-to-End Flows) và bộ hướng dẫn kiểm thử chi tiết phục vụ cho việc bàn giao, nghiên cứu và kiểm thử lỗi (QA/Testing) trực tiếp trên toàn hệ thống.

---

## MỤC LỤC
1. [Tổng Quan Dự Án & Công Nghệ](#1-tổng-quan-dự-án--công-nghệ)
2. [Cây Thư Mục Toàn Bộ Hệ Thống & Chức Năng Từng File](#2-cây-thư-mục-toàn-bộ-hệ-thống--chức-năng-từng-file)
   - [Thư mục gốc & Cấu hình Hạ tầng](#21-thư-mục-gốc--cấu-hình-hạ-tầng)
   - [Frontend Client (`frontend/`)](#22-frontend-client-frontend)
   - [Auth Service (`services/auth-service/`)](#23-auth-service-servicesauth-service)
   - [Restaurant Service (`services/restaurant-service/`)](#24-restaurant-service-servicesrestaurant-service)
   - [Order Service (`services/order-service/`)](#25-order-service-servicesorder-service)
   - [Payment Service (`services/payment-service/`)](#26-payment-service-servicespayment-service)
   - [Delivery Service (`services/delivery-service/`)](#27-delivery-service-servicesdelivery-service)
   - [Thư mục Gateway, Scripts & Tests](#28-thư-mục-gateway-scripts--tests)
3. [Kiến Trúc Hệ Thống & Mô Hình Dữ Liệu Phân Tán](#3-kiến-trúc-hệ-thống--mô-hình-dữ-liệu-phân-tán)
4. [Danh Mục Tính Năng Chi Tiết Theo Phân Hệ (Modules & Features)](#4-danh-mục-tính-năng-chi-tiết-theo-phân-hệ-modules--features)
5. [Các Luồng Nghiệp Vụ Cốt Lõi & Cơ Chế Xử Lý (End-to-End Flows)](#5-các-luồng-nghiệp-vụ-cốt-lõi--cơ-chế-xử-lý-end-to-end-flows)
   - [Luồng 1: Xác thực & Quản lý Tài khoản (Auth & Profile)](#luồng-1-xác-thực--quản-lý-tài-khoản-auth--profile)
   - [Luồng 2: Onboarding & Vận hành Quán Ăn (Merchant Operations)](#luồng-2-onboarding--vận-hành-quán-ăn-merchant-operations)
   - [Luồng 3: "Hôm nay ăn gì?" (Hòm Quay Gợi Ý Món Ăn Giải Trí)](#luồng-3-hôm-nay-ăn-gì-hòm-quay-gợi-ý-món-ăn-giải-trí)
   - [Luồng 4: "Lập kèo ăn trưa" (Group Order - Đặt đơn nhóm realtime)](#luồng-4-lập-kèo-ăn-trưa-group-order---đặt-đơn-nhóm-realtime)
   - [Luồng 5: Đặt hàng, Đối soát Dòng tiền & Quyết toán (Order & Settlement)](#luồng-5-đặt-hàng-đối-soát-dòng-tiền--quyết-toán-order--settlement)
   - [Luồng 6: Thanh toán VNPay Sandbox & Đồng bộ trạng thái](#luồng-6-thanh-toán-vnpay-sandbox--đồng-bộ-trạng-thái)
   - [Luồng 7: Giao hàng Realtime & Máy trạng thái vận đơn](#luồng-7-giao-hàng-realtime--máy-trạng-thái-vận-đơn)
   - [Luồng 8: Đánh giá Quán nhận Xu & Chăm sóc khách hàng (Review & Coins)](#luồng-8-đánh-giá-quán-nhận-xu--chăm-sóc-khách-hàng-review--coins)
6. [Cơ Chế Sự Kiện Bất Đồng Bộ (Event-Driven với RabbitMQ & SSE)](#6-cơ-chế-sự-kiện-bất-đồng-bộ-event-driven-với-rabbitmq--sse)
7. [Bảng Tra Cứu API Endpoints Trọng Yếu](#7-bảng-tra-cứu-api-endpoints-trọng-yếu)
8. [Hướng Dẫn Kiểm Thử Hệ Thống Cho Đồng Nghiệp (QA Testing Manual)](#8-hướng-dẫn-kiểm-thử-hệ-thống-cho-đồng-nghiệp-qa-testing-manual)
   - [Chạy tự động các bộ kiểm thử tự động (Automated Test Suites)](#81-chạy-tự-động-các-bộ-kiểm-thử-tự-động-automated-test-suites)
   - [Kịch bản kiểm thử thủ công từng tính năng (Manual Test Cases)](#82-kịch-bản-kiểm-thử-thủ-công-từng-tính-năng-manual-test-cases)
   - [Kiểm tra tính toàn vẹn dữ liệu (System Data Integrity Audit)](#83-kiểm-tra-tính-toàn-vẹn-dữ-liệu-system-data-integrity-audit)

---

## 1. TỔNG QUAN DỰ ÁN & CÔNG NGHỆ

- **Tên thương hiệu chính thức:** **FoodFast** *(Nền tảng đặt đồ ăn trực tuyến kết hợp nét văn hóa Sổ Tay Ký Họa Mỹ Vị Việt Nam)*.
- **Phong cách thiết kế:** Giao diện thương mại điện tử hiện đại, màu sắc chủ đạo Cam Đỏ (`#EE4D2D`) kết hợp Nâu Gỗ (`#9a6a3e` / `#845831`), hỗ trợ đầy đủ **Light / Dark Mode**, loại bỏ hoàn toàn các biểu tượng AI gây hiểu lầm, sử dụng biểu tượng TMĐT chuẩn (`Star`, `Flame`, `Tag`, `Coins`, `Users`, `Gift`, `Lock`).
- **Kiến trúc:** Microservices kết hợp Event-Driven Architecture, giao tiếp đồng bộ qua RESTful API/HTTP và bất đồng bộ qua RabbitMQ (Topic Exchange) cùng Server-Sent Events (SSE) & WebSocket (`socket.io`).
- **Công nghệ nền tảng:**
  - **Frontend:** React 18, Vite 5, TailwindCSS, Lucide React, Axios, Canvas Confetti.
  - **API Gateway:** Nginx Reverse Proxy (phân luồng API, routing service, WebSocket proxy).
  - **Backend Runtimes:** Node.js (Express framework) chia thành 5 độc lập services.
  - **Cơ sở dữ liệu:** 5 Database riêng biệt trên MongoDB Atlas (`cluster1.1aa64fz.mongodb.net`): `auth_db`, `restaurant_db`, `order_db`, `payment_db`, `delivery_db`.
  - **Bộ nhớ đệm & Phân tán:** Redis (Cache danh mục/quán đề xuất, Rate Limiting, Atomic Counter).
  - **Hàng đợi tin nhắn:** RabbitMQ / CloudAMQP (`food_order_topic`).
  - **Bên thứ ba (Third-party):** VNPay Sandbox (Cổng thanh toán), Cloudinary (Lưu trữ ảnh đa phương tiện), Nodemailer (Email OTP), Firebase Authentication (Xác thực số điện thoại di động Việt Nam qua SMS OTP + invisible reCAPTCHA).

---

## 2. CÂY THƯ MỤC TOÀN BỘ HỆ THỐNG & CHỨC NĂNG TỪNG FILE

### 2.1 Thư mục gốc & Cấu hình Hạ tầng

```
d:\aKTS\DM\foodorders/
├── .env.example                  # Mẫu biến môi trường chung toàn hệ thống
├── docker-compose.yml            # Docker Compose điều phối toàn bộ cụm: Gateway, Frontend, 5 Services, Redis, RabbitMQ
├── GEMINI.md                     # Bản quy ước chuẩn, thương hiệu FoodFast và nguyên tắc kỹ thuật
├── package.json                  # Root package quản lý dependencies test dùng chung (Jest, Supertest, Mongoose)
├── render.yaml                   # Bản thiết kế triển khai tự động hạ tầng Backend lên Cloud Render
├── TEST_READY.md                 # Tài liệu biên bản nghiệm thu kiểm thử tự động toàn diện
├── test-connections.js           # Script kiểm tra khả năng kết nối tới MongoDB, Redis, RabbitMQ
├── vercel.json                   # Cấu hình rewrite và deploy Vercel cho Frontend
└── report.md                     # [File hiện tại] Báo cáo chi tiết toàn diện hệ thống
```

---

### 2.2 Frontend Client (`frontend/`)

Thư mục giao diện người dùng, xây dựng trên React + Vite, hỗ trợ Responsive từ Mobile đến Desktop:

```
frontend/
├── index.html                    # File HTML gốc (Single Page Application entry)
├── vite.config.js                # Cấu hình Vite bundler, proxy API dev và build tối ưu
├── tailwind.config.js            # Thiết lập theme Tailwind, màu sắc, font chữ và animation
├── postcss.config.js             # Bộ xử lý CSS
├── vercel.json / nginx.conf      # Cấu hình webserver khi deploy tĩnh (Vercel / Nginx container)
├── package.json                  # Dependencies: react, react-router-dom, lucide-react, axios...
├── public/                       # Tài nguyên tĩnh: logo, hình ảnh đặc sản, âm thanh quay thưởng
│   ├── foodfast-logo.png         # Logo chính thức FoodFast
│   ├── case.png / warehouse.png  # Hình ảnh minh họa
│   ├── assets/food/              # Ảnh mẫu món ăn thực tế chất lượng cao
│   ├── sounds/                   # Âm thanh hiệu ứng quay thưởng (roulette tick, win...)
│   └── landing-pages/            # Tài nguyên hình nền cọ vẽ màu nước nghệ thuật
└── src/
    ├── App.jsx                   # Điều hướng chính (React Router), Quản lý Layout, IntroGatekeeper
    ├── main.jsx                  # Điểm khởi động React (DOM Mount)
    ├── index.css                 # CSS toàn cục, định nghĩa biến CSS Light/Dark mode
    │
    ├── api/
    │   └── client.js             # Axios Client trung tâm: cấu hình baseURL qua Gateway, tự động đính kèm Bearer Token JWT, fallback cổng cục bộ khi cần
    │
    ├── context/                  # React Contexts quản trị trạng thái toàn cục
    │   ├── AuthContext.jsx       # Lưu trữ User đăng nhập, token, role (CUSTOMER, MERCHANT, ADMIN), số dư Xu
    │   ├── CartContext.jsx       # Giỏ hàng phía khách: thêm/sửa/xóa món, tính tạm tính, ghi nhớ LocalStorage
    │   ├── LocationContext.jsx   # Thành phố đang chọn, tọa độ GPS hiện tại của người dùng
    │   └── ThemeContext.jsx      # Quản trị chế độ Sáng (Light) / Tối (Dark)
    │
    ├── components/               # Các UI Components tái sử dụng
    │   ├── AddressPickerModal.jsx     # Modal chọn địa chỉ giao hàng từ sổ địa chỉ hoặc nhập địa chỉ mới
    │   ├── BottomNavigation.jsx      # Thanh điều hướng cố định chân màn hình cho thiết bị Mobile
    │   ├── CitySelector.jsx          # Menu chọn thành phố (TP.HCM, Hà Nội, Đà Nẵng, Cần Thơ...)
    │   ├── DailyCheckInModal.jsx     # Hộp thoại điểm danh 25 ngày nhận Xu và Voucher GIAM30K
    │   ├── DeliveryBadge.jsx         # Nhãn hiển thị thời gian giao và phí vận chuyển
    │   ├── DishCustomizationModal.jsx# Hộp thoại chọn tùy biến món (Size, Topping, Ghi chú, Số lượng)
    │   ├── FlashlightAuthCard.jsx    # Card đồ họa hiệu ứng đèn pin rọi sáng trong trang đăng nhập
    │   ├── FoodRouletteModal.jsx     # Hòm quay "Hôm nay ăn gì?": Băng chuyền món tiêu biểu, không giới hạn lượt, React Portal z-[99999]
    │   ├── GroupOrderMenuModal.jsx   # Modal xem thực đơn quán ăn cho thành viên trong phòng nhóm
    │   ├── HomeSketchbookSection.jsx # Section Sổ tay Ký họa Ẩm thực tại trang chủ: tự scroll mượt & đồng bộ hiệu ứng lật sách 3D
    │   ├── MengToSketchbookLandingPage.jsx # Trình diễn nghệ thuật visual sketchbook
    │   ├── Navbar.jsx                # Thanh Header chính: Tìm kiếm, Chọn tỉnh, Nút Hôm nay ăn gì?, Giỏ hàng, Chuông, Avatar
    │   ├── NotificationBell.jsx      # Chuông thông báo realtime (SSE), hiển thị badge và danh sách thông báo
    │   ├── Pagination.jsx            # Thanh phân trang chuẩn cho các bảng dữ liệu
    │   ├── PhoneVerificationBox.jsx  # Hộp thoại nhập SĐT và xác minh SMS OTP Firebase
    │   ├── PromotionPopupModal.jsx   # Popup Flash Sale & mã giảm giá chào đón người dùng
    │   ├── UpdateVariantModal.jsx    # Modal cập nhật nhanh món ăn/biến thể
    │   ├── UserAvatar.jsx            # Hiển thị avatar người dùng (Cloudinary URL hoặc ký tự viết tắt)
    │   ├── UserProfileModal.jsx      # Hộp thoại cập nhật hồ sơ cá nhân
    │   └── VoucherPickerModal.jsx    # Modal chọn voucher Sàn + voucher Quán khi thanh toán
    │
    ├── pages/                    # Các trang màn hình chính
    │   ├── Home.jsx                  # Trang chủ: Banner, Vòng quay, Bộ lọc món, Danh sách nhà hàng
    │   ├── RestaurantDetail.jsx      # Chi tiết quán: Banner quán, Menu theo nhóm, Đánh giá Shopee-style, Nút Lập kèo ăn trưa
    │   ├── GroupOrderPage.jsx        # Phòng đặt nhóm: Xem danh sách thành viên, món đã chọn, bảng chia bill, nút Chốt đơn
    │   ├── Checkout.jsx              # Thanh toán: Chọn địa chỉ, áp voucher (tối ưu layout chống tràn nút), dùng Xu, tích hợp Group Order, chọn COD/VNPay
    │   ├── OrdersPage.jsx            # Lịch sử đơn hàng: Các tab trạng thái, Đánh giá quán nhận 1.000 Xu
    │   ├── OrderTracking.jsx         # Theo dõi lộ trình đơn hàng realtime, xem vị trí shipper trên bản đồ
    │   ├── ProfilePage.jsx           # Hồ sơ cá nhân: Đổi mật khẩu, Sổ địa chỉ, Xác thực SĐT, Quản lý số dư Xu
    │   ├── Login.jsx / Register.jsx  # Đăng nhập & Đăng ký bằng Email OTP, Google OAuth hoặc SĐT
    │   ├── ForgotPassword.jsx        # Khôi phục mật khẩu qua Email OTP
    │   ├── IntroPage.jsx             # Trang mở đầu nghệ thuật Sổ Tay Ký Họa (Intro Gatekeeper)
    │   ├── MerchantRegister.jsx      # Đăng ký mở quán mới (Thông tin quán, CCCD, Ngân hàng, Loại hình KD)
    │   ├── MerchantStatus.jsx        # Tra cứu trạng thái xét duyệt quán (Chờ duyệt / Đã duyệt / Bị từ chối)
    │   ├── MerchantDashboard.jsx     # Bảng điều khiển chủ quán: Quản lý món/topping, đơn hàng, doanh thu thật, ví đối tác & mã PIN, nhân viên, voucher quán
    │   ├── AdminDashboard.jsx        # Bảng quản trị hệ thống: Duyệt quán, cấm/mở quán, cấp tiền ví cho quán, quản lý user, voucher sàn, quản lý Hòm Quay Món Ngon, cấu hình SĐT
    │   └── AdminLogin.jsx            # Đăng nhập chuyên biệt cho tài khoản ADMIN
    │
    └── utils/                    # Thư viện tiện ích phía Frontend
        ├── caseAudio.js              # Phát âm thanh click, tick quay và chiến thắng
        ├── caseMechanics.js          # Tính toán góc quay chính xác và chỉ số trúng giải (0-7)
        ├── deliveryEstimate.js       # Tính toán thời gian giao hàng ước tính theo khoảng cách
        ├── dishCustomization.js      # Tiện ích định dạng giá topping và biến thể
        ├── firebase.js               # Khởi tạo Firebase SDK (Phone Auth, RecaptchaVerifier)
        ├── geocoding.js              # Tính khoảng cách đường chim bay (Haversine) giữa khách và quán
        ├── horizontalScroll.js       # Hỗ trợ cuộn ngang danh mục bằng chuột
        ├── imageHelpers.js           # Chuẩn hóa đường dẫn ảnh Cloudinary / Local
        ├── merchantSettlement.js     # Tiện ích hỗ trợ hiển thị tính toán quyết toán ví
        ├── pricingEngine.js          # Tính toán biểu phí giao hàng (đồng bộ với backend)
        ├── realtimeSync.js           # Quản lý kết nối SSE nhận cập nhật đơn và số dư
        └── smoothInteractions.js     # Xử lý hiệu ứng giao diện mượt mà
```

---

### 2.3 Auth Service (`services/auth-service/`)

Chịu trách nhiệm về định danh, phân quyền, xác thực đa phương thức và hệ sinh thái Xu FoodFast:

```
services/auth-service/
├── server.js                     # Điểm khởi chạy Service, nạp cấu hình và kết nối database
├── app.js                        # Express App, cài đặt middleware bảo mật (Helmet, CORS, Rate Limit)
├── package.json                  # Cấu hình dependencies: bcryptjs, jsonwebtoken, nodemailer, firebase-admin
├── tests/                        # Bộ kiểm thử đơn vị & kiểm thử bảo mật
│   ├── auth.test.js              # Kiểm thử đăng ký, đăng nhập, JWT, đổi mật khẩu, sổ địa chỉ
│   ├── adversarialChallenge.test.js # Kiểm thử phòng chống tấn công brute-force, DoS OTP, SQL/NoSQL Injection
│   └── phoneVerification.test.js # Kiểm thử xác thực số điện thoại Firebase, chống trùng lặp SĐT
└── src/
    ├── config/db.js              # Kết nối Mongoose tới auth_db trên MongoDB Atlas
    ├── models/
    │   ├── User.js               # Schema người dùng: email, password, role, coins, addresses, phone, phoneVerified
    │   ├── DailyCheckIn.js       # Schema lịch sử điểm danh hàng ngày và các mốc quà (milestones)
    │   └── SystemConfig.js       # Schema lưu cấu hình động của sàn (bật/tắt bắt buộc xác minh SĐT)
    ├── controllers/
    │   ├── authController.js     # Logic: Đăng ký/nhập, OTP email, Google OAuth, Sổ địa chỉ, Xu thưởng, Admin quản trị User
    │   └── checkInController.js  # Logic: Điểm danh nhận Xu hàng ngày, kiểm tra điều kiện nhận voucher GIAM30K
    ├── middlewares/
    │   ├── authMiddleware.js     # Middleware verifyToken (giải mã JWT), requireAdmin, requireMerchant
    │   └── securityMiddleware.js # Rate limiter cho Auth (100 req/15p) và OTP (5 req/15p)
    ├── routes/
    │   └── authRoutes.js         # Khai báo toàn bộ endpoints cho Auth, Profile, Phone, Checkin, Admin
    └── utils/
        ├── cloudinary.js         # Upload avatar người dùng lên Cloudinary
        ├── firebaseAdmin.js      # Kết nối Firebase Admin SDK kiểm tra token SMS OTP
        ├── mailer.js             # Gửi email OTP bằng Nodemailer (SMTP Gmail)
        ├── redis.js              # Kết nối Redis hỗ trợ blacklist token và rate limit
        └── systemConfig.js       # Tiện ích đọc nhanh cấu hình hệ thống
```

---

### 2.4 Restaurant Service (`services/restaurant-service/`)

Trọng tâm vận hành của toàn bộ quán ăn, thực đơn, khuyến mãi, đánh giá và vòng quay may mắn:

```
services/restaurant-service/
├── server.js                     # Khởi chạy cổng 3001, kết nối MongoDB Atlas & RabbitMQ
├── app.js                        # Cấu hình Express app, middleware phân quyền
├── package.json                  # Dependencies: mongoose, amqplib, redis, multer, cloudinary
├── tests/                        # 6 Test Suites kiểm thử chuyên sâu
│   ├── restaurant.test.js        # Test CRUD quán, thực đơn, tìm kiếm, phân trang
│   ├── roulette.test.js          # Test Hòm quay gợi ý món (không giới hạn lượt, cho phép guest, Admin CRUD /config)
│   ├── walletSettlement.test.js  # Test ví đối tác, cơ chế rút tiền, xác thực mã PIN
│   ├── voucherWorker.test.js     # Test worker tặng voucher khuyến mãi qua RabbitMQ
│   ├── customerNotification.test.js # Test CRUD và realtime thông báo khách hàng
│   └── notificationsRealtime.test.js# Test Server-Sent Events (SSE) đồng bộ tức thì cho chủ quán
└── src/
    ├── config/
    │   ├── db.js                 # Kết nối restaurant_db
    │   └── redis.js              # Kết nối Redis client cho cache và atomic counters
    ├── models/
    │   ├── Restaurant.js         # Schema quán ăn: tên, địa chỉ, GPS, menuItems, ví đối tác, nhân viên, giờ mở cửa
    │   ├── Voucher.js            # Schema voucher (Sàn / Quán, loại giảm %, tiền mặt, lượt dùng)
    │   ├── Review.js             # Schema đánh giá: số sao, tiêu chí đóng gói/vận chuyển, hình ảnh, phản hồi
    │   ├── RouletteSession.js    # Schema phiên quay Roulette cũ (giữ tương thích mô hình dữ liệu)
    │   ├── RouletteSpinLog.js    # Schema nhật ký quay cũ (giữ tương thích mô hình dữ liệu)
    │   ├── RouletteConfig.js     # Cấu hình danh sách món tiêu biểu trong Hòm Quay từ Admin
    │   └── CustomerNotification.js # Schema thông báo người dùng (hạn TTL 7 ngày tự hủy)
    ├── controllers/
    │   ├── restaurantController.js # Quản lý quán, menu, topping, trạng thái mở/bận, ví, nhân viên, SSE
    │   ├── voucherController.js    # Quản lý voucher của sàn và của riêng từng quán
    │   ├── reviewController.js     # Khách đánh giá quán, like review, quán phản hồi đánh giá
    │   ├── rouletteController.js   # Quay chọn 8 món ngẫu nhiên giải trí (không giới hạn lượt) & API cấu hình Hòm Quay cho Admin
    │   ├── customerNotificationController.js # Quản lý thông báo chuông khách hàng
    │   ├── recommendationController.js       # Thuật toán gợi ý quán ăn ngon theo vị trí và rating
    │   └── uploadController.js     # Xử lý upload ảnh món ăn và banner quán lên Cloudinary
    ├── routes/
    │   ├── restaurantRoutes.js   # Định tuyến tổng quán ăn, menu, ví đối tác, SSE, Admin
    │   ├── rouletteRoutes.js     # Endpoints Hòm Quay (/spin, /status, /config [GET public, PUT ADMIN], /session/:id)
    │   ├── voucherRoutes.js      # Endpoints voucher sàn & quán
    │   ├── reviewRoutes.js       # Endpoints đánh giá, like, reply
    │   └── customerNotificationRoutes.js # Endpoints chuông thông báo
    ├── workers/
    │   └── voucherIncentiveWorker.js # Lắng nghe RabbitMQ sự kiện review.submitted để tặng voucher tri ân
    └── utils/
        ├── realtimeHub.js        # Quản lý danh sách kết nối SSE cho Admin, Merchant và Khách
        ├── settlementEngine.js   # Thuật toán tính toán dòng tiền đối soát ví
        └── cloudinary.js         # Tiện ích upload ảnh Cloudinary
```

---

### 2.5 Order Service (`services/order-service/`)

Xử lý cốt lõi việc đặt hàng, phòng đặt nhóm realtime và tính toán tài chính:

```
services/order-service/
├── server.js                     # Chạy cổng 3002, kết nối order_db, RabbitMQ và Redis
├── app.js                        # Express App, cấu hình CORS và body parser
├── package.json                  # Dependencies: mongoose, amqplib, redis
├── tests/
│   ├── order.test.js             # Test tạo đơn, hủy đơn, trạng thái đơn
│   ├── groupOrder.test.js        # Test tạo phòng nhóm, thêm món, chia đều ship, lock phòng, checkout
│   ├── rouletteOrder.test.js     # Test đảm bảo tạo đơn & hoàn tất DELIVERED không còn ràng buộc hay cộng thưởng Xu từ vòng quay
│   ├── settlementEngine.test.js  # Test độ chuẩn xác của công thức trừ chiết khấu sàn & thuế hộ
│   └── orderRealtime.test.js     # Test phát sự kiện SSE cho đơn hàng
└── src/
    ├── config/db.js              # Kết nối order_db
    ├── models/
    │   ├── Order.js              # Schema đơn hàng: items, người đặt, voucher áp dụng, thông tin nhóm, trạng thái thanh toán, quyết toán
    │   └── GroupOrder.js         # Schema phòng đặt nhóm: roomCode, hostId, members, items, status (OPEN/LOCKED/ORDERED)
    ├── controllers/
    │   ├── orderController.js    # Logic tạo đơn, áp voucher, phát sự kiện order.created và cập nhật trạng thái đơn hàng
    │   └── groupOrderController.js # Quản lý phòng nhóm: tạo phòng, join, thêm/xóa món, chia ship, khóa phòng, checkout
    ├── middlewares/
    │   ├── authMiddleware.js     # Xác thực token (hỗ trợ cả optional auth cho khách vãng lai tham gia nhóm)
    │   └── securityMiddleware.js # Bảo vệ endpoints đơn hàng
    ├── routes/
    │   └── orderRoutes.js        # Định tuyến đơn hàng (/orders) và nhóm (/group-order/*)
    └── utils/
        ├── realtimeHub.js        # Quản lý SSE phát cập nhật giỏ hàng nhóm cho các thành viên trong phòng
        ├── settlementEngine.js   # Động cơ tính tiền: Gross Total, Voucher Quán/Sàn, Phí Ship, Chiết khấu sàn (25%), Thuế hộ (1.5%)
        └── rabbitmq.js           # Kết nối và bắn sự kiện order.created sang RabbitMQ
```

---

### 2.6 Payment Service (`services/payment-service/`)

Xử lý thanh toán đa phương thức (COD và Cổng VNPay Sandbox):

```
services/payment-service/
├── server.js                     # Chạy cổng 3003, kết nối payment_db và RabbitMQ
├── app.js                        # Express App
├── package.json                  # Dependencies: mongoose, amqplib, crypto
├── tests/
│   └── payment.test.js           # Test tạo payment, VNPay URL generation, verify IPN checksum
└── src/
    ├── config/db.js              # Kết nối payment_db
    ├── models/
    │   └── Payment.js            # Schema thanh toán: orderId, amount, method (COD/VNPAY), status (PENDING/COMPLETED/FAILED), transactionId
    ├── controllers/
    │   └── paymentController.js  # Tạo giao dịch, sinh URL VNPay, tiếp nhận Return URL và kiểm tra chữ ký số
    ├── services/
    │   └── vnpayService.js       # Đóng gói thuật toán mã hóa SHA512, sắp xếp tham số chuẩn yêu cầu VNPay Sandbox
    └── routes/
        └── paymentRoutes.js      # Endpoints: /create-vnpay-url, /vnpay-return, /order/:orderId
```

---

### 2.7 Delivery Service (`services/delivery-service/`)

Quản lý vận đơn, máy trạng thái vận chuyển và điều phối tài xế:

```
services/delivery-service/
├── server.js                     # Chạy cổng 3004, kết nối delivery_db, RabbitMQ và Socket.io
├── app.js                        # Express App
├── package.json                  # Dependencies: mongoose, amqplib, socket.io
├── tests/
│   ├── delivery.test.js          # Test khởi tạo vận đơn từ sự kiện order.created
│   ├── deliverySimulation.test.js# Test mô phỏng toàn bộ tiến trình shipper di chuyển
│   ├── driverApi.test.js         # Test API dành cho tài xế (nhận đơn, lấy hàng, hoàn thành)
│   └── pricingEngine.test.js     # Test tính phí ship linh hoạt theo khoảng cách và thời tiết
└── src/
    ├── config/db.js              # Kết nối delivery_db
    ├── models/
    │   └── Delivery.js           # Schema vận đơn: orderId, driverInfo, trackingStatus, currentLocation, fee
    ├── controllers/
    │   └── deliveryController.js # Cập nhật vị trí tài xế, tra cứu tiến độ vận đơn, tính phí ship
    ├── services/
    │   └── deliveryStateMachine.js # Máy trạng thái hữu hạn kiểm soát chuyển trạng thái: ASSIGNED -> PICKED_UP -> DELIVERING -> DELIVERED
    ├── workers/
    │   └── deliveryWorker.js     # Lắng nghe sự kiện order.created từ RabbitMQ để tự động sinh bản ghi vận đơn
    ├── utils/
    │   ├── pricingEngine.js      # Tính phí ship: km đầu + km tiếp theo + phụ phí mưa gió / cao điểm
    │   └── weatherService.js     # Mô phỏng / kiểm tra điều kiện thời tiết để kích hoạt surge pricing
    └── routes/
        └── deliveryRoutes.js     # Endpoints: /track/:orderId, /shipping-fee, /:id/accept, /:id/complete
```

---

### 2.8 Thư mục Gateway, Scripts & Tests

```
├── gateway/
│   ├── Dockerfile                # Dockerfile đóng gói Nginx Gateway
│   └── nginx.conf                # Cấu hình Reverse Proxy Nginx phân luồng URL về 5 backend services:
│                                 # /api/v1/auth        -> auth-service:3005
│                                 # /api/v1/restaurants -> restaurant-service:3001
│                                 # /api/v1/orders      -> order-service:3002
│                                 # /api/v1/payments    -> payment-service:3003
│                                 # /api/v1/deliveries  -> delivery-service:3004
│                                 # /socket.io/         -> delivery-service:3004 (WebSocket)
│
├── scripts/
│   ├── check-system-integrity.js # Script kiểm tra tính toàn vẹn kết nối trực tiếp 5 DB MongoDB Atlas
│   ├── run-all-tests.js          # Script Node.js điều phối chạy toàn bộ 18 test suites cho cả 5 microservices
│   ├── run-all-tests.sh          # Script Shell chạy test trên Linux/macOS
│   ├── seed-data.js              # Script khởi tạo dữ liệu mẫu sạch: quán ăn, menu, voucher, tài khoản mẫu
│   ├── test-e2e-flow.js          # Script mô phỏng luồng đặt hàng end-to-end tự động
│   ├── test-milestone1-stress.js # Kiểm thử chịu tải vòng quay Roulette
│   ├── test-milestone3-adversarial.js # Kiểm thử đối kháng chống gian lận
│   └── uptime-pinger.js          # Script định kỳ ping giữ ấm cho các service deploy trên Cloud
│
└── tests/
    └── e2e/
        └── decisionRouletteAndGroupOrder.test.js # Bộ kiểm thử tích hợp E2E Opaque-box (23 tests bao phủ Tiers 1-4)
```

---

## 3. KIẾN TRÚC HỆ THỐNG & MÔ HÌNH DỮ LIỆU PHÂN TÁN

Hệ thống được thiết kế theo kiến trúc **Microservices chuẩn doanh nghiệp**, đảm bảo tính độc lập và khả năng mở rộng:

```
[ Khách hàng / Chủ quán / Quản trị viên ] (React Frontend - Port 5173 / Vercel)
                      │
                      ▼ (HTTP REST / SSE / WebSocket)
         [ Nginx API Gateway ] (Host Port 8080)
      ┌───────────┼───────────┬───────────┬───────────┐
      ▼           ▼           ▼           ▼           ▼
[Auth Service] [Rest Service] [Order Serv] [Pay Service] [Delivery Serv]
 (Port 3005)    (Port 3001)    (Port 3002)   (Port 3003)    (Port 3004)
      │              │              │              │              │
      ▼              ▼              ▼              ▼              ▼
  [auth_db]   [restaurant_db]   [order_db]   [payment_db]   [delivery_db]
                                                                  
      ▲              ▲              ▲              ▲              ▲
      └──────────────┴──────────────┼──────────────┴──────────────┘
                                    ▼
                [ RabbitMQ Topic: food_order_topic ]
                                    ▼
                  [ Redis: Distributed Cache & Locks ]
```

### Nguyên Tắc Cô Lập Dữ Liệu:
- Mỗi microservice sở hữu cơ sở dữ liệu riêng, **không bao giờ truy vấn chéo database của nhau**.
- Giao tiếp giữa các service diễn ra qua 2 kênh:
  1. **HTTP RESTful:** Khi cần lấy dữ liệu tức thời (tra cứu thông tin user, kiểm tra tính hợp lệ của session quay thưởng, xác thực token).
  2. **RabbitMQ Topic Exchange:** Khi cần thông báo các sự kiện nghiệp vụ xảy ra (Đơn tạo mới -> Vận đơn tạo mới -> Thanh toán thành công -> Đơn giao hoàn tất -> Cộng Xu thưởng & Cộng tiền Ví đối tác).

---

## 4. DANH MỤC TÍNH NĂNG CHI TIẾT THEO PHÂN HỆ

| Phân hệ | Tính năng chính | Đối tượng sử dụng | Mô tả chức năng |
| :--- | :--- | :---: | :--- |
| **Xác thực & Người dùng** | Đăng ký & Đăng nhập Email/Pass | Khách hàng, Quán | Xác thực email qua mã OTP 6 số (Nodemailer), chống spam DoS OTP. |
| | Đăng nhập Google OAuth | Khách hàng | Đăng nhập 1-click qua tài khoản Google Identity Services. |
| | Xác thực Số điện thoại | Toàn hệ thống | Firebase Phone Auth (SMS OTP + invisible reCAPTCHA), kiểm tra 1 SĐT/1 user. |
| | Sổ địa chỉ giao hàng | Khách hàng | Quản lý nhiều địa chỉ, hỗ trợ gắn cờ "Mặc định", chọn nhanh khi Checkout. |
| | Hệ sinh thái Xu FoodFast | Khách hàng | Tích lũy Xu từ đơn hàng, đổi Xu giảm giá trực tiếp vào đơn hàng. |
| | Điểm danh hàng ngày (Daily Check-in) | Khách hàng | Điểm danh 25 ngày liên tiếp nhận Xu mỗi ngày và voucher đặc quyền `GIAM30K`. |
| **Quản trị Quán (Merchant)** | Đăng ký mở quán (Onboarding) | Chủ quán | Nhập thông tin quán, giấy tờ CCCD/MST, số tài khoản ngân hàng, vị trí GPS. |
| | Quản lý thực đơn & Topping | Chủ quán, Nhân viên | Thêm/sửa/xóa món ăn, nhóm topping, biến thể giá, ảnh món ăn Cloudinary. |
| | Bật/tắt trạng thái Còn món / Hết món | Chủ quán, Nhân viên | Toggle 1-click cập nhật tình trạng phục vụ của từng món ăn ngay lập tức. |
| | Chế độ Quán Bận & Giờ mở cửa | Chủ quán | Tạm dừng nhận đơn hoặc cấu hình khung giờ mở cửa theo ngày. |
| | Quản lý nhân viên quán | Chủ quán | Tra cứu tài khoản, gửi lời mời nhân viên, phân quyền truy cập quản lý menu. |
| | Ví đối tác & Mã PIN rút tiền | Chủ quán | Theo dõi số dư khả dụng/chờ quyết toán, rút tiền có xác thực mã PIN bảo mật. |
| | Tạo Voucher khuyến mãi của Quán | Chủ quán | Tự phát hành voucher riêng (giảm % hoặc tiền mặt), giảm trực tiếp vào doanh thu tính phí sàn. |
| | Phản hồi đánh giá của khách | Chủ quán | Trả lời công khai bình luận đánh giá của khách hàng. |
| **Trải Nghiệm Khách Hàng** | Duyệt & Tìm kiếm quán ăn | Khách hàng | Bộ lọc thông minh theo Tỉnh/Thành phố, danh mục ẩm thực, khoảng cách GPS, rating. |
| | Hòm quay "Hôm nay ăn gì?" (Roulette) | Khách hàng | Mở hòm băng chuyền gợi ý ngẫu nhiên 8 món tiêu biểu mang tính giải trí, lọc theo ngân sách/món chay, không giới hạn lượt & không gắn Xu/link quán. |
| | Đặt đơn nhóm "Lập kèo ăn trưa" (Group Order) | Khách hàng (Nhóm) | Host tạo phòng gắn quán ăn, sinh mã 6 ký tự, bạn bè mở link chọn món chung, thuật toán chia đều ship, Host chốt đơn. |
| | Tùy biến món ăn (Customization) | Khách hàng | Chọn size, topping đi kèm, số lượng, ghi chú riêng cho đầu bếp. |
| | Đánh giá chuẩn Shopee | Khách hàng | Điểm 1-5 sao, tiêu chí hương vị/đóng gói/giao hàng, đăng album ảnh, nhận ngay **1.000 Xu** vào ví thật. |
| **Đơn Hàng & Tài Chính** | Động cơ quyết toán (Settlement Engine) | Hệ thống | Tính toán chính xác: Doanh thu tính phí, trừ chiết khấu sàn 25%, khấu trừ thuế hộ Hộ KD 1.5%, cộng phí đóng gói. |
| | Áp dụng song song 2 tầng Voucher | Khách hàng | Cho phép dùng cùng lúc 1 Voucher của Quán (`STORE`) + 1 Voucher của Sàn (`PLATFORM`). |
| | Cổng thanh toán VNPay Sandbox | Khách hàng | Sinh URL thanh toán có ký số HMAC-SHA512, tự động xử lý Return URL và cập nhật đơn hàng. |
| | Máy trạng thái giao hàng (Delivery SM) | Shipper, Khách | Điều phối lộ trình: Đã gán tài xế -> Đang lấy món -> Đang giao -> Đã giao; cập nhật vị trí realtime qua WebSocket. |
| **Quản Trị Hệ Thống (Admin)** | Phê duyệt & Quản trị quán ăn | Admin | Xem hồ sơ đăng ký quán, Duyệt quán, Từ chối, Khóa tạm thời, Cấp hạn mức ví quà tặng. |
| | Quản trị tài khoản người dùng | Admin | Xem danh sách, tìm kiếm, chỉnh sửa quyền, xóa tài khoản, đổi mật khẩu. |
| | Phát hành Voucher Sàn | Admin | Tạo các voucher cấp sàn (`FREESHIP50`, `QUANNGON20`, `FOODFAST10`). |
| | Quản lý Hòm Quay Món Ngon | Admin | Thêm, sửa, xóa, bật/tắt hoặc khôi phục danh sách món tiêu biểu trong Hòm Quay (`RouletteConfig`). |
| | Cấu hình kiểm soát xác minh SĐT | Admin | Bật/tắt cờ `REQUIRE_PHONE_VERIFICATION` toàn sàn trong runtime mà không cần khởi động lại server. |

---

## 5. CÁC LUỒNG NGHIỆP VỤ CỐT LÕI & CƠ CHẾ XỬ LÝ (END-TO-END FLOWS)

### Luồng 1: Xác thực & Quản lý Tài khoản (Auth & Profile)
1. **Đăng ký với Email OTP:**
   - Client gửi `POST /api/v1/auth/otp/send` -> Backend sinh OTP 6 số ngẫu nhiên, lưu vào RAM/Redis với TTL 5 phút, gửi email qua Nodemailer.
   - Client gửi `POST /api/v1/auth/register` kèm email, password và mã OTP -> Backend đối chiếu OTP -> Hash password bằng `bcryptjs` (salt 10) -> Lưu User mới vào `auth_db` với số dư khởi tạo `coins: 0`.
2. **Đăng nhập & Cấp JWT:**
   - Client gửi email + password -> Backend kiểm tra tài khoản, so khớp password -> Sinh JWT Token (chứa `id`, `role`, `email`) với thời hạn 7 ngày.
3. **Xác thực số điện thoại (Firebase Phone Auth):**
   - Khách nhập SĐT Việt Nam dạng `09xxxxxxxx` -> Frontend chuyển thành định dạng E.164 `+849xxxxxxxx` -> Gửi SMS OTP qua Firebase Client SDK với invisible reCAPTCHA.
   - Sau khi verify OTP trên Firebase, Client nhận được `idToken` của Firebase -> Gửi lên `POST /api/v1/auth/phone/verify-firebase` -> Auth Service xác thực token qua Firebase Admin SDK -> Cập nhật `phone` và `phoneVerified: true` vào `auth_db`. Đảm bảo mỗi SĐT chỉ gắn với duy nhất 1 User.

---

### Luồng 2: Onboarding & Vận hành Quán Ăn (Merchant Operations)
1. **Đăng ký quán:** Khách hàng có tài khoản gửi yêu cầu mở quán qua `POST /api/v1/stores/register`. Trạng thái ban đầu là `PENDING`.
2. **Admin duyệt quán:** Quản trị viên vào trang Admin kiểm tra thông tin, bấm "Duyệt" -> `PUT /api/v1/restaurants/admin/:id/approve` -> Cập nhật trạng thái `APPROVED`, tài khoản chủ sở hữu được nâng quyền thành `role: 'MERCHANT'`.
3. **Quản lý thực đơn:** Chủ quán thêm món, nhóm topping, tải ảnh món ăn lên Cloudinary. Có thể bấm toggle `Còn món / Hết món` tức thì để cập nhật trạng thái hiển thị cho khách.
4. **Ví đối tác (Partner Wallet):**
   - Mỗi quán có một ví tài chính gắn liền. Số dư gồm: `availableBalance` (tiền có thể rút) và `pendingBalance` (tiền đơn đang xử lý).
   - Khi rút tiền: Chủ quán phải nhập mã PIN bảo mật 6 số. Nếu chưa thiết lập PIN, hệ thống hướng dẫn tạo mới.

---

### Luồng 3: "Hôm nay ăn gì?" (Hòm Quay Gợi Ý Món Ăn Giải Trí)
1. **Mở hòm & Lọc gợi ý:**
   - Người dùng (kể cả khách chưa đăng nhập) bấm nút **"Hôm nay ăn gì?"** trên Navbar hoặc banner trang chủ (`FoodRouletteModal.jsx` render qua React Portal `z-[99999]` với header cố định).
   - Modal tải danh sách món tiêu biểu do Admin cấu hình từ `GET /api/v1/restaurants/roulette/config` (fallback sang 12 món tĩnh chuẩn FoodFast nếu chưa có config DB). Người dùng có thể lọc theo ngân sách (`Phổ biến`, `Hiếm`, `Huyền thoại`) hoặc `Món chay`.
2. **Quay không giới hạn lượt (Pure Fun):**
   - Client bấm **"Mở Hòm Ngay"** -> Gửi `POST /api/v1/restaurants/roulette/spin` (public, không giới hạn lượt quay, không sinh session thưởng Xu).
   - Backend trộn ngẫu nhiên 8 ô từ danh sách món hợp lệ và chọn ngẫu nhiên `winnerIndex` (0–7) + `winnerItem` (chỉ gồm tên, mô tả, ảnh, khoảng giá tham khảo, độ hiếm — không ràng buộc `restaurantId` hay `menuItemId`).
3. **Hiệu ứng Băng chuyền & Chọn quán tự do:**
   - Băng chuyền trượt ngang mượt mà kèm hiệu ứng âm thanh (`CaseAudio`), dừng tại ô `winnerItem` và hiển thị popup gợi ý món hôm nay.
   - Không gắn link cứng vào quán hay cộng/trừ Xu; người dùng có thể bấm **"Quay tiếp"** thoải mái hoặc bấm **"Đi Chọn Quán Ngay"** để tự chọn quán quen yêu thích trên Trang Chủ.

---

### Luồng 4: "Lập kèo ăn trưa" (Group Order - Đặt đơn nhóm realtime)
1. **Khởi tạo phòng nhóm (Host):**
   - Tại trang chi tiết quán ăn bất kỳ, người dùng bấm nút "Lập kèo ăn trưa".
   - Gọi `POST /api/v1/orders/group-order/create` gắn với `restaurantId` của quán -> Hệ thống sinh mã phòng ngẫu nhiên 6 ký tự viết hoa (ví dụ `FF8888`), lưu vào `GroupOrder` với Host là thành viên đầu tiên.
   - Chuyển hướng đến `/group-order/FF8888`.
2. **Mời bạn bè & Tham gia (Join):**
   - Host nhấn nút "Sao chép liên kết" gửi cho đồng nghiệp.
   - Đồng nghiệp truy cập liên kết, nhập tên hiển thị -> Gọi `POST /api/v1/orders/group-order/:roomCode/join` -> Tham gia vào danh sách thành viên phòng.
   - Kết nối Server-Sent Events (SSE) `/group-order/:roomCode/stream` để nhận cập nhật giỏ hàng nhóm theo thời gian thực (realtime).
3. **Thêm món & Phân quyền xóa món:**
   - Thành viên duyệt menu quán và thêm món -> Gọi `POST /api/v1/orders/group-order/:roomCode/items`.
   - Món thêm vào mang nhãn người đặt (`addedByUserId`, `addedByName`).
   - Phân quyền nghiêm ngặt: Thành viên chỉ có quyền xóa món của chính mình; Host có quyền quản trị tối cao để xóa bất kỳ món nào.
4. **Động cơ chia bill (Bill Splitting Engine):**
   - Hệ thống tự động tính toán số tiền mỗi cá nhân phải trả:
     $$\text{Tiền cá nhân} = \text{Tiền các món đã chọn} + \text{Phí giao hàng được chia đều}$$
   - **Quy tắc công bằng:** Phí giao hàng chỉ chia đều cho những thành viên **có chọn món** (`splitCount = số người có món > 0`). Người tham gia phòng nhưng không đặt món sẽ có `shippingShare = 0đ`.
5. **Khóa phòng & Chốt đơn (Lock & Checkout):**
   - Khi mọi người đã chọn xong, Host bấm "Khóa phòng" -> Trạng thái đổi thành `LOCKED`, ngăn chặn mọi hành động thêm/sửa món mới.
   - Host bấm "Tiến hành Đặt Đơn" -> Tạo đơn hàng hoàn chỉnh trên `order_db`, đính kèm toàn bộ thông tin chi tiết từng thành viên và số tiền tương ứng, chuyển sang trang thanh toán.

---

### Luồng 5: Đặt hàng, Đối soát Dòng tiền & Quyết toán (Order & Settlement)
1. **Khách đặt hàng tại Checkout:**
   - Chọn địa chỉ giao hàng, áp dụng Voucher Quán + Voucher Sàn, chọn dùng Xu FoodFast tích lũy.
   - Chọn phương thức thanh toán: `COD` (Tiền mặt khi nhận hàng) hoặc `VNPAY` (Chuyển khoản qua Cổng VNPay).
2. **Công thức Quyết toán Dòng tiền ([`settlementEngine.js`](services/order-service/src/utils/settlementEngine.js)):**
   - Doanh thu tính phí sàn & thuế:
     $$\text{Taxable Revenue} = \text{Tổng tiền món gốc} - \text{Voucher của Quán}$$
   - Phí hoa hồng sàn thu (mặc định 25%):
     $$\text{Platform Commission} = \text{Taxable Revenue} \times 25\%$$
   - Thuế khấu trừ hộ (đối với Hộ kinh doanh & Cá nhân: 1% VAT + 0.5% TNCN = 1.5%):
     $$\text{Withholding Tax} = \text{Taxable Revenue} \times 1.5\%$$
   - **Số tiền thực tế Quán nhận được:**
     $$\text{Merchant Net Income} = \text{Taxable Revenue} - \text{Platform Commission} - \text{Withholding Tax} + \text{Phí đóng gói}$$
   - **Voucher Sàn:** Do Sàn tự bù tiền, quán vẫn nhận đủ giá trị món theo công thức trên.
3. **Bắn sự kiện tạo đơn:**
   - Order Service lưu đơn hàng với trạng thái `PENDING` và bắn sự kiện `order.created` lên RabbitMQ.

---

### Luồng 6: Thanh toán VNPay Sandbox & Đồng bộ trạng thái
1. Nếu khách chọn VNPay: Client gọi `POST /api/v1/payments/create-vnpay-url`.
2. Payment Service tổng hợp tham số theo chuẩn VNPay (vnp_Version, vnp_Command, vnp_TmnCode, vnp_Amount, vnp_CreateDate, vnp_CurrCode, vnp_IpAddr, vnp_OrderInfo, vnp_ReturnUrl), sắp xếp thứ tự bảng chữ cái và mã hóa tạo chữ ký số `vnp_SecureHash` bằng thuật toán HMAC-SHA512 với `VNPAY_HASH_SECRET`.
3. Khách hàng được chuyển hướng sang cổng thanh toán thử nghiệm VNPay để quét mã QR hoặc nhập thẻ ATM nội địa Sandbox.
4. Khi giao dịch hoàn tất, VNPay điều hướng trình duyệt quay lại `/api/v1/payments/vnpay-return`:
   - Payment Service kiểm tra lại chữ ký `vnp_SecureHash`.
   - Nếu `vnp_ResponseCode === '00'` (Thành công): Cập nhật trạng thái `Payment` thành `COMPLETED`, bắn sự kiện `payment.success` và `order.paid` lên RabbitMQ.
   - Order Service nhận sự kiện -> Chuyển trạng thái đơn hàng sang `CONFIRMED` / `PREPARING` và thông báo tới Quán ăn.

---

### Luồng 7: Giao hàng Realtime & Máy trạng thái vận đơn
1. Delivery Service tiêu thụ sự kiện `order.created` từ RabbitMQ -> Tự động khởi tạo bản ghi `Delivery` tương ứng với trạng thái ban đầu `PENDING`.
2. Máy trạng thái vận đơn (`deliveryStateMachine.js`) chuyển dịch tuần tự:
   - `PENDING` -> `DRIVER_ASSIGNED`: Hệ thống chỉ định tài xế gần nhất, bắn thông báo `delivery.driver_assigned`.
   - `DRIVER_ASSIGNED` -> `PICKING_UP`: Tài xế di chuyển đến quán để nhận đơn.
   - `PICKING_UP` -> `DELIVERING`: Tài xế đã lấy món và bắt đầu giao cho khách, bắn sự kiện `delivery.delivering`. Tọa độ GPS của tài xế được phát realtime qua WebSocket `/socket.io/` tới trang theo dõi của khách (`OrderTracking.jsx`).
   - `DELIVERING` -> `DELIVERED`: Tài xế giao thành công món ăn cho khách -> Vận đơn hoàn tất -> Bắn sự kiện `delivery.completed` và `order.completed` lên RabbitMQ.
3. Khi nhận được `order.completed`:
   - Tiền doanh thu quyết toán được chuyển từ `pendingBalance` sang `availableBalance` trong Ví của Quán ăn.
   - Khách hàng được mở quyền đánh giá nhận Xu.

---

### Luồng 8: Đánh giá Quán nhận Xu & Chăm sóc khách hàng (Review & Coins)
1. Sau khi đơn hàng chuyển sang `DELIVERED`, trên trang đơn hàng (`OrdersPage.jsx`) xuất hiện nút "Đánh giá ngay (Nhận 1.000 Xu)".
2. Khách hàng mở modal đánh giá:
   - Chọn số sao (1 đến 5 sao).
   - Đánh giá chi tiết 3 tiêu chí: Hương vị món, Đóng gói quán, Tốc độ giao hàng.
   - Nhập lời bình luận chân thực và tải lên album ảnh món ăn thực tế.
3. Khi gửi đánh giá thành công:
   - Review được lưu vào `restaurant_db`.
   - Hệ thống tự động cộng **1.000 Xu** vào tài khoản của khách hàng tại `auth_db`.
   - Rating trung bình và số lượng review của quán được cập nhật lại theo thời gian thực trên DB thật.
   - RabbitMQ bắn sự kiện `review.submitted` -> Worker kiểm tra và có thể tự động gửi tặng thêm voucher cảm ơn tới hòm thư của khách.

---

## 6. CƠ CHẾ SỰ KIỆN BẤT ĐỒNG BỘ (EVENT-DRIVEN VỚI RABBITMQ & SSE)

### Danh Sách Các Sự Kiện RabbitMQ (`food_order_topic`):

| Routing Key | Service Phát (Publisher) | Service Nhận (Consumer) | Ý nghĩa nghiệp vụ |
| :--- | :---: | :---: | :--- |
| `order.created` | Order Service | Delivery Service | Đơn hàng mới vừa được tạo, yêu cầu Delivery Service khởi tạo vận đơn điều phối shipper. |
| `payment.success` | Payment Service | Order Service | Khách hàng đã thanh toán thành công qua VNPay, chuyển đơn sang trạng thái đã thanh toán. |
| `order.paid` | Payment Service | Restaurant Service | Báo cho Quán ăn biết đơn đã thanh toán để bắt đầu chuẩn bị món. |
| `payment.failed` | Payment Service | Order Service | Thanh toán thất bại hoặc khách hủy giao dịch, cập nhật đơn hàng tương ứng. |
| `delivery.driver_assigned`| Delivery Service | Restaurant, Customer | Đã tìm thấy tài xế tiếp nhận đơn hàng. |
| `delivery.delivering` | Delivery Service | Customer | Tài xế đã lấy món từ quán và đang trên đường di chuyển đến địa chỉ của khách. |
| `delivery.completed` | Delivery Service | Order Service | Đơn giao thành công tận tay khách hàng. |
| `order.completed` | Delivery / Order | Auth, Restaurant | Hoàn tất đơn: Cộng Xu thưởng cho khách và chuyển tiền quyết toán vào ví của quán. |
| `review.submitted` | Restaurant Service | Voucher Worker | Khách gửi đánh giá đơn hàng, kích hoạt quy trình tặng quà tri ân. |

### Cơ Chế Đồng Bộ Realtime Bằng Server-Sent Events (SSE):
Để tránh việc người dùng hoặc chủ quán phải liên tục F5 tải lại trang:
- **Kênh `/api/v1/stores/my-store/stream`:** Kết nối liên tục giữa Dashboard chủ quán và Restaurant Service. Khi có đơn mới, cập nhật tiền ví hoặc đánh giá mới, server sẽ đẩy (push) ngay gói tin JSON để cập nhật số liệu trên màn hình trong vòng **< 100ms**.
- **Kênh `/api/v1/orders/group-order/:roomCode/stream`:** Kết nối giữa toàn bộ thành viên trong phòng đặt nhóm và Order Service. Bất kỳ khi nào một thành viên thêm món, xóa món hoặc Host khóa phòng, toàn bộ giỏ hàng nhóm và bảng chia bill sẽ nhảy số ngay lập tức trên máy của tất cả thành viên.
- **Kênh `/api/v1/restaurants/admin/stream`:** Giúp Admin nắm bắt ngay các yêu cầu đăng ký mở quán mới hoặc cảnh báo hệ thống.

---

## 7. BẢNG TRA CỨU API ENDPOINTS TRỌNG YẾU

### Auth Service (Port 3005 - Prefix: `/api/v1/auth`)
- `POST /otp/send`: Gửi mã xác nhận email OTP.
- `POST /register`: Đăng ký tài khoản (xác minh OTP).
- `POST /login`: Đăng nhập lấy Bearer JWT Token.
- `GET /me` hoặc `/profile`: Lấy thông tin tài khoản người dùng hiện tại.
- `PUT /profile`: Cập nhật thông tin cá nhân.
- `POST /phone/verify-firebase`: Xác minh SĐT bằng token Firebase SMS OTP.
- `GET /addresses` & `POST /addresses`: Quản lý sổ địa chỉ giao hàng.
- `GET /checkin/status` & `POST /checkin/claim-daily`: Điểm danh nhận Xu.
- `POST /admin/login`: Đăng nhập tài khoản quản trị viên.
- `GET /admin/users`: Danh sách người dùng hệ thống (Admin).

### Restaurant Service (Port 3001 - Prefix: `/api/v1/restaurants`)
- `GET /`: Danh sách quán ăn có lọc theo thành phố, danh mục, từ khóa.
- `GET /:id`: Chi tiết quán ăn và toàn bộ thực đơn, nhóm topping.
- `POST /stores/register`: Đăng ký trở thành đối tác quán ăn.
- `GET /stores/my-store`: Lấy dữ liệu cửa hàng của chủ quán đang đăng nhập.
- `POST /stores/my-store/menu`: Thêm món ăn mới vào thực đơn.
- `PUT /stores/my-store/menu/:itemId/toggle-availability`: Bật/tắt còn món hoặc hết món.
- `GET /stores/my-store/wallet` & `POST /stores/my-store/wallet`: Quản lý ví đối tác & rút tiền.
- `POST /roulette/spin`: Quay chọn ngẫu nhiên 8 món gợi ý từ danh sách Hòm Quay (public, không giới hạn lượt).
- `GET /roulette/status`: Trả về trạng thái không giới hạn lượt quay (`unlimited: true`).
- `GET /roulette/config`: Lấy danh sách món tiêu biểu trong Hòm Quay (public).
- `PUT /roulette/config`: Admin cập nhật danh sách món trong Hòm Quay (yêu cầu JWT role `ADMIN`).
- `POST /reviews`: Gửi đánh giá quán ăn kèm ảnh.
- `GET /reviews/store/:storeId`: Lấy danh sách đánh giá của quán (hỗ trợ lọc theo số sao, có ảnh).

### Order Service (Port 3002 - Prefix: `/api/v1/orders`)
- `POST /`: Tạo đơn hàng mới (hỗ trợ đính kèm voucher, dùng Xu tích lũy, `groupOrderInfo`).
- `GET /`: Danh sách đơn hàng của người dùng đang đăng nhập.
- `GET /:id`: Xem chi tiết 1 đơn hàng cụ thể.
- `PUT /:id/status`: Cập nhật trạng thái đơn hàng (CONFIRMED, PREPARING, CANCELLED...).
- `POST /group-order/create`: Tạo phòng đặt nhóm "Lập kèo ăn trưa".
- `GET /group-order/:roomCode`: Lấy dữ liệu phòng nhóm và giỏ hàng chung.
- `POST /group-order/:roomCode/join`: Tham gia vào phòng nhóm.
- `POST /group-order/:roomCode/items`: Thêm món vào giỏ hàng nhóm.
- `DELETE /group-order/:roomCode/items/:itemId`: Xóa món khỏi giỏ nhóm (chỉ chủ món hoặc Host).
- `POST /group-order/:roomCode/lock`: Host khóa hoặc mở khóa phòng nhóm.
- `POST /group-order/:roomCode/checkout`: Host chốt đơn nhóm chuyển thành đơn hàng chính thức.

### Payment Service (Port 3003 - Prefix: `/api/v1/payments`)
- `POST /create-vnpay-url`: Tạo link thanh toán Cổng VNPay Sandbox có ký số SHA512.
- `GET /vnpay-return`: Nhận redirect phản hồi kết quả giao dịch từ VNPay.
- `GET /order/:orderId`: Tra cứu trạng thái thanh toán của một đơn hàng.

### Delivery Service (Port 3004 - Prefix: `/api/v1/deliveries`)
- `GET /track/:order_id`: Khách tra cứu tiến trình giao hàng và vị trí shipper.
- `POST /shipping-fee`: Tính toán phí giao hàng theo khoảng cách km và thời tiết.
- `PATCH /:id/accept`: Tài xế tiếp nhận vận đơn.
- `PATCH /:id/pick-up`: Tài xế xác nhận đã lấy món từ quán.
- `PATCH /:id/complete`: Tài xế hoàn thành giao hàng.

---

## 8. HƯỚNG DẪN KIỂM THỬ HỆ THỐNG CHO ĐỒNG NGHIỆP (QA TESTING MANUAL)

### 8.1 Chạy tự động các bộ kiểm thử tự động (Automated Test Suites)

Hệ thống đã tích hợp sẵn các lệnh kiểm thử tự động, đồng nghiệp có thể mở terminal tại thư mục gốc `d:\aKTS\DM\foodorders` và thực thi:

```bash
# 1. Chạy toàn bộ 18 Unit & Integration Test Suites của cả 5 Microservices:
npm test
# (Thời gian chạy ~30 giây, kết quả phải đạt 100% PASS - 5/5 services)

# 2. Chạy bộ kiểm thử tích hợp E2E chuyên sâu (Tiers 1 - 4):
npm run test:e2e
# (Kiểm thử 23 test cases: Roulette, Group Order, Bill Splitting, Fraud Prevention)

# 3. Chạy kiểm tra riêng lẻ từng Microservice:
npm test --prefix services/auth-service
npm test --prefix services/restaurant-service
npm test --prefix services/order-service
npm test --prefix services/payment-service
npm test --prefix services/delivery-service

# 4. Kiểm tra Build giao diện Frontend để phát hiện lỗi cú pháp, bundle:
npm run build --prefix frontend
# (Kết quả: built in ~10s, 0 errors, exit code 0)

# 5. Kiểm tra tính toàn vẹn 5 cơ sở dữ liệu trên MongoDB Atlas:
node scripts/check-system-integrity.js
```

---

### 8.2 Kịch bản kiểm thử thủ công từng tính năng (Manual Test Cases)

#### Test Case 1: Đăng ký, Đăng nhập & Xác thực SĐT
1. Mở trình duyệt truy cập `http://localhost:5173`.
2. Màn hình mở đầu sẽ vào `/intro` (Intro Gatekeeper) -> Bấm nút "Khám phá ẩm thực" để mở khóa vào trang chủ `/`.
3. Bấm **"Đăng ký"** -> Nhập email cá nhân -> Bấm gửi OTP -> Kiểm tra mã OTP gửi về hòm thư -> Nhập OTP và mật khẩu -> Hoàn tất đăng ký.
4. Truy cập **"Hồ sơ cá nhân"** (`/profile`):
   - Thử thêm 2 địa chỉ giao hàng và đổi 1 địa chỉ thành "Mặc định".
   - Nhập số điện thoại di động Việt Nam (ví dụ: `0901234567`) -> Bấm xác nhận OTP -> Nhập mã SMS gửi về -> Xác thực thành công (nhãn xanh `Đã xác thực`).

#### Test Case 2: Trải nghiệm Hòm quay "Hôm nay ăn gì?" & Sổ Tay Ký Họa
1. **Tự động scroll Sổ Tay Ký Họa:** Mở Trang Chủ `/` ở trạng thái mặc định (không có query `?search=`, `?tab=`...). Quan sát trang tự động cuộn mượt xuống căn giữa cuốn sách dưới thanh Navbar và kích hoạt hiệu ứng lật trang 3D; `PromotionPopupModal` xuất hiện sau `3.2s` để không che mất lúc sách lật.
2. Tại thanh Navbar phía trên cùng (hoặc banner Trang Chủ), bấm nút **"Hôm nay ăn gì?"**:
   - Modal hòm quay mở ra phủ trên Navbar (`z-[99999]`), không hiển thị giới hạn lượt quay hay badge `x2 Xu`.
   - Thử lọc theo ngân sách hoặc **Món chay**, sau đó bấm **"Mở Hòm Ngay"** nhiều lần liên tiếp (> 3 lần, cả khi chưa đăng nhập): băng chuyền hoạt động bình thường không bị chặn 429.
   - Popup kết quả chỉ gợi ý tên món ăn kèm 2 nút **"Quay tiếp"** và **"Đi Chọn Quán Ngay"**.

#### Test Case 3: "Lập kèo ăn trưa" (Group Order)
1. Chọn 1 quán ăn bất kỳ từ trang chủ để vào trang chi tiết (`/restaurants/:id`).
2. Nhìn lên phần header thông tin quán, bấm nút **"Lập kèo ăn trưa"** (icon `Users`).
3. Hệ thống tạo phòng và điều hướng tới `/group-order/MÃ_PHÒNG` (ví dụ: `/group-order/FF6868`).
4. **Mô phỏng 2 người tham gia:**
   - Mở thêm 1 cửa sổ trình duyệt ẩn danh (Incognito) hoặc gửi link cho đồng nghiệp.
   - Người thứ 2 dán link vào trình duyệt -> Nhập tên hiển thị (ví dụ "Nam Đồng Nghiệp") -> Bấm Tham gia.
   - Người 1 và Người 2 cùng mở thực đơn (bấm "Chọn món thêm vào nhóm"):
     - Người 1 chọn Món A (50.000đ).
     - Người 2 chọn Món B (60.000đ).
   - **Quan sát tính năng Realtime:** Cả 2 màn hình đều thấy món của nhau xuất hiện ngay lập tức mà không cần F5.
   - **Kiểm tra bảng chia tiền:** Giả sử phí ship 16.000đ -> Phí ship chia đều mỗi người 8.000đ. Người 1 trả 58.000đ, Người 2 trả 68.000đ. Tổng nhóm 126.000đ.
   - **Thử nghiệm phân quyền:** Người 2 thử bấm icon thùng rác xóa món của Người 1 -> Hệ thống từ chối xóa (chỉ được xóa món do chính mình thêm). Host (Người 1) có quyền xóa món của bất kỳ ai.
5. **Khóa phòng & Chốt đơn:**
   - Host bấm **"Khóa phòng"** -> Người 2 sẽ thấy nút chọn món bị vô hiệu hóa (Disabled).
   - Host bấm **"Tiến hành Đặt Đơn"** -> Toàn bộ giỏ hàng chuyển sang trang `/checkout` với thông tin chi tiết từng người.

#### Test Case 4: Đặt hàng, Áp Voucher & Quyết toán
1. Tại trang Checkout:
   - Chọn địa chỉ giao hàng.
   - Bấm "Chọn Voucher": Chọn 1 voucher của Quán và 1 voucher Freeship của Sàn.
   - Nếu có Xu tích lũy: Gạt nút "Dùng Xu FoodFast" để trừ trực tiếp tiền mặt.
   - Chọn phương thức: `Thanh toán khi nhận hàng (COD)`.
   - Bấm **"ĐẶT HÀNG NGAY"**.
2. Đơn hàng được tạo thành công, chuyển sang trang theo dõi đơn hàng (`/orders/:orderId`).

#### Test Case 5: Đánh giá Quán & Nhận Xu Thật
1. Sau khi đơn hàng chuyển sang trạng thái `DELIVERED`:
2. Vào mục **"Đơn hàng của tôi"** (`/orders`) -> Bấm nút **"Đánh giá ngay (Nhận 1.000 Xu)"**.
3. Chọn 5 sao, chọn tiêu chí hương vị "Rất ngon", đóng gói "Cẩn thận", tải lên 1 hình ảnh món ăn thực tế và viết lời bình luận.
4. Bấm "Gửi Đánh Giá":
   - Đánh giá được đăng lên trang chi tiết của quán ăn.
   - Kiểm tra số dư Xu tại avatar góc phải trên màn hình: Tăng ngay **+1.000 Xu**.
   - Kiểm tra trang chi tiết quán: Điểm sao trung bình và số lượng review tăng lên chuẩn xác.

#### Test Case 6: Quản lý Quán ăn & Ví Đối Tác (Merchant Dashboard)
1. Đăng nhập bằng tài khoản Quán ăn đối tác (`/login`).
2. Vào **"Cửa hàng của tôi"** (`/merchant/dashboard`):
   - **Quản lý món:** Bấm toggle tắt 1 món ăn sang `Hết món` -> Mở tab khách hàng xem quán, kiểm tra món đó có bị mờ và hiển thị nhãn "Hết món" hay không.
   - **Chế độ quán bận:** Gạt nút "Tạm ngưng nhận đơn" -> Khách hàng vào quán sẽ thấy cảnh báo quán đang bận và không thể đặt đơn.
   - **Ví đối tác:** Xem số dư doanh thu thật từ các đơn hàng thành công (đã tự động trừ chiết khấu sàn 25% và thuế hộ 1.5%). Thử bấm "Rút tiền" -> Hệ thống yêu cầu nhập mã PIN bảo mật 6 số.

#### Test Case 7: Quản Trị Viên (Admin Portal)
1. Truy cập `/admin/login` -> Đăng nhập tài khoản Quản trị viên.
2. Kiểm tra các chức năng:
   - Xem danh sách cửa hàng: Bấm xem giấy phép kinh doanh, duyệt quán mới hoặc khóa tạm thời quán vi phạm.
   - Tặng tiền ví: Chọn 1 quán ăn -> Nhập số tiền cấp (ví dụ 100.000đ) -> Bấm "Cấp số dư" -> Mở dashboard quán đó kiểm tra tiền ví tăng lên ngay lập tức qua SSE.
   - Cấu hình xác minh SĐT: Bật/tắt công tắc `REQUIRE_PHONE_VERIFICATION` để thử nghiệm luồng bắt buộc xác thực SĐT trước khi đặt hàng.
   - Quản lý Hòm Quay Món Ngon: Vào tab **"Hòm Quay Món Ngon"**, thêm/sửa/xóa hoặc khôi phục danh sách món mẫu, bấm **"Lưu cấu hình hòm"** và mở lại modal Hòm quay trên Trang Chủ để kiểm tra cập nhật.

---

### 8.3 Kiểm tra tính toàn vẹn dữ liệu (System Data Integrity Audit)

Để đảm bảo hệ thống không bị rác dữ liệu, sai lệch toạ độ hay lệch tiền dòng ví trong quá trình kiểm thử, chạy lệnh audit chuyên sâu:

```bash
node scripts/check-system-integrity.js
```

Script sẽ tự động thực hiện 5 bước rà soát độc lập trên cụm MongoDB Atlas:
1. **auth_db:** Đảm bảo 100% email là duy nhất, không có 2 user dùng chung 1 SĐT đã xác minh, 100% tài khoản có số dư Xu $\ge 0$.
2. **restaurant_db:** Đảm bảo 100% quán ăn có tọa độ GPS hợp lệ để tính phí ship, số dư ví $\ge 0$, điểm số Rating và tổng số review khớp 100% với collection `reviews` thật (không còn review ảo).
3. **order_db:** Kiểm tra toàn bộ đơn hàng trong hệ thống: đảm bảo tiền thanh toán khớp chuẩn xác công thức tính toán `(Tổng món - Voucher Quán - Voucher Sàn + Phí ship + Phí đóng gói)`.
4. **payment_db & delivery_db:** Kiểm tra tính toàn vẹn của các bản ghi giao dịch và lộ trình vận đơn.

---

> **TỔNG KẾT:** Toàn bộ hệ sinh thái **FoodFast** đã được hoàn thiện đồng bộ từ Kiến trúc Microservices, Cơ sở dữ liệu phân tán, Giao tiếp bất đồng bộ RabbitMQ/SSE cho đến Giao diện người dùng Sổ Tay Ký Họa chuẩn TMĐT. Đồng nghiệp có thể dựa trên tài liệu này để kiểm thử độc lập, mở rộng tính năng hoặc triển khai lên môi trường thử nghiệm (Staging / Production).

