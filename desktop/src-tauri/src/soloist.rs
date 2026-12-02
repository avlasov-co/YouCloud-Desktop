//! Control the listener's separately installed Spotify Soloist. Spotify plays the audio itself.

use std::{net::Ipv4Addr, time::Duration};

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::{net::TcpStream, time::timeout};
use tokio_tungstenite::{
    client_async_with_config,
    tungstenite::{protocol::WebSocketConfig, Message},
};

use crate::bridge::Answer;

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

pub async fn call(args: Option<&Value>) -> Answer {
    let Some(args) = args else {
        return Answer::error("Spotify Soloist request is missing");
    };
    let value = |field: &str| args[field].as_str().unwrap_or_default();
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
