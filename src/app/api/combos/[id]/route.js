import { NextResponse } from "next/server";
import { getComboById, updateCombo, deleteCombo, getComboByName } from "@/lib/localDb";
import { resetComboRotation } from "open-sse/services/combo.js";
import { COMBO_REVISION_HEADER, normalizeComboModelIds, validComboName } from "../modelIds.js";

// Dashboard requests include the revision the operator reviewed. Old clients
// can still omit it. Check before changing a route or resetting rotation.
function staleCombo(request, row) {
  const expected = request?.headers?.get(COMBO_REVISION_HEADER);
  if (row && expected != null && expected !== encodeURIComponent(row.updatedAt)) {
    return NextResponse.json({ error: "Combo changed", code: "COMBO_CHANGED" }, { status: 409 });
  }
}

// GET /api/combos/[id] - Get combo by ID
export async function GET(request, { params }) {
  try {
    const { id } = await params;
    const combo = await getComboById(id);
    
    if (!combo) {
      return NextResponse.json({ error: "Combo not found" }, { status: 404 });
    }
    
    return NextResponse.json(combo);
  } catch (error) {
    console.log("Error fetching combo:", error);
    return NextResponse.json({ error: "Failed to fetch combo" }, { status: 500 });
  }
}

// PUT /api/combos/[id] - Update combo
export async function PUT(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid combo update" }, { status: 400 });
    }

    // Normalize legacy model objects to stable "provider/model" strings and
    // reject malformed entries before persistence (#4584).
    if (body.models !== undefined) {
      body.models = normalizeComboModelIds(body.models);
      if (!body.models) {
        return NextResponse.json({ error: "Models must contain valid model IDs" }, { status: 400 });
      }
    }

    // Validate name format if provided
    if (Object.hasOwn(body, "name")) {
      if (!validComboName(body.name)) {
        return NextResponse.json({ error: "Name can only contain letters, numbers, -, _ and ." }, { status: 400 });
      }
      
      // Check if name already exists (exclude current combo)
      const existing = await getComboByName(body.name);
      if (existing && String(existing.id) !== String(id)) {
        return NextResponse.json({ error: "Combo name already exists" }, { status: 400 });
      }
    }
    
    // Capture previous name to invalidate rotation state on rename
    const prev = await getComboById(id);
    const stale = staleCombo(request, prev);
    if (stale) return stale;
    const combo = prev && await updateCombo(id, body, { expected: prev });
    
    if (!combo) {
      return NextResponse.json({ error: "Combo not found" }, { status: 404 });
    }

    // Invalidate rotation state (models/strategy/name may have changed)
    if (prev?.name) resetComboRotation(prev.name);
    if (combo.name && combo.name !== prev?.name) resetComboRotation(combo.name);

    return NextResponse.json(combo);
  } catch (error) {
    if (error?.code === "COMBO_SETTINGS_CONFLICT" || error?.code === "COMBO_CHANGED") {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    console.log("Error updating combo:", error);
    return NextResponse.json({ error: "Failed to update combo" }, { status: 500 });
  }
}

// DELETE /api/combos/[id] - Delete combo
export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    const prev = await getComboById(id);
    const stale = staleCombo(request, prev);
    if (stale) return stale;
    const success = prev && await deleteCombo(id, { expected: prev });
    
    if (!success) {
      return NextResponse.json({ error: "Combo not found" }, { status: 404 });
    }

    if (prev?.name) resetComboRotation(prev.name);
    
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error?.code === "COMBO_IN_USE" || error?.code === "COMBO_CHANGED") {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    console.log("Error deleting combo:", error);
    return NextResponse.json({ error: "Failed to delete combo" }, { status: 500 });
  }
}
