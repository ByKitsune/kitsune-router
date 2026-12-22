//! Streaming Chat Completions ↔ Messages. One input frame in flight. Holding
//! the last event until EOF lets the upstream meter commit before success.
//! Dropping the client response drops the upstream body without a worker task.
use crate::{
    http::{failure, scrub},
    translate::usage,
};
use anyhow::{bail, ensure, Context, Result};
use axum::{
    body::Body,
    http::{header, HeaderValue},
    response::Response,
};
use bytes::Bytes;
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::{collections::HashMap, convert::Infallible, fmt::Write};
use uuid::Uuid;

const MAX_FRAME: usize = 256 * 1024;
const MAX_PENDING: usize = MAX_FRAME;
const MAX_ID: usize = 1024;
const MAX_TOOLS: usize = 128;
const MAX_OUTPUT: usize = 2 * 1024 * 1024;
const MAX_BLOCKS: u64 = 8192;

#[derive(Default)]
struct Parser {
    first: bool,
    cr: bool,
    line: Vec<u8>,
    frame: Frame,
    size: usize,
}
#[derive(Default)]
struct Frame {
    event: Vec<u8>,
    data: Vec<u8>,
}

impl Parser {
    // Delimit on bytes so a multi-byte scalar may straddle transport chunks.
    fn feed(&mut self, b: u8) -> Result<Option<Frame>> {
        let cr = std::mem::replace(&mut self.cr, b == b'\r');
        if cr && b == b'\n' {
            return Ok(None);
        }
        if !matches!(b, b'\r' | b'\n') {
            self.size += 1;
            ensure!(self.size <= MAX_FRAME, "SSE frame too large");
            self.line.push(b);
            return Ok(None);
        }
        let mut line = self.line.as_slice();
        if !self.first {
            self.first = true;
            line = line.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(line);
        }
        if line.is_empty() {
            self.line.clear();
            self.size = 0;
            let frame = std::mem::take(&mut self.frame);
            return Ok((!frame.data.is_empty() || frame.event == b"error").then_some(frame));
        }
        self.size += 1;
        ensure!(self.size <= MAX_FRAME, "SSE frame too large");
        if let Some(data) = line
            .strip_prefix(b"data:")
            .or_else(|| (line == b"data").then_some(&[]))
        {
            if !self.frame.data.is_empty() {
                self.frame.data.push(b'\n');
            }
            self.frame
                .data
                .extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
        } else if let Some(event) = line.strip_prefix(b"event:") {
            self.frame.event = event.strip_prefix(b" ").unwrap_or(event).to_owned();
        }
        self.line.clear();
        Ok(None)
    }
}

#[derive(Default)]
struct Output(String);
impl Output {
    fn push(&mut self, value: Value) -> Result<()> {
        if let Some(name) = value["type"].as_str() {
            // Only translator-authored event names, never upstream data.
            ensure!(
                name.bytes().all(|c| c.is_ascii_lowercase() || c == b'_'),
                "invalid event name"
            );
            writeln!(&mut self.0, "event: {name}")?;
        }
        writeln!(&mut self.0, "data: {value}\n")?;
        ensure!(self.0.len() <= MAX_OUTPUT, "translated frame too large");
        Ok(())
    }
    fn bytes(self) -> Bytes {
        Bytes::from(self.0)
    }
}

fn merge_usage(dst: &mut Value, raw: &Value) -> Result<()> {
    if raw.is_null() {
        return Ok(());
    }
    let fields = raw.as_object().context("invalid usage")?;
    // Keep known fields only, including split counters sent across events.
    for (key, val) in fields {
        if matches!(
            key.as_str(),
            "prompt_tokens"
                | "completion_tokens"
                | "input_tokens"
                | "output_tokens"
                | "cache_read_input_tokens"
                | "cache_creation_input_tokens"
                | "cached_tokens"
                | "prompt_cache_hit_tokens"
                | "cache_creation_5m_tokens"
                | "cache_creation_1h_tokens"
                | "cache_creation_tokens"
                | "reasoning_tokens"
                | "usage_invalid"
                | "estimated"
        ) {
            ensure!(
                val.is_number() || val.is_boolean() || val.is_null(),
                "invalid usage field"
            );
            if !val.is_null() {
                dst[key] = val.clone();
            }
        } else if matches!(
            key.as_str(),
            "prompt_tokens_details" | "completion_tokens_details" | "cache_creation"
        ) {
            for sub in [
                "cached_tokens",
                "cache_creation_tokens",
                "cache_creation_5m_tokens",
                "cache_creation_1h_tokens",
                "reasoning_tokens",
                "ephemeral_5m_input_tokens",
                "ephemeral_1h_input_tokens",
            ] {
                if !val[sub].is_null() {
                    ensure!(val[sub].is_number(), "invalid usage details");
                    dst[key][sub] = val[sub].clone();
                }
            }
        }
    }
    Ok(())
}

