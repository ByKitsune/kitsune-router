import { useEffect, useRef, useState } from "react";
import { setQuotaRowHidden } from "./utils";

const pingKeys = { claude: "claudeAutoPing", codex: "codexAutoPing" };

async function requestSettings(signal, patch) {
  const response = await fetch("/api/settings", {
    signal, cache: "no-store", redirect: "error",
    ...(patch && {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
    }),
  });
  if (!response.ok) throw new Error("Quota settings unavailable");
  const data = await response.json();
  signal.throwIfAborted();
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid quota settings");
  return {
    quotaVisibility: data.quotaVisibility || {},
    claudeAutoPing: data.claudeAutoPing || {},
    codexAutoPing: data.codexAutoPing || {},
  };
}

export function useQuotaSettings() {
  const [settings, setSettings] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef(null);

  useEffect(() => {
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    requestSettings(signal).then(setSettings).catch(() => {
      if (!request.signal.aborted) setError("Could not load quota settings.");
    });
    return () => {
      request.abort();
      pending.current?.abort();
    };
  }, [attempt]);

  // PATCH replaces the entire map. Serialize edits here and read the latest
  // map before writing so an old tab does not erase sibling preferences.
  async function change(makePatch) {
    if (!settings || pending.current) return;
    const request = new AbortController();
    pending.current = request;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15000)]);
    setSaving(true);
    setError(null);
    try {
      const latest = await requestSettings(signal);
      const patch = makePatch(latest);
      const saved = await requestSettings(signal, patch);
      setSettings(saved);
    } catch {
      if (!request.signal.aborted) setError("Could not confirm the change. Reload quota settings before trying again.");
    } finally {
      pending.current = null;
      if (!request.signal.aborted) setSaving(false);
    }
  }

  return {
    visibility: settings?.quotaVisibility || {},
    busy: !settings || saving || Boolean(error),
    error,
    reload() {
      setError(null);
      setSettings(null);
      setAttempt(current => current + 1);
    },
    pingEnabled(connection) {
      return settings?.[pingKeys[connection.provider]]?.connections?.[connection.id] === true;
    },
    setPing({ provider, id }, enabled, canEnable) {
      const key = pingKeys[provider];
      return change(latest => {
        // The settings GET can outlive a hide, a pause, or a new account
        // hold. Revoking an existing opt-in remains possible in every state.
        if (enabled && !canEnable()) throw new Error("Quota selection changed");
        return { [key]: { ...latest[key], connections: { ...latest[key].connections, [id]: enabled } } };
      });
    },
    setHidden(connection, row, hide) {
      return change(latest => ({ quotaVisibility: setQuotaRowHidden(latest.quotaVisibility, connection, row, hide) }));
    },
  };
}
