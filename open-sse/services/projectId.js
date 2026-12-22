import { requiresOfficialAgent } from "./antigravityAccess.js";
/**
 * Project ID Service - Fetch and cache real Project IDs from Google Cloud Code API
 *
 * Fetches only a real project provisioned for the authenticated account.
 * Missing or denied provisioning must never create a replacement account binding.
 */

import { CLOUD_CODE_API, LOAD_CODE_ASSIST_HEADERS, ANTIGRAVITY_LOAD_CODE_ASSIST_HEADERS, LOAD_CODE_ASSIST_METADATA, GEMINI_CLI_CLIENT_METADATA } from "../config/appConstants.js";
import { isAccountRoutingFailure } from "../utils/accountTransport.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { createRefreshOperation, getRefreshProxyKey, waitForRefresh } from "./tokenRefresh/dedup.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { assessGoogleEligibility, googleOnboardingTier, googleLoadedProject } from "./googleEligibility.js";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

// ─── Cache ────────────────────────────────────────────────────────────────────
// [connectionId, provider, credential digest, proxy policy] -> { connectionId, projectId: string, fetchedAt: number }
const projectIdCache = new Map();

/** How long a cached project ID is considered fresh (1 hour). */
const CACHE_TTL_MS = 60 * 60 * 1000;

// ─── Pending-fetch deduplication ─────────────────────────────────────────────
// Same cache identity -> shared operation plus connectionId and startedAt.
const pendingFetches = new Map();

/** Abort and evict a pending fetch that has been running longer than this (2 min). */
const PENDING_TTL_MS = 2 * 60 * 1000;

// ─── Periodic cleanup ────────────────────────────────────────────────────────
/** How often the background sweep runs (10 min). */
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;

let _cleanupTimer = null;

/** Run one sweep immediately: evict stale cache entries and abort orphaned pending fetches. */
export function cleanupNow() {
    const now = Date.now();
    for (const [key, entry] of accessSnapshots) if (entry.expires <= now) accessSnapshots.delete(key);

    for (const [id, entry] of projectIdCache) {
        if (!entry || now - entry.fetchedAt >= CACHE_TTL_MS) {
            projectIdCache.delete(id);
        }
    }

    for (const [id, item] of pendingFetches) {
        if (!item || typeof item.startedAt !== "number") {
            pendingFetches.delete(id);
            continue;
        }
        if (now - item.startedAt > PENDING_TTL_MS) {
            try { item.controller.abort(); } catch (_) { /* ignore */ }
            pendingFetches.delete(id);
        }
    }
}

/** Start the periodic background cleanup (idempotent). Called automatically on module load. */
export function startCacheCleanup() {
    if (_cleanupTimer) return;
    _cleanupTimer = setInterval(() => {
        try { cleanupNow(); } catch (e) {
            console.warn("[ProjectId] cleanup sweep error:", e?.message ?? e);
        }
    }, CLEANUP_INTERVAL_MS);
    // Unref so the timer doesn't prevent Node from exiting when it is otherwise idle
    _cleanupTimer?.unref?.();
}

/** Stop the periodic background cleanup (e.g. during graceful shutdown). */
export function stopCacheCleanup() {
    if (!_cleanupTimer) return;
    clearInterval(_cleanupTimer);
    _cleanupTimer = null;
}

// Start automatically when the module is first imported
startCacheCleanup();

// Code Assist verification is deliberately separate from project onboarding.
// A cached project by itself is not proof of entitlement. This check may read
// account metadata, but must never provision a project or send a prompt.
const ACCESS_FRESH_MS = 5 * 60 * 1000;
const ACCESS_FAILURE_MS = 30 * 1000;
const accessSnapshots = new Map();

function accessKey(connectionId, token, provider, proxy) {
    return JSON.stringify([connectionId, provider,
        createHash("sha256").update(token).digest("hex"), getRefreshProxyKey(proxy)]);
}

