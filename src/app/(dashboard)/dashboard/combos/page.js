"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import withRuntimeI18nPage from "@/i18n/withRuntimeI18nPage";
import { translate } from "@/i18n/runtime";
import "../profile/operations.css";
import WorkspaceIntro from "../components/WorkspaceIntro";
import { Button, Card, CardSkeleton, ComboFormModal, ConfirmModal, Input, ModelSelectModal, Select } from "@/shared/components";
import ComboRouteFacts from "@/shared/components/ComboRouteFacts";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";
import { routableAccount } from "@/shared/utils/enabledModels";
import { isConnectionPaused } from "@/shared/utils/quotaCaps";
import CapacityAdapters from "./CapacityAdapters";
import ClientNameCombos from "./ClientNameCombos";
import { patchStrategies, readCombos, readComboSettings, strategyFor } from "./comboEditor";
import { comboRequest, useComboData } from "./useComboData";

const STRATEGIES = [
  { value: "fallback", label: "Fallback — try in order" },
  { value: "round-robin", label: "Round Robin — rotate" },
  { value: "fusion", label: "Fusion — panel + judge" },
];
const fusionNotice = () => translate("Fusion can bill each panel model and the judge. A single eligible model answers directly.");
const CREATE = {};

function strategyOptions(globalStrategy) {
  const label = globalStrategy === "fallback" ? translate("Inherit — Fallback") :
    globalStrategy === "round-robin" ? translate("Inherit — Round Robin") :
      globalStrategy === "fusion" ? translate("Inherit — Fusion") : translate("Inherit global strategy");
  return [{ value: "inherit", label }, ...STRATEGIES];
}

function actionError(error) {
  if (error.code === "COMBO_IN_USE") return translate("This combo is still used by another route, adapter or judge. Remove those references first.");
  if (error.code === "COMBO_SETTINGS_CONFLICT") return translate("This name already has routing settings. Choose another name.");
  if (error.status === 409) return translate("Routing settings changed elsewhere. Review the latest values before saving again.");
  if (error.status === 404) return translate("This combo no longer exists.");
  if (error.status === 400) return translate("Check the combo name and model IDs before saving again.");
  return translate("Could not confirm the save. Check the combo list before trying again.");
}

function ResourceError({ resource, children }) {
  if (!resource.failed) return null;
  return <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-500">
    {children}<Button variant="ghost" size="sm" onClick={resource.reload}>Retry</Button>
  </div>;
}

