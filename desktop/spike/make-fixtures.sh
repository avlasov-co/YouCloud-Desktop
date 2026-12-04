#!/bin/sh
# Generates the spike's audio fixtures (kept out of git: ~6 MB). Needs ffmpeg.
set -e
# fixtures/ is kept out of git, so on a fresh checkout it does not exist yet and the cd alone would
# fail; it is made here rather than left to whoever runs this first.
cd "$(dirname "$0")"
mkdir -p fixtures
mkdir -p fixtures/hls-mp3 fixtures/hls-aac
cd fixtures
q="-loglevel error -y -f lavfi"
ffmpeg $q -i "sine=frequency=440:duration=600" -ac 1 -b:a 64k tone.mp3
ffmpeg $q -i "sine=frequency=440:duration=60" -ac 1 -c:a aac -b:a 96k tone.m4a
ffmpeg $q -i "sine=frequency=440:duration=60" -ac 1 -c:a libopus -b:a 96k tone.webm
# Ogg Vorbis, the container Spotify's legacy client prefers. ffmpeg builds differ in which Vorbis
# encoder they carry, and ffmpeg's own one is still marked experimental, so either will do: the file
# only has to be a real Ogg Vorbis stream.
if ffmpeg -hide_banner -encoders 2>/dev/null | grep -q libvorbis; then
  ffmpeg $q -i "sine=frequency=440:duration=60" -ac 1 -c:a libvorbis -b:a 96k tone.ogg
else
  ffmpeg $q -i "sine=frequency=440:duration=60" -ac 2 -c:a vorbis -strict -2 -b:a 96k tone.ogg
fi
ffmpeg $q -i "sine=frequency=440:duration=60" -ac 1 -c:a flac tone.flac
ffmpeg $q -i "sine=frequency=440:duration=60" -ac 1 -c:a libmp3lame -b:a 128k -f hls -hls_time 6 -hls_playlist_type vod hls-mp3/index.m3u8
ffmpeg $q -i "sine=frequency=440:duration=60" -ac 1 -c:a aac -b:a 128k -f hls -hls_time 6 -hls_playlist_type vod hls-aac/index.m3u8
