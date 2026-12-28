"use client";

import { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { Badge, Button, Input } from "@/shared/components";

// Editors key this component by the draft destination. Closing or changing
// that destination discards the unsaved key and any in-flight result.
export default function CompatibleNodeCheck({ type, apiType, baseUrl, modelIdPlaceholder }) {
  const embedding = type === "custom-embedding";
  const [apiKey, setApiKey] = useState("");
  const [modelId, setModelId] = useState("");
  const [validating, setValidating] = useState(false);
  const [result, setResult] = useState(null);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);

  const reset = () => {
    request.current?.abort();
    setValidating(false);
    setResult(null);
  };

  const check = async () => {
    reset();
    const controller = new AbortController();
    request.current = controller;
    setValidating(true);
    try {
      const res = await fetch("/api/provider-nodes/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl, apiKey, type, apiType, modelId: modelId.trim() || undefined }),
        signal: controller.signal,
      });
      const data = await res.json();
      if (!controller.signal.aborted) setResult({ ...data, valid: res.ok && data.valid === true });
    } catch {
      if (!controller.signal.aborted) setResult({ inconclusive: true, error: "Network error" });
    } finally {
      if (!controller.signal.aborted) setValidating(false);
    }
  };

  return (
    <>
      <Input label="API Key (for Check)" type="password" value={apiKey} autoComplete="off"
        onChange={(e) => { reset(); setApiKey(e.target.value); }} />
      <Input label={embedding ? "Model ID (for Check)" : "Model ID (optional)"} value={modelId}
        onChange={(e) => { reset(); setModelId(e.target.value); }}
        placeholder={modelIdPlaceholder}
        hint={embedding ? "Required for validation. Will send a test embeddings request."
          : "If /models is unavailable, checking a model sends an inference request that may incur charges."} />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <Button onClick={check} disabled={!apiKey.trim() || validating || !baseUrl.trim() || (embedding && !modelId.trim())}
          variant="secondary" className="w-full sm:w-auto">
          {validating ? "Checking..." : "Check"}
        </Button>
        {result && (
          <div role="status" className="flex flex-col gap-1">
            <Badge variant={result.valid ? "success" : result.inconclusive ? "warning" : "error"}>
              {result.valid ? result.modelListed ? "Listed in catalog" : result.method ? "Valid" : "Catalog accessible"
                : result.inconclusive ? "Unable to verify" : "Invalid"}
            </Badge>
            {result.valid && result.method && <span className="text-sm text-text-muted">
              {embedding ? `${result.dimensions} dims` : "(via inference test)"}
            </span>}
            {result.error && <span className="text-sm text-red-500">{result.error}</span>}
          </div>
        )}
      </div>
    </>
  );
}

CompatibleNodeCheck.propTypes = {
  type: PropTypes.string.isRequired,
  apiType: PropTypes.string,
  baseUrl: PropTypes.string.isRequired,
  modelIdPlaceholder: PropTypes.string.isRequired,
};
