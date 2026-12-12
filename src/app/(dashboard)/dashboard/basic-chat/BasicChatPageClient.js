"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import { Badge, Button } from "@/shared/components";
import { getModelsByProviderId, filterAdvertisedModels } from "@/shared/constants/models";
import { isAnthropicCompatibleProvider, isOpenAICompatibleProvider } from "@/shared/constants/providers";
import { isProviderCatalogModelSelectable } from "@/shared/utils/modelPickerFilter";
import { OPENAI_BLOCK, RESPONSES_ITEM } from "open-sse/translator/schema/blocks.js";

const STORAGE_KEYS = {
  sessions: "basic-chat.sessions",
  activeSessionId: "basic-chat.activeSessionId",
  activeProviderId: "basic-chat.activeProviderId",
  draft: "basic-chat.draft",
};

function createId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `chat_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function safeParse(value, fallback) {
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function textValue(value) {
  if (typeof value === "string") return value;
  if (value == null) return "";
  if (Array.isArray(value)) return value.map(textValue).filter(Boolean).join(" ");
  if (typeof value === "object") {
    if (typeof value.message === "string") return value.message;
    if (typeof value.error === "string") return value.error;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function humanize(value = "") {
  return String(value)
    .replace(/[-_]/g, " ")
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .trim() || "Unknown";
}

function formatRelativeTime(value) {
  if (!value) return "Now";
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) return "Now";
  const diffMinutes = Math.max(1, Math.round((Date.now() - time) / 60000));
  if (diffMinutes < 60) return `${diffMinutes}m`;
  const diffHours = Math.round(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h`;
  return `${Math.round(diffHours / 24)}d`;
}

function makeSessionTitle(text = "") {
  const normalized = textValue(text).replace(/\s+/g, " ").trim();
  if (!normalized) return "New chat";
  return normalized.length > 52 ? `${normalized.slice(0, 52).trimEnd()}…` : normalized;
}

function readContentText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(readContentText).join("");
  if (!value || typeof value !== "object") return "";
  if (typeof value.refusal === "string") return value.refusal;
  if (value.type === OPENAI_BLOCK.TEXT || value.type === RESPONSES_ITEM.INPUT_TEXT || value.type === RESPONSES_ITEM.OUTPUT_TEXT) {
    return typeof value.text === "string" ? value.text : "";
  }
  return "";
}

function buildMessageContent(message) {
  const text = readContentText(message.content);
  const attachments = Array.isArray(message.attachments) ? message.attachments : [];
  if (attachments.length === 0) return text;

  const content = [];
  if (text) content.push({ type: OPENAI_BLOCK.TEXT, text });
  for (const attachment of attachments) {
    if (!attachment?.dataUrl) continue;
    content.push({
      type: OPENAI_BLOCK.IMAGE_URL,
      image_url: { url: attachment.dataUrl, ...(attachment.detail ? { detail: attachment.detail } : {}) },
      ...(attachment.extraContent ? { extra_content: attachment.extraContent } : {}),
    });
  }
  return content.length > 0 ? content : text;
}

function readAssistantText(chunk) {
  if (!chunk || typeof chunk !== "object") return "";
  const choice = chunk.choices?.[0];
  const delta = choice?.delta || {};
  return [delta.content, choice?.message?.content, delta.refusal, choice?.message?.refusal, chunk.output_text, chunk.text]
    .map(readContentText).find(Boolean) || "";
}

function mergeAssistantImages(attachments, chunk) {
  const choice = chunk?.choices?.[0];
  const content = choice?.delta?.content ?? choice?.message?.content;
  const channel = choice?.delta?.images ?? choice?.message?.images;
  const images = Array.isArray(channel) && channel.length ? channel : Array.isArray(content)
    ? content.filter(part => part?.type === OPENAI_BLOCK.IMAGE_URL || part?.type === RESPONSES_ITEM.INPUT_IMAGE) : [];
  if (!images.length) return attachments;
  const incremental = Array.isArray(channel) && channel.length
    ? channel === choice?.delta?.images : content === choice?.delta?.content;

  const result = attachments.slice();
  const claimed = new Set();
  for (const image of images) {
    const descriptor = image?.image_url;
    const url = typeof image === "string" ? image : typeof descriptor === "string" ? descriptor : descriptor?.url || image?.url;
    if (typeof url !== "string" || !url) continue;
    if (!/^(?:https?:\/\/|data:image\/)/i.test(url)) throw new Error("Unsupported image URL in provider response.");
    const sourceId = typeof image.id === "string" ? image.id : undefined;
    const sourceIndex = Number.isInteger(image.index) && image.index >= 0 ? image.index : undefined;
    const existingIndex = result.findIndex((item, index) => {
      if (claimed.has(index)) return false;
      if (sourceId !== undefined && item.sourceId !== undefined) return item.sourceId === sourceId;
      if (sourceIndex !== undefined && item.sourceIndex !== undefined) return item.sourceIndex === sourceIndex;
      return !incremental && item.dataUrl === url;
    });
    const index = existingIndex === -1 ? result.length : existingIndex;
    result[index] = {
      ...result[index],
      id: result[index]?.id || createId(),
      name: typeof image.name === "string" ? image.name : result[index]?.name || `Generated image ${index + 1}`,
      type: url.match(/^data:([^;,]+)/i)?.[1] || "image/*",
      dataUrl: url,
      ...(sourceId !== undefined ? { sourceId } : {}),
      ...(sourceIndex !== undefined ? { sourceIndex } : {}),
      ...(descriptor?.detail ? { detail: descriptor.detail } : {}),
      ...(image.extra_content ? { extraContent: image.extra_content } : {}),
    };
    claimed.add(index);
  }
  return result;
}

