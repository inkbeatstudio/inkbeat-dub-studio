# Аналіз, субтитри, переклад та ML
Video analysis: scene/shot detection, OCR, VAD, ASR, language, diarization, character suggestions, dialogue segmentation, silence/music/SFX, emotion suggestions, mouth timing, acoustic context, overlapping speech, chapters, scene descriptions, ADR cues. Кожен результат: time range, confidence, model/version, review status. Не вигадувати зміст; speaker cluster не дорівнює персонажу. Легкі алгоритми першими.

ASR: whisper.cpp, sherpa-onnx, Silero VAD, ONNX Runtime як кандидати. UA/EN/JA/KO/PL/DE/FR/ES за перевіреною підтримкою. Word/segment timestamps, punctuation, vocabulary, names, edit/retranscribe selection, batch/chunks, cancel/resume, silence hallucination checks. Subtitle Studio: SRT/ASS/SSA/VTT/TXT/JSON/CSV; split/merge/shift, word timing, speaker, bilingual, karaoke, styles, outline/shadow/position/animation, ASS tags/typesetting, overlap/CPS/safe areas/spellcheck/search replace, preview, burn-in/soft export. ASS сумісність тестувати.

Translation: literal/natural/dubbing/educational/formal/informal/length/lip timing. Original/literal/adapted/approved, notes, pronunciation, glossary; контекст сцен, імена, honorifics, тривалість, емоції, узгодженість сезону. Ручне затвердження. Локальні моделі перекладу або необов'язковий власний backend; не обіцяти якість без тестів.

Alignment: VAD boundaries, word/phoneme timestamps, forced alignment, DTW відповідних ознак, manual anchors, silence adjustment, bounded stretch; не зіставляти різномовні waveform напряму. Confidence та warning.

Separation: M&E → D/M/E stems → multichannel/center → neural dialogue separation → spectral/hybrid. Demucs, MDX-Net, BS/MelBand-RoFormer лише кандидати; музичні stem-моделі не гарантують dialogue/SFX separation. A/B, residual dialogue, segment processing, artifact checks, fast/balanced/HQ. Не вигадувати stems. Важкі моделі — optional desktop companion/self-hosted.

Synthetic voice пізніше: system TTS, Piper/Kokoro/sherpa-onnx/OpenVoice як кандидати, перевірка UA та voice licenses, speed/pitch/pauses/pronunciation, regeneration, consent-based cloning, видалення профілів. Не робити платні API обов'язковими.

Model Manager: ID/version/source/SHA256/license/languages/capabilities/RAM/storage/platform/backend; download/pause/resume/cancel/delete/update/offline import, integrity, disk check, explicit consent на великі завантаження. Без виконання довільного коду моделей.
