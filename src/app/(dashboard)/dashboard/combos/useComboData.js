"use client";

import { useEffect, useMemo, useReducer, useState } from "react";
import { comboCatalog, isChatCombo, readCombos, readComboSettings } from "./comboEditor";

export async function comboRequest(url, signal, method = "GET", body, headers) {
  const response = await fetch(url, {
    method, cache: "no-store", signal, redirect: "error",
    headers: body ? { "Content-Type": "application/json", ...headers } : headers,
    ...(body && { body: JSON.stringify(body) }),
  });
  if (!response.ok || response.status === 206 || response.headers.has("content-range")) {
    const data = await response.json().catch(() => null);
    throw Object.assign(new Error("Request failed"), { status: response.status, code: data?.code });
  }
  const data = await response.json();
  signal.throwIfAborted();
  return data;
}

const parse = {
  "/api/combos": readCombos,
  "/api/settings": readComboSettings,
  "/api/providers": ({ connections }) => Array.isArray(connections) && connections.every(item => typeof item?.provider === "string") && connections,
  "/api/provider-nodes": ({ nodes }) => Array.isArray(nodes) && nodes.every(item => typeof item?.id === "string") && nodes,
  "/api/models/alias": ({ aliases }) => aliases && typeof aliases === "object" && !Array.isArray(aliases) && aliases,
  "/api/models/disabled": ({ disabled }) => disabled && typeof disabled === "object" && !Array.isArray(disabled)
    && Object.values(disabled).every(Array.isArray) && disabled,
  "/api/combos/discovery": ({ data }) => Array.isArray(data) && data.every(row => typeof row?.id === "string") && data,
};

// Independent request lifetimes: a catalog outage cannot hide saved combos,
// and a late settings GET cannot replace an acknowledged write.
function useResource(url, revision) {
  const [generation, reload] = useReducer(value => value + 1, 0);
  const [last, setLast] = useState(null);
  const request = useMemo(() => ({ url, revision, generation }), [url, revision, generation]);
  const current = last?.request === request ? last : null;
  useEffect(() => {
    if (!request.url) return;
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(async () => {
      if (signal.aborted) return;
      try {
        const data = parse[request.url](await comboRequest(request.url, signal));
        if (!data) throw new Error("Invalid dashboard data");
        if (!signal.aborted) setLast({ request, data });
      } catch {
        if (!signal.aborted) setLast({ request, failed: true });
      }
    });
    return () => controller.abort();
  }, [request]);
  return { data: current?.data, failed: !!current?.failed, loading: !!url && !current, reload,
    replace: data => setLast({ request, data }) };
}

export function useComboData(editing) {
  const [revision, refreshCatalog] = useReducer(value => value + 1, 0);
  useEffect(() => {
    window.addEventListener("customModelChanged", refreshCatalog);
    return () => window.removeEventListener("customModelChanged", refreshCatalog);
  }, []);
  const records = useResource("/api/combos");
  const settings = useResource("/api/settings");
  const providers = useResource("/api/providers", revision);
  const nodes = useResource("/api/provider-nodes", revision);
  const aliases = useResource("/api/models/alias", revision);
  const disabled = useResource("/api/models/disabled", revision);
  const combos = useMemo(() => (records.data || []).filter(isChatCombo)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })), [records.data]);
  const hasAdapter = ["vision", "audioInput"].some(key => {
    const entry = settings.data?.capacityAdapter[key];
    return (Array.isArray(entry) ? entry : entry?.models)?.length;
  });
  const needLimits = combos.length || editing || (hasAdapter && !records.loading);
  const snapshot = useMemo(() => ({ combos, revision }), [combos, revision]);
  const discovery = useResource(needLimits ? "/api/combos/discovery" : null, snapshot);
  const catalog = useMemo(() => comboCatalog({ combos, providers: providers.data, nodes: nodes.data, aliases: aliases.data,
    disabled: disabled.data, data: discovery.data }), [combos, providers.data, nodes.data, aliases.data, disabled.data, discovery.data]);
  return { records, settings, providers, nodes, aliases, disabled, discovery, combos, catalog, refreshCatalog };
}