async function fileToDataUrl(file) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function cloneSession(session) {
  return {
    ...session,
    messages: Array.isArray(session.messages) ? session.messages.map((message) => ({ ...message })) : [],
  };
}

function getProviderLabel(connection) {
  return connection?.name || humanize(connection?.provider || connection?.id || "provider");
}

function normalizeStaticModel(model, connection) {
  if (!model?.id) return null;
  return {
    id: `${connection.provider}/${model.id}`,
    requestModel: `${connection.provider}/${model.id}`,
    name: model.name || model.id,
    providerId: connection.provider,
    providerName: getProviderLabel(connection),
    source: "static",
  };
}

function normalizeLiveModel(model, connection) {
  const rawId = typeof model === "string" ? model : model?.id || model?.name || model?.model || "";
  if (!isProviderCatalogModelSelectable(connection.provider, model)) return null;

  const displayName = typeof model === "string"
    ? model
    : model?.name || model?.displayName || rawId;

  let requestModel = rawId;
  const isCompatible = isOpenAICompatibleProvider(connection.provider) || isAnthropicCompatibleProvider(connection.provider);
  if (isCompatible && !rawId.includes("/")) {
    requestModel = `${connection.provider}/${rawId}`;
  }

  return {
    id: requestModel,
    requestModel,
    name: displayName,
    providerId: connection.provider,
    providerName: getProviderLabel(connection),
    source: "live",
  };
}

function parseProviderModelsPayload(data) {
  if (Array.isArray(data?.models)) return data.models;
  if (Array.isArray(data?.data)) return data.data;
  if (Array.isArray(data?.results)) return data.results;
  if (Array.isArray(data)) return data;
  return [];
}

function dedupeModels(models) {
  const map = new Map();
  for (const model of models) {
    if (!model?.id) continue;
    if (!map.has(model.id)) map.set(model.id, model);
  }
  return Array.from(map.values());
}

