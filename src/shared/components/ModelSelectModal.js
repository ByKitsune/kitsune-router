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
import { catalogModelKind, getProviderCustomModelRows, mediaModelChoices, providerModelKinds, providerModelPrefix, supportsChatAudio } from "@/shared/utils/providerCustomModels";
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
const providerAsModel = kind => kind === "webSearch" || kind === "webFetch";

function availableProviders(connections, kind) {
  const enabled = filterEnabledConnections(connections).filter(row => routableAccount(row) && !isConnectionPaused(row));
  const configured = new Set(connections.map(row => row?.provider));
  const providers = new Map();
  for (const connection of enabled) {
    const id = connection.provider;
    if (!id || !providerModelKinds(id).includes(kind)) continue;
    if (!providers.has(id)) providers.set(id, []);
    providers.get(id).push(connection);
  }
  for (const id of KEYLESS) {
    if (!configured.has(id) && providerModelKinds(id).includes(kind)) providers.set(id, EMPTY);
  }
  return [...providers].sort(([a], [b]) => (PROVIDER_ORDER.get(a) ?? Infinity) - (PROVIDER_ORDER.get(b) ?? Infinity));
}

function catalogRequests(providers, kind) {
  if (providerAsModel(kind)) return [];
  const first = [], rest = [];
  for (const [id, connections] of providers) {
    if (isCustomEmbeddingProvider(id)) continue;
    if (id === "kilocode" && kind === "llm") first.push([id, "/api/providers/kilo/free-models"]);
    for (const [index, connection] of connections.entries()) {
      if (connection.id) (index ? rest : first).push([id, `/api/providers/${encodeURIComponent(connection.id)}/models`]);
    }
  }
  return first.concat(rest);
}

// Model IDs are not a cross-service identity. Resolve the requested service
// before deduplication, including when two enabled accounts disagree on kind.
function buildGroup(providerId, connections, kind, metadata, live, aliases, getCaps, capFilter) {
  const info = AI_PROVIDERS[providerId];
  const compatible = isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId) || isCustomEmbeddingProvider(providerId);
  const node = compatible ? metadata.nodes.find(entry => entry.id === providerId) : null;
  const primary = connections[0];
  const prefix = node?.prefix || primary?.providerSpecificData?.prefix;
  if (compatible && !node && !prefix) return null;
  const alias = compatible ? providerModelPrefix(providerId, prefix, metadata.nodes) : getProviderAlias(providerId);
  const storage = compatible ? providerId : alias;
  const name = node?.name || info?.name || primary?.name || alias;
  const group = { providerId, name, alias, color: info?.color, models: [] };
  const disabled = createDisabledModelMatcher(providerId, disabledModelIdsByProvider(metadata.disabled, providerId, alias));
  if (providerAsModel(kind)) {
    if (disabled(kind === "webSearch" ? "search" : "fetch")) return null;
    group.models.push({ id: providerId, name, value: providerId, kind });
    return group;
  }

  const registered = kind === "tts" ? mediaModelChoices(providerId, kind).rows : getModelsByProviderId(providerId);
  const custom = getProviderCustomModelRows({ providerAlias: storage, displayAlias: alias, type: null,
    customModels: metadata.custom, modelAliases: aliases, includeLegacyAliases: kind === "llm" });
  const selections = new Set();
  let restricted = connections.length > 0;
  for (const connection of connections) {
    const values = connectionModelSelection(connection);
    if (!values) { restricted = false; continue; }
    for (const value of values) {
      const id = enabledModelId(value, providerId, connection.providerSpecificData?.prefix);
      if (id) selections.add(id);
    }
  }
  const enforce = restricted && hasAccountModelAllowlist(providerId);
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
  const apiType = node?.apiType || primary?.providerSpecificData?.apiType;
  const chatPicker = kind === "llm" || kind === "imageToText";
  const add = (row, service, isCustom = false) => {
    const id = row.id;
    if (typeof id !== "string" || !id.trim() || seen.has(id)) return;
    if (service !== kind && !(chatPicker && (service === "llm" || service === "imageToText"))) return;
    if (disabled(id) || (enforce && !selections.has(id))) return;
    if (!isAdvertisedModel(providerId, isCustom ? { id, isCustom: true } : row, undefined, service)) return;
    const value = `${alias}/${id}`;
    let caps;
    if (chatPicker) {
      const effective = getCaps(`${providerId}/${id}`);
      caps = effective;
      // Match routing: an explicit chat denial wins over a same-ID
      // image-to-text declaration, even on a later live/registry duplicate.
      const declared = chatDeclarations.get(id);
      if (declared) {
        caps = { ...effective };
        for (const key of ["vision", "audioInput", "reasoning"]) {
          if (typeof declared[key] === "boolean") caps[key] = declared[key];
        }
      }
      if (caps?.audioInput && !supportsChatAudio(providerId, id, apiType)) caps = { ...caps, audioInput: false };
      if (kind === "imageToText" && caps?.vision !== true) return;
    }
    if (capFilter && caps?.[capFilter] !== true) return;
    const displayName = row.name || row.alias;
    seen.add(id);
    group.models.push({ id, value, kind: service, name: typeof displayName === "string" ? displayName : id,
      ...(isCustom || row.isCustom === true ? { isCustom: true } : {}), caps });
  };

  // Prefer an exact type before allowing a chat-capable sibling.
  for (const row of custom) if (row.source === "custom" && row.type === kind) add(row, row.type, true);
  if (chatPicker) {
    for (const row of custom) if (row.source === "custom" && row.type !== kind) add(row, row.type, true);
  }
  for (const row of live) {
    const service = !row.kind && !row.type && knownKinds.has(row.id) ? knownKinds.get(row.id) : catalogModelKind(row);
    add(row, service);
  }
  // Cursor's authenticated catalog replaces its static fallback, not explicit
  // user declarations. Other providers expose additive live suggestions.
  if (providerId !== "cursor" || !live.length) {
    for (const row of registered) {
      const service = row.kinds?.includes(kind) ? kind : catalogModelKind(row);
      add(row, service);
    }
  }
  for (const row of custom) {
    if (row.source !== "legacyAlias" || (registered.length && !compatible && !info?.passthroughModels && row.alias !== row.id)) continue;
    add(row, knownKinds.get(row.id) || catalogModelKind({ id: row.id }), true);
  }
  for (const id of selections) add({ id }, knownKinds.get(id) || catalogModelKind({ id }));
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
  if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
  return response.json();
}

