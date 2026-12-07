@echo off
rem INKBEAT DUB STUDIO - one-click browser workbench (prebuilt, no Node needed).
rem Optional: START_PREVIEW.bat -Dev   (rebuild on change, needs Node.js)
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0START_PREVIEW.ps1" %*
if errorlevel 1 (
  echo.
  echo Preview failed to start. See .preview\server.log
  pause
)
