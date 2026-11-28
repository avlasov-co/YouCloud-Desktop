//! The app: one window with the site, the loopback relay behind it.

use std::{path::PathBuf, sync::Arc};

use tauri::{webview::PageLoadEvent, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::{
    bridge::{self, Bridge},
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
        .invoke_handler(tauri::generate_handler![
            bridge::yc_hello,
            bridge::yc_fetch,
            bridge::yc_call,
            selftest::selftest_done,
            selftest::selftest_phase,
            selftest::selftest_cookie
        ])
        .setup(move |app| {
            let relay = Arc::new(Relay::new(Policy::load(), Arc::new(Reqwest::new()), Some(FALLBACK.into())));
            let loopback = tauri::async_runtime::block_on(loopback::start(relay.clone(), origins()))?;
            app.manage(AppState { relay, loopback, bridge: Bridge::default() });

            let mut window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("YouCloud")
                .inner_size(1280.0, 800.0)
                .min_inner_size(960.0, 600.0)
                .use_https_scheme(true)
                .initialization_script(BRIDGE_JS);
            if let Some(dir) = std::env::var_os("YOUCLOUD_PROFILE") {
                window = window.data_directory(PathBuf::from(dir));
            }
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
        .run(tauri::generate_context!())
        .expect("YouCloud failed to start");
}
