"use client";

import { useId, useState } from "react";
import { Button, Input, Select, Toggle } from "@/shared/components";
import { validAttemptBudgets } from "open-sse/services/attemptBudget.js";

const providerKey = "providerAttemptBudget";
const comboKey = "comboAttemptBudget";

export default function AttemptBudgetEditor({ settings, setSettings, disabled }) {
  const [scope, setScope] = useState(providerKey);
  const [target, setTarget] = useState("");
  const [choices, setChoices] = useState({});
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const list = useId();
  const name = target.trim();
  const rules = settings[scope] ?? {};
  const suggestions = [...new Set([...Object.keys(rules), ...(choices[scope] ?? [])])].sort();
  const saved = Object.hasOwn(rules, name);
  const policy = {
    ...(draft.maxAttempts ? { maxAttempts: Number(draft.maxAttempts) } : {}),
    ...(draft.maxWindowMs ? { maxWindowMs: Number(draft.maxWindowMs) } : {}),
    ...(draft.retry === false || typeof draft.retry === "object" ? { retry: draft.retry } : {}),
  };
  const valid = validAttemptBudgets({ [name]: policy });

  // Load suggestions only when the operator opens the editor. Manually
  // entering an ID also works for providers without a saved connection.
  const suggest = async key => {
    if (choices[key]) return;
    try {
      const providers = key === providerKey;
      const response = await fetch(providers ? "/api/providers" : "/api/combos");
      if (!response.ok) return;
      const data = await response.json();
      const ids = providers ? data.connections.map(row => row.provider) : data.combos.map(row => row.name);
      setChoices(prev => ({ ...prev, [key]: ids }));
    } catch { /* Optional suggestions. */ }
  };

  const select = value => {
    setTarget(value);
    setDraft(Object.hasOwn(rules, value.trim()) ? rules[value.trim()] : {});
    setMessage("");
  };

  const save = async remove => {
    if (busy || (!remove && !valid)) return;
    setBusy(true);
    setMessage("");
    try {
      const latest = await fetch("/api/settings", { cache: "no-store" });
      if (!latest.ok) throw new Error();
      const next = { ...(await latest.json())[scope] };
      if (JSON.stringify(next[name]) !== JSON.stringify(rules[name])) {
        setMessage("This rule changed. Reload before editing it.");
        return;
      }
      if (remove) delete next[name];
      else next[name] = policy;
      const response = await fetch("/api/settings", {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [scope]: next }),
      });
      if (!response.ok) throw new Error();
      setSettings(prev => ({ ...prev, [scope]: next }));
      if (remove) setDraft({});
      setMessage(remove ? "Limit removed" : "Limit saved");
    } catch {
      setMessage("Could not save the attempt limit.");
    } finally { setBusy(false); }
  };

  return (
    <details className="min-w-0 rounded-xl border border-border p-4" onToggle={e => { if (e.currentTarget.open) suggest(scope); }}>
      <summary className="cursor-pointer text-sm font-semibold">Chat attempt limits</summary>
      <div className="mt-3 flex flex-col gap-3">
        <p className="text-xs text-text-muted">Limits apply to each model in a request. A tighter combo limit also applies to nested members. Active responses keep streaming.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="Apply limit to" disabled={busy || disabled} value={scope}
            options={[{ value: providerKey, label: "Provider" }, { value: comboKey, label: "Combo" }]}
            onChange={e => { setScope(e.target.value); select(""); suggest(e.target.value); }} />
          <Input label={scope === providerKey ? "Provider ID" : "Combo name"} list={list}
            value={target} onChange={e => select(e.target.value)} disabled={busy || disabled} />
          <datalist id={list}>{suggestions.map(id => <option key={id} value={id} />)}</datalist>
        </div>
        {Object.keys(rules).length > 0 && (
          <div className="flex flex-wrap gap-2">
            {Object.keys(rules).map(id => <button key={id} type="button" disabled={busy} onClick={() => select(id)}
              className="max-w-full truncate rounded-md border border-border px-2 py-1 text-xs hover:text-primary">{id}</button>)}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Input type="number" min={1} step={1} label="Maximum accounts per model" placeholder="Unlimited"
            value={draft.maxAttempts ?? ""} disabled={busy} onChange={e => setDraft({ ...draft, maxAttempts: e.target.value })} />
          <Input type="number" min={1} step={1} label="Attempt window (ms)" placeholder="Unlimited"
            value={draft.maxWindowMs ?? ""} disabled={busy} onChange={e => setDraft({ ...draft, maxWindowMs: e.target.value })} />
        </div>
        <Toggle label="Skip transient retries on the same account" checked={draft.retry === false} disabled={busy}
          onChange={checked => setDraft({ ...draft, retry: checked ? false : rules[name]?.retry || undefined })} />
        {typeof draft.retry === "object" && <p className="text-xs text-text-muted">Skipped HTTP statuses <span>{Object.keys(draft.retry).join(", ")}</span></p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={disabled || busy || !valid} onClick={() => save(false)}>Save limit</Button>
          {saved && <Button variant="ghost" disabled={busy} onClick={() => save(true)}>Remove limit</Button>}
          <span role="status" className="text-xs text-text-muted">{message}</span>
        </div>
      </div>
    </details>
  );
}
