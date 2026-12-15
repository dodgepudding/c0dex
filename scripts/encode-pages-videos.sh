#!/usr/bin/env bash
# Build the three small, seekable MP4s used by the static site.
# Run with --check to validate an existing site without the production masters.
set -euo pipefail
cd "$(dirname "$0")/.."
masters="c0dex-film/晨光·自由速度版"
dest="docs/media"

check_movie() {
  local file=$1 seconds=$2
  python3 - "$file" "$seconds" <<'PY'
import json, pathlib, subprocess, sys
path, seconds = pathlib.Path(sys.argv[1]), int(sys.argv[2])
info = json.loads(subprocess.check_output([
    'ffprobe', '-v', 'error', '-of', 'json', '-show_streams', '-show_format', str(path)
]))
v, a = info['streams'][:2]
assert (v['codec_name'], v['width'], v['height'], v['pix_fmt']) == ('h264',1280,720,'yuv420p')
assert v['avg_frame_rate'] == '30/1' and int(v['nb_frames']) == 30 * seconds
assert (a['codec_name'], a['channels'], a['sample_rate']) == ('aac',2,'48000')
assert all(abs(float(t['duration']) - seconds) < .01 for t in (v,a,info['format']))
size = path.stat().st_size / 1048576
assert size < 85, f'{path} exceeds the 85 MiB target'
with path.open('rb') as f:
    header = f.read(1048576)
assert 0 < header.find(b'moov') < header.find(b'mdat'), f'faststart missing from {path}'
print(f'{path}  |  {size:.2f} MiB  |  {seconds} s  |  {v["nb_frames"]} frames  |  faststart')
PY
  ffmpeg -nostdin -v error -xerror -threads 4 -i "$file" -map 0:v:0 -map 0:a:0 -f null -
}

if [[ ${1:-} == --check ]]; then
  check_movie "$dest/promo.mp4" 136
  check_movie "$dest/tutorial.mp4" 279
  check_movie "$dest/concert.mp4" 77
  exit 0
fi

stage=$(mktemp -d "${TMPDIR:-/tmp}/c0dex-pages-media.XXXXXX")
# Only stage files created by this invocation are removed on exit.
trap 'rm -f "$stage/promo.mp4" "$stage/tutorial.mp4" "$stage/concert.mp4"; rmdir "$stage"' EXIT

encode() {
  local src="$masters/$1" slug=$2 seconds=$3 rate=$4 title=$5 preset=${6:-fast}
  # Source audio is already 48 kHz stereo AAC-LC. Copy it and preserve MP4 chapters.
  ffmpeg -nostdin -hide_banner -loglevel warning -xerror -threads 3 -i "$src" \
    -map 0:v:0 -map 0:a:0 -map_chapters 0 -map_metadata 0 \
    -vf "scale=1280:720:flags=lanczos+accurate_rnd,setsar=1" \
    -c:v libx264 -threads 6 -preset "$preset" -crf 19 -maxrate "${rate}k" -bufsize "$((rate*2))k" \
    -profile:v high -level:v 3.1 -pix_fmt yuv420p -g 60 -fps_mode passthrough \
    -colorspace bt709 -color_primaries bt709 -color_trc bt709 \
    -c:a copy -movflags +faststart -metadata title="$title" "$stage/$slug.mp4"
  check_movie "$stage/$slug.mp4" "$seconds"
}

encode '01-C0dex-宣传片.mp4' promo 136 3000 'C0dex 宣传片 · 一个人，一支乐队'
encode '02-C0dex-多会话协同教程.mp4' tutorial 279 2050 'C0dex 教程 · 六个会话，如何合奏'
encode '配套资料/晨光-无旁白演奏版.mp4' concert 77 2600 '晨光 · 自由速度版' medium
mkdir -p "$dest"
cp "$stage/"*.mp4 "$dest/"
