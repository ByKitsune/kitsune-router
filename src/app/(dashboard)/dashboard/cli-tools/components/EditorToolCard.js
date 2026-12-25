"use client";

import { useState } from "react";
import Image from "next/image";
import { Button, Card, Modal, ModelSelectModal } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { isLiteralKey } from "@/lib/cliTools/keySyntax.js";
import { useLocalClientSettings } from "./useLocalClientSettings.js";
import BaseUrlSelect from "./BaseUrlSelect";
import ApiKeySelect from "./ApiKeySelect";

function ManualFiles({ tool, files, apiKey, onClose }) {
  const { copy, copied } = useCopyToClipboard();
  const [failed, setFailed] = useState(false);
  const copyFile = async file => {
    const data = file.withKey ? file.withKey(apiKey) : file.data;
    setFailed(!await copy(JSON.stringify(data, null, 2), file.filename));
  };
  return (
    <Modal isOpen={Boolean(files)} onClose={onClose} title={`${tool.name} - Manual Configuration`} size="xl">
      <p className="mb-3 text-sm text-text-muted">
        Merge these settings into your existing files. {apiKey ? "Copy with API key includes the selected key in plain text." : "Select a key in the form to copy credentials. Saved credentials stay on the router host."}
      </p>
      {failed && <p role="alert" className="text-sm text-red-500">Could not copy to the clipboard.</p>}
      {files?.map(file => (
        <div key={file.filename} className="mb-3 flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="break-all text-sm font-medium">{file.filename}</span>
            <Button variant="ghost" size="sm" onClick={() => copyFile(file)} disabled={Boolean(file.withKey && !apiKey)}>
              {copied === file.filename ? "Copied!" : file.withKey ? "Copy with API key" : "Copy"}
            </Button>
          </div>
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-surface-2 p-3 text-xs" data-i18n-skip>
            {JSON.stringify(file.withKey ? file.withKey("<API_KEY_FROM_DASHBOARD>") : file.data, null, 2)}
          </pre>
        </div>
      ))}
    </Modal>
  );
}

