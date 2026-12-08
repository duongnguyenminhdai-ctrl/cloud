param(
  [string]$FoundationStackName = "foodfast-aws",
  [string]$Region = "ap-southeast-1",
  [string]$ImageTag = "v1",
  [string]$EnvFile = ""
)

$ErrorActionPreference = "Stop"
$CloudRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$FrontendDir = Join-Path $CloudRoot "frontend"
if ([string]::IsNullOrWhiteSpace($EnvFile)) {
  $EnvFile = Join-Path $PSScriptRoot "..\.env.aws"
}

Write-Host "=== Cap nhat nhanh Frontend ECS Service (tag: $ImageTag) ===" -ForegroundColor Cyan

docker info | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Docker Desktop chua chay!" }

$AccountId = aws sts get-caller-identity --query "Account" --output text
$outputsJson = aws cloudformation describe-stacks --stack-name $FoundationStackName --region $Region --query "Stacks[0].Outputs" --output json
$o = @{}
($outputsJson | ConvertFrom-Json) | ForEach-Object { $o[$_.OutputKey] = $_.OutputValue }

$viteArgs = @()
if (Test-Path $EnvFile) {
  Get-Content -Path $EnvFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith("#") -and $line.StartsWith("VITE_FIREBASE_")) {
      $idx = $line.IndexOf("=")
      if ($idx -gt 0) {
        $k = $line.Substring(0, $idx).Trim()
        $v = $line.Substring($idx + 1).Trim()
        if ($v) { $viteArgs += "--build-arg"; $viteArgs += "${k}=${v}" }
      }
    }
  }
}

$Registry = "$AccountId.dkr.ecr.$Region.amazonaws.com"
aws ecr get-login-password --region $Region | docker login --username AWS --password-stdin $Registry

$feImage = "$($o['FrontendEcrUri']):$ImageTag"
$dockerCmd = @("build", "--platform", "linux/amd64", "-f", (Join-Path $FrontendDir "Dockerfile.aws"), "-t", $feImage) + $viteArgs + @($FrontendDir)
& docker @dockerCmd
if ($LASTEXITCODE -ne 0) { throw "Build frontend that bai!" }

docker push $feImage
if ($LASTEXITCODE -ne 0) { throw "Push frontend that bai!" }

aws ecs update-service --cluster $o['EcsClusterName'] --service frontend --force-new-deployment --region $Region --no-cli-pager | Out-Null
Write-Host "Dang rolling-update Frontend tren AWS: $($o['AppUrl'])" -ForegroundColor Green
