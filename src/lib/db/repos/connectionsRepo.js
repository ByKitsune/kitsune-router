import { v4 as uuidv4 } from "uuid";
import { isDeepStrictEqual } from "node:util";
import { readProviderNode } from "./nodesRepo.js";
import { isProviderNodeId } from "../helpers/nodeOwnership.js";
import { getAdapter, getAdapterSync } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { getScopedCache, readScopeRevision } from "../helpers/scopedCache.js";
import { bumpScopeRevisions, connectionScopes } from "../helpers/cacheRevisions.js";
import { isOpenAICompatibleProvider } from "../../../shared/constants/providerNodeTypes.js";
import { getConnectionHoldStatus } from "../../../shared/utils/connectionStatus.js";
import { mergeProviderSpecificData } from "../../../shared/utils/sanitizeProviderResponse.js";
import { parseOAuthTimeMs } from "../../../../open-sse/services/tokenRefresh/time.js";
import { claudeAccessDetails, savedClaudeAccessRestriction } from "../../../../open-sse/services/claudeAccountPolicy.js";
import { providerAccessDetails } from "../../../../open-sse/services/providerAccess.js";

const RUNTIME_FIELDS = new Set(["lastUsedAt", "consecutiveUseCount"]);

const OPTIONAL_FIELDS = [
  "displayName", "email", "globalPriority", "defaultModel", "quotaCaps", "pausedUntil",
  "accessToken", "refreshToken", "expiresAt", "tokenType",
  "scope", "projectId", "apiKey", "testStatus",
  "lastTested", "lastError", "lastErrorAt", "rateLimitedUntil", "expiresIn", "errorCode",
  "consecutiveUseCount", "idToken", "lastRefreshAt",
];

const MODEL_LOCK_PREFIX = "modelLock_";
const CODEX_QUOTA_EVIDENCE_PREFIX = "codexQuotaLock_";
const HEALTH_FIELDS = ["testStatus", "lastError", "lastErrorAt", "errorCode", "backoffLevel", "rateLimitedUntil"];
const ROUTING_FIELDS = ["proxyPoolId", "connectionProxyPoolId", "connectionProxyEnabled", "connectionProxyUrl",
  "connectionNoProxy", "strictProxy", "vercelRelayUrl"];
const OPERATOR_METADATA = [...ROUTING_FIELDS, "enabledModels", "prefix", "serviceTierPermissions", "dataResidency", "note", "websockets"];
const GRANT_FIELDS = ["accessToken", "refreshToken", "idToken", "apiKey", "tokenType", "scope", "projectId",
  "expiresAt", "expiresIn", "tokenExpiresAt", "lastRefreshAt"];

function staleWrite() {
  return Object.assign(new Error("Provider connection changed before write"), { code: "STALE_CONNECTION_WRITE" });
}

// Keep the grant clock independent of account edits and last-use counters.
// Legacy exports may carry it at the top level or inside provider metadata.
function grantTime(data) {
  const value = data.lastRefreshAt ?? data.lastRefresh ?? data.last_refresh
    ?? data.providerSpecificData?.lastRefreshAt ?? data.providerSpecificData?.last_refresh;
  if (value == null) return null;
  const issued = parseOAuthTimeMs(value);
  return issued !== null && issued <= Date.now() ? issued : NaN;
}

// A new login owns the entire grant, not the editor's routing choices. Copy
// only explicitly operator-owned metadata; in particular, never graft an old
// plan, catalog, refresh deadline or service token onto a new grant.
function oauthLoginPatch(existing, data) {
  const metadata = { ...data.providerSpecificData };
  delete metadata.lastRefreshAt;
  delete metadata.last_refresh;
  const prior = existing.providerSpecificData;
  for (const key of OPERATOR_METADATA) {
    if (prior && Object.hasOwn(prior, key)) metadata[key] = prior[key];
    else delete metadata[key];
  }
  const patch = { providerSpecificData: Object.keys(metadata).length ? metadata : undefined,
    testStatus: data.testStatus, lastRefresh: undefined, last_refresh: undefined };
  for (const key of GRANT_FIELDS) patch[key] = data[key];
  if (data.displayName !== undefined) patch.displayName = data.displayName;
  return patch;
}

function isNewProof(value, previous) {
  return typeof value === "string" && value.trim() !== "" && value.trim() !== String(previous ?? "").trim();
}

