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
# Dialogue: espeak-ng synthetic voices (Aki = en+m3, Mei = en+f4 high pitch) placed at
# the cue starts; low room-tone noise; a short music chord at 13.6 s (not speech).
# The SRT end times are taken from the real phrase durations.
command -v espeak-ng >/dev/null || { echo "espeak-ng required to regenerate the demo dialogue"; exit 1; }
TMP=$(mktemp -d)
LINES=("1.0|Aki|en+m3|50|We can still change everything." "4.0|Mei|en+f4|85|Wait, I am coming with you." "7.0|Aki|en+m3|50|Now everything depends on us." "11.0|Mei|en+f4|85|Then let us begin.")
INPUTS=(); FILTER=""; SRT=""; i=0
for L in "${LINES[@]}"; do
  IFS='|' read -r ST WHO VOICE PITCH TEXT <<< "$L"
  espeak-ng -v "$VOICE" -p "$PITCH" -s 155 -w "$TMP/l$i.wav" "$TEXT"
  ffmpeg -v error -y -i "$TMP/l$i.wav" -af "silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,aresample=48000" "$TMP/t$i.wav"
  DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$TMP/t$i.wav")
  END=$(python3 -c "print(f'{$ST+$DUR:.3f}')")
  fmt() { python3 -c "t=$1; h=int(t//3600); m=int(t%3600//60); s=t%60; print(f'{h:02d}:{m:02d}:{int(s):02d},{int(round((s-int(s))*1000)):03d}')"; }
  SRT+="$((i+1))"$'\n'"$(fmt $ST) --> $(fmt $END)"$'\n'"$WHO: $TEXT"$'\n\n'
  INPUTS+=(-i "$TMP/t$i.wav"); MS=$(python3 -c "print(int($ST*1000))")
  FILTER+="[$((i+1)):a]adelay=${MS}|${MS},apad=whole_dur=16[d$i];"
  i=$((i+1))
done
printf "%s" "$SRT" > "$OUT/demo_episode.srt"
ffmpeg -v error -y -f lavfi -i "anoisesrc=color=pink:amplitude=0.004:sample_rate=48000:duration=16" "${INPUTS[@]}" \
  -f lavfi -i "aevalsrc=exprs='(0.12*sin(2*PI*262*t)+0.1*sin(2*PI*330*t)+0.08*sin(2*PI*392*t))*between(t,13.6,15.4)':sample_rate=48000:duration=16" \
  -filter_complex "${FILTER}[0:a][d0][d1][d2][d3][5:a]amix=inputs=6:normalize=0,pan=stereo|c0=c0|c1=c0[a]" -map "[a]" -c:a pcm_s16le "$TMP/dialogue.wav"
FONT=$(fc-match -f '%{file}' 'DejaVu Sans Mono' 2>/dev/null || true)
DT=""
if [ -n "$FONT" ]; then DT=",drawtext=fontfile=$FONT:timecode='00\:00\:00\:00':rate=25:fontsize=36:fontcolor=white:box=1:boxcolor=black@0.6:x=20:y=20,drawtext=fontfile=$FONT:text='INKBEAT DEMO - generated test media':fontsize=18:fontcolor=white:x=20:y=h-40"; fi
# three visually different shots -> real scene cuts at 6 s and 11 s
ffmpeg -hide_banner -loglevel error -y \
  -f lavfi -i "testsrc2=size=640x360:rate=25:duration=6" \
  -f lavfi -i "smptehdbars=size=640x360:rate=25:duration=5" \
  -f lavfi -i "testsrc=size=640x360:rate=25:duration=5" \
  -i "$TMP/dialogue.wav" \
  -filter_complex "[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p${DT}[v]" -map "[v]" -map 3:a \
  -c:v libx264 -preset veryfast -crf 30 -pix_fmt yuv420p -g 25 -c:a aac -b:a 128k -movflags +faststart -shortest "$OUT/demo_episode.mp4"
rm -rf "$TMP"
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "aevalsrc=exprs='0.002*(random(0)-0.5)+0.25*sin(2*PI*180*t)*(0.6+0.4*sin(2*PI*3*t))*between(t,0.5,2.6)':sample_rate=48000:duration=3" -c:a pcm_s24le "$TEST/test_take.wav"
ffmpeg -hide_banner -loglevel error -y -f lavfi -i "aevalsrc=exprs='0.003*(random(0)-0.5)+0.2*sin(2*PI*200*t)*(0.5+0.5*sin(2*PI*2*t))':sample_rate=48000:duration=30" -c:a pcm_s16le "$TEST/fake_mic.wav"
ls -la "$OUT"
