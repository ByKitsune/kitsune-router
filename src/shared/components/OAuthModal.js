"use client";

import { useState, useEffect, useRef, useCallback, useSyncExternalStore } from "react";
import PropTypes from "prop-types";
import { googleOAuthProfile } from "open-sse/config/googleOAuth.js";
import { Modal, Button, Input } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";

// Location is immutable for this modal session. The server snapshot is also
// used for the hydration pass; React then reads the browser snapshot directly.
const subscribeLocation = () => () => {};
const getLocationSnapshot = () => window.location.origin;
const getServerLocationSnapshot = () => "";

// Providers using fixed or dynamic loopback callback listeners.
// Browser OAuth: popup → auto callback → auto exchange → poll-status.
const PROXY_OAUTH_PROVIDERS = new Set(["trae", "windsurf", "zed", "codex", "xai"]);
const DEVICE_PROVIDERS = new Set(["github", "kiro", "kimi", "kimi-coding", "kilocode", "codebuddy-cn", "codebuddy-intl", "qoder", "grok-cli"]);

function post(provider, action, data, signal) {
  return fetch(`/api/oauth/${provider}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
    signal,
    keepalive: action === "stop-proxy",
  });
}

function stopLogin(flow) {
  if (!flow) return;
  flow.controller.abort();
  clearTimeout(flow.timer);
  try { if (flow.popup && !flow.popup.closed) flow.popup.close(); } catch { /* Detached or isolated popup. */ }
  const auth = flow.auth;
  if (!auth || flow.stopSent) return;
  flow.stopSent = true;
  const data = { state: auth.state };
  if (googleOAuthProfile(flow.provider)) {
    data.redirectUri = auth.redirectUri;
    data.codeVerifier = auth.codeVerifier;
  }
  void post(flow.provider, "stop-proxy", data).catch(() => {});
}

function deviceDetails(provider, data) {
  if (provider === "kiro") return {
    _clientId: data._clientId, _clientSecret: data._clientSecret, _region: data._region,
    _authMethod: data._authMethod, _startUrl: data._startUrl,
  };
  if (provider === "qoder") return {
    _qoderNonce: data._qoderNonce, _qoderMachineId: data._qoderMachineId, _qoderVerifier: data.codeVerifier,
  };
  if (provider === "kimi" || provider === "kimi-coding") return { _kimiDeviceId: data._kimiDeviceId };
  return null;
}

function browserUrl(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return false;
  const url = new URL(value);
  return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password;
}

// Providers offering a paste-token fallback (import-token flow).
// UX warns if the IDE (which issues the token) is not installed.
const PASTE_TOKEN_PROVIDERS = {
  trae: {
    label: "Cloud-IDE-JWT",
    instructions:
      "Sign in at trae.ai (or solo.trae.ai), open DevTools → Network, copy the Cloud-IDE-JWT token from any request's Authorization header (~14-day lifetime).",
    placeholder: "Paste Cloud-IDE-JWT here...",
    ideName: "Trae",
    ideOptional: true, // token can be grabbed from DevTools without the IDE
  },
  windsurf: {
    label: "Windsurf API key",
    instructions:
      "In the Windsurf/VS Code IDE, run the \"Windsurf: Provide Auth Token\" command, then copy the displayed sk-ws-... key.",
    placeholder: "Paste sk-ws-... key here...",
    ideName: "Windsurf",
    ideOptional: false,
  },
};

/**
 * OAuth Modal Component
 * - Localhost: Auto callback via popup message
 * - Remote: Manual paste callback URL
 */
export default function OAuthModal({ isOpen, provider, providerInfo, onSuccess, onClose, oauthMeta, idcConfig }) {
  const [step, setStep] = useState("waiting"); // waiting | input | success | error
  const [authData, setAuthData] = useState(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [error, setError] = useState(null);
  const [isDeviceCode, setIsDeviceCode] = useState(false);
  const [deviceData, setDeviceData] = useState(null);
  const [polling, setPolling] = useState(false);
  // trae/windsurf: choose between browser OAuth (proxy) and paste-token (import)
  const [authMode, setAuthMode] = useState("browser"); // "browser" | "paste-token"
  const [pasteToken, setPasteToken] = useState("");
  const [ideStatus, setIdeStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const flowRef = useRef(null);
  const onSuccessRef = useRef(onSuccess);
  const startRef = useRef(null);
  const { copied, copy } = useCopyToClipboard();
  const locationOrigin = useSyncExternalStore(subscribeLocation, getLocationSnapshot, getServerLocationSnapshot);
  const placeholderUrl = `${authData?.redirectUri || `${locationOrigin}/callback`}?code=...`;

  const complete = useCallback((flow, failure) => {
    if (flow.controller.signal.aborted || flowRef.current !== flow) return;
    stopLogin(flow);
    setPolling(false);
    setBusy(false);
    setCallbackUrl("");
    setPasteToken("");
    setAuthData(null);
    setDeviceData(null);
    setError(failure || null);
    setStep(failure ? "error" : "success");
    if (!failure) onSuccessRef.current?.();
  }, []);

  const submit = useCallback(async (flow, body, action = "exchange") => {
    if (!flow || flow !== flowRef.current || flow.busy || flow.controller.signal.aborted) return;
    flow.busy = true;
    setBusy(true);
    setError(null);
    const { signal } = flow.controller;
    try {
      const res = await post(flow.provider, action, body, signal);
      const data = await res.json();
      if (signal.aborted) return;
      if (res.ok && data.success === true) return complete(flow);
      if (data.code === "callback_claimed" && flow.auth?.serverSide) {
        // The loopback request won; let its poll report the authoritative result.
        return;
      }
      if (data.code === "invalid_callback") {
        flow.busy = false;
        setBusy(false);
        setError(data.error);
        return;
      }
      complete(flow, data.error?.message || data.error || "Authentication failed");
    } catch {
      complete(flow, "Could not complete sign-in. Check the connection and try again.");
    }
  }, [complete]);

  const poll = useCallback((flow, device) => {
    const { signal } = flow.controller;
    const data = flow.auth;
    let interval = device && Number.isFinite(device.interval) && device.interval > 0 ? device.interval * 1000 : device ? 5000 : 1500;
    const lifetime = device ? (Number.isFinite(device.expires_in) && device.expires_in > 0 ? device.expires_in * 1000 : 120000) : 300000;
    const deadline = Date.now() + lifetime;
    const body = device ? {
      deviceCode: device.device_code, codeVerifier: device.codeVerifier, extraData: deviceDetails(flow.provider, device),
    } : { state: data.state };
    const tick = async () => {
      if (signal.aborted) return;
      if (Date.now() >= deadline) return complete(flow, "Authorization timeout");
      try {
        const res = await post(flow.provider, device ? "poll" : "poll-status", body, signal);
        const reply = await res.json();
        if (signal.aborted) return;
        if (!res.ok) return complete(flow, reply.error?.message || reply.error || "Authentication failed");
        if (device) {
          if (reply.success === true) return complete(flow);
          if (!reply.pending) return complete(flow, reply.error === "expired_token" ? "Authorization expired" : "Authorization failed or was declined");
          if (reply.error === "slow_down") interval += 5000;
        } else {
          if (reply.status === "done") return complete(flow);
          if (reply.status === "error") return complete(flow, reply.error || "Authentication failed");
          if (reply.status === "unknown" && !flow.busy) return complete(flow, "This login has expired. Start a new login.");
        }
      } catch {
        if (signal.aborted) return;
        if (device) return complete(flow, "Unable to check device authorization");
      }
      flow.timer = setTimeout(tick, Math.min(interval, deadline - Date.now()));
    };
    flow.timer = setTimeout(tick, Math.min(interval, lifetime));
  }, [complete]);

  const startOAuthFlow = async (mode = "browser") => {
    stopLogin(flowRef.current);
    const flow = { provider, controller: new AbortController() };
    flowRef.current = flow;
    const { signal } = flow.controller;
    const device = DEVICE_PROVIDERS.has(provider);
    setStep(mode === "browser" ? "waiting" : "input");
    setAuthMode(mode);
    setAuthData(null);
    setDeviceData(null);
    setIsDeviceCode(device);
    setPolling(false);
    setBusy(false);
    setError(null);
    setCallbackUrl("");
    setPasteToken("");
    setIdeStatus(null);
    if (mode === "paste-token") {
      try {
        const res = await fetch(`/api/oauth/${provider}/ide-status`, { signal });
        const status = await res.json();
        if (!signal.aborted && res.ok) setIdeStatus(status);
      } catch { /* Detection is optional. */ }
      return;
    }
    try {
      const proxy = PROXY_OAUTH_PROVIDERS.has(provider);
      const url = new URL(`/api/oauth/${provider}/${device ? "device-code" : "authorize"}`, window.location.origin);
      if (device) {
        if (provider === "kiro" && idcConfig?.startUrl) {
          url.searchParams.set("start_url", idcConfig.startUrl);
          if (idcConfig.region) url.searchParams.set("region", idcConfig.region);
          url.searchParams.set("auth_method", "idc");
        }
      } else if (!proxy) {
        const appPort = window.location.port || (window.location.protocol === "https:" ? "443" : "80");
        url.searchParams.set("redirect_uri", `http://localhost:${appPort}/callback`);
        // The client secret belongs only in the exchange POST.
        if (oauthMeta?.baseUrl) url.searchParams.set("baseUrl", oauthMeta.baseUrl);
        if (oauthMeta?.clientId) url.searchParams.set("clientId", oauthMeta.clientId);
      }
      const res = proxy ? await post(provider, "start-proxy", {}, signal) : await fetch(url, { cache: "no-store", signal });
      const data = await res.json();
      if (!res.ok) return complete(flow, data.error?.message || data.error || "Unable to start sign-in");
      if (device) {
        if (signal.aborted) return;
        const verifyUrl = data.verification_uri_complete || data.verification_uri;
        if (!browserUrl(verifyUrl) || !data.device_code) return complete(flow, "Missing device verification URL or code");
        setDeviceData(data);
        setPolling(true);
        window.open(verifyUrl, "_blank", "noopener,noreferrer");
        poll(flow, data);
        return;
      }
      flow.auth = data;
      if (signal.aborted) return stopLogin(flow);
      if (!data.state || !data.codeVerifier || !browserUrl(data.authUrl) || !browserUrl(data.redirectUri)) {
        return complete(flow, "Invalid sign-in information. Please try again.");
      }
      setAuthData(data);
      if (data.serverSide) poll(flow, null);
      const local = ["localhost", "127.0.0.1"].includes(window.location.hostname);
      if (proxy || local) flow.popup = window.open(data.authUrl, "_blank", "width=600,height=700");
      else window.open(data.authUrl, "_blank", "noopener,noreferrer");
      if (!flow.popup || (proxy && !data.serverSide)) setStep("input");
    } catch {
      complete(flow, "Could not start sign-in. Check the connection and try again.");
    }
  };

  useEffect(() => {
    onSuccessRef.current = onSuccess;
    startRef.current = startOAuthFlow;
  });

  useEffect(() => {
    if (!isOpen || !provider) return;
    let cancelled = false;
    // The StrictMode probe unmounts before this task starts. Never open two
    // windows, or let a late opener claim another modal's listener.
    queueMicrotask(() => { if (!cancelled) void startRef.current(); });
    return () => {
      cancelled = true;
      stopLogin(flowRef.current);
      flowRef.current = null;
    };
  }, [isOpen, provider]);

  useEffect(() => {
    if (!isOpen || !authData || PROXY_OAUTH_PROVIDERS.has(provider)) return;
    const flow = flowRef.current;
    if (!flow || flow.auth !== authData) return;
    const redirect = new URL(authData.redirectUri);
    const stateless = provider === "cline" || provider === "clinepass";
    const handleCallback = (data, acknowledge) => {
      if (!data || typeof data.fullUrl !== "string" || flow.controller.signal.aborted) return;
      if (data.state !== authData.state && !(stateless && data.state == null)) return;
      if (!URL.canParse(data.fullUrl)) return;
      const url = new URL(data.fullUrl);
      if (url.origin !== redirect.origin || url.pathname !== redirect.pathname || url.username || url.password || url.hash) return;
      if (!["code", "token", "error"].some(key => url.searchParams.has(key))) return;
      if (url.searchParams.get("state") !== data.state) return;
      acknowledge({ type: "oauth_callback_received", state: data.state });
      void submit(flow, { callbackUrl: data.fullUrl, state: authData.state, codeVerifier: authData.codeVerifier,
        redirectUri: authData.redirectUri, ...(oauthMeta ? { meta: oauthMeta } : {}) });
    };
    const handleMessage = event => {
      if (event.origin !== redirect.origin || !flow.popup || event.source !== flow.popup || event.data?.type !== "oauth_callback") return;
      handleCallback(event.data.data, message => event.source.postMessage(message, redirect.origin));
    };
    window.addEventListener("message", handleMessage);
    // Only the actual popup can authenticate a provider that omits state.
    let channel;
    if (!stateless && typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(`oauth_callback:${authData.state}`);
        channel.onmessage = event => handleCallback(event.data, message => channel.postMessage(message));
      } catch { /* Storage restrictions can disable BroadcastChannel. */ }
    }
    return () => {
      window.removeEventListener("message", handleMessage);
      channel?.close();
    };
  }, [isOpen, provider, authData, oauthMeta, submit]);

  const handleManualSubmit = () => {
    const flow = flowRef.current;
    if (authMode === "paste-token") return submit(flow, { code: pasteToken.trim() });
    if (!flow || flow.auth !== authData || !authData) return;
    const input = callbackUrl.trim();
    if (provider === "codex" && /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(input)) return submit(flow, { code: input });
    const raw = !input.includes("://") && !/[?&#]/.test(input) && !/^[\w.-]+=/.test(input);
    if (provider === "xai" && raw) return submit(flow, { code: input, state: authData.state }, "manual-code");
    return submit(flow, {
      ...(provider === "kimchi" && raw ? { code: input } : { callbackUrl: input }),
      state: authData.state, codeVerifier: authData.codeVerifier, redirectUri: authData.redirectUri,
      ...(oauthMeta ? { meta: oauthMeta } : {}),
    });
  };

  const handleClose = () => {
    stopLogin(flowRef.current);
    setCallbackUrl("");
    setPasteToken("");
    setAuthData(null);
    setDeviceData(null);
    onClose();
  };

  if (!provider || !providerInfo) return null;
  const isXaiProvider = provider === "xai";
  const isKimchiProvider = provider === "kimchi";
  const deviceLoginUrl = deviceData?.verification_uri_complete || deviceData?.verification_uri || "";
  const modalTitle = isXaiProvider ? "Connect Grok Build OAuth" : `Connect ${providerInfo.name}`;
  const manualPlaceholder = isXaiProvider
    ? "http://127.0.0.1:56121/callback?code=... or copied code"
    : isKimchiProvider
      ? `${placeholderUrl.replace("code=...", "token=...")} or copied token`
      : provider === "zed"
        ? `${authData?.redirectUri || ""}?user_id=...&access_token=...`
        : placeholderUrl;

  return (
    <Modal isOpen={isOpen} title={modalTitle} onClose={handleClose} size="lg">
      <div className="flex flex-col gap-4">
        {PASTE_TOKEN_PROVIDERS[provider] && (step === "waiting" || step === "input") && (
          <>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy || authMode === "browser"}
                  onClick={() => startOAuthFlow()}
                  className={`flex-1 rounded-lg border px-3 py-2 text-sm transition-colors ${authMode === "browser" ? "border-primary bg-primary/10 text-primary" : "border-border text-text-muted hover:text-primary"}`}
                >
                  🌐 Sign in with browser
                </button>
                <button
                  type="button"
                  disabled={busy || authMode === "paste-token"}
                  onClick={() => startOAuthFlow("paste-token")}
                  className={`flex-1 rounded-lg border px-3 py-2 text-sm transition-colors ${authMode === "paste-token" ? "border-primary bg-primary/10 text-primary" : "border-border text-text-muted hover:text-primary"}`}
                >
                  🔑 Paste token
                </button>
              </div>

            {authMode === "paste-token" && (
              <div className="space-y-3">
                {ideStatus && !ideStatus.installed && (
                  <div className={`px-3 py-2 rounded-lg text-sm ${PASTE_TOKEN_PROVIDERS[provider].ideOptional ? "bg-blue-500/10 text-blue-700 dark:text-blue-300" : "bg-yellow-500/10 text-yellow-700 dark:text-yellow-300"}`}>
                    {PASTE_TOKEN_PROVIDERS[provider].ideName} IDE not detected.
                    {PASTE_TOKEN_PROVIDERS[provider].ideOptional
                      ? " You can still grab the token from DevTools."
                      : ` Install ${PASTE_TOKEN_PROVIDERS[provider].ideName} IDE to get the token, or use "Sign in with browser".`}
                  </div>
                )}
                <p className="text-sm text-text-muted">{PASTE_TOKEN_PROVIDERS[provider].instructions}</p>
                <Input
                  value={pasteToken}
                  type="password"
                  autoComplete="off"
                  aria-label={PASTE_TOKEN_PROVIDERS[provider].label}
                  onChange={(e) => setPasteToken(e.target.value)}
                  placeholder={PASTE_TOKEN_PROVIDERS[provider].placeholder}
                  className="font-mono text-xs"
                />
                <div className="flex gap-2">
                  <Button onClick={handleManualSubmit} fullWidth disabled={busy || !pasteToken.trim()}>{busy ? "Connecting…" : "Connect"}</Button>
                  <Button onClick={handleClose} variant="ghost" fullWidth>Cancel</Button>
                </div>
              </div>
            )}
          </>
        )}

        {/* Never hide the manual path just because a server-side listener bound:
            the browser may be on a different machine or outside the container. */}
        {(step === "waiting" || step === "input") && !isDeviceCode && authMode === "browser" && (
          <>
            {/* Option A: Auto via popup */}
            <div className="flex items-center gap-2 px-3 py-2 border border-border rounded-lg bg-sidebar/50">
              <span className="material-symbols-outlined text-base text-primary animate-spin">
                progress_activity
              </span>
              <span className="text-sm">
                {busy ? "Connecting…" : step === "input" ? "Complete sign-in in your browser" : isXaiProvider ? "Waiting for Grok Build OAuth…" : "Waiting for popup authorization…"}
              </span>
            </div>

            {/* Divider */}
            <div className="flex items-center gap-3 my-1">
              <div className="flex-1 h-px bg-border" />
              <span className="text-xs text-text-muted uppercase tracking-wider">Or paste callback URL manually</span>
              <div className="flex-1 h-px bg-border" />
            </div>

            {/* Option B: Manual paste */}
            <div className="space-y-4">
              <div>
                <p className="text-sm font-medium mb-2">
                  Step 1: Open this {isXaiProvider ? "Grok Build OAuth URL" : "URL"} in your browser
                </p>
                <div className="flex gap-2">
                  <Input aria-label="Authorization URL" value={authData?.authUrl || ""} readOnly className="flex-1 font-mono text-xs" />
                  <Button variant="secondary" icon={copied === "auth_url" ? "check" : "content_copy"} onClick={() => copy(authData?.authUrl, "auth_url")} disabled={!authData?.authUrl}>
                    Copy
                  </Button>
                </div>
              </div>

              <div>
                <p className="text-sm font-medium mb-2">
                  Step 2: Paste the {provider === "xai" ? "callback URL or copied code" : isKimchiProvider ? "callback URL or copied token" : "callback URL"} here
                </p>
                <p className="text-xs text-text-muted mb-2">
                  {provider === "xai"
                    ? "If xAI shows a code instead of redirecting, paste that code here."
                    : isKimchiProvider
                      ? "After authorization, copy the full callback URL or token from your browser."
                      : "If the local page won’t open, paste the full callback URL or its query string from the address bar."}
                </p>
                <Input
                  value={callbackUrl}
                  aria-label="Callback URL"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={busy}
                  error={error}
                  onChange={(e) => { setCallbackUrl(e.target.value); setError(null); }}
                  placeholder={manualPlaceholder}
                  className="font-mono text-xs"
                />
              </div>
            </div>

            <div className="flex gap-2">
              <Button onClick={handleManualSubmit} fullWidth disabled={busy || !authData || !callbackUrl.trim()}>
                {busy ? "Connecting…" : "Connect"}
              </Button>
              <Button onClick={handleClose} variant="ghost" fullWidth>
                Cancel
              </Button>
            </div>
          </>
        )}

        {/* Device Code Flow - Waiting */}
        {step === "waiting" && isDeviceCode && deviceData && (
          <>
            <div className="text-center py-4">
              <p className="text-sm text-text-muted mb-4">
                Visit the login URL below and authorize:
              </p>
              <div className="bg-sidebar p-4 rounded-lg mb-4">
                <p className="text-xs text-text-muted mb-1">Login URL</p>
                <div className="flex items-center gap-2">
                  <code className="flex-1 text-sm break-all">{deviceLoginUrl}</code>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={copied === "login_url" ? "check" : "content_copy"}
                    aria-label="Copy authorization URL"
                    onClick={() => copy(deviceLoginUrl, "login_url")}
                    disabled={!deviceLoginUrl}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    icon="open_in_new"
                    onClick={() => window.open(deviceLoginUrl, "_blank", "noopener,noreferrer")}
                    disabled={!deviceLoginUrl}
                  >
                    Open
                  </Button>
                </div>
              </div>
              <div className="bg-primary/10 p-4 rounded-lg">
                <p className="text-xs text-text-muted mb-1">Your Code</p>
                <div className="flex items-center justify-center gap-2">
                  <p className="text-2xl font-mono font-bold text-primary">{deviceData.user_code}</p>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={copied === "user_code" ? "check" : "content_copy"}
                    aria-label="Copy authorization code"
                    onClick={() => copy(deviceData.user_code, "user_code")}
                  />
                </div>
              </div>
            </div>
            {polling && (
              <div className="flex items-center justify-center gap-2 text-sm text-text-muted">
                <span className="material-symbols-outlined animate-spin">progress_activity</span>
                Waiting for authorization...
              </div>
            )}
          </>
        )}

        {/* Success Step */}
        {step === "success" && (
          <div className="text-center py-6">
            <div className="size-16 mx-auto mb-4 rounded-full bg-green-100 dark:bg-green-900/30 flex items-center justify-center">
              <span className="material-symbols-outlined text-3xl text-green-600">check_circle</span>
            </div>
            <h3 className="text-lg font-semibold mb-2">Connected Successfully!</h3>
            <p className="text-sm text-text-muted mb-4">
              Your {providerInfo.name} account has been connected.
            </p>
            <Button onClick={handleClose} fullWidth>
              Done
            </Button>
          </div>
        )}

        {/* Error Step */}
        {step === "error" && (
          <div className="text-center py-6">
            <div className="size-16 mx-auto mb-4 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center">
              <span className="material-symbols-outlined text-3xl text-red-600">error</span>
            </div>
            <h3 className="text-lg font-semibold mb-2">Connection Failed</h3>
            <p className="text-sm text-red-600 mb-4">{error}</p>
            <div className="flex gap-2">
              <Button onClick={() => startOAuthFlow()} variant="secondary" fullWidth>
                Try Again
              </Button>
              <Button onClick={handleClose} variant="ghost" fullWidth>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

OAuthModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  provider: PropTypes.string,
  providerInfo: PropTypes.shape({ name: PropTypes.string }),
  onSuccess: PropTypes.func,
  onClose: PropTypes.func.isRequired,
  /** Extra metadata passed to /authorize and /exchange (e.g. gitlab clientId/baseUrl) */
  oauthMeta: PropTypes.object,
  /** Optional Kiro IDC config for AWS IAM Identity Center device flow */
  idcConfig: PropTypes.shape({
    startUrl: PropTypes.string,
    region: PropTypes.string,
  }),
};
