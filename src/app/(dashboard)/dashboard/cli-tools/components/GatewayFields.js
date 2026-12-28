"use client";

import ApiKeySelect from "./ApiKeySelect";
import BaseUrlSelect from "./BaseUrlSelect";

export function GatewayFields({ client, settings }) {
  const { currentBaseUrl, effectiveBaseUrl, changeEndpoint, selectApiKey, selectedApiKey, status } = settings;
  return (
    <>
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8rem_auto_1fr]">
        <span className="text-sm font-medium">Select Endpoint</span>
        <BaseUrlSelect value={effectiveBaseUrl || ""} onChange={changeEndpoint} currentUrl={currentBaseUrl}
          tunnelEnabled={client.tunnelEnabled} tunnelPublicUrl={client.tunnelPublicUrl}
          tailscaleEnabled={client.tailscaleEnabled} tailscaleUrl={client.tailscaleUrl} />
      </div>
      {currentBaseUrl && currentBaseUrl !== effectiveBaseUrl && (
        <div className="flex min-w-0 items-baseline gap-3 text-sm text-text-muted">
          <span>Current</span>
          <code className="break-all text-xs" data-i18n-skip>{currentBaseUrl}</code>
        </div>
      )}
      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[8rem_auto_1fr]">
        <span className="text-sm font-medium">API Key</span>
        <div className="min-w-0">
          <ApiKeySelect key={effectiveBaseUrl} value={selectedApiKey} autoSelectFirst={false}
            onChange={selectApiKey} apiKeys={client.apiKeys} />
          {!selectedApiKey && currentBaseUrl && currentBaseUrl === effectiveBaseUrl && status?.hasSavedCredential && (
            <p className="mt-1 text-xs text-text-muted">Leave blank to keep the saved key for this endpoint.</p>
          )}
        </div>
      </div>
    </>
  );
}

export function SettingsNotice({ message }) {
  if (!message) return null;
  const error = message.type === "error";
  return (
    <p role={error ? "alert" : "status"} className={`break-words text-sm ${error ? "text-red-600 dark:text-red-400" : "text-green-700 dark:text-green-400"}`}>
      {message.text}
    </p>
  );
}
