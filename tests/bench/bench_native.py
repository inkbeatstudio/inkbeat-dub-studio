"""Benchmark of the native whisper.cpp server on the 36-line speech set: per-line requests vs packed windows
(the same packing and text assignment as the app), N servers in parallel.
Usage: python bench_native.py --server=PATH/whisper-server --model=ggml-base-q5_1.bin --set=/tmp/speech_set --servers=2 --threads=1"""
import argparse, concurrent.futures as cf, io, json, os, re, socket, struct, subprocess, time, urllib.request, wave, uuid

def recall(truth, text):
    w = lambda s: re.findall(r"[a-z']+", s.lower())
    t, h = w(truth), set(w(text))
    return sum(1 for x in t if x in h) / max(1, len(t))

def read(path):
    with wave.open(path) as w: return list(struct.unpack(f"<{w.getnframes()}h", w.readframes(w.getnframes())))

def wav_bytes(samples):
    b = io.BytesIO()
    with wave.open(b, "wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(struct.pack(f"<{len(samples)}h", *samples))
    return b.getvalue()

def post(port, samples, lang="en"):
    bd = uuid.uuid4().hex; parts = []
    for k, v in [("response_format", "verbose_json"), ("temperature", "0.0"), ("language", lang)]:
        parts.append(f"--{bd}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode())
    parts.append(f"--{bd}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.wav\"\r\nContent-Type: audio/wav\r\n\r\n".encode() + wav_bytes(samples) + b"\r\n")
    parts.append(f"--{bd}--\r\n".encode())
    req = urllib.request.Request(f"http://127.0.0.1:{port}/inference", data=b"".join(parts), headers={"Content-Type": f"multipart/form-data; boundary={bd}"})
    return json.loads(urllib.request.urlopen(req, timeout=600).read())

def pack(lines, max_s=28, gap_s=0.5):
    wins, cur, gap = [], None, int(gap_s * 16000)
    for i, x in enumerate(lines):
        if cur is None or cur["n"] + gap + len(x) + gap > max_s * 16000: cur = {"items": [], "n": 0}; wins.append(cur)
        st = cur["n"] + gap; cur["items"].append((i, st / 16000, (st + len(x)) / 16000)); cur["n"] = st + len(x)
    for w in wins: w["n"] += gap
    return wins

def assign_words(win, segs):
    out = {}
    for s in segs:
        for w in s.get("words", []):
            t = w.get("t_dtw", -1) / 100 if w.get("t_dtw", -1) >= 0 else (w["start"] + w["end"]) / 2
            best = min(win["items"], key=lambda it: 0 if it[1] - 0.3 <= t <= it[2] + 0.3 else min(abs(t - it[1]), abs(t - it[2])))
            out[best[0]] = out.get(best[0], "") + w["word"]
    return {k: v.strip() for k, v in out.items()}

def assign(win, segs):
    out = {}
    for s in segs:
        a, b = s["start"], s["end"]
        ov = sorted(((max(0, min(b, e + 0.35) - max(a, st - 0.35)), i) for i, st, e in win["items"]), reverse=True)
        if ov and ov[0][0] > 0: out[ov[0][1]] = (out.get(ov[0][1], "") + " " + s["text"].strip()).strip()
    return out

def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--server"); ap.add_argument("--model"); ap.add_argument("--set", default="/tmp/speech_set")
    ap.add_argument("--servers", type=int, default=1); ap.add_argument("--threads", type=int, default=2); ap.add_argument("--modes", default="single,pack"); ap.add_argument("--extra", default="")
    a = ap.parse_args()
    truth = json.load(open(os.path.join(a.set, "truth.json")))
    lines = [read(os.path.join(a.set, t["file"])) for t in truth]
    procs, ports = [], []
    t0 = time.time()
    for _ in range(a.servers):
        p = free_port(); ports.append(p)
        procs.append(subprocess.Popen([a.server, "-m", a.model, "--host", "127.0.0.1", "--port", str(p), "-t", str(a.threads)] + a.extra.split(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
    for p in ports:
        while True:
            try: urllib.request.urlopen(f"http://127.0.0.1:{p}/health", timeout=1); break
            except Exception: time.sleep(0.2)
    load = time.time() - t0
    res = {"model": os.path.basename(a.model), "servers": a.servers, "threads": a.threads, "load_s": round(load, 1)}
    try:
        for mode in a.modes.split(","):
            texts = {}
            t1 = time.time()
            if mode == "single":
                jobs = list(enumerate(lines))
                with cf.ThreadPoolExecutor(a.servers) as ex:
                    for i, r in zip([j[0] for j in jobs], ex.map(lambda j: post(ports[j[0] % a.servers], j[1]), jobs)): texts[i] = r.get("text", "").strip()
            else:
                wins = pack(lines)
                def run(k):
                    w = wins[k]; samples = [0] * w["n"]
                    for i, st, e in w["items"]: s = int(st * 16000); samples[s:s + len(lines[i])] = lines[i]
                    segs = post(ports[k % a.servers], samples).get("segments", [])
                    return assign_words(w, segs) if mode == "words" else assign(w, segs)
                with cf.ThreadPoolExecutor(a.servers) as ex:
                    for got in ex.map(run, range(len(wins))): texts.update(got)
            rc = [recall(t["text"], texts.get(i, "")) for i, t in enumerate(truth)]
            res[mode] = {"s": round(time.time() - t1, 1), "recall": round(sum(rc) / len(rc), 3), "worst": sorted((round(x, 2), texts.get(i, "")) for i, x in enumerate(rc))[:2]}
    finally:
        for p in procs: p.terminate()
    print(json.dumps(res, ensure_ascii=False))

main()
