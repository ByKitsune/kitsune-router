"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import { fmt, fmtCost } from "@/shared/utils/format";
import { translate } from "@/i18n/runtime";

const button = "min-h-9 rounded-lg border border-border-subtle px-3 font-semibold disabled:opacity-50 hover:border-primary/40 hover:text-primary";

export default function UsageRepricing({ period, enabled, onChange }) {
  const [mode, setMode] = useState("missing");
  const [includeApiReferences, setInclude] = useState(enabled);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [failed, setFailed] = useState(false);

  async function send(action) {
    const apply = action === "apply";
    const setting = action === "setting";
    if (busy || (apply && !result?.dryRun)) return;
    setBusy(true);
    setFailed(false);
    setResult(null);
    try {
      const response = await fetch("/api/usage/current-pricing", {
        method: setting ? "PATCH" : "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(setting ? { subscriptionApiEstimates: !enabled } : {
          period, mode, includeApiReferences, dryRun: !apply,
          ...(apply && { confirm: true, pricedAt: result.pricedAt }),
        }),
      });
      if (!response.ok) throw new Error("Pricing update failed");
      const data = await response.json();
      if (setting) {
        setInclude(data.subscriptionApiEstimates);
        onChange(data.subscriptionApiEstimates);
      } else {
        if (data.period !== period || data.mode !== mode || data.dryRun !== !apply
            || data.includeApiReferences !== includeApiReferences) throw new Error("Invalid preview");
        setResult(data);
        if (apply) onChange();
      }
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="mt-3 border-t border-border-subtle pt-3 text-xs leading-5">
      <summary className="cursor-pointer font-semibold">Update usage estimates</summary>
      <p className="mt-2 text-text-muted">Public API rates estimate the value of Codex and Claude Code usage. Your subscription bill and credit balance can differ.</p>
      <label className="mt-2 flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={enabled} disabled={busy} onChange={() => send("setting")} />
        Record API equivalents for new Codex and Claude Code requests
      </label>
      <fieldset className="mt-4 min-w-0 space-y-2" disabled={busy}>
        <legend className="font-semibold">{translate("Stored requests · {period}", { period })}</legend>
        <p className="text-text-muted">Current rates apply only to eligible estimates. Manual prices and provider charges are preserved.</p>
        <select className="max-w-full rounded-lg border border-border-subtle bg-surface px-2 py-2" aria-label="History update mode"
          value={mode} onChange={event => { setMode(event.target.value); setResult(null); }}>
          <option value="missing">Fill missing prices only</option>
          <option value="refresh">Fill missing prices and refresh existing estimates</option>
        </select>
        <label className="flex items-start gap-2">
          <input className="mt-1" type="checkbox" checked={includeApiReferences} onChange={event => { setInclude(event.target.checked); setResult(null); }} />
          Include Codex and Claude Code API equivalents in this update
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button className={button} type="button" onClick={() => send("preview")}>Preview changes</button>
          {result?.dryRun && result.eligible > 0 && (
            <button type="button" className="min-h-9 rounded-lg bg-primary px-3 font-semibold text-white" onClick={() => send("apply")}>
              {translate("Apply changes ({count})", { count: fmt(result.eligible) })}
            </button>
          )}
        </div>
      </fieldset>
      <div role="status" className="mt-2 text-text-muted">
        {busy && translate("Processing usage history…")}
        {failed && <span className="text-warning">Could not finish. Preview again to check the remaining changes.</span>}
        {result && (
          <>
            <p>{translate("{checked} checked · {eligible} eligible · {skipped} skipped · {updated} updated", {
              checked: fmt(result.checked), eligible: fmt(result.eligible), skipped: fmt(result.skipped), updated: fmt(result.updated),
            })}</p>
            {result.eligible > 0 && <>
              <p>{translate("{recovered} missing prices · {refreshed} existing estimates · {references} API equivalents", {
                recovered: fmt(result.recovered), refreshed: fmt(result.refreshed), references: fmt(result.apiReferences),
              })}</p>
              <p>{translate("Affected requests only · {before} previously priced · {after} at current rates", {
                before: result.refreshed ? fmtCost(result.previousKnownCost) : "—", after: fmtCost(result.estimatedCost),
              })}</p>
            </>}
            {result.skipped > 0 && <p>{translate("{protected} protected · {unavailable} without a rate · {unchanged} unchanged · {invalid} inconsistent or incomplete", {
              protected: fmt(result.skippedByReason.protected), unavailable: fmt(result.skippedByReason.unavailable),
              unchanged: fmt(result.skippedByReason.unchanged), invalid: fmt(result.skippedByReason.invalidUsage + result.skippedByReason.unsafeAggregate),
            })}</p>}
          </>
        )}
      </div>
    </details>
  );
}

UsageRepricing.propTypes = { period: PropTypes.string.isRequired, enabled: PropTypes.bool.isRequired, onChange: PropTypes.func.isRequired };
