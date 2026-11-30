//! The helper is started without a console window. A release build of the app has no console
//! (windows subsystem), so a console program it starts plainly gets a visible console of its own:
//! the black `youcloud-helper.exe` window. With CREATE_NO_WINDOW it gets a console without a
//! window, which yt-dlp and the JavaScript runtime it starts inherit.

use std::{path::Path, process::Stdio};

use youcloud_desktop::helper::command;

/// Native Messaging still flows both ways through the pipes.
#[cfg(unix)]
#[tokio::test]
async fn the_helper_command_keeps_its_pipes() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut child = command(Path::new("cat"), &[]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(b"\x02\0\0\0{}").await.unwrap();
    drop(stdin);
    let mut out = Vec::new();
    child.stdout.take().unwrap().read_to_end(&mut out).await.unwrap();
    assert_eq!(out, b"\x02\0\0\0{}");
}

/// A console program started the helper's way has no console window (GetConsoleWindow is NULL);
/// started plainly, it has one (this test's own console, or a new one).
#[cfg(windows)]
#[tokio::test]
async fn the_helper_starts_without_a_console_window() {
    const PS: &str = r#"Add-Type -Namespace YC -Name K -MemberDefinition '[DllImport("kernel32.dll")] public static extern System.IntPtr GetConsoleWindow();'; [YC.K]::GetConsoleWindow()"#;
    let args: Vec<String> = ["-NoProfile", "-NonInteractive", "-Command", PS].map(String::from).to_vec();
    let window = |out: std::process::Output| String::from_utf8_lossy(&out.stdout).trim().to_owned();

    let plain = tokio::process::Command::new("powershell.exe").args(&args).stdin(Stdio::null()).stderr(Stdio::null()).output().await.unwrap();
    if window(plain) == "0" {
        // This test runs without a console window itself: started plainly or not, a child has
        // none, so nothing here could tell the two apart. The installed-build self-test does.
        eprintln!("SKIPPED: the test process has no console window to inherit");
        return;
    }
    let hidden = command(Path::new("powershell.exe"), &args).stdin(Stdio::null()).stderr(Stdio::null()).output().await.unwrap();
    assert_eq!(window(hidden), "0", "the helper's way, a console program has no console window");
}
