//! Observe provider token counts without consuming, translating or replaying the
//! client stream. Frames and retained counters are bounded independently.
use crate::{http::scrub, store::Store};
use axum::{
    body::Body,
    http::{header, HeaderMap},
    response::Response,
};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::io;

const FRAME_LIMIT: usize = 256 * 1024;
const JSON_LIMIT: usize = 2 * 1024 * 1024;
const MAX_SAFE: u64 = 9_007_199_254_740_991;

#[derive(PartialEq, Eq, Clone, Copy)]
enum Format {
    Json,
    Sse,
    Lines,
    Opaque,
}

struct Decoder {
    format: Format,
    line: Vec<u8>,
    frame: Vec<u8>,
    overflow: bool,
    cr: bool,
    first_line: bool,
    usage: Value,
    terminal: Option<&'static str>,
    awaiting_done: bool,
}

impl Decoder {
    fn new(headers: &HeaderMap) -> Self {
        let content_type = headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("application/json")
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let encoded = headers
            .get(header::CONTENT_ENCODING)
            .is_some_and(|v| v != "identity");
        let format = if encoded {
            Format::Opaque
        } else {
            match content_type.as_str() {
                "text/event-stream" => Format::Sse,
                "application/x-ndjson" | "application/ndjson" | "application/jsonl" => {
                    Format::Lines
                }
                "application/json" => Format::Json,
                s if s.ends_with("+json") => Format::Json,
                _ => Format::Opaque,
            }
        };
        Self {
            format,
            line: Vec::new(),
            frame: Vec::new(),
            overflow: false,
            cr: false,
            first_line: true,
            usage: json!({}),
            terminal: None,
            awaiting_done: false,
        }
    }

    fn feed(&mut self, bytes: &[u8]) {
        match self.format {
            Format::Opaque => return,
            Format::Json => {
                if self.frame.len().saturating_add(bytes.len()) > JSON_LIMIT {
                    self.frame.clear();
                    self.format = Format::Opaque;
                } else {
                    self.frame.extend_from_slice(bytes);
                }
                return;
            }
            _ => (),
        }
        for &byte in bytes {
            if self.cr && byte == b'\n' {
                self.cr = false;
                continue;
            }
            self.cr = byte == b'\r';
            if self.cr || byte == b'\n' {
                self.end_line();
            } else if self.line.len() < FRAME_LIMIT {
                self.line.push(byte);
            } else {
                self.overflow = true;
            }
        }
    }

    fn end_line(&mut self) {
        if std::mem::take(&mut self.first_line) && self.line.starts_with(&[0xef, 0xbb, 0xbf]) {
            self.line.drain(..3);
        }
        if self.format == Format::Lines {
            std::mem::swap(&mut self.frame, &mut self.line);
            self.dispatch();
        } else if self.line.is_empty() {
            self.dispatch();
        } else if let Some(kind) = self.line.strip_prefix(b"event:") {
            if kind.trim_ascii() == b"error" {
                self.terminal = Some("failed");
            }
        } else if let Some(data) = self.line.strip_prefix(b"data:") {
            let data = data.strip_prefix(b" ").unwrap_or(data);
            if self.frame.len() + data.len() + 1 > FRAME_LIMIT {
                self.overflow = true;
            }
            if !self.overflow {
                self.frame.extend_from_slice(data);
                self.frame.push(b'\n');
            }
        }
        self.line.clear();
    }

    fn dispatch(&mut self) {
        if !self.overflow && !self.frame.is_empty() {
            if self.format == Format::Sse && self.frame.trim_ascii() == b"[DONE]" {
                self.terminal.get_or_insert("ok");
            } else if let Ok(chunk) = serde_json::from_slice::<Value>(&self.frame) {
                if let Some(items) = chunk.as_array() {
                    for value in items {
                        self.observe(value);
                    }
                } else {
                    self.observe(&chunk);
                }
            }
        }
        self.frame.clear();
        self.overflow = false;
    }

    fn finish(&mut self) {
        if !self.line.is_empty() {
            self.end_line();
        }
        self.dispatch();
        if self.awaiting_done && self.terminal.is_none() {
            self.terminal = Some("incomplete");
        }
    }

