//! OpenAI Chat Completions and Anthropic Messages JSON codecs.
//! These functions do not dispatch HTTP, execute tools or translate SSE events.
//! Errors never interpolate prompt text, tool arguments or signed blocks.

use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::BTreeSet;

#[derive(Clone, Copy, PartialEq)]
enum Format {
    Chat,
    Messages,
}

fn format(name: &str) -> Result<Format> {
    match name {
        "openai" => Ok(Format::Chat),
        "claude" | "anthropic" => Ok(Format::Messages),
        _ => bail!("unsupported translation format"),
    }
}

/// Translate the request from the client format to the selected upstream format.
pub fn request(from: &str, to: &str, body: &Value) -> Result<Value> {
    let (from, to) = (format(from)?, format(to)?);
    if from == to {
        return Ok(body.clone());
    }
    let model = required(body, "model")?;
    let messages = body["messages"].as_array().context("expected messages")?;
    ensure!(!messages.is_empty(), "expected at least one message");
    let stream = body
        .get("stream")
        .map(|v| v.as_bool().context("invalid stream flag"))
        .transpose()?
        .unwrap_or(false);
    let mut result = json!({"model": model, "stream": stream});
    copy_fields(
        body,
        &mut result,
        &["temperature", "top_p", "top_k", "safeguards"],
    );
    let to_claude = to == Format::Messages;
    request_options(body, model, to_claude, &mut result)?;
    tools(body, to_claude, &mut result)?;
    if to_claude {
        validate_tool_history(messages)?;
        messages_to_claude(messages, &mut result)?;
    } else {
        let mut chat = Vec::new();
        if !body["system"].is_null() {
            let system = system_text(&body["system"], true)?;
            if !system.is_empty() {
                chat.push(json!({"role":"system", "content":system}));
            }
        }
        for msg in messages {
            if msg["role"] == "system" {
                let text = system_text(&msg["content"], false)?;
                chat.push(json!({"role":"user","content":format!("<instructions>\n{text}\n</instructions>")}));
            } else {
                chat.extend(message_to_chat(msg, false)?);
            }
        }
        validate_tool_history(&chat)?;
        result["messages"] = chat.into();
    }
    Ok(result)
}

/// Translate a complete upstream JSON response to the client format.
pub fn response(from: &str, to: &str, body: &Value) -> Result<Value> {
    let (from, to) = (format(from)?, format(to)?);
    if from == to {
        return Ok(body.clone());
    }
    ensure!(
        body.is_object() && body["error"].is_null(),
        "upstream did not return a completion"
    );
    let model = body["model"].as_str().unwrap_or("unknown");
    let id = body["id"]
        .as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| format!("msg_{}", uuid::Uuid::new_v4().simple()));
    if to == Format::Chat {
        ensure!(
            body["type"].as_str().is_none_or(|t| t == "message")
                && (body.get("content").is_some() || body.get("stop_reason").is_some()),
            "expected a complete Messages response"
        );
        let mut converted = message_to_chat(body, true)?;
        ensure!(converted.len() == 1, "invalid assistant response");
        let message = converted.remove(0);
        let has_calls = message["tool_calls"].is_array();
        let reason = match body["stop_reason"].as_str().unwrap_or("end_turn") {
            "max_tokens" | "model_context_window_exceeded" => "length",
            "refusal" => "content_filter",
            "schema_enforcement_failed" => "schema_enforcement_failed",
            "tool_use" if has_calls => "tool_calls",
            "end_turn" | "stop_sequence" if has_calls => "tool_calls",
            "end_turn" | "stop_sequence" => "stop",
            _ => bail!("unsupported Messages stop reason"),
        };
        let mut result = json!({
            "id": format!("chatcmpl-{id}"),"model":model,"object":"chat.completion",
            "created":chrono::Utc::now().timestamp(),
            "choices":[{"index":0,"message":message,"finish_reason":reason}]
        });
        if !body["usage"].is_null() {
            result["usage"] = usage(&body["usage"], false)?;
        }
        Ok(result)
    } else {
        let choices = body["choices"]
            .as_array()
            .context("expected a complete Chat response")?;
        ensure!(
            choices.len() == 1,
            "Messages requires exactly one Chat choice"
        );
        let choice = &choices[0];
        let msg = &choice["message"];
        ensure!(
            msg.is_object() && msg["role"].as_str().is_none_or(|s| s == "assistant"),
            "expected an assistant message"
        );
        let mut content = assistant_blocks(msg)?;
        let has_calls = content.iter().any(|b| b["type"] == "tool_use");
        if content.is_empty() {
            content.push(text_block(""));
        }
        let reason = match choice["finish_reason"].as_str().unwrap_or("stop") {
            "length" => "max_tokens",
            "content_filter" => "refusal",
            "tool_calls" | "stop" if has_calls => "tool_use",
            "stop" if msg["refusal"].is_string() => "refusal",
            "stop" => "end_turn",
            _ => bail!("unsupported Chat finish reason"),
        };
        Ok(
            json!({"type":"message","id":id.strip_prefix("chatcmpl-").unwrap_or(&id),"model":model,
            "role":"assistant","content":content,"stop_reason":reason,"stop_sequence":null,
            "usage":usage(&body["usage"], true)?}),
        )
    }
}

