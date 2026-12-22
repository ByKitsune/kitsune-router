use super::{array, text, BTreeSet, Value};

pub(super) const HARD: [&str; 4] = ["vision", "pdf", "audioInput", "videoInput"];
type Caps = BTreeSet<&'static str>;

fn mime(name: &str, found: &mut Caps) {
    if name.starts_with("image/") {
        found.insert("vision");
    } else if name.starts_with("audio/") {
        found.insert("audioInput");
    } else if name.starts_with("video/") {
        found.insert("videoInput");
    } else if name.starts_with("application/pdf") {
        found.insert("pdf");
    }
}

// Inspect only protocol-defined input locations, not arbitrary tool schemas,
// system prompts or the bytes of assistant-generated attachments.
fn inspect(v: &Value, found: &mut Caps) {
    if let Some(s) = v.as_str() {
        for reference in s.split("data:").skip(1) {
            mime(reference, found);
        }
        return;
    }
    if let Some(parts) = v.as_array() {
        for part in parts {
            inspect(part, found);
        }
        return;
    }
    if !v.is_object() {
        return;
    }
    let kind = text(&v["type"]).unwrap_or("");
    if kind == "function_call" {
        return;
    }
    if !matches!(kind, "tool_result" | "function_call_output")
        && matches!(
            text(&v["role"]),
            Some("assistant" | "model" | "system" | "developer")
        )
    {
        return;
    }
    if matches!(kind, "image_url" | "image" | "input_image")
        || !array(&v["images"]).is_empty()
        || !v["image_url"].is_null()
        || !v["image"].is_null()
    {
        found.insert("vision");
    }
    if matches!(kind, "input_audio" | "audio_url" | "audio")
        || !v["audio_url"].is_null()
        || !v["audio"].is_null()
    {
        found.insert("audioInput");
    }
    if matches!(kind, "input_video" | "video_url" | "video")
        || !v["video_url"].is_null()
        || !v["video"].is_null()
    {
        found.insert("videoInput");
    }
    if matches!(kind, "file" | "document" | "input_file") {
        let hint = text(&v["source"]["media_type"])
            .or_else(|| text(&v["file"]["file_data"]).and_then(|s| s.strip_prefix("data:")))
            .or_else(|| text(&v["file_data"]).and_then(|s| s.strip_prefix("data:")))
            .or_else(|| text(&v["source"]["data"]).and_then(|s| s.strip_prefix("data:")));
        mime(hint.unwrap_or("application/pdf"), found);
    }
    for key in ["inlineData", "inline_data", "fileData", "file_data"] {
        if let Some(hint) = text(&v[key]["mimeType"]).or_else(|| text(&v[key]["mime_type"])) {
            mime(hint, found);
        }
    }
    for item in array(&v["experimental_attachments"])
        .iter()
        .chain(array(&v["attachments"]))
    {
        if let Some(hint) = text(&item["contentType"])
            .or_else(|| text(&item["mediaType"]))
            .or_else(|| text(&item["url"]).and_then(|s| s.strip_prefix("data:")))
        {
            mime(hint, found);
        } else if !item["url"].is_null() || !item["data"].is_null() {
            found.insert("vision");
        }
    }
    for key in [
        "content",
        "output",
        "parts",
        "functionResponse",
        "response",
        "result",
    ] {
        if let Some(child) = v.get(key) {
            inspect(child, found);
        }
    }
}

pub(super) fn required(body: &Value) -> Caps {
    let mut found = Caps::new();
    for items in [
        &body["messages"],
        &body["input"],
        &body["contents"],
        &body["request"]["contents"],
    ] {
        inspect(items, &mut found);
    }
    for tool in array(&body["tools"]) {
        if tool["type"] == "function"
            || !tool["function"].is_null()
            || !tool["functionDeclarations"].is_null()
        {
            found.insert("tools");
        }
        let name = text(tool)
            .or_else(|| text(&tool["type"]))
            .or_else(|| text(&tool["function"]["name"]))
            .or_else(|| text(&tool["name"]));
        if matches!(
            name,
            Some("web_search" | "webSearch" | "googleSearch" | "google_search")
        ) || tool.get("googleSearch").is_some()
            || tool.get("google_search").is_some()
        {
            found.insert("search");
        }
    }
    found
}
