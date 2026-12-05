//! Signing in to the services and keeping their sessions, the way Masaki does
//! (src/main/youcloud.ts) — but Tauri can't see a webview's requests or watch its cookies, so:
//! a sign-in window is polled for the session cookie its site sets; tokens a site sends its API
//! are noted by desktop/src/capture.js in the app's own window on that site; Yandex's token is
//! taken from the return address before that page loads (on_navigation).
//!
//! Spotify's token never reaches the site: it gets an opaque handle, swapped for the real
//! headers here (apply_spotify_session) on requests to Spotify's API only.

use std::{
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use base64::Engine;
use http::HeaderValue;
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

use crate::{
    app::{with_profile, AppState},
    bridge::{Answer, Jar, Token},
    cookies, youtube_auth,
};

const LOGIN_WINDOW: Duration = Duration::from_secs(15 * 60);
const RENEW_TIMEOUT: Duration = Duration::from_secs(25);
const SPOTIFY_API: [&str; 3] = ["api-partner.spotify.com", "spclient.wg.spotify.com", "api.spotify.com"];
const SPOTIFY_LIFETIME_MS: u64 = 45 * 60_000;
/// Google turns away sign-ins it takes for an embedded webview; as a browser it lets them in.
const FIREFOX_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0";
const CAPTURE_JS: &str = include_str!("../../src/capture.js");

/// Where each service signs in and keeps its session. Real ones, or a self-test's fixtures.
#[derive(Debug, Clone)]
pub struct Services {
    pub sc_site: Url,
    pub sc_login: Url,
    pub sc_cookie: Url,
    /// The page SoundCloud likes and follows are sent from (sc_writes.rs), and its API.
    pub sc_page: Url,
    pub sc_api: String,
    pub ya_login: Url,
    pub ya_return_hosts: Vec<String>,
    pub yt_login: Url,
    pub yt_cookie: Url,
    pub sp_site: Url,
    pub sp_login: Url,
    pub sp_cookie: Url,
    /// Address prefixes whose requests carry a token worth noting: SoundCloud's API, Spotify's.
    pub capture_sc: Vec<String>,
    pub capture_sp: Vec<String>,
    /// Apple Music (apple_music.rs): the web player, its sign-in, where its media-user-token
    /// cookie lives, MusicKit's sign-in page (on the loopback; set once that runs), the official
    /// API and the web player's, and the address prefix whose requests carry its token.
    pub am_site: Url,
    pub am_login: Url,
    pub am_cookie: Url,
    pub am_auth: Option<Url>,
    pub am_official_api: String,
    pub am_web_api: String,
    pub capture_am: Vec<String>,
    /// Tidal: where it signs in, and where it sends the listener back with the code (ti_login.rs).
    pub ti_auth: Url,
    pub ti_return: Url,
    /// Last.fm's allow page (lastfm.rs): the listener opens it in an app window and says yes there,
    /// while the page keeps asking Last.fm whether the token has become a session.
    pub lf_auth: Url,
    /// A self-test's fixtures: requests to them go out over plain HTTP on 127.0.0.1.
    pub fixture: Option<String>,
}

fn u(s: &str) -> Url {
    s.parse().expect("service url")
}

impl Services {
    pub fn real() -> Services {
        Services {
            sc_site: u("https://soundcloud.com/discover"),
            sc_login: u("https://soundcloud.com/signin"),
            sc_cookie: u("https://soundcloud.com/"),
            sc_page: u("https://soundcloud.com/"),
            sc_api: "https://api-v2.soundcloud.com".into(),
            // Yandex Music's Android client id; Yandex ID returns to music.yandex.ru with #access_token.
            ya_login: u("https://oauth.yandex.ru/authorize?response_type=token&client_id=23cabbbdc6cd418abb4b39c32c41195d"),
            ya_return_hosts: vec!["music.yandex.ru".into(), "music.yandex.com".into()],
            yt_login: u("https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F"),
            yt_cookie: u("https://www.youtube.com/"),
            sp_site: u("https://open.spotify.com/"),
            sp_login: u("https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F"),
            sp_cookie: u("https://open.spotify.com/"),
            capture_sc: vec!["https://api-v2.soundcloud.com/".into()],
            capture_sp: SPOTIFY_API.iter().map(|h| format!("https://{h}/")).collect(),
            am_site: u("https://music.apple.com/"),
            am_login: u("https://music.apple.com/login"),
            am_cookie: u("https://music.apple.com/"),
            am_auth: None,
            am_official_api: "https://api.music.apple.com".into(),
            am_web_api: "https://amp-api.music.apple.com".into(),
            capture_am: vec!["https://amp-api.music.apple.com/".into()],
            ti_auth: u("https://auth.tidal.com/protocol/openid-connect/auth"),
            ti_return: u("https://tidal.com/complete"),
            lf_auth: u("https://www.last.fm/api/auth/"),
            fixture: None,
        }
    }

    /// The self-test's fixture pages under [base] (selftest.rs).
    pub fn fixture(base: &str) -> Services {
        Services {
            sc_site: u(&format!("{base}/sc/discover")),
            sc_login: u(&format!("{base}/sc/signin")),
            sc_cookie: u(&format!("{base}/")),
            sc_page: u(&format!("{base}/scpage/")),
            sc_api: format!("{base}/scapi"),
            ya_login: u(&format!("{base}/ya/authorize")),
            ya_return_hosts: vec!["ya-return.test".into()],
            yt_login: u(&format!("{base}/yt/login")),
            yt_cookie: u(&format!("{base}/")),
            sp_site: u(&format!("{base}/sp/")),
            sp_login: u(&format!("{base}/sp/login")),
            sp_cookie: u(&format!("{base}/")),
            capture_sc: vec![format!("{base}/sc-api/")],
            capture_sp: vec![format!("{base}/sp-api/")],
            am_site: u(&format!("{base}/amsite/")),
            am_login: u(&format!("{base}/amsite/login")),
            am_cookie: u(&format!("{base}/")),
            am_auth: Some(u(&format!("{base}/amauth"))),
            am_official_api: format!("{base}/amapi"),
            am_web_api: format!("{base}/amapi"),
            capture_am: vec![format!("{base}/amapi/")],
            ti_auth: u(&format!("{base}/ti/auth")),
            ti_return: u(&format!("{base}/ti/complete")),
            lf_auth: u(&format!("{base}/lf/auth")),
            fixture: Some(base.to_owned()),
        }
    }

    pub(crate) fn capture_script(&self) -> String {
        let cfg = serde_json::json!({ "sc": self.capture_sc, "sp": self.capture_sp, "am": self.capture_am });
        format!("window.__ycCapture = {cfg};\n{CAPTURE_JS}")
    }
}

/// Whether [url] is an address a code may be taken from: https, or a self-test's fixture served
/// over plain HTTP on the loopback (the only thing a test can bind).
fn address_is_secure(url: &Url, fixture: Option<&str>) -> bool {
    if url.scheme() == "https" {
        return true;
    }
    fixture.is_some_and(|base| url.as_str().starts_with(&format!("{base}/")))
}

/// Yandex's token and its lifetime in seconds, when [url] is Yandex Music's return with one.
pub fn yandex_token_from(url: &Url, hosts: &[&str]) -> Option<(String, u64)> {
    if url.scheme() != "https" || !hosts.contains(&url.host_str()?) {
        return None;
    }
    let pairs: Vec<(String, String)> = url::form_urlencoded::parse(url.fragment()?.as_bytes()).into_owned().collect();
    let token = pairs.iter().find(|(k, _)| k == "access_token").map(|(_, v)| v.clone()).filter(|t| !t.is_empty())?;
    let expires = pairs.iter().find(|(k, _)| k == "expires_in").and_then(|(_, v)| v.parse().ok()).unwrap_or(0);
    Some((token, expires))
}

/// The whole return address, when [url] is where Tidal sent the listener back to with a code.
///
/// Tidal hands the code over on the query of its own page, which the app cannot read once it has
/// loaded, so it is taken from the address before that page is asked for at all — the same way
/// Yandex's token is caught. The code is only half of PKCE: without the verifier the page made, it
/// buys nothing, which is what makes carrying the address through the bridge safe.
pub fn tidal_code_from(url: &Url, host: &str, path: &str, fixture: Option<&str>) -> Option<String> {
    if !address_is_secure(url, fixture) {
        return None;
    }
    if url.host_str()? != host {
        return None;
    }
    if !path.is_empty() && path != "/" && !url.path().starts_with(path) {
        return None;
    }
    url.query_pairs()
        .find(|(k, _)| k == "code")
        .map(|(_, v)| v.into_owned())
        .filter(|v| !v.is_empty())
}

#[derive(Debug, Clone)]
pub struct SpotifySession {
    /// What the site holds instead of the token.
    pub handle: String,
    pub token: String,
    pub client_token: String,
    /// Milliseconds since the epoch.
    pub expires_at: u64,
}

/// A session for [token]: 45 minutes, or sooner where the token says so (a JWT's exp).
pub fn session_from(token: &str, client_token: &str, now_ms: u64) -> SpotifySession {
    let mut expires_at = now_ms + SPOTIFY_LIFETIME_MS;
    let claims = token.split('.').nth(1).and_then(|c| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(c.trim_end_matches('=')).ok());
    if let Some(exp) = claims.and_then(|c| serde_json::from_slice::<Value>(&c).ok()).and_then(|v| v["exp"].as_u64()) {
        expires_at = expires_at.min(exp.saturating_mul(1000));
    }
    let handle = format!("desktop-sp-{}", hex::encode(rand::random::<[u8; 16]>()));
    SpotifySession { handle, token: token.into(), client_token: client_token.into(), expires_at }
}

/// Swaps the site's handle for the real Spotify headers — only to Spotify's API, only while the
/// session holds. A request with no handle is left as it is.
pub fn apply_spotify_session(req: &mut crate::relay::UpstreamRequest, session: Option<&SpotifySession>, now_ms: u64) -> Result<(), String> {
    let handle = match req.headers.get("authorization").and_then(|v| v.to_str().ok()).and_then(|a| a.strip_prefix("Bearer ")) {
        Some(h) if h.starts_with("desktop-sp-") => h.to_owned(),
        _ => return Ok(()),
    };
    let host = Url::parse(&req.url).ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default();
    let s = session.filter(|s| SPOTIFY_API.contains(&host.as_str()) && s.handle == handle && s.expires_at > now_ms).ok_or("Spotify session expired")?;
    req.headers.insert("authorization", HeaderValue::from_str(&format!("Bearer {}", s.token)).map_err(|e| e.to_string())?);
    req.headers.insert("client-token", HeaderValue::from_str(&s.client_token).map_err(|e| e.to_string())?);
    Ok(())
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

#[derive(Default)]
pub struct Logins {
    pub spotify: Mutex<Option<SpotifySession>>,
    /// One renewal at a time per service: a second caller waits for the first and reads its result.
    sc_renewal: tokio::sync::Mutex<()>,
    sp_renewal: tokio::sync::Mutex<()>,
}

impl Logins {
    /// The access token Spotify was given, while it holds. The built-in client authenticates the
    /// access point with this same token, so it never needs its own sign-in.
    pub fn spotify_token(&self) -> Option<String> {
        let s = self.spotify.lock().unwrap().clone()?;
        (s.expires_at > now_ms()).then_some(s.token)
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Captured {
    sc_auth: Option<String>,
    sp_auth: Option<String>,
    sp_client: Option<String>,
    pub(crate) am_auth: Option<String>,
}

fn spotify_answer(s: &SpotifySession) -> Value {
    serde_json::json!({ "token": s.handle, "clientToken": "desktop", "expiresAt": s.expires_at })
}

/// A token for the page: told now, or kept for its next hello when there is no page.
pub(crate) fn hand_over(app: &AppHandle, token: Token) {
    match app.get_webview_window("main") {
        Some(w) => {
            let _ = w.emit_to("main", "yc:token", token);
        }
        None => app.state::<AppState>().bridge.waiting.lock().unwrap().push(token),
    }
}

pub(crate) fn close(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.close();
    }
}

/// Takes [label]'s window away once [limit] passes, unless it has gone by then.
///
/// For a sign-in nobody is watching: one whose window stays open because the page keeps asking a
/// service rather than because the app is watching for something. On Windows a window is a whole
/// browser process, so a sign-in that was opened and abandoned must not be kept forever.
fn close_after(app: &AppHandle, label: &'static str, limit: Duration) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(limit).await;
        close(&app, label);
    });
}

pub(crate) struct Spec<'a> {
    pub label: &'a str,
    pub url: Url,
    pub visible: bool,
    /// Run before the page's own scripts (capture.js, or what a sign-in page needs).
    pub capture: Option<String>,
    pub user_agent: Option<&'a str>,
    pub navigation: Option<Box<dyn Fn(&Url) -> bool + Send + 'static>>,
    /// Whether the page may open popups (MusicKit's sign-in is one).
    pub popups: bool,
}