function CombosPage() {
  const [editor, setEditor] = useState(null);
  const [clientNames, setClientNames] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [checked, setChecked] = useState(new Set());
  const mutation = useRef(null);
  const { copied, copy } = useCopyToClipboard();
  const { records, combos, settings, providers, aliases, disabled, discovery, catalog, refreshCatalog } = useComboData(!!editor || clientNames);
  const current = settings.data;
  const query = search.trim().toLowerCase();
  const visible = useMemo(() => !query ? combos : combos.filter(combo => combo.name.toLowerCase().includes(query) ||
    combo.models.some(model => model.toLowerCase().includes(query))), [combos, query]);
  const selected = visible.filter(combo => checked.has(combo.id));
  const options = strategyOptions(current?.comboStrategy);
  const pickerDisabled = !providers.data || !aliases.data || !disabled.data;
  const picker = { activeProviders: providers.data, modelAliases: aliases.data, pickerDisabled, catalog };

  useEffect(() => () => mutation.current?.abort(), []);

  // Serialize mutations. No success is inferred from a local preview, a stale
  // browser snapshot or a fulfilled fetch with an unsuccessful HTTP status.
  const run = async work => {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(true);
    setMessage("");
    try {
      await work(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      const reason = actionError(error);
      setMessage(reason);
      if (error.status !== 400) {
        settings.reload();
        records.reload();
      }
      return reason;
    } finally {
      mutation.current = null;
      setBusy(false);
    }
  };

  const saveSettings = patch => run(async signal => {
    const result = await comboRequest("/api/settings", signal, "PATCH", patch);
    if (!Object.hasOwn(result, patch.capacityAdapter ? "capacityAdapter" : "comboStrategies")) throw new Error("Missing settings");
    settings.replace(readComboSettings(result));
  });

  const setStrategy = (rows, changes) => {
    if (changes.judgeModel && catalog.describe(changes.judgeModel).status === "inactive") {
      setMessage(translate("Choose an available judge model."));
      return;
    }
    const patch = patchStrategies(current.comboStrategies, rows.map(combo => combo.name), changes);
    const next = { ...current, comboStrategies: patch.comboStrategies };
    if (rows.some(row => catalog.recursive(row.name, row.models, next))) {
      setMessage(translate("A combo cannot refer to itself, including through another combo or judge."));
      return;
    }
    return saveSettings(patch);
  };

  const validate = (name, models) => {
    if (!records.data || !aliases.data || !disabled.data) return translate("Wait for combo and model settings before saving.");
    if (records.data.some(row => row.id !== editor.id && row.name === name)) return translate("Combo name already exists");
    if (name && catalog.recursive(name, models, current || { comboStrategies: {} }, editor.name)) {
      return translate("A combo cannot refer to itself, including through another combo or judge.");
    }
    for (const model of models) {
      if (editor.models?.includes(model)) continue;
      const status = catalog.describe(model).status;
      if (status === "disabled" || status === "inactive") return translate("Remove unavailable models before adding them to a combo.");
    }
  };

  const saveCombo = ({ name, models }) => run(async signal => {
    const edit = editor !== CREATE;
    const renamed = edit && name !== editor.name;
    const url = edit ? `/api/combos/${encodeURIComponent(editor.id)}` : "/api/combos";
    const unchanged = renamed && editor.models.length === models.length && models.every((value, index) => value === editor.models[index]);
    const fields = { ...(!edit || renamed ? { name } : {}), ...(!unchanged ? { models } : {}) };
    const result = await comboRequest(url, signal, edit ? "PUT" : "POST", fields);
    const [saved] = readCombos({ combos: [result] });
    if (renamed) {
      // Parent combos, judges, attempts and adapter entries move atomically.
      records.reload();
      settings.reload();
    } else {
      records.replace(edit ? records.data.map(row => row.id === editor.id ? saved : row) : [...records.data, saved]);
    }
    setEditor(null);
    if (!edit || renamed) setSearch("");
    setChecked(new Set());
  });

  const createClientNames = rows => run(async signal => {
    const added = [];
    for (const row of rows) {
      if (signal.aborted) return;
      try {
        const result = await comboRequest("/api/combos", signal, "POST", row);
        added.push(...readCombos({ combos: [result] }));
      } catch (error) {
        if (signal.aborted) return;
        // Do not replay POSTs or call a partial group a success. Refresh the
        // authoritative list before offering any remaining client names.
        setMessage(`${translate("Created {count} of {total} combos.", { count: added.length, total: rows.length })} ${actionError(error)}`);
        records.reload();
        setClientNames(false);
        setQuery("");
        return;
      }
    }
    records.replace([...records.data, ...added]);
    setQuery("");
    setClientNames(false);
  });

  const deleteRows = rows => run(async signal => {
    setConfirm(null);
    const removed = new Set();
    let reason;
    // Remove selected parents before any selected children they reference.
    // Stop on a failure: no replay of a possibly committed DELETE.
    const pending = new Map(rows.map(row => [row.name, row]));
    const order = [];
    const visit = row => {
      if (!row || !pending.delete(row.name)) return;
      for (const model of row.models) visit(pending.get(model));
      if (current) visit(pending.get(strategyFor(current.comboStrategies, row.name).judgeModel));
      order.push(row);
    };
    rows.forEach(visit);
    for (const row of order.reverse()) {
      if (signal.aborted) return;
      try {
        const data = await comboRequest(`/api/combos/${encodeURIComponent(row.id)}`, signal, "DELETE");
        if (data.success !== true) throw new Error("Unconfirmed deletion");
        removed.add(row.id);
      } catch (error) {
        if (signal.aborted) return;
        reason = actionError(error);
        break;
      }
    }
    settings.reload();
    setChecked(new Set(rows.filter(row => !removed.has(row.id)).map(row => row.id)));
    if (reason) {
      records.reload();
      setMessage(rows.length > 1 ? `${translate("Deleted {count} of {total} combos.", { count: removed.size, total: rows.length })} ${reason}` : reason);
    } else records.replace(records.data.filter(row => !removed.has(row.id)));
  });

  const askDelete = rows => setConfirm({
    title: rows.length > 1 ? translate("Delete selected combos") : translate("Delete Combo"),
    message: rows.length > 1 ? translate("Delete {count} selected combos?", { count: rows.length }) : translate("Delete combo {name}?", { name: rows[0].name }),
    onConfirm: () => deleteRows(rows),
  });
  const bulkStrategy = value => {
    const apply = () => { setConfirm(null); setStrategy(selected, { fallbackStrategy: value }); };
    if (value === "fusion" || (value === "inherit" && current.comboStrategy === "fusion")) {
      setConfirm({ title: translate("Use Fusion for selected combos?"), message: fusionNotice(), onConfirm: apply });
    } else apply();
  };
  const setQuery = value => { setSearch(value); setChecked(new Set()); };
  const edit = editor && editor !== CREATE ? editor : null;
  const stale = edit && records.data && !records.data.some(row => row.id === edit.id && row.updatedAt === edit.updatedAt);
  const activeAccounts = providers.data?.filter(row => routableAccount(row) && !isConnectionPaused(row));

  return (
    <div className="operations-page" onCancelCapture={event => { if (busy) event.preventDefault(); }}>
      <WorkspaceIntro eyebrow="Routing studio" icon="conversion_path" title="Build a route that works for you."
        description="Give a group of models one name. Choose how requests move between them, then add capability adapters for the inputs they need."
        action={<>
          <Button variant="outline" disabled={busy || !records.data || pickerDisabled} onClick={() => setClientNames(true)}>Use client model names</Button>
          <Button icon="add" disabled={busy || !records.data} onClick={() => setEditor(CREATE)}>Create Combo</Button>
        </>}
        metrics={[
          { label: "Model combos", value: records.data ? combos.length : "—", icon: "layers" },
          { label: "Connected accounts", value: activeAccounts?.length ?? "—", icon: "deployed_code" },
          { label: "Routing strategies", value: STRATEGIES.length, icon: "route" },
        ]} />
      <div className="operations-workflow">
        <div className="min-w-0 space-y-5">
          <div className="space-y-1 empty:hidden">
            <ResourceError resource={records}>Could not load combos.</ResourceError>
            <ResourceError resource={settings}>Could not load routing settings.</ResourceError>
            <ResourceError resource={providers}>Could not load providers.</ResourceError>
            <ResourceError resource={aliases}>Could not load model aliases.</ResourceError>
            <ResourceError resource={disabled}>Could not load disabled models.</ResourceError>
            <ResourceError resource={discovery}>Could not load model limits.</ResourceError>
            {message && <p role="alert" className="text-sm text-red-500">{message}</p>}
            {busy && <p role="status" className="text-xs text-text-muted">Saving...</p>}
          </div>
          {records.loading && <CardSkeleton />}
          {records.data && !combos.length && <Card className="py-10 text-center">
            <span aria-hidden="true" className="material-symbols-outlined text-[32px] text-primary">layers</span>
            <p className="mb-1 font-medium text-text-main">No combos yet</p>
            <p className="mb-4 text-sm text-text-muted">Create model combos with fallback support</p>
            <Button icon="add" disabled={busy} onClick={() => setEditor(CREATE)}>Create Combo</Button>
          </Card>}
          {!!combos.length && <>
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Input type="search" icon="search" className="flex-1 basis-56" placeholder="Search combos and models" aria-label="Search combos and models"
                  value={search} onChange={event => setQuery(event.target.value)} />
                {query && <Button variant="ghost" size="sm" onClick={() => setQuery("")}>Clear search</Button>}
                <Button variant="ghost" size="sm" icon="refresh" disabled={busy || discovery.loading} onClick={refreshCatalog}>Refresh models</Button>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-muted">
                <label className="flex min-h-9 items-center gap-2">
                  <input type="checkbox" disabled={busy || !visible.length} checked={!!visible.length && selected.length === visible.length}
                    onChange={event => setChecked(new Set(event.target.checked ? visible.map(row => row.id) : []))} />
                  Select all shown
                </label>
                {query && <span role="status">{translate("{count} of {total} shown", { count: visible.length, total: combos.length })}</span>}
                {!!selected.length && <>
                  <span>{translate("{count} selected", { count: selected.length })}</span>
                  <Select value="" placeholder="Set strategy" aria-label="Set strategy" options={options} disabled={!current || busy}
                    onChange={event => bulkStrategy(event.target.value)} selectClassName="text-xs" />
                  <Button variant="ghost" size="sm" disabled={busy} className="text-red-500" onClick={() => askDelete(selected)}>Delete selected</Button>
                </>}
              </div>
              {discovery.loading && <p role="status" className="text-xs text-text-muted">Loading model limits...</p>}
              {!visible.length && <p className="py-4 text-sm text-text-muted">No matching combos</p>}
            </div>
            <div className="flex flex-col gap-4">
              {visible.map(combo => <ComboCard key={combo.id} combo={combo} {...picker} busy={busy} settings={current} options={options}
                selected={checked.has(combo.id)} onCheck={enabled => setChecked(previous => {
                  const next = new Set(previous);
                  if (enabled) next.add(combo.id); else next.delete(combo.id);
                  return next;
                })}
                onCopy={() => copy(combo.name, `combo-${combo.id}`)} copied={copied === `combo-${combo.id}`}
                onEdit={() => setEditor(combo)} onDelete={() => askDelete([combo])} onSetStrategy={patch => setStrategy([combo], patch)} />)}
            </div>
          </>}
          {current && <CapacityAdapters {...picker} adapter={current.capacityAdapter} busy={busy} onSave={saveSettings} />}
        </div>
        <aside className="operations-aside">
          <details className="operations-reference">
            <summary><span aria-hidden="true" className="material-symbols-outlined text-[18px] text-primary">route</span>Routing strategies</summary>
            <div>{[
              { icon: "route", name: "Fallback", description: "Try your models in order. Continue to the next model when a request fails." },
              { icon: "sync", name: "Round Robin", description: "Rotate requests across the models in a combo to distribute the load." },
              { icon: "merge", name: "Fusion", description: fusionNotice() },
            ].map(strategy => <section key={strategy.name} className="operations-reference-item">
              <span aria-hidden="true" className="material-symbols-outlined">{strategy.icon}</span>
              <div className="min-w-0"><h3 className="text-sm font-semibold">{strategy.name}</h3>
                <p className="mt-1.5 text-xs leading-5 text-text-muted">{strategy.description}</p></div>
            </section>)}</div>
          </details>
        </aside>
      </div>
      <ComboFormModal isOpen={!!editor} combo={edit} onClose={() => { if (!busy) setEditor(null); }} onSave={saveCombo}
        {...picker} savedCombos={combos} validate={validate} stale={stale} />
      <ClientNameCombos isOpen={clientNames && !!records.data && !pickerDisabled} onClose={() => { if (!busy) setClientNames(false); }}
        busy={busy} onCreate={createClientNames} records={records.data} aliases={aliases.data} catalog={catalog} discovery={discovery} />
      <ConfirmModal isOpen={!!confirm} onClose={() => setConfirm(null)} onConfirm={confirm?.onConfirm}
        title={confirm?.title || "Confirm"} message={confirm?.message} variant="danger" />
    </div>
  );
}

function ComboCard({ combo, catalog, settings, options, busy, activeProviders, modelAliases, pickerDisabled,
  selected, onCheck, onCopy, copied, onEdit, onDelete, onSetStrategy }) {
  const nameId = useId();
  const [showJudge, setShowJudge] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const strategy = strategyFor(settings?.comboStrategies || {}, combo.name);
  const override = strategy.fallbackStrategy || "inherit";
  const known = options.some(option => option.value === override);
  const isFusion = (strategy.fallbackStrategy || settings?.comboStrategy) === "fusion";
  const judge = typeof strategy.judgeModel === "string" ? strategy.judgeModel.trim() : "";
  return (
    <Card role="group" aria-labelledby={nameId} padding="sm" className="min-w-0 sm:p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <label className="flex min-w-0 flex-1 basis-40 items-center gap-3">
          <input type="checkbox" checked={selected} onChange={event => onCheck(event.target.checked)} disabled={busy} />
          <code id={nameId} className="min-w-0 break-all text-sm font-semibold">{combo.name}</code>
        </label>
        {settings && <Select aria-label="Routing strategy" className="w-full sm:w-56" options={known ? options :
          [{ value: override, label: translate("Unknown strategy") }, ...options]} value={override}
          disabled={busy} onChange={event => onSetStrategy({ fallbackStrategy: event.target.value })} selectClassName="py-1.5 text-xs" />}
        <div className="grid w-full grid-cols-3 gap-1 sm:flex sm:w-auto">
          <Button variant="ghost" size="sm" icon={copied ? "check" : "content_copy"} title="Copy combo name" onClick={onCopy}>Copy</Button>
          <Button variant="ghost" size="sm" icon="edit" disabled={busy} onClick={onEdit}>Edit</Button>
          <Button variant="ghost" size="sm" icon="delete" className="text-red-500" disabled={busy} onClick={onDelete}>Delete</Button>
        </div>
      </div>
      <div className="mt-1.5"><ComboRouteFacts info={catalog.describe(combo.name)} summary /></div>
      <div className="mt-3 flex min-w-0 flex-wrap items-center gap-1.5">
        {!combo.models.length && <span className="text-xs italic text-text-muted">No models</span>}
        {(expanded ? combo.models : combo.models.slice(0, 3)).map((model, index) => (
          <span key={`${model}-${index}`} className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5 rounded bg-surface-2 px-2 py-1 text-xs text-text-muted">
            <span className="tabular-nums">{index + 1}.</span><code className="min-w-0 break-all">{model}</code>
            <ComboRouteFacts model={model} info={catalog.describe(model)} limits={expanded} />
          </span>
        ))}
        {!!combo.models.length && <button type="button" className="min-h-8 rounded px-1 text-xs font-medium text-primary focus-visible:ring-2 focus-visible:ring-primary"
          aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? "Show less" : translate("View all models ({count})", { count: combo.models.length })}
        </button>}
      </div>
      {isFusion && <div className="mt-3 border-t border-border-subtle pt-3 text-xs text-text-muted">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="font-medium">Judge</span>
          <Button size="sm" variant="outline" icon="gavel" title="Pick the model that fuses panel answers" disabled={pickerDisabled || busy}
            onClick={() => setShowJudge(true)}>{judge ? <code className="break-all">{judge}</code> : "Auto — first eligible model"}</Button>
          {judge && <><Button size="sm" variant="ghost" disabled={busy} onClick={() => onSetStrategy({ judgeModel: "" })}>Reset judge to Auto</Button>
            <ComboRouteFacts model={judge} info={catalog.describe(judge)} /></>}
        </div>
        <p className="mt-2 leading-5">{fusionNotice()}</p>
      </div>}
      {showJudge && isFusion && <ModelSelectModal isOpen title="Select Judge Model" onClose={() => setShowJudge(false)}
        selectedModel={judge} activeProviders={activeProviders} modelAliases={modelAliases}
        onSelect={model => onSetStrategy({ judgeModel: model.value })} />}
    </Card>
  );
}

export default withRuntimeI18nPage(CombosPage);
