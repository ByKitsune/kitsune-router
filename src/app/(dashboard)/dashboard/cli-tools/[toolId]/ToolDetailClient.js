"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import Link from "next/link";
import clientReleases from "open-sse/config/clientReleases.json";
import { CardSkeleton } from "@/shared/components";
import { CLI_TOOLS } from "@/shared/constants/cliTools";

import { isLiteralKey } from "@/lib/cliTools/keySyntax.js";
import { getModelsByProviderId, isAdvertisedModel } from "@/shared/constants/models";
import { routableAccount } from "@/shared/utils/enabledModels";
import { isConnectionPaused } from "@/shared/utils/quotaCaps";
import {
  ClaudeToolCard, CodexToolCard, DroidToolCard, OpenClawToolCard,
  HermesToolCard, PiToolCard, DefaultToolCard, OpenCodeToolCard, CoworkToolCard,
  CopilotToolCard, ClineToolCard, KiloToolCard, DeepSeekTuiToolCard,
  JcodeToolCard, GrokBuildToolCard,
} from "../components";

import "../integration-workspace.css";

const CLOUD_URL = process.env.NEXT_PUBLIC_CLOUD_URL;

export default function ToolDetailClient({ toolId, machineId }) {
  const tool = CLI_TOOLS[toolId];
  const release = clientReleases[toolId];
  const [connections, setConnections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modelMappings, setModelMappings] = useState({});
  const [cloudEnabled, setCloudEnabled] = useState(false);
  const [tunnelEnabled, setTunnelEnabled] = useState(false);
  const [tunnelPublicUrl, setTunnelPublicUrl] = useState("");
  const [tailscaleEnabled, setTailscaleEnabled] = useState(false);
  const [tailscaleUrl, setTailscaleUrl] = useState("");
  const [apiKeys, setApiKeys] = useState([]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async (url, apply) => {
      const response = await fetch(url, { signal, cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json();
      if (!signal.aborted) apply(data);
    };
    // Resolve and decode the four independent sources concurrently. A missing
    // tunnel status must not discard a valid provider or gateway-key list.
    void Promise.allSettled([
      load("/api/providers", data => { if (Array.isArray(data?.connections)) setConnections(data.connections); }),
      load("/api/settings", data => setCloudEnabled(data?.cloudEnabled === true)),
      load("/api/tunnel/status", data => {
        setTunnelEnabled(!!(data?.tunnel?.enabled || data?.tunnel?.settingsEnabled));
        setTunnelPublicUrl(data?.tunnel?.publicUrl || "");
        setTailscaleEnabled(!!(data?.tailscale?.enabled || data?.tailscale?.settingsEnabled));
        setTailscaleUrl(data?.tailscale?.tunnelUrl || "");
      }),
      load("/api/keys", data => {
        if (Array.isArray(data?.keys)) setApiKeys(data.keys.filter(item => item.isActive !== false && isLiteralKey(item.key)));
      }),
    ]).then(() => { if (!signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);

  const activeProviders = useMemo(() => connections.filter(row => routableAccount(row) && !isConnectionPaused(row)), [connections]);
  const hasActiveProviders = useMemo(() => {
    // This flag gates legacy cards only. Don't build a complete model catalog
    // for every account merely to find out whether one choice exists.
    const seen = new Set();
    for (const connection of activeProviders) {
      const { provider, defaultModel, providerSpecificData } = connection;
      if (!seen.has(provider)) {
        const models = getModelsByProviderId(provider);
        if (models.some(row => isAdvertisedModel(provider, row))) return true;
        if (models.length) seen.add(provider);
      }
      if (defaultModel && isAdvertisedModel(provider, { id: defaultModel })) return true;
      const custom = providerSpecificData?.customModels;
      if (Array.isArray(custom) && custom.some(row => row?.id && isAdvertisedModel(provider, row))) return true;
      if (!seen.has(provider) && !defaultModel && !custom?.length && connection.testStatus === "active") return true;
    }
    return false;
  }, [activeProviders]);

  const handleModelMappingChange = useCallback((tId, alias, target) => {
    setModelMappings(prev => {
      if (prev[tId]?.[alias] === target) return prev;
      return { ...prev, [tId]: { ...prev[tId], [alias]: target } };
    });
  }, []);

  const getBaseUrl = () => {
    if (tunnelEnabled && tunnelPublicUrl) return tunnelPublicUrl;
    if (cloudEnabled && CLOUD_URL) return CLOUD_URL;
    if (typeof window !== "undefined") return window.location.origin;
    return "http://localhost:20128";
  };

  const renderToolCard = () => {
    const commonProps = {
      tool,
      isExpanded: true,
      onToggle: undefined,
      baseUrl: getBaseUrl(),
      apiKeys,
      tunnelEnabled,
      tunnelPublicUrl,
      tailscaleEnabled,
      tailscaleUrl,
    };

    switch (toolId) {
      case "claude":
        return <ClaudeToolCard {...commonProps} activeProviders={activeProviders} modelMappings={modelMappings[toolId] || {}} onModelMappingChange={(a, t) => handleModelMappingChange(toolId, a, t)} hasActiveProviders={hasActiveProviders} cloudEnabled={cloudEnabled} />;
      case "codex":
        return <CodexToolCard {...commonProps} activeProviders={activeProviders} cloudEnabled={cloudEnabled} />;
      case "opencode":
        return <OpenCodeToolCard {...commonProps} activeProviders={activeProviders} cloudEnabled={cloudEnabled} />;
      case "cowork":
        return <CoworkToolCard {...commonProps} activeProviders={activeProviders} hasActiveProviders={hasActiveProviders} cloudEnabled={cloudEnabled} cloudUrl={CLOUD_URL} tunnelEnabled={tunnelEnabled} tunnelPublicUrl={tunnelPublicUrl} tailscaleEnabled={tailscaleEnabled} tailscaleUrl={tailscaleUrl} />;
      case "droid":
        return <DroidToolCard {...commonProps} activeProviders={activeProviders} hasActiveProviders={hasActiveProviders} cloudEnabled={cloudEnabled} />;
      case "openclaw":
        return <OpenClawToolCard {...commonProps} activeProviders={activeProviders} hasActiveProviders={hasActiveProviders} cloudEnabled={cloudEnabled} />;
      case "hermes":
        return <HermesToolCard {...commonProps} activeProviders={connections} />;
      case "pi":
        return <PiToolCard {...commonProps} activeProviders={connections} />;
      case "copilot":
        return <CopilotToolCard {...commonProps} activeProviders={activeProviders} cloudEnabled={cloudEnabled} />;
      case "cline":
        return <ClineToolCard {...commonProps} activeProviders={activeProviders} cloudEnabled={cloudEnabled} />;
      case "kilo":
        return <KiloToolCard {...commonProps} activeProviders={activeProviders} cloudEnabled={cloudEnabled} />;
      case "deepseek-tui":
        return <DeepSeekTuiToolCard {...commonProps} activeProviders={activeProviders} hasActiveProviders={hasActiveProviders} cloudEnabled={cloudEnabled} />;
      case "jcode":
        return <JcodeToolCard {...commonProps} activeProviders={activeProviders} hasActiveProviders={hasActiveProviders} cloudEnabled={cloudEnabled} />;
      case "grok-build":
        return <GrokBuildToolCard {...commonProps} activeProviders={activeProviders} hasActiveProviders={hasActiveProviders} cloudEnabled={cloudEnabled} />;
      default:
        return <DefaultToolCard key={`${toolId}:${commonProps.baseUrl}`} toolId={toolId} {...commonProps} activeProviders={activeProviders} cloudEnabled={cloudEnabled} tunnelEnabled={tunnelEnabled} />;
    }
  };

  // Guard removed/unknown tools (e.g. disabled Cowork) to avoid crash on direct URL.
  if (!tool) {
    return (
      <div className="integration-workspace integration-detail flex w-full min-w-0 flex-col gap-6">
        <Link href="/dashboard/cli-tools" className="integration-back-link inline-flex w-fit items-center gap-2 text-sm text-text-muted transition-colors hover:text-primary">
          <span aria-hidden="true" className="material-symbols-outlined text-[18px]">arrow_back</span>
          Back to CLI Tools
        </Link>
        <p className="text-sm text-text-muted">Tool not found or disabled.</p>
      </div>
    );
  }

  return (
    <div className="integration-workspace integration-detail flex w-full min-w-0 flex-col gap-6">
      <Link href="/dashboard/cli-tools" className="integration-back-link inline-flex w-fit items-center gap-2 text-sm text-text-muted transition-colors hover:text-primary">
        <span aria-hidden="true" className="material-symbols-outlined text-[18px]">arrow_back</span>
        Back to CLI Tools
      </Link>
      <div className="page-heading">
        <div className="min-w-0">
          <h1 className="page-title">{tool.name}</h1>
          <p className="page-description">{tool.description}</p>
          {release && (
            <a className="text-sm text-primary hover:underline" href={release.source} target="_blank" rel="noreferrer">
              Reviewed publisher release <span data-i18n-skip="true">{release.version}</span>
            </a>
          )}
        </div>
      </div>
      <div className="integration-detail-config min-w-0" aria-busy={loading}>
        {loading ? <div role="status" aria-label="Loading"><CardSkeleton /><CardSkeleton /></div> : renderToolCard()}
      </div>
    </div>
  );
}
