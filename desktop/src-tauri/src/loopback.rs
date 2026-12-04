//! The app's own `/x/`: a loopback HTTP server on 127.0.0.1 that serves the relay to the site.
//!
//! Not the webview's custom scheme: its responses are buffered whole, and on Linux the scheme
//! handler gets no request headers at all, Range included, so audio could neither stream nor
//! seek. Here media streams, Range passes through, and CORS is set for the app's origin, which
//! also lets the player's wave read YouTube's sound.
//!
//! Only the app may use it: the path carries a token made new each launch, the Host must be this
//! address (no DNS rebinding), and an Origin, when there is one, must be the app's.

use std::{io, net::SocketAddr, path::Path, sync::Arc};

use axum::{
    body::Body as AxumBody,
    extract::{Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use bytes::Bytes;

use crate::{
    local_music::{self, Library},
    relay::{Incoming, Relay},
    spotify_audio::Spotify,
};

/// What a request body may weigh: the site sends JSON and forms, never media.
const MAX_BODY: usize = 16 << 20;
const EXPOSE: &str = "content-range, content-length, accept-ranges, content-type, etag, x-yc-upstream";

pub struct Loopback {
    /// `http://127.0.0.1:<port>/<token>`: what the site puts before `/x/…`.
    pub base: String,
    pub port: u16,
    pub token: String,
}

struct Server {
    relay: Arc<Relay>,
    /// So a Spotify request can pick up the access token the site renewed since the last one.
    logins: Arc<crate::logins::Logins>,
    /// The listener's own files, served by id at `/<token>/lo/<id>` (and their covers at `lo-art/`).
    local: Arc<Library>,
    /// Spotify's own sound, decrypted here and served by track id at `/<token>/sp/<id>`.
    spotify: Arc<Spotify>,
    origins: Vec<String>,
    host: String,
    /// `/<token>/x/`
    prefix: String,
}

pub async fn start(relay: Arc<Relay>, local: Arc<Library>, spotify: Arc<Spotify>, logins: Arc<crate::logins::Logins>, app_origins: Vec<String>) -> io::Result<Loopback> {
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await?;
    let port = listener.local_addr()?.port();
    let token = hex::encode(rand::random::<[u8; 32]>());
    let server = Arc::new(Server {
        relay,
        local,
        spotify,
        logins,
        origins: app_origins,
        host: format!("127.0.0.1:{port}"),
        prefix: format!("/{token}/x/"),
    });
    let app = Router::new().fallback(handle).with_state(server);
    tokio::spawn(async move {
        if let Err(e) = axum::serve(listener, app).await {
            eprintln!("youcloud: loopback stopped: {e}");
        }
    });
    Ok(Loopback { base: format!("http://127.0.0.1:{port}/{token}"), port, token })
}

fn refuse(status: StatusCode) -> Response {
    (status, [(header::CACHE_CONTROL, "no-store")]).into_response()
}

/// The app origin a request came from, when it came from one.
fn app_origin<'a>(s: &Server, headers: &'a HeaderMap) -> Result<Option<&'a HeaderValue>, ()> {
    match headers.get(header::ORIGIN) {
        None => Ok(None),
        Some(o) if s.origins.iter().any(|a| a.as_bytes() == o.as_bytes()) => Ok(Some(o)),
        Some(_) => Err(()),
    }
}

fn cors(headers: &mut HeaderMap, origin: &HeaderValue) {
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, origin.clone());
    headers.insert(header::ACCESS_CONTROL_EXPOSE_HEADERS, HeaderValue::from_static(EXPOSE));
    headers.append(header::VARY, HeaderValue::from_static("origin"));
}

