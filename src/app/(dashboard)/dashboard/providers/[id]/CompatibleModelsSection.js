"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Button, CapacityBadges, Modal } from "@/shared/components";
import { importCandidates, MODEL_IMPORT_BATCH, MODEL_KIND_LABELS } from "@/shared/utils/providerCustomModels";
import { routableAccount } from "@/shared/utils/enabledModels";
import { isConnectionPaused } from "@/shared/utils/quotaCaps";

// A label can help a user filter an unpriced listing, but is never a tariff.
// importCandidates gives a positive price priority over any free label.
function importRow(row) {
  if (!row || typeof row !== "object") return row;
  const tier = typeof row.tier === "string" ? row.tier.toLowerCase() : "";
  const free = row.isFree == null && row.free !== false && row.is_free !== false && tier !== "paid"
    && (row.free === true || row.is_free === true || tier === "free"
      || (row.pricing == null && typeof row.id === "string" && /[:-]free$/i.test(row.id)));
  const input = row.per_request_limits?.prompt_tokens;
  const output = row.top_provider?.max_completion_tokens ?? row.per_request_limits?.completion_tokens;
  if (!free && input == null && output == null) return row;
  return {
    ...row, ...(free && { isFree: true }),
    ...(input != null && row.max_input_tokens == null && row.maxInputTokens == null && { max_input_tokens: input }),
    ...(output != null && row.max_completion_tokens == null && row.max_output_tokens == null && row.maxOutputTokens == null
      && { max_completion_tokens: output }),
  };
}

