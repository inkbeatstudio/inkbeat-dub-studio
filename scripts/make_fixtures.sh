#!/usr/bin/env bash
# Generate legal demo/test media (no third-party content):
#  - demo_episode.mp4: 16 s 640x360 25 fps test pattern with burned timecode,
#    stereo 48 kHz audio = low ambience noise + amplitude-modulated tone bursts
#    at the subtitle times ("dialogue-like", NOT speech).
#  - demo_episode.srt: 4 lines with speaker prefixes.
#  - test_take.wav: 3 s mono 48 kHz tone burst used as an imported take in E2E.
#  - fake_mic.wav: 30 s 48 kHz mono test signal for Chrome's fake capture device.
set -euo pipefail
OUT="${1:-$(cd "$(dirname "$0")/.." && pwd)/web/public/fixtures}"
mkdir -p "$OUT"
TEST="$(cd "$(dirname "$0")/.." && pwd)/tests/e2e/fixtures"; mkdir -p "$TEST"
FONT=$(fc-match -f '%{file}' 'DejaVu Sans Mono' 2>/dev/null || true)
# bursts: 1.0-3.2 (Aki), 4.0-5.8 (Mei), 7.0-9.5 (Aki), 11.0-12.6 (Mei)
EXPR="0.01*(random(0)-0.5)+0.3*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*4*t))*(between(t,1,3.2)+between(t,7,9.5))+0.3*sin(2*PI*330*t)*(0.6+0.4*sin(2*PI*5*t))*(between(t,4,5.8)+between(t,11,12.6))"
DT=""
if [ -n "$FONT" ]; then DT=",drawtext=fontfile=$FONT:timecode='00\:00\:00\:00':rate=25:fontsize=36:fontcolor=white:box=1:boxcolor=black@0.6:x=20:y=20,drawtext=fontfile=$FONT:text='INKBEAT DEMO - generated test media':fontsize=18:fontcolor=white:x=20:y=h-40"; fi
# three visually different shots -> real scene cuts at 6 s and 11 s
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=size=640x360:rate=25:duration=6" \
  -f lavfi -i "smptehdbars=size=640x360:rate=25:duration=5" \
  -f lavfi -i "testsrc=size=640x360:rate=25:duration=5" \
  -f lavfi -i "aevalsrc=exprs='$EXPR|$EXPR':sample_rate=48000:duration=16" \
  -filter_complex "[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p${DT}[v]" -map "[v]" -map 3:a \
  -c:v libx264 -preset veryfast -crf 30 -pix_fmt yuv420p -g 25 -c:a aac -b:a 96k -movflags +faststart -shortest "$OUT/demo_episode.mp4"
cat > "$OUT/demo_episode.srt" <<'SRT'
1
00:00:01,000 --> 00:00:03,200
Aki: We can still change everything.

2
00:00:04,000 --> 00:00:05,800
Mei: Wait, I am coming with you.

3
00:00:07,000 --> 00:00:09,500
Aki: Now everything depends on us.

4
00:00:11,000 --> 00:00:12,600
Mei: Then let us begin.
SRT
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "aevalsrc=exprs='0.002*(random(0)-0.5)+0.25*sin(2*PI*180*t)*(0.6+0.4*sin(2*PI*3*t))*between(t,0.5,2.6)':sample_rate=48000:duration=3" -c:a pcm_s24le "$TEST/test_take.wav"
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "aevalsrc=exprs='0.003*(random(0)-0.5)+0.2*sin(2*PI*200*t)*(0.5+0.5*sin(2*PI*2*t))':sample_rate=48000:duration=30" -c:a pcm_s16le "$TEST/fake_mic.wav"
ls -la "$OUT"
