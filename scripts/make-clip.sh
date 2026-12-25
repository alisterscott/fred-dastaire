#!/usr/bin/env bash
# Cuts a short, silent, web-friendly dance clip from a longer film.
#
#   scripts/make-clip.sh <source-video> <start> <duration> <name>
#   scripts/make-clip.sh source-video/second-chorus.mp4 01:02:03.5 12 second-chorus-dance
#
# Writes public/clips/<name>.webm (VP9) and .mp4 (H.264), 640px wide, 24 fps, no audio. Keep clips
# short (under ~20 s): every frame is decoded into memory for smooth scrubbing.
# Then add an entry to public/clips/clips.json with the clip's tempo (count the
# dancer's steps against a metronome, or tune it live with "Clip tempo").
set -euo pipefail
if [ $# -ne 4 ]; then
  sed -n '2,11p' "$0"
  exit 1
fi
src=$1 start=$2 duration=$3 name=$4
cd "$(dirname "$0")/.."
out="public/clips/${name}.webm"
# A keyframe every 12 frames (0.5 s): the app grabs each frame by seeking, and
# every seek decodes forwards from the previous keyframe. Sparse keyframes made
# loading 2-4x slower (too slow for CI and phones) for ~20% smaller files.
GOP=(-g 12 -keyint_min 12)
ffmpeg -y -loglevel error -ss "$start" -t "$duration" -i "$src" \
  -vf "scale=640:-2,fps=24" \
  -c:v libvpx-vp9 -b:v 0 -crf 34 -row-mt 1 "${GOP[@]}" -pix_fmt yuv420p -an \
  "$out"
# H.264 copy for browsers that can't open WebM.
ffmpeg -y -loglevel error -i "$out" -c:v libx264 -crf 23 "${GOP[@]}" -sc_threshold 0 -pix_fmt yuv420p -an -movflags +faststart "${out%.webm}.mp4"
echo "wrote $out and ${out%.webm}.mp4 ($(du -ch "$out" "${out%.webm}.mp4" | tail -1 | cut -f1))"
