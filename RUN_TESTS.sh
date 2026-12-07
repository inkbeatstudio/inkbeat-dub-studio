#!/usr/bin/env bash
# Linux/macOS/CI equivalent of RUN_TESTS.bat
set -u; cd "$(dirname "$0")"; RESULT=0
echo "=== native (CTest)"; cmake -S native -B native/build >/dev/null && cmake --build native/build -j2 >/dev/null && (cd native/build && ctest --output-on-failure) || RESULT=1
echo "=== web unit (vitest)"; (cd web && npx tsc -p . && npx vitest run) || RESULT=1
echo "=== build"; node scripts/build.mjs || RESULT=1
echo "=== e2e (Playwright + Chrome)"; node scripts/serve.mjs 8799 & SP=$!; sleep 1; python3 tests/e2e/test_workbench.py --url=http://127.0.0.1:8799/ || RESULT=1; kill $SP
exit $RESULT