/// An app window on a service's site, sharing the main window's cookie store. Shown and focused
/// if it is already open.
pub(crate) fn open(app: &AppHandle, spec: Spec<'_>) -> Result<WebviewWindow, String> {
    if let Some(w) = app.get_webview_window(spec.label) {
        if spec.visible {
            let _ = w.show();
            let _ = w.set_focus();
        }
        return Ok(w);
    }
    let mut b = with_profile(WebviewWindowBuilder::new(app, spec.label, WebviewUrl::External(spec.url))
        .title("YouCloud")
        .inner_size(520.0, 720.0)
        .visible(spec.visible));
    if let Some(script) = spec.capture {
        b = b.initialization_script(script);
    }
    if let Some(ua) = spec.user_agent {
        b = b.user_agent(ua);
    }
    if let Some(nav) = spec.navigation {
        b = b.on_navigation(nav);
    }
    if spec.popups {
        b = b.on_new_window(|_, _| tauri::webview::NewWindowResponse::Allow);
    }
    b.build().map_err(|e| e.to_string())
}

pub(crate) async fn cookie(app: &AppHandle, url: &Url, name: &str) -> Option<String> {
    let jar = Jar(cookies::for_url(app, url.as_str()).await);
    jar.get(name).map(|v| percent_decode(v))
}

