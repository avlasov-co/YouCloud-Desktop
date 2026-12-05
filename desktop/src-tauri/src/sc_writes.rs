//! SoundCloud likes and follows, sent from the app's own hidden window on soundcloud.com: its
//! anti-bot check (DataDome) ties a passed captcha to that page and its cookies, so the write has
//! to come from the page where the listener passed it. Port of Masaki src/main/soundcloudWrites.ts.
//!
//! Tauri's eval doesn't wait for a promise, so a write is started in the page, which keeps its
//! result in window.__ycWrites; Rust polls for it.

use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

use crate::{app::{data_dir, AppState}, bridge::Answer, logins::now_ms};

const LABEL: &str = "sc-page";
const LOAD_TIMEOUT: Duration = Duration::from_secs(25);
const SETTLE: Duration = Duration::from_millis(1500);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(25);
/// The site gives up after 55 s, queue and page load included: a write is never sent after that.
const WRITE_DEADLINE_MS: u64 = 50_000;

#[derive(Debug, Clone, PartialEq)]
pub struct Write {
    pub url: String,
    pub method: String,
    pub token: String,
}

/// Only likes and follows on SoundCloud's API ([api]: its origin, or a fixture's prefix).
pub fn validate_write(args: &Value, api: &str) -> Result<Write, String> {
    let refuse = || "Этот запрос SoundCloud не разрешён".to_string();
    let url = Url::parse(args["url"].as_str().unwrap_or("")).map_err(|_| refuse())?;
    let method = args["method"].as_str().unwrap_or("").to_owned();
    if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return Err(refuse());
    }
    let path = format!("{}{}", url.origin().ascii_serialization(), url.path());
    let rest = path.strip_prefix(api).ok_or_else(refuse)?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let parts: Vec<&str> = rest.split('/').collect();
    let like = matches!(parts.as_slice(), ["", "users", u, "track_likes", t] if digits(u) && digits(t)) && ["PUT", "DELETE"].contains(&method.as_str());
    let follow = matches!(parts.as_slice(), ["", "me", "followings", f] if digits(f)) && ["POST", "DELETE"].contains(&method.as_str());
    if !(like || follow) {
        return Err(refuse());
    }
    let token = args["token"].as_str().unwrap_or("").to_owned();
    if token.is_empty() || token.len() > 4096 || token.contains(['\r', '\n']) {
        return Err("Нет сессии SoundCloud".into());
    }
    Ok(Write { url: url.into(), method, token })
}

/// A DataDome captcha address, and nothing else.
pub fn challenge_url(s: &str) -> Option<String> {
    let u = Url::parse(s).ok()?;
    let host = u.host_str()?;
    let datadome = host == "captcha-delivery.com" || host.ends_with(".captcha-delivery.com");
    (u.scheme() == "https" && u.username().is_empty() && u.password().is_none() && u.port().is_none() && datadome).then(|| u.into())
}

/// The write, run in the SoundCloud page ([origin] is where it must be); its result lands in
/// window.__ycWrites[id].
fn write_script(id: u64, w: &Write, origin: &str, expires_at: u64) -> String {
    let args = serde_json::json!({ "url": w.url, "method": w.method, "token": w.token, "origin": origin, "expiresAt": expires_at });
    format!(
        r#"(() => {{
  const id = {id}, a = {args}
  const box = (window.__ycWrites = window.__ycWrites || {{}})
  box[id] = null
  ;(async () => {{
    if (location.origin !== a.origin) throw new Error('Страница SoundCloud изменилась')
    const headers = {{ Authorization: `OAuth ${{a.token}}`, Accept: 'application/json, text/javascript, */*; q=0.1' }}
    const cookie = document.cookie.match(/(?:^|;\s*)datadome=([^;]+)/)
    if (cookie) headers['X-Datadome-ClientId'] = decodeURIComponent(cookie[1])
    const remaining = a.expiresAt - Date.now()
    if (remaining <= 0) throw new Error('Запрос SoundCloud устарел: повтори действие')
    try {{
      const r = await fetch(a.url, {{ method: a.method, headers, credentials: 'include', signal: AbortSignal.timeout(Math.min(20000, remaining)) }})
      return {{ status: r.status, body: await r.text() }}
    }} catch (error) {{
      // DataDome's tag sometimes breaks the fetch off, its captcha already shown in its iframe.
      for (const frame of document.querySelectorAll('iframe[src]')) {{
        try {{
          const c = new URL(frame.src)
          if (c.protocol === 'https:' && !c.username && !c.password && !c.port && (c.hostname === 'captcha-delivery.com' || c.hostname.endsWith('.captcha-delivery.com'))) return {{ status: 403, body: JSON.stringify({{ url: c.href }}) }}
        }} catch {{}}
      }}
      throw error
    }}
  }})().then((ok) => (box[id] = {{ ok }}), (e) => (box[id] = {{ error: String((e && e.message) || e) }}))
  return true
}})()"#
    )
}

