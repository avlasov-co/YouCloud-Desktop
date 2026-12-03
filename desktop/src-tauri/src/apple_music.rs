//! Apple Music: the site always asks `https://api.music.apple.com/v1/…` through the bridge, and the
//! app signs each request one of two ways (docs/superpowers/plans/2026-11-30-apple-music.md):
//!
//! - **Official.** The listener's own developer token (Apple Developer Program, MusicKit key;
//!   YOUCLOUD_APPLE_DEVELOPER_TOKEN or the file `apple-music-developer-token` in the app's config
//!   folder) with the Music User Token MusicKit JS's sign-in gave the site.
//! - **Web player.** Apple's web player token, taken from music.apple.com's own requests in an app
//!   window, with the listener's `media-user-token`: their sign-in on music.apple.com, or the
//!   cookie they pasted. Sent to amp-api.music.apple.com, as the web player does. The site holds
//!   only the handle WEB_HANDLE.
//!
//! The developer token never reaches the site. Apple Music's own audio is never played or touched:
//! songs play by a match on another service (web/src/lib/services/audioMatch.ts).

use std::{sync::Mutex, time::Duration};

use http::HeaderValue;
use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::{
    app::AppState,
    bridge::{Answer, Token},
    logins::{self, Spec},
    relay::UpstreamRequest,
};

/// What the site holds for a web player session: never a real token.
pub const WEB_HANDLE: &str = "desktop-am-web";
const API: &str = "https://api.music.apple.com";
const USER_COOKIE: &str = "media-user-token";
const LOGIN_WINDOW: Duration = Duration::from_secs(15 * 60);
const CAPTURE_TIMEOUT: Duration = Duration::from_secs(25);
const EVERY: Duration = Duration::from_millis(500);

type Slot = std::sync::Arc<Mutex<Option<String>>>;

