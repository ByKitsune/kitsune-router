"use client";

import { useState } from "react";
import { Button, Card, Input } from "@/shared/components";
import { TOKEN_SAVERS, validComboSaverRules } from "@/shared/utils/comboTokenSavers.js";

const emptyRule = { name: "", comboIds: [], skip: [] };

export default function ComboSaverRules({ initialRules }) {
  const [combos, setCombos] = useState(null);
  const [rules, setRules] = useState(initialRules);
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState(emptyRule);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = async () => {
    if (loading || combos) return;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/combos", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setCombos(data.combos.filter(row => !row.kind || row.kind === "llm"));
    } catch { setError("Could not load combos."); }
    finally { setLoading(false); }
  };

  const select = rule => {
    setEditing(rule?.name ?? null);
    setDraft(rule ?? emptyRule);
    setError("");
    setMessage("");
  };
  const toggle = (key, value, checked) => {
    setDraft(prev => ({ ...prev, [key]: checked ? [...prev[key], value] : prev[key].filter(item => item !== value) }));
    setMessage("");
  };
  const rule = { ...draft, name: draft.name.trim() };
  const duplicate = rules.some(item => item.name !== editing && item.name === rule.name);
  const save = async remove => {
    const next = editing ? rules.flatMap(item => item.name === editing ? (remove ? [] : [rule]) : [item]) : [...rules, rule];
    if (!validComboSaverRules(next)) { setError("Check the rule name, selected combos and exclusions."); return; }
    setSaving(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch("/api/settings", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ comboTokenSaverRules: next, expectedComboTokenSaverRules: rules }),
      });
      if (response.status === 409) { setError("This rule changed. Reload before editing it."); return; }
      if (!response.ok) throw new Error();
      setRules((await response.json()).comboTokenSaverRules);
      select(null);
      setMessage(remove ? "Rule removed" : "Rule saved");
    } catch { setError("Could not save the token saver rule."); }
    finally { setSaving(false); }
  };

  return (
    <Card id="combo-exclusions" className="min-w-0 scroll-mt-6">
      <details onToggle={event => { if (event.currentTarget.open) load(); }}>
        <summary className="cursor-pointer text-lg font-semibold">Combo exclusions</summary>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-text-muted">Skip selected token savers for one or more chat combos. Nested routes also skip them. Other requests keep the global settings.</p>
        {loading && <p className="mt-4 text-sm text-text-muted" role="status">Loading combos…</p>}
        {combos?.length === 0 && <p className="mt-4 text-sm text-text-muted">Create a chat combo before adding a rule.</p>}
        {combos?.length > 0 && (
          <fieldset className="mt-4 flex min-w-0 flex-col gap-4" disabled={saving}>
            <legend className="sr-only">Combo exclusions</legend>
            {rules.length > 0 && <div className="flex flex-wrap gap-2">
              {rules.map(item => <button type="button" key={item.name} onClick={() => select(item)} aria-pressed={editing === item.name}
                className="max-w-full truncate rounded-md border border-border px-3 py-1.5 text-sm hover:text-primary aria-pressed:border-primary aria-pressed:text-primary" data-i18n-skip>{item.name}</button>)}
              {editing && <Button type="button" size="sm" variant="ghost" onClick={() => select(null)}>New rule</Button>}
            </div>}
            <Input label="Rule name" maxLength={64} value={draft.name} onChange={event => { setDraft({ ...draft, name: event.target.value }); setMessage(""); }} />
            <div className="grid min-w-0 gap-4 sm:grid-cols-2">
              <fieldset className="min-w-0">
                <legend className="mb-1 text-sm font-medium">Chat combos</legend>
                <div className="max-h-52 overflow-auto">
                  {combos.map(combo => <label key={combo.id} className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
                    <input type="checkbox" checked={draft.comboIds.includes(combo.id)} onChange={event => toggle("comboIds", combo.id, event.target.checked)} />
                    <span className="min-w-0 break-all font-mono" data-i18n-skip>{combo.name}</span>
                  </label>)}
                </div>
              </fieldset>
              <fieldset className="min-w-0">
                <legend className="mb-1 text-sm font-medium">Skip these savers</legend>
                {Object.entries(TOKEN_SAVERS).map(([key, label]) => <label key={key} className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
                  <input type="checkbox" checked={draft.skip.includes(key)} onChange={event => toggle("skip", key, event.target.checked)} />
                  <span data-i18n-skip>{label}</span>
                </label>)}
              </fieldset>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" onClick={() => save(false)} disabled={saving || duplicate || !validComboSaverRules([rule])}>Save rule</Button>
              {editing && <Button type="button" variant="ghost" onClick={() => save(true)}>Remove rule</Button>}
              {duplicate && <span role="alert" className="text-sm text-error">Choose a different rule name.</span>}
              {message && <span role="status" className="text-sm text-text-muted">{message}</span>}
            </div>
          </fieldset>
        )}
        {error && <div className="mt-3 flex items-center gap-2 text-sm text-error" role="alert">{error}
          {!combos && <Button size="sm" variant="outline" onClick={load}>Retry</Button>}
        </div>}
      </details>
    </Card>
  );
}
