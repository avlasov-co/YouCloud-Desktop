//! Control the listener's separately installed Spotify Soloist. Spotify plays the audio itself.

use std::{
    env, fs,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::{
    io::AsyncWriteExt,
    net::TcpStream,
    process::{Child, Command},
    sync::Mutex,
    time::{sleep, timeout},
};
use tokio_tungstenite::{
    client_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
};

use crate::bridge::Answer;

/// Owns the engine only when YouCloud starts it. An independently running engine is left alone.
#[derive(Default)]
pub struct Managed(Mutex<Option<Child>>);

fn data_dir() -> Option<PathBuf> {
    if cfg!(target_os = "windows") {
        return env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|p| p.join("soloist/data"));
    }
    let home = env::var_os("HOME").map(PathBuf::from)?;
    if cfg!(target_os = "macos") {
        return Some(home.join("Library/Application Support/soloist"));
    }
    if let Some(state) = env::var_os("STATE_DIRECTORY")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return Some(state);
    }
    let data = env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute());
    Some(
        data.unwrap_or_else(|| home.join(".local/share"))
            .join("soloist"),
    )
}

fn runtime_port(dir: &Path) -> Option<u16> {
    if fs::read_to_string(dir.join("ws.addr")).ok()?.trim() != "127.0.0.1" {
        return None;
    }
    fs::read_to_string(dir.join("ws.port"))
        .ok()?
        .trim()
        .parse::<u16>()
        .ok()
        .filter(|p| *p != 0)
}

fn installed_command() -> Result<Command, String> {
    let name = if cfg!(windows) {
        "soloist.exe"
    } else {
        "soloist"
    };
    let user_bin = env::var_os("HOME")
        .map(PathBuf::from)
        .map(|p| p.join(".local/bin"));
    let path = env::var_os("PATH").unwrap_or_default();
    let standard = [
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
    ];
    let program = user_bin
        .into_iter()
        .chain(env::split_paths(&path))
        .chain(standard)
        .filter(|p| p.is_absolute())
        .map(|p| p.join(name))
        .find(|p| p.is_file())
        .ok_or("Install Spotify Soloist on your computer first")?;
    let mut command = Command::new(program);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    Ok(command)
}

impl Managed {
    async fn port(&self, key: Option<&str>) -> Result<u16, String> {
        let dir = data_dir().ok_or("Spotify Soloist data folder was not found")?;
        let mut engine = self.0.lock().await;
        if let Some(port) = runtime_port(&dir) {
            if exchange(port, Operation::State).await.is_ok() {
                if key.is_some() {
                    return Err(
                        "Spotify Soloist is already running. Stop it before changing its API key"
                            .into(),
                    );
                }
                return Ok(port);
            }
        }
        if let Some(key) = key {
            if key.is_empty() || key.len() > 4096 || !key.bytes().all(|b| b.is_ascii_graphic()) {
                return Err("Enter a valid Spotify Soloist API key".into());
            }
            let mut setup = installed_command()?
                .arg("setup-api-key")
                .arg("--data-dir")
                .arg(&dir)
                .stdin(Stdio::piped())
                .spawn()
                .map_err(|_| "Could not open Spotify Soloist key setup")?;
            let saved = timeout(Duration::from_secs(8), async {
                let mut input = setup
                    .stdin
                    .take()
                    .ok_or("Could not save Spotify Soloist API key")?;
                input
                    .write_all(key.as_bytes())
                    .await
                    .map_err(|_| "Could not save Spotify Soloist API key")?;
                input
                    .write_all(b"\n")
                    .await
                    .map_err(|_| "Could not save Spotify Soloist API key")?;
                drop(input);
                setup
                    .wait()
                    .await
                    .map(|status| status.success())
                    .map_err(|_| "Could not save Spotify Soloist API key")
            })
            .await
            .unwrap_or(Err("Spotify Soloist key setup timed out"))?;
            if !saved {
                return Err("Spotify Soloist did not save its API key".into());
            }
        }
        if engine
            .as_mut()
            .is_none_or(|child| !matches!(child.try_wait(), Ok(None)))
        {
            *engine = Some(
                installed_command()?
                    .args([
                        "--device-name",
                        "YouCloud",
                        "--ws",
                        "127.0.0.1:0",
                        "--cache-size",
                        "256",
                        "--data-dir",
                    ])
                    .arg(&dir)
                    .spawn()
                    .map_err(|_| "Could not start Spotify Soloist")?,
            );
        }
        timeout(Duration::from_secs(5), async {
            loop {
                if engine.as_mut().is_none_or(|child| !matches!(child.try_wait(), Ok(None))) {
                    *engine = None;
                    return Err("Spotify Soloist could not start. Check its API key in Spotify audio settings".into());
                }
                if let Some(port) = runtime_port(&dir) {
                    if exchange(port, Operation::State).await.is_ok() {
                        return Ok(port);
                    }
                }
                sleep(Duration::from_millis(100)).await;
            }
        }).await.unwrap_or_else(|_| Err("Spotify Soloist did not open its local playback connection".into()))
    }

