import { NextResponse } from "next/server";
import { getSettings } from "@/lib/localDb";
import { DEFAULT_HEADROOM_URL } from "@/lib/headroom/detect";

export const dynamic = "force-dynamic";

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const DASHBOARD_PREFIX = "/api/headroom/proxy";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const GATEWAY_CREDENTIAL_HEADERS = ["cookie", "authorization", "x-api-key", "api-key", "x-goog-api-key"];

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

function buildTargetUrl(base, path, search) {
  const target = new URL(base);
  target.pathname = `/${path.join("/")}`;
  target.search = search;
  return target;
}

export function forwardedHeaders(request, target) {
  const headers = new Headers(request.headers);
  for (const header of [...headers.keys()]) {
    const name = header.toLowerCase();
    // Trusted-hop proofs and CLI/password credentials authenticate the router,
    // never the compressor, even when it runs on the same host.
    if (HOP_BY_HOP_HEADERS.has(name) || name.startsWith("x-kitsune-router-")) headers.delete(header);
  }
  headers.delete("host");
  // Never leak viewer credentials to a non-loopback Headroom host
  if (!isLoopbackTarget(target)) {
    for (const header of GATEWAY_CREDENTIAL_HEADERS) headers.delete(header);
  }
  return headers;
}

function rewriteDashboardHtml(html) {
  return html
    .replace(/<[a-z][^>]*>/gi, tag => tag.replace(
      /(\s(?:href|src|action)\s*=\s*["']?)(\/(?![/\\]))/gi,
      `$1${DASHBOARD_PREFIX}$2`,
    ))
    .replace(
      /(fetch\(\s*["'])(?=\/(?:stats|health|stats-history|transformations\/feed))/g,
      `$1${DASHBOARD_PREFIX}`,
    );
}

async function proxy(request, { params }) {
  try {
    const base = await getTargetBase();
    const { search } = new URL(request.url);
    const path = (await params).path || [];
    const target = buildTargetUrl(base, path, search);
    const method = request.method;
    const hasBody = !["GET", "HEAD"].includes(method);

    const response = await fetch(target, {
      method,
      headers: forwardedHeaders(request, target),
      body: hasBody ? request.body : undefined,
      duplex: hasBody ? "half" : undefined,
      redirect: "manual",
    });

    const headers = new Headers(response.headers);
    for (const header of [...headers.keys()]) {
      if (HOP_BY_HOP_HEADERS.has(header.toLowerCase())) headers.delete(header);
    }

    if (path[0] === "dashboard" && response.body) {
      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("text/html")) {
        headers.delete("content-length");
        headers.delete("content-encoding");
        headers.delete("etag");
        return new NextResponse(rewriteDashboardHtml(await response.text()), {
          status: response.status,
          headers,
        });
      }
    }

    return new NextResponse(response.body, { status: response.status, headers });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const HEAD = proxy;
export const OPTIONS = proxy;