fn percent_decode(v: &str) -> String {
    url::form_urlencoded::parse(format!("v={}", v.replace('+', "%2B")).as_bytes()).next().map(|(_, v)| v.into_owned()).unwrap_or_else(|| v.to_owned())
}

/// What capture.js noted in [w] so far.
pub(crate) async fn captured(w: &WebviewWindow) -> Captured {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx = Mutex::new(Some(tx));
    // On Windows a script's exception is dropped silently: it must answer either way.
    let script = "(() => { try { return JSON.stringify(window.__ycCaptured || {}) } catch (e) { return '{}' } })()";
    if w.eval_with_callback(script, move |s| {
        if let Some(tx) = tx.lock().unwrap().take() {
            let _ = tx.send(s);
        }
    })
    .is_err()
    {
        return Captured::default();
    }
    let Ok(Ok(raw)) = tokio::time::timeout(Duration::from_secs(2), rx).await else { return Captured::default() };
    // The callback gets the result JSON-encoded: here a string holding JSON.
    serde_json::from_str::<String>(&raw).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

/// Runs [step] every [every] until it says done, [label]'s window goes, or [limit] passes.
pub(crate) async fn poll<F, Fut>(app: &AppHandle, label: &str, every: Duration, limit: Duration, mut step: F) -> bool
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    let start = Instant::now();
    while start.elapsed() < limit {
        tokio::time::sleep(every).await;
        if app.get_webview_window(label).is_none() {
            return false;
        }
        if step().await {
            return true;
        }
    }
    false
}