/// The captcha over the SoundCloud page, in its own frame; a passed check's cookie stays with
/// SoundCloud (the YouCloud site never gets it).
fn challenge_script(url: &str, origin: &str) -> String {
    let url = serde_json::to_string(url).unwrap();
    let origin = serde_json::to_string(origin).unwrap();
    format!(
        r#"(() => {{
  const url = {url}
  if (location.origin !== {origin}) throw new Error('Страница SoundCloud изменилась')
  if ([...document.querySelectorAll('iframe[src]')].some((f) => f.src === url)) return true
  document.getElementById('youcloud-soundcloud-challenge')?.remove()
  const host = document.createElement('div')
  host.id = 'youcloud-soundcloud-challenge'
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:#fff;display:flex;flex-direction:column'
  const close = document.createElement('button')
  close.textContent = 'Закрыть проверку SoundCloud'
  close.style.cssText = 'height:52px;padding:12px 24px;border:0;background:#f2f2f2;color:#222;font:600 16px system-ui;cursor:pointer'
  const frame = document.createElement('iframe')
  frame.title = 'Проверка SoundCloud'
  frame.src = url
  frame.style.cssText = 'width:100%;flex:1;border:0'
  const from = new URL(url).origin
  const cleanup = () => {{ host.remove(); removeEventListener('message', solved) }}
  const solved = (event) => {{
    if (event.origin !== from || event.source !== frame.contentWindow) return
    let data = event.data
    try {{ if (typeof data === 'string') data = JSON.parse(data) }} catch {{ return }}
    const cookie = data && data.cookie
    if (typeof cookie !== 'string' || cookie.length > 4096 || /[\r\n]/.test(cookie) || !/^datadome=[^;]+(?:;|$)/.test(cookie)) return
    const domain = (/;\s*domain=([^;]+)/i.exec(cookie) || [])[1]?.toLowerCase()
    if (domain && domain !== 'soundcloud.com' && domain !== '.soundcloud.com') return
    document.cookie = cookie
    cleanup()
  }}
  addEventListener('message', solved)
  close.onclick = cleanup
  host.append(close, frame)
  document.documentElement.append(host)
  close.focus()
  return true
}})()"#
    )
}

/// How long the hidden page may sit between writes before it is released. It is a whole webview —
/// on Windows a browser process of its own — and writes are rare, so keeping it loaded forever
/// costs more than loading it again when the next one comes.
const PAGE_IDLE: Duration = Duration::from_secs(90);

#[derive(Default)]
struct PageState {
    /// Moves on with every navigation of the page: a result or a captcha belongs to one document.
    generation: Arc<AtomicU64>,
    challenge: Option<(String, u64)>,
}

/// One queue of writes for the site; the lock is the queue.
#[derive(Default)]
pub struct ScPages {
    state: tokio::sync::Mutex<PageState>,
    /// Bumped on every use of the page, readable without the lock so a reaper can check itself.
    used: Arc<AtomicU64>,
}

async fn eval_json(w: &WebviewWindow, script: &str) -> Option<Value> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx = std::sync::Mutex::new(Some(tx));
    w.eval_with_callback(script, move |s| {
        if let Some(tx) = tx.lock().unwrap().take() {
            let _ = tx.send(s);
        }
    })
    .ok()?;
    let raw = tokio::time::timeout(Duration::from_secs(3), rx).await.ok()?.ok()?;
    serde_json::from_str(&raw).ok()
}

fn origin_of(u: &Url) -> String {
    u.origin().ascii_serialization()
}

/// The hidden SoundCloud page, loaded and settled.
async fn page(app: &AppHandle, st: &PageState) -> Result<WebviewWindow, String> {
    app.state::<AppState>().sc_pages.used.fetch_add(1, Ordering::SeqCst);
    let s = app.state::<AppState>().services.clone();
    let origin = origin_of(&s.sc_page);
    if let Some(w) = app.get_webview_window(LABEL) {
        if w.url().map(|u| origin_of(&u) == origin).unwrap_or(false) {
            return Ok(w);
        }
        let _ = w.destroy();
    }
    let generation = st.generation.clone();
    let stay = origin.clone();
    let mut b = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::External(s.sc_page.clone()))
        .title("Проверка SoundCloud — YouCloud")
        .inner_size(1000.0, 760.0)
        .visible(false)
        .skip_taskbar(true)
        .on_navigation(move |url| {
            generation.fetch_add(1, Ordering::SeqCst);
            // Its captcha opens inside it; leaving SoundCloud isn't this page's business.
            origin_of(url) == stay
        });
    if let Some(dir) = data_dir() {
        b = b.data_directory(dir);
    }
    let w = b.build().map_err(|e| e.to_string())?;
    let start = Instant::now();
    let ready = serde_json::json!(format!("complete|{origin}"));
    loop {
        if start.elapsed() > LOAD_TIMEOUT {
            let _ = w.destroy();
            return Err("Страница SoundCloud не загрузилась".into());
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
        if eval_json(&w, "(() => { try { return document.readyState + '|' + location.origin } catch (e) { return '' } })()").await.as_ref() == Some(&ready) {
            break;
        }
    }
    tokio::time::sleep(SETTLE).await;
    Ok(w)
}

