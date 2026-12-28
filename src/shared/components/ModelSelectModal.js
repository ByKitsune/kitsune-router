"use client";

import { useState, useMemo, useEffect } from "react";
import PropTypes from "prop-types";
import Modal from "./Modal";
import ProviderIcon from "./ProviderIcon";
import CapacityBadges from "./CapacityBadges";
import ModelLifecycleBadge from "./ModelLifecycleBadge";
import { useModelCaps } from "@/shared/hooks/useModelCaps";
import { getModelsByProviderId, isAdvertisedModel } from "@/shared/constants/models";
import { OAUTH_PROVIDERS, APIKEY_PROVIDERS, FREE_PROVIDERS, FREE_TIER_PROVIDERS, AI_PROVIDERS, isOpenAICompatibleProvider,
  isAnthropicCompatibleProvider, isCustomEmbeddingProvider, getProviderAlias } from "@/shared/constants/providers";
import { filterEnabledConnections, visibleNoAuthProviderIds } from "@/shared/utils/modelPickerFilter";
import { catalogModelKind, declaredModelCaps, getProviderCustomModelRows, mediaModelChoices, providerModelKinds, providerModelPrefix, supportsChatAudio, validModelKeyPart } from "@/shared/utils/providerCustomModels";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";
import { withDeclaredCapabilities } from "open-sse/providers/capabilities.js";
import { getReviewedModelMetadata } from "open-sse/providers/metadata/reviewed.js";
import { getCapabilityVerification } from "open-sse/providers/metadata/modelsDevCapabilityResolution.js";
import { createDisabledModelMatcher, disabledModelIdsByProvider } from "@/shared/utils/disabledModels";
import { connectionModelSelection, enabledModelId, hasAccountModelAllowlist, routableAccount } from "@/shared/utils/enabledModels";
import { isConnectionPaused } from "@/shared/utils/quotaCaps";

const PROVIDER_ORDER = new Map([
  ...Object.keys(OAUTH_PROVIDERS), ...Object.keys(FREE_PROVIDERS),
  ...Object.keys(FREE_TIER_PROVIDERS), ...Object.keys(APIKEY_PROVIDERS),
].map((id, index) => [id, index]));
const KEYLESS = visibleNoAuthProviderIds(Object.keys(AI_PROVIDERS).filter(id => AI_PROVIDERS[id].noAuth), AI_PROVIDERS);
const EMPTY = [];
const NO_ALIASES = {};
const CATALOG_CONCURRENCY = 4;
const OBJECT_TYPES = new Set(["model", "base", "fine-tuned"]);
const explicitKind = row => row.kind || (OBJECT_TYPES.has(row.type) ? null : row.type);
const providerAsModel = kind => kind === "webSearch" || kind === "webFetch";

function supportsKind(id, kind) {
  const kinds = providerModelKinds(id);
  return kinds.includes(kind) || (kind === "imageToText" && kinds.includes("llm") && !AI_PROVIDERS[id]?.hiddenKinds?.includes(kind));
}

function availableProviders(connections, kind, metadata) {
  if (!metadata || metadata.failed) return EMPTY;
  const configured = new Set(connections.map(row => canonicalizeProviderId(row?.provider)));
  const providers = new Map();
  for (const connection of filterEnabledConnections(connections)) {
    const id = canonicalizeProviderId(connection.provider);
    if (!id || !supportsKind(id, kind) || !routableAccount(connection) || isConnectionPaused(connection)) continue;
    if (!providers.has(id)) providers.set(id, []);
    providers.get(id).push(connection);
  }
  for (const id of KEYLESS) {
    if (!configured.has(id) && supportsKind(id, kind)) providers.set(id, EMPTY);
  }
  const groups = [];
  for (const [providerId, accounts] of providers) {
    const info = AI_PROVIDERS[providerId];
    const compatible = isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId) || isCustomEmbeddingProvider(providerId);
    const node = compatible ? metadata.nodes.find(entry => entry.id === providerId) : null;
    const primary = accounts[0];
    const prefix = node?.prefix || primary?.providerSpecificData?.prefix;
    if (compatible && !node && !prefix) continue;
    const alias = compatible ? providerModelPrefix(providerId, prefix, metadata.nodes) : getProviderAlias(providerId);
    const disabled = createDisabledModelMatcher(providerId, disabledModelIdsByProvider(metadata.disabled, providerId, alias));
    if (disabled("*")) continue;
    groups.push({ providerId, accounts, info, compatible, alias, disabled,
      apiType: node?.apiType || primary?.providerSpecificData?.apiType,
      name: node?.name || info?.name || primary?.name || alias });
  }
  return groups.sort((a, b) => (PROVIDER_ORDER.get(a.providerId) ?? Infinity) - (PROVIDER_ORDER.get(b.providerId) ?? Infinity));
}

