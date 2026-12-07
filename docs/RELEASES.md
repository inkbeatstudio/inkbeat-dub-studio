# Випуск версій (Windows + Android)

## Як випустити нову версію
```bash
node scripts/set-version.mjs 0.6.0 "Що нового в цій версії"
git commit -am "Release 0.6.0" && git push
```
Далі один із двох способів:
- **Кнопкою:** GitHub → Actions → **Release** → *Run workflow* → вибрати гілку → *Run* (галочка «Publish GitHub release» увімкнена).
- **Тегом:** `git tag v0.6.0 && git push origin v0.6.0`.

Workflow: тести + web-збірка → Windows-інсталятор і Android-APK → публікація релізу v<version.json>.
Кожен звичайний пуш у main/feature/** теж збирає exe і APK (без релізу) — їх можна скачати в розділі Artifacts конкретного прогону.
Поки реліз не опубліковано повністю, встановлені застосунки його не бачать.

## Що отримує користувач
- **Windows**: `INKBEAT-DUB-STUDIO-Setup-X.Y.Z.exe` з Releases. Після встановлення застосунок при кожному запуску й кожні 30 хв перевіряє GitHub. Коли з'являється нова версія — смуга «Доступна нова версія» з кнопкою «Оновити». Завантаження починається тільки після натискання; потім «Перезапустити й встановити». Під час запису/обробки/експорту кнопка відмовляє з поясненням. Проєкти зберігаються між версіями.
- **macOS**: `INKBEAT-DUB-STUDIO-X.Y.Z-mac-arm64.dmg` (Apple M1–M4) або `-mac-x64.dmg` (Intel). Смуга оновлення є; «Завантажити оновлення» відкриває сторінку релізу (встановлення на місці потребує платного підпису Apple). Застосунок не підписаний → див. «Перший запуск на macOS».
- **Linux**: `INKBEAT-DUB-STUDIO-X.Y.Z-linux-x86_64.AppImage` (оновлюється сам за кліком, як Windows) або `inkbeat-dub-studio_X.Y.Z_amd64.deb`.
- **Android**: `INKBEAT-DUB-STUDIO-X.Y.Z.apk`. Застосунок показує ту саму смугу; «Завантажити оновлення» відкриває APK з GitHub, встановлює користувач.
- **Лаунчер (START_PREVIEW.bat)**: смуга з підказкою `git pull`.

## Підпис Android (одноразово, власник репозиторію)
Settings → Secrets and variables → Actions → New repository secret:
`ANDROID_KEYSTORE_BASE64` (keystore у base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.
Ключ ніколи не комітиться. Його втрата = неможливість оновлювати вже встановлені APK — зберігайте резервну копію.

## Локально (необов'язково)
- Windows: `BUILD_DESKTOP.bat` (потрібен Node.js 22) → `desktop\release\`.
- Android: `BUILD_ANDROID.bat` (потрібні Node.js 22, JDK 21, Android SDK).

## Перший запуск на macOS (непідписаний застосунок)
1. Відкрити dmg, перетягнути INKBEAT DUB STUDIO у «Програми».
2. Відкрити застосунок. Якщо macOS не дає відкрити: Системні параметри → Конфіденційність і безпека → внизу «Усе одно відкрити».
3. Якщо пише «пошкоджений»: Термінал → `xattr -cr "/Applications/INKBEAT DUB STUDIO.app"` → відкрити знову.
4. Дозволити мікрофон, коли macOS спитає.

## Linux
- AppImage: `chmod +x INKBEAT-*.AppImage && ./INKBEAT-*.AppImage` (на Ubuntu 22.04+ може знадобитись `sudo apt install libfuse2`).
- deb: `sudo apt install ./inkbeat-dub-studio_*_amd64.deb`.
