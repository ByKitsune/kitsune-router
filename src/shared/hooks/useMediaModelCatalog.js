"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { getProviderAlias } from "@/shared/constants/providers";
import { mediaModelChoices } from "@/shared/utils/providerCustomModels";
import { disabledModelIdsByProvider } from "@/shared/utils/disabledModels";

// The model manager and example must see the same revision. Web providers
// and voice-only services do not need a model catalog at all.
export function useMediaModelCatalog(providerId, kind, displayAlias, enabled) {
  const [snapshot, setSnapshot] = useState(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision(previous => previous + 1), []);
  const providerAlias = getProviderAlias(providerId);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const read = async path => {
      const response = await fetch(path, { signal, cache: "no-store" });
      if (!response.ok) throw new Error();
      return response.json();
    };
    window.addEventListener("customModelChanged", reload);
    window.addEventListener("focus", reload);
    const withPrefix = displayAlias && displayAlias !== providerAlias;
    const disabledUrl = withPrefix ? "/api/models/disabled" : `/api/models/disabled?providerAlias=${encodeURIComponent(providerAlias)}`;
    Promise.all([read("/api/models/custom"), read(disabledUrl)])
      .then(([custom, disabled]) => {
        const ids = withPrefix && disabled.disabled ? disabledModelIdsByProvider(disabled.disabled, providerId, displayAlias) : disabled.ids;
        if (!Array.isArray(custom.models) || !Array.isArray(ids)) throw new Error();
        if (!signal.aborted) setSnapshot({ providerId, displayAlias, kind, custom, disabled: ids });
      })
      .catch(() => { if (!signal.aborted) setSnapshot({ providerId, displayAlias, kind, failed: true }); });
    return () => {
      controller.abort();
      window.removeEventListener("customModelChanged", reload);
      window.removeEventListener("focus", reload);
    };
  }, [enabled, providerId, providerAlias, displayAlias, kind, revision, reload]);

  return useMemo(() => {
    if (!enabled || snapshot?.providerId !== providerId || snapshot.kind !== kind || snapshot.displayAlias !== displayAlias) return null;
    if (snapshot.failed) return { failed: true, reload };
    return {
      ...mediaModelChoices(providerId, kind, displayAlias, snapshot.custom.models, snapshot.disabled),
      importRevision: snapshot.custom.importRevision,
    };
  }, [snapshot, providerId, kind, enabled, displayAlias, reload]);
}
