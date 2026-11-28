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

/// Which run of a phased self-test this is ("// phases: N" in the script; desktop/scripts/selftest.sh).
#[tauri::command]
pub fn selftest_phase() -> String {
    std::env::var("YOUCLOUD_SELFTEST_PHASE").unwrap_or_else(|_| "1".into())
}

/// Sets ("set") or reads ("get", the names) a cookie on YouTube in the main window's store, the
/// way a sign-in would leave one: to see sign-ins outlive a restart. Only in a self-test. (On
/// WebKitGTK, wry drops a leading dot from the domain, so a cookie set from here is host-only.)
#[tauri::command]
pub async fn selftest_cookie(app: tauri::AppHandle, action: String) -> Result<Vec<String>, String> {
    use tauri::Manager;
    if std::env::var_os("YOUCLOUD_SELFTEST").is_none() {
        return Err("not a self-test".into());
    }
    if action == "set" {
        let w = app.get_webview_window("main").ok_or("no main window")?;
        let cookie = tauri::webview::Cookie::build(("YC_SELFTEST", "1"))
            .domain("music.youtube.com")
            .path("/")
            .secure(true)
            .max_age(time::Duration::days(1))
            .build();
        tauri::async_runtime::spawn_blocking(move || w.set_cookie(cookie)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
    }
    Ok(crate::cookies::for_url(&app, "https://music.youtube.com/").await.into_iter().map(|(n, _)| n).collect())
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
