//! How Google's web clients sign requests as the signed-in user: SHA-1 of the time, a session
//! cookie and the origin (Masaki src/main/youcloud.ts `sapisidAuthorization`).

use sha1::{Digest, Sha1};

use crate::bridge::Jar;

/// `<scheme> <ts>_<sha1(ts + " " + value + " " + origin)>`
pub fn sapisid_hash(scheme: &str, value: &str, origin: &str, ts: u64) -> String {
    let digest = Sha1::digest(format!("{ts} {value} {origin}").as_bytes());
    format!("{scheme} {ts}_{}", hex::encode(digest))
}

const SCHEMES: [(&str, &str); 3] = [
    ("SAPISIDHASH", "SAPISID"),
    ("SAPISID1PHASH", "__Secure-1PAPISID"),
    ("SAPISID3PHASH", "__Secure-3PAPISID"),
];

/// The Authorization header: SAPISIDHASH, and with [full] the 1P/3P hashes too, for each cookie
/// the jar holds.
pub fn authorization(jar: &Jar, origin: &str, full: bool, ts: u64) -> String {
    let schemes = if full { &SCHEMES[..] } else { &SCHEMES[..1] };
    schemes
        .iter()
        .filter_map(|(scheme, cookie)| jar.get(cookie).map(|v| sapisid_hash(scheme, v, origin, ts)))
        .collect::<Vec<_>>()
        .join(" ")
}

/// Whether the jar says this app is signed in to YouTube.
pub fn signed_in(jar: &Jar) -> bool {
    jar.get("SAPISID").is_some() || jar.get("__Secure-3PAPISID").is_some()
}
