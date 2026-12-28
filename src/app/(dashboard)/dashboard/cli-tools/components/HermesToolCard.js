"use client";

import { useEffect, useState } from "react";
import { Button, Card, ManualConfigModal, ModelSelectModal } from "@/shared/components";
import { GatewayFields, SettingsNotice } from "./GatewayFields";
import { useLocalClientSettings } from "./useLocalClientSettings";

const ENDPOINT = "/api/cli-tools/hermes-settings";
const DEFAULT = "default";

export default function HermesToolCard(client) {
  const [profiles, setProfiles] = useState(null);
  const [selected, setSelected] = useState(DEFAULT);
  const [revision, setRevision] = useState(0);
  const { isExpanded } = client;
  useEffect(() => {
    if (!isExpanded) return;
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      try {
        const response = await fetch("/api/cli-tools/hermes-profiles", { cache: "no-store", signal });
        const data = response.ok && await response.json();
        if (!Array.isArray(data?.profiles)) throw new Error("Invalid profile inventory");
        const names = new Set([DEFAULT]);
        for (const entry of data.profiles) {
          if (typeof entry?.name === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(entry.name)) names.add(entry.name);
        }
        if (!signal.aborted) setProfiles([...names]);
      } catch {
        if (!signal.aborted) setProfiles([]);
      }
    })();
    return () => controller.abort();
  }, [isExpanded, revision]);

  if (!isExpanded) return null;
  // A profile owns its complete draft, modals and credential selection. A
  // previous profile's late read or receipt cannot populate a new editor.
  return (
    <Card padding="xs" className="integration-config-card overflow-hidden">
      <ProfileEditor key={selected} client={client} profile={selected} profiles={profiles} onChange={setSelected}
        onReload={() => { setProfiles(null); setRevision(value => value + 1); }} />
    </Card>
  );
}

function ProfileEditor({ client, profile, profiles, onChange, onReload }) {
  const named = profile !== DEFAULT;
  const settings = useLocalClientSettings({
    ...client, endpoint: named ? `${ENDPOINT}?profile=${encodeURIComponent(profile)}` : ENDPOINT,
    initialStatus: named ? null : client.initialStatus,
    getCurrentUrl: status => status?.settings?.model?.base_url,
  });
  const { status, checking, applying, restoring, effectiveBaseUrl, message, checkStatus } = settings;
  const [draft, setDraft] = useState(null);
  const [picking, setPicking] = useState(false);
  const [manual, setManual] = useState(false);
  const selectedModel = draft ?? status?.settings?.model?.default ?? "";
  const busy = applying || restoring;
  const error = status?.error || (status && (named || status.profile != null) && status.profile !== profile
    ? "The profile changed. Reload the profile list." : null);
  const root = named ? `~/.hermes/profiles/${profile}` : "~/.hermes";
  const manualConfigs = () => [{
    filename: status.configPath || `${root}/config.yaml`,
    content: `model:\n  default: ${JSON.stringify(selectedModel.trim())}\n  provider: "custom"\n  base_url: ${JSON.stringify(effectiveBaseUrl)}\n  api_key: "\${KITSUNE_ROUTER_API_KEY}"\n`,
  }, {
    filename: status.envPath || `${root}/.env`,
    content: "# Set KITSUNE_ROUTER_API_KEY to the key for this gateway on your own device.\n",
  }];
  const apply = async () => {
    if (await settings.applySettings({ model: selectedModel.trim() }, "Settings applied successfully!")) setDraft(null);
  };
  const reset = async () => {
    if (await settings.resetSettings("Settings reset successfully!")) setDraft(null);
  };

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[8rem_minmax(0,1fr)]">
        <label className="text-sm font-medium" htmlFor="hermes-profile">Hermes profile</label>
        <select id="hermes-profile" className="min-w-0 rounded-lg border border-border bg-surface px-3 text-sm"
          disabled={busy || !profiles?.length} value={profile} onChange={event => onChange(event.target.value)}>
          {(profiles?.length ? profiles : [profile]).map(name => <option key={name} value={name} data-i18n-skip>{name}</option>)}
        </select>
      </div>
      {profiles?.length === 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">
          Could not load Hermes profiles.
          <Button size="sm" variant="outline" onClick={onReload}>Retry</Button>
        </div>
      )}
      {checking ? <p role="status" className="text-sm text-text-muted">Checking Hermes Agent...</p> : error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-600">
          <span>{error}</span>
          <Button size="sm" variant="outline" onClick={checkStatus}>Retry</Button>
        </div>
      ) : status && (
        <>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm text-text-muted">
            <code data-i18n-skip className="break-all text-xs">{status.configPath || `${root}/config.yaml`}</code>
            {status.installed === false ? <span>Hermes Agent not detected locally</span> :
              status.hasKitsuneRouter ? <span>Connected</span> : <span>Not configured</span>}
          </div>
          <fieldset className="min-w-0 space-y-2" disabled={busy}>
            <GatewayFields client={client} settings={settings} />
            <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[8rem_minmax(0,1fr)_auto]">
              <label htmlFor="hermes-default-model" className="text-sm font-medium">Default Model</label>
              <input id="hermes-default-model" type="text" value={selectedModel} onChange={e => setDraft(e.target.value)}
                placeholder="provider/model-id" className="w-full min-w-0 rounded border border-border bg-surface px-3 py-2 text-sm" />
              <Button variant="secondary" size="sm" onClick={() => setPicking(true)}>Select</Button>
            </div>
          </fieldset>
          <SettingsNotice message={message} />
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            {status.installed && (
              <>
                <Button variant="primary" size="sm" onClick={apply} disabled={!selectedModel.trim() || !effectiveBaseUrl || busy} loading={applying}>Apply</Button>
                <Button variant="outline" size="sm" onClick={reset} disabled={!(status.canReset ?? status.hasKitsuneRouter) || busy} loading={restoring}>Reset</Button>
              </>
            )}
            <Button variant="ghost" size="sm" disabled={!effectiveBaseUrl || !selectedModel.trim() || busy} onClick={() => setManual(true)}>Manual Config</Button>
          </div>
          {picking && <ModelSelectModal isOpen onClose={() => setPicking(false)} onSelect={row => setDraft(row.value)}
            selectedModel={selectedModel} activeProviders={client.activeProviders} modelAliases={settings.modelAliases} title="Select Model for Hermes Agent" />}
          {manual && <ManualConfigModal isOpen onClose={() => setManual(false)} title="Hermes Agent - Manual Configuration" configs={manualConfigs()} />}
        </>
      )}
    </div>
  );
}