fn services(app: &AppHandle) -> Services {
    app.state::<AppState>().services.clone()
}

/// The sign-in and session calls (`yc_call`); None for a name that isn't one of them.
pub async fn call(app: &AppHandle, name: &str, args: Option<&Value>) -> Option<Answer> {
    let stale = args.and_then(|a| a.get("stale")).and_then(Value::as_str).unwrap_or("").to_owned();
    Some(match name {
        "sc-login" => sc_login(app),
        "sc-token" => Answer::value(cookie(app, &services(app).sc_cookie, "oauth_token").await),
        "sc-renew" => Answer::value(sc_renew(app, &stale).await),
        "ya-login" => ya_login(app),
        "yt-login" => yt_login(app),
        "yt-account" => Answer::value(youtube_auth::signed_in(&Jar(cookies::for_url(app, services(app).yt_cookie.as_str()).await))),
        "sp-login" => sp_login(app),
        // The page built this address a moment ago and holds the verifier that goes with the code
        // Tidal hands back, so the app only carries the address and watches for the return.
        "ti-login" => match args.and_then(|a| a.get("url")).and_then(Value::as_str).and_then(|link| Url::parse(link).ok()) {
            Some(url) => ti_login(app, &url),
            None => Answer::error("no url"),
        },
        // Last.fm: the page made the token and is asking for the session itself, so the app only
        // shows Last.fm's allow page and takes it away when the page says the listener has agreed.
        "lf-login" => match args.and_then(|a| a.get("url")).and_then(Value::as_str).and_then(|link| Url::parse(link).ok()) {
            Some(url) => lf_login(app, &url),
            None => Answer::error("no url"),
        },
        "lf-login-close" => {
            close(app, "login-lf");
            Answer::value(true)
        }
        "sp-token" => Answer::value(cookie(app, &services(app).sp_cookie, "sp_dc").await.is_some()),
        "sp-renew" => Answer::value(sp_renew(app, &stale).await.map(|s| spotify_answer(&s))),
        _ => return None,
    })
}

