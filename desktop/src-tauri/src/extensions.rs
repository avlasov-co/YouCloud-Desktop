//! Spicetify extensions, loaded by this app rather than by Spotify's client.
//!
//! A Spicetify extension is a folder with a `manifest.json` (name, description, `main` script,
//! optional `usercss`) and the files it names — the same shape Spicetify's own marketplace carries,
//! and the same one its index points at: a repository with the `spicetify-extension` topic, whose
//! manifest is fetched from raw.githubusercontent.com. So the marketplace needs no special client:
//! search GitHub for the topic, read the manifest, copy the files it names.
//!
//! What cannot be copied is the runtime. Spicetify extensions run inside Spotify's own client and
//! reach for `Spicetify.Player`, `Spicetify.Metadata` and Spotify's DOM. This app is a different
//! program with a different interface, so `web/src/lib/spicetify.ts` provides that surface over
//! YouCloud's own player: enough for the extensions that add a control, react to the track, or
//! restyle the page, and nothing for the ones that reach into Spotify's DOM — those are reported as
//! unsupported rather than loaded half-working.
//!
//! These are third-party scripts, run with this app's privileges, and they come from anywhere on
//! GitHub. So nothing is ever fetched or run without the listener asking for it by name: the folder
//! is scanned, never watched; the install command takes an explicit source; and the whole feature is
//! off until the listener turns it on in Settings.

use std::{
    fs,
    path::{Component, Path, PathBuf},
};

use serde::Deserialize;
use serde_json::Value;

use crate::app::AppState;

/// The topic Spicetify's marketplace searches for, and the file it reads in each repository.
pub const TOPIC: &str = "spicetify-extension";
pub const MANIFEST: &str = "manifest.json";

/// Only these two hosts are ever contacted for an extension: GitHub's API for the index, and its
/// raw host for the files. An extension's own code may of course fetch whatever it likes once the
/// listener has chosen to run it, but installing does not.
pub const HOSTS: [&str; 2] = ["api.github.com", "raw.githubusercontent.com"];

/// What a manifest says. Unknown fields are kept rather than rejected: extensions carry more than
/// this app needs (previews, readme paths, schemes), and a manifest that says more than expected is
/// normal, not an error.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Manifest {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub main: Option<String>,
    #[serde(default)]
    pub usercss: Option<String>,
    #[serde(default)]
    pub tags: Tags,
    /// Where the files came from, written by the install command: `owner/repo` and a branch.
    #[serde(default)]
    pub origin: Option<String>,
    #[serde(default)]
    pub branch: Option<String>,
}

/// Spicetify manifests give `tags` as a string or an array, and both are seen in the wild.
/// The empty case has to be tried last: an untagged enum takes the first variant that fits, and a
/// unit variant fits anything, so leading with it would swallow every real list of tags.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(untagged)]
pub enum Tags {
    One(String),
    Many(Vec<String>),
    #[default]
    None,
}

impl Tags {
    pub fn list(&self) -> Vec<String> {
        match self {
            Tags::None => vec![],
            Tags::One(t) => vec![t.clone()],
            Tags::Many(t) => t.clone(),
        }
    }
}

/// A manifest is only as good as the files it points at: a name that escapes the extension's own
/// folder, or an absolute path, is refused rather than served.
pub fn safe_rel(path: &str) -> Option<PathBuf> {
    let rel = Path::new(path);
    let mut out = PathBuf::new();
    for part in rel.components() {
        match part {
            Component::Normal(part) => out.push(part),
            Component::CurDir => {}
            _ => return None,
        }
    }
    (!out.as_os_str().is_empty()).then_some(out)
}

/// A folder name is a manifest name, and it ends up in a URL: keep it to something that needs no
/// escaping and cannot hide a path.
pub fn safe_name(name: &str) -> Option<String> {
    // No leading dot: that is "." and "..", and the app's own .staging, never an extension.
    let ok = !name.is_empty()
        && name.len() <= 64
        && !name.starts_with('.')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'));
    ok.then(|| name.to_owned())
}

/// One extension on disk: its folder, what its manifest says, and whether the listener wants it.
#[derive(Clone, Debug)]
pub struct Extension {
    pub folder: String,
    pub manifest: Manifest,
    pub enabled: bool,
    /// A manifest that did not parse, or named files that are not there. Reported, never loaded.
    pub problem: Option<String>,
}

