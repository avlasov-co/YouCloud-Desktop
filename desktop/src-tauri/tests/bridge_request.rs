//! What the bridge's `fetch` sends: the extension's per-host profile, the site's overrides, and
//! YouTube signed as this app is signed in (Masaki src/main/youcloud.ts `relay`).

use http::Method;
use youcloud_desktop::{
    bridge::{build_request, FetchRequest, Jar},
    youtube_auth,
};

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

fn req(url: &str) -> FetchRequest {
    serde_json::from_value(serde_json::json!({ "url": url })).unwrap()
}

fn h<'a>(r: &'a youcloud_desktop::relay::UpstreamRequest, name: &str) -> Option<&'a str> {
    r.headers.get(name).map(|v| v.to_str().unwrap())
}

fn jar(pairs: &[(&str, &str)]) -> Jar {
    Jar(pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect())
}

#[test]
fn sapisid_hash_matches_googles_web_clients() {
    assert_eq!(
        youtube_auth::sapisid_hash("SAPISIDHASH", "abc", "https://music.youtube.com", 1_700_000_000),
        "SAPISIDHASH 1700000000_2f3ec011e870f3fbd0238c090c2062c208cead32"
    );
    let cookies = jar(&[("SAPISID", "abc"), ("__Secure-1PAPISID", "one"), ("__Secure-3PAPISID", "three")]);
    assert_eq!(
        youtube_auth::authorization(&cookies, "https://music.youtube.com", true, 1_700_000_000),
        "SAPISIDHASH 1700000000_2f3ec011e870f3fbd0238c090c2062c208cead32 \
         SAPISID1PHASH 1700000000_da24a2c934790185633fc7b6b66bd84107f1999e \
         SAPISID3PHASH 1700000000_7761b97c35f7260402cc05c3109e7bd1aa1ebeca"
    );
    assert_eq!(
        youtube_auth::authorization(&cookies, "https://music.youtube.com", false, 1_700_000_000),
        "SAPISIDHASH 1700000000_2f3ec011e870f3fbd0238c090c2062c208cead32"
    );
}

#[test]
fn refuses_hosts_outside_the_extensions_permissions() {
    for url in ["https://evil.com/", "http://api.music.yandex.net/", "https://music.youtube.com:444/", "https://user@music.youtube.com/", "not a url"] {
        let err = build_request(&req(url), &Jar::default(), 0).unwrap_err();
        assert!(err.starts_with("not allowed"), "{url}: {err}");
    }
}

#[test]
fn yandex_goes_as_the_android_client() {
    let mut r = req("https://api.music.yandex.net/account/status");
    r.headers.insert("Authorization".into(), "OAuth t".into());
    let out = build_request(&r, &Jar::default(), 0).unwrap();
    assert_eq!(out.method, Method::GET);
    assert_eq!(h(&out, "user-agent"), Some("Yandex-Music-API"));
    assert_eq!(h(&out, "authorization"), Some("OAuth t"));
    assert_eq!(h(&out, "origin"), None);
    assert_eq!(h(&out, "referer"), None);
    // Any yandex.net host, as the extension's host_permissions allow.
    assert!(build_request(&req("https://s82vla.storage.yandex.net/get-mp3/a"), &Jar::default(), 0).is_ok());
}

#[test]
fn overrides_set_and_remove() {
    let r: FetchRequest = serde_json::from_value(serde_json::json!({
        "url": "https://www.youtube.com/youtubei/v1/player", "method": "post", "body": "{}",
        "headers": { "content-type": "application/json" },
        "overrides": { "user-agent": "com.google.android.youtube/19", "origin": null, "referer": null }
    }))
    .unwrap();
    let out = build_request(&r, &Jar::default(), 0).unwrap();
    assert_eq!(out.method, Method::POST);
    assert_eq!(out.body.as_deref(), Some(&b"{}"[..]));
    assert_eq!(h(&out, "content-type"), Some("application/json"));
    assert_eq!(h(&out, "user-agent"), Some("com.google.android.youtube/19"));
    assert_eq!(h(&out, "origin"), None);
    assert_eq!(h(&out, "referer"), None);
}

