@echo off
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js not found. & exit /b 1)
where java >nul 2>nul || (echo JDK 21 not found. & exit /b 1)
pushd web && call npm ci --ignore-scripts || (popd & exit /b 1)
popd
node scripts\build.mjs || exit /b 1
pushd mobile && call npm ci && call npx cap sync android || (popd & exit /b 1)
cd android && call gradlew.bat assembleDebug
set R=%ERRORLEVEL%
popd
exit /b %R%
