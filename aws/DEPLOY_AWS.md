# Hướng dẫn Triển khai FoodFast lên AWS (6 ECS Fargate Services + ALB + ECR)

Kiến trúc 100% chạy trên AWS (`VPC + ALB + 6 ECS Fargate Services + 6 ECR Repos + SSM Parameter Store + CloudWatch Logs`), không cần chờ AWS Support mở khóa CloudFront và **không tốn phí NAT Gateway**.

---

## Quy trình triển khai 4 bước (chạy tại thư mục `cloud/`)

### Bước 0: Đăng nhập AWS CLI
```powershell
aws login --region ap-southeast-1
aws sts get-caller-identity
```

### Bước 1: Dựng hạ tầng nền (Foundation Stack ~2 phút)
```powershell
.\aws\scripts\01-deploy-foundation.ps1
```
Tạo VPC, 2 Public Subnets (0 NAT Gateway), 6 ECR repos (`frontend` + 5 microservices), Application Load Balancer (`/*` → Frontend, `/api/v1/*` & `/socket.io/*` → 5 Backend Target Groups), ECS Cluster (`foodfast-aws-cluster`) với Service Connect và IAM Roles.

### Bước 2: Đẩy biến môi trường bí mật lên AWS SSM Parameter Store
1. Copy `aws/.env.aws.example` thành `aws/.env.aws` và điền thông tin thật (MongoDB Atlas 5 DB, `JWT_SECRET`, `INTERNAL_API_SECRET`, Upstash `REDIS_URL`, CloudAMQP `RABBITMQ_URL`, VNPay, Cloudinary, Gmail OTP, Google OAuth, Firebase).
2. Chạy:
```powershell
.\aws\scripts\02-push-secrets.ps1
```

### Bước 3: Build & Push 6 Docker Images lên Amazon ECR
Mở **Docker Desktop**, sau đó chạy:
```powershell
.\aws\scripts\03-build-and-push.ps1 -ImageTag v1
```

### Bước 4: Triển khai 6 ECS Fargate Services sau ALB
```powershell
.\aws\scripts\04-deploy-services.ps1 -ImageTag v1
```
Sau khi hoàn tất, mở trình duyệt truy cập **`AppUrl`** (`http://foodfast-aws-alb-...ap-southeast-1.elb.amazonaws.com`) được in ra ở cuối!

---

## Quản lý chi phí & Xóa sạch sau khi bảo vệ đồ án
- Xem trạng thái 6 ECS Services: `.\aws\scripts\99-manage-cost.ps1 -Action status`
- Tạm dừng 6 Fargate tasks (phí Fargate = 0đ): `.\aws\scripts\99-manage-cost.ps1 -Action pause`
- Bật lại trước buổi demo (~1–2 phút): `.\aws\scripts\99-manage-cost.ps1 -Action resume`
- Cập nhật nhanh chỉ riêng Frontend: `.\aws\scripts\05-deploy-frontend.ps1 -ImageTag v2`
- Xóa sạch toàn bộ hạ tầng AWS: `.\aws\scripts\99-manage-cost.ps1 -Action destroy`
