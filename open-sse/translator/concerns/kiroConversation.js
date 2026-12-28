import {
  KIRO_TOOL_DESCRIPTION_MAX_LENGTH,
  KIRO_TOOL_ID_MAX_LENGTH,
  KIRO_TOOL_NAME_MAX_LENGTH,
} from "../../config/kiroConstants.js";
import { cloneRequestBody as clone } from "../../utils/requestBody.js";
import { parseChatToolInput } from "../../utils/chatToolCalls.js";

const TOOL_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

/**
 * Kiro rejects user turns with empty `content`, so a turn that only carries
 * tool results needs placeholder text. It must not read like a user
 * instruction: with "continue", models answer the word itself ("Nothing in
 * progress to continue") and drop the task they were in the middle of.
 */
export const KIRO_TOOL_RESULTS_PLACEHOLDER = "Tool results provided.";
export const KIRO_EMPTY_USER_PLACEHOLDER = "continue";

/** Placeholder content for a user turn with no text of its own. */
export function kiroEmptyUserContent(hasToolResults, hasImages = false) {
  if (hasToolResults) return KIRO_TOOL_RESULTS_PLACEHOLDER;
  return hasImages ? "Images provided." : KIRO_EMPTY_USER_PLACEHOLDER;
}
const TOOL_NAME_PATTERN = /[^a-zA-Z0-9_-]/g;

function text(value) {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function appendText(target, extra) {
  if (!extra) return;
  target.content = target.content ? `${target.content}\n\n${extra}` : extra;
}

function trimCodePoints(value, limit) {
  if (value.length <= limit) return value;
  let offset = 0;
  for (let i = 0; i < limit && offset < value.length; i++) offset += value.codePointAt(offset) > 0xffff ? 2 : 1;
  return value.slice(0, offset);
}

function uniqueName(rawName, usedNames) {
  // Valid names are reserved before allocating aliases. Otherwise a sanitized
  // name can capture another declared tool on a second restoration pass.
  if (rawName.length <= KIRO_TOOL_NAME_MAX_LENGTH && TOOL_ID_PATTERN.test(rawName)) return rawName;
  const base = rawName.trim().replace(TOOL_NAME_PATTERN, "_").slice(0, KIRO_TOOL_NAME_MAX_LENGTH);
  let candidate = base;
  let suffix = 2;
  while (usedNames.has(candidate)) {
    const tail = `_${suffix++}`;
    candidate = `${base.slice(0, KIRO_TOOL_NAME_MAX_LENGTH - tail.length)}${tail}`;
  }
  usedNames.add(candidate);
  return candidate;
}

const UNSUPPORTED_KIRO_KEYWORDS = new Set([
  "additionalProperties",
  "$schema",
  "$id",
  "$defs",
  "definitions",
  "$ref",
  "$comment",
  "title",
  "default",
  "examples",
  "const",
  "deprecated",
  "readOnly",
  "writeOnly",
  "unevaluatedProperties",
  "unevaluatedItems",
  "if",
  "then",
  "else",
]);

// Traverse only schema positions. Map keys (including "additionalProperties"
// and "__proto__") and literal data in enums/extensions are not keywords.
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "dependentSchemas", "dependencies"]);
const SUBSCHEMAS = new Set(["items", "prefixItems", "additionalItems", "contains", "propertyNames", "not"]);

