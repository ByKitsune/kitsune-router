"use client";

import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Button, Modal, Toggle } from "@/shared/components";
import { CAPACITY_META } from "@/shared/constants/models";

const defaultCaps = () => Object.fromEntries(Object.keys(CAPACITY_META).map((key) => [key, false]));

// Numeric token limits are independent ceilings: never derive one from
// another, and blank means "keep the provider default" (decolua/9router#6044).
const LIMIT_FIELDS = [
  { key: "contextWindow", label: "Context window" },
  { key: "maxInput", label: "Max input" },
  { key: "maxOutput", label: "Max output" },
];

export default function AddCustomModelModal({ isOpen, providerAlias, providerDisplayAlias, initialModelId = "", initialCaps = null, onSave, onClose }) {
  const [modelId, setModelId] = useState("");
  const [caps, setCaps] = useState(defaultCaps);
  const [testStatus, setTestStatus] = useState(null); // null | "testing" | "ok" | "error"
  const [testError, setTestError] = useState("");
  const [saving, setSaving] = useState(false);

  const [prevOpenKey, setPrevOpenKey] = useState(null);
  const isEditing = Boolean(initialModelId);

  // Sync state when modal opens or target changes (React-recommended pattern without useEffect)
  const currentOpenKey = isOpen ? `${initialModelId || "__new__"}` : null;
  if (currentOpenKey !== prevOpenKey) {
    setPrevOpenKey(currentOpenKey);
    if (isOpen) {
      setModelId(initialModelId || "");
      setCaps(initialCaps ? { ...defaultCaps(), ...initialCaps } : defaultCaps());
      setTestStatus(null);
      setTestError("");
    }
  }

  // Strip provider's own alias prefix (e.g. "cc/model" -> "model" for cc provider)
  const stripAlias = (id) => {
    const prefix = `${providerAlias}/`;
    return id.startsWith(prefix) ? id.slice(prefix.length) : id;
  };

  const handleTest = async () => {
    const cleanId = stripAlias(modelId.trim());
    if (!cleanId) return;
    setTestStatus("testing");
    setTestError("");
    try {
      const res = await fetch("/api/models/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: `${providerAlias}/${cleanId}` }),
      });
      const data = await res.json();
      setTestStatus(data.ok ? "ok" : "error");
      setTestError(data.error || "");
    } catch (err) {
      setTestStatus("error");
      setTestError(err.message);
    }
  };

  const handleSave = async () => {
    const cleanId = stripAlias(modelId.trim());
    if (!cleanId || saving) return;
    setSaving(true);
    try {
      const saveCaps = { ...caps };
      for (const { key } of LIMIT_FIELDS) {
        const raw = saveCaps[key];
        const value = typeof raw === "string" ? Number(raw) : raw;
        if (Number.isSafeInteger(value) && value > 0) saveCaps[key] = value;
        else delete saveCaps[key];
      }
      await onSave(cleanId, saveCaps);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("customModelChanged"));
      }
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === "Enter") handleTest();
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={isEditing ? "Configure Model Capabilities" : "Add Custom Model"}>
      <div className="flex flex-col gap-4">
        <div>
          <label className="text-sm font-medium mb-1.5 block">Model ID</label>
          <div className="flex gap-2">
            <input
              type="text"
              value={modelId}
              onChange={(e) => { setModelId(e.target.value); setTestStatus(null); setTestError(""); }}
              onKeyDown={handleKeyDown}
              placeholder="e.g. claude-opus-4-5"
              disabled={isEditing}
              className={`flex-1 px-3 py-2 text-sm border border-border rounded-lg bg-background focus:outline-none focus:border-primary ${isEditing ? "opacity-75 cursor-not-allowed" : ""}`}
              autoFocus={!isEditing}
            />
            <Button
              variant="secondary"
              icon="science"
              loading={testStatus === "testing"}
              onClick={handleTest}
              disabled={!modelId.trim() || testStatus === "testing"}
            >
              {testStatus === "testing" ? "Testing..." : "Test"}
            </Button>
          </div>
          <p className="text-xs text-text-muted mt-1">
            Sent to provider as: <code className="font-mono bg-sidebar px-1 rounded">{stripAlias(modelId.trim()) || "model-id"}</code>
          </p>
        </div>

        <div>
          <label className="text-sm font-medium mb-1.5 block">Capabilities</label>
          <div className="flex flex-wrap gap-4">
            {Object.entries(CAPACITY_META).map(([key, meta]) => (
              <Toggle
                key={key}
                checked={!!caps[key]}
                onChange={(v) => setCaps((prev) => ({ ...prev, [key]: v }))}
                label={meta.label}
                description={meta.desc}
                size="sm"
              />
            ))}
          </div>
        </div>

        <div>
          <label className="text-sm font-medium mb-1.5 block">Visibility</label>
          <Toggle
            checked={!!caps.unlisted}
            onChange={(v) => setCaps((prev) => ({ ...prev, unlisted: v }))}
            label="Hide from model list"
            description="Omit from /v1/models but keep routable by exact name"
            size="sm"
          />
        </div>

        <div>
          <label className="text-sm font-medium mb-1.5 block">Token limits</label>
          <div className="grid grid-cols-3 gap-3">
            {LIMIT_FIELDS.map(({ key, label }) => (
              <div key={key}>
                <span className="text-xs text-text-muted block mb-1">{label}</span>
                <input
                  type="number"
                  min="1"
                  inputMode="numeric"
                  value={caps[key] ?? ""}
                  onChange={(e) => setCaps((prev) => ({ ...prev, [key]: e.target.value }))}
                  placeholder="Auto"
                  className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background focus:outline-none focus:border-primary"
                />
              </div>
            ))}
          </div>
          <p className="text-xs text-text-muted mt-1">
            Tokens. Leave blank for the provider default; each limit is independent.
          </p>
        </div>

        {/* Test result */}
        {testStatus === "ok" && (
          <div className="flex items-center gap-2 text-sm text-green-600">
            <span className="material-symbols-outlined text-base">check_circle</span>
            Model is reachable
          </div>
        )}
        {testStatus === "error" && (
          <div className="flex items-start gap-2 text-sm text-red-500">
            <span className="material-symbols-outlined text-base shrink-0">cancel</span>
            <span>{testError || "Model not reachable"}</span>
          </div>
        )}

        <div className="flex gap-2 pt-1">
          <Button onClick={onClose} variant="ghost" fullWidth size="sm">Cancel</Button>
          <Button
            onClick={handleSave}
            fullWidth
            size="sm"
            disabled={!modelId.trim() || saving}
          >
            {saving ? "Saving..." : isEditing ? "Save Capabilities" : "Add Model"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

AddCustomModelModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  providerAlias: PropTypes.string.isRequired,
  providerDisplayAlias: PropTypes.string.isRequired,
  initialModelId: PropTypes.string,
  initialCaps: PropTypes.object,
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
