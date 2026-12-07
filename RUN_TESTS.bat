@echo off
rem Runs every test suite whose tools are installed; prints SKIPPED otherwise.
setlocal
cd /d "%~dp0"
set RESULT=0

echo === Web unit tests (TypeScript + vitest) ===
where node >nul 2>nul
if errorlevel 1 (echo SKIPPED: Node.js not installed & goto native)
if not exist web\node_modules (pushd web & call npm ci & popd)
pushd web
call npx tsc -p .
if errorlevel 1 set RESULT=1
call npx vitest run
if errorlevel 1 set RESULT=1
popd

:native
echo === Native C++ tests (CMake/CTest) ===
where cmake >nul 2>nul
if errorlevel 1 (echo SKIPPED: CMake / C++ compiler not installed & goto e2e)
cmake -S native -B native\build
if errorlevel 1 (set RESULT=1 & goto e2e)
cmake --build native\build --config Release
if errorlevel 1 (set RESULT=1 & goto e2e)
ctest --test-dir native\build -C Release --output-on-failure
if errorlevel 1 set RESULT=1

:e2e
echo === Browser E2E (Python Playwright + installed Chrome) ===
where python >nul 2>nul
if errorlevel 1 (echo SKIPPED: Python not installed & goto done)
python -c "import playwright" 2>nul
if errorlevel 1 (echo SKIPPED: pip install playwright ^(uses installed Chrome^) & goto done)
where node >nul 2>nul
if errorlevel 1 (echo SKIPPED: E2E server needs Node.js & goto done)
start "inkbeat-e2e-server" /min node scripts\serve.mjs 8799
timeout /t 2 /nobreak >nul
python tests\e2e\test_workbench.py --url=http://127.0.0.1:8799/
if errorlevel 1 set RESULT=1
taskkill /fi "WINDOWTITLE eq inkbeat-e2e-server*" >nul 2>nul

:done
echo.
if %RESULT%==0 (echo ALL EXECUTED SUITES PASSED) else (echo SOME TESTS FAILED)
endlocal & exit /b %RESULT%
