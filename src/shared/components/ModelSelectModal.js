"use client";

import { useState, useMemo, useEffect, useCallback } from "react";
import PropTypes from "prop-types";
import Modal from "./Modal";
import ProviderIcon from "./ProviderIcon";
import CapacityBadges from "./CapacityBadges";
import ModelLifecycleBadge from "./ModelLifecycleBadge";
import { useModelCaps } from "@/shared/hooks/useModelCaps";
import { getModelsByProviderId, getModelKind, filterAdvertisedModels } from "@/shared/constants/models";
import { OAUTH_PROVIDERS, APIKEY_PROVIDERS, FREE_PROVIDERS, FREE_TIER_PROVIDERS, AI_PROVIDERS, isOpenAICompatibleProvider, isAnthropicCompatibleProvider, getProviderAlias } from "@/shared/constants/providers";
import { filterEnabledConnections, visibleNoAuthProviderIds } from "@/shared/utils/modelPickerFilter";

// Provider order: OAuth first, then Free Tier, then API Key (matches dashboard/providers)
const PROVIDER_ORDER = [
  ...Object.keys(OAUTH_PROVIDERS),
  ...Object.keys(FREE_PROVIDERS),
  ...Object.keys(FREE_TIER_PROVIDERS),
  ...Object.keys(APIKEY_PROVIDERS),
];
const EMPTY_MODELS = [];
const EMPTY_LIVE_CATALOG = {};

