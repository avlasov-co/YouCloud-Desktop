//! Self-tests: `YOUCLOUD_SELFTEST=<file.js>` runs that script in the main webview after every
//! page load; it reports through `selftest_done` and the app exits 0 (all passed) or 1. Works the
//! same on every OS, which tauri-driver (no macOS) doesn't.

use std::time::Duration;

/// The self-test script, when one was asked for.
pub fn script() -> Option<String> {
    let path = std::env::var_os("YOUCLOUD_SELFTEST")?;
    let script = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("selftest {path:?}: {e}"));
    // Console windows open before the app started aren't the app's (selftest_console_windows).
    let _ = BASELINE.set(console::windows().into_iter().map(|(h, _)| h).collect());
    // A self-test that hangs must not hang CI. YOUCLOUD_SELFTEST_TIMEOUT: seconds, for a test that
    // waits on downloads (the helper's first yt-dlp).
    let limit = std::env::var("YOUCLOUD_SELFTEST_TIMEOUT").ok().and_then(|s| s.parse().ok()).unwrap_or(100);
    std::thread::spawn::<_, ()>(move || {
        std::thread::sleep(Duration::from_secs(limit));
        eprintln!("selftest: timed out");
        std::process::exit(2);
    });
    Some(script)
}

static BASELINE: std::sync::OnceLock<Vec<isize>> = std::sync::OnceLock::new();

/// Whether this run is a self-test. Every selftest_* command is allowed to the main window, so
/// outside one they answer nothing: the site, and any extension it runs, must learn nothing here.
fn on() -> bool {
    std::env::var_os("YOUCLOUD_SELFTEST").is_some()
}

/// The visible console windows on the desktop: (handle, "class: title"). Windows only.
mod console {
    #[cfg(windows)]
    pub fn windows() -> Vec<(isize, String)> {
        use windows_sys::{
            core::BOOL,
            Win32::{
                Foundation::{HWND, LPARAM},
                UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowTextW, IsWindowVisible},
            },
        };
        // The classic console host's window, and Windows Terminal's when it is the default terminal.
        const CLASSES: [&str; 2] = ["ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS"];
        unsafe extern "system" fn each(hwnd: HWND, out: LPARAM) -> BOOL {
            let out = unsafe { &mut *(out as *mut Vec<(isize, String)>) };
            if unsafe { IsWindowVisible(hwnd) } == 0 {
                return 1;
            }
            let mut class = [0u16; 128];
            let n = unsafe { GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32) }.max(0) as usize;
            let class = String::from_utf16_lossy(&class[..n]);
            if CLASSES.contains(&class.as_str()) {
                let mut title = [0u16; 512];
                let t = unsafe { GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32) }.max(0) as usize;
                out.push((hwnd as isize, format!("{class}: {}", String::from_utf16_lossy(&title[..t]))));
            }
            1
        }
        let mut out: Vec<(isize, String)> = Vec::new();
        unsafe { EnumWindows(Some(each), &mut out as *mut Vec<(isize, String)> as LPARAM) };
        out
    }

    #[cfg(not(windows))]
    pub fn windows() -> Vec<(isize, String)> {
        Vec::new()
    }
}

/// Console windows that appeared since the app started: none, if every process it starts is
/// started without one (helper.rs, web/helper hideWindow).
#[tauri::command]
pub fn selftest_console_windows() -> Vec<String> {
    if !on() {
        return Vec::new();
    }
    let before = BASELINE.get().cloned().unwrap_or_default();
    console::windows().into_iter().filter(|(h, _)| !before.contains(h)).map(|(_, w)| w).collect()
}

/// Stops the helper; the next request starts it again, as after it died.
#[tauri::command]
pub async fn selftest_restart_helper(app: tauri::AppHandle) {
    use tauri::Manager;
    if std::env::var_os("YOUCLOUD_SELFTEST").is_none() {
        return;
    }
    app.state::<crate::app::AppState>().helper.stop().await;
}

/// Which run of a phased self-test this is ("// phases: N" in the script; desktop/scripts/selftest.sh).
#[tauri::command]
pub fn selftest_phase() -> String {
    if !on() {
        return String::new();
    }
    std::env::var("YOUCLOUD_SELFTEST_PHASE").unwrap_or_else(|_| "1".into())
}