function cleanSchemaValue(schema) {
  if (Array.isArray(schema)) return schema.map(cleanSchemaValue);
  if (!schema || typeof schema !== "object") return schema;
  let result = {};
  for (const [key, child] of Object.entries(schema)) {
    if (UNSUPPORTED_KIRO_KEYWORDS.has(key) || key === "allOf" || key === "anyOf" || key === "oneOf") continue;
    if (key === "required" && Array.isArray(child) && !child.length) continue;
    if (SCHEMA_MAPS.has(key) && child && typeof child === "object" && !Array.isArray(child)) {
      result[key] = Object.fromEntries(Object.entries(child).map(([name, value]) => [name, cleanSchemaValue(value)]));
    } else if (SUBSCHEMAS.has(key)) {
      result[key] = cleanSchemaValue(child);
    } else if (key === "type" && Array.isArray(child)) {
      result.type = child.find(type => type !== "null") ?? "string";
    } else if (key !== "__proto__") {
      result[key] = clone(child);
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      if (!branch || typeof branch !== "object") continue;
      const part = cleanSchemaValue(branch);
      const properties = part.properties && { ...result.properties, ...part.properties };
      const required = Array.isArray(part.required) && [...(result.required || []), ...part.required];
      result = { ...part, ...result };
      if (properties) result.properties = properties;
      if (required) result.required = required;
    }
  }
  for (const choices of [schema.anyOf, schema.oneOf]) {
    if (!Array.isArray(choices)) continue;
    const branches = choices.filter(item => item && typeof item === "object" && item.type !== "null");
    if (!branches.length) continue;
    // Flatten object alternatives without erasing sibling parameters or
    // making a branch-specific field mandatory in every other alternative.
    if (branches.every(item => item.type === "object" || item.properties)) {
      let required;
      const properties = Object.assign(Object.create(null), result.properties);
      for (const branch of branches) {
        const part = cleanSchemaValue(branch);
        for (const [key, value] of Object.entries(part.properties || {})) {
          if (!Object.hasOwn(properties, key)) properties[key] = value;
        }
        const names = new Set(Array.isArray(part.required) ? part.required : []);
        required = required ? required.filter(name => names.has(name)) : [...names];
        if (!result.description && part.description) result.description = part.description;
      }
      result.type ||= "object";
      result.properties = properties;
      if (required.length) result.required = [...new Set([...(result.required || []), ...required])];
    } else {
      const selected = branches.find(item => item.type) ?? branches[0];
      result = { ...result, ...cleanSchemaValue(selected) };
    }
  }
  return result;
}

function normalizeRootSchema(schema) {
  const cleaned = schema && typeof schema === "object" && !Array.isArray(schema) ? cleanSchemaValue(schema) : {};
  cleaned.type = "object";
  if (!cleaned.properties || typeof cleaned.properties !== "object" || Array.isArray(cleaned.properties)) {
    cleaned.properties = {};
  }
  if (Array.isArray(cleaned.required)) {
    cleaned.required = [...new Set(cleaned.required.filter(
      (name) => typeof name === "string" && Object.hasOwn(cleaned.properties, name)
    ))];
    if (cleaned.required.length === 0) delete cleaned.required;
  }
  return cleaned;
}

/** Normalize OpenAI- or Claude-shaped tool definitions into Kiro tool specs. */
export function normalizeKiroToolSpecs(tools) {
  const specs = [];
  const nameMap = new Map();
  const usedNames = new Set();
  if (!Array.isArray(tools)) return { specs, nameMap };
  for (const tool of tools) {
    const name = tool?.function?.name ?? tool?.name;
    if (typeof name === "string" && name.length <= KIRO_TOOL_NAME_MAX_LENGTH && TOOL_ID_PATTERN.test(name)) usedNames.add(name);
  }

  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue;
    const rawName = tool.function?.name ?? tool.name;
    if (typeof rawName !== "string" || !rawName.trim()) continue;

    // A repeated definition with the same source name describes the same tool.
    if (nameMap.has(rawName)) continue;
    const name = uniqueName(rawName, usedNames);
    nameMap.set(rawName, name);

    const rawDescription = tool.function?.description ?? tool.description ?? `Tool: ${rawName}`;
    const description = trimCodePoints(
      String(rawDescription || `Tool: ${rawName}`),
      KIRO_TOOL_DESCRIPTION_MAX_LENGTH
    );
    const schema = tool.function?.parameters ?? tool.parameters ?? tool.input_schema ?? {};
    specs.push({
      toolSpecification: {
        name,
        description,
        inputSchema: { json: normalizeRootSchema(schema) },
      },
    });
  }

  return { specs, nameMap };
}

function toolCallText(toolUse) {
  return `[Tool call: ${toolUse?.name || "unknown"}(${text(toolUse?.input)})]`;
}

