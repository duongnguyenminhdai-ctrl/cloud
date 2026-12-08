param(
  [string]$StackName = "foodfast-aws",
  [string]$Region = "ap-southeast-1",
  [string]$Environment = "prod",
  [string]$ParameterPrefix = "foodfast",
  [string]$CustomDomainName = "",
  [string]$AcmCertificateArn = ""
)

$ErrorActionPreference = "Stop"
$TemplatePath = Join-Path $PSScriptRoot "..\01-foundation.yaml"

Write-Host "=== [1/4] Trien khai Foundation Stack ($StackName) tai region $Region ===" -ForegroundColor Cyan
Write-Host "Bao gom: VPC (0 NAT Gateway), 6 ECR repos, ALB (HTTP/HTTPS), ECS Cluster, IAM..." -ForegroundColor Gray

aws cloudformation deploy `
  --stack-name $StackName `
  --region $Region `
  --template-file $TemplatePath `
  --capabilities CAPABILITY_IAM `
  --parameter-overrides `
    Environment=$Environment `
    ParameterPrefix=$ParameterPrefix `
    CustomDomainName=$CustomDomainName `
    AcmCertificateArn=$AcmCertificateArn

if ($LASTEXITCODE -ne 0) {
  throw "Trien khai Foundation Stack that bai! Kiem tra CloudFormation Events tren AWS Console."
}

Write-Host "`n=== Ket qua Foundation Stack ===" -ForegroundColor Green
aws cloudformation describe-stacks `
  --stack-name $StackName `
  --region $Region `
  --query "Stacks[0].Outputs[*].[OutputKey,OutputValue]" `
  --output table

Write-Host "`nBuoc tiep theo: Tao file aws/.env.aws tu aws/.env.aws.example roi chay .\aws\scripts\02-push-secrets.ps1" -ForegroundColor Yellow
