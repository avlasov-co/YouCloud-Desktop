//! SoundCloud likes and follows: only those writes, and only a real captcha address
//! (Masaki src/main/soundcloudWrites.ts validateWrite / challengeUrl).

use youcloud_desktop::sc_writes::{challenge_url, validate_write};

const API: &str = "https://api-v2.soundcloud.com";

fn args(url: &str, method: &str, token: &str) -> serde_json::Value {
    serde_json::json!({ "url": url, "method": method, "token": token })
}

#[test]
fn only_likes_and_follows_are_written() {
    assert!(validate_write(&args("https://api-v2.soundcloud.com/users/1/track_likes/2", "PUT", "t"), API).is_ok());
    assert!(validate_write(&args("https://api-v2.soundcloud.com/users/1/track_likes/2", "DELETE", "t"), API).is_ok());
    assert!(validate_write(&args("https://api-v2.soundcloud.com/me/followings/3", "POST", "t"), API).is_ok());
    assert!(validate_write(&args("https://api-v2.soundcloud.com/me/followings/3", "DELETE", "t"), API).is_ok());
    for (url, method) in [
        ("https://api-v2.soundcloud.com/users/1/track_likes/2", "POST"),
        ("https://api-v2.soundcloud.com/me/followings/3", "PUT"),
        ("https://api-v2.soundcloud.com/me/tracks", "GET"),
        ("https://api-v2.soundcloud.com/users/x/track_likes/2", "PUT"),
        ("https://evil.com/users/1/track_likes/2", "PUT"),
        ("https://u:p@api-v2.soundcloud.com/users/1/track_likes/2", "PUT"),
        ("https://api-v2.soundcloud.com/users/1/track_likes/2#x", "PUT"),
    ] {
        assert!(validate_write(&args(url, method, "t"), API).is_err(), "{method} {url}");
    }
}

#[test]
fn a_write_needs_a_plain_token() {
    let url = "https://api-v2.soundcloud.com/users/1/track_likes/2";
    assert!(validate_write(&args(url, "PUT", ""), API).is_err());
    assert!(validate_write(&args(url, "PUT", "a\r\nb"), API).is_err());
    assert!(validate_write(&args(url, "PUT", &"x".repeat(4097)), API).is_err());
}

#[test]
fn captcha_addresses_are_datadomes_only() {
    assert_eq!(challenge_url("https://geo.captcha-delivery.com/captcha/?a=1").as_deref(), Some("https://geo.captcha-delivery.com/captcha/?a=1"));
    assert_eq!(challenge_url("https://captcha-delivery.com/x").as_deref(), Some("https://captcha-delivery.com/x"));
    for bad in ["http://geo.captcha-delivery.com/", "https://evilcaptcha-delivery.com/", "https://geo.captcha-delivery.com:444/", "https://u@geo.captcha-delivery.com/", "nope"] {
        assert_eq!(challenge_url(bad), None, "{bad}");
    }
}
