//! The webview's cookie store, read from Rust (HttpOnly included): YouTube's sign-in for signing,
//! SoundCloud's and Spotify's sessions. Never from a sync command or event handler — Tauri's docs
//! warn that can deadlock on Windows — so only through here, off the async runtime's threads.

use tauri::{AppHandle, Manager};

/// The cookies the main window's store would send to [url], in the store's order.
pub async fn for_url(app: &AppHandle, url: &str) -> Vec<(String, String)> {
    let Some(window) = app.get_webview_window("main") else { return Vec::new() };
    let Ok(url) = url.parse::<url::Url>() else { return Vec::new() };
    let found = tauri::async_runtime::spawn_blocking(move || window.cookies_for_url(url)).await;
    match found {
        Ok(Ok(list)) => list.into_iter().map(|c| (c.name().to_owned(), c.value().to_owned())).collect(),
        Ok(Err(e)) => {
            eprintln!("youcloud: cookies: {e}");
            Vec::new()
        }
        Err(_) => Vec::new(),
    }
}
