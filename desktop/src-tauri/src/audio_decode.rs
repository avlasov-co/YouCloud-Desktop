//! Decodes the listener's own files to PCM where the system webview has no codec for them, so a
//! lossless file is heard lossless on every platform rather than skipped or downgraded.
//!
//! Symphonia is a dependency only (MPL-2.0): no code of theirs is copied here. Decoded audio is
//! written as a PCM WAV beside the app's cache and served from there, because a player seeks with
//! byte ranges and PCM has no way to answer one without the whole file: a cache is what makes a
//! 24-bit ALAC seek as fast as the file it came from.

use std::{
    fs,
    io::{self, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::SystemTime,
};

use symphonia::core::{
    audio::sample::SampleFormat,
    codecs::audio::AudioCodecId,
    codecs::audio::AudioDecoderOptions,
    errors::Error,
    formats::{probe::Hint, FormatOptions, TrackType},
    io::MediaSourceStream,
    meta::MetadataOptions,
};

/// What a file really holds, read from its own bits rather than its extension.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioInfo {
    /// A short name for the UI: `flac`, `alac`, `mp3`, `pcm`, or the codec's id when unknown.
    pub codec: String,
    pub sample_rate: Option<u32>,
    pub channels: Option<u16>,
    /// Bits per sample as the container states them (16, 24, 32…).
    pub bits: Option<u32>,
    /// True when the codec throws nothing away: FLAC, ALAC, or uncompressed PCM.
    pub lossless: bool,
}

/// The codecs that throw nothing away. FLAC and ALAC by definition; the PCM ids are Symphonia's
/// contiguous block of uncompressed integer and float encodings (0x100..=0x125).
fn is_lossless(id: AudioCodecId, bits: Option<u32>) -> bool {
    use symphonia::core::codecs::audio::well_known as C;
    if id == C::CODEC_ID_FLAC || id == C::CODEC_ID_ALAC {
        return true;
    }
    let first = C::CODEC_ID_PCM_S32LE;
    let last = C::CODEC_ID_PCM_U16BE;
    // The ids are an ordered block, so a range check covers every PCM variant without listing 38
    // of them. Uncompressed audio is lossless whenever its stated depth is real.
    (id >= first && id <= last) && bits.is_some_and(|b| b >= 16)
}

/// A name to show in the UI. `AudioCodecId` formats only as a hex id, so the codecs that matter
/// get a word and anything else keeps its id rather than being guessed from the container.
fn codec_name(id: AudioCodecId) -> String {
    use symphonia::core::codecs::audio::well_known as C;
    if id == C::CODEC_ID_FLAC {
        "flac"
    } else if id == C::CODEC_ID_ALAC {
        "alac"
    } else if id == C::CODEC_ID_VORBIS {
        "vorbis"
    } else if id == C::CODEC_ID_OPUS {
        "opus"
    } else if id == C::CODEC_ID_MP3 {
        "mp3"
    } else if id == C::CODEC_ID_AAC {
        "aac"
    } else if is_pcm(id) {
        "pcm"
    } else {
        return format!("{id}");
    }
    .to_owned()
}

fn is_pcm(id: AudioCodecId) -> bool {
    use symphonia::core::codecs::audio::well_known as C;
    id >= C::CODEC_ID_PCM_S32LE && id <= C::CODEC_ID_PCM_U16BE
}

/// Reads a file's own header: its codec, rate, depth and channel count.
pub fn probe(path: &Path) -> Option<AudioInfo> {
    let file = fs::File::open(path).ok()?;
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let format = symphonia::default::get_probe()
        .probe(&hint, MediaSourceStream::new(Box::new(file), Default::default()), FormatOptions::default(), MetadataOptions::default())
        .ok()?;
    let track = format.default_track(TrackType::Audio)?;
    let params = track.codec_params.as_ref()?.audio()?.clone();
    let bits = params.bits_per_sample.or(params.bits_per_coded_sample);
    Some(AudioInfo {
        codec: codec_name(params.codec),
        sample_rate: params.sample_rate,
        channels: params.channels.as_ref().map(|c| c.count() as u16),
        bits,
        lossless: is_lossless(params.codec, bits),
    })
}

