"use client";

import { useSyncExternalStore } from "react";

export const REDUCED_EFFECTS_KEY = "kitsune-router:reduced-effects";
const serverSnapshot = () => false;

function createPreference(key, changeEvent) {
  let fallback = false;
  let storageUnavailable = false;

  function read() {
    if (storageUnavailable) return fallback;
    try { return window.localStorage.getItem(key) === "true"; }
    catch { return fallback; }
  }

  function subscribe(callback) {
    const onStorage = event => {
      if (event.key === key || event.key === null) callback();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(changeEvent, callback);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(changeEvent, callback);
    };
  }

  function set(value) {
    fallback = value;
    try { window.localStorage.setItem(key, String(value)); }
    catch { storageUnavailable = true; }
    window.dispatchEvent(new Event(changeEvent));
  }

  return function usePreference() {
    return [useSyncExternalStore(subscribe, read, serverSnapshot), set];
  };
}

const useSidebarPreference = createPreference("kitsune-router:sidebar-collapsed", "kitsune-router:sidebar-preference");
export const useReducedEffectsPreference = createPreference(REDUCED_EFFECTS_KEY, "kitsune-router:effects-preference");
export default useSidebarPreference;