async fn handle(State(s): State<Arc<Server>>, req: Request) -> Response {
    if req.headers().get(header::HOST).map(|h| h.as_bytes()) != Some(s.host.as_bytes()) {
        return refuse(StatusCode::FORBIDDEN);
    }
    let token_dir = &s.prefix[..s.prefix.len() - "x/".len()];
    if !req.uri().path().starts_with(token_dir) {
        return refuse(StatusCode::FORBIDDEN);
    }
    let Ok(origin) = app_origin(&s, req.headers()).map(|o| o.cloned()) else {
        return refuse(StatusCode::FORBIDDEN);
    };
    // MusicKit's sign-in page (apple_music.rs): opened in an app window, never fetched by the site.
    if req.method() == Method::GET && req.uri().path().strip_prefix(token_dir) == Some("am/auth") {
        let headers = [(header::CONTENT_TYPE, "text/html; charset=utf-8"), (header::CACHE_CONTROL, "no-store")];
        return (headers, crate::apple_music::AUTH_PAGE).into_response();
    }
    let local = req.uri().path().strip_prefix(token_dir).and_then(|r| {
        r.strip_prefix("lo/")
            .map(|id| (id.to_owned(), Local::Sound))
            .or_else(|| r.strip_prefix("lo-dec/").map(|id| (id.to_owned(), Local::Decoded)))
            .or_else(|| r.strip_prefix("lo-art/").map(|id| (id.to_owned(), Local::Art)))
    });
    // A Spotify track, by id; the site may add an extension, which says nothing we do not already
    // know from the file Spotify gave us, so it is ignored.
    let track = req
        .uri()
        .path()
        .strip_prefix(token_dir)
        .and_then(|r| r.strip_prefix("sp/"))
        .map(|rest| rest.split('.').next().unwrap_or(rest).to_owned());
    if !req.uri().path().starts_with(&s.prefix) && local.is_none() && track.is_none() {
        return refuse(StatusCode::NOT_FOUND);
    }

    if req.method() == Method::OPTIONS {
        let Some(origin) = origin else { return refuse(StatusCode::FORBIDDEN) };
        let mut res = StatusCode::NO_CONTENT.into_response();
        let h = res.headers_mut();
        cors(h, &origin);
        h.insert(header::ACCESS_CONTROL_ALLOW_METHODS, HeaderValue::from_static("GET, HEAD, POST, PUT, PATCH, DELETE"));
        if let Some(asked) = req.headers().get(header::ACCESS_CONTROL_REQUEST_HEADERS) {
            h.insert(header::ACCESS_CONTROL_ALLOW_HEADERS, asked.clone());
        }
        h.insert(header::ACCESS_CONTROL_MAX_AGE, HeaderValue::from_static("600"));
        return res;
    }

    if let Some((id, what)) = local {
        let mut res = serve_local(&s.local, &id, what, req.method(), req.headers().get(header::RANGE)).await;
        if let Some(origin) = origin {
            cors(res.headers_mut(), &origin);
        }
        return res;
    }

    if let Some(id) = track {
        // The token lives as long as the site keeps renewing it; the engine drops its session when
        // it changes, because the access point was authenticated with the old one.
        if let Some(token) = s.logins.spotify_token() {
            s.spotify.set_token(&token).await;
        }
        let mut res = serve_spotify(&s.spotify, &id, &req.method(), req.headers().get(header::RANGE)).await;
        if let Some(origin) = origin {
            cors(res.headers_mut(), &origin);
        }
        return res;
    }

    let (parts, body) = req.into_parts();
    let body: Bytes = match axum::body::to_bytes(body, MAX_BODY).await {
        Ok(b) => b,
        Err(_) => return refuse(StatusCode::PAYLOAD_TOO_LARGE),
    };
    let path_and_query = parts.uri.path_and_query().map(|p| p.as_str()).unwrap_or("/");
    let Ok(url) = format!("http://{}{path_and_query}", s.host).parse() else {
        return refuse(StatusCode::BAD_REQUEST);
    };
    let incoming = Incoming { method: parts.method, url, headers: parts.headers, body };
    let reply = s.relay.proxy(incoming, &s.prefix, &s.origins).await;

    let mut res = Response::new(AxumBody::from_stream(reply.body.into_stream()));
    *res.status_mut() = StatusCode::from_u16(reply.status).unwrap_or(StatusCode::BAD_GATEWAY);
    *res.headers_mut() = reply.headers;
    if let Some(origin) = origin {
        cors(res.headers_mut(), &origin);
    }
    res
}

/// What a `lo-*` path asks for: the file as it is, its decoded PCM, or its picture.
#[derive(Clone, Copy, PartialEq)]
enum Local {
    Sound,
    Decoded,
    Art,
}

