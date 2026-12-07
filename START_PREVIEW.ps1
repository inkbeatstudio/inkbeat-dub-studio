# INKBEAT DUB STUDIO - start the browser workbench on http://127.0.0.1:<port>/
# Default: serves the prebuilt dist\ with a PowerShell server (no Node, no
# Docker, no emulator, no admin rights). -Dev: rebuild-on-change dev server
# (requires Node.js + web\node_modules). Never opens network access.
param([int]$Port = 8765, [switch]$Dev, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$state = Join-Path $root '.preview'
New-Item -ItemType Directory -Force -Path $state | Out-Null
$pidFile = Join-Path $state 'server.pid'
$urlFile = Join-Path $state 'url.txt'
$log = Join-Path $state 'server.log'

function Test-PortFree([int]$p) {
  try { $l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $p); $l.Start(); $l.Stop(); return $true } catch { return $false }
}

# Already running (our own process)?
if (Test-Path $pidFile) {
  $old = Get-Content $pidFile -ErrorAction SilentlyContinue
  $proc = if ($old) { Get-Process -Id $old -ErrorAction SilentlyContinue } else { $null }
  if ($proc -and (Test-Path $urlFile)) {
    $url = Get-Content $urlFile
    Write-Host "Preview already running: $url"
    if (-not $NoBrowser) { Start-Process $url }
    exit 0
  }
  Remove-Item $pidFile -ErrorAction SilentlyContinue
}

$dist = Join-Path $root 'dist'
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not (Test-Path (Join-Path $dist 'index.html')) -or -not (Test-Path (Join-Path $dist 'ib_engine.wasm'))) {
  if ($node) {
    Write-Host 'dist\ missing - building (Node.js found)...'
    & (Join-Path $root 'BUILD_WEB.bat')
  } else {
    Write-Error 'dist\ is missing and Node.js is not installed. Re-extract the package (dist\ is included) or install Node.js LTS and run BUILD_WEB.bat.'
  }
}

$p = $Port
while (-not (Test-PortFree $p)) { $p++; if ($p -gt $Port + 50) { Write-Error "No free port in $Port..$($Port + 50)" } }
$url = "http://127.0.0.1:$p/"

if ($Dev) {
  if (-not $node) { Write-Error 'Dev mode needs Node.js (https://nodejs.org). Run without -Dev to use the prebuilt build.' }
  if (-not (Test-Path (Join-Path $root 'web\node_modules'))) { Push-Location (Join-Path $root 'web'); npm ci; Pop-Location }
  # Relative paths only: Windows PowerShell 5.1 joins -ArgumentList without quoting, so a project
  # folder with spaces or non-ASCII letters (e.g. 'D:\Nova papka (2)') must not appear in the command line.
  $proc = Start-Process -FilePath $node.Source -ArgumentList "scripts\dev.mjs $p" -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
} else {
  $ps = (Get-Process -Id $PID).Path
  # serve.ps1 derives its dist\ root from its own location; only relative paths go on the command line.
  $proc = Start-Process -FilePath $ps -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File scripts\serve.ps1 -Port $p" -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
}
$proc.Id | Set-Content $pidFile
$url | Set-Content $urlFile

# Readiness check
$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Milliseconds 250
  try { $r = Invoke-WebRequest -UseBasicParsing -Uri ($url + 'build-info.json') -TimeoutSec 2; if ($r.StatusCode -eq 200) { $ready = $true; break } } catch { }
  if ($proc.HasExited) { break }
}
if (-not $ready) {
  Write-Host "Server did not become ready. Log: $log"
  if (Test-Path "$log.err") { Get-Content "$log.err" | Select-Object -Last 20 }
  exit 1
}
Write-Host ''
Write-Host "INKBEAT DUB STUDIO workbench is running: $url"
Write-Host "Stop it with STOP_PREVIEW.bat. Log: $log"
Write-Host 'Use Chrome or Edge (AudioWorklet + microphone over localhost).'
if (-not $NoBrowser) { Start-Process $url }
