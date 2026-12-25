import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";

// null means no valid deadline was recorded. Only an actual expired lock (0)
// is evidence that an unavailable account has finished its cooldown.
export function cooldownDeadline(connection, now) {
  let next = null;
  for (const key in connection) {
    if (key !== "rateLimitedUntil" && !key.startsWith("modelLock_")) continue;
    const value = connection[key];
    if (!value) continue;
    const expiry = new Date(value).getTime();
    if (!Number.isFinite(expiry)) continue;
    if (expiry <= now) next ??= 0;
    else if (!next || expiry < next) next = expiry;
  }
  return next;
}

function remainingTime(milliseconds) {
  const seconds = Math.ceil(milliseconds / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
}

const subscribers = new Set();
let interval;

// One clock for both paged views. Only re-scan model locks when the earliest
// expires, and only update the small status component when its text changes.
export function watchConnectionClock(connection, publish) {
  let until;
  let previous;
  const stop = () => {
    if (subscribers.delete(tick) && !subscribers.size) clearInterval(interval);
  };
  const tick = now => {
    if (until === undefined || (until && until <= now)) {
      until = connection.isActive === false ? null : cooldownDeadline(connection, now);
    }
    const paused = isConnectionPaused(connection, now);
    const remaining = until ? remainingTime(until - now) : "";
    const status = connection.testStatus === "unavailable" && until === 0 ? "active" : connection.testStatus;
    if (!previous || paused !== previous.paused || remaining !== previous.remaining || status !== previous.status) {
      previous = { paused, remaining, status };
      publish(previous);
    }
    if (!paused && !until) stop();
  };
  tick(Date.now());
  if (!previous.paused && !until) return;
  if (!subscribers.size) {
    interval = setInterval(() => {
      const now = Date.now();
      for (const update of subscribers) update(now);
    }, 1000);
  }
  subscribers.add(tick);
  return stop;
}
