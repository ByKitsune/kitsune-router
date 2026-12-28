"use client";

import { useState, useEffect, useRef } from "react";
import { isConnectionPaused, supportsQuotaCaps, validQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { getConnectionHoldStatus } from "@/shared/utils/connectionStatus.js";
import PropTypes from "prop-types";
import Modal from "@/shared/components/Modal";
import Input from "@/shared/components/Input";
import Button from "@/shared/components/Button";
import Badge from "@/shared/components/Badge";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider, AI_PROVIDERS } from "@/shared/constants/providers";
import Select from "@/shared/components/Select";
import { withConnectionBaseUrl } from "@/shared/utils/connectionBaseUrl";
import { buildConnectionValidationPayload, connectionValidationResult } from "@/shared/utils/connectionValidation";

function localMinute(date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function pauseEdit(value) {
  if (!value) return { pause: "", pausedUntil: null };
  const date = new Date(value);
  // Do not silently move a non-existent local time across a DST gap.
  const valid = date.getTime() > Date.now() && localMinute(date) === value;
  return { pause: value, pausedUntil: valid ? date.toISOString() : undefined };
}

export default function EditConnectionModal({ isOpen, connection, proxyPools, onSave, onClose }) {
  const [formData, setFormData] = useState({
    name: "",
    priority: 1,
    apiKey: "",
  });
  const [azureData, setAzureData] = useState({
    azureEndpoint: "",
    apiVersion: "2024-10-01-preview",
    deployment: "",
    organization: "",
  });
  const [cloudflareData, setCloudflareData] = useState({ accountId: "" });
  const [baseUrl, setBaseUrl] = useState("");
  const [region, setRegion] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [validating, setValidating] = useState(false);
  const [validationState, setValidationState] = useState(null);
  const validationRequest = useRef(null);
  const testRequest = useRef(null);
  const modelRequest = useRef(null);
  const [modelCheck, setModelCheck] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    if (!isOpen || !connection) return undefined;
    let cancelled = false;
    (async () => {
      if (!cancelled) {
        setFormData({
          name: connection.name || "",
          priority: connection.priority || 1,
          session: connection.quotaCaps?.session ?? "",
          weekly: connection.quotaCaps?.weekly ?? "",
          requireExtraUsageOff: connection.quotaCaps?.requireExtraUsageOff === true,
          pause: isConnectionPaused(connection) ? localMinute(new Date(connection.pausedUntil)) : "",
          pauseEdited: false,
          apiKey: "",
          chatModelId: "",
        });
        setSaveFailed(false);
      }
      // Load Azure-specific data if present
      if (connection.provider === "azure") {
        if (!cancelled) {
          setAzureData({
            azureEndpoint: connection.providerSpecificData?.azureEndpoint || "",
            apiVersion: connection.providerSpecificData?.apiVersion || "2024-10-01-preview",
            deployment: connection.providerSpecificData?.deployment || "",
            organization: connection.providerSpecificData?.organization || "",
          });
        }
      }
      if (connection.provider === "cloudflare-ai") {
        if (!cancelled) setCloudflareData({ accountId: connection.providerSpecificData?.accountId || "" });
      }
      if (!cancelled) setBaseUrl(connection.providerSpecificData?.baseUrl || "");
      // Load region for providers that support it (e.g. xiaomi-tokenplan)
      const providerCfg = AI_PROVIDERS?.[connection.provider];
      if (providerCfg?.regions) {
        const savedRegion = connection.providerSpecificData?.region || providerCfg.defaultRegion || providerCfg.regions[0]?.id || "";
        if (!cancelled) setRegion(savedRegion);
      }
      if (!cancelled) setTestResult(null);
      if (!cancelled) setModelCheck(null);
      if (!cancelled) setValidationState(null);
    })();
    return () => { cancelled = true; };
  }, [connection, isOpen]);

  const isOAuth = connection?.authType === "oauth";
  const isAzure = connection?.provider === "azure";
  const isCloudflareAi = connection?.provider === "cloudflare-ai";
  const isCompatible = connection
    ? (isOpenAICompatibleProvider(connection.provider) || isAnthropicCompatibleProvider(connection.provider))
    : false;
  const providerRegions = connection ? (AI_PROVIDERS?.[connection.provider]?.regions || null) : null;
  const connectionBaseUrl = connection ? (AI_PROVIDERS?.[connection.provider]?.connectionBaseUrl || null) : null;

  // Preserve existing connection settings (including legacy proxy policy) while
  // applying exactly the same edited provider data to Check and Save.
  const buildProviderSpecificData = () => {
    let data = { ...(connection?.providerSpecificData || {}) };
    if (isAzure) data = { ...data, ...azureData };
    if (isCloudflareAi) data = { ...data, ...cloudflareData };
    if (providerRegions && region) data.region = region;
    if (connectionBaseUrl) return withConnectionBaseUrl(data, baseUrl);
    return Object.keys(data).length > 0 ? data : undefined;
  };
  const providerSpecificData = buildProviderSpecificData();
  const validationPayload = buildConnectionValidationPayload({
    provider: connection?.provider,
    apiKey: formData.apiKey,
    proxyPoolId: connection?.proxyPoolId,
    providerSpecificData,
  });
  const validationKey = JSON.stringify([isOpen, connection?.id, validationPayload]);
  const validationResult = validationState?.key === validationKey ? validationState.result : null;
  const currentTestResult = testResult?.key === validationKey ? testResult.result : null;
  const savedRegion = connection?.providerSpecificData?.region
    || AI_PROVIDERS?.[connection?.provider]?.defaultRegion || providerRegions?.[0]?.id || "";
  // The stored-connection endpoint cannot test an unsaved replacement key or
  // endpoint. Save those edits before testing the stored connection again.
  const hasCredentialEdits = Boolean(formData.apiKey
    || (connectionBaseUrl && baseUrl.trim() !== (connection?.providerSpecificData?.baseUrl || "").trim())
    || (isAzure && Object.keys(azureData).some(key => azureData[key] !== (connection.providerSpecificData?.[key] || (key === "apiVersion" ? "2024-10-01-preview" : ""))))
    || (isCloudflareAi && cloudflareData.accountId !== (connection.providerSpecificData?.accountId || ""))
    || (providerRegions && region !== savedRegion));
  const modelId = formData.chatModelId?.trim() || "";
  const modelKey = JSON.stringify([isOpen, connection?.id, connection?.provider, connection?.updatedAt, hasCredentialEdits, modelId]);
  const currentModelCheck = modelCheck?.key === modelKey && !modelCheck.signal.aborted ? modelCheck : null;
  const modelPending = currentModelCheck?.pending;
  const entry = AI_PROVIDERS[connection?.provider];
  const supportsChat = isCompatible || (entry && !entry.noAuth && (entry.serviceKinds || ["llm"]).includes("llm"));

  useEffect(() => () => {
    modelRequest.current?.controller.abort();
    modelRequest.current = null;
  }, [modelKey]);

  useEffect(() => () => {
    // Fetch implementations may still resolve after abort. The signal and
    // request identity also fence the eventual completion below.
    validationRequest.current?.abort();
    testRequest.current?.abort();
  }, [validationKey]);

  const handleClose = () => {
    validationRequest.current?.abort();
    testRequest.current?.abort();
    modelRequest.current?.controller.abort();
    onClose();
  };

  const handleTest = async () => {
    if (!connection?.provider || saving || validating || hasCredentialEdits) return;
    const controller = new AbortController();
    testRequest.current?.abort();
    testRequest.current = controller;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch(`/api/providers/${connection.id}/test`, { method: "POST", signal: controller.signal });
      const data = await res.json();
      if (!controller.signal.aborted && testRequest.current === controller) {
        setTestResult({ key: validationKey, result: connectionValidationResult(connection.provider, res.ok, data, "Failed") });
      }
    } catch {
      if (!controller.signal.aborted && testRequest.current === controller) {
        setTestResult({ key: validationKey, result: connectionValidationResult(connection.provider, false, null, "Failed") });
      }
    } finally {
      if (testRequest.current === controller) {
        testRequest.current = null;
        setTesting(false);
      }
    }
  };

  const validateCredentials = async () => {
    const controller = new AbortController();
    validationRequest.current?.abort();
    validationRequest.current = controller;
    setValidating(true);
    setValidationState(null);
    try {
      const res = await fetch("/api/providers/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validationPayload),
        signal: controller.signal,
      });
      const data = await res.json();
      if (controller.signal.aborted || validationRequest.current !== controller) return null;
      const result = connectionValidationResult(connection.provider, res.ok, data);
      setValidationState({ key: validationKey, result });
      return result.variant === "success";
    } catch {
      if (controller.signal.aborted || validationRequest.current !== controller) return null;
      setValidationState({ key: validationKey, result: connectionValidationResult(connection.provider, false) });
      return false;
    } finally {
      if (validationRequest.current === controller) {
        validationRequest.current = null;
        setValidating(false);
      }
    }
  };

  const handleValidate = async () => {
    if (!connection?.provider || !formData.apiKey) return;
    await validateCredentials();
  };

  const showCaps = supportsQuotaCaps(connection?.provider);
  const caps = {};
  for (const window of ["session", "weekly"]) {
    if (formData[window] != null && formData[window] !== "") caps[window] = Number(formData[window]);
  }
  const showUsageCredits = isOAuth && connection?.provider === "claude";
  if (showUsageCredits && formData.requireExtraUsageOff) caps.requireExtraUsageOff = true;
  const quotaCaps = Object.keys(caps).length ? caps : null;
  const invalidCaps = showCaps && !validQuotaCaps(quotaCaps, connection?.provider);
  const invalidPause = formData.pauseEdited && formData.pausedUntil === undefined;
  const modelBlocked = !connection?.id || connection.isActive === false || getConnectionHoldStatus(connection)
    || isConnectionPaused(connection) || hasCredentialEdits || formData.pauseEdited
    || (showCaps && (connection.quotaCaps != null || quotaCaps != null));

  const handleModelTest = async () => {
    if (!supportsChat || !modelId || modelBlocked || modelRequest.current?.pending || saving || validating || testing) return;
    const controller = new AbortController();
    modelRequest.current = { controller, pending: true };
    setModelCheck({ key: modelKey, signal: controller.signal, pending: true });
    let result = { variant: "warning", label: "Unable to verify" };
    try {
      const response = await fetch(`/api/providers/${encodeURIComponent(connection.id)}/test-models`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelId }), signal: controller.signal,
      });
      const data = await response.json();
      const row = Array.isArray(data?.results) && data.results.length === 1 ? data.results[0] : null;
      if (response.ok && data?.connectionId === connection.id && data.provider === connection.provider
        && row?.modelId === modelId && row.kind === "llm") {
        if (row.skipped) result = { variant: "warning", label: "Model not tested" };
        else if (row.ok === true && row.status === 200 && !row.inconclusive && !row.note && !row.error) {
          result = { variant: "success", label: "Chat output received" };
        } else if (row.note) result = { variant: "warning", label: "No chat output" };
        else if (row.ok === false && !row.inconclusive) result = { variant: "error", label: "Model test failed" };
      } else if ([400, 404, 409].includes(response.status)) {
        result = { variant: "warning", label: "Choose an enabled chat model on this connection." };
      }
    } catch {
      // A network failure cannot prove the model failed or justify a retry.
    } finally {
      if (modelRequest.current?.controller === controller && !controller.signal.aborted) {
        modelRequest.current.pending = false;
        setModelCheck({ key: modelKey, signal: controller.signal, ...result });
      }
    }
  };

  const handleSubmit = async () => {
    if (!connection || saving || validating || modelPending || invalidCaps || invalidPause) return;
    setSaveFailed(false);
    setSaving(true);
    try {
      const updates = {
        name: formData.name,
        priority: formData.priority,
      };
      if (formData.pauseEdited) {
        updates.pausedUntil = formData.pausedUntil;
        updates.expectedPausedUntil = connection.pausedUntil ?? null;
      }
      if (showCaps && ["session", "weekly", "requireExtraUsageOff"].some(window => quotaCaps?.[window] !== connection.quotaCaps?.[window])) {
        updates.quotaCaps = quotaCaps;
      }
      if (isAzure || isCloudflareAi || providerRegions || connectionBaseUrl) {
        updates.providerSpecificData = providerSpecificData;
        if (JSON.stringify(providerSpecificData || {}) !== JSON.stringify(connection.providerSpecificData || {})) {
          // A redacted existing key cannot verify changed endpoint/region data
          // here. Keep its previous error until a real check succeeds.
          updates.testStatus = "unknown";
        }
      }
      if (!isOAuth && formData.apiKey) {
        updates.apiKey = formData.apiKey;
        const isValid = validationResult?.variant === "success" ? true : await validateCredentials();
        // Closing the dialog or changing its connection cancels this Save too.
        if (isValid === null) return;
        updates.testStatus = isValid ? "active" : "unknown";
        if (isValid) {
          updates.lastError = null;
          updates.lastErrorAt = null;
        }
      }
      if (await onSave(updates) === false) setSaveFailed(true);
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  };

  if (!connection) return null;

  return (
    <Modal isOpen={isOpen} title="Edit Connection" onClose={handleClose}>
      <div className="flex flex-col gap-4">
        <Input
          label="Name"
          disabled={saving}
          value={formData.name}
          onChange={(e) => setFormData({ ...formData, name: e.target.value })}
          placeholder={isOAuth ? "Account name" : "Production Key"}
        />
        {isOAuth && connection.email && (
          <div className="bg-sidebar/50 p-3 rounded-lg">
            <p className="text-sm text-text-muted mb-1">Email</p>
            <p className="font-medium">{connection.email}</p>
          </div>
        )}
        <Input
          label="Priority"
          disabled={saving}
          type="number"
          value={formData.priority}
          onChange={(e) => setFormData({ ...formData, priority: Number.parseInt(e.target.value, 10) || 1 })}
        />
        <Input
          label="Pause routing until"
          type="datetime-local"
          disabled={saving}
          value={formData.pause ?? ""}
          onChange={event => setFormData({ ...formData, ...pauseEdit(event.target.value), pauseEdited: true })}
          error={invalidPause ? "Choose a valid future time in your local time zone." : undefined}
          hint="Local time. Clear to resume routing. Disabled accounts and quota limits still apply."
        />
        {showCaps && (
          <fieldset className="min-w-0 space-y-2 rounded-xl border border-border p-3">
            <legend className="px-1 text-sm font-semibold">Account usage limits</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <Input type="number" min="0" max="100" step="any" label="5-hour usage cap (%)"
                disabled={saving} value={formData.session ?? ""} placeholder="Unlimited"
                onChange={e => setFormData({ ...formData, session: e.target.value })} />
              <Input type="number" min="0" max="100" step="any" label="Weekly usage cap (%)"
                disabled={saving} value={formData.weekly ?? ""} placeholder="Unlimited"
                onChange={e => setFormData({ ...formData, weekly: e.target.value })} />
            </div>
            <p className="text-xs text-text-muted">Leave blank for no limit. Routing skips this account if either limit is reached or usage cannot be verified.</p>
            {showUsageCredits && (
              <div className="space-y-1 border-t border-border pt-2">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input type="checkbox" checked={!!formData.requireExtraUsageOff} disabled={saving}
                    aria-describedby="claude-usage-credits-help"
                    onChange={e => setFormData({ ...formData, requireExtraUsageOff: e.target.checked })} />
                  Require Claude usage credits to be off
                </label>
                <p id="claude-usage-credits-help" className="text-xs text-text-muted">Skip this account unless Claude reports that extra usage is disabled. Change billing in Claude, not here.</p>
              </div>
            )}
            {invalidCaps && <p role="alert" className="text-xs text-red-500">Enter a percentage above 0 and up to 100.</p>}
          </fieldset>
        )}
        {connectionBaseUrl && (
          <Input
            label={connectionBaseUrl.label || "Base URL"}
            disabled={saving}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={connectionBaseUrl.placeholder || ""}
            hint={connectionBaseUrl.hint}
          />
        )}

        {!isOAuth && (
          <>
            <div className="flex gap-2">
              <Input
                label="API Key"
                disabled={saving}
                type="password"
                value={formData.apiKey}
                onChange={(e) => setFormData({ ...formData, apiKey: e.target.value })}
                placeholder="Enter new API key"
                hint="Leave blank to keep the current API key."
                className="flex-1"
              />
              <div className="pt-6">
                <Button onClick={handleValidate} disabled={!formData.apiKey || validating || saving} variant="secondary">
                  {validating ? "Checking..." : "Check"}
                </Button>
              </div>
            </div>
            {validationResult && (
              <Badge variant={validationResult.variant}>
                <span role="status">{validationResult.label}</span>
              </Badge>
            )}
          </>
        )}

        {isAzure && (
          <div className="bg-sidebar/50 p-4 rounded-lg border border-accent/20">
            <h3 className="font-semibold mb-3 text-sm">Azure OpenAI Configuration</h3>
            <div className="flex flex-col gap-3">
              <Input
                label="Azure Endpoint"
                disabled={saving}
                value={azureData.azureEndpoint}
                onChange={(e) => setAzureData({ ...azureData, azureEndpoint: e.target.value })}
                placeholder="https://your-resource.openai.azure.com"
                hint="Your Azure OpenAI resource endpoint URL"
              />
              <Input
                label="Deployment Name"
                disabled={saving}
                value={azureData.deployment}
                onChange={(e) => setAzureData({ ...azureData, deployment: e.target.value })}
                placeholder="gpt-4"
                hint="The deployment name in your Azure resource"
              />
              <Input
                label="API Version"
                disabled={saving}
                value={azureData.apiVersion}
                onChange={(e) => setAzureData({ ...azureData, apiVersion: e.target.value })}
                placeholder="2024-10-01-preview"
                hint="Azure OpenAI API version to use"
              />
              <Input
                label="Organization"
                disabled={saving}
                value={azureData.organization}
                onChange={(e) => setAzureData({ ...azureData, organization: e.target.value })}
                placeholder="Organization ID"
                hint="Required for billing"
              />
            </div>
          </div>
        )}

        {providerRegions && (
          <Select
            label="Region"
            disabled={saving}
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            options={providerRegions.map((r) => ({ value: r.id, label: r.label }))}
          />
        )}

        {!isAzure && !isCloudflareAi && (
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={handleTest} variant="secondary" disabled={testing || saving || validating || modelPending || hasCredentialEdits}>
              {testing ? "Testing..." : "Test Connection"}
            </Button>
            {currentTestResult && (
              <Badge variant={currentTestResult.variant}>
                <span role="status">{currentTestResult.label}</span>
              </Badge>
            )}
          </div>
        )}

        {supportsChat && (
          <div className="flex flex-col gap-2 border-t border-border pt-4">
            <Input label="Chat Model ID (optional)" value={formData.chatModelId || ""} autoComplete="off"
              disabled={saving || modelPending} placeholder="vendor/model"
              onChange={e => { setFormData({ ...formData, chatModelId: e.target.value }); setModelCheck(null); }}
              hint="Use the listed model ID without the router prefix. This sends a chat request on the saved connection and may incur charges." />
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={handleModelTest} variant="secondary"
                disabled={!modelId || Boolean(modelBlocked) || testing || modelPending || saving || validating}>
                {modelPending ? "Testing..." : "Test Model"}
              </Button>
              {modelBlocked ? <span className="text-xs text-text-muted">Requires an enabled, unpaused connection without quota caps or unsaved credential changes.</span>
                : currentModelCheck?.label && <Badge variant={currentModelCheck.variant}><span role="status">{currentModelCheck.label}</span></Badge>}
            </div>
          </div>
        )}

        <div className="flex gap-2">
          <Button onClick={handleSubmit} fullWidth disabled={saving || validating || modelPending || invalidCaps || invalidPause}>{saving ? "Saving..." : "Save"}</Button>
          <Button onClick={handleClose} variant="ghost" fullWidth>Cancel</Button>
        </div>
        {saveFailed && <p role="alert" className="text-sm text-red-500">Connection not saved. Reload and check for other changes.</p>}
      </div>
    </Modal>
  );
}

EditConnectionModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  connection: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    email: PropTypes.string,
    priority: PropTypes.number,
    quotaCaps: PropTypes.shape({ session: PropTypes.number, weekly: PropTypes.number, requireExtraUsageOff: PropTypes.bool }),
    pausedUntil: PropTypes.string,
    isActive: PropTypes.bool,
    updatedAt: PropTypes.string,
    authType: PropTypes.string,
    provider: PropTypes.string,
    proxyPoolId: PropTypes.string,
    providerSpecificData: PropTypes.object,
  }),
  proxyPools: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
  })),
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};