// Exported for unit tests (pure function, no DB access).
export function resetHealthStateOnActivation(existing, patch, { replacingCredential = false, preserveDeadlines = false } = {}) {
  const hold = existing && getConnectionHoldStatus(existing);
  if (hold) {
    // A confirmed account restriction outranks a grant rejection, including
    // mixed legacy rows where only the saved status records the restriction.
    if (hold === "needs_reauth" && patch.testStatus === "restricted" && patch.isActive === false) {
      return { providerAccessFailure: null, claudeAccessFailure: null, ...patch };
    }
    if (!replacingCredential || hold === "restricted") {
      const status = hold === "restricted" ? 403 : 401;
      const decision = providerAccessDetails(existing.providerAccessFailure, existing.provider);
      const restriction = savedClaudeAccessRestriction(existing);
      const claude = claudeAccessDetails(restriction);
      const details = decision?.status === status ? decision : claude?.status === status ? claude : null;
      return { ...patch, isActive: false,
        ...(existing.providerAccessFailure && { providerAccessFailure: existing.providerAccessFailure }),
        ...(restriction && { claudeAccessFailure: restriction }),
        testStatus: hold, errorCode: status, lastError: details?.message ?? existing.lastError, lastErrorAt: existing.lastErrorAt };
    }
    const active = patch.testStatus === "active";
    patch = { ...patch, ...(existing.providerAccessFailure && { providerAccessFailure: null }),
      ...(savedClaudeAccessRestriction(existing) && { claudeAccessFailure: null }),
      isActive: patch.isActive ?? (active && !existing.manuallyDisabled ? true : existing.isActive),
      manuallyDisabled: undefined, testStatus: active ? "active" : "unknown", lastError: null, errorCode: null, lastErrorAt: null };
  }
  // An ordinary failed bearer, too, may have a model-specific 401 timer.
  // Release only deadlines attributable to the proof that was replaced.
  if (replacingCredential && existing.authCooldowns) {
    patch = { ...patch, authCooldowns: undefined };
    for (const [key, until] of Object.entries(existing.authCooldowns)) {
      if (key.startsWith(MODEL_LOCK_PREFIX) && existing[key] === until) patch[key] = null;
    }
  }
  if (patch?.testStatus !== "active") return patch;

  // A model-specific release is not a credential reactivation. Do not let
  // clearing one cooldown implicitly remove the other models (or a later
  // account-wide deadline) and their diagnostics.
  const scoped = Object.keys(patch).some(key => key.startsWith(MODEL_LOCK_PREFIX));
  const now = Date.now();
  if ((scoped || preserveDeadlines) && existing && (new Date(existing.rateLimitedUntil).getTime() > now
    || Object.keys(existing).some(key => key.startsWith(MODEL_LOCK_PREFIX)
      && new Date(Object.hasOwn(patch, key) ? patch[key] : existing[key]).getTime() > now))) {
    if (hold || (replacingCredential && Number(existing.errorCode) === 401)) {
      return { ...patch, testStatus: "unavailable", errorCode: null, lastError: null, lastErrorAt: null };
    }
    return Object.fromEntries(Object.entries(patch).filter(([field]) => !HEALTH_FIELDS.includes(field)));
  }

  const normalized = {
    ...patch,
    testStatus: "active",
    lastError: Object.hasOwn(patch, "lastError") ? patch.lastError : null,
    lastErrorAt: Object.hasOwn(patch, "lastErrorAt") ? patch.lastErrorAt : null,
    errorCode: null,
    rateLimitedUntil: null,
    backoffLevel: 0,
  };

  if (scoped) return normalized;

  // Preserve far-future operator kill-switches as well as long provider
  // resets on an explicit credential reactivation (9router #4250).
  const MANUAL_LOCK_MS = 24 * 60 * 60 * 1000;
  for (const key of Object.keys(existing || {})) {
    if (!key.startsWith(MODEL_LOCK_PREFIX)) continue;
    const until = new Date(existing[key]).getTime();
    if (Number.isFinite(until) && until - now > MANUAL_LOCK_MS) {
      normalized[key] = existing[key];
    } else {
      normalized[key] = null;
    }
  }

  return normalized;
}

