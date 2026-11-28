//! Sign-ins without request interception: Yandex's token from the redirect, Spotify's session
//! kept in Rust behind an opaque handle the site uses instead of the token.

use http::{HeaderMap, HeaderValue, Method};
use youcloud_desktop::{
    logins::{apply_spotify_session, session_from, yandex_token_from, SpotifySession},
    relay::UpstreamRequest,
};

const YANDEX: [&str; 2] = ["music.yandex.ru", "music.yandex.com"];

fn url(s: &str) -> url::Url {
    s.parse().unwrap()
}

#[test]
fn yandex_token_comes_from_the_return_address() {
    assert_eq!(
        yandex_token_from(&url("https://music.yandex.ru/#access_token=T&expires_in=31536000"), &YANDEX),
        Some(("T".to_owned(), 31_536_000))
    );
    assert_eq!(yandex_token_from(&url("https://music.yandex.com/home#token_type=bearer&access_token=U"), &YANDEX), Some(("U".to_owned(), 0)));
    assert_eq!(yandex_token_from(&url("https://music.yandex.ru/"), &YANDEX), None, "no token");
    assert_eq!(yandex_token_from(&url("https://evil.com/#access_token=T"), &YANDEX), None, "only Yandex Music's own return");
    assert_eq!(yandex_token_from(&url("http://music.yandex.ru/#access_token=T"), &YANDEX), None, "https only");
    assert_eq!(yandex_token_from(&url("https://music.yandex.ru/?access_token=T"), &YANDEX), None, "in the fragment, as the implicit flow returns it");
}

fn spotify_req(host: &str, auth: Option<&str>) -> UpstreamRequest {
    let mut headers = HeaderMap::new();
    if let Some(a) = auth {
        headers.insert("authorization", HeaderValue::from_str(a).unwrap());
    }
    UpstreamRequest { method: Method::GET, url: format!("https://{host}/v1/me"), headers, body: None }
}

#[test]
fn a_session_hides_the_token_behind_a_handle() {
    let s = session_from("REAL", "CLIENT", 1_000_000);
    assert!(s.handle.starts_with("desktop-sp-") && s.handle.len() > 20, "{}", s.handle);
    assert_ne!(s.handle, session_from("REAL", "CLIENT", 1_000_000).handle, "a new handle each time");
    assert_eq!(s.expires_at, 1_000_000 + 45 * 60_000);
    // A JWT that says it expires sooner is believed.
    let claims = base64_url(r#"{"exp":1200}"#);
    let jwt = format!("h.{claims}.s");
    assert_eq!(session_from(&jwt, "C", 1_000_000).expires_at, 1_200_000);
}

fn base64_url(s: &str) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(s)
}

#[test]
fn the_handle_becomes_the_real_token_only_for_spotifys_api() {
    let s: SpotifySession = session_from("REAL", "CLIENT", 1_000);
    let bearer = format!("Bearer {}", s.handle);

    let mut ok = spotify_req("api-partner.spotify.com", Some(&bearer));
    apply_spotify_session(&mut ok, Some(&s), 2_000).unwrap();
    assert_eq!(ok.headers["authorization"], "Bearer REAL");
    assert_eq!(ok.headers["client-token"], "CLIENT");

    let mut stale = spotify_req("api.spotify.com", Some("Bearer desktop-sp-0000"));
    assert!(apply_spotify_session(&mut stale, Some(&s), 2_000).is_err(), "someone else's handle");
    let mut expired = spotify_req("api.spotify.com", Some(&bearer));
    assert!(apply_spotify_session(&mut expired, Some(&s), s.expires_at + 1).is_err(), "expired");
    let mut none = spotify_req("api.spotify.com", Some(&bearer));
    assert!(apply_spotify_session(&mut none, None, 2_000).is_err(), "no session");

    let mut plain = spotify_req("open.spotify.com", None);
    apply_spotify_session(&mut plain, Some(&s), 2_000).unwrap();
    assert!(plain.headers.get("authorization").is_none(), "nothing to swap: untouched");
}