function rememberAccess(key, connectionId, result, lifetime) {
    if (accessSnapshots.size >= 1024) accessSnapshots.delete(accessSnapshots.keys().next().value);
    accessSnapshots.set(key, { connectionId, result, expires: Date.now() + lifetime });
}

export function blockGoogleAccess(connectionId, accessToken, provider, proxyOptions = null) {
    if (!connectionId || !accessToken) return;
    removeConnection(connectionId);
    const key = accessKey(connectionId, accessToken, provider, proxyOptions);
    rememberAccess(key, connectionId, { eligible: false, state: "restricted", httpStatus: 403 }, Infinity);
}

export async function verifyGoogleAccess({ connectionId, accessToken, projectId, provider, proxyOptions, signal, model, wireModel = model, policy = {} }) {
    signal?.throwIfAborted();
    const unavailable = { eligible: false, state: "unavailable", httpStatus: 503 };
    if (requiresOfficialAgent(provider)) return { eligible: false, state: "official_agent_required", httpStatus: 403 };
    if (!connectionId || !accessToken || !["antigravity", "gemini-cli"].includes(provider)) return unavailable;
    const key = accessKey(connectionId, accessToken, provider, proxyOptions);
    const cached = accessSnapshots.get(key);
    let snapshot = cached && cached.expires > Date.now() ? cached.result : null;
    if (!snapshot) {
        const pendingKey = "access:" + key;
        let pending = pendingFetches.get(pendingKey);
        if (!pending || pending.controller.signal.aborted) {
            pending = createRefreshOperation(async sharedSignal => {
                const lookup = AbortSignal.any([sharedSignal, AbortSignal.timeout(PENDING_TTL_MS)]);
                let access = unavailable;
                try {
                    const { status, data } = await readGoogleSubscription(accessToken, lookup, provider, proxyOptions);
                    const assessment = assessGoogleEligibility({ provider, status, subscriptionInfo: data });
                    if ([401,403].includes(status) && assessment.state === "unavailable") {
                        access = { ...unavailable, state: "access_denied", httpStatus: status };
                    } else {
                        access = assessment.eligible ? { ...assessment, projectId: extractProjectId(data) } : assessment;
                    }
                } catch (error) {
                    if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED") throw error;
                    // Never propagate provider bodies, validation links, proxy details or keys.
                    if (sharedSignal.aborted) return unavailable;
                }
                if (pendingFetches.get(pendingKey) !== pending || lookup.aborted) return unavailable;
                rememberAccess(key, connectionId, access, access.eligible ? ACCESS_FRESH_MS :
                    ["restricted","validation_required"].includes(access.state) ? Infinity : ACCESS_FAILURE_MS);
                return access;
            });
            Object.assign(pending, { connectionId, startedAt: Date.now() });
            pendingFetches.set(pendingKey, pending);
            const clear = () => { if (pendingFetches.get(pendingKey) === pending) pendingFetches.delete(pendingKey); };
            pending.promise.then(clear, clear);
        }
        snapshot = await waitForRefresh(pending, signal);
    }
    signal?.throwIfAborted();
    if (!snapshot?.eligible) return snapshot ? { ...snapshot } : unavailable;
    if (!snapshot.projectId || (projectId && projectId !== snapshot.projectId)) {
        return { ...unavailable, state: "project_mismatch" };
    }
    // Apply operator restrictions on every use, even if a lookup was shared.
    const expected = policy?.requiredTierId;
    const allowed = policy?.allowedTiers;
    const requirements = policy?.tierRequirements ?? {};
    const modelDenied = [model, wireModel].some(id => {
        if (!Object.hasOwn(requirements, id)) return false;
        const ids = requirements[id];
        return !(Array.isArray(ids) ? ids : [ids]).includes(snapshot.tierId);
    });
    if ((expected != null && expected !== snapshot.tierId) ||
        (allowed != null && (!Array.isArray(allowed) || !allowed.includes(snapshot.tierId))) ||
        modelDenied) {
        return { ...unavailable, httpStatus: 403, state: "tier_mismatch" };
    }
    if (typeof wireModel !== "string" || !wireModel || wireModel.trim() !== wireModel) return unavailable;
    // A plan label never grants access to individual models. Verify the exact
    // dispatch ID against this project and token, not a public alias list.
    const { resolveGoogleOAuthModels } = await import("./googleOAuthModels.js");
    const catalog = await resolveGoogleOAuthModels(provider, {
        id: connectionId, accessToken, projectId: snapshot.projectId, provider,
    }, { signal, proxyOptions, forDispatch: true });
    signal?.throwIfAborted();
    const current = accessSnapshots.get(key);
    if (current?.result !== snapshot || !(current.expires > Date.now())) return unavailable;
    if (catalog?.denied) {
        if (catalog.denied === 403) blockGoogleAccess(connectionId, accessToken, provider, proxyOptions);
        return { ...unavailable, state: "access_denied", httpStatus: catalog.denied };
    }
    if (!catalog?.complete) return unavailable;
    if (!catalog.models.some(row => row.id === wireModel)) {
        return { ...unavailable, state: "model_unavailable", httpStatus: 403 };
    }
    return { ...snapshot, wireModel };
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Get the Project ID for a connection, with caching.
 * Returns null on failure; callers must stop dispatch until account provisioning succeeds.
 *
 * @param {string} connectionId - The connection identifier for cache keying
 * @param {string} accessToken  - Valid OAuth access token
 * @param {string} provider     - Provider ID (antigravity or gemini-cli)
 * @param {object|null} proxyOptions - Proxy configuration for outbound requests
 * @param {AbortSignal|null} signal - Cancels only this caller's subscription
 * @returns {Promise<string|null>} Real project ID or null
 */
export async function getProjectIdForConnection(connectionId, accessToken, provider = "gemini-cli", proxyOptions = null, signal = null, allowOnboarding = true) {
    signal?.throwIfAborted();
    if (requiresOfficialAgent(provider)) return null;
    if (!connectionId || !accessToken) return null;

    const credential = createHash("sha256").update(accessToken).digest("hex");
    const key = JSON.stringify([connectionId, provider, credential, getRefreshProxyKey(proxyOptions), allowOnboarding]);

    // Return cached value if still fresh
    const cached = projectIdCache.get(key);
    if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
        return cached.projectId;
    }

    // A cancelled waiter cannot abort a live subscriber sharing this identity.
    const pending = pendingFetches.get(key);
    if (pending && !pending.controller.signal.aborted) return waitForRefresh(pending, signal);

    const operation = createRefreshOperation(async sharedSignal => {
        // Enforce the orphan cap directly, not only during the ten-minute sweep.
        const requestSignal = AbortSignal.any([sharedSignal, AbortSignal.timeout(PENDING_TTL_MS)]);
        try {
            const projectId = await fetchProjectId(accessToken, requestSignal, provider, proxyOptions, allowOnboarding);
            if (requestSignal.aborted || pendingFetches.get(key) !== operation) return null;
            if (projectId) {
                projectIdCache.set(key, { connectionId, projectId, fetchedAt: Date.now() });
                return projectId;
            }
            console.warn("[ProjectId] could not fetch projectId for connection", connectionId.slice(0, 8));
            return null;
        } catch (error) {
            if (!sharedSignal.aborted) console.warn(`[ProjectId] Project lookup failed (${error.name || "Error"})`);
            return null;
        }
    });

    Object.assign(operation, { connectionId, startedAt: Date.now() });
    pendingFetches.set(key, operation);
    const cleanup = () => { if (pendingFetches.get(key) === operation) pendingFetches.delete(key); };
    operation.promise.then(cleanup, cleanup);
    return waitForRefresh(operation, signal);
}