function catalogRequests(providers, kind) {
  if (providerAsModel(kind)) return [];
  const first = [], rest = [];
  for (const { providerId, accounts } of providers) {
    if (isCustomEmbeddingProvider(providerId)) continue;
    if (providerId === "kilocode" && kind === "llm") first.push([providerId, "/api/providers/kilo/free-models"]);
    for (const [index, connection] of accounts.entries()) {
      if (connection.id) (index ? rest : first).push([connection, `/api/providers/${encodeURIComponent(connection.id)}/models`]);
    }
  }
  return first.concat(rest);
}

// Model IDs are not a cross-service identity. Resolve the requested service
// before deduplication, including when two enabled accounts disagree on kind.
function buildGroup(provider, kind, metadata, catalogs, aliases, getCaps, capFilter) {
  const { providerId, accounts, info, compatible, name, alias, disabled, apiType } = provider;
  const storage = compatible ? providerId : alias;
  const group = { providerId, name, alias, color: info?.color, models: [] };
  if (providerAsModel(kind)) {
    if (disabled(kind === "webSearch" ? "search" : "fetch")) return null;
    group.models.push({ id: providerId, providerId, name, value: providerId, kind });
    return group;
  }

  const registered = kind === "tts" ? mediaModelChoices(providerId, kind).rows : getModelsByProviderId(providerId);
  const custom = getProviderCustomModelRows({ providerAlias: storage, displayAlias: alias, type: null,
    customModels: metadata.custom, modelAliases: aliases, includeLegacyAliases: kind === "llm" });
  const selections = new Set();
  const strict = hasAccountModelAllowlist(providerId);
  let literalIds;
  let restricted = accounts.length > 0;
  let eligible = !accounts.length;
  const live = [];
  const free = catalogs?.get(providerId);
  if (free) live.push(free);
  for (const account of accounts) {
    const rows = catalogs?.get(account);
    if (rows === null) continue; // Explicit account refusal, not a catalog outage.
    eligible = true;
    const values = connectionModelSelection(account);
    if (!values) {
      restricted = false;
      if (rows?.length) live.push(rows);
      continue;
    }
    const prefix = account.providerSpecificData?.prefix || (strict ? undefined : alias);
    const allowed = rows?.length ? new Set() : null;
    let liveIds;
    const literal = id => {
      if (!literalIds) {
        literalIds = new Set(registered.map(row => row.id));
        if (!strict) for (const row of custom) if (row.source === "custom") literalIds.add(row.id);
      }
      if (literalIds.has(id)) return true;
      if (strict || !rows?.length) return false;
      liveIds ??= new Set(rows.map(row => row.id));
      return liveIds.has(id);
    };
    for (const value of values) {
      const id = enabledModelId(value, providerId, prefix, literal);
      if (id) { selections.add(id); allowed?.add(id); }
    }
    if (allowed) live.push(rows.filter(row => allowed.has(row.id)));
  }
  if (!eligible) return null;
  const seen = new Set();
  const knownKinds = new Map();
  const recordKind = (id, service) => {
    if (!knownKinds.has(id) || service === "llm") knownKinds.set(id, service);
  };
  const chatDeclarations = new Map();
  for (const entry of registered) recordKind(entry.id, catalogModelKind(entry));
  for (const row of custom) {
    if (row.source !== "custom") continue;
    recordKind(row.id, row.type);
    if (row.type === "imageToText") chatDeclarations.set(row.id, { vision: true, ...row.caps });
  }
  for (const row of custom) {
    if (row.type === "llm" && row.caps) {
      const sibling = chatDeclarations.get(row.id);
      chatDeclarations.set(row.id, sibling ? { ...sibling, ...row.caps } : row.caps);
    }
  }
  const chatPicker = kind === "llm" || kind === "imageToText";
  const observed = new Map();
  // A live media-only declaration must also govern fallback rows from an
  // alias or enabledModels, even if its opaque ID looks like a chat model.
  for (const rows of live) {
    for (const row of rows) {
      const service = explicitKind(row);
      if (service) recordKind(row.id, service);
    }
  }
  // Only use this service's live facts. Account priority, not response
  // completion order, breaks ties between identical native IDs.
  for (const rows of live) {
    for (const row of rows) {
      const service = explicitKind(row) || knownKinds.get(row.id) || catalogModelKind(row);
      if (service !== kind && !(chatPicker && (service === "llm" || service === "imageToText"))) continue;
      if (!observed.has(row.id) || (service === kind && observed.get(row.id).service !== kind)) observed.set(row.id, { row, service });
    }
  }
  const add = (row, service, isCustom = false) => {
    const id = row.id;
    if (seen.has(id) || !validModelKeyPart(id) || id !== id.trim()) return;
    if (service !== kind && !(chatPicker && (service === "llm" || service === "imageToText"))) return;
    if (disabled(id) || (restricted && (strict || !isCustom) && !selections.has(id))) return;
    const explicitOverride = isCustom && (row.source !== "legacyAlias" || row.alias === id);
    if (!isAdvertisedModel(providerId, explicitOverride ? { id, isCustom: true } : row, undefined, service)) return;
    const value = `${alias}/${id}`;
    let caps;
    if (chatPicker) {
      caps = getCaps(`${providerId}/${id}`);
      const observedRow = observed.get(id);
      const declared = chatDeclarations.get(id);
      if (observedRow || declared || service === "imageToText") {
        const metadata = getReviewedModelMetadata(providerId, id);
        const facts = observedRow && declaredModelCaps(observedRow.row);
        if (facts && metadata?.limits?.tokenLimitsReference) {
          delete facts.contextWindow;
          delete facts.maxInput;
          delete facts.maxOutput;
        }
        // A live partial row cannot erase an independent custom limit or
        // override a negative chat declaration with a vision sibling.
        const vision = service === "imageToText" || observedRow?.service === "imageToText";
        caps = withDeclaredCapabilities({ ...caps, ...(vision && { vision: true }), ...facts }, declared, providerId, id);
        caps = { ...caps, capabilityVerification: getCapabilityVerification(providerId, id, caps, metadata, declared) };
      }
      if (caps?.audioInput && !supportsChatAudio(providerId, id, apiType, declared?.upstreamApi)) caps = { ...caps, audioInput: false };
      if (kind === "imageToText" && caps?.vision !== true) return;
    }
    if (capFilter && caps?.[capFilter] !== true) return;
    const displayName = row.name || row.alias;
    seen.add(id);
    group.models.push({ id, providerId, value, kind: service, name: typeof displayName === "string" ? displayName : id,
      ...(isCustom || row.isCustom === true ? { isCustom: true } : {}), caps });
  };

  // Prefer an exact type before allowing a chat-capable sibling.
  for (const row of custom) if (row.source === "custom" && row.type === kind) add(row, row.type, true);
  if (chatPicker) {
    for (const row of custom) if (row.source === "custom" && row.type !== kind) add(row, row.type, true);
  }
  for (const { row, service } of observed.values()) add(row, service);
  // Cursor's authenticated catalog replaces its static fallback, not explicit
  // user declarations. Other providers expose additive live suggestions.
  if (providerId !== "cursor" || !live.length) {
    for (const row of registered) {
      const service = row.kinds?.includes(kind) ? kind : catalogModelKind(row);
      add(row, service);
    }
  }
  for (const row of custom) {
    if (row.source !== "legacyAlias") continue;
    add(row, knownKinds.get(row.id) || catalogModelKind({ id: row.id }), true);
  }
  for (const id of selections) add({ id }, knownKinds.get(id) || (isCustomEmbeddingProvider(providerId) ? "embedding" : catalogModelKind({ id })));
  // Bare media-provider aliases resolve as model names on a different
  // provider. Only offer a qualified default the registry actually declares.
  if (!group.models.length && (kind === "tts" || kind === "image")) {
    const id = kind === "tts" ? info?.ttsConfig?.defaultModel : info?.imageConfig?.defaultModel;
    if (id) add({ id, kind }, kind);
  }
  return group.models.length ? group : null;
}

