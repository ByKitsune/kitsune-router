import { supportsQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { requiresOfficialAgent, officialAgentResponse } from "open-sse/services/antigravityAccess.js";
import { getProviderConnections, getSettings, updateProviderConnection } from "@/lib/localDb.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy.js";
import { getExecutor } from "open-sse/index.js";
import { verifyGoogleAccess, blockGoogleAccess } from "open-sse/services/projectId.js";
import { discardAccountResponse, getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import { stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";

function quotaDiagnosticFailure(status = 409) {
  return Response.json({ success: false, error: "Direct diagnostics unavailable for this connection. Use the routed API." },
    { status, headers: { "x-should-retry": "false" } });
}

function googleFailure(status = 503) {
  return Response.json({ success: false, error: "Google account verification or dispatch failed." },
    { status, headers: { "x-should-retry": "false" } });
}

async function persistRefreshedCredentials(connection, newCredentials) {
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

  if (Object.keys(updateData).length > 0) {
    if (supportsQuotaCaps(connection.provider)) {
      // A replacement credential must not inherit a stale refresh result.
      // Preserve any concurrent cap edit, then recheck it before replay.
      const { provider, accessToken, refreshToken, providerSpecificData } = connection;
      await updateProviderConnection(connection.id, updateData, {
        expectedValues: { provider, accessToken, refreshToken, providerSpecificData },
      });
    } else {
      await updateProviderConnection(connection.id, updateData);
    }
  }
}

export async function POST(request) {
  let google = false;
  try {
    const { provider, model, body } = await request.json();
    if (requiresOfficialAgent(provider)) return officialAgentResponse();

    if (typeof provider !== "string" || !provider || !model || !body) {
      return Response.json({ success: false, error: "provider, model, and body required" }, { status: 400 });
    }
    const codeAssist = provider === "antigravity" || provider === "gemini-cli";
    google = codeAssist || provider === "gemini";

    const connections = await getProviderConnections({ provider });
    const connection = connections.find(c => c.isActive !== false);
    if (!connection) {
      return Response.json({ success: false, error: `No active connection for provider: ${provider}` }, { status: 400 });
    }

    // This diagnostic sends an editable envelope directly to one executor.
    // Never bypass the quota selector or silently move the prompt to a peer.
    const quotaProvider = supportsQuotaCaps(provider);
    if (quotaProvider && connection.quotaCaps != null) return quotaDiagnosticFailure();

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

    const executor = getExecutor(provider);
    const stream = body.stream !== false;

    const args = { model, body, stream, credentials };
    if (quotaProvider) {
      try {
        args.proxyOptions = getAccountRoutingPolicy(credentials, await resolveConnectionProxyConfig(connection.providerSpecificData));
        args.signal = request.signal;
      } catch {
        return quotaDiagnosticFailure(503);
      }
    }
    if (codeAssist) {
      // The dashboard can edit the final envelope. Never verify one model
      // and let the executor send another, or trust the envelope's project.
      if (typeof model !== "string" || !model.trim() || model.trim() !== model
          || typeof body !== "object" || Array.isArray(body)
          || (body.model != null && body.model !== model)) return googleFailure(400);
      const settings = await getSettings();
      args.proxyOptions = getAccountRoutingPolicy(credentials, await resolveConnectionProxyConfig(connection.providerSpecificData));
      args.signal = request.signal;
      const wireModel = provider === "gemini-cli" ? stripThinkingSuffix(model) : model.replace(/-\d+x\d+$/, "");
      for (const target of new Set([model, wireModel])) {
        const access = await verifyGoogleAccess({
          provider, model: target, wireModel, connectionId: connection.id, accessToken: credentials.accessToken,
          projectId: credentials.projectId, proxyOptions: args.proxyOptions, signal: request.signal,
          policy: settings.providerStrategies?.[provider],
        });
        if (access?.eligible !== true || !access.projectId || (credentials.projectId && credentials.projectId !== access.projectId)) {
          return googleFailure(access?.eligible ? 503 : access?.httpStatus);
        }
        credentials.projectId = access.projectId;
      }
      if (body.project != null && body.project !== credentials.projectId) return googleFailure(400);
    }

    let { response } = await executor.execute(args);
    if (google && !response.ok) {
      discardAccountResponse(response);
      if (codeAssist && response.status === 403) {
        blockGoogleAccess(connection.id, credentials.accessToken, provider, args.proxyOptions);
      }
      return googleFailure(response.status);
    }

    // Google rejections are terminal. Only other providers reach this retry.
    if (response.status === 401 || response.status === 403) {
      const newCredentials = await executor.refreshCredentials(credentials, console, args.proxyOptions, args.signal);
      if (newCredentials?.accessToken || newCredentials?.copilotToken) {
        Object.assign(credentials, newCredentials);
        discardAccountResponse(response);
        try {
          await persistRefreshedCredentials(connection, newCredentials);
        } catch (error) {
          if (quotaProvider && error?.code === "STALE_CONNECTION_WRITE") return quotaDiagnosticFailure();
          throw error;
        }
        if (quotaProvider) {
          const current = (await getProviderConnections({ provider })).find(row => row.id === connection.id);
          if (!current || current.isActive === false || current.quotaCaps != null
              || current.accessToken !== credentials.accessToken
              || JSON.stringify(current.providerSpecificData) !== JSON.stringify(connection.providerSpecificData)) {
            return quotaDiagnosticFailure();
          }
        }
        ({ response } = await executor.execute(args));
      }
    }

    if (!response.ok) {
      const errorText = await response.text();
      console.error(`[Translator] Provider error ${response.status}:`, errorText.slice(0, 500));
      return Response.json({ success: false, error: `Provider error: ${response.status}`, details: errorText }, { status: response.status });
    }

    return new Response(response.body, {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive"
      }
    });
  } catch (error) {
    if (google) return googleFailure(request.signal?.aborted ? 499 : 503);
    console.error("[Translator] Send error:", error);
    return Response.json({ success: false, error: error.message }, { status: 500 });
  }
}
