param(
  [string]$FoundationStackName = "foodfast-aws",
  [string]$ServicesStackName = "foodfast-aws-services",
  [string]$Region = "ap-southeast-1",
  [string]$ParameterPrefix = "foodfast",
  [string]$ImageTag = "v1",
  [int]$DesiredCount = 1,
  [int]$MinCapacity = 1,
  [int]$MaxCapacity = 3,
  [string]$AlertEmail = "mhunguit2005@gmail.com",
  [ValidateSet("FARGATE_SPOT", "FARGATE")]
  [string]$CapacityProvider = "FARGATE_SPOT",
  [ValidateSet("true", "false")]
  [string]$RequirePhoneVerification = "false"
)

$ErrorActionPreference = "Stop"
$TemplatePath = Join-Path $PSScriptRoot "..\02-ecs-services.yaml"

Write-Host "=== [4/4] Trien khai 6 ECS Fargate Services + Auto Scaling (Min=$MinCapacity, Max=$MaxCapacity) + CloudWatch Alarms ===" -ForegroundColor Cyan

$outputsJson = aws cloudformation describe-stacks `
  --stack-name $FoundationStackName `
  --region $Region `
  --query "Stacks[0].Outputs" `
  --output json

if ($LASTEXITCODE -ne 0) {
  throw "Khong tim thay Foundation Stack $FoundationStackName tai region $Region."
}

$o = @{}
($outputsJson | ConvertFrom-Json) | ForEach-Object { $o[$_.OutputKey] = $_.OutputValue }

# Lay ALB FullName (app/foodfast-aws-alb/xxxx) cho CloudWatch Metric Dimension
$albArn = aws elbv2 describe-load-balancers `
  --names "$FoundationStackName-alb" `
  --region $Region `
  --query "LoadBalancers[0].LoadBalancerArn" `
  --output text
$albFullName = ($albArn -split ':loadbalancer/')[1]

aws cloudformation deploy `
  --stack-name $ServicesStackName `
  --region $Region `
  --template-file $TemplatePath `
  --parameter-overrides `
    FoundationStackName=$FoundationStackName `
    ParameterPrefix=$ParameterPrefix `
    EcsClusterName=$($o['EcsClusterName']) `
    ServiceConnectNamespaceArn=$($o['ServiceConnectNamespaceArn']) `
    PublicSubnets=$($o['PublicSubnets']) `
    EcsSecurityGroupId=$($o['EcsSecurityGroupId']) `
    TaskExecutionRoleArn=$($o['TaskExecutionRoleArn']) `
    TaskRoleArn=$($o['TaskRoleArn']) `
    AppUrl=$($o['AppUrl']) `
    ImageTag=$ImageTag `
    DesiredCount=$DesiredCount `
    MinCapacity=$MinCapacity `
    MaxCapacity=$MaxCapacity `
    AlbFullName=$albFullName `
    AlertEmail=$AlertEmail `
    CapacityProvider=$CapacityProvider `
    RequirePhoneVerification=$RequirePhoneVerification `
    FrontendEcrUri=$($o['FrontendEcrUri']) `
    AuthEcrUri=$($o['AuthEcrUri']) `
    RestaurantEcrUri=$($o['RestaurantEcrUri']) `
    OrderEcrUri=$($o['OrderEcrUri']) `
    PaymentEcrUri=$($o['PaymentEcrUri']) `
    DeliveryEcrUri=$($o['DeliveryEcrUri']) `
    FrontendTargetGroupArn=$($o['FrontendTargetGroupArn']) `
    AuthTargetGroupArn=$($o['AuthTargetGroupArn']) `
    RestaurantTargetGroupArn=$($o['RestaurantTargetGroupArn']) `
    OrderTargetGroupArn=$($o['OrderTargetGroupArn']) `
    PaymentTargetGroupArn=$($o['PaymentTargetGroupArn']) `
    DeliveryTargetGroupArn=$($o['DeliveryTargetGroupArn'])

if ($LASTEXITCODE -ne 0) {
  throw "Trien khai ECS Services that bai! Kiem tra CloudWatch Logs (/ecs/$FoundationStackName/*) va ECS Service Events."
}

Write-Host "`n============================================================" -ForegroundColor Green
Write-Host "HOAN TAT TRIEN KHAI 6 ECS SERVICES + AUTO SCALING + ALARMS!" -ForegroundColor Green
Write-Host "Truy cap trang web tai: $($o['AppUrl'])" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Green