function toolResultText(toolResult) {
  const content = Array.isArray(toolResult?.content)
    ? toolResult.content.map((part) => text(part?.text ?? part)).filter(Boolean).join("\n")
    : text(toolResult?.content);
  return `[Tool result${toolResult?.status === "error" ? " (error)" : ""}: ${content}]`;
}

function mergeUser(target, source) {
  appendText(target, source.content);
  if (Array.isArray(source.images) && source.images.length > 0) {
    target.images = [...(target.images || []), ...source.images];
  }
  const results = source.userInputMessageContext?.toolResults;
  if (Array.isArray(results) && results.length > 0) {
    target.userInputMessageContext ||= {};
    target.userInputMessageContext.toolResults = [
      ...(target.userInputMessageContext.toolResults || []),
      ...results,
    ];
  }
}

function mergeAssistant(target, source) {
  appendText(target, source.content);
  if (Array.isArray(source.toolUses) && source.toolUses.length > 0) {
    target.toolUses = [...(target.toolUses || []), ...source.toolUses];
  }
}

function normalizeTurns(history, currentMessage, modelId) {
  const rawTurns = [...(Array.isArray(history) ? history : [])];
  if (currentMessage) rawTurns.push(currentMessage);
  const turns = [];

  for (const raw of rawTurns) {
    const isUser = !!raw?.userInputMessage;
    const isAssistant = !!raw?.assistantResponseMessage;
    if (isUser === isAssistant) continue;

    const turn = isUser
      ? { userInputMessage: clone(raw.userInputMessage) }
      : { assistantResponseMessage: clone(raw.assistantResponseMessage) };
    const previous = turns[turns.length - 1];
    if (turn.userInputMessage && previous?.userInputMessage) {
      mergeUser(previous.userInputMessage, turn.userInputMessage);
    } else if (turn.assistantResponseMessage && previous?.assistantResponseMessage) {
      mergeAssistant(previous.assistantResponseMessage, turn.assistantResponseMessage);
    } else {
      turns.push(turn);
    }
  }

  if (turns[0]?.assistantResponseMessage) {
    turns.unshift({ userInputMessage: { content: "continue", modelId } });
  }
  if (turns.length === 0 || turns[turns.length - 1]?.assistantResponseMessage) {
    turns.push({ userInputMessage: { content: "continue", modelId } });
  }

  for (const turn of turns) {
    if (turn.userInputMessage) {
      turn.userInputMessage.content = text(turn.userInputMessage.content).trim()
        || kiroEmptyUserContent(turn.userInputMessage.userInputMessageContext?.toolResults?.length > 0, turn.userInputMessage.images?.length > 0);
      turn.userInputMessage.modelId ||= modelId;
      if (turn.userInputMessage.userInputMessageContext?.tools) {
        delete turn.userInputMessage.userInputMessageContext.tools;
      }
    } else {
      turn.assistantResponseMessage.content =
        text(turn.assistantResponseMessage.content).trim() || "...";
    }
  }
  return turns;
}

function rawId(value) {
  return typeof value === "string" ? value : "";
}

function reserveToolId(value, turnIndex, callIndex, name, usedIds) {
  const sanitized = rawId(value).replace(/[^a-zA-Z0-9_-]/g, "");
  const generated = `call_msg${turnIndex}_tc${callIndex}_${name || "tool"}`;
  const base = trimCodePoints(
    TOOL_ID_PATTERN.test(sanitized) && sanitized ? sanitized : generated,
    KIRO_TOOL_ID_MAX_LENGTH
  );
  let candidate = base;
  let suffix = usedIds.get(base) ?? 2;
  while (usedIds.has(candidate)) {
    const tail = `_${suffix++}`;
    candidate = `${base.slice(0, KIRO_TOOL_ID_MAX_LENGTH - tail.length)}${tail}`;
  }
  usedIds.set(base, suffix);
  if (candidate !== base) usedIds.set(candidate, 2);
  return candidate;
}

