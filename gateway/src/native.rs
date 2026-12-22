//! Standalone API-key and local adapters. Unsupported operations are explicit:
//! a request sent to a provider must never be replayed via a JS worker.
mod audio;
mod chat_stream;
mod google;
use crate::{catalog::catalog, http, ingress, meter, paths, routing, store::Store, translate};
use anyhow::{bail, ensure, Context, Result};
use axum::{
    extract::{ConnectInfo, Request, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json, Router,
};
use http::failure;
use reqwest::Url;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::Duration,
};
use subtle::ConstantTimeEq;

struct Connection {
    provider: String,
    url: Option<Url>,
    protocol: Option<String>,
    key: Option<String>,
    models: Vec<String>,
}
struct Gateway {
    config: Value,
    rotation: Mutex<Value>,
    cooling: Mutex<HashMap<(String, String), i64>>,
    profiles: HashMap<String, Connection>,
    client: reqwest::Client,
    store: Store,
    token: String,
    limiter: ingress::RateLimiter,
}
fn string<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key]
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .with_context(|| format!("missing or invalid {key}"))
}
fn env_secret(name: &str) -> Result<String> {
    ensure!(
        !name.is_empty() && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'),
        "invalid secret variable name"
    );
    let key =
        std::env::var(name).with_context(|| format!("Set {name} before starting the gateway"))?;
    ensure!(
        !key.trim().is_empty() && key.trim() == key && HeaderValue::from_str(&key).is_ok(),
        "invalid header credential in {name}"
    );
    Ok(key)
}
fn checked_url(raw: &str) -> Result<Url> {
    ensure!(!raw.contains(['{', '}']), "unresolved endpoint variables");
    let url = Url::parse(raw)?;
    let host = url.host_str().context("missing endpoint host")?;
    let local = host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    ensure!(
        url.scheme() == "https" || (url.scheme() == "http" && local),
        "use HTTPS or a loopback HTTP server"
    );
    ensure!(
        url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && url.query().is_none(),
        "no credentials, parameters or fragments in upstream URLs"
    );
    Ok(url)
}

