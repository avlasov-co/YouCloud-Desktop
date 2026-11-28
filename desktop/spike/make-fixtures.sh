#!/bin/sh
# Generates the spike's audio fixtures (kept out of git: ~6 MB). Needs ffmpeg.
set -e
cd "$(dirname "$0")/fixtures"
mkdir -p hls-mp3 hls-aac
q="-loglevel error -y -f lavfi"
ffmpeg $q -i "sine=frequency=440:duration=600" -ac 1 -b:a 64k tone.mp3
ffmpeg $q -i "sine=frequency=440:duration=60" -ac 1 -c:a aac -b:a 96k tone.m4a
ffmpeg $q -i "sine=frequency=440:duration=60" -ac 1 -c:a libopus -b:a 96k tone.webm
ffmpeg $q -i "sine=frequency=440:duration=60" -ac 1 -c:a libmp3lame -b:a 128k -f hls -hls_time 6 -hls_playlist_type vod hls-mp3/index.m3u8
ffmpeg $q -i "sine=frequency=440:duration=60" -ac 1 -c:a aac -b:a 128k -f hls -hls_time 6 -hls_playlist_type vod hls-aac/index.m3u8
