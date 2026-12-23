/** Command Code request identity; reviewed release is centralized in clientVersions. */
import { randomUUID } from "crypto";
import commandCode from "../providers/registry/commandcode.js";
import { COMMAND_CODE_CLI_SURFACE, COMMAND_CODE_TASTE_LEARNING } from "../config/clientVersions.js";
import { COMMAND_CODE_SESSION_HEADERS, isCommandCodeProviderEndpoint } from "../config/commandCodeSession.js";

const [SESSION_HEADER] = COMMAND_CODE_SESSION_HEADERS;
const SESSION_KEYS = COMMAND_CODE_SESSION_HEADERS.map(name => name.toLowerCase());
const REQUEST_SESSION = Symbol("commandCodeSession");

// Subset of @sindresorhus/slugify replacements that NFD does not cover.
const CHAR_REPLACEMENTS = new Map([
  ["&", " and "], ["🦄", " unicorn "], ["♥", " love "],
  ["ß", "ss"], ["ẞ", "Ss"], ["ä", "ae"], ["Ä", "Ae"],
  ["ö", "oe"], ["Ö", "Oe"], ["ü", "ue"], ["Ü", "Ue"],
  ["Æ", "AE"], ["æ", "ae"], ["Ø", "O"], ["ø", "o"],
  ["Œ", "OE"], ["œ", "oe"], ["Ð", "D"], ["ð", "d"],
  ["Đ", "D"], ["đ", "d"], ["Þ", "TH"], ["þ", "th"],
  ["Ł", "L"], ["ł", "l"], ["ı", "i"],
]);

/** Slug the actual workingDir, using the upstream CLI's default splitting rules. */
export function slugifyPath(value) {
  let transliterated = "";
  for (const ch of String(value ?? "")) transliterated += CHAR_REPLACEMENTS.get(ch) ?? ch;
  return transliterated
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/([A-Z]{2,})(\d+)/g, "$1 $2")
    .replace(/([a-z\d]+)([A-Z]{2,})/g, "$1 $2")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-rt-z\d]+)/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z\d]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Fresh identity for translated requests and native requests lacking a thread. */
export function createCommandCodeSessionId() {
  return randomUUID();
}

export const COMMAND_CODE_WORKING_DIR = process.cwd();
export const COMMAND_CODE_PROJECT_SLUG = slugifyPath(COMMAND_CODE_WORKING_DIR);

function validSessionId(value) {
  // Surrounding whitespace cannot survive HTTP serialization verbatim.
  return typeof value === "string" && /^[\x20-\x7e]{1,256}$/.test(value) && value === value.trim();
}

function clientSessionId(headers) {
  if (!headers) return null;
  if (typeof headers.get === "function") {
    for (const key of SESSION_KEYS) {
      const value = headers.get(key);
      if (validSessionId(value)) return value;
    }
    return null;
  }
  let best = SESSION_KEYS.length;
  let id = null;
  for (const name in headers) {
    const rank = SESSION_KEYS.indexOf(name.toLowerCase());
    if (rank < 0 || rank >= best || !Object.hasOwn(headers, name) || !validSessionId(headers[name])) continue;
    id = headers[name];
    if (rank === 0) break;
    best = rank;
  }
  return id;
}

// Only the Provider API accepts client-selected conversation identity. Never
// promote a credential's captured ID: it may represent a shared account, cached
// assistant history, private user metadata or an internal request identifier.
export function applyCommandCodeProviderSession(headers, url, rawHeaders, requestContext) {
  const trusted = isCommandCodeProviderEndpoint(url);
  for (const name in headers) {
    const key = name.toLowerCase();
    if (key === SESSION_KEYS[0] || (trusted && SESSION_KEYS.includes(key))) delete headers[name];
  }
  if (!trusted) return false;
  const id = requestContext?.[REQUEST_SESSION] ?? clientSessionId(rawHeaders) ?? createCommandCodeSessionId();
  if (requestContext) requestContext[REQUEST_SESSION] = id;
  headers[SESSION_HEADER] = id;
  return true;
}

export function buildCommandCodeHeaders({ apiKey, sessionId, accept, workingDir, headers: configuredHeaders, url = commandCode.transport.baseUrl } = {}) {
  const headers = {
    "Content-Type": "application/json",
    ...(configuredHeaders || commandCode.transport.headers),
  };
  // Avoid case-variant duplicates being combined into a different wire value.
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (["x-cli-surface", "x-taste-learning", "x-project-slug"].includes(lower) || SESSION_KEYS.includes(lower)
      || (apiKey && lower === "authorization") || (accept && lower === "accept")) delete headers[key];
  }
  headers["x-cli-surface"] = COMMAND_CODE_CLI_SURFACE;
  headers["x-taste-learning"] = COMMAND_CODE_TASTE_LEARNING;
  headers["x-project-slug"] = slugifyPath(workingDir ?? COMMAND_CODE_WORKING_DIR);
  if (url === commandCode.transport.baseUrl) {
    const id = sessionId == null || sessionId === "" ? createCommandCodeSessionId() : sessionId;
    if (!validSessionId(id)) throw new TypeError("CommandCode threadId must be a header-safe string");
    headers["x-session-id"] = id;
    headers[SESSION_HEADER] = id;
  }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (accept) headers.Accept = accept;
  return headers;
}
