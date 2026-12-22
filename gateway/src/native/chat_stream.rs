//! Repair two known Chat SSE defects without reserializing upstream JSON.
//! The upstream meter owns accounting. Dropping this stream drops it directly.
use axum::{body::Body, http::header, response::Response};
use bytes::Bytes;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;

const MAX_FRAME: usize = 256 << 10;
const MAX_TOOLS: usize = 128;

#[derive(Deserialize)]
struct Chunk<'a> {
    #[serde(borrow)]
    choices: Vec<Choice<'a>>,
    error: Option<Value>,
    object: Option<&'a str>,
}

#[derive(Deserialize)]
struct Choice<'a> {
    #[serde(default)]
    index: u64,
    #[serde(default)]
    delta: Value,
    finish_reason: Option<&'a str>,
}

#[derive(Default)]
struct Repair {
    // Only record whether the caller has received both parts of the identity.
    tools: HashMap<(u64, u64), (bool, bool)>,
    done: bool,
    opaque: bool,
}

impl Repair {
    fn event(&mut self, mut frame: Vec<u8>, eof: bool) -> Vec<u8> {
        let mut data = None;
        let mut offset = 0;
        for raw in frame.split_inclusive(|b| matches!(b, b'\r' | b'\n')) {
            let line = raw.trim_ascii_end();
            if let Some(value) = line.strip_prefix(b"data:") {
                // Multi-line events require reassembly and are passed through.
                if data.replace((offset, value.trim_ascii())).is_some() {
                    return frame;
                }
            } else if line == b"data"
                || line
                    .strip_prefix(b"event:")
                    .is_some_and(|name| !matches!(name.trim_ascii(), b"" | b"message"))
            {
                return frame;
            }
            offset += raw.len();
        }
        let Some((start, data)) = data else {
            return frame;
        };
        if data == b"[DONE]" {
            if self.done {
                // Keep comments, id, retry and all other fields on repeated sentinels.
                let mut end = start;
                while end < frame.len() && !matches!(frame[end], b'\r' | b'\n') {
                    end += 1;
                }
                if end < frame.len() {
                    end += if frame[end..].starts_with(b"\r\n") {
                        2
                    } else {
                        1
                    };
                }
                frame.drain(start..end);
                if frame.trim_ascii().is_empty() {
                    frame.clear();
                }
            } else if eof {
                if !frame.ends_with(b"\n") && !frame.ends_with(b"\r") {
                    frame.push(b'\n');
                }
                if frame.ends_with(b"\r\n") {
                    frame.extend_from_slice(b"\r\n");
                } else {
                    frame.push(if frame.ends_with(b"\r") { b'\r' } else { b'\n' });
                }
            }
            self.done = true;
            return frame;
        }
        if self.done || eof {
            return frame;
        }
        let Ok(chunk) = serde_json::from_slice::<Chunk>(data) else {
            return frame;
        };
        if chunk.error.is_some() || chunk.object.is_some_and(|s| s != "chat.completion.chunk") {
            return frame;
        }
        let mut positions = Vec::new();
        for choice in chunk.choices {
            if let Some(calls) = choice.delta.get("tool_calls").and_then(Value::as_array) {
                for call in calls {
                    let index = match call.get("index") {
                        None if calls.len() == 1 => 0,
                        Some(v) if v.is_u64() => v.as_u64().unwrap(),
                        _ => {
                            self.opaque = true;
                            return frame;
                        }
                    };
                    let tool = self.tools.entry((choice.index, index)).or_default();
                    tool.0 |= call["id"].as_str().is_some_and(|s| !s.is_empty());
                    tool.1 |= call["function"]["name"]
                        .as_str()
                        .or_else(|| call["custom"]["name"].as_str())
                        .is_some_and(|s| !s.is_empty());
                    if self.tools.len() > MAX_TOOLS {
                        self.opaque = true;
                        return frame;
                    }
                }
            }
            if let Some(reason) = choice.finish_reason {
                let mut complete = false;
                for ((idx, _), &(id, name)) in &self.tools {
                    if *idx == choice.index {
                        complete = id && name;
                        if !complete {
                            break;
                        }
                    }
                }
                if complete && reason == "stop" {
                    // Serde borrows the unescaped string from the frame itself.
                    positions.push(reason.as_ptr() as usize - frame.as_ptr() as usize);
                }
                self.tools.retain(|(idx, _), _| *idx != choice.index);
            }
        }
        if positions.is_empty() {
            return frame;
        }
        let mut output = Vec::with_capacity(frame.len() + positions.len() * 6);
        let mut start = 0;
        for pos in positions {
            output.extend_from_slice(&frame[start..pos]);
            output.extend_from_slice(b"tool_calls");
            start = pos + b"stop".len();
        }
        output.extend_from_slice(&frame[start..]);
        output
    }
}

