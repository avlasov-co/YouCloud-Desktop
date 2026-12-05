//! The listener's own music files: folders they add are scanned, tags read with lofty, and each
//! file gets an id (`lo:t:<16 hex>`) the site plays it by, from the app's loopback (loopback.rs) —
//! the site never sees a path. Unchanged files (same modification time and size) come from the
//! cache kept beside the folder list, so a rescan reads only what changed.
//!
//! The features are those of a desktop music library such as Harmonoid's (a library and tag reader,
//! folder pictures standing in for covers); none of Harmonoid's code is used — its license, PolyForm
//! Strict 1.0.0, allows no derivative works.

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

use lofty::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::{app::AppState, bridge::Answer};

/// What the webviews play, as files: by extension.
pub const AUDIO: [&str; 8] = ["mp3", "m4a", "aac", "flac", "wav", "ogg", "oga", "opus"];
const COVERS: [&str; 4] = ["cover", "folder", "front", "album"];
const PICTURES: [&str; 3] = ["jpg", "jpeg", "png"];
const MAX_DEPTH: usize = 12;
const MAX_FILES: usize = 50_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum Art {
    None,
    /// A picture in the file's tags.
    Embedded,
    /// A picture beside it: cover.jpg, folder.jpg, front.png…
    File(PathBuf),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LocalTrack {
    pub id: String,
    pub path: PathBuf,
    pub title: String,
    pub artists: Vec<String>,
    pub album: String,
    pub album_artist: Option<String>,
    pub track_no: Option<u32>,
    pub disc_no: Option<u32>,
    pub year: Option<u16>,
    pub duration_ms: u64,
    pub art: Art,
    /// Seconds since the epoch; with [size], what says the file is unchanged.
    pub mtime: u64,
    pub size: u64,
    /// What the file's own header says, read by [crate::audio_decode::probe] rather than guessed
    /// from the extension: an .m4a holds either lossy AAC or lossless ALAC. Defaults keep a cache
    /// written before these existed readable.
    #[serde(default)]
    pub codec: String,
    #[serde(default)]
    pub lossless: bool,
    #[serde(default)]
    pub bits: Option<u32>,
    #[serde(default)]
    pub rate: Option<u32>,
    #[serde(default)]
    pub channels: Option<u16>,
}

/// [path]'s id: FNV-1a 64 of its bytes, the same every run.
pub fn track_id(path: &Path) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in id_key(path).as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("lo:t:{h:016x}")
}

/// The bytes a track's id is hashed from. One file must keep one id however its path was spelled:
/// a folder added as `C:\music` and one added as `C:/music` are the same folder to Windows, and a
/// path built by joining says `/` where the one from `read_dir` says `\`. Hashed raw, the same
/// track gets two ids and stops recognising its own library entry, its cover and its cache.
/// Windows neither distinguishes separators nor case, so both are settled here.
fn id_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if cfg!(windows) {
        raw.replace('\\', "/").to_lowercase()
    } else {
        raw.into_owned()
    }
}

fn is_audio(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| AUDIO.contains(&e.to_ascii_lowercase().as_str()))
}

fn hidden(path: &Path) -> bool {
    path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with('.'))
}

/// Every audio file under [folders], read or taken from [cache].
pub fn scan(folders: &[PathBuf], cache: &HashMap<PathBuf, LocalTrack>) -> Vec<LocalTrack> {
    let mut files = Vec::new();
    for f in folders {
        walk(f, 0, &mut files);
    }
    files.sort();
    files.dedup();
    let mut covers: HashMap<PathBuf, Option<PathBuf>> = HashMap::new();
    files
        .into_iter()
        .filter_map(|path| {
            let meta = fs::metadata(&path).ok()?;
            let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
            let size = meta.len();
            if let Some(known) = cache.get(&path).filter(|k| k.mtime == mtime && k.size == size) {
                return Some(known.clone());
            }
            let dir = path.parent()?.to_path_buf();
            let cover = covers.entry(dir.clone()).or_insert_with(|| folder_cover(&dir)).clone();
            Some(read(path, mtime, size, cover))
        })
        .collect()
}

