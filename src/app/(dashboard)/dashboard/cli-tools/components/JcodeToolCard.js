"use client";

import { useState } from "react";
import { Card, Button, ModelSelectModal, ManualConfigModal } from "@/shared/components";
import Image from "next/image";
import BaseUrlSelect from "./BaseUrlSelect";
import { useLocalClientSettings } from "./useLocalClientSettings.js";
import { PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import ApiKeySelect from "./ApiKeySelect";
import { matchKnownEndpoint } from "./cliEndpointMatch";

export default function JcodeToolCard({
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
  const {
    status: jcodeStatus, checking: checkingJcode, checkStatus, modelAliases, currentBaseUrl, effectiveBaseUrl,
    changeEndpoint, selectedApiKey, selectApiKey, applying, restoring, message, applySettings, resetSettings,
  } = useLocalClientSettings({
    endpoint: "/api/cli-tools/jcode-settings", isExpanded, initialStatus, baseUrl, tunnelPublicUrl, tailscaleUrl,
    getCurrentUrl: status => status?.config?.providers?.kitsunerouter?.base_url,
  });
  const [modelDraft, setSelectedModel] = useState(null);
  const configured = jcodeStatus?.config?.providers?.kitsunerouter;
  const selectedModel = modelDraft ?? configured?.default_model ?? "";
  const [extraDraft, setExtraDraft] = useState(null);
  const [modelInput, setModelInput] = useState("");
  const savedRows = configured?.models || [];
  const ids = extraDraft ?? savedRows.map(row => row.id);
  const models = [...new Set([selectedModel.trim(), ...ids].filter(Boolean))];
  const manual = new Set(savedRows.filter(row => !row.managed).map(row => row.id));
  const [modalOpen, setModalOpen] = useState(false);
  const [showManualConfigModal, setShowManualConfigModal] = useState(false);

  const getConfigStatus = () => {
    if (!jcodeStatus?.installed) return null;
    if (!jcodeStatus?.hasKitsuneRouter || jcodeStatus.hasSavedCredential === false) return "not_configured";
    const currentProvider = jcodeStatus.config?.providers?.["kitsunerouter"];
    if (!currentProvider) return "not_configured";
    return matchKnownEndpoint(currentProvider.base_url, { tunnelPublicUrl, tailscaleUrl }) ? "configured" : "other";
  };

  const configStatus = getConfigStatus();

  const clearDraft = () => {
    setSelectedModel(null);
    setExtraDraft(null);
    setModelInput("");
  };
  const handleApplySettings = async () => {
    const kept = new Set(models);
    const removeModels = savedRows.filter(row => row.managed && !kept.has(row.id)).map(row => row.id);
    if (await applySettings({ models, ...(removeModels.length && { removeModels }) }, "Settings applied successfully!")) clearDraft();
  };

  const handleResetSettings = async () => {
    if (await resetSettings("Settings reset successfully!")) clearDraft();
  };

  const addModel = value => {
    const id = value.trim();
    if (!id || models.includes(id)) return;
    if (!selectedModel.trim()) setSelectedModel(id);
    setExtraDraft([...models, id]);
    setModelInput("");
  };

  const handleModelSelect = model => {
    if (modalOpen === "additional") addModel(model.value);
    else setSelectedModel(model.value);
    setModalOpen(false);
  };

  const getManualConfigs = () => {
    if (!effectiveBaseUrl) return [];
    const entries = models.length ? models : ["provider/model-id"];

    const configToml = `[providers.kitsunerouter]
type = "openai-compatible"
base_url = ${JSON.stringify(effectiveBaseUrl)}
auth = "bearer"
api_key_env = "JCODE_KITSUNE_ROUTER_API_KEY"
env_file = "provider-kitsunerouter.env"
default_model = ${JSON.stringify(entries[0])}
requires_api_key = true

${entries.map(id => `[[providers.kitsunerouter.models]]\nid = ${JSON.stringify(id)}`).join("\n\n")}`;

    const envContent = "# Set JCODE_KITSUNE_ROUTER_API_KEY to an active key for this gateway.";

    return [
      {
        filename: jcodeStatus?.configPath || "~/.jcode/config.toml",
        content: configToml,
      },
      {
        filename: jcodeStatus?.envPath || "~/.config/jcode/provider-kitsunerouter.env",
        content: envContent,
      },
    ];
  };

  return (
    <Card padding="xs" className="integration-config-card overflow-hidden">
      <div className="flex items-start justify-between gap-3 hover:cursor-pointer sm:items-center" onClick={onToggle}>
        <div className="flex min-w-0 items-center gap-3">
          <div className="size-8 flex items-center justify-center shrink-0">
            <Image src={tool.image || "/providers/jcode.png"} alt={tool.name} width={32} height={32} className="size-8 object-contain rounded-lg" sizes="32px" onError={(e) => { e.target.style.display = "none"; }} loading="lazy" decoding="async" />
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
          {checkingJcode && (
            <div className="flex items-center gap-2 text-text-muted">
              <span className="material-symbols-outlined animate-spin">progress_activity</span>
              <span>Checking jcode CLI...</span>
            </div>
          )}

          {jcodeStatus?.error && (
            <div role="alert" className="flex items-center gap-2 text-sm text-red-600">
              {jcodeStatus.error}
              <Button variant="outline" size="sm" onClick={checkStatus}>Retry</Button>
            </div>
          )}

          {jcodeStatus?.installed === false && !jcodeStatus.error && (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-3 p-4 bg-yellow-500/10 border border-yellow-500/30 rounded-lg">
                <div className="flex items-start gap-3">
                  <span className="material-symbols-outlined text-yellow-500">warning</span>
                  <div className="flex-1">
                    <p className="font-medium text-yellow-600 dark:text-yellow-400">jcode CLI not detected locally</p>
                    <p className="text-sm text-text-muted mt-1">Install jcode to enable automatic configuration:</p>
                    <code className="block mt-2 p-2 bg-black/20 rounded text-xs font-mono">
                      curl -fsSL https://raw.githubusercontent.com/1jehuang/jcode/master/scripts/install.sh | bash
                    </code>
                    <p className="text-sm text-text-muted mt-2">Manual configuration is still available if kitsunerouter is deployed on a remote server.</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 pl-9">
                  <Button variant="secondary" size="sm" onClick={() => setShowManualConfigModal(true)} className="!bg-yellow-500/20 !border-yellow-500/40 !text-yellow-700 dark:!text-yellow-300 hover:!bg-yellow-500/30">
                    <span className="material-symbols-outlined text-[18px] mr-1">content_copy</span>
                    Manual Config
                  </Button>
                </div>
              </div>
            </div>
          )}

          {!checkingJcode && jcodeStatus?.installed && (
            <>
              <div className="flex flex-col gap-2">
                {/* Info notes */}
                {tool.notes && tool.notes.length > 0 && (
                  <div className="flex flex-col gap-2 mb-2">
                    {tool.notes.map((note, idx) => (
                      <div key={idx} className={`flex items-start gap-2 p-2 rounded text-xs ${
                        note.type === "info" ? "bg-blue-500/10 text-blue-600 dark:text-blue-400" :
                        note.type === "warning" ? "bg-yellow-500/10 text-yellow-600 dark:text-yellow-400" :
                        "bg-gray-500/10 text-text-muted"
                      }`}>
                        <span className="material-symbols-outlined text-[14px] mt-0.5">
                          {note.type === "info" ? "info" : note.type === "warning" ? "warning" : "help"}
                        </span>
                        <span>{note.text}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Endpoint (selector) */}
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8rem_auto_1fr] sm:items-center sm:gap-2">
                  <span className="text-xs font-semibold text-text-main sm:text-right sm:text-sm">Select Endpoint</span>
                  <span className="material-symbols-outlined hidden text-text-muted text-[14px] sm:inline">arrow_forward</span>
                  <BaseUrlSelect
                    value={effectiveBaseUrl || ""}
                    onChange={changeEndpoint}
                    requiresExternalUrl={tool.requiresExternalUrl}
                    tunnelEnabled={tunnelEnabled}
                    tunnelPublicUrl={tunnelPublicUrl}
                    tailscaleEnabled={tailscaleEnabled}
                    tailscaleUrl={tailscaleUrl}
                    currentUrl={currentBaseUrl}
                  />
                </div>

                {/* Current configured */}
                {jcodeStatus?.config?.providers?.["kitsunerouter"]?.base_url && (
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8rem_auto_1fr_auto] sm:items-center sm:gap-2">
                    <span className="text-xs font-semibold text-text-main sm:text-right sm:text-sm">Current</span>
                    <span className="material-symbols-outlined hidden text-text-muted text-[14px] sm:inline">arrow_forward</span>
                    <span className="min-w-0 truncate rounded bg-surface/40 px-2 py-2 text-xs text-text-muted sm:py-1.5">
                      {jcodeStatus.config.providers["kitsunerouter"].base_url}
                    </span>
                  </div>
                )}

                {/* API Key */}
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8rem_auto_1fr_auto] sm:items-center sm:gap-2">
                  <span className="text-xs font-semibold text-text-main sm:text-right sm:text-sm">API Key</span>
                  <span className="material-symbols-outlined hidden text-text-muted text-[14px] sm:inline">arrow_forward</span>
                  <ApiKeySelect key={effectiveBaseUrl} autoSelectFirst={false} value={selectedApiKey} onChange={selectApiKey} apiKeys={apiKeys} cloudEnabled={cloudEnabled} />
                </div>
                {!effectiveBaseUrl && <p role="alert" className="text-xs text-red-600">{PROVIDER_NODE_URL_ERROR}</p>}
                <p className="text-xs text-text-muted">Leave the key blank to keep this endpoint’s saved key. Only a trusted gateway can use the first active dashboard key.</p>

                {/* Default Model */}
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8rem_auto_1fr_auto] sm:items-center sm:gap-2">
                  <span className="text-xs font-semibold text-text-main sm:text-right sm:text-sm">Default Model</span>
                  <span className="material-symbols-outlined hidden text-text-muted text-[14px] sm:inline">arrow_forward</span>
                  <div className="relative w-full min-w-0">
                    <input type="text" value={selectedModel} onChange={(e) => setSelectedModel(e.target.value)} placeholder="provider/model-id" className="w-full min-w-0 pl-2 pr-7 py-2 bg-surface rounded border border-border text-xs focus:outline-none focus:ring-1 focus:ring-primary/50 sm:py-1.5" />
                    {selectedModel && <button onClick={() => setSelectedModel("")} className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 text-text-muted hover:text-red-500 rounded transition-colors" title="Clear"><span className="material-symbols-outlined text-[14px]">close</span></button>}
                  </div>
                  <button onClick={() => setModalOpen(true)} disabled={!hasActiveProviders} className={`w-full sm:w-auto rounded border px-2 py-2 text-xs transition-colors sm:py-1.5 whitespace-nowrap sm:shrink-0 ${hasActiveProviders ? "bg-surface border-border text-text-main hover:border-primary cursor-pointer" : "opacity-50 cursor-not-allowed border-border"}`}>Select</button>
                </div>

                <fieldset className="min-w-0 space-y-2 border-t border-border-subtle pt-3" disabled={applying || restoring}>
                  <legend className="text-sm font-semibold">Additional models</legend>
                  <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                    <input type="text" aria-label="Additional model ID" value={modelInput} onChange={event => setModelInput(event.target.value)}
                      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addModel(modelInput); } }}
                      className="min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
                    <Button size="sm" variant="secondary" disabled={!modelInput.trim() || models.includes(modelInput.trim())} onClick={() => addModel(modelInput)}>Add</Button>
                    <Button size="sm" variant="outline" onClick={() => setModalOpen("additional")}>Select Model</Button>
                  </div>
                  <ul className="max-h-64 divide-y divide-border-subtle overflow-y-auto">
                    {models.filter(id => id !== selectedModel.trim()).map(id => (
                      <li key={id} className="flex min-w-0 flex-wrap items-center gap-2 py-2 text-sm">
                        <code className="min-w-0 flex-1 break-all text-xs" data-i18n-skip>{id}</code>
                        <Button size="sm" variant="ghost" onClick={() => { setExtraDraft(models); setSelectedModel(id); }}>Set as default</Button>
                        {!manual.has(id) && <Button size="sm" variant="ghost" onClick={() => setExtraDraft(ids.filter(other => other !== id))}>Remove</Button>}
                      </li>
                    ))}
                  </ul>
                </fieldset>

                {/* Usage hint */}
                <div className="flex flex-col gap-1 p-3 bg-blue-500/5 border border-blue-500/20 rounded-lg">
                  <p className="text-xs font-medium text-blue-600 dark:text-blue-400">Usage:</p>
                  <code className="text-xs font-mono text-text-muted">jcode --provider-profile kitsunerouter</code>
                  {/^[\w./:-]+$/.test(selectedModel) && <code className="text-xs font-mono text-text-muted">jcode --provider-profile kitsunerouter --model {selectedModel}</code>}
                </div>
              </div>

              {message && (
                <div role={message.type === "success" ? "status" : "alert"} className={`flex items-center gap-2 px-2 py-1.5 rounded text-xs ${message.type === "success" ? "bg-green-500/10 text-green-600" : "bg-red-500/10 text-red-600"}`}>
                  <span className="material-symbols-outlined text-[14px]">{message.type === "success" ? "check_circle" : "error"}</span>
                  <span>{message.text}</span>
                </div>
              )}

              <div className="grid grid-cols-1 gap-2 sm:flex sm:items-center">
                <Button variant="primary" size="sm" onClick={handleApplySettings} disabled={!selectedModel.trim() || !effectiveBaseUrl || restoring} loading={applying}>
                  <span className="material-symbols-outlined text-[14px] mr-1">save</span>Apply
                </Button>
                <Button variant="outline" size="sm" onClick={handleResetSettings} disabled={!(jcodeStatus.canReset ?? jcodeStatus.hasKitsuneRouter) || applying} loading={restoring}>
                  <span className="material-symbols-outlined text-[14px] mr-1">restore</span>Reset
                </Button>
                <Button variant="ghost" size="sm" disabled={!effectiveBaseUrl} onClick={() => setShowManualConfigModal(true)}>
                  <span className="material-symbols-outlined text-[14px] mr-1">content_copy</span>Manual Config
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {modalOpen && (
        <ModelSelectModal
          isOpen={!!modalOpen}
          onClose={() => setModalOpen(false)}
          onSelect={handleModelSelect}
          selectedModel={selectedModel}
          activeProviders={activeProviders}
          modelAliases={modelAliases}
          title="Select Model for jcode"
        />
      )}

      <ManualConfigModal
        isOpen={showManualConfigModal}
        onClose={() => setShowManualConfigModal(false)}
        title="jcode - Manual Configuration"
        configs={showManualConfigModal ? getManualConfigs() : []}
      />
    </Card>
  );
}
