//! Spotify's own sound, made inside this app: no second window, no separate player, no Cast device.
//!
//! The web player's audio is Widevine CENC, and the old `keymaster`/`file_key` routes answer 404
//! (`desktop/spike/spotify-wire.mjs` records Spotify's own answers). What still serves plain audio
//! is the legacy access-point protocol, which librespot speaks — and it accepts the very token this
//! app already mints from the listener's `sp_dc`, so no developer app registration is needed
//! (`desktop/src-tauri/examples/sp_probe.rs` proves both).
//!
//! Two rules keep this safe:
//!
//! - **Never connect a free account.** Spotify refuses the legacy protocol to free accounts, and
//!   librespot reacts by calling `exit(1)` — which would take the whole app down with it. The tier
//!   is therefore read from Spotify's own account record first, and the access point is contacted
//!   only when it says `premium`.
//! - **Never block a webview thread.** Decrypting a track is a blocking read loop, so it runs on the
//!   blocking pool, and the plaintext is cached so a seek or a replay costs nothing.
//!
//! Where the account cannot be played this way, the site keeps the route it already had: sound
//! matched through YouTube Music, SoundCloud and Yandex.

use std::{
    collections::HashMap,
    fs,
    io::{Read as _, Write as _},
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

use librespot_audio::{AudioDecrypt, AudioFile};
use librespot_core::{
    authentication::Credentials,
    audio_key::AudioKey,
    config::SessionConfig,
    session::Session,
    FileId, SpotifyId, SpotifyUri,
};
use librespot_metadata::audio::{AudioFileFormat, AudioFiles, AudioItem};
use tokio::sync::Mutex;

/// How long to wait for the access point: it retries servers of its own, so this only bounds a hang.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// A track is fetched whole, so a seek is a byte range into a local file rather than a new request.
const READ_CHUNK: usize = 128 << 10;

/// What the listener's account allows. `Unknown` is the honest answer whenever Spotify did not say:
/// connecting then would risk librespot's `exit(1)`, so nothing is attempted.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Tier {
    #[default]
    Unknown,
    Premium,
    Free,
}

/// `product` from Spotify's account record. Only a streaming subscription has a non-DRM path;
/// anything unrecognised stays `Unknown` rather than guessing.
pub fn tier_of(product: Option<&str>) -> Tier {
    match product.map(|p| p.trim().to_ascii_lowercase()).as_deref() {
        Some("premium") => Tier::Premium,
        Some("free") => Tier::Free,
        _ => Tier::Unknown,
    }
}

/// The built-in client is on unless the listener turns it off (`YOUCLOUD_SP_NATIVE=0`), which leaves
/// the matched-audio route as the only one, as it was before.
pub fn enabled() -> bool {
    std::env::var_os("YOUCLOUD_SP_NATIVE").map(|v| v != "0").unwrap_or(true)
}

/// A container the webview can play itself: Ogg Vorbis, MP3, FLAC. Anything else (the AAC and
/// XHE-AAC files, an unknown format) is left alone rather than handed over as bytes nothing plays.
pub fn playable(format: AudioFileFormat) -> bool {
    AudioFiles::is_ogg_vorbis(format) || AudioFiles::is_mp3(format) || AudioFiles::is_flac(format)
}

/// Best sound first: lossless, then the highest lossy the webview plays.
pub fn prefer(formats: &[AudioFileFormat]) -> Option<AudioFileFormat> {
    const ORDER: [AudioFileFormat; 9] = [
        AudioFileFormat::FLAC_FLAC_24BIT,
        AudioFileFormat::FLAC_FLAC,
        AudioFileFormat::OGG_VORBIS_320,
        AudioFileFormat::OGG_VORBIS_160,
        AudioFileFormat::OGG_VORBIS_96,
        AudioFileFormat::MP3_320,
        AudioFileFormat::MP3_256,
        AudioFileFormat::MP3_160,
        AudioFileFormat::MP3_96,
    ];
    ORDER.into_iter().find(|f| formats.contains(f) && playable(*f))
}

