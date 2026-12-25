"use client";

import { useEffect, useMemo, useState } from "react";
import { isLiteralKey } from "@/lib/cliTools/keySyntax.js";
import { readKeyPresets, upsertKeyPreset, deleteKeyPreset, subscribeKeyPresets } from "./cliEndpointPresets";

const CUSTOM_VALUE = "__custom__";
const SAVE_VALUE = "__save_key__";

// Older local presets use the secret itself as a default name. Do not
// render it as option text, a DOM value, a React key, or a saved label.
function keyOption(item, index, saved = false) {
  const { key, name } = item;
  const title = typeof name === "string" && name && !name.includes(key) ? name : "";
  const id = (saved ? "saved:" : "key:") + index;
  const suffix = key.length >= 12 ? key.slice(-4) : "";
  return { id, key, saved, name, label: (title || (saved ? "Saved" : "API") + " #" + (index + 1)) + " · ••••" + suffix };
}

export default function ApiKeySelect({ value, onChange, apiKeys = [], autoSelectFirst = true, className = "" }) {
  const [savedKeys, setSavedKeys] = useState([]);
  // Custom mode is sticky once the user types, so an emptied input doesn't jump back to a dropdown option
  const [customMode, setCustomMode] = useState(false);
  const [customInput, setCustomInput] = useState("");

  useEffect(() => {
    const sync = () => setSavedKeys(readKeyPresets().filter(item => typeof item.name === "string" && isLiteralKey(item.key)));
    sync();
    return subscribeKeyPresets(sync);
  }, []);

  useEffect(() => {
    if (autoSelectFirst && !value && !customMode && apiKeys?.length > 0 && onChange) {
      onChange(apiKeys[0].key);
    }
  }, [value, customMode, apiKeys, onChange, autoSelectFirst]);
  const options = useMemo(
    () => [
      ...apiKeys.map((item, index) => keyOption(item, index)),
      ...savedKeys.map((item, index) => keyOption(item, index, true)),
    ],
    [apiKeys, savedKeys]
  );

  // Derive the active option from value — no sync effects needed when the parent updates it
  const matched = value ? options.find(option => option.key === value) : null;
  const mode = matched ? matched.id : (customMode || value ? CUSTOM_VALUE : (autoSelectFirst && apiKeys.length ? options[0].id : ""));
  const inputValue = customMode ? customInput : (value || "");
  const isSaved = matched?.saved;
  const isCustom = mode === CUSTOM_VALUE;
  const canSave = isCustom && isLiteralKey(value) && !matched;
  const [storageError, setStorageError] = useState(false);

  const handleSelect = (e) => {
    const next = e.target.value;
    if (next === SAVE_VALUE) {
      if (!canSave || !confirm("Save this API key in plain text in this browser? Anyone with access to this profile can read it.")) return;
      try {
        upsertKeyPreset(value);
        setStorageError(false);
        setCustomMode(false);
        setCustomInput("");
      } catch { setStorageError(true); }
      return;
    }
    if (next === CUSTOM_VALUE) {
      setCustomMode(true);
      setCustomInput("");
      onChange("");
      return;
    }
    setCustomMode(false);
    setCustomInput("");
    onChange(options.find(option => option.id === next)?.key ?? "");
  };

  const handleCustomInput = (e) => {
    const v = e.target.value;
    setCustomMode(true);
    setCustomInput(v);
    onChange(v);
  };

  const handleDeleteSaved = () => {
    if (!isSaved) return;
    try {
      deleteKeyPreset(matched.name);
      setStorageError(false);
    } catch { setStorageError(true); return; }
    setCustomMode(false);
    setCustomInput("");
    onChange("");
  };

  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      <div className="flex items-center gap-2">
        <select
          aria-label="API key"
          value={mode}
          onChange={handleSelect}
          className="flex-1 min-w-0 px-2 py-2 bg-surface rounded text-xs border border-border focus:outline-none focus:ring-1 focus:ring-primary/50 sm:py-1.5"
        >
          {(!autoSelectFirst || !apiKeys.length) && <option value="">Select API key</option>}
          {options.map((o) => (
              <option key={o.id} value={o.id}>{o.label}</option>
          ))}
          <option value={CUSTOM_VALUE}>Custom...</option>
          {canSave && <option value={SAVE_VALUE}>Save key in this browser</option>}
        </select>
        {isSaved && (
          <button type="button" onClick={handleDeleteSaved} className="p-1 text-text-muted hover:text-red-500 rounded transition-colors shrink-0" title="Delete saved key">
            <span className="material-symbols-outlined text-[14px]">delete</span>
          </button>
        )}
      </div>
      {storageError && <p role="alert">Could not change the saved key in this browser.</p>}
      {isCustom && (
        <input
          aria-label="Custom API key"
          autoComplete="off"
          spellCheck={false}
          type="password"
          value={inputValue}
          onChange={handleCustomInput}
          placeholder="sk-..."
          className="w-full min-w-0 px-2 py-2 bg-surface rounded border border-border text-xs focus:outline-none focus:ring-1 focus:ring-primary/50 sm:py-1.5"
        />
      )}
    </div>
  );
}
