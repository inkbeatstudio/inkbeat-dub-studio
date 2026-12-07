@echo off
rem Builds the Windows installer locally (optional; releases are built by GitHub Actions).
rem Requires Node.js 22+. Output: desktop\release\INKBEAT-DUB-STUDIO-Setup-<version>.exe
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js not found. Install Node.js 22 LTS. & exit /b 1)
pushd web && call npm ci --ignore-scripts || (popd & exit /b 1)
popd
node scripts\build.mjs || exit /b 1
pushd desktop && call npm ci && call npx electron-builder --win nsis --x64 --publish never
set R=%ERRORLEVEL%
popd
exit /b %R%
