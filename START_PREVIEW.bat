@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0START_PREVIEW.ps1" %*
if errorlevel 1 (
  echo.
  echo Preview failed to start. See .preview\server.log
  pause
)
