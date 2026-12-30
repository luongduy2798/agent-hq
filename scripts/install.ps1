# Cài hoặc cập nhật Agent HQ trên Windows:
#   irm https://github.com/luongduy2798/agent-hq/releases/latest/download/install.ps1 | iex
# Planner và worker chạy trong WSL2 (Linux có sẵn của Windows). Máy chưa có WSL thì lệnh này hướng dẫn cài.
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
if ($PSVersionTable.PSVersion.Major -lt 6) { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 }

# PowerShell 5 (có sẵn trong Windows) đọc file tải về không theo UTF-8 nên chữ tiếng Việt bị hỏng: tải lại cho đúng
if ("ế".Length -ne 1) {
  $Client = New-Object Net.WebClient
  $Client.Encoding = [Text.Encoding]::UTF8
  $Source = if ($env:AGENT_HQ_REPOSITORY) { $env:AGENT_HQ_REPOSITORY } else { "luongduy2798/agent-hq" }
  Invoke-Expression $Client.DownloadString("https://github.com/$Source/releases/latest/download/install.ps1")
  return
}

function Invoke-WithRetry {
  param([Parameter(Mandatory = $true)][scriptblock]$Operation, [Parameter(Mandatory = $true)][string]$Label)
  for ($Attempt = 1; $Attempt -le 3; $Attempt++) {
    try { return & $Operation } catch {
      if ($Attempt -eq 3) { throw "$Label không được: $($_.Exception.Message)" }
      Start-Sleep -Seconds (2 * $Attempt)
    }
  }
}

$Repository = if ($env:AGENT_HQ_REPOSITORY) { $env:AGENT_HQ_REPOSITORY } else { "luongduy2798/agent-hq" }
if ($Repository -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') { throw "Tên repo không hợp lệ: $Repository" }
if (-not [Environment]::Is64BitOperatingSystem) { throw "Agent HQ cần Windows 64-bit" }

# WSL2: cần quyền admin và khởi động lại một lần nên để người dùng tự chạy
$HasWsl = $false
if (Get-Command wsl.exe -ErrorAction SilentlyContinue) {
  # WSL in tên bằng UTF-16 nên có ký tự 0 xen giữa. Bản do Docker Desktop tạo không dùng được
  $Distros = @(& wsl.exe -l -q 2>$null) | ForEach-Object { ($_ -replace "`0", "").Trim() }
  $HasWsl = [bool]($Distros | Where-Object { $_ -match '^[\w.-]+$' -and $_ -notmatch '^(docker-desktop|rancher-desktop|podman-)' })
}
if (-not $HasWsl) {
  Write-Host ""
  Write-Host "Máy chưa có WSL (Linux có sẵn của Windows), nơi planner và worker chạy. Làm một lần:"
  Write-Host "  1. Mở PowerShell bằng quyền admin, chạy: wsl --install -d Ubuntu"
  Write-Host "  2. Khởi động lại máy, mở Ubuntu trong menu Start, đặt tên và mật khẩu."
  Write-Host "  3. Chạy lại lệnh cài Agent HQ."
  Write-Host ""
  return
}

$Version = $env:AGENT_HQ_VERSION
if (-not $Version) {
  $Release = Invoke-WithRetry -Label "Hỏi bản mới nhất" -Operation {
    Invoke-RestMethod "https://api.github.com/repos/$Repository/releases/latest" -TimeoutSec 60
  }
  $Version = [string]$Release.tag_name
}
$Version = $Version -replace '^v', ''
if ($Version -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]*$') { throw "Phiên bản không hợp lệ: $Version" }

$Asset = "agent-hq-$Version-win-x64.exe"
$BaseUrl = "https://github.com/$Repository/releases/download/v$Version"
$Temp = Join-Path ([System.IO.Path]::GetTempPath()) "agent-hq-$([guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $Temp | Out-Null
try {
  $Installer = Join-Path $Temp $Asset
  $Checksums = Join-Path $Temp "checksums.txt"
  Write-Host "Tải Agent HQ $Version"
  $null = Invoke-WithRetry -Label "Tải $Asset" -Operation {
    Remove-Item $Installer -Force -ErrorAction SilentlyContinue
    Invoke-WebRequest "$BaseUrl/$Asset" -OutFile $Installer -TimeoutSec 900 -UseBasicParsing
  }
  $null = Invoke-WithRetry -Label "Tải checksums.txt" -Operation {
    Remove-Item $Checksums -Force -ErrorAction SilentlyContinue
    Invoke-WebRequest "$BaseUrl/checksums.txt" -OutFile $Checksums -TimeoutSec 60 -UseBasicParsing
  }
  $ExpectedLine = Get-Content $Checksums | Where-Object { $_ -match "\s$([regex]::Escape($Asset))$" } | Select-Object -First 1
  if (-not $ExpectedLine) { throw "checksums.txt không có $Asset" }
  $Actual = (Get-FileHash -Algorithm SHA256 $Installer).Hash.ToLowerInvariant()
  if ($Actual -ne ($ExpectedLine -split "\s+")[0].ToLowerInvariant()) { throw "File tải về không khớp mã SHA-256, bản đang dùng vẫn giữ nguyên" }

  # Đóng app đang mở. Planner, worker chạy trong WSL nên không dừng
  $Running = Get-Process -Name "Agent HQ" -ErrorAction SilentlyContinue
  if ($Running) {
    Write-Host "Đóng Agent HQ đang mở"
    $Running | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $null = $_.CloseMainWindow() }
    $Running | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue
    Get-Process -Name "Agent HQ" -ErrorAction SilentlyContinue | Stop-Process -Force
  }
  $Process = Start-Process -FilePath $Installer -ArgumentList "/S" -Wait -PassThru
  if ($Process.ExitCode -ne 0) { throw "Bộ cài báo lỗi $($Process.ExitCode)" }
  $Executable = Join-Path $env:LOCALAPPDATA "Programs\agent-hq-app\Agent HQ.exe"
  if (-not (Test-Path $Executable)) { throw "Không thấy app ở $Executable" }
  Write-Host "Đã cài $Executable"
  if (-not $env:AGENT_HQ_NO_OPEN) { Start-Process $Executable }
} finally {
  Remove-Item -Recurse -Force $Temp -ErrorAction SilentlyContinue
}
