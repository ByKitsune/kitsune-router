import { useMemo, useSyncExternalStore } from "react";

const serverValue = () => null;

// One owner per preference in the tracker. Store only primitive UI settings;
// a failed write keeps the current tab usable without changing saved values.
function createPreference(key) {
  let value;
  let notify;
  return {
    read() {
      if (value === undefined) {
        try { value = window.localStorage.getItem(key) ?? ""; }
        catch { value = ""; }
      }
      return value;
    },
    save(next) {
      value = next;
      notify?.();
      try { window.localStorage.setItem(key, next); }
      catch { return false; }
      return true;
    },
    subscribe(listener) {
      notify = listener;
      const changed = event => {
        if (event.key !== key && event.key !== null) return;
        value = event.newValue ?? "";
        listener();
      };
      window.addEventListener("storage", changed);
      return () => {
        window.removeEventListener("storage", changed);
        notify = null;
      };
    },
  };
}

export function useQuotaPreference(key) {
  const store = useMemo(() => createPreference(key), [key]);
  return [useSyncExternalStore(store.subscribe, store.read, serverValue), store.save];
}