/**
 * Invalidate every cached project ID and abort pending requests for a connection.
 * Call this when a connection's credentials are fully revoked or refreshed.
 */
export function invalidateProjectId(connectionId) {
    removeConnection(connectionId);
}

/**
 * Fully remove a connection: abort any in-flight fetch and delete its cached project ID.
 * Wire this into your connection close / disconnect lifecycle events to prevent memory leaks.
 *
 * @param {string} connectionId
 */
export function removeConnection(connectionId) {
    if (!connectionId) return;
    for (const [key, entry] of accessSnapshots) if (entry.connectionId === connectionId) accessSnapshots.delete(key);
    for (const [key, entry] of projectIdCache) {
        if (entry.connectionId === connectionId) projectIdCache.delete(key);
    }
    for (const [key, pending] of pendingFetches) {
        if (pending.connectionId !== connectionId) continue;
        pendingFetches.delete(key);
        try { pending.controller.abort(); } catch (_) { /* ignore */ }
    }
}

// ─── Internal helpers ─────────────────────────────────────────────────────────

/**
 * Fetch project ID via loadCodeAssist endpoint.
 * Falls back to onboardUser when loadCodeAssist returns no project.
 *
 * @param {string}      accessToken
 * @param {AbortSignal} signal
 * @param {string}      provider
 * @param {object|null} proxyOptions
 * @returns {Promise<string|null>}
 */
