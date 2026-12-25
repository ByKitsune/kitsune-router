"use client";

import { useMemo, useState } from "react";
import { Button, Modal, Select } from "@/shared/components";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { validComboName } from "@/app/api/combos/modelIds.js";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";
import { translate } from "@/i18n/runtime";

// A client may send a bare model name. Offer only observed qualified routes;
// do not fabricate shorthand aliases or shadow an existing combo or alias.
function candidateGroups(records, aliases, rows, catalog) {
  const reserved = new Set([...records.map(row => row.name), ...Object.keys(aliases)]);
  const groups = new Map();
  for (const { id, owned_by: provider } of rows) {
    if (!provider || provider === "combo" || !id.startsWith(`${provider}/`)) continue;
    const name = id.slice(provider.length + 1);
    if (!validComboName(name) || reserved.has(name) || catalog.describe(id).status) continue;
    if (!groups.has(provider)) groups.set(provider, []);
    groups.get(provider).push({ name, models: [id] });
  }
  return groups;
}

function ClientNames({ records, aliases, discovery, catalog, busy, onCreate, onClose }) {
  const [provider, setProvider] = useState("");
  const [selected, setSelected] = useState(new Set());
  const groups = useMemo(() => candidateGroups(records, aliases, discovery.data || [], catalog), [records, aliases, discovery.data, catalog]);
  const options = Array.from(groups.keys(), value => ({ value, label: AI_PROVIDERS[canonicalizeProviderId(value)]?.name || value }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const candidates = groups.get(provider) || [];
  const chosen = candidates.filter(row => selected.has(row.name));
  if (discovery.loading) return <p role="status">Loading model limits...</p>;
  if (discovery.failed) return <p role="alert" className="text-sm text-red-500">Could not load model limits. <Button onClick={discovery.reload}>Retry</Button></p>;
  return <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3 text-sm">
    <p className="text-xs leading-5 text-text-muted">Create one combo for each model ID your client sends without a provider prefix. Existing names and aliases are skipped.</p>
    {options.length ? <Select label="Provider" options={options} value={provider} onChange={event => {
      setProvider(event.target.value);
      setSelected(new Set());
    }} /> : <p>No unused model IDs</p>}
    {!!candidates.length && <>
      <label className="flex min-h-8 items-center gap-2">
        <input type="checkbox" checked={chosen.length === candidates.length}
          onChange={event => setSelected(new Set(event.target.checked ? candidates.map(row => row.name) : []))} />Select all shown
      </label>
      <div className="max-h-[40dvh] divide-y divide-border-subtle overflow-y-auto overscroll-contain">
        {candidates.map(({ name, models }) => <label key={name} className="flex min-h-10 items-center gap-2 py-1.5">
          <input type="checkbox" checked={selected.has(name)} onChange={event => {
            const next = new Set(selected);
            if (event.target.checked) next.add(name); else next.delete(name);
            setSelected(next);
          }} />
          <span className="min-w-0 break-all text-xs"><code>{name}</code> → <code className="text-text-muted">{models[0]}</code></span>
        </label>)}
      </div>
    </>}
    <div className="flex flex-wrap justify-end gap-2">
      <Button variant="ghost" onClick={onClose}>Cancel</Button>
      <Button disabled={!chosen.length} loading={busy} onClick={() => onCreate(chosen)}>
        {translate("Create selected ({count})", { count: chosen.length })}
      </Button>
    </div>
  </fieldset>;
}

export default function ClientNameCombos({ isOpen, ...props }) {
  return <Modal isOpen={isOpen} title="Use client model names" onClose={props.onClose} size="lg">
    <ClientNames {...props} />
  </Modal>;
}
