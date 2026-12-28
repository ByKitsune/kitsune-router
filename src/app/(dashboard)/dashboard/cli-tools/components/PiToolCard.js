"use client";

import { useMemo, useState } from "react";
import { Button, Card, ManualConfigModal, Modal, ModelSelectModal } from "@/shared/components";
import { translate } from "@/i18n/runtime";
import { useLocalClientSettings } from "./useLocalClientSettings";
import { GatewayFields, SettingsNotice } from "./GatewayFields";
import { isPiLimit, piLevel, PI_LEVELS, PI_MAX_TOKENS } from "@/lib/cliTools/piConfig.js";
import { addPiModels, manualPiConfig, piSettingsPatch } from "./piModels";

const EMPTY = [];
const PAGE_SIZE = 24;
const inputClass = "block min-w-0 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm";

function ModelEditor({ row, onSave, onClose }) {
  const [context, setContext] = useState(String(row.contextWindow ?? ""));
  const [output, setOutput] = useState(String(row.maxTokens ?? ""));
  const [vision, setVision] = useState(row.input?.includes("image") ?? false);
  const [reasoning, setReasoning] = useState(row.reasoning === true);
  const [levels, setLevels] = useState(row.thinkingLevelMap || {});
  const valid = [context, output].every(value => !value || isPiLimit(Number(value)));
  const enabled = level => Object.hasOwn(levels, level) ? levels[level] != null : level !== "xhigh" && level !== "max";
  const apply = () => {
    const next = { ...row };
    if (context) next.contextWindow = Number(context);
    if (output) next.maxTokens = Number(output);
    if (vision !== Boolean(row.input?.includes("image"))) next.input = vision ? ["text", "image"] : ["text"];
    if (reasoning !== Boolean(row.reasoning)) next.reasoning = reasoning;
    if (reasoning && levels !== row.thinkingLevelMap && Object.keys(levels).length) next.thinkingLevelMap = levels;
    if (!reasoning && row.reasoning && row.thinkingLevelMap) next.thinkingLevelMap = {};
    onSave(next);
  };
  return (
    <Modal isOpen title="Pi model settings" onClose={onClose} footer={
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={apply} disabled={!valid}>Save</Button>
      </div>
    }>
      <div className="flex min-w-0 flex-col gap-4 text-sm">
        <code className="break-all text-text-muted" data-i18n-skip>{row.id}</code>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <label className="min-w-0 space-y-1"><span>Context window</span>
            <input type="number" min="1" max={PI_MAX_TOKENS} value={context} onChange={e => setContext(e.target.value)}
              className={inputClass} placeholder="Default" />
          </label>
          <label className="min-w-0 space-y-1"><span>Max output tokens</span>
            <input type="number" min="1" max={PI_MAX_TOKENS} value={output} onChange={e => setOutput(e.target.value)}
              className={inputClass} placeholder="Default" />
          </label>
        </div>
        {valid ? <p className="text-xs text-text-muted">Blank limits keep the saved value or Pi default.</p>
          : <p role="alert" className="text-red-600">Enter a positive whole number for each limit.</p>}
        <label className="inline-flex items-center gap-2"><input type="checkbox" checked={vision} onChange={e => setVision(e.target.checked)} />Image input</label>
        <label className="inline-flex items-center gap-2"><input type="checkbox" checked={reasoning} onChange={e => setReasoning(e.target.checked)} />Reasoning</label>
        {reasoning && (
          <fieldset className="rounded-lg border border-border p-3">
            <legend className="px-1 font-medium">Thinking levels</legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {PI_LEVELS.map(level => <label key={level} className="inline-flex min-h-9 items-center gap-2" data-i18n-skip>
                <input type="checkbox" checked={enabled(level)} onChange={event => setLevels({ ...levels,
                  [level]: event.target.checked ? piLevel(level) : null })} />{level}
              </label>)}
            </div>
          </fieldset>
        )}
      </div>
    </Modal>
  );
}