/// What says a decode still stands: the source's size and change time, and the shape it made.
struct CacheStamp {
    size: u64,
    mtime: u64,
    pcm: Pcm,
}

impl CacheStamp {
    fn matches(&self, meta: &fs::Metadata) -> bool {
        self.size == meta.len() && self.mtime == mtime_secs(meta)
    }

    fn encode(&self) -> String {
        format!("{}:{}:{}:{}:{}", self.size, self.mtime, self.pcm.rate, self.pcm.channels, self.pcm.bits)
    }

    fn parse(bytes: &[u8]) -> Option<Self> {
        let s = std::str::from_utf8(bytes).ok()?;
        let mut it = s.split(':');
        Some(CacheStamp {
            size: it.next()?.parse().ok()?,
            mtime: it.next()?.parse().ok()?,
            pcm: Pcm { rate: it.next()?.parse().ok()?, channels: it.next()?.parse().ok()?, bits: it.next()?.parse().ok()? },
        })
    }
}

/// The file's own change time, for the decode cache.
fn mtime_secs(meta: &fs::Metadata) -> u64 {
    meta.modified().map(|t| t.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)).unwrap_or(0)
}

/// A RIFF/WAVE header for interleaved PCM of [frames] frames at [bits] bits and [channels].
pub fn wav_header(rate: u32, channels: u16, bits: u16, frames: u64) -> Vec<u8> {
    let align = u32::from(channels) * (u32::from(bits) / 8);
    // WAV sizes are 32-bit fields; a larger file cannot be described by this container at all.
    let bytes = frames.saturating_mul(u64::from(align)).min(u64::from(u32::MAX)) as u32;
    let mut v = Vec::with_capacity(44);
    v.extend_from_slice(b"RIFF");
    v.extend_from_slice(&(36u32.saturating_add(bytes)).to_le_bytes());
    v.extend_from_slice(b"WAVEfmt ");
    v.extend_from_slice(&16u32.to_le_bytes());
    v.extend_from_slice(&1u16.to_le_bytes()); // PCM
    v.extend_from_slice(&channels.to_le_bytes());
    v.extend_from_slice(&rate.to_le_bytes());
    v.extend_from_slice(&rate.saturating_mul(align).to_le_bytes());
    v.extend_from_slice(&(align as u16).to_le_bytes()); // block align is a 16-bit field
    v.extend_from_slice(&bits.to_le_bytes());
    v.extend_from_slice(b"data");
    v.extend_from_slice(&bytes.to_le_bytes());
    v
}

/// Makes each in-progress decode's temp file unique, without a dependency on a UUID crate.
fn next_temp_tag() -> String {
    static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    format!("{}-{:x}", std::process::id(), n)
}

/// The PCM shape a decoded file came out as.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Pcm {
    pub rate: u32,
    pub channels: u16,
    pub bits: u16,
}

/// PCM WAV written for a file, with the frames decoded: what a webview without the codec plays.
pub struct Decoded {
    pub path: PathBuf,
    pub bytes: u64,
    pub pcm: Pcm,
}

