//! The loopback server: only the app may use it, and media streams through it with Range.

use std::{
    io::{Read, Write},
    sync::{Arc, Mutex},
    time::Duration,
};

use bytes::Bytes;
use futures_util::{future::BoxFuture, StreamExt};
use http::{HeaderMap, HeaderValue};
use tokio::sync::Notify;
use youcloud_desktop::{
    local_music::{self, Library},
    logins::Logins,
    loopback::{self, Loopback},
    policy::Policy,
    relay::{Body, Relay, Reply, Upstream, UpstreamRequest},
    spotify_audio::Spotify,
};

const APP: &str = "tauri://localhost";

/// An upstream that answers every call with [reply_for] and records the requests.
struct Fake {
    calls: Arc<Mutex<Vec<UpstreamRequest>>>,
    reply_for: Box<dyn Fn(&UpstreamRequest) -> Reply + Send + Sync>,
}

impl Upstream for Fake {
    fn send(&self, req: UpstreamRequest) -> BoxFuture<'static, Result<Reply, String>> {
        let reply = (self.reply_for)(&req);
        self.calls.lock().unwrap().push(req);
        Box::pin(async move { Ok(reply) })
    }
}

fn ok(body: &'static str) -> Reply {
    Reply { status: 200, headers: HeaderMap::new(), body: Body::from_bytes(Bytes::from_static(body.as_bytes())) }
}

async fn start(reply_for: impl Fn(&UpstreamRequest) -> Reply + Send + Sync + 'static) -> (Loopback, Arc<Mutex<Vec<UpstreamRequest>>>) {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let relay = Relay::new(Policy::load(), Arc::new(Fake { calls: calls.clone(), reply_for: Box::new(reply_for) }), None);
    let lb = loopback::start(Arc::new(relay), Arc::default(), spotify(), Arc::new(Logins::default()), vec![APP.to_owned()]).await.unwrap();
    (lb, calls)
}

/// The built-in Spotify client, pointed at a scratch folder: with no token it declines every track,
/// which is what the loopback is checked against here.
fn spotify() -> Arc<Spotify> {
    Spotify::new(std::env::temp_dir().join("youcloud-test-spotify"))
}

fn client() -> reqwest::Client {
    reqwest::Client::builder().no_proxy().build().unwrap()
}

#[tokio::test]
async fn base_has_the_shape_the_site_accepts() {
    let (lb, _) = start(|_| ok("")).await;
    let re = regex::Regex::new(r"^http://127\.0\.0\.1:\d+/[0-9a-f]{64}$").unwrap();
    assert!(re.is_match(&lb.base), "{}", lb.base);
}