impl ScPages {
    pub async fn request(&self, app: &AppHandle, args: &Value) -> Result<Value, String> {
        let s = app.state::<AppState>().services.clone();
        let write = validate_write(args, s.sc_api.trim_end_matches('/'))?;
        let expires_at = now_ms() + WRITE_DEADLINE_MS;
        let mut st = self.state.lock().await;
        if now_ms() >= expires_at {
            return Err("Запрос SoundCloud устарел: повтори действие".into());
        }
        let w = page(app, &st).await?;
        let generation = st.generation.load(Ordering::SeqCst);
        let id: u64 = rand::random::<u32>() as u64;
        w.eval(write_script(id, &write, &origin_of(&s.sc_page), expires_at)).map_err(|e| e.to_string())?;
        let probe = format!("(() => {{ try {{ return JSON.stringify((window.__ycWrites || {{}})[{id}] || null) }} catch (e) {{ return 'null' }} }})()");
        let start = Instant::now();
        let outcome = loop {
            if start.elapsed() > REQUEST_TIMEOUT {
                return Err("SoundCloud не ответил".into());
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
            if app.get_webview_window(LABEL).is_none() || st.generation.load(Ordering::SeqCst) != generation {
                return Err("Страница SoundCloud изменилась: повтори действие".into());
            }
            let got = eval_json(&w, &probe).await.and_then(|v| v.as_str().and_then(|s| serde_json::from_str::<Value>(s).ok()));
            if let Some(v) = got.filter(|v| !v.is_null()) {
                break v;
            }
        };
        if let Some(e) = outcome["error"].as_str() {
            return Err(e.to_owned());
        }
        let response = &outcome["ok"];
        let status = response["status"].as_u64().filter(|s| (100..=599).contains(s)).ok_or("SoundCloud не ответил")?;
        let body = response["body"].as_str().ok_or("SoundCloud не ответил")?.to_owned();
        st.challenge = None;
        if status == 403 {
            let url = serde_json::from_str::<Value>(&body).ok().and_then(|b| b["url"].as_str().and_then(challenge_url));
            st.challenge = url.map(|u| (u, generation));
        } else if (200..300).contains(&status) {
            // Back from the check and retried: the page has done its part.
            let _ = w.hide();
        }
        self.reap_when_idle(app, &st);
        Ok(serde_json::json!({ "status": status, "body": body }))
    }

    /// Releases the hidden page once it has been idle, unless a captcha is still waiting on it.
    /// A page that is needed again simply gets a newer counter, and this promise does nothing.
    ///
    /// Called with the state already locked, so it reads [st] through the caller and re-checks
    /// through atomics afterwards rather than trying to take the same lock again.
    fn reap_when_idle(&self, app: &AppHandle, st: &PageState) {
        if st.challenge.is_some() {
            return;
        }
        let used = self.used.load(Ordering::SeqCst);
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(PAGE_IDLE).await;
            // A write that started meanwhile took a newer counter; so does it stay.
            let still_idle = app.state::<AppState>().sc_pages.used.load(Ordering::SeqCst) == used;
            if still_idle {
                if let Some(w) = app.get_webview_window(LABEL) {
                    let _ = w.destroy();
                }
            }
        });
    }

    pub async fn show_challenge(&self, app: &AppHandle, args: &Value) -> Result<Value, String> {
        let stale = || "Проверка SoundCloud устарела: повтори действие".to_string();
        // A listener may take a while with a captcha: keep the page it is drawn in for as long as
        // it has only just been asked for.
        self.used.fetch_add(1, Ordering::SeqCst);
        let url = args["url"].as_str().and_then(challenge_url).ok_or_else(stale)?;
        let st = self.state.lock().await;
        let w = app.get_webview_window(LABEL).ok_or_else(stale)?;
        let origin = origin_of(&app.state::<AppState>().services.sc_page);
        let generation = st.generation.load(Ordering::SeqCst);
        if st.challenge.as_ref() != Some(&(url.clone(), generation)) || !w.url().map(|u| origin_of(&u) == origin).unwrap_or(false) {
            return Err(stale());
        }
        w.eval(challenge_script(&url, &origin)).map_err(|e| e.to_string())?;
        if st.generation.load(Ordering::SeqCst) != generation {
            return Err(stale());
        }
        let _ = w.show();
        let _ = w.set_focus();
        Ok(Value::Bool(true))
    }
}

/// `yc_call` names this module answers; None for others.
pub async fn call(app: &AppHandle, name: &str, args: Option<&Value>) -> Option<Answer> {
    let pages = &app.state::<AppState>().sc_pages;
    let args = args.cloned().unwrap_or(Value::Null);
    let result = match name {
        "sc-request" => pages.request(app, &args).await,
        "sc-captcha" => pages.show_challenge(app, &args).await,
        _ => return None,
    };
    Some(match result {
        Ok(v) => Answer::value(v),
        Err(e) => Answer::error(e),
    })
}
