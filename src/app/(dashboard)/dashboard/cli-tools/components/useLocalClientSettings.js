"use client";

import { useEffect, useRef, useState } from "react";
import { normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { rememberEndpoint } from "./cliEndpointPresets";

const isModelName = value => typeof value === "string" && value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);

function initialView(endpoint, initialStatus) {
  // The integration overview supplies booleans only, not an editable profile.
  const detail = initialStatus && (!initialStatus.installed || Object.keys(initialStatus).some(name => name !== "installed" && name !== "hasKitsuneRouter"));
  return { endpoint, initialStatus, status: detail ? initialStatus : null };
}

export function useLocalClientSettings({
  endpoint, isExpanded, initialStatus, baseUrl, getCurrentUrl, tunnelPublicUrl, tailscaleUrl, cloudUrl,
  normalizeUrl = normalizeV1BaseUrl, loadAliases = true,
}) {
  const [view, setView] = useState(() => initialView(endpoint, initialStatus));
  const [modelAliases, setModelAliases] = useState({});
  const [customBaseUrl, setCustomBaseUrl] = useState(null);
  const [keyChoice, setKeyChoice] = useState(null);
  const [message, setMessage] = useState(null);
  const [pending, setPending] = useState(null);
  const mutation = useRef(null);

  if (view.endpoint !== endpoint || view.initialStatus !== initialStatus) {
    setView(initialView(endpoint, initialStatus));
    setCustomBaseUrl(null);
    setKeyChoice(null);
    setMessage(null);
    setPending(null);
  }
  const { status } = view;
  const currentBaseUrl = getCurrentUrl(status) || "";
  const effectiveBaseUrl = normalizeUrl(customBaseUrl ?? (currentBaseUrl || baseUrl));
  const selectedApiKey = keyChoice && keyChoice.endpoint === effectiveBaseUrl ? keyChoice.value : "";
  const selectApiKey = value => setKeyChoice({ endpoint: effectiveBaseUrl, value });
  const changeEndpoint = url => {
    if (normalizeUrl(url) !== effectiveBaseUrl) setKeyChoice(null);
    setCustomBaseUrl(url);
  };
  const checkStatus = () => setView({ endpoint, initialStatus, status: null });

  useEffect(() => {
    if (!isExpanded || status) return;
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      const fallback = "Could not read the current settings.";
      try {
        const response = await fetch(endpoint, { cache: "no-store", signal });
        const data = await response.json();
        if (signal.aborted) return;
        const result = response.ok && typeof data?.installed === "boolean"
          ? data : { error: typeof data?.error === "string" && data.error || fallback };
        setView({ endpoint, initialStatus, status: result });
      } catch {
        if (!signal.aborted) setView({ endpoint, initialStatus, status: { error: fallback } });
      }
    })();
    return () => controller.abort();
  }, [endpoint, initialStatus, isExpanded, status]);

  useEffect(() => {
    if (!isExpanded || !loadAliases) return;
    const controller = new AbortController();
    const { signal } = controller;
    (async () => {
      try {
        const response = await fetch("/api/models/alias", { signal });
        if (!response.ok) return;
        const { aliases } = await response.json();
        if (!signal.aborted && aliases && typeof aliases === "object" && !Array.isArray(aliases)) {
          setModelAliases(Object.fromEntries(Object.entries(aliases).filter(([name, model]) => isModelName(name) && isModelName(model))));
        }
      } catch { /* Manual model entry does not require the alias catalog. */ }
    })();
    return () => controller.abort();
  }, [isExpanded, loadAliases]);

  useEffect(() => () => {
    mutation.current?.abort();
    mutation.current = null;
  }, [endpoint, initialStatus]);

  async function save(method, payload, successText) {
    if (mutation.current) return null;
    if (method === "POST" && !effectiveBaseUrl) {
      setMessage({ type: "error", text: PROVIDER_NODE_URL_ERROR });
      return null;
    }
    const controller = new AbortController();
    mutation.current = controller;
    setPending(method);
    setMessage(null);
    try {
      const options = { method, signal: controller.signal };
      if (method === "POST") {
        options.headers = { "Content-Type": "application/json" };
        const apiKey = payload.preserveCredential === true ? undefined : selectedApiKey || undefined;
        options.body = JSON.stringify({ ...payload, baseUrl: effectiveBaseUrl, apiKey });
      }
      const response = await fetch(endpoint, options);
      const data = await response.json();
      if (controller.signal.aborted) return null;
      if (!response.ok || data?.success !== true) {
        const text = typeof data?.error === "string" && data.error || "Could not save settings.";
        setMessage({ type: "error", text });
        return null;
      }
      let text = typeof successText === "string" && successText || data.message || "Settings saved.";
      if (method === "POST") {
        try {
          rememberEndpoint(effectiveBaseUrl, { tunnelPublicUrl, tailscaleUrl, cloudUrl });
        } catch {
          text += " This browser could not save the endpoint preset.";
        }
      }
      setKeyChoice(null);
      setCustomBaseUrl(null);
      setMessage({ type: "success", text });
      checkStatus();
      return data;
    } catch {
      if (!controller.signal.aborted) setMessage({ type: "error", text: "Could not confirm the change. Check the current settings before retrying." });
      return null;
    } finally {
      if (mutation.current === controller) {
        mutation.current = null;
        setPending(null);
      }
    }
  }

  return {
    status, checking: isExpanded && !status, checkStatus, modelAliases,
    currentBaseUrl, effectiveBaseUrl, changeEndpoint, selectedApiKey, selectApiKey,
    applying: pending === "POST", restoring: pending === "DELETE", message, setMessage,
    applySettings: (payload, successText) => save("POST", payload, successText),
    resetSettings: successText => save("DELETE", null, successText),
  };
}