fn nonempty(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.is_empty())
}
fn identifier(value: &Value) -> Result<&str> {
    nonempty(value)
        .filter(|s| s.len() <= MAX_ID)
        .context("invalid identifier")
}
fn items(v: &Value) -> Result<&[Value]> {
    if v.is_null() {
        Ok(&[])
    } else {
        v.as_array().map(Vec::as_slice).context("invalid array")
    }
}

#[derive(Default)]
struct Chat {
    // State when receiving Anthropic and sending OpenAI.
    block: Option<(u64, Block)>,
    next: u64,
    tools: u64,
    created: i64,
}
enum Block {
    Text,
    Thinking { signature: bool },
    Tool { index: u64, has_arguments: bool },
    Hidden,
}

#[derive(Default)]
struct Tool {
    id: String,
    name: String,
    args: String,
    started: bool,
    block: u64,
}
#[derive(Default)]
struct Messages {
    // State when receiving OpenAI and sending Anthropic.
    next: u64,
    block: Option<(u64, &'static str)>,
    tools: Vec<Tool>,
    tool_index: HashMap<u64, usize>,
    frontier: usize,
    pending: usize,
    refused: bool,
}

struct Bridge {
    to_messages: bool,
    model: String,
    id: String,
    chat: Chat,
    messages: Messages,
    started: bool,
    finish: Option<&'static str>,
    ended: bool,
    usage: Value,
}

impl Bridge {
    fn new(to_messages: bool, model: &str) -> Self {
        let id = format!("msg_{}", Uuid::new_v4().simple());
        Self {
            to_messages,
            model: model.to_owned(),
            id,
            chat: Chat {
                created: chrono::Utc::now().timestamp(),
                ..Default::default()
            },
            messages: Messages::default(),
            started: false,
            finish: None,
            ended: false,
            usage: Value::Null,
        }
    }

    fn frame(&mut self, frame: Frame) -> Result<Output> {
        let mut out = Output::default();
        ensure!(frame.event != b"error", "upstream error");
        let data = std::str::from_utf8(&frame.data)?.trim();
        if data.is_empty() || frame.event == b"ping" {
            return Ok(out);
        }
        if data == "[DONE]" {
            ensure!(self.to_messages || self.ended, "missing Messages stop");
            self.ended = true;
            return Ok(out);
        }
        let v: Value = serde_json::from_str(data)?;
        ensure!(
            v.is_object() && v["error"].is_null() && v["type"] != "error",
            "upstream failed"
        );
        if self.ended {
            return Ok(out);
        }
        if self.to_messages {
            self.receive_chat(&v, &mut out)?;
        } else {
            let kind = v["type"]
                .as_str()
                .unwrap_or(std::str::from_utf8(&frame.event)?);
            self.receive_messages(kind, &v, &mut out)?;
        }
        Ok(out)
    }

    fn chat_chunk(&self, delta: Value, reason: Option<&str>) -> Value {
        json!({"object":"chat.completion.chunk","id":format!("chatcmpl-{}",self.id),"created":self.chat.created,"model":self.model,
          "choices":[{"index":0,"delta":delta,"finish_reason":reason}]})
    }

