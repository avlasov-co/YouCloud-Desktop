//! The app: one window with the site, the loopback relay behind it.

use std::{path::PathBuf, sync::Arc};

use tauri::{webview::PageLoadEvent, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

use crate::{
    apple_music::AppleMusic,
    bridge::{self, Bridge},
    helper::Helper,
    logins::{Logins, Services},
    sc_writes::ScPages,
    loopback::{self, Loopback},
    policy::Policy,
    relay::{Relay, Reqwest},
    selftest,
};

/// The site's origin in the app: `tauri://localhost` on macOS and Linux; on Windows
/// `https://tauri.localhost` (use_https_scheme, so the page is a secure context there too).
pub const APP_ORIGINS: [&str; 2] = ["tauri://localhost", "https://tauri.localhost"];
/// Where SoundCloud goes when it can't be reached at all: the public Worker.
pub const FALLBACK: &str = "https://youcloud.inkerror67.workers.dev/x/";

pub struct AppState {
    pub relay: Arc<Relay>,
    pub loopback: Loopback,
    pub bridge: Bridge,
    pub logins: Arc<Logins>,
    pub services: Services,
    pub sc_pages: ScPages,
    pub helper: Helper,
    pub apple: AppleMusic,
    pub local: Arc<crate::local_music::Library>,
    pub spotify: Arc<crate::spotify_audio::Spotify>,
    /// Spicetify extensions the listener put in the config folder, or installed from Settings.
    pub extensions: Arc<crate::extensions::Extensions>,
}

/// Where the webviews keep their data: YOUCLOUD_PROFILE (tests), else Tauri's default. Every
/// window uses the same one, so a sign-in window's cookies are the main window's.
pub fn data_dir() -> Option<PathBuf> {
    std::env::var_os("YOUCLOUD_PROFILE").map(PathBuf::from)
}

pub(crate) fn with_profile<'a, R: Runtime, M: Manager<R>>(
    builder: WebviewWindowBuilder<'a, R, M>,
) -> WebviewWindowBuilder<'a, R, M> {
    let Some(dir) = data_dir() else { return builder };
    #[cfg(target_os = "macos")]
    {
        use sha1::{Digest, Sha1};
        // WKWebView uses a store identifier, rather than a directory, on macOS 14 and later.
        let hash = Sha1::digest(dir.to_string_lossy().as_bytes());
        let mut identifier = [0; 16];
        identifier.copy_from_slice(&hash[..16]);
        builder.profile_identifier(identifier)
    }
    #[cfg(not(target_os = "macos"))]
    builder.data_directory(dir)
}

/// The page half of the bridge, run before the site's own scripts.
const BRIDGE_JS: &str = include_str!("../../src/bridge.js");

fn origins() -> Vec<String> {
    let mut o: Vec<String> = APP_ORIGINS.iter().map(|s| s.to_string()).collect();
    if cfg!(debug_assertions) {
        o.push("http://localhost:5190".into());
    }
    o
}

pub fn run() {
    let selftest = selftest::script();
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            eprintln!("youcloud: second instance — focusing the first");
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        // The main window is the app: closing it quits, even with a hidden service window open
        // (the SoundCloud page, a renewal), which would otherwise keep the process alive — and the
        // single-instance lock would then have no window to show on the next launch.
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            bridge::yc_hello,
            bridge::yc_fetch,
            bridge::yc_call,
            bridge::yc_yt_stream,
            bridge::yc_presence,
            selftest::selftest_done,
            selftest::selftest_phase,
            selftest::selftest_cookie,
            selftest::selftest_windows,
            selftest::selftest_tidal_complete_loaded,
            selftest::selftest_visible,
            selftest::selftest_fixtures,
            selftest::selftest_close_main,
            selftest::selftest_forget_cookie,
            selftest::selftest_developer_token,
            selftest::selftest_console_windows,
            selftest::selftest_restart_helper,
            selftest::selftest_local_fixture
        ])
        .setup(move |app| {
            let relay = Arc::new(Relay::new(Policy::load(), Arc::new(Reqwest::new()), Some(FALLBACK.into())));
            let logins = Arc::new(Logins::default());
            // The listener's own files: folders and index in the config folder (a self-test's profile).
            let local = Arc::new(crate::local_music::Library::default());
            if let Some(home) = data_dir().or_else(|| app.path().app_config_dir().ok()) {
                local.load(home);
            }
            // Spotify's own sound, made here: cached in a folder of its own under the config folder.
            // Its own, because the cache is pruned on exit and must never reach the library's files.
            let spotify = crate::spotify_audio::Spotify::new(
                data_dir().or_else(|| app.path().app_config_dir().ok()).unwrap_or_else(std::env::temp_dir).join("spotify"),
            );
            let loopback = tauri::async_runtime::block_on(loopback::start(relay.clone(), local.clone(), spotify.clone(), logins.clone(), origins()))?;
            let services = if selftest.is_some() && std::env::var_os("YOUCLOUD_SELFTEST_FIXTURES").is_some() {
                Services::fixture(&tauri::async_runtime::block_on(selftest::fixtures())?)
            } else {
                // MusicKit's sign-in page is served by the loopback (apple_music::AUTH_PAGE).
                Services { am_auth: format!("{}/am/auth", loopback.base).parse().ok(), ..Services::real() }
            };
            // Spicetify extensions live under the config folder too, and are only ever read from
            // there: nothing is fetched until the listener asks for an extension by name.
            let extensions = Arc::new(crate::extensions::Extensions::new(
                data_dir().or_else(|| app.path().app_config_dir().ok()).unwrap_or_else(std::env::temp_dir).join("extensions"),
            ));
            app.manage(AppState { relay, loopback, bridge: Bridge::default(), logins, services, sc_pages: ScPages::default(), helper: Helper::bundled(), apple: AppleMusic::default(), local: local.clone(), spotify, extensions });
            // Files may have changed while the app was closed: the index catches up quietly.
            tauri::async_runtime::spawn(async move {
                local.rescan().await;
            });

            let mut window = with_profile(WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("YouCloud")
                .inner_size(1280.0, 800.0)
                .min_inner_size(960.0, 600.0)
                .use_https_scheme(true)
                .initialization_script(BRIDGE_JS));
            if let Some(script) = selftest.clone() {
                window = window.on_page_load(move |w, p| {
                    if p.event() == PageLoadEvent::Finished {
                        let _ = w.eval(&script);
                    }
                });
            }
            window.build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("YouCloud failed to start")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                crate::spotify_audio::prune(&app.state::<AppState>().spotify.cache_dir(), 2 << 30);
            }
        });
}
