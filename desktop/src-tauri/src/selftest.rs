//! Self-tests: `YOUCLOUD_SELFTEST=<file.js>` runs that script in the main webview after every
//! page load; it reports through `selftest_done` and the app exits 0 (all passed) or 1. Works the
//! same on every OS, which tauri-driver (no macOS) doesn't.

use std::time::Duration;

/// The self-test script, when one was asked for.
pub fn script() -> Option<String> {
    let path = std::env::var_os("YOUCLOUD_SELFTEST")?;
    let script = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("selftest {path:?}: {e}"));
    // A self-test that hangs must not hang CI.
    std::thread::spawn::<_, ()>(|| {
        std::thread::sleep(Duration::from_secs(100));
        eprintln!("selftest: timed out");
        std::process::exit(2);
    });
    Some(script)
}

#[tauri::command]
pub fn selftest_done(ok: bool, results: serde_json::Value) {
    if std::env::var_os("YOUCLOUD_SELFTEST").is_none() {
        return;
    }
    if let Some(obj) = results.as_object() {
        for (name, r) in obj {
            let pass = r["pass"].as_bool().unwrap_or(false);
            eprintln!("{} {name} — {}", if pass { "PASS" } else { "FAIL" }, r["detail"].as_str().unwrap_or(""));
        }
    }
    std::process::exit(if ok { 0 } else { 1 });
}
