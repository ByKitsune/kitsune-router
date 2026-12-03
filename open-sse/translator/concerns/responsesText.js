import { RESPONSES_ITEM } from "../schema/index.js";

// Done frames repeat full text; only their unseen suffix belongs on a delta wire.
// Keep ownership per item and part, not by text value (equal text can be distinct).
export function captureResponsesText(chunk, state) {
  const data = chunk?.data || chunk;
  const type = chunk?.event || data?.type;
  const items = state.responsesTextItems ??= new Map();
  const unindexed = state.responsesTextUnindexed ??= new Set();
  const openItems = state.responsesTextOpenItems ??= new Set();
  const output = [];
  const partsFor = (value, allowUnkeyed = false) => {
    const id = value.item?.id ?? value.item_id;
    if (allowUnkeyed && id == null && value.output_index == null) {
      if (openItems.size === 1) return openItems.values().next().value;
      // With several open messages there is no evidence for assigning this
      // text to a particular item. Keep it separate from their snapshots.
      if (openItems.size > 1) return state.responsesTextUnattributed ??= new Map();
    }
    const idKey = id == null ? null : `id:${id}`;
    const indexKey = value.output_index == null ? (idKey ? null : "index:0") : `index:${value.output_index}`;
    const knownId = idKey && items.get(idKey);
    const parts = knownId || (indexKey && items.get(indexKey)) ||
      (!idKey && indexKey && unindexed.size === 1 ? unindexed.values().next().value : null) || new Map();
    if (idKey) items.set(idKey, parts);
    if (indexKey) { items.set(indexKey, parts); unindexed.delete(parts); }
    else if (idKey && !knownId) unindexed.add(parts);
    return parts;
  };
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
    const parts = partsFor(value, true);
    for (const [index, part] of (Array.isArray(item.content) ? item.content : []).entries()) capturePart(parts, part, index);
    openItems.delete(parts);
  };
  if (type === "response.output_item.added" && data.item?.type === RESPONSES_ITEM.MESSAGE) {
    openItems.add(partsFor(data));
  } else if (type === "response.output_text.delta" || type === "response.refusal.delta") {
    const parts = partsFor(data, true);
    if (data.item_id != null || data.output_index != null) openItems.add(parts);
    capture(parts, type === "response.refusal.delta" ? RESPONSES_ITEM.REFUSAL : RESPONSES_ITEM.OUTPUT_TEXT, data.content_index, data.delta, false);
  } else if (type === "response.output_text.done" || type === "response.refusal.done") {
    const refusal = type === "response.refusal.done";
    capture(partsFor(data, true), refusal ? RESPONSES_ITEM.REFUSAL : RESPONSES_ITEM.OUTPUT_TEXT, data.content_index, refusal ? data.refusal : data.text, true);
  } else if (type === "response.content_part.done") {
    capturePart(partsFor(data, true), data.part, data.content_index);
  } else if (type === "response.output_item.done") {
    captureItem(data);
  } else if (["response.completed", "response.done", "response.incomplete"].includes(type)) {
    for (const [index, item] of (Array.isArray(data.response?.output) ? data.response.output : []).entries()) captureItem({ item, output_index: index });
  }
  return output;
}
