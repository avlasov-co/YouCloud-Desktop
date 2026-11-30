//! Apple Music requests: the site always asks api.music.apple.com; the app signs each request one
//! of two ways. Official: the listener's own developer token, with the Music User Token MusicKit
//! gave the site. Web player: Apple's web player token (captured) with the listener's
//! media-user-token (their sign-in on music.apple.com, or the cookie they pasted).

use http::{HeaderMap, HeaderValue, Method};
use youcloud_desktop::{
    apple_music::{authorize, is_developer_token, valid_user_token, AmSession, WEB_HANDLE},
    bridge::{build_request, FetchRequest, Jar, CAPABILITIES},
    relay::UpstreamRequest,
};

const JWT: &str = "eyJhbGciOiJFUzI1NiIsImtpZCI6IkFCQyJ9.eyJpc3MiOiJURUFNIn0.c2ln";

fn req(token: Option<&str>) -> UpstreamRequest {
    let mut headers = HeaderMap::new();
    if let Some(t) = token {
        headers.insert("music-user-token", HeaderValue::from_str(t).unwrap());
    }
    UpstreamRequest { method: Method::GET, url: "https://api.music.apple.com/v1/me/library/songs?limit=100".into(), headers, body: None }
}

fn session(dev: Option<&str>, bearer: Option<&str>, user: Option<&str>) -> AmSession {
    AmSession {
        developer: dev.map(str::to_owned),
        web_bearer: bearer.map(str::to_owned),
        web_user: user.map(str::to_owned),
        official_base: "https://api.music.apple.com".into(),
        web_base: "https://amp-api.music.apple.com".into(),
    }
}

fn h<'a>(r: &'a UpstreamRequest, name: &str) -> Option<&'a str> {
    r.headers.get(name).map(|v| v.to_str().unwrap())
}

#[test]
fn official_signs_with_the_listeners_developer_token() {
    let mut r = req(Some("MUT"));
    authorize(&mut r, &session(Some(JWT), None, None)).unwrap();
    assert_eq!(h(&r, "authorization"), Some(format!("Bearer {JWT}").as_str()));
    assert_eq!(h(&r, "music-user-token"), Some("MUT"));
    assert_eq!(r.url, "https://api.music.apple.com/v1/me/library/songs?limit=100");
}

#[test]
fn web_player_session_goes_to_amp_api_with_the_cookie() {
    let mut r = req(Some(WEB_HANDLE));
    authorize(&mut r, &session(Some(JWT), Some("WEBDEV"), Some("COOKIE"))).unwrap();
    assert_eq!(r.url, "https://amp-api.music.apple.com/v1/me/library/songs?limit=100");
    assert_eq!(h(&r, "authorization"), Some("Bearer WEBDEV"));
    assert_eq!(h(&r, "media-user-token"), Some("COOKIE"));
    assert_eq!(h(&r, "music-user-token"), None, "the handle never leaves the app");
}

#[test]
fn catalog_reads_work_without_a_user() {
    let mut anon = req(None);
    anon.url = "https://api.music.apple.com/v1/catalog/es/search?term=x".into();
    authorize(&mut anon, &session(None, Some("WEBDEV"), None)).unwrap();
    assert_eq!(anon.url, "https://amp-api.music.apple.com/v1/catalog/es/search?term=x");
    assert_eq!(h(&anon, "media-user-token"), None);
}

#[test]
fn nothing_to_sign_with_is_an_error() {
    assert!(authorize(&mut req(Some("MUT")), &session(None, None, None)).is_err(), "a user token but no developer token");
    assert!(authorize(&mut req(Some(WEB_HANDLE)), &session(Some(JWT), None, Some("C"))).is_err(), "web session without the web player's token");
    assert!(authorize(&mut req(Some(WEB_HANDLE)), &session(None, Some("W"), None)).is_err(), "web session without a user token");
}

#[test]
fn developer_tokens_look_like_jwts() {
    assert!(is_developer_token(JWT));
    for bad in ["", "abc", "a.b", "a.b.c.d", "a.b.c d", "a.b.c\n"] {
        assert!(!is_developer_token(bad), "{bad:?}");
    }
}

#[test]
fn a_pasted_cookie_is_a_plain_token() {
    assert!(valid_user_token("AoxyZ+/=abc123"));
    for bad in ["", "a;b", "a\r\nb", "a b", &"x".repeat(8193)] {
        assert!(!valid_user_token(bad), "{bad:?}");
    }
}

#[test]
fn apple_music_is_advertised_and_its_api_allowed() {
    assert!(CAPABILITIES.contains(&"am"));
    let fetch = |url: &str| -> FetchRequest { serde_json::from_value(serde_json::json!({ "url": url })).unwrap() };
    let ok = build_request(&fetch("https://api.music.apple.com/v1/me/storefront"), &Jar::default(), 0).unwrap();
    assert_eq!(h(&ok, "origin"), Some("https://music.apple.com"));
    assert_eq!(h(&ok, "referer"), Some("https://music.apple.com/"));
    for bad in ["https://api.music.apple.com:444/v1/", "https://amp-api.music.apple.com/v1/", "https://evil.apple.com/"] {
        assert!(build_request(&fetch(bad), &Jar::default(), 0).is_err(), "{bad}: the site asks api.music.apple.com only");
    }
}
