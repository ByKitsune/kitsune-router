const text = value => typeof value === "string" && !!value.trim();
const failed = value => value?.error || value?.type === "error" || value?.success === false || Number(value?.code) >= 400
  || (value?.status != null && ![0, "0", 200, "200", "completed"].includes(value.status));

function visible(parts) {
  return Array.isArray(parts) && !parts.some(part => failed(part) || part?.type === "refusal")
    && parts.some(part => (part?.type === "text" || part?.type === "output_text") && text(part.text));
}

// A parseable HTTP 200 envelope alone is not proof of a working inference
// route. Only local diagnostics leave these checks, never generated content.
export function checkReply(body, kind) {
  if (!body || failed(body)) return { error: "Provider returned an error instead of model output." };
  if (kind === "embedding") {
    const vector = body.data?.[0]?.embedding;
    return Array.isArray(body.data) && !failed(body.data[0]) && Array.isArray(vector) && vector.length && vector.every(Number.isFinite)
      ? {} : { error: "Provider returned no embedding data" };
  }
  if (kind === "image") {
    return Array.isArray(body.data) && body.data.some(item => !failed(item) && (text(item?.b64_json) || text(item?.url)))
      ? {} : { error: "Provider returned no image data for this model" };
  }
  if (kind === "stt") return text(body.text) ? {} : { error: "Provider returned no transcription text for this model" };
  const empty = { error: "Provider returned no completion text for this model" };
  if (kind === "messages") {
    return (!body.role || body.role === "assistant") && !["refusal", "error"].includes(body.stop_reason) && visible(body.content) ? {} : empty;
  }
  if (kind === "responses") {
    return !body.incomplete_details && Array.isArray(body.output) && !body.output.some(failed)
      && body.output.some(item => item?.type === "message" && (!item.role || item.role === "assistant") && visible(item.content)) ? {} : empty;
  }
  const choice = Array.isArray(body.choices) && body.choices[0];
  if (!choice) return { error: "Provider returned no completion choices for this model" };
  const message = choice.message;
  if (!failed(choice) && !failed(message) && !message?.refusal && (!message?.role || message.role === "assistant")
    && !["error", "content_filter"].includes(choice.finish_reason)) {
    if (text(message?.content) || visible(message?.content)) return {};
    if (choice.finish_reason === "length" && [message?.reasoning, message?.reasoning_content,
      message?.thinking, message?.thinking_content].some(text)) return { note: "reasoning-only response (length-limited)" };
  }
  return empty;
}