fn sc_login(app: &AppHandle) -> Answer {
    let s = services(app);
    if let Err(e) = open(app, Spec { label: "login-sc", url: s.sc_login.clone(), visible: true, capture: None, user_agent: None, navigation: None, popups: false }) {
        return Answer::error(e);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // SoundCloud keeps its session in the cookie oauth_token once signed in.
        poll(&app, "login-sc", Duration::from_secs(1), LOGIN_WINDOW, || {
            let app = app.clone();
            let url = s.sc_cookie.clone();
            async move {
                match cookie(&app, &url, "oauth_token").await {
                    Some(token) => {
                        hand_over(&app, Token { kind: "sc-token".into(), token, expires_in: None, client_token: None, expires_at: None });
                        true
                    }
                    None => false,
                }
            }
        })
        .await;
        // The attempt is over either way: a window the listener walked away from is a whole browser
        // process on Windows, and nothing more will be learned from it.
        close(&app, "login-sc");
    });
    Answer::value(true)
}

/// A token other than [stale]: the cookie, if soundcloud.com renewed it; else its site in a hidden
/// window, which renews the session and sends its API the new token. None: only a sign-in helps.
async fn sc_renew(app: &AppHandle, stale: &str) -> Option<String> {
    let logins = &app.state::<AppState>().logins;
    let _one = logins.sc_renewal.lock().await;
    let s = services(app);
    if let Some(now) = cookie(app, &s.sc_cookie, "oauth_token").await.filter(|t| t != stale) {
        return Some(now);
    }
    let w = open(app, Spec { label: "renew-sc", url: s.sc_site.clone(), visible: false, capture: Some(s.capture_script()), user_agent: None, navigation: None, popups: false }).ok()?;
    let found: Mutex<Option<String>> = Mutex::new(None);
    poll(app, "renew-sc", Duration::from_millis(500), RENEW_TIMEOUT, || async {
        let token = match captured(&w).await.sc_auth.filter(|t| t != stale) {
            Some(t) => Some(t),
            None => cookie(app, &s.sc_cookie, "oauth_token").await.filter(|t| t != stale),
        };
        let done = token.is_some();
        *found.lock().unwrap() = token;
        done
    })
    .await;
    close(app, "renew-sc");
    found.into_inner().unwrap()
}