fn required<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .filter(|v| !v.is_empty())
        .with_context(|| format!("missing or invalid {key}"))
}

fn copy_fields(source: &Value, target: &mut Value, keys: &[&str]) {
    for &key in keys {
        if let Some(value) = source.get(key) {
            target[key] = value.clone();
        }
    }
}

fn request_options(body: &Value, model: &str, to_claude: bool, out: &mut Value) -> Result<()> {
    const COMMON: &[&str] = &[
        "model",
        "messages",
        "stream",
        "temperature",
        "top_p",
        "top_k",
        "safeguards",
        "max_completion_tokens",
        "max_tokens",
        "tools",
        "tool_choice",
        "reasoning_effort",
        "reasoning",
    ];
    let allowed: &[&str] = if to_claude {
        &[
            "user",
            "stop",
            "response_format",
            "parallel_tool_calls",
            "n",
            "stream_options",
        ]
    } else {
        &[
            "system",
            "stop_sequences",
            "output_config",
            "thinking",
            "metadata",
        ]
    };
    for (k, v) in body.as_object().context("expected request object")? {
        ensure!(
            v.is_null() || COMMON.contains(&k.as_str()) || allowed.contains(&k.as_str()),
            "unsupported request option on translated route"
        );
    }
    ensure!(
        body["n"].is_null() || body["n"] == 1,
        "Messages supports only one completion"
    );
    ensure!(
        body["stream_options"].is_null()
            || body["stream_options"]
                .as_object()
                .is_some_and(|o| o.keys().all(|k| k == "include_usage")),
        "unsupported stream option"
    );
    let cap = ["max_completion_tokens", "max_tokens"]
        .into_iter()
        .filter_map(|k| body.get(k))
        .find(|v| !v.is_null() || !to_claude)
        .map(|v| {
            v.as_u64()
                .filter(|n| (1..=MAX_SAFE).contains(n))
                .context("invalid output budget")
        })
        .transpose()?;
    if to_claude {
        let ceiling = crate::catalog::catalog()
            .get("anthropic")
            .and_then(|p| p.model(model))
            .and_then(|m| m.capabilities["maxOutput"].as_u64())
            .filter(|n| *n > 0)
            .unwrap_or(64000);
        out["max_tokens"] = cap.unwrap_or(64000).min(ceiling).into();
    } else if let Some(cap) = cap {
        let id = model.to_ascii_lowercase();
        let modern = id.contains("gpt-5")
            || id.contains("gpt-6")
            || ["o1", "o3", "o4"]
                .iter()
                .any(|p| id.ends_with(p) || id.contains(&format!("{p}-")));
        out[if modern {
            "max_completion_tokens"
        } else {
            "max_tokens"
        }] = cap.into();
    }
    let (source, target) = if to_claude {
        ("stop", "stop_sequences")
    } else {
        ("stop_sequences", "stop")
    };
    if !body[source].is_null() {
        let mut stops = Vec::new();
        for v in items(&body[source]) {
            let s = v.as_str().context("expected string stop sequence")?;
            if !s.is_empty() {
                stops.push(s);
            }
        }
        if !stops.is_empty() {
            out[target] = json!(stops);
        }
    }
    if to_claude {
        if let Some(user) = body.get("user") {
            ensure!(user.is_string() || user.is_null(), "invalid user");
            out["metadata"] = json!({"user_id":user});
        }
        let fmt = &body["response_format"];
        if !fmt.is_null() {
            match required(fmt, "type")? {
                "text" => (),
                "json_schema" => {
                    let schema = &fmt["json_schema"]["schema"];
                    ensure!(schema.is_object(), "expected JSON schema");
                    out["output_config"] = json!({"format":{"type":"json_schema","schema":schema}});
                }
                "json_object" => {
                    out["output_config"] =
                        json!({"format":{"type":"json_schema","schema":{"type":"object"}}})
                }
                _ => bail!("unsupported Chat response format"),
            }
        }
    } else {
        if !body["metadata"].is_null() {
            ensure!(
                body["metadata"]
                    .as_object()
                    .is_some_and(|o| o.keys().all(|k| k == "user_id")),
                "unsupported metadata"
            );
            if let Some(user) = body["metadata"].get("user_id") {
                out["user"] = user.clone();
            }
        }
        let config = &body["output_config"];
        if !config.is_null() {
            ensure!(
                config
                    .as_object()
                    .is_some_and(|o| o.keys().all(|k| matches!(k.as_str(), "format" | "effort"))),
                "unsupported output configuration"
            );
        }
        let fmt = &config["format"];
        if !fmt.is_null() {
            ensure!(
                fmt["type"] == "json_schema" && fmt["schema"].is_object(),
                "unsupported Messages output format"
            );
            out["response_format"] = json!({"type":"json_schema","json_schema":{"name":"response","strict":true,"schema":fmt["schema"]}});
        }
    }
    let mut effort = body["reasoning_effort"]
        .as_str()
        .or_else(|| body["reasoning"]["effort"].as_str())
        .or_else(|| body["output_config"]["effort"].as_str());
    if !body["reasoning"].is_null() {
        ensure!(
            body["reasoning"]
                .as_object()
                .is_some_and(|o| o.keys().all(|k| k == "effort")),
            "unsupported reasoning option"
        );
    }
    if !body["thinking"].is_null() {
        ensure!(
            body["thinking"]
                .as_object()
                .is_some_and(|o| o.keys().all(|k| k == "type")),
            "unsupported thinking budget or display"
        );
        match required(&body["thinking"], "type")? {
            "disabled" => effort = Some("none"),
            "adaptive" => effort = effort.or(Some("high")),
            _ => bail!("unsupported thinking mode"),
        }
    }
    if let Some(level) = effort {
        ensure!(
            matches!(
                level,
                "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
            ),
            "unsupported reasoning effort"
        );
        if to_claude {
            if level == "none" {
                out["thinking"] = json!({"type":"disabled"});
            } else {
                out["thinking"] = json!({"type":"adaptive"});
                out["output_config"]["effort"] =
                    json!(if level == "minimal" { "low" } else { level });
            }
        } else {
            out["reasoning_effort"] = json!(if level == "max" { "xhigh" } else { level });
        }
    }
    Ok(())
}

