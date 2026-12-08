param(
  [Parameter(Mandatory = $true)]
  [ValidateSet("pause", "resume", "status", "destroy")]
  [string]$Action,
  [string]$FoundationStackName = "foodfast-aws",
  [string]$ServicesStackName = "foodfast-aws-services",
  [string]$OpsStackName = "foodfast-aws-ops",
  [string]$Region = "ap-southeast-1"
)

$ErrorActionPreference = "Stop"
$ClusterName = "$FoundationStackName-cluster"
$Services = @("frontend", "auth-service", "restaurant-service", "order-service", "payment-service", "delivery-service")

if ($Action -eq "status") {
  Write-Host "=== Trang thai 6 ECS Services tren cluster $ClusterName ===" -ForegroundColor Cyan
  aws ecs describe-services `
    --cluster $ClusterName `
    --services $Services `
    --region $Region `
    --query "services[*].{Service:serviceName,Status:status,Desired:desiredCount,Running:runningCount,Pending:pendingCount}" `
    --output table
  exit 0
}

if ($Action -eq "pause" -or $Action -eq "resume") {
  $targetCount = if ($Action -eq "pause") { 0 } else { 1 }
  $maxCap = if ($Action -eq "pause") { 0 } else { 3 }
  Write-Host "=== Chuyen MinCapacity=$targetCount, MaxCapacity=$maxCap & DesiredCount=$targetCount cho 6 ECS services ($Action) ===" -ForegroundColor Cyan
  foreach ($svc in $Services) {
    aws application-autoscaling register-scalable-target `
      --service-namespace ecs `
      --resource-id "service/$ClusterName/$svc" `
      --scalable-dimension ecs:service:DesiredCount `
      --min-capacity $targetCount `
      --max-capacity $maxCap `
      --region $Region 2>$null | Out-Null

    aws ecs update-service `
      --cluster $ClusterName `
      --service $svc `
      --desired-count $targetCount `
      --region $Region `
      --no-cli-pager | Out-Null
    Write-Host "  -> $svc : DesiredCount=$targetCount (AutoScaling: $targetCount..$maxCap)" -ForegroundColor Green
  }
  if ($Action -eq "pause") {
    Write-Host "`nDa tam dung 6 Fargate tasks + Auto Scaling (chi phi Fargate = 0 trong luc dung)." -ForegroundColor Yellow
  } else {
    Write-Host "`nDang khoi dong lai 6 Fargate tasks + Auto Scaling 1..3 (cho khoang 1-2 phut)." -ForegroundColor Green
  }
  exit 0
}

if ($Action -eq "destroy") {
  Write-Host "CANH BAO: Lenh nay se XOA TOAN BO tai nguyen AWS cua FoodFast (ECS, Auto Scaling, Alarms, Budget, OIDC Role, ALB, ECR, VPC)!" -ForegroundColor Red
  $confirm = Read-Host "Nhap 'DELETE' de xac nhan xoa sach"
  if ($confirm -ne "DELETE") {
    Write-Host "Da huy thao tac xoa." -ForegroundColor Yellow
    exit 0
  }

  Write-Host "`n[1/3] Xoa Ops/CI-CD Stack ($OpsStackName)..." -ForegroundColor Cyan
  aws cloudformation delete-stack --stack-name $OpsStackName --region $Region 2>$null
  aws cloudformation wait stack-delete-complete --stack-name $OpsStackName --region $Region 2>$null

  Write-Host "[2/3] Xoa Services Stack ($ServicesStackName)..." -ForegroundColor Cyan
  aws cloudformation delete-stack --stack-name $ServicesStackName --region $Region
  aws cloudformation wait stack-delete-complete --stack-name $ServicesStackName --region $Region

  Write-Host "[3/3] Xoa Foundation Stack ($FoundationStackName)..." -ForegroundColor Cyan
  aws cloudformation delete-stack --stack-name $FoundationStackName --region $Region
  aws cloudformation wait stack-delete-complete --stack-name $FoundationStackName --region $Region

  Write-Host "`nDa xoa sach toan bo ha tang AWS cua FoodFast! Khong con phat sinh chi phi." -ForegroundColor Green
}
