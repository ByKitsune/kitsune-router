//! Supervise a private v1 worker for the dashboard and adapters whose native
//! implementation has not reached parity. Never retry a failed worker call.
use crate::{http, paths};
use anyhow::{ensure, Context, Result};
use axum::{
    extract::{ConnectInfo, Request, State},
    http::HeaderValue,
    response::Response,
    Router,
};
use std::{
    net::{IpAddr, SocketAddr},
    path::Path,
    time::Duration,
};
use tokio::{
    net::TcpListener,
    process::{Child, Command},
};

#[derive(Clone)]
struct Worker {
    addr: SocketAddr,
    client: reqwest::Client,
}

pub fn router(addr: SocketAddr) -> Result<Router> {
    ensure!(
        addr.ip().is_loopback() && addr.port() != 0,
        "The v1 worker must listen on loopback"
    );
    Ok(Router::new().fallback(forward).with_state(Worker {
        addr,
        client: http::client()?,
    }))
}
// The Bun worker reads the same explicit operator setting. Never print
// arbitrary environment values, even if a key was pasted here by mistake.
fn opted_in_profiles(raw: &str) -> Vec<&'static str> {
    ["antigravity", "gemini-cli"]
        .into_iter()
        .filter(|profile| raw.split(',').any(|name| name.trim() == *profile))
        .collect()
}

#[test]
fn only_explicit_google_profiles_trigger_the_startup_warning() {
    assert!(opted_in_profiles("1,*,ag,gc,Gemini-cli,not-antigravity").is_empty());
    assert_eq!(
        opted_in_profiles("gemini-cli, antigravity,gemini-cli,unknown"),
        ["antigravity", "gemini-cli"]
    );
}

pub async fn launch(path: &Path, bun: &Path) -> Result<(Child, SocketAddr)> {
    let file = path
        .canonicalize()
        .context("Build the v1 worker with bun run build first")?;
    let dir = file.parent().context("missing standalone directory")?;
    ensure!(
        dir.join("cli/hooks/containerEntrypoint.js").is_file(),
        "Missing standalone preload"
    );
    let profiles =
        opted_in_profiles(&std::env::var("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED").unwrap_or_default());
    if !profiles.is_empty() {
        eprintln!(
            "WARNING: {} OAuth enabled for saved and new accounts. Google prohibits direct third-party use and may suspend or terminate access. See gateway/research/google.md.",
            profiles.join(", ")
        );
    }
    let probe = TcpListener::bind("127.0.0.1:0").await?;
    let addr = probe.local_addr()?;
    drop(probe);
    let mut child = Command::new(bun)
        .args([
            "--no-env-file",
            "--preload",
            "./cli/hooks/containerEntrypoint.js",
        ])
        .arg(&file)
        .current_dir(dir)
        .env("HOSTNAME", "127.0.0.1")
        .env("PORT", addr.port().to_string())
        .env("NEXT_TELEMETRY_DISABLED", "1")
        .env("KITSUNE_ROUTER_MIGRATION", "skip")
        // The worker loads DATA_DIR/.env after launch. Pin even an empty
        // selection so restored state cannot enable a profile silently.
        .env("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED", profiles.join(","))
        .env("KITSUNE_OFFICIAL_AGENT_ONLY", "1")
        .kill_on_drop(true)
        .spawn()
        .context("cannot start Bun compatibility worker")?;
    let client = http::client()?;
    for _ in 0..300 {
        if let Some(status) = child.try_wait()? {
            anyhow::bail!("Compatibility worker failed at startup ({status})")
        }
        if let Ok(r) = client
            .get(format!("http://{addr}/api/init"))
            .timeout(Duration::from_millis(700))
            .send()
            .await
        {
            if r.status().is_success()
                && r.text().await.is_ok_and(|s| s == "Initialized")
                && child.try_wait()?.is_none()
            {
                return Ok((child, addr));
            }
        }
        tokio::time::sleep(Duration::from_millis(100)).await
    }
    anyhow::bail!("Worker did not become ready")
}
fn peer_headers(headers: &mut axum::http::HeaderMap, ip: IpAddr) {
    let via = [
        "forwarded",
        "x-forwarded-for",
        "x-forwarded-host",
        "x-forwarded-proto",
        "x-real-ip",
    ]
    .iter()
    .any(|k| headers.contains_key(*k));
    // Do this before removing hop fields. Even a Connection header that
    // nominates X-Forwarded-For must not turn a remote request into local.
    http::scrub(headers);
    headers.remove("x-real-ip");
    headers.remove("x-forwarded-for");
    if !ip.is_loopback() || via {
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_str(&ip.to_string()).expect("valid address"),
        );
    }
}
async fn forward(
    State(state): State<Worker>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request,
) -> Response {
    let (mut parts, body) = request.into_parts();
    let path = parts.uri.path();
    let raw = parts
        .uri
        .path_and_query()
        .map(|v| v.as_str())
        .unwrap_or("/");
    let mut limit = http::limit(
        "KITSUNE_ROUTER_HTTP_MAX_BODY_BYTES",
        128 << 20,
        1,
        512 << 20,
    );
    if paths::inference(&paths::canonical(path)) {
        limit = limit.min(32 << 20)
    }
    if parts
        .headers
        .get("content-length")
        .and_then(|v| v.to_str().ok()?.parse::<usize>().ok())
        .is_some_and(|v| v > limit)
    {
        return http::failure(413, "request_body_too_large", "Request body too large");
    }
    let url = format!("http://{}{}", state.addr, raw);
    // Do not accept absolute-form targets, encoded dot normalization or an authority swap.
    let Ok(url) = reqwest::Url::parse(&url) else {
        return http::failure(400, "invalid_url", "Invalid request path");
    };
    if !raw.starts_with('/') || url.path() != path || url.fragment().is_some() {
        return http::failure(400, "invalid_url", "Invalid request path");
    }
    peer_headers(&mut parts.headers, peer.ip());
    // Buffer only the bounded upload. The body downstream is polled on demand.
    let bytes = match http::read(body, limit).await {
        Ok(b) => b,
        Err(e) => return e,
    };
    parts.headers.remove("content-length");
    let mut req = state
        .client
        .request(parts.method, url)
        .headers(parts.headers);
    if !bytes.is_empty() {
        req = req.body(bytes)
    }
    match req.send().await {
        Ok(r) => http::pipe(r),
        Err(_) => http::failure(
            502,
            "worker_unavailable",
            "The gateway worker is unavailable",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn peer_proof() {
        let mut h = axum::http::HeaderMap::new();
        h.insert("x-kitsune-router-peer-token", "forged".parse().unwrap());
        h.insert("x-forwarded-for", "127.0.0.1".parse().unwrap());
        h.insert(
            "connection",
            "X-Forwarded-For, x-transient".parse().unwrap(),
        );
        h.insert("x-transient", "drop".parse().unwrap());
        peer_headers(&mut h, "203.0.113.6".parse().unwrap());
        assert_eq!(h.len(), 1);
        assert_eq!(h["x-forwarded-for"], "203.0.113.6");
        peer_headers(&mut h, "127.0.0.1".parse().unwrap());
        assert!(h.contains_key("x-forwarded-for"));
    }
    #[test]
    fn external_worker_denied() {
        assert!(router("192.0.2.11:4234".parse().unwrap()).is_err())
    }
}