    fn observe(&mut self, chunk: &Value) {
        if self.format == Format::Lines {
            if let Some(done) = chunk["done"].as_bool() {
                self.awaiting_done = !done;
                if done {
                    self.terminal.get_or_insert("ok");
                }
            }
        }
        if matches!(chunk["type"].as_str(), Some("response.failed" | "error"))
            || chunk["status"] == "failed"
            || chunk["error"].is_object()
            || chunk["error"].as_str().is_some_and(|s| !s.is_empty())
        {
            self.terminal = Some("failed");
        } else if (chunk["type"] == "response.incomplete" || chunk["status"] == "incomplete")
            && self.terminal.is_none()
        {
            self.terminal = Some("incomplete");
        }
        if matches!(
            chunk["type"].as_str(),
            Some("message_stop" | "response.completed")
        ) {
            self.terminal.get_or_insert("ok");
        }
        // Only copy known numeric counters. Never persist a body, tool output,
        // provider error, arbitrary usage metadata or credentials.
        let mut next = json!({});
        let gemini = [
            "/usageMetadata",
            "/usage_metadata",
            "/response/usageMetadata",
            "/response/usage_metadata",
        ]
        .iter()
        .find_map(|path| chunk.pointer(path).filter(|v| v.is_object()));
        if let Some(usage) = gemini {
            for (key, names) in [
                (
                    "prompt_tokens",
                    ["/promptTokenCount", "/prompt_token_count"],
                ),
                (
                    "completion_tokens",
                    ["/candidatesTokenCount", "/candidates_token_count"],
                ),
                (
                    "reasoning_tokens",
                    ["/thoughtsTokenCount", "/thoughts_token_count"],
                ),
                (
                    "cached_tokens",
                    ["/cachedContentTokenCount", "/cached_content_token_count"],
                ),
                ("total_tokens", ["/totalTokenCount", "/total_token_count"]),
            ] {
                counter(usage, &mut next, key, &names);
            }
            let thoughts = next["reasoning_tokens"].as_u64().unwrap_or(0);
            let mut answer = next["completion_tokens"].as_u64().unwrap_or(0);
            if answer == 0 {
                if let (Some(total), Some(prompt)) = (
                    next["total_tokens"].as_u64(),
                    next["prompt_tokens"].as_u64(),
                ) {
                    answer = total.saturating_sub(prompt + thoughts);
                }
            }
            if next.get("completion_tokens").is_some() || thoughts > 0 || answer > 0 {
                next["completion_tokens"] = (answer + thoughts).into();
            }
        } else if chunk["done"] == true
            && (chunk.get("prompt_eval_count").is_some() || chunk.get("eval_count").is_some())
        {
            for (key, path) in [
                ("prompt_tokens", "/prompt_eval_count"),
                ("completion_tokens", "/eval_count"),
                ("cached_tokens", "/prompt_eval_cached_count"),
            ] {
                counter(chunk, &mut next, key, &[path]);
            }
        } else {
            let Some(usage) = [
                "/response/usage",
                "/message/usage",
                "/usage",
                "/x_groq/usage",
            ]
            .iter()
            .find_map(|path| chunk.pointer(path).filter(|v| v.is_object())) else {
                return;
            };
            counter(
                usage,
                &mut next,
                "prompt_tokens",
                &["/prompt_tokens", "/input_tokens"],
            );
            counter(
                usage,
                &mut next,
                "completion_tokens",
                &["/completion_tokens", "/output_tokens"],
            );
            counter(
                usage,
                &mut next,
                "cached_tokens",
                &[
                    "/cached_tokens",
                    "/prompt_tokens_details/cached_tokens",
                    "/input_tokens_details/cached_tokens",
                    "/prompt_cache_hit_tokens",
                ],
            );
            counter(
                usage,
                &mut next,
                "reasoning_tokens",
                &[
                    "/reasoning_tokens",
                    "/completion_tokens_details/reasoning_tokens",
                    "/output_tokens_details/reasoning_tokens",
                ],
            );
            counter(
                usage,
                &mut next,
                "cache_creation_5m_tokens",
                &[
                    "/cache_creation_5m_tokens",
                    "/cache_creation/ephemeral_5m_input_tokens",
                    "/prompt_tokens_details/cache_creation_5m_tokens",
                ],
            );
            counter(
                usage,
                &mut next,
                "cache_creation_1h_tokens",
                &[
                    "/cache_creation_1h_tokens",
                    "/cache_creation/ephemeral_1h_input_tokens",
                    "/prompt_tokens_details/cache_creation_1h_tokens",
                ],
            );
            for key in [
                "total_tokens",
                "cache_read_input_tokens",
                "cache_creation_input_tokens",
                "cache_creation_tokens",
            ] {
                counter(usage, &mut next, key, &[&format!("/{key}")]);
            }
            if !next["cache_creation_tokens"].is_number() {
                counter(
                    usage,
                    &mut next,
                    "cache_creation_tokens",
                    &["/prompt_tokens_details/cache_creation_tokens"],
                );
            }
            for (key, nested) in [
                ("cache_write_tokens", "cache_write_tokens"),
                (
                    "cache_write_30m_tokens",
                    "cache_write_tokens_details/ttl_30m_tokens",
                ),
                (
                    "cache_write_12h_tokens",
                    "cache_write_tokens_details/ttl_12h_tokens",
                ),
            ] {
                let paths = [
                    format!("/{key}"),
                    format!("/input_tokens_details/{nested}"),
                    format!("/prompt_tokens_details/{nested}"),
                ];
                let mut previous = None;
                for raw in paths.iter().filter_map(|p| usage.pointer(p)) {
                    if let Some(n) = raw.as_u64().filter(|n| *n <= MAX_SAFE) {
                        if previous.is_some_and(|old| old != n) {
                            next["cache_write_invalid"] = true.into();
                        } else {
                            previous = Some(n);
                            next[key] = n.into();
                        }
                    } else {
                        next["cache_write_invalid"] = true.into();
                    }
                }
            }
            for flag in ["cache_write_invalid", "usage_invalid", "estimated"] {
                if usage[flag] == true {
                    next[flag] = true.into();
                }
            }
            if usage.get("cache_creation").is_some()
                && next.get("cache_creation_input_tokens").is_none()
            {
                next["cache_creation_input_tokens"] =
                    (next["cache_creation_5m_tokens"].as_u64().unwrap_or(0)
                        + next["cache_creation_1h_tokens"].as_u64().unwrap_or(0))
                    .into();
            }
        }
        // Full reports supersede earlier snapshots. Anthropic's message_delta
        // usually supplies only cumulative output, retaining the input/cache
        // counters from message_start. Never sum cumulative snapshots.
        if next.get("prompt_tokens").is_some()
            && next.get("completion_tokens").is_some()
            && chunk["type"] != "message_delta"
        {
            self.usage = json!({});
        }
        if let Value::Object(fields) = next {
            for (key, value) in fields {
                self.usage[key] = value;
            }
        }
        if let Some(tier) = chunk["service_tier"]
            .as_str()
            .or_else(|| chunk["response"]["service_tier"].as_str())
            .filter(|s| {
                matches!(
                    *s,
                    "default"
                        | "auto"
                        | "standard"
                        | "priority"
                        | "flex"
                        | "scale"
                        | "fast"
                        | "ultrafast"
                )
            })
        {
            self.usage["actualServiceTier"] = tier.into();
        }
    }
}

