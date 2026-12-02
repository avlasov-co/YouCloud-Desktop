//! Read cookies for the requested service from the main webview's store.
//! Tauri's synchronous accessors run off the UI and async-runtime threads.

use tauri::{webview::Cookie, AppHandle, Manager, WebviewWindow};
use url::Url;

struct StoredCookie {
    cookie: Cookie<'static>,
    host_only: bool,
}

async fn scoped(app: &AppHandle, url: &str) -> Vec<StoredCookie> {
    let Some(window) = app.get_webview_window("main") else {
        return Vec::new();
    };
    let Ok(url) = Url::parse(url) else {
        return Vec::new();
    };
    read(window, url).await
}

#[cfg(not(target_os = "macos"))]
async fn read(window: WebviewWindow, url: Url) -> Vec<StoredCookie> {
    match tauri::async_runtime::spawn_blocking(move || window.cookies_for_url(url)).await {
        Ok(Ok(list)) => list
            .into_iter()
            .map(|cookie| StoredCookie {
                host_only: cookie.domain().is_none(),
                cookie,
            })
            .collect(),
        Ok(Err(e)) => {
            eprintln!("youcloud: cookies: {e}");
            Vec::new()
        }
        Err(_) => Vec::new(),
    }
}

#[cfg(target_os = "macos")]
fn matches(url: &Url, domain: &str, path: &str, secure: bool) -> bool {
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    let domain = domain.to_ascii_lowercase();
    let same_host = host == domain.trim_start_matches('.');
    let subdomain = domain.starts_with('.') && url.domain().is_some() && host.ends_with(&domain);
    let path_matches = url
        .path()
        .strip_prefix(path)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/') || path.ends_with('/'));
    (same_host || subdomain) && path_matches && (!secure || url.scheme() == "https")
}

#[cfg(target_os = "macos")]
async fn read(window: WebviewWindow, url: Url) -> Vec<StoredCookie> {
    use std::{ptr::NonNull, sync::Mutex, time::Duration};

    use block2::RcBlock;
    use objc2_foundation::{NSArray, NSHTTPCookie};
    use objc2_web_kit::WKWebView;

    // Wry's WKWebView lookup requires an exact hostname. Preserve the native domain's
    // leading dot before Cookie::domain() removes it and apply the cookie's request scope.
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx = Mutex::new(Some(tx));
    if window
        .with_webview(move |webview| {
            // Tauri supplies a live WKWebView pointer and runs this closure on its owning thread.
            let view = unsafe { &*webview.inner().cast::<WKWebView>() };
            let handler = RcBlock::new(move |cookies: NonNull<NSArray<NSHTTPCookie>>| {
                // WebKit retains the array for the duration of this callback.
                let cookies = unsafe { cookies.as_ref() };
                let mut list = Vec::new();
                for native in cookies.to_vec() {
                    let domain = native.domain().to_string();
                    let path = native.path().to_string();
                    let secure = native.isSecure();
                    if !matches(&url, &domain, &path, secure) {
                        continue;
                    }
                    let host_only = !domain.starts_with('.');
                    let mut cookie =
                        Cookie::build((native.name().to_string(), native.value().to_string()))
                            .domain(domain)
                            .path(path)
                            .secure(secure)
                            .http_only(native.isHTTPOnly());
                    if let Some(expires) = native.expiresDate() {
                        if let Ok(expiry) = time::OffsetDateTime::from_unix_timestamp(
                            expires.timeIntervalSince1970() as i64,
                        ) {
                            if expiry <= time::OffsetDateTime::now_utc() {
                                continue;
                            }
                            cookie = cookie.expires(expiry);
                        }
                    }
                    list.push(StoredCookie {
                        cookie: cookie.build(),
                        host_only,
                    });
                }
                list.sort_by_key(|stored| {
                    std::cmp::Reverse(stored.cookie.path().unwrap_or("/").len())
                });
                if let Some(tx) = tx.lock().unwrap().take() {
                    let _ = tx.send(list);
                }
            });
            unsafe {
                view.configuration()
                    .websiteDataStore()
                    .httpCookieStore()
                    .getAllCookies(&handler)
            };
        })
        .is_err()
    {
        return Vec::new();
    }
    tokio::time::timeout(Duration::from_secs(3), rx)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
}

/// Cookies with the metadata the yt-dlp helper needs for its Netscape cookie file.
pub async fn full_for_url(app: &AppHandle, url: &str) -> Vec<serde_json::Value> {
    let host = Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .unwrap_or_default();
    scoped(app, url).await.into_iter()
        .map(|StoredCookie { cookie: c, host_only }| {
            let domain = c.domain().unwrap_or(&host);
            serde_json::json!({
                "domain": if host_only { domain.to_owned() } else { format!(".{domain}") },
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

pub async fn for_url(app: &AppHandle, url: &str) -> Vec<(String, String)> {
    scoped(app, url)
        .await
        .into_iter()
        .map(|stored| {
            (
                stored.cookie.name().to_owned(),
                stored.cookie.value().to_owned(),
            )
        })
        .collect()
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn respects_the_webkit_cookie_scope() {
        let url = Url::parse("https://music.youtube.com/youtubei/v1/menu").unwrap();
        assert!(matches(&url, ".youtube.com", "/", true));
        assert!(matches(&url, "music.youtube.com", "/youtubei", true));
        assert!(!matches(&url, "youtube.com", "/", true));
        assert!(!matches(&url, ".tube.com", "/", true));
        assert!(!matches(&url, ".youtube.com", "/youtube", true));
        assert!(!matches(&url, ".youtube.com", "/account", true));
        let plain = Url::parse("http://127.0.0.1:8000/").unwrap();
        assert!(matches(&plain, "127.0.0.1", "/", false));
        assert!(!matches(&plain, "127.0.0.1", "/", true));
        assert!(!matches(&plain, ".0.0.1", "/", false));
    }
}
