#!/usr/bin/env bash
# Generates the placeholder "metronome" clip: a ball that bounces and hits the
# floor on every beat at 120 BPM. Handy for checking sync by eye and used by the
# e2e tests. Needs ffmpeg.
set -euo pipefail
cd "$(dirname "$0")/.."
ffmpeg -y -loglevel error \
  -f lavfi -i "color=c=0x1a1816:s=480x360:r=24:d=8" \
  -f lavfi -i "color=c=white:s=60x60:r=24:d=8,format=rgba,geq=r=236:g=200:b=110:a='if(lte(hypot(X-29.5,Y-29.5),29),255,0)'" \
  -filter_complex "[0]drawbox=x=0:y=300:w=iw:h=4:color=0x8a8070:t=fill[bg];\
[bg][1]overlay=x=210:y='240-190*abs(sin(2*PI*t))':shortest=1" \
  -c:v libvpx-vp9 -b:v 0 -crf 40 -g 12 -keyint_min 12 -pix_fmt yuv420p -an \
  public/clips/metronome.webm
# H.264 copy: listed first in clips.json, as it decodes fastest (especially in Safari).
ffmpeg -y -loglevel error -i public/clips/metronome.webm \
  -c:v libx264 -g 12 -keyint_min 12 -sc_threshold 0 -pix_fmt yuv420p -an -movflags +faststart public/clips/metronome.mp4
echo "wrote public/clips/metronome.webm and .mp4"