/// How a format is named and described on the way out.
pub fn container(format: AudioFileFormat) -> Option<(&'static str, &'static str)> {
    if AudioFiles::is_flac(format) {
        Some(("flac", "audio/flac"))
    } else if AudioFiles::is_ogg_vorbis(format) {
        Some(("ogg", "audio/ogg"))
    } else if AudioFiles::is_mp3(format) {
        Some(("mp3", "audio/mpeg"))
    } else {
        None
    }
}

/// Rough bytes per second for a format, used only to size the prefetch: librespot asks for blocks
/// against this rate.
fn bitrate(format: AudioFileFormat) -> usize {
    let kbps: usize = match format {
        AudioFileFormat::FLAC_FLAC_24BIT | AudioFileFormat::FLAC_FLAC => 1410,
        AudioFileFormat::OGG_VORBIS_320 | AudioFileFormat::MP3_320 => 320,
        AudioFileFormat::OGG_VORBIS_160 | AudioFileFormat::MP3_160 | AudioFileFormat::MP3_160_ENC => 160,
        AudioFileFormat::OGG_VORBIS_96 | AudioFileFormat::MP3_96 => 96,
        _ => 160,
    };
    kbps * 1000 / 8
}

/// A track's file, once resolved: which format, which file, and where the plaintext will live.
#[derive(Clone, Debug)]
struct Resolved {
    format: AudioFileFormat,
    file: FileId,
    path: PathBuf,
}

#[derive(Default)]
struct Inner {
    /// The access token these bytes belong to; a new one means the session is stale.
    token: String,
    session: Option<Session>,
    tier: Tier,
    tracks: HashMap<String, Resolved>,
}

/// One download per track, shared by everyone asking for it (a player asks twice while seeking).
type Pending = Mutex<HashMap<String, Arc<tokio::sync::OnceCell<Result<PathBuf, String>>>>>;

pub struct Spotify {
    dir: PathBuf,
    inner: Mutex<Inner>,
    pending: Pending,
    /// One connect to the access point at a time, made without holding [inner]: a connect can take
    /// up to CONNECT_TIMEOUT, and status, mime and every other track would wait on it otherwise.
    connecting: Mutex<()>,
    http: reqwest::Client,
}

/// Why a track could not be played here, in words for the listener.
#[derive(Debug)]
pub enum Error {
    Off,
    SignedOut,
    /// Free accounts have no non-DRM audio at all: the web player uses Widevine, the legacy
    /// protocol refuses them. Nothing the app can do, so the site falls back to matched audio.
    Free,
    Unavailable(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Off => f.write_str("the built-in Spotify client is switched off"),
            Error::SignedOut => f.write_str("Spotify is not signed in here"),
            Error::Free => f.write_str("this Spotify account has no audio stream the app can play"),
            Error::Unavailable(why) => write!(f, "Spotify did not give the track: {why}"),
        }
    }
}

impl Spotify {
    pub fn new(dir: PathBuf) -> Arc<Self> {
        // A bounded wait: the account check runs on a listener's click and must not hang it.
        let http = reqwest::Client::builder().timeout(Duration::from_secs(20)).build().unwrap_or_default();
        Arc::new(Self { dir, inner: Mutex::new(Inner::default()), pending: Mutex::new(HashMap::new()), connecting: Mutex::new(()), http })
    }

    /// What Settings shows: whether the client is on, and what Spotify said about the account.
    pub async fn status(&self) -> serde_json::Value {
        let i = self.inner.lock().await;
        serde_json::json!({
            "enabled": enabled(),
            "tier": match i.tier {
                Tier::Premium => "premium",
                Tier::Free => "free",
                Tier::Unknown => "unknown",
            },
            "signedIn": !i.token.is_empty(),
        })
    }

