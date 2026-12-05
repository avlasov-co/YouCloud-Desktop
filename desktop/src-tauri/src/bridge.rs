//! The site's host bridge: what the YouCloud extension (web/extension) and Masaki answer, answered
//! by the app. The page half is desktop/src/bridge.js (an initialization script of the main
//! window only); these are its commands. Ported from Masaki src/main/youcloud.ts.
//!
//! Only the services' hosts, as the extension's host_permissions allow; YouTube's cookies and
//! signature are added here and never reach the page.

use std::{
    collections::BTreeMap,
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use base64::Engine;
use http::{HeaderMap, HeaderName, HeaderValue, Method};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use url::Url;

use crate::{
    app::AppState,
    apple_music, cookies, logins, sc_writes,
    relay::UpstreamRequest,
    youtube_auth,
};

/// The extension version the bridge equals (the site checks what it can do by it): Masaki's.
pub const BRIDGE_VERSION: &str = "0.13.0";
/// Masaki's, less 'yt-video' (the helper's yt-dlp gives sound only; the site doesn't ask yet).
pub const CAPABILITIES: [&str; 7] = ["sc-page-writes", "sp-login", "presence", "am", "local", "ti", "lf"];

/// The only Apple Music host the site may ask; the app may send the request on to the web
/// player's API instead (apple_music.rs).
const APPLE_API: &str = "api.music.apple.com";
const APPLE_WEB_API: &str = "amp-api.music.apple.com";
const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const YOUTUBE_HOSTS: [&str; 3] = ["music.youtube.com", "www.youtube.com", "youtubei.googleapis.com"];
const SPOTIFY_API: [&str; 3] = ["api-partner.spotify.com", "spclient.wg.spotify.com", "api.spotify.com"];
const SPOTIFY_HOSTS: [&str; 6] = ["open.spotify.com", "open.spotifycdn.com", "clienttoken.spotify.com", "api-partner.spotify.com", "spclient.wg.spotify.com", "api.spotify.com"];
const REDIRECTS: usize = 5;

/// The cookies a request would carry, in the order the store gave them.
#[derive(Debug, Clone, Default)]
pub struct Jar(pub Vec<(String, String)>);

impl Jar {
    pub fn get(&self, name: &str) -> Option<&str> {
        self.0.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }
    pub fn header(&self) -> String {
        self.0.iter().map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; ")
    }
}

/// The site's `fetch` (web/src/lib/extension.ts ExtensionInit + url).
#[derive(Debug, Clone, Deserialize)]
pub struct FetchRequest {
    pub url: String,
    #[serde(default)]
    pub method: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub body: Option<String>,
    /// Headers a page can't set; null removes the one the profile would send.
    #[serde(default)]
    pub overrides: BTreeMap<String, Option<String>>,
    /// YouTube, as this app is signed in: true, or a mode ('native3', 'dnr3', 'native1', 'dnr1').
    #[serde(default)]
    pub session: Option<Value>,
    #[serde(default)]
    pub binary: Option<bool>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers: Option<Vec<(String, String)>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base64: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl Answer {
    pub fn value(v: impl Serialize) -> Answer {
        Answer { value: Some(serde_json::to_value(v).unwrap_or(Value::Null)), ..Default::default() }
    }
    pub fn error(e: impl Into<String>) -> Answer {
        Answer { error: Some(e.into()), ..Default::default() }
    }
}

/// A token a sign-in caught while no page was there to take it: given with the next hello.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Token {
    pub kind: String,
    pub token: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_in: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
}

#[derive(Default)]
pub struct Bridge {
    pub waiting: Mutex<Vec<Token>>,
}

fn under(host: &str, domain: &str) -> bool {
    host == domain || host.strip_suffix(domain).is_some_and(|r| r.ends_with('.'))
}

/// The extension's host_permissions (web/extension/manifest.json), as Masaki's bridge allows.
pub fn allowed(host: &str) -> bool {
    SPOTIFY_HOSTS.contains(&host) || under(host, "yandex.net") || YOUTUBE_HOSTS.contains(&host) || under(host, "googlevideo.com") || host == APPLE_API
}

/// Where the app itself may send a request: what the site may ask, and Apple's web player API.
fn may_send(host: &str) -> bool {
    allowed(host) || host == APPLE_WEB_API
}

/// Per host, what the service expects: Some sets, None removes.
fn profile(host: &str) -> Vec<(&'static str, Option<&'static str>)> {
    if under(host, "yandex.net") {
        // Yandex refuses a foreign Origin; the Android client sends none.
        return vec![("user-agent", Some("Yandex-Music-API")), ("origin", None), ("referer", None)];
    }
    if host == "music.youtube.com" {
        return vec![("user-agent", Some(UA)), ("origin", Some("https://music.youtube.com")), ("referer", Some("https://music.youtube.com/"))];
    }
    if SPOTIFY_HOSTS.contains(&host) {
        return vec![("user-agent", Some(UA)), ("origin", Some("https://open.spotify.com")), ("referer", Some("https://open.spotify.com/"))];
    }
    if host == APPLE_API {
        return vec![("user-agent", Some(UA)), ("origin", Some("https://music.apple.com")), ("referer", Some("https://music.apple.com/"))];
    }
    vec![("user-agent", Some(UA)), ("origin", Some("https://www.youtube.com")), ("referer", Some("https://www.youtube.com/"))]
}

fn put(h: &mut HeaderMap, name: &str, value: Option<&str>) {
    let Ok(n) = HeaderName::from_bytes(name.as_bytes()) else { return };
    match value.map(HeaderValue::from_str) {
        Some(Ok(v)) => {
            h.insert(n, v);
        }
        Some(Err(_)) => {}
        None => {
            h.remove(n);
        }
    }
}

pub fn is_youtube(url: &str) -> bool {
    Url::parse(url).ok().and_then(|u| u.host_str().map(|h| YOUTUBE_HOSTS.contains(&h))).unwrap_or(false)
}

/// The request [req] becomes: [jar] is what the store holds for its URL (used only for a YouTube
/// session), [now] the time the signature carries.
pub fn build_request(req: &FetchRequest, jar: &Jar, now: u64) -> Result<UpstreamRequest, String> {
    let url = Url::parse(&req.url).map_err(|_| "not allowed: bad url".to_string())?;
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if url.scheme() != "https" || url.port().is_some() || !url.username().is_empty() || url.password().is_some() || !allowed(&host) {
        return Err(format!("not allowed: {host}"));
    }
    let method = Method::from_bytes(req.method.as_deref().unwrap_or("GET").to_ascii_uppercase().as_bytes()).map_err(|_| "bad method".to_string())?;
    let mut url = url;
    url.set_fragment(None);

    // A broadcast's playlist and pieces, a track's sound: reads as they are, Range and all.
    if under(&host, "googlevideo.com") {
        if method != Method::GET {
            return Err("only GET".into());
        }
        let mut headers = HeaderMap::new();
        put(&mut headers, "user-agent", Some(UA));
        if let Some(range) = req.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case("range")).map(|(_, v)| v.as_str()) {
            put(&mut headers, "range", Some(range));
        }
        return Ok(UpstreamRequest { method, url: url.into(), headers, body: None });
    }

    let mut headers = HeaderMap::new();
    for (k, v) in &req.headers {
        put(&mut headers, &k.to_ascii_lowercase(), Some(v));
    }
    let mut ops: Vec<(String, Option<String>)> = profile(&host).into_iter().map(|(k, v)| (k.to_string(), v.map(str::to_owned))).collect();
    let set_op = |ops: &mut Vec<(String, Option<String>)>, k: &str, v: Option<String>| {
        ops.retain(|(n, _)| n != k);
        ops.push((k.to_string(), v));
    };

    if SPOTIFY_HOSTS.contains(&host.as_str()) {
        if !SPOTIFY_API.contains(&host.as_str()) {
            headers.remove("authorization");
            headers.remove("client-token");
        }
        headers.remove("cookie");
        // Typed in by hand on the site: the listener's own sp_dc, only to Spotify's token endpoint.
        if let Some(Some(c)) = req.overrides.get("cookie") {
            let own = c.starts_with("sp_dc=") && c.len() <= 4096 + 6 && !c[6..].is_empty() && !c.contains([';', '\r', '\n']);
            if host == "open.spotify.com" && url.path() == "/api/token" && own {
                set_op(&mut ops, "cookie", Some(c.clone()));
            }
        }
    } else if host == APPLE_API {
        // Signed by the app alone (apple_music::authorize): nothing the site sends stands in.
        for name in ["cookie", "authorization", "media-user-token"] {
            headers.remove(name);
        }
    } else {
        for (k, v) in &req.overrides {
            set_op(&mut ops, &k.to_ascii_lowercase(), v.clone());
        }
    }

    if req.session.as_ref().is_some_and(|s| !matches!(s, Value::Bool(false) | Value::Null)) && YOUTUBE_HOSTS.contains(&host.as_str()) && youtube_auth::signed_in(jar) {
        let mode = req.session.as_ref().and_then(Value::as_str).unwrap_or("dnr3");
        let origin = if host == "music.youtube.com" { "https://music.youtube.com" } else { "https://www.youtube.com" };
        if method != Method::GET {
            put(&mut headers, "authorization", Some(&youtube_auth::authorization(jar, origin, !mode.ends_with('1'), now)));
            put(&mut headers, "x-goog-authuser", Some("0"));
            put(&mut headers, "x-origin", Some(origin));
        }
        let cookie = jar.header();
        if !cookie.is_empty() {
            set_op(&mut ops, "cookie", Some(cookie));
        }
    }

    for (k, v) in &ops {
        put(&mut headers, k, v.as_deref());
    }
    let body = (method != Method::GET && method != Method::HEAD).then(|| req.body.clone().unwrap_or_default().into_bytes().into());
    Ok(UpstreamRequest { method, url: url.into(), headers, body })
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

#[tauri::command]
pub fn yc_hello(app: AppHandle, state: State<'_, AppState>) -> Value {
    // The site is open: the helper gets yt-dlp ready now, so the first YouTube track doesn't wait.
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let _ = state.helper.request(serde_json::json!({ "type": "hello" })).await;
    });
    let tokens: Vec<Token> = std::mem::take(&mut *state.bridge.waiting.lock().unwrap());
    serde_json::json!({
        "version": BRIDGE_VERSION,
        "capabilities": CAPABILITIES,
        "proxyBase": state.loopback.base,
        "tokens": tokens,
    })
}

