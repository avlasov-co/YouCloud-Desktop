//! The webview's cookie store, read from Rust (HttpOnly included): YouTube's sign-in for signing,
//! SoundCloud's and Spotify's sessions. Never from a sync command or event handler — Tauri's docs
//! warn that can deadlock on Windows — so only through here, off the async runtime's threads.

use tauri::{AppHandle, Manager};

/// The cookies for [url] as the helper's yt-dlp wants them (a Netscape cookie file, made by the
/// helper): domain, path, flags, expiry — web/helper/ytdlp.go `cookie`.
pub async fn full_for_url(app: &AppHandle, url: &str) -> Vec<serde_json::Value> {
    let Some(window) = app.get_webview_window("main") else { return Vec::new() };
    let Ok(parsed) = url.parse::<url::Url>() else { return Vec::new() };
    let host = parsed.host_str().unwrap_or("").to_owned();
    let Ok(Ok(list)) = tauri::async_runtime::spawn_blocking(move || window.cookies_for_url(parsed)).await else { return Vec::new() };
    list.into_iter()
        .map(|c| {
            // The store gives the domain without its leading dot: a domain cookie, unless none.
            let (domain, host_only) = match c.domain() {
                Some(d) => (format!(".{}", d.trim_start_matches('.')), false),
                None => (host.clone(), true),
            };
            serde_json::json!({
                "domain": domain,
                "hostOnly": host_only,
                "path": c.path().unwrap_or("/"),
                "secure": c.secure().unwrap_or(false),
                "httpOnly": c.http_only().unwrap_or(false),
                "expirationDate": c.expires_datetime().map(|t| t.unix_timestamp() as f64).unwrap_or(0.0),
                "name": c.name(),
                "value": c.value(),
            })
        })
        .collect()
}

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