impl Extension {
    pub fn json(&self) -> serde_json::Value {
        serde_json::json!({
            "folder": self.folder,
            "name": if self.manifest.name.is_empty() { self.folder.clone() } else { self.manifest.name.clone() },
            "description": self.manifest.description,
            "main": self.manifest.main,
            "usercss": self.manifest.usercss,
            "tags": self.manifest.tags.list(),
            "origin": self.manifest.origin,
            "enabled": self.enabled,
            "problem": self.problem,
        })
    }
}

/// The listener's extensions, on disk under the config folder.
pub struct Extensions {
    dir: PathBuf,
    /// Names the listener switched off. Kept in one small file rather than a marker per folder, so
    /// a folder copied in from elsewhere carries nothing of its own that this app has to trust.
    disabled: std::sync::Mutex<Vec<String>>,
}

impl Extensions {
    pub fn new(dir: PathBuf) -> Self {
        let disabled = fs::read_to_string(dir.join("disabled.json"))
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
            .unwrap_or_default();
        Self { dir, disabled: std::sync::Mutex::new(disabled) }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn is_enabled(&self, folder: &str) -> bool {
        !self.disabled.lock().unwrap().iter().any(|d| d == folder)
    }

    fn save_disabled(&self) -> Result<(), String> {
        let list = self.disabled.lock().unwrap().clone();
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        fs::write(self.dir.join("disabled.json"), serde_json::to_string(&list).unwrap()).map_err(|e| e.to_string())
    }

    /// Everything in the folder, in a stable order. A folder that is not an extension is skipped
    /// quietly (it is `disabled.json`, or something the listener put there themselves).
    pub fn list(&self) -> Vec<Extension> {
        let mut out = Vec::new();
        let Ok(entries) = fs::read_dir(&self.dir) else { return out };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(folder) = path.file_name().and_then(|n| n.to_str()).and_then(safe_name) else { continue };
            let (manifest, problem) = match fs::read(path.join(MANIFEST)) {
                Ok(bytes) => match serde_json::from_slice::<Manifest>(&bytes) {
                    Ok(m) => {
                        // Checked before `m` is moved out, so the borrow ends here.
                        let missing = [&m.main, &m.usercss]
                            .into_iter()
                            .flatten()
                            .find(|f| safe_rel(f).map(|r| path.join(r)).is_none_or(|p| !p.is_file()))
                            .cloned();
                        (m, missing.map(|f| format!("{f} is named by the manifest but is not in the folder")))
                    }
                    Err(e) => (Manifest::default(), Some(format!("{MANIFEST}: {e}"))),
                },
                Err(_) => continue,
            };
            out.push(Extension { folder, manifest, enabled: true, problem });
        }
        out.sort_by(|a, b| a.folder.cmp(&b.folder));
        for e in out.iter_mut() {
            e.enabled = self.is_enabled(&e.folder);
        }
        out
    }

    pub fn set_enabled(&self, folder: &str, on: bool) -> Result<(), String> {
        let folder = safe_name(folder).ok_or("not an extension folder name")?;
        if !self.dir.join(&folder).is_dir() {
            return Err("no extension with that name".into());
        }
        let mut list = self.disabled.lock().unwrap();
        list.retain(|d| d != &folder);
        if !on {
            list.push(folder);
        }
        drop(list);
        self.save_disabled()
    }

    /// A file of an extension, for the loopback to hand to the webview.
    pub fn file(&self, folder: &str, rel: &str) -> Option<(PathBuf, &'static str)> {
        let folder = safe_name(folder)?;
        let rel = safe_rel(rel)?;
        let path = self.dir.join(folder).join(rel);
        if !path.is_file() {
            return None;
        }
        let mime = mime_for(&path);
        Some((path, mime))
    }

    /// Where an extension's files came from, so the install command knows what to fetch: the
    /// marketplace gives `owner/repo`, and a branch may be named by the manifest or the repo.
    pub fn staging(&self) -> PathBuf {
        self.dir.join(".staging")
    }