function normalizeToolResult(result) {
  const parts = Array.isArray(result?.content) ? result.content : [result?.content];
  const content = [];
  for (const part of parts) {
    const value = text(part && typeof part === "object" && Object.hasOwn(part, "text") ? part.text : part);
    if (value.trim()) content.push({ text: value });
  }
  // An actual empty or image-only result is not a missing result. Preserve
  // its ID and error status without sending an empty Kiro text member.
  return {
    toolUseId: rawId(result?.toolUseId),
    status: result?.status === "error" ? "error" : "success",
    content: content.length ? content : [{ text: "[No text output]" }],
  };
}

function flattenResults(userMessage, results) {
  for (const result of results) appendText(userMessage, toolResultText(result));
}

function cleanUserContext(userMessage) {
  const context = userMessage.userInputMessageContext;
  if (!context) return;
  if (!context.toolResults?.length) delete context.toolResults;
  if (!context.tools?.length) delete context.tools;
  if (Object.keys(context).length === 0) delete userMessage.userInputMessageContext;
}

function reconcileToolPair(assistant, user, turnIndex, nameMap, specNames, usedIds, repairs) {
  const calls = Array.isArray(assistant.toolUses) ? assistant.toolUses : [];
  const results = Array.isArray(user.userInputMessageContext?.toolResults)
    ? user.userInputMessageContext.toolResults.map(normalizeToolResult)
    : [];
  if (calls.length === 0) {
    if (results.length > 0) {
      flattenResults(user, results);
      repairs.orphanResults += results.length;
    }
    if (user.userInputMessageContext) delete user.userInputMessageContext.toolResults;
    cleanUserContext(user);
    return;
  }

  const callQueues = new Map();
  const callRecords = calls.map((call, callIndex) => {
    const key = rawId(call?.toolUseId);
    // An undeclared historical name must not capture another tool's wire alias.
    const mappedName = nameMap.size ? nameMap.get(call?.name) : call?.name;
    const input = parseChatToolInput(call?.input);
    const record = { call, callIndex, key, mappedName, input, result: null };
    if (key.trim()) {
      let queue = callQueues.get(key);
      if (!queue) callQueues.set(key, queue = { records: [], next: 0 });
      queue.records.push(record);
    }
    return record;
  });

  const orphanResults = [];
  for (const result of results) {
    const queue = callQueues.get(result.toolUseId);
    const record = queue?.records[queue.next++];
    if (record) record.result = result;
    else orphanResults.push(result);
  }

  const keptCalls = [];
  const keptResults = [];
  for (const record of callRecords) {
    const hasSpec = typeof record.mappedName === "string" && specNames.has(record.mappedName);
    const valid = !!record.result && hasSpec && record.input !== null;
    if (!valid) {
      appendText(assistant, toolCallText({ name: record.call?.name, input: record.call?.input }));
      repairs.missingResults += record.result ? 0 : 1;
      repairs.invalidToolUses += hasSpec && record.input !== null ? 0 : 1;
      if (record.result) {
        flattenResults(user, [record.result]);
        repairs.orphanResults++;
      }
      continue;
    }

    const toolUseId = reserveToolId(
      record.key,
      turnIndex,
      record.callIndex,
      record.mappedName,
      usedIds
    );
    keptCalls.push({
      toolUseId,
      name: record.mappedName,
      input: record.input,
    });
    keptResults.push({ ...record.result, toolUseId });
  }

  if (orphanResults.length > 0) {
    flattenResults(user, orphanResults);
    repairs.orphanResults += orphanResults.length;
  }

  if (keptCalls.length > 0) assistant.toolUses = keptCalls;
  else delete assistant.toolUses;
  user.userInputMessageContext ||= {};
  if (keptResults.length > 0) user.userInputMessageContext.toolResults = keptResults;
  else delete user.userInputMessageContext.toolResults;
  cleanUserContext(user);
}