pub fn router(config: Value, store: Store) -> Result<Router> {
    build(config, store, env_secret)
}
fn build(
    mut config: Value,
    store: Store,
    secret: impl Fn(&str) -> Result<String>,
) -> Result<Router> {
    ensure!(config.is_object(), "expected JSON configuration");
    config["configuredProfilesOnly"] = json!(true);
    let keyname = config["gateway_key_env"]
        .as_str()
        .unwrap_or("KITSUNE_GATEWAY_KEY")
        .to_owned();
    let token = secret(&keyname)?;
    ensure!(token.len() >= 16, "gateway key must be at least 16 bytes");
    let mut profiles = HashMap::new();
    let mut prefixes = Vec::new();
    let rows = config["connections"]
        .as_array_mut()
        .context("connections must be an array")?;
    for row in rows {
        let id = string(row, "id")?.to_owned();
        ensure!(
            id != "noauth" && !id.starts_with("noauth:") && !profiles.contains_key(&id),
            "duplicate or reserved connection id"
        );
        let name = string(row, "provider")?;
        ensure!(
            id.len() <= 256
                && name.len() <= 256
                && !name.contains('/')
                && !name.chars().any(char::is_control)
                && !id.chars().any(char::is_control),
            "invalid profile ID or provider name"
        );
        let known = catalog().get(name);
        let provider = known.map_or(name, |p| &p.id).to_owned();
        if let Some(prefix) = row["prefix"]
            .as_str()
            .or_else(|| row["providerSpecificData"]["prefix"].as_str())
        {
            ensure!(
                !prefix.trim().is_empty()
                    && !prefix.contains('/')
                    && catalog().get(prefix).is_none_or(|p| p.id == provider),
                "invalid or reserved prefix"
            );
            prefixes.push(json!({"id":provider,"prefix":prefix}));
        }
        let url = row
            .get("url")
            .map(|_| checked_url(string(row, "url")?))
            .transpose()?;
        ensure!(!google::requires_code_assist(&provider,url.as_ref()),
            "Native mode does not implement Google Code Assist OAuth. Worker opt-in risks account suspension. Run the official client with 'kitsune-router agent antigravity' or 'kitsune-router agent gemini-cli'.");
        let protocol = row
            .get("format")
            .map(|_| string(row, "format").map(str::to_owned))
            .transpose()?;
        ensure!(
            url.is_some() == protocol.is_some(),
            "specify both url and format for fixed endpoints"
        );
        ensure!(
            known.is_some() || url.is_some(),
            "custom provider needs an explicit URL"
        );
        ensure!(
            protocol.as_deref().is_none_or(|p| matches!(
                p,
                "claude"
                    | "openai"
                    | "openai-responses"
                    | "ollama"
                    | "embedding"
                    | "stt"
                    | "compact"
                    | "tts"
                    | "image"
                    | "gemini"
                    | "video"
                    | "webSearch"
                    | "webFetch"
            )),
            "unknown format"
        );
        ensure!(
            row.get("apiKey").is_none()
                && row.get("accessToken").is_none()
                && row.get("key").is_none(),
            "use key_env, never plaintext credentials"
        );
        ensure!(
            row.get("proxyPoolId").is_none() && row.get("proxyUrl").is_none(),
            "proxy profiles require the compatibility worker"
        );
        let key = if row.get("key_env").is_some() {
            let var = string(row, "key_env")?;
            ensure!(var != keyname, "upstream key must differ from gateway key");
            let value = secret(var)?;
            ensure!(value != token, "upstream key must differ from gateway key");
            Some(value)
        } else {
            None
        };
        if url.is_none() {
            let p = known.context("missing catalog entry")?;
            ensure!(
                p.auth == "apikey" || p.id == "ollama-local",
                "this provider requires a specialized adapter in the compatibility worker"
            );
            ensure!(
                key.is_some() || p.id == "ollama-local",
                "credential required, set key_env"
            );
        }
        let models = row
            .get("models")
            .map(|v| {
                v.as_array()
                    .context("models must be an array")?
                    .iter()
                    .map(|v| v.as_str().map(str::to_owned).context("invalid model ID"))
                    .collect::<Result<Vec<_>>>()
            })
            .transpose()?
            .unwrap_or_default();
        profiles.insert(
            id,
            Connection {
                provider: provider.clone(),
                url,
                protocol,
                key,
                models,
            },
        );
        row["provider"] = json!(provider);
    }
    if !prefixes.is_empty() {
        if config["nodes"].is_null() {
            config["nodes"] = json!([])
        }
        config["nodes"]
            .as_array_mut()
            .context("nodes must be an array")?
            .extend(prefixes);
    }
    let state = Gateway {
        token,
        profiles,
        config,
        store,
        client: http::client()?,
        rotation: Mutex::new(Value::Null),
        cooling: Mutex::new(HashMap::new()),
        limiter: Default::default(),
    };
    Ok(Router::new().fallback(handle).with_state(Arc::new(state)))
}
fn authenticated(headers: &HeaderMap, expected: &str) -> bool {
    let mut credentials = headers
        .get_all(header::AUTHORIZATION)
        .iter()
        .chain(headers.get_all("x-api-key").iter())
        .chain(headers.get_all("x-goog-api-key").iter());
    let Some(value) = credentials.next().and_then(|v| v.to_str().ok()) else {
        return false;
    };
    if credentials.next().is_some() {
        return false;
    }
    let key = if headers.contains_key(header::AUTHORIZATION) {
        let Some((scheme, k)) = value.split_once(' ') else {
            return false;
        };
        if !scheme.eq_ignore_ascii_case("bearer") {
            return false;
        }
        k
    } else {
        value
    };
    bool::from(key.as_bytes().ct_eq(expected.as_bytes()))
}
async fn handle(
    State(g): State<Arc<Gateway>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    req: Request,
) -> Response {
    let mut r = handle_inner(g, peer, req).await;
    ingress::cors(r.headers_mut());
    r
}
async fn handle_inner(g: Arc<Gateway>, _peer: SocketAddr, req: Request) -> Response {
    let path = paths::canonical(req.uri().path());
    let method = req.method().as_str();
    let uri = req
        .uri()
        .path_and_query()
        .map(|p| p.as_str())
        .unwrap_or("/");
    if method == "GET" && path == "/api/health" {
        return Json(json!({"status":"ok","runtime":"rust","version":env!("CARGO_PKG_VERSION")}))
            .into_response();
    }
    if method == "GET" && path == "/api/init" {
        return "Initialized".into_response();
    }
    if method == "OPTIONS" {
        return ingress::local(uri, method, &g.config)
            .unwrap_or_else(|| failure(404, "not_found", "Unknown route"));
    }
    if !authenticated(req.headers(), &g.token) {
        return failure(401, "invalid_api_key", "Invalid gateway key");
    }
    if let Some(r) = ingress::local(uri, method, &g.config) {
        return r;
    }
    if paths::lookup(&path).is_none() {
        return failure(404, "not_found", "Unknown API path");
    }
    if method != "POST" || !paths::inference(&path) {
        return unsupported();
    }
    let headers = match g.limiter.check(&g.token) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let mut response = dispatch(g, &path, req).await;
    response.headers_mut().extend(headers);
    response
}
fn unsupported() -> Response {
    failure(
        501,
        "compatibility_required",
        "This request requires the v1 compatibility worker",
    )
}
fn bad_input() -> Response {
    failure(
        400,
        "invalid_request",
        "Expected valid JSON with a model and request payload",
    )
}
async fn payload(req: Request) -> Result<Value, Response> {
    let encoding = req
        .headers()
        .get(header::CONTENT_ENCODING)
        .map(|h| h.to_str().unwrap_or("?").to_ascii_lowercase())
        .unwrap_or_default();
    let raw = http::read(req.into_body(), 32 << 20).await?;
    let bytes = match encoding.as_str() {
        "" | "identity" => raw,
        "zstd" => tokio::task::spawn_blocking(move || {
            use std::io::Read;
            let mut d = zstd::Decoder::new(&raw[..])?;
            d.window_log_max(26)?;
            let mut out = Vec::new();
            d.take((64 << 20) + 1).read_to_end(&mut out)?;
            Ok::<_, std::io::Error>(bytes::Bytes::from(out))
        })
        .await
        .map_err(|_| bad_input())?
        .map_err(|_| bad_input())?,
        _ => return Err(failure(415, "unsupported_encoding", "Use identity or zstd")),
    };
    if bytes.len() > 64 << 20 {
        return Err(failure(
            413,
            "request_body_too_large",
            "Decoded request too large",
        ));
    }
    serde_json::from_slice(&bytes).map_err(|_| bad_input())
}
fn simple_tree(tree: &Value) -> bool {
    match tree["kind"].as_str() {
        Some("model") => true,
        Some("combo") => {
            tree["capacityAdapter"] != true
                && tree["members"]
                    .as_array()
                    .is_some_and(|a| a.iter().all(simple_tree))
        }
        _ => false,
    }
}
impl Gateway {
    fn plan(&self, model: &str, kind: &str, body: &Value, session: Option<&str>) -> Result<Value> {
        let mut input = self.config.clone();
        input["model"] = json!(model);
        input["body"] = body.clone();
        input["kind"] = json!(kind);
        input["sessionKey"] = json!(session);
        let mut state = self.rotation.lock().expect("rotation");
        input["state"] = state.clone();
        let mut plan = routing::plan(&input)?;
        if simple_tree(&plan["tree"]) {
            *state = plan["state"].take()
        }
        Ok(plan)
    }
}
struct Prepared {
    google: bool,
    request: reqwest::RequestBuilder,
    wire: String,
}
fn header(headers: &mut HeaderMap, name: &str, key: &str, scheme: &str) -> Result<()> {
    let name = HeaderName::from_bytes(name.as_bytes())?;
    ensure!(
        matches!(
            name.as_str(),
            "authorization" | "x-api-key" | "api-key" | "x-goog-api-key" | "xi-api-key"
        ),
        "adapter-specific authorization"
    );
    let mut value = match scheme {
        "bearer" => HeaderValue::from_str(&format!("Bearer {key}"))?,
        "raw" => HeaderValue::from_str(key)?,
        _ => bail!("adapter-specific authorization"),
    };
    value.set_sensitive(true);
    headers.insert(name, value);
    Ok(())
}

