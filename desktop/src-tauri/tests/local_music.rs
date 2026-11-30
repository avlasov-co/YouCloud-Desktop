//! The local music index: which files count, what their tags say, ids that stay put, the cache,
//! folder covers, and the Range and folder checks the loopback and Settings rely on.

use std::{collections::HashMap, fs, path::Path};

use lofty::{config::WriteOptions, prelude::*, tag::{Tag, TagType}};
use youcloud_desktop::local_music::{parse_range, scan, track_id, valid_folder, wav, Art};

/// A silent PCM WAV of [secs] seconds, tagged with what's given.
fn song(path: &Path, secs: u32, title: Option<&str>, artist: Option<&str>, album: Option<&str>, track: Option<u32>) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, wav(secs)).unwrap();
    if title.is_none() && artist.is_none() && album.is_none() {
        return;
    }
    let mut tag = Tag::new(TagType::RiffInfo);
    if let Some(t) = title {
        tag.set_title(t.into());
    }
    if let Some(a) = artist {
        tag.set_artist(a.into());
    }
    if let Some(a) = album {
        tag.set_album(a.into());
    }
    if let Some(n) = track {
        tag.set_track(n);
    }
    tag.save_to_path(path, WriteOptions::default()).unwrap();
}

#[test]
fn finds_audio_and_reads_tags() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    song(&root.join("Band/LP/01 one.wav"), 3, Some("One"), Some("Band"), Some("LP"), Some(1));
    song(&root.join("Band/LP/02 two.wav"), 2, Some("Two"), Some("Band"), Some("LP"), Some(2));
    song(&root.join("loose/Безымянная песня.wav"), 1, None, None, None, None);
    fs::write(root.join("Band/LP/notes.txt"), "not music").unwrap();
    song(&root.join(".hidden/secret.wav"), 1, Some("Hidden"), None, None, None);

    let mut found = scan(&[root.to_path_buf()], &HashMap::new());
    found.sort_by(|a, b| a.title.cmp(&b.title));
    let titles: Vec<&str> = found.iter().map(|t| t.title.as_str()).collect();
    assert_eq!(titles, ["One", "Two", "Безымянная песня"], "audio only, hidden folders skipped, a tag-less file named by its file");

    let one = &found[0];
    assert_eq!(one.artists, ["Band"]);
    assert_eq!(one.album, "LP");
    assert_eq!(one.track_no, Some(1));
    assert_eq!(one.duration_ms, 3000);
    assert_eq!(one.id, track_id(&root.join("Band/LP/01 one.wav")));
    let loose = &found[2];
    assert!(loose.artists.is_empty());
    assert_eq!(loose.album, "loose", "no album tag: the folder's name");
}

#[test]
fn ids_are_stable_and_per_path() {
    let a = track_id(Path::new("/music/a.mp3"));
    assert_eq!(a, track_id(Path::new("/music/a.mp3")));
    assert_ne!(a, track_id(Path::new("/music/b.mp3")));
    assert!(a.starts_with("lo:t:") && a.len() == 5 + 16 && a[5..].bytes().all(|b| b.is_ascii_hexdigit()));
    assert_ne!(track_id(Path::new("/музыка/песня.mp3")), track_id(Path::new("/музыка/песня2.mp3")));
}

#[test]
fn unchanged_files_come_from_the_cache() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.wav");
    song(&path, 1, Some("Real"), None, None, None);
    let first = scan(&[dir.path().to_path_buf()], &HashMap::new());
    let mut cached = first[0].clone();
    cached.title = "From cache".into();
    let cache = HashMap::from([(path.clone(), cached)]);
    assert_eq!(scan(&[dir.path().to_path_buf()], &cache)[0].title, "From cache", "same mtime and size: not read again");
    song(&path, 2, Some("Changed"), None, None, None);
    assert_eq!(scan(&[dir.path().to_path_buf()], &cache)[0].title, "Changed", "a changed file is read again");
}

#[test]
fn folder_covers_stand_in() {
    let dir = tempfile::tempdir().unwrap();
    song(&dir.path().join("A/x.wav"), 1, Some("X"), None, None, None);
    fs::write(dir.path().join("A/Folder.jpg"), b"\xff\xd8\xff").unwrap();
    song(&dir.path().join("B/y.wav"), 1, Some("Y"), None, None, None);
    let mut found = scan(&[dir.path().to_path_buf()], &HashMap::new());
    found.sort_by(|a, b| a.title.cmp(&b.title));
    assert_eq!(found[0].art, Art::File(dir.path().join("A/Folder.jpg")));
    assert_eq!(found[1].art, Art::None);
}

#[test]
fn ranges() {
    assert_eq!(parse_range("bytes=0-99", 1000), Ok((0, 99)));
    assert_eq!(parse_range("bytes=500-", 1000), Ok((500, 999)));
    assert_eq!(parse_range("bytes=-100", 1000), Ok((900, 999)));
    assert_eq!(parse_range("bytes=900-5000", 1000), Ok((900, 999)), "an end past the file is the file's end");
    for bad in ["bytes=1000-", "bytes=5-2", "items=0-1", "bytes=0-1,5-6", "bytes=-0", "bytes=x-"] {
        assert!(parse_range(bad, 1000).is_err(), "{bad}");
    }
}

#[test]
fn folders_are_checked() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(valid_folder(dir.path()).unwrap(), dir.path().canonicalize().unwrap());
    assert!(valid_folder(Path::new("relative/music")).is_err());
    assert!(valid_folder(&dir.path().join("missing")).is_err());
    assert!(valid_folder(Path::new("/")).is_err(), "not a whole disk");
    let file = dir.path().join("f.wav");
    fs::write(&file, wav(1)).unwrap();
    assert!(valid_folder(&file).is_err(), "a file isn't a folder");
}