    fn emit_delta(&self, out: &mut Output, delta: Value) -> Result<()> {
        out.push(self.chat_chunk(delta, None))
    }
    fn receive_messages(&mut self, kind: &str, v: &Value, out: &mut Output) -> Result<()> {
        match kind {
            "ping" => return Ok(()),
            "message_start" => {
                ensure!(!self.started && v["message"].is_object(), "invalid start");
                self.started = true;
                if let Some(id) = nonempty(&v["message"]["id"]) {
                    ensure!(id.len() <= MAX_ID, "invalid message id");
                    self.id = id.into();
                }
                merge_usage(&mut self.usage, &v["message"]["usage"])?;
                return self.emit_delta(out, json!({"role":"assistant"}));
            }
            _ => ensure!(self.started, "missing message start"),
        }
        if kind == "message_delta" {
            ensure!(self.chat.block.is_none(), "unclosed content block");
            merge_usage(&mut self.usage, &v["usage"])?;
            if let Some(reason) = v["delta"]["stop_reason"].as_str() {
                self.finish = Some(match reason {
                    "max_tokens" | "model_context_window_exceeded" => "length",
                    "refusal" => "content_filter",
                    "schema_enforcement_failed" => "schema_enforcement_failed",
                    "tool_use" | "end_turn" | "stop_sequence" if self.chat.tools > 0 => {
                        "tool_calls"
                    }
                    "end_turn" | "stop_sequence" => "stop",
                    _ => bail!("invalid stop reason"),
                });
            }
            return Ok(());
        }
        if kind == "message_stop" {
            ensure!(self.chat.block.is_none(), "unclosed block");
            self.ended = true;
            return Ok(());
        }
        ensure!(self.finish.is_none(), "content after finish");
        let i = v["index"].as_u64().context("missing block index")?;
        if kind == "content_block_start" {
            ensure!(
                self.chat.block.is_none() && i == self.chat.next && i < MAX_BLOCKS,
                "unexpected block index"
            );
            self.chat.next += 1;
            let b = &v["content_block"];
            let block = match b["type"].as_str() {
                Some("text") => {
                    if let Some(text) = nonempty(&b["text"]) {
                        self.emit_delta(out, json!({"content":text}))?;
                    }
                    Block::Text
                }
                Some("thinking") => {
                    if let Some(text) = nonempty(&b["thinking"]) {
                        self.emit_delta(out, json!({"reasoning_content":text}))?;
                    }
                    let signature = nonempty(&b["signature"]);
                    if let Some(sig) = signature {
                        self.emit_delta(out, signature_delta(i, sig))?;
                    }
                    Block::Thinking {
                        signature: signature.is_some(),
                    }
                }
                Some("redacted_thinking") => {
                    let data = nonempty(&b["data"]).context("empty redacted block")?;
                    self.emit_delta(out,json!({"reasoning_details":[{"type":"redacted_thinking","index":i,"data":data}]}))?;
                    Block::Hidden
                }
                Some("tool_use") => {
                    let index = self.chat.tools;
                    ensure!(index < MAX_TOOLS as u64, "too many tools");
                    self.chat.tools += 1;
                    let id = identifier(&b["id"])?;
                    let name = identifier(&b["name"])?;
                    let args = if b["input"].as_object().is_some_and(|o| !o.is_empty()) {
                        b["input"].to_string()
                    } else {
                        String::new()
                    };
                    self.emit_delta(out,json!({"tool_calls":[{"index":index,"id":id,"type":"function","function":{"name":name,"arguments":args}}]}))?;
                    Block::Tool {
                        index,
                        has_arguments: !args.is_empty(),
                    }
                }
                Some(
                    "server_tool_use"
                    | "web_search_tool_result"
                    | "web_fetch_tool_result"
                    | "code_execution_tool_result",
                ) => Block::Hidden,
                _ => bail!("unsupported block"),
            };
            self.chat.block = Some((i, block));
            return Ok(());
        }
        let (active, block) = self.chat.block.as_mut().context("no active block")?;
        ensure!(*active == i, "mismatched block");
        if kind == "content_block_stop" {
            if let Block::Tool {
                index,
                has_arguments: false,
            } = block
            {
                let index = *index;
                self.emit_delta(out, argument_delta(index, "{}"))?;
            }
            self.chat.block = None;
            return Ok(());
        }
        ensure!(kind == "content_block_delta", "unexpected Messages frame");
        let d = &v["delta"];
        let delta = match (block, d["type"].as_str()) {
            (Block::Text, Some("text_delta")) => {
                json!({"content":d["text"].as_str().context("invalid text")?})
            }
            (Block::Thinking { signature: false }, Some("thinking_delta")) => {
                json!({"reasoning_content":d["thinking"].as_str().context("invalid thinking")?})
            }
            (Block::Thinking { signature }, Some("signature_delta")) => {
                *signature = true;
                signature_delta(i, d["signature"].as_str().context("invalid signature")?)
            }
            (
                Block::Tool {
                    index,
                    has_arguments,
                },
                Some("input_json_delta"),
            ) => {
                let args = d["partial_json"].as_str().context("invalid arguments")?;
                *has_arguments |= !args.is_empty();
                argument_delta(*index, args)
            }
            (Block::Hidden, _) | (Block::Text, Some("citations_delta")) => return Ok(()),
            _ => bail!("unexpected Messages delta"),
        };
        self.emit_delta(out, delta)
    }
    fn receive_chat(&mut self, v: &Value, out: &mut Output) -> Result<()> {
        merge_usage(&mut self.usage, &v["usage"])?;
        let choices = items(&v["choices"])?;
        if choices.is_empty() {
            ensure!(
                v["usage"].is_object() || v["choices"].is_array(),
                "invalid Chat chunk"
            );
            return Ok(());
        }
        ensure!(choices.len() == 1, "Messages requires a single choice");
        let choice = &choices[0];
        ensure!(
            choice["index"].is_null() || choice["index"] == 0,
            "invalid choice index"
        );
        if !self.started {
            self.started = true;
            if let Some(id) = nonempty(&v["id"]) {
                ensure!(id.len() <= MAX_ID, "invalid completion id");
                self.id = id.strip_prefix("chatcmpl-").unwrap_or(id).to_owned();
            }
            out.push(json!({"type":"message_start","message":{"id":self.id,"type":"message","role":"assistant","model":self.model,
              "content":[],"stop_reason":null,"stop_sequence":null,"usage":usage(&self.usage,true)?}}))?;
        }
        let d = &choice["delta"];
        ensure!(
            d.is_object() || !choice["finish_reason"].is_null(),
            "invalid delta"
        );
        if self.finish.is_some() {
            ensure!(
                d.is_null()
                    || d.as_object()
                        .is_some_and(|obj| obj.is_empty() || obj.values().all(Value::is_null)),
                "delta after finish"
            );
            return Ok(());
        }
        ensure!(
            d["role"].is_null() || d["role"] == "assistant",
            "unexpected role"
        );
        ensure!(
            d["audio"].is_null() && d["images"].is_null() && d["function_call"].is_null(),
            "unsupported output"
        );
        let m = &mut self.messages;
        let extra = &d["provider_specific_fields"];
        let own_reason = nonempty(&d["reasoning_content"]).or_else(|| nonempty(&d["reasoning"]));
        let extra_reason =
            nonempty(&extra["reasoning_content"]).or_else(|| nonempty(&extra["reasoning"]));
        let details = if !d["reasoning_details"].is_null() {
            items(&d["reasoning_details"])?
        } else {
            items(&extra["reasoning_details"])?
        };
        let text = own_reason.or(extra_reason);
        if let Some(text) = text {
            m.text(out, "thinking", text)?;
        }
        for detail in details {
            match detail["type"].as_str() {
                Some("redacted_thinking") => {
                    ensure!(m.tools.is_empty(), "thinking after tools");
                    m.close_text(out)?;
                    let data = nonempty(&detail["data"]).context("invalid redaction")?;
                    let i = m.allocate()?;
                    start(out, i, json!({"type":"redacted_thinking","data":data}))?;
                    stop(out, i)?;
                }
                Some("thinking" | "reasoning.text" | "reasoning.summary") | None => {
                    if text.is_none() {
                        if let Some(reason) = nonempty(detail)
                            .or_else(|| nonempty(&detail["thinking"]))
                            .or_else(|| nonempty(&detail["text"]))
                            .or_else(|| nonempty(&detail["summary"]))
                            .or_else(|| nonempty(&detail["content"]))
                        {
                            m.text(out, "thinking", reason)?;
                        }
                    }
                    if let Some(signature) = nonempty(&detail["signature"]) {
                        m.text(out, "signature", signature)?;
                    }
                }
                _ => bail!("unsupported opaque reasoning detail"),
            }
        }
        for field in ["content", "refusal"] {
            if let Some(s) = nonempty(&d[field]) {
                m.refused |= field == "refusal";
                m.text(out, "text", s)?;
            } else {
                ensure!(
                    d[field].is_null() || d[field].is_string(),
                    "invalid Chat text"
                );
            }
        }
        for tool in items(&d["tool_calls"])? {
            m.tool(out, tool)?;
        }
        if let Some(reason) = choice["finish_reason"].as_str() {
            self.finish = Some(match reason {
                "length" => "max_tokens",
                "content_filter" => "refusal",
                "tool_calls" | "stop" if !m.tools.is_empty() => "tool_use",
                "stop" if m.refused => "refusal",
                "stop" => "end_turn",
                _ => bail!("unsupported Chat finish reason"),
            });
            m.close_text(out)?;
            m.flush(out, true)?;
            for tool in &m.tools {
                stop(out, tool.block)?;
            }
        }
        Ok(())
    }