fn walk(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > MAX_DEPTH || out.len() >= MAX_FILES {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        // Links are skipped: a link back up the tree would never end.
        let Ok(kind) = entry.file_type() else { continue };
        if hidden(&path) || kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            walk(&path, depth + 1, out);
        } else if kind.is_file() && is_audio(&path) {
            out.push(path);
            if out.len() >= MAX_FILES {
                return;
            }
        }
    }
}

/// A picture beside the files that stands for their album.
fn folder_cover(dir: &Path) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    let mut found: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            let stem = p.file_stem().and_then(|s| s.to_str()).map(str::to_ascii_lowercase);
            let ext = p.extension().and_then(|s| s.to_str()).map(str::to_ascii_lowercase);
            matches!((stem, ext), (Some(s), Some(e)) if COVERS.contains(&s.as_str()) && PICTURES.contains(&e.as_str()))
        })
        .collect();
    found.sort();
    found.into_iter().next()
}

/// Several artists where the tag holds several values, or one value lists them with "; " or " / ".
/// "Simon & Garfunkel" stays one artist.
fn artists(values: Vec<String>) -> Vec<String> {
    let list: Vec<String> = if values.len() > 1 { values } else { values.into_iter().flat_map(|v| v.split("; ").flat_map(|p| p.split(" / ")).map(str::to_owned).collect::<Vec<_>>()).collect() };
    list.into_iter().map(|a| a.trim().to_owned()).filter(|a| !a.is_empty()).collect()
}

fn read(path: PathBuf, mtime: u64, size: u64, cover: Option<PathBuf>) -> LocalTrack {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_owned();
    let folder = path.parent().and_then(|p| p.file_name()).and_then(|s| s.to_str()).unwrap_or("").to_owned();
    let mut t = LocalTrack {
        id: track_id(&path),
        title: stem,
        artists: Vec::new(),
        album: folder,
        album_artist: None,
        track_no: None,
        disc_no: None,
        year: None,
        duration_ms: 0,
        art: cover.clone().map(Art::File).unwrap_or(Art::None),
        mtime,
        size,
        codec: String::new(),
        lossless: false,
        bits: None,
        rate: None,
        channels: None,
        path,
    };
    // lofty reads tags; Symphonia reads the stream itself, which is where the codec, the rate and
    // the bit depth actually live. A file either can be read without the other.
    if let Some(info) = crate::audio_decode::probe(&t.path) {
        t.codec = info.codec;
        t.lossless = info.lossless;
        t.bits = info.bits;
        t.rate = info.sample_rate;
        t.channels = info.channels;
    }
    // A file lofty can't read still plays, if the webview can: it is listed by its name.
    let Ok(file) = lofty::read_from_path(&t.path) else { return t };
    t.duration_ms = file.properties().duration().as_millis() as u64;
    let Some(tag) = file.primary_tag().or_else(|| file.first_tag()) else { return t };
    if let Some(title) = tag.title().filter(|s| !s.trim().is_empty()) {
        t.title = title.trim().to_owned();
    }
    t.artists = artists(tag.get_strings(ItemKey::TrackArtist).map(str::to_owned).collect());
    if t.artists.is_empty() {
        t.artists = artists(tag.artist().map(|a| vec![a.into_owned()]).unwrap_or_default());
    }
    if let Some(album) = tag.album().filter(|s| !s.trim().is_empty()) {
        t.album = album.trim().to_owned();
    }
    t.album_artist = tag.get_string(ItemKey::AlbumArtist).map(str::trim).filter(|s| !s.is_empty()).map(str::to_owned);
    t.track_no = tag.track();
    t.disc_no = tag.disk();
    t.year = tag.date().map(|d| d.year);
    if !tag.pictures().is_empty() {
        t.art = Art::Embedded;
    }
    t
}