/// The page that runs MusicKit JS's sign-in, served by the app's loopback at `/<token>/am/auth`.
/// The developer token comes from the window's initialization script (window.__ycAmDev).
pub const AUTH_PAGE: &str = r#"<!doctype html>
<meta charset="utf-8">
<title>Apple Music — YouCloud</title>
<style>body{font:15px system-ui;margin:3em;color:#333}</style>
<p id="s">Вход в Apple Music…</p>
<script>
  document.addEventListener('musickitloaded', async () => {
    try {
      const mk = await MusicKit.configure({ developerToken: window.__ycAmDev, app: { name: 'YouCloud', build: '0.1.0' } })
      window.__ycAm = await mk.authorize()
      document.getElementById('s').textContent = 'Готово — окно закроется само.'
    } catch (e) {
      window.__ycAmError = String((e && e.message) || e)
      document.getElementById('s').textContent = 'Не удалось войти: ' + window.__ycAmError
    }
  })
</script>
<script src="https://js-cdn.music.apple.com/musickit/v3/musickit.js" data-web-components async></script>
"#;

/// Everything a request can be signed with, at the moment it is sent.
#[derive(Debug, Clone, Default)]
pub struct AmSession {
    pub developer: Option<String>,
    pub web_bearer: Option<String>,
    pub web_user: Option<String>,
    /// Where official requests go (api.music.apple.com; a fixture in self-tests).
    pub official_base: String,
    /// Where web player requests go (amp-api.music.apple.com; a fixture in self-tests).
    pub web_base: String,
}

/// A JWT: three base64url parts, nothing else.
pub fn is_developer_token(t: &str) -> bool {
    let parts: Vec<&str> = t.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
}

/// A media-user-token as pasted: one plain value, no separators a header or cookie would break on.
pub fn valid_user_token(t: &str) -> bool {
    !t.is_empty() && t.len() <= 8192 && t.bytes().all(|b| b.is_ascii_graphic() && b != b';' && b != b',' && b != b'"' && b != b'\\')
}

pub fn is_api(url: &str) -> bool {
    url.starts_with(&format!("{API}/"))
}

fn rebase(req: &mut UpstreamRequest, base: &str) {
    if let Some(rest) = req.url.strip_prefix(API) {
        req.url = format!("{}{rest}", base.trim_end_matches('/'));
    }
}

fn put(req: &mut UpstreamRequest, name: &'static str, value: &str) -> Result<(), String> {
    req.headers.insert(name, HeaderValue::from_str(value).map_err(|_| "bad token".to_string())?);
    Ok(())
}

/// Signs [req] (the site's request to api.music.apple.com) with what [s] has.
pub fn authorize(req: &mut UpstreamRequest, s: &AmSession) -> Result<(), String> {
    let user = req.headers.get("music-user-token").and_then(|v| v.to_str().ok()).map(str::to_owned);
    let signed_out = || "Apple Music: not signed in".to_string();
    let web = |req: &mut UpstreamRequest, with_user: bool| -> Result<(), String> {
        let bearer = s.web_bearer.as_deref().ok_or_else(signed_out)?;
        req.headers.remove("music-user-token");
        put(req, "authorization", &format!("Bearer {bearer}"))?;
        if with_user {
            put(req, "media-user-token", s.web_user.as_deref().ok_or_else(signed_out)?)?;
        }
        rebase(req, &s.web_base);
        Ok(())
    };
    match user.as_deref() {
        Some(WEB_HANDLE) => web(req, true),
        Some(_) => {
            let dev = s.developer.as_deref().ok_or_else(signed_out)?;
            put(req, "authorization", &format!("Bearer {dev}"))?;
            rebase(req, &s.official_base);
            Ok(())
        }
        None => match &s.developer {
            Some(dev) => {
                let dev = dev.clone();
                put(req, "authorization", &format!("Bearer {dev}"))?;
                rebase(req, &s.official_base);
                Ok(())
            }
            None => web(req, false),
        },
    }
}

#[derive(Default)]
pub struct AppleMusic {
    /// Set by a self-test (selftest_developer_token).
    developer_override: Mutex<Option<String>>,
    /// Apple's web player token, as music.apple.com last sent it.
    web_bearer: Mutex<Option<String>>,
    /// One capture of the web player's token at a time.
    capturing: tokio::sync::Mutex<()>,
}

impl AppleMusic {
    pub fn set_developer(&self, token: Option<String>) {
        *self.developer_override.lock().unwrap() = token;
    }
    fn bearer(&self) -> Option<String> {
        self.web_bearer.lock().unwrap().clone()
    }
    fn set_bearer(&self, b: Option<String>) {
        *self.web_bearer.lock().unwrap() = b;
    }
}

/// The listener's developer token: YOUCLOUD_APPLE_DEVELOPER_TOKEN, else the file
/// `apple-music-developer-token` in the app's config folder. Only something shaped like a JWT. In a
/// self-test, only the one the test set.
pub fn developer_token(app: &AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    if state.services.fixture.is_some() {
        return state.apple.developer_override.lock().unwrap().clone();
    }
    let from_env = std::env::var("YOUCLOUD_APPLE_DEVELOPER_TOKEN").ok();
    let from_file = || app.path().app_config_dir().ok().and_then(|d| std::fs::read_to_string(d.join("apple-music-developer-token")).ok());
    from_env.or_else(from_file).map(|t| t.trim().to_owned()).filter(|t| is_developer_token(t))
}

async fn user_cookie(app: &AppHandle) -> Option<String> {
    let url = app.state::<AppState>().services.am_cookie.clone();
    logins::cookie(app, &url, USER_COOKIE).await.filter(|v| !v.is_empty())
}

/// Apple's web player token: the one held, or music.apple.com in a hidden window asked for it.
async fn web_bearer(app: &AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    if let Some(b) = state.apple.bearer() {
        return Some(b);
    }
    let _one = state.apple.capturing.lock().await;
    if let Some(b) = state.apple.bearer() {
        return Some(b);
    }
    let s = state.services.clone();
    let w = logins::open(app, Spec { label: "renew-am", url: s.am_site.clone(), visible: false, capture: Some(s.capture_script()), user_agent: None, navigation: None, popups: false }).ok()?;
    let found: Slot = Default::default();
    logins::poll(app, "renew-am", EVERY, CAPTURE_TIMEOUT, || {
        let (w, found) = (w.clone(), found.clone());
        async move {
            let got = logins::captured(&w).await.am_auth;
            let some = got.is_some();
            *found.lock().unwrap() = got;
            some
        }
    })
    .await;
    logins::close(app, "renew-am");
    let found = found.lock().unwrap().clone();
    state.apple.set_bearer(found.clone());
    found
}

/// Signs [ask] if it is for Apple Music. Err when there's nothing to sign with: the site shows
/// Apple Music as signed out. Ok(true) when it went the web player's way.
pub async fn prepare(app: &AppHandle, ask: &mut UpstreamRequest) -> Result<bool, String> {
    let s = app.state::<AppState>().services.clone();
    let developer = developer_token(app);
    let user = ask.headers.get("music-user-token").and_then(|v| v.to_str().ok()).map(str::to_owned);
    let web = user.as_deref() == Some(WEB_HANDLE) || (user.is_none() && developer.is_none());
    let session = AmSession {
        developer,
        web_bearer: if web { web_bearer(app).await } else { None },
        web_user: if user.as_deref() == Some(WEB_HANDLE) { user_cookie(app).await } else { None },
        official_base: s.am_official_api.clone(),
        web_base: s.am_web_api.clone(),
    };
    authorize(ask, &session).map(|()| web)
}

/// Apple refused the web player token: the next request captures a fresh one.
pub fn forget_web_bearer(app: &AppHandle) {
    app.state::<AppState>().apple.set_bearer(None);
}

fn hand_over(app: &AppHandle, token: String) {
    logins::hand_over(app, Token { kind: "am-token".into(), token, expires_in: None, client_token: None, expires_at: None });
}

/// What [script] (a JSON string) gives in [w].
async fn eval_json(w: &WebviewWindow, script: &str) -> Option<Value> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx = Mutex::new(Some(tx));
    w.eval_with_callback(script, move |s| {
        if let Some(tx) = tx.lock().unwrap().take() {
            let _ = tx.send(s);
        }
    })
    .ok()?;
    let raw = tokio::time::timeout(Duration::from_secs(2), rx).await.ok()?.ok()?;
    serde_json::from_str::<String>(&raw).ok().and_then(|s| serde_json::from_str(&s).ok())
}