export default function ModelSelectModal({
  isOpen, onClose, onSelect, onDeselect, selectedModel, activeProviders = EMPTY,
  title = "Select Model", modelAliases = NO_ALIASES, kindFilter = null, capFilter = null,
  addedModelValues = EMPTY, closeOnSelect = true,
}) {
  const { getCaps } = useModelCaps();
  const [searchQuery, setSearchQuery] = useState("");
  const [catalog, setCatalog] = useState(null);
  const [liveCatalog, setLiveCatalog] = useState(null);
  const [comboCatalog, setComboCatalog] = useState(null);
  const [reload, setReload] = useState(0);
  const kind = kindFilter || "llm";
  const offerCombos = !kindFilter && !capFilter;
  const providers = useMemo(() => availableProviders(activeProviders, kind), [activeProviders, kind]);
  const requests = useMemo(() => catalogRequests(providers, kind), [providers, kind]);
  const session = useMemo(() => ({ isOpen, reload }), [isOpen, reload]);
  const scope = useMemo(() => ({ session, requests }), [session, requests]);
  const metadata = catalog?.session === session ? catalog : null;
  const live = liveCatalog?.scope === scope ? liveCatalog.rows : null;

  useEffect(() => {
    if (!session.isOpen) return;
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([
      readJson("/api/provider-nodes", signal), readJson("/api/models/custom", signal),
      readJson("/api/models/disabled", signal),
    ]).then(([nodes, custom, disabled]) => {
      if (!Array.isArray(custom.models) || !Array.isArray(nodes.nodes) || !disabled.disabled || typeof disabled.disabled !== "object") throw new Error();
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
      if (!controller.signal.aborted) setComboCatalog({ session, rows: data.combos.filter(combo => !combo.kind || combo.kind === "llm") });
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
    const seen = new Map();
    const worker = async () => {
      for (const [provider, url] of queue) {
        if (signal.aborted) break;
        let data;
        try { data = await readJson(url, signal); }
        catch { continue; } // A failed account does not cancel its siblings or the static fallback.
        if (signal.aborted || !Array.isArray(data.models)) continue;
        if (!seen.has(provider)) seen.set(provider, new Set());
        const known = seen.get(provider);
        const additions = [];
        for (const row of data.models) {
          if (typeof row?.id !== "string" || !row.id.trim()) continue;
          const key = `${catalogModelKind(row)}|${row.id}`;
          if (known.has(key)) continue;
          known.add(key);
          additions.push(row);
        }
        if (additions.length) setLiveCatalog(previous => {
          const rows = previous?.scope === scope ? previous.rows : null;
          return { scope, rows: { ...rows, [provider]: (rows?.[provider] || EMPTY).concat(additions) } };
        });
      }
    };
    for (let index = 0; index < Math.min(CATALOG_CONCURRENCY, scope.requests.length); index++) void worker();
    return () => controller.abort();
  }, [scope]);

  const groups = useMemo(() => {
    if (!metadata || metadata.failed) return EMPTY;
    const result = [];
    for (const [id, connections] of providers) {
      const group = buildGroup(id, connections, kind, metadata, live?.[id] || EMPTY, modelAliases, getCaps, capFilter);
      if (group) result.push(group);
    }
    return result;
  }, [metadata, providers, kind, live, modelAliases, getCaps, capFilter]);
  const added = useMemo(() => new Set(addedModelValues), [addedModelValues]);
  const query = searchQuery.trim().toLowerCase();
  const visibleGroups = useMemo(() => {
    const result = [];
    for (const group of groups) {
      const matchesProvider = !query || group.name.toLowerCase().includes(query) || group.alias.toLowerCase().includes(query);
      const models = matchesProvider ? group.models.slice() : group.models.filter(model =>
        model.name.toLowerCase().includes(query) || model.value.toLowerCase().includes(query));
      if (!models.length) continue;
      models.sort((a, b) => Number(added.has(b.value)) - Number(added.has(a.value)) || a.name.localeCompare(b.name));
      result.push({ ...group, models });
    }
    return result;
  }, [groups, query, added]);
  const combos = offerCombos && comboCatalog?.session === session
    ? comboCatalog.rows.filter(combo => !query || combo.name.toLowerCase().includes(query)) : EMPTY;
  const close = () => { setSearchQuery(""); onClose(); };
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
        onChange={event => setSearchQuery(event.target.value)}
        className="mb-3 min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40" />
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
          {!visibleGroups.length && !combos.length && <p role="status" className="py-4 text-center text-sm text-text-muted">No models found</p>}
        </div>
      )}
    </Modal>
  );
}

ModelSelectModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onSelect: PropTypes.func.isRequired,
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