export default function PiToolCard(client) {
  const settings = useLocalClientSettings({ ...client, endpoint: "/api/cli-tools/pi-settings",
    getCurrentUrl: status => status?.settings?.baseUrl });
  const { status, checking, checkStatus, currentBaseUrl, effectiveBaseUrl, selectedApiKey,
    applying, restoring, message, setMessage, applySettings, resetSettings } = settings;
  const [draft, setDraft] = useState(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [dialog, setDialog] = useState(null);
  const [editing, setEditing] = useState(null);
  const existing = status?.settings?.models || EMPTY;
  const saved = useMemo(() => new Map(existing.map(model => [model.id, model])), [existing]);
  const models = draft ?? existing;
  const selected = useMemo(() => models.map(model => model.id), [models]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return term ? models.filter(model => model.id.toLowerCase().includes(term) || model.name?.toLowerCase().includes(term)) : models;
  }, [models, query]);
  const last = Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1);
  const current = Math.min(page, last);
  const busy = applying || restoring;
  const change = rows => { setMessage(null); setDraft(rows); };
  const remove = id => change(models.filter(row => row.id !== id));
  const add = rows => {
    const next = addPiModels(models, rows, saved);
    if (next) {
      change(next);
      setQuery("");
      setPage(Math.floor(models.length / PAGE_SIZE));
    } else setMessage({ type: "error", text: translate("Select at most 4,096 models.") });
    setDialog(null);
  };
  const apply = async () => {
    const payload = piSettingsPatch(models, saved);
    if (!selectedApiKey && status.hasSavedCredential && currentBaseUrl === effectiveBaseUrl) payload.preserveCredential = true;
    if (await applySettings(payload, "Settings applied successfully!")) setDraft(null);
  };
  const reset = async () => {
    if (await resetSettings("Settings reset successfully!")) { setDraft(null); setQuery(""); setPage(0); }
    setDialog(null);
  };
  const file = status?.configPath || "~/.pi/agent/models.json";
  const canPreview = !busy && effectiveBaseUrl && models.length > 0;
  const changingUrl = status?.hasSavedCredential && currentBaseUrl && currentBaseUrl !== effectiveBaseUrl;
  return (
    <Card padding="xs" className="integration-config-card min-w-0 overflow-hidden">
      {checking ? <p role="status">Fetching...</p> : status?.error ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <span className="break-words text-red-600">{status.error}</span>
          <Button size="sm" variant="outline" onClick={checkStatus}>Retry</Button>
        </div>
      ) : status && (
        <div className="flex min-w-0 flex-col gap-4">
          <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
            <code className="break-all text-xs text-text-muted" data-i18n-skip>{file}</code>
            <span className="text-xs font-medium">{status.hasKitsuneRouter ? translate("Connected") : translate("Not configured")}</span>
          </div>
          <p className="text-sm text-text-muted">Apply updates only the kitsunerouter provider on the router host. Use Manual Config for another device.</p>
          <fieldset className="min-w-0 space-y-2" disabled={busy}>
            <GatewayFields client={client} settings={settings} />
          </fieldset>
          {changingUrl && <p role="alert" className="text-sm text-amber-700 dark:text-amber-300">Reset the saved provider before changing the gateway.</p>}
          <section className="min-w-0 space-y-2" aria-labelledby="pi-models">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="pi-models" className="font-semibold">Models <span className="text-sm text-text-muted">({models.length})</span></h2>
              <Button size="sm" icon="add" variant="secondary" disabled={busy} onClick={() => setDialog("pick")}>Add Model</Button>
            </div>
            {(models.length > PAGE_SIZE || query) && <input type="search" className={inputClass} placeholder="Search models..." aria-label="Search models..."
              value={query} onChange={event => { setPage(0); setQuery(event.target.value); }} />}
            {!models.length ? <p className="py-2 text-sm text-text-muted">No models selected</p> : !filtered.length ? (
              <p role="status" className="py-2 text-sm text-text-muted">No results</p>
            ) : (
              <ul className="divide-y divide-border-subtle rounded-lg border border-border">
                {filtered.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE).map(row => (
                  <li key={row.id} className="flex min-w-0 items-center gap-2 px-3 py-2">
                    <button type="button" className="min-w-0 flex-1 rounded text-left text-sm hover:text-primary" disabled={busy} onClick={() => setEditing(row)}>
                      <span className="block break-all font-medium" data-i18n-skip>{row.id}</span>
                      <span className="flex flex-wrap gap-x-3 text-xs text-text-muted">
                        {row.contextWindow && <span>Context: {row.contextWindow}</span>}
                        {row.maxTokens && <span>Max output: {row.maxTokens}</span>}
                        {row.input?.includes("image") && <span>Images</span>}
                        {row.reasoning && <span>Reasoning</span>}
                      </span>
                    </button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(row)}>Edit</Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => remove(row.id)}>Remove</Button>
                  </li>
                ))}
              </ul>
            )}
            {last > 0 && <div className="flex flex-wrap items-center justify-end gap-2">
              <Button size="sm" variant="ghost" disabled={!current} onClick={() => setPage(current - 1)}>Previous page</Button>
              <span className="text-xs tabular-nums">{current + 1} / {last + 1}</span>
              <Button size="sm" variant="ghost" disabled={current === last} onClick={() => setPage(current + 1)}>Next page</Button>
            </div>}
          </section>
          <SettingsNotice message={message} />
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button size="sm" loading={applying} disabled={!canPreview || !!changingUrl} onClick={apply}>Apply</Button>
            <Button size="sm" variant="outline" disabled={!status.canReset || busy} onClick={() => setDialog("reset")}>Reset</Button>
            <Button size="sm" variant="ghost" disabled={!canPreview} onClick={() => setDialog("manual")}>Manual Config</Button>
          </div>
          {editing && <ModelEditor row={editing} onClose={() => setEditing(null)} onSave={model => {
            change(models.map(row => row.id === model.id ? model : row));
            setEditing(null);
          }} />}
          {dialog === "pick" && <ModelSelectModal isOpen onClose={() => setDialog(null)} onSelect={row => add([row])}
            onDeselect={row => remove(row.value)} onSelectAll={add} addedModelValues={selected}
            activeProviders={client.activeProviders} modelAliases={settings.modelAliases} />}
          {dialog === "manual" && <ManualConfigModal isOpen onClose={() => setDialog(null)} title="Pi — manual configuration"
            configs={[{ filename: file, content: manualPiConfig(effectiveBaseUrl, models) }]} />}
          {dialog === "reset" && <Modal isOpen title="Reset Pi provider?" onClose={() => !busy && setDialog(null)}
            footer={<div className="flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => setDialog(null)}>Cancel</Button>
              <Button loading={restoring} disabled={busy} onClick={reset}>Reset</Button>
            </div>}>
            <p className="text-sm">Remove the kitsunerouter provider and its saved models from this file. Other providers stay unchanged.</p>
            <code className="mt-2 block break-all text-xs" data-i18n-skip>{file}</code>
          </Modal>}
        </div>
      )}
    </Card>
  );
}
