//! The extension store: what counts as a folder, what a manifest is allowed to name, what the
//! listener's switches do to it, and which names are refused before they reach a path or a URL.

use std::fs;

use youcloud_desktop::extensions::{safe_name, safe_rel, split_repo, Extensions};

fn write_manifest(dir: &std::path::Path, folder: &str, body: &str) {
    let at = dir.join(folder);
    fs::create_dir_all(&at).unwrap();
    fs::write(at.join("manifest.json"), body).unwrap();
}

#[test]
fn folder_names_that_are_not_folder_names() {
    assert_eq!(safe_name("shadowify").as_deref(), Some("shadowify"));
    assert_eq!(safe_name("Full-Random-Album_Art.1").as_deref(), Some("Full-Random-Album_Art.1"));
    // Anything that could escape the extensions folder, or hide inside a URL, is refused.
    for bad in ["", ".", "..", "../evil", "a/b", "a\\b", "with space", "тест", "a:b", &"x".repeat(65)] {
        assert_eq!(safe_name(bad), None, "{bad:?} is not a folder name");
    }
}

#[test]
fn manifest_paths_stay_inside_the_folder() {
    assert_eq!(safe_rel("main.js"), Some(std::path::PathBuf::from("main.js")));
    assert_eq!(safe_rel("./dist/main.js"), Some(std::path::PathBuf::from("dist/main.js")));
    assert_eq!(safe_rel("usercss.css"), Some(std::path::PathBuf::from("usercss.css")));
    assert_eq!(safe_rel("~/x"), Some(std::path::PathBuf::from("~/x")), "a tilde is a filename here, not a home directory");
    for bad in ["", "..", "../outside.js", "/etc/passwd", "a/../../b"] {
        assert_eq!(safe_rel(bad), None, "{bad:?} is not inside the folder");
    }
}

#[test]
fn only_owner_slash_repo_is_a_source() {
    assert_eq!(split_repo("spicetify/shadowify").unwrap(), ("spicetify".into(), "shadowify".into()));
    assert_eq!(split_repo("  some-owner/some_repo.js  ").unwrap(), ("some-owner".into(), "some_repo.js".into()));
    for bad in ["", "solo", "a/b/c", "../x", "owner/re po", "owner/re?po", "owner/", "/repo"] {
        assert_eq!(split_repo(bad), None, "{bad:?} is not a repository");
    }
}

