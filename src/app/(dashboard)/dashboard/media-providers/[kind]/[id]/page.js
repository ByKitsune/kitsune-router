"use client";

import withRuntimeI18nPage from "@/i18n/withRuntimeI18nPage";

import { useParams, notFound, useRouter } from "next/navigation";
import Link from "next/link";
import { useState, useEffect } from "react";
import { Card, Badge, Button, AddCustomEmbeddingModal, NoAuthProxyCard, ProviderInfoCard } from "@/shared/components";
import ProviderIcon from "@/shared/components/ProviderIcon";
import { ProviderLoadingState } from "../../../providers/components/ProviderWorkspace";
import DeleteProviderNode from "../../../providers/components/DeleteProviderNode";
import { MEDIA_PROVIDER_KINDS, AI_PROVIDERS, isCustomEmbeddingProvider } from "@/shared/constants/providers";
import { TTS_PROVIDER_CONFIG } from "@/shared/constants/ttsProviders";
import { getRetiredService } from "open-sse/providers/modelLifecycle.js";
import { useMediaModelCatalog } from "@/shared/hooks/useMediaModelCatalog";
import { providerModelPrefix } from "@/shared/utils/providerCustomModels";
import ConnectionsCard from "@/app/(dashboard)/dashboard/providers/components/ConnectionsCard";
import ModelsCard from "@/app/(dashboard)/dashboard/providers/components/ModelsCard";
import { KIND_EXAMPLE_CONFIG } from "./components/exampleShared";
import { EmbeddingExampleCard } from "./components/EmbeddingExampleCard";
import { TtsExampleCard } from "./components/TtsExampleCard";
import { GenericExampleCard } from "./components/GenericExampleCard";
import { SttExampleCard } from "./components/SttExampleCard";

// MediaProviderDetailPage
function MediaProviderDetailPage() {
  const { kind, id } = useParams();
  return <MediaProviderDetail key={`${kind}/${id}`} kind={kind} id={id} />;
}

