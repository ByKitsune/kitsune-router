"use client";

import { useState } from "react";
import { Card, Button, ModelSelectModal, ManualConfigModal } from "@/shared/components";
import { useModelCaps } from "@/shared/hooks/useModelCaps";
import Image from "next/image";
import BaseUrlSelect from "./BaseUrlSelect";
import { useLocalClientSettings } from "./useLocalClientSettings.js";
import { isLiteralKey } from "@/lib/cliTools/keySyntax.js";
import { PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import ApiKeySelect from "./ApiKeySelect";
import { matchKnownEndpoint } from "./cliEndpointMatch";

const ENDPOINT = "/api/cli-tools/grok-build-settings";
const MODEL_SLOT = "kitsunerouter";
const SUBAGENT_TYPES = [
  { id: "general-purpose", label: "General-purpose", help: "Implementation, testing, and full-capability delegated tasks" },
  { id: "explore", label: "Explore", help: "Read-only codebase research and investigation" },
  { id: "plan", label: "Plan", help: "Architecture and implementation planning" },
];

function ModelField({ label, value, placeholder, onChange, onSelect, disabled, help }) {
  return (
    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8rem_auto_1fr_auto] sm:items-center sm:gap-2">
      <div className="sm:text-right">
        <span className="text-xs font-semibold text-text-main sm:text-sm">{label}</span>
        {help && <p className="mt-0.5 text-[10px] leading-tight text-text-muted">{help}</p>}
      </div>
      <span className="material-symbols-outlined hidden text-text-muted text-[14px] sm:inline">arrow_forward</span>
      <div className="relative w-full min-w-0">
        <input
          type="text"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          className="w-full min-w-0 pl-2 pr-7 py-2 bg-surface rounded border border-border text-xs focus:outline-none focus:ring-1 focus:ring-primary/50 sm:py-1.5"
        />
        {value && (
          <button
            type="button"
            onClick={() => onChange("")}
            className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 text-text-muted hover:text-red-500 rounded transition-colors"
            title="Clear (inherit main model for subagents)"
          >
            <span className="material-symbols-outlined text-[14px]">close</span>
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={onSelect}
        disabled={disabled}
        className={`w-full sm:w-auto rounded border px-2 py-2 text-xs transition-colors sm:py-1.5 whitespace-nowrap sm:shrink-0 ${
          !disabled
            ? "bg-surface border-border text-text-main hover:border-primary cursor-pointer"
            : "opacity-50 cursor-not-allowed border-border"
        }`}
      >
        Select
      </button>
    </div>
  );
}

export default function GrokBuildToolCard({
  tool,
  isExpanded,
  onToggle,
  baseUrl,
  hasActiveProviders,
  apiKeys,
  activeProviders,
  cloudEnabled,
  initialStatus,
  tunnelEnabled,
  tunnelPublicUrl,
  tailscaleEnabled,
  tailscaleUrl,
}) {
  const { getCaps } = useModelCaps();
  const {
    status: grokStatus, checking, checkStatus, modelAliases, currentBaseUrl, effectiveBaseUrl,
    changeEndpoint, selectedApiKey, selectApiKey, applying, restoring, message, applySettings, resetSettings,
  } = useLocalClientSettings({
    endpoint: ENDPOINT, isExpanded, initialStatus, baseUrl, tunnelPublicUrl, tailscaleUrl,
    getCurrentUrl: status => status?.settings?.model?.base_url,
  });
  const [modelDraft, setSelectedModel] = useState(null);
  const [subagentDrafts, setSubagentModels] = useState({});
  const [modelTarget, setModelTarget] = useState(null);
  const [showManualConfigModal, setShowManualConfigModal] = useState(false);
  const configuredModel = grokStatus?.settings?.model;
  const configuredSubagents = grokStatus?.settings?.subagentModels;
  const selectedModel = modelDraft ?? configuredModel?.model ?? "";
  const subagentModels = {};
  for (const { id } of SUBAGENT_TYPES) subagentModels[id] = subagentDrafts[id] ?? configuredSubagents?.[id]?.model ?? "";
  const configStatus = !grokStatus?.installed
    ? null
    : !configuredModel?.base_url || grokStatus.hasSavedCredential === false
      ? "not_configured"
      : matchKnownEndpoint(configuredModel.base_url, { tunnelPublicUrl, tailscaleUrl })
        ? "configured"
        : "other";

  const clearDrafts = () => {
    setSelectedModel(null);
    setSubagentModels({});
  };

  const handleApply = async () => {
    // Leave an unchanged model's custom context window under file ownership.
    const mappedSubagents = {};
    for (const { id } of SUBAGENT_TYPES) {
      const model = subagentModels[id].trim();
      if (model) mappedSubagents[id] = {
        model, contextWindow: model === configuredSubagents?.[id]?.model ? undefined : getCaps(model)?.contextWindow,
      };
    }
    const saved = await applySettings({
      model: selectedModel,
      contextWindow: selectedModel.trim() === configuredModel?.model ? undefined : getCaps(selectedModel.trim())?.contextWindow,
      subagentModels: mappedSubagents,
    }, "Main and subagent models applied successfully!");
    if (saved) clearDrafts();
  };

  const handleReset = async () => {
    if (await resetSettings("Settings reset successfully!")) clearDrafts();
  };

  const handleModelSelect = (model) => {
    if (modelTarget === "main") {
      setSelectedModel(model.value);
    } else if (modelTarget) {
      setSubagentModels((current) => ({ ...current, [modelTarget]: model.value }));
    }
    setModelTarget(null);
  };

  const getManualConfigs = () => {
    if (!effectiveBaseUrl) return [];
    const modelBlock = (slot, model, name, previous) => {
      const context = (previous?.model === model && previous.context_window) || getCaps(model)?.contextWindow;
      const lines = [
        `[model.${slot}]`,
        `model = ${JSON.stringify(model)}`,
        `base_url = ${JSON.stringify(effectiveBaseUrl)}`,
        `name = ${JSON.stringify(name)}`,
        `description = "Routed via Kitsune Router gateway"`,
        `api_backend = "chat_completions"`,
        isLiteralKey(selectedApiKey) ? `api_key = ${JSON.stringify(selectedApiKey)}` : "# Set api_key to an active key for this gateway.",
      ];
      if (Number.isSafeInteger(context) && context > 0) lines.push(`context_window = ${context}`);
      return lines.join("\n");
    };
    const blocks = [
      `[models]\ndefault = "${MODEL_SLOT}"`,
      modelBlock(MODEL_SLOT, selectedModel.trim() || "provider/model-id", "Kitsune Router", configuredModel),
    ];
    const mappings = [];
    for (const { id } of SUBAGENT_TYPES) {
      const model = subagentModels[id].trim();
      if (!model) continue;
      const slot = `${MODEL_SLOT}-${id}`;
      mappings.push(`${id} = "${slot}"`);
      blocks.push(modelBlock(slot, model, `Kitsune Router ${id}`, configuredSubagents?.[id]));
    }
    if (mappings.length) blocks.splice(1, 0, `[subagents.models]\n${mappings.join("\n")}`);
    return [{ filename: grokStatus?.configPath || "~/.grok/config.toml", content: `${blocks.join("\n\n")}\n` }];
  };

  return (
    <Card padding="xs" className="integration-config-card overflow-hidden">
      <div className="flex items-start justify-between gap-3 hover:cursor-pointer sm:items-center" onClick={onToggle}>
        <div className="flex min-w-0 items-center gap-3">
          <div className="size-8 flex items-center justify-center shrink-0">
            <Image
              src={tool.image || "/providers/grok-cli.png"}
              alt={tool.name}
              width={32}
              height={32}
              className="size-8 object-contain rounded-lg"
              sizes="32px"
              onError={(e) => { e.target.style.display = "none"; }}
              loading="lazy"
              decoding="async"
            />
          </div>
          <div className="min-w-0">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h3 className="font-medium text-sm">{tool.name}</h3>
              {configStatus === "configured" && <span className="px-1.5 py-0.5 text-[10px] font-medium bg-green-500/10 text-green-600 dark:text-green-400 rounded-full">Connected</span>}
              {configStatus === "not_configured" && <span className="px-1.5 py-0.5 text-[10px] font-medium bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 rounded-full">Not configured</span>}
              {configStatus === "other" && <span className="px-1.5 py-0.5 text-[10px] font-medium bg-blue-500/10 text-blue-600 dark:text-blue-400 rounded-full">Other</span>}
            </div>
            <p className="text-xs text-text-muted truncate">{tool.description}</p>
          </div>
        </div>
        <span className={`material-symbols-outlined text-text-muted text-[20px] integration-collapse-indicator transition-transform ${isExpanded ? "rotate-180" : ""}`}>expand_more</span>
      </div>

      {isExpanded && (
        <div className="mt-4 pt-4 border-t border-border flex flex-col gap-4">
          {checking && <div className="flex items-center gap-2 text-text-muted"><span className="material-symbols-outlined animate-spin">progress_activity</span><span>Checking Grok Build...</span></div>}

          {grokStatus?.error && (
            <div role="alert" className="flex items-center gap-2 text-sm text-red-600">
              {grokStatus.error}
              <Button variant="outline" size="sm" onClick={checkStatus}>Retry</Button>
            </div>
          )}

          {grokStatus?.installed === false && !grokStatus.error && (
            <div className="flex flex-col gap-3 p-4 bg-yellow-500/10 border border-yellow-500/30 rounded-lg">
              <div className="flex items-start gap-3">
                <span className="material-symbols-outlined text-yellow-500">warning</span>
                <div className="flex-1">
                  <p className="font-medium text-yellow-600 dark:text-yellow-400">Grok Build not detected locally</p>
                  <code className="block mt-2 p-2 bg-black/20 rounded text-xs font-mono">curl -fsSL https://x.ai/cli/install.sh | bash</code>
                </div>
              </div>
              <Button variant="secondary" size="sm" onClick={() => setShowManualConfigModal(true)} className="w-full sm:w-auto"><span className="material-symbols-outlined text-[18px] mr-1">content_copy</span>Manual Config</Button>
            </div>
          )}

          {!checking && grokStatus?.installed && (
            <>
              <div className="flex flex-col gap-2">
                {tool.notes?.length > 0 && (
                  <div className="mb-2 flex flex-col gap-2">
                    {tool.notes.map((note, index) => (
                      <div key={index} className={`flex items-start gap-2 rounded p-2 text-xs ${note.type === "warning" ? "bg-yellow-500/10 text-yellow-600 dark:text-yellow-400" : "bg-blue-500/10 text-blue-600 dark:text-blue-400"}`}>
                        <span className="material-symbols-outlined mt-0.5 text-[14px]">{note.type === "warning" ? "warning" : "info"}</span>
                        <span>{note.text}</span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8rem_auto_1fr] sm:items-center sm:gap-2">
                  <span className="text-xs font-semibold text-text-main sm:text-right sm:text-sm">Select Endpoint</span>
                  <span className="material-symbols-outlined hidden text-text-muted text-[14px] sm:inline">arrow_forward</span>
                  <BaseUrlSelect value={effectiveBaseUrl || ""} onChange={changeEndpoint} requiresExternalUrl={tool.requiresExternalUrl} tunnelEnabled={tunnelEnabled} tunnelPublicUrl={tunnelPublicUrl} tailscaleEnabled={tailscaleEnabled} tailscaleUrl={tailscaleUrl} currentUrl={currentBaseUrl} />
                </div>

                {configuredModel?.base_url && (
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8rem_auto_1fr] sm:items-center sm:gap-2">
                    <span className="text-xs font-semibold text-text-main sm:text-right sm:text-sm">Current</span>
                    <span className="material-symbols-outlined hidden text-text-muted text-[14px] sm:inline">arrow_forward</span>
                    <span className="min-w-0 truncate rounded bg-surface/40 px-2 py-2 text-xs text-text-muted sm:py-1.5">{configuredModel.base_url} · {configuredModel.model}{configuredModel.context_window ? ` · ${(configuredModel.context_window / 1000).toLocaleString()}K ctx` : ""}</span>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8rem_auto_1fr] sm:items-center sm:gap-2">
                  <span className="text-xs font-semibold text-text-main sm:text-right sm:text-sm">API Key</span>
                  <span className="material-symbols-outlined hidden text-text-muted text-[14px] sm:inline">arrow_forward</span>
                  <ApiKeySelect key={effectiveBaseUrl} autoSelectFirst={false} value={selectedApiKey} onChange={selectApiKey} apiKeys={apiKeys} cloudEnabled={cloudEnabled} />
                </div>
                {!effectiveBaseUrl && <p role="alert" className="text-xs text-red-600">{PROVIDER_NODE_URL_ERROR}</p>}
                <p className="text-xs text-text-muted">Leave the key blank to keep each model’s key for this endpoint. Only a trusted gateway can use the first active dashboard key.</p>

                <ModelField label="Main Model" value={selectedModel} onChange={setSelectedModel} placeholder="provider/model-id" onSelect={() => setModelTarget("main")} disabled={!hasActiveProviders} />

                <div className="my-1 border-t border-border pt-3">
                  <div className="mb-2 flex items-start gap-2">
                    <span className="material-symbols-outlined text-primary text-[16px]">account_tree</span>
                    <div>
                      <p className="text-xs font-semibold text-text-main">Subagent model overrides</p>
                      <p className="text-[10px] text-text-muted">Leave blank to inherit Main Model. Each override keeps its own context window.</p>
                    </div>
                  </div>
                </div>

                {SUBAGENT_TYPES.map((type) => (
                  <ModelField
                    key={type.id}
                    label={type.label}
                    help={type.help}
                    value={subagentModels[type.id] || ""}
                    onChange={(value) => setSubagentModels((current) => ({ ...current, [type.id]: value }))}
                    placeholder={`${selectedModel || "Main Model"} (inherit)`}
                    onSelect={() => setModelTarget(type.id)}
                    disabled={!hasActiveProviders}
                  />
                ))}
              </div>

              {message && <div role={message.type === "success" ? "status" : "alert"} className={`flex items-center gap-2 px-2 py-1.5 rounded text-xs ${message.type === "success" ? "bg-green-500/10 text-green-600" : "bg-red-500/10 text-red-600"}`}><span className="material-symbols-outlined text-[14px]">{message.type === "success" ? "check_circle" : "error"}</span><span>{message.text}</span></div>}

              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <Button variant="primary" size="sm" onClick={handleApply} disabled={!selectedModel.trim() || !effectiveBaseUrl || restoring} loading={applying} className="w-full sm:w-auto"><span className="material-symbols-outlined text-[14px] mr-1">save</span>Apply</Button>
                <Button variant="outline" size="sm" onClick={handleReset} disabled={!(grokStatus.canReset ?? grokStatus.hasKitsuneRouter) || applying} loading={restoring} className="w-full sm:w-auto"><span className="material-symbols-outlined text-[14px] mr-1">restore</span>Reset</Button>
                <Button variant="ghost" size="sm" disabled={!effectiveBaseUrl} onClick={() => setShowManualConfigModal(true)} className="w-full sm:w-auto"><span className="material-symbols-outlined text-[14px] mr-1">content_copy</span>Manual Config</Button>
              </div>
            </>
          )}
        </div>
      )}

      {modelTarget && (
        <ModelSelectModal
          isOpen={Boolean(modelTarget)}
          onClose={() => setModelTarget(null)}
          onSelect={handleModelSelect}
          selectedModel={modelTarget === "main" ? selectedModel : subagentModels[modelTarget] || ""}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          title={modelTarget === "main" ? "Select Main Model for Grok Build" : `Select ${SUBAGENT_TYPES.find((type) => type.id === modelTarget)?.label || "Subagent"} Model`}
        />
      )}

      <ManualConfigModal isOpen={showManualConfigModal} onClose={() => setShowManualConfigModal(false)} title="Grok Build - Manual Configuration" configs={showManualConfigModal ? getManualConfigs() : []} />
    </Card>
  );
}