function rowToConn(row) {
  if (!row) return null;
  const extra = parseJson(row.data, {});
  if (row.authType === "oauth" && extra && extra.lastRefreshAt == null) {
    const issued = grantTime(extra);
    if (Number.isFinite(issued)) extra.lastRefreshAt = new Date(issued).toISOString();
  }
  return {
    ...extra,
    id: row.id,
    provider: row.provider,
    authType: row.authType,
    name: row.name,
    email: row.email,
    priority: row.priority,
    isActive: row.isActive === 1 || row.isActive === true,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function connToRow(c) {
  const { id, provider, authType, name, email, priority, isActive, createdAt, updatedAt, ...rest } = c;
  return {
    id,
    provider,
    authType,
    name: name ?? null,
    email: email ?? null,
    priority: priority ?? null,
    isActive: isActive === false ? 0 : 1,
    data: stringifyJson(rest),
    createdAt,
    updatedAt,
  };
}

function upsert(db, c, previous = null, nodeFence) {
  if (nodeFence || (isProviderNodeId(c.provider) &&
      (previous?.provider !== c.provider || previous.providerSpecificData !== c.providerSpecificData))) {
    const node = readProviderNode(db, c.provider);
    // An operator supplied this key for the exact route the POST read. Do
    // not silently move it to a changed endpoint, a replacement or an orphan.
    if (nodeFence && (!node || !isDeepStrictEqual(node, nodeFence.expected)
      || nodeFence.importRevision !== readScopeRevision(db, ["connectionImport"]))) throw staleWrite();

    let metadata = c.providerSpecificData;
    const retain = (key, value) => {
      if (metadata?.[key] === value) return;
      if (metadata === c.providerSpecificData) metadata = { ...metadata };
      if (value === undefined) delete metadata[key];
      else metadata[key] = value;
    };
    if (!nodeFence && node && previous?.provider === c.provider) {
      // An account edit may echo a pre-rename dashboard view. Routing fields
      // belong to the node writer, not to this otherwise editable profile.
      // Keep detached accounts and imported per-account extensions intact.
      const previousData = previous.providerSpecificData;
      if (metadata?.prefix && metadata.prefix !== previousData?.prefix && metadata.enabledModels !== undefined
        && !isDeepStrictEqual(metadata.enabledModels, previousData?.enabledModels)) throw staleWrite();
      for (const key of ["prefix", "baseUrl", "apiType", "nodeName"]) retain(key, previousData?.[key]);
    }
    if (isOpenAICompatibleProvider(c.provider)) {
      retain("forceStream", node?.type === "openai-compatible" && node.forceStream === true);
    } else if (node) {
      retain("forceStream", undefined);
      if (nodeFence) retain("apiType", undefined);
    }
    if (metadata !== c.providerSpecificData) c.providerSpecificData = metadata;
  }
  const r = connToRow(c);
  db.run(
    `INSERT INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       provider=excluded.provider, authType=excluded.authType, name=excluded.name,
       email=excluded.email, priority=excluded.priority, isActive=excluded.isActive,
       data=excluded.data, updatedAt=excluded.updatedAt`,
    [r.id, r.provider, r.authType, r.name, r.email, r.priority, r.isActive, r.data, r.createdAt, r.updatedAt]
  );
  db.run(`DELETE FROM connectionRuntime WHERE connectionId = ?`, [c.id]);
  bumpScopeRevisions(db, connectionScopes([c.provider]));
}

function deriveConnectionName(data, fallbackName) {
  if (data.provider === "github") {
    return data.providerSpecificData?.githubLogin
      || data.providerSpecificData?.githubEmail
      || data.email
      || data.providerSpecificData?.githubName
      || fallbackName;
  }
  return fallbackName;
}

export function invalidateConnectionCache() {
  try {
    const db = getAdapterSync();
    getScopedCache(db, "connections").invalidate();
    getScopedCache(db, "connectionViews").invalidate();
  } catch {}
}

function invalidateProviders(db, providers, runtime = false) {
  const scopes = connectionScopes(providers, runtime);
  if (!runtime) getScopedCache(db, "connections").invalidate(scopes);
  getScopedCache(db, "connectionViews").invalidate(scopes);
}

// Preserve the existing fallback for missing/zero priorities. Both reads and
// moves use rowid as the stable input order for equal priorities, regardless
// of which provider/activation index SQLite chooses.
function comparePriority(a, b) {
  return (a.priority || 999) - (b.priority || 999);
}

export async function getProviderConnections(filter = {}, selection = null) {
  const db = await getAdapter();
  const provider = filter.provider || null;
  const active = filter.isActive === undefined ? null : Boolean(filter.isActive);
  const descriptor = ["providerConnections", "internal", "list", provider, active];
  const scopes = provider ? ["connectionImport", `connections:${provider}`] : ["connectionImport", "connections"];
  const runtimeScopes = provider ? [`connectionRuntime:${provider}`] : ["connectionRuntime"];
  const { rows, importRevision, revision } = await getScopedCache(db, "connectionViews").get(descriptor, [...scopes, ...runtimeScopes], async () => {
    const base = await getScopedCache(db, "connections").get(descriptor, scopes, () => {
      const where = [];
      const params = [];
      if (provider) { where.push("provider = ?"); params.push(provider); }
      if (active !== null) { where.push("isActive = ?"); params.push(active ? 1 : 0); }
      const rows = db.all(`SELECT * FROM providerConnections${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY rowid`, params);
      return rows.map(rowToConn).sort(comparePriority);
    });
    const runtime = db.all(`SELECT connectionId, data, updatedAt FROM connectionRuntime${provider ? " WHERE provider = ?" : ""}`, provider ? [provider] : []);
    const byId = new Map(runtime.map(row => [row.connectionId, row]));
    const rows = base.map(connection => {
      const row = byId.get(connection.id);
      return row ? withRuntime(connection, row) : connection;
    });
    return { rows, importRevision: readScopeRevision(db, ["connectionImport"]), revision: readScopeRevision(db, scopes) };
  });
  // Capture the revision of the actual immutable view, not a separate read
  // after an import. Rotation counters do not supersede a routed attempt.
  if (selection) {
    selection.importRevision = importRevision;
    selection.isCurrent = () => readScopeRevision(db, scopes) === revision;
  }
  return rows;
}

export async function getProviderConnectionHealth() {
  const db = await getAdapter();
  // Last-used timestamps and round-robin counters do not change readiness.
  // Retain only the fields needed by the public probe and evaluate lock expiry
  // on every call, including when the connection configuration stays warm.
  const summary = await getScopedCache(db, "connectionHealth").get(
    ["providerConnectionHealth"], ["connectionImport", "connections"], () => {
      const rows = db.all("SELECT data FROM providerConnections");
      const lockDeadlines = [];
      let needsReauth = 0;
      for (const row of rows) {
        const data = parseJson(row.data);
        if (!data || typeof data !== "object") continue;
        if (data.testStatus === "needs_reauth") needsReauth++;
        let deadline = -Infinity;
        for (const [field, value] of Object.entries(data)) {
          if ((field !== "rateLimitedUntil" && field !== "pausedUntil" && !field.startsWith(MODEL_LOCK_PREFIX))
            || (typeof value !== "number" && typeof value !== "string")) continue;
          const until = new Date(value).getTime();
          if (Number.isFinite(until) && until > deadline) deadline = until;
        }
        if (deadline > -Infinity) lockDeadlines.push(deadline);
      }
      return { accounts: rows.length, needsReauth, lockDeadlines };
    },
  );
  const now = Date.now();
  let locked = 0;
  for (const deadline of summary.lockDeadlines) {
    if (deadline > now) locked++;
  }
  return { accounts: summary.accounts, needsReauth: summary.needsReauth, locked };
}

function withRuntime(connection, runtime) {
  return { ...connection, ...parseJson(runtime.data, {}),
    updatedAt: !connection.updatedAt || runtime.updatedAt > connection.updatedAt ? runtime.updatedAt : connection.updatedAt };
}

function readConnection(db, id) {
  const connection = rowToConn(db.get(`SELECT * FROM providerConnections WHERE id = ?`, [id]));
  if (!connection) return null;
  const runtime = db.get(`SELECT data, updatedAt FROM connectionRuntime WHERE connectionId = ?`, [id]);
  return runtime ? withRuntime(connection, runtime) : connection;
}

export async function getProviderConnectionById(id) {
  const db = await getAdapter();
  for (;;) {
    const revision = readScopeRevision(db, ["connectionImport"]);
    const connection = readConnection(db, id);
    if (readScopeRevision(db, ["connectionImport"]) !== revision) continue;
    if (connection) Object.defineProperty(connection, "_writeFence", { value: { importRevision: revision, connection: structuredClone(connection) } });
    return connection;
  }
}

// Internal sync reorder — must be called INSIDE a transaction.
//
// Normalizes priorities to a contiguous 1..N after a DELETE or an explicit
// reorder, so gaps don't accumulate over time.
//
// Deliberately NOT called on insert: a new connection already gets
// MAX(priority)+1, which sorts after every existing row, so the order is
// identical with or without the rewrite. Skipping it there is what makes
// import O(1) per key instead of O(pool) — see createProviderConnection.
function reorderInTx(db, providerId) {
  const list = db.all(`SELECT * FROM providerConnections WHERE provider = ?`, [providerId]).map(rowToConn);
  list.sort((a, b) => {
    const pDiff = (a.priority || 0) - (b.priority || 0);
    if (pDiff !== 0) return pDiff;
    return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
  });
  writePriorities(db, list);
}

function writePriorities(db, list) {
  list.forEach((c, i) => {
    const want = i + 1;
    if (c.priority !== want) {
      db.run(`UPDATE providerConnections SET priority = ? WHERE id = ?`, [want, c.id]);
    }
  });
}

// Check the exact edge the operator saw under the same write lock as the
// swap. An overlapping move or replay must not move the account a second time.
export async function moveProviderConnection(id, { provider, direction, neighborId }) {
  const db = await getAdapter();
  const result = db.transaction(() => {
    const owner = db.get("SELECT provider FROM providerConnections WHERE id = ?", [id]);
    if (!owner) return null;
    if (owner.provider !== provider) return { stale: true };

    // No credential JSON or runtime state is needed. Only changed ranks are
    // written (two for a normalized pool; ties/gaps are resolved in GET order).
    const rows = db.all("SELECT id, priority FROM providerConnections WHERE provider = ? ORDER BY rowid", [provider]);
    rows.sort(comparePriority);
    const index = rows.findIndex(row => row.id === id);
    const target = index + (direction === "up" ? -1 : 1);
    if (rows[target]?.id !== neighborId) return { stale: true };

    [rows[index], rows[target]] = [rows[target], rows[index]];
    writePriorities(db, rows);
    bumpScopeRevisions(db, connectionScopes([provider]));
    return {
      connection: { id, priority: target + 1 },
      neighbor: { id: neighborId, priority: index + 1 },
    };
  });
  if (result?.connection) invalidateProviders(db, [provider]);
  return result;
}

export async function createProviderConnection(data, { expectedId, nodeFence, signal } = {}) {
  const db = await getAdapter();
  const issued = data.authType === "oauth" ? grantTime(data) : null;
  if (Number.isNaN(issued)) throw new TypeError("Invalid OAuth grant time");
  if (issued !== null) data = { ...data, lastRefreshAt: new Date(issued).toISOString() };
  let result;

  const changed = db.transaction(() => {
    signal?.throwIfAborted();
    const now = new Date().toISOString();
    // apikey connections are deduped by name and need only the current max
    // priority, so query for those directly instead of loading the whole pool
    // (O(pool) per key — the other half of the import cost in #4311). The oauth
    // branch below still scans, because its identity rules compare fields
    // inside providerSpecificData and have no single-column equivalent.
    const isApikey = data.authType === "apikey" && !!data.name;
    const all = isApikey
      ? db.all(
          `SELECT * FROM providerConnections WHERE provider = ? AND authType = ? AND name = ?`,
          [data.provider, "apikey", data.name]
        ).map(rowToConn)
      : db.all(`SELECT * FROM providerConnections WHERE provider = ?`, [data.provider]).map(rowToConn);
    // Named API keys already supply their label; counting every existing
    // provider row here made an otherwise indexed bulk insert quadratic.
    const poolSize = isApikey ? 0 : all.length;

    let existing = null;
    if (data.authType === "oauth" && data.email) {
      const incomingUsername = data.providerSpecificData?.username;
      const incomingWs = data.providerSpecificData?.chatgptAccountId;
      existing = all.find(c => {
        if (c.authType !== "oauth" || c.email !== data.email) return false;

        // Codex/OpenAI can issue multiple OAuth grants for the same email.
        // Refresh tokens are rotated single-use; collapsing a new login onto an
        // existing bare-email row overwrites the first account's token pair and
        // makes it look "invalid" after adding a second account. Only update an
        // existing Codex row when both rows expose the same ChatGPT account ID.
        if (data.provider === "codex") {
          const existingWs = c.providerSpecificData?.chatgptAccountId;
          return !!incomingWs && !!existingWs && incomingWs === existingWs;
        }

        // Workspace providers use workspace ID when both sides have it
        const existingWs = c.providerSpecificData?.chatgptAccountId;
        if (incomingWs && existingWs) return incomingWs === existingWs;
        if (incomingWs && !existingWs) return false;
        if (!incomingWs && existingWs) return false;
        // Non-workspace providers: match on (email + username) so cross-IdP
        // accounts don't overwrite each other. Require username on both sides
        // — if only one side has it, treat as a distinct identity rather than
        // collapsing onto the bare-email fallback (which would re-introduce
        // the cross-IdP overwrite).
        const existingUsername = c.providerSpecificData?.username;
        if (incomingUsername && existingUsername) {
          return incomingUsername === existingUsername;
        }
        if (incomingUsername || existingUsername) return false;
        return true;
      });
    } else if (isApikey) {
      existing = expectedId === undefined ? all[0] : all.find(c => c.id === expectedId);
    }
    // A supplied ID authorizes only this exact named account, not another
    // row with the same label or a new insert after deletion.
    if (expectedId !== undefined && existing?.id !== expectedId) throw staleWrite();
    // access_token: never dedup — user manages duplicates manually

    if (existing) {
      // Name collision on an apikey connection used to silently replace the
      // stored apiKey, so a script that reused names ("Key 1", "Key 2", …)
      // destroyed existing pool entries with no 409 and no warning. Callers that
      // genuinely mean "update this one" pass allowOverwrite; everyone else gets
      // a typed error naming the row that would have been replaced. #4311
      if (data.allowOverwrite === false || (isApikey && all.length > 1 && expectedId === undefined)
        || (!isApikey && existing.refreshToken && !data.refreshToken)) {
        const err = new Error(
          `A connection named "${existing.name}" already exists for provider "${data.provider}". ` +
          `Pass allowOverwrite: true to replace it.`
        );
        err.code = "PROVIDER_NAME_CONFLICT";
        err.existingId = existing.id;
        err.existingName = existing.name;
        throw err;
      }
      const replacingCredential = isApikey ? isNewProof(data.apiKey, existing.apiKey)
        : data.testStatus === "active" && isNewProof(data.accessToken, existing.accessToken)
          && isNewProof(data.refreshToken, existing.refreshToken) && data.accessToken !== data.refreshToken
          && data.accessToken !== existing.refreshToken && data.refreshToken !== existing.accessToken;
      const hold = getConnectionHoldStatus(existing);
      if (hold && (hold === "restricted" || !replacingCredential ||
          (!isApikey && data.expiresAt != null && !(parseOAuthTimeMs(data.expiresAt) > Date.now())))) {
        throw Object.assign(new Error("Provider access remains restricted"), { code: "PROVIDER_ACCESS_RESTRICTED" });
      }

      let patch;
      if (isApikey) {
        patch = {};
        if (replacingCredential) {
          patch.apiKey = data.apiKey;
          patch.testStatus = data.testStatus ?? "unknown";
        }
        for (const key of ["priority", "globalPriority", "defaultModel", "isActive"]) {
          if (data[key] !== undefined) patch[key] = data[key];
        }
        if (data.providerSpecificData) {
          patch.providerSpecificData = mergeProviderSpecificData(existing.providerSpecificData || {}, data.providerSpecificData);
        }
      } else {
        const previous = grantTime(existing);
        if (issued !== null && previous !== null && issued < previous) throw staleWrite();
        if (data.accessToken === existing.accessToken && (data.refreshToken ?? null) === (existing.refreshToken ?? null)
          && (data.apiKey ?? null) === (existing.apiKey ?? null)) {
          result = readConnection(db, existing.id);
          return false;
        }
        patch = oauthLoginPatch(existing, data);
      }
      const normalized = resetHealthStateOnActivation(existing, patch, { replacingCredential, preserveDeadlines: true });
      const merged = { ...readConnection(db, existing.id), ...normalized, updatedAt: now };
      if (!isApikey || replacingCredential || changedRegistration(existing, merged)) merged.credentialEpoch = uuidv4();
      upsert(db, merged, existing, nodeFence);
      result = merged;
      return;
    }

    let connectionName = data.name || null;
    if (!connectionName && (data.authType === "oauth" || data.authType === "access_token")) {
      connectionName = deriveConnectionName(data, data.email || `Account ${poolSize + 1}`);
    }
    let connectionPriority = data.priority;
    if (!connectionPriority) {
      // MAX(priority)+1 in SQL rather than a reduce over the loaded pool: the
      // apikey path no longer has the whole pool in memory, and the aggregate
      // is served by the index instead of a row scan. #4311
      const maxRow = db.get(`SELECT MAX(priority) AS m FROM providerConnections WHERE provider = ?`, [data.provider]);
      connectionPriority = (maxRow?.m || 0) + 1;
    }

    const conn = {
      id: uuidv4(),
      provider: data.provider,
      authType: data.authType || "oauth",
      name: connectionName,
      priority: connectionPriority,
      isActive: data.isActive !== undefined ? data.isActive : true,
      createdAt: now,
      updatedAt: now,
    };
    for (const f of OPTIONAL_FIELDS) {
      if (data[f] !== undefined && data[f] !== null) conn[f] = data[f];
    }
    if (data.providerSpecificData && Object.keys(data.providerSpecificData).length > 0) {
      conn.providerSpecificData = data.providerSpecificData;
    }
    if (data.email !== undefined) conn.email = data.email;

    upsert(db, conn, null, nodeFence);
    // No reorderInTx here. `conn.priority` is already MAX(priority)+1, so the
    // row sorts last and the resulting order is what reorderInTx would have
    // produced anyway. The rewrite cost ~2N statements per insert — O(pool) —
    // which made a 5k-key import O(n*m): ~25M statements at a 5k pool, and it
    // serialized every parallel writer on the same transaction. #4311
    result = conn;
  });

  if (changed !== false) invalidateProviders(db, [result.provider]);
  return result;
}

function changedRegistration(existing, merged) {
  return existing.isActive !== merged.isActive || existing.manuallyDisabled !== merged.manuallyDisabled
    || (existing.providerSpecificData !== merged.providerSpecificData &&
      ROUTING_FIELDS.some(field => existing.providerSpecificData?.[field] !== merged.providerSpecificData?.[field]));
}

export async function updateProviderConnection(id, data, { expected, expectedValues, expectedModelLocks, resolveHealth, importRevision } = {}) {
  const db = await getAdapter();
  const runtimeOnly = Object.keys(data).length > 0 && Object.keys(data).every(key => RUNTIME_FIELDS.has(key));
  let result = null;
  let providers = [];
  db.transaction(() => {
    const existing = readConnection(db, id);
    if (!existing) return;
    if (importRevision !== undefined && readScopeRevision(db, ["connectionImport"]) !== importRevision) throw staleWrite();
    if (expected) {
      const fields = ["id", "provider", "authType", "isActive", "credentialEpoch", "apiKey", "accessToken", "refreshToken", "idToken", "expiresAt", "lastRefreshAt", "projectId", "providerSpecificData"];
      // A legacy writer may have recorded only the status, without changing
      // activation or the credential epoch. Reject a late renewal at commit.
      const blockedGrant = getConnectionHoldStatus(existing) &&
        (Object.hasOwn(data, "accessToken") || Object.hasOwn(data, "refreshToken") || Object.hasOwn(data, "idToken")
          || Object.hasOwn(data, "apiKey") || data.providerSpecificData?.copilotToken != null);
      if (blockedGrant || expected.importRevision !== readScopeRevision(db, ["connectionImport"])
        || fields.some(field => JSON.stringify(expected.connection?.[field]) !== JSON.stringify(existing[field]))) {
        throw staleWrite();
      }
    }
    const modelLocks = expectedModelLocks && Object.entries(existing).filter(([field]) => field.startsWith(MODEL_LOCK_PREFIX));
    if ((expectedValues && Object.entries(expectedValues).some(([field, value]) =>
      JSON.stringify(value) !== JSON.stringify(existing[field])))
      || (modelLocks && (modelLocks.length !== Object.keys(expectedModelLocks).length
        || modelLocks.some(([field, value]) => value !== expectedModelLocks[field])))) {
      throw staleWrite();
    }
    // Scope a delayed outcome under the same writer lock as the merge. A
    // conflicting model can keep its own lock without taking over the row's
    // newer diagnostics. Returning null is a rejected, non-writing outcome.
    const patch = resolveHealth ? resolveHealth(existing, data) : data;
    if (!patch) return;
    if (typeof patch.then === "function") throw new TypeError("Health updates must be synchronous");
    const replacingCredential = !expected && !resolveHealth && existing.authType === "apikey"
      && isNewProof(patch.apiKey, existing.apiKey);
    const normalized = resetHealthStateOnActivation(existing, patch, { replacingCredential, preserveDeadlines: true });
    const merged = { ...existing, ...normalized, id, updatedAt: new Date().toISOString() };
    // A manual disable/enable cycle, replacement or proxy change fences even
    // A -> B -> A. An automatic 401 still belongs to the same registration:
    // a concurrent definitive policy denial must be able to supersede it.
    const automaticReauth = expected && resolveHealth && patch.testStatus === "needs_reauth" && patch.isActive === false;
    if (!automaticReauth && (changedRegistration(existing, merged) || (!expected && !resolveHealth &&
        ["apiKey", "accessToken", "refreshToken", "idToken"].some(field => Object.hasOwn(data, field) && data[field] !== existing[field])))) {
      merged.credentialEpoch = uuidv4();
    }
    if (Object.keys(normalized).some(key => key.startsWith(MODEL_LOCK_PREFIX))) {
      // An operator or another failure can replace even an identical timer.
      // Track only lock keys written with a real routed auth diagnostic.
      const authFailure = resolveHealth && Number(patch.errorCode) === 401 && !getConnectionHoldStatus(existing);
      if (merged.authCooldowns || authFailure) {
        const owned = { ...merged.authCooldowns };
        for (const [key, until] of Object.entries(normalized)) {
          if (!key.startsWith(MODEL_LOCK_PREFIX)) continue;
          if (authFailure && until) owned[key] = until;
          else delete owned[key];
        }
        if (Object.keys(owned).length) merged.authCooldowns = owned;
        else delete merged.authCooldowns;
      }
      for (const [key, evidence] of Object.entries(existing)) {
        if (key.startsWith(CODEX_QUOTA_EVIDENCE_PREFIX) && evidence?.key
          && Object.hasOwn(normalized, evidence.key) && !Object.hasOwn(normalized, key)) merged[key] = null;
      }
    }
    providers = [existing.provider, merged.provider];
    if (runtimeOnly) {
      const runtime = Object.fromEntries([...RUNTIME_FIELDS].filter(field => merged[field] !== undefined).map(field => [field, merged[field]]));
      db.run(`INSERT INTO connectionRuntime(connectionId, provider, data, updatedAt) VALUES(?, ?, ?, ?) ON CONFLICT(connectionId) DO UPDATE SET provider = excluded.provider, data = excluded.data, updatedAt = excluded.updatedAt`,
        [id, merged.provider, stringifyJson(runtime), merged.updatedAt]);
      bumpScopeRevisions(db, connectionScopes(providers, true));
    } else {
      upsert(db, merged, existing);
      if (data.priority !== undefined && data.priority !== existing.priority) reorderInTx(db, existing.provider);
      if (merged.provider !== existing.provider) bumpScopeRevisions(db, connectionScopes([existing.provider]));
    }
    result = merged;
  });
  if (result) invalidateProviders(db, providers, runtimeOnly);
  return result;
}

export async function deleteProviderConnection(id) {
  const db = await getAdapter();
  let provider = null;
  db.transaction(() => {
    const row = db.get(`SELECT provider FROM providerConnections WHERE id = ?`, [id]);
    if (!row) return;
    provider = row.provider;
    db.run(`DELETE FROM providerConnections WHERE id = ?`, [id]);
    db.run(`DELETE FROM connectionRuntime WHERE connectionId = ?`, [id]);
    reorderInTx(db, provider);
    bumpScopeRevisions(db, connectionScopes([provider]));
  });
  if (provider) invalidateProviders(db, [provider]);
  return provider !== null;
}

export async function deleteProviderConnectionsByProvider(providerId) {
  const db = await getAdapter();
  let count = 0;
  db.transaction(() => {
    count = db.get(`SELECT COUNT(*) AS n FROM providerConnections WHERE provider = ?`, [providerId])?.n || 0;
    db.run(`DELETE FROM providerConnections WHERE provider = ?`, [providerId]);
    db.run(`DELETE FROM connectionRuntime WHERE provider = ?`, [providerId]);
    bumpScopeRevisions(db, connectionScopes([providerId]));
  });
  invalidateProviders(db, [providerId]);
  return count;
}

export async function reorderProviderConnections(providerId) {
  const db = await getAdapter();
  db.transaction(() => { reorderInTx(db, providerId); bumpScopeRevisions(db, connectionScopes([providerId])); });
  invalidateProviders(db, [providerId]);
}

export async function cleanupProviderConnections() {
  const db = await getAdapter();
  const fieldsToCheck = [
    "displayName", "email", "globalPriority", "defaultModel", "quotaCaps",
    "accessToken", "refreshToken", "expiresAt", "tokenType",
    "scope", "projectId", "apiKey", "testStatus",
    "lastTested", "lastError", "lastErrorAt", "rateLimitedUntil", "expiresIn",
    "consecutiveUseCount",
  ];
  let cleaned = 0;
  db.transaction(() => {
    const rows = db.all(`SELECT * FROM providerConnections`);
    for (const row of rows) {
      const conn = readConnection(db, row.id);
      let dirty = false;
      for (const f of fieldsToCheck) {
        if (conn[f] === null || conn[f] === undefined) {
          if (f in conn) { delete conn[f]; cleaned++; dirty = true; }
        }
      }
      if (conn.providerSpecificData && Object.keys(conn.providerSpecificData).length === 0) {
        delete conn.providerSpecificData;
        cleaned++;
        dirty = true;
      }
      if (dirty) upsert(db, conn);
    }
  });
  if (cleaned > 0) invalidateConnectionCache();
  return cleaned;
}