/// A file of the listener's library by its id: the sound, with Range as a player seeks, its decoded
/// PCM for a webview without the codec, or its cover. Only files in the library, by id: the site
/// never names a path.
async fn serve_local(lib: &Arc<Library>, id: &str, what: Local, method: &Method, range: Option<&HeaderValue>) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return refuse(StatusCode::METHOD_NOT_ALLOWED);
    }
    let Some(t) = lib.get(id) else { return refuse(StatusCode::NOT_FOUND) };
    if what == Local::Art {
        let found = tokio::task::spawn_blocking(move || local_music::cover(&t)).await.ok().flatten();
        let Some((bytes, mime)) = found else { return refuse(StatusCode::NOT_FOUND) };
        let headers = [(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "max-age=3600".into())];
        return (headers, bytes).into_response();
    }
    // Decoding a whole track is CPU work, so it happens off the async threads, like the scan.
    let path = match what {
        Local::Sound => t.path.clone(),
        Local::Decoded => {
            let lib = lib.clone();
            let id = id.to_owned();
            match tokio::task::spawn_blocking(move || lib.decode(&id)).await {
                Ok(Some(p)) => p,
                _ => return refuse(StatusCode::NOT_FOUND),
            }
        }
        Local::Art => unreachable!(),
    };
    serve_file(&path, local_music::content_type(&path), method, range).await
}

/// Spotify's sound for a track: decrypted here, then served like any other file, so a seek is a
/// byte range into a local copy rather than a second fetch. A free account has no such stream, and
/// the site falls back to matched audio (see `spotify_audio`).
async fn serve_spotify(spotify: &Arc<Spotify>, id: &str, method: &Method, range: Option<&HeaderValue>) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return refuse(StatusCode::METHOD_NOT_ALLOWED);
    }
    let Ok(path) = spotify.clone().audio(id).await else { return refuse(StatusCode::NOT_FOUND) };
    let mime = spotify.mime(id).await.unwrap_or("application/octet-stream");
    serve_file(&path, mime, method, range).await
}

/// A file on this machine, with Range answered so a player can seek.
async fn serve_file(path: &Path, mime: &'static str, method: &Method, range: Option<&HeaderValue>) -> Response {
    use tokio::io::{AsyncReadExt, AsyncSeekExt};
    let Ok(mut file) = tokio::fs::File::open(path).await else { return refuse(StatusCode::NOT_FOUND) };
    let len = match file.metadata().await {
        Ok(m) => m.len(),
        Err(_) => return refuse(StatusCode::NOT_FOUND),
    };
    let (first, last, status) = match range.and_then(|r| r.to_str().ok()) {
        None => (0, len.saturating_sub(1), StatusCode::OK),
        Some(r) => match local_music::parse_range(r, len) {
            Ok((a, b)) => (a, b, StatusCode::PARTIAL_CONTENT),
            Err(()) => {
                let mut res = refuse(StatusCode::RANGE_NOT_SATISFIABLE);
                res.headers_mut().insert(header::CONTENT_RANGE, HeaderValue::from_str(&format!("bytes */{len}")).unwrap());
                return res;
            }
        },
    };
    let count = if len == 0 { 0 } else { last - first + 1 };
    if first > 0 && file.seek(std::io::SeekFrom::Start(first)).await.is_err() {
        return refuse(StatusCode::INTERNAL_SERVER_ERROR);
    }
    let body = if method == Method::HEAD {
        AxumBody::empty()
    } else {
        let chunks = futures_util::stream::unfold((file.take(count), vec![0u8; 64 << 10]), |(mut f, mut buf)| async move {
            match f.read(&mut buf).await {
                Ok(0) => None,
                Ok(n) => Some((Ok::<Bytes, io::Error>(Bytes::copy_from_slice(&buf[..n])), (f, buf))),
                Err(e) => Some((Err(e), (f, buf))),
            }
        });
        AxumBody::from_stream(chunks)
    };
    let mut res = Response::new(body);
    *res.status_mut() = status;
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    h.insert(header::CONTENT_LENGTH, HeaderValue::from(count));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if status == StatusCode::PARTIAL_CONTENT {
        h.insert(header::CONTENT_RANGE, HeaderValue::from_str(&format!("bytes {first}-{last}/{len}")).unwrap());
    }
    res
}
