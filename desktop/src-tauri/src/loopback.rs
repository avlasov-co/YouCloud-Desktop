//! The app's own `/x/`: a loopback HTTP server on 127.0.0.1 that serves the relay to the site.
//!
//! Not the webview's custom scheme: its responses are buffered whole, and on Linux the scheme
//! handler gets no request headers at all, Range included, so audio could neither stream nor
//! seek. Here media streams, Range passes through, and CORS is set for the app's origin, which
//! also lets the player's wave read YouTube's sound.
//!
//! Only the app may use it: the path carries a token made new each launch, the Host must be this
//! address (no DNS rebinding), and an Origin, when there is one, must be the app's.

use std::{io, net::SocketAddr, sync::Arc};

use axum::{
    body::Body as AxumBody,
    extract::{Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use bytes::Bytes;

use crate::relay::{Incoming, Relay};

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
    origins: Vec<String>,
    host: String,
    /// `/<token>/x/`
    prefix: String,
}

pub async fn start(relay: Arc<Relay>, app_origins: Vec<String>) -> io::Result<Loopback> {
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0))).await?;
    let port = listener.local_addr()?.port();
    let token = hex::encode(rand::random::<[u8; 32]>());
    let server = Arc::new(Server {
        relay,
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
    if !req.uri().path().starts_with(&s.prefix) {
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