function ImportPreview({ connectionId, accounts, onChangeAccount, providerId, apiType, existing, importRevision, onRefresh, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [exclude, setExclude] = useState("");
  const [price, setPrice] = useState("all");
  const [kind, setKind] = useState("all");
  const [reload, setReload] = useState(0);
  const [selection, setSelection] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const operation = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    fetch(`/api/providers/${encodeURIComponent(connectionId)}/models`, { cache: "no-store", signal })
      .then(async response => {
        if (!response.ok || response.status === 206 || response.headers.has("content-range")) throw new Error();
        const data = await response.json();
        if (!Array.isArray(data.models) || data.error || data.success === false || (data.provider && data.provider !== providerId)
          || (data.connectionId && data.connectionId !== connectionId)) throw new Error();
        if (!signal.aborted) setRows(data.models.map(importRow));
      })
      .catch(() => { if (!signal.aborted) setError("Failed to fetch models"); });
    return () => controller.abort();
  }, [connectionId, providerId, reload]);

  const candidates = useMemo(() => rows ? importCandidates(rows, existing, providerId, apiType) : [], [rows, existing, providerId, apiType]);
  const kinds = useMemo(() => [...new Set(candidates.map(row => row.model.type))], [candidates]);
  const query = search.trim().toLowerCase();
  const excluded = exclude.trim().toLowerCase();
  const visible = candidates.filter(({ model, price: entryPrice }) => (price === "all" || price === entryPrice)
    && (kind === "all" || kind === model.type) && (!excluded || !model.id.toLowerCase().includes(excluded))
    && (!query || model.id.toLowerCase().includes(query) || model.name.toLowerCase().includes(query)));
  const selected = visible.filter(entry => selection.has(entry.key));
  const allSelected = selected.length > 0 && selected.length === visible.length;
  const save = async () => {
    if (saving || !selected.length) return;
    const { signal } = operation.current;
    setSaving(true);
    setError("");
    let failure;
    try {
      for (let i = 0; i < selected.length; i += MODEL_IMPORT_BATCH) {
        signal.throwIfAborted();
        const models = selected.slice(i, i + MODEL_IMPORT_BATCH).map(entry => entry.model);
        const res = await fetch("/api/models/custom", {
          method: "POST", headers: { "Content-Type": "application/json" }, signal,
          body: JSON.stringify({ providerAlias: providerId, connectionId, importRevision, models }),
        });
        if (!res.ok) {
          failure = res.status === 409 ? "Provider configuration changed. Reload before saving." : "Failed to import models";
          break;
        }
        if (res.status === 206 || res.headers.has("content-range")) throw new Error();
        const receipt = await res.json();
        if (receipt?.success !== true || !Number.isSafeInteger(receipt.added) || receipt.added < 0 || receipt.added > models.length) throw new Error();
      }
    } catch {
      failure = "Failed to import models";
    } finally {
      // A closed dialog or interrupted batch may already have committed rows.
      await onRefresh();
      if (!signal.aborted) {
        setSaving(false);
        if (failure) setError(failure);
        else onClose();
      }
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {accounts.length > 1 && <label className="flex flex-wrap items-center gap-2 text-xs font-medium">
        Import account
        <select value={connectionId} disabled={saving} onChange={event => onChangeAccount(event.target.value)}
          className="min-h-10 max-w-full rounded-lg border border-border bg-surface px-2 text-sm">
          {accounts.map(account => <option key={account.id} value={account.id}>{account.name || account.id}</option>)}
        </select>
      </label>}
      {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-500">
        {error}
        {!rows && <Button size="sm" variant="ghost" onClick={() => { setError(""); setReload(value => value + 1); }}>Retry</Button>}
      </div>}
      {!rows && !error && <p role="status" className="text-sm text-text-muted">Fetching...</p>}
      {rows && !candidates.length && <p className="text-sm text-text-muted">No new compatible models found.</p>}
      {candidates.length > 0 && (
        <>
          <p className="text-xs leading-5 text-text-muted">Review the provider’s reported capabilities and token limits before importing. Existing models are unchanged.</p>
          <fieldset disabled={saving} className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <input type="search" aria-label="Search models..." placeholder="Search models..." value={search}
                onChange={event => setSearch(event.target.value)}
                className="min-h-10 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
              <select aria-label="Price filter" value={price} onChange={event => setPrice(event.target.value)}
                className="min-h-10 max-w-full rounded-lg border border-border bg-surface px-2 text-sm">
                <option value="all">All prices</option>
                <option value="free">Free only</option>
                <option value="paid">Paid only</option>
                <option value="unknown">Unknown price</option>
              </select>
            </div>
            <div className="flex flex-wrap gap-2">
              <input type="search" aria-label="Exclude model IDs containing" placeholder="Exclude model IDs containing" value={exclude}
                onChange={event => setExclude(event.target.value)}
                className="min-h-10 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
              {(kinds.length > 1 || kind !== "all") && <select aria-label="Model type" value={kind} onChange={event => setKind(event.target.value)}
                className="min-h-10 max-w-full rounded-lg border border-border bg-surface px-2 text-sm">
                <option value="all">All types</option>
                {kinds.map(value => <option key={value} value={value}>{MODEL_KIND_LABELS[value]}</option>)}
              </select>}
              {(query || excluded || price !== "all" || kind !== "all") && <Button size="sm" variant="ghost"
                onClick={() => { setSearch(""); setExclude(""); setPrice("all"); setKind("all"); }}>Clear filters</Button>}
            </div>
            <label className="flex min-h-9 items-center gap-2 text-xs font-medium">
              <input type="checkbox" checked={allSelected} disabled={!visible.length} className="size-4 accent-primary"
                onChange={() => setSelection(current => {
                  const next = new Set(current);
                  for (const entry of visible) {
                    if (allSelected) next.delete(entry.key); else next.add(entry.key);
                  }
                  return next;
                })} />
              Select visible models <span className="text-text-muted">({visible.length})</span>
            </label>
            {selection.size > selected.length && <p role="status" className="text-xs text-text-muted">Only visible selections will be imported.</p>}
            <div className="max-h-[38dvh] divide-y divide-border-subtle overflow-y-auto">
              {!visible.length && <p role="status" className="py-3 text-sm text-text-muted">No models found</p>}
              {visible.map(({ key, model, price: entryPrice }) => (
                <label key={key} className="flex min-w-0 cursor-pointer items-center gap-3 py-2">
                  <input type="checkbox" checked={selection.has(key)} className="size-4 shrink-0 accent-primary" aria-label={model.id}
                    onChange={() => setSelection(current => {
                      const next = new Set(current);
                      if (next.has(key)) next.delete(key); else next.add(key);
                      return next;
                    })} />
                  <span className="min-w-0 flex-1">
                    <code className="block break-all text-xs">{model.id}</code>
                    <span className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-text-muted">
                      <span>{MODEL_KIND_LABELS[model.type]}</span>
                      <span>{entryPrice === "free" ? "Free" : entryPrice === "paid" ? "Paid" : "Unknown price"}</span>
                      <CapacityBadges caps={model.caps} size={14} />
                      {model.caps.contextWindow && <span>Context window: {model.caps.contextWindow}</span>}
                      {model.caps.maxInput && <span>Max input: {model.caps.maxInput}</span>}
                      {model.caps.maxOutput && <span>Max output: {model.caps.maxOutput}</span>}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex flex-wrap justify-end gap-2 border-t border-border-subtle pt-3">
            <Button size="sm" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button size="sm" icon="download" disabled={!selected.length} loading={saving} onClick={save}>
              {saving ? "Importing..." : "Import selected"} ({selected.length})
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export default function CompatibleModelsSection({ connections, providerId, apiType, existing, importRevision, onRefresh }) {
  const [source, setSource] = useState(null);
  const accounts = connections.filter(row => row.id && routableAccount(row) && !isConnectionPaused(row));
  const connectionId = accounts.find(row => row.id === source)?.id;
  const close = () => setSource(null);
  return (
    <>
      <Button size="sm" variant="secondary" icon="download" disabled={!accounts.length || !importRevision}
        title={!accounts.length ? "Add a connection to enable importing models." : undefined} onClick={() => setSource(accounts[0].id)}>
        Import from /models
      </Button>
      <Modal size="xl" isOpen={!!connectionId && !!importRevision} title="Import from /models" onClose={close}>
        <ImportPreview key={`${providerId}:${connectionId}:${apiType}:${importRevision}`} connectionId={connectionId}
          accounts={accounts} onChangeAccount={setSource} providerId={providerId} apiType={apiType} existing={existing} importRevision={importRevision}
          onRefresh={onRefresh} onClose={close} />
      </Modal>
    </>
  );
}

CompatibleModelsSection.propTypes = {
  providerId: PropTypes.string.isRequired,
  connections: PropTypes.array.isRequired,
  apiType: PropTypes.string,
  existing: PropTypes.array.isRequired,
  importRevision: PropTypes.string,
  onRefresh: PropTypes.func.isRequired,
};