    fn complete(&self) -> Result<Output> {
        let mut out = Output::default();
        let reason = self.finish.context("missing finish reason")?;
        ensure!(self.started, "missing start");
        if self.to_messages {
            out.push(json!({"type":"message_delta","delta":{"stop_reason":reason,"stop_sequence":null},"usage":usage(&self.usage,true)?}))?;
            out.push(json!({"type":"message_stop"}))?;
        } else {
            ensure!(self.ended, "missing message_stop");
            let mut final_chunk = self.chat_chunk(json!({}), Some(reason));
            if self.usage.is_object() {
                final_chunk["usage"] = usage(&self.usage, false)?;
            }
            out.push(final_chunk)?;
            out.0.push_str("data: [DONE]\n\n");
        }
        Ok(out)
    }
}

fn signature_delta(i: u64, value: &str) -> Value {
    json!({"reasoning_details":[{"type":"thinking","index":i,"thinking":"","signature":value}]})
}
fn argument_delta(index: u64, args: &str) -> Value {
    json!({"tool_calls":[{"index":index,"function":{"arguments":args}}]})
}
fn start(out: &mut Output, i: u64, block: Value) -> Result<()> {
    out.push(json!({"type":"content_block_start","index":i,"content_block":block}))
}
fn delta(out: &mut Output, i: u64, value: Value) -> Result<()> {
    out.push(json!({"type":"content_block_delta","index":i,"delta":value}))
}
fn stop(out: &mut Output, i: u64) -> Result<()> {
    out.push(json!({"type":"content_block_stop","index":i}))
}

impl Messages {
    fn allocate(&mut self) -> Result<u64> {
        ensure!(self.next < MAX_BLOCKS, "too many blocks");
        self.next += 1;
        Ok(self.next - 1)
    }