#[derive(Debug)]
struct ContractViolation(&'static str);
impl std::fmt::Display for ContractViolation {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for ContractViolation {}

fn validate_messages(model: &str, body: &Value) -> Result<()> {
    if !matches!(
        model,
        "claude-opus-5-6" | "claude-sonnet-5-6" | "claude-opus-5.6" | "claude-sonnet-5.6"
    ) {
        return Ok(());
    }
    let sonnet = model.contains("sonnet");
    for key in ["max_tokens", "max_output_tokens", "max_completion_tokens"] {
        if body[key].as_u64().is_some_and(|n| n > 128_000) {
            return Err(
                ContractViolation("This model accepts at most 128000 output tokens.").into(),
            );
        }
    }
    for level in [
        &body["output_config"]["effort"],
        &body["reasoning_effort"],
        &body["reasoning"]["effort"],
    ] {
        if !level.is_null()
            && !matches!(
                level.as_str(),
                Some("low" | "medium" | "high" | "xhigh" | "max")
            )
        {
            return Err(
                ContractViolation("Select a supported Claude 5.6 reasoning effort.").into(),
            );
        }
    }
    if !body["thinking"]["budget_tokens"].is_null()
        || !body["budget_tokens"].is_null()
        || !body["thinking_budget"].is_null()
        || !body["reasoning"]["max_tokens"].is_null()
        || body["reasoning"]["enabled"] == false
        || body["reasoning"] == false
    {
        return Err(ContractViolation(
            "Use adaptive thinking with effort instead of a manual token budget.",
        )
        .into());
    }
    for tool in body["tools"].as_array().into_iter().flatten() {
        let ty = tool["type"].as_str().unwrap_or_default();
        if ty.starts_with("computer_") && ty != "computer_toolset_20260801" {
            return Err(ContractViolation("Claude 5.6 requires computer_toolset_20260801.").into());
        }
        if ty.starts_with("text_editor_")
            && (ty != "text_editor_20250728" || tool["name"] != "str_replace_based_edit_tool")
        {
            return Err(ContractViolation(
                "Use text_editor_20250728 with str_replace_based_edit_tool.",
            )
            .into());
        }
        if ty == "advisor_20260301" {
            let advisor = tool["model"].as_str();
            if !(matches!(
                advisor,
                Some(
                    "claude-opus-5"
                        | "claude-opus-5-5"
                        | "claude-opus-5-6"
                        | "claude-mythos-5"
                        | "claude-mythos-5-1"
                        | "claude-mythos-5-2"
                        | "claude-fable-5"
                        | "claude-fable-5-1"
                        | "claude-fable-5-2"
                )
            ) || sonnet && advisor == Some("claude-sonnet-5-6"))
            {
                return Err(ContractViolation("Unsupported advisor model.").into());
            }
        }
    }
    for option in body["fallbacks"].as_array().into_iter().flatten() {
        let fallback = option["model"].as_str();
        let allowed = if sonnet {
            matches!(fallback, Some("claude-sonnet-5" | "claude-sonnet-5-5"))
        } else {
            matches!(
                fallback,
                Some("claude-opus-5" | "claude-opus-5-5" | "claude-opus-4-8")
            )
        };
        if !allowed {
            return Err(ContractViolation("Unsupported Claude fallback model.").into());
        }
    }
    if ["temperature", "top_k", "top_p"]
        .iter()
        .any(|k| body.get(k).is_some())
    {
        return Err(
            ContractViolation("This model does not accept temperature, top_p or top_k.").into(),
        );
    }
    if body.get("thinking").is_some() && body["thinking"]["type"] != "adaptive" {
        return Err(
            ContractViolation("Use adaptive thinking or omit thinking for this model.").into(),
        );
    }
    let choice = &body["tool_choice"];
    if !choice.is_null()
        && !matches!(
            choice.as_str().or_else(|| choice["type"].as_str()),
            Some("none" | "auto")
        )
    {
        return Err(ContractViolation("This model does not support forced tool selection.").into());
    }
    if body["messages"]
        .as_array()
        .and_then(|m| m.last())
        .is_some_and(|m| m["role"] == "assistant")
    {
        return Err(ContractViolation("Assistant prefill is unsupported for this model.").into());
    }
    Ok(())
}
fn prepare(
    client: &reqwest::Client,
    c: &Connection,
    source: &str,
    kind: &str,
    model: &str,
    body: &Value,
    incoming: &HeaderMap,
) -> Result<Prepared> {
    let p = catalog().get(&c.provider);
    let mut headers = HeaderMap::new();
    let (mut url, wire) = if let (Some(url), Some(format)) = (&c.url, &c.protocol) {
        if let Some(key) = &c.key {
            match format.as_str() {
                "claude" => header(&mut headers, "x-api-key", key, "raw")?,
                "gemini" => header(&mut headers, "x-goog-api-key", key, "raw")?,
                _ => header(&mut headers, "authorization", key, "bearer")?,
            }
        }
        (url.clone(), format.as_str())
    } else {
        let p = p.context("unknown provider")?;
        ensure!(
            p.service_kinds.iter().any(|k| k == kind),
            "provider does not offer this service"
        );
        let t = if source == "compact" && p.id == "openai" {
            p.transports.iter().find(|t| t.format == "openai-responses")
        } else if kind == "llm" {
            p.endpoint_for_request(
                source,
                model,
                false,
                body["tools"].as_array().is_some_and(|a| !a.is_empty()),
            )
        } else {
            p.media.get(kind)
        }
        .context("missing endpoint")?;
        ensure!(
            t.method == "POST"
                && t.auth_hooks.is_empty()
                && t.url_suffix.is_empty()
                && t.regions.is_empty(),
            "specialized transport"
        );
        let mut url = checked_url(t.model_urls.get(model).unwrap_or(&t.base_url))?;
        for (k, v) in &t.headers {
            let name = HeaderName::from_bytes(k.as_bytes())?;
            ensure!(
                !matches!(
                    name.as_str(),
                    "cookie" | "authorization" | "host" | "content-length" | "transfer-encoding"
                ),
                "specialized header"
            );
            headers.insert(name, HeaderValue::from_str(v)?);
        }
        if let Some(key) = &c.key {
            header(&mut headers, &t.auth_header, key, &t.auth_scheme)?
        }
        let format = match kind {
            "llm" if source == "compact" && p.id == "openai" && url.path() == "/v1/responses" => {
                url.set_path("/v1/responses/compact");
                "compact"
            }
            "llm" => t.format.as_str(),
            "stt" if url.path().ends_with("/audio/transcriptions") => "stt",
            "embedding" if url.path().ends_with("/embeddings") => "embedding",
            "tts" if url.path().ends_with("/audio/speech") => "tts",
            "image" if url.path().ends_with("/images/generations") => "image",
            _ => bail!("specialized media transport"),
        };
        (url, format)
    };
    let google = google::protected(&c.provider, wire, &url);
    if google && google::binding_override(body, incoming) {
        return Err(google::BINDING_ERROR.into());
    }
    let effort = body["reasoning_effort"]
        .as_str()
        .or_else(|| body["reasoning"]["effort"].as_str());
    let resolved = p.map_or_else(
        || model.to_string(),
        |p| p.upstream_model_with_effort(model, effort),
    );
    if wire == "claude" {
        let base = resolved
            .strip_suffix(')')
            .and_then(|s| s.rsplit_once('('))
            .map_or(resolved.as_str(), |(name, _)| name);
        validate_messages(base, body)?;
    }
    let mut outbound = body.clone();
    if source != wire {
        ensure!(
            matches!((source, wire), ("openai", "claude") | ("claude", "openai")),
            "cannot convert this format"
        );
        let bare = resolved
            .strip_suffix(')')
            .and_then(|s| s.rsplit_once('('))
            .map_or(resolved.as_str(), |(m, _)| m);
        outbound["model"] = json!(bare);
        outbound = translate::request(source, wire, &outbound)?;
    }
    let mut wire_model = resolved.as_str();
    if let Some((m, hint)) = resolved.strip_suffix(')').and_then(|s| s.rsplit_once('(')) {
        ensure!(!hint.is_empty() && !m.is_empty(), "invalid reasoning hint");
        match wire {
            "openai" => outbound["reasoning_effort"] = json!(hint),
            "openai-responses" => {
                if !outbound["reasoning"].is_null() && !outbound["reasoning"].is_object() {
                    bail!("invalid reasoning")
                };
                outbound["reasoning"]["effort"] = json!(hint)
            }
            "claude" if matches!(m, "claude-opus-5-6" | "claude-sonnet-5-6") => {
                if !outbound["output_config"].is_null() && !outbound["output_config"].is_object() {
                    bail!("invalid output configuration")
                }
                if !matches!(hint, "on" | "auto" | "thinking") {
                    outbound["output_config"]["effort"] = json!(hint)
                }
                outbound["thinking"] = json!({"type":"adaptive"});
            }
            _ => bail!("unsupported reasoning hint"),
        }
        wire_model = m;
    }
    outbound["model"] = json!(wire_model);
    if c.provider == "voyage-ai" && wire == "embedding" && c.url.is_none() {
        ensure!(
            !wire_model.is_empty() && wire_model.bytes().all(|c| c.is_ascii_graphic()),
            "invalid Voyage model"
        );
        headers.insert("x-voyage-model", HeaderValue::from_str(wire_model)?);
    }
    if wire == "claude" {
        validate_messages(wire_model, &outbound)?;
        headers
            .entry("anthropic-version")
            .or_insert(HeaderValue::from_static("2023-06-01"));
        if source == "claude" {
            for h in ["anthropic-version", "anthropic-beta"] {
                if let Some(v) = incoming.get(h) {
                    headers.insert(h, v.clone());
                }
            }
        }
    }
    if wire == "gemini" {
        ensure!(
            wire_model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                && !matches!(wire_model, "." | ".."),
            "invalid Gemini model"
        );
        let stream = outbound["stream"] == true;
        let op = if stream {
            "streamGenerateContent"
        } else {
            "generateContent"
        };
        url.path_segments_mut()
            .map_err(|_| anyhow::anyhow!("invalid URL"))?
            .pop_if_empty()
            .push(&format!("{wire_model}:{op}"));
        if stream {
            url.set_query(Some("alt=sse"))
        }
        let object = outbound.as_object_mut().context("expected object")?;
        object.remove("model");
        object.remove("stream");
    }
    headers
        .entry(header::USER_AGENT)
        .or_insert(HeaderValue::from_static(concat!(
            "kitsune-router/",
            env!("CARGO_PKG_VERSION")
        )));
    let request = client.post(url).headers(headers);
    let request = if wire == "stt" {
        request
    } else {
        request.json(&outbound)
    };
    Ok(Prepared {
        google,
        request,
        wire: wire.to_owned(),
    })
}
fn contains_usage(value: &Value) -> bool {
    match value {
        Value::Object(obj) => obj.iter().any(|(k, v)| {
            matches!(
                k.as_str(),
                "usage"
                    | "usageMetadata"
                    | "usage_metadata"
                    | "input_tokens"
                    | "output_tokens"
                    | "prompt_tokens"
                    | "completion_tokens"
                    | "choices"
                    | "output"
                    | "candidates"
            ) || contains_usage(v)
        }),
        Value::Array(a) => a.iter().any(contains_usage),
        _ => false,
    }
}
async fn rate_rejection(response: Response, google: bool) -> Result<Response, Response> {
    const MAX: usize = 64 << 10;
    let h = response.headers();
    if h.get_all("x-should-retry").iter().any(|v| {
        v.to_str().map_or(true, |s| {
            s.split(',').any(|v| v.trim().eq_ignore_ascii_case("false"))
        })
    }) {
        return Err(response);
    }
    let Some(len) = h
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok()?.parse::<usize>().ok())
    else {
        return Err(response);
    };
    if len > MAX || h.contains_key(header::CONTENT_ENCODING) {
        return Err(response);
    }
    let (parts, body) = response.into_parts();
    let raw = match tokio::time::timeout(Duration::from_secs(15), axum::body::to_bytes(body, MAX))
        .await
    {
        Ok(Ok(bytes)) if bytes.len() == len => bytes,
        _ => {
            return Err(failure(
                502,
                "incomplete_rejection",
                "Incomplete upstream response. Request was not replayed.",
            ))
        }
    };
    let message = std::str::from_utf8(&raw).unwrap_or_default().trim();
    let plain = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .is_some_and(|v| v.starts_with("text/plain"));
    let rejected = !google
        && (raw.is_empty()
            || (plain
                && matches!(
                    message.to_ascii_lowercase().as_str(),
                    "too many requests" | "rate limit exceeded" | "busy"
                )))
        || serde_json::from_slice::<Value>(&raw).is_ok_and(|v| {
            v.is_object()
                && !v["error"].is_null()
                && !contains_usage(&v)
                && (!google || google::explicit_quota(&v))
                && !routing::policy_denied(&json!({"status":429,"body":v}))
        });
    let rebuilt = Response::from_parts(parts, axum::body::Body::from(raw));
    if rejected {
        Ok(rebuilt)
    } else {
        Err(rebuilt)
    }
}

async fn dispatch(g: Arc<Gateway>, path: &str, req: Request) -> Response {
    let (source, kind) = match path {
        "/api/v1/chat/completions" => ("openai", "llm"),
        "/api/v1/messages" => ("claude", "llm"),
        "/api/v1/responses" => ("openai-responses", "llm"),
        "/api/v1/api/chat" => ("ollama", "llm"),
        "/api/v1/messages/count_tokens" => ("count", "llm"),
        "/api/v1/embeddings" => ("embedding", "embedding"),
        "/api/v1/audio/transcriptions" => ("stt", "stt"),
        "/api/v1/responses/compact" => ("compact", "llm"),
        "/api/v1/audio/speech" => ("tts", "tts"),
        "/api/v1/images/generations" => ("image", "image"),
        "/api/v1/videos/generations" => ("video", "video"),
        "/api/v1/search" => ("webSearch", "webSearch"),
        "/api/v1/web/fetch" => ("webFetch", "webFetch"),
        p if p.starts_with("/api/v1beta/models/") => ("gemini", "llm"),
        _ => return unsupported(),
    };
    let headers = req.headers().clone();
    let session = headers.get("x-session-id").and_then(|s| s.to_str().ok());
    let (mut body, audio) = if source == "stt" {
        let audio = match audio::Audio::read(req).await {
            Ok(a) => a,
            Err(e) => return e,
        };
        (json!({"model":audio.model}), Some(audio))
    } else {
        (
            match payload(req).await {
                Ok(v) if v.is_object() => v,
                Ok(_) => return bad_input(),
                Err(r) => return r,
            },
            None,
        )
    };
    if source == "count" {
        return Json(ingress::count_tokens(&body)).into_response();
    }
    if source == "gemini" {
        if google::binding_override(&body, &headers) {
            return failure(400, "unsupported_parameter", google::BINDING_ERROR.0);
        }
        let Some((model, op)) = path["/api/v1beta/models/".len()..].rsplit_once(':') else {
            return bad_input();
        };
        if !matches!(op, "generateContent" | "streamGenerateContent") {
            return unsupported();
        }
        body["model"] = if model.contains('/') {
            json!(model)
        } else {
            json!(format!("gemini/{model}"))
        };
        body["stream"] = json!(op == "streamGenerateContent");
    }
    if matches!(kind, "webSearch" | "webFetch") {
        let Ok(selector) = string(&body, "provider").or_else(|_| string(&body, "model")) else {
            return bad_input();
        };
        let field = if kind == "webSearch" { "query" } else { "url" };
        if string(&body, field).is_err() {
            return bad_input();
        }
        let selection = if selector.contains('/') {
            selector.to_owned()
        } else {
            let fallback = if kind == "webSearch" {
                "search"
            } else {
                "fetch"
            };
            let explicit = body["model"]
                .as_str()
                .filter(|m| !m.is_empty() && *m != selector);
            format!("{selector}/{}", explicit.unwrap_or(fallback))
        };
        body["model"] = json!(selection);
        body.as_object_mut().expect("validated").remove("provider");
    }
    let Ok(model) = string(&body, "model") else {
        return bad_input();
    };
    let Ok(plan) = g.plan(model, kind, &body, session) else {
        return failure(400, "invalid_route", "Invalid route, alias or combo");
    };
    if plan["terminal"] == true {
        let status = plan["httpStatus"].as_u64().unwrap_or(403) as u16;
        let mut r=failure(status,"account_eligibility","Account access or tier could not be verified. Check account permissions before retrying.");
        r.headers_mut()
            .insert("x-should-retry", HeaderValue::from_static("false"));
        return r;
    }
    if !simple_tree(&plan["tree"]) {
        return unsupported();
    }
    let Some(routes) = plan["routes"].as_array() else {
        return unsupported();
    };
    let mut last = None;
    let mut code = 503;
    let mut incompatible = false;
    let mut attempts = 0;
    for route in routes {
        if route["strictProxy"] == true || route["capacityAdapter"] == true {
            return unsupported();
        }
        let (Ok(provider), Ok(model)) = (string(route, "provider"), string(route, "model")) else {
            continue;
        };
        if source == "gemini"
            && catalog()
                .get(provider)
                .is_some_and(|p| p.is_retired(model, "tts"))
        {
            code = 410;
            continue;
        }
        if route["status"] != "ready" {
            code = route["httpStatus"].as_u64().unwrap_or(503) as u16;
            continue;
        }
        let Some(order) = route["accountOrder"].as_array() else {
            continue;
        };
        for id in order.iter().filter_map(Value::as_str) {
            let Some(c) = g.profiles.get(id) else {
                continue;
            };
            if provider != c.provider
                || (!c.models.is_empty() && !c.models.iter().any(|m| m == model))
            {
                continue;
            }
            let lock = (id.to_string(), model.to_owned());
            let now = chrono::Utc::now().timestamp_millis();
            {
                let mut cooling = g.cooling.lock().expect("cooldown");
                cooling.retain(|_, ts| *ts > now);
                if cooling.contains_key(&lock) {
                    code = 429;
                    continue;
                }
            }
            let mut out = match prepare(&g.client, c, source, kind, model, &body, &headers) {
                Ok(prepared) => prepared,
                Err(e) => {
                    if let Some(contract) = e.downcast_ref::<ContractViolation>() {
                        return failure(400, "unsupported_parameter", contract.0);
                    }
                    incompatible = true;
                    continue;
                }
            };
            if attempts >= 16 {
                break;
            }
            if let Some(audio) = &audio {
                let upstream = route["upstreamModel"].as_str().unwrap_or(model);
                let Ok(form) = audio.form(upstream) else {
                    return bad_input();
                };
                out.request = out.request.multipart(form);
            }
            attempts += 1;
            let response =
                match tokio::time::timeout(Duration::from_secs(180), out.request.send()).await {
                    Ok(Ok(r)) => r,
                    Ok(Err(_)) => {
                        return failure(
                            502,
                            "upstream_unavailable",
                            "Upstream transport failed. Request was not replayed.",
                        )
                    }
                    Err(_) => {
                        return failure(
                            504,
                            "upstream_timeout",
                            "Upstream did not respond before the deadline.",
                        )
                    }
                };
            let status = response.status();
            let retry_after = response
                .headers()
                .get(header::RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned);
            let mut response = meter::metered(
                response,
                g.store.clone(),
                provider.to_string(),
                model.to_string(),
                id.to_owned(),
            );
            // No upstream cookies or redirects can install state on the gateway origin.
            for h in [
                header::SET_COOKIE,
                header::LOCATION,
                header::WWW_AUTHENTICATE,
            ] {
                response.headers_mut().remove(h);
            }
            if matches!(status, StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED) {
                response
                    .headers_mut()
                    .insert("x-should-retry", HeaderValue::from_static("false"));
                return response;
            }
            if status == StatusCode::TOO_MANY_REQUESTS {
                // Only replay a complete, small rejection. Some providers return
                // 429 after consuming tokens, even without a success frame.
                response = match rate_rejection(response, out.google).await {
                    Ok(r) => r,
                    Err(mut r) => {
                        r.headers_mut()
                            .insert("x-should-retry", HeaderValue::from_static("false"));
                        return r;
                    }
                };
                let decision = routing::retry_decision(
                    &json!({"provider":provider,"model":model,"status":429,"retryAfter":retry_after}),
                );
                if let Ok(d) = decision {
                    if matches!(d["action"].as_str(), Some("nextAccount" | "nextModel")) {
                        if let Some(ms) = d["cooldownMs"].as_i64() {
                            let mut cooling = g.cooling.lock().expect("cooldown");
                            if cooling.len() < 8192 {
                                cooling.insert(
                                    lock,
                                    chrono::Utc::now().timestamp_millis().saturating_add(ms),
                                );
                            }
                        }
                        last = Some(response);
                        if d["action"] == "nextModel" {
                            break;
                        }
                        continue;
                    }
                }
            }
            if source == "openai" && source == out.wire && body["stream"] == true {
                return chat_stream::normalize(response);
            }
            if !status.is_success() || source == out.wire {
                return response;
            }
            if body["stream"] == true {
                return crate::sse::convert(response, &out.wire, source, model);
            }
            let (parts, body) = response.into_parts();
            let converted = async {
                let bytes = axum::body::to_bytes(body, 64 << 20).await.ok()?;
                let inbound: Value = serde_json::from_slice(&bytes).ok()?;
                translate::response(&out.wire, source, &inbound).ok()
            };
            let Ok(Some(data)) = tokio::time::timeout(Duration::from_secs(180), converted).await
            else {
                return failure(
                    502,
                    "invalid_upstream_response",
                    "Cannot convert upstream reply",
                );
            };
            let mut r = Json(data).into_response();
            *r.status_mut() = status;
            for k in ["request-id", "x-request-id", "retry-after"] {
                if let Some(v) = parts.headers.get(k) {
                    r.headers_mut().insert(k, v.clone());
                }
            }
            return r;
        }
    }
    if let Some(last) = last {
        return last;
    }
    if incompatible {
        return unsupported();
    }
    failure(
        code,
        "route_unavailable",
        "No configured connection can serve this model",
    )
}

/// Offline evidence, not an upstream availability check. Use one declared
/// model per service or a placeholder on open-ended inventories. No key lookup.
pub fn matrix() -> Result<Value> {
    let client = http::client()?;
    let headers = HeaderMap::new();
    let mut out = Vec::new();
    for provider in &catalog().providers {
        let mut candidates = Vec::new();
        let mut prepared = Vec::new();
        if provider.auth == "apikey" || provider.id == "ollama-local" {
            let c = Connection {
                provider: provider.id.clone(),
                key: if provider.id == "ollama-local" {
                    None
                } else {
                    Some("offline-dummy".to_owned())
                },
                url: None,
                protocol: None,
                models: Vec::new(),
            };
            for (kind, source) in [
                ("llm", "openai"),
                ("llm", "claude"),
                ("llm", "openai-responses"),
                ("llm", "gemini"),
                ("llm", "ollama"),
                ("llm", "compact"),
                ("image", "image"),
                ("embedding", "embedding"),
                ("stt", "stt"),
                ("tts", "tts"),
            ] {
                if !provider.service_kinds.iter().any(|k| k == kind) {
                    continue;
                }
                let model = provider
                    .models
                    .iter()
                    .find(|m| {
                        m.kind == kind
                            && !m.deprecated
                            && m.route_available
                            && (m.supported_formats.is_empty()
                                || m.supported_formats.iter().any(|f| f == source))
                    })
                    .map_or("offline-probe", |m| m.id.as_str());
                let body = json!({"model":model,"messages":[{"role":"user","content":"probe"}],"max_tokens":1});
                let Ok(output) = prepare(&client, &c, source, kind, model, &body, &headers) else {
                    continue;
                };
                if output.request.build().is_err() {
                    continue;
                }
                candidates.push(source);
                prepared.push(json!({"input":source,"transport":output.wire,"model":model}));
            }
        }
        out.push(
            json!({"provider":provider.id,"auth":provider.auth,"enabledInRegistry":true,
            "adapterRequired":candidates.is_empty(),"builtRequests":prepared}),
        );
    }
    Ok(json!(out))
}

#[cfg(test)]
mod tests;
