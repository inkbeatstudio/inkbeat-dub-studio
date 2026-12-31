"""Online check of the optional ML models (needs internet access to huggingface.co).
Runs in GitHub Actions (workflow "ML models"); the development sandbox blocks the model hub.

Flow, exactly as a user does it: import the demo video -> automatic analysis creates 4 cues without
text -> Models: download whisper-tiny and opus-mt-en-uk (consent dialog) -> Analysis: Transcribe cues
-> Translate cues. Pass criteria: average word recall of the transcripts vs the known spoken lines
>= 0.6, every cue gets a translation containing Cyrillic letters. Writes ml_online_report.json.
"""
import asyncio, json, re, sys, time
from pathlib import Path
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[2]
URL = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--url=")), "http://127.0.0.1:8765/")
TRUTH = ["We can still change everything.", "Wait, I am coming with you.", "Now everything depends on us.", "Then let us begin."]
words = lambda s: re.findall(r"[a-z']+", s.lower())

def recall(ref: str, hyp: str) -> float:
    r, h = words(ref), set(words(hyp))
    return sum(w in h for w in r) / max(1, len(r))

async def download(page, model_id: str, timeout_s: int = 900):
    row = page.locator("[data-testid=model-table] tr", has_text=model_id).first
    await row.get_by_role("button", name="Download").click()
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        txt = await row.inner_text()
        if "downloaded" in txt and "not downloaded" not in txt: return round(time.time() - t0, 1)
        err = await page.locator(".toast.error").all_inner_texts()
        if err: raise RuntimeError(f"{model_id}: {err[-1]}")
        await asyncio.sleep(2)
    raise TimeoutError(f"{model_id} download timed out")

async def no_toast(page, prefix: str, timeout_s: int = 60):
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        if not any(t.startswith(prefix) for t in await page.locator(".toast").all_inner_texts()): return
        await asyncio.sleep(1)

async def wait_toast(page, prefix: str, timeout_s: int = 900) -> str:
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        for txt in await page.locator(".toast").all_inner_texts():
            if txt.startswith(prefix): return txt
            if txt.startswith("Error") or "failed" in txt.lower(): raise RuntimeError(txt)
        await asyncio.sleep(1)
    raise TimeoutError(prefix)

