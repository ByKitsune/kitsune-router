"use client";

import { useState, useEffect, useCallback } from "react";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";
import { getReviewedModelMetadata } from "open-sse/providers/metadata/reviewed.js";
import { getCapabilityVerification } from "open-sse/providers/metadata/modelsDevCapabilityResolution.js";

// Module cache: one /api/models fetch shared by every useModelCaps instance.
let cache = null; // { byFull, byId } | null
let inflight = null;
const subscribers = new Set();

function canonicalKey(key) {
  const slash = key.indexOf("/");
  return slash < 0 ? key : `${canonicalizeProviderId(key.slice(0, slash))}/${key.slice(slash + 1)}`;
}

function buildMaps(models) {
  const byFull = Object.create(null);
  const byId = Object.create(null);
  for (const m of models || []) {
    if (!m.caps) continue;
    const caps = m.metadata?.capabilityVerification
      ? { ...m.caps, capabilityVerification: m.metadata.capabilityVerification } : m.caps;
    for (const key of [m.fullModel, m.routedModel]) {
      if (key) {
        byFull[key] = caps;
        byFull[canonicalKey(key)] = caps;
      }
    }
    if (m.model) byId[m.model] = caps;
  }
  return { byFull, byId };
}

async function loadModelCaps() {
  if (inflight) return;
  const request = new AbortController();
  inflight = request;
  try {
    const res = await fetch("/api/models", { signal: request.signal, cache: "no-store" });
    if (!res.ok) throw new Error(`models ${res.status}`);
    const data = await res.json();
    if (inflight === request) cache = buildMaps(data.models);
  } catch {
    // No stale declarations on a failed refresh. A later mount can retry.
    if (inflight === request) cache = null;
  } finally {
    if (inflight === request) {
      inflight = null;
      for (const sync of subscribers) sync(cache);
    }
  }
}

function invalidate() {
  inflight?.abort();
  inflight = null;
  cache = null;
  for (const sync of subscribers) sync(null);
  void loadModelCaps();
}

// Resolve caps from a "provider/model" string or a bare model id.
function resolveCaps(byFull, byId, key) {
  if (!key) return null;
  if (Object.hasOwn(byFull, key)) return byFull[key];
  const bare = key.includes("/") ? key.slice(key.indexOf("/") + 1) : key;
  if (key.includes("/")) {
    if (byFull[canonicalKey(key)]) return byFull[canonicalKey(key)];
  } else if (Object.hasOwn(byId, bare)) return byId[bare];
  const provider = key.includes("/") ? key.slice(0, key.indexOf("/")) : null;
  const c = getCapabilitiesForModel(provider, bare);
  return {
    vision: c.vision,
    audioInput: c.audioInput,
    pdf: c.pdf,
    videoInput: c.videoInput,
    search: c.search,
    reasoning: c.reasoning,
    contextWindow: c.contextWindow,
    maxOutput: c.maxOutput,
    ...(c.maxInput != null ? { maxInput: c.maxInput } : {}),
    capabilityVerification: getCapabilityVerification(provider, bare, c, getReviewedModelMetadata(provider, bare)),
  };
}

export function useModelCaps() {
  const [byFull, setByFull] = useState(() => cache?.byFull || {});
  const [byId, setById] = useState(() => cache?.byId || {});

  useEffect(() => {
    const sync = (maps) => {
      setByFull(maps?.byFull || {});
      setById(maps?.byId || {});
    };
    if (!subscribers.size) window.addEventListener("customModelChanged", invalidate);
    subscribers.add(sync);
    if (cache) sync(cache);
    else void loadModelCaps();

    return () => {
      subscribers.delete(sync);
      if (subscribers.size) return;
      window.removeEventListener("customModelChanged", invalidate);
      inflight?.abort();
      inflight = null;
      cache = null;
    };
  }, []);

  const getCaps = useCallback(
    (key) => resolveCaps(byFull, byId, key),
    [byFull, byId],
  );

  return { getCaps };
}