/** Validate the final Kiro wire conversation without mutating it. */
export function validateKiroConversation(history, currentMessage, toolSpecs = []) {
  const errors = [];
  const turns = [...(history || []), currentMessage].filter(Boolean);
  const specNames = new Set(toolSpecs.map((spec) => spec?.toolSpecification?.name).filter(Boolean));
  const usedIds = new Set();

  for (let index = 0; index < turns.length; index++) {
    const expectedUser = index % 2 === 0;
    const isUser = !!turns[index]?.userInputMessage;
    if (isUser !== expectedUser) errors.push(`role:${index}`);
    if (!isUser) {
      const calls = turns[index].assistantResponseMessage?.toolUses || [];
      const results = turns[index + 1]?.userInputMessage?.userInputMessageContext?.toolResults || [];
      const resultIds = new Set(results.map((result) => result.toolUseId));
      if (calls.length !== results.length || calls.some((call) => !resultIds.has(call.toolUseId))) {
        errors.push(`pair:${index}`);
      }
      for (const call of calls) {
        if (!call.toolUseId || usedIds.has(call.toolUseId)) errors.push(`id:${index}`);
        usedIds.add(call.toolUseId);
        if (!specNames.has(call.name)) errors.push(`spec:${index}`);
      }
    } else if (index === 0) {
      const results = turns[index].userInputMessage?.userInputMessageContext?.toolResults;
      if (results?.length) errors.push("orphan:0");
    }
  }
  if (!currentMessage?.userInputMessage?.content) errors.push("current");
  return { valid: errors.length === 0, errors };
}

function flattenAllStructuredTools(turns, repairs) {
  for (const turn of turns) {
    if (turn.assistantResponseMessage?.toolUses?.length) {
      for (const call of turn.assistantResponseMessage.toolUses) {
        appendText(turn.assistantResponseMessage, toolCallText(call));
      }
      repairs.invalidToolUses += turn.assistantResponseMessage.toolUses.length;
      delete turn.assistantResponseMessage.toolUses;
    }
    const user = turn.userInputMessage;
    const results = user?.userInputMessageContext?.toolResults;
    if (results?.length) {
      flattenResults(user, results);
      repairs.orphanResults += results.length;
      delete user.userInputMessageContext.toolResults;
      cleanUserContext(user);
    }
  }
}

/**
 * Produce a strict Kiro conversation: alternating turns, current user message,
 * adjacent one-to-one tool use/result pairs, and tool specs only on currentMessage.
 */
export function canonicalizeKiroConversation({
  history,
  currentMessage,
  modelId,
  toolSpecs = [],
  nameMap = new Map(),
} = {}) {
  const turns = normalizeTurns(history, currentMessage, modelId);
  const repairs = { missingResults: 0, orphanResults: 0, invalidToolUses: 0 };
  const specNames = new Set(toolSpecs.map((spec) => spec?.toolSpecification?.name).filter(Boolean));
  const usedIds = new Map();

  for (let index = 0; index < turns.length; index += 2) {
    const user = turns[index].userInputMessage;
    if (index === 0) {
      const leadingResults = user.userInputMessageContext?.toolResults || [];
      if (leadingResults.length > 0) {
        flattenResults(user, leadingResults);
        repairs.orphanResults += leadingResults.length;
        delete user.userInputMessageContext.toolResults;
        cleanUserContext(user);
      }
    }
    const assistant = turns[index + 1]?.assistantResponseMessage;
    const nextUser = turns[index + 2]?.userInputMessage;
    if (assistant && nextUser) {
      reconcileToolPair(assistant, nextUser, index + 1, nameMap, specNames, usedIds, repairs);
    }
  }

  const finalCurrent = turns[turns.length - 1];
  finalCurrent.userInputMessage.userInputMessageContext ||= {};
  if (toolSpecs.length > 0) {
    finalCurrent.userInputMessage.userInputMessageContext.tools = clone(toolSpecs);
  }
  cleanUserContext(finalCurrent.userInputMessage);

  let finalHistory = turns.slice(0, -1);
  let validation = validateKiroConversation(finalHistory, finalCurrent, toolSpecs);
  if (!validation.valid) {
    flattenAllStructuredTools(turns, repairs);
    finalHistory = turns.slice(0, -1);
    validation = validateKiroConversation(finalHistory, finalCurrent, toolSpecs);
  }

  return {
    history: finalHistory,
    currentMessage: finalCurrent,
    repairs,
    valid: validation.valid,
    errors: validation.errors,
  };
}