#[test]
fn youtube_profile_per_host() {
    let music = build_request(&req("https://music.youtube.com/youtubei/v1/browse"), &Jar::default(), 0).unwrap();
    assert_eq!(h(&music, "origin"), Some("https://music.youtube.com"));
    assert_eq!(h(&music, "user-agent"), Some(UA));
    let www = build_request(&req("https://youtubei.googleapis.com/youtubei/v1/next"), &Jar::default(), 0).unwrap();
    assert_eq!(h(&www, "origin"), Some("https://www.youtube.com"));
    assert_eq!(h(&www, "referer"), Some("https://www.youtube.com/"));
}

#[test]
fn youtube_session_signs_writes_and_sends_the_jar() {
    let cookies = jar(&[("SAPISID", "abc"), ("__Secure-3PAPISID", "three"), ("PREF", "x=1")]);
    let mut r = req("https://music.youtube.com/youtubei/v1/like/like");
    r.method = Some("POST".into());
    r.session = Some(serde_json::json!(true));
    let out = build_request(&r, &cookies, 1_700_000_000).unwrap();
    assert_eq!(h(&out, "cookie"), Some("SAPISID=abc; __Secure-3PAPISID=three; PREF=x=1"));
    assert!(h(&out, "authorization").unwrap().starts_with("SAPISIDHASH 1700000000_2f3ec011"));
    assert!(h(&out, "authorization").unwrap().contains("SAPISID3PHASH"), "default mode dnr3 signs fully");
    assert_eq!(h(&out, "x-goog-authuser"), Some("0"));
    assert_eq!(h(&out, "x-origin"), Some("https://music.youtube.com"));

    r.session = Some(serde_json::json!("native1"));
    let one = build_request(&r, &cookies, 1_700_000_000).unwrap();
    assert!(!h(&one, "authorization").unwrap().contains("SAPISID3PHASH"), "…1 modes sign with SAPISID only");

    let mut get = req("https://music.youtube.com/youtubei/v1/browse");
    get.session = Some(serde_json::json!(true));
    let g = build_request(&get, &cookies, 1_700_000_000).unwrap();
    assert_eq!(h(&g, "authorization"), None, "reads carry the cookies, not a signature");
    assert!(h(&g, "cookie").unwrap().contains("SAPISID=abc"));

    let signed_out = build_request(&r, &jar(&[("PREF", "x=1")]), 1_700_000_000).unwrap();
    assert_eq!(h(&signed_out, "cookie"), None, "no SAPISID: not signed in, nothing sent");
    assert_eq!(h(&signed_out, "authorization"), None);
}

#[test]
fn googlevideo_is_plain_reads() {
    let mut r = req("https://rr1---sn-x.googlevideo.com/videoplayback?id=1");
    r.headers.insert("range".into(), "bytes=0-99".into());
    r.headers.insert("x-evil".into(), "1".into());
    let out = build_request(&r, &Jar::default(), 0).unwrap();
    assert_eq!(h(&out, "range"), Some("bytes=0-99"));
    assert_eq!(h(&out, "x-evil"), None);
    r.method = Some("POST".into());
    assert_eq!(build_request(&r, &Jar::default(), 0).unwrap_err(), "only GET");
}

#[test]
fn spotify_outside_its_api_carries_no_credentials() {
    let r: FetchRequest = serde_json::from_value(serde_json::json!({
        "url": "https://open.spotify.com/api/token",
        "headers": { "authorization": "Bearer x", "client-token": "y", "cookie": "z" }
    }))
    .unwrap();
    let out = build_request(&r, &Jar::default(), 0).unwrap();
    assert_eq!(h(&out, "authorization"), None);
    assert_eq!(h(&out, "client-token"), None);
    assert_eq!(h(&out, "cookie"), None);
    assert_eq!(h(&out, "origin"), Some("https://open.spotify.com"));
}