async function readGoogleSubscription(accessToken, signal, provider, proxyOptions = null) {
    signal.throwIfAborted();
    const endpoints = CLOUD_CODE_API[provider] || CLOUD_CODE_API["gemini-cli"];
    const headers = provider === "antigravity" ? ANTIGRAVITY_LOAD_CODE_ASSIST_HEADERS : LOAD_CODE_ASSIST_HEADERS;
    const response = await proxyAwareFetch(endpoints.loadCodeAssist, {
        method: "POST",
        redirect: "error",
        headers: { ...headers, "Authorization": `Bearer ${accessToken}` },
        body: JSON.stringify({ metadata: provider === "antigravity" ? LOAD_CODE_ASSIST_METADATA : GEMINI_CLI_CLIENT_METADATA }),
        // This deadline includes the JSON/error body, not just response headers.
        signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS)])
    }, proxyOptions);

    if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return { status: response.status, data: null };
    }
    const data = await response.json();
    signal.throwIfAborted();
    return { status: response.status, data };
}

async function fetchProjectId(accessToken, signal, provider, proxyOptions, allowOnboarding) {
    const {status, data} = await readGoogleSubscription(accessToken, signal, provider, proxyOptions);
    if (status !== 200) return null;
    const projectId = googleLoadedProject(provider, data);
    if (projectId) return projectId;

    if (!allowOnboarding) return null;
    const tierID = googleOnboardingTier(provider, data);
    if (!tierID) return null;
    const endpoints = CLOUD_CODE_API[provider];
    if (!endpoints) return null;
    return onboardUser(accessToken, tierID, signal, endpoints, provider, proxyOptions);
}

/**
 * Fetch project ID via onboardUser endpoint (polls until done).
 *
 * @param {string}      accessToken
 * @param {string}      tierID
 * @param {AbortSignal} externalSignal  – propagated from the connection's AbortController
 * @param {object}      endpoints
 * @param {string}      provider
 * @param {object|null} proxyOptions
 * @returns {Promise<string|null>}
 */
