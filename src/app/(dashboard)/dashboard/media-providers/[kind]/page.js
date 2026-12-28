"use client";

import withRuntimeI18nPage from "@/i18n/withRuntimeI18nPage";

import { useParams, notFound, useRouter } from "next/navigation";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { translate } from "@/i18n/runtime";
import { setRowsActive } from "@/shared/hooks/useVisibleSelection";
import { getRetiredService } from "open-sse/providers/modelLifecycle.js";
import { EMPTY_STATS, getStatusDisplay, providerToggleTargets, useProviderHealth } from "../../providers/components/ProviderHealth";
import { Card, Badge, Button, Toggle, AddCustomEmbeddingModal } from "@/shared/components";
import ProviderIcon from "@/shared/components/ProviderIcon";
import { ProviderPageHeader, ProviderLoadingState } from "../../providers/components/ProviderWorkspace";
import { MEDIA_PROVIDER_KINDS, AI_PROVIDERS, getProvidersByKind } from "@/shared/constants/providers";

// Kinds that support combos on their media page. Every kind with a page must
// be listed here, otherwise combos with that kind vanish from the dashboard
// (hidden from /dashboard/combos by its llm-only filter and never fetched
// here). webSearch/webFetch are handled by the /web page instead.
const COMBO_KINDS = new Set(["embedding", "image", "imageToText", "tts", "stt", "video", "music"]);
const COMBO_BASE_NAMES = { image: "image-combo", tts: "tts-combo" };

function MediaProviderCard({ provider, kind, health, isCustom, onToggle, busy }) {
  const isNoAuth = !!AI_PROVIDERS[provider.id]?.noAuth;
  const retired = !isCustom && getRetiredService(provider.id, kind);
  const { allDisabled } = health;

  return (
    <div className="provider-library-card group border border-border-subtle bg-surface">
      <div className="provider-card-row">
      <Link href={`/dashboard/media-providers/${kind}/${provider.id}`} className="provider-card-link">
      <div className={`min-w-0 w-full ${allDisabled ? "opacity-70" : ""}`}>
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div
              className="provider-card-logo"
              style={{ backgroundColor: `${provider.color?.length > 7 ? provider.color : (provider.color ?? "#888") + "15"}` }}
            >
              <ProviderIcon
                src={`/providers/${provider.id}.png`}
                alt={provider.name}
                size={30}
                className="object-contain rounded-lg max-w-[30px] max-h-[30px]"
                fallbackText={provider.textIcon || provider.id.slice(0, 2).toUpperCase()}
                fallbackColor={provider.color}
              />
            </div>
            <div className="min-w-0">
              <h3 className="provider-card-name">{provider.name}</h3>
              <div className="provider-card-status">
                {isCustom && <Badge variant="default" size="sm">Custom</Badge>}
                {retired ? <Badge variant="default" size="sm">Retired by the provider</Badge> :
                  isNoAuth ? <Badge variant="success" size="sm">Ready</Badge> : getStatusDisplay(health)}
              </div>
            </div>
          </div>
        </div>
      </div>
      </Link>
      {!retired && !isNoAuth && health.total > 0 && <div className="provider-card-toggle">
        <Toggle size="sm" checked={!allDisabled} disabled={busy || (allDisabled && !health.canEnable)}
          onChange={() => onToggle(provider.id, allDisabled)} aria-label={`${allDisabled ? "Enable provider" : "Disable provider"}: ${provider.name}`} />
      </div>}
      </div>
    </div>
  );
}