#[tauri::command]
pub async fn yc_fetch(app: AppHandle, state: State<'_, AppState>, request: FetchRequest) -> Result<Answer, ()> {
    Ok(fetch(&app, &state, request).await)
}

async fn fetch(app: &AppHandle, state: &AppState, mut req: FetchRequest) -> Answer {
    let binary = req.binary == Some(true);
    let mut am_retried = false;
    for _ in 0..=REDIRECTS {
        let jar = if req.session.is_some() && is_youtube(&req.url) { Jar(cookies::for_url(app, &req.url).await) } else { Jar::default() };
        let ask = match build_request(&req, &jar, now()) {
            Ok(a) => a,
            Err(e) => return Answer::error(e),
        };
        let spotify = Url::parse(&ask.url).ok().and_then(|u| u.host_str().map(|h| SPOTIFY_HOSTS.contains(&h))).unwrap_or(false);
        let mut ask = ask;
        if spotify {
            let session = state.logins.spotify.lock().unwrap().clone();
            if logins::apply_spotify_session(&mut ask, session.as_ref(), logins::now_ms()).is_err() {
                return Answer { status: Some(401), body: Some(r#"{"error":"Spotify session expired"}"#.into()), ..Default::default() };
            }
        }
        let apple = apple_music::is_api(&ask.url);
        let mut am_web = false;
        if apple {
            match apple_music::prepare(app, &mut ask).await {
                Ok(web) => am_web = web,
                Err(_) => return Answer { status: Some(401), body: Some(r#"{"error":"Apple Music: not signed in"}"#.into()), ..Default::default() },
            }
        }
        let credentials = ask.headers.contains_key("authorization") || ask.headers.contains_key("cookie");
        let method = ask.method.clone();
        let from = ask.url.clone();
        // A self-test's fixture Apple Music API is plain HTTP on 127.0.0.1.
        let fixture = state.services.fixture.as_deref().is_some_and(|b| ask.url.starts_with(&format!("{b}/")));
        let send = async {
            if fixture {
                state.relay.forward_unchecked(ask).await
            } else {
                state.relay.forward_with(ask, may_send).await
            }
        };
        let reply = match tokio::time::timeout(Duration::from_secs(45), send).await {
            Ok(Ok(r)) => r,
            Ok(Err(e)) => return Answer::error(e.to_string()),
            Err(_) => return Answer::error("timed out"),
        };
        // Redirects are followed, as the browser's fetch would, within the allowed hosts. Spotify's
        // only within one origin and only without credentials (Masaki); others are the site's to see.
        let location = reply.headers.get(http::header::LOCATION).and_then(|v| v.to_str().ok()).map(str::to_owned);
        let same_origin = |next: &Url| Url::parse(&from).map(|f| f.origin() == next.origin()).unwrap_or(false);
        let next = location.as_deref().and_then(|l| Url::parse(&from).ok()?.join(l).ok());
        if spotify && !credentials && (method == Method::GET || method == Method::HEAD) && (300..400).contains(&reply.status) && reply.status != 304 {
            if let Some(next) = next.clone().filter(same_origin) {
                req.url = next.into();
                continue;
            }
        }
        // Apple's web player token expires: on its refusal, a fresh one and one more try.
        if apple && am_web && reply.status == 401 && !am_retried {
            am_retried = true;
            apple_music::forget_web_bearer(app);
            continue;
        }
        if !spotify && !apple && (300..400).contains(&reply.status) && reply.status != 304 {
            if let Some(next) = next {
                if !matches!(reply.status, 307 | 308) || method == Method::GET || method == Method::HEAD {
                    if !matches!(reply.status, 307 | 308) {
                        req.method = Some("GET".into());
                        req.body = None;
                    }
                    // Another origin gets none of the site's credentials, as a browser's fetch would
                    // drop them (a YouTube session is signed afresh for the new address anyway).
                    if !same_origin(&next) {
                        req.headers.retain(|k, _| !k.eq_ignore_ascii_case("authorization") && !k.eq_ignore_ascii_case("cookie"));
                        req.overrides.retain(|k, _| !k.eq_ignore_ascii_case("authorization") && !k.eq_ignore_ascii_case("cookie"));
                    }
                    req.url = next.into();
                    continue;
                }
            }
        }
        let status = reply.status;
        let headers: Vec<(String, String)> = reply
            .headers
            .iter()
            .filter(|(n, _)| !((spotify || apple) && n.as_str() == "set-cookie"))
            .filter_map(|(n, v)| Some((n.as_str().to_owned(), v.to_str().ok()?.to_owned())))
            .collect();
        let bytes = match reply.body.collect().await {
            Ok(b) => b,
            Err(e) => return Answer::error(format!("broke off: {e}")),
        };
        let body = if binary { base64::engine::general_purpose::STANDARD.encode(&bytes) } else { String::from_utf8_lossy(&bytes).into_owned() };
        let status_text = http::StatusCode::from_u16(status).ok().and_then(|s| s.canonical_reason()).unwrap_or("").to_owned();
        return Answer { status: Some(status), status_text: Some(status_text), headers: Some(headers), body: Some(body), base64: Some(binary), ..Default::default() };
    }
    Answer::error("too many redirects")
}

/// [video_id]'s sound from yt-dlp, from this machine's IP and, if YouTube refuses without, its
/// sign-in. [fresh]: the link it gave before didn't play.
#[tauri::command]
pub async fn yc_yt_stream(app: AppHandle, state: State<'_, AppState>, video_id: String, fresh: bool, live: bool, video: bool) -> Result<Answer, ()> {
    let _ = video;
    let cookies = cookies::full_for_url(&app, "https://www.youtube.com/").await;
    let ask = serde_json::json!({ "type": "yt-stream", "videoId": video_id, "fresh": fresh, "live": live, "cookies": cookies });
    Ok(match state.helper.request(ask).await {
        Ok(v) => Answer::value(v),
        Err(e) => Answer::error(e),
    })
}

/// What plays, for the status in Discord (null: nothing). The helper shows it.
#[tauri::command]
pub async fn yc_presence(state: State<'_, AppState>, track: Option<Value>) -> Result<(), ()> {
    let _ = state.helper.notify(serde_json::json!({ "type": "presence", "track": track })).await;
    Ok(())
}

#[tauri::command]
pub async fn yc_call(app: AppHandle, name: String, args: Option<Value>) -> Result<Answer, ()> {
    if let Some(answer) = logins::call(&app, &name, args.as_ref()).await {
        return Ok(answer);
    }
    if let Some(answer) = crate::local_music::call(&app, &name, args.as_ref()).await {
        return Ok(answer);
    }
    if let Some(answer) = apple_music::call(&app, &name, args.as_ref()).await {
        return Ok(answer);
    }
    if let Some(answer) = sc_writes::call(&app, &name, args.as_ref()).await {
        return Ok(answer);
    }
    if name == "sp-native" {
        // What the built-in Spotify client can do here: whether it is on, signed in, and what
        // Spotify says the account is. Settings shows this instead of a dead device picker.
        let state = app.state::<AppState>();
        if let Some(token) = state.logins.spotify_token() {
            state.spotify.set_token(&token).await;
        }
        let tier = state.spotify.check_tier().await;
        let mut status = state.spotify.status().await;
        status["tier"] = serde_json::json!(match tier {
            crate::spotify_audio::Tier::Premium => "premium",
            crate::spotify_audio::Tier::Free => "free",
            crate::spotify_audio::Tier::Unknown => "unknown",
        });
        return Ok(Answer::value(status));
    }
    if let Some(answer) = crate::extensions::call(&app, &name, args.as_ref()).await {
        return Ok(answer);
    }
    Ok(match name.as_str() {
        "yt-cookies" => {
            let mut names: Vec<String> = Vec::new();
            for url in ["https://www.youtube.com/", "https://music.youtube.com/"] {
                names.extend(cookies::for_url(&app, url).await.into_iter().map(|(n, _)| n));
            }
            names.sort();
            names.dedup();
            Answer::value(names)
        }
        _ => Answer::error(format!("unknown call: {name}")),
    })
}