/// Sets ("set") or reads ("get", the names) a cookie on YouTube in the main window's store, the
/// way a sign-in would leave one: to see sign-ins outlive a restart. Only in a self-test. (On
/// WebKitGTK, wry drops a leading dot from the domain, so a cookie set from here is host-only.)
#[tauri::command]
pub async fn selftest_cookie(app: tauri::AppHandle, action: String) -> Result<Vec<String>, String> {
    use tauri::Manager;
    if std::env::var_os("YOUCLOUD_SELFTEST").is_none() {
        return Err("not a self-test".into());
    }
    if action == "set" {
        let w = app.get_webview_window("main").ok_or("no main window")?;
        let cookie = tauri::webview::Cookie::build(("YC_SELFTEST", "1"))
            .domain("music.youtube.com")
            .path("/")
            .secure(true)
            .max_age(time::Duration::days(1))
            .build();
        tauri::async_runtime::spawn_blocking(move || w.set_cookie(cookie)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    }
    Ok(crate::cookies::for_url(&app, "https://music.youtube.com/").await.into_iter().map(|(n, _)| n).collect())
}

#[tauri::command]
pub fn selftest_done(ok: bool, results: serde_json::Value) {
    if std::env::var_os("YOUCLOUD_SELFTEST").is_none() {
        return;
    }
    if let Some(obj) = results.as_object() {
        for (name, r) in obj {
            let pass = r["pass"].as_bool().unwrap_or(false);
            eprintln!("{} {name} — {}", if pass { "PASS" } else { "FAIL" }, r["detail"].as_str().unwrap_or(""));
        }
    }
    std::process::exit(if ok { 0 } else { 1 });
}

/// Whether Tidal's return page ever loaded (tidal-lastfm.js): the code has to be caught off its
/// address before that page is asked for, so false is what proves it was.
#[tauri::command]
pub fn selftest_tidal_complete_loaded() -> bool {
    if !on() {
        return false;
    }
    TI_COMPLETE_LOADED.load(std::sync::atomic::Ordering::SeqCst)
}

/// The windows open now, by label: a self-test sees sign-in windows come and go.
#[tauri::command]
pub fn selftest_windows(app: tauri::AppHandle) -> Vec<String> {
    use tauri::Manager;
    if !on() {
        return Vec::new();
    }
    app.webview_windows().into_keys().collect()
}

/// Closes the main window, as the listener would.
#[tauri::command]
pub fn selftest_close_main(app: tauri::AppHandle) {
    use tauri::Manager;
    if std::env::var_os("YOUCLOUD_SELFTEST").is_none() {
        return;
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.close();
    }
}

/// Whether the window [label] is shown.
#[tauri::command]
pub fn selftest_visible(app: tauri::AppHandle, label: String) -> bool {
    use tauri::Manager;
    if !on() {
        return false;
    }
    app.get_webview_window(&label).and_then(|w| w.is_visible().ok()).unwrap_or(false)
}

/// Deletes the cookie [name] the main window's store would send to [url]: a signed-out start.
#[tauri::command]
pub async fn selftest_forget_cookie(app: tauri::AppHandle, url: String, name: String) -> Result<(), String> {
    use tauri::Manager;
    if std::env::var_os("YOUCLOUD_SELFTEST").is_none() {
        return Err("not a self-test".into());
    }
    let w = app.get_webview_window("main").ok_or("no main window")?;
    let parsed: url::Url = url.parse().map_err(|_| "bad url")?;
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        for c in w.cookies_for_url(parsed).map_err(|e| e.to_string())? {
            if c.name() == name {
                w.delete_cookie(c).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The developer token Apple Music signs with in this self-test (apple_music::developer_token).
#[tauri::command]
pub fn selftest_developer_token(app: tauri::AppHandle, token: Option<String>) {
    use tauri::Manager;
    if std::env::var_os("YOUCLOUD_SELFTEST").is_none() {
        return;
    }
    app.state::<crate::app::AppState>().apple.set_developer(token);
}

/// A folder of music for a self-test: under a Cyrillic name, two tagged WAVs (2 s and 1 s) and a
/// cover.jpg. Its path.
#[tauri::command]
pub fn selftest_local_fixture() -> Result<String, String> {
    use lofty::{config::WriteOptions, prelude::*, tag::{Tag, TagType}};
    if std::env::var_os("YOUCLOUD_SELFTEST").is_none() {
        return Err("not a self-test".into());
    }
    let dir = std::env::temp_dir().join(format!("yc-local-{}", hex::encode(rand::random::<[u8; 6]>()))).join("Музыка");
    let songs = [("Band/LP/01 one.wav", 2, "One", "Band", "LP", 1), ("Группа/Альбом/01.wav", 1, "Два", "Группа", "Альбом", 1)];
    for (rel, secs, title, artist, album, n) in songs {
        let path = dir.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        std::fs::write(&path, crate::local_music::wav(secs)).map_err(|e| e.to_string())?;
        let mut tag = Tag::new(TagType::RiffInfo);
        tag.set_title(title.into());
        tag.set_artist(artist.into());
        tag.set_album(album.into());
        tag.set_track(n);
        tag.save_to_path(&path, WriteOptions::default()).map_err(|e| e.to_string())?;
    }
    std::fs::write(dir.join("Band/LP/cover.jpg"), [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, b'J', b'F', b'I', b'F', 0, 0xff, 0xd9]).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

/// The fixtures' base address.
#[tauri::command]
pub fn selftest_fixtures(app: tauri::AppHandle) -> String {
    use tauri::Manager;
    if !on() {
        return String::new();
    }
    let base = app.state::<crate::app::AppState>().services.sc_cookie.clone();
    base.origin().ascii_serialization()
}

/// Pages that behave as the services' do where sign-ins are concerned (YOUCLOUD_SELFTEST_FIXTURES):
/// a sign-in that leaves the session cookie, a site whose page sends its API the token, Yandex's
/// return with #access_token. Served on 127.0.0.1; returns the base address.
static PASSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Set when Tidal's return page actually loaded. The code has to be caught off its address before
/// that page is asked for, so this staying false is what proves it was.
static TI_COMPLETE_LOADED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// [body] if [headers] sign the request one of the two right ways (apple_music.rs), else 401.
fn am_fixture(headers: &axum::http::HeaderMap, body: &'static str) -> axum::response::Response {
    use axum::response::IntoResponse;
    let h = |n: &str| headers.get(n).and_then(|v| v.to_str().ok()).unwrap_or("");
    let web = h("authorization") == "Bearer WEBDEV" && matches!(h("media-user-token"), "PASTED" | "LOGGEDIN");
    let official = h("authorization") == "Bearer eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJUIn0.c2ln" && h("music-user-token") == "MUT";
    if web || official {
        ([(axum::http::header::CONTENT_TYPE, "application/json")], body).into_response()
    } else {
        (axum::http::StatusCode::UNAUTHORIZED, r#"{"errors":[{"status":"401"}]}"#).into_response()
    }
}

pub async fn fixtures() -> std::io::Result<String> {
    use axum::{
        http::header,
        response::{Html, IntoResponse},
        routing::get,
        Router,
    };
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0)).await?;
    let base = format!("http://127.0.0.1:{}", listener.local_addr()?.port());
    let page = |cookie: Option<&'static str>, body: String| {
        let mut headers = axum::http::HeaderMap::new();
        if let Some(c) = cookie {
            headers.insert(header::SET_COOKIE, c.parse().unwrap());
        }
        (headers, Html(body)).into_response()
    };
    let b = base.clone();
    let app = Router::new()
        .route("/sc/signin", get(move || async move { page(Some("oauth_token=newtok; Path=/; Max-Age=3600"), "<p>SoundCloud: signed in</p>".into()) }))
        .route("/sc/discover", {
            let b = b.clone();
            get(move || async move { page(None, format!("<script>fetch('{b}/sc-api/me', {{ headers: {{ Authorization: 'OAuth renewed' }} }})</script>")) })
        })
        .route("/ya/authorize", get(move || async move { page(None, "<script>location.href = 'https://ya-return.test/#access_token=T&token_type=bearer&expires_in=31536000'</script>".into()) }))
        .route("/yt/login", get(move || async move { page(Some("SAPISID=s1; Path=/; Max-Age=3600"), "<p>Google: signed in</p>".into()) }))
        .route("/sp/login", get(move || async move { page(Some("sp_dc=abc; Path=/; Max-Age=3600; HttpOnly"), "<script>location.href = '/sp/'</script>".into()) }))
        .route("/sp/", {
            let b = b.clone();
            get(move || async move {
                page(None, format!("<script>const x = new XMLHttpRequest(); x.open('GET', '{b}/sp-api/v1/me'); x.setRequestHeader('authorization', 'Bearer X' + Date.now()); x.setRequestHeader('client-token', 'Y'); x.send()</script>"))
            })
        })
        .route("/scpage/", get(move || async move { page(None, "<p>SoundCloud</p>".into()) }))
        .route("/scapi/users/1/track_likes/2", axum::routing::put(move || async move {
            // Refused with DataDome's captcha address until the check is "passed" (/flip).
            if PASSED.load(std::sync::atomic::Ordering::SeqCst) {
                (axum::http::StatusCode::OK, "{}").into_response()
            } else {
                (axum::http::StatusCode::FORBIDDEN, r#"{"url":"https://geo.captcha-delivery.com/captcha/?initialCid=x"}"#).into_response()
            }
        }))
        // Apple Music: the web player (its page sends the API its token; /login also signs in),
        // MusicKit's sign-in (gives 'MUT' when the app handed it a developer token), and an API
        // that answers only requests signed one of the two right ways.
        .route("/amsite/", {
            let b = b.clone();
            get(move || async move { page(None, format!("<script>fetch('{b}/amapi/v1/catalog/es/charts', {{ headers: {{ Authorization: 'Bearer WEBDEV' }} }})</script>")) })
        })
        .route("/amsite/login", {
            let b = b.clone();
            get(move || async move {
                page(Some("media-user-token=LOGGEDIN; Path=/; Max-Age=3600"), format!("<script>fetch('{b}/amapi/v1/catalog/es/charts', {{ headers: {{ Authorization: 'Bearer WEBDEV' }} }})</script>"))
            })
        })
        .route("/amauth", get(move || async move { page(None, "<script>if (window.__ycAmDev) window.__ycAm = 'MUT'</script>".into()) }))
        .route("/amapi/v1/me/storefront", get(|headers: axum::http::HeaderMap| async move { am_fixture(&headers, r#"{"data":[{"id":"es","type":"storefronts"}]}"#) }))
        .route("/amapi/v1/me/library/songs", get(|headers: axum::http::HeaderMap| async move {
            am_fixture(&headers, r#"{"data":[{"id":"i.abc","type":"library-songs","attributes":{"name":"Song","artistName":"Artist","albumName":"Album","durationInMillis":200000,"playParams":{"id":"i.abc","kind":"song","isLibrary":true,"catalogId":"123"}}},{"id":"i.up","type":"library-songs","attributes":{"name":"Library Only","artistName":"Me","durationInMillis":60000,"playParams":{"id":"i.up","kind":"song","isLibrary":true}}}],"meta":{"total":2}}"#)
        }))
        // Tidal: its authorize page sends the listener back to its own /complete with a code, which
        // the app must take from the address before that page is asked for at all. The page it would
        // open is a page that fails the test if it ever loads.
        .route("/ti/auth", {
            let b = b.clone();
            get(move || async move { page(None, format!("<script>location.href = '{b}/ti/complete?code=C1&state=x'</script>")) })
        })
        // Asking for this page is itself the failure: the code has to be caught off its address
        // before it is requested, so the flag is set here rather than by the page's own script.
        .route("/ti/complete", get(move || async move {
            TI_COMPLETE_LOADED.store(true, std::sync::atomic::Ordering::SeqCst);
            page(None, "<p>TIDAL COMPLETE LOADED: the code was not caught before the page</p>".into())
        }))
        // Last.fm's allow page: nothing to catch — the page polls its own API, and the app only has
        // to show this and take it away when asked.
        .route("/lf/auth/", get(move || async move { page(None, "<p>Last.fm: allow YouCloud?</p>".into()) }))
        .route("/flip", get(|| async {
            PASSED.store(true, std::sync::atomic::Ordering::SeqCst);
            "ok"
        }))
        .fallback(|| async { "{}" });
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(base)
}