async function readJson(url, signal) {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok || response.status === 206 || response.headers?.has("content-range")) {
    throw Object.assign(new Error(`Catalog HTTP ${response.status}`), { refused: response.headers?.get("x-should-retry") === "false" });
  }
  const data = await response.json();
  if (!data || data.error || data.success === false) throw new Error("Invalid catalog");
  return data;
}

export default function ModelSelectModal({
  isOpen, onClose, onSelect, onSelectAll, onDeselect, selectedModel, activeProviders = EMPTY,
  title = "Select Model", modelAliases = NO_ALIASES, kindFilter = null, capFilter = null,
  addedModelValues = EMPTY, closeOnSelect = true,
}) {
  const { getCaps } = useModelCaps();
  const [search, setSearch] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [liveCatalog, setLiveCatalog] = useState(null);
  const [comboCatalog, setComboCatalog] = useState(null);
  const [reload, setReload] = useState(0);
  const kind = kindFilter || "llm";
  const searchScope = useMemo(() => ({ isOpen, kindFilter, capFilter }), [isOpen, kindFilter, capFilter]);
  const searchQuery = search?.scope === searchScope ? search.value : "";
  const offerCombos = !kindFilter && !capFilter;
  const session = useMemo(() => ({ isOpen, reload }), [isOpen, reload]);
  const metadata = catalog?.session === session ? catalog : null;
  const providers = useMemo(() => availableProviders(activeProviders, kind, metadata), [activeProviders, kind, metadata]);
  const scope = useMemo(() => ({ session, requests: catalogRequests(providers, kind) }), [session, providers, kind]);
  const live = liveCatalog?.scope === scope ? liveCatalog : null;
  const discovering = !!scope.requests.length && !live?.complete;

  useEffect(() => {
    if (!isOpen) return;
    const refresh = () => setReload(value => value + 1);
    window.addEventListener("customModelChanged", refresh);
    return () => window.removeEventListener("customModelChanged", refresh);
  }, [isOpen]);

  useEffect(() => {
    if (!session.isOpen) return;
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      readJson("/api/provider-nodes", signal), readJson("/api/models/custom", signal),
      readJson("/api/models/disabled", signal),
    ]).then(([nodes, custom, disabled]) => {
      if (!Array.isArray(custom.models) || !Array.isArray(nodes.nodes) || !nodes.nodes.every(node => typeof node?.id === "string")
        || !disabled.disabled || typeof disabled.disabled !== "object"
        || Array.isArray(disabled.disabled) || !Object.values(disabled.disabled).every(Array.isArray)) throw new Error();
      if (!signal.aborted) setCatalog({ session, nodes: nodes.nodes, custom: custom.models, disabled: disabled.disabled });
    }).catch(() => {
      if (!signal.aborted) setCatalog({ session, failed: true });
    });
    return () => controller.abort();
  }, [session]);

  useEffect(() => {
    if (!session.isOpen || !offerCombos) return;
    const controller = new AbortController();
    readJson("/api/combos", controller.signal).then(data => {
      if (!controller.signal.aborted) setComboCatalog({ session, rows: data.combos.filter(combo =>
        typeof combo?.name === "string" && (!combo.kind || combo.kind === "llm")) });
    }).catch(() => {
      if (!controller.signal.aborted) setComboCatalog({ session, rows: EMPTY });
    });
    return () => controller.abort();
  }, [session, offerCombos]);

  useEffect(() => {
    if (!scope.session.isOpen || !scope.requests.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const queue = scope.requests.values();
    const worker = async () => {
      for (const [source, url] of queue) {
        if (signal.aborted) break;
        let rows;
        try {
          const data = await readJson(url, signal);
          if (!Array.isArray(data.models) || (source.id && data.connectionId && data.connectionId !== source.id)
            || (source.provider && data.provider && canonicalizeProviderId(data.provider) !== canonicalizeProviderId(source.provider))) continue;
          rows = data.models.filter(row => validModelKeyPart(row?.id) && row.id === row.id.trim());
          if (!rows.length) continue;
        } catch (error) {
          if (!error.refused) continue; // A transient miss leaves the static fallback and siblings available.
          rows = null;
        }
        if (!signal.aborted) setLiveCatalog(previous => {
          const catalogs = new Map(previous?.scope === scope ? previous.catalogs : undefined);
          catalogs.set(source, rows);
          return { scope, catalogs };
        });
      }
    };
    Promise.all(Array.from({ length: Math.min(CATALOG_CONCURRENCY, scope.requests.length) }, worker)).then(() => {
      if (!signal.aborted) setLiveCatalog(previous => ({
        scope, catalogs: previous?.scope === scope ? previous.catalogs : null, complete: true,
      }));
    });
    return () => controller.abort();
  }, [scope]);

  const groups = useMemo(() => {
    if (!metadata || metadata.failed) return EMPTY;
    const result = [];
    for (const provider of providers) {
      const group = buildGroup(provider, kind, metadata, live?.catalogs, modelAliases, getCaps, capFilter);
      if (group) result.push(group);
    }
    return result;
  }, [metadata, providers, kind, live?.catalogs, modelAliases, getCaps, capFilter]);
  const added = useMemo(() => new Set(addedModelValues), [addedModelValues]);
  const query = searchQuery.trim().toLowerCase();
  const visibleGroups = useMemo(() => {
    const result = [];
    for (const group of groups) {
      const matchesProvider = !query || group.name.toLowerCase().includes(query) || group.alias.toLowerCase().includes(query)
        || group.providerId.toLowerCase().includes(query);
      const models = matchesProvider ? group.models.slice() : group.models.filter(model =>
        model.name.toLowerCase().includes(query) || model.value.toLowerCase().includes(query)
        || `${group.providerId}/${model.id}`.toLowerCase().includes(query));
      if (!models.length) continue;
      models.sort((a, b) => Number(added.has(b.value)) - Number(added.has(a.value)) || a.name.localeCompare(b.name));
      result.push({ ...group, models });
    }
    return result;
  }, [groups, query, added]);
  const combos = offerCombos && comboCatalog?.session === session
    ? comboCatalog.rows.filter(combo => !query || combo.name.toLowerCase().includes(query)) : EMPTY;
  const close = () => { setSearch(null); onClose(); };
  const choose = model => {
    if (added.has(model.value) && onDeselect) onDeselect(model);
    else onSelect(model);
    if (closeOnSelect) close();
  };
  const option = model => {
    const selected = added.has(model.value) || selectedModel === model.value;
    return (
      <button key={model.value} type="button" title={model.value} onClick={() => choose(model)} aria-pressed={selected}
        className={`flex min-h-10 max-w-full flex-wrap items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 sm:min-h-8 ${selected
          ? "border-primary bg-primary text-[var(--color-on-primary)] hover:bg-primary-hover"
          : "border-border bg-surface text-text-main hover:border-primary/50 hover:bg-primary/5"}`}>
        {selected && <span aria-hidden="true" className="material-symbols-outlined text-[14px]">check</span>}
        <span className="min-w-0 break-all" data-i18n-skip>{model.name}</span>
        {model.isCustom && <span className="text-[10px] font-normal">custom</span>}
        {model.caps && <CapacityBadges caps={model.caps} colorOverride={selected ? "text-current" : undefined} size={14} />}
      </button>
    );
  };

  return (
    <Modal isOpen={isOpen} onClose={close} title={title} size="xl">
      {onDeselect && <p className="mb-3 text-xs leading-5 text-text-muted">Select a model to add it. Select it again to remove it.</p>}
      {capFilter === "audioInput" && <p className="mb-3 text-xs leading-5 text-text-muted">Only chat models with audio input are eligible. Transcription models use a separate endpoint.</p>}
      {selectedModel && <ModelLifecycleBadge route={modelAliases[selectedModel] || selectedModel} kind={kindFilter} showRoute />}
      <input type="search" aria-label="Search models..." placeholder="Search models..." value={searchQuery} autoFocus
        onChange={event => setSearch({ scope: searchScope, value: event.target.value })}
        className="mb-3 min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40" />
      {onSelectAll && <button type="button"
        disabled={discovering || !visibleGroups.length} aria-busy={discovering}
        onClick={() => {
          onSelectAll(visibleGroups.flatMap(group => group.models));
          close();
        }}
        className="mb-3 min-h-10 rounded-lg bg-primary px-3 text-sm font-medium text-[var(--color-on-primary)] hover:bg-primary-hover focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50">
        {query ? "Add matching models" : "Add all active models"}
      </button>}
      {!metadata ? <p role="status" className="text-sm text-text-muted">Fetching...</p> : metadata.failed ? (
        <div role="alert" className="flex items-center gap-2 text-sm text-red-500">
          Failed to fetch models
          <button type="button" className="min-h-10 px-2 text-primary underline" onClick={() => setReload(value => value + 1)}>Retry</button>
        </div>
      ) : (
        <div className="max-h-[52dvh] space-y-4 overflow-y-auto overscroll-contain pr-1">
          {combos.length > 0 && (
            <div>
              <h3 className="sticky top-0 mb-1.5 bg-surface py-1 text-xs font-semibold text-primary">Combos ({combos.length})</h3>
              <div className="flex flex-wrap gap-1.5">{combos.map(combo => option({ id: combo.name, name: combo.name, value: combo.name }))}</div>
            </div>
          )}
          {visibleGroups.map(group => (
            <div key={group.providerId}>
              <div className="sticky top-0 mb-1.5 flex min-w-0 items-center gap-1.5 bg-surface py-1">
                <ProviderIcon src={`/providers/${group.providerId}.png`} alt="" size={16}
                  fallbackText={group.name.slice(0, 2).toUpperCase()} fallbackColor={group.color} />
                <h3 className="min-w-0 break-all text-xs font-semibold text-primary" data-i18n-skip>{group.name}</h3>
                <span className="text-[11px] text-text-muted">({group.models.length})</span>
              </div>
              <div className="flex flex-wrap gap-1.5">{group.models.map(option)}</div>
            </div>
          ))}
          {discovering || (offerCombos && comboCatalog?.session !== session)
            ? <p role="status" className="py-2 text-center text-sm text-text-muted">Fetching...</p>
            : !visibleGroups.length && !combos.length && <p role="status" className="py-4 text-center text-sm text-text-muted">No models found</p>}
        </div>
      )}
    </Modal>
  );
}

ModelSelectModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onSelect: PropTypes.func.isRequired,
  onSelectAll: PropTypes.func,
  onDeselect: PropTypes.func,
  selectedModel: PropTypes.string,
  activeProviders: PropTypes.arrayOf(PropTypes.shape({ provider: PropTypes.string.isRequired })),
  title: PropTypes.string,
  modelAliases: PropTypes.object,
  kindFilter: PropTypes.string,
  capFilter: PropTypes.string,
  addedModelValues: PropTypes.arrayOf(PropTypes.string),
  closeOnSelect: PropTypes.bool,
};
