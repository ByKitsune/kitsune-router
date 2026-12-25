"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Button, CapacityBadges, Modal } from "@/shared/components";
import { importCandidates, MODEL_IMPORT_BATCH, MODEL_KIND_LABELS } from "@/shared/utils/providerCustomModels";

function ImportPreview({ connectionId, providerId, apiType, existing, importRevision, onRefresh, onClose }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [price, setPrice] = useState("all");
  const [selection, setSelection] = useState(() => new Set());
  const [saving, setSaving] = useState(false);
  const operation = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    operation.current = controller;
    fetch(`/api/providers/${encodeURIComponent(connectionId)}/models`, { cache: "no-store", signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!Array.isArray(data.models)) throw new Error();
        if (!signal.aborted) setRows(data.models);
      })
      .catch(() => { if (!signal.aborted) setError("Failed to fetch models, please check the API key"); });
    return () => controller.abort();
  }, [connectionId]);

  const candidates = useMemo(() => rows ? importCandidates(rows, existing, providerId, apiType) : [], [rows, existing, providerId, apiType]);
  const query = search.trim().toLowerCase();
  const visible = candidates.filter(({ model, price: entryPrice }) => (price === "all" || price === entryPrice)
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
      {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
      {!rows && !error && <p role="status" className="text-sm text-text-muted">Fetching...</p>}
      {rows && !candidates.length && <p className="text-sm text-text-muted">No new compatible models found.</p>}
      {candidates.length > 0 && (
        <>
          <p className="text-xs leading-5 text-text-muted">Review the provider’s reported capabilities and token limits before importing. Existing models are unchanged.</p>
          <fieldset disabled={saving} className="flex min-w-0 flex-col gap-2">
            <div className="flex flex-wrap gap-2">
              <input type="search" aria-label="Search models..." placeholder="Search models..." value={search}
                onChange={event => { setSearch(event.target.value); setSelection(new Set()); }}
                className="min-h-10 min-w-0 flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm" />
              <select aria-label="Price filter" value={price} onChange={event => { setPrice(event.target.value); setSelection(new Set()); }}
                className="min-h-10 max-w-full rounded-lg border border-border bg-surface px-2 text-sm">
                <option value="all">All prices</option>
                <option value="free">Free only</option>
                <option value="paid">Paid only</option>
                <option value="unknown">Unknown price</option>
              </select>
            </div>
            <label className="flex min-h-9 items-center gap-2 text-xs font-medium">
              <input type="checkbox" checked={allSelected} disabled={!visible.length} className="size-4 accent-primary"
                onChange={() => setSelection(allSelected ? new Set() : new Set(visible.map(entry => entry.key)))} />
              Select visible models <span className="text-text-muted">({visible.length})</span>
            </label>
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
  const [open, setOpen] = useState(false);
  const connectionId = connections.find(connection => connection.isActive !== false)?.id;
  return (
    <>
      <Button size="sm" variant="secondary" icon="download" disabled={!connectionId || !importRevision}
        title={!connectionId ? "Add a connection to enable importing models." : undefined} onClick={() => setOpen(true)}>
        Import from /models
      </Button>
      <Modal size="xl" isOpen={open && !!connectionId} title="Import from /models" onClose={() => setOpen(false)}>
        <ImportPreview key={`${connectionId}:${apiType}:${importRevision}`} connectionId={connectionId}
          providerId={providerId} apiType={apiType} existing={existing} importRevision={importRevision}
          onRefresh={onRefresh} onClose={() => setOpen(false)} />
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