    /// Put an extension in its folder. Files arrive already fetched and checked against the
    /// manifest, so this only writes what was asked for.
    pub fn install(&self, folder: &str, files: Vec<(String, Vec<u8>)>) -> Result<(), String> {
        let folder = safe_name(folder).ok_or("not a usable extension folder name")?;
        let target = self.dir.join(&folder);
        // Written beside the extensions first and moved in whole: a write that fails halfway must
        // not cost the listener the version they already had.
        let staged = self.staging().join(&folder);
        // Nothing is written until every name has been checked: a file that would escape the
        // folder must not leave a partial extension behind, or a folder that looks installed.
        let checked: Vec<PathBuf> = files
            .iter()
            .map(|(rel, _)| safe_rel(rel).map(|rel| staged.join(rel)))
            .collect::<Option<Vec<_>>>()
            .ok_or("unsafe path in the extension")?;

        if staged.exists() {
            fs::remove_dir_all(&staged).map_err(|e| e.to_string())?;
        }
        let written = (|| -> Result<(), String> {
            fs::create_dir_all(&staged).map_err(|e| e.to_string())?;
            for (path, (_, bytes)) in checked.iter().zip(&files) {
                if let Some(parent) = path.parent() {
                    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
                }
                fs::write(path, bytes).map_err(|e| e.to_string())?;
            }
            Ok(())
        })();
        let moved = written.and_then(|()| {
            if target.exists() {
                fs::remove_dir_all(&target).map_err(|e| e.to_string())?;
            }
            fs::rename(&staged, &target).map_err(|e| e.to_string())
        });
        if let Err(e) = moved {
            let _ = fs::remove_dir_all(&staged);
            let _ = fs::remove_dir(self.staging());
            return Err(e);
        }
        // Empty now; a refused install leaves nothing behind in the folder.
        let _ = fs::remove_dir(self.staging());
        // A fresh extension is on: the listener asked for it by name, and asking twice is the
        // annoying version of this. `disabled.json` only ever carries what was switched off.
        let mut list = self.disabled.lock().unwrap();
        list.retain(|d| d != &folder);
        drop(list);
        self.save_disabled()
    }

    pub fn remove(&self, folder: &str) -> Result<(), String> {
        let folder = safe_name(folder).ok_or("not an extension folder name")?;
        let target = self.dir.join(&folder);
        if target.is_dir() {
            fs::remove_dir_all(&target).map_err(|e| e.to_string())?;
        }
        let mut list = self.disabled.lock().unwrap();
        list.retain(|d| d != &folder);
        drop(list);
        self.save_disabled()
    }
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or_default() {
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

// -------------------------------------------------------------------------------------- install

/// `owner/repo`, and nothing else: it goes into a URL, so it is checked rather than escaped.
pub fn split_repo(repo: &str) -> Option<(String, String)> {
    let (owner, name) = repo.trim().trim_matches('/').split_once('/')?;
    let ok = |s: &str| {
        !s.is_empty()
            && s != "."
            && s != ".."
            && s.len() <= 100
            && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    };
    (ok(owner) && ok(name)).then(|| (owner.to_owned(), name.to_owned()))
}

/// A branch name as it goes into a raw.githubusercontent.com address: git's own characters only,
/// and nothing that walks out of the repository (`..`), an empty segment, or a query.
pub fn safe_branch(branch: &str) -> Option<&str> {
    let ok = !branch.is_empty()
        && branch.len() <= 200
        && branch.split('/').all(|part| !part.is_empty() && part != "." && part != "..")
        && !branch.contains("..")
        && branch.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'));
    ok.then_some(branch)
}

/// Which branch to read files from when the manifest does not say.
const DEFAULT_BRANCH: &str = "main";
/// An extension is a few files; anything bigger is not an extension, or is not worth the wait.
const MAX_FILE: u64 = 2 << 20;
const MAX_FILES: usize = 40;

/// One page of the marketplace: repositories carrying the topic, with their manifest read.
/// This is what Spicetify's own marketplace does — search GitHub, then fetch each `manifest.json` —
/// so any repository tagged `spicetify-extension` shows up here without this app knowing about it.
pub async fn browse(query: &str, page: u32) -> Result<serde_json::Value, String> {
    let http = client();
    let topic = if query.trim().is_empty() { TOPIC.to_owned() } else { format!("{TOPIC} {query}") };
    let url = format!("https://api.github.com/search/repositories?q={}&per_page=30&page={}", urlencoding(&topic), page);
    let found: serde_json::Value = github(http, &url).await?;
    let mut items = Vec::new();
    for repo in found.get("items").and_then(|v| v.as_array()).into_iter().flatten() {
        let Some(full) = repo.get("full_name").and_then(|v| v.as_str()) else { continue };
        let Some((owner, name)) = split_repo(full) else { continue };
        let Some(branch) = safe_branch(repo.get("default_branch").and_then(|v| v.as_str()).unwrap_or(DEFAULT_BRANCH)) else { continue };
        let manifest: serde_json::Value = match github(http, &raw(&owner, &name, branch, MANIFEST)).await {
            Ok(v) => v,
            // No manifest is not an extension; a repository that fails to answer is worth showing
            // anyway, because the listener may still want to look at it.
            Err(_) => continue,
        };
        items.push(serde_json::json!({
            "repo": full,
            "url": repo.get("html_url").and_then(|v| v.as_str()),
            "stars": repo.get("stargazers_count").and_then(|v| v.as_u64()).unwrap_or(0),
            "archived": repo.get("archived").and_then(|v| v.as_bool()).unwrap_or(false),
            "description": repo.get("description").and_then(|v| v.as_str()).unwrap_or(""),
            "branch": branch,
            "name": manifest.get("name").and_then(|v| v.as_str()).unwrap_or(&name),
            "manifestDescription": manifest.get("description").and_then(|v| v.as_str()).unwrap_or(""),
            "main": manifest.get("main").and_then(|v| v.as_str()),
            "usercss": manifest.get("usercss").and_then(|v| v.as_str()),
            "tags": manifest.get("tags"),
        }));
    }
    Ok(serde_json::json!({ "items": items, "total": found.get("total_count").and_then(|v| v.as_u64()).unwrap_or(0) }))
}

fn raw(owner: &str, repo: &str, branch: &str, path: &str) -> String {
    format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{path}")
}

fn urlencoding(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// The client this module uses: redirects are off, so a host on the allowlist cannot hand the
/// request to one that is not. Built once; `browse` and `install_from` take no client of their own.
fn client() -> &'static reqwest::Client {
    use std::sync::OnceLock;
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_default()
    })
}

