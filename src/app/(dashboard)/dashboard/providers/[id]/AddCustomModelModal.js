"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Button, Modal, Toggle } from "@/shared/components";
import { CAPACITY_META, getModelKind, getModelsByProviderId } from "@/shared/constants/models";
import { isOpenAICompatibleProvider } from "@/shared/constants/providerNodeTypes.js";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import {
  canProbeModelKind, modelCapabilityPatch, MODEL_KIND_LABELS, MODEL_LIMIT_FIELDS,
  providerModelKinds, supportsChatAudio, validModelKeyPart,
} from "@/shared/utils/providerCustomModels";

const inputClass = "min-h-10 w-full min-w-0 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-primary/40 disabled:bg-surface-2";
const labelClass = "mb-1.5 block text-xs font-medium text-text-muted";
const emptyCaps = {};

function ModelEditor({ providerId, providerAlias, providerDisplayAlias, apiType, initialModel, fixedType, allowTest = true, probeFor, getCaps, onSave, onClose }) {
  const fieldId = useId();
  const isEditing = !!initialModel;
  const kinds = fixedType ? [fixedType] : providerModelKinds(providerId).filter(kind => kind !== "webSearch" && kind !== "webFetch");
  const initialCaps = initialModel?.caps || emptyCaps;
  const [modelId, setModelId] = useState(initialModel?.id || "");
  const [type, setType] = useState(initialModel?.type || kinds[0]);
  const [caps, setCaps] = useState(initialCaps);
  const [pending, setPending] = useState(null);
  const [result, setResult] = useState(null);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);

  // A saved ID is already native: a namespace matching the provider's own
  // prefix must not be stripped a second time on an unrelated edit.
  const enteredId = modelId.trim();
  let cleanId = enteredId;
  if (!isEditing && enteredId.startsWith(`${providerDisplayAlias}/`)) {
    const bare = enteredId.slice(providerDisplayAlias.length + 1).trim();
    // NIM publishes native nvidia/name IDs as well as bare speech IDs.
    // Strip only an actual routing prefix, never the sole native namespace.
    const nim = providerId === "nvidia" && getModelsByProviderId(providerId);
    const native = nim && (nim.some(row => row.id === enteredId)
      || (bare && !bare.includes("/") && !nim.some(row => row.id === bare)));
    if (!native) cleanId = bare;
  }
  const isChat = type === "llm" || type === "imageToText";
  const canTest = allowTest && canProbeModelKind(type);
  const selectApi = type === "llm" && isOpenAICompatibleProvider(providerId);
  const unsavedApi = selectApi && (initialCaps.upstreamApi ?? null) !== (caps.upstreamApi ?? null);
  const validId = validModelKeyPart(cleanId);
  const probe = canTest && validId && !unsavedApi ? probeFor(cleanId, type) : null;
  const reference = useMemo(() => isChat && validId ? getCapabilitiesForModel(providerId, cleanId) : null, [providerId, cleanId, isChat, validId]);
  const effective = isChat && validId ? getCaps?.(`${providerId}/${cleanId}`) : null;
  const edit = (key, value) => {
    setCaps(previous => ({ ...previous, [key]: value }));
    setResult(null);
  };

  const submit = async (action) => {
    if (request.current || !validId || (action === "test" && !probe)) return;
    if (!isEditing && getModelKind({ providerAlias, id: cleanId, type }) !== type) {
      setResult({ error: "This ID belongs to a different model type. Check the provider catalog." });
      return;
    }
    const patch = modelCapabilityPatch(initialCaps, caps, providerId, cleanId);
    if (patch.error) { setResult(patch); return; }
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setPending(action);
    setResult(null);
    try {
      if (action === "test") {
        const res = await fetch("/api/models/test", {
          method: "POST", headers: { "Content-Type": "application/json" }, signal,
          body: JSON.stringify(probe),
        });
        const data = await res.json();
        if (!signal.aborted) setResult(res.ok && data.ok ? { ok: true } : { error: data.error || "Model not reachable" });
      } else {
        const error = await onSave({ id: cleanId, type: initialModel?.storedType || type, caps: patch.caps });
        if (signal.aborted) return;
        if (error) setResult({ error });
        else onClose();
      }
    } catch {
      if (!signal.aborted) setResult({ error: action === "test" ? "Network error" : "Failed to save" });
    } finally {
      request.current = null;
      if (!signal.aborted) setPending(null);
    }
  };

  return (
    <form onSubmit={event => { event.preventDefault(); void submit("save"); }} className="flex min-w-0 flex-col gap-4">
      <div className="grid min-w-0 gap-3 sm:grid-cols-[10rem_1fr]">
        <div className="min-w-0">
          <label htmlFor={`${fieldId}-kind`} className={labelClass}>Model type</label>
          <select id={`${fieldId}-kind`} className={inputClass} value={type} disabled={!!pending || isEditing || kinds.length === 1}
            onChange={event => { setType(event.target.value); setCaps(emptyCaps); setResult(null); }}>
            {(isEditing ? [type] : kinds).map(kind => <option key={kind} value={kind}>{MODEL_KIND_LABELS[kind] || kind}</option>)}
          </select>
        </div>
        <div className="min-w-0">
          <label htmlFor={`${fieldId}-id`} className={labelClass}>Model ID</label>
          <input id={`${fieldId}-id`} type="text" value={modelId} className={inputClass} autoFocus={!isEditing}
            disabled={isEditing || !!pending} placeholder="model-id" autoComplete="off" spellCheck={false}
            onChange={event => { setModelId(event.target.value); setResult(null); }} />
        </div>
      </div>
      {enteredId && !validId && <p role="alert" className="text-xs text-red-500">Enter a model ID without a pipe or control characters.</p>}
      {validId && <code className="-mt-2 break-all text-xs text-text-muted">{providerDisplayAlias}/{cleanId}</code>}
      {selectApi && (
        <div>
          <label htmlFor={`${fieldId}-upstream-api`} className={labelClass}>Upstream API</label>
          <select id={`${fieldId}-upstream-api`} className={inputClass} disabled={!!pending} value={caps.upstreamApi || ""}
            onChange={event => edit("upstreamApi", event.target.value || null)}>
            <option value="">Provider default</option>
            <option value="chat">Chat Completions</option>
            <option value="responses">Responses API</option>
            <option value="match">Match Chat and Responses clients</option>
          </select>
          {unsavedApi && canTest && <p className="mt-1.5 text-xs text-text-muted">Save the API selection before testing this model.</p>}
        </div>
      )}
      {isChat && (
        <fieldset disabled={!!pending} className="min-w-0 divide-y divide-border-subtle">
          <legend className="mb-1 text-sm font-semibold">Capabilities</legend>
          {Object.entries(CAPACITY_META).map(([key, meta]) => {
            if (key === "audioInput" && !supportsChatAudio(providerId, cleanId, apiType, caps.upstreamApi)) return null;
            const declared = typeof caps[key] === "boolean";
            const typedVision = key === "vision" && type === "imageToText";
            const inherited = typedVision || (caps[key] === null ? reference?.[key] : effective?.[key] ?? reference?.[key]);
            const provenance = effective?.capabilityVerification?.[key]?.kind;
            const fixed = !declared && inherited === true
              && (typedVision || ["catalog-reference", "primary-reference", "primary-field-reference"].includes(provenance));
            return (
              <div key={key} className="flex min-w-0 items-center justify-between gap-2 py-1.5">
                <Toggle size="sm" checked={declared ? caps[key] : inherited === true} disabled={fixed || !!pending}
                  label={key === "audioInput" ? "Audio input" : meta.label} description={meta.desc} onChange={value => edit(key, value)} />
                {declared ? (
                  <Button type="button" size="sm" variant="ghost" onClick={() => edit(key, null)}>Reset</Button>
                ) : <span className="text-xs text-text-muted">{typedVision ? "Model type" : fixed ? "Provider model reference" : "Auto"}</span>}
              </div>
            );
          })}
        </fieldset>
      )}
      {isChat && (
        <fieldset disabled={!!pending} className="min-w-0">
          <legend className="mb-2 text-sm font-semibold">Token limits</legend>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {MODEL_LIMIT_FIELDS.map(({ key, label }) => (
              <div key={key} className="min-w-0">
                <label htmlFor={`${fieldId}-${key}`} className={labelClass}>{label}</label>
                <input id={`${fieldId}-${key}`} type="number" min="1" max={Number.MAX_SAFE_INTEGER} step="1" inputMode="numeric"
                  value={caps[key] ?? ""} onChange={event => edit(key, event.target.value)}
                  placeholder={String((initialCaps[key] != null ? reference?.[key] : effective?.[key]) ?? "Auto")} className={inputClass} />
              </div>
            ))}
          </div>
          <p className="mt-1.5 text-xs leading-5 text-text-muted">Tokens. Leave blank for the provider default; each limit is independent.</p>
        </fieldset>
      )}
      <Toggle checked={caps.unlisted === true} disabled={!!pending} onChange={value => edit("unlisted", value)} size="sm"
        label="Hide from model list" description="Omit from /v1/models but keep routable by exact name" />
      {canTest && <p className="text-xs leading-5 text-text-muted">Tests send a sample request and may use quota. They do not verify capabilities.</p>}
      {result?.ok && <p role="status" className="text-sm text-green-600">Model is reachable</p>}
      {result?.error && <p role="alert" className="break-words text-sm text-red-500">{result.error}</p>}
      <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
        {canTest && <Button type="button" size="sm" variant="secondary" icon="science" loading={pending === "test"}
          onClick={() => submit("test")} disabled={!!pending || !probe}>{pending === "test" ? "Testing..." : "Test"}</Button>}
        <Button type="button" onClick={onClose} variant="ghost" size="sm" className="ml-auto">Cancel</Button>
        <Button type="submit" size="sm" disabled={!validId || !!pending} loading={pending === "save"}>
          {pending === "save" ? "Saving..." : isEditing ? "Save Capabilities" : "Add Model"}
        </Button>
      </div>
    </form>
  );
}

export default function AddCustomModelModal({ isOpen, onClose, initialModel, ...props }) {
  return (
    <Modal isOpen={isOpen} size="xl" onClose={onClose} title={initialModel ? "Configure Model Capabilities" : "Add Custom Model"}>
      <ModelEditor key={JSON.stringify([props.providerId, initialModel?.id, initialModel?.type, props.fixedType])}
        {...props} initialModel={initialModel} onClose={onClose} />
    </Modal>
  );
}

AddCustomModelModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  providerId: PropTypes.string.isRequired,
  providerAlias: PropTypes.string.isRequired,
  providerDisplayAlias: PropTypes.string.isRequired,
  apiType: PropTypes.string,
  initialModel: PropTypes.object,
  fixedType: PropTypes.string,
  allowTest: PropTypes.bool,
  probeFor: PropTypes.func.isRequired,
  getCaps: PropTypes.func,
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
