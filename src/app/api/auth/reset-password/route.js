import { NextResponse } from "next/server";
import { adminErrorMessage } from "@/shared/utils/adminError.js";
import { updateSettings } from "@/lib/localDb";

// Reset dashboard password to default by clearing the stored hash.
// Local-only (enforced by dashboardGuard). Never returns the default literal.
export async function POST() {
  try {
    await updateSettings({ password: null }, { revokeDashboardSessions: true });
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: adminErrorMessage(error) }, { status: 500 });
  }
}