fn counter(raw: &Value, out: &mut Value, key: &str, paths: &[&str]) {
    if let Some(value) = paths
        .iter()
        .find_map(|p| raw.pointer(p).filter(|v| !v.is_null()))
    {
        if let Some(n) = value.as_u64().filter(|n| *n <= MAX_SAFE) {
            out[key] = n.into();
        } else {
            out["usage_invalid"] = true.into();
        }
    }
}

struct Attempt {
    store: Option<Store>,
    event: Value,
    decoder: Decoder,
}

impl Attempt {
    fn record(&mut self, status: &str) -> Value {
        self.event["status"] = status.into();
        self.event["tokens"] = self.decoder.usage.take();
        self.event.take()
    }

    async fn finish(&mut self, status: &str) -> io::Result<()> {
        let Some(store) = self.store.take() else {
            return Ok(());
        };
        self.decoder.finish();
        let event = self.record(if status == "ok" {
            self.decoder.terminal.unwrap_or(status)
        } else {
            status
        });
        match tokio::task::spawn_blocking(move || store.record_usage(&event)).await {
            Ok(Ok(_)) => Ok(()),
            _ => Err(io::Error::other("usage_acceptance_failed")),
        }
    }
}

impl Drop for Attempt {
    fn drop(&mut self) {
        let Some(store) = self.store.take() else {
            return;
        };
        // A disconnected client cannot receive an error. Retain observed
        // complete frames only, on a blocking worker, without waiting for HTTP.
        let event = self.record(self.decoder.terminal.unwrap_or("cancelled"));
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn_blocking(move || {
                if store.record_usage(&event).is_err() {
                    eprintln!("cancelled request usage acceptance failed");
                }
            });
        }
    }
}

