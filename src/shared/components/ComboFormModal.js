"use client";

import { useEffect, useId, useRef, useState } from "react";
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { restrictToVerticalAxis, restrictToParentElement } from "@dnd-kit/modifiers";
import { translate } from "@/i18n/runtime";
import { validComboName } from "@/app/api/combos/modelIds.js";
import Modal from "./Modal";
import Input from "./Input";
import Button from "./Button";
import Select from "./Select";
import ModelSelectModal from "./ModelSelectModal";
import ComboRouteFacts from "./ComboRouteFacts";

const dragModifiers = [restrictToVerticalAxis, restrictToParentElement];
const iconButton = "inline-flex size-8 shrink-0 items-center justify-center rounded text-text-muted hover:bg-surface-2 hover:text-primary focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-30 sm:size-7";

function ModelItem({ id, index, model, kind, info, isLast, onEdit, onMove, onRemove }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useSortable({ id });
  const [draft, setDraft] = useState(null);
  const trigger = useRef(null);
  const finish = (commit, restoreFocus) => {
    if (commit && draft?.trim() && draft.trim() !== model) onEdit(draft.trim());
    setDraft(null);
    if (restoreFocus) requestAnimationFrame(() => trigger.current?.focus());
  };
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), zIndex: isDragging ? 1 : undefined }}
      className={`min-w-0 rounded-lg bg-surface-2 px-1.5 py-1 ${isDragging ? "opacity-60 ring-1 ring-primary" : ""}`}>
      <div className="flex min-w-0 items-center gap-0.5">
        <button {...attributes} {...listeners} type="button" className={`${iconButton} cursor-grab touch-none active:cursor-grabbing`}
          title="Drag to reorder" aria-label="Drag to reorder">
          <span className="material-symbols-outlined text-[17px]" aria-hidden="true">drag_indicator</span>
        </button>
        <span className="w-4 shrink-0 text-center text-[11px] text-text-muted">{index + 1}</span>
        {draft !== null ? (
          <input autoFocus value={draft} aria-label="Model ID" onChange={event => setDraft(event.target.value)}
            onBlur={() => finish(true, false)} onKeyDown={event => {
              if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
              event.preventDefault();
              event.stopPropagation();
              finish(event.key === "Enter", true);
            }}
            className="min-h-8 min-w-0 flex-1 rounded border border-primary bg-surface px-1.5 font-mono text-xs text-text-main outline-none" />
        ) : (
          <button ref={trigger} type="button" title="Click to edit" onClick={() => setDraft(model)}
            className="min-h-8 min-w-0 flex-1 cursor-text rounded px-1.5 text-left text-xs text-text-main hover:bg-surface focus-visible:ring-2 focus-visible:ring-primary">
            {model ? <code className="break-all">{model}</code> : "Edit model ID"}
          </button>
        )}
        <button type="button" onClick={() => onMove(-1)} disabled={!index} className={iconButton} title="Move up" aria-label="Move up">
          <span aria-hidden="true" className="material-symbols-outlined text-[16px]">arrow_upward</span>
        </button>
        <button type="button" onClick={() => onMove(1)} disabled={isLast} className={iconButton} title="Move down" aria-label="Move down">
          <span aria-hidden="true" className="material-symbols-outlined text-[16px]">arrow_downward</span>
        </button>
        <button type="button" onClick={onRemove} className={iconButton} title="Remove" aria-label="Remove">
          <span aria-hidden="true" className="material-symbols-outlined text-[16px]">close</span>
        </button>
      </div>
      <div className="px-2 empty:hidden sm:pl-14"><ComboRouteFacts model={model} info={info} kind={kind} /></div>
    </div>
  );
}