fn tools(body: &Value, to_claude: bool, out: &mut Value) -> Result<()> {
    if !body["tools"].is_null() {
        let mut tools = Vec::new();
        for tool in body["tools"].as_array().context("expected tools array")? {
            ensure!(
                tool["type"].is_null()
                    || tool["type"] == "function"
                    || (!to_claude && tool["type"] == "custom"),
                "unsupported built-in tool"
            );
            let f = if to_claude {
                tool.get("function").unwrap_or(tool)
            } else {
                tool
            };
            let mut schema = f
                .get(if to_claude {
                    "parameters"
                } else {
                    "input_schema"
                })
                .cloned()
                .unwrap_or_else(|| json!({"type":"object","properties":{}}));
            ensure!(
                schema.is_object() && (schema["type"].is_null() || schema["type"] == "object"),
                "expected object tool schema"
            );
            schema["type"] = "object".into();
            let mut dst = json!({"name":required(f,"name")?, "description":f["description"].as_str().unwrap_or("")});
            dst[if to_claude {
                "input_schema"
            } else {
                "parameters"
            }] = schema;
            if let Some(strict) = f.get("strict") {
                ensure!(strict.is_boolean(), "invalid strict flag");
                dst["strict"] = strict.clone();
            }
            tools.push(if to_claude {
                dst
            } else {
                json!({"type":"function","function":dst})
            });
        }
        out["tools"] = tools.into();
    }
    let choice = &body["tool_choice"];
    if choice.is_null() && body["parallel_tool_calls"].is_null() {
        return Ok(());
    }
    if to_claude {
        let mut mapped = match choice.as_str() {
            Some("auto") => json!({"type":"auto"}),
            Some("none") => json!({"type":"none"}),
            Some("required") => json!({"type":"any"}),
            None if choice.is_null() => json!({"type":"auto"}),
            None if choice["type"] == "function" => {
                json!({"type":"tool","name":required(&choice["function"],"name")?})
            }
            _ => bail!("unsupported Chat tool choice"),
        };
        if let Some(v) = body["parallel_tool_calls"]
            .as_bool()
            .filter(|_| mapped["type"] != "none")
        {
            mapped["disable_parallel_tool_use"] = (!v).into();
        }
        out["tool_choice"] = mapped;
    } else {
        out["tool_choice"] = match required(choice, "type")? {
            "any" => "required".into(),
            "none" => "none".into(),
            "auto" => "auto".into(),
            "tool" => json!({"type":"function","function":{"name":required(choice,"name")?}}),
            _ => bail!("unsupported Messages tool choice"),
        };
        if let Some(v) = choice["disable_parallel_tool_use"].as_bool() {
            out["parallel_tool_calls"] = (!v).into();
        }
    }
    Ok(())
}

fn items(value: &Value) -> &[Value] {
    match value {
        Value::Array(parts) => parts,
        Value::Null => &[],
        _ => std::slice::from_ref(value),
    }
}

fn text_block(s: &str) -> Value {
    json!({"type":"text","text":s})
}

fn system_text(value: &Value, strip_billing: bool) -> Result<String> {
    let mut parts = Vec::new();
    for part in items(value) {
        let mut s = if let Some(s) = part.as_str() {
            s
        } else {
            ensure!(part["type"] == "text", "system content must be text");
            part["text"].as_str().context("invalid system text")?
        };
        if strip_billing
            && s.get(..27)
                .is_some_and(|v| v.eq_ignore_ascii_case("x-anthropic-billing-header:"))
        {
            s = s.split_once('\n').map_or("", |(_, tail)| tail);
        }
        if !s.is_empty() {
            parts.push(s);
        }
    }
    Ok(parts.join("\n"))
}

fn media_source(url: &str, pdf: bool) -> Result<Value> {
    if let Some(raw) = url.strip_prefix("data:") {
        let (mime, data) = raw
            .split_once(";base64,")
            .context("invalid base64 data URI")?;
        ensure!(
            !data.is_empty()
                && if pdf {
                    mime == "application/pdf"
                } else {
                    mime.starts_with("image/")
                },
            "unsupported media type"
        );
        Ok(json!({"type":"base64","media_type":mime,"data":data}))
    } else {
        ensure!(
            !pdf && (url.starts_with("https://") || url.starts_with("http://")),
            "unsupported media URL"
        );
        Ok(json!({"type":"url","url":url}))
    }
}

