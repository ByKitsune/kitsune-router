"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import PropTypes from "prop-types";
import { Card, Button } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { canProbeModelKind, MODEL_KIND_LABELS } from "@/shared/utils/providerCustomModels";
import AddCustomModelModal from "../[id]/AddCustomModelModal";
import ModelRow from "../[id]/ModelRow";

export default function ModelsCard({ providerId, kindFilter: kind, catalog }) {
  const { copied, copy } = useCopyToClipboard();
  const { providerAlias, displayAlias, rows } = catalog;
  const [error, setError] = useState("");
  const [results, setResults] = useState({});
  const [editing, setEditing] = useState(null);
  const probes = useRef(new Map());
  useEffect(() => {
    const active = probes.current;
    return () => { for (const probe of active.values()) probe.abort(); };
  }, []);

  const mutate = useCallback(async (model, remove = false) => {
    const fields = {
      providerAlias: model.storageAlias || providerAlias, id: model.id,
      type: model.storedType || model.type, importRevision: catalog.importRevision,
    };
    const params = new URLSearchParams(fields);
    if (!catalog.importRevision) params.delete("importRevision");
    try {
      const res = remove ? await fetch(`/api/models/custom?${params}`, { method: "DELETE" })
        : await fetch("/api/models/custom", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...fields, caps: model.caps }),
        });
      if (!res.ok) return res.status === 409 ? "Provider configuration changed. Reload before saving." : "Failed to save";
      window.dispatchEvent(new Event("customModelChanged"));
      return null;
    } catch {
      return "Network error";
    }
  }, [catalog, providerAlias]);

  const remove = async model => {
    const failure = await mutate(model, true);
    if (failure) setError(failure);
  };

  const test = useCallback(async id => {
    if (probes.current.has(id)) return;
    const probe = new AbortController();
    probes.current.set(id, probe);
    setResults(previous => ({ ...previous, [id]: { pending: true } }));
    try {
      const res = await fetch("/api/models/test", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: probe.signal,
        body: JSON.stringify({ model: `${providerAlias}/${id}`, kind }),
      });
      const data = await res.json();
      if (probe.signal.aborted) return;
      const ok = res.ok && data.ok;
      setResults(previous => ({ ...previous, [id]: { status: ok ? "ok" : "error" } }));
      setError(ok ? "" : data.error || "Model not reachable");
    } catch {
      if (probe.signal.aborted) return;
      setResults(previous => ({ ...previous, [id]: { status: "error" } }));
      setError("Network error");
    } finally {
      probes.current.delete(id);
    }
  }, [kind, providerAlias]);

  return (
    <Card className="provider-detail-section">
      <div className="provider-detail-toolbar mb-4">
        <h2 className="text-lg font-semibold">Models — {MODEL_KIND_LABELS[kind]}</h2>
        <Button icon="add" size="sm" onClick={() => setEditing({})}>Add Model</Button>
      </div>
      {error && <p role="alert" className="mb-3 break-words text-sm text-red-500">{error}</p>}
      <div className="provider-model-grid">
        {rows.map(model => (
          <ModelRow key={model.id} model={model} fullModel={`${displayAlias}/${model.id}`} copied={copied} onCopy={copy}
            testStatus={results[model.id]?.status} isTesting={results[model.id]?.pending}
            onTest={canProbeModelKind(kind) ? test : undefined}
            onEditCaps={model.source === "custom" ? () => setEditing(model) : undefined}
            onDeleteAlias={model.source === "custom" ? remove : undefined} />
        ))}
      </div>
      <AddCustomModelModal isOpen={!!editing} initialModel={editing?.id ? editing : null} fixedType={kind}
        providerId={providerId} providerAlias={providerAlias} providerDisplayAlias={displayAlias}
        probeFor={id => catalog.selectable(id) ? { model: `${providerAlias}/${id}`, kind } : null}
        onClose={() => setEditing(null)} onSave={model => {
          if (!catalog.selectable(model.id)) return "This model is disabled or retired.";
          if (!editing.id && rows.some(row => row.id === model.id)) return "Model already exists for this provider.";
          return mutate({ ...model, storageAlias: editing.storageAlias });
        }} />
    </Card>
  );
}

ModelsCard.propTypes = {
  providerId: PropTypes.string.isRequired,
  kindFilter: PropTypes.string.isRequired,
  catalog: PropTypes.object.isRequired,
};
