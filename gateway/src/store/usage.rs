//! Accept a usage event durably. v1 can project the same outbox row later.
//! Accepting an event never repeats the upstream request.
use super::Store;
use anyhow::{ensure, Context, Result};
use chrono::{DateTime, Local, SecondsFormat, Utc};
use rusqlite::params;
use serde_json::{json, Value};

const MAX_EVENTS: i64 = 100_000;
const MAX_OUTBOX_BYTES: i64 = 128 * 1024 * 1024;
const JS_SAFE_MAX: u64 = 9_007_199_254_740_991;

fn required<'a>(event: &'a Value, field: &str, limit: usize) -> Result<&'a str> {
    let s = event[field].as_str().context("missing usage identity")?;
    ensure!(
        !s.trim().is_empty() && s.len() <= limit && !s.chars().any(char::is_control),
        "invalid usage identity"
    );
    Ok(s)
}

fn count(input: &Value, paths: &[&str]) -> Result<Option<u64>> {
    for path in paths {
        if let Some(v) = input.pointer(path) {
            if v.is_null() {
                continue;
            }
            let value = v
                .as_u64()
                .filter(|n| *n <= JS_SAFE_MAX)
                .context("invalid token counter")?;
            return Ok(Some(value));
        }
    }
    Ok(None)
}

// The caller may supply a canonical usage event or the common raw layouts.
// Never copy opaque request, credential, header, token or response objects.
fn tokens(raw: &Value) -> Result<Value> {
    ensure!(raw.is_object(), "usage tokens must be an object");
    let mut t = json!({});
    let input = count(
        raw,
        &["/prompt_tokens", "/input_tokens", "/promptTokenCount"],
    )?;
    let output = count(
        raw,
        &[
            "/completion_tokens",
            "/output_tokens",
            "/candidatesTokenCount",
        ],
    )?;
    let cached = count(
        raw,
        &[
            "/cached_tokens",
            "/cache_read_input_tokens",
            "/prompt_tokens_details/cached_tokens",
            "/input_tokens_details/cached_tokens",
            "/prompt_cache_hit_tokens",
            "/cachedContentTokenCount",
        ],
    )?
    .unwrap_or(0);
    let five = count(
        raw,
        &[
            "/cache_creation_5m_tokens",
            "/cache_creation/ephemeral_5m_input_tokens",
        ],
    )?;
    let hour = count(
        raw,
        &[
            "/cache_creation_1h_tokens",
            "/cache_creation/ephemeral_1h_input_tokens",
        ],
    )?;
    let created = count(
        raw,
        &[
            "/cache_creation_input_tokens",
            "/cache_creation_tokens",
            "/prompt_tokens_details/cache_creation_tokens",
        ],
    )?
    .unwrap_or(five.unwrap_or(0) + hour.unwrap_or(0));
    let has_split =
        raw.get("cache_write_30m_tokens").is_some() || raw.get("cache_write_12h_tokens").is_some();
    let extra = if raw.get("cached_tokens").is_none()
        && !has_split
        && raw.get("cache_write_tokens").is_none()
        && [
            "cache_read_input_tokens",
            "cache_creation_input_tokens",
            "cache_creation",
        ]
        .iter()
        .any(|k| raw.get(k).is_some())
    {
        cached + created
    } else {
        0
    };
    let prompt = input.map(|v| v + extra);
    if let Some(n) = prompt {
        t["prompt_tokens"] = n.into();
    }
    if let Some(n) = output {
        t["completion_tokens"] = n.into();
    }
    t["cached_tokens"] = cached.into();
    t["cache_creation_input_tokens"] = created.into();
    if let Some(n) = five {
        t["cache_creation_5m_tokens"] = n.into();
    }
    if let Some(n) = hour {
        t["cache_creation_1h_tokens"] = n.into();
    }
    if let Some(reasoning) = count(
        raw,
        &[
            "/reasoning_tokens",
            "/completion_tokens_details/reasoning_tokens",
            "/output_tokens_details/reasoning_tokens",
            "/thoughtsTokenCount",
        ],
    )? {
        t["reasoning_tokens"] = reasoning.into();
        if output.is_some_and(|n| reasoning > n) {
            t["usage_invalid"] = true.into();
        }
    }
    if let (Some(i), Some(o)) = (prompt, output) {
        ensure!(
            i + o <= JS_SAFE_MAX,
            "token total exceeds numeric precision"
        );
        t["total_tokens"] = (i + o).into();
    } else {
        if let Some(n) = count(raw, &["/total_tokens", "/totalTokenCount"])? {
            t["total_tokens"] = n.into();
        }
        let missing = input.is_none() && output.is_none();
        t[if missing {
            "token_counts_missing"
        } else {
            "token_counts_partial"
        }] = true.into();
    }
    for k in [
        "cache_write_tokens",
        "cache_write_30m_tokens",
        "cache_write_12h_tokens",
    ] {
        if let Some(v) = count(raw, &[&format!("/{k}")])? {
            t[k] = v.into();
        }
    }
    let parts = t["cache_write_30m_tokens"].as_u64().unwrap_or(0)
        + t["cache_write_12h_tokens"].as_u64().unwrap_or(0);
    let writes = t["cache_write_tokens"].as_u64().unwrap_or(parts);
    if has_split {
        if writes != parts || writes > JS_SAFE_MAX {
            t["cache_write_invalid"] = true.into();
        } else {
            t["cache_write_tokens"] = writes.into();
        }
    }
    if t["cache_write_invalid"] == true
        || created < five.unwrap_or(0) + hour.unwrap_or(0)
        || prompt.is_some_and(|p| p < cached + created + writes)
    {
        t["usage_invalid"] = true.into();
    }
    for k in [
        "usage_invalid",
        "estimated",
        "token_counts_missing",
        "token_counts_partial",
        "cache_write_invalid",
    ] {
        if raw[k] == true {
            t[k] = true.into();
        }
    }
    for k in [
        "requestedServiceTier",
        "actualServiceTier",
        "serviceTierCostStatus",
    ] {
        if let Some(s) = raw[k].as_str().filter(|s| s.len() < 64) {
            t[k] = s.into();
        }
    }
    Ok(t)
}

