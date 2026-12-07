@echo off
rem Builds an Android APK locally (optional; releases are built by GitHub Actions).
rem Requires Node.js 22+, JDK 21 and the Android SDK (ANDROID_HOME). Output: mobile\android\app\build\outputs\apk\debug\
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