    pub fn stop_on_exit(&self) {
        if let Ok(mut child) = self.0.try_lock() {
            if let Some(mut child) = child.take() {
                let _ = child.start_kill();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_only_a_valid_ipv4_loopback_port() {
        let dir = tempfile::tempdir().unwrap();
        let addr = dir.path().join("ws.addr");
        let port = dir.path().join("ws.port");
        assert_eq!(runtime_port(dir.path()), None);
        fs::write(&addr, "127.0.0.1\n").unwrap();
        fs::write(&port, "12345\n").unwrap();
        assert_eq!(runtime_port(dir.path()), Some(12345));
        fs::write(&port, "0").unwrap();
        assert_eq!(runtime_port(dir.path()), None);
        fs::write(&port, "12345").unwrap();
        fs::write(&addr, "0.0.0.0").unwrap();
        assert_eq!(runtime_port(dir.path()), None);
    }
}

pub enum Operation {
    State,
    Play(String),
    Resume,
    Pause,
    Next,
    Previous,
    Seek(u64),
    Volume(u8),
}

#[derive(Debug)]
pub struct ExchangeError {
    pub message: String,
    pub may_have_dispatched: bool,
}

impl From<String> for ExchangeError {
    fn from(message: String) -> Self {
        Self {
            message,
            may_have_dispatched: false,
        }
    }
}

impl Operation {
    fn request(&self) -> Result<Option<Value>, String> {
        let value = match self {
            Self::State => return Ok(None),
            Self::Play(uri) => {
                let id = uri.strip_prefix("spotify:track:").unwrap_or_default();
                if id.len() != 22 || !id.bytes().all(|c| c.is_ascii_alphanumeric()) {
                    return Err("Invalid Spotify track URI".into());
                }
                json!({"type":"command", "command":"play", "uri":uri})
            }
            Self::Resume => json!({"type":"command", "command":"play"}),
            Self::Pause => json!({"type":"command", "command":"pause"}),
            Self::Next => json!({"type":"command", "command":"skip_next"}),
            Self::Previous => json!({"type":"command", "command":"skip_prev"}),
            Self::Seek(ms) => json!({"type":"command", "command":"seek", "position_ms":ms}),
            Self::Volume(value) if *value <= 100 => {
                json!({"type":"command", "command":"set_volume", "volume":value})
            }
            Self::Volume(_) => return Err("Spotify volume must be between 0 and 100".into()),
        };
        Ok(Some(value))
    }

    fn permitted(&self, state: &Value) -> Result<(), String> {
        if state["item"]["entity_type"] == "ad"
            && matches!(
                self,
                Self::Play(_) | Self::Next | Self::Previous | Self::Seek(_)
            )
        {
            return Err("Spotify is playing an ad".into());
        }
        let action = match self {
            Self::Pause => Some("pause"),
            Self::Resume => Some("play"),
            Self::Next => Some("skip_next"),
            Self::Previous => Some("skip_prev"),
            Self::Seek(_) => Some("seek"),
            _ => None,
        };
        if let Some(action) = action {
            if state["available_actions"].get(action).is_none() {
                return Err("Spotify does not allow this action right now".into());
            }
        }
        Ok(())
    }
}

/// A state request reads the initial snapshot. A control request waits for the matching dispatch
/// result, which only acknowledges the command. The UI confirms playback with a new snapshot.
pub async fn exchange(port: u16, op: Operation) -> Result<Value, ExchangeError> {
    let request = op.request()?;
    if port == 0 {
        return Err("Enter a Spotify Soloist port between 1 and 65535"
            .to_owned()
            .into());
    }
    let mut dispatched = false;
    let result = timeout(Duration::from_secs(3), async {
        let tcp = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
            .await
            .map_err(|_| "Start Spotify Soloist with its loopback WebSocket enabled".to_owned())?;
        let config = WebSocketConfig::default()
            .max_message_size(Some(256 * 1024))
            .max_frame_size(Some(256 * 1024));
        // Supply the connected TCP stream directly. A handshake redirect cannot change the destination.
        let (mut socket, _) =
            client_async_with_config(format!("ws://127.0.0.1:{port}/"), tcp, Some(config))
                .await
                .map_err(|_| "Unable to connect to the local Spotify Soloist API".to_owned())?;
        while let Some(message) = socket.next().await {
            let message = message.map_err(|_| "Spotify Soloist disconnected".to_owned())?;
            let Message::Text(body) = message else {
                continue;
            };
            let Ok(event) = serde_json::from_str::<Value>(body.as_str()) else {
                continue;
            };
            match event["type"].as_str() {
                Some("auth_state") if event["logged_in"] == false => {
                    if request.is_none() {
                        return Ok(json!({"logged_in":false, "is_active":false, "status":"idle"}));
                    }
                    return Err("Pair Spotify Soloist in the official Spotify app first".into());
                }
                Some("playback_state") if !dispatched => {
                    let Some(request) = &request else {
                        return Ok(event);
                    };
                    if matches!(op, Operation::Pause)
                        && (event["is_active"] != true
                            || matches!(event["status"].as_str(), Some("paused" | "idle")))
                    {
                        return Ok(json!(true));
                    }
                    op.permitted(&event)?;
                    dispatched = true;
                    socket
                        .send(Message::Text(request.to_string().into()))
                        .await
                        .map_err(|_| "Spotify Soloist disconnected".to_owned())?;
                }
                Some("command_result")
                    if dispatched
                        && request
                            .as_ref()
                            .is_some_and(|r| r["command"] == event["command"]) =>
                {
                    return Ok(json!(true));
                }
                Some("error") => {
                    dispatched = false;
                    return Err("Spotify Soloist declined the command".into());
                }
                _ => {}
            }
        }
        Err("Spotify Soloist disconnected".into())
    })
    .await
    .unwrap_or_else(|_| Err("Spotify Soloist did not respond".into()));
    result.map_err(|message| ExchangeError {
        message,
        may_have_dispatched: dispatched,
    })
}

pub async fn call(managed: &Managed, args: Option<&Value>) -> Answer {
    let Some(args) = args else {
        return Answer::error("Spotify Soloist request is missing");
    };
    let value = |field: &str| args[field].as_str().unwrap_or_default();
    if matches!(value("op"), "connect" | "setup") {
        return match managed
            .port((value("op") == "setup").then(|| value("key")))
            .await
        {
            Ok(port) => Answer::value(port.to_string()),
            Err(error) => Answer::error(error),
        };
    }
    let Ok(port) = value("port").parse() else {
        return Answer::error("Enter a valid Spotify Soloist port");
    };
    let operation = match value("op") {
        "state" => Operation::State,
        "play" => Operation::Play(value("uri").into()),
        "resume" => Operation::Resume,
        "pause" => Operation::Pause,
        "next" => Operation::Next,
        "previous" => Operation::Previous,
        "seek" => match value("value").parse() {
            Ok(ms) => Operation::Seek(ms),
            Err(_) => return Answer::error("Invalid Spotify seek position"),
        },
        "volume" => match value("value").parse() {
            Ok(volume) => Operation::Volume(volume),
            Err(_) => return Answer::error("Invalid Spotify volume"),
        },
        _ => return Answer::error("Unknown Spotify Soloist operation"),
    };
    let state_request = matches!(operation, Operation::State);
    match exchange(port, operation).await {
        Ok(result) => Answer::value(result),
        Err(error) if state_request => Answer::error(error.message),
        Err(error) => Answer::value(
            json!({ "message": error.message, "mayHaveDispatched": error.may_have_dispatched }),
        ),
    }
}
