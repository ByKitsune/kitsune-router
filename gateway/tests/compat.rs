//! Black-box checks against an ephemeral loopback worker. Only the gateway's
//! transport is under test here, never a real provider or a local user database.
use axum::{
    body::{to_bytes, Body, Bytes},
    extract::Request,
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use kitsune_router::{compat, paths};
use std::{convert::Infallible, net::SocketAddr, sync::Arc, time::Duration};
use tokio::{
    net::TcpListener,
    sync::{mpsc, Notify},
    task::JoinHandle,
    time::timeout,
};

const WAIT: Duration = Duration::from_secs(5);

struct Server {
    addr: SocketAddr,
    handle: JoinHandle<()>,
}

impl Server {
    async fn start(app: Router) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            axum::serve(
                listener,
                app.into_make_service_with_connect_info::<SocketAddr>(),
            )
            .await
            .unwrap()
        });
        Self { addr, handle }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.handle.abort();
    }
}

struct Gateway {
    _worker: Server,
    edge: Server,
    client: reqwest::Client,
}

impl Gateway {
    async fn start(mock: Router) -> Self {
        let worker = Server::start(mock).await;
        let edge = Server::start(compat::router(worker.addr).unwrap()).await;
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(WAIT)
            .build()
            .unwrap();
        Self {
            _worker: worker,
            edge,
            client,
        }
    }

    fn request(&self, method: Method, target: &str) -> reqwest::RequestBuilder {
        self.client
            .request(method, format!("http://{}{target}", self.edge.addr))
    }
}

struct Received {
    method: Method,
    target: String,
    headers: HeaderMap,
    bytes: Bytes,
}

fn recorder() -> (Router, mpsc::UnboundedReceiver<Received>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let worker = Router::new().fallback(move |req: Request| {
        let tx = tx.clone();
        async move {
            let (head, body) = req.into_parts();
            let bytes = to_bytes(body, 1 << 20).await.unwrap();
            tx.send(Received {
                method: head.method,
                target: head.uri.path_and_query().unwrap().as_str().to_string(),
                headers: head.headers,
                bytes: bytes.clone(),
            })
            .unwrap();
            let mut response = (StatusCode::ACCEPTED, bytes).into_response();
            let h = response.headers_mut();
            h.append(
                header::SET_COOKIE,
                "a=one; Path=/; HttpOnly".parse().unwrap(),
            );
            h.append(
                header::SET_COOKIE,
                "b=two; Path=/; SameSite=Lax".parse().unwrap(),
            );
            h.insert("x-worker-reply", "ok".parse().unwrap());
            h.insert("connection", "x-internal-only".parse().unwrap());
            h.insert("x-internal-only", "do-not-forward".parse().unwrap());
            response
        }
    });
    (worker, rx)
}

fn concrete(path: &str) -> String {
    path.split('/')
        .map(|token| {
            if token.starts_with("[...") {
                "org/variant%2B1:generateContent"
            } else if token.starts_with('[') {
                "mock%20value"
            } else {
                token
            }
        })
        .collect::<Vec<_>>()
        .join("/")
}

#[tokio::test]
async fn all_declared_method_and_path_pairs_reach_worker_unchanged() {
    let (worker, mut rx) = recorder();
    let gateway = Gateway::start(worker).await;
    let mut checked = std::collections::BTreeSet::new();
    for route in &paths::TABLE.routes {
        let path = concrete(&route.path);
        assert_eq!(paths::lookup(&path).unwrap().path, route.path);
        for name in &route.methods {
            let method = Method::from_bytes(name.as_bytes()).unwrap();
            let target = format!("{path}?q=a+b&q=%2F%3D&empty=&lang=id");
            let payload = if matches!(
                method,
                Method::POST | Method::PUT | Method::PATCH | Method::DELETE
            ) {
                Bytes::from_static(br#"{"fixture":"local-only"}"#)
            } else {
                Bytes::new()
            };
            let response = gateway
                .request(method.clone(), &target)
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-test-id", "mock")
                .body(payload.clone())
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::ACCEPTED, "{name} {target}");
            assert_eq!(response.headers()["x-worker-reply"], "ok");
            let received = timeout(WAIT, rx.recv()).await.unwrap().unwrap();
            assert_eq!(received.method, method);
            assert_eq!(received.target, target);
            assert_eq!(received.headers["x-test-id"], "mock");
            assert_eq!(received.bytes, payload);
            assert_eq!(response.bytes().await.unwrap(), payload);
            assert!(checked.insert((path.clone(), name.clone())));
        }
    }
    assert_eq!(paths::TABLE.routes.len(), 164);
    assert_eq!(checked.len(), 261);
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn shorthand_api_dashboard_and_assets_keep_the_original_path() {
    let (worker, mut rx) = recorder();
    let gateway = Gateway::start(worker).await;
    for target in [
        "/",
        "/id/dashboard/providers",
        "/_next/static/app.js?build=a%2Fb",
        "/v1/chat/completions",
        "/v1/v1/models",
        "/v1beta/models/org/name:streamGenerateContent?alt=sse",
        "/responses",
        "/codex",
        "/codex/responses/compact",
        "/api/tags",
    ] {
        let r = gateway.request(Method::GET, target).send().await.unwrap();
        assert_eq!(r.status(), StatusCode::ACCEPTED);
        assert_eq!(rx.recv().await.unwrap().target, target);
    }
}

#[tokio::test]
async fn cookies_binary_payloads_and_end_to_end_headers_survive() {
    let (worker, mut rx) = recorder();
    let gateway = Gateway::start(worker).await;
    let data = Bytes::from_static(&[0, 255, 0, 13, 10, 254, 128, 1]);
    let r = gateway
        .request(Method::POST, "/api/v1/audio/transcriptions")
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::COOKIE, "a=one; b=two")
        .header(header::AUTHORIZATION, "Bearer mock")
        .header(header::CONNECTION, "x-transient, Keep-Alive")
        .header("x-transient", "no")
        .header("x-kitsune-router-peer-token", "no")
        .body(data.clone())
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::ACCEPTED);
    let received = rx.recv().await.unwrap();
    assert_eq!(received.bytes, data);
    assert_eq!(received.headers[header::COOKIE], "a=one; b=two");
    assert_eq!(received.headers[header::AUTHORIZATION], "Bearer mock");
    assert_eq!(
        received.headers[header::CONTENT_TYPE],
        "application/octet-stream"
    );
    assert!(!received.headers.contains_key("x-transient"));
    assert!(!received.headers.contains_key("x-kitsune-router-peer-token"));
    assert!(!r.headers().contains_key("x-internal-only"));
    let cookies: Vec<_> = r
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|v| v.to_str().unwrap())
        .collect();
    assert_eq!(
        cookies,
        ["a=one; Path=/; HttpOnly", "b=two; Path=/; SameSite=Lax"]
    );
    assert_eq!(r.bytes().await.unwrap(), data);
}