export default function ModelSelectModal({
  isOpen,
  onClose,
  onSelect,
  onDeselect,
  selectedModel,
  activeProviders = [],
  title = "Select Model",
  modelAliases = {},
  kindFilter = null,
  capFilter = null,
  addedModelValues = [],
  closeOnSelect = true,
}) {
  // Filter activeProviders by serviceKinds when kindFilter set (e.g. "webSearch", "webFetch")
  const filteredActiveProviders = useMemo(() => {
    // Only providers the router can actually serve from: a provider whose every
    // connection is disabled must not be offered (#4681).
    const enabled = filterEnabledConnections(activeProviders);
    if (!kindFilter) return enabled;
    return enabled.filter((p) => {
      const info = AI_PROVIDERS[p.provider];
      const kinds = info?.serviceKinds || ["llm"];
      return kinds.includes(kindFilter);
    });
  }, [activeProviders, kindFilter]);

  // Authentication is independent of billing category: SearXNG is freeTier,
  // while other keyless providers are free. Retain hidden and paused controls.
  const noAuthProviderIds = useMemo(() => {
    const connections = Array.isArray(activeProviders) ? activeProviders : [];
    const configured = new Set(connections.map(connection => connection?.provider));
    const enabled = new Set(filterEnabledConnections(connections).map(connection => connection.provider));
    return visibleNoAuthProviderIds(
      Object.keys(AI_PROVIDERS).filter(id => AI_PROVIDERS[id].noAuth),
      AI_PROVIDERS,
    ).filter(id => !configured.has(id) || enabled.has(id));
  }, [activeProviders]);
  const { getCaps } = useModelCaps();
  const [searchQuery, setSearchQuery] = useState("");
  const [combos, setCombos] = useState([]);
  const [providerNodes, setProviderNodes] = useState([]);
  const [customModels, setCustomModels] = useState([]);
  const [disabledModels, setDisabledModels] = useState({});
  const [cursorCatalog, setCursorCatalog] = useState({ scope: null, models: EMPTY_MODELS });
  const [liveCatalog, setLiveCatalog] = useState({ scope: null, models: EMPTY_LIVE_CATALOG });

  // Cursor exposes the usable catalog per account. Keep the static catalog only
  // as a fallback, since it quickly becomes stale and different accounts can
  // have different model entitlements.
  const cursorConnectionIds = useMemo(
    () => filteredActiveProviders
      .filter((provider) => provider.provider === "cursor" && provider.id)
      .map((provider) => provider.id),
    [filteredActiveProviders],
  );
  const cursorScope = JSON.stringify(cursorConnectionIds);
  const cursorModels = cursorCatalog.scope === cursorScope ? cursorCatalog.models : EMPTY_MODELS;
  const liveConnections = useMemo(
    () => filteredActiveProviders.filter((provider) => provider.provider !== "cursor" && provider.id),
    [filteredActiveProviders],
  );
  const liveScope = JSON.stringify(liveConnections.map(({ provider, id }) => [provider, id]));
  // Catalogs belong to the connections that supplied them. Do not offer a
  // disabled account's old models while its replacement is still loading.
  const liveModelsByProvider = liveCatalog.scope === liveScope ? liveCatalog.models : EMPTY_LIVE_CATALOG;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!isOpen || cursorConnectionIds.length === 0) {
        return;
      }
      try {
        const modelLists = await Promise.all(cursorConnectionIds.map(async (connectionId) => {
          try {
            const response = await fetch(`/api/providers/${connectionId}/models`, { cache: "no-store" });
            if (!response.ok) return [];
            const data = await response.json();
            return Array.isArray(data.models) ? data.models : [];
          } catch {
            return [];
          }
        }));
        if (cancelled) return;
        const seen = new Set();
        setCursorCatalog({ scope: cursorScope, models: modelLists.flat().filter((model) => {
          if (!model?.id || seen.has(model.id)) return false;
          seen.add(model.id);
          return true;
        }) });
      } catch (error) {
        // Do not hide the static fallback when the account catalog is unavailable.
        console.warn("Unable to load Cursor models for selector:", error);
        if (!cancelled) setCursorCatalog({ scope: cursorScope, models: EMPTY_MODELS });
      }
    })();

    return () => { cancelled = true; };
  }, [isOpen, cursorConnectionIds, cursorScope]);

  // Live catalogs for the other connected providers (nvidia, openrouter, kiro,
  // ...). The provider detail page fetches the same endpoint, and the selector
  // needs the union so newly released models can be picked into combos.
  useEffect(() => {
    if (!isOpen) return undefined;
    const connections = liveConnections;
    if (connections.length === 0) return undefined;

    let cancelled = false;
    Promise.all(connections.map(async (conn) => {
      try {
        const response = await fetch(`/api/providers/${conn.id}/models`, { cache: "no-store" });
        if (!response.ok) return { provider: conn.provider, models: [] };
        const data = await response.json();
        return { provider: conn.provider, models: Array.isArray(data.models) ? data.models : [] };
      } catch {
        return { provider: conn.provider, models: [] };
      }
    }))
      .then((results) => {
        if (cancelled) return;
        const byProvider = {};
        for (const result of results) {
          const existing = byProvider[result.provider] ??= [];
          // An ID can have different kinds in two account catalogs. The
          // selector deduplicates routes after checking their kind.
          for (const model of result.models) {
            if (model?.id) existing.push(model);
          }
        }
        setLiveCatalog({ scope: liveScope, models: byProvider });
      });
    return () => { cancelled = true; };
  }, [isOpen, liveConnections, liveScope]);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/combos");
        if (!res.ok) throw new Error(`Failed to fetch combos: ${res.status}`);
        const data = await res.json();
        if (!cancelled) setCombos(data.combos || []);
      } catch (error) {
        console.error("Error fetching combos:", error);
        if (!cancelled) setCombos([]);
      }
    })();
    return () => { cancelled = true; };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/provider-nodes");
        if (!res.ok) throw new Error(`Failed to fetch provider nodes: ${res.status}`);
        const data = await res.json();
        if (!cancelled) setProviderNodes(data.nodes || []);
      } catch (error) {
        console.error("Error fetching provider nodes:", error);
        if (!cancelled) setProviderNodes([]);
      }
    })();
    return () => { cancelled = true; };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/models/custom");
        if (!res.ok) throw new Error(`Failed to fetch custom models: ${res.status}`);
        const data = await res.json();
        if (!cancelled) setCustomModels(data.models || []);
      } catch (error) {
        console.error("Error fetching custom models:", error);
        if (!cancelled) setCustomModels([]);
      }
    })();
    return () => { cancelled = true; };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/models/disabled");
        if (!res.ok) throw new Error(`Failed to fetch disabled models: ${res.status}`);
        const data = await res.json();
        if (!cancelled) setDisabledModels(data.disabled || {});
      } catch (error) {
        console.error("Error fetching disabled models:", error);
        if (!cancelled) setDisabledModels({});
      }
    })();
    return () => { cancelled = true; };
  }, [isOpen]);

  const allProviders = useMemo(() => ({ ...OAUTH_PROVIDERS, ...FREE_PROVIDERS, ...FREE_TIER_PROVIDERS, ...APIKEY_PROVIDERS }), []);

  // Group models by provider with priority order
  const groupedModels = useMemo(() => {
    const groups = {};

    // Kinds where the provider IS the model (no per-model selection needed)
    const PROVIDER_AS_MODEL_KINDS = new Set(["webSearch", "webFetch"]);
    // Kinds that map directly to model.type field
    const TYPED_KINDS = new Set(["image", "tts", "stt", "embedding", "imageToText"]);
    // For these kinds, providers without hardcoded models can still be picked (provider-as-model fallback)
    const ALLOW_PROVIDER_FALLBACK_KINDS = new Set(["tts", "image", "webFetch"]);

    // Filter a models[] array by kindFilter (keep only matching kind)
    const filterByKind = (models) => {
      // No kindFilter means the LLM selector. Keep custom models visible because
      // user-added models may have typed capabilities (for example imageToText)
      // while still being valid chat/combo targets.
      if (!kindFilter) return models.filter((m) => m.isPlaceholder || m.isCustom || !getModelKind(m) || getModelKind(m) === "llm");
      if (!TYPED_KINDS.has(kindFilter)) return models;
      return models.filter((m) => m.isPlaceholder || getModelKind(m) === kindFilter);
    };

    // Get all active provider IDs from connections (filtered by kindFilter if set)
    const activeConnectionIds = filteredActiveProviders.map(p => p.provider);

    // No-auth providers: filter by kindFilter as well
    const noAuthIds = kindFilter
      ? noAuthProviderIds.filter((id) => (AI_PROVIDERS[id]?.serviceKinds || ["llm"]).includes(kindFilter))
      : noAuthProviderIds;

    // Only show connected providers (including both standard and custom)
    const providerIdsToShow = new Set([
      ...activeConnectionIds,  // Only connected providers
      ...noAuthIds,            // No-auth providers (kind-filtered)
    ]);

    // Sort by PROVIDER_ORDER
    const sortedProviderIds = [...providerIdsToShow].sort((a, b) => {
      const indexA = PROVIDER_ORDER.indexOf(a);
      const indexB = PROVIDER_ORDER.indexOf(b);
      return (indexA === -1 ? 999 : indexA) - (indexB === -1 ? 999 : indexB);
    });

    sortedProviderIds.forEach((providerId) => {
      const alias = getProviderAlias(providerId);
      const providerInfo = allProviders[providerId] || { name: providerId, color: "#666" };
      const isCustomProvider = isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId);

      // For provider-as-model kinds (webSearch/webFetch): emit a single entry where value === providerId
      if (kindFilter && PROVIDER_AS_MODEL_KINDS.has(kindFilter)) {
        groups[providerId] = {
          name: providerInfo.name,
          alias,
          color: providerInfo.color,
          models: [{ id: providerId, name: providerInfo.name, value: providerId }],
        };
        return;
      }

      if (providerInfo.passthroughModels) {
        const liveModels = filterAdvertisedModels(providerId, liveModelsByProvider[providerId]).map((model) => ({
          id: model.id,
          name: model.name || model.id,
          value: `${alias}/${model.id}`,
          kind: getModelKind(model),
        }));
        const aliasModels = Object.entries(modelAliases)
          .filter(([, fullModel]) => fullModel.startsWith(`${alias}/`))
          .map(([aliasName, fullModel]) => ({
            id: fullModel.replace(`${alias}/`, ""),
            name: aliasName,
            value: fullModel,
          }));
        const customRegisteredModels = customModels
          .filter((m) => m.providerAlias === alias)
          .map((m) => ({
            id: m.id,
            name: m.name || m.id,
            value: `${alias}/${m.id}`,
            kind: getModelKind(m),
            isCustom: true,
          }));

        // For typed kinds, only include hardcoded typed models (aliases are typically LLM-only and lack type info)
        let combined = aliasModels;
        if (kindFilter && TYPED_KINDS.has(kindFilter)) {
          const registeredTyped = customRegisteredModels.filter((m) => getModelKind(m) === kindFilter);
          combined = [
            ...registeredTyped,
            ...filterAdvertisedModels(providerId, getModelsByProviderId(providerId))
            .filter((m) => getModelKind(m) === kindFilter)
            .map((m) => ({ id: m.id, name: m.name, value: `${alias}/${m.id}`, kind: getModelKind(m) }))
            .filter((m) => !registeredTyped.some((registered) => registered.value === m.value)),
            ...liveModels.filter((model) => getModelKind(model) === kindFilter),
          ];
          // Fallback: provider-as-model when no hardcoded models match (tts/image/webFetch only)
          if (combined.length === 0 && ALLOW_PROVIDER_FALLBACK_KINDS.has(kindFilter) &&
            !getModelsByProviderId(providerId).some((model) => getModelKind(model) === kindFilter)) {
            const supports = (providerInfo.serviceKinds || ["llm"]).includes(kindFilter);
            if (supports) combined = [{ id: providerId, name: providerInfo.name, value: alias }];
          }
        } else {
          // LLM/null kind: merge hardcoded models (e.g. mimo-free → mimo-auto) with user-added models
          const registeredLlms = customRegisteredModels.filter((m) => !getModelKind(m) || getModelKind(m) === "llm");
          const seen = new Set([...aliasModels, ...registeredLlms].map((m) => m.value));
          const hardcoded = filterAdvertisedModels(providerId, getModelsByProviderId(providerId))
            .filter((m) => !getModelKind(m) || getModelKind(m) === "llm")
            .map((m) => ({ id: m.id, name: m.name, value: `${alias}/${m.id}`, kind: getModelKind(m) }))
            .filter((m) => !seen.has(m.value));
          combined = [
            ...registeredLlms,
            ...aliasModels.filter((m) => !registeredLlms.some((registered) => registered.value === m.value)),
            ...hardcoded,
            ...liveModels.filter((model) => !getModelKind(model) || getModelKind(model) === "llm"),
          ];
        }

        const seen = new Set();
        combined = combined.filter((model) => {
          if (seen.has(model.value)) return false;
          seen.add(model.value);
          return true;
        });

        if (combined.length > 0) {
          // Check for custom name from providerNodes (for compatible providers)
          const matchedNode = providerNodes.find(node => node.id === providerId);
          const displayName = matchedNode?.name || providerInfo.name;

          groups[providerId] = {
            name: displayName,
            alias: alias,
            color: providerInfo.color,
            models: combined,
          };
        }
      } else if (isCustomProvider) {
        // Custom (openai/anthropic-compatible) providers are LLM-only — skip for typed media kinds
        if (kindFilter && TYPED_KINDS.has(kindFilter)) return;
        // Find connection object to get prefix synchronously without waiting for providerNodes fetch
        const connection = filteredActiveProviders.find(p => p.provider === providerId);
        const matchedNode = providerNodes.find(node => node.id === providerId);
        const displayName = matchedNode?.name || connection?.name || providerInfo.name;
        const nodePrefix = connection?.providerSpecificData?.prefix || matchedNode?.prefix || providerId;

        // Aliases can be stored using raw providerId or nodePrefix
        const nodeModels = Object.entries(modelAliases)
          .filter(([, fullModel]) => fullModel.startsWith(`${providerId}/`) || (nodePrefix && fullModel.startsWith(`${nodePrefix}/`)))
          .map(([aliasName, fullModel]) => {
            const modelId = fullModel.startsWith(`${providerId}/`)
              ? fullModel.slice(providerId.length + 1)
              : fullModel.slice(nodePrefix.length + 1);
            return {
              id: modelId,
              name: aliasName,
              value: `${nodePrefix}/${modelId}`,
            };
          });

        // Merge custom models registered via /api/models/custom for this provider
        // providerAlias in DB may use either the raw providerId or display prefix
        const registeredCustom = customModels
          .filter((m) => m.providerAlias === providerId || (nodePrefix && m.providerAlias === nodePrefix))
          .map((m) => ({
            id: m.id,
            name: m.name || m.id,
            value: `${nodePrefix}/${m.id}`,
            isCustom: true,
          }));

        // Merge live-discovered models from the provider endpoint (e.g. Ollama, LM Studio, vLLM) (#4177)
        const liveModels = filterAdvertisedModels(providerId, liveModelsByProvider[providerId]).map((m) => ({
          id: m.id,
          name: m.name || m.id,
          value: `${nodePrefix}/${m.id}`,
          isCustom: true,
        }));

        const seen = new Set();
        const mergedModels = [];
        for (const m of [...nodeModels, ...registeredCustom, ...liveModels]) {
          if (!seen.has(m.value)) {
            seen.add(m.value);
            mergedModels.push(m);
          }
        }

        // Always show compatible providers that are connected, even with no aliases.
        // When no aliases exist, show a placeholder so users know it's available.
        const modelsToShow = mergedModels.length > 0 ? mergedModels : [{
          id: `__placeholder__${providerId}`,
          name: `${nodePrefix}/model-id`,
          value: `${nodePrefix}/model-id`,
          isPlaceholder: true,
        }];

        groups[providerId] = {
          name: displayName,
          alias: nodePrefix,
          color: providerInfo.color,
          models: modelsToShow,
          isCustom: true,
          hasModels: mergedModels.length > 0,
        };
      } else {
        const liveModels = liveModelsByProvider[providerId] || [];
        // Hidden built-ins must not reserve an ID ahead of an operator's
        // explicit custom declaration or same-ID alias.
        const hardcodedModels = filterAdvertisedModels(providerId, (providerId === "cursor" && cursorModels.length > 0)
          ? cursorModels
          : [...liveModels, ...getModelsByProviderId(providerId)]);

        // Custom models: if no hardcoded models (e.g. openrouter), show all aliases for this provider
        // Otherwise only show aliases where aliasName === modelId ("Add Model" button pattern)
        const hasHardcoded = hardcodedModels.length > 0;
        const customAliasModels = Object.entries(modelAliases)
          .filter(([aliasName, fullModel]) =>
            fullModel.startsWith(`${alias}/`) &&
            (hasHardcoded ? aliasName === fullModel.replace(`${alias}/`, "") : true)
          )
          .map(([aliasName, fullModel]) => {
            const modelId = fullModel.replace(`${alias}/`, "");
            return { id: modelId, name: aliasName, value: fullModel, isCustom: true };
          });

        // Custom models registered via /api/models/custom (provider "Add Model" button)
        const customRegisteredModels = customModels
          .filter((m) => m.providerAlias === alias)
          .map((m) => ({ id: m.id, name: m.name || m.id, value: `${alias}/${m.id}`, kind: getModelKind(m), isCustom: true }));

        const merged = [
          ...hardcodedModels.map((m) => ({ id: m.id, name: m.name, value: `${alias}/${m.id}`, kind: getModelKind(m), ...(m.isCustom === true ? { isCustom: true } : {}) })),
          ...customAliasModels,
          ...customRegisteredModels,
        ];
        // A row of another kind must not reserve the same route before filtering.
        const seen = new Set();
        let allModels = filterByKind(merged).filter((m) => {
          if (seen.has(m.value)) return false;
          seen.add(m.value);
          return true;
        });

        // Provider-as-model fallback: providers that support the kind but have no hardcoded models
        // can still be picked (value = providerAlias). Skips embedding (always needs model).
        if (allModels.length === 0 && kindFilter && ALLOW_PROVIDER_FALLBACK_KINDS.has(kindFilter) &&
          !getModelsByProviderId(providerId).some((model) => getModelKind(model) === kindFilter)) {
          const supports = (providerInfo.serviceKinds || ["llm"]).includes(kindFilter);
          if (supports) {
            allModels = [{ id: providerId, name: providerInfo.name, value: alias }];
          }
        }

        if (allModels.length > 0) {
          groups[providerId] = {
            name: providerInfo.name,
            alias: alias,
            color: providerInfo.color,
            models: allModels,
          };
        }
      }
    });

    // Filter out disabled models per provider (disabled keyed by storage alias OR providerId)
    Object.entries(groups).forEach(([providerId, group]) => {
      group.models = filterAdvertisedModels(providerId, group.models);
      const aliasKey = getProviderAlias(providerId);
      const disabledIds = new Set([
        ...(disabledModels[aliasKey] || []),
        ...(disabledModels[providerId] || []),
      ]);
      group.models = group.models.filter((m) => !disabledIds.has(m.id));
      if (group.models.length === 0) delete groups[providerId];
    });

    return groups;
  }, [filteredActiveProviders, modelAliases, allProviders, providerNodes, customModels, disabledModels, kindFilter, cursorModels, liveModelsByProvider, noAuthProviderIds]);

  // Filter combos by search query (and hide combos when kindFilter is set — combos are LLM-only by design)
  const filteredCombos = useMemo(() => {
    if (kindFilter || capFilter) return [];
    if (!searchQuery.trim()) return combos;
    const query = searchQuery.toLowerCase();
    return combos.filter(c => (c?.name || "").toLowerCase().includes(query));
  }, [combos, searchQuery, kindFilter, capFilter]);

  // Sort models alphabetically, with added models floated to top
  const sortModels = useCallback((models) => {
    const getName = (m) => (m?.name || m?.id || m?.value || "");
    const added = models.filter(m => addedModelValues.includes(m.value)).sort((a, b) => getName(a).localeCompare(getName(b)));
    const rest = models.filter(m => !addedModelValues.includes(m.value)).sort((a, b) => getName(a).localeCompare(getName(b)));
    return [...added, ...rest];
  }, [addedModelValues]);

  // Filter models by search query
  const filteredGroups = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();

    const filtered = {};
    Object.entries(groupedModels).forEach(([providerId, group]) => {
      let models = group.models;
      // Filter by input-modality capability (vision/pdf/audioInput/videoInput).
      if (capFilter) {
        models = models.filter((m) => getCaps(m.value)?.[capFilter] === true);
        if (models.length === 0) return;
      }
      if (query) {
        const providerNameMatches = (group.name || "").toLowerCase().includes(query);
        models = models.filter(
          (m) =>
            (m?.name || m?.id || "").toLowerCase().includes(query) ||
            (m?.id || "").toLowerCase().includes(query)
        );
        if (models.length === 0 && !providerNameMatches) return;
      }
      filtered[providerId] = {
        ...group,
        models: sortModels(models),
      };
    });

    return filtered;
  }, [groupedModels, searchQuery, capFilter, getCaps, sortModels]);

  const handleSelect = (model) => {
    const value = model?.value || model?.name || model;
    const isAdded = addedModelValues.includes(value);

    if (isAdded && onDeselect) {
      onDeselect(model);
    } else {
      onSelect(model);
    }

    if (closeOnSelect) {
      onClose();
      setSearchQuery("");
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        onClose();
        setSearchQuery("");
      }}
      title={title}
      size="md"
      className="p-4!"
      footer={null}
    >
      {/* Info bar */}
      <div className="flex items-center gap-2 mb-3 px-2.5 py-2 bg-primary/8 border border-primary/20 rounded-lg text-xs text-text-muted">
        <span className="material-symbols-outlined text-primary shrink-0" style={{ fontSize: "14px" }}>info</span>
        <span>Click to add, click again to remove. Changes are saved automatically.</span>
      </div>
      {selectedModel && <ModelLifecycleBadge route={modelAliases[selectedModel] || selectedModel} kind={kindFilter} showRoute />}

      {/* Search - compact */}
      <div className="mb-3">
        <div className="relative">
          <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted text-[16px]">
            search
          </span>
          <input
            type="text"
            placeholder="Search..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 bg-surface border border-border rounded text-xs focus:outline-none focus:ring-1 focus:ring-primary/50"
          />
        </div>
      </div>

      {/* Models grouped by provider - compact */}
      <div className="max-h-[400px] overflow-y-auto space-y-3">
        {/* Combos section - always first */}
        {filteredCombos.length > 0 && (
          <div>
            <div className="flex items-center gap-1.5 mb-1.5 sticky top-0 bg-surface py-0.5">
              <span className="material-symbols-outlined text-primary text-[14px]">layers</span>
              <span className="text-xs font-medium text-primary">Combos</span>
              <span className="text-[10px] text-text-muted">({filteredCombos.length})</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {filteredCombos.map((combo) => {
                const isSelected = selectedModel === combo.name;
                return (
                  <button
                    key={combo.id}
                    onClick={() => handleSelect({ id: combo.name, name: combo.name, value: combo.name })}
                    className={`
                      px-2 py-1 rounded-xl text-xs font-medium transition-all border hover:cursor-pointer flex items-center gap-1
                      ${isSelected
                        ? "bg-primary text-white border-primary"
                        : addedModelValues.includes(combo.name)
                          ? "bg-primary border-primary text-white hover:bg-primary-hover"
                          : "bg-surface border-border text-text-main hover:border-primary/50 hover:bg-primary/5"
                      }
                    `}
                  >
                    {addedModelValues.includes(combo.name) && (
                      <span className="material-symbols-outlined leading-none" style={{ fontSize: "10px" }}>check</span>
                    )}
                    {combo.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Provider models */}
        {Object.entries(filteredGroups).map(([providerId, group]) => (
          <div key={providerId}>
            {/* Provider header */}
            <div className="flex items-center gap-1.5 mb-1.5 sticky top-0 bg-surface py-0.5">
              <ProviderIcon
                src={`/providers/${providerId}.png`}
                alt={group.name}
                size={14}
                fallbackText={(group.name || providerId).slice(0, 2).toUpperCase()}
                fallbackColor={group.color}
              />
              <span className="text-xs font-medium text-primary">
                {group.name}
              </span>
              <span className="text-[10px] text-text-muted">
                ({group.models.length})
              </span>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {group.models.map((model) => {
                const isSelected = selectedModel === model.value;
                const isPlaceholder = model.isPlaceholder;
                return (
                  <button
                    key={model.value}
                    onClick={() => handleSelect(model)}
                    title={isPlaceholder ? "Select to pre-fill, then edit model ID in the input" : undefined}
                    className={`
                      px-2 py-1 rounded-xl text-xs font-medium transition-all border hover:cursor-pointer
                      ${isPlaceholder
                        ? "border-dashed border-border text-text-muted hover:border-primary/50 hover:text-primary bg-surface italic"
                        : isSelected
                          ? "bg-primary text-white border-primary"
                          : addedModelValues.includes(model.value)
                            ? "bg-primary border-primary text-white hover:bg-primary-hover"
                            : "bg-surface border-border text-text-main hover:border-primary/50 hover:bg-primary/5"
                      }
                    `}
                  >
                    <span className="flex items-center gap-1">
                      {addedModelValues.includes(model.value) && !isPlaceholder && (
                        <span className="material-symbols-outlined leading-none" style={{ fontSize: "10px" }}>check</span>
                      )}
                      {isPlaceholder ? (
                        <>
                          <span className="material-symbols-outlined text-[11px]">edit</span>
                          {model.name}
                        </>
                      ) : model.isCustom ? (
                        <>
                          {model.name}
                          <span className="text-[9px] opacity-60 font-normal">custom</span>
                          <CapacityBadges caps={getCaps(model.value)} />
                        </>
                      ) : (
                        <>
                          {model.name}
                          <CapacityBadges caps={getCaps(model.value)} />
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}

        {Object.keys(filteredGroups).length === 0 && filteredCombos.length === 0 && (
          <div className="text-center py-4 text-text-muted">
            <span className="material-symbols-outlined text-2xl mb-1 block">
              search_off
            </span>
            <p className="text-xs">No models found</p>
          </div>
        )}
      </div>
    </Modal>
  );
}

ModelSelectModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onSelect: PropTypes.func.isRequired,
  onDeselect: PropTypes.func,
  selectedModel: PropTypes.string,
  activeProviders: PropTypes.arrayOf(
    PropTypes.shape({
      provider: PropTypes.string.isRequired,
    })
  ),
  title: PropTypes.string,
  modelAliases: PropTypes.object,
  kindFilter: PropTypes.string,
  addedModelValues: PropTypes.arrayOf(PropTypes.string),
  closeOnSelect: PropTypes.bool,
};