function ComboDraft({ combo, onClose, onSave, activeProviders, kindFilter, forcePrefix = "", modelAliases,
  savedCombos, catalog, validate, pickerDisabled, stale }) {
  const initialName = combo?.name || "";
  const [name, setName] = useState(initialName.startsWith(forcePrefix) ? initialName.slice(forcePrefix.length) : initialName);
  // An item's identity follows it across edits and moves, including duplicate
  // legacy IDs. No row can inherit another row's input draft on reorder.
  const [items, setItems] = useState(() => (combo?.models || []).map((model, index) => ({ id: index + 1, model })));
  const nextId = useRef(items.length + 1);
  const [showPicker, setShowPicker] = useState(false);
  const pickerTrigger = useRef(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [aliases, setAliases] = useState(null);
  const [reload, setReload] = useState(0);
  const nameId = useId();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Standalone callers (Cowork) do not own an alias snapshot. The dashboard
  // passes its current one, so reopening the editor makes no duplicate read.
  useEffect(() => {
    if (modelAliases !== undefined || !showPicker) return;
    const controller = new AbortController();
    fetch("/api/models/alias", { signal: controller.signal, cache: "no-store" })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (!controller.signal.aborted) setAliases(data?.aliases || false);
      }).catch(() => { if (!controller.signal.aborted) setAliases(false); });
    return () => controller.abort();
  }, [modelAliases, showPicker, reload]);

  const models = items.map(item => item.model);
  const fullName = forcePrefix + name;
  const nameError = name && fullName !== initialName && !validComboName(fullName)
    ? translate("Use letters, numbers, -, _ or . and choose a non-reserved name.") : "";
  const issue = stale ? translate("This combo changed. Close and reopen the editor.") :
    models.includes("") ? translate("Edit or remove invalid model IDs.") : validate?.(fullName, models);
  const choices = savedCombos?.filter(other => other.id !== combo?.id && other.name !== fullName &&
    other.models.length && !models.includes(other.name) && !catalog.describe(other.name).status)
    .map(other => ({ value: other.name, label: other.name }));
  const nativeName = !combo && !forcePrefix && !name && models.length === 1 && models[0].includes("/")
    ? models[0].slice(models[0].indexOf("/") + 1) : "";
  const add = model => {
    const item = { id: nextId.current++, model };
    setItems(previous => previous.some(row => row.model === model) ? previous : [...previous, item]);
  };
  const save = async () => {
    if (!name.trim() || nameError || issue || saving) return;
    setSaving(true);
    setError("");
    try {
      const message = await onSave({ name: fullName, models });
      if (typeof message === "string") setError(message);
    } catch {
      setError(translate("Could not confirm the save. Check the combo list before trying again."));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <fieldset disabled={saving} className="flex min-w-0 flex-col gap-4">
        <div>
          {forcePrefix ? (
            <>
              <label htmlFor={nameId} className="mb-1 block text-sm font-medium">Combo Name</label>
              <div className="flex items-stretch">
                <span className="inline-flex items-center rounded-l border border-r-0 border-border bg-surface-2 px-2 font-mono text-sm text-text-muted">{forcePrefix}</span>
                <input id={nameId} value={name} onChange={event => {
                  const value = event.target.value;
                  setName(value.startsWith(forcePrefix) ? value.slice(forcePrefix.length) : value);
                }} placeholder="my-combo" className="min-h-10 min-w-0 flex-1 rounded-r border border-border bg-surface px-2 text-sm outline-none focus:border-primary" />
              </div>
              {nameError && <p role="alert" className="mt-1 text-xs text-red-500">{nameError}</p>}
            </>
          ) : (
            <Input label="Combo Name" value={name} onChange={event => setName(event.target.value)} placeholder="my-combo" error={nameError} />
          )}
          {!nameError && <p className="mt-1 text-[11px] text-text-muted">Only letters, numbers, -, _ and . allowed</p>}
          {validComboName(nativeName) && <button type="button" className="mt-1 min-h-8 text-xs text-primary" onClick={() => setName(nativeName)}>
            Use model ID: <code className="break-all">{nativeName}</code>
          </button>}
        </div>
        <div>
          <h3 className="mb-1.5 text-sm font-medium">Models</h3>
          {!items.length ? (
            <div className="rounded-lg border border-dashed border-border py-4 text-center text-xs text-text-muted">No models added yet</div>
          ) : (
            <DndContext sensors={sensors} collisionDetection={closestCenter} modifiers={dragModifiers} onDragEnd={({ active, over }) => {
              if (over && active.id !== over.id) setItems(previous => arrayMove(previous,
                previous.findIndex(item => item.id === active.id), previous.findIndex(item => item.id === over.id)));
            }}>
              <SortableContext items={items} strategy={verticalListSortingStrategy}>
                <div className="flex max-h-[45dvh] min-w-0 flex-col gap-1 overflow-y-auto overscroll-contain sm:max-h-[350px]">
                  {items.map(({ id, model }, index) => (
                    <ModelItem key={id} id={id} index={index} model={model} kind={kindFilter || "llm"} info={catalog?.describe(model)}
                      isLast={index === items.length - 1}
                      onEdit={value => setItems(previous => previous.map(row => row.id === id ? { id, model: value } : row))}
                      onMove={delta => setItems(previous => arrayMove(previous, index, index + delta))}
                      onRemove={() => setItems(previous => previous.filter(item => item.id !== id))} />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          )}
          <div className="mt-2 flex min-w-0 flex-col gap-2 sm:flex-row">
            <Button ref={pickerTrigger} type="button" variant="outline" icon="add" size="sm" className="flex-1" disabled={pickerDisabled}
              onClick={() => setShowPicker(true)}>Add Model</Button>
            {!!choices?.length && <Select className="flex-1" options={choices} value="" aria-label="Add saved combo"
              placeholder="Add saved combo" onChange={event => add(event.target.value)} />}
          </div>
          {pickerDisabled && <p role="status" className="mt-2 text-xs text-text-muted">Provider list unavailable</p>}
        </div>
        {(issue || error) && <p role="alert" className="text-xs text-red-500">{issue || error}</p>}
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button onClick={onClose} variant="ghost" fullWidth size="sm">Cancel</Button>
          <Button onClick={save} fullWidth size="sm" disabled={!name.trim() || !!nameError || !!issue} loading={saving}>
            {saving ? "Saving..." : combo ? "Save" : "Create"}
          </Button>
        </div>
      </fieldset>
      {showPicker && modelAliases === undefined && aliases === null && <p role="status" className="text-xs text-text-muted">Fetching...</p>}
      {showPicker && aliases === false && <div role="alert" className="flex items-center gap-2 text-xs text-red-500">
        Could not load model aliases.
        <Button size="sm" variant="ghost" onClick={() => { setAliases(null); setReload(value => value + 1); }}>Retry</Button>
      </div>}
      {showPicker && (modelAliases || aliases) && (
        <ModelSelectModal isOpen onClose={() => {
          setShowPicker(false);
          setAliases(null);
          requestAnimationFrame(() => pickerTrigger.current?.focus());
        }}
          onSelect={model => add(model.value)} onDeselect={model => setItems(previous => previous.filter(row => row.model !== model.value))}
          activeProviders={activeProviders} modelAliases={modelAliases || aliases} title="Add Model to Combo"
          kindFilter={kindFilter || (savedCombos ? "llm" : null)} addedModelValues={models} closeOnSelect={false} />
      )}
    </>
  );
}

// Keep the native dialog mounted for focus restoration. Only the draft belongs
// to the current record/open session; a catalog refresh must not reset input.
export default function ComboFormModal({ isOpen, title, ...props }) {
  const close = event => {
    // React propagates a nested picker's native dialog close to its parents.
    if (event?.type === "close" && event.target !== event.currentTarget) return;
    props.onClose();
  };
  return (
    <Modal isOpen={isOpen} onClose={close} size="lg" title={title || (props.combo ? "Edit Combo" : "Create Combo")}>
      <ComboDraft key={props.combo?.id ?? "create"} {...props} />
    </Modal>
  );
}