fn content_part(part: &Value, to_claude: bool) -> Result<Value> {
    if let Some(s) = part.as_str() {
        return Ok(text_block(s));
    }
    let kind = required(part, "type")?;
    match (kind, to_claude) {
        ("text", _) => {
            ensure!(part["citations"].is_null(), "unsupported text citations");
            Ok(text_block(part["text"].as_str().context("invalid text")?))
        }
        ("image_url", true) => {
            let image = &part["image_url"];
            let url = image
                .as_str()
                .or_else(|| image["url"].as_str())
                .context("missing image URL")?;
            Ok(json!({"type":"image","source":media_source(url,false)?}))
        }
        ("file", true) => Ok(
            json!({"type":"document","source":media_source(required(&part["file"],"file_data")?,true)?}),
        ),
        ("image" | "document", false) => {
            let source = &part["source"];
            let pdf = kind == "document";
            let url = match required(source, "type")? {
                "url" if !pdf => {
                    let url = required(source, "url")?;
                    ensure!(
                        url.starts_with("https://") || url.starts_with("http://"),
                        "unsupported image URL"
                    );
                    url.to_owned()
                }
                "base64" => {
                    let mime = required(source, "media_type")?;
                    ensure!(
                        if pdf {
                            mime == "application/pdf"
                        } else {
                            mime.starts_with("image/")
                        },
                        "unsupported media type"
                    );
                    format!("data:{mime};base64,{}", required(source, "data")?)
                }
                _ => bail!("unsupported Messages media source"),
            };
            Ok(if pdf {
                json!({"type":"file","file":{"file_data":url}})
            } else {
                json!({"type":"image_url","image_url":{"url":url}})
            })
        }
        _ => bail!("unsupported content block on translated route"),
    }
}

fn collapse(parts: Vec<Value>, separator: &str) -> Value {
    if parts.iter().all(|p| p["type"] == "text") {
        parts
            .iter()
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join(separator)
            .into()
    } else {
        parts.into()
    }
}

fn tool_result_content(content: &Value, to_claude: bool, error: bool) -> Result<Value> {
    ensure!(!content.is_null(), "missing tool result content");
    let mut parts = items(content)
        .iter()
        .map(|v| content_part(v, to_claude))
        .collect::<Result<Vec<_>>>()?;
    if !to_claude && error {
        if let Some(first) = parts.first_mut().filter(|p| p["type"] == "text") {
            let text = first["text"].as_str().unwrap_or("");
            if !text.starts_with("[tool_error] ") {
                first["text"] = format!("[tool_error] {text}").into();
            }
        } else {
            parts.insert(0, text_block("[tool_error] "));
        }
    }
    Ok(if to_claude && content.is_array() {
        parts.into()
    } else {
        collapse(parts, "\n")
    })
}

fn validate_tool_history(messages: &[Value]) -> Result<()> {
    let mut pending = BTreeSet::new();
    for msg in messages {
        if msg["role"] == "tool" {
            ensure!(
                pending.remove(required(msg, "tool_call_id")?),
                "orphaned or duplicate tool result"
            );
        } else {
            ensure!(pending.is_empty(), "tool result missing from history");
            if !msg["tool_calls"].is_null() {
                ensure!(
                    msg["role"] == "assistant",
                    "tool calls require assistant role"
                );
                for call in msg["tool_calls"]
                    .as_array()
                    .context("expected tool calls array")?
                {
                    ensure!(
                        pending.insert(required(call, "id")?),
                        "duplicate tool call ID"
                    );
                }
            }
        }
    }
    ensure!(pending.is_empty(), "tool result missing from history");
    Ok(())
}

