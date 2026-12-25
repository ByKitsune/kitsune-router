import { OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { SSE_LIMITS } from "../../utils/sse.js";

// Chat gateways can return refusal parts alongside text rather than in the
// scalar refusal field. Never coerce unrecognized/opaque parts into prose.
export function chatTextFields(message) {
  if (!Array.isArray(message.content)) return message;
  const text = [];
  const refusals = [];
  for (const part of message.content) {
    if (typeof part === "string") text.push(part);
    else if (part?.type === RESPONSES_ITEM.REFUSAL) {
      const value = part.refusal ?? part.text;
      if (typeof value === "string") refusals.push(value);
    } else if ((part?.type === OPENAI_BLOCK.TEXT || part?.type === RESPONSES_ITEM.OUTPUT_TEXT) && typeof part.text === "string") {
      text.push(part.text);
    }
  }
  return { content: text.join(""), refusal: message.refusal || refusals.join("") };
}

// Text and reasoning have independent item spaces. A compatible upstream can
// announce an item with both keys, then omit one or both on later deltas.
export function responsesItemParts(lane, value, action) {
  const byId = lane.byId ??= new Map();
  const byIndex = lane.byIndex ??= new Map();
  const unindexed = lane.unindexed ??= new Set();
  const open = lane.open ??= new Set();
  const id = value.item?.id ?? value.item_id;
  let index = value.output_index;
  let item;
  if (id == null && index == null) {
    if (open.size === 1 && action !== "start") item = open.values().next().value;
    else if (open.size > 1) return lane.unattributed ??= new Map();
    else index = 0;
  }
  if (id != null) item = byId.get(id);
  if (!item && index != null) {
    const indexed = byIndex.get(index);
    // A compacted terminal array can reuse a sparse index from another item.
    if (indexed && (id == null || indexed.id == null || indexed.id === id)) item = indexed;
    if (!item && id == null && unindexed.size === 1) item = unindexed.values().next().value;
  }
  if (!item) {
    if ((lane.count ?? 0) >= SSE_LIMITS.outputItems) throw new RangeError("Upstream Responses output exceeds limit");
    lane.count = (lane.count ?? 0) + 1;
    item = { parts: new Map() };
  }
  if (id != null && item.id == null) {
    item.id = id;
    byId.set(id, item);
    if (item.index == null && index == null) unindexed.add(item);
  }
  if (index != null && item.index == null) {
    item.index = index;
    byIndex.set(index, item);
    unindexed.delete(item);
  }
  if (action === "done") open.delete(item);
  else if (id != null || value.output_index != null) open.add(item);
  return item.parts;
}

// Done frames repeat full text; only their unseen suffix belongs on a delta wire.
// Keep ownership per item and part, not by text value (equal text can be distinct).
export function captureResponsesText(chunk, state) {
  const data = chunk?.data || chunk;
  const type = data?.type || chunk?.event;
  const output = [];
  const partsFor = (value, action) => responsesItemParts(state.responsesText ??= {}, value, action);
  const capture = (parts, kind, index, text, snapshot) => {
    if (typeof text !== "string" || !text) return;
    const key = `${kind}:${index ?? 0}`;
    const length = parts.get(key) || 0;
    if (snapshot && text.length <= length) return;
    parts.set(key, snapshot ? text.length : length + text.length);
    output.push({ type: kind, text: snapshot ? text.slice(length) : text });
  };
  const capturePart = (parts, part, index) => {
    if (part?.type === RESPONSES_ITEM.OUTPUT_TEXT) capture(parts, part.type, index, part.text, true);
    else if (part?.type === RESPONSES_ITEM.REFUSAL) capture(parts, part.type, index, part.refusal, true);
  };
  const captureItem = (value) => {
    const { item } = value;
    if (item?.type !== RESPONSES_ITEM.MESSAGE) return;
    const parts = partsFor(value, "done");
    for (const [index, part] of (Array.isArray(item.content) ? item.content : []).entries()) capturePart(parts, part, index);
  };
  if (type === "response.output_item.added" && data.item?.type === RESPONSES_ITEM.MESSAGE) {
    partsFor(data, "start");
  } else if (type === "response.content_part.added" &&
      (data.part?.type === RESPONSES_ITEM.OUTPUT_TEXT || data.part?.type === RESPONSES_ITEM.REFUSAL)) {
    partsFor(data);
  } else if (type === "response.output_text.delta" || type === "response.refusal.delta") {
    const parts = partsFor(data);
    capture(parts, type === "response.refusal.delta" ? RESPONSES_ITEM.REFUSAL : RESPONSES_ITEM.OUTPUT_TEXT, data.content_index, data.delta, false);
  } else if (type === "response.output_text.done" || type === "response.refusal.done") {
    const refusal = type === "response.refusal.done";
    capture(partsFor(data), refusal ? RESPONSES_ITEM.REFUSAL : RESPONSES_ITEM.OUTPUT_TEXT, data.content_index, refusal ? data.refusal : data.text, true);
  } else if (type === "response.content_part.done" &&
      (data.part?.type === RESPONSES_ITEM.OUTPUT_TEXT || data.part?.type === RESPONSES_ITEM.REFUSAL)) {
    capturePart(partsFor(data), data.part, data.content_index);
  } else if (type === "response.output_item.done") {
    captureItem(data);
  } else if (["response.completed", "response.done", "response.incomplete"].includes(type)) {
    for (const [index, item] of (Array.isArray(data.response?.output) ? data.response.output : []).entries()) captureItem({ item, output_index: index });
  }
  return output;
}