pub fn metered(
    mut r: reqwest::Response,
    store: Store,
    provider: String,
    model: String,
    connection_id: String,
) -> Response {
    let status = r.status();
    let mut headers = std::mem::take(r.headers_mut());
    let mut attempt = Attempt {
        store: Some(store),
        event: json!({"eventId":uuid::Uuid::new_v4().to_string(),"provider":provider,
            "model":model,"connectionId":connection_id}),
        decoder: Decoder::new(&headers),
    };
    // A failed attempt may be dropped before anyone polls its body, e.g.
    // when the caller advances to another eligible account after a 429.
    if !status.is_success() {
        attempt.decoder.terminal = Some("failed");
    }
    scrub(&mut headers);
    let mut remaining = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|h| h.to_str().ok()?.parse::<u64>().ok());
    let outcome = if status.is_success() { "ok" } else { "failed" };
    let mut source = r.bytes_stream();
    let body = async_stream::stream! {
        while let Some(item)=source.next().await {
            let Ok(chunk)=item else{
                let saved=attempt.finish("error").await;
                yield Err(saved.err().unwrap_or_else(||io::Error::other("upstream stream failed")));
                return;
            };
            attempt.decoder.feed(&chunk);
            // A length-aware HTTP consumer may never poll for EOF. Accept the
            // record before forwarding the last declared chunk in that case.
            if let Some(bytes)=remaining.as_mut(){
                *bytes=bytes.saturating_sub(chunk.len() as u64);
                if *bytes==0{
                    if let Err(e)=attempt.finish(outcome).await {yield Err(e);return;}
                }
            }
            yield Ok(chunk);
        }
        if let Err(e)=attempt.finish(outcome).await{yield Err(e);}
    };
    let mut response = Response::new(Body::from_stream(body));
    *response.status_mut() = status;
    *response.headers_mut() = headers;
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_limit_recovers_on_next_event_and_skips_encoded_or_large_json() {
        let mut headers = HeaderMap::new();
        headers.insert(header::CONTENT_TYPE, "text/event-stream".parse().unwrap());
        let mut decoder = Decoder::new(&headers);
        decoder.feed(b"\xef\xbb\xbfdata: {\"usage\":{\"input_tokens\":7}}\n\n");
        assert_eq!(decoder.usage["prompt_tokens"], 7);
        decoder.feed(b"data: ");
        decoder.feed(&vec![b'x'; FRAME_LIMIT + 100]);
        decoder.feed(b"\n\ndata: {\"usage\":{\"input_tokens\":1,\"output_tokens\":2}}\n\n");
        decoder.finish();
        assert_eq!(decoder.usage["prompt_tokens"], 1);
        assert_eq!(decoder.usage["completion_tokens"], 2);
        headers.insert(header::CONTENT_TYPE, "application/json".parse().unwrap());
        let mut decoder = Decoder::new(&headers);
        decoder.feed(&vec![b'x'; JSON_LIMIT + 1]);
        decoder.feed(b"{\"usage\":{\"input_tokens\":1,\"output_tokens\":2}}");
        decoder.finish();
        assert_eq!(decoder.usage, json!({}));
        headers.insert(header::CONTENT_ENCODING, "gzip".parse().unwrap());
        let mut decoder = Decoder::new(&headers);
        decoder.feed(b"{\"usage\":{\"input_tokens\":1,\"output_tokens\":2}}");
        decoder.finish();
        assert_eq!(decoder.usage, json!({}));
    }
}