async function onboardUser(accessToken, tierID, externalSignal, endpoints, provider, proxyOptions = null) {
    externalSignal.throwIfAborted();
    console.log(`[ProjectId] Onboarding user with tier: ${tierID}`);

    const reqBody = { tierId: tierID, metadata: provider === "antigravity" ? LOAD_CODE_ASSIST_METADATA : GEMINI_CLI_CLIENT_METADATA };
    const headers = provider === "antigravity" ? ANTIGRAVITY_LOAD_CODE_ASSIST_HEADERS : LOAD_CODE_ASSIST_HEADERS;
    const MAX_ATTEMPTS = 5;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        // Bail out immediately if the connection was removed
        externalSignal.throwIfAborted();

        // Per-attempt timeout controller; forwards external abort as well
        const localCtrl = new AbortController();
        const timeoutId = setTimeout(() => localCtrl.abort(), Math.min(30_000, FETCH_CONNECT_TIMEOUT_MS));
        const requestSignal = AbortSignal.any([externalSignal, localCtrl.signal]);

        try {
            const response = await proxyAwareFetch(endpoints.onboardUser, {
                method: "POST",
                redirect: "error",
                headers: { ...headers, "Authorization": `Bearer ${accessToken}` },
                body: JSON.stringify(reqBody),
                signal: requestSignal
            }, proxyOptions);

            if (!response.ok) {
                if (response.status >= 400 && response.status < 500 && response.status !== 429) {
                    await response.body?.cancel().catch(() => {});
                    return null;
                }
                await response.body?.cancel().catch(() => {});
                throw new Error(`onboardUser HTTP ${response.status}`);
            }

            let data;
            try { data = await response.json(); }
            catch { requestSignal.throwIfAborted(); return null; }
            clearTimeout(timeoutId);
            externalSignal.throwIfAborted();

            if (!data || typeof data !== "object" || Array.isArray(data) || data.error ||
                (data.done !== undefined && typeof data.done !== "boolean")) return null;
            if (data.done === true) {
                const projectId = extractProjectIdFromOnboard(data);
                if (projectId) {
                    console.log("[ProjectId] Successfully provisioned account project");
                    return projectId;
                }
                // Server indicated onboarding is done, but no project ID was provisioned (e.g. personal account without a default GCP project).
                // Do not retry pointlessly or invent a project binding; return null and stop dispatch.
                console.log(`[ProjectId] Onboarding done (no project ID assigned by server)`);
                return null;
            }

            // Server not done yet – wait and retry
            console.log(`[ProjectId] Onboard attempt ${attempt}/${MAX_ATTEMPTS}: not done yet, waiting...`);
            await delay(2000, undefined, { signal: externalSignal });

        } catch (error) {
            clearTimeout(timeoutId);
            externalSignal.throwIfAborted();
            if (localCtrl.signal.aborted) {
                console.warn(`[ProjectId] onboardUser attempt ${attempt} aborted (timeout or connection removed)`);
                continue;
            }
            if (attempt === MAX_ATTEMPTS) {
                console.warn(`[ProjectId] onboardUser failed after ${MAX_ATTEMPTS} attempts (${error.name || "Error"})`);
                return null;
            }
            // Continue to next attempt instead of throwing (which would skip remaining retries)
            console.warn(`[ProjectId] onboardUser attempt ${attempt} failed (${error.name || "Error"}), retrying...`);
            await delay(2000, undefined, { signal: externalSignal });
        } finally {
            clearTimeout(timeoutId);
        }
    }

    return null;
}

/**
 * Extract project ID from loadCodeAssist response.
 */
function extractProjectId(data) {
    if (!data) return null;

    if (typeof data.cloudaicompanionProject === "string") {
        const id = data.cloudaicompanionProject.trim();
        if (id && !/\s/.test(id)) return id;
    }

    if (data.cloudaicompanionProject && typeof data.cloudaicompanionProject === "object") {
        const id = data.cloudaicompanionProject.id;
        if (typeof id === "string" && id.trim() && !/\s/.test(id.trim())) return id.trim();
    }

    return null;
}

/**
 * Extract project ID from onboardUser response.
 */
function extractProjectIdFromOnboard(data) {
    if (!data?.response) return null;

    const project = data.response.cloudaicompanionProject;

    if (typeof project === "string") {
        const id = project.trim();
        if (id && !/\s/.test(id)) return id;
    }

    if (project && typeof project === "object") {
        const id = project.id;
        if (typeof id === "string" && id.trim() && !/\s/.test(id.trim())) return id.trim();
    }

    return null;
}
