param(
  [string]$EnvFile = "",
  [string]$Region = "ap-southeast-1",
  [string]$ParameterPrefix = "foodfast"
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($EnvFile)) {
  $EnvFile = Join-Path $PSScriptRoot "..\.env.aws"
}

if (-not (Test-Path $EnvFile)) {
  throw "Khong tim thay file $EnvFile. Hay copy tu aws/.env.aws.example thanh aws/.env.aws va dien thong tin that."
}

Write-Host "=== [2/5] Tai bi mat len AWS SSM Parameter Store (/$ParameterPrefix/*) ===" -ForegroundColor Cyan

# Doc key=value tu file .env
$envMap = @{}
Get-Content -Path $EnvFile | ForEach-Object {
  $line = $_.Trim()
  if ($line -and -not $line.StartsWith("#")) {
    $idx = $line.IndexOf("=")
    if ($idx -gt 0) {
      $key = $line.Substring(0, $idx).Trim()
      $val = $line.Substring($idx + 1).Trim()
      # Bo dau ngoac kep bao ngoai neu co
      if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
        $val = $val.Substring(1, $val.Length - 2)
      }
      $envMap[$key] = $val
    }
  }
}

$requiredKeys = @(
  "MONGO_URI_AUTH",
  "MONGO_URI_RESTAURANT",
  "MONGO_URI_ORDER",
  "MONGO_URI_PAYMENT",
  "MONGO_URI_DELIVERY",
  "JWT_SECRET",
  "INTERNAL_API_SECRET"
)

$optionalKeys = @(
  "REDIS_URL",
  "RABBITMQ_URL",
  "VNP_TMN_CODE",
  "VNP_HASH_SECRET",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
  "EMAIL_USER",
  "EMAIL_APP_PASS",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "FIREBASE_SERVICE_ACCOUNT_JSON",
  "GEMINI_API_KEY"
)

foreach ($key in $requiredKeys) {
  if (-not $envMap.ContainsKey($key) -or [string]::IsNullOrWhiteSpace($envMap[$key])) {
    throw "Thieu bien bat buoc: $key trong $EnvFile"
  }
}

$allKeys = $requiredKeys + $optionalKeys
foreach ($key in $allKeys) {
  $value = if ($envMap.ContainsKey($key) -and -not [string]::IsNullOrWhiteSpace($envMap[$key])) {
    $envMap[$key]
  } else {
    # SSM SecureString khong cho phep chuoi rong; dat gia tri danh dau an toan de ECS Task khong bi loi ParameterNotFound
    "not-configured"
  }

  $paramName = "/$ParameterPrefix/$key"
  Write-Host "  -> Putting SSM SecureString: $paramName" -ForegroundColor Gray
  aws ssm put-parameter `
    --region $Region `
    --name $paramName `
    --type SecureString `
    --value $value `
    --overwrite `
    --no-cli-pager | Out-Null

  if ($LASTEXITCODE -ne 0) {
    throw "Loi khi luu SSM parameter $paramName"
  }
}

Write-Host "`nDa luu thanh cong $($allKeys.Count) tham so bao mat len SSM Parameter Store!" -ForegroundColor Green
Write-Host "Buoc tiep theo: Mo Docker Desktop va chay .\aws\scripts\03-build-and-push.ps1" -ForegroundColor Yellow