fn assistant_blocks(msg: &Value) -> Result<Vec<Value>> {
    ensure!(
        msg["function_call"].is_null()
            && msg["audio"].is_null()
            && msg["images"].is_null()
            && msg["encrypted_content"].is_null()
            && msg["reasoning_encrypted_content"].is_null(),
        "unsupported assistant payload"
    );
    let mut blocks = Vec::new();
    let text = msg["reasoning_content"]
        .as_str()
        .or_else(|| msg["reasoning"].as_str());
    for detail in items(&msg["reasoning_details"]) {
        match detail["type"].as_str() {
            Some("thinking") if detail["thinking"].is_string() => blocks.push(detail.clone()),
            Some("redacted_thinking") if required(detail, "data").is_ok() => {
                blocks.push(detail.clone())
            }
            Some("reasoning.text" | "reasoning.summary") if detail["signature"].is_null() => {
                let s = detail["text"]
                    .as_str()
                    .or_else(|| detail["summary"].as_str())
                    .context("invalid reasoning detail")?;
                blocks.push(json!({"type":"thinking","thinking":s}));
            }
            _ => bail!("cannot translate opaque reasoning detail"),
        }
    }
    if let Some(s) = text.filter(|s| !s.is_empty()) {
        if blocks.is_empty() {
            blocks.push(json!({"type":"thinking","thinking":s}));
        } else {
            let original: String = blocks
                .iter()
                .filter_map(|b| b["thinking"].as_str())
                .collect();
            ensure!(
                original == s,
                "reasoning text no longer matches original blocks"
            );
        }
    }
    for part in items(&msg["content"]) {
        if part["type"] == "thinking" || part["type"] == "redacted_thinking" {
            ensure!(
                text.is_none() && msg["reasoning_details"].is_null(),
                "ambiguous thinking blocks"
            );
            blocks.push(part.clone());
        } else if part != "" {
            blocks.push(content_part(part, true)?);
        }
    }
    if let Some(refusal) = msg["refusal"].as_str().filter(|s| !s.is_empty()) {
        blocks.push(text_block(refusal));
    }
    let mut ids = BTreeSet::new();
    for call in items(&msg["tool_calls"]) {
        ensure!(
            call["type"] == "function" && call["extra_content"].is_null(),
            "unsupported tool call type or signature"
        );
        let id = required(call, "id")?;
        ensure!(ids.insert(id), "duplicate tool call ID");
        let f = &call["function"];
        let args = match &f["arguments"] {
            Value::String(raw) => serde_json::from_str::<Value>(raw)
                .map_err(|_| anyhow::anyhow!("invalid tool arguments JSON"))?,
            Value::Object(_) => f["arguments"].clone(),
            _ => bail!("missing tool arguments"),
        };
        ensure!(args.is_object(), "tool arguments must be an object");
        blocks.push(json!({"type":"tool_use","id":id,"name":required(f,"name")?,"input":args}));
    }
    Ok(blocks)
}

fn messages_to_claude(messages: &[Value], result: &mut Value) -> Result<()> {
    let mut system = Vec::new();
    let mut turns: Vec<Value> = Vec::new();
    for msg in messages {
        let role = required(msg, "role")?;
        let blocks = match role {
            "system" | "developer" => {
                system.push(system_text(&msg["content"], false)?);
                continue;
            }
            "user" => items(&msg["content"])
                .iter()
                .map(|p| content_part(p, true))
                .collect::<Result<Vec<_>>>()?,
            "tool" => vec![
                json!({"type":"tool_result","tool_use_id":required(msg,"tool_call_id")?,
                "content":tool_result_content(&msg["content"],true,false)?,"is_error":msg["is_error"]==true}),
            ],
            "assistant" => assistant_blocks(msg)?,
            _ => bail!("unsupported Chat message role"),
        };
        ensure!(!blocks.is_empty(), "empty message content");
        let target = if role == "tool" { "user" } else { role };
        if let Some(last) = turns.last_mut().filter(|m| m["role"] == target) {
            last["content"]
                .as_array_mut()
                .context("invalid message content")?
                .extend(blocks);
        } else {
            turns.push(json!({"role":target,"content":blocks}));
        }
    }
    ensure!(!turns.is_empty(), "Messages requires a conversation");
    if !system.is_empty() {
        result["system"] = json!([text_block(&system.join("\n"))]);
    }
    result["messages"] = turns.into();
    Ok(())
}

fn message_to_chat(msg: &Value, response: bool) -> Result<Vec<Value>> {
    let role = if response {
        msg["role"].as_str().unwrap_or("assistant")
    } else {
        required(msg, "role")?
    };
    let assistant = role == "assistant";
    ensure!(
        assistant || (!response && role == "user"),
        "unsupported Messages role"
    );
    ensure!(
        response || !msg["content"].is_null(),
        "missing message content"
    );
    let mut messages = Vec::new();
    let mut text = Vec::new();
    let mut calls = Vec::new();
    let mut ids = BTreeSet::new();
    let mut reasoning = String::new();
    let mut details = Vec::new();
    for block in items(&msg["content"]) {
        match block["type"].as_str() {
            Some("tool_use") if assistant => {
                let id = required(block, "id")?;
                ensure!(ids.insert(id), "duplicate tool ID");
                ensure!(block["input"].is_object(), "expected tool input object");
                calls.push(json!({"type":"function","id":id,"function":{
                    "name":required(block,"name")?,"arguments":serde_json::to_string(&block["input"])?}}));
            }
            Some("tool_result") if !assistant => {
                let result =
                    tool_result_content(&block["content"], false, block["is_error"] == true)?;
                messages.push(json!({"role":"tool","content":result,"tool_call_id":required(block,"tool_use_id")?}));
            }
            Some("thinking" | "redacted_thinking") if assistant => {
                let redacted = block["type"] == "redacted_thinking";
                if !response {
                    ensure!(
                        !redacted && block["signature"].is_null(),
                        "signed or redacted history needs a native Messages route"
                    );
                }
                if redacted {
                    required(block, "data")?;
                } else {
                    reasoning.push_str(
                        block["thinking"]
                            .as_str()
                            .context("invalid thinking block")?,
                    );
                }
                if response {
                    details.push(block.clone());
                }
            }
            _ => text.push(content_part(block, false)?),
        }
    }
    if !text.is_empty() || messages.is_empty() {
        let mut out = json!({"role":role});
        out["content"] = if text.is_empty() && !calls.is_empty() {
            Value::Null
        } else {
            collapse(text, if response { "" } else { "\n" })
        };
        if !calls.is_empty() {
            out["tool_calls"] = calls.into();
        }
        if !reasoning.is_empty() {
            out["reasoning_content"] = reasoning.into();
        }
        if details
            .iter()
            .any(|d| d.get("signature").is_some() || d["type"] == "redacted_thinking")
        {
            out["reasoning_details"] = details.into();
        }
        messages.push(out);
    }
    Ok(messages)
}