fn ya_login(app: &AppHandle) -> Answer {
    let s = services(app);
    let handle = app.clone();
    let hosts = s.ya_return_hosts.clone();
    let navigation = Box::new(move |url: &Url| {
        let hosts: Vec<&str> = hosts.iter().map(String::as_str).collect();
        let Some((token, expires)) = yandex_token_from(url, &hosts) else { return true };
        let app = handle.clone();
        tauri::async_runtime::spawn(async move {
            hand_over(&app, Token { kind: "ya-token".into(), token, expires_in: Some(expires), client_token: None, expires_at: None });
            close(&app, "login-ya");
        });
        // The token is all that's wanted: the page it would open never loads.
        false
    });
    match open(app, Spec { label: "login-ya", url: s.ya_login, visible: true, capture: None, user_agent: None, navigation: Some(navigation), popups: false }) {
        Ok(_) => {
            // Nothing polls this window — the code arrives by navigation or not at all — so an
            // abandoned sign-in needs a deadline of its own.
            close_after(app, "login-ya", LOGIN_WINDOW);
            Answer::value(true)
        }
        Err(e) => Answer::error(e),
    }
}

/// Tidal: opens Tidal's own allow page, whose address the page made (it holds the PKCE verifier),
/// and catches the code Tidal puts on the return address before that page is asked for.
///
/// The address is only accepted if it is Tidal's real authorize endpoint sending the listener back
/// to the address this build expects, so a page cannot point the app's window anywhere it likes.
fn ti_login(app: &AppHandle, url: &Url) -> Answer {
    let s = services(app);
    if !address_is_secure(url, s.fixture.as_deref()) || url.host_str() != s.ti_auth.host_str() || !url.path().starts_with(s.ti_auth.path()) {
        return Answer::error("not Tidal's sign-in address");
    }
    let Some(redirect) = url.query_pairs().find(|(k, _)| k == "redirect_uri").map(|(_, v)| v.into_owned()) else {
        return Answer::error("no redirect_uri");
    };
    if Url::parse(&redirect).ok().as_ref().map(|r| r.host_str() != s.ti_return.host_str()).unwrap_or(true) {
        return Answer::error("Tidal is not sending you back to tidal.com");
    }
    let handle = app.clone();
    let host = s.ti_return.host_str().unwrap_or_default().to_owned();
    let path = s.ti_return.path().to_owned();
    let fixture = s.fixture.clone();
    let navigation = Box::new(move |u: &Url| {
        let Some(code) = tidal_code_from(u, &host, &path, fixture.as_deref()) else { return true };
        let app = handle.clone();
        tauri::async_runtime::spawn(async move {
            hand_over(&app, Token { kind: "ti-code".into(), token: code, expires_in: None, client_token: None, expires_at: None });
            close(&app, "login-ti");
        });
        // The code is all that's wanted; Tidal's own page has nothing to show.
        false
    });
    match open(app, Spec { label: "login-ti", url: url.clone(), visible: true, capture: None, user_agent: None, navigation: Some(navigation), popups: false }) {
        Ok(_) => {
            close_after(app, "login-ti", LOGIN_WINDOW);
            Answer::value(true)
        }
        Err(e) => Answer::error(e),
    }
}

/// Whether [url] really is Last.fm's allow page: its host, and a path under its auth endpoint.
///
/// The token and api key ride in the query, so nothing here has to be read — only confirmed, so a
/// page cannot ask the app to open an address of its choosing.
pub fn lastfm_auth_check(url: &Url, host: &str, path: &str, fixture: Option<&str>) -> Result<(), &'static str> {
    if !address_is_secure(url, fixture) {
        return Err("not https");
    }
    if url.host_str() != Some(host) || !url.path().starts_with(path) {
        return Err("not Last.fm's allow page");
    }
    Ok(())
}

