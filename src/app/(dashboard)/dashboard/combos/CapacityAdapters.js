"use client";

import { useState } from "react";
import { arrayMove } from "@dnd-kit/sortable";
import { Button, Card, ModelSelectModal, Toggle } from "@/shared/components";
import ComboRouteFacts from "@/shared/components/ComboRouteFacts";
import { adapterEntry, adapterModel, patchAdapter } from "./comboEditor";

const ADAPTERS = [
  { key: "vision", label: "Vision", description: "Images", title: "Add Vision Model" },
  { key: "audioInput", label: "Audio", description: "Audio input", title: "Add Audio Model" },
];
const action = "inline-flex size-9 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-primary focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-30";

function Adapter({ cap, adapter, onSave, activeProviders, modelAliases, catalog, pickerDisabled, busy }) {
  const [draft, setDraft] = useState(null);
  const { enabled, roundRobin, models } = adapterEntry(adapter[cap.key]);
  const allDisabled = models.length > 0 && !models.some(row => row?.enabled !== false && adapterModel(row));
  const patch = change => onSave(patchAdapter(adapter, cap.key, change));
  const move = (index, delta) => patch({ models: arrayMove(models, index, index + delta) });
  // One snapshot/commit per selection session. Rapid picks never issue racing
  // whole-map writes, and dismissed dialogs cannot publish a stale selection.
  const close = () => {
    setDraft(null);
    if (draft !== models && (draft.length !== models.length || draft.some((row, index) => row !== models[index]))) {
      patch({ models: draft });
    }
  };
  const add = ({ value }) => setDraft(rows => {
    const index = rows.findIndex(row => adapterModel(row) === value);
    if (index < 0) return [...rows, value];
    if (rows[index]?.enabled !== false) return rows;
    return rows.map((row, i) => i === index ? { ...row, enabled: true } : row);
  });
  return (
    <Card padding="sm" role="group" aria-label={cap.label}>
      <div className="flex flex-wrap items-center gap-2">
        <Toggle checked={enabled && !allDisabled} onChange={value => patch({ enabled: value })} disabled={busy || allDisabled}
          aria-label={cap.key === "vision" ? "Enable Vision adapter" : "Enable Audio adapter"}
          label={cap.label} description={cap.description} className="flex-1 basis-40" />
        <Toggle checked={roundRobin} onChange={value => patch({ roundRobin: value })} disabled={busy || !enabled || allDisabled}
          size="sm" aria-label={cap.key === "vision" ? "Round-robin Vision adapter" : "Round-robin Audio adapter"} label="Round Robin" />
        <Button icon="add" variant="ghost" size="sm" title={cap.title} onClick={() => setDraft(models)}
          disabled={busy || pickerDisabled}>Add Model</Button>
      </div>
      {allDisabled && <p className="mt-2 text-xs text-text-muted">Add an enabled model to use this pool.</p>}
      {!models.length ? (
        <p className="mt-3 text-xs text-text-muted">{enabled ? "Empty pool. The gateway default applies only if it supports the input." : "No models in pool"}</p>
      ) : (
        <ol className="mt-3 divide-y divide-border-subtle border-t border-border-subtle">
          {models.map((row, index) => {
            const model = adapterModel(row);
            const info = catalog.describe(model);
            return <li key={`${model}-${index}`} className="flex min-w-0 flex-wrap items-center gap-2 py-2 text-xs">
              <span className="tabular-nums text-text-muted">{index + 1}.</span>
              <div className="flex min-w-0 flex-1 basis-44 flex-wrap items-center gap-1.5">
                <code className="break-all">{model}</code>
                {row?.enabled === false && <span className="text-warning">Disabled in pool</span>}
                <ComboRouteFacts model={model} info={info} />
                {info.caps?.[cap.key] === false && <span className="text-warning">Unsupported input</span>}
              </div>
              <div className="ml-auto flex gap-1">
                <button type="button" onClick={() => move(index, -1)} disabled={busy || index === 0} className={action} title="Move up" aria-label="Move up">
                  <span aria-hidden="true" className="material-symbols-outlined text-[16px]">arrow_upward</span>
                </button>
                <button type="button" onClick={() => move(index, 1)} disabled={busy || index === models.length - 1} className={action} title="Move down" aria-label="Move down">
                  <span aria-hidden="true" className="material-symbols-outlined text-[16px]">arrow_downward</span>
                </button>
                <button type="button" onClick={() => patch({ models: models.filter((_, i) => i !== index) })} disabled={busy}
                  className={action} title="Remove model" aria-label="Remove model">
                  <span aria-hidden="true" className="material-symbols-outlined text-[16px]">close</span>
                </button>
              </div>
            </li>;
          })}
        </ol>
      )}
      {draft && <ModelSelectModal isOpen onClose={close} onSelect={add}
        onDeselect={({ value }) => setDraft(rows => rows.filter(row => row?.enabled === false || adapterModel(row) !== value))}
        activeProviders={activeProviders} modelAliases={modelAliases} title={cap.title}
        addedModelValues={draft.filter(row => row?.enabled !== false).map(adapterModel)} capFilter={cap.key} closeOnSelect={false} />}
    </Card>
  );
}

export default function CapacityAdapters(props) {
  return <section className="flex min-w-0 flex-col gap-3">
    <div>
      <h3 className="text-sm font-semibold">Vision Adapter</h3>
      <p className="mt-1 text-xs leading-5 text-text-muted">Use a matching chat model when the route cannot handle the input. Removing the last model turns the pool off.</p>
    </div>
    {ADAPTERS.map(cap => <Adapter key={cap.key} cap={cap} {...props} />)}
  </section>;
}
