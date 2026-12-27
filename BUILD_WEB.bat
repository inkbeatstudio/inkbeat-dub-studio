@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js not found. Install Node.js LTS from https://nodejs.org & exit /b 1)
if not exist web\node_modules (pushd web & call npm ci & popd)
node scripts\build.mjs || exit /b 1
echo dist\ rebuilt.