#[tokio::test]
async fn rejects_without_token() {
    let (lb, calls) = start(|_| ok("")).await;
    let res = client().get(format!("http://127.0.0.1:{}/x/lrclib.net/api/get", lb.port)).send().await.unwrap();
    assert_eq!(res.status(), 403);
    let wrong = format!("http://127.0.0.1:{}/{}/x/lrclib.net/api/get", lb.port, "0".repeat(64));
    assert_eq!(client().get(wrong).send().await.unwrap().status(), 403);
    assert!(calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn rejects_foreign_origin() {
    let (lb, calls) = start(|_| ok("")).await;
    let res = client().get(format!("{}/x/lrclib.net/api/get", lb.base)).header("origin", "https://evil.com").send().await.unwrap();
    assert_eq!(res.status(), 403);
    assert_eq!(res.headers().get("access-control-allow-origin"), None);
    assert!(calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn rejects_rebinding_host() {
    let (lb, calls) = start(|_| ok("")).await;
    let path = lb.base.split_once(&format!(":{}", lb.port)).unwrap().1.to_owned();
    let port = lb.port;
    let status = tokio::task::spawn_blocking(move || {
        let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(s, "GET {path}/x/lrclib.net/api/get HTTP/1.1\r\nHost: evil.com\r\nConnection: close\r\n\r\n").unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        out.lines().next().unwrap().to_owned()
    })
    .await
    .unwrap();
    assert!(status.contains(" 403 "), "{status}");
    assert!(calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn range_passes_through_as_206() {
    let (lb, calls) = start(|req| {
        let mut headers = HeaderMap::new();
        assert_eq!(req.headers.get("range").unwrap(), "bytes=1000-");
        headers.insert("content-range", HeaderValue::from_static("bytes 1000-1003/1004"));
        headers.insert("content-type", HeaderValue::from_static("audio/mpeg"));
        Reply { status: 206, headers, body: Body::from_bytes(Bytes::from_static(b"abcd")) }
    })
    .await;
    let res = client().get(format!("{}/x/cf-media.sndcdn.com/a.mp3", lb.base)).header("range", "bytes=1000-").send().await.unwrap();
    assert_eq!(res.status(), 206);
    assert_eq!(res.headers()["content-range"], "bytes 1000-1003/1004");
    assert_eq!(res.bytes().await.unwrap(), Bytes::from_static(b"abcd"));
    assert_eq!(calls.lock().unwrap()[0].url, "https://cf-media.sndcdn.com/a.mp3");
}

#[tokio::test]
async fn cors_for_app_origin() {
    let (lb, _) = start(|_| ok("{}")).await;
    let res = client().get(format!("{}/x/lrclib.net/api/get", lb.base)).header("origin", APP).send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["access-control-allow-origin"], APP);
    let pre = client()
        .request(reqwest::Method::OPTIONS, format!("{}/x/lrclib.net/api/get", lb.base))
        .header("origin", APP)
        .header("access-control-request-method", "POST")
        .header("access-control-request-headers", "content-type, x-yc-cookie")
        .send()
        .await
        .unwrap();
    assert_eq!(pre.status(), 204);
    assert_eq!(pre.headers()["access-control-allow-origin"], APP);
    let allowed = pre.headers()["access-control-allow-headers"].to_str().unwrap().to_owned();
    assert!(allowed.contains("x-yc-cookie") && allowed.contains("content-type"), "{allowed}");
}

#[tokio::test]
async fn playlist_rewritten_to_token_base() {
    let (lb, _) = start(|_| {
        let mut headers = HeaderMap::new();
        headers.insert("content-type", HeaderValue::from_static("application/vnd.apple.mpegurl"));
        Reply { status: 200, headers, body: Body::from_bytes(Bytes::from_static(b"#EXTM3U\nhttps://cf-hls-media.sndcdn.com/media/s1.mp3\n")) }
    })
    .await;
    let token_path = lb.base.split_once(&format!(":{}", lb.port)).unwrap().1.to_owned();
    let text = client().get(format!("{}/x/cf-hls-media.sndcdn.com/p.m3u8", lb.base)).send().await.unwrap().text().await.unwrap();
    assert_eq!(text, format!("#EXTM3U\n{token_path}/x/cf-hls-media.sndcdn.com/media/s1.mp3\n"));
}

#[tokio::test]
async fn body_streams() {
    let release = Arc::new(Notify::new());
    let gate = release.clone();
    let (lb, _) = start(move |_| {
        let gate = gate.clone();
        let stream = futures_util::stream::iter(vec![Ok(Bytes::from_static(b"first"))]).chain(futures_util::stream::once(async move {
            gate.notified().await;
            Ok(Bytes::from_static(b"second"))
        }));
        Reply { status: 200, headers: HeaderMap::new(), body: Body::from_stream(stream) }
    })
    .await;
    let res = client().get(format!("{}/x/cf-media.sndcdn.com/a.mp3", lb.base)).send().await.unwrap();
    let mut chunks = res.bytes_stream();
    let first = tokio::time::timeout(Duration::from_secs(2), chunks.next()).await.expect("first chunk before upstream finished");
    assert_eq!(first.unwrap().unwrap(), Bytes::from_static(b"first"));
    release.notify_one();
    let second = tokio::time::timeout(Duration::from_secs(2), chunks.next()).await.unwrap();
    assert_eq!(second.unwrap().unwrap(), Bytes::from_static(b"second"));
}

/// A loopback over a library of one file, so `lo/` and `lo-dec/` have something to serve.
async fn start_with_library() -> (Loopback, String) {
    let dir = tempfile::tempdir().unwrap();
    let (home, music) = (dir.path().join("home"), dir.path().join("music"));
    std::mem::forget(dir);
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&music).unwrap();
    let file = music.join("one.wav");
    std::fs::write(&file, local_music::wav(2)).unwrap();
    std::fs::write(home.join("local-music.json"), serde_json::to_vec(&serde_json::json!({ "folders": [music] })).unwrap()).unwrap();

    let lib = std::sync::Arc::new(Library::default());
    lib.load(home);
    assert_eq!(lib.rescan().await, 1);
    let relay = Relay::new(Policy::load(), Arc::new(Fake { calls: Default::default(), reply_for: Box::new(|_| ok("")) }), None);
    let lb = loopback::start(Arc::new(relay), lib, spotify(), Arc::new(Logins::default()), vec![APP.to_owned()]).await.unwrap();
    (lb, local_music::track_id(&file))
}

#[tokio::test]
async fn local_files_stream_with_range() {
    let (lb, id) = start_with_library().await;
    let res = client().get(format!("{}/lo/{id}", lb.base)).header("origin", APP).send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["content-type"], "audio/wav");
    assert_eq!(res.headers()["accept-ranges"], "bytes");
    let part = client().get(format!("{}/lo/{id}", lb.base)).header("origin", APP).header("range", "bytes=0-99").send().await.unwrap();
    assert_eq!(part.status(), 206);
    assert_eq!(part.bytes().await.unwrap().len(), 100);
}

#[tokio::test]
async fn a_decoded_track_is_served_as_wav_and_seeks() {
    // The site asks for this when the webview has no decoder for the file's codec: the app's own
    // PCM, served with Range so a seek is a byte range and not a second decode.
    let (lb, id) = start_with_library().await;
    let res = client().get(format!("{}/lo-dec/{id}", lb.base)).header("origin", APP).send().await.unwrap();
    assert_eq!(res.status(), 200);
    assert_eq!(res.headers()["content-type"], "audio/wav");
    let bytes = res.bytes().await.unwrap();
    assert_eq!(&bytes[0..4], b"RIFF");
    assert_eq!(&bytes[8..12], b"WAVE");
    let part = client().get(format!("{}/lo-dec/{id}", lb.base)).header("origin", APP).header("range", "bytes=44-107").send().await.unwrap();
    assert_eq!(part.status(), 206);
    assert_eq!(part.bytes().await.unwrap().len(), 64, "one second of 8 kHz mono 16-bit");
    assert_eq!(client().get(format!("{}/lo-dec/lo:t:nope", lb.base)).header("origin", APP).send().await.unwrap().status(), 404);
}
