"""Speech-recognition benchmark in a real browser: 36 distinct lines (tests/bench/make_speech_set.py), each
configuration reports total time and word recall against the known text.
Usage: python tests/bench/bench_asr.py --url=http://127.0.0.1:8811/ --set=/tmp/speech_set --configs=base_pack1,base_par"""
import argparse, asyncio, json, os, re, wave, struct
from playwright.async_api import async_playwright

def recall(truth, text):
    w = lambda s: re.findall(r"[a-z']+", s.lower())
    t, h = w(truth), set(w(text))
    return sum(1 for x in t if x in h) / max(1, len(t))

CONFIGS = {
    "base_single1": dict(model="whisper-base", pack=False, workers=1),
    "base_pack1": dict(model="whisper-base", pack=True, workers=1),
    "base_par": dict(model="whisper-base", pack=True, workers=0),
    "base_single_par": dict(model="whisper-base", pack=False, workers=0),
    "tiny_par": dict(model="whisper-tiny", pack=False, workers=0),
    "tiny_single1": dict(model="whisper-tiny", pack=False, workers=1),
    "tiny_pack1": dict(model="whisper-tiny", pack=True, workers=1),
    "tiny_pack_par": dict(model="whisper-tiny", pack=True, workers=0),
    "small_par": dict(model="whisper-small", pack=True, workers=0),
}

def load_pcm(path):
    with wave.open(path) as w:
        n = w.getnframes(); data = w.readframes(n)
    return [x / 32768 for x in struct.unpack(f"<{n}h", data)]

async def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--url", default="http://127.0.0.1:8811/"); ap.add_argument("--set", default="/tmp/speech_set")
    ap.add_argument("--configs", default="base_pack1,base_par"); ap.add_argument("--out", default="")
    a = ap.parse_args()
    truth = json.load(open(os.path.join(a.set, "truth.json")))
    items = [{"id": f"l{i}", "pcm": load_pcm(os.path.join(a.set, t["file"]))} for i, t in enumerate(truth)]
    report = {}
    async with async_playwright() as p:
        b = await p.chromium.launch(); pg = await b.new_page()
        await pg.goto(a.url + "?lang=en&ui=expert&debug=1"); await pg.wait_for_selector("[data-testid=tab-projects]")
        await pg.evaluate("(items) => { window.__benchItems = items.map(i => ({ id: i.id, pcm: Float32Array.from(i.pcm) })); }", items)
        for name in a.configs.split(","):
            c = CONFIGS[name]
            await pg.evaluate("async (m) => { const ml = await window.__inkbeat.ml(); await ml.downloadModel(ml.MODEL_REGISTRY.find(x => x.id === m)); }", c["model"])
            r = await pg.evaluate("""async (c) => { const ml = await window.__inkbeat.ml(); const e = ml.MODEL_REGISTRY.find(x => x.id === c.model);
                const items = window.__benchItems.map(i => ({ id: i.id, pcm: i.pcm.slice() }));
                const t0 = performance.now(); const r = await ml.recognizeItems(e, items, 'en', { pack: c.pack, workers: c.workers || undefined });
                return { s: +((performance.now() - t0) / 1000).toFixed(1), stats: ml.lastAsrStats, texts: Object.fromEntries(r.items.map(x => [x.id, x.text])) }; }""", c)
            rc = [recall(t["text"], r["texts"].get(f"l{i}", "")) for i, t in enumerate(truth)]
            report[name] = {"s": r["s"], "recall": round(sum(rc) / len(rc), 3), "stats": r["stats"], "worst": sorted(((round(x, 2), r["texts"].get(f"l{i}", "")) for i, x in enumerate(rc)))[:3]}
            print(name, json.dumps(report[name], ensure_ascii=False)[:400], flush=True)
        await b.close()
    if a.out: json.dump(report, open(a.out, "w"), indent=1, ensure_ascii=False)

asyncio.run(main())
