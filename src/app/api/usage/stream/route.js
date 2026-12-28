import { getUsageStats, statsEmitter, getActiveRequests, watchCommittedUsage } from "@/lib/usageDb";
import { registerManagementStream } from "@/lib/shutdownLifecycle.js";
import { hasConfiguredUsageKey } from "@/lib/db/repos/usageRepo.js";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";

export const dynamic = "force-dynamic";

export async function GET(request) {
  // The dashboard fetches its chosen period separately. Do not scan, retain or
  // serialize all-time breakdowns for a subscriber that only needs activity.
  const params = request?.url ? new URL(request.url).searchParams : new URLSearchParams();
  const keyId = params.get("keyId");
  const error = (message, status) => Response.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
  try {
    if (keyId !== null && !(await hasValidCliToken(request) || await isAuthenticated(request))) return error("Unauthorized", 401);
    for (const name of params.keys()) {
      if ((name !== "mode" && name !== "keyId") || params.getAll(name).length !== 1) return error("Invalid usage filter", 400);
    }
    if (params.has("mode") && !["activity", "full"].includes(params.get("mode"))) return error("Invalid usage mode", 400);
    if (keyId !== null) {
      if (!keyId.trim()) return error("Invalid keyId", 400);
      if (!await hasConfiguredUsageKey(keyId)) return error("Unknown keyId", 404);
    }
  } catch {
    return error("Failed to open usage stream", 500);
  }
  const activityOnly = params.get("mode") === "activity";
  const encoder = new TextEncoder();
  const state = {
    closed: false, controller: null, keepalive: null, releaseWatch: null, releaseShutdown: null,
    send: null, sendPending: null, cachedStats: null, refreshing: false, dirty: false,
    readingActivity: false, activityDirty: false, lastActivity: null, activityVersion: 0,
    deferredUpdate: false, deferredActivity: false,
  };

  // Idempotent: safe to call from request.signal abort, cancel(), or enqueue failure.
  const cleanup = (closeBody = false) => {
    if (state.closed) return;
    state.closed = true;
    if (state.send) statsEmitter.off("update", state.send);
    if (state.sendPending) statsEmitter.off("pending", state.sendPending);
    if (state.keepalive) clearInterval(state.keepalive);
    state.releaseWatch?.();
    state.releaseShutdown?.();
    request?.signal?.removeEventListener("abort", closeStream);
    if (closeBody && state.controller) {
      try { state.controller.close(); } catch {}
    }
  };
  const closeStream = () => cleanup(true);

  // request.signal fires reliably on client disconnect; ReadableStream.cancel()
  // is not always invoked in Next.js, which caused listeners to accumulate on the
  // process-wide statsEmitter. Same pattern as translator/console-logs/stream.
  request?.signal?.addEventListener("abort", closeStream, { once: true });
  if (request?.signal?.aborted) cleanup();

  const stream = new ReadableStream({
    async start(controller) {
      state.controller = controller;
      if (state.closed) { controller.close(); return; }
      state.releaseShutdown = registerManagementStream(closeStream);
      if (state.closed) return;

      const send = (message) => {
        if (state.closed) return false;
        try {
          controller.enqueue(encoder.encode(message));
          return true;
        } catch {
          cleanup(true);
          return false;
        }
      };

      // A paused reader needs the latest totals and activity when it resumes.
      // Never queue serialized snapshots while full, including reads already
      // in flight when the subscriber stopped draining the stream.
      const sendSnapshot = (snapshot) => {
        if (controller.desiredSize <= 0) {
          state.deferredActivity = true;
          return true;
        }
        return send(`data: ${JSON.stringify(snapshot)}\n\n`);
      };

      // Preserve the existing full-stat messages for other stream consumers, but
      // coalesce recalculations when several committed updates arrive at once.
      const refreshSnapshot = async () => {
        if (state.closed) return;
        if (activityOnly) return state.sendPending();
        if (state.refreshing) { state.dirty = true; return; }
        state.refreshing = true;
        try {
          do {
            state.dirty = false;
            if (state.cachedStats && keyId === null) await state.sendPending();
            if (state.closed) return;
            // Consecutive samples can share an object. Publication order,
            // not reference equality, decides whether the totals are stale.
            const priorActivity = state.activityVersion;
            const stats = await getUsageStats("all", keyId);
            if (state.closed) return;
            if (stats === null) { cleanup(true); return; }
            state.cachedStats = stats;
            // A slower aggregate read must not revive a finished request.
            // An in-flight activity read will publish these new totals itself.
            if (state.readingActivity) continue;
            if (state.activityDirty) {
              await state.sendPending();
              continue;
            }
            const snapshot = priorActivity === state.activityVersion ? stats : { ...stats, ...state.lastActivity };
            if (!sendSnapshot(snapshot)) return;
          } while (state.dirty && !state.closed);
        } catch {
          console.error("[Usage stream] Failed to refresh usage data");
          cleanup(true);
        } finally {
          state.refreshing = false;
        }
      };

      // An update is emitted only after usage is projected. A separate SSE event
      // lets period-filtered clients refresh without treating pending events or
      // all-time snapshots as selected-period totals.
      state.send = () => {
        if (state.closed) return;
        if (controller.desiredSize <= 0) {
          state.deferredUpdate = true;
          return;
        }
        state.deferredUpdate = false;
        if (send("event: usage-updated\ndata: {}\n\n")) void refreshSnapshot();
      };

      // Keep activity independent of aggregate reads. Remember updates during
      // initialization and collapse bursts while an earlier read is in flight.
      state.sendPending = async () => {
        if (state.closed) return;
        if (controller.desiredSize <= 0) {
          state.deferredActivity = true;
          return;
        }
        state.deferredActivity = false;
        state.activityDirty = true;
        if ((!activityOnly && !state.cachedStats) || state.readingActivity) return;
        state.readingActivity = true;
        try {
          do {
            state.activityDirty = false;
            const activity = await getActiveRequests(keyId);
            if (state.closed) return;
            if (activity === null) { cleanup(true); return; }
            if (state.activityDirty) continue;
            state.lastActivity = activity;
            state.activityVersion++;
            const stats = activityOnly ? activity : { ...state.cachedStats, ...activity };
            if (!sendSnapshot(stats)) return;
          } while (state.activityDirty);
        } catch {
          console.error("[Usage stream] Failed to refresh live requests");
          cleanup(true);
        } finally {
          state.readingActivity = false;
        }
      };

      // Subscribe before the initial snapshot so a commit during that read is
      // not missed. Aborts and failed reads remove these listeners immediately.
      statsEmitter.on("update", state.send);
      // Pending counters have no client-key attribution.
      if (keyId === null) statsEmitter.on("pending", state.sendPending);
      try {
        const release = await watchCommittedUsage();
        if (state.closed) { release(); return; }
        state.releaseWatch = release;
      } catch {
        console.error("[Usage stream] Failed to watch committed usage");
        cleanup(true);
        return;
      }
      await refreshSnapshot();
      if (state.closed) return;

      state.keepalive = setInterval(() => {
        if (controller.desiredSize > 0) send(": ping\n\n");
      }, 25000);
    },

    pull() {
      if (state.closed) return;
      // A committed refresh also samples live activity. One update marker
      // covers all commits missed by period-filtered clients while paused.
      if (state.deferredUpdate) state.send();
      else if (state.deferredActivity) void state.sendPending();
    },

    cancel() {
      cleanup();
    },
  }, { highWaterMark: 3 }); // one update marker, one activity frame and one aggregate

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "private, no-store",
      Connection: "keep-alive",
    },
  });
}
