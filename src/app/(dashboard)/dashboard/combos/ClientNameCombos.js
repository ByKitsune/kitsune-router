"use client";

import { useMemo, useState } from "react";
import { Button, Input, Modal, Select } from "@/shared/components";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";
import { translate } from "@/i18n/runtime";
import { clientComboGroups } from "./comboEditor";
import { sameCombo } from "./comboOrder";
import { SelectAllRows, useRowSelection } from "./OrderControls";

function ClientNames({ records, aliases, settings, discovery, catalog, busy, onCreate, onClose }) {
  const [provider, setProvider] = useState("");
  const [search, setSearch] = useState("");
  const groups = useMemo(() => clientComboGroups(records, aliases, settings, discovery.data || [], catalog),
    [records, aliases, settings, discovery.data, catalog]);
  const options = useMemo(() => Array.from(groups.keys(), value => ({ value, label: AI_PROVIDERS[canonicalizeProviderId(value)]?.name || value }))
    .sort((a, b) => a.label.localeCompare(b.label)), [groups]);
  const candidates = groups.get(provider);
  const query = search.trim().toLowerCase();
  const visible = useMemo(() => Array.from(candidates?.values() || []).filter(row =>
    !query || row.name.toLowerCase().includes(query) || row.models[0].toLowerCase().includes(query)), [candidates, query]);
  const selection = useRowSelection(visible, sameCombo);
  const choose = value => {
    setProvider(value);
    setSearch("");
    selection.clear();
  };
  if (discovery.loading) return <p role="status">Loading model limits...</p>;
  if (discovery.failed) return <p role="alert" className="text-sm text-red-500">Could not load model limits. <Button onClick={discovery.reload}>Retry</Button></p>;
  return <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3 text-sm">
    <p className="text-xs leading-5 text-text-muted">Create one combo for each model ID your client sends without a provider prefix. Existing names and aliases are skipped.</p>
    {options.length ? <>
      <div className="flex flex-wrap gap-2 empty:hidden">
        {options.map(({ value }) => {
          const id = canonicalizeProviderId(value);
          if (id !== "cursor" && id !== "claude") return null;
          return <Button key={value} type="button" size="sm" variant="outline" aria-pressed={value === provider} onClick={() => choose(value)}>
            {id === "cursor" ? "Cursor presets" : "Claude Code presets"}
          </Button>;
        })}
      </div>
      <Select label="Provider" options={options} value={provider} onChange={event => choose(event.target.value)} />
    </> : <p>No unused model IDs</p>}
    {candidates && <>
      <Input type="search" aria-label="Filter client names" placeholder="Filter client names" value={search}
        onChange={event => { setSearch(event.target.value); selection.clear(); }} />
      <SelectAllRows selection={selection} count={visible.length}>Select all shown</SelectAllRows>
      <div className="max-h-[40dvh] divide-y divide-border-subtle overflow-y-auto overscroll-contain">
        {!visible.length && <p className="text-xs text-text-muted">No matching models</p>}
        {visible.map(row => {
          const target = row.models[0];
          const context = catalog.describe(target).caps?.contextWindow;
          return <label key={row.name} className="flex min-h-10 items-center gap-2 py-1.5">
            <input type="checkbox" checked={selection.selected.has(row.id)} onChange={event => selection.toggle(row, event)} />
            <span className="min-w-0 break-all text-xs"><code>{row.name}</code> → <code className="text-text-muted">{target}</code>
              {Number.isSafeInteger(context) && context > 0 && <span className="mt-1 block text-text-muted">Context window <span className="tabular-nums">{context.toLocaleString()}</span></span>}
            </span>
          </label>;
        })}
      </div>
    </>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button disabled={!selection.selected.size} loading={busy} onClick={() => onCreate(Array.from(selection.selected.values(), ({ name, models }) => ({ name, models })))}>
        {translate("Create selected ({count})", { count: selection.selected.size })}
      </Button>
    </div>
  </fieldset>;
}

export default function ClientNameCombos({ isOpen, ...props }) {
  return <Modal isOpen={isOpen} title="Use client model names" onClose={props.onClose} size="lg">
    <ClientNames {...props} />
  </Modal>;
}