/// Last.fm: shows its allow page. Unlike Tidal and Yandex there is no return address to catch —
/// Last.fm's desktop flow has the app ask for a token, show the listener the allow page for it, and
/// keep asking its own API until the token has become a session key. So the window only has to be a
/// window; the page decides when it is done and asks for it to go away (`lf-login-close`).
///
/// The address is only accepted if it is Last.fm's own allow page, so a page cannot point the app's
/// window anywhere it likes.
fn lf_login(app: &AppHandle, url: &Url) -> Answer {
    let s = services(app);
    if let Err(e) = lastfm_auth_check(url, s.lf_auth.host_str().unwrap_or_default(), s.lf_auth.path(), s.fixture.as_deref()) {
        return Answer::error(e);
    }
    match open(app, Spec { label: "login-lf", url: url.clone(), visible: true, capture: None, user_agent: None, navigation: None, popups: false }) {
        Ok(_) => {
            // The page asks Last.fm itself, so the app is not watching anything: without this an
            // allow page left open would sit there for the rest of the session.
            close_after(app, "login-lf", LOGIN_WINDOW);
            Answer::value(true)
        }
        Err(e) => Answer::error(e),
    }
}

fn yt_login(app: &AppHandle) -> Answer {
    let s = services(app);
    if let Err(e) = open(app, Spec { label: "login-yt", url: s.yt_login.clone(), visible: true, capture: None, user_agent: Some(FIREFOX_UA), navigation: None, popups: false }) {
        return Answer::error(e);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let done = poll(&app, "login-yt", Duration::from_secs(1), LOGIN_WINDOW, || {
            let app = app.clone();
            let url = s.yt_cookie.clone();
            async move { youtube_auth::signed_in(&Jar(cookies::for_url(&app, url.as_str()).await)) }
        })
        .await;
        if done {
            // Signed in to Google: YouTube is "signed in" for the site now — it should look again.
            let _ = app.emit_to("main", "yc:event", serde_json::json!({ "kind": "session", "service": "yt" }));
            tokio::time::sleep(Duration::from_millis(1500)).await;
        }
        // The attempt is over either way: a window the listener walked away from is a whole browser
        // process on Windows, and nothing more will be learned from it.
        close(&app, "login-yt");
    });
    Answer::value(true)
}

/// A session from what capture.js noted in [w], once Spotify's own cookie says it is signed in.
async fn spotify_from(app: &AppHandle, w: &WebviewWindow, cookie_url: &Url) -> Option<SpotifySession> {
    let c = captured(w).await;
    let (token, client) = (c.sp_auth?, c.sp_client?);
    cookie(app, cookie_url, "sp_dc").await?;
    Some(session_from(&token, &client, now_ms()))
}

fn sp_login(app: &AppHandle) -> Answer {
    let s = services(app);
    let w = match open(app, Spec { label: "login-sp", url: s.sp_login.clone(), visible: true, capture: Some(s.capture_script()), user_agent: None, navigation: None, popups: false }) {
        Ok(w) => w,
        Err(e) => return Answer::error(e),
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        poll(&app, "login-sp", Duration::from_millis(500), LOGIN_WINDOW, || async {
            let Some(session) = spotify_from(&app, &w, &s.sp_cookie).await else { return false };
            let answer = spotify_answer(&session);
            *app.state::<AppState>().logins.spotify.lock().unwrap() = Some(session);
            hand_over(&app, Token {
                kind: "sp-token".into(),
                token: answer["token"].as_str().unwrap_or_default().into(),
                expires_in: None,
                client_token: Some("desktop".into()),
                expires_at: answer["expiresAt"].as_u64(),
            });
            true
        })
        .await;
        // Signed in or not, the attempt is over: see sc_login.
        close(&app, "login-sp");
    });
    Answer::value(true)
}