/// `am-login`: MusicKit's sign-in with the listener's developer token when there is one, else
/// music.apple.com's own sign-in.
fn login(app: &AppHandle) -> Answer {
    let s = app.state::<AppState>().services.clone();
    let app2 = app.clone();
    match developer_token(app) {
        Some(dev) => {
            let Some(page) = s.am_auth.clone() else { return Answer::error("no sign-in page") };
            // The token only for the sign-in page itself, not for Apple's popup or anything after.
            let init = format!(
                "if (location.origin === {} && location.pathname === {}) window.__ycAmDev = {};",
                serde_json::to_string(&page.origin().ascii_serialization()).unwrap(),
                serde_json::to_string(page.path()).unwrap(),
                serde_json::to_string(&dev).unwrap()
            );
            let w = match logins::open(app, Spec { label: "login-am", url: page, visible: true, capture: Some(init), user_agent: None, navigation: None, popups: true }) {
                Ok(w) => w,
                Err(e) => return Answer::error(e),
            };
            tauri::async_runtime::spawn(async move {
                let token: Slot = Default::default();
                logins::poll(&app2, "login-am", EVERY, LOGIN_WINDOW, || {
                    let (w, token) = (w.clone(), token.clone());
                    async move {
                        let got = eval_json(&w, "(() => { try { return JSON.stringify({ token: window.__ycAm || null }) } catch (e) { return '{}' } })()").await;
                        let got = got.and_then(|v| v["token"].as_str().map(str::to_owned)).filter(|t| !t.is_empty());
                        let some = got.is_some();
                        *token.lock().unwrap() = got;
                        some
                    }
                })
                .await;
                let token = token.lock().unwrap().clone();
                if let Some(t) = token {
                    hand_over(&app2, t);
                }
                logins::close(&app2, "login-am");
            });
        }
        None => {
            let w = match logins::open(app, Spec { label: "login-am", url: s.am_login.clone(), visible: true, capture: Some(s.capture_script()), user_agent: None, navigation: None, popups: true }) {
                Ok(w) => w,
                Err(e) => return Answer::error(e),
            };
            tauri::async_runtime::spawn(async move {
                let bearer: Slot = Default::default();
                let done = logins::poll(&app2, "login-am", EVERY, LOGIN_WINDOW, || {
                    let (w, app2, bearer) = (w.clone(), app2.clone(), bearer.clone());
                    async move {
                        if bearer.lock().unwrap().is_none() {
                            let got = logins::captured(&w).await.am_auth;
                            *bearer.lock().unwrap() = got;
                        }
                        let has = bearer.lock().unwrap().is_some();
                        has && user_cookie(&app2).await.is_some()
                    }
                })
                .await;
                if done {
                    let b = bearer.lock().unwrap().clone();
                    app2.state::<AppState>().apple.set_bearer(b);
                    hand_over(&app2, WEB_HANDLE.into());
                }
                logins::close(&app2, "login-am");
            });
        }
    }
    Answer::value(true)
}

/// `am-cookie`: the listener pasted their media-user-token from music.apple.com. Kept where a
/// sign-in would leave it (the cookie store), so it outlives a restart.
async fn paste(app: &AppHandle, args: Option<&Value>) -> Answer {
    let token = args.and_then(|a| a.get("token")).and_then(Value::as_str).map(str::trim).unwrap_or("").to_owned();
    if !valid_user_token(&token) {
        return Answer::error("Это не похоже на media-user-token");
    }
    let s = app.state::<AppState>().services.clone();
    let Some(main) = app.get_webview_window("main") else { return Answer::error("no window") };
    let cookie = tauri::webview::Cookie::build((USER_COOKIE, token))
        .domain(s.am_cookie.host_str().unwrap_or_default().to_owned())
        .path("/")
        .max_age(time::Duration::days(180));
    // Foundation treats the presence of the Secure attribute as true, even for an explicit false.
    let cookie = if s.am_cookie.scheme() == "https" { cookie.secure(true) } else { cookie }.build();
    match tauri::async_runtime::spawn_blocking(move || main.set_cookie(cookie)).await {
        Ok(Ok(())) => {}
        Ok(Err(e)) => return Answer::error(e.to_string()),
        Err(e) => return Answer::error(e.to_string()),
    }
    if web_bearer(app).await.is_none() {
        return Answer::error("music.apple.com не ответил: попробуй ещё раз");
    }
    Answer::value(serde_json::json!({ "token": WEB_HANDLE }))
}

/// The `yc_call` names this module answers; None for others.
pub async fn call(app: &AppHandle, name: &str, args: Option<&Value>) -> Option<Answer> {
    Some(match name {
        "am-login" => login(app),
        "am-cookie" => paste(app, args).await,
        // Whether there is something to sign with: a developer token, or a web player sign-in.
        "am-token" => Answer::value(developer_token(app).is_some() || user_cookie(app).await.is_some()),
        _ => return None,
    })
}