/// The byte range a `Range` header asks of a file [len] long: (first, last), inclusive. One range
/// only; anything else, or past the end, is Err (416).
pub fn parse_range(header: &str, len: u64) -> Result<(u64, u64), ()> {
    let spec = header.strip_prefix("bytes=").ok_or(())?.trim();
    if spec.contains(',') || len == 0 {
        return Err(());
    }
    let (a, b) = spec.split_once('-').ok_or(())?;
    let (first, last) = if a.is_empty() {
        let n: u64 = b.parse().map_err(|_| ())?;
        if n == 0 {
            return Err(());
        }
        (len.saturating_sub(n), len - 1)
    } else {
        let first: u64 = a.parse().map_err(|_| ())?;
        let last = if b.is_empty() { len - 1 } else { b.parse::<u64>().map_err(|_| ())?.min(len - 1) };
        (first, last)
    };
    if first >= len || first > last {
        return Err(());
    }
    Ok((first, last))
}

/// A folder the listener may add: absolute, there, a folder, not a whole disk.
pub fn valid_folder(p: &Path) -> Result<PathBuf, String> {
    if !p.is_absolute() {
        return Err("Нужен полный путь к папке".into());
    }
    let real = plain(p.canonicalize().map_err(|_| "Такой папки нет".to_string())?);
    if !real.is_dir() {
        return Err("Это не папка".into());
    }
    if real.parent().is_none() {
        return Err("Целый диск не подойдёт — выбери папку с музыкой".into());
    }
    Ok(real)
}

/// [p] without the `\\?\` prefix Windows' canonicalize puts on every path: a folder is kept, shown
/// and compared (with the system's Music folder) as `C:\Music`, the way the listener knows it.
fn plain(p: PathBuf) -> PathBuf {
    if cfg!(windows) {
        if let Some(rest) = p.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
            // Only a drive path: `\\?\UNC\…` and other device paths keep the prefix they need.
            if rest.as_bytes().get(1) == Some(&b':') {
                return PathBuf::from(rest);
            }
        }
    }
    p
}

/// [secs] seconds of silence as a PCM WAV (8 kHz, mono, 16-bit): self-tests' music.
pub fn wav(secs: u32) -> Vec<u8> {
    let data_len = secs * 8000 * 2;
    let mut v = Vec::with_capacity(44 + data_len as usize);
    v.extend_from_slice(b"RIFF");
    v.extend_from_slice(&(36 + data_len).to_le_bytes());
    v.extend_from_slice(b"WAVEfmt ");
    v.extend_from_slice(&16u32.to_le_bytes());
    v.extend_from_slice(&1u16.to_le_bytes()); // PCM
    v.extend_from_slice(&1u16.to_le_bytes()); // mono
    v.extend_from_slice(&8000u32.to_le_bytes());
    v.extend_from_slice(&16000u32.to_le_bytes()); // bytes per second
    v.extend_from_slice(&2u16.to_le_bytes()); // block align
    v.extend_from_slice(&16u16.to_le_bytes()); // bits
    v.extend_from_slice(b"data");
    v.extend_from_slice(&data_len.to_le_bytes());
    v.resize(44 + data_len as usize, 0);
    v
}

// ------------------------------------------------------------------------------- the app's library

/// The folders, the index by id, and where both are kept.
#[derive(Default)]
pub struct Library {
    folders: std::sync::Mutex<Vec<PathBuf>>,
    tracks: std::sync::RwLock<HashMap<String, LocalTrack>>,
    /// The folder the lists are kept in; set once the app knows it (load).
    home: std::sync::Mutex<Option<PathBuf>>,
    /// One scan at a time.
    scanning: tokio::sync::Mutex<()>,
}

#[derive(Serialize, Deserialize, Default)]
struct Saved {
    folders: Vec<PathBuf>,
}

const FOLDERS_FILE: &str = "local-music.json";
const CACHE_FILE: &str = "local-library.json";
/// Decoded PCM lives in `decoded/` beside those, and is thrown away oldest-first past this. A
/// decoded 24-bit/96 kHz track is hundreds of megabytes, so the cache is a cache and not a copy of
/// the library.
const MAX_DECODED: u64 = 4 << 30;

