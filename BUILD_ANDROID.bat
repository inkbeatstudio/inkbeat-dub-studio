@echo off
rem Android build entry point.
rem STATUS: BLOCKED - no Android/Flutter project exists yet. The Flutter SDK could not be
rem downloaded in the development environment (see planning\KNOWN_ISSUES.md). The shared C++
rem engine (native\) and its C ABI are ready for an NDK/Oboe + FFI integration.
where flutter >nul 2>nul && (echo Flutter found. Android app module not created yet - see planning\STATUS.md) || echo Flutter SDK not found.
where cmake >nul 2>nul && (echo Building native engine for host as a compile check... & cmake -S native -B native\build && cmake --build native\build --config Release) || echo CMake not found.
exit /b 2
