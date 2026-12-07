@echo off
rem Stops only the preview server started by START_PREVIEW (checks PID + command line).
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0STOP_PREVIEW.ps1"
