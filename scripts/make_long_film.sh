#!/usr/bin/env bash
# 21-minute test film (longer than the 20-min in-memory limit): speech at 60 s, 600 s, 1200 s,
# a music chord 300-330 s. Needs ffmpeg + espeak-ng. Usage: make_long_film.sh out.mp4
set -euo pipefail
OUT="$1"; TMP="$(mktemp -d)"
espeak-ng -v en+m3 -w "$TMP/p1.wav" "Hello, this is the first spoken line of the long film test."
espeak-ng -v en+f4 -w "$TMP/p2.wav" "And here is the second line, much later in the film."
espeak-ng -v en+m3 -w "$TMP/p3.wav" "Finally the last line near the end of the movie."
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "testsrc2=size=640x360:rate=25:duration=1260" \
  -i "$TMP/p1.wav" -i "$TMP/p2.wav" -i "$TMP/p3.wav" \
  -f lavfi -i "aevalsrc=exprs='(0.12*sin(2*PI*262*t)+0.1*sin(2*PI*330*t)+0.08*sin(2*PI*392*t))*between(t,300,330)':sample_rate=48000:duration=1260" \
  -filter_complex "[1:a]aresample=48000,adelay=60000|60000[a1];[2:a]aresample=48000,adelay=600000|600000[a2];[3:a]aresample=48000,adelay=1200000|1200000[a3];[4:a][a1][a2][a3]amix=inputs=4:duration=first:normalize=0,pan=stereo|c0=c0|c1=c0[a]" \
  -map 0:v -map "[a]" -c:v libx264 -preset ultrafast -crf 38 -g 250 -pix_fmt yuv420p -c:a aac -b:a 128k "$OUT"
rm -rf "$TMP"