pub(super) fn normalize(response: Response) -> Response {
    let headers = response.headers();
    if !response.status().is_success()
        || !headers
            .get(header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .is_some_and(|s| {
                s.split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .eq_ignore_ascii_case("text/event-stream")
            })
        || headers.contains_key(header::CONTENT_ENCODING)
    {
        return response;
    }
    let (mut parts, body) = response.into_parts();
    for key in [
        "content-length",
        "etag",
        "digest",
        "content-md5",
        "content-digest",
        "repr-digest",
    ] {
        parts.headers.remove(key);
    }
    let mut upstream = body.into_data_stream();
    let stream = async_stream::stream! {
        let mut repair = Repair::default();
        let mut frame = Vec::new();
        let mut line_empty = true;
        let mut cr = false;
        let mut discarded = false;
        while let Some(item) = upstream.next().await {
            let chunk = match item {
                Ok(chunk) => chunk,
                Err(e) => {
                    if !frame.is_empty() { yield Ok(Bytes::from(frame)); }
                    yield Err(e);
                    return;
                }
            };
            for (i, &b) in chunk.iter().enumerate() {
                if repair.opaque || frame.len() >= MAX_FRAME {
                    // If a frame exceeds the bound, stop interpreting the stream.
                    repair.opaque = true;
                    if !frame.is_empty() { yield Ok(Bytes::from(std::mem::take(&mut frame))); }
                    yield Ok(chunk.slice(i..));
                    break;
                }
                if std::mem::replace(&mut cr, b == b'\r') && b == b'\n' {
                    if !frame.is_empty() { frame.push(b); }
                    else if !discarded { yield Ok(Bytes::from_static(b"\n")); }
                    continue;
                }
                frame.push(b);
                if matches!(b, b'\r' | b'\n') {
                    if line_empty {
                        let out = repair.event(std::mem::take(&mut frame), false);
                        discarded = out.is_empty();
                        if !discarded { yield Ok(Bytes::from(out)); }
                    }
                    line_empty = true;
                } else {
                    line_empty = false;
                }
            }
        }
        if !frame.is_empty() {
            let out = repair.event(frame, true);
            if !out.is_empty() { yield Ok(Bytes::from(out)); }
        }
    };
    Response::from_parts(parts, Body::from_stream(stream))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use std::io;

    fn response(body: Body) -> Response {
        Response::builder()
            .header(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")
            .body(body)
            .unwrap()
    }

    async fn fragmented(raw: &str) -> String {
        let parts = raw
            .as_bytes()
            .to_vec()
            .into_iter()
            .map(|b| Ok::<_, io::Error>(Bytes::from(vec![b])));
        let body = Body::from_stream(futures_util::stream::iter(parts));
        let data = to_bytes(normalize(response(body)).into_body(), 2 * MAX_FRAME)
            .await
            .unwrap();
        String::from_utf8(data.to_vec()).unwrap()
    }

    const TOOL: &str = "data: {\"choices\":[{\"index\":1,\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"abc\",\"function\":{\"name\":\"go\"}}]}}]}\n\n";
    const STOP: &str = "data: {\"choices\":[{\"index\":1,\"finish_reason\":\"stop\"}]}\n\n";

    #[tokio::test]
    async fn repairs_only_correct_choice_preserving_bytes_and_metadata() {
        let finish = concat!(
            ": 🦊\r\nid: 71\r\nevent: message\r\nretry: 50\r\nx-other: yes\r\n",
            "data:  {\"choices\":[{\"index\":0,\"finish_reason\":\"stop\"},",
            "{\"index\":1,\"delta\":{\"content\":\"stop\"},\"finish_reason\" : \"stop\"}],",
            "\"usage\":{\"other\":1.00},\"more\":{\"finish_reason\":\"stop\"}}   \r\n\r\n"
        );
        let raw = format!("{TOOL}{finish}data:[DONE]\r\n\r\n");
        assert_eq!(
            fragmented(&raw).await,
            raw.replace(" : \"stop\"", " : \"tool_calls\"")
        );
    }

    #[tokio::test]
    async fn split_identity_and_incomplete_parallel_calls() {
        let id = "data: {\"choices\":[{\"index\":1,\"delta\":{\"tool_calls\":[{\"index\":1,\"id\":\"def\"}]}}]}\r\r";
        let name = "data: {\"choices\":[{\"index\":1,\"delta\":{\"tool_calls\":[{\"index\":1,\"custom\":{\"name\":\"read\"}}]}}]}\r\r";
        let raw = format!("{TOOL}{id}{STOP}");
        assert_eq!(fragmented(&raw).await, raw);
        let raw = format!("{TOOL}{id}{name}{STOP}");
        assert_eq!(
            fragmented(&raw).await,
            raw.replace("\"stop\"", "\"tool_calls\"")
        );
    }

    #[tokio::test]
    async fn leaves_errors_truncation_and_unrecognized_events_alone() {
        for suffix in [
            "event: error\n".to_owned() + STOP,
            STOP.replace("\"stop\"", "\"length\""),
            STOP.replace("\"stop\"", "\"content_filter\""),
            STOP.replace("{\"choices\"", "{\"error\":{},\"choices\""),
            STOP.replace(",\"finish", ",\ndata: \"finish"),
            STOP.trim_end().into(),
            "data: {broken\n\n".into(),
        ] {
            let raw = format!("{TOOL}{suffix}");
            assert_eq!(fragmented(&raw).await, raw);
        }
        assert_eq!(fragmented(STOP).await, STOP);
    }

    #[tokio::test]
    async fn normalizes_only_existing_done_and_keeps_trailing_metadata() {
        assert_eq!(fragmented("data: [DONE]").await, "data: [DONE]\n\n");
        assert_eq!(fragmented("data: [DONE]\r\n").await, "data: [DONE]\r\n\r\n");
        let first = "data: [DONE]\r\n\r\n";
        let raw = format!("{first}{first}id: 5\ndata:[DONE]\n: keep\n\ndata: [DONE]");
        assert_eq!(fragmented(&raw).await, format!("{first}id: 5\n: keep\n\n"));
    }

    #[tokio::test]
    async fn oversized_or_non_success_responses_pass_through() {
        let raw = format!(":{}\n\n{TOOL}{STOP}", "x".repeat(MAX_FRAME));
        let data = to_bytes(
            normalize(response(Body::from(raw.clone()))).into_body(),
            2 * MAX_FRAME,
        )
        .await
        .unwrap();
        assert_eq!(data, raw);
        let mut err = response(Body::from("data: [DONE]"));
        *err.status_mut() = axum::http::StatusCode::BAD_REQUEST;
        for original in [err, Response::new(Body::from("data: [DONE]"))] {
            assert_eq!(
                to_bytes(normalize(original).into_body(), 128)
                    .await
                    .unwrap(),
                "data: [DONE]"
            );
        }
    }

    #[tokio::test]
    async fn cancelling_the_body_drops_upstream_without_polling_to_eof() {
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        let stream = async_stream::stream! {
            let _guard = tx;
            yield Ok::<_,io::Error>(Bytes::from_static(TOOL.as_bytes()));
            std::future::pending::<()>().await;
        };
        let mut body = normalize(response(Body::from_stream(stream)))
            .into_body()
            .into_data_stream();
        assert_eq!(body.next().await.unwrap().unwrap(), TOOL);
        drop(body);
        assert!(rx.await.is_err());
    }

    #[tokio::test]
    async fn forwards_before_eof_and_propagates_stream_errors() {
        let stream = async_stream::stream! {
            yield Ok(Bytes::from_static(TOOL.as_bytes()));
            yield Ok(Bytes::from_static(b"data: [DONE]"));
            yield Err(io::Error::other("interrupted"));
        };
        let mut body = normalize(response(Body::from_stream(stream)))
            .into_body()
            .into_data_stream();
        assert_eq!(body.next().await.unwrap().unwrap(), TOOL);
        assert_eq!(body.next().await.unwrap().unwrap(), "data: [DONE]");
        assert!(body.next().await.unwrap().is_err());
    }
}
