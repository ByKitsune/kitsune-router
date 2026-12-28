import { memberId } from "@/app/api/v1/models/comboLimits.js";
import { validComboName } from "@/app/api/combos/modelIds.js";
import { CLI_TOOLS } from "@/shared/constants/cliTools.js";
import { createDisabledModelMatcher, disabledModelIdsByProvider } from "@/shared/utils/disabledModels.js";
import { admissionModel, hasAccountModelAllowlist, isConnectionModelEnabled, routableAccount } from "@/shared/utils/enabledModels.js";
import { providerModelPrefix, supportsChatAudio, validModelKeyPart } from "@/shared/utils/providerCustomModels.js";
import { AI_PROVIDERS } from "@/shared/constants/providers.js";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { canonicalizeProviderId, PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { catalogSelector } from "@/shared/utils/catalogSelector.js";

const MAX_DEPTH = 24; // Same bound as nested chat dispatch and discovery.
const INPUTS = ["vision", "audioInput", "pdf", "videoInput"];
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

// Some legacy clients stored the strategy in kind. Keep these chat rows
// editable without treating the label as a routing rule or including media.
const CHAT_KINDS = new Set(["llm", "fallback", "round-robin", "fusion", "capacity"]);
export const isChatCombo = row => !row.kind || CHAT_KINDS.has(row.kind);

export function readCombos({ combos }) {
  if (!Array.isArray(combos)) throw new Error("Invalid combo list");
  const seen = new Set();
  return combos.map(combo => {
    if (typeof combo?.name !== "string" || !(typeof combo.id === "string" || Number.isSafeInteger(combo.id)) ||
      !Array.isArray(combo.models)) throw new Error("Invalid combo");
    const id = String(combo.id);
    if (!id || id === "." || id === ".." || seen.has(id)) throw new Error("Invalid combo identity");
    seen.add(id);
    // Preserve positions of malformed legacy entries so an operator can repair
    // or remove them. Never render an imported object as a React child.
    return { ...combo, models: combo.models.map(memberId) };
  });
}

export function readComboSettings(value) {
  if (!isRecord(value) || value.error || value.success === false ||
    (value.comboStrategies !== undefined && (!isRecord(value.comboStrategies) || !Object.values(value.comboStrategies).every(isRecord))) ||
    (value.comboAttemptBudget !== undefined && !isRecord(value.comboAttemptBudget)) ||
    (value.capacityAdapter !== undefined && !isRecord(value.capacityAdapter))) throw new Error("Invalid settings");
  for (const key of ["vision", "audioInput"]) {
    const entry = value.capacityAdapter?.[key];
    if (entry == null || Array.isArray(entry)) continue;
    if (!isRecord(entry) || (entry.models != null && !Array.isArray(entry.models))) throw new Error("Invalid adapter");
  }
  return {
    comboStrategy: value.comboStrategy || "fallback",
    comboStrategies: value.comboStrategies ?? {},
    comboAttemptBudget: value.comboAttemptBudget ?? {},
    capacityAdapter: value.capacityAdapter ?? {},
  };
}

export function strategyFor(strategies, name) {
  return Object.hasOwn(strategies, name) && isRecord(strategies[name]) ? strategies[name] : {};
}

export function patchStrategies(strategies, names, patch) {
  const next = Object.assign(Object.create(null), strategies);
  for (const name of names) {
    const entry = { ...strategyFor(strategies, name), ...patch };
    if (patch.fallbackStrategy === "inherit") delete entry.fallbackStrategy;
    if (patch.judgeModel === "") delete entry.judgeModel;
    if (Object.keys(entry).length) next[name] = entry;
    else delete next[name];
  }
  return { comboStrategies: next, expectedComboStrategies: strategies };
}

export function adapterEntry(raw) {
  if (Array.isArray(raw)) return { enabled: true, roundRobin: false, models: raw };
  return { ...raw, enabled: !!raw && raw.enabled !== false, roundRobin: !!raw?.roundRobin,
    models: Array.isArray(raw?.models) ? raw.models : [] };
}

export function adapterModel(row) {
  return typeof row === "string" ? row.trim() : typeof row?.model === "string" ? row.model.trim() : "";
}

export function patchAdapter(adapter, key, patch) {
  const entry = { ...adapterEntry(adapter[key]), ...patch };
  // Empty enabled pools invoke a gateway default. Removing the last model
  // must not silently start routing to a provider the operator didn't choose.
  if (patch.models && !patch.models.some(row => row?.enabled !== false && adapterModel(row))) entry.enabled = false;
  return { capacityAdapter: { ...adapter, [key]: entry }, expectedCapacityAdapter: adapter };
}

function routeLimits(row) {
  return { contextWindow: row?.context_length, maxInput: row?.max_input_tokens, maxOutput: row?.max_completion_tokens };
}

// Discovery is authoritative for numeric limits, including absence. A custom
// unlisted seat can constrain a combo without appearing as a public model.
// Do not recompute those limits from the browser's partial catalog.
export function comboCatalog({ combos, data, providers, nodes = [], disabled = {}, aliases = {} }) {
  const byName = new Map(combos.map(combo => [combo.name, combo]));
  const accounts = new Map();
  const prefixes = new Map();
  const nodeById = new Map(nodes.map(node => [node.id, node]));
  const outputAliases = new Map();
  for (const node of nodes) {
    const alias = providerModelPrefix(node.id, node.prefix, nodes);
    prefixes.set(alias, node.id);
    outputAliases.set(node.id, alias);
  }
  for (const account of providers || []) {
    const id = canonicalizeProviderId(account.provider);
    if (!accounts.has(id)) accounts.set(id, []);
    accounts.get(id).push(account);
    const prefix = account.providerSpecificData?.prefix;
    if (prefix && !nodeById.has(id) && !Object.hasOwn(PROVIDER_IDENTITIES, prefix)) {
      prefixes.set(prefix, !prefixes.has(prefix) || prefixes.get(prefix) === id ? id : null);
      if (routableAccount(account) && !isConnectionPaused(account) && !outputAliases.has(id)) outputAliases.set(id, prefix);
    }
  }
  const providerId = token => prefixes.get(token) || canonicalizeProviderId(token);
  const catalog = new Map();
  for (const row of data || []) {
    const slash = row.id.indexOf("/");
    const key = slash < 0 ? row.id : providerId(row.id.slice(0, slash)) + row.id.slice(slash);
    catalog.set(key, row);
  }
  const matchers = new Map();
  const leaves = new Map();
  function leaf(route) {
    if (leaves.has(route)) return leaves.get(route);
    const slash = route.indexOf("/");
    const token = route.slice(0, slash);
    const provider = providerId(token);
    const raw = route.slice(slash + 1);
    if (!token || token.trim() !== token || !validModelKeyPart(raw) || raw !== raw.trim() || raw.startsWith("/")) return { status: "invalid" };
    const candidates = accounts.get(provider);
    if (!matchers.has(provider)) {
      const prefix = outputAliases.get(provider);
      const ids = disabledModelIdsByProvider(disabled, provider, prefixes.get(prefix) === provider ? prefix : null);
      matchers.set(provider, createDisabledModelMatcher(provider, ids));
    }
    const isDisabled = matchers.get(provider);
    const target = admissionModel(provider, raw);
    const model = catalogSelector(target, id => catalog.has(`${provider}/${id}`));
    const row = catalog.get(`${provider}/${model}`);
    const account = candidates?.find(item => routableAccount(item) && !isConnectionPaused(item) &&
      (!hasAccountModelAllowlist(provider) || isConnectionModelEnabled(item, provider, target)));
    let result;
    if (isDisabled(raw) || (raw !== target && isDisabled(target))) result = { status: "disabled" };
    else if (candidates ? !account : (providers && !row && !AI_PROVIDERS[provider]?.noAuth)) result = { status: "inactive" };
    else if (!row) result = { status: data ? "unlisted" : null };
    else {
      const caps = { ...row.capabilities, ...routeLimits(row) };
      // Authenticated discovery already applies per-model routing to the
      // operator's declaration. Clamp inferred metadata to the node default.
      if (caps.audioInput && caps.capabilityVerification?.audioInput?.kind !== "operator-declared" &&
          !supportsChatAudio(provider, model, nodeById.get(provider)?.apiType ?? account?.providerSpecificData?.apiType)) caps.audioInput = false;
      result = { caps, combined: !!(caps.vision && caps.audioInput), levels: row.thinking?.levels };
    }
    const info = { ...result, route: `${provider}/${model}` };
    leaves.set(route, info);
    return info;
  }

  function resolve(value, currentName, beforeRename) {
    let id = value;
    for (let depth = 0; depth < MAX_DEPTH; depth++) {
      if (!id || id.includes("/") || id === currentName || id === beforeRename || byName.has(id) || !Object.hasOwn(aliases, id)) return id;
      id = memberId(aliases[id]);
    }
    return null;
  }

  // Memoize by remaining depth: a repeated child on a long/cyclic path cannot
  // poison a later direct lookup or grow the work exponentially.
  const levels = [];
  function describe(value, depth = 0) {
    const id = resolve(value);
    if (id === null) return { status: "recursive" };
    if (!id) return { status: "invalid" };
    if (id.includes("/")) return leaf(id);
    if (depth >= MAX_DEPTH) return { status: "recursive" };
    const combo = byName.get(id);
    if (!combo) return { status: data ? "unlisted" : null };
    const memo = levels[depth] ??= new Map();
    if (memo.has(id)) return memo.get(id);
    const row = catalog.get(id);
    const caps = routeLimits(row);
    const result = { caps, nested: true, members: combo.models, combined: false, sharedCaps: row?.capabilities, levels: row?.thinking?.levels };
    let first = true;
    let blocked = 0;
    for (const member of combo.models) {
      const child = describe(member, depth + 1);
      if (child.status === "recursive") result.status = "recursive";
      if (child.status === "disabled" || child.status === "inactive") blocked++;
      if (child.hasDisabled) result.hasDisabled = true;
      if (!child.caps) continue;
      for (const key of INPUTS) if (child.caps[key]) caps[key] = true;
      if (child.combined) result.combined = true;
      if (first) caps.reasoning = child.caps.reasoning;
      first = false;
    }
    if (!combo.models.length || (blocked && blocked === combo.models.length)) result.status = "inactive";
    else if (blocked) result.hasDisabled = true;
    memo.set(id, result);
    return result;
  }

  // Test a proposed graph, including judge edges only for multi-seat Fusion.
  // A new name may itself be a reference in an existing combo.
  function recursive(name, models, settings, beforeRename) {
    const visiting = new Set();
    const heights = new Map();
    function height(value, depth) {
      const id = resolve(value, name, beforeRename);
      if (!id || id.includes("/")) return id === null ? Infinity : 0;
      const root = id === name || id === beforeRename;
      const members = root ? models : byName.get(id)?.models;
      if (!members) return 0;
      const key = root ? name : id;
      if (visiting.has(key) || depth >= MAX_DEPTH) return Infinity;
      if (heights.has(key)) return heights.get(key);
      visiting.add(key);
      const strategy = strategyFor(settings.comboStrategies, root ? beforeRename || name : id);
      const judge = (strategy.fallbackStrategy || settings.comboStrategy) === "fusion" && members.length > 1 && strategy.judgeModel;
      let longest = 0;
      for (const member of members) longest = Math.max(longest, height(member, depth + 1));
      if (typeof judge === "string") longest = Math.max(longest, height(judge.trim(), depth + 1));
      visiting.delete(key);
      heights.set(key, longest + 1);
      return longest + 1;
    }
    return !!name && height(name, 0) > MAX_DEPTH;
  }
  function canAdd(model) {
    const target = resolve(model);
    if (!target || (!target.includes("/") && !byName.has(target))) return false;
    const status = describe(target).status;
    return !status || status === "unlisted";
  }
  // Existing unavailable seats are repairable. Count occurrences so an edit
  // cannot add another copy of a disabled seat under cover of a saved one.
  function canSaveMembers(models, previous = []) {
    const kept = new Map();
    for (const model of previous) kept.set(model, (kept.get(model) || 0) + 1);
    for (const model of models) {
      if (kept.get(model)) { kept.set(model, kept.get(model) - 1); continue; }
      if (!canAdd(model)) return false;
    }
    return true;
  }
  function canSuggest(route) {
    const owner = providerId(route.slice(0, route.indexOf("/")));
    return (!providers || accounts.has(owner) || AI_PROVIDERS[owner]?.noAuth) && !describe(route).status;
  }
  return { describe, recursive, canAdd, canSaveMembers, canSuggest };
}

// Native IDs win over shorthand, even if a live catalog is returned in a
// different order. Only suggest Claude Code defaults whose exact destination
// was advertised. In particular, "default" and "opusplan" have no fixed model.
export function clientComboGroups(records, aliases, settings, rows, catalog) {
  const reserved = new Set([...records.map(row => row.name), ...Object.keys(aliases),
    ...Object.keys(settings.comboStrategies), ...Object.keys(settings.comboAttemptBudget)]);
  const groups = new Map();
  const claude = new Map();
  const offer = (provider, name, route) => {
    if (!validComboName(name) || reserved.has(name)) return;
    if (!groups.has(provider)) groups.set(provider, new Map());
    const candidates = groups.get(provider);
    if (!candidates.has(name)) candidates.set(name, { id: name, name, models: [route] });
  };
  for (const { id, owned_by: provider } of rows) {
    if (typeof provider !== "string" || !provider || provider === "combo" || !id.startsWith(`${provider}/`) || !catalog.canSuggest(id)) continue;
    const name = id.slice(provider.length + 1);
    offer(provider, name, id);
    if (canonicalizeProviderId(provider) === "claude") claude.set(name, { id, provider });
  }
  for (const { alias, defaultValue } of CLI_TOOLS.claude.defaultModels) {
    const slash = defaultValue.indexOf("/");
    if (slash < 1 || canonicalizeProviderId(defaultValue.slice(0, slash)) !== "claude") continue;
    const route = claude.get(defaultValue.slice(slash + 1));
    if (route) offer(route.provider, alias, route.id);
  }
  return groups;
}