const MAX_SAFE: u64 = 9_007_199_254_740_991;

fn count(raw: &Value, paths: &[&str]) -> Result<Option<u64>> {
    paths
        .iter()
        .find_map(|p| raw.pointer(p))
        .map(|v| {
            v.as_u64()
                .filter(|v| *v <= MAX_SAFE)
                .context("invalid token counter")
        })
        .transpose()
}

/// Chat counts cached input inside the prompt. Messages counts uncached,
/// read and creation tokens separately. TTL breakdowns are subsets of writes.
pub(crate) fn usage(raw: &Value, to_claude: bool) -> Result<Value> {
    ensure!(raw.is_object() || raw.is_null(), "invalid usage");
    let input = count(
        raw,
        if to_claude {
            &["/prompt_tokens", "/input_tokens"]
        } else {
            &["/input_tokens"]
        },
    )?
    .unwrap_or(0);
    let output = count(
        raw,
        if to_claude {
            &["/completion_tokens", "/output_tokens"]
        } else {
            &["/output_tokens"]
        },
    )?
    .unwrap_or(0);
    let read = count(
        raw,
        &[
            "/cache_read_input_tokens",
            "/prompt_tokens_details/cached_tokens",
            "/cached_tokens",
            "/prompt_cache_hit_tokens",
        ],
    )?
    .unwrap_or(0);
    let five = count(
        raw,
        &[
            "/cache_creation/ephemeral_5m_input_tokens",
            "/prompt_tokens_details/cache_creation_5m_tokens",
            "/cache_creation_5m_tokens",
        ],
    )?;
    let hour = count(
        raw,
        &[
            "/cache_creation/ephemeral_1h_input_tokens",
            "/prompt_tokens_details/cache_creation_1h_tokens",
            "/cache_creation_1h_tokens",
        ],
    )?;
    let split = five.unwrap_or(0) + hour.unwrap_or(0);
    let create = count(
        raw,
        &[
            "/cache_creation_input_tokens",
            "/prompt_tokens_details/cache_creation_tokens",
            "/cache_creation_tokens",
        ],
    )?
    .unwrap_or(split);
    let reasoning = count(
        raw,
        &[
            "/reasoning_tokens",
            "/completion_tokens_details/reasoning_tokens",
        ],
    )?;
    ensure!(
        create >= split && create <= MAX_SAFE && reasoning.unwrap_or(0) <= output,
        "inconsistent usage breakdown"
    );
    let mut out = if to_claude {
        let fresh = input
            .checked_sub(read + create)
            .context("cache tokens exceed prompt")?;
        let mut u = json!({"input_tokens":fresh,"output_tokens":output});
        if read > 0 {
            u["cache_read_input_tokens"] = read.into();
        }
        if create > 0 {
            u["cache_creation_input_tokens"] = create.into();
        }
        if let Some(n) = five {
            u["cache_creation"]["ephemeral_5m_input_tokens"] = n.into();
        }
        if let Some(n) = hour {
            u["cache_creation"]["ephemeral_1h_input_tokens"] = n.into();
        }
        if let Some(n) = reasoning {
            u["reasoning_tokens"] = n.into();
        }
        u
    } else {
        let prompt = input + read + create;
        ensure!(
            prompt + output <= MAX_SAFE,
            "usage exceeds safe integer range"
        );
        let mut u =
            json!({"prompt_tokens":prompt,"completion_tokens":output,"total_tokens":prompt+output});
        if read > 0 {
            u["prompt_tokens_details"]["cached_tokens"] = read.into();
        }
        if create > 0 {
            u["prompt_tokens_details"]["cache_creation_tokens"] = create.into();
        }
        if let Some(n) = five {
            u["prompt_tokens_details"]["cache_creation_5m_tokens"] = n.into();
        }
        if let Some(n) = hour {
            u["prompt_tokens_details"]["cache_creation_1h_tokens"] = n.into();
        }
        if let Some(n) = reasoning {
            u["completion_tokens_details"]["reasoning_tokens"] = n.into();
        }
        u
    };
    for key in ["usage_invalid", "estimated"] {
        if raw[key] == true {
            out[key] = true.into();
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chat_request() -> Value {
        json!({"model":"claude-opus-5-5","messages":[{"role":"user","content":"hello"}]})
    }

    #[test]
    fn native_round_trip_never_mutates_unknown_extensions() {
        let native =
            json!({"unrecognized":{"signature":"opaque"},"content":[{"type":"server_tool_use"}]});
        assert_eq!(request("anthropic", "claude", &native).unwrap(), native);
        assert_eq!(response("openai", "openai", &native).unwrap(), native);
        assert!(request("openai", "gemini", &native).is_err());
        assert!(response("openai-responses", "openai", &native).is_err());
    }

    #[test]
    fn messages_system_sampling_attribution_and_budget() {
        let input = json!({"model":"gpt-5.4","system":[{"type":"text","text":"x-anthropic-billing-header: private\nFirst"},
            {"type":"text","text":"Second"}],"max_tokens":23,"stream":false,
            "temperature":0.25,"metadata":{"user_id":"id-123"},"stop_sequences":["","end"],"top_p":0.85,
            "output_config":{"format":{"type":"json_schema","schema":{"type":"object"}},"effort":"high"},
            "messages":[{"role":"user","content":{"type":"text","text":"test"}}]});
        let chat = request("anthropic", "openai", &input).unwrap();
        assert_eq!(
            chat["messages"],
            json!([{"role":"system","content":"First\nSecond"},{"role":"user","content":"test"}])
        );
        assert_eq!(chat["max_completion_tokens"], 23);
        assert!(chat.get("max_tokens").is_none());
        assert_eq!(chat["stop"], json!(["end"]));
        assert_eq!(chat["user"], "id-123");
        assert_eq!(chat["reasoning_effort"], "high");
        assert_eq!(
            chat["response_format"]["json_schema"]["schema"],
            json!({"type":"object"})
        );
        let back = request("openai", "claude", &chat).unwrap();
        assert_eq!(back["output_config"], input["output_config"]);
        for key in ["metadata", "top_p", "max_tokens", "temperature", "stream"] {
            assert_eq!(back[key], input[key]);
        }
    }

    #[test]
    fn chat_prefers_modern_budget_and_keeps_developer_text_and_media() {
        let source = json!({"model":"claude-opus-5-5","max_tokens":120,"max_completion_tokens":7,"stop":"done","stream":true,
            "messages":[{"role":"developer","content":"one"},{"role":"system","content":[{"type":"text","text":"two"}]},
            {"role":"user","content":[{"type":"text","text":"see"},
                {"type":"image_url","image_url":{"url":"data:image/png;base64,AA=="}},
                {"type":"image_url","image_url":{"url":"https://example.invalid/x.jpg"}},
                {"type":"file","file":{"file_data":"data:application/pdf;base64,AQ=="}}]}]});
        let messages = request("openai", "claude", &source).unwrap();
        assert_eq!(messages["max_tokens"], 7);
        assert_eq!(messages["stream"], true);
        assert_eq!(messages["system"][0]["text"], "one\ntwo");
        assert_eq!(messages["stop_sequences"], json!(["done"]));
        assert_eq!(
            messages["messages"][0]["content"][1]["source"]["data"],
            "AA=="
        );
        assert_eq!(
            messages["messages"][0]["content"][2]["source"]["type"],
            "url"
        );
        assert_eq!(messages["messages"][0]["content"][3]["type"], "document");
        let back = request("claude", "openai", &messages).unwrap();
        assert_eq!(back["messages"][1], source["messages"][2]);
    }

    #[test]
    fn parallel_tool_calls_remain_paired_with_their_results() {
        let req = json!({"model":"claude-opus-5-5","parallel_tool_calls":true,
            "tools":[{"type":"function","function":{"name":"Lookup","description":"look up","parameters":{"type":"object","properties":{"q":{"type":"string"}}},"strict":true}}],
            "tool_choice":{"type":"function","function":{"name":"Lookup"}},
            "messages":[{"role":"user","content":"go"},
                {"role":"assistant","content":null,"tool_calls":[
                    {"type":"function","id":"id_A","function":{"name":"Lookup","arguments":"{\"q\":\"a\"}"}},
                    {"type":"function","id":"id_B","function":{"name":"Lookup","arguments":"{}"}}]},
                {"role":"tool","tool_call_id":"id_B","content":[{"type":"image_url","image_url":{"url":"https://example.invalid/b"}}]},
                {"role":"tool","tool_call_id":"id_A","content":"failed","is_error":true},
                {"role":"user","content":"continue"}]});
        let messages = request("openai", "claude", &req).unwrap();
        assert_eq!(messages["tools"][0]["strict"], true);
        assert_eq!(
            messages["tool_choice"],
            json!({"type":"tool","name":"Lookup","disable_parallel_tool_use":false})
        );
        assert_eq!(
            messages["messages"][1]["content"][0]["input"],
            json!({"q":"a"})
        );
        assert_eq!(messages["messages"][2]["content"][0]["tool_use_id"], "id_B");
        assert_eq!(messages["messages"][2]["content"][1]["is_error"], true);
        let back = request("claude", "openai", &messages).unwrap();
        assert_eq!(
            back["messages"][1]["tool_calls"],
            req["messages"][1]["tool_calls"]
        );
        assert_eq!(back["messages"][2], req["messages"][2]);
        assert_eq!(back["messages"][3]["content"], "[tool_error] failed");
        assert_eq!(back["messages"][4]["content"], "continue");
        for key in ["tool_choice", "parallel_tool_calls", "tools"] {
            assert_eq!(back[key], req[key]);
        }
    }

    #[test]
    fn signed_and_redacted_thinking_remain_opaque_in_client_history() {
        let original = json!({"id":"msg_a","type":"message","model":"claude-opus-5-5","role":"assistant",
            "content":[{"type":"thinking","thinking":"reason","signature":"opaque-signature"},
                {"type":"redacted_thinking","data":"hidden-payload"},{"type":"text","text":"answer"},
                {"type":"tool_use","id":"tool_X","name":"lookup","input":{"ü":2}}],
            "stop_reason":"tool_use","usage":{"input_tokens":17,"output_tokens":5}});
        let chat = response("anthropic", "openai", &original).unwrap();
        let message = &chat["choices"][0]["message"];
        assert_eq!(message["content"], "answer");
        assert_eq!(message["reasoning_content"], "reason");
        assert_eq!(
            message["reasoning_details"][0]["signature"],
            "opaque-signature"
        );
        assert_eq!(message["reasoning_details"][1]["data"], "hidden-payload");
        assert_eq!(chat["choices"][0]["finish_reason"], "tool_calls");
        let back = response("openai", "anthropic", &chat).unwrap();
        assert_eq!(back["content"], original["content"]);
        assert_eq!(back["id"], original["id"]);
        let mut history = json!({"model":"claude-opus-5-5","messages":[{"role":"user","content":"hi"},message,
            {"role":"tool","tool_call_id":"tool_X","content":"done"}]});
        let sent = request("openai", "claude", &history).unwrap();
        assert_eq!(sent["messages"][1]["content"], original["content"]);
        assert!(request("claude", "openai", &sent).is_err());
        history["messages"][1]["reasoning_content"] = "changed".into();
        assert!(request("openai", "claude", &history).is_err());
    }

    #[test]
    fn usage_preserves_cache_ttl_subsets_and_reasoning_without_double_counting() {
        let usage_raw = json!({"input_tokens":17,"output_tokens":9,"cache_read_input_tokens":11,
            "cache_creation_input_tokens":5,"cache_creation":{"ephemeral_5m_input_tokens":2,"ephemeral_1h_input_tokens":3},
            "reasoning_tokens":4});
        let chat = usage(&usage_raw, false).unwrap();
        assert_eq!(chat["prompt_tokens"], 33);
        assert_eq!(chat["total_tokens"], 42);
        assert_eq!(chat["completion_tokens_details"]["reasoning_tokens"], 4);
        assert_eq!(usage(&chat, true).unwrap(), usage_raw);
        assert!(usage(&json!({"input_tokens":-1}), false).is_err());
        assert!(usage(&json!({"prompt_tokens":3,"cached_tokens":4}), true).is_err());
        assert!(usage(&json!({"input_tokens":MAX_SAFE,"output_tokens":1}), false).is_err());
        assert!(usage(
            &json!({"cache_creation_input_tokens":3,"cache_creation_5m_tokens":5}),
            false
        )
        .is_err());
    }

    #[test]
    fn completion_stop_reasons_and_text_are_translated() {
        for (stop, finish) in [
            ("end_turn", "stop"),
            ("max_tokens", "length"),
            ("refusal", "content_filter"),
        ] {
            let body = json!({"type":"message","id":"msg_123","content":[{"type":"text","text":"a"},{"type":"text","text":"b"}],"stop_reason":stop});
            let chat = response("claude", "openai", &body).unwrap();
            assert_eq!(chat["choices"][0]["message"]["content"], "ab");
            assert_eq!(chat["choices"][0]["finish_reason"], finish);
            assert_eq!(
                response("openai", "claude", &chat).unwrap()["stop_reason"],
                stop
            );
        }
        let chat = response(
            "claude",
            "openai",
            &json!({"content":null,"stop_reason":"max_tokens"}),
        )
        .unwrap();
        assert_eq!(chat["choices"][0]["message"]["content"], "");
    }

    #[test]
    fn unsupported_or_invalid_content_fails_without_echoing_private_data() {
        for bad in [
            json!({"max_tokens":0}),
            json!({"max_completion_tokens":-1}),
            json!({"seed":1}),
            json!({"tools":[{"type":"web_search"}]}),
            json!({"n":2}),
            json!({"messages":[{"role":"tool","tool_call_id":"bad","content":"orphan"}]}),
            json!({"messages":[{"role":"user","content":[{"type":"input_audio","data":"private"}]}]}),
        ] {
            let mut req = chat_request();
            req.as_object_mut()
                .unwrap()
                .extend(bad.as_object().unwrap().clone());
            let err = request("openai", "claude", &req).unwrap_err().to_string();
            assert!(!err.contains("private"));
        }
        let malformed = json!({"choices":[{"message":{"role":"assistant","tool_calls":[{"id":"t","type":"function","function":{"name":"f","arguments":"private"}}]},"finish_reason":"tool_calls"}]});
        assert!(!response("openai", "claude", &malformed)
            .unwrap_err()
            .to_string()
            .contains("private"));
        assert!(response("openai", "claude", &json!({"choices":[{},{}]})).is_err());
        assert!(response(
            "openai",
            "claude",
            &json!({"choices":[{"delta":{"content":"test"}}]})
        )
        .is_err());
        assert!(response(
            "claude",
            "openai",
            &json!({"type":"content_block_delta","delta":{}})
        )
        .is_err());
    }
}
