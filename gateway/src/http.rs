use axum::{
    body::Body,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use std::time::Duration;
use uuid::Uuid;

// Compatibility transport is single-hop. No redirects, implicit system proxy,
// response decompression, ambient cookie store or automatic resends of POSTs.
pub fn client() -> anyhow::Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .pool_idle_timeout(Duration::from_secs(60))
        .build()?)
}
pub fn scrub(h: &mut HeaderMap) {
    let listed: Vec<_> = h
        .get_all(header::CONNECTION)
        .iter()
        .filter_map(|s| s.to_str().ok())
        .flat_map(|s| s.split(','))
        .map(|s| s.trim().to_owned())
        .collect();
    for field in listed {
        h.remove(field);
    }
    for field in [
        "connection",
        "upgrade",
        "keep-alive",
        "transfer-encoding",
        "proxy-authenticate",
        "proxy-authorization",
        "proxy-connection",
        "te",
        "trailer",
        "x-kitsune-router-peer-token",
        "x-kitsune-router-real-ip",
        "x-kitsune-router-via-proxy",
    ] {
        h.remove(field);
    }
}
pub fn failure(status: u16, code: &str, message: &str) -> Response {
    let id = Uuid::new_v4().to_string();
    let kind = match status {
        401 => "authentication_error",
        403 => "permission_error",
        429 => "rate_limit_error",
        500.. => "server_error",
        _ => "invalid_request_error",
    };
    let mut r = (
        StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY),
        Json(json!({"error":{"code":code,"message":message,"type":kind,"request_id":id}})),
    )
        .into_response();
    r.headers_mut()
        .insert("x-request-id", HeaderValue::from_str(&id).unwrap());
    r
}
pub fn pipe(mut upstream: reqwest::Response) -> Response {
    let code = upstream.status();
    let mut hdr = std::mem::take(upstream.headers_mut());
    scrub(&mut hdr);
    let mut response = Response::new(Body::from_stream(upstream.bytes_stream()));
    *response.status_mut() = code;
    *response.headers_mut() = hdr;
    response
}
pub fn limit(key: &str, default: usize, min: usize, max: usize) -> usize {
    std::env::var(key)
        .ok()
        .and_then(|s| s.parse::<usize>().ok())
        .filter(|v| (min..=max).contains(v))
        .unwrap_or(default)
}
pub async fn read(body: Body, max: usize) -> Result<bytes::Bytes, Response> {
    use futures_util::StreamExt;
    let mut input = body.into_data_stream();
    let mut bytes = bytes::BytesMut::new();
    let timer = limit("KITSUNE_ROUTER_HTTP_BODY_DEADLINE_MS", 30000, 100, 120000);
    let future = async {
        while let Some(chunk) = input.next().await {
            let chunk =
                chunk.map_err(|_| failure(400, "invalid_body", "Incomplete request body"))?;
            if chunk.len() > max.saturating_sub(bytes.len()) {
                return Err(failure(
                    413,
                    "request_body_too_large",
                    "Request body too large",
                ));
            }
            bytes.extend_from_slice(&chunk)
        }
        Ok(bytes.freeze())
    };
    tokio::time::timeout(Duration::from_millis(timer as u64), future)
        .await
        .unwrap_or_else(|_| {
            Err(failure(
                408,
                "request_body_timeout",
                "Request body read timed out",
            ))
        })
}