fn amount(v: &Value) -> Option<f64> {
    v.as_f64().filter(|n| n.is_finite() && *n >= 0.0)
}

fn snapshot(event: &Value) -> Result<Value> {
    let id = required(event, "eventId", 200)?;
    let provider = required(event, "provider", 256)?;
    let model = required(event, "model", 1024)?;
    let instant = match event.get("timestamp") {
        None => Utc::now(),
        Some(v) => DateTime::parse_from_rfc3339(v.as_str().context("invalid usage timestamp")?)?
            .with_timezone(&Utc),
    };
    let timestamp = instant.to_rfc3339_opts(SecondsFormat::Millis, true);
    let source = event["timestamp"].as_str().filter(|s| *s != timestamp);
    let day = instant.with_timezone(&Local).format("%Y-%m-%d").to_string();
    let tokens = tokens(&event["tokens"])?;
    let mut latency = json!({});
    for k in ["ttft", "total"] {
        if let Some(n) = amount(&event["latency"][k]) {
            latency[k] = json!(n);
        }
    }
    // Cost is supplied by the accounting layer only. In the absence of a
    // verified quote, never infer prices from model names or free credits.
    let reliable = ![
        "token_counts_partial",
        "token_counts_missing",
        "usage_invalid",
        "cache_write_invalid",
    ]
    .iter()
    .any(|k| tokens[k] == true);
    let cost = |k: &str| amount(&event[k]).filter(|_| reliable);
    let mut breakdown = json!({});
    for k in [
        "inputCost",
        "cachedCost",
        "cacheCreationCost",
        "outputCost",
        "reasoningCost",
        "totalCost",
    ] {
        let value = amount(&event["quote"]["breakdown"][k])
            .filter(|_| reliable)
            .or_else(|| cost(if k == "totalCost" { "cost" } else { k }));
        breakdown[k] = json!(value);
    }
    let mut result = json!({
        "eventId":id, "timestamp":timestamp, "dateKey":day,
        "provider":provider, "model":model, "connectionId":event["connectionId"].as_str(),
        "apiKey":null, "endpoint":event["endpoint"].as_str().and_then(|s|s.split(['?','#']).next()),
        "status":event["status"].as_str().unwrap_or("ok"),"tokens":tokens,"canonicalTokens":tokens,
        "latency":latency, "cost":breakdown["totalCost"],"inputCost":cost("inputCost"),
        "cachedCost":cost("cachedCost"),"outputCost":cost("outputCost"),
        "quote":{"provider":provider,"model":model,"timestamp":source.unwrap_or(&timestamp),
            "pricing":null,"breakdown":breakdown}
    });
    if let Some(source) = source {
        result["sourceTimestamp"] = source.into();
    }
    Ok(result)
}

impl Store {
    /// Returns true on first durable acceptance and false on a duplicate.
    /// Every upstream attempt must have a stable eventId across admission retries.
    pub fn enqueue_usage(&self, event: &Value) -> Result<bool> {
        ensure!(
            serde_json::to_vec(event)?.len() <= 128 * 1024,
            "USAGE_EVENT_TOO_LARGE"
        );
        let mut payload = snapshot(event)?;
        self.write(|db| {
            if let Some(store) = super::projection::origin(db)? {
                payload["rustStore"] = store.into();
            }
            let id = payload["eventId"]
                .as_str()
                .context("missing usage event ID")?;
            let encoded = serde_json::to_string(&payload)?;
            ensure!(encoded.len() <= 256 * 1024, "USAGE_EVENT_TOO_LARGE");
            let duplicate: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM usageHistory WHERE eventId=?1
                 UNION ALL SELECT 1 FROM usageOutbox WHERE eventId=?1)",
                [id],
                |r| r.get(0),
            )?;
            if duplicate {
                return Ok(false);
            }
            let (depth, bytes): (i64, i64) = db.query_row(
                "SELECT (SELECT CAST(value AS INTEGER) FROM _meta WHERE key='usageOutboxDepth'),
                        (SELECT CAST(value AS INTEGER) FROM _meta WHERE key='usageOutboxBytes')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let size = encoded.len() as i64;
            ensure!(
                (0..MAX_EVENTS).contains(&depth) && (0..=MAX_OUTBOX_BYTES - size).contains(&bytes),
                "USAGE_OUTBOX_FULL"
            );
            db.execute(
                "INSERT INTO usageOutbox(eventId,payload,bytes,acceptedAt) VALUES(?1,?2,?3,?4)",
                params![id, encoded, size, Utc::now().timestamp_millis()],
            )?;
            Ok(true)
        })
    }
}
