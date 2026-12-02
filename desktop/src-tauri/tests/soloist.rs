use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio_tungstenite::{accept_async, tungstenite::Message};
use youcloud_desktop::soloist::{exchange, Operation};

const URI: &str = "spotify:track:2JRo0gjbX4GrCqBYdRohoo";

async fn fixture(item: Value, signed_in: bool, expect: Option<Value>) -> u16 {
    let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = server.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (tcp, _) = server.accept().await.unwrap();
        let mut ws = accept_async(tcp).await.unwrap();
        for event in [
            json!({"type":"auth_state", "logged_in":signed_in}),
            json!({"type":"playback_state", "is_active":true, "status":"playing", "item":item,
                "position":{"position_ms":4500}, "available_actions":{"pause":{}, "seek":{}}}),
        ] {
            ws.send(Message::Text(event.to_string().into()))
                .await
                .unwrap();
        }
        if let Some(expected) = expect {
            let message = ws.next().await.unwrap().unwrap();
            let request: Value = serde_json::from_str(message.to_text().unwrap()).unwrap();
            assert_eq!(request, expected);
            ws.send(Message::Text(
                json!({"type":"command_result", "command":expected["command"]})
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        }
    });
    port
}

#[tokio::test]
async fn sends_the_exact_spotify_track_and_waits_for_its_acknowledgement() {
    let port = fixture(
        json!({"entity_type":"track"}),
        true,
        Some(json!({"type":"command", "command":"play", "uri":URI})),
    )
    .await;
    assert_eq!(
        exchange(port, Operation::Play(URI.into())).await.unwrap(),
        json!(true)
    );
}

#[tokio::test]
async fn reports_a_provider_ad_without_accepting_a_seek_or_a_replacement_track() {
    let ad = json!({"entity_type":"ad"});
    let port = fixture(ad.clone(), true, None).await;
    let state = exchange(port, Operation::State).await.unwrap();
    assert_eq!(state["item"]["entity_type"], "ad");
    let port = fixture(ad.clone(), true, None).await;
    assert!(exchange(port, Operation::Seek(2000))
        .await
        .unwrap_err()
        .message
        .contains("ad"));
    let port = fixture(ad, true, None).await;
    assert!(exchange(port, Operation::Play(URI.into()))
        .await
        .unwrap_err()
        .message
        .contains("ad"));
}

#[tokio::test]
async fn reports_a_signed_out_device_before_sending_playback_commands() {
    let port = fixture(json!(null), false, None).await;
    assert!(exchange(port, Operation::Play(URI.into()))
        .await
        .unwrap_err()
        .message
        .contains("Pair"));
}

#[tokio::test]
async fn rejects_non_spotify_uris_before_connecting() {
    assert!(
        exchange(1, Operation::Play("https://example.test/other.mp3".into()))
            .await
            .unwrap_err()
            .message
            .contains("URI")
    );
}