#[tokio::test]
async fn worker_redirect_is_returned_to_client_without_replay() {
    let (tx, mut rx) = mpsc::unbounded_channel();
    let gateway = Gateway::start(Router::new().fallback(move |req: Request| {
        let tx = tx.clone();
        async move {
            tx.send(req.uri().path().to_owned()).unwrap();
            if req.uri().path() == "/next" {
                return StatusCode::OK.into_response();
            }
            (
                StatusCode::TEMPORARY_REDIRECT,
                [(header::LOCATION, "/next?state=a%2Fb")],
                "redirect",
            )
                .into_response()
        }
    }))
    .await;
    let r = gateway
        .request(Method::POST, "/api/login")
        .body("mock")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), StatusCode::TEMPORARY_REDIRECT);
    assert_eq!(r.headers()[header::LOCATION], "/next?state=a%2Fb");
    assert_eq!(r.text().await.unwrap(), "redirect");
    assert_eq!(rx.recv().await.unwrap(), "/api/login");
    assert!(rx.try_recv().is_err());
}

fn sse<S>(stream: S) -> Response
where
    S: futures_util::Stream<Item = Result<Bytes, Infallible>> + Send + 'static,
{
    (
        [(header::CONTENT_TYPE, "text/event-stream")],
        Body::from_stream(stream),
    )
        .into_response()
}

#[tokio::test]
async fn sse_is_incremental_and_preserves_byte_boundaries_across_frames() {
    // Hold the final chunks until the client has seen the first frame. A
    // response-buffering proxy cannot complete the handshake.
    let release = Arc::new(Notify::new());
    let signal = release.clone();
    let worker = Router::new().fallback(move || {
        let signal = signal.clone();
        async move {
            sse(async_stream::stream! {
                yield Ok(Bytes::from_static(b"event: start\r\ndata: 1\r\n\r\n"));
                signal.notified().await;
                yield Ok(Bytes::from_static(b"data: \xe2\x9c"));
                yield Ok(Bytes::from_static(b"\x93\n\ndata: [DONE]\n\n"));
            })
        }
    });
    let gateway = Gateway::start(worker).await;
    let mut r = gateway
        .request(Method::POST, "/v1/chat/completions")
        .send()
        .await
        .unwrap();
    assert_eq!(r.headers()[header::CONTENT_TYPE], "text/event-stream");
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"\r\n\r\n") {
        bytes.extend_from_slice(&r.chunk().await.unwrap().unwrap());
    }
    assert_eq!(bytes, b"event: start\r\ndata: 1\r\n\r\n");
    release.notify_one();
    assert_eq!(
        &r.bytes().await.unwrap()[..],
        "data: ✓\n\ndata: [DONE]\n\n".as_bytes()
    );
}

struct Dropped(Arc<Notify>);
impl Drop for Dropped {
    fn drop(&mut self) {
        self.0.notify_one();
    }
}

#[tokio::test]
async fn disconnect_cancels_the_upstream_stream() {
    let cancelled = Arc::new(Notify::new());
    let signal = cancelled.clone();
    let gateway = Gateway::start(Router::new().fallback(move || {
        let signal = signal.clone();
        async move {
            sse(async_stream::stream! {
                let _guard=Dropped(signal);
                loop {
                    yield Ok(Bytes::from_static(b": heartbeat\n\n"));
                    tokio::time::sleep(Duration::from_millis(25)).await;
                }
            })
        }
    }))
    .await;
    let mut r = gateway
        .request(Method::GET, "/api/mcp/mock/sse")
        .send()
        .await
        .unwrap();
    assert!(!r.chunk().await.unwrap().unwrap().is_empty());
    drop(r);
    timeout(WAIT, cancelled.notified())
        .await
        .expect("worker stream did not cancel after disconnect");
}