/// A GitHub GET, with the two guards that matter here: the host is checked against the allowlist
/// rather than trusted from the caller, and a redirect is not followed, so a permitted host cannot
/// hand off to one that is not.
async fn github(http: &reqwest::Client, url: &str) -> Result<serde_json::Value, String> {
    let parsed = url::Url::parse(url).map_err(|e| e.to_string())?;
    if !parsed.host_str().is_some_and(|h| HOSTS.contains(&h)) {
        return Err("only GitHub is asked for extensions".into());
    }
    let got = http
        .get(parsed)
        .header("user-agent", "YouCloud-Desktop")
        .header("accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !got.status().is_success() {
        return Err(format!("GitHub answered {}", got.status()));
    }
    let text = got.text().await.map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| format!("not the JSON expected: {e}"))
}

/// Fetch an extension's manifest and the files it names, and put it in the listener's folder.
/// Only what the manifest points at is fetched: a repository cannot push extra files in.
pub async fn install_from(store: &Extensions, repo: &str, branch: Option<&str>) -> Result<String, String> {
    let http = client();
    let (owner, name) = split_repo(repo).ok_or("expected owner/repo")?;
    let branch = safe_branch(branch.unwrap_or(DEFAULT_BRANCH)).ok_or("not a branch name")?;
    let manifest: serde_json::Value = github(http, &raw(&owner, &name, branch, MANIFEST)).await?;
    let field = |k: &str| manifest.get(k).and_then(|v| v.as_str()).map(|s| s.to_owned());
    let mut wanted: Vec<String> = ["main", "usercss"].into_iter().filter_map(field).collect();
    if let Some(extra) = manifest.get("include").and_then(|v| v.as_array()) {
        wanted.extend(extra.iter().filter_map(|v| v.as_str().map(String::from)));
    }
    if wanted.is_empty() {
        return Err("the manifest names no script and no stylesheet".into());
    }
    wanted.sort();
    wanted.dedup();
    if wanted.len() > MAX_FILES {
        return Err(format!("the manifest names more than {MAX_FILES} files"));
    }
    let mut files: Vec<(String, Vec<u8>)> = vec![(MANIFEST.to_owned(), serde_json::to_vec_pretty(&manifest).unwrap())];
    for rel in &wanted {
        let path = safe_rel(rel).ok_or("the manifest names a path outside the extension")?;
        let url = raw(&owner, &name, branch, &path.to_string_lossy());
        let parsed = url::Url::parse(&url).map_err(|e| e.to_string())?;
        if !parsed.host_str().is_some_and(|h| HOSTS.contains(&h)) {
            return Err("only GitHub is asked for extensions".into());
        }
        let got = http.get(parsed).header("user-agent", "YouCloud-Desktop").send().await.map_err(|e| e.to_string())?;
        if !got.status().is_success() {
            return Err(format!("GitHub answered {0} for {rel}", got.status()));
        }
        if got.content_length().unwrap_or(0) > MAX_FILE {
            return Err(format!("{rel} is too large to be an extension file"));
        }
        let bytes = got.bytes().await.map_err(|e| e.to_string())?.to_vec();
        if bytes.len() as u64 > MAX_FILE {
            return Err(format!("{rel} is too large to be an extension file"));
        }
        files.push((path.to_string_lossy().into_owned(), bytes));
    }
    let folder = field("name").unwrap_or_else(|| name.clone());
    let folder = safe_name(&folder.replace(' ', "-")).ok_or("the manifest's name cannot be a folder name")?;
    store.install(&folder, files)?;
    Ok(folder)
}