impl Library {
    /// The track [id] names, if it is in the library.
    pub fn get(&self, id: &str) -> Option<LocalTrack> {
        self.tracks.read().unwrap().get(id).cloned()
    }

    fn folders(&self) -> Vec<PathBuf> {
        self.folders.lock().unwrap().clone()
    }

    /// Reads the folder list and the cache kept in [home] (the app's config folder).
    pub fn load(&self, home: PathBuf) {
        let saved: Saved = fs::read(home.join(FOLDERS_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let cached: Vec<LocalTrack> = fs::read(home.join(CACHE_FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        // Folders saved by a build that kept Windows' `\\?\` prefix are read the plain way too.
        *self.folders.lock().unwrap() = saved.folders.into_iter().map(plain).collect();
        *self.tracks.write().unwrap() = cached.into_iter().map(|t| (t.id.clone(), t)).collect();
        *self.home.lock().unwrap() = Some(home);
    }

    fn save(&self) {
        let Some(dir) = self.home.lock().unwrap().clone() else { return };
        let _ = fs::create_dir_all(&dir);
        let folders = Saved { folders: self.folders() };
        let tracks: Vec<LocalTrack> = self.tracks.read().unwrap().values().cloned().collect();
        if let Ok(b) = serde_json::to_vec_pretty(&folders) {
            let _ = fs::write(dir.join(FOLDERS_FILE), b);
        }
        if let Ok(b) = serde_json::to_vec(&tracks) {
            let _ = fs::write(dir.join(CACHE_FILE), b);
        }
    }

    /// Scans the folders again (off the async threads), keeping what is unchanged. The number of tracks.
    pub async fn rescan(self: &std::sync::Arc<Self>) -> usize {
        let _one = self.scanning.lock().await;
        let folders = self.folders();
        let cache: HashMap<PathBuf, LocalTrack> = self.tracks.read().unwrap().values().map(|t| (t.path.clone(), t.clone())).collect();
        let found = tokio::task::spawn_blocking(move || scan(&folders, &cache)).await.unwrap_or_default();
        let n = found.len();
        *self.tracks.write().unwrap() = found.into_iter().map(|t| (t.id.clone(), t)).collect();
        self.save();
        n
    }

    /// Where decoded PCM is kept, once the app knows its folder.
    fn decode_dir(&self) -> Option<PathBuf> {
        Some(self.home.lock().unwrap().clone()?.join("decoded"))
    }

    /// The track [id] as PCM WAV: what a webview without the file's codec plays instead, so a
    /// lossless file is heard rather than skipped. The decode is kept, so seeking costs nothing.
    pub fn decode(&self, id: &str) -> Option<PathBuf> {
        let t = self.get(id)?;
        let dir = self.decode_dir()?;
        // Track ids hold colons, which a Windows filename cannot.
        let out = crate::audio_decode::decode_to_wav(&t.path, &dir, &t.id.replace(':', "-")).ok()?;
        prune_decoded(&dir, MAX_DECODED, &out.path);
        Some(out.path)
    }

    fn summary(&self) -> Value {
        let mut list: Vec<LocalTrack> = self.tracks.read().unwrap().values().cloned().collect();
        list.sort_by(|a, b| a.path.cmp(&b.path));
        let tracks: Vec<Value> = list
            .iter()
            .map(|t| {
                serde_json::json!({
                    "id": t.id, "title": t.title, "artists": t.artists, "album": t.album, "albumArtist": t.album_artist,
                    "trackNo": t.track_no, "discNo": t.disc_no, "year": t.year,
                    "duration": (t.duration_ms + 500) / 1000, "added": t.mtime, "art": t.art != Art::None,
                    "codec": t.codec, "lossless": t.lossless, "bits": t.bits, "rate": t.rate, "channels": t.channels,
                })
            })
            .collect();
        serde_json::json!({ "tracks": tracks })
    }
}

/// Deletes the oldest decodes until the cache fits in [max] bytes, never touching [keep]: the one
/// just asked for may be an old cache hit, and deleting it would fail the play it exists to serve.
fn prune_decoded(dir: &Path, max: u64, keep: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut files: Vec<(u64, PathBuf, u64)> = entries
        .flatten()
        .filter_map(|e| {
            let path = e.path();
            if path.extension().and_then(|s| s.to_str()) != Some("wav") {
                return None;
            }
            if path == keep {
                return None;
            }
            let meta = e.metadata().ok()?;
            let when = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
            Some((when, path, meta.len()))
        })
        .collect();
    files.sort();
    let mut total: u64 = files.iter().map(|f| f.2).sum();
    for (_, path, len) in files {
        if total <= max {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total -= len;
        }
    }
}

/// The content type a file is served with, by its extension.
pub fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).as_deref() {
        Some("mp3") => "audio/mpeg",
        Some("m4a") => "audio/mp4",
        Some("aac") => "audio/aac",
        Some("flac") => "audio/flac",
        Some("wav") => "audio/wav",
        Some("ogg" | "oga") => "audio/ogg",
        Some("opus") => "audio/ogg; codecs=opus",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        _ => "application/octet-stream",
    }
}

/// [t]'s cover: its embedded picture's bytes and type, or the folder picture's.
pub fn cover(t: &LocalTrack) -> Option<(Vec<u8>, String)> {
    match &t.art {
        Art::None => None,
        Art::File(p) => fs::read(p).ok().map(|b| (b, content_type(p).to_owned())),
        Art::Embedded => {
            let file = lofty::read_from_path(&t.path).ok()?;
            let tag = file.primary_tag().or_else(|| file.first_tag())?;
            let pic = tag.pictures().first()?;
            let mime = pic.mime_type().map(|m| m.as_str().to_owned()).unwrap_or_else(|| "image/jpeg".into());
            Some((pic.data().to_vec(), mime))
        }
    }
}

fn library(app: &AppHandle) -> std::sync::Arc<Library> {
    app.state::<AppState>().local.clone()
}

/// The folder a typed path names, in a self-test any; otherwise as valid_folder allows.
fn folder_arg(args: Option<&Value>) -> Result<PathBuf, String> {
    let raw = args.and_then(|a| a.get("path")).and_then(Value::as_str).map(str::trim).unwrap_or("");
    if raw.is_empty() {
        return Err("Укажи папку".into());
    }
    valid_folder(Path::new(raw))
}

/// The `yc_call` names this module answers; None for others.
pub async fn call(app: &AppHandle, name: &str, args: Option<&Value>) -> Option<Answer> {
    let lib = library(app);
    Some(match name {
        "lo-folders" => {
            let folders = lib.folders();
            // The system's Music folder, offered while it isn't added.
            let suggested = app.path().audio_dir().ok().filter(|d| d.is_dir() && !folders.iter().any(|f| f == d));
            Answer::value(serde_json::json!({ "folders": folders, "suggested": suggested }))
        }
        "lo-add-folder" => match folder_arg(args) {
            Ok(dir) => {
                {
                    let mut folders = lib.folders.lock().unwrap();
                    if !folders.contains(&dir) {
                        folders.push(dir);
                    }
                }
                Answer::value(serde_json::json!({ "count": lib.rescan().await }))
            }
            Err(e) => Answer::error(e),
        },
        "lo-remove-folder" => {
            let raw = args.and_then(|a| a.get("path")).and_then(Value::as_str).unwrap_or("");
            let path = Path::new(raw);
            let canonical = valid_folder(path).ok();
            {
                let mut folders = lib.folders.lock().unwrap();
                if let Some(index) = folders.iter().position(|folder| folder == path) {
                    folders.remove(index);
                } else if let Some(canonical) = canonical {
                    folders.retain(|folder| *folder != canonical);
                }
            }
            Answer::value(serde_json::json!({ "count": lib.rescan().await }))
        }
        "lo-scan" => Answer::value(serde_json::json!({ "count": lib.rescan().await })),
        "lo-library" => Answer::value(lib.summary()),
        _ => return None,
    })
}
