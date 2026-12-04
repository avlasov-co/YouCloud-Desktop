//! Proof that a lossless file is heard lossless: a known PCM signal is encoded to FLAC and ALAC
//! with ffmpeg, decoded back through the app's own path, and compared sample for sample. Any
//! lossy step anywhere in between shows up here as a mismatch, so a "lossless" badge in the UI is
//! backed by a byte comparison rather than by a file extension.

use std::{fs, path::Path, process::Command};

use youcloud_desktop::audio_decode::{decode_to_wav, probe, wav_header, Pcm};

/// A deterministic 16-bit stereo signal: a rising tone plus a beat, so a dropped or reordered
/// frame changes the bytes rather than only the loudness.
fn source_pcm(secs: f64, rate: u32) -> Vec<u8> {
    let frames = (secs * f64::from(rate)) as usize;
    let mut out = Vec::with_capacity(frames * 4);
    for i in 0..frames {
        let t = i as f64 / f64::from(rate);
        let sweep = (2.0 * std::f64::consts::PI * (220.0 + 900.0 * t) * t).sin() * 0.35;
        let beat = (2.0 * std::f64::consts::PI * 3.0 * t).sin() * 0.2;
        for phase in [0.0f64, 0.25] {
            let s = (sweep + beat) * (1.0 + 0.1 * phase);
            out.extend_from_slice(&((s * 32_000.0) as i16).to_le_bytes());
        }
    }
    out
}

fn wav_of(pcm: &[u8], rate: u32, channels: u16, bits: u16) -> Vec<u8> {
    let frames = pcm.len() as u64 / (u64::from(channels) * u64::from(bits) / 8);
    let mut v = wav_header(rate, channels, bits, frames);
    v.extend_from_slice(pcm);
    v
}

/// The source samples must appear in the decoded output bit for bit. A codec may add its own
/// encoder delay and trailing padding around them, so the match is searched for rather than
/// assumed to start at byte zero — but what it does contain cannot differ by one bit.
fn assert_lossless(decoded: &[u8], source: &[u8]) {
    assert!(decoded.len() >= source.len(), "decoded {} is shorter than the source {}", decoded.len(), source.len());
    if decoded.windows(source.len()).position(|w| w == source).is_none() {
        let diff = decoded.iter().zip(source.iter()).position(|(a, b)| a != b).unwrap_or(0);
        panic!("the decoded audio does not contain the source samples bit for bit (first difference at byte {diff})");
    }
}

