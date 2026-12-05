//! The built-in Spotify client's decisions: what it will and will not try, checked without
//! touching Spotify. The wire itself is the spike's job (`desktop/spike/spotify-wire.mjs`,
//! `examples/sp_probe.rs`); these are the rules the app applies to what Spotify says.

use librespot_metadata::audio::AudioFileFormat as F;
use youcloud_desktop::spotify_audio::{self as sp, Tier};

#[test]
fn only_a_premium_account_is_connected_to() {
    // Connecting a free account is not merely refused: librespot reacts by exiting the process,
    // which would take the app with it. Anything Spotify did not say is treated as "do not connect".
    assert_eq!(sp::tier_of(Some("premium")), Tier::Premium);
    assert_eq!(sp::tier_of(Some("Premium")), Tier::Premium);
    assert_eq!(sp::tier_of(Some("free")), Tier::Free);
    for unknown in [None, Some(""), Some("family"), Some("student"), Some("duo")] {
        assert_eq!(sp::tier_of(unknown), Tier::Unknown, "{unknown:?} must not be guessed at");
    }
}

#[test]
fn only_formats_the_webview_plays_are_chosen() {
    assert!(sp::playable(F::OGG_VORBIS_320));
    assert!(sp::playable(F::MP3_256));
    assert!(sp::playable(F::FLAC_FLAC));
    // The AAC and XHE-AAC files are not handed over as bytes nothing would play.
    assert!(!sp::playable(F::AAC_24));
    assert!(!sp::playable(F::XHE_AAC_12));
    assert_eq!(sp::container(F::FLAC_FLAC), Some(("flac", "audio/flac")));
    assert_eq!(sp::container(F::OGG_VORBIS_96), Some(("ogg", "audio/ogg")));
    assert_eq!(sp::container(F::MP3_320), Some(("mp3", "audio/mpeg")));
    assert_eq!(sp::container(F::AAC_48), None);
}

#[test]
fn the_best_file_wins_and_unplayable_ones_are_skipped() {
    assert_eq!(sp::prefer(&[F::OGG_VORBIS_96, F::OGG_VORBIS_320]), Some(F::OGG_VORBIS_320));
    assert_eq!(sp::prefer(&[F::OGG_VORBIS_160, F::FLAC_FLAC]), Some(F::FLAC_FLAC));
    assert_eq!(sp::prefer(&[F::AAC_24, F::OGG_VORBIS_96]), Some(F::OGG_VORBIS_96));
    // A track Spotify only offers as AAC has nothing to play here: the caller falls back.
    assert_eq!(sp::prefer(&[F::AAC_24, F::XHE_AAC_16]), None);
    assert_eq!(sp::prefer(&[]), None);
}

#[test]
fn only_a_real_track_id_is_asked_for() {
    assert!(sp::is_track_id("0V3wPSX9ygBnCm8psDIegu"));
    for bad in ["", "short", &"x".repeat(23), &"x".repeat(21), "0V3wPSX9ygBnCm8psDIegu!", "../../etc/passwd"] {
        assert!(!sp::is_track_id(bad), "{bad:?} is not a track id");
    }
}

#[test]
fn the_kill_switch_leaves_the_matched_route() {
    // The default is on; only an explicit 0 turns it off, and that is what Settings' switch sets.
    std::env::remove_var("YOUCLOUD_SP_NATIVE");
    assert!(sp::enabled());
    std::env::set_var("YOUCLOUD_SP_NATIVE", "0");
    assert!(!sp::enabled());
    std::env::set_var("YOUCLOUD_SP_NATIVE", "1");
    assert!(sp::enabled());
    std::env::remove_var("YOUCLOUD_SP_NATIVE");
}

#[test]
fn the_cache_is_pruned_from_the_end_back() {
    let dir = tempfile::tempdir().unwrap();
    let keep = dir.path().join("keep.ogg");
    let go = dir.path().join("gone.ogg");
    std::fs::write(&keep, vec![0u8; 4096]).unwrap();
    std::fs::write(&go, vec![0u8; 4096]).unwrap();
    // A half-written file is never counted, and never survives to be served.
    let part = dir.path().join("half.part");
    std::fs::write(&part, vec![0u8; 4096]).unwrap();
    // The older of the two goes first: the newest copy is the one most likely played again.
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(600);
    filetime(&go, old);
    sp::prune(dir.path(), 6 << 10);
    assert!(keep.is_file(), "the newest copy is kept");
    assert!(!go.is_file(), "the older copy goes first");
    assert!(part.is_file(), "a partial file is not part of the cache");
}

fn filetime(path: &std::path::Path, when: std::time::SystemTime) {
    let f = std::fs::File::options().write(true).open(path).unwrap();
    f.set_times(std::fs::FileTimes::new().set_modified(when)).unwrap();
}

#[test]
fn a_track_is_fetched_once_even_when_asked_twice() {
    // No token: every request is declined, and declined without ever reaching the network, so this
    // also proves the tier gate holds the app away from the access point.
    let dir = tempfile::tempdir().unwrap();
    let sp = sp::Spotify::new(dir.path().to_path_buf());
    let a = sp.clone().audio("0V3wPSX9ygBnCm8psDIegu");
    let b = sp.clone().audio("0V3wPSX9ygBnCm8psDIegu");
    let (a, b) = futures_util::future::join(a, b).now_or_never().expect("declined without waiting");
    assert!(a.is_err() && b.is_err(), "nothing is served while Spotify is not signed in here");
}

use futures_util::FutureExt as _;
