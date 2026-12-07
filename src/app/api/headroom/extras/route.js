import { NextResponse } from "next/server";
import { getInstalledHeadroomExtras } from "@/lib/headroom/detect";
import { HEADROOM_COMPRESSION_EXTRAS } from "@/lib/headroom/profile";
import { installHeadroomExtras, uninstallHeadroomExtras, getInstallLogTail } from "@/lib/headroom/process";

export const dynamic = "force-dynamic";

export async function GET(req) {
  try {
    // `?log=1` returns the live install/uninstall log tail for progress polling.
    if (new URL(req.url).searchParams.get("log") === "1") {
      return NextResponse.json({ log: getInstallLogTail() });
    }
    const status = getInstalledHeadroomExtras();
    return NextResponse.json({
      available: HEADROOM_COMPRESSION_EXTRAS,
      ...status,
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

function operationError(error) {
  const status = {
    INVALID_EXTRAS: 400,
    NO_PYTHON: 400,
    INSTALL_BUSY: 409,
    MANAGED_PROFILE_REQUIRED: 409,
  }[error.code] ?? 500;
  return NextResponse.json({ error: error.message, code: error.code || null }, { status });
}

export async function POST(req) {
  try {
    const body = await req.json().catch(() => null);
    if (!Array.isArray(body?.extras)) {
      return NextResponse.json({ error: "An extras array is required", code: "INVALID_EXTRAS" }, { status: 400 });
    }
    const result = await installHeadroomExtras(body.extras);
    return NextResponse.json(result);
  } catch (error) {
    return operationError(error);
  }
}

export async function DELETE(req) {
  try {
    const body = await req.json().catch(() => ({}));
    const requested = Array.isArray(body?.extras) ? body.extras : [];
    const result = await uninstallHeadroomExtras(requested);
    return NextResponse.json(result);
  } catch (error) {
    return operationError(error);
  }
}
