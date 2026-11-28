// Spike: what each system webview actually does with the media and cookies YouCloud needs.
// Throwaway: its only product is docs/desktop/webview-matrix.md.
//
// A loopback server (the design the plan settles on, D2) serves the fixtures with Range and CORS
// for the app origin; the page (dist/index.html) runs each check and calls `done`.

use std::{
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    extract::{Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::get,
    Router,
};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tower_http::services::ServeDir;

#[derive(Clone, Default)]
struct Log {
    ranges: Arc<Mutex<Vec<String>>>,
}

struct Spike {
    base: String,
    log: Log,
}

const APP_ORIGINS: [&str; 3] = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];

async fn cors_and_log(State(log): State<Log>, req: Request, next: Next) -> Response {
    let origin = req.headers().get(header::ORIGIN).cloned();
    let r = req.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).unwrap_or("no-range");
    log.ranges.lock().unwrap().push(format!("{} {} {}", req.method(), req.uri().path(), r));
    let preflight = req.method() == Method::OPTIONS;
    let mut res = if preflight { StatusCode::NO_CONTENT.into_response() } else { next.run(req).await };
    let h = res.headers_mut();
    // The fixture pages on localhost (iframe check) are a foreign origin on purpose: they get no CORS.
    if let Some(o) = origin.filter(|o| APP_ORIGINS.contains(&o.to_str().unwrap_or(""))) {
        h.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, o);
        h.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, HeaderValue::from_static("range"));
        h.insert(header::ACCESS_CONTROL_EXPOSE_HEADERS, HeaderValue::from_static("content-range, content-length"));
        h.insert(header::VARY, HeaderValue::from_static("origin"));
    }
    res
}

async fn set_cookie() -> impl IntoResponse {
    let mut h = HeaderMap::new();
    h.insert(header::SET_COOKIE, HeaderValue::from_static("yc_spike=1; Path=/; HttpOnly; Max-Age=600"));
    (h, Html("<p>cookie set</p>"))
}

/// tone.mp3 served at ~128 KB/s with Range, like an upstream that is still downloading: a seek
/// far ahead can only be answered by a new Range request.
async fn slow(headers: HeaderMap) -> Response {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures/tone.mp3");
    let data = std::fs::read(path).unwrap();
    let len = data.len();
    let (start, end) = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .and_then(|r| r.strip_prefix("bytes="))
        .and_then(|r| {
            let (a, b) = r.split_once('-')?;
            let a: usize = a.parse().ok()?;
            let b: usize = if b.is_empty() { len - 1 } else { b.parse().ok()? };
            Some((a, b.min(len - 1)))
        })
        .unwrap_or((0, len - 1));
    let partial = headers.contains_key(header::RANGE);
    let body = data[start..=end].to_vec();
    let stream = futures_util::stream::unfold((body, 0usize), |(body, at)| async move {
        if at >= body.len() {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(std::env::var("SPIKE_CHUNK_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(125))).await;
        let next = (at + 16 * 1024).min(body.len());
        Some((Ok::<_, std::io::Error>(axum::body::Bytes::copy_from_slice(&body[at..next])), (body, next)))
    });
    let mut res = Response::new(axum::body::Body::from_stream(stream));
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("audio/mpeg"));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(end - start + 1));
    if partial {
        h.insert(header::CONTENT_RANGE, HeaderValue::from_str(&format!("bytes {start}-{end}/{len}")).unwrap());
        *res.status_mut() = StatusCode::PARTIAL_CONTENT;
    }
    res
}

/// A cross-origin child page: reports whether the app's initialization script ran in it.
async fn frame() -> Html<&'static str> {
    Html("<script>parent.postMessage({spikeFrame: window.__ycInit === 1}, '*')</script>")
}

#[tauri::command]
fn base(state: tauri::State<'_, Spike>) -> String {
    state.base.clone()
}

#[tauri::command]
fn ranges(state: tauri::State<'_, Spike>) -> Vec<String> {
    state.log.ranges.lock().unwrap().clone()
}

/// Opens a second webview on the loopback page that sets an HttpOnly cookie, then reads the
/// cookie store from Rust, the way sign-ins will (D7).
#[tauri::command]
async fn cookie_check(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let base = app.state::<Spike>().base.clone();
    let url: url::Url = format!("{base}/setcookie").parse().map_err(|e| format!("{e}"))?;
    let w = WebviewWindowBuilder::new(&app, "cookie", WebviewUrl::External(url.clone()))
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    tokio::time::sleep(Duration::from_secs(3)).await;
    let w2 = w.clone();
    let found = tokio::task::spawn_blocking(move || w2.cookies_for_url(url))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let _ = w.close();
    Ok(serde_json::json!(found
        .iter()
        .map(|c| serde_json::json!({ "name": c.name(), "httpOnly": c.http_only() }))
        .collect::<Vec<_>>()))
}

#[tauri::command]
fn done(results: serde_json::Value) {
    let out = std::env::var("SPIKE_OUT").unwrap_or_else(|_| "results.json".into());
    std::fs::write(&out, serde_json::to_string_pretty(&results).unwrap()).unwrap();
    eprintln!("spike: wrote {out}");
    std::process::exit(0);
}

fn main() {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let token = hex::encode(rand::random::<[u8; 32]>());
    let log = Log::default();
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("fixtures");
    let router = Router::new()
        .route("/setcookie", get(set_cookie))
        .route("/frame", get(frame))
        .route("/slow/tone.mp3", get(slow))
        .fallback_service(ServeDir::new(fixtures));
    let app_router = Router::new()
        .nest(&format!("/{token}"), router)
        .layer(middleware::from_fn_with_state(log.clone(), cors_and_log));
    let listener = rt.block_on(tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))).unwrap();
    let port = listener.local_addr().unwrap().port();
    rt.spawn(async move { axum::serve(listener, app_router).await.unwrap() });
    let base_url = format!("http://127.0.0.1:{port}/{token}");
    let frame_base = format!("http://localhost:{port}/{token}");
    eprintln!("spike: loopback {base_url}");

    // Hard stop: a check that hangs must not hang CI.
    std::thread::spawn::<_, ()>(|| {
        std::thread::sleep(Duration::from_secs(150));
        eprintln!("spike: timed out");
        std::process::exit(2);
    });

    let init = format!("window.__ycInit = 1; window.__SPIKE = {{ base: {base_url:?}, frameBase: {frame_base:?} }};");
    tauri::Builder::default()
        .manage(Spike { base: base_url, log })
        .invoke_handler(tauri::generate_handler![base, ranges, cookie_check, done])
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("YouCloud spike")
                .initialization_script_for_all_frames(&init)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("spike failed to start");
}
