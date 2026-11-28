//! The Rust relay against the cases the Worker also runs (web/worker/proxy-cases.json).

use std::sync::{Arc, Mutex};

use bytes::Bytes;
use futures_util::future::BoxFuture;
use http::{HeaderMap, HeaderName, HeaderValue, Method};
use serde_json::Value;
use youcloud_desktop::{
    policy::Policy,
    relay::{Body, Incoming, Relay, Reply, Upstream, UpstreamRequest},
};

const CASES: &str = include_str!("../../../web/worker/proxy-cases.json");

/// Replays a case's upstream answers in order and records what was asked.
struct Scripted {
    answers: Mutex<Vec<Value>>,
    calls: Arc<Mutex<Vec<UpstreamRequest>>>,
}

impl Upstream for Scripted {
    fn send(&self, req: UpstreamRequest) -> BoxFuture<'static, Result<Reply, String>> {
        self.calls.lock().unwrap().push(req);
        let answer = {
            let mut a = self.answers.lock().unwrap();
            if a.is_empty() { None } else { Some(a.remove(0)) }
        };
        Box::pin(async move {
            let a = answer.ok_or("unexpected upstream call")?;
            if a["throws"].as_bool() == Some(true) {
                return Err("fetch failed".into());
            }
            Ok(Reply {
                status: a["status"].as_u64().unwrap() as u16,
                headers: headers_of(&a["headers"]),
                body: Body::from_bytes(Bytes::from(a["body"].as_str().unwrap_or("").to_owned())),
            })
        })
    }
}

fn headers_of(v: &Value) -> HeaderMap {
    let mut h = HeaderMap::new();
    if let Some(map) = v.as_object() {
        for (k, v) in map {
            h.insert(HeaderName::from_bytes(k.as_bytes()).unwrap(), HeaderValue::from_str(v.as_str().unwrap()).unwrap());
        }
    }
    h
}

fn header<'a>(h: &'a HeaderMap, name: &str) -> Option<&'a str> {
    h.get(name).map(|v| v.to_str().unwrap())
}

fn check_headers(name: &str, what: &str, h: &HeaderMap, want: &Value) {
    for (k, v) in want["headers"].as_object().into_iter().flatten() {
        assert_eq!(header(h, k), v.as_str(), "{name}: {what} header {k}");
    }
    for k in want["absentHeaders"].as_array().into_iter().flatten() {
        assert_eq!(header(h, k.as_str().unwrap()), None, "{name}: {what} header {k} absent");
    }
}

#[tokio::test]
async fn every_worker_case_holds_for_the_relay() {
    let cases: Vec<Value> = serde_json::from_str(CASES).unwrap();
    assert!(cases.len() >= 15, "cases loaded");
    for c in &cases {
        let name = c["name"].as_str().unwrap();
        let calls = Arc::new(Mutex::new(Vec::new()));
        let upstream = Scripted { answers: Mutex::new(c["upstream"].as_array().unwrap().clone()), calls: calls.clone() };
        let opts = &c["options"];
        let relay = Relay::new(Policy::load(), Arc::new(upstream), opts["fallbackBase"].as_str().map(str::to_owned));
        let url: url::Url = c["request"]["url"].as_str().unwrap().parse().unwrap();
        let site = url.origin().ascii_serialization();
        let req = Incoming {
            method: Method::from_bytes(c["request"]["method"].as_str().unwrap().as_bytes()).unwrap(),
            url,
            headers: headers_of(&c["request"]["headers"]),
            body: Bytes::new(),
        };
        let prefix = opts["prefix"].as_str().unwrap_or("/x/");
        let reply = relay.proxy(req, prefix, &[site]).await;
        let e = &c["expect"];
        assert_eq!(reply.status as u64, e["status"].as_u64().unwrap(), "{name}: status");
        check_headers(name, "response", &reply.headers, e);
        let body = reply.body.collect().await.unwrap();
        if let Some(want) = e["body"].as_str() {
            assert_eq!(std::str::from_utf8(&body).unwrap(), want, "{name}: body");
        }
        let calls = calls.lock().unwrap();
        let want_calls = e["calls"].as_array().unwrap();
        assert_eq!(calls.len(), want_calls.len(), "{name}: upstream calls {:?}", calls.iter().map(|c| &c.url).collect::<Vec<_>>());
        for (i, (got, want)) in calls.iter().zip(want_calls).enumerate() {
            assert_eq!(got.url, want["url"].as_str().unwrap(), "{name}: call {i} url");
            check_headers(name, &format!("call {i}"), &got.headers, want);
        }
    }
}

#[tokio::test]
async fn forward_refuses_unlisted_host() {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let relay = Relay::new(Policy::load(), Arc::new(Scripted { answers: Mutex::new(vec![]), calls: calls.clone() }), None);
    let req = UpstreamRequest { method: Method::GET, url: "https://evil.com/".into(), headers: HeaderMap::new(), body: None };
    assert!(relay.forward(req).await.is_err());
    assert!(calls.lock().unwrap().is_empty());
}
