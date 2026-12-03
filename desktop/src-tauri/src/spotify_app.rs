//! Hand the selected track to Spotify's own player. Never accept a command or URL from the page.

use serde_json::Value;

use crate::bridge::Answer;
static HANDOFF: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn track_id(uri: &str) -> Option<&str> {
    let id = uri.strip_prefix("spotify:track:")?;
    (id.len() == 22 && id.bytes().all(|c| c.is_ascii_alphanumeric())).then_some(id)
}

pub async fn call(args: Option<&Value>) -> Answer {
    let uri = args.and_then(|v| v["uri"].as_str()).unwrap_or_default();
    let Some(id) = track_id(uri) else {
        return Answer::error("Invalid Spotify track URI");
    };
    let _handoff = HANDOFF.lock().await;
    #[cfg(target_os = "macos")]
    if start_on_mac(uri).await {
        return Answer::value("playing");
    }
    if open_link(uri).await {
        return Answer::value("opened");
    }
    if open_link(&format!("https://open.spotify.com/track/{id}")).await {
        return Answer::value("browser");
    }
    Answer::error("Could not open Spotify")
}

#[cfg(target_os = "macos")]
async fn start_on_mac(uri: &str) -> bool {
    use std::time::Duration;
    use tokio::{process::Command, time::timeout};

    // Spotify's installed scripting definition exposes play track, current track and player state.
    // The URI is an argument rather than interpolated AppleScript.
    let script = r#"
on run argv
  set wanted to item 1 of argv
  tell application id "com.spotify.client"
    play track wanted
  end tell
  repeat 10 times
    delay 0.3
    tell application id "com.spotify.client"
      if player state is playing then
        if spotify url of current track is wanted then return "playing"
      end if
    end tell
  end repeat
  return "unconfirmed"
end run
"#;
    let mut command = Command::new("/usr/bin/osascript");
    command.kill_on_drop(true).args(["-e", script, uri]);
    matches!(
        timeout(Duration::from_secs(8), command.output()).await,
        Ok(Ok(out)) if out.status.success() && String::from_utf8_lossy(&out.stdout).trim() == "playing"
    )
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
async fn open_link(url: &str) -> bool {
    use std::{process::Stdio, time::Duration};
    use tokio::{process::Command, time::timeout};

    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(target_os = "linux")]
    let mut command = Command::new("xdg-open");
    command
        .arg(url)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    matches!(timeout(Duration::from_secs(4), command.status()).await, Ok(Ok(status)) if status.success())
}

#[cfg(windows)]
async fn open_link(url: &str) -> bool {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};

    let url = url.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let target: Vec<u16> = url.encode_utf16().chain([0]).collect();
        let verb: Vec<u16> = "open".encode_utf16().chain([0]).collect();
        // All pointers refer to NUL-terminated buffers kept alive for the call, or optional nulls.
        let instance = unsafe {
            ShellExecuteW(
                null_mut(),
                verb.as_ptr(),
                target.as_ptr(),
                null(),
                null(),
                SW_SHOWNORMAL,
            )
        };
        instance as isize > 32
    })
    .await
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_single_exact_spotify_track_can_be_opened() {
        let id = "11dFghVXANMlKmJXsNCbNl";
        assert_eq!(track_id(&format!("spotify:track:{id}")), Some(id));
        assert_eq!(track_id(&format!("spotify:playlist:{id}")), None);
        assert_eq!(
            track_id(&format!("https://open.spotify.com/track/{id}")),
            None
        );
        assert_eq!(track_id(&format!("spotify:track:{id}?a=b")), None);
        assert_eq!(track_id("spotify:track:wrong"), None);
    }
}
