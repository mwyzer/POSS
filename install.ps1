# Installer POS F&B untuk Windows. Jalankan lewat install.bat.
$ErrorActionPreference = 'Stop'
$dir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = 3000

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Get-NodeVersion {
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) { return $null }
  try { return [version]((& node -v).TrimStart('v')) } catch { return $null }
}

# 1. Node.js
Step "Memeriksa Node.js (butuh 22.5 atau lebih baru)"
$v = Get-NodeVersion
if (-not $v -or $v -lt [version]'22.5.0') {
  if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    Write-Host "winget tidak tersedia. Unduh Node.js LTS dari https://nodejs.org lalu jalankan install.bat lagi." -ForegroundColor Yellow
    Start-Process 'https://nodejs.org/en/download'
    exit 1
  }
  Write-Host "Memasang Node.js LTS lewat winget..."
  winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements
  $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
  $v = Get-NodeVersion
  if (-not $v -or $v -lt [version]'22.5.0') {
    Write-Host "Node.js belum terdeteksi. Tutup jendela ini, buka lagi install.bat." -ForegroundColor Yellow
    exit 1
  }
}
Write-Host "Node.js $v OK"

# 2. File .env
Step "Menyiapkan konfigurasi"
$envFile = Join-Path $dir '.env'
if (-not (Test-Path $envFile)) { Copy-Item (Join-Path $dir '.env.example') $envFile; Write-Host ".env dibuat dari .env.example" }
else { Write-Host ".env sudah ada, dibiarkan" }

# 3. Firewall (agar HP/tablet bisa akses)
Step "Membuka port $port di Windows Firewall (jaringan Private)"
if (-not (Get-NetFirewallRule -DisplayName 'POS FnB' -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -DisplayName 'POS FnB' -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow -Profile Private | Out-Null
  Write-Host "Aturan firewall dibuat"
} else { Write-Host "Aturan firewall sudah ada" }
$public = Get-NetConnectionProfile | Where-Object NetworkCategory -eq 'Public'
if ($public) {
  Write-Host "Peringatan: jaringan '$($public.Name -join ', ')' berstatus Public. Ubah ke Private di Settings > Network agar HP bisa terhubung." -ForegroundColor Yellow
}

# 4. Shortcut
Step "Membuat shortcut"
$shell  = New-Object -ComObject WScript.Shell
$target = Join-Path $dir 'start-pos.bat'
function New-Shortcut($path) {
  $s = $shell.CreateShortcut($path)
  $s.TargetPath = $target; $s.WorkingDirectory = $dir; $s.IconLocation = "$env:SystemRoot\System32\shell32.dll,43"
  $s.Save()
}
New-Shortcut (Join-Path ([Environment]::GetFolderPath('Desktop')) 'POS FnB.lnk')
Write-Host "Shortcut 'POS FnB' ada di Desktop"
$ans = Read-Host "Jalankan POS otomatis saat Windows menyala? (y/N)"
if ($ans -match '^[yY]') {
  New-Shortcut (Join-Path ([Environment]::GetFolderPath('Startup')) 'POS FnB.lnk')
  Write-Host "Ditambahkan ke Startup"
}

Step "Selesai! Klik dua kali 'POS FnB' di Desktop untuk menjalankan."
$ans = Read-Host "Jalankan sekarang? (Y/n)"
if ($ans -notmatch '^[nN]') { Start-Process $target -WorkingDirectory $dir }
