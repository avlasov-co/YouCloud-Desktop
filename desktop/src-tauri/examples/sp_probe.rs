// Throwaway probe for plan M2: does the legacy access-point protocol accept the token this app can
// already mint from the listener's own web session (open.spotify.com/api/token)?
//
// Nothing here ships. Its only product is the answer, which decides whether the built-in Spotify
// client can reuse the sign-in the app already has, or needs its own OAuth app registration.
//
//   YOUCLOUD_SP_TOKEN_FILE=/tmp/token.txt cargo run --example sp_probe --features probe [-- track_id]
//
// The token is read from a file so it never appears in argv, and is never printed.

use std::{env, fs, time::Duration};

use librespot_audio::{AudioDecrypt, AudioFile};
use librespot_core::{
    authentication::Credentials, config::SessionConfig, session::Session, FileId, SpotifyId, SpotifyUri,
};
use librespot_metadata::audio::AudioItem;

fn line(ok: bool, what: &str, detail: impl std::fmt::Display) {
    println!("{} {what} — {detail}", if ok { "PASS" } else { "FAIL" });
}

/// librespot logs through `log`; without a logger its reason for quitting is invisible.
struct ProbeLog;
impl log::Log for ProbeLog {
    fn enabled(&self, _: &log::Metadata) -> bool { true }
    fn log(&self, r: &log::Record) { eprintln!("  [{}] {}", r.level(), r.args()); }
    fn flush(&self) {}
}
static LOGGER: ProbeLog = ProbeLog;

#[tokio::main]
async fn main() {
    log::set_logger(&LOGGER).ok();
    log::set_max_level(log::LevelFilter::Info);
    let file = env::var("YOUCLOUD_SP_TOKEN_FILE").expect("set YOUCLOUD_SP_TOKEN_FILE");
    let token = fs::read_to_string(&file).expect("token file").trim().to_owned();
    if token.is_empty() {
        println!("FAIL token — the token file is empty");
        return;
    }
    let track = env::args().nth(1).unwrap_or_else(|| "0V3wPSX9ygBnCm8psDIegu".to_owned());

    let mut cfg = SessionConfig {
        // A stable id per install, like the real client: Spotify remembers the device by it.
        device_id: "youcloud-desktop-probe".to_owned(),
        ..Default::default()
    };
    if let Ok(cid) = env::var("YOUCLOUD_SP_CLIENT_ID") {
        eprintln!("     client_id = {cid}");
        cfg.client_id = cid;
    }
    let session = Session::new(cfg, None);

    let creds = Credentials::with_access_token(token);
    match tokio::time::timeout(Duration::from_secs(45), session.connect(creds, false)).await {
        Err(_) => {
            line(false, "ap-connect", "timed out after 45 s");
            return;
        }
        Ok(Err(e)) => {
            line(false, "ap-connect", format!("the access point refused the web token: {e}"));
            line(false, "verdict", "the built-in client cannot reuse the web session; it needs its own OAuth app");
            return;
        }
        Ok(Ok(())) => line(true, "ap-connect", format!("accepted a token minted by open.spotify.com/api/token (user {:?})", session.username())),
    }

    for i in 0..12 {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let t = session.get_user_attribute("type");
        if t.is_some() {
            for k in ["type", "country", "display-name", "product-type", "catalogue"] {
                eprintln!("     attr {k} = {:?}", session.get_user_attribute(k));
            }
            break;
        }
        if i == 11 {
            eprintln!("     (no user attributes after 3 s; tick {i})");
        }
    }
    eprintln!("[probe] step: metadata request");
    let uri = SpotifyUri::from_uri(&format!("spotify:track:{track}")).expect("uri");
    let item = match AudioItem::get_file(&session, uri).await {
        Ok(i) => i,
        Err(e) => {
            line(false, "metadata", format!("{e}"));
            return;
        }
    };
    eprintln!("[probe] step: got item");
    let mut formats: Vec<String> = item.files.keys().map(|f| format!("{f:?}")).collect();
    formats.sort();
    line(true, "metadata", format!("{} — {} formats: {}", item.name, formats.len(), formats.join(", ")));

    let (format, file_id) = item
        .files
        .iter()
        .find(|(f, _)| librespot_metadata::audio::AudioFiles::is_ogg_vorbis(**f) || librespot_metadata::audio::AudioFiles::is_flac(**f))
        .or_else(|| item.files.iter().next())
        .map(|(f, id)| (*f, *id))
        .expect("the track has at least one file");
    line(true, "file", format!("{format:?} file_id {}", hex::encode(file_id.0)));

    let id = SpotifyId::from_base62(&track).expect("id");
    let key = match session.audio_key().request(id, FileId(file_id.0)).await {
        Ok(k) => k,
        Err(e) => {
            line(false, "audio-key", format!("{e}"));
            return;
        }
    };
    line(true, "audio-key", format!("{} bytes", key.0.len()));

    let file = match AudioFile::open(&session, FileId(file_id.0), 160_000).await {
        Ok(f) => f,
        Err(e) => {
            line(false, "audio-open", format!("{e}"));
            return;
        }
    };
    line(true, "audio-open", format!("{:?}", std::mem::discriminant(&file)));

    let mut dec = AudioDecrypt::new(Some(key), file);
    let mut buf = vec![0u8; 64 * 1024];
    use std::io::Read;
    let n = match dec.read(&mut buf) {
        Ok(n) => n,
        Err(e) => {
            line(false, "audio-read", format!("{e}"));
            return;
        }
    };
    let head = &buf[..n.min(4)];
    let kind = match head {
        b"OggS" => "Ogg (Vorbis)",
        b"fLaC" => "FLAC",
        b"ID3\x03" | b"\xff\xfb\x90\x44" | b"\xff\xf3\x90\x44" => "MP3",
        other => return line(false, "verdict", format!("decrypted bytes are not a known container: {:02x?}", other)),
    };
    line(true, "verdict", format!("{n} decrypted bytes are a valid {kind} stream — the built-in client works"));
}