/// The session in place of [stale]: the one held, if it isn't that one and has a minute left;
/// else Spotify's site in a hidden window, whose page asks its API with a fresh token.
async fn sp_renew(app: &AppHandle, stale: &str) -> Option<SpotifySession> {
    let logins = &app.state::<AppState>().logins;
    let _one = logins.sp_renewal.lock().await;
    let existing = logins.spotify.lock().unwrap().clone();
    if let Some(s) = existing.as_ref().filter(|s| s.handle != stale && s.expires_at > now_ms() + 60_000) {
        return Some(s.clone());
    }
    let s = services(app);
    cookie(app, &s.sp_cookie, "sp_dc").await?;
    let w = open(app, Spec { label: "renew-sp", url: s.sp_site.clone(), visible: false, capture: Some(s.capture_script()), user_agent: None, navigation: None, popups: false }).ok()?;
    let found: Mutex<Option<SpotifySession>> = Mutex::new(None);
    poll(app, "renew-sp", Duration::from_millis(500), RENEW_TIMEOUT, || async {
        let session = spotify_from(app, &w, &s.sp_cookie).await;
        let done = session.is_some();
        *found.lock().unwrap() = session;
        done
    })
    .await;
    close(app, "renew-sp");
    let mut current = logins.spotify.lock().unwrap();
    // Visible sign-in may have installed a new handle while the renewal window was open.
    if current.as_ref().map(|s| &s.handle) != existing.as_ref().map(|s| &s.handle) {
        return current.clone().filter(|s| s.expires_at > now_ms());
    }
    let session = found.into_inner().unwrap()?;
    *current = Some(session.clone());
    Some(session)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        s.parse().unwrap()
    }

    #[test]
    fn only_last_fms_own_allow_page_opens_a_window() {
        let host = "www.last.fm";
        let path = "/api/auth/";
        assert!(lastfm_auth_check(&u("https://www.last.fm/api/auth/?api_key=K&token=T"), host, path, None).is_ok());
        assert_eq!(lastfm_auth_check(&u("https://evil.test/api/auth/?api_key=K"), host, path, None).err(), Some("not Last.fm's allow page"));
        assert_eq!(lastfm_auth_check(&u("https://www.last.fm/pay/premium"), host, path, None).err(), Some("not Last.fm's allow page"));
        assert_eq!(lastfm_auth_check(&u("http://www.last.fm/api/auth/?api_key=K"), host, path, None).err(), Some("not https"));
        // A self-test's fixture page is plain HTTP on the loopback, and is believed.
        assert!(lastfm_auth_check(&u("http://127.0.0.1:9/lf/auth/?api_key=K&token=T"), "127.0.0.1", "/lf/auth/", Some("http://127.0.0.1:9")).is_ok());
    }

    #[test]
    fn tidal_code_is_taken_from_the_return_address_only() {
        assert_eq!(tidal_code_from(&u("https://tidal.com/complete?code=C1&state=x"), "tidal.com", "/complete", None).as_deref(), Some("C1"));
        // Nothing to take before the listener is back on Tidal's own address.
        assert_eq!(tidal_code_from(&u("https://auth.tidal.com/auth?code=C1"), "tidal.com", "/complete", None), None);
        assert_eq!(tidal_code_from(&u("https://tidal.com/other?code=C1"), "tidal.com", "/complete", None), None);
        assert_eq!(tidal_code_from(&u("https://tidal.com/complete"), "tidal.com", "/complete", None), None);
        assert_eq!(tidal_code_from(&u("https://tidal.com/complete?code="), "tidal.com", "/complete", None), None);
        // Plain http is not Tidal sending anyone anywhere.
        assert_eq!(tidal_code_from(&u("http://tidal.com/complete?code=C1"), "tidal.com", "/complete", None), None);
        // A self-test's fixture is plain HTTP on the loopback, and is believed; nothing else is.
        assert_eq!(tidal_code_from(&u("http://127.0.0.1:9/ti/complete?code=C1"), "127.0.0.1", "/ti/complete", Some("http://127.0.0.1:9")).as_deref(), Some("C1"));
        assert_eq!(tidal_code_from(&u("http://127.0.0.1:9/ti/complete?code=C1"), "127.0.0.1", "/ti/complete", None), None);
    }

    #[test]
    fn yandex_token_is_taken_from_the_fragment_only() {
        let hosts = ["music.yandex.ru"];
        let (token, expires) = yandex_token_from(&u("https://music.yandex.ru/#access_token=T&expires_in=12"), &hosts).unwrap();
        assert_eq!(token, "T");
        assert_eq!(expires, 12);
        assert!(yandex_token_from(&u("https://music.yandex.ru/?access_token=T"), &hosts).is_none(), "query is not the fragment");
        assert!(yandex_token_from(&u("https://evil.test/#access_token=T"), &hosts).is_none());
    }
}
