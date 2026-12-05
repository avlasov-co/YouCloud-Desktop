//! YouCloud Helper (web/helper, Go) as the app's sidecar: YouTube's sound through yt-dlp (which it
//! downloads and keeps up to date, with a JavaScript runtime for it) and the status in Discord.
//! It speaks Native Messaging, as it does to the browser: a u32 length (little-endian), then JSON;
//! answers carry the id they answer. Started with --serve; started again if it died.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicI64, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use serde_json::Value;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin},
    sync::oneshot,
};

/// The first YouTube request may wait for yt-dlp to download.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(130);
/// What a message may weigh, as the helper itself allows.
const MAX_MESSAGE: u32 = 64 << 20;

/// Who waits for which answer, and from which run of the helper (0: not sent yet). A run that ends
/// lets go of its own waiters only, not those already sent to the run that replaced it.
type Waiting = Arc<Mutex<HashMap<i64, (u64, oneshot::Sender<Value>)>>>;

/// Windows: a console program started with this has a console but no window (CREATE_NO_WINDOW).
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// How the helper is started: [program] with [args], and on Windows without a console window.
/// A release build of the app has no console (windows subsystem, main.rs), so the helper, a
/// console program, would otherwise get a visible console of its own. Its windowless one is
/// inherited by what it starts in turn (yt-dlp, the JavaScript runtime), which it also starts
/// without windows (hideWindow, web/helper/sys_windows.go).
pub fn command(program: &Path, args: &[String]) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

struct Running {
    child: Child,
    stdin: ChildStdin,
    generation: u64,
}

pub struct Helper {
    program: PathBuf,
    args: Vec<String>,
    running: tokio::sync::Mutex<Option<Running>>,
    waiting: Waiting,
    seq: AtomicI64,
    generations: AtomicU64,
}

impl Helper {
    pub fn new(program: PathBuf, args: Vec<String>) -> Helper {
        Helper { program, args, running: tokio::sync::Mutex::new(None), waiting: Arc::default(), seq: AtomicI64::new(0), generations: AtomicU64::new(0) }
    }

    /// The helper shipped beside the app (Tauri puts sidecars next to the executable), or
    /// YOUCLOUD_HELPER_BIN.
    pub fn bundled() -> Helper {
        let program = std::env::var_os("YOUCLOUD_HELPER_BIN").map(PathBuf::from).unwrap_or_else(|| {
            let exe = std::env::current_exe().unwrap_or_default();
            let name = if cfg!(windows) { "youcloud-helper.exe" } else { "youcloud-helper" };
            exe.parent().map(|d| d.join(name)).unwrap_or_else(|| PathBuf::from(name))
        });
        Helper::new(program, vec!["--serve".into()])
    }

    fn start(&self) -> Result<Running, String> {
        let mut child = command(&self.program, &self.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| format!("YouCloud Helper: {e}"))?;
        let stdin = child.stdin.take().ok_or("YouCloud Helper: no stdin")?;
        let mut stdout = child.stdout.take().ok_or("YouCloud Helper: no stdout")?;
        let waiting = self.waiting.clone();
        let generation = self.generations.fetch_add(1, Ordering::SeqCst) + 1;
        tokio::spawn(async move {
            loop {
                let mut head = [0u8; 4];
                if stdout.read_exact(&mut head).await.is_err() {
                    break;
                }
                let n = u32::from_le_bytes(head);
                if n > MAX_MESSAGE {
                    break;
                }
                let mut body = vec![0u8; n as usize];
                if stdout.read_exact(&mut body).await.is_err() {
                    break;
                }
                let Ok(answer) = serde_json::from_slice::<Value>(&body) else { continue };
                if let Some((_, tx)) = answer["id"].as_i64().and_then(|id| waiting.lock().unwrap().remove(&id)) {
                    let _ = tx.send(answer);
                }
            }
            // Gone: whoever still waits hears so now, not after the timeout.
            waiting.lock().unwrap().retain(|_, (run, _)| *run != generation);
        });
        Ok(Running { child, stdin, generation })
    }

    /// Writes [msg]; [id], when it waits for an answer, is marked as sent to the run that gets it.
    async fn send(&self, msg: &Value, id: Option<i64>) -> Result<(), String> {
        let data = serde_json::to_vec(msg).map_err(|e| e.to_string())?;
        let mut running = self.running.lock().await;
        let alive = match running.as_mut() {
            Some(r) => matches!(r.child.try_wait(), Ok(None)),
            None => false,
        };
        if !alive {
            *running = Some(self.start()?);
        }
        let r = running.as_mut().unwrap();
        if let Some(id) = id {
            if let Some(entry) = self.waiting.lock().unwrap().get_mut(&id) {
                entry.0 = r.generation;
            }
        }
        let mut frame = (data.len() as u32).to_le_bytes().to_vec();
        frame.extend_from_slice(&data);
        if r.stdin.write_all(&frame).await.is_err() || r.stdin.flush().await.is_err() {
            *running = None;
            return Err("YouCloud Helper stopped".into());
        }
        Ok(())
    }

    /// [msg] ({type, …}) with an id of its own; its answer's value, or its error.
    pub async fn request(&self, mut msg: Value) -> Result<Value, String> {
        let id = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        msg["id"] = id.into();
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().unwrap().insert(id, (0, tx));
        if let Err(e) = self.send(&msg, Some(id)).await {
            self.waiting.lock().unwrap().remove(&id);
            return Err(e);
        }
        let answer = match tokio::time::timeout(ANSWER_TIMEOUT, rx).await {
            Ok(Ok(a)) => a,
            Ok(Err(_)) => return Err("YouCloud Helper stopped".into()),
            Err(_) => {
                self.waiting.lock().unwrap().remove(&id);
                return Err("yt-dlp не ответил".into());
            }
        };
        match answer["error"].as_str() {
            Some(e) => Err(e.to_owned()),
            None => Ok(answer["value"].clone()),
        }
    }

    /// Stops the helper; the next message starts it again (a self-test of restarts).
    pub async fn stop(&self) {
        if let Some(mut r) = self.running.lock().await.take() {
            let _ = r.child.kill().await;
        }
    }

    /// [msg] with id 0: the helper answers nothing (the status in Discord).
    pub async fn notify(&self, mut msg: Value) -> Result<(), String> {
        msg["id"] = 0.into();
        self.send(&msg, None).await
    }
}
