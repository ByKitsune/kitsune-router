import { isConnectionPaused, supportsQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { readRequestJson, RequestBodyError } from "@/shared/utils/requestJson.js";
import { getAttemptBudget } from "open-sse/services/attemptBudget.js";
import { admissionModel, hasAccountModelAllowlist, isConnectionModelEnabled, routableAccount } from "@/shared/utils/enabledModels.js";
import { isModelLockActive } from "open-sse/services/accountFallback.js";
import { getModelUpstreamId, PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import { recordClaudeAccessFailure } from "@/sse/services/claudeConnectionState.js";
import { DIAGNOSTIC_BYTES, identifier } from "../contract.js";
import { inspectDiagnostic } from "./diagnosticResponse.js";
import { refreshAccessDecision, ACCESS_DECISION } from "open-sse/services/providerAccess.js";
import { recordProviderAccessFailure } from "@/sse/services/providerAccessState.js";
import { requiresOfficialAgent, officialAgentResponse } from "open-sse/services/antigravityAccess.js";
import { getProviderConnections, getSettings, updateProviderConnection } from "@/lib/localDb.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { getExecutor } from "open-sse/index.js";
import { verifyGoogleAccess, blockGoogleAccess } from "open-sse/services/projectId.js";
import { getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import { parseSuffix, stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { compatibleModelApi, isOpenAICompatible, resolveOpenAICompatibleApiType } from "open-sse/services/provider.js";
import { FORMATS } from "open-sse/translator/formats.js";
import { getDeclaredModelCaps } from "open-sse/providers/declaredCaps.js";
import { isModelRetired } from "open-sse/providers/modelLifecycle.js";

function quotaDiagnosticFailure(status = 409) {
  return Response.json({ success: false, error: "Direct diagnostics unavailable for this connection. Use the routed API." },
    { status, headers: { "x-should-retry": "false" } });
}

function googleFailure(status = 503) {
  return Response.json({ success: false, error: "Google account verification or dispatch failed." },
    { status, headers: { "x-should-retry": "false" } });
}

async function persistRefreshedCredentials(connection, newCredentials, snapshot) {
  const updateData = {};

  if (newCredentials.accessToken) updateData.accessToken = newCredentials.accessToken;
  if (newCredentials.refreshToken) updateData.refreshToken = newCredentials.refreshToken;
  if (newCredentials.idToken) updateData.idToken = newCredentials.idToken;
  if (newCredentials.lastRefreshAt) updateData.lastRefreshAt = newCredentials.lastRefreshAt;
  if (newCredentials.expiresIn) {
    updateData.expiresIn = newCredentials.expiresIn;
    updateData.expiresAt = new Date(Date.now() + newCredentials.expiresIn * 1000).toISOString();
  } else if (newCredentials.expiresAt) {
    updateData.expiresAt = newCredentials.expiresAt;
  }

  const providerSpecificUpdates = {
    ...(newCredentials.providerSpecificData || {}),
    ...(newCredentials.copilotToken ? { copilotToken: newCredentials.copilotToken } : {}),
    ...(newCredentials.copilotTokenExpiresAt ? { copilotTokenExpiresAt: newCredentials.copilotTokenExpiresAt } : {}),
  };
  if (Object.keys(providerSpecificUpdates).length > 0) {
    updateData.providerSpecificData = {
      ...(connection.providerSpecificData || {}),
      ...providerSpecificUpdates,
    };
  }

  // Preserve rotated tokens, even on a concurrent pause. Recheck account
  // admission separately before sending another copy of the diagnostic.
  const { provider, accessToken, refreshToken, providerSpecificData } = connection;
  await updateProviderConnection(connection.id, updateData, {
    expected: { connection, importRevision: snapshot.importRevision },
    expectedValues: { provider, accessToken, refreshToken, providerSpecificData },
  });
  return { ...connection, ...updateData };
}

function diagnosticError(status) {
  return Response.json({ success: false, error: `Provider diagnostic failed (${status})` },
    { status, headers: { "x-should-retry": "false", "Cache-Control": "no-store" } });
}

export async function POST(request) {
  let google = false;
  try {
    const { provider, model, body, stream: envelopeStream } = await readRequestJson(request, DIAGNOSTIC_BYTES) ?? {};
    if (requiresOfficialAgent(provider)) return officialAgentResponse();

    if (!identifier(provider) || !identifier(model) || !body || typeof body !== "object" || Array.isArray(body)
        || (body.stream !== undefined && typeof body.stream !== "boolean")
        || (envelopeStream !== undefined && typeof envelopeStream !== "boolean")) {
      return diagnosticError(400);
    }
    if (isModelRetired(provider, model, undefined, "llm")) return diagnosticError(410);
    const codeAssist = provider === "antigravity" || provider === "gemini-cli";
    google = codeAssist || provider === "gemini";

    const snapshot = {};
    const connections = await getProviderConnections({ provider }, snapshot);
    const connection = connections.find(c => c.isActive !== false);
    if (!connection) {
      return Response.json({ success: false, error: "No active connection for the selected provider." }, { status: 400 });
    }

    // This diagnostic sends an editable envelope directly to one executor.
    // Never bypass the quota selector or silently move the prompt to a peer.
    const quotaProvider = supportsQuotaCaps(provider);
    const target = admissionModel(provider, model);
    const blocked = row => !row || !routableAccount(row) || isConnectionPaused(row) || isModelLockActive(row, target, provider)
      || (hasAccountModelAllowlist(provider) && !isConnectionModelEnabled(row, provider, target))
      || (quotaProvider && row.quotaCaps != null) || Date.parse(row.rateLimitedUntil) > Date.now();
    if (blocked(connection)) return quotaDiagnosticFailure();
    if (body.model != null && body.model !== model
        && (codeAssist || body.model !== getModelUpstreamId(PROVIDER_ID_TO_ALIAS[provider] || provider, stripThinkingSuffix(model)))) {
      return diagnosticError(400);
    }

    let selectedApi;
    if (isOpenAICompatible(provider)) {
      // The operator may edit a preview, but may not use it to change this
      // model's current endpoint. Never submit the wrong wire after an edit.
      const chat = Array.isArray(body.messages);
      const responses = Array.isArray(body.input) || typeof body.input === "string";
      if (chat === responses || (chat ? body.input : body.messages) != null) return diagnosticError(400);
      const format = chat ? FORMATS.OPENAI : FORMATS.OPENAI_RESPONSES;
      const declaration = await getDeclaredModelCaps(provider, parseSuffix(model).cleanModel);
      selectedApi = compatibleModelApi(declaration?.upstreamApi, format) ?? resolveOpenAICompatibleApiType(provider, connection);
      if (responses !== (selectedApi === "responses")) return diagnosticError(409);
      body.model ??= model;
    }

    const credentials = {
      apiKey: connection.apiKey,
      accessToken: connection.accessToken,
      refreshToken: connection.refreshToken,
      idToken: connection.idToken,
      lastRefreshAt: connection.lastRefreshAt,
      connectionId: connection.id,
      copilotToken: connection.providerSpecificData?.copilotToken,
      copilotTokenExpiresAt: connection.providerSpecificData?.copilotTokenExpiresAt,
      projectId: connection.projectId,
      providerSpecificData: connection.providerSpecificData
    };

    const expected = { connection, importRevision: snapshot.importRevision, signal: request.signal };
    let selected = snapshot;
    const executor = getExecutor(provider);
    const stream = body.stream ?? envelopeStream ?? true;

    // One deliberate probe, never a sequence of transparent overload retries.
    const attemptBudget = getAttemptBudget({ settings: { providerAttemptBudget: { [provider]: { retry: false } } } }, provider, model);
    const proxyOptions = getAccountRoutingPolicy(credentials, await resolveConnectionProxyConfig(connection.providerSpecificData));
    const checkAdmission = () => !request.signal.aborted && selected.isCurrent?.() !== false && !blocked(expected.connection);
    const args = { model, body, stream, credentials, signal: request.signal, proxyOptions, attemptBudget, checkAdmission };
    let access;
    if (codeAssist) {
      // The dashboard can edit the final envelope. Never verify one model
      // and let the executor send another, or trust the envelope's project.
      const settings = await getSettings();
      const wireModel = provider === "gemini-cli" ? stripThinkingSuffix(model) : model.replace(/-\d+x\d+$/, "");
      for (const target of new Set([model, wireModel])) {
        access = await verifyGoogleAccess({
          provider, model: target, wireModel, connectionId: connection.id, accessToken: credentials.accessToken, googleAccount: connection,
          projectId: credentials.projectId, proxyOptions: args.proxyOptions, signal: request.signal,
          policy: settings.providerStrategies?.[provider],
        });
        if (access?.eligible !== true || !access.projectId || (credentials.projectId && credentials.projectId !== access.projectId)) {
          if (access?.accountPolicyDenied) await recordProviderAccessFailure(connection.id, access.reason, expected);
          return googleFailure(access?.eligible ? 503 : access?.httpStatus);
        }
        credentials.projectId = access.projectId;
      }
      if (body.project != null && body.project !== credentials.projectId) return googleFailure(400);
    }

    const onFailure = async (error, status, claudeReason) => {
      if (request.signal.aborted) return;
      if (provider === "claude" && claudeReason) return recordClaudeAccessFailure(connection.id, claudeReason, expected);
      const reason = error[ACCESS_DECISION];
      if (codeAssist && status === 403 && !error.requestScoped && !error.googleQuota) {
        blockGoogleAccess(connection.id, credentials.accessToken, provider, proxyOptions, {
          access, wireModel: access.wireModel, projectId: access.projectId, code: error.code, policyReason: reason,
        });
      }
      if (reason) await recordProviderAccessFailure(connection.id, reason, expected);
    };
    const dispatch = async () => {
      request.signal.throwIfAborted();
      if (!checkAdmission()) return { reply: quotaDiagnosticFailure() };
      const timestamp = new Date().toISOString();
      if (selectedApi && selectedApi !== credentials.providerSpecificData?.apiType) {
        credentials.providerSpecificData = { ...credentials.providerSpecificData, apiType: selectedApi };
      }
      const { response } = await executor.execute(args);
      return inspectDiagnostic(response, { provider, model, connectionId: connection.id, selectedTier: body.service_tier,
        timestamp, executor, signal: request.signal, onFailure, selectedApi });
    };
    let result = await dispatch();
    if (!google && result.refreshable && !executor.noAuth && executor.canRefreshCredentials?.(credentials) !== false) {
      if (!checkAdmission()) return quotaDiagnosticFailure();
      const next = await executor.refreshCredentials(credentials, null, proxyOptions, request.signal);
      if (provider === "claude" && next?.claudeAccessFailure) {
        await recordClaudeAccessFailure(connection.id, next.claudeAccessFailure, expected);
        return diagnosticError(403);
      }
      const denied = refreshAccessDecision(provider, next);
      if (denied) {
        await recordProviderAccessFailure(connection.id, denied.providerAccessFailure, expected);
        return diagnosticError(denied.status);
      }
      if (next?.accessToken || next?.copilotToken) {
        const updated = await persistRefreshedCredentials(connection, next, snapshot);
        const latest = {};
        const current = (await getProviderConnections({ provider }, latest)).find(row => row.id === connection.id);
        if (blocked(current) || latest.importRevision !== snapshot.importRevision
            || current.accessToken !== updated.accessToken || current.refreshToken !== updated.refreshToken
            || JSON.stringify(current.providerSpecificData) !== JSON.stringify(updated.providerSpecificData)) {
          return quotaDiagnosticFailure();
        }
        const policy = getAccountRoutingPolicy(current, await resolveConnectionProxyConfig(current.providerSpecificData));
        if (JSON.stringify(policy) !== JSON.stringify(proxyOptions) || latest.isCurrent?.() === false) return quotaDiagnosticFailure();
        request.signal?.throwIfAborted();
        Object.assign(credentials, next, { providerSpecificData: current.providerSpecificData });
        expected.connection = current;
        selected = latest;
        result = await dispatch();
      }
    }
    if (request.signal.aborted) return diagnosticError(499);
    if (result.reply) return result.reply;
    const status = result.status >= 400 && result.status <= 599 ? result.status : 502;
    return google ? googleFailure(status) : diagnosticError(status);
  } catch (error) {
    if (error instanceof RequestBodyError) return Response.json({ success: false, error: error.message }, { status: error.status });
    if (error?.code === "STALE_CONNECTION_WRITE") return quotaDiagnosticFailure();
    if (error?.code === "usage_acceptance_failed") {
      return Response.json({ success: false, error: "Usage accounting failed. Do not repeat the diagnostic." },
        { status: 503, headers: { "x-should-retry": "false", "Cache-Control": "no-store" } });
    }
    const status = request.signal?.aborted ? 499 : error?.code === "media_body_timeout" ? 504
      : error instanceof SyntaxError || error instanceof TypeError || error?.code === "media_body_too_large" ? 502 : 503;
    return google ? googleFailure(status) : diagnosticError(status);
  }
}