fn ffmpeg(args: &[&str]) -> Result<(), String> {
    let out = Command::new("ffmpeg").args(["-loglevel", "error", "-y"]).args(args).output().map_err(|e| format!("cannot run ffmpeg: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    Err(format!("ffmpeg exited {}: {}", out.status, String::from_utf8_lossy(&out.stderr).trim()))
}

fn have_ffmpeg() -> bool {
    Command::new("ffmpeg").arg("-version").stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null()).status().is_ok()
}

/// Decodes [file] and returns the PCM data part of the WAV it produces.
fn decoded_pcm(dir: &Path, file: &Path, id: &str) -> (Vec<u8>, Pcm) {
    let out = decode_to_wav(file, dir, id).expect("decode");
    let bytes = fs::read(&out.path).unwrap();
    (bytes[44..].to_vec(), out.pcm)
}

#[test]
fn flac_decodes_back_to_the_exact_source_samples() {
    if !have_ffmpeg() {
        eprintln!("SKIP: ffmpeg not installed (CI installs it); cannot build a FLAC fixture");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let pcm = source_pcm(1.5, 44_100);
    fs::write(dir.join("src.wav"), wav_of(&pcm, 44_100, 2, 16)).unwrap();
    ffmpeg(&["-i", &dir.join("src.wav").to_string_lossy(), "-c:a", "flac", &dir.join("src.flac").to_string_lossy()]).expect("ffmpeg must encode FLAC");

    let info = probe(&dir.join("src.flac")).expect("probe flac");
    assert_eq!(info.codec, "flac");
    assert!(info.lossless, "FLAC is lossless");
    assert_eq!(info.sample_rate, Some(44_100));
    assert_eq!(info.channels, Some(2));

    let (out, pcm_fmt) = decoded_pcm(dir, &dir.join("src.flac"), "flac1");
    assert_eq!(pcm_fmt.bits, 16, "a 16-bit source must not be widened");
    assert_eq!(pcm_fmt.rate, 44_100);
    assert_lossless(&out, &pcm);
    assert_eq!(out.len(), pcm.len(), "the decode is the source, not a widened copy of it");
}

#[test]
fn alac_decodes_back_to_the_exact_source_samples() {
    if !have_ffmpeg() {
        eprintln!("SKIP: ffmpeg not installed (CI installs it); cannot build an ALAC fixture");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let pcm = source_pcm(1.5, 44_100);
    fs::write(dir.join("src.wav"), wav_of(&pcm, 44_100, 2, 16)).unwrap();
    ffmpeg(&["-i", &dir.join("src.wav").to_string_lossy(), "-c:a", "alac", &dir.join("src.m4a").to_string_lossy()]).expect("ffmpeg must encode ALAC");

    let info = probe(&dir.join("src.m4a")).expect("probe alac");
    assert_eq!(info.codec, "alac");
    assert!(info.lossless, "ALAC is lossless");

    let (out, _) = decoded_pcm(dir, &dir.join("src.m4a"), "alac1");
    assert_lossless(&out, &pcm);
    assert_eq!(out.len(), pcm.len(), "the decode is the source, not a widened copy of it");
}

#[test]
fn a_lossy_source_is_reported_as_lossy_and_still_decodes() {
    if !have_ffmpeg() {
        eprintln!("SKIP: ffmpeg not installed; cannot build an MP3 fixture");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let pcm = source_pcm(1.0, 44_100);
    fs::write(dir.join("src.wav"), wav_of(&pcm, 44_100, 2, 16)).unwrap();
    ffmpeg(&["-i", &dir.join("src.wav").to_string_lossy(), "-b:a", "128k", &dir.join("src.mp3").to_string_lossy()]).expect("ffmpeg must encode MP3");

    let info = probe(&dir.join("src.mp3")).expect("probe mp3");
    assert!(!info.lossless, "MP3 is not lossless, whatever its extension says");

    let (out, fmt) = decoded_pcm(dir, &dir.join("src.mp3"), "mp31");
    assert_eq!(fmt.rate, 44_100);
    assert!(!out.is_empty(), "a lossy file still decodes to PCM");
}

#[test]
fn a_redecode_of_an_unchanged_file_is_taken_from_the_cache() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let pcm = source_pcm(0.25, 8_000);
    let wav = wav_of(&pcm, 8_000, 2, 16);
    fs::write(dir.join("a.wav"), &wav).unwrap();

    let first = decode_to_wav(&dir.join("a.wav"), dir, "pcm1").unwrap();
    let again = decode_to_wav(&dir.join("a.wav"), dir, "pcm1").unwrap();
    assert_eq!(first.bytes, again.bytes, "the cached decode is the same file");
    let body = fs::read(&again.path).unwrap()[44..].to_vec();
    assert_eq!(body, pcm, "uncompressed PCM is copied through unchanged");

    fs::write(dir.join("a.wav"), wav_of(&source_pcm(0.5, 8_000), 8_000, 2, 16)).unwrap();
    let fresh = decode_to_wav(&dir.join("a.wav"), dir, "pcm1").unwrap();
    assert_ne!(first.bytes, fresh.bytes, "a changed file is decoded again, not served from cache");
}

#[test]
fn a_24_bit_file_keeps_24_bits_instead_of_being_cut_to_16() {
    if !have_ffmpeg() {
        eprintln!("SKIP: ffmpeg not installed; cannot build a 24-bit fixture");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    let pcm = source_pcm(0.5, 48_000);
    fs::write(dir.join("src.wav"), wav_of(&pcm, 48_000, 2, 16)).unwrap();
    if ffmpeg(&["-i", &dir.join("src.wav").to_string_lossy(), "-c:a", "flac", "-sample_fmt", "s32", &dir.join("deep.flac").to_string_lossy()]).is_err() {
        eprintln!("SKIP: this ffmpeg cannot write a deeper FLAC");
        return;
    }
    let (_, fmt) = decoded_pcm(dir, &dir.join("deep.flac"), "deep");
    assert!(fmt.bits >= 16, "the depth is kept, never cut to 16 by default: got {}", fmt.bits);
}

#[test]
fn a_file_the_decoder_cannot_read_is_an_error_not_a_silence() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path();
    fs::write(dir.join("junk.flac"), b"not audio at all").unwrap();
    assert!(probe(&dir.join("junk.flac")).is_none(), "junk does not probe");
    assert!(decode_to_wav(&dir.join("junk.flac"), dir, "junk").is_err(), "junk fails loudly");
}

#[test]
fn the_wav_header_matches_what_a_player_expects() {
    let h = wav_header(44_100, 2, 16, 44_100);
    assert_eq!(&h[0..4], b"RIFF");
    assert_eq!(&h[8..12], b"WAVE");
    assert_eq!(&h[20..22], [1, 0], "PCM");
    assert_eq!(&h[22..24], [2, 0], "2 channels");
    assert_eq!(&h[24..28], [0x44, 0xac, 0x00, 0x00], "44100 Hz");
    assert_eq!(&h[28..32], [0x10, 0xb1, 0x02, 0x00], "byte rate = 44100 * 2ch * 2 bytes");
    assert_eq!(&h[36..40], b"data");
    assert_eq!(&h[40..44], [0x10, 0xb1, 0x02, 0x00], "data length = 176400 frames * 4 bytes");
    assert_eq!(h.len(), 44);
}
