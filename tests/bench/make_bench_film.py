import json, os, random, subprocess, sys, tempfile, wave

OUT = sys.argv[1]
MINUTES = float(sys.argv[2]) if len(sys.argv) > 2 else 30
random.seed(7)
SUBJ = ["The captain", "My sister", "Our neighbour", "The old doctor", "Your friend", "The young pilot", "His teacher", "The driver", "That woman", "The boy"]
VERB = ["found", "lost", "painted", "opened", "carried", "repaired", "forgot", "brought", "watched", "sold"]
OBJ = ["a blue door", "the heavy box", "an empty bottle", "the red car", "a small window", "the long letter", "a green coat", "the broken clock", "an old map", "the silver key"]
TAIL = ["yesterday", "at night", "near the river", "after lunch", "in the morning", "before the storm", "last summer", "behind the house", "on Monday", "without a word"]

tmp = tempfile.mkdtemp()
total = MINUTES * 60
t = 4.0
lines, filters, inputs = [], [], []
i = 0
while t < total - 6:
    text = f"{random.choice(SUBJ)} {random.choice(VERB)} {random.choice(OBJ)} {random.choice(TAIL)}."
    voice = "en+m3" if i % 2 == 0 else "en+f4"
    w = os.path.join(tmp, f"l{i}.wav")
    subprocess.run(["espeak-ng", "-v", voice, "-s", "165", "-w", w, text], check=True)
    with wave.open(w) as f: dur = f.getnframes() / f.getframerate()
    lines.append({"start": round(t, 3), "end": round(t + dur, 3), "text": text, "voice": voice})
    t += dur + random.uniform(0.8, 3.2)
    if random.random() < 0.08: t += random.uniform(4, 12)
    i += 1

lst = os.path.join(tmp, "speech.txt")
cur = 0.0
sil = os.path.join(tmp, "sil.wav")
subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono", "-t", "0.01", sil], check=True)
parts = []
for k, ln in enumerate(lines):
    gap = ln["start"] - cur
    g = os.path.join(tmp, f"g{k}.wav")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono", "-t", f"{gap:.3f}", g], check=True)
    parts += [g, os.path.join(tmp, f"l{k}.wav")]
    cur = ln["end"]
with open(lst, "w") as f:
    for p in parts: f.write(f"file '{p}'\n")
speech = os.path.join(tmp, "speech.wav")
subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-ar", "48000", "-ac", "1", speech], check=True)

music = "aevalsrc=exprs='0.05*sin(2*PI*(196+30*floor(t/8))*t)+0.03*sin(2*PI*(294+20*floor(t/5))*t)':sample_rate=48000:duration=%d" % total
subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", f"testsrc2=size=640x360:rate=25:duration={int(total)}",
                "-i", speech, "-f", "lavfi", "-i", music,
                "-filter_complex", "[0:v]hue=h='floor(t/41)*67'[v];[1:a]apad,atrim=0:%d[s];[s][2:a]amix=inputs=2:duration=first:normalize=0,pan=stereo|c0=c0|c1=c0[a]" % int(total),
                "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "38", "-g", "250", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "128k", OUT], check=True)
speech_sec = sum(l["end"] - l["start"] for l in lines)
json.dump({"minutes": MINUTES, "lines": lines, "speech_sec": round(speech_sec, 1)}, open(OUT + ".json", "w"), indent=1)
print(json.dumps({"out": OUT, "lines": len(lines), "speech_min": round(speech_sec / 60, 1)}))
