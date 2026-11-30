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
}

/// [path]'s id: FNV-1a 64 of its bytes, the same every run.
pub fn track_id(path: &Path) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in path.as_os_str().as_encoded_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    format!("lo:t:{h:016x}")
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
        path,
    };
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
    let real = p.canonicalize().map_err(|_| "Такой папки нет".to_string())?;
    if !real.is_dir() {
        return Err("Это не папка".into());
    }
    if real.parent().is_none() {
        return Err("Целый диск не подойдёт — выбери папку с музыкой".into());
    }
    Ok(real)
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