function EditorForm({ settings, tool, multiple, manualFiles, installUrl, baseUrl, apiKeys, activeProviders,
  tunnelEnabled, tunnelPublicUrl, tailscaleEnabled, tailscaleUrl }) {
  const { status, currentBaseUrl, effectiveBaseUrl, selectedApiKey, selectApiKey, changeEndpoint, modelAliases,
    applying, restoring, applySettings, resetSettings, message, setMessage } = settings;
  const [models, setModels] = useState(() => multiple ? status.models || [] : [status.currentModel || ""]);
  const [syncExtension, setSyncExtension] = useState(status.syncExtension);
  const [replacing, setReplacing] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const saved = status.hasSavedCredential && currentBaseUrl === effectiveBaseUrl;
  const keep = saved && !replacing;
  const validKey = isLiteralKey(selectedApiKey);
  const hasModel = models.length > 0 && models.every(id => id.trim());

  const apply = () => {
    if (!keep && !validKey) {
      setMessage({ type: "error", text: "Select an active API key for this gateway endpoint." });
      return;
    }
    const payload = multiple ? { models } : { model: models[0] };
    if (keep) payload.preserveCredential = true;
    if (status.canSyncExtension) payload.syncExtension = syncExtension;
    applySettings(payload);
  };
  const removeModel = id => setModels(previous => previous.filter(value => value !== id));
  const addModel = ({ value }) => {
    if (multiple) setModels(previous => previous.includes(value) ? previous : [...previous, value]);
    else setModels([value]);
  };

  return (
    <>
      {!status.installed && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm">
          <span>{tool.name} not detected locally. You can still prepare a manual configuration.</span>
          <a className="text-primary underline" href={installUrl} target="_blank" rel="noreferrer">How to Install</a>
        </div>
      )}
      {multiple && <p className="text-sm text-text-muted">Apply writes to chatLanguageModels.json. Reload VS Code to use your changes.</p>}
      <fieldset disabled={applying || restoring} className="flex min-w-0 flex-col gap-2">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[8rem_auto_1fr]">
          <span>Select Endpoint</span>
          <BaseUrlSelect value={effectiveBaseUrl || ""} currentUrl={currentBaseUrl || baseUrl} onChange={changeEndpoint}
            requiresExternalUrl={tool.requiresExternalUrl} tunnelEnabled={tunnelEnabled} tunnelPublicUrl={tunnelPublicUrl}
            tailscaleEnabled={tailscaleEnabled} tailscaleUrl={tailscaleUrl} />
        </div>
        {currentBaseUrl && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[8rem_auto_1fr]">
            <span>Current</span>
            <span className="break-all text-xs text-text-muted" data-i18n-skip>{currentBaseUrl}</span>
          </div>
        )}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[8rem_auto_1fr]">
          <span>API Key</span>
          {keep ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Keep saved key for this endpoint</span>
              <button type="button" className="text-primary underline" onClick={() => setReplacing(true)}>Change saved credential</button>
            </div>
          ) : (
            <ApiKeySelect key={effectiveBaseUrl} autoSelectFirst={false} value={selectedApiKey}
              apiKeys={apiKeys} onChange={selectApiKey} />
          )}
          {saved && replacing && (
            <Button size="sm" variant="ghost" onClick={() => { selectApiKey(""); setReplacing(false); }}>Keep saved key</Button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-[8rem_auto_1fr_auto]">
          <span>{multiple ? "Models" : "Model"}</span>
          {multiple ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
              {!models.length && <span>No models selected</span>}
              {models.map(id => (
                <button key={id} type="button" className="flex min-w-0 items-center gap-1 rounded bg-surface-2 px-2 py-1" onClick={() => removeModel(id)} aria-label={`Remove ${id}`}>
                  <span className="break-all" data-i18n-skip>{id}</span>
                  <span aria-hidden="true" className="material-symbols-outlined text-[14px]">close</span>
                </button>
              ))}
            </div>
          ) : (
            <input aria-label="Model ID" placeholder="provider/model-id" value={models[0]} onChange={event => setModels([event.target.value])}
              className="min-w-0 rounded border border-border bg-surface px-2 text-sm focus:ring-1 focus:ring-primary/50" />
          )}
          <Button size="sm" variant="outline" onClick={() => setPickerOpen(true)}>{multiple ? "Add Model" : "Select Model"}</Button>
        </div>
        {status.canSyncExtension && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={syncExtension} onChange={event => setSyncExtension(event.target.checked)} />
            Also save this gateway key and model in VS Code settings.json
          </label>
        )}
        {message && (
          <p role={message.type === "success" ? "status" : "alert"} className={message.type === "success" ? "text-sm text-green-600" : "text-sm text-red-500"}>{message.text}</p>
        )}
        <div className="mt-2 grid grid-cols-1 gap-2 sm:flex sm:flex-wrap">
          {status.installed && (
            <>
              <Button size="sm" icon="save" onClick={apply} disabled={!hasModel} loading={applying}>Apply</Button>
              <Button size="sm" icon="restore" variant="outline" onClick={() => resetSettings()} disabled={!status.canReset} loading={restoring}>Reset</Button>
            </>
          )}
          <Button size="sm" variant="ghost" icon="content_copy" onClick={() => setManualOpen(true)} disabled={!effectiveBaseUrl || !hasModel}>Manual Config</Button>
        </div>
      </fieldset>
      {pickerOpen && (
        <ModelSelectModal isOpen onClose={() => setPickerOpen(false)} onSelect={addModel}
          onDeselect={multiple ? model => removeModel(model.value) : undefined} closeOnSelect={!multiple}
          selectedModel={multiple ? null : models[0]} addedModelValues={multiple ? models : undefined}
          activeProviders={activeProviders} modelAliases={modelAliases} title={`${multiple ? "Add" : "Select"} Model for ${tool.name}`} />
      )}
      <ManualFiles tool={tool} files={manualOpen && effectiveBaseUrl ? manualFiles(effectiveBaseUrl, models) : null}
        apiKey={validKey ? selectedApiKey : null} onClose={() => setManualOpen(false)} />
    </>
  );
}

export default function EditorToolCard(props) {
  const { tool, isExpanded, onToggle, endpoint, initialStatus, baseUrl, tunnelPublicUrl, tailscaleUrl } = props;
  const settings = useLocalClientSettings({
    endpoint, isExpanded, initialStatus, baseUrl, tunnelPublicUrl, tailscaleUrl, getCurrentUrl: status => status?.currentUrl,
  });
  const { status, checking, checkStatus } = settings;
  return (
    <Card padding="xs" className="integration-config-card overflow-hidden">
      <div className="flex min-w-0 items-center gap-3">
        <Image src={tool.image} alt="" width={32} height={32} className="size-8 rounded-lg object-contain" />
        <h3 className="text-sm font-medium">{tool.name}</h3>
        {status?.installed && <span className="text-xs text-text-muted">{status.hasKitsuneRouter ? "Connected" : status.currentUrl ? "Other" : "Not configured"}</span>}
        {onToggle && <button type="button" aria-expanded={isExpanded} onClick={onToggle} className="ml-auto text-xs text-primary">{isExpanded ? "Collapse" : "Expand"}</button>}
      </div>
      {isExpanded && (
        <div className="mt-4 flex min-w-0 flex-col gap-3 border-t border-border pt-4">
          {checking ? <p role="status" className="text-sm text-text-muted">Checking {tool.name} settings...</p> : status?.error ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-500">
              {status.error}
              <Button size="sm" variant="outline" onClick={checkStatus}>Retry</Button>
            </div>
          ) : <EditorForm settings={settings} {...props} />}
        </div>
      )}
    </Card>
  );
}
