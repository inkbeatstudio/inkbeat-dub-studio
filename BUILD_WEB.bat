@echo off
rem Rebuild dist\ from web\ (needs Node.js LTS). The wasm engine is prebuilt (web\public\ib_engine.wasm);
rem rebuilding it needs LLVM clang with wasm32 (scripts\build_wasm.sh).
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js not found. Install Node.js LTS from https://nodejs.org & exit /b 1)
if not exist web\node_modules (pushd web & call npm ci & popd)
node scripts\build.mjs || exit /b 1
echo dist\ rebuilt.