function MediaProviderDetail({ kind, id }) {
  const router = useRouter();
  const kindConfig = MEDIA_PROVIDER_KINDS.find((k) => k.id === kind);
  const isCustom = isCustomEmbeddingProvider(id) && kind === "embedding";

  const [customNode, setCustomNode] = useState(null);
  const [customLoading, setCustomLoading] = useState(isCustom);
  const [showEditModal, setShowEditModal] = useState(false);
  const [displayAlias, setDisplayAlias] = useState(null);
  const retirement = !isCustom && getRetiredService(id, kind);
  const hasModels = !retirement && kind !== "webSearch" && kind !== "webFetch"
    && (kind !== "tts" || TTS_PROVIDER_CONFIG[id]?.hasModelSelector === true);
  const catalog = useMediaModelCatalog(id, kind, displayAlias || undefined, !!kindConfig && hasModels && (!isCustom || !!customNode));

  // Fetch custom node info from API for custom embedding nodes
  useEffect(() => {
    if (!isCustom) return;
    let cancelled = false;
    fetch("/api/provider-nodes", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (cancelled) return;
        const node = (d.nodes || []).find((n) => n.id === id) || null;
        setCustomNode(node);
        if (node) setDisplayAlias(providerModelPrefix(id, node.prefix, d.nodes));
        setCustomLoading(false);
      })
      .catch(() => { if (!cancelled) setCustomLoading(false); });
    return () => { cancelled = true; };
  }, [id, isCustom]);

  if (!kindConfig) return notFound();

  const builtInProvider = AI_PROVIDERS[id];

  // For custom embedding nodes, build a synthetic provider object
  const provider = isCustom
    ? (customNode ? { id, name: customNode.name || "Custom Embedding", color: "#6366F1", textIcon: "CE" } : null)
    : builtInProvider;

  if (!isCustom && !builtInProvider) return notFound();
  if (isCustom && !customLoading && !customNode) return notFound();
  if (isCustom && customLoading) {
    return <ProviderLoadingState detail />;
  }

  const kinds = isCustom ? ["embedding"] : (provider.serviceKinds ?? ["llm"]);
  if (!isCustom && !kinds.includes(kind)) return notFound();

  return (
    <div className="provider-workspace">
      {/* Back */}
      <header className="provider-detail-heading">
        <Link
          href={`/dashboard/media-providers/${kind}`}
          className="provider-back-link"
        >
          <span className="material-symbols-outlined text-lg">arrow_back</span>
          {kindConfig.label}
        </Link>

        {/* Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
          <div className="size-12 rounded-lg flex items-center justify-center shrink-0" style={{ backgroundColor: `${provider.color}15` }}>
            <ProviderIcon
              src={`/providers/${provider.id}.png`}
              alt={provider.name}
              size={48}
              className="object-contain rounded-lg max-w-[48px] max-h-[48px]"
              fallbackText={provider.textIcon || provider.id.slice(0, 2).toUpperCase()}
              fallbackColor={provider.color}
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <h1 className="break-words text-2xl font-semibold tracking-tight sm:text-3xl">{provider.name}</h1>
              {!retirement && !isCustom && provider.notice?.apiKeyUrl && (
                <a
                  href={provider.notice.apiKeyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-primary hover:underline inline-flex items-center gap-1"
                >
                  <span className="material-symbols-outlined text-sm">open_in_new</span>
                  Get API Key
                </a>
              )}
            </div>
            <div className="flex items-center gap-1.5 mt-1 flex-wrap">
              {isCustom && <Badge variant="default" size="sm">Custom · {customNode?.prefix}</Badge>}
              {kinds.map((k) => (
                <Badge key={k} variant={k === kind ? "primary" : "default"} size="sm">
                  {k.toUpperCase()}
                </Badge>
              ))}
            </div>
          </div>
          {isCustom && (
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
              <Button size="sm" variant="secondary" icon="edit" onClick={() => setShowEditModal(true)}>
                Edit
              </Button>
              <DeleteProviderNode node={customNode} onDeleted={() => router.push(`/dashboard/media-providers/${kind}`)} />
            </div>
          )}
        </div>
      </header>

      <nav className="provider-section-nav" aria-label="Provider library">
        <a href="#provider-connections">Connections</a>
        {hasModels && <a href="#provider-models">Models</a>}
        {!retirement && <a href="#provider-reference">Test Example</a>}
      </nav>

      {/* Kind-specific notice (e.g. codex/image requires Plus) */}
      {!isCustom && provider.kindNotice?.[kind] && (
        <div className="flex items-start gap-3 px-4 py-3 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400">
          <span className="material-symbols-outlined text-[20px] mt-0.5">warning</span>
          <p className="min-w-0 text-sm leading-relaxed">
            {provider.kindNotice[kind]}
            {retirement && <> <a className="underline underline-offset-2" href={retirement.source} target="_blank" rel="noopener noreferrer">Release notes</a></>}
          </p>
        </div>
      )}

      {/* Provider notice text (only when there's actual text content) */}
      {!isCustom && provider.notice?.text && !provider.deprecated && (
        <div className="flex flex-col gap-2 rounded-lg border border-blue-500/30 bg-blue-500/10 px-3 py-2 sm:flex-row sm:items-center">
          <span className="material-symbols-outlined text-[16px] text-blue-500 shrink-0">info</span>
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-blue-600 dark:text-blue-400">{provider.notice.text}</p>
          {provider.notice.apiKeyUrl && (
            <a
              href={provider.notice.apiKeyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex justify-center rounded bg-blue-500 px-2 py-1 text-xs font-medium text-white transition-colors hover:bg-blue-600 sm:py-0.5"
            >
              Get API Key →
            </a>
          )}
        </div>
      )}

      {/* Connections */}
      <section id="provider-connections" className="provider-detail-section">
      {!isCustom && provider.noAuth ? (
        <NoAuthProxyCard providerId={id} />
      ) : (
        <ConnectionsCard key={id} providerId={id} isOAuth={false} serviceRetired={!!retirement} />
      )}

      </section>

      {hasModels && (
        <section id="provider-models" className="provider-detail-section">
          {!catalog ? <p role="status" className="text-sm text-text-muted">Fetching...</p> : catalog.failed ? (
            <div role="alert" className="flex items-center gap-3 text-sm text-red-500">
              Failed to fetch models
              <Button size="sm" variant="secondary" onClick={catalog.reload}>Retry</Button>
            </div>
          ) : <ModelsCard key={catalog.importRevision} providerId={id} kindFilter={kind} catalog={catalog} />}
        </section>
      )}

      {!retirement && <div id="provider-reference" className="provider-reference-grid provider-detail-section">
      {/* Provider Info — config-driven, supports searchConfig, fetchConfig, ttsConfig, embeddingConfig, searchViaChat */}
      {!isCustom && (provider.searchConfig || provider.fetchConfig || provider.ttsConfig || provider.sttConfig || provider.embeddingConfig || provider.searchViaChat) && (
        <ProviderInfoCard
          config={
            kind === "webFetch" ? provider.fetchConfig
              : kind === "tts" ? provider.ttsConfig
              : kind === "stt" ? provider.sttConfig
              : kind === "embedding" ? provider.embeddingConfig
              : provider.searchConfig || { mode: "chat-completions", defaultModel: provider.searchViaChat?.defaultModel, pricingUrl: provider.searchViaChat?.pricingUrl, freeTier: provider.searchViaChat?.freeTier }
          }
          provider={provider}
          title={`${kindConfig.label} Config`}
        />
      )}

      {(!hasModels || catalog?.rows) && (
        <>
          {kind === "embedding" && <EmbeddingExampleCard providerId={id} catalog={catalog} />}
          {kind === "tts" && <TtsExampleCard providerId={id} models={catalog?.rows} />}
          {kind === "stt" && <SttExampleCard catalog={catalog} />}
          {KIND_EXAMPLE_CONFIG[kind] && <GenericExampleCard providerId={id} kind={kind} catalog={catalog} />}
        </>
      )}

      </div>}

      {isCustom && (
        <AddCustomEmbeddingModal
          isOpen={showEditModal}
          node={customNode}
          onClose={() => setShowEditModal(false)}
          onSaved={(updated) => {
            setCustomNode(updated);
            setDisplayAlias(updated.prefix);
            setShowEditModal(false);
          }}
        />
      )}
    </div>
  );
}

export default withRuntimeI18nPage(MediaProviderDetailPage);
