# Stops only the preview server started by START_PREVIEW.ps1 (PID recorded in
# .preview\server.pid) after checking that the process really is our server.
$ErrorActionPreference = 'Stop'
$state = Join-Path $PSScriptRoot '.preview'
$pidFile = Join-Path $state 'server.pid'
if (-not (Test-Path $pidFile)) { Write-Host 'No preview server recorded.'; exit 0 }
$id = [int](Get-Content $pidFile)
$proc = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
if ($proc -and ($proc.CommandLine -match 'serve\.ps1|dev\.mjs|serve\.mjs')) {
  # dev mode spawns a child node serve.mjs; stop it too (only if it is ours)
  Get-CimInstance Win32_Process -Filter "ParentProcessId=$id" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'serve\.mjs' } | ForEach-Object { Stop-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }
  Stop-Process -Id $id
  Write-Host "Stopped preview server (PID $id)."
} else {
  Write-Host "PID $id is not the INKBEAT preview server (or already exited) - nothing stopped."
}
Remove-Item $pidFile -ErrorAction SilentlyContinue
Remove-Item (Join-Path $state 'url.txt') -ErrorAction SilentlyContinue
