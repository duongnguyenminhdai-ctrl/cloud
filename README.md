# FoodFast (`foodorders`) — Nền tảng Đặt & Giao Đồ Ăn Trực Tuyến trên AWS

> **Đồ án cuối kỳ học phần:** Điện toán Đám mây (*Cloud Computing*) — **Học viện Công nghệ Bưu chính Viễn thông (PTIT), Khoa CNTT**  
> **Nhóm thực hiện:** Nhóm 6 (`CLOUD_PROJECT_6` — Khóa D23)  
> **Giảng viên hướng dẫn:** Nguyễn Hồng Sơn  
> **Hệ thống Production thực tế:** [https://lmh.id.vn](https://lmh.id.vn) *(AWS Region `ap-southeast-1` — Singapore)*  
> **Kho mã nguồn:** [https://github.com/duongnguyenminhdai-ctrl/cloud.git](https://github.com/duongnguyenminhdai-ctrl/cloud.git)

---

## 1. Phân công Thành viên Nhóm 6

| STT | Họ và tên sinh viên | Mã sinh viên | Phần việc phụ trách |
| :---: | :--- | :---: | :--- |
| 1 | **Nguyễn Minh Đại Dương** | `N23DCCN082` | Auth Service, Bảo mật phiên, Quản trị hệ thống *(+ Khám phá & Trợ lý AI Gemini)* |
| 2 | **Đinh Trung Kiên** | `N23DCCN033` | Restaurant Service, Thực đơn, Voucher, Ví đối tác *(+ Giỏ hàng Đa quán & Đánh giá 1.000 Xu)* |
| 3 | **Lê Mạnh Hùng** | `N23DCCN091` | Order, Payment, Delivery Service & Hạ tầng AWS *(ECS Fargate, ALB, CloudFormation, CI/CD)* |

---

## 2. Kiến trúc Hệ thống & Bản đồ Microservices

**FoodFast** được thiết kế theo kiến trúc **Microservices hướng sự kiện (Event-Driven)** với nguyên tắc **Database-per-Service tuyệt đối** *(không gọi chéo database `useDb()` giữa các dịch vụ)*, đồng bộ thời gian thực qua **Redis Pub/Sub SSE**, truy vết phân tán bằng **`X-Correlation-Id`**, và triển khai chính thức trên **Amazon ECS Fargate + Application Load Balancer (HTTPS)**.

| Thành phần | Thư mục | Cổng | Database | Nhiệm vụ chính |
| :--- | :--- | :---: | :--- | :--- |
| **Frontend SPA** | `frontend/` | `3000` / `5173` (dev) | — | React 18 + Vite + TailwindCSS, Sổ tay Ký họa 3D, Hòm Món Ngon, Giỏ Đa quán, Group Order, Checkout, Tracking |
| **API Gateway** | `gateway/` *(local)* / `aws/` *(prod)* | `8080` / `443` | — | AWS ALB HTTPS (`lmh.id.vn`) hoặc Nginx Reverse Proxy cục bộ chuyển tiếp `/api/v1/*` & SSE |
| **Auth Service** | `services/auth-service` | `3005` | `auth_db` | JWT (`tokenVersion`), Thu hồi phiên realtime SSE, Email OTP, Google OAuth, Firebase Phone Auth, Điểm danh & Ví Xu |
| **Restaurant Service** | `services/restaurant-service` | `3001` | `restaurant_db` | Quán ăn, Thực đơn & Size/Topping, Voucher (`preview/redeem/release` & `FREE_SHIPPING`), Đánh giá 1.000 Xu, Ví đối tác, Trợ lý AI Gemini (Guardrail & Redis Rate Limit) |
| **Order Service** | `services/order-service` | `3002` | `order_db` | Luồng đơn hàng Phương án B, Đặt đơn đa quán & đơn nhóm (`GroupOrder`), Quyết toán tài chính (`settlementEngine.js`), Hoàn tiền VNPay thành Xu, SSE đơn hàng |
| **Payment Service** | `services/payment-service` | `3003` | `payment_db` | Tạo link & xác thực callback VNPay Sandbox (HMAC-SHA512), chống F5 replay, xử lý COD |
| **Delivery Service** | `services/delivery-service` | `3004` | `delivery_db` | Điều phối giao hàng (`FINDING_DRIVER` → `DELIVERED`), Surge Pricing + thời tiết Open-Meteo, Bản đồ Leaflet/OSRM |

**Hạ tầng phụ trợ:** MongoDB Atlas (5 database tách biệt), Redis / Upstash Redis (Cache, Pub/Sub SSE, AI Rate Limit, Voucher Quota), RabbitMQ / CloudAMQP (Topic Exchange ký HMAC-SHA256), Cloudinary, Firebase Auth, Google Gemini API.

---

## 3. Hướng dẫn Trải nghiệm & Cài đặt Nhanh

### So sánh nhanh 3 cách chạy hệ thống

| Cách chạy | Cần `.env`? | Dữ liệu & Phạm vi tính năng |
| :--- | :---: | :--- |
| **1. Link trực tiếp (`https://lmh.id.vn`)** | **Không** | **Đầy đủ 100%** (sẵn dữ liệu quán/món thật trên MongoDB Atlas, sẵn VNPay Sandbox, Gmail OTP, Google OAuth, Firebase SMS, Cloudinary và Trợ lý AI Gemini qua AWS SSM). |
| **2. Docker Compose** (`docker compose up --build -d`) | **Không bắt buộc** | **Chạy ngay toàn bộ luồng cốt lõi** trên MongoDB 7 local (5 DB độc lập), Redis, RabbitMQ: đăng ký/đăng nhập, tạo/duyệt quán, thực đơn/topping, giỏ đa quán, đặt món COD, Phương án B, giao hàng, ví & Xu. Chỉ cần tạo `.env` nếu muốn bật thêm VNPay / Gmail OTP / Google OAuth / Cloudinary / Gemini AI. |
| **3. Node.js trực tiếp** (`npm start` từng service) | **Bắt buộc** | Cần tạo `.env` (tối thiểu `MONGO_URI_*` và `JWT_SECRET`) và tự cài sẵn MongoDB, Redis, RabbitMQ trên máy (dành cho phát triển/debug mã nguồn). |

### Cách 1: Trải nghiệm trực tiếp trên Production AWS *(Không cần cài đặt)*
Truy cập ngay: **[https://lmh.id.vn](https://lmh.id.vn)**
- Hệ thống chạy always-on trên **AWS ECS Fargate (`ap-southeast-1`)** qua ALB HTTPS.
- Hỗ trợ đầy đủ luồng Khách hàng, Chủ quán (`/merchant`), Quản trị viên (`/admin`), Thanh toán VNPay Sandbox & COD, Trợ lý AI FoodFast và theo dõi đơn hàng thời gian thực.

---

### Cách 2: Chạy nhanh toàn bộ hệ thống cục bộ bằng Docker Compose *(Khuyến nghị — 1 lệnh, không cần `.env`)*

**Yêu cầu môi trường:**
- Chỉ cần [Docker Desktop](https://www.docker.com/products/docker-desktop/) *(không cần cài Node.js hay tạo tài khoản MongoDB Atlas trên máy)*.

**Chạy ngay với 1 lệnh duy nhất:**
```bash
docker compose up --build -d
```
- Mặc định khi không có file `.env`, Docker Compose tự khởi động **10 container**: **MongoDB 7 cục bộ** (vẫn tách 5 DB độc lập `auth_db`..`delivery_db`), **Redis**, **RabbitMQ**, **5 Microservices**, **Frontend** (tự build bên trong Docker) và **Nginx API Gateway**.
- *(Tùy chọn)* Nếu muốn dùng MongoDB Atlas hoặc bật tích hợp bên thứ ba (VNPay Sandbox, Gmail OTP, Google OAuth, Cloudinary, Gemini AI), chỉ cần tạo `.env` từ mẫu rồi chạy lại:
  ```bash
  # Windows PowerShell
  Copy-Item .env.example .env
  # macOS / Linux
  cp .env.example .env
  ```

**Kiểm tra & Truy cập sau khi khởi động (~30–60 giây):**
- **Ứng dụng FoodFast (qua Nginx API Gateway):** [http://localhost:8080](http://localhost:8080)
- **Frontend trực tiếp:** [http://localhost:3000](http://localhost:3000)
- **Healthcheck API Gateway:** [http://localhost:8080/health](http://localhost:8080/health)
- **RabbitMQ Management UI:** [http://localhost:15672](http://localhost:15672) *(tài khoản mặc định: `guest` / `guest`)*

**Xem log hoặc dừng hệ thống:**
```bash
# Xem log tổng hợp
docker compose logs -f

# Dừng và gỡ container
docker compose down
```

---

### Cách 3: Chạy phát triển trực tiếp bằng Node.js *(Không dùng Docker)*

1. Đảm bảo đã có MongoDB Atlas, Redis và RabbitMQ hoạt động, và tạo file `.env` trong từng service từ file `.env.example` tương ứng (`services/*/.env.example`, `frontend/.env.example`).
2. Cài đặt dependencies ở thư mục gốc, `frontend/` và 5 thư mục trong `services/`:
   ```bash
   npm install
   npm install --prefix frontend
   npm install --prefix services/auth-service
   npm install --prefix services/restaurant-service
   npm install --prefix services/order-service
   npm install --prefix services/payment-service
   npm install --prefix services/delivery-service
   ```
3. Mở các terminal riêng để chạy từng service (`npm start --prefix services/<ten-service>`) và chạy Frontend dev (`npm run dev --prefix frontend` tại `http://localhost:5173`).

---

## 4. Kiểm thử Tự động (Automated Testing)

Toàn bộ bộ test sử dụng **Jest + Supertest** (không cần kết nối MongoDB thật khi chạy unit/E2E mock):

```bash
# 1. Cài đặt dependencies gốc (nếu chưa cài)
npm install

# 2. Chạy toàn bộ Unit/Integration Tests của 5 microservices (31 bộ / 206 ca)
npm test

# 3. Chạy 9 bộ E2E liên dịch vụ (9 bộ / 60 ca: Zero useDb, X-Correlation-Id, Redis Pub/Sub SSE, AI Rate Limit, AWS Audit...)
npm run test:e2e

# 4. Kiểm tra build production Frontend
npm run build --prefix frontend
```

Chạy kiểm thử riêng lẻ từng service:
```bash
npm test --prefix services/auth-service
npm test --prefix services/restaurant-service
npm test --prefix services/order-service
npm test --prefix services/payment-service
npm test --prefix services/delivery-service
```

---

## 5. Triển khai Đám mây AWS & CI/CD

Hạ tầng AWS được định nghĩa hoàn toàn bằng **CloudFormation (Infrastructure as Code)** và tự động triển khai bằng **GitHub Actions OIDC**:
- `aws/01-foundation.yaml`: VPC, Security Groups, 6 Amazon ECR repos, Application Load Balancer (HTTPS 443, `idle_timeout=180s`), ECS Service Connect.
- `aws/02-ecs-services.yaml`: 6 Amazon ECS Fargate Services, Auto Scaling (`1 → 3` tasks), Deployment Circuit Breaker, SSM Parameter Store Secrets, CloudWatch Logs & Alarms.
- `aws/03-ops-and-cicd.yaml`: AWS Budgets, SNS và IAM Role GitHub OIDC (không lưu AWS Access Key tĩnh).
- `.github/workflows/deploy-aws.yml` & `.github/workflows/ci.yml`: Pipeline CI/CD tự động test → build → push ECR → rolling-update ECS.
- Hướng dẫn thao tác chi tiết: xem [`aws/DEPLOY_AWS.md`](aws/DEPLOY_AWS.md).

---

## 6. Tài liệu Đi kèm trong Dự án

- **Báo cáo Đồ án Cuối kỳ (Word):** [`docs/report-cloud/BAO_CAO_CUOI_KY.docx`](docs/report-cloud/BAO_CAO_CUOI_KY.docx)
- **Bộ tài liệu phân công & vấn đáp 3 thành viên:** thư mục [`report/`](report/README.md)
- **Hướng dẫn triển khai AWS chi tiết:** [`aws/DEPLOY_AWS.md`](aws/DEPLOY_AWS.md)
