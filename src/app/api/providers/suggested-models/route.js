import { NextResponse } from "next/server";
import { FILTERS } from "./filters.js";
import { fetchPublic, fetchTrustedLocal } from "@/shared/utils/ssrfGuard.js";
import { MODEL_SUGGESTION_TIMEOUT_MS } from "@/shared/constants/modelSuggestions.js";
import { readCatalogPage, waitForCatalogHeaders } from "@/shared/utils/catalogRequest.js";
import { isLocalRequest } from "@/dashboardGuard";

export const dynamic = "force-dynamic";

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const url = searchParams.get("url");
  const type = searchParams.get("type");

  if (!url || !type) {
    return NextResponse.json({ error: "Missing url or type" }, { status: 400 });
  }

  if (!Object.hasOwn(FILTERS, type)) {
    return NextResponse.json({ error: "Unknown filter type" }, { status: 400 });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_SUGGESTION_TIMEOUT_MS);
  const signal = AbortSignal.any([request.signal, controller.signal]);
  try {
    signal.throwIfAborted();
    const fetchCatalog = isLocalRequest(request) ? fetchTrustedLocal : fetchPublic;
    const res = await waitForCatalogHeaders(fetchCatalog(url, { signal }), signal);
    const json = await readCatalogPage(res, signal);
    signal.throwIfAborted();
    const raw = json?.data ?? json?.models ?? json;
    if (!Array.isArray(raw)) {
      return NextResponse.json({ data: [] }, { status: 502 });
    }
    const data = FILTERS[type](raw);
    return NextResponse.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (typeof error?.message === "string" && error.message.startsWith("Blocked URL:")) {
      return NextResponse.json({ error: "URL not allowed" }, { status: 400 });
    }
    // Preserve the empty fallback for older clients, but do not cache a failed
    // or incomplete request as a verified empty listing.
    return NextResponse.json({ data: [] }, { status: controller.signal.aborted ? 504 : 502 });
  } finally {
    clearTimeout(timer);
  }
}
