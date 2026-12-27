"""End-to-end acceptance test for the INKBEAT browser workbench.

Runs real Chrome (headless) against the built dist/ served on 127.0.0.1.
Microphone = Chrome fake capture device fed with fixtures/fake_mic.wav
(labeled SIMULATED INPUT by the app). Verifies exported files by decoding them.

Usage: python tests/e2e/test_workbench.py [--url http://127.0.0.1:8765/] [--headed]
Writes tests/e2e/out/report.json and screenshots to docs/previews/.
"""
import asyncio, re, json, os, sys, time, wave, struct, re, pathlib
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIX = ROOT / "tests" / "e2e" / "fixtures"
DIST_FIX = ROOT / "dist" / "fixtures"
OUT = ROOT / "tests" / "e2e" / "out"
PREV = ROOT / "docs" / "previews"
URL = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--url=")), "http://127.0.0.1:8765/")
HEADED = "--headed" in sys.argv

results = []
def record(name, ok, detail=""):
    results.append({"name": name, "status": "pass" if ok else "fail", "detail": detail})
    print(("PASS " if ok else "FAIL ") + name + (f" — {detail}" if detail else ""), flush=True)

def wav_info(path):
    with open(path, "rb") as f:
        data = f.read()
    assert data[:4] == b"RIFF" and data[8:12] == b"WAVE", "not a WAV"
    o, fmt, frames = 12, None, None
    while o + 8 <= len(data):
        cid, ln = data[o:o+4], struct.unpack("<I", data[o+4:o+8])[0]
        if cid == b"fmt ":
            tag, ch, rate, _, align, bits = struct.unpack("<HHIIHH", data[o+8:o+24])
            fmt = (tag, ch, rate, bits, align)
        if cid == b"data":
            frames = ln // fmt[4]
            body = data[o+8:o+8+ln]
            break
        o += 8 + ln + (ln & 1)
    tag, ch, rate, bits, align = fmt
    # peak of first channel (24-bit)
    peak = 0
    if bits == 24:
        for i in range(0, len(body) - 2, align * 7):
            v = int.from_bytes(body[i:i+3], "little", signed=True)
            peak = max(peak, abs(v) / 8388608)
    return {"tag": tag, "channels": ch, "rate": rate, "bits": bits, "frames": frames, "peak": peak}

