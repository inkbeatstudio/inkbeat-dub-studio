@echo off
rem Serve the prebuilt release build (dist\) on 127.0.0.1 - same as START_PREVIEW without -Dev.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0START_PREVIEW.ps1" %*
if errorlevel 1 pause