    fn close_text(&mut self, out: &mut Output) -> Result<()> {
        if let Some((i, _)) = self.block.take() {
            stop(out, i)?;
        }
        Ok(())
    }

    fn text(&mut self, out: &mut Output, kind: &'static str, s: &str) -> Result<()> {
        ensure!(self.tools.is_empty(), "content after tools");
        let current = self.block.map(|(_, k)| k);
        if kind == "signature" {
            ensure!(
                matches!(current, Some("thinking" | "signature")),
                "signature without reasoning"
            );
        } else if current != Some(kind) {
            self.close_text(out)?;
            let i = self.allocate()?;
            self.block = Some((i, kind));
            start(out, i, json!({"type":kind,(kind):""}))?;
        }
        let (i, k) = self.block.as_mut().context("missing text block")?;
        *k = kind;
        delta(out, *i, json!({"type":format!("{kind}_delta"),(kind):s}))
    }

    // Chat sends function names in fragments, and may interleave calls. Only
    // open immutable Messages blocks once a name is complete. Keep the minimum
    // pending prefix needed to publish starts in first-seen order.
    fn tool(&mut self, out: &mut Output, tc: &Value) -> Result<()> {
        self.close_text(out)?;
        ensure!(
            tc.is_object() && (tc["type"].is_null() || tc["type"] == "function"),
            "invalid tool type"
        );
        let index = if tc["index"].is_null() {
            0
        } else {
            tc["index"].as_u64().context("invalid tool index")?
        };
        let pos = match self.tool_index.get(&index) {
            Some(i) => *i,
            None => {
                ensure!(self.tools.len() < MAX_TOOLS, "too many tools");
                let block = self.allocate()?;
                let pos = self.tools.len();
                self.tools.push(Tool {
                    block,
                    ..Default::default()
                });
                self.tool_index.insert(index, pos);
                pos
            }
        };
        let tool = &mut self.tools[pos];
        let f = &tc["function"];
        if let Some(id) = nonempty(&tc["id"]) {
            ensure!(
                id.len() <= MAX_ID && (tool.id.is_empty() || tool.id == id),
                "changed tool id"
            );
            if tool.id.is_empty() {
                id.clone_into(&mut tool.id);
            }
        }
        if let Some(part) = nonempty(&f["name"]) {
            if tool.started {
                ensure!(part == tool.name, "changed tool name");
            } else {
                ensure!(
                    tool.name.len() + part.len() <= MAX_ID,
                    "tool name too large"
                );
                tool.name.push_str(part);
            }
        }
        ensure!(
            f["arguments"].is_null() || f["arguments"].is_string(),
            "invalid arguments"
        );
        if let Some(args) = nonempty(&f["arguments"]) {
            if tool.started {
                return delta(
                    out,
                    tool.block,
                    json!({"type":"input_json_delta","partial_json":args}),
                );
            }
            self.pending += args.len();
            ensure!(self.pending <= MAX_PENDING, "pending argument limit");
            tool.args.push_str(args);
        }
        self.flush(out, false)
    }

