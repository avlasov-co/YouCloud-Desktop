fn main() {
    // App commands are allowed only where a capability grants them (capabilities/main.json):
    // the main window, never a login or service window.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["yc_hello", "yc_fetch", "yc_call", "yc_yt_stream", "yc_presence", "selftest_done", "selftest_phase", "selftest_cookie", "selftest_windows", "selftest_tidal_complete_loaded", "selftest_visible", "selftest_fixtures", "selftest_close_main", "selftest_forget_cookie", "selftest_developer_token", "selftest_console_windows", "selftest_restart_helper", "selftest_local_fixture"])),
    )
    .expect("tauri build");
}
