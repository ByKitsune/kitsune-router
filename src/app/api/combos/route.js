import { NextResponse } from "next/server";
import { getCombos, createCombo, getComboByName } from "@/lib/db/index.js";
import { COMBO_PRESET_HEADER, normalizeComboModelIds, validComboName } from "./modelIds.js";

export const dynamic = "force-dynamic";

// GET /api/combos - Get all combos
export async function GET() {
  try {
    const combos = await getCombos();
    return NextResponse.json({ combos });
  } catch (error) {
    console.log("Error fetching combos:", error);
    return NextResponse.json({ error: "Failed to fetch combos" }, { status: 500 });
  }
}

// POST /api/combos - Create new combo
export async function POST(request) {
  try {
    const { name, models, kind } = await request.json().catch(() => null) ?? {};

    if (!name) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    // Validate name format
    if (!validComboName(name)) {
      return NextResponse.json({ error: "Name can only contain letters, numbers, -, _ and ." }, { status: 400 });
    }

    // Check if name already exists
    const existing = await getComboByName(name);
    if (existing) {
      return NextResponse.json({ error: "Combo name already exists" }, { status: 400 });
    }

    // Normalize legacy model objects to stable "provider/model" strings and
    // reject malformed entries before persistence (#4584).
    const normalizedModels = normalizeComboModelIds(models ?? []);
    if (!normalizedModels) {
      return NextResponse.json({ error: "Models must contain valid model IDs" }, { status: 400 });
    }
    // Check the alias and its routing policies in the insertion transaction.
    const preset = request.headers?.get(COMBO_PRESET_HEADER) === "1";
    const combo = await createCombo({ name, models: normalizedModels, kind: kind || null }, { preset });

    return NextResponse.json(combo, { status: 201 });
  } catch (error) {
    if (error?.code === "COMBO_SETTINGS_CONFLICT" || error?.code === "COMBO_PRESET_CONFLICT") {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    console.log("Error creating combo:", error);
    return NextResponse.json({ error: "Failed to create combo" }, { status: 500 });
  }
}
