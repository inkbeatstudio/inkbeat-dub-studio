# Тестування без фізичного телефона
Телефон зараз відсутній. Не блокувати розробку, не вимагати APK install або ручного тесту користувачем. Основний контур: Windows host + Chromium/Edge + Flutter Web + C++ host tests.

| Рівень | Метод | Що доводить |
|---|---|---|
| Domain | Dart unit/widget tests | timeline, cues, undo, SRT, data |
| Native DSP | CMake/CTest host executable | EQ, dynamics, sample counts, NaN, routing, render |
| Web E2E | Playwright або сумісний browser driver | реальні дії, файли, playback, export, persistence |
| Visual | Flutter golden + browser screenshots | responsive layouts, overflow, themes |
| Android | Gradle/NDK compile, lint, JVM tests | збірка та доступні host checks |
| Android emulator | лише необов'язково, якщо RAM/диск дозволяють | обмежені runtime checks |
| iOS | macOS CI за доступності, інакше blocked | build/test лише за фактичного запуску |

Генеруй короткі синусоїди, impulse, noise, speech fixtures з дозволом, тестові MP4 із таймкодом, SRT, довгі файли за потреби без зайвого дискового навантаження. Browser fake microphone із WAV дозволений лише для тестів і позначений simulated input. Перевіряй реальні результати DSP через спектр/амплітуду, WAV header і sample count; A/B із компенсацією гучності. Тестуй seek/sync на відомих timestamps, crash/reopen, quota, malformed files, cancellation. Вимірюй host RAM та час, не екстраполюй на телефон.

Звіти містять platform, backend, build, command, pass/fail/skipped/blocked, фактичні метрики. Окремо відкласти фізичні Android/iOS тести: latency, USB, Bluetooth, route changes, interruptions, thermal, battery, touch, device codecs, long recording. Вони потрібні перед заявою про production-ready мобільний реліз, але не блокують інші фази зараз. Не називати browser device preset емуляцією апаратного забезпечення.