// --------------------------------------------------------------------------------------- bridge

use tauri::{AppHandle, Manager, State};

use crate::bridge::Answer;

fn store(app: &AppHandle) -> State<'_, AppState> {
    app.state::<AppState>()
}

/// The bridge's side of extensions: what is installed, what the marketplace has, and the switches.
/// Every name here starts with `sp-ext` so it sits beside `sp-native` and is easy to spot in logs.
pub async fn call(app: &AppHandle, name: &str, args: Option<&serde_json::Value>) -> Option<Answer> {
    if !name.starts_with("sp-ext") {
        return None;
    }
    let state = store(app);
    let ext = state.extensions.clone();
    Some(match name {
        "sp-ext-list" => Answer::value(serde_json::json!({
            "items": ext.list().into_iter().map(|e| e.json()).collect::<Vec<_>>(),
            "dir": ext.dir(),
        })),
        "sp-ext-enabled" => {
            // The sources come back with the entry: the webview runs them as soon as it is ready,
            // and nothing has to be served from a path the listener could shape.
            let items = ext
                .list()
                .into_iter()
                .filter(|e| e.enabled && e.problem.is_none())
                .map(|e| {
                    let read = |rel: &Option<String>| {
                        rel.as_ref()
                            .and_then(|r| safe_rel(r))
                            .and_then(|r| fs::read(ext.dir().join(&e.folder).join(r)).ok())
                            .and_then(|b| String::from_utf8(b).ok())
                    };
                    let mut json = e.json();
                    json["mainSource"] = serde_json::json!(read(&e.manifest.main));
                    json["cssSource"] = serde_json::json!(read(&e.manifest.usercss));
                    json
                })
                .collect::<Vec<_>>();
            Answer::value(items)
        }
        "sp-ext-toggle" => {
            let folder = args.and_then(|a| a.get("folder")).and_then(Value::as_str).unwrap_or("");
            let on = args.and_then(|a| a.get("enabled")).and_then(Value::as_bool).unwrap_or(true);
            match ext.set_enabled(folder, on) {
                Ok(()) => Answer::value(serde_json::json!({ "ok": true })),
                Err(e) => Answer::error(e),
            }
        }
        "sp-ext-remove" => {
            let folder = args.and_then(|a| a.get("folder")).and_then(Value::as_str).unwrap_or("");
            match ext.remove(folder) {
                Ok(()) => Answer::value(serde_json::json!({ "ok": true })),
                Err(e) => Answer::error(e),
            }
        }
        "sp-ext-browse" => {
            let query = args.and_then(|a| a.get("query")).and_then(Value::as_str).unwrap_or("");
            let page = args.and_then(|a| a.get("page")).and_then(Value::as_u64).unwrap_or(1).max(1) as u32;
            match browse(query, page).await {
                Ok(v) => Answer::value(v),
                Err(e) => Answer::error(e),
            }
        }
        "sp-ext-install" => {
            let repo = args.and_then(|a| a.get("repo")).and_then(Value::as_str).unwrap_or("");
            let branch = args.and_then(|a| a.get("branch")).and_then(Value::as_str);
            match install_from(&ext, repo, branch).await {
                Ok(folder) => Answer::value(serde_json::json!({ "folder": folder })),
                Err(e) => Answer::error(e),
            }
        }
        _ => return None,
    })
}