    fn flush(&mut self, out: &mut Output, finish: bool) -> Result<()> {
        while let Some(tool) = self.tools.get_mut(self.frontier) {
            if tool.id.is_empty() || tool.name.is_empty() {
                ensure!(!finish, "incomplete tool call");
                break;
            }
            if !finish && tool.args.is_empty() {
                break;
            }
            start(
                out,
                tool.block,
                json!({"type":"tool_use","name":tool.name,"id":tool.id,"input":{}}),
            )?;
            tool.started = true;
            if !tool.args.is_empty() {
                self.pending -= tool.args.len();
                delta(
                    out,
                    tool.block,
                    json!({"type":"input_json_delta","partial_json":std::mem::take(&mut tool.args)}),
                )?;
            }
            self.frontier += 1;
        }
        Ok(())
    }
}

fn protocol_error(to_messages: bool) -> Bytes {
    if to_messages {
        Bytes::from_static(b"event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"api_error\",\"message\":\"Upstream stream failed.\"}}\n\n")
    } else {
        Bytes::from_static(b"data: {\"error\":{\"type\":\"server_error\",\"code\":\"upstream_stream_failed\",\"message\":\"Upstream stream failed.\"}}\n\n")
    }
}

fn messages_format(name: &str) -> Option<bool> {
    match name {
        "claude" | "anthropic" => Some(true),
        "openai" => Some(false),
        _ => None,
    }
}

/// Convert successful event streams only. Failure after headers yields an SSE
/// error with no synthetic successful terminal, and cannot trigger a retry.
pub fn convert(resp: Response, from: &str, to: &str, model: &str) -> Response {
    if from == to || !resp.status().is_success() {
        return resp;
    }
    let (Some(native), Some(to_messages)) = (messages_format(from), messages_format(to)) else {
        return failure(
            502,
            "unsupported_stream_format",
            "Unsupported streaming translation.",
        );
    };
    if native == to_messages {
        return resp;
    }
    if model.len() > MAX_ID
        || resp
            .headers()
            .get(header::CONTENT_ENCODING)
            .is_some_and(|v| v != "identity")
    {
        return failure(
            502,
            "invalid_upstream_stream",
            "Invalid upstream stream encoding.",
        );
    }
    let (mut parts, body) = resp.into_parts();
    let mut stream = body.into_data_stream();
    let mut bridge = Bridge::new(to_messages, model);
    let translated = async_stream::stream! {
        let mut parser=Parser::default();
        while let Some(item)=stream.next().await{
            let Ok(bytes)=item else{
                yield Ok::<Bytes,Infallible>(protocol_error(to_messages));
                return;
            };
            for &byte in bytes.iter(){
                match parser.feed(byte).and_then(|frame|frame.map(|f|bridge.frame(f)).transpose()){
                    Ok(Some(out)) if !out.0.is_empty()=>yield Ok(out.bytes()),
                    Ok(_)=>(),
                    Err(_)=>{yield Ok(protocol_error(to_messages));return;}
                };
            }
        }
        // Accept a last data line with no final blank line. Never promote
        // transport EOF into a successful finish without the protocol signal.
        for _ in 0..2{
            match parser.feed(b'\n').and_then(|frame|frame.map(|f|bridge.frame(f)).transpose()){
                Ok(Some(out)) if !out.0.is_empty()=>yield Ok(out.bytes()),
                Ok(_)=>(),
                Err(_)=>{yield Ok(protocol_error(to_messages));return;}
            };
        }
        yield Ok(bridge.complete().map_or_else(|_|protocol_error(to_messages),Output::bytes));
    };
    scrub(&mut parts.headers);
    for key in [
        "content-length",
        "content-encoding",
        "content-range",
        "content-md5",
        "digest",
        "etag",
        "last-modified",
        "set-cookie",
    ] {
        parts.headers.remove(key);
    }
    parts.headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream; charset=utf-8"),
    );
    parts.headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-transform"),
    );
    Response::from_parts(parts, Body::from_stream(translated))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    };
    fn encoded(frames: &[Value]) -> String {
        frames
            .iter()
            .map(|v| format!("data: {v}\r\n\r\n"))
            .collect()
    }
    async fn translate(input: String, to_messages: bool) -> String {
        let parts = input
            .into_bytes()
            .into_iter()
            .map(|b| Ok::<_, Infallible>(Bytes::from(vec![b])));
        let r = Response::builder()
            .status(200)
            .header("content-length", "10000")
            .header("etag", "old")
            .header("x-request-id", "request")
            .body(Body::from_stream(futures_util::stream::iter(parts)))
            .unwrap();
        let (from, to) = if to_messages {
            ("openai", "claude")
        } else {
            ("anthropic", "openai")
        };
        let r = convert(r, from, to, "public/model");
        assert!(r.status().is_success());
        assert!(r.headers().get("content-length").is_none());
        assert!(r.headers().get("etag").is_none());
        assert_eq!(r.headers()["x-request-id"], "request");
        let bytes = to_bytes(r.into_body(), MAX_OUTPUT).await.unwrap();
        String::from_utf8(bytes.to_vec()).unwrap()
    }
    fn data(output: &str) -> Vec<Value> {
        output
            .lines()
            .filter_map(|s| s.strip_prefix("data: "))
            .filter(|s| *s != "[DONE]")
            .map(|s| serde_json::from_str(s).unwrap())
            .collect()
    }

    #[tokio::test]
    async fn chat_round_trip_handles_fragmented_utf8_and_usage_after_finish() {
        let mut input=String::from("\u{feff}: keepalive\r\n\r\ndata: {\"id\":\"chatcmpl-x\",\r\ndata: \"choices\":[{\"delta\":{\"role\":\"assistant\"}}]}\r\n\r\n");
        input.push_str(&encoded(&[
            json!({"choices":[{"delta":{"reasoning_content":"maybe"}}]}),
            json!({"choices":[{"delta":{"reasoning_details":[{"type":"thinking","signature":"sig"}]}}]}),
            json!({"choices":[{"delta":{"content":"🙂すし"}}]}),
            json!({"choices":[{"delta":{},"finish_reason":"stop"}]}),
            json!({"choices":[],"usage":{"prompt_tokens":20,"completion_tokens":3,"prompt_tokens_details":{"cached_tokens":5}}})
        ]));
        input.push_str("data: [DONE]");
        let output = translate(input, true).await;
        assert!(!output.contains("error"), "{output}");
        let rows = data(&output);
        assert_eq!(rows[0]["message"]["id"], "x");
        assert_eq!(rows[2]["delta"]["thinking"], "maybe");
        assert_eq!(rows[3]["delta"]["signature"], "sig");
        assert_eq!(rows[6]["delta"]["text"], "🙂すし");
        assert_eq!(rows[8]["usage"]["input_tokens"], 15);
        assert_eq!(rows[8]["usage"]["cache_read_input_tokens"], 5);
        assert_eq!(rows[8]["delta"]["stop_reason"], "end_turn");
        assert_eq!(rows[9]["type"], "message_stop");
        let chat = translate(output, false).await;
        assert!(chat.ends_with("data: [DONE]\n\n"));
        let back = data(&chat);
        assert_eq!(back[1]["choices"][0]["delta"]["reasoning_content"], "maybe");
        assert_eq!(
            back[2]["choices"][0]["delta"]["reasoning_details"][0]["signature"],
            "sig"
        );
        assert_eq!(back[3]["choices"][0]["delta"]["content"], "🙂すし");
        assert_eq!(back[4]["usage"]["total_tokens"], 23);
        assert_eq!(back[4]["choices"][0]["finish_reason"], "stop");
    }

    #[tokio::test]
    async fn messages_tools_redaction_usage_and_hidden_server_tool_calls() {
        let input = encoded(&[
            json!({"type":"message_start","message":{"id":"msg_a","usage":{"input_tokens":7,"cache_creation_input_tokens":6,"cache_read_input_tokens":4}}}),
            json!({"type":"content_block_start","index":0,"content_block":{"type":"redacted_thinking","data":"opaque"}}),
            json!({"type":"content_block_stop","index":0}),
            json!({"type":"content_block_start","index":1,"content_block":{"type":"server_tool_use","id":"internal"}}),
            json!({"type":"content_block_stop","index":1}),
            json!({"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"t","name":"lookup","input":{}}}),
            json!({"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\"a\":"}}),
            json!({"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"4}"}}),
            json!({"type":"content_block_stop","index":2}),
            json!({"type":"content_block_start","index":3,"content_block":{"type":"tool_use","id":"u","name":"empty","input":{}}}),
            json!({"type":"content_block_stop","index":3}),
            json!({"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":10}}),
            json!({"type":"message_stop"}),
        ]);
        let output = translate(input, false).await;
        assert!(!output.contains("internal"));
        let rows = data(&output);
        assert_eq!(
            rows[1]["choices"][0]["delta"]["reasoning_details"][0]["data"],
            "opaque"
        );
        let tool = |i: usize| &rows[i]["choices"][0]["delta"]["tool_calls"][0];
        assert_eq!(tool(2)["index"], 0);
        assert_eq!(tool(3)["function"]["arguments"], "{\"a\":");
        assert_eq!(tool(4)["function"]["arguments"], "4}");
        assert_eq!(tool(5)["index"], 1);
        assert_eq!(tool(6)["function"]["arguments"], "{}");
        assert_eq!(rows[7]["usage"]["prompt_tokens"], 17);
        assert_eq!(rows[7]["usage"]["total_tokens"], 27);
        assert_eq!(rows[7]["choices"][0]["finish_reason"], "tool_calls");
        assert_eq!(output.matches("[DONE]").count(), 1);
    }

    #[tokio::test]
    async fn parallel_tools_preserve_start_order_and_fragmented_names() {
        let input = encoded(&[
            json!({"choices":[{"delta":{"tool_calls":[{"index":3,"id":"a","function":{"name":"get_"}}]}}]}),
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"b","function":{"name":"other","arguments":"{}"}}]}}]}),
            json!({"choices":[{"delta":{"tool_calls":[{"index":3,"function":{"name":"value","arguments":"{"}}]}}]}),
            json!({"choices":[{"delta":{"tool_calls":[{"index":3,"function":{"arguments":"}"}}]},"finish_reason":"tool_calls"}]}),
            json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}],"usage":{"completion_tokens":6}}),
        ]);
        let output = translate(input, true).await;
        assert!(!output.contains("error"), "{output}");
        let rows = data(&output);
        assert_eq!(rows[1]["content_block"]["name"], "get_value");
        assert_eq!(rows[2]["delta"]["partial_json"], "{");
        assert_eq!(rows[3]["content_block"]["name"], "other");
        assert_eq!(rows[4]["delta"]["partial_json"], "{}");
        assert_eq!(rows[5]["index"], 0);
        assert_eq!(rows[5]["delta"]["partial_json"], "}");
        assert_eq!(rows[8]["delta"]["stop_reason"], "tool_use");
        assert_eq!(rows[8]["usage"]["output_tokens"], 6);
        assert_eq!(output.matches("event: message_stop").count(), 1);
    }

    #[tokio::test]
    async fn malformed_or_incomplete_stream_is_never_successful() {
        for (frame, to_messages) in [
            (
                "event: error\ndata: {\"error\":{\"message\":\"private-token\"}}\n\n",
                false,
            ),
            ("data: [DONE]\n\n", true),
            ("data: {bad}\n\n", true),
            (
                "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n",
                true,
            ),
            (
                "data: {\"type\":\"message_start\",\"message\":{}}\n\n",
                false,
            ),
            (
                "data: {\"choices\":[{\"delta\":{}},{\"delta\":{}}]}\n\n",
                true,
            ),
        ] {
            let output = translate(frame.into(), to_messages).await;
            assert!(output.contains("Upstream stream failed"), "{output}");
            for bad in ["private-token", "message_stop", "[DONE]"] {
                assert!(!output.contains(bad));
            }
        }
    }

    #[test]
    fn parser_caps_multiline_events_and_ignores_comments() {
        let mut parser = Parser::default();
        for b in b": comment\r\revent: ping\r\r" {
            assert!(parser.feed(*b).unwrap().is_none());
        }
        for _ in 0..MAX_FRAME / 8 {
            for b in b"data: x\n" {
                assert!(parser.feed(*b).unwrap().is_none());
            }
        }
        assert!(parser.feed(b'x').is_err());
    }

    #[tokio::test]
    async fn first_chunk_is_incremental_and_cancellation_drops_upstream() {
        struct Flag(Arc<AtomicBool>);
        impl Drop for Flag {
            fn drop(&mut self) {
                self.0.store(true, Ordering::SeqCst);
            }
        }
        let dropped = Arc::new(AtomicBool::new(false));
        let flag = Flag(dropped.clone());
        let body = Body::from_stream(async_stream::stream! {
            let _guard=flag;
            yield Ok::<_,Infallible>(Bytes::from_static(b"data: {\"choices\":[{\"delta\":{\"content\":\"first\"}}]}\n\n"));
            std::future::pending::<()>().await;
        });
        let resp = convert(Response::new(body), "openai", "claude", "x");
        let mut stream = resp.into_body().into_data_stream();
        let chunk = tokio::time::timeout(std::time::Duration::from_secs(1), stream.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(std::str::from_utf8(&chunk).unwrap().contains("first"));
        assert!(!dropped.load(Ordering::SeqCst));
        drop(stream);
        assert!(dropped.load(Ordering::SeqCst));
    }
}
