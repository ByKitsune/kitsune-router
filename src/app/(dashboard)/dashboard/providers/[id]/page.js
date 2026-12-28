"use client";

import { PROVIDER_ACCOUNT_STRATEGIES, updateAccountStrategy } from "@/shared/components/accountStrategies.js";

import withRuntimeI18nPage from "@/i18n/withRuntimeI18nPage";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { googleOAuthProfile } from "open-sse/config/googleOAuth.js";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { ProviderLoadingState } from "../components/ProviderWorkspace";
import DeleteProviderNode from "../components/DeleteProviderNode";
import { useConnectionMove } from "../useConnectionMove";
import { ConnectionRows, ConnectionTools, useConnectionView } from "../components/ConnectionView";
import { connectionHold, reconcileProbes } from "../connectionView.js";
import { forEachRow, setRowsActive } from "@/shared/hooks/useVisibleSelection.js";
import Image from "next/image";
import { getProviderIconSrc, markProviderIconMissing } from "@/shared/utils/providerIcon";
import { Card, Button, Modal, OAuthModal, KiroOAuthWrapper, CursorAuthModal, ZedAuthModal, IFlowCookieModal, GitLabAuthModal, Select, EditConnectionModal, NoAuthProxyCard, ConfirmModal } from "@/shared/components";
import { OAUTH_PROVIDERS, APIKEY_PROVIDERS, FREE_PROVIDERS, FREE_TIER_PROVIDERS, WEB_COOKIE_PROVIDERS, getProviderAlias, isOpenAICompatibleProvider, isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { connectionValidationResult } from "@/shared/utils/connectionValidation";
import { UPSTREAM_ACCOUNT_POLICY_DENIED } from "open-sse/config/errorConfig.js";
import { routableAccount } from "@/shared/utils/enabledModels.js";
import { getModelsByProviderId, getModelKind, filterAdvertisedModels } from "@/shared/constants/models";
import ModelLifecycleBadge from "@/shared/components/ModelLifecycleBadge";
import { isModelRetired } from "open-sse/providers/modelLifecycle.js";
import { getThinkingLevels } from "open-sse/providers/thinkingLevels.js";
import { getServiceTierOptions, isServiceTierMode } from "open-sse/providers/serviceTiers.js";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { useModelCaps } from "@/shared/hooks/useModelCaps";
import { translate } from "@/i18n/runtime";
import { fetchSuggestedModels } from "@/shared/utils/providerModelsFetcher";
import { canProbeModelKind, catalogModelKind, getProviderCustomModelRows, MODEL_KIND_LABELS, providerModelKinds, providerModelPrefix, supportsChatAudio } from "@/shared/utils/providerCustomModels";
import { createDisabledModelMatcher } from "@/shared/utils/disabledModels.js";
import ModelRow from "./ModelRow";
import CompatibleModelsSection from "./CompatibleModelsSection";
import AddApiKeyModal from "./AddApiKeyModal";
import EditCompatibleNodeModal from "./EditCompatibleNodeModal";
import AddCustomModelModal from "./AddCustomModelModal";
import BulkImportCodexModal from "./BulkImportCodexModal";
import BulkImportGrokCliModal from "./BulkImportGrokCliModal";

const ONE_BY_ONE_DELAY_MS = 1000;

const AUTO_PING_SETTINGS_KEYS = {
  claude: "claudeAutoPing",
  codex: "codexAutoPing",
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ProviderDetailPage() {
  const { id } = useParams();
  return <ProviderDetail key={id} providerId={id} />;
}

function ProviderDetail({ providerId }) {
  const router = useRouter();
  const providerScope = useMemo(() => ({ providerId }), [providerId]);
  const providerRequestsRef = useRef(null);
  const { getCaps } = useModelCaps();
  const [connections, setConnections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [providerNode, setProviderNode] = useState(null);
  const [deniedScope, setDeniedScope] = useState(null);
  const [proxyPools, setProxyPools] = useState([]);
  const [oauthScope, setOAuthScope] = useState(null);
  const showOAuthModal = oauthScope === providerScope;
  const [showIFlowCookieModal, setShowIFlowCookieModal] = useState(false);
  const [showAddApiKeyModal, setShowAddApiKeyModal] = useState(false);
  const [addConnectionError, setAddConnectionError] = useState("");
  const [showBulkImportCodex, setShowBulkImportCodex] = useState(false);
  const [showBulkImportGrokCli, setShowBulkImportGrokCli] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const connectionEditor = useRef(null);
  const [showEditNodeModal, setShowEditNodeModal] = useState(false);
  const [showBulkProxyModal, setShowBulkProxyModal] = useState(false);
  const [selectedConnection, setSelectedConnection] = useState(null);
  const [modelAliases, setModelAliases] = useState({});
  const [customCatalog, setCustomCatalog] = useState(null);
  const customModels = customCatalog?.models || [];
  const [customError, setCustomError] = useState("");
  const [nodePrefix, setNodePrefix] = useState(null);
  const [headerImgError, setHeaderImgError] = useState(false);
  const [modelTestResults, setModelTestResults] = useState({});
  const [modelTestError, setModelTestError] = useState(null);
  const [testingModelRequests, setTestingModelRequests] = useState({});
  const [showAddCustomModel, setShowAddCustomModel] = useState(false);
  const [editingModelCaps, setEditingModelCaps] = useState(null);
  const [accountsFailed, setAccountsFailed] = useState(false);
  const [refreshingAccounts, setRefreshingAccounts] = useState(false);
  const [connectionAction, setConnectionAction] = useState(null);
  const [connectionResult, setConnectionResult] = useState(null);
  const [bulkUpdatingProxy, setBulkUpdatingProxy] = useState(false);
  const [providerStrategy, setProviderStrategy] = useState(null);
  const [providerStickyLimit, setProviderStickyLimit] = useState("");
  const [thinkingMode, setThinkingMode] = useState("auto");
  const [serviceTierConfig, setServiceTierConfig] = useState({ providerId: null, mode: "auto", loaded: false, saving: false, error: "" });
  const [autoPing, setAutoPing] = useState(null);
  const [pingError, setPingError] = useState("");
  const [savingPing, setSavingPing] = useState(false);
  const actionFocus = useRef(null);
  const [suggestions, setSuggestions] = useState(null);
  const suggestedModels = suggestions?.scope === providerScope ? suggestions.rows : [];
  const [liveCatalog, setLiveCatalog] = useState(null);
  const [kiloFreeModels, setKiloFreeModels] = useState([]);
  const [modelSearch, setModelSearch] = useState("");
  const [modelFilter, setModelFilter] = useState("all"); // all | enabled | disabled
  const [liveFetching, setLiveFetching] = useState(false);
  const [disabledModelIds, setDisabledModelIds] = useState(null);
  const [disabledError, setDisabledError] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  const [oneByOneRunning, setOneByOneRunning] = useState(false);
  const [oneByOneStopping, setOneByOneStopping] = useState(false);
  const [oneByOneCurrentConnectionId, setOneByOneCurrentConnectionId] = useState(null);
  const [oneByOneResults, setOneByOneResults] = useState({});
  const [oneByOneSummary, setOneByOneSummary] = useState(null);
  const view = useConnectionView(connections, oneByOneResults, () => setConnectionResult(null));
  const { selection, headingRef } = view;
  const [importingQoderModels, setImportingQoderModels] = useState(false);
  const { copied, copy } = useCopyToClipboard();

  useEffect(() => {
    const requests = {
      scope: providerScope,
      settingsRead: 0,
      settingsMutation: 0,
      pendingSettingsMutations: 0,
      speedSave: null,
      thinkingMode: "auto",
      serviceTierMode: "auto",
      testGeneration: 0,
      modelTests: new Map(),
      lifetime: new AbortController(),
      customRead: 0,
      disabledRead: 0,
      connectionMutation: 0,
    };
    providerRequestsRef.current = requests;
    return () => {
      if (providerRequestsRef.current === requests) providerRequestsRef.current = null;
      requests.lifetime.abort();
      requests.accountRead?.abort();
      requests.probes?.abort();
      requests.liveRead?.abort();
      for (const probe of requests.modelTests.values()) probe.controller.abort();
    };
  }, [providerScope]);

  const invalidateModelTests = useCallback((requests) => {
    if (providerRequestsRef.current !== requests) return;
    requests.testGeneration += 1;
    for (const probe of requests.modelTests.values()) probe.controller.abort();
    requests.modelTests.clear();
    setModelTestResults({});
    setTestingModelRequests({});
    setModelTestError(null);
  }, []);

  const googleProfile = googleOAuthProfile(providerId);
  const [googleAccess, setGoogleAccess] = useState(null);
  const [googleRiskPrompt, setGoogleRiskPrompt] = useState(null);
  const accessStatus = googleAccess?.scope === providerScope ? googleAccess.status : "loading";
  const officialAgentOnly = !!googleProfile && accessStatus !== "enabled";

  useEffect(() => {
    if (!googleProfile) return;
    const controller = new AbortController();
    fetch(`/api/oauth/${googleProfile}/risk-status`, { cache: "no-store", signal: controller.signal })
      .then(async res => {
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (data.provider !== googleProfile || typeof data.enabled !== "boolean") throw new Error();
        if (!controller.signal.aborted) {
          setGoogleAccess({ scope: providerScope, status: data.enabled ? "enabled" : "disabled" });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setGoogleAccess({ scope: providerScope, status: "error" });
      });
    return () => controller.abort();
  }, [googleProfile, providerScope]);

  const triggerOAuthConnection = () => {
    if (officialAgentOnly) return;
    if (googleProfile) {
      setGoogleRiskPrompt(providerScope);
      return;
    }
    if (isOAuth) {
      setOAuthScope(providerScope);
      return;
    }
    setAddConnectionError("");
    setShowAddApiKeyModal(true);
  };

  const triggerApiKeyConnection = () => {
    setAddConnectionError("");
    setShowAddApiKeyModal(true);
  };

  const triggerAddConnection = () => {
    if (isOAuth) {
      triggerOAuthConnection();
      return;
    }
    triggerApiKeyConnection();
  };

  const providerInfo = providerNode
    ? {
        id: providerNode.id,
        name: providerNode.name || (providerNode.type === "anthropic-compatible" ? "Anthropic Compatible" : "OpenAI Compatible"),
        color: providerNode.type === "anthropic-compatible" ? "#D97757" : "#10A37F",
        textIcon: providerNode.type === "anthropic-compatible" ? "AC" : "OC",
        apiType: providerNode.apiType,
        baseUrl: providerNode.baseUrl,
        type: providerNode.type,
      }
    : (OAUTH_PROVIDERS[providerId] || APIKEY_PROVIDERS[providerId] || FREE_PROVIDERS[providerId] || FREE_TIER_PROVIDERS[providerId] || WEB_COOKIE_PROVIDERS[providerId]);
  const authModes = providerInfo?.authModes || [];
  const isOAuth = !!OAUTH_PROVIDERS[providerId] || !!FREE_PROVIDERS[providerId] || authModes.includes("oauth");
  const supportsApiKeyAuth = !!APIKEY_PROVIDERS[providerId] || authModes.includes("apikey");
  const isFreeNoAuth = !!FREE_PROVIDERS[providerId]?.noAuth;
  const activeConnections = accountsFailed ? [] : view.available;
  const liveConnectionId = officialAgentOnly ? null : activeConnections[0]?.id;
  const liveCredential = activeConnections[0]?.credentialEpoch;
  const liveModels = liveCatalog?.connectionId === liveConnectionId && liveCatalog?.credentialEpoch === liveCredential
    ? liveCatalog?.models : null;
  const models = useMemo(() => {
    const rows = new Map();
    for (const source of [getModelsByProviderId(providerId), liveModels, kiloFreeModels]) {
      for (const model of filterAdvertisedModels(providerId, source)) {
        if (typeof model?.id !== "string" || rows.has(model.id) || catalogModelKind(model) !== "llm") continue;
        rows.set(model.id, model.type && !model.kind ? { ...model, kind: "llm" } : model);
      }
    }
    return [...rows.values()];
  }, [providerId, liveModels, kiloFreeModels]);
  const providerAlias = getProviderAlias(providerId);
  
  const isOpenAICompatible = isOpenAICompatibleProvider(providerId);
  const isAnthropicCompatible = isAnthropicCompatibleProvider(providerId);
  const isCompatible = isOpenAICompatible || isAnthropicCompatible;
  const hasDualAuthModes = !isCompatible && isOAuth && supportsApiKeyAuth;
  const oauthConnectionLabel =
    providerId === "xai" ? "Grok Build OAuth"
    : providerId === "grok-cli" ? "Grok CLI Device Login"
    : providerId === "kimi" ? "Kimi Coding OAuth"
    : "OAuth";
  const apiKeyConnectionLabel =
    providerId === "xai" ? "xAI API Key"
    : providerId === "kimi" ? "Kimi API Key"
    : providerId === "qoder" ? "PAT"
    : "API Key";
  // Resolve suffix "(level)" for a model when a thinking level is picked and the model supports it.
  const resolveThinkingSuffix = (modelId) => {
    if (!thinkingMode || thinkingMode === "auto") return null;
    const levels = getThinkingLevels(providerId, modelId);
    return levels && levels.includes(thinkingMode) ? thinkingMode : null;
  };
  const serviceTierOptions = (providerId === "openai" || providerId === "codex")
    ? (getServiceTierOptions(providerId) || [])
    : [];
  const hasServiceTiers = serviceTierOptions.length > 0;
  const currentServiceTier = serviceTierConfig.scope === providerScope ? serviceTierConfig : null;
  const serviceTierMode = currentServiceTier?.mode || "auto";
  const serviceTierUnavailable = hasServiceTiers && (!currentServiceTier?.loaded || currentServiceTier.saving);
  const serviceTierLabel = serviceTierOptions.find((option) => option.value === serviceTierMode)?.label || serviceTierMode;
  const hasCurrentLiveModels = activeConnections.length === 1 && !!liveModels;
  const getServiceTierWarning = (modelId) => {
    if (!hasServiceTiers) return null;
    // One account's catalog cannot establish eligibility for a multi-account route.
    const model = (hasCurrentLiveModels && liveModels.find((entry) => entry.id === modelId)) || modelId;
    const options = getServiceTierOptions(providerId, model) || [];
    return options.some((option) => option.value === serviceTierMode)
      ? null
      : `${serviceTierLabel} is not supported for this model. Choose another processing speed; no fallback is applied.`;
  };
  const providerStorageAlias = isCompatible ? providerId : providerAlias;
  const isModelDisabled = useMemo(() => createDisabledModelMatcher(providerStorageAlias, disabledModelIds || []), [providerStorageAlias, disabledModelIds]);
  const modelTestContext = JSON.stringify([providerId, providerStorageAlias, thinkingMode, serviceTierMode, liveConnectionId, liveCredential]);
  const getModelTestStatus = (modelId) => {
    const result = modelTestResults[modelId];
    return result?.scope === providerScope && result.context === modelTestContext ? result.status : undefined;
  };
  const isModelTesting = (modelId) => {
    const request = testingModelRequests[modelId];
    return request?.scope === providerScope && request.context === modelTestContext;
  };
  const modelsTestError = modelTestError?.scope === providerScope && modelTestError.context === modelTestContext
    ? modelTestError.message
    : "";
  const setModelsTestError = (message) => setModelTestError(message
    ? { scope: providerScope, context: modelTestContext, message }
    : null);
  // Union of levels across this provider's reasoning models — drives the level picker options.
  // Include custom models too (e.g. manually added gpt-5.6-sol → max).
  const providerThinkingLevels = (() => {
    const set = new Set();
    const seen = new Set();
    const addLevels = (modelId) => {
      if (!modelId || seen.has(modelId)) return;
      seen.add(modelId);
      const lv = getThinkingLevels(providerId, modelId);
      if (lv) lv.forEach((l) => { if (l !== "none") set.add(l); });
    };
    for (const m of models) addLevels(m.id);
    for (const m of kiloFreeModels) addLevels(m.id);
    for (const entry of customModels) {
      if (entry.providerAlias !== providerStorageAlias) continue;
      if ((entry.kind || entry.type || "llm") !== "llm") continue;
      addLevels(entry.id);
    }
    return set.size ? ["auto", ...[...set]] : null;
  })();
  const providerDisplayAlias = isCompatible ? (nodePrefix || providerId) : providerAlias;
  const modelKinds = providerModelKinds(providerId);
  const availableModels = useMemo(() => {
    const builtIn = new Map(models.map(model => [model.id, model]));
    const custom = getProviderCustomModelRows({
      customModels: customCatalog?.models, modelAliases, providerAlias: providerStorageAlias,
      displayAlias: providerDisplayAlias, type: null,
    });
    const rows = [];
    for (const model of custom) {
      const builtin = model.type === "llm" ? builtIn.get(model.id) : null;
      if (builtin) {
        if (model.source === "custom") builtIn.set(model.id, {
          ...builtin, ...model, name: model.name !== model.id ? model.name : builtin.name || model.id,
        });
        continue;
      }
      rows.push(model);
    }
    return rows.concat([...builtIn.values()]);
  }, [customCatalog, modelAliases, models, providerStorageAlias, providerDisplayAlias]);
  const [modelTypeFilter, setModelTypeFilter] = useState("all");
  const visibleModels = useMemo(() => {
    const query = modelSearch.trim().toLowerCase();
    const enabled = [], disabled = [];
    const kinds = new Set();
    const seen = new Set();
    const matches = (row, kind) => (modelTypeFilter === "all" || modelTypeFilter === kind)
      && (!query || `${providerDisplayAlias}/${row.id}`.toLowerCase().includes(query)
        || String(row.name || row.alias || "").toLowerCase().includes(query));
    for (const model of availableModels) {
      const kind = getModelKind(model, "llm");
      kinds.add(kind);
      if (!matches(model, kind)) continue;
      if (isModelDisabled(model.id)) {
        if (!seen.has(model.id)) disabled.push(model);
        seen.add(model.id);
      } else enabled.push(model);
    }
    for (const model of getModelsByProviderId(providerId)) {
      if (!seen.has(model.id) && getModelKind(model, "llm") === "llm" && matches(model, "llm") && isModelDisabled(model.id)) {
        disabled.push(model);
        seen.add(model.id);
      }
    }
    return { enabled, disabled, kinds };
  }, [availableModels, providerDisplayAlias, providerId, modelSearch, modelTypeFilter, isModelDisabled]);

  const fetchDisabledModels = useCallback(async () => {
    const requests = providerRequestsRef.current;
    if (!requests) return;
    const read = ++requests.disabledRead;
    try {
      const res = await fetch(`/api/models/disabled?providerAlias=${encodeURIComponent(providerStorageAlias)}`, {
        cache: "no-store", signal: requests.lifetime.signal,
      });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.ids)) throw new Error();
      if (requests.disabledRead === read && !requests.lifetime.signal.aborted) {
        setDisabledModelIds(data.ids);
        setDisabledError(false);
      }
    } catch {
      if (requests.disabledRead === read && !requests.lifetime.signal.aborted) setDisabledError(true);
    }
  }, [providerStorageAlias]);

  const changeDisabledModels = async (ids, enable = false) => {
    const requests = providerRequestsRef.current;
    if (!requests) return;
    const { signal } = requests.lifetime;
    try {
      const params = new URLSearchParams({ providerAlias: providerStorageAlias });
      if (enable && ids.length) params.set("id", ids[0]);
      const res = enable
        ? await fetch(`/api/models/disabled?${params}`, { method: "DELETE", signal })
        : await fetch("/api/models/disabled", {
          method: "POST", headers: { "Content-Type": "application/json" }, signal,
          body: JSON.stringify({ providerAlias: providerStorageAlias, ids }),
        });
      if (!res.ok) throw new Error();
      if (!signal.aborted) {
        invalidateModelTests(requests);
        await fetchDisabledModels();
      }
    } catch {
      if (!signal.aborted) setDisabledError(true);
    }
  };

  const handleDisableAll = ids => {
    if (!ids.length) return;
    setConfirmState({
      title: "Disable All Models",
      message: `Disable all ${ids.length} model(s)?`,
      onConfirm: () => { setConfirmState(null); void changeDisabledModels(ids); },
    });
  };

  // Define callbacks BEFORE the useEffect that uses them
  const fetchAliases = useCallback(async () => {
    try {
      const res = await fetch("/api/models/alias");
      const data = await res.json();
      if (res.ok) {
        setModelAliases(data.aliases || {});
      }
    } catch (error) {
      console.log("Error fetching aliases:", error);
    }
  }, []);

  const fetchCustomModels = useCallback(async () => {
    const requests = providerRequestsRef.current;
    if (!requests) return;
    const read = ++requests.customRead;
    const { signal } = requests.lifetime;
    try {
      const res = await fetch("/api/models/custom", { cache: "no-store", signal });
      const data = await res.json();
      if (!res.ok || !Array.isArray(data.models)) throw new Error();
      if (!signal.aborted && read === requests.customRead) {
        setCustomCatalog(data);
        setCustomError("");
      }
    } catch {
      if (!signal.aborted && read === requests.customRead) setCustomError("Failed to fetch custom models");
    }
  }, []);

  const refreshCustomModels = async () => {
    window.dispatchEvent(new Event("customModelChanged"));
    await fetchCustomModels();
  };

  // Fetch free models from Kilo API for kilocode provider
  useEffect(() => {
    if (providerId !== "kilocode") return;
    const controller = new AbortController();
    fetch("/api/providers/kilo/free-models", { signal: controller.signal })
      .then((res) => res.ok ? res.json() : null)
      .then((data) => { if (!controller.signal.aborted && Array.isArray(data?.models)) setKiloFreeModels(data.models); })
      .catch(() => {});
    return () => controller.abort();
  }, [providerId]);

  // Account-only reads never rehydrate unrelated settings (or re-run probes).
  // A response from before an edit, route change or newer read cannot win.
  const refreshConnections = useCallback(async (probed = null) => {
    const requests = providerRequestsRef.current;
    if (requests?.scope !== providerScope || requests.changingConnections) return;
    if (!probed && requests.probes) {
      requests.probes.abort();
      requests.probes = null;
      setOneByOneRunning(false);
      setOneByOneStopping(false);
      setOneByOneCurrentConnectionId(null);
    }
    requests.accountRead?.abort();
    const controller = new AbortController();
    requests.accountRead = controller;
    const mutation = requests.connectionMutation;
    const isCurrent = () => !controller.signal.aborted && requests.connectionMutation === mutation;
    setRefreshingAccounts(true);
    try {
      const response = await fetch("/api/providers", { cache: "no-store", signal: controller.signal });
      if (!isCurrent()) return;
      if (response.status === 401) {
        setDeniedScope(providerScope);
        return;
      }
      const data = response.ok ? await response.json() : null;
      if (!isCurrent()) return;
      if (!Array.isArray(data?.connections)) {
        setAccountsFailed(true);
        return;
      }
      const rows = data.connections.filter(row => row.provider === providerId);
      setConnections(rows);
      setAccountsFailed(false);
      if (probed) {
        const current = reconcileProbes(probed.rows, rows, probed.results);
        setOneByOneResults(current);
        if (Object.keys(current).length !== probed.completed) setOneByOneSummary(null);
      } else {
        setOneByOneResults({});
        setOneByOneSummary(null);
        setConnectionResult(null);
      }
    } catch {
      if (isCurrent()) setAccountsFailed(true);
    } finally {
      if (requests.accountRead === controller && !controller.signal.aborted) {
        requests.accountRead = null;
        setRefreshingAccounts(false);
      }
    }
  }, [providerId, providerScope]);

  const fetchConnections = useCallback(async () => {
    const requests = providerRequestsRef.current;
    if (requests?.scope !== providerScope) return;
    const read = ++requests.settingsRead;
    const mutation = requests.settingsMutation;
    const pingVersion = requests.pingVersion;
    const startedDuringMutation = requests.pendingSettingsMutations > 0;
    const isCurrent = () => providerRequestsRef.current === requests && requests.settingsRead === read;
    const canHydrateSettings = () => isCurrent() && !startedDuringMutation
      && requests.pendingSettingsMutations === 0 && requests.settingsMutation === mutation;
    const reportSettingsError = () => {
      if (!canHydrateSettings()) return;
      setServiceTierConfig((previous) => {
        const current = previous.scope === providerScope ? previous : null;
        return {
          ...current,
          scope: providerScope,
          providerId,
          mode: current?.mode || "auto",
          loaded: current?.loaded === true,
          saving: false,
          error: current?.loaded
            ? "Could not refresh processing speed settings. Previous setting retained."
            : "Could not load processing speed settings. Reload to retry.",
        };
      });
    };
    try {
      const options = { cache: "no-store", signal: requests.lifetime.signal };
      const [, nodesRes, proxyPoolsRes, settingsRes] = await Promise.all([
        refreshConnections(),
        fetch("/api/provider-nodes", options),
        fetch("/api/proxy-pools?isActive=true", options),
        fetch("/api/settings", options),
      ]);
      if (!isCurrent()) return;
      if ([nodesRes, proxyPoolsRes, settingsRes].some(res => res.status === 401)) {
        setDeniedScope(providerScope);
        return;
      }
      const [nodesData, proxyPoolsData, settingsData] = await Promise.all([
        nodesRes.json(), proxyPoolsRes.json(), settingsRes.ok ? settingsRes.json() : {},
      ]);
      if (!isCurrent()) return;
      if (proxyPoolsRes.ok) {
        setProxyPools(proxyPoolsData.proxyPools || []);
      }
      // Load per-provider strategy override
      const override = (settingsData.providerStrategies || {})[providerId] || {};
      setProviderStrategy(override.fallbackStrategy || null);
      setProviderStickyLimit(override.stickyRoundRobinLimit != null ? String(override.stickyRoundRobinLimit) : "1");
      // Reads begun before/during a mutation cannot replace the saved selection.
      if (canHydrateSettings() && settingsRes.ok) {
        const nextThinking = settingsData.providerThinking?.[providerId]?.mode || "auto";
        const nextSpeed = settingsData.providerServiceTier?.[providerId]?.mode || "auto";
        if (requests.thinkingMode !== nextThinking || requests.serviceTierMode !== nextSpeed) {
          invalidateModelTests(requests);
        }
        requests.thinkingMode = nextThinking;
        requests.serviceTierMode = nextSpeed;
        setThinkingMode(nextThinking);
        setServiceTierConfig({ scope: providerScope, providerId, mode: nextSpeed, loaded: true, saving: false, error: "" });
      } else if (!settingsRes.ok) {
        reportSettingsError();
      }
      const pingKey = AUTO_PING_SETTINGS_KEYS[providerId];
      if (pingKey && !requests.savingPing && requests.pingVersion === pingVersion && settingsRes.ok) {
        setAutoPing(settingsData[pingKey]?.connections || {});
        setPingError("");
      }
      if (nodesRes.ok) {
        let node = (nodesData.nodes || []).find((entry) => entry.id === providerId) || null;

        // Newly created compatible nodes can be briefly unavailable on one worker.
        // Retry a few times before showing "Provider not found".
        if (!node && isCompatible) {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 150));
            if (!isCurrent()) return;
            const retryRes = await fetch("/api/provider-nodes", options);
            if (!retryRes.ok) continue;
            const retryData = await retryRes.json();
            node = (retryData.nodes || []).find((entry) => entry.id === providerId) || null;
            if (node) break;
          }
        }

        if (isCurrent()) {
          setProviderNode(node);
          if (node) setNodePrefix(providerModelPrefix(providerId, node.prefix, nodesData.nodes || []));
        }
      }
    } catch (error) {
      console.log("Error fetching connections:", error);
      reportSettingsError();
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [providerId, providerScope, isCompatible, invalidateModelTests, refreshConnections]);

  const handleUpdateNode = async (formData) => {
    try {
      const res = await fetch(`/api/provider-nodes/${providerId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });
      const data = await res.json();
      if (res.ok) {
        setProviderNode(data.node);
        await fetchConnections();
        setShowEditNodeModal(false);
        return null;
      }
      return data.error || "Failed to save";
    } catch {
      return "Network error";
    }
  };

  const saveProviderStrategy = async (strategy, stickyLimit) => {
    try {
      const settingsRes = await fetch("/api/settings", { cache: "no-store" });
      if (!settingsRes.ok) return;
      const settingsData = await settingsRes.json();
      const updated = updateAccountStrategy(settingsData.providerStrategies, providerId, strategy, stickyLimit);

      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerStrategies: updated }),
      });
    } catch (error) {
      console.log("Error saving provider strategy:", error);
    }
  };

  const handleStrategyChange = (event) => {
    const strategy = event.target.value === "inherit" ? null : event.target.value;
    const enabled = strategy === "round-robin";
    const sticky = enabled ? (providerStickyLimit || "1") : providerStickyLimit;
    if (enabled && !providerStickyLimit) setProviderStickyLimit("1");
    setProviderStrategy(strategy);
    saveProviderStrategy(strategy, sticky);
  };

  const handleStickyLimitChange = (value) => {
    setProviderStickyLimit(value);
    saveProviderStrategy("round-robin", value);
  };

  const saveThinkingConfig = async (mode) => {
    try {
      const settingsRes = await fetch("/api/settings", { cache: "no-store" });
      const settingsData = settingsRes.ok ? await settingsRes.json() : {};
      const current = settingsData.providerThinking || {};
      const updated = { ...current };
      if (!mode || mode === "auto") {
        delete updated[providerId];
      } else {
        updated[providerId] = { mode };
      }
      await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerThinking: updated }),
      });
    } catch (error) {
      console.log("Error saving thinking config:", error);
    }
  };

  const handleThinkingModeChange = async (mode) => {
    const requests = providerRequestsRef.current;
    if (requests?.scope !== providerScope) return;
    requests.settingsMutation += 1;
    requests.pendingSettingsMutations += 1;
    requests.thinkingMode = mode;
    invalidateModelTests(requests);
    setThinkingMode(mode);
    try {
      await saveThinkingConfig(mode);
    } finally {
      requests.pendingSettingsMutations -= 1;
      requests.settingsMutation += 1;
    }
  };

  const saveServiceTierConfig = async (mode) => {
    if (!hasServiceTiers || serviceTierUnavailable || !isServiceTierMode(mode)) return;
    const requests = providerRequestsRef.current;
    if (requests?.scope !== providerScope || requests.speedSave) return;
    const save = {};
    requests.speedSave = save;
    requests.settingsMutation += 1;
    requests.pendingSettingsMutations += 1;
    invalidateModelTests(requests);
    setServiceTierConfig((previous) => previous.scope === providerScope
      ? { ...previous, saving: true, error: "" }
      : previous);
    try {
      // Read the current map before updating only this provider's override.
      const settingsRes = await fetch("/api/settings", { cache: "no-store" });
      if (!settingsRes.ok) throw new Error("Could not read current settings.");
      const settingsData = await settingsRes.json();
      const updated = { ...(settingsData.providerServiceTier || {}) };
      if (mode === "auto") {
        delete updated[providerId];
      } else {
        updated[providerId] = { mode };
      }
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerServiceTier: updated }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "The server rejected the setting.");
      }
      if (providerRequestsRef.current !== requests) return;
      requests.serviceTierMode = mode;
      setServiceTierConfig((previous) => previous.scope === providerScope
        ? { ...previous, mode, saving: false, error: "" }
        : previous);
    } catch (error) {
      if (providerRequestsRef.current !== requests) return;
      setServiceTierConfig((previous) => previous.scope === providerScope
        ? { ...previous, saving: false, error: `Processing speed was not saved. Previous setting retained. ${error.message || "Network error."}` }
        : previous);
    } finally {
      if (requests.speedSave === save) requests.speedSave = null;
      requests.pendingSettingsMutations -= 1;
      requests.settingsMutation += 1;
    }
  };

  const handleAutoPingConnection = useCallback(async (connectionId, on) => {
    const requests = providerRequestsRef.current;
    const key = AUTO_PING_SETTINGS_KEYS[providerId];
    if (requests?.scope !== providerScope || requests.savingPing || !key) return;
    requests.savingPing = true;
    setSavingPing(true);
    const { signal } = requests.lifetime;
    try {
      // PATCH replaces the complete preference map. Preserve sibling opt-ins
      // and never claim a quota-consuming action was changed without a receipt.
      const read = await fetch("/api/settings", { cache: "no-store", signal, redirect: "error" });
      const settings = read.ok ? await read.json() : null;
      if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new Error();
      if (signal.aborted) return;
      const current = settings[key] || {};
      const next = { ...current, connections: { ...current.connections, [connectionId]: on } };
      const response = await fetch("/api/settings", {
        method: "PATCH", signal, redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: next }),
      });
      const saved = response.ok ? (await response.json())?.[key]?.connections : null;
      if (saved?.[connectionId] !== on) throw new Error();
      if (!signal.aborted) setAutoPing(saved);
    } catch {
      if (!signal.aborted) setPingError("Could not confirm the change. Reload quota settings before trying again.");
    } finally {
      requests.savingPing = false;
      requests.pingVersion = (requests.pingVersion || 0) + 1;
      if (!signal.aborted) setSavingPing(false);
    }
  }, [providerId, providerScope]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await Promise.all([fetchConnections(), fetchAliases(), fetchCustomModels(), fetchDisabledModels()]);
      if (cancelled) return;
    })();
    return () => { cancelled = true; };
  }, [fetchConnections, fetchAliases, fetchCustomModels, fetchDisabledModels]);

  // A delayed initial load must not win over a manual refresh or the next account.
  const loadLiveModels = useCallback(async (refresh = false) => {
    const requests = providerRequestsRef.current;
    if (!requests || isCompatible || !liveConnectionId) return;
    requests.liveRead?.abort();
    const controller = new AbortController();
    requests.liveRead = controller;
    if (refresh) setLiveFetching(true);
    try {
      const res = await fetch(`/api/providers/${encodeURIComponent(liveConnectionId)}/models${refresh ? "?refresh=1" : ""}`,
        { cache: "no-store", signal: controller.signal });
      const data = await res.json();
      if (controller.signal.aborted) return;
      if (!res.ok || !Array.isArray(data.models)) throw new Error();
      setLiveCatalog({ connectionId: liveConnectionId, credentialEpoch: liveCredential, models: data.models });
      if (refresh) setCustomError(data.warning ? "Live catalog unavailable. Showing configured models." : "");
    } catch {
      if (refresh && !controller.signal.aborted) setCustomError("Failed to fetch models, please check the API key");
    } finally {
      if (requests.liveRead === controller) {
        requests.liveRead = null;
        setLiveFetching(false);
      }
    }
  }, [liveConnectionId, liveCredential, isCompatible]);

  useEffect(() => {
    const requests = providerRequestsRef.current;
    void loadLiveModels();
    return () => requests?.liveRead?.abort();
  }, [loadLiveModels]);

  // Fetch suggested models from provider's public API (if configured)
  useEffect(() => {
    const fetcher = (OAUTH_PROVIDERS[providerId] || APIKEY_PROVIDERS[providerId] || FREE_PROVIDERS[providerId] || FREE_TIER_PROVIDERS[providerId])?.modelsFetcher;
    if (!fetcher) return;
    const controller = new AbortController();
    fetchSuggestedModels(fetcher, { signal: controller.signal }).then(rows => {
      if (!controller.signal.aborted) setSuggestions({ scope: providerScope, rows });
    });
    return () => controller.abort();
  }, [providerId, providerScope]);

  const handleDeleteAlias = async (alias) => {
    try {
      const res = await fetch(`/api/models/alias?alias=${encodeURIComponent(alias)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        await fetchAliases();
      }
    } catch (error) {
      console.log("Error deleting alias:", error);
    }
  };

  const saveCustomModel = async (model, storageAlias = providerStorageAlias) => {
    try {
      const res = await fetch("/api/models/custom", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...model, providerAlias: storageAlias, importRevision: customCatalog?.importRevision }),
      });
      if (!res.ok) return res.status === 409 ? "Provider configuration changed. Reload before saving." : "Failed to save";
      await refreshCustomModels();
      return null;
    } catch {
      return "Network error";
    }
  };

  const handleDeleteCustomModel = async (model) => {
    try {
      const params = new URLSearchParams({ providerAlias: model.storageAlias || providerStorageAlias, id: model.id, type: model.storedType || model.type });
      if (customCatalog?.importRevision) params.set("importRevision", customCatalog.importRevision);
      const res = await fetch(`/api/models/custom?${params}`, { method: "DELETE" });
      if (res.ok) await refreshCustomModels();
      else setCustomError(res.status === 409 ? "Provider configuration changed. Reload before saving." : "Failed to remove model.");
    } catch {
      setCustomError("Network error");
    }
  };

  // Fetch Qoder model list and automatically add to available models
  const handleImportQoderModels = async () => {
    if (importingQoderModels) return;
    const activeConnection = activeConnections[0];
    if (!activeConnection) {
      alert(translate("Please add an active Qoder connection first"));
      return;
    }

    setImportingQoderModels(true);
    try {
      const res = await fetch(`/api/providers/${activeConnection.id}/models`);
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || translate("Failed to fetch models"));
        return;
      }
      const models = data.models || [];
      if (models.length === 0) {
        alert(translate("No models returned"));
        return;
      }

      let importedCount = 0;
      for (const model of models) {
        const modelId = model.id || model.name;
        if (!modelId) continue;
        
        // Qoder model ID format may be "qoder/auto" or "auto", need to remove prefix
        const cleanModelId = modelId.replace(/^qoder\//, "");
        const alreadyExists = customModels.some(
          (entry) => entry.providerAlias === providerStorageAlias && entry.id === cleanModelId && (entry.kind || entry.type || "llm") === "llm"
        ) || Object.values(modelAliases).includes(`${providerStorageAlias}/${cleanModelId}`);
        if (alreadyExists) {
          continue;
        }

        if (!providerRequestsRef.current) return;
        const failure = await saveCustomModel({ id: cleanModelId, type: "llm" });
        if (failure) { setCustomError(failure); return; }
        importedCount += 1;
      }
      
      if (importedCount === 0) {
        alert(translate("All models already exist, no new models added"));
      } else {
        alert(translate("Successfully added") + ` ${importedCount} ` + translate("models"));
      }
    } catch (error) {
      console.log("Error importing Qoder models:", error);
      alert(translate("Error fetching models") + ": " + error.message);
    } finally {
      setImportingQoderModels(false);
    }
  };

  const handleRunOneByOneTest = async () => {
    const requests = providerRequestsRef.current;
    if (requests?.scope !== providerScope || requests.probes || changingConnections || view.filtered
      || officialAgentOnly || !connections.length) return;
    const controller = new AbortController();
    requests.probes = controller;
    const { signal } = controller;
    selection.clearSelection();
    const results = Object.create(null);
    const eligible = [];
    for (const row of connections) {
      if (routableAccount(row) && !isConnectionPaused(row) && oneByOneResults[row.id]?.code !== UPSTREAM_ACCOUNT_POLICY_DENIED) {
        eligible.push(row);
      } else {
        results[row.id] = { state: "warning", label: "Skipped", code: oneByOneResults[row.id]?.code };
      }
    }
    let completed = connections.length - eligible.length;
    let passed = 0;
    let failed = 0;
    let warnings = completed;
    setOneByOneRunning(true);
    setOneByOneStopping(false);
    setOneByOneResults({ ...results });
    setOneByOneSummary({ total: connections.length, completed, passed, failed, warnings, stopped: false });

    try {
      for (const connection of eligible) {
        if (signal.aborted) break;
        setOneByOneCurrentConnectionId(connection.id);
        let outcome;
        try {
          const res = await fetch(`/api/providers/${encodeURIComponent(connection.id)}/test`, { method: "POST", signal });
          const data = await res.json();
          if (signal.aborted) break;
          if (data?.code === UPSTREAM_ACCOUNT_POLICY_DENIED) {
            outcome = { state: "failed", code: UPSTREAM_ACCOUNT_POLICY_DENIED };
          } else {
            const result = connectionValidationResult(connection.provider, res.ok, data, "Failed");
            outcome = { state: result.variant === "error" ? "failed" : result.variant, label: result.label };
          }
          outcome.testedAt = data?.testedAt;
        } catch {
          if (signal.aborted) break;
          outcome = { state: "warning", label: connectionValidationResult(connection.provider, false).label };
        }
        if (outcome.state === "success") passed++;
        else if (outcome.state === "warning") warnings++;
        else failed++;
        completed++;
        results[connection.id] = outcome;
        setOneByOneResults({ ...results });
        setOneByOneSummary({ total: connections.length, completed, passed, failed, warnings, stopped: false });
        if (completed < connections.length) await sleep(ONE_BY_ONE_DELAY_MS);
      }
    } finally {
      if (requests.probes === controller && !requests.lifetime.signal.aborted) {
        if (signal.aborted) setOneByOneSummary(previous => ({ ...previous, stopped: true }));
        setOneByOneCurrentConnectionId(null);
        await refreshConnections({ rows: connections, results, completed });
        if (requests.probes === controller && !requests.lifetime.signal.aborted) {
          requests.probes = null;
          setOneByOneRunning(false);
          setOneByOneStopping(false);
        }
      }
    }
  };

  const handleStopOneByOneTest = () => {
    if (!oneByOneRunning) return;
    providerRequestsRef.current?.probes?.abort();
    setOneByOneStopping(true);
  };

  const handleOAuthSuccess = () => {
    fetchConnections();
    fetchCustomModels();
    if (providerId === "qoder") {
      setTimeout(() => {
        handleImportQoderModels();
      }, 300);
    }
    setOAuthScope(null);
  };

  const handleIFlowCookieSuccess = () => {
    fetchConnections();
    setShowIFlowCookieModal(false);
  };

  const handleSaveApiKey = async (formData) => {
    setAddConnectionError("");
    try {
      const res = await fetch("/api/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: providerId, ...formData }),
      });

      let data = null;
      try {
        data = await res.json();
      } catch {
        data = null;
      }

      if (res.ok) {
        await fetchConnections();
        await fetchCustomModels();
        if (providerId === "qoder") {
          setTimeout(() => {
            handleImportQoderModels();
          }, 300);
        }
        return true;
      }

      setAddConnectionError(data?.error || "Failed to save connection");
    } catch (error) {
      console.log("Error saving connection:", error);
      setAddConnectionError("Failed to save connection");
    }
    return false;
  };

  const handleUpdateConnection = async (formData) => {
    const editor = connectionEditor.current;
    if (!editor || editor.connection !== selectedConnection) return false;
    try {
      const res = await fetch(`/api/providers/${encodeURIComponent(selectedConnection.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });
      if (!res.ok) return false;
      await refreshConnections();
      if (connectionEditor.current === editor) {
        connectionEditor.current = null;
        setShowEditModal(false);
      }
      return true;
    } catch {
      return false;
    }
  };

  // A selection is a snapshot of the visible page, never an instruction to
  // update the whole provider. Keep individual rejections selected for retry.
  const changeConnections = useCallback(async (targets, action, retain, undo = false) => {
    const requests = providerRequestsRef.current;
    if (!requests || requests.changingConnections || requests.probes || !targets.length) return;
    requests.changingConnections = true;
    requests.connectionMutation++;
    actionFocus.current = headingRef.current?.ownerDocument.activeElement;
    setConnectionAction(action);
    setConnectionResult(null);
    const { signal } = requests.lifetime;
    const deleting = action === "delete";
    const isActive = action === "enable";
    let updated, failed;
    if (deleting) {
      updated = new Set();
      failed = new Set();
      await forEachRow(targets, signal, async ({ id }) => {
        try {
          const res = await fetch(`/api/providers/${encodeURIComponent(id)}`, { method: "DELETE", signal });
          if (res.ok && !res.redirected) updated.add(id);
          else failed.add(id);
        } catch {
          if (!signal.aborted) failed.add(id);
        }
      });
    } else {
      ({ updated, failed } = await setRowsActive("providers", targets, isActive, signal));
    }
    if (signal.aborted) return;
    requests.changingConnections = false;
    requests.connectionMutation++;
    if (updated.size) {
      invalidateModelTests(requests);
      if (deleting) {
        // Deleting renumbers priorities, including rows on other pages.
        await refreshConnections();
      } else {
        setConnections(previous => previous.map(row => updated.has(row.id) ? { ...row, isActive } : row));
      }
    }
    if (signal.aborted) return;
    if (retain || failed.size) setConnectionResult({
      failed: failed.size, changed: updated.size, action,
      undo: !deleting && retain && !undo ? updated : null,
    });
    retain?.(failed, updated);
    setConnectionAction(null);
  }, [invalidateModelTests, refreshConnections, headingRef]);

  useEffect(() => {
    if (connectionAction || !actionFocus.current) return;
    const trigger = actionFocus.current;
    actionFocus.current = null;
    if (document.activeElement === document.body) {
      (trigger.isConnected && !trigger.matches(":disabled") ? trigger : headingRef.current)?.focus();
    }
  }, [connectionAction, headingRef]);

  const handleDelete = useCallback(connection => {
    setConfirmState({ title: "Delete Connection", message: "Delete this connection?", targets: [connection] });
  }, []);
  const handleUpdateConnectionStatus = useCallback((id, isActive) =>
    changeConnections([{ id }], isActive ? "enable" : "disable"), [changeConnections]);

  const { handleSwapPriority, listRef, moving, moveFailed } = useConnectionMove(
    providerId, connections, setConnections, refreshConnections,
    view.canMove && !connectionAction && !oneByOneRunning && !bulkUpdatingProxy && !refreshingAccounts && !accountsFailed && !savingPing
  );

  const { rows: visibleConnections, selected: selectedConnections } = selection;
  const canEnable = conn => !officialAgentOnly && !connectionHold(conn, oneByOneResults[conn.id]);
  const toDisable = selectedConnections.filter(conn => conn.isActive !== false);
  const toEnable = selectedConnections.filter(conn => conn.isActive === false && canEnable(conn));
  const undoRows = connectionResult?.undo ? visibleConnections.filter(conn => connectionResult.undo.has(conn.id)
    && conn.isActive === (connectionResult.action === "enable") && (conn.isActive || canEnable(conn))) : [];
  const changingConnections = !!connectionAction || moving || bulkUpdatingProxy || refreshingAccounts || accountsFailed || savingPing;

  const undoChange = () => {
    void changeConnections(undoRows, connectionResult.action === "enable" ? "disable" : "enable", (failed, updated) => {
      for (const row of selectedConnections) if (!updated.has(row.id)) failed.add(row.id);
      selection.retainSelection(failed);
    }, true);
  };

  const handleBulkDelete = () => {
    const count = selectedConnections.length;
    if (!count) return;
    setConfirmState({
      title: `Delete ${count} Connection${count > 1 ? "s" : ""}`,
      message: `Delete ${count} connection${count > 1 ? "s" : ""}? This cannot be undone.`,
      targets: selectedConnections, bulk: true,
    });
  };

  const confirmDeleteConnections = () => {
    const { targets, bulk } = confirmState;
    setConfirmState(null);
    // An expiry can change membership while the native dialog is open.
    // Never delete a hidden row or a replacement with the same opaque ID.
    const current = bulk ? selectedConnections : visibleConnections;
    if (changingConnections || oneByOneRunning || !targets.every(row => current.includes(row))) {
      setConnectionResult({ changed: 0, failed: targets.length });
      return;
    }
    void changeConnections(targets, "delete", bulk ? selection.retainSelection : null);
  };

  const closeBulkProxyModal = () => {
    if (bulkUpdatingProxy) return;
    setShowBulkProxyModal(false);
  };

  const applyProxyAssignments = async (assignments) => {
    setBulkUpdatingProxy(true);
    try {
      let failed = 0;
      for (const { connectionId, proxyPoolId } of assignments) {
        try {
          const res = await fetch(`/api/providers/${connectionId}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ proxyPoolId }),
          });
          if (!res.ok) failed += 1;
        } catch (e) {
          console.log("Error applying proxy for", connectionId, e);
          failed += 1;
        }
      }
      if (failed > 0) alert(`Updated with ${failed} failed request(s).`);
      await fetchConnections();
      setShowBulkProxyModal(false);
    } finally {
      setBulkUpdatingProxy(false);
    }
  };

  const handleApplySinglePool = (proxyPoolId) => {
    const targets = connections.map((c) => ({ connectionId: c.id, proxyPoolId }));
    return applyProxyAssignments(targets);
  };

  const handleApplyOneToOne = () => {
    const activePools = proxyPools.filter((p) => p.isActive === true);
    if (activePools.length === 0) {
      alert("No active proxy pools available.");
      return;
    }
    const targets = connections.map((c, i) => ({
      connectionId: c.id,
      proxyPoolId: activePools[i % activePools.length].id,
    }));
    return applyProxyAssignments(targets);
  };


  // Stable row callbacks: memoized ConnectionRow instances re-render only
  // when their own connection/props change (decolua/9router#6100).
  const handleMoveUp = useCallback((index) => handleSwapPriority(index, index - 1), [handleSwapPriority]);
  const handleMoveDown = useCallback((index) => handleSwapPriority(index, index + 1), [handleSwapPriority]);
  const handleEditConnection = useCallback((conn) => {
    connectionEditor.current = { connection: conn };
    setSelectedConnection(conn);
    setShowEditModal(true);
  }, []);
  const handleUpdateProxyForRow = useCallback(async (connId, proxyPoolId) => {
    try {
      const res = await fetch(`/api/providers/${connId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proxyPoolId: proxyPoolId || null }),
      });
      if (res.ok) {
        setConnections(prev => prev.map(c =>
          c.id === connId
            ? { ...c, providerSpecificData: { ...c.providerSpecificData, proxyPoolId: proxyPoolId || null } }
            : c
        ));
      }
    } catch (error) {
      console.log("Error updating proxy:", error);
    }
  }, []);

  const activePools = proxyPools.filter((p) => p.isActive === true);

  const bulkActionModal = (
    <Modal
      isOpen={showBulkProxyModal}
      onClose={closeBulkProxyModal}
      title={`Apply Proxy (${connections.length} connections)`}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col">
          <button
            onClick={handleApplyOneToOne}
            disabled={bulkUpdatingProxy || activePools.length === 0}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-text-muted text-[18px]">sync_alt</span>
            <span className="text-sm text-text-main">One-to-one (rotate)</span>
          </button>
          <button
            onClick={() => handleApplySinglePool(null)}
            disabled={bulkUpdatingProxy}
            className="flex items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span className="material-symbols-outlined text-text-muted text-[18px]">link_off</span>
            <span className="text-sm text-text-main">None (unbind all)</span>
          </button>
          {proxyPools.map((pool) => (
            <button
              key={pool.id}
              onClick={() => handleApplySinglePool(pool.id)}
              disabled={bulkUpdatingProxy || pool.isActive !== true}
              className="flex items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="material-symbols-outlined text-text-muted text-[18px]">lan</span>
              <span className="truncate text-sm text-text-main">{pool.name}</span>
              {pool.isActive !== true && (
                <span className="text-[10px] text-text-muted">(inactive)</span>
              )}
            </button>
          ))}
        </div>

        {bulkUpdatingProxy && <p className="text-xs text-text-muted">Applying...</p>}

        <Button onClick={closeBulkProxyModal} variant="ghost" fullWidth disabled={bulkUpdatingProxy}>
          Cancel
        </Button>
      </div>
    </Modal>
  );

  const probeFor = (modelId, kind) => {
    if (officialAgentOnly || isModelDisabled(modelId) || isModelRetired(providerId, modelId, undefined, kind)) return null;
    const chat = kind === "llm";
    if (chat && (serviceTierUnavailable || getServiceTierWarning(modelId))) return null;
    const suffix = chat && resolveThinkingSuffix(modelId);
    return {
      model: `${providerStorageAlias}/${modelId}${suffix ? `(${suffix})` : ""}`,
      kind,
      ...(chat && hasServiceTiers ? { service_tier: serviceTierMode } : {}),
    };
  };

  const handleTestModel = async (modelId, kind, testKey) => {
    const requests = providerRequestsRef.current;
    if (requests?.scope !== providerScope || requests.modelTests.has(testKey)) return;
    if (requests.thinkingMode !== thinkingMode || requests.serviceTierMode !== serviceTierMode) return;
    const chat = kind === "llm";
    const speedWarning = chat && getServiceTierWarning(modelId);
    if (chat && (serviceTierUnavailable || requests.speedSave || speedWarning)) {
      setModelsTestError(speedWarning || "Wait for processing speed settings to finish loading or saving.");
      return;
    }
    const probe = probeFor(modelId, kind);
    if (!probe) return;
    const request = { scope: providerScope, context: modelTestContext, generation: requests.testGeneration, controller: new AbortController() };
    const isCurrent = () => providerRequestsRef.current === requests
      && requests.testGeneration === request.generation && requests.modelTests.get(testKey) === request;
    requests.modelTests.set(testKey, request);
    setTestingModelRequests((previous) => ({ ...previous, [testKey]: request }));
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: request.controller.signal,
        body: JSON.stringify(probe),
      });
      const data = await res.json();
      if (!isCurrent()) return;
      const ok = res.ok && data.ok;
      setModelTestResults((previous) => ({ ...previous, [testKey]: { ...request, status: ok ? "ok" : "error" } }));
      setModelsTestError(ok ? "" : (data.error || "Model not reachable"));
    } catch {
      if (!isCurrent()) return;
      setModelTestResults((previous) => ({ ...previous, [testKey]: { ...request, status: "error" } }));
      setModelsTestError("Network error");
    } finally {
      if (isCurrent()) {
        requests.modelTests.delete(testKey);
        setTestingModelRequests((previous) => {
          if (previous[testKey] !== request) return previous;
          const updated = { ...previous };
          delete updated[testKey];
          return updated;
        });
      }
    }
  };

  const renderModelsSection = () => {
    const { enabled, disabled, kinds } = visibleModels;
    const disabledOnly = modelFilter === "disabled";
    if (disabledError) return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-500">
        Failed to load disabled models.
        <Button variant="secondary" size="sm" onClick={fetchDisabledModels}>Retry</Button>
      </div>
    );
    if (!disabledModelIds) return <p role="status" className="text-sm text-text-muted">Fetching...</p>;
    return (
      <div>
        {customError && <p role="alert" className="mb-3 text-sm text-red-500">{customError}</p>}
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={modelSearch}
            onChange={(e) => setModelSearch(e.target.value)}
            placeholder={translate("Search models...")}
            aria-label="Search models..."
            className="min-h-11 w-full min-w-0 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-main placeholder:text-text-muted/70 focus:outline-none focus:ring-2 focus:ring-primary/30 sm:w-64"
          />
          {(kinds.size > 1 || modelTypeFilter !== "all") && (
            <select aria-label="Model type" value={modelTypeFilter} onChange={event => setModelTypeFilter(event.target.value)}
              className="min-h-10 max-w-full rounded-lg border border-border bg-surface px-2 text-sm text-text-main">
              <option value="all">All types</option>
              {[...kinds].map(kind => <option key={kind} value={kind}>{MODEL_KIND_LABELS[kind] || kind}</option>)}
            </select>
          )}
          <div className="flex max-w-full flex-wrap items-center gap-1">
            {[
              { key: "all", label: `All (${enabled.length + disabled.length})` },
              { key: "enabled", label: `Enabled (${enabled.length})` },
              { key: "disabled", label: `Disabled (${disabled.length})` },
            ].map((opt) => (
              <button
                key={opt.key}
                onClick={() => setModelFilter(opt.key)}
                aria-pressed={modelFilter === opt.key}
                className={
                  modelFilter === opt.key
                    ? "min-h-10 px-2.5 py-1.5 rounded-lg text-xs bg-brand-500/15 text-brand-600 dark:text-brand-400 border border-brand-500/30"
                    : "min-h-10 px-2.5 py-1.5 rounded-lg text-xs text-text-muted border border-black/10 dark:border-white/10 hover:text-primary hover:border-primary/40"
                }
              >
                {opt.label}
              </button>
            ))}
          </div>
          <Button size="sm" icon="add" disabled={!customCatalog} onClick={() => {
            setEditingModelCaps(null);
            setShowAddCustomModel(true);
          }}>Add Model</Button>
          {isCompatible ? (
            <CompatibleModelsSection connections={activeConnections} providerId={providerId} apiType={providerNode?.apiType}
              existing={availableModels} importRevision={customCatalog?.importRevision} onRefresh={refreshCustomModels} />
          ) : (
            <Button size="sm" variant="secondary" icon="refresh" disabled={!liveConnectionId} loading={liveFetching}
              onClick={() => loadLiveModels(true)} title={!liveConnectionId ? translate("Add an API key/connection first") : translate("Fetch live models for this provider")}>
              {liveFetching ? translate("Fetching...") : translate("Fetch Models")}
            </Button>
          )}
        </div>
        <div className="provider-model-grid">
          {!disabledOnly && enabled.map(model => {
            const kind = getModelKind(model, "llm");
            const testKey = `${kind}|${model.id}`;
            const chat = kind === "llm";
            const supported = modelKinds.includes(kind);
            const route = `${providerDisplayAlias}/${model.id}`;
            const tierWarning = chat ? getServiceTierWarning(model.id) : null;
            const canTest = !officialAgentOnly && canProbeModelKind(kind) && supported && (activeConnections.length > 0 || isFreeNoAuth)
              && !isModelRetired(providerId, model.id, undefined, kind);
            let caps = chat || kind === "imageToText" ? getCaps(`${providerId}/${model.id}`) : null;
            if (model.source === "custom" && (chat || kind === "imageToText")) {
              caps = { ...caps, ...(kind === "imageToText" ? { vision: true } : {}), ...model.caps };
            }
            if (caps?.audioInput && !supportsChatAudio(providerId, model.id, providerNode?.apiType, model.caps?.upstreamApi)) caps = { ...caps, audioInput: false };
            const remove = model.source === "custom" ? () => handleDeleteCustomModel(model)
              : model.source === "legacyAlias" ? () => handleDeleteAlias(model.alias) : undefined;
            return (
              <ModelRow key={testKey} model={model} fullModel={route} copied={copied} onCopy={copy}
                onDeleteAlias={remove} onDisable={chat ? () => changeDisabledModels([model.id]) : undefined}
                testStatus={getModelTestStatus(testKey)} isTesting={isModelTesting(testKey)}
                onTest={canTest ? () => handleTestModel(model.id, kind, testKey) : undefined}
                caps={caps} thinkingSuffix={chat ? resolveThinkingSuffix(model.id) : null}
                serviceTierWarning={supported ? tierWarning : "This provider does not support the saved model type."}
                testDisabledReason={chat && serviceTierUnavailable ? "Processing speed settings are loading or saving" : tierWarning}
                onEditCaps={customCatalog && supported ? () => {
                  setEditingModelCaps({ ...model, type: kind, caps: model.source === "custom" ? model.caps : null });
                  setShowAddCustomModel(true);
                } : undefined} />
            );
          })}
          {(!enabled.length || disabledOnly) && (!disabled.length || modelFilter === "enabled") && customCatalog &&
            <p className="w-full py-3 text-sm text-text-muted" role="status">No models found</p>}

        {/* Import Qoder models button — only show for qoder provider */}
        {providerId === "qoder" && activeConnections.length > 0 && (
          <button
            onClick={handleImportQoderModels}
            disabled={importingQoderModels}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-blue-500/40 px-3 py-2 text-xs text-blue-600 dark:text-blue-400 transition-colors hover:border-blue-500 hover:bg-blue-500/5 sm:w-auto disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <span className="material-symbols-outlined text-sm" style={importingQoderModels ? { animation: "spin 1s linear infinite" } : undefined}>
              {importingQoderModels ? "progress_activity" : "download"}
            </span>
            {importingQoderModels ? translate("Fetching...") : translate("Fetch Qoder Models")}
          </button>
        )}

        {/* Suggested models from provider API — show only models not yet added */}
        {!disabledOnly && customCatalog && !modelSearch.trim() && modelTypeFilter === "all" && suggestedModels.length > 0 && (() => {
          const addedIds = new Set(availableModels.map(model => model.id));
          const notAdded = filterAdvertisedModels(providerId, suggestedModels).filter(
            m => !addedIds.has(m.id) && !isModelDisabled(m.id) && catalogModelKind(m) === "llm"
          );
          if (notAdded.length === 0) return null;
          return (
            <div className="w-full mt-2">
              <p className="text-xs text-text-muted mb-2">Suggested free models (≥200k context):</p>
              <div className="flex flex-wrap gap-2">
                {notAdded.map((m) => (
                  <button
                    key={m.id}
                    onClick={async () => {
                      const failure = await saveCustomModel({ id: m.id, type: "llm" });
                      if (failure) setCustomError(failure);
                    }}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-black/10 dark:border-white/10 text-xs text-text-muted hover:text-primary hover:border-primary/40 hover:bg-primary/5 transition-colors"
                    title={`${m.name} · ${(m.contextLength / 1000).toFixed(0)}k ctx`}
                  >
                    <span className="material-symbols-outlined text-[13px]">add</span>
                    {m.id.split("/").pop()}
                  </button>
                ))}
              </div>
            </div>
          );
        })()}

        {/* Disabled models — restorable */}
        {modelFilter !== "enabled" && disabled.length > 0 && (
          <div className="w-full mt-2">
            <p className="text-xs text-text-muted mb-2">Disabled models ({disabled.length}):</p>
            <div className="flex flex-wrap gap-2">
              {disabled.map((m) => {
                const kind = getModelKind(m, "llm");
                const retired = isModelRetired(providerId, m.id, undefined, kind);
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => changeDisabledModels([m.id], true)}
                    disabled={retired || isModelDisabled("*")}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-dashed border-black/10 dark:border-white/10 text-xs text-text-muted enabled:hover:text-primary enabled:hover:border-primary/40 enabled:hover:bg-primary/5 transition-colors"
                    title={retired ? "Retired by the provider" : "Restore model"}
                  >
                    {!retired && <span className="material-symbols-outlined text-[13px]">add</span>}
                    {m.id}
                    <ModelLifecycleBadge provider={providerId} model={m.id} kind={kind} />
                  </button>
                );
              })}
            </div>
          </div>
        )}
        </div>
      </div>
    );
  };

  if (loading) return <ProviderLoadingState detail />;

  if (deniedScope === providerScope) {
    return (
      <div role="alert" className="text-center py-20">
        <p className="text-text-muted">Your dashboard session has expired.</p>
        <Link href="/login?reauth=1" className="text-primary mt-4 inline-block">Sign in again</Link>
      </div>
    );
  }

  if (!providerInfo) {
    return (
      <div className="text-center py-20">
        <p className="text-text-muted">Provider not found</p>
        <Link href="/dashboard/providers" className="text-primary mt-4 inline-block">
          Back to Providers
        </Link>
      </div>
    );
  }

  // Determine icon path: OpenAI Compatible providers use specialized icons
  const getHeaderIconPath = () => {
    if (isOpenAICompatible && providerInfo.apiType) {
      return providerInfo.apiType === "responses" ? "/providers/oai-r.png" : "/providers/oai-cc.png";
    }
    if (isAnthropicCompatible) {
      return "/providers/anthropic-m.png";
    }
    return getProviderIconSrc(providerInfo.id);
  };

  return (
    <div className="provider-workspace provider-detail-workspace">
      {/* Header */}
      <header className="provider-detail-heading">
        <Link
          href="/dashboard/providers"
          className="provider-back-link"
        >
          <span className="material-symbols-outlined text-lg">arrow_back</span>
          Back to Providers
        </Link>
        <div className="flex min-w-0 items-center gap-3 sm:gap-4">
          <div
            className="flex size-12 shrink-0 items-center justify-center rounded-lg"
            style={{ backgroundColor: `${providerInfo.color}15` }}
          >
            {headerImgError || !getHeaderIconPath() ? (
              <span className="text-sm font-bold" style={{ color: providerInfo.color }}>
                {providerInfo.textIcon || providerInfo.id.slice(0, 2).toUpperCase()}
              </span>
            ) : (
              <Image
                src={getHeaderIconPath()}
                alt={providerInfo.name}
                width={48}
                height={48}
                className="max-h-12 max-w-12 rounded-lg object-contain"
                sizes="48px"
                onError={() => {
                  markProviderIconMissing(providerInfo.id);
                  setHeaderImgError(true);
                }}
              loading="lazy"
              decoding="async"
              />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="break-words text-2xl font-semibold tracking-tight sm:text-3xl">{providerInfo.name}</h1>
              {(providerInfo.notice?.apiKeyUrl || providerInfo.notice?.signupUrl || providerInfo.website) && (
                <a
                  href={providerInfo.notice?.apiKeyUrl || providerInfo.notice?.signupUrl || providerInfo.website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-primary hover:underline inline-flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-sm">open_in_new</span>
                  {providerInfo.notice?.apiKeyUrl ? "Get API Key" : "Sign up / Learn more"}
                </a>
              )}
            </div>
            <p className="text-text-muted">
              {accountsFailed ? "—" : connections.length} connection{!accountsFailed && connections.length === 1 ? "" : "s"}
            </p>
          </div>
        </div>
      </header>

      <nav className="provider-section-nav" aria-label="Provider library">
        <a href="#provider-connections"><span aria-hidden="true" className="material-symbols-outlined text-[16px]">link</span>Connections<span className="tabular-nums">{accountsFailed ? "—" : connections.length}</span></a>
        <a href="#provider-models"><span aria-hidden="true" className="material-symbols-outlined text-[16px]">deployed_code</span>Available Models</a>
      </nav>

      {googleProfile ? (
        <aside className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm leading-relaxed">
          <strong>Risk of suspension or permanent ban</strong>
          <p>
            <a href={googleProfile === "antigravity" ? "https://antigravity.google/docs/faq" : "https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/tos-privacy.md"}
              target="_blank" rel="noopener noreferrer" className="text-primary underline">Google’s terms</a>
            {" "}prohibit direct use of {providerInfo.name} OAuth in third-party software.
            Google can suspend or terminate access even if your subscription includes the selected model.
            Use the official client or{" "}
            <Link href="/dashboard/providers/gemini" className="text-primary underline">configure a separate Gemini API key</Link>.
          </p>
          <p className="mt-2" role="status">
            {accessStatus === "loading" ? "Checking the server’s OAuth configuration…" :
              accessStatus === "error" ? "Unable to verify OAuth settings. Reload to try again." :
              officialAgentOnly ? <>
                OAuth is disabled. If you accept the risk for all saved and new {providerInfo.name} accounts,
                set <code className="break-all">KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED={googleProfile}</code>
                {" "}on the server and restart it. Use a comma-separated list to select both providers.
              </> : "OAuth is enabled for this provider, including saved accounts and background requests."}
          </p>
        </aside>
      ) : providerInfo.deprecated && (
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-yellow-500/10 border border-yellow-500/30">
          <span className="material-symbols-outlined text-[16px] text-yellow-500 mt-0.5 shrink-0">warning</span>
          <p className="text-xs text-red-600 dark:text-yellow-400 leading-relaxed">{providerInfo.deprecationNotice}</p>
        </div>
      )}

      {providerInfo.notice?.text && !providerInfo.deprecated && (
        <div className="flex flex-col gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 sm:flex-row sm:items-center">
          <span className="material-symbols-outlined text-[16px] text-blue-500 shrink-0">info</span>
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-blue-600 dark:text-blue-400">{providerInfo.notice.text}</p>
          {providerInfo.notice.apiKeyUrl && (
            <a
              href={providerInfo.notice.apiKeyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex justify-center rounded bg-blue-500 px-2 py-1 text-xs font-medium text-white transition-colors hover:bg-blue-600 sm:py-0.5"
            >
              Get API Key →
            </a>
          )}
        </div>
      )}

      {isCompatible && providerNode && (
        <Card>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold">{isAnthropicCompatible ? "Anthropic Compatible Details" : "OpenAI Compatible Details"}</h2>
              <p className="break-all text-sm text-text-muted">
                {isAnthropicCompatible ? "Messages API" : (providerNode.apiType === "responses" ? "Responses API" : "Chat Completions")} · {(providerNode.baseUrl || "").replace(/\/$/, "")}/
                {isAnthropicCompatible ? "messages" : (providerNode.apiType === "responses" ? "responses" : "chat/completions")}
              </p>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:flex sm:items-center">
              <Button
                size="sm"
                icon="add"
                onClick={() => {
                  setAddConnectionError("");
                  setShowAddApiKeyModal(true);
                }}
                className="w-full sm:w-auto"
              >
                Add API Key
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon="edit"
                onClick={() => setShowEditNodeModal(true)}
                className="w-full sm:w-auto"
              >
                Edit
              </Button>
              <DeleteProviderNode node={providerNode} onDeleted={() => router.push("/dashboard/providers")} />
            </div>
          </div>
        </Card>
      )}

      {/* Connections */}
      <section id="provider-connections" className="provider-detail-section">
      {isFreeNoAuth ? (
        <NoAuthProxyCard providerId={providerId} />
      ) : (
        <Card>
          <div className="provider-detail-toolbar mb-5">
            <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold">Connections</h2>
            <div className="flex flex-wrap items-center gap-2">
              {!accountsFailed && <Button size="sm" variant="ghost" icon="refresh" aria-label="Refresh connections"
                title="Refresh connections" disabled={changingConnections || oneByOneRunning} onClick={() => {
                  selection.clearSelection();
                  setConnectionResult(null);
                  void refreshConnections();
                }} />}
              {connections.length > 0 && proxyPools.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon="lan"
                  onClick={() => setShowBulkProxyModal(true)}
                  disabled={changingConnections || oneByOneRunning || !view.canMove}
                >
                  Apply Proxy
                </Button>
              )}
              {connections.length > 0 && (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon="sync"
                    onClick={handleRunOneByOneTest}
                    disabled={oneByOneRunning || changingConnections || officialAgentOnly || view.filtered}
                    title={view.filtered ? "Clear filters to test the whole group." : undefined}
                  >
                    {oneByOneRunning ? "Testing Connection One-by-One..." : "Test Connection One-by-One"}
                  </Button>
                  {oneByOneRunning && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon="stop"
                      onClick={handleStopOneByOneTest}
                      disabled={oneByOneStopping}
                    >
                      {oneByOneStopping ? "Stopping..." : "Stop"}
                    </Button>
                  )}
                </>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  aria-label="Account selection"
                  options={PROVIDER_ACCOUNT_STRATEGIES}
                  value={providerStrategy || "inherit"}
                  onChange={handleStrategyChange}
                  selectClassName="min-h-9 sm:text-xs"
                />
                {providerStrategy === "round-robin" && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-text-muted">Sticky:</span>
                    <input
                      type="number"
                      min={1}
                      value={providerStickyLimit}
                      onChange={(e) => handleStickyLimitChange(e.target.value)}
                      placeholder="1"
                      className="w-14 px-2 py-1 text-xs border border-border rounded-md bg-background focus:outline-none focus:border-primary"
                    />
                  </div>
                )}
              </div>
            </div>
          </div>

          {pingError && <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 text-sm text-red-600 dark:text-red-400">
            {pingError}
            <Button size="sm" variant="secondary" disabled={refreshingAccounts || oneByOneRunning || savingPing} onClick={fetchConnections}>Reload quota settings</Button>
          </div>}
          {connectionAction && <p role="status" className="mb-2 text-xs text-text-muted">Updating connections...</p>}
          {connectionResult && (
            <div role={connectionResult.failed ? "alert" : "status"} className="mb-3 flex flex-wrap items-center gap-3 text-xs text-text-muted">
              <span>Updated: {connectionResult.changed}</span>
              {!!connectionResult.failed && <span className="text-red-500">Failed: {connectionResult.failed}</span>}
              {undoRows.length > 0 && <Button size="sm" variant="secondary" icon="undo"
                disabled={changingConnections || oneByOneRunning} onClick={undoChange}>Undo</Button>}
            </div>
          )}
          {accountsFailed ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600 dark:text-red-400">
              Could not load saved connections.
              <Button size="sm" variant="secondary" disabled={refreshingAccounts} onClick={() => refreshConnections()}>Retry</Button>
            </div>
          ) : officialAgentOnly && connections.length === 0 ? (
            <p className="text-sm text-text-muted">No saved connections.</p>
          ) : connections.length === 0 ? (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                <div className="inline-flex items-center justify-center w-9 h-9 rounded-full bg-primary/10 text-primary shrink-0">
                  <span className="material-symbols-outlined text-[18px]">{isOAuth ? "lock" : "key"}</span>
                </div>
                <div className="min-w-0">
                  <p className="text-sm text-text-muted">No connections yet</p>
                  {hasDualAuthModes && (
                    <p className="text-xs text-text-muted">
                      Choose {oauthConnectionLabel} or {apiKeyConnectionLabel}.
                    </p>
                  )}
                </div>
              </div>
              <div className="flex gap-2">
                {hasDualAuthModes ? (
                  <>
                    <Button size="sm" icon="lock" variant="secondary" onClick={triggerOAuthConnection}>
                      {oauthConnectionLabel}
                    </Button>
                    <Button size="sm" icon="key" onClick={triggerApiKeyConnection}>
                      {apiKeyConnectionLabel}
                    </Button>
                  </>
                ) : (
                  <>
                    {!isCompatible && providerId === "iflow" && (
                      <Button size="sm" icon="cookie" variant="secondary" onClick={() => setShowIFlowCookieModal(true)}>
                        Cookie
                      </Button>
                    )}
                    {providerId === "codex" && (
                      <Button size="sm" icon="playlist_add" variant="secondary" onClick={() => setShowBulkImportCodex(true)}>
                        {translate("Bulk Add")}
                      </Button>
                    )}
                    {providerId === "grok-cli" && (
                      <Button size="sm" icon="playlist_add" variant="secondary" onClick={() => setShowBulkImportGrokCli(true)}>
                        {translate("Bulk Add")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      icon="add"
                      onClick={triggerAddConnection}
                    >
                      {isCompatible ? "Add API Key" : (providerId === "iflow" ? "OAuth" : "Add Connection")}
                    </Button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <>
              {oneByOneSummary && (
                <div className="mb-4 rounded-lg border border-black/10 bg-black/[0.02] px-3 py-2 text-xs text-text-muted dark:border-white/10 dark:bg-white/[0.03]">
                  <div className="flex flex-wrap items-center gap-3">
                    <span>Total: {oneByOneSummary.total}</span>
                    <span>Completed: {oneByOneSummary.completed}</span>
                    <span>Passed: {oneByOneSummary.passed}</span>
                    <span>Failed: {oneByOneSummary.failed}</span>
                    {oneByOneSummary.warnings > 0 && <span><span>Warning</span>: {oneByOneSummary.warnings}</span>}
                    {oneByOneSummary.stopped && (
                      <span className="text-amber-600 dark:text-amber-400">Stopped</span>
                    )}
                    {oneByOneRunning && oneByOneCurrentConnectionId && (
                      <span>Running: {connections.find((conn) => conn.id === oneByOneCurrentConnectionId)?.name || oneByOneCurrentConnectionId}</span>
                    )}
                  </div>
                </div>
              )}
              <ConnectionTools view={view} busy={changingConnections} selectingDisabled={oneByOneRunning}>
                {toDisable.length > 0 && (
                  <Button size="sm" variant="secondary" icon="pause" disabled={changingConnections || oneByOneRunning}
                    onClick={() => changeConnections(toDisable, "disable", selection.retainSelection)}>
                    Disable Selected <span aria-hidden="true">({toDisable.length})</span>
                  </Button>
                )}
                {toEnable.length > 0 && (
                  <Button size="sm" variant="secondary" icon="play_arrow" disabled={changingConnections || oneByOneRunning}
                    onClick={() => changeConnections(toEnable, "enable", selection.retainSelection)}>
                    Enable Selected <span aria-hidden="true">({toEnable.length})</span>
                  </Button>
                )}
                <Button size="sm" variant="danger" icon="delete" onClick={handleBulkDelete} disabled={changingConnections || oneByOneRunning}>
                  Delete Selected ({selectedConnections.length})
                </Button>
              </ConnectionTools>
              {moveFailed && <p role="alert" className="pb-2 text-sm text-red-500">Failed to save</p>}
              <ConnectionRows view={view} listRef={listRef} busy={changingConnections || oneByOneRunning}
                proxyPools={proxyPools} isOAuth={isOAuth} onMoveUp={handleMoveUp} onMoveDown={handleMoveDown}
                onToggleActive={handleUpdateConnectionStatus} blockActivation={officialAgentOnly}
                autoPing={autoPing} onAutoPingToggle={pingError ? null : handleAutoPingConnection} testingId={oneByOneCurrentConnectionId}
                onUpdateProxy={handleUpdateProxyForRow} onEdit={handleEditConnection} onDelete={handleDelete} />
              {!isCompatible && !officialAgentOnly && (
                <div className="mt-4 grid grid-cols-1 gap-2 sm:flex">
                  {providerId === "iflow" && (
                    <Button
                      size="sm"
                      icon="cookie"
                      variant="secondary"
                      onClick={() => setShowIFlowCookieModal(true)}
                      title="Add connection using browser cookie"
                      className="w-full sm:w-auto"
                    >
                      Cookie
                    </Button>
                  )}
                  {providerId === "codex" && (
                    <Button
                      size="sm"
                      icon="playlist_add"
                      variant="secondary"
                      onClick={() => setShowBulkImportCodex(true)}
                      title={translate("Bulk import codex accounts from JSON")}
                      className="w-full sm:w-auto"
                    >
                      {translate("Bulk Add")}
                    </Button>
                  )}
                  {providerId === "grok-cli" && (
                    <Button
                      size="sm"
                      icon="playlist_add"
                      variant="secondary"
                      onClick={() => setShowBulkImportGrokCli(true)}
                      title={translate("Bulk import Grok CLI accounts from JSON")}
                      className="w-full sm:w-auto"
                    >
                      {translate("Bulk Add")}
                    </Button>
                  )}
                  {hasDualAuthModes ? (
                    <>
                      <Button
                        size="sm"
                        icon="lock"
                        variant="secondary"
                        onClick={triggerOAuthConnection}
                        className="w-full sm:w-auto"
                      >
                        {oauthConnectionLabel}
                      </Button>
                      <Button
                        size="sm"
                        icon="key"
                        onClick={triggerApiKeyConnection}
                        className="w-full sm:w-auto"
                      >
                        {apiKeyConnectionLabel}
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="sm"
                      icon="add"
                      onClick={triggerAddConnection}
                      className="w-full sm:w-auto"
                    >
                      Add
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </Card>
      )}

      </section>

      {/* Models */}
      <Card id="provider-models" className="provider-detail-section">
        <div className="provider-detail-toolbar mb-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-lg font-semibold">
              {"Available Models"}
            </h2>
            {providerThinkingLevels && (
              <select
                aria-label="Thinking (provider default)"
                value={thinkingMode}
                onChange={(e) => handleThinkingModeChange(e.target.value)}
                title="Sets the provider's default thinking level; copied model names and tests include the selected (level) suffix"
                className="rounded-md border border-border bg-background px-2 py-1 text-xs focus:border-primary focus:outline-none"
              >
                {providerThinkingLevels.map((opt) => (
                  <option key={opt} value={opt}>{`Thinking: ${opt.charAt(0).toUpperCase() + opt.slice(1)}`}</option>
                ))}
              </select>
            )}
            {hasServiceTiers && (
              <label className="flex items-center gap-2 text-xs text-text-muted">
                Processing speed
                <select
                  aria-label="Processing speed"
                  aria-describedby={`processing-speed-help${currentServiceTier?.error ? " processing-speed-error" : ""}`}
                  value={serviceTierMode}
                  onChange={(e) => saveServiceTierConfig(e.target.value)}
                  disabled={serviceTierUnavailable}
                  className="rounded-md border border-border bg-background px-2 py-1 text-xs text-text-main focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {!serviceTierOptions.some((option) => option.value === serviceTierMode) && (
                    <option value={serviceTierMode} disabled>{serviceTierMode} (unsupported)</option>
                  )}
                  {serviceTierOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                      {providerId === "codex" && (option.value === "fast" || option.value === "ultrafast") ? " (unverified)" : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {disabledModelIds && !disabledError && (() => {
            const activeIds = modelFilter === "disabled" ? [] : visibleModels.enabled.filter(model => getModelKind(model, "llm") === "llm").map(model => model.id);
            return (
              <div className="flex flex-wrap gap-2">
                {isModelDisabled("*") && (
                  <Button size="sm" variant="secondary" icon="play_arrow" onClick={() => changeDisabledModels(["*"], true)}>
                    Enable provider
                  </Button>
                )}
                {disabledModelIds.length > 0 && !modelSearch.trim() && modelTypeFilter === "all" && modelFilter !== "enabled" && (
                  <Button size="sm" variant="secondary" icon="restart_alt" onClick={() => changeDisabledModels([], true)}>
                    Enable All
                  </Button>
                )}
                {activeIds.length > 0 && (
                  <Button size="sm" variant="secondary" icon="block" onClick={() => handleDisableAll(activeIds)}>
                    Disable All
                  </Button>
                )}
              </div>
            );
          })()}
        </div>
        {hasServiceTiers && (
          <div className="mb-4 space-y-1 rounded-lg bg-bg-alt p-3 text-xs leading-relaxed text-text-muted">
            <p id="processing-speed-help">
              Speed is separate from thinking. Auto inherits upstream defaults; Standard explicitly opts out of faster tiers.
              {" "}Fast/Ultrafast may use more quota or cost more. Model, endpoint and account permissions apply; the server rejects incompatible requests rather than downgrading them.
              {" "}Selecting a tier requests it, but does not guarantee delivery.
              {providerId === "codex" && " Codex speed entitlement is unverified; a plan name alone does not confirm access."}
            </p>
            {currentServiceTier?.saving && <p role="status">Saving processing speed…</p>}
            {currentServiceTier?.error && <p id="processing-speed-error" role="alert" className="text-red-500">{currentServiceTier.error}</p>}
          </div>
        )}
        {!!modelsTestError && (
          <p role="alert" className="text-xs text-red-500 mb-3 break-words">{modelsTestError}</p>
        )}
        {renderModelsSection()}
      </Card>

      {bulkActionModal}

      {/* Modals */}
      {providerId === "kiro" ? (
        <KiroOAuthWrapper
          isOpen={showOAuthModal}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setOAuthScope(null)}
        />
      ) : providerId === "cursor" ? (
        <CursorAuthModal
          isOpen={showOAuthModal}
          onSuccess={handleOAuthSuccess}
          onClose={() => setOAuthScope(null)}
        />
      ) : providerId === "zed" ? (
        <ZedAuthModal
          isOpen={showOAuthModal}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setOAuthScope(null)}
        />
      ) : providerId === "gitlab" ? (
        <GitLabAuthModal
          isOpen={showOAuthModal}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setOAuthScope(null)}
        />
      ) : officialAgentOnly ? null : (
        <OAuthModal
          isOpen={showOAuthModal}
          provider={providerId}
          providerInfo={providerInfo}
          onSuccess={handleOAuthSuccess}
          onClose={() => setOAuthScope(null)}
        />
      )}
      {providerId === "iflow" && (
        <IFlowCookieModal
          isOpen={showIFlowCookieModal}
          onSuccess={handleIFlowCookieSuccess}
          onClose={() => setShowIFlowCookieModal(false)}
        />
      )}
      <AddApiKeyModal
        isOpen={showAddApiKeyModal}
        provider={providerId}
        providerName={providerInfo.name}
        isCompatible={isCompatible}
        isAnthropic={isAnthropicCompatible}
        authType={providerInfo?.authType}
        authHint={providerInfo?.authHint}
        website={providerInfo?.website}
        proxyPools={proxyPools}
        error={addConnectionError}
        existingNames={showAddApiKeyModal ? connections.map((c) => c.name).filter(Boolean) : undefined}
        onSave={handleSaveApiKey}
        onBulkDone={async () => {
          const requests = providerRequestsRef.current;
          if (requests?.scope !== providerScope) return;
          await fetchConnections();
          if (providerRequestsRef.current !== requests) return;
          await fetchCustomModels();
          if (providerRequestsRef.current !== requests) return;
          if (providerId === "qoder") {
            await handleImportQoderModels();
          }
        }}
        onClose={() => {
          setAddConnectionError("");
          setShowAddApiKeyModal(false);
        }}
      />
      <EditConnectionModal
        key={selectedConnection?.id}
        isOpen={showEditModal}
        connection={selectedConnection}
        proxyPools={proxyPools}
        onSave={handleUpdateConnection}
        onClose={() => {
          connectionEditor.current = null;
          setShowEditModal(false);
        }}
      />
      {isCompatible && (
        <EditCompatibleNodeModal
          isOpen={showEditNodeModal}
          node={providerNode}
          onSave={handleUpdateNode}
          onClose={() => setShowEditNodeModal(false)}
          isAnthropic={isAnthropicCompatible}
        />
      )}
      <AddCustomModelModal
        isOpen={showAddCustomModel}
        providerAlias={providerStorageAlias}
        providerDisplayAlias={providerDisplayAlias}
        providerId={providerId}
        apiType={providerNode?.apiType}
        initialModel={editingModelCaps}
        getCaps={getCaps}
        allowTest={!officialAgentOnly && (activeConnections.length > 0 || isFreeNoAuth)}
        probeFor={probeFor}
        onSave={async model => {
          if (!editingModelCaps && availableModels.some(row => row.id === model.id && getModelKind(row, "llm") === model.type)) {
            return "Model already exists for this provider.";
          }
          const error = await saveCustomModel(model, editingModelCaps?.storageAlias);
          if (!error && !editingModelCaps) {
            setModelSearch("");
            setModelFilter("all");
            setModelTypeFilter("all");
          }
          return error;
        }}
        onClose={() => {
          setEditingModelCaps(null);
          setShowAddCustomModel(false);
        }}
      />

      {providerId === "codex" && (
        <BulkImportCodexModal
          isOpen={showBulkImportCodex}
          onClose={() => setShowBulkImportCodex(false)}
          onSuccess={fetchConnections}
        />
      )}

      {providerId === "grok-cli" && (
        <BulkImportGrokCliModal
          isOpen={showBulkImportGrokCli}
          onClose={() => setShowBulkImportGrokCli(false)}
          onSuccess={fetchConnections}
        />
      )}

      {googleProfile && !officialAgentOnly && (
        <ConfirmModal
          isOpen={googleRiskPrompt === providerScope}
          onClose={() => setGoogleRiskPrompt(null)}
          onConfirm={() => {
            setGoogleRiskPrompt(null);
            setOAuthScope(providerScope);
          }}
          title="Risk of account suspension"
          message={`Google prohibits third-party use of ${providerInfo.name} OAuth. Connecting this account may lead to suspension or a permanent ban. Continue only if you accept this risk.`}
          confirmText="Accept risk and sign in"
          cancelText="Cancel"
          variant="danger"
        />
      )}

      {/* Confirm Modal */}
      <ConfirmModal
        isOpen={!!confirmState}
        onClose={() => setConfirmState(null)}
        onConfirm={confirmState?.targets ? confirmDeleteConnections : confirmState?.onConfirm}
        title={confirmState?.title || "Confirm"}
        message={confirmState?.message}
        variant="danger"
      />
    </div>
  );
}

export default withRuntimeI18nPage(ProviderDetailPage);