function ComboList({ combos }) {
  if (combos.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {combos.map((combo) => (
        <Link key={combo.id} href={`/dashboard/media-providers/combo/${combo.id}`}>
          <Card padding="xs" className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors cursor-pointer">
            <div className="flex min-w-0 items-center gap-3">
              <span className="material-symbols-outlined text-primary text-[18px]">layers</span>
              <code className="text-sm font-mono font-medium flex-1 truncate">{combo.name}</code>
              <div className="flex flex-wrap items-center gap-1 sm:shrink-0">
                {combo.models.slice(0, 6).map((entry, i) => {
                  const pid = typeof entry === "string" ? entry.split("/")[0] : "";
                  const p = AI_PROVIDERS[pid];
                  return (
                    <div key={`${entry}-${i}`} title={p?.name || entry} className="size-5 rounded flex items-center justify-center" style={{ backgroundColor: `${(p?.color ?? "#888")}15` }}>
                      <ProviderIcon
                        src={`/providers/${pid}.png`}
                        alt={p?.name || pid}
                        size={18}
                        className="object-contain rounded max-w-[18px] max-h-[18px]"
                        fallbackText={p?.textIcon || pid.slice(0, 2).toUpperCase()}
                        fallbackColor={p?.color}
                      />
                    </div>
                  );
                })}
                {combo.models.length > 6 && (
                  <span className="text-[10px] text-text-muted ml-1">+{combo.models.length - 6}</span>
                )}
              </div>
              <span className="text-[11px] text-text-muted shrink-0">{combo.models.length}</span>
              <span className="material-symbols-outlined text-text-muted text-[16px]">chevron_right</span>
            </div>
          </Card>
        </Link>
      ))}
    </div>
  );
}

function MediaProviderKindPage() {
  const { kind } = useParams();
  return <MediaLibrary key={kind} kind={kind} />;
}

async function readRows(url, property, signal) {
  const response = await fetch(url, { cache: "no-store", signal });
  const data = response.ok ? await response.json() : null;
  if (!Array.isArray(data?.[property])) throw new Error("Invalid library response");
  return data[property];
}