    /// The token the app holds for Spotify, if it changed since the last look: a new sign-in drops
    /// the session, since the access point is authenticated with the old one.
    pub async fn set_token(&self, token: &str) {
        let mut i = self.inner.lock().await;
        if i.token == token {
            return;
        }
        i.token = token.to_owned();
        i.session = None;
        i.tier = Tier::Unknown;
        i.tracks.clear();
    }

    /// What Spotify says about the account, through the same token the relay already uses. This is
    /// the gate: `premium` is the only answer that lets a connection be made.
    pub async fn check_tier(&self) -> Tier {
        let token = self.inner.lock().await.token.clone();
        if token.is_empty() || !enabled() {
            return Tier::Unknown;
        }
        let got: Option<serde_json::Value> = match self
            .http
            .get("https://api.spotify.com/v1/me")
            .header("authorization", format!("Bearer {token}"))
            .send()
            .await
        {
            Ok(r) if r.status().is_success() => serde_json::from_str(&r.text().await.unwrap_or_default()).ok(),
            _ => None,
        };
        let product = got.as_ref().and_then(|v| v.get("product")).and_then(|p| p.as_str());
        let tier = tier_of(product);
        self.inner.lock().await.tier = tier;
        tier
    }

    /// The access-point session, made on first use: connecting costs a round trip and the account
    /// must already be known `premium` before it is tried.
    async fn session(&self) -> Result<Session, Error> {
        let _one = self.connecting.lock().await;
        let token = {
            let i = self.inner.lock().await;
            if let Some(s) = &i.session {
                return Ok(s.clone());
            }
            if i.token.is_empty() {
                return Err(Error::SignedOut);
            }
            if i.tier != Tier::Premium {
                return Err(if i.tier == Tier::Free { Error::Free } else { Error::SignedOut });
            }
            i.token.clone()
        };
        let cfg = SessionConfig {
            // One id per install, kept so Spotify sees the same device across launches rather than
            // a new one every time the app starts.
            device_id: self.device_id(),
            ..Default::default()
        };
        let session = Session::new(cfg, None);
        let creds = Credentials::with_access_token(token.clone());
        tokio::time::timeout(CONNECT_TIMEOUT, session.connect(creds, false))
            .await
            .map_err(|_| Error::Unavailable("the access point did not answer".into()))?
            .map_err(|e| Error::Unavailable(e.to_string()))?;
        let mut i = self.inner.lock().await;
        // A new sign-in while connecting: this session belongs to the old token.
        if i.token != token {
            return Err(Error::SignedOut);
        }
        i.session = Some(session.clone());
        Ok(session)
    }

    /// Where decrypted tracks live, so the app can prune them on the way out.
    pub fn cache_dir(&self) -> PathBuf {
        self.dir.clone()
    }

    fn device_id(&self) -> String {
        let file = self.dir.join("device-id");
        if let Ok(id) = fs::read_to_string(&file) {
            let id = id.trim().to_owned();
            if !id.is_empty() {
                return id;
            }
        }
        let id = format!("youcloud-{}", hex::encode(rand::random::<[u8; 16]>()));
        let _ = fs::create_dir_all(&self.dir).map(|_| fs::write(&file, &id));
        id
    }

    /// Which file of this track to fetch, remembered so a replay does not ask Spotify again.
    async fn resolve(&self, id: &str) -> Result<Resolved, Error> {
        if let Some(r) = self.inner.lock().await.tracks.get(id) {
            return Ok(r.clone());
        }
        let session = self.session().await?;
        let uri = SpotifyUri::from_uri(&format!("spotify:track:{id}")).map_err(|e| Error::Unavailable(e.to_string()))?;
        let item = AudioItem::get_file(&session, uri).await.map_err(|e| Error::Unavailable(e.to_string()))?;
        let owned: Vec<AudioFileFormat> = item.files.keys().copied().collect();
        let format = prefer(&owned).ok_or_else(|| Error::Unavailable("Spotify has no playable file for this track".into()))?;
        let file = item.files[&format];
        let Some((ext, _)) = container(format) else {
            return Err(Error::Unavailable("Spotify's file for this track is not a format the app plays".into()));
        };
        let resolved = Resolved { format, file, path: self.dir.join(format!("{id}-{}.{}", hex::encode(file.0), ext)) };
        self.inner.lock().await.tracks.insert(id.to_owned(), resolved.clone());
        Ok(resolved)
    }

