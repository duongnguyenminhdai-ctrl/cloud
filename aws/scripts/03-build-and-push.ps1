param(
  [string]$FoundationStackName = "foodfast-aws",
  [string]$Region = "ap-southeast-1",
  [string]$ImageTag = "v1",
  [string]$EnvFile = ""
)

$ErrorActionPreference = "Stop"
$CloudRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
if ([string]::IsNullOrWhiteSpace($EnvFile)) {
  $EnvFile = Join-Path $PSScriptRoot "..\.env.aws"
}

Write-Host "=== [3/4] Build & Push 6 Docker Images (Frontend + 5 Backends) len Amazon ECR (tag: $ImageTag) ===" -ForegroundColor Cyan

# 1. Kiem tra Docker dang chay
docker info | Out-Null
if ($LASTEXITCODE -ne 0) {
  throw "Docker Desktop chua chay! Hay mo Docker Desktop roi chay lai script nay."
}

# 2. Lay thong tin Account & ECR URIs tu Foundation Stack
$AccountId = aws sts get-caller-identity --query "Account" --output text
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($AccountId)) {
  throw "Khong lay duoc AWS Account ID. Hay dang nhap AWS CLI (aws login) truoc."
}

$outputsJson = aws cloudformation describe-stacks `
  --stack-name $FoundationStackName `
  --region $Region `
  --query "Stacks[0].Outputs" `
  --output json

if ($LASTEXITCODE -ne 0) {
  throw "Khong tim thay stack $FoundationStackName tai region $Region."
}

$outputs = @{}
($outputsJson | ConvertFrom-Json) | ForEach-Object { $outputs[$_.OutputKey] = $_.OutputValue }

# Doc cac bien VITE_FIREBASE_* (neu co) de truyen vao Docker build-arg cho Frontend
$viteArgs = @()
if (Test-Path $EnvFile) {
  Get-Content -Path $EnvFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith("#") -and $line.StartsWith("VITE_FIREBASE_")) {
      $idx = $line.IndexOf("=")
      if ($idx -gt 0) {
        $k = $line.Substring(0, $idx).Trim()
        $v = $line.Substring($idx + 1).Trim()
        if ($v) {
          $viteArgs += "--build-arg"
          $viteArgs += "${k}=${v}"
        }
      }
    }
  }
}

# 3. Dang nhap Docker vao ECR
$Registry = "$AccountId.dkr.ecr.$Region.amazonaws.com"
Write-Host "Dang nhap Docker vao ECR: $Registry..." -ForegroundColor Gray
aws ecr get-login-password --region $Region | docker login --username AWS --password-stdin $Registry
if ($LASTEXITCODE -ne 0) {
  throw "Dang nhap Amazon ECR that bai!"
}

# 4. Build & Push Frontend (Dockerfile.aws)
$feDir = Join-Path $CloudRoot "frontend"
$feDockerfile = Join-Path $feDir "Dockerfile.aws"
$feImage = "$($outputs['FrontendEcrUri']):$ImageTag"
Write-Host "`n---> Building frontend ($feImage)..." -ForegroundColor Cyan
$dockerCmd = @("build", "--platform", "linux/amd64", "-f", $feDockerfile, "-t", $feImage) + $viteArgs + @($feDir)
& docker @dockerCmd
if ($LASTEXITCODE -ne 0) { throw "Docker build that bai cho frontend" }

Write-Host "---> Pushing $feImage..." -ForegroundColor Gray
docker push $feImage
if ($LASTEXITCODE -ne 0) { throw "Docker push that bai cho frontend" }

# 5. Build & Push 5 Backend Microservices
$services = @(
  @{ Name = "auth-service";       OutputKey = "AuthEcrUri" },
  @{ Name = "restaurant-service"; OutputKey = "RestaurantEcrUri" },
  @{ Name = "order-service";      OutputKey = "OrderEcrUri" },
  @{ Name = "payment-service";    OutputKey = "PaymentEcrUri" },
  @{ Name = "delivery-service";   OutputKey = "DeliveryEcrUri" }
)

foreach ($svc in $services) {
  $svcDir = Join-Path $CloudRoot "services\$($svc.Name)"
  $repoUri = $outputs[$svc.OutputKey]
  $fullImage = "${repoUri}:${ImageTag}"

  Write-Host "`n---> Building $($svc.Name) ($fullImage)..." -ForegroundColor Cyan
  docker build --platform linux/amd64 -t $fullImage $svcDir
  if ($LASTEXITCODE -ne 0) { throw "Docker build that bai cho $($svc.Name)" }

  Write-Host "---> Pushing $fullImage..." -ForegroundColor Gray
  docker push $fullImage
  if ($LASTEXITCODE -ne 0) { throw "Docker push that bai cho $($svc.Name)" }
}

Write-Host "`nDa day thanh cong 6 Docker images (tag: $ImageTag) len Amazon ECR!" -ForegroundColor Green
Write-Host "Buoc tiep theo: Chay .\aws\scripts\04-deploy-services.ps1 -ImageTag $ImageTag" -ForegroundColor Yellow