function MediaLibrary({ kind }) {
  const router = useRouter();
  const session = useRef(null);
  const [reload, setReload] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pending, setPending] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const [connections, setConnections] = useState([]);
  const { stats, setNow } = useProviderHealth(connections);
  const [loading, setLoading] = useState(true);
  const [customNodes, setCustomNodes] = useState([]);
  const [combos, setCombos] = useState([]);
  const [showAddCustomEmbedding, setShowAddCustomEmbedding] = useState(false);

  // webSearch/webFetch listing pages are merged into /web
  useEffect(() => {
    if (kind === "webSearch" || kind === "webFetch") {
      router.replace("/dashboard/media-providers/web");
    }
  }, [kind, router]);

  const kindConfig = MEDIA_PROVIDER_KINDS.find((k) => k.id === kind);
  const isEmbedding = kind === "embedding";
  const supportsCombo = COMBO_KINDS.has(kind);

  useEffect(() => {
    if (!kindConfig || kind === "webSearch" || kind === "webFetch") return;
    const controller = new AbortController();
    session.current = controller;
    const { signal } = controller;
    Promise.all([
      readRows("/api/providers", "connections", signal),
      isEmbedding ? readRows("/api/provider-nodes", "nodes", signal) : [],
      supportsCombo ? readRows("/api/combos", "combos", signal) : [],
    ]).then(([rows, nodes, savedCombos]) => {
      if (signal.aborted) return;
      setNow(Date.now());
      setConnections(rows);
      setCustomNodes(nodes.filter(node => node.type === "custom-embedding"));
      setCombos(savedCombos);
      setLoadFailed(false);
      setLoading(false);
    }, () => {
      if (signal.aborted) return;
      controller.abort();
      setLoadFailed(true);
      setLoading(false);
    });
    return () => controller.abort();
  }, [isEmbedding, supportsCombo, kindConfig, kind, reload, setNow]);

  if (!kindConfig) return notFound();

  const providers = getProvidersByKind(kind);
  const kindCombos = combos.filter((c) => c.kind === kind);

  // Map custom nodes to MediaProviderCard shape
  const customProviders = customNodes.map((n) => ({
    id: n.id,
    name: n.name || "Custom Embedding",
    color: "#6366F1",
    textIcon: "CE",
  }));

  const allProviders = [...providers, ...customProviders];

  const handleToggleProvider = async (providerId, isActive) => {
    const { signal } = session.current;
    const targets = providerToggleTargets(connections, providerId, isActive);
    if (!targets.length || pending || signal.aborted) return;
    setPending(true);
    setUpdateError("");
    const { updated, failed } = await setRowsActive("providers", targets, isActive, signal);
    if (signal.aborted) return;
    if (updated.size) setConnections(rows => rows.map(row => updated.has(row.id) ? { ...row, isActive } : row));
    if (failed.size) setUpdateError(translate("Connections updated: {updated}. Failed: {failed}.", { updated: updated.size, failed: failed.size }));
    setPending(false);
  };

  const handleCreateCombo = async () => {
    const { signal } = session.current;
    if (pending || signal.aborted) return;
    setPending(true);
    setUpdateError("");
    const base = COMBO_BASE_NAMES[kind] || `${kind}-combo`;
    let name = base;
    let i = 1;
    const existing = new Set(combos.map(combo => combo.name));
    while (existing.has(name)) name = `${base}-${i++}`;
    try {
      const response = await fetch("/api/combos", {
        method: "POST", headers: { "Content-Type": "application/json" }, signal,
        body: JSON.stringify({ name, models: [], kind }),
      });
      const created = response.ok ? await response.json() : null;
      if (typeof created?.id !== "string" || !created.id) throw new Error("Invalid combo receipt");
      if (!signal.aborted) router.push(`/dashboard/media-providers/combo/${encodeURIComponent(created.id)}`);
    } catch {
      if (!signal.aborted) setUpdateError(translate("Failed to create combo"));
    } finally {
      if (!signal.aborted) setPending(false);
    }
  };

  if (loading) return <ProviderLoadingState />;
  if (loadFailed) return (
    <div role="alert" className="provider-empty-state">
      <p>Could not load providers.</p>
      <Button size="sm" variant="secondary" onClick={() => { setLoading(true); setReload(value => value + 1); }}>Retry</Button>
    </div>
  );

  return (
    <div className="provider-workspace">
      <ProviderPageHeader title={kindConfig.label} eyebrow="Providers" icon={kindConfig.icon || "deployed_code"}
        metrics={[{ label: "Providers", value: allProviders.length }, { label: "Combos", value: kindCombos.length }]}
        actions={(isEmbedding || supportsCombo) && (

        <div className="flex items-center justify-end gap-2">
          {supportsCombo && (
            <Button size="sm" icon="add" disabled={pending} onClick={handleCreateCombo}>Create Combo</Button>
          )}
          {isEmbedding && (
            <Button size="sm" icon="add" onClick={() => setShowAddCustomEmbedding(true)}>
              Add Custom Embedding
            </Button>
          )}
        </div>
      )} />

      {updateError && <p role="alert" className="text-sm text-red-500">{updateError}</p>}

      {supportsCombo && kindCombos.length > 0 && (
        <ComboList combos={kindCombos} />
      )}

      {allProviders.length === 0 ? (
        <div className="provider-empty-state">
          No providers support <strong>{kindConfig.label}</strong> yet.
        </div>
      ) : (
        <div className="provider-card-grid">
          {allProviders.map(provider => (
            <MediaProviderCard key={provider.id} provider={provider} kind={kind}
              health={stats.get(provider.id) || EMPTY_STATS} isCustom={!AI_PROVIDERS[provider.id]}
              busy={pending} onToggle={handleToggleProvider} />
          ))}
        </div>
      )}

      {isEmbedding && (
        <AddCustomEmbeddingModal
          isOpen={showAddCustomEmbedding}
          onClose={() => setShowAddCustomEmbedding(false)}
          onCreated={(node) => {
            setCustomNodes((prev) => [...prev, node]);
            setShowAddCustomEmbedding(false);
          }}
        />
      )}
    </div>
  );
}

export default withRuntimeI18nPage(MediaProviderKindPage);
