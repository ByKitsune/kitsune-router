import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { DEFAULT_HEADROOM_URL } from "@/lib/headroom/detect";
import { filteredHeaders } from "@/shared/utils/forwardedHeaders.js";
import { readMediaBody } from "open-sse/utils/mediaBody.js";

export const dynamic = "force-dynamic";

const DASHBOARD_PREFIX = "/api/headroom/proxy";
const DASHBOARD_TIMEOUT_MS = 10_000;
const MAX_DASHBOARD_BYTES = 2 * 1024 * 1024;
const REQUEST_HEADERS = new Set(["accept", "accept-language", "content-type", "cache-control", "user-agent", "x-request-id", "range"]);
const RESPONSE_HEADERS = new Set(["content-type", "cache-control", "last-modified", "etag", "retry-after", "content-range", "accept-ranges"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

function isLoopbackTarget(target) {
  const host = target.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  return LOOPBACK_HOSTS.has(host);
}

async function getTargetBase() {
  const settings = await getSettings();
  const url = settings.headroomUrl || DEFAULT_HEADROOM_URL;
  const target = new URL(url);
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password) {
    throw new Error("Headroom URL must be an http(s) URL without credentials");
  }
  // This route is a UI shim for a locally managed compression service, not a
  // general outbound relay. A settings-controlled remote origin could otherwise
  // turn any authenticated caller into an SSRF/proxy primitive.
  if (!isLoopbackTarget(target)) {
    throw new Error("Headroom URL must use a loopback host");
  }
  return target;
}

function rewriteDashboardHtml(html) {
  return html
    .replace(/<[a-z][^>]*>/gi, tag => tag.replace(
      /(\s(?:href|src|action|poster)\s*=\s*["']?)(\/(?![/\\]|api\/headroom\/proxy(?:\/|["'\s>])))/gi,
      `$1${DASHBOARD_PREFIX}$2`,
    ))
    .replace(
      /((?:fetch|EventSource)\s*\(\s*["'`])(?=\/(?:stats|health|stats-history|transformations\/feed)(?:[/?#"'`]|$))/g,
      `$1${DASHBOARD_PREFIX}`,
    );
}

async function proxy(request, { params }) {
  let base;
  try { base = await getTargetBase(); }
  catch (error) {
    const message = error.message?.startsWith("Headroom URL must") ? error.message : "Invalid Headroom URL";
    return NextResponse.json({ error: message }, { status: 500 });
  }

  const path = (await params).path || [];
  if (path.some(segment => segment === "." || segment === ".." || /[\/\\\0]/.test(segment))) {
    return NextResponse.json({ error: "Invalid dashboard path" }, { status: 400 });
  }
  const prefix = base.pathname.replace(/\/+$/, "");
  const target = new URL(base);
  target.pathname = `${prefix}/${path.map(encodeURIComponent).join("/")}`;
  target.search = new URL(request.url).search;
  const method = request.method;
  const hasBody = !["GET", "HEAD"].includes(method);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), DASHBOARD_TIMEOUT_MS);
  timer.unref?.();
  try {
    request.signal.throwIfAborted();
    // Local compressors are separate applications. Never forward the viewer's
    // dashboard cookie, CLI proof, provider keys or connection-scoped headers.
    const response = await fetch(target, {
      method,
      headers: filteredHeaders(request.headers, { allow: REQUEST_HEADERS }),
      body: hasBody ? request.body : undefined,
      duplex: hasBody ? "half" : undefined,
      redirect: "manual",
      signal: AbortSignal.any([request.signal, deadline.signal]),
    });
    clearTimeout(timer);
    const headers = filteredHeaders(response.headers, { allow: RESPONSE_HEADERS });
    if (response.status >= 300 && response.status < 400 && response.headers.has("location")) {
      void response.body?.cancel().catch(() => {});
      const location = new URL(response.headers.get("location"), target);
      if (location.origin !== base.origin || location.username || location.password ||
        !location.pathname.startsWith(`${prefix}/`)) {
        return NextResponse.json({ error: "Headroom redirected outside its local dashboard" }, { status: 502 });
      }
      headers.set("location", `${DASHBOARD_PREFIX}${location.pathname.slice(prefix.length)}${location.search}${location.hash}`);
      return new NextResponse(null, { status: response.status, headers });
    }
    if (path[0] === "dashboard" && response.body && /^text\/html\b/i.test(headers.get("content-type") || "")) {
      const bytes = await readMediaBody(response, { signal: request.signal, maxBytes: MAX_DASHBOARD_BYTES, timeoutMs: DASHBOARD_TIMEOUT_MS });
      const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      headers.delete("etag");
      headers.delete("last-modified");
      headers.delete("content-range");
      headers.delete("accept-ranges");
      return new NextResponse(rewriteDashboardHtml(html), { status: response.status, headers });
    }
    return new NextResponse(response.body, { status: response.status, headers });
  } catch (error) {
    if (request.signal.aborted) return new NextResponse(null, { status: 499 });
    const timeout = deadline.signal.aborted || error?.code === "media_body_timeout";
    return NextResponse.json({ error: timeout ? "Headroom timed out" : "Invalid Headroom response" }, { status: timeout ? 504 : 502 });
  } finally { clearTimeout(timer); }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const HEAD = proxy;
export const OPTIONS = proxy;
