import argparse, asyncio, json, os, re, sys, time
from playwright.async_api import async_playwright

def words(s): return re.findall(r"[a-z']+", s.lower())

def score(film_json, texts):
    truth = json.load(open(film_json))["lines"]
    hit = tot = 0
    for ln in truth:
        got = " ".join(t for s, e, t in texts if s < ln["end"] + 0.5 and e > ln["start"] - 0.5)
        w = words(ln["text"]); g = set(words(got))
        tot += len(w); hit += sum(1 for x in w if x in g)
    return round(hit / max(1, tot), 3)

async def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--url", default="http://127.0.0.1:8799/"); ap.add_argument("--film", required=True); ap.add_argument("--no-export", action="store_true"); ap.add_argument("--serve-dir", default="")
    a = ap.parse_args()
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--autoplay-policy=no-user-gesture-required"])
        ctx = await b.new_context()
        if a.serve_dir:
            import shutil; shutil.copy(a.film, os.path.join(a.serve_dir, "__bench_film.mp4"))
        else:
            film = open(a.film, "rb").read()
            await ctx.route("**/__bench_film.mp4", lambda r: r.fulfill(status=200, body=film, headers={"content-type": "video/mp4"}))
        pg = await ctx.new_page()
        pg.on("console", lambda m: print("console:", m.text[:200]) if m.type == "error" else None)
        pg.on("crash", lambda: print("PAGE CRASHED"))
        if os.environ.get("BENCH_CORES"): await ctx.add_init_script(f"Object.defineProperty(navigator, 'hardwareConcurrency', {{ get: () => {os.environ['BENCH_CORES']} }})")
        await pg.goto(a.url + "?lang=en&tour=0&selftest=1&autojobs=1&debug=1")
        await pg.wait_for_function("!!window.__inkbeatPipelineBench", timeout=30000)
        t0 = time.time()
        task = asyncio.create_task(pg.evaluate("(x) => window.__inkbeatPipelineBench('__bench_film.mp4', x)", not a.no_export))
        while not task.done():
            await asyncio.sleep(15)
            if task.done(): break
            try:
                st = await asyncio.wait_for(pg.evaluate("() => { const s = window.__inkbeat.store.state; return [s.bgTask || '', s.steps.map(x => x.id[0] + x.state[0]).join('')]; }"), 5)
                print(f"progress {int(time.time() - t0)}s: {st}", file=sys.stderr, flush=True)
            except Exception as e:
                print(f"progress {int(time.time() - t0)}s: {str(e)[:80]}", file=sys.stderr, flush=True)
        r = await task
        r["recall"] = score(a.film + ".json", r.pop("texts"))
        r["wall_s"] = round(time.time() - t0, 1)
        print(json.dumps(r))
        await b.close()
asyncio.run(main())