export default function BasicChatPageClient() {
  const [providerGroups, setProviderGroups] = useState([]);
  const [loadingData, setLoadingData] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState("");
  const [activeProviderId, setActiveProviderId] = useState("");
  const [activeModelId, setActiveModelId] = useState("");
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState([]);
  const [isSending, setIsSending] = useState(false);
  const [streamingMessageId, setStreamingMessageId] = useState("");
  const [streamingText, setStreamingText] = useState("");
  const [isHydrated, setIsHydrated] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const fileInputRef = useRef(null);
  const abortRef = useRef(null);
  const initializedRef = useRef(false);
  const modelMenuRef = useRef(null);
  const historyMenuRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const storage = globalThis.localStorage;
        const saved = safeParse(storage.getItem(STORAGE_KEYS.sessions), []);
        const savedSessions = Array.isArray(saved) ? saved.map((session) => ({
          ...session,
          messages: Array.isArray(session.messages) ? session.messages : [],
        })) : [];
        const savedSessionId = storage.getItem(STORAGE_KEYS.activeSessionId) || "";
        const savedProviderId = storage.getItem(STORAGE_KEYS.activeProviderId) || "";
        const savedDraft = storage.getItem(STORAGE_KEYS.draft) || "";
        if (cancelled) return;
        setSessions(savedSessions);
        setActiveSessionId(savedSessionId);
        setActiveProviderId(savedProviderId);
        setDraft(savedDraft);
      } finally {
        if (!cancelled) setIsHydrated(true);
      }
    })().catch(() => {
      // Storage may be unavailable; the empty in-memory session remains usable.
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadData() {
      setLoadingData(true);
      setLoadError("");

      try {
        const providersRes = await fetch("/api/providers", { cache: "no-store" });
        const providersData = await providersRes.json().catch(() => ({}));
        const connections = Array.isArray(providersData.connections)
          ? providersData.connections.filter((connection) => connection?.isActive !== false)
          : [];

        if (connections.length === 0) {
          if (!cancelled) {
            setProviderGroups([]);
            setLoadError("No providers connected yet.");
          }
          return;
        }

        const providerMap = new Map();

        for (const connection of connections) {
          const providerId = connection.provider || connection.id;
          const providerName = getProviderLabel(connection);
          const providerType = isOpenAICompatibleProvider(providerId)
            ? "openai-compatible"
            : isAnthropicCompatibleProvider(providerId)
              ? "anthropic-compatible"
              : providerId;

          if (!providerMap.has(providerId)) {
            providerMap.set(providerId, {
              providerId,
              providerName,
              providerType,
              connections: [],
              models: [],
            });
          }

          const group = providerMap.get(providerId);
          group.providerName = group.providerName || providerName;
          group.providerType = group.providerType || providerType;
          group.connections.push(connection);

          const staticModels = filterAdvertisedModels(providerId, getModelsByProviderId(providerId))
            .map((model) => normalizeStaticModel(model, connection))
            .filter(Boolean);
          group.models.push(...staticModels);
        }

        const liveResults = await Promise.all(
          connections.map(async (connection) => {
            try {
              const response = await fetch(`/api/providers/${connection.id}/models`, { cache: "no-store" });
              const data = await response.json().catch(() => ({}));
              if (!response.ok) return { connection, models: [] };
              const models = parseProviderModelsPayload(data)
                .map((model) => normalizeLiveModel(model, connection))
                .filter(Boolean);
              return { connection, models };
            } catch {
              return { connection, models: [] };
            }
          })
        );

        for (const result of liveResults) {
          const providerId = result.connection.provider || result.connection.id;
          const group = providerMap.get(providerId);
          if (!group) continue;
          group.models.push(...result.models);
        }

        const normalized = Array.from(providerMap.values())
          .map((group) => ({
            ...group,
            models: dedupeModels(group.models).sort((a, b) => a.name.localeCompare(b.name)),
          }))
          .filter((group) => group.models.length > 0)
          .sort((a, b) => a.providerName.localeCompare(b.providerName));

        if (!cancelled) {
          setProviderGroups(normalized);
          if (normalized.length === 0) {
            setLoadError("Providers connected but no models available.");
          }
        }
      } catch (error) {
        if (!cancelled) {
          setLoadError(textValue(error?.message) || "Failed to load providers/models.");
          setProviderGroups([]);
        }
      } finally {
        if (!cancelled) setLoadingData(false);
      }
    }

    loadData();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(event.target)) {
        setModelMenuOpen(false);
      }
      if (historyMenuRef.current && !historyMenuRef.current.contains(event.target)) {
        setHistoryOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const modelIndex = useMemo(() => {
    const map = new Map();
    for (const group of providerGroups) {
      for (const model of group.models) {
        map.set(model.id, {
          ...model,
          providerId: group.providerId,
          providerName: group.providerName,
        });
      }
    }
    return map;
  }, [providerGroups]);

  const activeProviderGroup = useMemo(() => {
    return providerGroups.find((group) => group.providerId === activeProviderId) || providerGroups[0] || null;
  }, [providerGroups, activeProviderId]);

  const activeModel = useMemo(() => {
    if (activeModelId && modelIndex.has(activeModelId)) return modelIndex.get(activeModelId);
    if (activeSessionId) {
      const session = sessions.find((item) => item.id === activeSessionId);
      if (session?.modelId && modelIndex.has(session.modelId)) return modelIndex.get(session.modelId);
    }
    return activeProviderGroup?.models?.[0] || null;
  }, [activeModelId, modelIndex, activeProviderGroup, sessions, activeSessionId]);

  const currentSession = useMemo(() => sessions.find((session) => session.id === activeSessionId) || null, [sessions, activeSessionId]);
  const currentMessages = currentSession?.messages || [];
  const sessionItems = useMemo(() => [...sessions].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()), [sessions]);
  const canSend = !isSending && !!activeModel && (draft.trim().length > 0 || attachments.length > 0);

  useEffect(() => {
    if (!isHydrated) return;
    try {
      globalThis.localStorage.setItem(STORAGE_KEYS.sessions, JSON.stringify(sessions));
      globalThis.localStorage.setItem(STORAGE_KEYS.activeSessionId, activeSessionId);
      globalThis.localStorage.setItem(STORAGE_KEYS.activeProviderId, activeProviderId);
      globalThis.localStorage.setItem(STORAGE_KEYS.draft, draft);
    } catch {
      // Ignore storage errors.
    }
  }, [isHydrated, sessions, activeSessionId, activeProviderId, draft]);

  useEffect(() => {
    let cancelled = false;
    if (!isHydrated || loadingData || initializedRef.current) return () => { cancelled = true; };
    if (providerGroups.length === 0) return () => { cancelled = true; };

    const savedProvider = providerGroups.find((group) => group.providerId === activeProviderId) || providerGroups[0];
    const savedModel = activeModelId && modelIndex.has(activeModelId)
      ? modelIndex.get(activeModelId)
      : savedProvider.models[0];

    if (sessions.length > 0) {
      const session = sessions.find((item) => item.id === activeSessionId) || sessions[0];
      const sessionModel = session?.modelId && modelIndex.has(session.modelId)
        ? modelIndex.get(session.modelId)
        : savedModel;
      initializedRef.current = true;
      const nextSessionId = session.id;
      const nextProviderId = sessionModel?.providerId || savedProvider.providerId;
      const nextModelId = sessionModel?.id || savedModel.id;
      (async () => {
        if (cancelled) return;
        setActiveSessionId(nextSessionId);
        setActiveProviderId(nextProviderId);
        setActiveModelId(nextModelId);
      })();
      return () => { cancelled = true; };
    }

    const session = {
      id: createId(),
      title: "New chat",
      providerId: savedProvider.providerId,
      providerName: savedProvider.providerName,
      modelId: savedModel.id,
      modelName: savedModel.name,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    };

    initializedRef.current = true;
    const nextSession = session;
    const nextProviderId = savedProvider.providerId;
    const nextModelId = savedModel.id;
    (async () => {
      if (cancelled) return;
      setSessions([nextSession]);
      setActiveSessionId(nextSession.id);
      setActiveProviderId(nextProviderId);
      setActiveModelId(nextModelId);
    })();
    return () => { cancelled = true; };
  }, [isHydrated, loadingData, providerGroups, modelIndex, sessions, activeSessionId, activeProviderId, activeModelId]);

  const updateSession = (sessionId, updater) => {
    setSessions((prev) => prev.map((session) => (session.id === sessionId ? updater(cloneSession(session)) : session)));
  };

  const ensureSessionForModel = (model) => {
    if (!model) return null;
    return {
      id: createId(),
      title: "New chat",
      providerId: model.providerId,
      providerName: model.providerName,
      modelId: model.id,
      modelName: model.name,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    };
  };

  const handleNewChat = () => {
    if (!activeModel) return;
    const session = ensureSessionForModel(activeModel);
    if (!session) return;
    setSessions((prev) => [session, ...prev]);
    setActiveSessionId(session.id);
    setActiveProviderId(session.providerId);
    setActiveModelId(session.modelId);
    setDraft("");
    setAttachments([]);
    setStreamingMessageId("");
    setStreamingText("");
  };

  const handleSelectSession = (sessionId) => {
    const session = sessions.find((item) => item.id === sessionId);
    if (!session) return;
    setActiveSessionId(sessionId);
    setActiveProviderId(session.providerId || activeProviderId);
    setActiveModelId(session.modelId || activeModelId);
    setHistoryOpen(false);
  };

  const handleDeleteCurrentChat = () => {
    if (!activeSessionId) return;
    const nextSessions = sessions.filter((session) => session.id !== activeSessionId);
    const fallback = nextSessions[0] || null;
    setSessions(nextSessions);
    if (fallback) {
      setActiveSessionId(fallback.id);
      setActiveProviderId(fallback.providerId);
      setActiveModelId(fallback.modelId);
    } else {
      setActiveSessionId("");
      setActiveProviderId("");
      setActiveModelId("");
    }
  };

  const handleSelectProvider = (providerId) => {
    const group = providerGroups.find((item) => item.providerId === providerId);
    if (!group || group.models.length === 0) return;
    const nextModel = group.models[0];

    const current = sessions.find((session) => session.id === activeSessionId);
    if (current && current.messages.length > 0) {
      const session = ensureSessionForModel(nextModel);
      if (!session) return;
      setSessions((prev) => [session, ...prev]);
      setActiveSessionId(session.id);
    } else if (current) {
      setSessions((prev) => prev.map((item) => (item.id === current.id ? {
        ...item,
        providerId: group.providerId,
        providerName: group.providerName,
        modelId: nextModel.id,
        modelName: nextModel.name,
      } : item)));
      setActiveSessionId(current.id);
    }

    setActiveProviderId(group.providerId);
    setActiveModelId(nextModel.id);
    setModelMenuOpen(false);
  };

  const handleSelectModel = (modelId) => {
    const model = modelIndex.get(modelId);
    if (!model) return;

    const current = sessions.find((session) => session.id === activeSessionId);
    if (current && current.messages.length > 0) {
      const session = ensureSessionForModel(model);
      if (!session) return;
      setSessions((prev) => [session, ...prev]);
      setActiveSessionId(session.id);
    } else if (current) {
      setSessions((prev) => prev.map((item) => (item.id === current.id ? {
        ...item,
        providerId: model.providerId,
        providerName: model.providerName,
        modelId: model.id,
        modelName: model.name,
      } : item)));
      setActiveSessionId(current.id);
    } else {
      const session = ensureSessionForModel(model);
      if (!session) return;
      setSessions((prev) => [session, ...prev]);
      setActiveSessionId(session.id);
    }

    setActiveProviderId(model.providerId);
    setActiveModelId(model.id);
    setModelMenuOpen(false);
  };

  const handleAttachFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    if (files.length === 0) return;

    const images = files.filter((file) => file.type.startsWith("image/"));
    if (images.length === 0) {
      event.target.value = "";
      return;
    }

    const converted = await Promise.all(images.map(async (file) => ({
      id: createId(),
      name: file.name,
      type: file.type,
      size: file.size,
      dataUrl: await fileToDataUrl(file),
    })));

    setAttachments((prev) => [...prev, ...converted]);
    event.target.value = "";
  };

  const removeAttachment = (attachmentId) => {
    setAttachments((prev) => prev.filter((attachment) => attachment.id !== attachmentId));
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const finalizeSessionTitle = (sessionId, titleSeed) => {
    const title = makeSessionTitle(titleSeed);
    updateSession(sessionId, (session) => ({
      ...session,
      title: session.title === "New chat" ? title : session.title,
      updatedAt: new Date().toISOString(),
    }));
  };

  const sendMessage = async () => {
    const model = activeModel || activeProviderGroup?.models?.[0] || null;
    if (!model) return;

    const userText = draft.trim();
    if (!userText && attachments.length === 0) return;

    let sessionId = activeSessionId;
    let session = sessions.find((item) => item.id === sessionId);
    if (!session) {
      session = ensureSessionForModel(model);
      if (!session) return;
      sessionId = session.id;
      setSessions((prev) => [session, ...prev]);
      setActiveSessionId(sessionId);
    }

    const userMessage = {
      id: createId(),
      role: "user",
      content: userText,
      attachments: attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        type: attachment.type,
        dataUrl: attachment.dataUrl,
      })),
      createdAt: new Date().toISOString(),
    };

    const assistantMessageId = createId();
    const assistantMessage = {
      id: assistantMessageId,
      role: "assistant",
      content: "",
      createdAt: new Date().toISOString(),
      status: "streaming",
    };

    const nextMessages = [...(session.messages || []), userMessage, assistantMessage];
    setSessions((prev) => prev.map((item) => (item.id === sessionId ? {
      ...item,
      providerId: model.providerId,
      providerName: model.providerName,
      modelId: model.id,
      modelName: model.name,
      messages: nextMessages,
      updatedAt: new Date().toISOString(),
      title: item.title === "New chat" ? makeSessionTitle(userText) : item.title,
    } : item)));
    setDraft("");
    setAttachments([]);
    setIsSending(true);
    setStreamingMessageId(assistantMessageId);
    setStreamingText("");
    abortRef.current?.abort();
    abortRef.current = new AbortController();

    const requestMessages = nextMessages
      .filter((message) => !(message.role === "assistant" && message.id === assistantMessageId))
      .map((message) => ({
        role: message.role,
        content: buildMessageContent(message),
      }));

    try {
      const response = await fetch("/api/dashboard/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify({
          model: model.requestModel || model.id,
          messages: requestMessages,
          stream: true,
        }),
        signal: abortRef.current.signal,
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(textValue(errorData.error || errorData.message || `Request failed (${response.status})`));
      }

      const mediaType = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
      if (mediaType === "application/json") {
        const data = await response.json();
        if (data?.error) throw new Error(textValue(data.error));
        if (!data?.choices?.some(choice => choice?.message || choice?.delta) &&
            typeof data?.output_text !== "string" && typeof data?.text !== "string") {
          throw new Error("Provider returned no valid chat completion.");
        }
        const content = readAssistantText(data);
        const images = mergeAssistantImages([], data);
        updateSession(sessionId, (currentSession) => ({
          ...currentSession,
          messages: currentSession.messages.map((message) => (message.id === assistantMessageId ? { ...message, content, attachments: images, status: "done" } : message)),
          updatedAt: new Date().toISOString(),
        }));
        finalizeSessionTitle(sessionId, userText);
        return;
      }
      if (mediaType !== "text/event-stream") throw new Error("Unexpected provider response type.");

      const reader = response.body?.getReader();
      if (!reader) throw new Error("Provider returned an empty response body.");
      const decoder = new TextDecoder();
      let buffer = "";
      let eventData = [];
      let eventType = "";
      let protocolSeen = false;
      let completionSeen = false;
      let assistantText = "";
      let assistantAttachments = [];

      const applyEvent = () => {
        const payload = eventData.join("\n").trim();
        const type = eventType;
        eventData = [];
        eventType = "";
        if (!payload) return;
        if (payload === "[DONE]") {
          completionSeen = true;
          return;
        }
        let chunk;
        try {
          chunk = JSON.parse(payload);
        } catch {
          throw new Error("Invalid JSON in streaming response.");
        }
        if (type === "error" || chunk?.type === "error" || chunk?.error) {
          const message = typeof chunk?.error === "string" ? chunk.error
            : chunk?.error?.message || chunk?.message || "Provider stream returned an error.";
          throw new Error(typeof message === "string" ? message : "Provider stream returned an error.");
        }
        if (Array.isArray(chunk?.choices)) {
          for (const choice of chunk.choices) {
            if (choice?.delta || choice?.message || typeof choice?.text === "string") protocolSeen = true;
            if (choice?.finish_reason != null) {
              if (choice.finish_reason === "error") throw new Error("Provider stream returned an error.");
              protocolSeen = true;
              completionSeen = true;
            }
          }
        }
        if (chunk?.usage && [chunk.usage.prompt_tokens, chunk.usage.completion_tokens, chunk.usage.total_tokens].some(Number.isFinite)) protocolSeen = true;
        const text = readAssistantText(chunk);
        const images = mergeAssistantImages(assistantAttachments, chunk);
        if (!text && images === assistantAttachments) return;
        assistantText += text;
        assistantAttachments = images;
        setStreamingText(assistantText);
        updateSession(sessionId, (currentSession) => ({
          ...currentSession,
          messages: currentSession.messages.map((message) => (message.id === assistantMessageId ? { ...message, content: assistantText, attachments: assistantAttachments, status: "streaming" } : message)),
          updatedAt: new Date().toISOString(),
        }));
      };
      const applyLine = (line) => {
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!line) applyEvent();
        else if (line.startsWith("data:")) eventData.push(line.slice(5).replace(/^ /, ""));
        else if (line.startsWith("event:")) eventType = line.slice(6).trim();
      };

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          // Scan only newly decoded bytes, not an ever-growing base64 image line.
          const lines = decoder.decode(value, { stream: true }).split("\n");
          lines[0] = buffer + lines[0];
          buffer = lines.pop() || "";
          for (const line of lines) applyLine(line);
        }
        buffer += decoder.decode();
        if (buffer) applyLine(buffer);
        applyEvent();
        if (!protocolSeen) throw new Error("Provider returned no valid chat completion.");
        if (!completionSeen) throw new Error("Provider stream ended before completion.");
      } catch (error) {
        // Preserve the response failure if cancelling its stream also fails.
        await reader.cancel().catch(() => {});
        throw error;
      } finally {
        reader.releaseLock();
      }

      updateSession(sessionId, (currentSession) => ({
        ...currentSession,
        messages: currentSession.messages.map((message) => (message.id === assistantMessageId ? { ...message, content: assistantText, attachments: assistantAttachments, status: "done" } : message)),
        updatedAt: new Date().toISOString(),
      }));
      finalizeSessionTitle(sessionId, userText);
    } catch (error) {
      if (error.name !== "AbortError") {
        const errorText = textValue(error?.message || error);
        updateSession(sessionId, (currentSession) => ({
          ...currentSession,
          messages: currentSession.messages.map((message) => (message.id === assistantMessageId ? { ...message, content: message.content || `Error: ${errorText}`, status: "error" } : message)),
          updatedAt: new Date().toISOString(),
        }));
        setLoadError(errorText || "Failed to send message.");
      }
    } finally {
      setIsSending(false);
      setStreamingMessageId("");
      setStreamingText("");
      abortRef.current = null;
    }
  };

  const handleKeyDown = (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (canSend) sendMessage();
    }
  };

  const modelLabel = activeModel ? `${activeModel.name}` : "Select model";
  const modelSubLabel = activeModel ? activeModel.requestModel : "Choose from connected providers";

  return (
    <div className="relative flex-1 flex flex-col h-full min-h-0 min-w-0 basic-chat-workspace bg-bg text-text-main overflow-hidden">
      <div className="relative mx-auto flex flex-1 h-full min-h-0 w-full max-w-none flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-subtle bg-surface px-4 py-3 lg:px-6">
          <div ref={modelMenuRef} className="relative min-w-0">
            <button
              type="button"
              aria-expanded={modelMenuOpen}
              onClick={() => setModelMenuOpen((value) => !value)}
              className="flex items-center gap-3 max-w-full rounded-[10px] border border-border-subtle bg-surface px-3 py-2.5 text-left transition hover:bg-surface-3"
            >
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="max-w-[40vw] truncate text-sm font-semibold text-text-main">{modelLabel}</span>
                  <span className="material-symbols-outlined text-[18px] text-text-main">expand_more</span>
                </div>
                <p className="max-w-[40vw] truncate text-xs text-text-muted">{modelSubLabel}</p>
              </div>
            </button>

            {modelMenuOpen ? (
              <div className="absolute left-0 top-[calc(100%+10px)] z-30 w-[min(520px,calc(100vw-2rem))] overflow-hidden rounded-[20px] border border-border-subtle bg-surface shadow-elevated">
                <div className="border-b border-border-subtle px-4 py-3">
                  <p className="text-xs uppercase tracking-[0.22em] text-text-muted">Models</p>
                  <p className="text-sm text-text-main">Only from connected providers</p>
                </div>
                <div className="max-h-[60vh] overflow-y-auto p-2 custom-scrollbar">
                  {providerGroups.map((group) => (
                    <div key={group.providerId} className="mb-2 rounded-[16px] border border-border-subtle bg-bg p-2">
                      <div className="flex items-center justify-between px-2 py-2">
                        <p className="text-sm font-semibold text-text-main">{group.providerName}</p>
                        <Badge size="sm" variant="default">{group.models.length}</Badge>
                      </div>
                      <div className="grid gap-2 sm:grid-cols-2">
                        {group.models.map((model) => {
                          const isActive = model.id === activeModelId;
                          return (
                            <button
                              key={model.id}
                              type="button"
                              onClick={() => handleSelectModel(model.id)}
                              className={`rounded-[14px] border px-3 py-3 text-left transition ${isActive ? "border-primary/40 bg-primary/8" : "border-border-subtle bg-surface-2 hover:bg-surface-3"}`}
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <p className="truncate text-sm font-medium text-text-main">{model.name}</p>
                                  <p className="truncate text-[11px] text-text-muted">{model.requestModel}</p>
                                </div>
                                {isActive ? <span className="material-symbols-outlined text-[18px] text-primary">check_circle</span> : null}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setHistoryOpen((value) => !value)}
              className="max-w-full rounded-[10px] border border-border-subtle bg-surface px-3 py-2.5 text-sm text-text-main transition hover:bg-surface-3"
            >
              History
            </button>
            <Button variant="ghost" size="sm" icon="delete" onClick={handleDeleteCurrentChat} disabled={!activeSessionId || sessions.length === 0}>
              Clear
            </Button>
          </div>
        </div>

        {historyOpen ? (
          <div ref={historyMenuRef} className="absolute right-4 top-[72px] z-20 w-[min(360px,calc(100vw-2rem))] rounded-[20px] border border-border-subtle bg-surface p-2 shadow-elevated lg:right-6">
            <div className="px-3 py-2">
              <p className="text-xs uppercase tracking-[0.22em] text-text-muted">Recent chats</p>
            </div>
            <div className="max-h-[48vh] space-y-2 overflow-y-auto p-1 custom-scrollbar">
              {sessionItems.length === 0 ? (
                <div className="rounded-[16px] border border-dashed border-border bg-surface-2 p-4 text-sm text-text-muted">
                  No conversations yet.
                </div>
              ) : sessionItems.map((session) => {
                const isActive = session.id === activeSessionId;
                const latestMessage = [...(session.messages || [])].reverse().find((message) => message.role === "user") || session.messages?.[0];
                return (
                  <button
                    key={session.id}
                    type="button"
                    onClick={() => handleSelectSession(session.id)}
                    className={`w-full rounded-[16px] border px-3 py-3 text-left transition ${isActive ? "border-primary/40 bg-primary/8" : "border-border-subtle bg-surface-2 hover:bg-surface-3"}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-text-main">{session.title}</p>
                        <p className="mt-1 truncate text-xs text-text-muted">{textValue(latestMessage?.content) || "Empty chat"}</p>
                      </div>
                      <span className="text-[10px] text-text-muted shrink-0">{formatRelativeTime(session.updatedAt)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        {loadError ? (
          <div className="mt-4 rounded-[18px] border border-red-500/20 bg-red-500/10 px-4 py-3 text-red-700 dark:text-red-300">
            <div className="flex items-start gap-3">
              <span className="material-symbols-outlined text-[20px]">error</span>
              <p className="text-sm leading-6">{loadError}</p>
            </div>
          </div>
        ) : null}

        <div className="flex flex-1 flex-col min-h-0">
          <div className="flex-1 overflow-y-auto py-4 custom-scrollbar">
            {currentMessages.length === 0 ? (
              <div className="flex min-h-[50vh] items-center justify-center px-4 text-center">
                <div className="max-w-xl space-y-4">
                  <div className="mx-auto flex size-16 items-center justify-center rounded-[20px] border border-border-subtle bg-surface-2 text-text-main">
                    <span className="material-symbols-outlined text-[30px]">chat</span>
                  </div>
                  <div className="space-y-2">
                    <h2 className="text-2xl font-semibold text-text-main">Start a conversation</h2>
                    <p className="text-sm leading-6 text-text-muted">
                      Simple chat interface to interact with any AI model from connected providers. Select a model and start chatting!
                    </p>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="mx-auto flex w-full max-w-[840px] flex-col gap-4 px-4">
              {currentMessages.map((message) => {
                const isUser = message.role === "user";
                const isAssistant = message.role === "assistant";
                const isStreaming = isAssistant && message.id === streamingMessageId && message.status === "streaming";
                const content = readContentText(message.content) || (isStreaming ? streamingText : "");

                return (
                  <div key={message.id} className={`flex w-full ${isUser ? "justify-end" : "justify-start"} mb-6`}>
                    <div className={`max-w-[min(88%,42rem)] ${isUser ? "rounded-[16px] bg-surface-2 px-5 py-3.5 text-text-main" : "text-text-main"}`}>
                      <div className="mb-1 flex items-center justify-between gap-3">
                        <span className="text-xs font-semibold">{isUser ? "You" : activeModel?.name || "Assistant"}</span>
                      </div>

                      {message.attachments?.length ? (
                        <div className="mb-3 mt-2 grid w-80 max-w-full grid-cols-2 gap-2 sm:grid-cols-3">
                          {message.attachments.map((attachment) => (
                            <a key={attachment.id} href={attachment.dataUrl} target="_blank" rel="noreferrer" className="relative block h-28 w-full overflow-hidden rounded-[18px] border border-border-subtle bg-bg">
                              <Image src={attachment.dataUrl} alt={attachment.name} fill unoptimized sizes="(max-width: 768px) 50vw, 33vw" className="object-cover" />
                            </a>
                          ))}
                        </div>
                      ) : null}

                      <div className="whitespace-pre-wrap break-words text-[15px] leading-7">
                        {content}
                        {isAssistant && isStreaming && !streamingText ? <span className="inline-block animate-pulse">▋</span> : null}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="shrink-0 pt-2">
            {attachments.length > 0 ? (
              <div className="mx-auto mb-3 flex w-full max-w-[840px] flex-wrap gap-2 px-4">
                {attachments.map((attachment) => (
                  <div key={attachment.id} className="flex items-center gap-2 rounded-full border border-border-subtle bg-surface-2 px-3 py-2">
                    <span className="text-xs text-text-main max-w-[12rem] truncate">{attachment.name}</span>
                    <button type="button" onClick={() => removeAttachment(attachment.id)} className="text-text-muted hover:text-text-main" aria-label="Remove attachment">
                      <span className="material-symbols-outlined text-[18px]">close</span>
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="mx-auto w-full max-w-[840px] px-4 pb-2">
              <div className="rounded-[16px] border border-border bg-surface px-3 pt-3 pb-2 shadow-soft ring-1 ring-border-subtle">
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder="Message AI"
                  rows={1}
                  className="w-full resize-none bg-transparent px-2 text-[15px] leading-6 text-text-main outline-none placeholder:text-text-subtle custom-scrollbar max-h-[25vh] overflow-y-auto"
                />

                <div className="mt-2 flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <button type="button" aria-label="Attach images" onClick={() => fileInputRef.current?.click()} disabled={!activeModel || loadingData} className="p-2 text-text-muted hover:text-text-main transition rounded-full hover:bg-surface-2">
                      <span className="material-symbols-outlined text-[20px]">attach_file</span>
                    </button>
                    <input ref={fileInputRef} type="file" accept="image/*" multiple className="hidden" onChange={handleAttachFiles} />
                    <span className="text-xs font-medium text-text-muted truncate max-w-[120px]">{activeModel ? activeModel.name : "No model"}</span>
                  </div>

                  <div className="flex min-w-0 items-center gap-2">
                    {isSending ? (
                      <button type="button" aria-label="Stop" onClick={handleStop} className="p-2 text-text-main bg-surface-3 hover:bg-surface-3 transition rounded-[10px] min-h-11 min-w-11 flex items-center justify-center">
                        <span className="material-symbols-outlined text-[16px]">stop</span>
                      </button>
                    ) : null}
                    <button type="button" aria-label="Send" onClick={sendMessage} disabled={!canSend} className={`min-h-11 min-w-11 rounded-[10px] flex items-center justify-center transition ${canSend ? 'bg-primary text-[var(--color-on-primary)] hover:bg-primary-hover' : 'bg-surface-3 text-text-muted cursor-not-allowed'}`}>
                      <span className="material-symbols-outlined text-[16px]">arrow_upward</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <p className="mx-auto mt-2 max-w-[840px] px-4 pb-4 text-center text-[11px] text-text-muted">
            Model list is filtered from connected providers.
          </p>
        </div>
      </div>
    </div>
  );
}
