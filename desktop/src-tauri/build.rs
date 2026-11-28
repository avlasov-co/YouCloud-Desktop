fn main() {
    // App commands are allowed only where a capability grants them (capabilities/main.json):
    // the main window, never a login or service window.
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["selftest_done"])),
    )
    .expect("tauri build");
}
