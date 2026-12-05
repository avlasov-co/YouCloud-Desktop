//! The local music index: which files count, what their tags say, ids that stay put, the cache,
//! folder covers, and the Range and folder checks the loopback and Settings rely on.

use std::{collections::HashMap, fs, path::Path};

use lofty::{config::WriteOptions, prelude::*, tag::{Tag, TagType}};
use youcloud_desktop::local_music::{parse_range, scan, track_id, valid_folder, wav, Art, Library};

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
fn one_file_has_one_id_however_its_path_is_spelled() {
    assert_eq!(track_id(Path::new("/music/a.mp3")), track_id(Path::new("/music/a.mp3")));
    assert_ne!(track_id(Path::new("/music/a.mp3")), track_id(Path::new("/music/b.mp3")));
}

#[cfg(windows)]
#[test]
fn a_windows_path_keeps_its_id_whatever_spelling_it_arrives_in() {
    // Windows says `\` where a hand-joined path says `/`, and does not care which letters are
    // upper case. Both spellings are the same file, so they must not become two library entries —
    // which is what happened when the id was hashed from the raw bytes.
    let a = track_id(Path::new(r"C:\music\Band\01.wav"));
    assert_eq!(a, track_id(Path::new(r"C:/music/Band/01.wav")), "a separator must not make a second track");
    assert_eq!(a, track_id(Path::new(r"C:\MUSIC\band\01.wav")), "case must not make a second track");
}

#[cfg(unix)]
#[test]
fn a_backslash_is_part_of_a_name_on_unix() {
    // The reverse half: on a system that allows `\` in a name, two names differing by one are two
    // files, and must not be folded together the way Windows paths are.
    assert_ne!(track_id(Path::new("/music/a\\b.mp3")), track_id(Path::new("/music/a/b.mp3")));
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
    let folder = valid_folder(dir.path()).unwrap();
    assert_eq!(folder.canonicalize().unwrap(), dir.path().canonicalize().unwrap());
    assert!(!folder.to_string_lossy().starts_with(r"\\?\"), "no verbatim prefix: {folder:?}");
    assert!(valid_folder(Path::new("relative/music")).is_err());
    assert!(valid_folder(&dir.path().join("missing")).is_err());
    assert!(valid_folder(Path::new("/")).is_err(), "not a whole disk");
    let file = dir.path().join("f.wav");
    fs::write(&file, wav(1)).unwrap();
    assert!(valid_folder(&file).is_err(), "a file isn't a folder");
}

#[test]
fn a_scan_says_what_the_file_actually_is() {
    // The badge and the decode decision read the header, not the extension, so a plain PCM WAV has
    // to come out of the scan as PCM and lossless rather than as an unknown file.
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    song(&root.join("Band/LP/01 one.wav"), 3, Some("One"), Some("Band"), Some("LP"), Some(1));

    let found = scan(&[root.to_path_buf()], &HashMap::new());
    assert_eq!(found.len(), 1);
    let t = &found[0];
    assert_eq!(t.codec, "pcm", "a WAV holds uncompressed PCM");
    assert!(t.lossless, "uncompressed PCM loses nothing");
    assert_eq!(t.bits, Some(16));
    assert_eq!(t.rate, Some(8_000), "the WAV helper writes 8 kHz");
    assert_eq!(t.channels, Some(1));
}

#[tokio::test]
async fn a_track_decodes_to_a_wav_the_loopback_can_serve() {
    // `lo-dec/<id>` asks for this: the file's own PCM, kept so a seek costs nothing.
    let dir = tempfile::tempdir().unwrap();
    let home = dir.path().join("home");
    let music = dir.path().join("music");
    fs::create_dir_all(&music).unwrap();
    let file = music.join("one.wav");
    fs::write(&file, wav(2)).unwrap();

    fs::create_dir_all(&home).unwrap();
    fs::write(home.join("local-music.json"), serde_json::to_vec(&serde_json::json!({ "folders": [music] })).unwrap()).unwrap();
    let lib = std::sync::Arc::new(Library::default());
    lib.load(home);
    assert_eq!(lib.rescan().await, 1, "the folder is indexed");

    let id = track_id(&file);
    let track = lib.get(&id).expect("the indexed track");
    assert!(track.lossless, "a WAV is lossless, so the site knows to ask for the decode only when the webview lacks PCM");
    let wav_path = lib.decode(&id).expect("a decode");
    assert_eq!(wav_path.extension().and_then(|s| s.to_str()), Some("wav"));
    let bytes = fs::read(&wav_path).unwrap();
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WAVE");
    assert!(bytes.len() > 44, "there is sound after the header");
    // Asking again takes the cache: the same file, not a second copy.
    assert_eq!(lib.decode(&id).unwrap(), wav_path);
    assert!(lib.decode("lo:t:does-not-exist").is_none(), "an unknown id decodes to nothing");
}
