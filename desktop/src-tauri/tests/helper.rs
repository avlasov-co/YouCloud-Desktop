//! The Go helper as a sidecar: Native Messaging framing (u32 LE length + JSON) both ways, answers
//! matched by id, and a helper that died started again on the next request.

use std::{io::Write, path::PathBuf};

use youcloud_desktop::helper::Helper;

/// A stand-in helper: answers {echo: type, pid}; "bye" answers and then exits.
fn fake() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("yc-fake-helper-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("fake-helper.py");
    let mut f = std::fs::File::create(&path).unwrap();
    f.write_all(
        br#"import json, os, struct, sys
assert sys.argv[1:] == ["--serve"], sys.argv
while True:
    head = sys.stdin.buffer.read(4)
    if len(head) < 4:
        sys.exit(0)
    msg = json.loads(sys.stdin.buffer.read(struct.unpack("<I", head)[0]))
    if msg["id"]:
        out = json.dumps({"id": msg["id"], "value": {"echo": msg["type"], "pid": os.getpid()}}).encode()
        sys.stdout.buffer.write(struct.pack("<I", len(out)) + out)
        sys.stdout.buffer.flush()
    if msg["type"] == "bye":
        sys.exit(0)
"#,
    )
    .unwrap();
    path
}

fn helper() -> Helper {
    Helper::new(PathBuf::from("python3"), vec![fake().to_string_lossy().into_owned(), "--serve".into()])
}

#[tokio::test]
async fn answers_come_back_by_id() {
    let h = helper();
    let (a, b) = tokio::join!(h.request(serde_json::json!({ "type": "one" })), h.request(serde_json::json!({ "type": "two" })));
    assert_eq!(a.unwrap()["echo"], "one");
    assert_eq!(b.unwrap()["echo"], "two");
}

#[tokio::test]
async fn a_helper_that_died_is_started_again() {
    let h = helper();
    let first = h.request(serde_json::json!({ "type": "bye" })).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let second = h.request(serde_json::json!({ "type": "again" })).await.unwrap();
    assert_eq!(second["echo"], "again");
    assert_ne!(first["pid"], second["pid"], "a new process");
}

#[tokio::test]
async fn notices_want_no_answer() {
    let h = helper();
    h.notify(serde_json::json!({ "type": "presence", "track": null })).await.unwrap();
    assert_eq!(h.request(serde_json::json!({ "type": "after" })).await.unwrap()["echo"], "after");
}

#[tokio::test]
async fn a_missing_helper_is_an_error_not_a_hang() {
    let h = Helper::new(PathBuf::from("/nonexistent/youcloud-helper"), vec!["--serve".into()]);
    let r = tokio::time::timeout(std::time::Duration::from_secs(5), h.request(serde_json::json!({ "type": "hello" }))).await;
    assert!(r.expect("no hang").is_err());
}