/// Decodes [path] into [dir] as `<id>.wav`, keeping the source's rate, depth and channels. A file
/// already decoded from the same source (same size and mtime) is left as it is.
pub fn decode_to_wav(path: &Path, dir: &Path, id: &str) -> io::Result<Decoded> {
    let out = dir.join(format!("{id}.wav"));
    let src = fs::metadata(path)?;
    let stamp = dir.join(format!("{id}.stamp"));
    if let (Ok(done), Ok(seen)) = (fs::metadata(&out), fs::read(&stamp)) {
        if done.len() > 44 {
            if let Some(pcm) = CacheStamp::parse(&seen).filter(|c| c.matches(&src)) {
                return Ok(Decoded { path: out, bytes: done.len(), pcm: pcm.pcm });
            }
        }
    }
    fs::create_dir_all(dir)?;

    let file = fs::File::open(path)?;
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let mut format = symphonia::default::get_probe()
        .probe(&hint, MediaSourceStream::new(Box::new(file), Default::default()), FormatOptions::default(), MetadataOptions::default())
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    let track = format.default_track(TrackType::Audio).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "no audio track"))?;
    let params = track.codec_params.as_ref().and_then(|p| p.audio().cloned()).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "no codec parameters"))?;
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(&params, &AudioDecoderOptions::default())
        .map_err(|e| io::Error::new(io::ErrorKind::Unsupported, e.to_string()))?;
    let track_id = track.id;

    // The output keeps the source's depth: 16-bit everywhere would cut a 24-bit file down, and
    // 32-bit for a 16-bit file doubles the bytes for nothing. Many containers (FLAC among them)
    // leave sample_format unset, so the stated bit depth decides, with the decoder's own format
    // only as a fallback.
    let bits: u16 = match params.bits_per_sample.or(params.bits_per_coded_sample) {
        Some(b) if b <= 16 => 16,
        Some(b) if b <= 24 => 24,
        Some(_) => 32,
        None => match params.sample_format {
            Some(SampleFormat::S8 | SampleFormat::U8 | SampleFormat::S16 | SampleFormat::U16) => 16,
            Some(SampleFormat::S24 | SampleFormat::U24) => 24,
            Some(SampleFormat::S32 | SampleFormat::U32 | SampleFormat::F32 | SampleFormat::F64) => 32,
            None => 16,
        },
    };
    let rate = params.sample_rate.unwrap_or(44100);
    let channels = params.channels.map(|c| c.count() as u16).filter(|c| *c > 0).unwrap_or(2);
    let pcm = Pcm { rate, channels, bits };
    let tmp = dir.join(format!("{id}.{}.wav.part", next_temp_tag()));
    let mut sink = io::BufWriter::new(fs::File::create(&tmp)?);
    sink.write_all(&wav_header(rate, channels, bits, 0))?;
    let mut frames: u64 = 0;
    let mut buf: Vec<i32> = Vec::new();
    // A read error ends the loop rather than failing the decode: what has been written up to an
    // unreadable packet is still valid audio, and a truncated tail is better than no file.
    while let Ok(Some(packet)) = format.next_packet() {
        if packet.track_id != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(Error::IoError(_)) | Err(Error::DecodeError(_)) => continue,
            Err(e) => return Err(io::Error::new(io::ErrorKind::InvalidData, e.to_string())),
        };
        buf.resize(decoded.samples_interleaved(), 0);
        decoded.copy_to_slice_interleaved(&mut buf);
        frames += decoded.frames() as u64;
        write_samples(&mut sink, &buf, bits)?;
    }
    sink.flush()?;
    let mut f = sink.into_inner().map_err(|e| e.into_error())?;
    f.seek(SeekFrom::Start(0))?;
    f.write_all(&wav_header(rate, channels, bits, frames))?;
    f.flush()?;
    fs::rename(&tmp, &out)?;
    let _ = fs::write(&stamp, CacheStamp { size: src.len(), mtime: mtime_secs(&src), pcm }.encode());
    let bytes = fs::metadata(&out)?.len();
    Ok(Decoded { path: out, bytes, pcm })
}

/// i32 samples as little-endian PCM of [bits] bits.
///
/// Symphonia left-aligns narrower samples when widening them to i32 (an i16 becomes `v << 16`, an
/// i24 becomes `v << 8`), so the significant bits are the high ones: taking the low ones writes
/// silence, which is exactly what the round-trip test caught.
fn write_samples<W: Write>(sink: &mut W, samples: &[i32], bits: u16) -> io::Result<()> {
    match bits {
        16 => {
            let mut out = Vec::with_capacity(samples.len() * 2);
            for s in samples {
                out.extend_from_slice(&(*s >> 16).to_le_bytes()[..2]);
            }
            sink.write_all(&out)
        }
        24 => {
            let mut out = Vec::with_capacity(samples.len() * 3);
            for s in samples {
                let v = (s >> 8).clamp(-(1 << 23), (1 << 23) - 1);
                out.extend_from_slice(&v.to_le_bytes()[..3]);
            }
            sink.write_all(&out)
        }
        _ => {
            let mut out = Vec::with_capacity(samples.len() * 4);
            for s in samples {
                out.extend_from_slice(&s.to_le_bytes());
            }
            sink.write_all(&out)
        }
    }
}