    /// Where this track's sound is on disk, fetching and decrypting it the first time. Takes the
    /// shared handle because the one-download-per-track cell has to outlive this call.
    pub async fn audio(self: Arc<Self>, id: &str) -> Result<PathBuf, Error> {
        if !enabled() {
            return Err(Error::Off);
        }
        if !is_track_id(id) {
            return Err(Error::Unavailable("not a Spotify track id".into()));
        }
        let resolved = self.resolve(id).await?;
        if resolved.path.is_file() {
            return Ok(resolved.path);
        }
        let key = id.to_owned();
        let cell = self.pending.lock().await.entry(key.clone()).or_insert_with(|| Arc::new(Default::default())).clone();
        let me = self.clone();
        let id = id.to_owned();
        let got = cell.get_or_init(move || async move { me.fetch(&id).await.map_err(|e| e.to_string()) }).await.clone();
        // Settled either way: a success is on disk now, and a failure must be tried again next time
        // rather than remembered until the app restarts. Only this cell, not one made since.
        let mut pending = self.pending.lock().await;
        if pending.get(&key).is_some_and(|c| Arc::ptr_eq(c, &cell)) {
            pending.remove(&key);
        }
        got.map_err(Error::Unavailable)
    }

    async fn fetch(&self, id: &str) -> Result<PathBuf, Error> {
        let resolved = self.resolve(id).await?;
        let session = self.session().await?;
        let track = SpotifyId::from_base62(id).map_err(|e| Error::Unavailable(e.to_string()))?;
        let key: AudioKey = session.audio_key().request(track, resolved.file).await.map_err(|e| Error::Unavailable(e.to_string()))?;
        let file = AudioFile::open(&session, resolved.file, bitrate(resolved.format)).await.map_err(|e| Error::Unavailable(e.to_string()))?;
        let path = resolved.path.clone();
        let written = path.clone();
        // The read loop waits on a condvar inside librespot, so it cannot run on an async thread.
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let mut decrypt = AudioDecrypt::new(Some(key), file);
            let temp = written.with_extension("part");
            let mut out = fs::File::create(&temp).map_err(|e| e.to_string())?;
            let mut buf = vec![0u8; READ_CHUNK];
            loop {
                let n = decrypt.read(&mut buf).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            }
            out.flush().map_err(|e| e.to_string())?;
            drop(out);
            fs::rename(&temp, &written).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| Error::Unavailable(e.to_string()))?
        .map_err(Error::Unavailable)?;
        Ok(path)
    }

    /// How the file is described to the webview, for the id being asked for.
    pub async fn mime(&self, id: &str) -> Option<&'static str> {
        let i = self.inner.lock().await;
        let r = i.tracks.get(id)?;
        container(r.format).map(|(_, mime)| mime)
    }
}

/// Spotify ids are 22 base62 characters; anything else is not worth a request.
pub fn is_track_id(id: &str) -> bool {
    id.len() == 22 && id.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// A track's cached copy, and the copies of tracks no longer in the library of anything: pruned
/// oldest-first so the cache cannot grow without bound.
pub fn prune(dir: &Path, max: u64) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut files: Vec<(std::time::SystemTime, u64, PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            let meta = e.metadata().ok()?;
            if !meta.is_file() || path.extension().and_then(|e| e.to_str()) == Some("part") {
                return None;
            }
            Some((meta.modified().ok()?, meta.len(), path))
        })
        .collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    if total <= max {
        return;
    }
    // Oldest first: the copies played most recently are the likeliest to be played again.
    files.sort_by_key(|f| f.0);
    for (_, len, path) in files {
        if total <= max {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total -= len;
        }
    }
}