#[test]
fn lists_only_real_extensions_and_reports_broken_ones() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let store = Extensions::new(root.to_path_buf());

    write_manifest(root, "good", r#"{"name":"Good","description":"d","main":"main.js","usercss":"usercss.css","tags":["a","b"]}"#);
    fs::write(root.join("good/main.js"), "//").unwrap();
    fs::write(root.join("good/usercss.css"), "x{}").unwrap();
    // Named by the manifest and absent: reported, and the extension will not be loaded.
    write_manifest(root, "missing-file", r#"{"name":"Missing","main":"gone.js"}"#);
    // Not JSON at all.
    write_manifest(root, "not-json", "{ this is not json");
    // No manifest: not an extension, so it is not listed at all.
    fs::create_dir_all(root.join("just-a-folder")).unwrap();
    fs::write(root.join("stray.txt"), "x").unwrap();

    let listed = store.list();
    let folders: Vec<&str> = listed.iter().map(|e| e.folder.as_str()).collect();
    assert_eq!(folders, ["good", "missing-file", "not-json"], "a folder without a manifest is not an extension");

    let good = listed.iter().find(|e| e.folder == "good").unwrap();
    assert_eq!(good.manifest.name, "Good");
    assert_eq!(good.manifest.tags.list(), vec!["a".to_string(), "b".to_string()], "tags come through as a list");
    assert!(good.problem.is_none(), "a complete extension has no problem");
    assert!(good.enabled, "a new extension is on");

    let missing = listed.iter().find(|e| e.folder == "missing-file").unwrap();
    let problem = missing.problem.clone().unwrap();
    assert!(problem.contains("gone.js"), "{problem}");
    assert!(listed.iter().find(|e| e.folder == "not-json").unwrap().problem.is_some());

    // The web side reads what it gets as JSON; the shape it depends on is this one.
    let json = good.json();
    assert_eq!(json["folder"], "good");
    assert_eq!(json["main"], "main.js");
    assert_eq!(json["enabled"], true);
    assert_eq!(json["problem"], serde_json::Value::Null);
}

#[test]
fn tags_written_as_one_string_still_read() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let store = Extensions::new(root.to_path_buf());
    write_manifest(root, "one-tag", r#"{"name":"One","tags":"utility"}"#);
    let listed = store.list();
    assert_eq!(listed[0].manifest.tags.list(), ["utility"]);
}

#[test]
fn switches_survive_a_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let store = Extensions::new(root.to_path_buf());
    write_manifest(root, "alpha", r#"{"name":"Alpha","main":"main.js"}"#);
    write_manifest(root, "beta", r#"{"name":"Beta","main":"main.js"}"#);
    fs::write(root.join("alpha/main.js"), "//").unwrap();
    fs::write(root.join("beta/main.js"), "//").unwrap();

    store.set_enabled("alpha", false).unwrap();
    let folders: Vec<String> = store.list().into_iter().filter(|e| !e.enabled).map(|e| e.folder).collect();
    assert_eq!(folders, ["alpha"]);

    // The switch is on disk, not in memory: a restart keeps it.
    let again = Extensions::new(root.to_path_buf());
    assert!(!again.list().iter().find(|e| e.folder == "alpha").unwrap().enabled);
    assert!(again.list().iter().find(|e| e.folder == "beta").unwrap().enabled);

    store.set_enabled("alpha", true).unwrap();
    assert!(store.list().iter().all(|e| e.enabled), "switching back on clears the record entirely");

    assert!(store.set_enabled("no-such-extension", false).is_err(), "nothing to switch");
    assert!(store.set_enabled("../escape", false).is_err());
}

#[test]
fn install_writes_only_what_was_asked_for() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let store = Extensions::new(root.to_path_buf());

    store
        .install(
            "fancy",
            vec![
                ("manifest.json".into(), br#"{"name":"Fancy","main":"main.js"}"#.to_vec()),
                ("main.js".into(), b"//".to_vec()),
                ("assets/icon.svg".into(), b"<svg/>".to_vec()),
            ],
        )
        .unwrap();
    assert!(root.join("fancy/manifest.json").is_file());
    assert!(root.join("fancy/assets/icon.svg").is_file());
    assert!(store.list().iter().any(|e| e.folder == "fancy" && e.enabled));

    // Installing again replaces rather than merges: a stale file cannot survive an update.
    store.install("fancy", vec![("manifest.json".into(), br#"{"name":"Fancy"}"#.to_vec())]).unwrap();
    assert!(!root.join("fancy/main.js").exists(), "the old files are gone");
    assert_eq!(store.list().len(), 1);

    // A file that names a path outside the extension is refused before anything is written.
    let before = fs::read_dir(root).unwrap().count();
    assert!(store.install("evil", vec![("../escape.js".into(), b"x".to_vec())]).is_err());
    assert!(!root.join("escape.js").exists());
    assert!(store.install("..", vec![]).is_err());
    assert_eq!(fs::read_dir(root).unwrap().count(), before, "a refused install leaves nothing behind");
}

#[test]
fn remove_takes_the_folder_and_the_switch() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let store = Extensions::new(root.to_path_buf());
    write_manifest(root, "doomed", r#"{"name":"Doomed"}"#);
    store.set_enabled("doomed", false).unwrap();
    assert!(fs::read_to_string(root.join("disabled.json")).unwrap().contains("doomed"));

    store.remove("doomed").unwrap();
    assert!(!root.join("doomed").exists());
    assert!(!fs::read_to_string(root.join("disabled.json")).unwrap().contains("doomed"), "no orphan switch");
    assert!(store.list().is_empty());
    // Removing what is not there is not an error, and cannot reach outside.
    store.remove("already-gone").unwrap();
    assert!(store.remove("../escape").is_err());
}

#[test]
fn a_file_is_only_served_from_inside() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let store = Extensions::new(root.to_path_buf());
    write_manifest(root, "has-files", r#"{"name":"Has","main":"main.js"}"#);
    fs::write(root.join("has-files/main.js"), "console.log(1)").unwrap();
    fs::write(root.join("secret.txt"), "no").unwrap();

    let (path, mime) = store.file("has-files", "main.js").unwrap();
    assert!(path.ends_with("has-files/main.js"));
    assert_eq!(mime, "text/javascript; charset=utf-8");
    assert_eq!(store.file("has-files", "main.js").unwrap().1, "text/javascript; charset=utf-8");
    assert_eq!(store.file("has-files", "x.css").map(|(_, m)| m), None);
    assert!(store.file("has-files", "../secret.txt").is_none(), "no reading beside the extension");
    assert!(store.file("has-files", "/etc/hosts").is_none());
    assert!(store.file("../", "secret.txt").is_none());
    assert!(store.file("has-files", "missing.js").is_none());
}