async def main():
    report = {"ok": False}
    async with async_playwright() as p:
        b = await p.chromium.launch()
        page = await b.new_page()
        page.on("console", lambda m: print("console:", m.type, m.text[:200]) if m.type == "error" else None)
        await page.goto(URL + "?lang=en&ui=expert&debug=1")
        await page.click("[data-testid=tab-projects]")
        await page.fill("[data-testid=new-name]", "ML online")
        await page.click("[data-testid=create-project]")
        async with page.expect_file_chooser() as fc:
            await page.click("[data-testid=import]")
        await (await fc.value).set_files(str(ROOT / "dist" / "fixtures" / "demo_episode.mp4"))
        await page.wait_for_function("window.__inkbeat.store.state.project?.cues.length >= 4 && !window.__inkbeat.store.state.bgTask", timeout=120000)
        await page.click("[data-testid=tab-models]")
        report["download_s"] = {"whisper-tiny": await download(page, "whisper-tiny"), "opus-mt-en-uk": await download(page, "opus-mt-en-uk")}
        await page.click("[data-testid=tab-analysis]")
        await page.select_option("select[aria-label=asr]", "whisper-tiny")
        await page.select_option("select[aria-label=lang]", "en")
        t0 = time.time(); await page.click("[data-testid=ml-asr]")
        report["asr_toast"] = await wait_toast(page, "Transcribe cues"); report["asr_s"] = round(time.time() - t0, 1)
        t0 = time.time(); await page.get_by_role("button", name=re.compile("Translate cues")).click()
        report["mt_toast"] = await wait_toast(page, "Translate cues"); report["mt_s"] = round(time.time() - t0, 1)
        cues = await page.evaluate("window.__inkbeat.store.state.project.cues.slice().sort((a,b)=>a.start-b.start).map(c => ({ original: c.original, translation: c.translation }))")
        report["cues"] = cues
        rec = [recall(TRUTH[i], c["original"]) for i, c in enumerate(cues[:4])]
        report["word_recall"] = rec
        report["mean_recall"] = sum(rec) / len(rec)
        cyr = all(re.search("[А-Яа-яІіЇїЄєҐґ]", c["translation"] or "") for c in cues[:4])
        report["translations_cyrillic"] = cyr
        try:
            await page.click("[data-testid=tab-models]")
            report["download_s"]["whisper-base"] = await download(page, "whisper-base")
            await page.click("[data-testid=tab-analysis]")
            await page.evaluate("window.__inkbeat.store.state.project.cues.forEach(c => { c.original = '' })")
            await page.select_option("select[aria-label=asr]", "whisper-base")
            await page.select_option("select[aria-label=lang]", "")
            await no_toast(page, "Transcribe cues")
            t0 = time.time(); await page.click("[data-testid=ml-asr]")
            report["base_toast"] = await wait_toast(page, "Transcribe cues"); report["base_asr_s"] = round(time.time() - t0, 1)
            bc = await page.evaluate("window.__inkbeat.store.state.project.cues.slice().sort((a,b)=>a.start-b.start).map(c => c.original)")
            report["base_cues"] = bc
            report["base_word_recall"] = [recall(TRUTH[i], bc[i]) for i in range(4)]
            report["base_mean_recall"] = sum(report["base_word_recall"]) / 4
        except Exception as e:
            report["base_error"] = str(e)[:300]
        try:
            for mode in ["pack", "single"]:
                await page.evaluate("window.__inkbeat.store.state.project.cues.forEach(c => { c.original = '' })")
                r = await page.evaluate("""async (pack) => { const ml = await window.__inkbeat.ml(); const e = ml.MODEL_REGISTRY.find(m => m.id === 'whisper-base');
                    const t0 = performance.now(); await ml.transcribeCues(e, '', undefined, { pack, cache: false }); const ms = performance.now() - t0;
                    return { ms: Math.round(ms), stats: ml.lastAsrStats, cues: window.__inkbeat.store.state.project.cues.slice().sort((a,b)=>a.start-b.start).map(c => c.original) }; }""", mode == "pack")
                rc = [recall(TRUTH[i], r["cues"][i]) for i in range(4)]
                report[f"asr_{mode}"] = {"ms": r["ms"], "stats": r["stats"], "mean_recall": sum(rc) / 4, "cues": r["cues"]}
        except Exception as e:
            report["asr_pack_error"] = str(e)[:300]
        try:
            await page.evaluate("""() => { const p = window.__inkbeat.store.state.project; const base = p.cues.slice(0, 4);
                for (let k = 1; k < 9; k++) for (const c of base) p.cues.push({ ...c, id: c.id + '_x' + k, number: p.cues.length + 1 }); }""")
            bench = {}
            for name, pack, cache, workers in [("base_1_copy", True, False, 1), ("base_parallel_auto", True, False, 0), ("base_line_by_line_1_copy", False, False, 1), ("base_cached", True, True, 0)]:
                if name == "base_cached":
                    await page.evaluate("window.__inkbeat.store.state.project.cues.forEach(c => { c.original = '' })")
                    await page.evaluate("""async () => { const ml = await window.__inkbeat.ml(); await ml.transcribeCues(ml.MODEL_REGISTRY.find(m => m.id === 'whisper-base'), '', undefined, { pack: true }); }""")
                await page.evaluate("window.__inkbeat.store.state.project.cues.forEach(c => { c.original = '' })")
                r = await page.evaluate("""async ([pack, cache, workers]) => { const ml = await window.__inkbeat.ml(); const e = ml.MODEL_REGISTRY.find(m => m.id === 'whisper-base');
                    const t0 = performance.now(); await ml.transcribeCues(e, '', undefined, { pack, cache, workers: workers || undefined }); return { ms: Math.round(performance.now() - t0), stats: ml.lastAsrStats, cores: navigator.hardwareConcurrency,
                    filled: window.__inkbeat.store.state.project.cues.filter(c => c.original.trim()).length, lines: window.__inkbeat.store.state.project.cues.length }; }""", [pack, cache, workers])
                bench[name] = r
            report["bench36"] = bench
            await page.evaluate("() => { const p = window.__inkbeat.store.state.project; p.cues = p.cues.filter(c => !c.id.includes('_x')); }")
        except Exception as e:
            report["bench36_error"] = str(e)[:300]
        try:
            await page.click("[data-testid=tab-models]")
            report["download_s"]["whisper-small"] = await download(page, "whisper-small", 1500)
            await page.click("[data-testid=tab-analysis]")
            await page.evaluate("window.__inkbeat.store.state.project.cues.forEach(c => { c.original = '' })")
            await page.select_option("select[aria-label=asr]", "whisper-small")
            await page.select_option("select[aria-label=lang]", "")
            await no_toast(page, "Transcribe cues")
            t0 = time.time(); await page.click("[data-testid=ml-asr]")
            report["small_toast"] = await wait_toast(page, "Transcribe cues", 1500); report["small_asr_s"] = round(time.time() - t0, 1)
            smc = await page.evaluate("window.__inkbeat.store.state.project.cues.slice().sort((a,b)=>a.start-b.start).map(c => c.original)")
            report["small_cues"] = smc
            report["small_word_recall"] = [recall(TRUTH[i], smc[i]) for i in range(4)]
            report["small_mean_recall"] = sum(report["small_word_recall"]) / 4
        except Exception as e:
            report["small_error"] = str(e)[:300]
        try:
            await page.click("[data-testid=tab-models]")
            report["download_s"]["wavlm-sv"] = await download(page, "wavlm-sv")
            await page.click("[data-testid=tab-analysis]")
            t0 = time.time(); await page.click("[data-testid=ml-regroup]")
            report["speaker_toast"] = await wait_toast(page, "Regroup voices"); report["speaker_s"] = round(time.time() - t0, 1)
            ch = await page.evaluate("(() => { const p = window.__inkbeat.store.state.project; return p.cues.slice().sort((a,b)=>a.start-b.start).map(c => (p.characters.find(x => x.id === c.characterId) || {}).name || '') })()")
            report["speaker_names"] = ch
            report["speaker_ok"] = len(ch) >= 4 and ch[0] == ch[2] and ch[1] == ch[3] and ch[0] != ch[1]
        except Exception as e:
            report["speaker_error"] = str(e)[:300]
        ctx2 = await b.new_context()
        sp = await ctx2.new_page()
        await sp.goto(URL + "?lang=uk&tour=0&debug=1")
        async with sp.expect_file_chooser() as fc:
            await sp.click("[data-testid=choose-video]")
        await (await fc.value).set_files(str(ROOT / "dist" / "fixtures" / "demo_episode.mp4"))
        await sp.wait_for_selector("[data-testid=text-assist-run]", timeout=180000)
        t0 = time.time(); await sp.click("[data-testid=text-assist-run]")
        await sp.wait_for_selector(".toast:has-text('Текст додано')", timeout=900000)
        report["simple_s"] = round(time.time() - t0, 1)
        sc = await sp.evaluate("window.__inkbeat.store.state.project.cues.map(c => [c.original, c.translation])")
        report["simple_cues"] = sc
        simple_ok = len(sc) >= 4 and all(o.strip() and re.search("[А-Яа-яІіЇїЄєҐґ]", tr or "") for o, tr in sc[:4])
        report["simple_ok"] = simple_ok
        t0 = time.time(); await sp.click("[data-testid=voice-removal-run]")
        await sp.wait_for_selector(".toast:has-text('голоси оригіналу прибрано')", timeout=900000)
        report["separation_s"] = round(time.time() - t0, 1)
        sep = await sp.evaluate('''(() => {
          const { store, runtime } = window.__inkbeat; const p = store.state.project, r = p.sampleRate;
          const bgTrack = p.tracks.find(t => t.name === 'Background (no voices)');
          const bg = p.clips.find(c => c.trackId === bgTrack.id), og = p.clips.find(c => p.tracks.find(t => t.id === c.trackId).kind === 'original');
          const B = runtime.pcm.get(bg.mediaId)[0], O = runtime.pcm.get(og.mediaId)[0];
          const rms = (x, a, b) => { let e = 0; for (let i = a; i < b; i++) e += x[i] * x[i]; return 10 * Math.log10(e / Math.max(1, b - a) + 1e-12); };
          const speech = p.cues.map(c => [c.start - bg.start, c.end - bg.start]);
          const sp = speech.map(([a, b]) => ({ orig: rms(O, a + og.srcOffset, b + og.srcOffset), bg: rms(B, a, b) }));
          const music = { orig: rms(O, Math.round(13.8 * r), Math.round(15.2 * r)), bg: rms(B, Math.round(13.8 * r), Math.round(15.2 * r)) };
          return { speech: sp, music, originalMuted: p.tracks.find(t => t.kind === 'original').mute };
        })()''')
        report["separation"] = sep
        drops = [x["orig"] - x["bg"] for x in sep["speech"]]
        report["voice_drop_db"] = drops
        report["music_change_db"] = sep["music"]["orig"] - sep["music"]["bg"]
        sep_ok = min(drops) >= 8 and abs(report["music_change_db"]) <= 4 and sep["originalMuted"]
        report["separation_ok"] = sep_ok
        report["ok"] = report["mean_recall"] >= 0.6 and cyr and simple_ok and sep_ok
        import os, subprocess, base64
        long_film = os.environ.get("LONG_FILM")
        if long_film:
            ctx3 = await b.new_context(accept_downloads=True)
            lp = await ctx3.new_page()
            lp.on("console", lambda m: print("long:", m.text[:200]) if m.type == "error" else None)
            await lp.goto(URL + "?lang=uk&tour=0&debug=1")
            async with lp.expect_file_chooser() as fc:
                await lp.click("[data-testid=choose-video]")
            await (await fc.value).set_files(long_film)
            await lp.wait_for_selector("[data-testid=voice-removal-run]", timeout=900000)
            t0 = time.time(); await lp.click("[data-testid=voice-removal-run]")
            await lp.wait_for_selector(".toast:has-text('голоси оригіналу прибрано')", timeout=3600000)
            report["long_separation_s"] = round(time.time() - t0, 1)
            await lp.click("[data-testid=step-export]")
            await lp.select_option("[data-testid=loudness-choice]", "off")
            t0 = time.time()
            async with lp.expect_download(timeout=1800000) as dl:
                await lp.click("[data-testid=simple-export-video]")
            outp = str(ROOT / "long_out.mp4"); await (await dl.value).save_as(outp)
            report["long_export_s"] = round(time.time() - t0, 1)
            def mean_db(path, start, dur):
                r = subprocess.run(["ffmpeg", "-hide_banner", "-ss", str(start), "-t", str(dur), "-i", path, "-vn", "-af", "volumedetect", "-f", "null", "-"], capture_output=True, text=True)
                m = re.search(r"mean_volume: (-?[\d.]+) dB", r.stderr); return float(m.group(1)) if m else None
            win = {"speech60": (60.5, 2.0), "speech600": (600.5, 2.0), "speech1200": (1200.5, 1.8), "music300": (305, 20)}
            report["long_levels"] = {k: {"original": mean_db(long_film, *v), "export": mean_db(outp, *v)} for k, v in win.items()}
            drops = [report["long_levels"][k]["original"] - report["long_levels"][k]["export"] for k in ("speech60", "speech600", "speech1200")]
            report["long_voice_drop_db"] = drops
            report["long_music_change_db"] = report["long_levels"]["music300"]["original"] - report["long_levels"]["music300"]["export"]
            report["long_ok"] = min(drops) >= 8 and abs(report["long_music_change_db"]) <= 4
            report["ok"] = report["ok"] and report["long_ok"]
            await ctx3.close()
        await b.close()
    (ROOT / "ml_online_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    sys.exit(0 if report["ok"] else 1)

asyncio.run(main())