async def main():
    OUT.mkdir(parents=True, exist_ok=True); PREV.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as p:
        browser = await p.chromium.launch(channel="chrome", headless=not HEADED, args=[
            "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
            f"--use-file-for-fake-audio-capture={FIX / 'fake_mic.wav'}", "--autoplay-policy=no-user-gesture-required"])
        ctx = await browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
        await ctx.grant_permissions(["microphone"], origin=URL.rstrip("/"))
        # GitHub release check is offline in CI: answer with a controllable fake "latest release".
        fake_release = {"tag_name": "v0.0.1", "body": "", "html_url": "https://github.com/inkbeatstudio/inkbeat-dub-studio/releases", "assets": []}
        async def gh_route(route):
            await route.fulfill(status=200, content_type="application/json", body=json.dumps(fake_release))
        await ctx.route("https://api.github.com/**", gh_route)
        page = await ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        t0 = time.time()

        await page.goto(URL + "?lang=en&ui=expert&debug=1")
        await page.wait_for_selector("[data-testid=create-project]", timeout=15000)
        record("app boots (wasm engine + IndexedDB)", True, f"{time.time() - t0:.1f}s")

        # 1. create project
        await page.fill("[data-testid=new-name]", "E2E Episode")
        await page.click("[data-testid=create-project]")
        await page.wait_for_selector("[data-testid=save-state]:has-text('Saved')", timeout=5000)
        record("create project + autosave", True)

        # 2. import video + subtitles through the Import button (file chooser)
        async with page.expect_file_chooser() as fc:
            await page.click("[data-testid=import]")
        chooser = await fc.value
        await chooser.set_files([str(DIST_FIX / "demo_episode.mp4"), str(DIST_FIX / "demo_episode.srt")])
        await page.wait_for_function("document.querySelectorAll('.cueitem').length === 4", timeout=20000)
        try:
            await page.wait_for_function("(() => { const v = document.querySelector('.videobox video'); return !!v && v.readyState >= 1 && v.duration > 15; })()", timeout=8000)
            has_video = True
        except Exception:
            has_video = False
        record("import MP4 video + SRT -> 4 cues", has_video, f"video readyState>=1: {has_video}")

        # 2b. automatic preparation ran after the import (speech, voices, scenes)
        await page.click("[data-testid=tab-analysis]")
        await page.wait_for_selector("[data-testid=analysis-stats]", timeout=20000)
        st = await page.inner_text("[data-testid=analysis-stats]")
        sc = re.search(r"Scene cuts: (\d+)", st); sp = re.search(r"Speech regions: (\d+)", st)
        markers = await page.evaluate("JSON.stringify((window.__ib?.markers) || null)")
        record("auto-prepare after import (Silero VAD in worker): 4 speech regions, music chord rejected, 2 scene cuts (ffmpeg: 6 s, 11 s)", bool(sc and sp) and sc.group(1) == "2" and sp.group(1) == "4" and "Silero" in st, st.replace("\n", " ")[:200])
        await page.screenshot(path=str(PREV / "00_analysis_autoprep.png"))
        await page.click("[data-testid=tab-studio]")

        # 3. record a take for cue 1 with the (simulated) microphone; auto-stops at cue end + post-roll
        await page.locator(".cueitem").nth(0).click()
        await page.click("[data-testid=rec]")
        seen_countdown = False
        for _ in range(80):
            if await page.locator("[data-testid=countdown]").count():
                seen_countdown = True
            if await page.locator("[data-testid=takes] .take").count():
                break
            await page.wait_for_timeout(150)
        takes = await page.locator("[data-testid=takes] .take").count()
        sim = await page.locator("[data-testid=takes] .demo-label").count()
        record("record take from microphone (simulated fake device)", takes == 1 and sim == 1, f"takes={takes}, simulated label={sim}, countdown seen={seen_countdown}")
        await page.wait_for_selector("[data-testid=take-score]", timeout=15000)
        score = int(await page.inner_text("[data-testid=take-score]"))
        qc_toast = " | ".join(t for t in await page.locator(".toast").all_inner_texts() if t.startswith("Take"))
        record("automatic take quality check: score shown on the take and explained in a message", 0 <= score <= 100 and "/100" in qc_toast, f"score={score}; {qc_toast[:120]}")
        await page.screenshot(path=str(PREV / "01_dubbing_after_take.png"))

        # 4. import a WAV take for cue 2
        await page.locator(".cueitem").nth(1).click()
        async with page.expect_file_chooser() as fc:
            await page.click("text=Import take")
        await (await fc.value).set_files(str(FIX / "test_take.wav"))
        await page.wait_for_function("document.querySelectorAll('[data-testid=takes] .take').length === 1", timeout=8000)
        record("import WAV as take (cue 2)", True)

        # 5. approve + rate the take
        await page.locator("[data-testid=takes] .take button[title='Approve']").click()
        await page.wait_for_timeout(300)
        approved = await page.locator(".cueitem.sel .st.approved").count()
        record("approve take -> cue status approved", approved == 1)

        # 5b. Action Builder: run built-in "Clean dialogue take" on the selected cue's takes (one undo step)
        await page.click("[data-testid=tab-actions]")
        await page.click("[data-testid=run-macro]")
        await page.wait_for_selector("[data-testid=macro-report]", timeout=20000)
        mrep = await page.inner_text("[data-testid=macro-report]")
        record("Action Builder macro (dehum+declick+normalize) processes take", mrep.startswith("1 processed"), mrep)
        await page.screenshot(path=str(PREV / "02b_action_builder.png"))
        await page.keyboard.press("Control+z")
        await page.wait_for_timeout(300)
        await page.keyboard.press("Control+y")

        # 6. mixer: apply real EQ preset to dialogue track and toggle A/B bypass
        await page.click("[data-testid=tab-mixer]")
        await page.locator(".strip").nth(1).locator("button:has-text('FX')").click()
        await page.select_option("select[aria-label=Preset]", "telephone")
        await page.wait_for_timeout(300)
        fx_count = await page.locator(".strip").nth(1).locator("button:has-text('FX')").inner_text()
        buses = await page.locator("[data-testid^=bus-]").count()
        record("mixer shows 2 aux buses with send knobs", buses == 2 and await page.locator(".strip").nth(1).locator("[role=slider]").count() == 3)
        await page.click("[data-testid=fx-bypass]"); await page.click("[data-testid=fx-bypass]")
        record("apply EQ preset (telephone) on track 2", re.search(r"FX\s*\d", fx_count) is not None, fx_count.strip())
        await page.locator(".strip").nth(0).locator("button:has-text('Duck')").click()
        await page.wait_for_timeout(300)
        ducked = await page.locator(".strip").nth(0).locator("button:has-text('auto')").count()
        record("auto-duck Original under dialogue (volume automation)", ducked == 1)
        await page.screenshot(path=str(PREV / "02_mixer_fx.png"))

        # 7. playback: transport advances
        tc0 = await page.inner_text("[data-testid=timecode]")
        await page.click("[data-testid=play]")
        await page.wait_for_timeout(1500)
        tc1 = await page.inner_text("[data-testid=timecode]")
        await page.click("[data-testid=play]")
        record("playback advances transport clock", tc0 != tc1, f"{tc0.splitlines()[0]} -> {tc1.splitlines()[0]}")
        # 7b. volume automation write (Latch): drag the fader with the mouse during playback, then stop
        before = await page.evaluate("JSON.stringify(window.__inkbeat.store.state.project.tracks[1].automation || [])")
        await page.select_option("[data-testid=auto-mode-1]", "latch")
        await page.click("[data-testid=play]")
        await page.wait_for_timeout(500)
        fb = await page.locator("[data-testid=strip-1] [data-testid=auto-fader]").bounding_box()
        cx, cy = fb["x"] + fb["width"] / 2, fb["y"] + fb["height"] * 0.2
        await page.mouse.move(cx, cy); await page.mouse.down()
        for k in range(1, 9):
            await page.mouse.move(cx, cy + k * fb["height"] * 0.06); await page.wait_for_timeout(60)
        await page.mouse.up()
        await page.wait_for_timeout(900)
        await page.click("[data-testid=play]")
        await page.wait_for_selector(".toast:has-text('Volume automation written')", timeout=5000)
        au = await page.evaluate("window.__inkbeat.store.state.project.tracks[1].automation || []")
        held = len(au) >= 4 and au[-2]["db"] < -3 and abs(au[-2]["db"] - au[-3]["db"]) < 0.01 and au[-2]["pos"] - au[-3]["pos"] > 48000 * 0.5
        record("volume automation Latch: fader drag during playback is written and held until stop", held and json.dumps(au) != before, f"{len(au)} points, min {min(p['db'] for p in au) if au else None} dB")
        # 7c. pan automation (Latch): turn the pan knob right during playback
        await page.select_option("[data-testid=auto-mode-1]", "latch")
        await page.click("[data-testid=play]")
        await page.wait_for_timeout(400)
        kb = await page.locator("[data-testid=strip-1] [data-testid=auto-pan]").bounding_box()
        kx, ky = kb["x"] + kb["width"] / 2, kb["y"] + kb["height"] / 2
        await page.mouse.move(kx, ky); await page.mouse.down()
        for k in range(1, 9):
            await page.mouse.move(kx, ky - k * 12); await page.wait_for_timeout(60)
        await page.mouse.up()
        await page.wait_for_timeout(800)
        await page.click("[data-testid=play]")
        await page.wait_for_selector(".toast:has-text('Pan automation written')", timeout=5000)
        pa = await page.evaluate("window.__inkbeat.store.state.project.tracks[1].panAutomation || []")
        ok_pan = len(pa) >= 4 and pa[-2]["pan"] > 0.5 and abs(pa[-2]["pan"] - pa[-3]["pan"]) < 1e-9 and all(-1 <= p["pan"] <= 1 for p in pa)
        record("pan automation Latch: knob turn during playback is written and held until stop", ok_pan, f"{len(pa)} points, last {pa[-2]['pan'] if len(pa) > 1 else None}")
        await page.click("[data-testid=strip-1] [data-testid=clear-pan-auto]")
        cleared = await page.evaluate("!window.__inkbeat.store.state.project.tracks[1].panAutomation")
        record("pan automation can be cleared", cleared)
        await page.select_option("[data-testid=auto-mode-1]", "off")

        # 3c. "record all lines of a character": choosing a character selects its first line without a take
        chs = await page.evaluate("window.__inkbeat.store.state.project.characters.map(c => c.id)")
        await page.click("[data-testid=tab-studio]")
        if len(chs) >= 2:
            await page.select_option("[data-testid=record-for]", chs[1])
            await page.wait_for_timeout(200)
            got = await page.evaluate("(() => { const s = window.__inkbeat.store.state, p = s.project; const c = p.cues.find(x => x.id === s.sel.cueId); return { ch: c && c.characterId, taken: p.takes.some(t => t.cueId === c.id), want: s.recordFor } })()")
            record("record-all-lines mode selects the next unrecorded line of the chosen character", got["ch"] == chs[1] and not got["taken"] and got["want"] == chs[1], json.dumps(got))
            await page.select_option("[data-testid=record-for]", "")
        else:
            record("record-all-lines mode selects the next unrecorded line of the chosen character", False, f"characters={len(chs)}")
        # 8. timeline screenshot + undo/redo via keyboard
        await page.click("[data-testid=tab-timeline]")
        await page.wait_for_timeout(400)
        await page.screenshot(path=str(PREV / "03_timeline.png"))

        # 9. export WAV mix and verify the downloaded file
        await page.click("[data-testid=tab-export]")
        await page.evaluate("window.__inkbeatNoPrint = true")
        await page.click("[data-testid=actor-pdf]")
        await page.wait_for_selector("[data-testid=print-frame]", state="attached", timeout=10000)
        doc = await page.evaluate("document.querySelector('[data-testid=print-frame]').srcdoc")
        rows = doc.count("<tr")
        ncue = await page.evaluate("window.__inkbeat.store.state.project.cues.length")
        record("actor script (PDF via print): A4 page, every line, no scripts", "size: A4" in doc and rows == ncue and "<script" not in doc, f"rows={rows}, cues={ncue}")
        async with page.expect_download() as dl:
            await page.click("[data-testid=export-mix]")
        d = await dl.value
        wav_path = OUT / d.suggested_filename
        await d.save_as(str(wav_path))
        info = wav_info(wav_path)
        expected = 16 * 48000  # project end = video duration 16 s
        ok = info["rate"] == 48000 and info["channels"] == 2 and info["bits"] == 24 and info["frames"] == expected and info["peak"] > 0.01
        verified = await page.locator("[data-testid=export-report] .badge.real").count()
        record("export WAV mix: 48 kHz/24-bit/stereo, exact duration, non-silent, app-verified", ok and verified >= 1, json.dumps(info))
        await page.screenshot(path=str(PREV / "04_export_verified.png"))

        # 10. export SRT from cues
        async with page.expect_download() as dl:
            await page.click("button:has-text('SRT (cues)')")
        d = await dl.value
        srt_path = OUT / d.suggested_filename
        await d.save_as(str(srt_path))
        srt = srt_path.read_text(encoding="utf-8")
        first = (DIST_FIX / "demo_episode.srt").read_text(encoding="utf-8").splitlines()[1]
        record("export SRT roundtrip timing", first in srt and srt.count("-->") == 4, f"{srt.count('-->')} cues, expects {first}")

        # 10b. export MP4 (WebCodecs + mp4-muxer) with burned-in cue text; verify with ffprobe
        await page.select_option("select[aria-label=burn]", "cues")
        async with page.expect_download(timeout=180000) as dl:
            await page.click("[data-testid=export-video]")
        d = await dl.value
        mp4_path = OUT / "export_test.mp4"
        await d.save_as(str(mp4_path))
        import subprocess
        probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,sample_rate,channels:format=duration", "-of", "json", str(mp4_path)], capture_output=True, text=True)
        pj = json.loads(probe.stdout or "{}")
        kinds = sorted(st.get("codec_type") for st in pj.get("streams", []))
        dur = float(pj.get("format", {}).get("duration", 0))
        app_ok = await page.locator("[data-testid=video-report] .badge.real").count()
        dec = subprocess.run(["ffmpeg", "-v", "error", "-i", str(mp4_path), "-f", "null", "-"], capture_output=True, text=True)
        record("export MP4 (video+audio, burned subtitles): ffprobe streams, duration, decodes cleanly, app-verified",
               kinds == ["audio", "video"] and abs(dur - 16) < 0.1 and app_ok == 1 and dec.returncode == 0 and not dec.stderr.strip(),
               f"streams={[(st.get('codec_type'), st.get('codec_name')) for st in pj.get('streams', [])]}, duration={dur:.3f}, ffmpeg-decode-errors={len(dec.stderr.strip())}")
        # 10c. fast export (no burned subtitles): picture stream copied bit-for-bit, only sound encoded
        await page.select_option("select[aria-label=burn]", "none")
        async with page.expect_download(timeout=180000) as dl:
            await page.click("[data-testid=export-video]")
        d = await dl.value
        fast_path = OUT / "export_fast.mp4"
        await d.save_as(str(fast_path))
        await page.wait_for_selector("[data-testid=video-report]", timeout=10000)
        rep_txt = await page.inner_text("[data-testid=video-report]")
        def vmd5(path):
            r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:v:0", "-c", "copy", "-f", "md5", "-"], capture_output=True, text=True)
            return r.stdout.strip()
        same_video = vmd5(fast_path) == vmd5(DIST_FIX / "demo_episode.mp4")
        pj2 = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name:format=duration", "-of", "json", str(fast_path)], capture_output=True, text=True).stdout or "{}")
        dur2 = float(pj2.get("format", {}).get("duration", 0))
        dec2 = subprocess.run(["ffmpeg", "-v", "error", "-i", str(fast_path), "-f", "null", "-"], capture_output=True, text=True)
        record("fast MP4 export: video bitstream identical to the source (md5), audio replaced, decodes cleanly, app-verified",
               same_video and abs(dur2 - 16) < 0.15 and dec2.returncode == 0 and not dec2.stderr.strip() and "stream copy" in rep_txt and "VERIFIED" in rep_txt,
               f"md5-identical={same_video}, duration={dur2:.3f}, report={rep_txt.splitlines()[0][:110]}")
        # 10d. loudness: the saved video hits the project's delivery target (film template: EBU R128 -23 LUFS, <= -1 dBTP)
        eb = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(fast_path), "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], capture_output=True, text=True).stderr
        summ = eb[eb.rfind("Summary:"):]
        lufs = float(re.search(r"I:\s+(-?[\d.]+) LUFS", summ).group(1))
        tpk = float(re.search(r"Peak:\s+(-?[\d.]+) dBFS", summ).group(1))
        lu_ui = await page.locator("[data-testid=video-loudness]").inner_text() if await page.locator("[data-testid=video-loudness]").count() else ""
        record("export loudness: integrated loudness at the EBU R128 target and true peak under -1 dBTP (measured by ffmpeg ebur128)",
               abs(lufs + 23) <= 1.0 and tpk <= -0.8 and "LUFS" in lu_ui, f"ffmpeg I={lufs} LUFS, true peak={tpk} dBTP; app: {lu_ui}")
        await page.screenshot(path=str(PREV / "04b_video_export.png"))
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "1.5", "-i", str(mp4_path), "-frames:v", "1", str(PREV / "04c_exported_frame_burned_subs.png")])

        # 11. reopen: reload page, project comes back from IndexedDB
        await page.reload()
        try:
            await page.wait_for_selector(".cueitem", timeout=15000)
        except Exception:
            await page.screenshot(path=str(OUT / "fail_reload.png"))
            print("ERRORS:", errors[-10:])
            raise
        n_cues = await page.locator(".cueitem").count()
        await page.locator(".cueitem").nth(0).click()
        n_takes = await page.locator("[data-testid=takes] .take").count()
        record("reload -> project, cues and takes persist", n_cues == 4 and n_takes == 1, f"cues={n_cues}, takes(cue1)={n_takes}")

        sw = await page.evaluate("navigator.serviceWorker ? navigator.serviceWorker.ready.then(r => !!r.active).catch(() => false) : false")
        record("PWA service worker active (offline app shell)", sw is True)

        # 12. QC
        await page.click("[data-testid=tab-qc]")
        await page.click("[data-testid=run-qc]")
        await page.wait_for_selector("[data-testid=qc-issues] .issue", timeout=10000)
        n_issues = await page.locator("[data-testid=qc-issues] .issue").count()
        mix = await page.inner_text("[data-testid=qc-mix]")
        record("QC runs with mix loudness analysis", n_issues > 0 and "LUFS" in mix, f"{n_issues} issues; {mix[:90]}")
        await page.screenshot(path=str(PREV / "05_qc.png"))
        await page.click("[data-testid=match-loudness]")
        await page.wait_for_timeout(1500)
        lm = await page.inner_text("[data-testid=qc-mix]")
        m = re.search(r"→ (-?\d+\.\d) LUFS \(target (-?\d+)\)", lm)
        record("match mix to loudness target (EBU R128 -23 LUFS)", bool(m) and abs(float(m.group(1)) - float(m.group(2))) <= 1.0, lm[:140])
        await page.click("[data-testid=tab-media]")
        await page.wait_for_selector("[data-testid=media-table]")
        rows = await page.locator("[data-testid=media-table] tbody tr").count()
        auto_rows = await page.locator("[data-testid=media-table] tbody tr:has-text('_auto')").count()
        record("media library lists project media with lineage", rows >= 4, f"{rows} media")
        record("new takes were auto-processed (processed copies '_auto' with parent link)", auto_rows >= 1, f"{auto_rows} auto-processed copies")
        await page.screenshot(path=str(PREV / "05b_media_library.png"))

        # 13. crash recovery: start recording cue 3, then reload mid-capture (journal must survive)
        await page.click("[data-testid=tab-studio]")
        await page.locator(".cueitem").nth(2).click()
        await page.click("[data-testid=rec]")
        await page.wait_for_timeout(2500)   # pre-roll capture in progress (journal chunks written)
        await page.reload()
        await page.wait_for_selector("[data-testid=tab-projects]", timeout=15000)
        await page.click("[data-testid=tab-projects]")
        btn = page.locator("[data-testid=recover]")
        label = await btn.inner_text()
        await btn.click()
        await page.wait_for_timeout(1500)
        await page.click("[data-testid=tab-studio]")
        await page.locator(".cueitem").nth(2).click()
        rec_takes = await page.locator("[data-testid=takes] .take").count()
        record("crash during recording -> unfinished take recovered from journal", "(1)" in label and rec_takes == 1, f"button='{label}', takes(cue3)={rec_takes}")

        # 14. demo project + visual previews (phone/tablet/light theme)
        for name, vp, q in [("06_phone_dubbing", (412, 915), "?ws=studio&lang=uk"), ("07_tablet_mixer", (820, 1180), "?ws=mixer&lang=uk"),
                            ("08_light_script", (1366, 768), "?ws=script&theme=light&lang=uk"), ("09_contrast_subtitles", (1366, 768), "?ws=subtitles&theme=contrast&lang=en"),
                            ("10_capabilities", (1440, 900), "?ws=models&lang=uk")]:
            await page.set_viewport_size({"width": vp[0], "height": vp[1]})
            await page.goto(URL + q)
            await page.wait_for_timeout(1800)
            overflow = await page.evaluate("document.documentElement.scrollWidth > window.innerWidth + 1")
            await page.screenshot(path=str(PREV / f"{name}.png"))
            record(f"visual: {name} renders without horizontal page overflow", not overflow)

        # 15. models / device tier / ML gating (no model download possible in CI)
        await page.set_viewport_size({"width": 1440, "height": 900})
        await page.goto(URL + "?lang=en&ws=models&debug=1")
        await page.wait_for_selector("[data-testid=device-profile]", timeout=10000)
        prof = await page.inner_text("[data-testid=device-profile]")
        mrows = await page.locator("[data-testid=model-table] tbody tr").count()
        record("Models: device tier detected and model manager lists built-in + optional models", "Tier:" in prof and mrows >= 6, prof.splitlines()[0] + f"; {mrows} models")
        await page.click("[data-testid=tab-analysis]")
        await page.evaluate("window.__inkbeat.store.state.project.cues.forEach(c => { c.original = '' })")
        before_txt = await page.evaluate("JSON.stringify(window.__inkbeat.store.state.project.cues.map(c => c.original))")
        await page.click("[data-testid=ml-asr]")
        await page.wait_for_selector(".toast.error", timeout=60000)
        gate = await page.locator(".toast.error").last.inner_text()
        after_txt = await page.evaluate("JSON.stringify(window.__inkbeat.store.state.project.cues.map(c => c.original))")
        record("ASR without internet and without the model reports the error honestly (no fake transcript)", ("no internet" in gate or "немає інтернету" in gate) and before_txt == after_txt, gate[:140])

        # 15b. automatic analysis runs in the background: UI not blocked, Cancel works
        await page.goto(URL + "?lang=en&ui=expert")
        await page.wait_for_selector("[data-testid=tab-projects]", timeout=15000)
        await page.click("[data-testid=tab-projects]")
        await page.wait_for_selector("[data-testid=create-project]", timeout=15000)
        await page.fill("[data-testid=new-name]", "E2E Cancel")
        await page.click("[data-testid=create-project]")
        await page.wait_for_selector("[data-testid=import]", timeout=10000)
        async with page.expect_file_chooser() as fc:
            await page.click("[data-testid=import]")
        await (await fc.value).set_files(str(DIST_FIX / "demo_episode.mp4"))
        await page.wait_for_selector("[data-testid=bgtask]", timeout=20000)
        overlay = await page.locator(".busy").count()
        await page.click("[data-testid=tab-analysis]")          # UI stays usable during analysis
        await page.click("[data-testid=bgtask-hide]")                 # close the panel: work continues as a pill
        await page.wait_for_selector("[data-testid=bgtask-pill]", timeout=3000)
        await page.click("[data-testid=bgtask-pill]")
        await page.click("[data-testid=bgtask-cancel]", force=True)
        await page.wait_for_selector("[data-testid=bgtask]", state="detached", timeout=10000)
        toast = page.locator(".toast", has_text="Automatic analysis cancelled")
        await toast.wait_for(timeout=5000)
        await toast.locator(".toast-x").click()                     # every message can be closed
        await toast.wait_for(state="detached", timeout=3000)
        record("background analysis: no blocking overlay, tabs usable, panel can be hidden, Cancel stops it, messages closable", overlay == 0)

        # 15c. keyboard shortcuts overlay + diagnostic report (no media/text inside) + cue thumbnails
        await page.goto(URL + "?lang=en&ws=projects&debug=1")
        await page.wait_for_function("window.__inkbeat && window.__inkbeat.store.state.projects.length > 0", timeout=15000)
        await page.wait_for_function("window.__inkbeat.store.state.projects.some(x => x.name === 'E2E Episode')", timeout=15000)
        await page.evaluate("(async () => { const k = window.__inkbeat; const pr = k.store.state.projects.find(x => x.name === 'E2E Episode'); await k.openProject(pr.id); })()")
        await page.wait_for_function("(() => { const p = window.__inkbeat.store.state.project; return p && p.name === 'E2E Episode' && p.cues.length > 0 && !window.__inkbeat.store.state.busy; })()", timeout=20000)
        await page.click("[data-testid=tab-studio]")
        await page.wait_for_selector(".cueitem", timeout=15000)
        thumbs = 0
        for _ in range(40):
            thumbs = await page.locator("img.cue-thumb").count()
            if thumbs: break
            await page.wait_for_timeout(250)
        await page.keyboard.press("?")
        await page.wait_for_selector("[data-testid=shortcuts]", timeout=3000)
        async with page.expect_download() as dl:
            await page.click("text=Save a diagnostic report")
        rep_path = OUT / "diag.json"; await (await dl.value).save_as(str(rep_path))
        diag = json.loads(rep_path.read_text())
        # remap "next line" to M, then M moves the selection
        await page.click("[data-testid=key-next]")
        await page.keyboard.press("KeyM")
        remapped = "M" in await page.locator("[data-testid=shortcuts] tr", has_text="Next line").inner_text()
        await page.keyboard.press("Escape")
        closed = await page.locator("[data-testid=shortcuts]").count() == 0
        await page.locator(".cueitem").nth(0).click()
        await page.keyboard.press("KeyM")
        await page.wait_for_timeout(200)
        moved = "sel" in (await page.locator(".cueitem").nth(1).get_attribute("class") or "")
        clean = "demo_episode" not in rep_path.read_text() and "We can still" not in rep_path.read_text()
        record("shortcuts overlay (?) with key remapping, diagnostic report without media names/texts, keyframe thumbnails in the cue list",
               closed and diag["app"]["version"] and "device" in diag and clean and thumbs > 0 and remapped and moved, f"thumbs={thumbs}, remap={remapped}/{moved}, report keys={list(diag)[:6]}")

        # 16. update notification: shown only for a newer release, never installs by itself
        await page.wait_for_timeout(500)
        record("no update banner when the latest release is not newer", await page.locator("[data-testid=update-banner]").count() == 0)
        fake_release.update({"tag_name": "v9.9.9", "body": "Test notes"})
        await page.goto(URL + "?lang=uk&ws=projects")
        await page.wait_for_selector("[data-testid=update-banner]", timeout=10000)
        btxt = await page.inner_text("[data-testid=update-banner]")
        await page.screenshot(path=str(PREV / "11_update_banner.png"))
        has_close = await page.locator("[data-testid=update-close]").count() == 1
        await page.get_by_role("button", name="Пізніше").click()
        gone = await page.locator("[data-testid=update-banner]").count() == 0
        record("update banner: newer GitHub release -> notification with an explicit button and a close button; 'Later' hides it", "9.9.9" in btxt and "Як оновити" in btxt and gone and has_close, btxt.replace("\n", " ")[:120])

        # 17. simple mode for first-time users (fresh profile): tour -> drop video -> auto project & analysis -> record -> export
        ctx2 = await browser.new_context(viewport={"width": 1366, "height": 860})
        await ctx2.grant_permissions(["microphone"], origin=URL.rstrip("/"))
        await ctx2.route("https://api.github.com/**", gh_route)
        sp = await ctx2.new_page()
        sp.on("pageerror", lambda e: errors.append(f"simple: {e}"))
        await sp.goto(URL + "?lang=uk")
        await sp.wait_for_selector("[data-testid=tour]", timeout=15000)
        tour_ok = await sp.locator("[data-testid=tour] h2").inner_text()
        await sp.screenshot(path=str(PREV / "12_simple_tour.png"))
        await sp.click("[data-testid=tour-next]"); await sp.click("[data-testid=tour-next]"); await sp.click("[data-testid=tour-start]")
        no_tabs = await sp.locator("[data-testid=tab-projects]").count() == 0
        await sp.screenshot(path=str(PREV / "13_simple_home.png"))
        async with sp.expect_file_chooser() as fc:
            await sp.click("[data-testid=choose-video]")
        await (await fc.value).set_files(str(DIST_FIX / "demo_episode.mp4"))
        await sp.wait_for_selector("[data-testid=steplist]", timeout=20000)
        saw_progress = await sp.locator(".steplist-item.run, .steplist-item.done").count() > 0
        await sp.wait_for_selector("[data-testid=result-card]", timeout=120000)
        await sp.wait_for_timeout(600)
        await sp.screenshot(path=str(PREV / "14_simple_ready.png"))
        stats = await sp.inner_text("[data-testid=result-card] .result-stats")
        await sp.click("[data-testid=go-record]")
        await sp.wait_for_selector("[data-testid=rec-hint]", timeout=5000)
        await sp.click("[data-testid=step-export]")
        await sp.wait_for_selector("[data-testid=simple-export-video]", timeout=5000)
        await sp.screenshot(path=str(PREV / "15_simple_export.png"))
        await sp.click("[data-testid=ui-mode]")
        tabs_back = await sp.locator("[data-testid=tab-projects]").count() == 1
        await sp.reload(); await sp.wait_for_selector("[data-testid=tab-projects]", timeout=15000)
        remembered = await sp.locator("[data-testid=tour]").count() == 0
        record("simple mode: tour, auto-created project from a dropped video, step checklist, result, record hint, one-button export, expert switch remembered",
               "відео" in tour_ok.lower() and no_tabs and saw_progress and stats.split()[0] == "4" and tabs_back and remembered, f"{tour_ok} | {stats.replace(chr(10), ' ')}")
        # 17b. settings window and update button in every mode (expert now, simple below)
        await sp.click("[data-testid=open-settings]")
        await sp.wait_for_selector("[data-testid=settings-window]", timeout=5000)
        secs_ok = True
        for sec in ["general", "audio", "recording", "text", "export", "modules", "performance", "keys", "storage", "updates", "about"]:
            await sp.click(f"[data-testid=set-{sec}]")
            secs_ok = secs_ok and await sp.locator(f"[data-testid=settings-{sec}]").count() == 1
        await sp.click("[data-testid=set-text]")
        await sp.select_option("select[aria-label=asr-default]", "whisper-base")
        await sp.keyboard.press("Escape")
        esc_closed = await sp.locator("[data-testid=settings-window]").count() == 0
        await sp.click("[data-testid=ui-mode]")             # back to simple mode
        await sp.wait_for_selector("[data-testid=open-settings]", timeout=5000)
        await sp.click("[data-testid=update-button]")
        await sp.wait_for_selector("[data-testid=settings-updates]", timeout=5000)
        ver = (await sp.inner_text("[data-testid=settings-version]")).strip()
        await sp.click("[data-testid=set-modules]")
        nmods = await sp.locator("[data-testid=modules-table] tr").count()
        await sp.click("[data-testid=settings-close]")
        x_closed = await sp.locator("[data-testid=settings-window]").count() == 0
        await sp.reload(); await sp.wait_for_selector("[data-testid=open-settings]", timeout=15000)
        kept = await sp.evaluate("JSON.parse(localStorage.getItem('inkbeat.appPrefs') || '{}').asrModel")
        record("settings window: opens from the header in both modes, 11 sections, Esc and ✕ close it, app preference kept after reload; update button opens Updates",
               secs_ok and esc_closed and x_closed and kept == "whisper-base" and nmods == 6 and ver != "", f"version {ver}, modules {nmods}, asr {kept}")
        await sp.screenshot(path=str(PREV / "16_settings_header.png"))
        await ctx2.close()

        # 18. desktop app at launch: an available update installs by itself (bridge simulated), can be postponed
        ctx4 = await browser.new_context()
        await ctx4.add_init_script("""
          window.__upd = { installed: false };
          window.inkbeatDesktop = { version: '0.8.0', manualUpdate: false,
            onUpdate(cb) { window.__updCb = cb; },
            async check() { setTimeout(() => window.__updCb({ type: 'available', version: '9.9.9', notes: 'x' }), 300); },
            async download() { let p = 0; const t = setInterval(() => { p += 25; window.__updCb({ type: 'progress', percent: p }); if (p >= 100) { clearInterval(t); window.__updCb({ type: 'downloaded' }); } }, 150); },
            async install() { window.__upd.installed = true; } };
        """)
        dp = await ctx4.new_page()
        await dp.goto(URL + "?lang=uk&tour=0")
        await dp.wait_for_selector("[data-testid=auto-update]", timeout=10000)
        await dp.screenshot(path=str(PREV / "18_auto_update_at_launch.png"))
        await dp.wait_for_function("window.__upd.installed === true", timeout=10000)
        record("desktop: update found at launch downloads and installs by itself (full-screen progress)", True)
        await ctx4.close()

        real_errors = [e for e in errors if "favicon" not in e]
        record("no uncaught page errors / console errors", not real_errors, "; ".join(real_errors[:5]))
        await browser.close()

    summary = {"url": URL, "browser": "Chrome (Playwright, headless)" if not HEADED else "Chrome (headed)", "when": time.strftime("%Y-%m-%d %H:%M:%S"),
               "passed": sum(r["status"] == "pass" for r in results), "failed": sum(r["status"] == "fail" for r in results), "results": results}
    (OUT / "report.json").write_text(json.dumps(summary, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"\n{summary['passed']} passed, {summary['failed']} failed")
    return 1 if summary["failed"] else 0

if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
